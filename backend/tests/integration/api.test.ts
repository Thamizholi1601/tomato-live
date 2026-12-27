import request from 'supertest';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { UserRole } from '@prisma/client';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/prisma';
import { env } from '../../src/config/env';
import { redisClient } from '../../src/config/redis';
import { closeAllQueues } from '../../src/queues/dispatchQueues';
import { trackingPubSub } from '../../src/events/trackingPubSub';
import { generateWebhookSignature } from '../../src/utils/crypto';

const app = createApp();

describe('Tomato Live API Integration Tests (Auth, Orders, Payments, Tracking, AI)', () => {
  let customer1: { id: string; token: string };
  let customer2: { id: string; token: string };
  let restaurant: { id: string; token: string };
  let rider1: { id: string; token: string; capacity: number };
  let testEmail: string;
  const testPassword = 'SecureTestPassword123!';

  beforeAll(async () => {
    const actorsRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 2,
        restaurants: 1,
        customers: 2,
        near: { lat: 13.0827, lng: 80.2707 },
        rider_capacity: 2,
      })
      .expect(201);

    expect(actorsRes.body.riders).toHaveLength(2);
    expect(actorsRes.body.restaurants).toHaveLength(1);
    expect(actorsRes.body.customers).toHaveLength(2);

    customer1 = actorsRes.body.customers[0];
    customer2 = actorsRes.body.customers[1];
    restaurant = actorsRes.body.restaurants[0];
    rider1 = actorsRes.body.riders[0];

    testEmail = `auth-test-${crypto.randomBytes(4).toString('hex')}@tomatolive.test`;
    const passwordHash = await bcrypt.hash(testPassword, 6);
    await prisma.user.create({
      data: { name: 'Auth Test User', email: testEmail, passwordHash, role: UserRole.CUSTOMER },
    });
  });

  afterAll(async () => {
    await trackingPubSub.close();
    await closeAllQueues();
    await redisClient.quit().catch(() => redisClient.disconnect());
    await prisma.$disconnect();
  });

  describe('Authentication & Authorization (M1)', () => {
    it('logs in with valid credentials and returns JWT', async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: testEmail, password: testPassword })
        .expect(200);
      expect(typeof res.body.token).toBe('string');
      expect(res.body.user.passwordHash).toBeUndefined();
    });

    it('rejects invalid password with consistent error format', async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: testEmail, password: 'WrongPassword!' })
        .expect(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('rejects unauthorized access without JWT', async () => {
      const res = await request(app).get('/api/orders').expect(401);
      expect(res.body.success).toBe(false);
    });

    it('rejects wrong role access (customer accessing admin metrics)', async () => {
      const res = await request(app)
        .get('/api/admin/metrics')
        .set('Authorization', `Bearer ${customer1.token}`)
        .expect(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
    });
  });

  describe('Orders, Idempotency & State Machine (M2)', () => {
    it('rejects order creation when Idempotency-Key is missing', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customer1.token}`)
        .send({
          restaurantId: restaurant.id,
          items: [{ itemName: 'Eval Dish', quantity: 1, unitPrice: 1 }],
        })
        .expect(400);
      expect(res.body.error.code).toBe('MISSING_IDEMPOTENCY_KEY');
    });

    it('creates order in PENDING_PAYMENT with server-calculated total, handles idempotency & conflicts', async () => {
      const idemKey = `idem-${crypto.randomUUID()}`;
      const payload = {
        restaurantId: restaurant.id,
        items: [{ itemName: 'Eval Dish', quantity: 2, unitPrice: 1 }], // Eval Dish DB price is 100!
      };

      const first = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customer1.token}`)
        .set('Idempotency-Key', idemKey)
        .send(payload)
        .expect(201);

      expect(first.body.status).toBe('PENDING_PAYMENT');
      expect(first.body.total).toBe(200); // Server overrides tampered unitPrice=1 with DB price 100 * 2

      // Repeated request with identical key & payload returns original order
      const replay = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customer1.token}`)
        .set('Idempotency-Key', idemKey)
        .send(payload)
        .expect(201);

      expect(replay.body.id).toBe(first.body.id);

      // Same key with changed payload must return 409 conflict
      const conflict = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customer1.token}`)
        .set('Idempotency-Key', idemKey)
        .send({
          restaurantId: restaurant.id,
          items: [{ itemName: 'Eval Dish', quantity: 3, unitPrice: 100 }],
        })
        .expect(409);

      expect(conflict.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');

      // Payment-pending order cannot be accepted by restaurant
      const prematureAccept = await request(app)
        .post(`/api/orders/${first.body.id}/status`)
        .set('Authorization', `Bearer ${restaurant.token}`)
        .send({ status: 'ACCEPTED' })
        .expect(409);
      expect(prematureAccept.body.error.code).toBe('PAYMENT_REQUIRED');
    });
  });

  describe('Signed Payment Webhook Security & Lifecycle (M6)', () => {
    let orderId: string;
    const orderTotal = 100;

    beforeAll(async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customer1.token}`)
        .set('Idempotency-Key', `pay-${crypto.randomUUID()}`)
        .send({
          restaurantId: restaurant.id,
          items: [{ itemName: 'Eval Dish', quantity: 1 }],
        })
        .expect(201);
      orderId = res.body.id;
    });

    it('rejects invalid signature', async () => {
      const rawBody = JSON.stringify({
        id: `evt_bad_${crypto.randomUUID()}`,
        type: 'payment.succeeded',
        data: { order_id: orderId, amount: orderTotal },
      });
      await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Signature', `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`)
        .send(rawBody)
        .expect(401);
    });

    it('rejects modified body with original signature', async () => {
      const original = JSON.stringify({
        id: `evt_mod_${crypto.randomUUID()}`,
        type: 'payment.succeeded',
        data: { order_id: orderId, amount: orderTotal },
      });
      const { header } = generateWebhookSignature(env.PAYMENT_WEBHOOK_SECRET, original);
      const modified = original.replace('100', '101');
      await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Signature', header)
        .send(modified)
        .expect(401);
    });

    it('rejects expired timestamp outside replay window', async () => {
      const rawBody = JSON.stringify({
        id: `evt_old_${crypto.randomUUID()}`,
        type: 'payment.succeeded',
        data: { order_id: orderId, amount: orderTotal },
      });
      const oldTs = Math.floor(Date.now() / 1000) - 999;
      const { header } = generateWebhookSignature(env.PAYMENT_WEBHOOK_SECRET, rawBody, oldTs);
      await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Signature', header)
        .send(rawBody)
        .expect(401);
    });

    it('rejects incorrect payment amount', async () => {
      const rawBody = JSON.stringify({
        id: `evt_amt_${crypto.randomUUID()}`,
        type: 'payment.succeeded',
        data: { order_id: orderId, amount: 55 },
      });
      const { header } = generateWebhookSignature(env.PAYMENT_WEBHOOK_SECRET, rawBody);
      const res = await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Signature', header)
        .send(rawBody)
        .expect(400);
      expect(res.body.error.code).toBe('PAYMENT_AMOUNT_MISMATCH');
    });

    it('processes valid webhook, handles replay idempotently, and unlocks restaurant transitions', async () => {
      const eventId = `evt_ok_${crypto.randomUUID()}`;
      const rawBody = JSON.stringify({
        id: eventId,
        type: 'payment.succeeded',
        data: { order_id: orderId, amount: orderTotal },
      });
      const { header } = generateWebhookSignature(env.PAYMENT_WEBHOOK_SECRET, rawBody);

      const okRes = await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Signature', header)
        .send(rawBody)
        .expect(200);
      expect(okRes.body.order_status).toBe('PLACED');
      expect(okRes.body.payment_status).toBe('SUCCEEDED');

      // Replay exact same event ID
      const replayRes = await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Signature', header)
        .send(rawBody)
        .expect(200);
      expect(replayRes.body.duplicate).toBe(true);

      const paymentCount = await prisma.payment.count({ where: { orderId } });
      expect(paymentCount).toBe(1);

      // Illegal transition: PLACED -> DELIVERED
      await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurant.token}`)
        .send({ status: 'DELIVERED' })
        .expect(409);

      // Valid transition: PLACED -> ACCEPTED
      const acceptRes = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurant.token}`)
        .send({ status: 'ACCEPTED' })
        .expect(200);
      expect(acceptRes.body.status).toBe('ACCEPTED');
    });
  });

  describe('Tracking SSE & AI Support (M5, M7)', () => {
    let orderId: string;

    beforeAll(async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customer1.token}`)
        .set('Idempotency-Key', `ai-${crypto.randomUUID()}`)
        .send({
          restaurantId: restaurant.id,
          items: [{ itemName: 'Eval Dish', quantity: 1 }],
        })
        .expect(201);
      orderId = res.body.id;
    });

    it('blocks unauthorized customer from SSE tracking stream', async () => {
      await request(app)
        .get(`/api/orders/${orderId}/track`)
        .set('Authorization', `Bearer ${customer2.token}`)
        .expect(403);
    });

    it('returns grounded AI support status & delay classification without fabricating coordinates', async () => {
      const res = await request(app)
        .post('/api/support/ask')
        .set('Authorization', `Bearer ${customer1.token}`)
        .send({ orderId, question: 'Where is my order and why is it late?' })
        .expect(200);

      expect(res.body.tools_used).toEqual(
        expect.arrayContaining(['get_order_status', 'get_order_tracking', 'classify_delay_reason'])
      );
      expect(res.body.data.status.status).toBe('PENDING_PAYMENT');
      expect(res.body.data.tracking.available).toBe(false);
      expect(res.body.data.tracking.latitude).toBeNull();
      expect(res.body.data.delay.reason).toBe('PAYMENT_DELAY');
    });

    it('prevents AI support from accessing another customer order', async () => {
      await request(app)
        .post('/api/support/ask')
        .set('Authorization', `Bearer ${customer2.token}`)
        .send({ orderId, question: 'Where is this order?' })
        .expect(403);
    });

    it('handles missing order gracefully in AI support', async () => {
      await request(app)
        .post('/api/support/ask')
        .set('Authorization', `Bearer ${customer1.token}`)
        .send({ orderId: crypto.randomUUID(), question: 'Where is my order?' })
        .expect(404);
    });

    it('prevents rider from updating another rider location', async () => {
      await request(app)
        .post(`/api/riders/${rider1.id}/location`)
        .set('Authorization', `Bearer ${customer1.token}`)
        .send({ latitude: 13.0827, longitude: 80.2707 })
        .expect(403);
    });
  });
});
