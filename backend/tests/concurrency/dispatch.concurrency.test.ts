import crypto from 'crypto';
import request from 'supertest';
import { DispatchOfferStatus, OrderStatus, RiderAvailability } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/prisma';
import { redisClient, REDIS_GEO_KEY } from '../../src/config/redis';
import { closeAllQueues } from '../../src/queues/dispatchQueues';
import { trackingPubSub } from '../../src/events/trackingPubSub';
import {
  acceptDispatchOffer,
  processDispatchJob,
  processOfferTimeout,
  rejectDispatchOffer,
} from '../../src/services/dispatchService';
import { env } from '../../src/config/env';
import { generateWebhookSignature } from '../../src/utils/crypto';

const app = createApp();

describe('Async Dispatch Engine & Concurrency Safety Tests (M4)', () => {
  let restaurant: { id: string; token: string };
  let customer: { id: string; token: string };
  let riders: Array<{ id: string; token: string; capacity: number }>;

  async function createReadyOrder(): Promise<string> {
    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .set('Idempotency-Key', `conc-${crypto.randomUUID()}`)
      .send({
        restaurantId: restaurant.id,
        items: [{ itemName: 'Eval Dish', quantity: 1 }],
      })
      .expect(201);

    const orderId = orderRes.body.id as string;

    const rawBody = JSON.stringify({
      id: `evt_conc_${crypto.randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 100 },
    });
    const { header } = generateWebhookSignature(env.PAYMENT_WEBHOOK_SECRET, rawBody);
    await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', header)
      .send(rawBody)
      .expect(200);

    await prisma.order.update({
      where: { id: orderId },
      data: { status: OrderStatus.READY, readyAt: new Date() },
    });

    return orderId;
  }

  async function getRiderAuth(riderId: string) {
    const rider = await prisma.rider.findUniqueOrThrow({
      where: { id: riderId },
      include: { user: true },
    });
    return {
      userId: rider.userId,
      email: rider.user.email,
      role: rider.user.role,
      riderId: rider.id,
    };
  }

  // Isolated coordinates far outside 25km from seeded Chennai riders (13.0827, 80.2707)
  // so this test is completely deterministic regardless of previously seeded actors.
  const testLat = 12.2;
  const testLng = 79.2;

  beforeAll(async () => {
    const actors = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 4,
        restaurants: 1,
        customers: 1,
        near: { lat: testLat, lng: testLng },
        rider_capacity: 1,
      })
      .expect(201);

    restaurant = actors.body.restaurants[0];
    customer = actors.body.customers[0];
    riders = actors.body.riders;
  });

  afterAll(async () => {
    await trackingPubSub.close();
    await closeAllQueues();
    await redisClient.quit().catch(() => redisClient.disconnect());
    await prisma.$disconnect();
  });

  it('skips offline and full-capacity riders and offers nearest eligible rider', async () => {
    // Make rider 0 offline, rider 1 full capacity, rider 2 online and near, rider 3 online further
    await prisma.rider.update({
      where: { id: riders[0].id },
      data: { availabilityStatus: RiderAvailability.OFFLINE, lastLocationAt: new Date(Date.now() - 120_000) },
    });
    await prisma.rider.update({
      where: { id: riders[1].id },
      data: { availabilityStatus: RiderAvailability.ONLINE, activeOrderCount: 1, capacity: 1, lastLocationAt: new Date() },
    });
    await prisma.rider.update({
      where: { id: riders[2].id },
      data: { availabilityStatus: RiderAvailability.ONLINE, activeOrderCount: 0, capacity: 1, latitude: testLat + 0.001, longitude: testLng + 0.001, lastLocationAt: new Date() },
    });
    await prisma.rider.update({
      where: { id: riders[3].id },
      data: { availabilityStatus: RiderAvailability.ONLINE, activeOrderCount: 0, capacity: 1, latitude: testLat + 0.015, longitude: testLng + 0.015, lastLocationAt: new Date() },
    });

    await redisClient.geoadd(REDIS_GEO_KEY, testLng + 0.001, testLat + 0.001, riders[2].id);
    await redisClient.geoadd(REDIS_GEO_KEY, testLng + 0.015, testLat + 0.015, riders[3].id);

    const orderId = await createReadyOrder();
    const res = await processDispatchJob({ orderId, attempt: 1, excludedRiderIds: [] });

    expect(res.outcome).toBe('OFFER_CREATED');
    expect(res.riderId).toBe(riders[2].id);
  });

  it('handles rejection, timeout, and rejects late acceptance after 30s expiration', async () => {
    const orderId = await createReadyOrder();
    const rider2Auth = await getRiderAuth(riders[2].id);

    const first = await processDispatchJob({ orderId, attempt: 1, excludedRiderIds: [] });
    expect(first.offerId).toBeDefined();

    // Reject first offer
    const rejected = await rejectDispatchOffer(riders[2].id, first.offerId!, rider2Auth);
    expect(rejected.status).toBe('REJECTED');

    // Create second offer for rider 3
    const second = await processDispatchJob({
      orderId,
      attempt: 1,
      excludedRiderIds: [riders[2].id],
    });
    expect(second.outcome).toBe('OFFER_CREATED');
    expect(second.riderId).toBe(riders[3].id);

    // Backdate expiresAt to simulate 30-second timeout passing
    await prisma.dispatchOffer.update({
      where: { id: second.offerId! },
      data: { expiresAt: new Date(Date.now() - 5000) },
    });

    const rider3Auth = await getRiderAuth(riders[3].id);
    await expect(
      acceptDispatchOffer(riders[3].id, second.offerId!, rider3Auth)
    ).rejects.toMatchObject({ statusCode: 409, code: 'OFFER_EXPIRED' });

    const orderAfter = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(orderAfter.assignedRiderId).toBeNull();
  });

  it('prevents double assignment under parallel acceptance race conditions', async () => {
    const orderId = await createReadyOrder();
    await prisma.rider.update({
      where: { id: riders[2].id },
      data: { availabilityStatus: RiderAvailability.ONLINE, activeOrderCount: 0, capacity: 2, lastLocationAt: new Date() },
    });

    const dispatchRes = await processDispatchJob({ orderId, attempt: 1, excludedRiderIds: [] });
    const rider2Auth = await getRiderAuth(riders[2].id);

    // Fire 10 simultaneous accept calls for the exact same offer
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        acceptDispatchOffer(riders[2].id, dispatchRes.offerId!, rider2Auth)
      )
    );

    const successes = results.filter((r) => r.status === 'fulfilled');
    const failures = results.filter((r) => r.status === 'rejected');

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(9);

    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.assignedRiderId).toBe(riders[2].id);

    const acceptedOffers = await prisma.dispatchOffer.count({
      where: { orderId, status: DispatchOfferStatus.ACCEPTED },
    });
    expect(acceptedOffers).toBe(1);

    // Timeout worker running AFTER assignment must NOT cancel the assigned order
    const timeoutOutcome = await processOfferTimeout(
      dispatchRes.offerId!,
      orderId,
      riders[2].id,
      []
    );
    expect(timeoutOutcome).toBe('IGNORED_ALREADY_HANDLED');

    const stillAssigned = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(stillAssigned.assignedRiderId).toBe(riders[2].id);
  });

  it('never exceeds rider carrying capacity under parallel acceptances of multiple offers', async () => {
    const riderId = riders[3].id;
    await prisma.rider.update({
      where: { id: riderId },
      data: { availabilityStatus: RiderAvailability.ONLINE, activeOrderCount: 0, capacity: 1, lastLocationAt: new Date() },
    });

    const orderA = await createReadyOrder();
    const orderB = await createReadyOrder();

    const expiresAt = new Date(Date.now() + 30_000);
    const [offerA, offerB] = await Promise.all([
      prisma.dispatchOffer.create({
        data: { orderId: orderA, riderId, status: DispatchOfferStatus.PENDING, expiresAt },
      }),
      prisma.dispatchOffer.create({
        data: { orderId: orderB, riderId, status: DispatchOfferStatus.PENDING, expiresAt },
      }),
    ]);

    const rider3Auth = await getRiderAuth(riderId);
    const results = await Promise.allSettled([
      acceptDispatchOffer(riderId, offerA.id, rider3Auth),
      acceptDispatchOffer(riderId, offerB.id, rider3Auth),
    ]);

    const successes = results.filter((r) => r.status === 'fulfilled');
    const failures = results.filter((r) => r.status === 'rejected');

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);

    const finalRider = await prisma.rider.findUniqueOrThrow({ where: { id: riderId } });
    expect(finalRider.activeOrderCount).toBe(1);
    expect(finalRider.activeOrderCount).toBeLessThanOrEqual(finalRider.capacity);
  });
});
