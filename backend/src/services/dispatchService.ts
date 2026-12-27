import {
  DispatchOfferStatus,
  OrderStatus,
  Prisma,
  RiderAvailability,
} from '@prisma/client';
import { prisma } from '../config/prisma';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { AuthUser } from '../types';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../utils/errors';
import {
  DispatchOrderJobData,
  enqueueDispatchJob,
  enqueueOfferTimeoutJob,
} from '../queues/dispatchQueues';
import { findNearbyRiderCandidates } from './riderService';
import { incrementMetric } from './metricsService';
import { buildTrackingSnapshot } from './orderService';
import {
  publishOrderTrackingEvent,
  publishRiderOfferNotification,
} from '../events/trackingPubSub';

function isRetryablePgError(err: unknown): boolean {
  const e = err as { code?: string; meta?: { code?: string } };
  const pgCode = e?.meta?.code || e?.code;
  // 40P01 = deadlock_detected, 40001 = serialization_failure
  return pgCode === '40P01' || pgCode === '40001';
}

async function runWithDeadlockRetry<T>(fn: () => Promise<T>, maxRetries = 3): Promise<T> {
  let attempt = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      return await fn();
    } catch (err) {
      attempt += 1;
      if (attempt >= maxRetries || !isRetryablePgError(err)) {
        throw err;
      }
      const backoffMs = 25 * attempt + Math.floor(Math.random() * 25);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
}

/**
 * Core asynchronous dispatch routine executed ONLY by the BullMQ worker.
 *
 * Guarantees:
 * - Idempotent: exits cleanly if order is already assigned or has a live PENDING offer.
 * - Uses Redis GEOSEARCH for proximity ranking, then validates authoritative rider state
 *   (online, fresh heartbeat <= 60s, activeOrderCount < capacity) in PostgreSQL.
 * - Relies on row-level lock (FOR UPDATE) + partial unique index
 *   dispatch_offers_one_pending_per_order so concurrent workers cannot create duplicate offers.
 * - Retries with controlled exponential backoff when no riders are currently eligible.
 */
export async function processDispatchJob(jobData: DispatchOrderJobData): Promise<{
  outcome: 'OFFER_CREATED' | 'SKIPPED_NOT_READY' | 'SKIPPED_ALREADY_ASSIGNED' | 'SKIPPED_HAS_PENDING_OFFER' | 'RETRY_SCHEDULED' | 'EXHAUSTED';
  offerId?: string;
  riderId?: string;
}> {
  const { orderId, attempt, excludedRiderIds } = jobData;
  await incrementMetric('dispatch_attempts');

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      restaurant: { select: { latitude: true, longitude: true } },
    },
  });

  if (!order) {
    logger.warn({ orderId }, 'Dispatch job skipped: order not found');
    return { outcome: 'SKIPPED_NOT_READY' };
  }
  if (order.status !== OrderStatus.READY) {
    logger.info({ orderId, status: order.status }, 'Dispatch job skipped: order not READY');
    return { outcome: 'SKIPPED_NOT_READY' };
  }
  if (order.assignedRiderId) {
    logger.info({ orderId, riderId: order.assignedRiderId }, 'Dispatch job skipped: already assigned');
    return { outcome: 'SKIPPED_ALREADY_ASSIGNED' };
  }

  // If there is already a valid PENDING offer, do not create another
  const existingPending = await prisma.dispatchOffer.findFirst({
    where: {
      orderId,
      status: DispatchOfferStatus.PENDING,
      expiresAt: { gt: new Date() },
    },
    select: { id: true },
  });
  if (existingPending) {
    logger.info({ orderId, offerId: existingPending.id }, 'Dispatch job skipped: live pending offer exists');
    return { outcome: 'SKIPPED_HAS_PENDING_OFFER', offerId: existingPending.id };
  }

  // Clean up any expired PENDING offers that might not have been swept yet
  await prisma.dispatchOffer.updateMany({
    where: {
      orderId,
      status: DispatchOfferStatus.PENDING,
      expiresAt: { lte: new Date() },
    },
    data: { status: DispatchOfferStatus.EXPIRED, respondedAt: new Date() },
  });

  const excludedSet = new Set(excludedRiderIds);
  const staleCutoff = new Date(Date.now() - env.RIDER_STALE_SECONDS * 1000);

  // Progressive radius search: 5km -> 10km -> 25km
  const radii = Array.from(
    new Set([
      env.DISPATCH_SEARCH_RADIUS_KM,
      Math.min(env.DISPATCH_SEARCH_RADIUS_KM * 2, env.DISPATCH_MAX_RADIUS_KM),
      env.DISPATCH_MAX_RADIUS_KM,
    ])
  ).sort((a, b) => a - b);

  let chosenCandidate: { riderId: string; distanceKm: number } | null = null;

  for (const radiusKm of radii) {
    const geoCandidates = await findNearbyRiderCandidates(
      order.restaurant.latitude,
      order.restaurant.longitude,
      radiusKm,
      50
    );

    const filteredIds = geoCandidates
      .map((c) => c.riderId)
      .filter((id) => !excludedSet.has(id));

    if (filteredIds.length === 0) continue;

    // Re-verify authoritative eligibility in PostgreSQL (source of truth)
    const eligibleRiders = await prisma.rider.findMany({
      where: {
        id: { in: filteredIds },
        availabilityStatus: RiderAvailability.ONLINE,
        lastLocationAt: { gte: staleCutoff },
      },
      select: {
        id: true,
        activeOrderCount: true,
        capacity: true,
      },
    });

    const eligibleSet = new Set(
      eligibleRiders
        .filter((r) => r.activeOrderCount < r.capacity)
        .map((r) => r.id)
    );

    // Pick nearest eligible rider (geoCandidates is already sorted ascending by distance)
    for (const candidate of geoCandidates) {
      if (!excludedSet.has(candidate.riderId) && eligibleSet.has(candidate.riderId)) {
        chosenCandidate = candidate;
        break;
      }
    }

    if (chosenCandidate) break;
  }

  if (!chosenCandidate) {
    await incrementMetric('no_rider_retries');
    if (attempt >= env.DISPATCH_MAX_ATTEMPTS) {
      logger.warn(
        { orderId, attempt },
        'Dispatch exhausted max retry attempts; order remains READY for manual/next retry'
      );
      return { outcome: 'EXHAUSTED' };
    }

    // Controlled exponential backoff capped at 30 seconds.
    // Clear exclusions after exhausting a full pass so newly freed riders can be retried.
    const delayMs = Math.min(5000 * Math.pow(1.5, Math.min(attempt - 1, 6)), 30_000);
    const nextExcluded = attempt % 3 === 0 ? [] : excludedRiderIds;
    await enqueueDispatchJob(
      {
        orderId,
        attempt: attempt + 1,
        excludedRiderIds: nextExcluded,
        reason: 'NO_ELIGIBLE_RIDER_BACKOFF',
      },
      Math.round(delayMs)
    );
    return { outcome: 'RETRY_SCHEDULED' };
  }

  // Create the DispatchOffer atomically inside a transaction with FOR UPDATE locking
  const createdOffer = await runWithDeadlockRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        const lockedOrders = await tx.$queryRaw<
          Array<{ id: string; status: OrderStatus; assignedRiderId: string | null }>
        >`SELECT id, status, "assignedRiderId" FROM "Order" WHERE id = ${orderId} FOR UPDATE`;

        if (lockedOrders.length === 0 || lockedOrders[0].status !== OrderStatus.READY) {
          return { skip: 'SKIPPED_NOT_READY' as const };
        }
        if (lockedOrders[0].assignedRiderId) {
          return { skip: 'SKIPPED_ALREADY_ASSIGNED' as const };
        }

        const pendingCheck = await tx.dispatchOffer.findFirst({
          where: { orderId, status: DispatchOfferStatus.PENDING },
          select: { id: true },
        });
        if (pendingCheck) {
          return { skip: 'SKIPPED_HAS_PENDING_OFFER' as const, offerId: pendingCheck.id };
        }

        const expiresAt = new Date(Date.now() + env.OFFER_TIMEOUT_SECONDS * 1000);
        const offer = await tx.dispatchOffer.create({
          data: {
            orderId,
            riderId: chosenCandidate!.riderId,
            status: DispatchOfferStatus.PENDING,
            distanceKm: chosenCandidate!.distanceKm,
            expiresAt,
          },
        });

        return { offer };
      });
    } catch (err) {
      // Partial unique index dispatch_offers_one_pending_per_order catches races
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { skip: 'SKIPPED_HAS_PENDING_OFFER' as const };
      }
      throw err;
    }
  });

  if ('skip' in createdOffer && createdOffer.skip) {
    return {
      outcome: createdOffer.skip,
      offerId: 'offerId' in createdOffer ? createdOffer.offerId : undefined,
    };
  }

  const offer = (createdOffer as { offer: NonNullable<typeof createdOffer extends { offer: infer O } ? O : never> }).offer;
  await incrementMetric('offers_created');

  // Schedule 30-second timeout job
  await enqueueOfferTimeoutJob({
    offerId: offer.id,
    orderId,
    riderId: offer.riderId,
    excludedRiderIds: [...excludedRiderIds, offer.riderId],
  });

  // Notify rider asynchronously via Redis Pub/Sub
  await publishRiderOfferNotification(offer.riderId, {
    offer_id: offer.id,
    order_id: orderId,
    expires_at: offer.expiresAt.toISOString(),
    distance_km: offer.distanceKm,
  });

  logger.info(
    { orderId, offerId: offer.id, riderId: offer.riderId, distanceKm: offer.distanceKm, expiresAt: offer.expiresAt },
    'Created dispatch offer'
  );

  return { outcome: 'OFFER_CREATED', offerId: offer.id, riderId: offer.riderId };
}

/**
 * Concurrency-safe offer acceptance.
 *
 * Defense-in-depth protections against double assignment & over-capacity:
 * 1. Consistent lock ordering: DispatchOffer -> Order -> Rider (FOR UPDATE) prevents deadlocks.
 * 2. Database clock check ("expiresAt" > NOW()) guarantees expired offers cannot be accepted.
 * 3. Atomic conditional UPDATE on Order (WHERE assignedRiderId IS NULL AND status = 'READY').
 * 4. Atomic conditional UPDATE on Rider (WHERE activeOrderCount < capacity) backed by CHECK constraint.
 * 5. Partial unique index dispatch_offers_one_accepted_per_order enforces single winner at DB level.
 */
export async function acceptDispatchOffer(
  riderId: string,
  offerId: string,
  user: AuthUser
) {
  const result = await runWithDeadlockRetry(async () => {
    try {
      return await prisma.$transaction(async (tx) => {
        // 1. Lock DispatchOffer row first
        const lockedOffers = await tx.$queryRaw<
          Array<{
            id: string;
            orderId: string;
            riderId: string;
            status: DispatchOfferStatus;
            isExpired: boolean;
          }>
        >`
          SELECT
            id,
            "orderId",
            "riderId",
            status,
            ("expiresAt" <= NOW()) AS "isExpired"
          FROM "DispatchOffer"
          WHERE id = ${offerId}
          FOR UPDATE
        `;

        if (lockedOffers.length === 0) {
          throw new NotFoundError('Dispatch offer not found', 'OFFER_NOT_FOUND');
        }

        const offer = lockedOffers[0];
        if (offer.riderId !== riderId) {
          throw new ForbiddenError('This offer does not belong to you', 'OFFER_ACCESS_DENIED');
        }

        // Verify authenticated user owns this rider record
        const riderOwner = await tx.rider.findUnique({
          where: { id: riderId },
          select: { userId: true },
        });
        if (!riderOwner || riderOwner.userId !== user.userId) {
          throw new ForbiddenError('Only the authenticated rider can accept their offers', 'RIDER_ACCESS_DENIED');
        }

        if (offer.status === DispatchOfferStatus.EXPIRED) {
          throw new ConflictError('Dispatch offer has expired', 'OFFER_EXPIRED');
        }
        if (offer.status !== DispatchOfferStatus.PENDING) {
          throw new ConflictError(
            `Dispatch offer cannot be accepted in ${offer.status} status`,
            'OFFER_NOT_PENDING'
          );
        }

        // Check expiration against PostgreSQL server clock (never trust client clock)
        if (offer.isExpired) {
          await tx.dispatchOffer.update({
            where: { id: offer.id },
            data: { status: DispatchOfferStatus.EXPIRED, respondedAt: new Date() },
          });
          return { expired: true as const, orderId: offer.orderId };
        }

        // 2. Lock Order row
        const lockedOrders = await tx.$queryRaw<
          Array<{
            id: string;
            status: OrderStatus;
            assignedRiderId: string | null;
          }>
        >`SELECT id, status, "assignedRiderId" FROM "Order" WHERE id = ${offer.orderId} FOR UPDATE`;

        if (lockedOrders.length === 0) {
          throw new NotFoundError('Order not found', 'ORDER_NOT_FOUND');
        }

        const order = lockedOrders[0];
        if (order.assignedRiderId !== null) {
          throw new ConflictError(
            'Order has already been assigned to another rider',
            'ORDER_ALREADY_ASSIGNED'
          );
        }
        if (order.status !== OrderStatus.READY) {
          throw new ConflictError(
            `Order is in ${order.status} status and cannot be assigned`,
            'ORDER_NOT_READY'
          );
        }

        // 3. Lock Rider row
        const lockedRiders = await tx.$queryRaw<
          Array<{
            id: string;
            capacity: number;
            activeOrderCount: number;
            availabilityStatus: RiderAvailability;
          }>
        >`SELECT id, capacity, "activeOrderCount", "availabilityStatus" FROM "Rider" WHERE id = ${riderId} FOR UPDATE`;

        if (lockedRiders.length === 0) {
          throw new NotFoundError('Rider not found', 'RIDER_NOT_FOUND');
        }

        const rider = lockedRiders[0];
        if (rider.availabilityStatus === RiderAvailability.OFFLINE) {
          throw new ConflictError('Offline riders cannot accept dispatch offers', 'RIDER_OFFLINE');
        }
        if (rider.activeOrderCount >= rider.capacity) {
          throw new ConflictError(
            `Rider is already at full carrying capacity (${rider.activeOrderCount}/${rider.capacity})`,
            'RIDER_AT_CAPACITY'
          );
        }

        // 4. Atomic conditional updates (defense in depth)
        const orderUpdateCount = await tx.$executeRaw`
          UPDATE "Order"
          SET "assignedRiderId" = ${riderId}, "updatedAt" = NOW()
          WHERE id = ${order.id}
            AND "assignedRiderId" IS NULL
            AND status = 'READY'::"OrderStatus"
        `;
        if (orderUpdateCount !== 1) {
          throw new ConflictError('Order was already claimed concurrently', 'ORDER_ALREADY_ASSIGNED');
        }

        const riderUpdateCount = await tx.$executeRaw`
          UPDATE "Rider"
          SET
            "activeOrderCount" = "activeOrderCount" + 1,
            "availabilityStatus" = CASE
              WHEN "activeOrderCount" + 1 >= "capacity"
              THEN 'BUSY'::"RiderAvailability"
              ELSE "availabilityStatus"
            END,
            "updatedAt" = NOW()
          WHERE id = ${riderId}
            AND "activeOrderCount" < "capacity"
        `;
        if (riderUpdateCount !== 1) {
          throw new ConflictError('Rider capacity exceeded during concurrent acceptance', 'RIDER_AT_CAPACITY');
        }

        const offerUpdateCount = await tx.$executeRaw`
          UPDATE "DispatchOffer"
          SET status = 'ACCEPTED'::"DispatchOfferStatus", "respondedAt" = NOW()
          WHERE id = ${offer.id}
            AND status = 'PENDING'::"DispatchOfferStatus"
            AND "expiresAt" > NOW()
        `;
        if (offerUpdateCount !== 1) {
          throw new ConflictError('Dispatch offer expired or was already handled', 'OFFER_EXPIRED');
        }

        // Cancel any other stray pending offers for this order
        await tx.dispatchOffer.updateMany({
          where: {
            orderId: order.id,
            id: { not: offer.id },
            status: DispatchOfferStatus.PENDING,
          },
          data: { status: DispatchOfferStatus.CANCELLED, respondedAt: new Date() },
        });

        await tx.orderStatusHistory.create({
          data: {
            orderId: order.id,
            previousStatus: OrderStatus.READY,
            newStatus: OrderStatus.READY,
            changedBy: user.userId,
            reason: `Rider ${riderId} accepted dispatch offer ${offer.id}`,
          },
        });

        return {
          expired: false as const,
          offer_id: offer.id,
          order_id: order.id,
          rider_id: riderId,
          status: 'ACCEPTED' as const,
          active_order_count: rider.activeOrderCount + 1,
          capacity: rider.capacity,
        };
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictError('Order already has an accepted offer', 'ORDER_ALREADY_ASSIGNED');
      }
      throw err;
    }
  });

  if (result.expired) {
    await incrementMetric('offers_expired');
    await incrementMetric('assignment_failures');
    await enqueueDispatchJob({
      orderId: result.orderId,
      attempt: 1,
      excludedRiderIds: [riderId],
      reason: 'LATE_ACCEPT_EXPIRED',
    });
    throw new ConflictError('Dispatch offer expired after 30 seconds', 'OFFER_EXPIRED');
  }

  await incrementMetric('offers_accepted');

  // Notify live tracking SSE clients that a rider was assigned
  try {
    const snapshot = await buildTrackingSnapshot(result.order_id);
    await publishOrderTrackingEvent(result.order_id, {
      event: 'status',
      data: snapshot,
    });
  } catch (err) {
    logger.debug({ orderId: result.order_id, err: (err as Error).message }, 'SSE notify error after accept');
  }

  logger.info(
    { offerId: result.offer_id, orderId: result.order_id, riderId: result.rider_id },
    'Rider accepted dispatch offer'
  );

  return {
    offer_id: result.offer_id,
    order_id: result.order_id,
    rider_id: result.rider_id,
    status: result.status,
    active_order_count: result.active_order_count,
    capacity: result.capacity,
  };
}

/**
 * Allows a rider to reject a PENDING offer and immediately triggers re-dispatch
 * to the next eligible nearby rider.
 */
export async function rejectDispatchOffer(
  riderId: string,
  offerId: string,
  user: AuthUser
) {
  const rejected = await prisma.$transaction(async (tx) => {
    const lockedOffers = await tx.$queryRaw<
      Array<{
        id: string;
        orderId: string;
        riderId: string;
        status: DispatchOfferStatus;
      }>
    >`SELECT id, "orderId", "riderId", status FROM "DispatchOffer" WHERE id = ${offerId} FOR UPDATE`;

    if (lockedOffers.length === 0) {
      throw new NotFoundError('Dispatch offer not found', 'OFFER_NOT_FOUND');
    }

    const offer = lockedOffers[0];
    if (offer.riderId !== riderId) {
      throw new ForbiddenError('This offer does not belong to you', 'OFFER_ACCESS_DENIED');
    }

    const riderOwner = await tx.rider.findUnique({
      where: { id: riderId },
      select: { userId: true },
    });
    if (!riderOwner || riderOwner.userId !== user.userId) {
      throw new ForbiddenError('Only the authenticated rider can reject their offers', 'RIDER_ACCESS_DENIED');
    }

    if (offer.status !== DispatchOfferStatus.PENDING) {
      throw new ConflictError(
        `Offer cannot be rejected in ${offer.status} status`,
        'OFFER_NOT_PENDING'
      );
    }

    await tx.dispatchOffer.update({
      where: { id: offerId },
      data: { status: DispatchOfferStatus.REJECTED, respondedAt: new Date() },
    });

    // Collect all riders already declined/expired for this order
    const pastOffers = await tx.dispatchOffer.findMany({
      where: {
        orderId: offer.orderId,
        status: { in: [DispatchOfferStatus.REJECTED, DispatchOfferStatus.EXPIRED] },
      },
      select: { riderId: true },
    });

    return {
      orderId: offer.orderId,
      excludedRiderIds: Array.from(new Set([...pastOffers.map((p) => p.riderId), riderId])),
    };
  });

  await incrementMetric('offers_rejected');

  await enqueueDispatchJob({
    orderId: rejected.orderId,
    attempt: 1,
    excludedRiderIds: rejected.excludedRiderIds,
    reason: 'RIDER_REJECTED',
  });

  logger.info({ offerId, orderId: rejected.orderId, riderId }, 'Rider rejected dispatch offer; re-dispatch queued');

  return {
    offer_id: offerId,
    order_id: rejected.orderId,
    rider_id: riderId,
    status: 'REJECTED' as const,
  };
}

/**
 * BullMQ timeout handler executed 30 seconds after offer creation.
 * Uses PostgreSQL as the final authority: NEVER cancels an already assigned order.
 */
export async function processOfferTimeout(
  offerId: string,
  orderId: string,
  riderId: string,
  excludedRiderIds: string[]
): Promise<'EXPIRED_AND_REDISPATCHED' | 'IGNORED_ALREADY_HANDLED'> {
  const result = await prisma.$transaction(async (tx) => {
    const lockedOffers = await tx.$queryRaw<
      Array<{ id: string; orderId: string; status: DispatchOfferStatus }>
    >`SELECT id, "orderId", status FROM "DispatchOffer" WHERE id = ${offerId} FOR UPDATE`;

    if (lockedOffers.length === 0) {
      return { action: 'IGNORED' as const };
    }
    const offer = lockedOffers[0];

    // Already accepted, rejected, expired, or cancelled — do nothing!
    if (offer.status !== DispatchOfferStatus.PENDING) {
      return { action: 'IGNORED' as const };
    }

    const lockedOrders = await tx.$queryRaw<
      Array<{ id: string; status: OrderStatus; assignedRiderId: string | null }>
    >`SELECT id, status, "assignedRiderId" FROM "Order" WHERE id = ${orderId} FOR UPDATE`;

    if (
      lockedOrders.length === 0 ||
      lockedOrders[0].assignedRiderId !== null ||
      lockedOrders[0].status !== OrderStatus.READY
    ) {
      // Order already assigned or moved past READY — cancel lingering offer safely
      await tx.dispatchOffer.update({
        where: { id: offerId },
        data: { status: DispatchOfferStatus.CANCELLED, respondedAt: new Date() },
      });
      return { action: 'IGNORED' as const };
    }

    await tx.dispatchOffer.update({
      where: { id: offerId },
      data: { status: DispatchOfferStatus.EXPIRED, respondedAt: new Date() },
    });

    const pastOffers = await tx.dispatchOffer.findMany({
      where: {
        orderId,
        status: { in: [DispatchOfferStatus.REJECTED, DispatchOfferStatus.EXPIRED] },
      },
      select: { riderId: true },
    });

    const nextExcluded = Array.from(
      new Set([...excludedRiderIds, ...pastOffers.map((p) => p.riderId), riderId])
    );

    return { action: 'EXPIRED' as const, nextExcluded };
  });

  if (result.action === 'IGNORED') {
    return 'IGNORED_ALREADY_HANDLED';
  }

  await incrementMetric('offers_expired');
  logger.info({ offerId, orderId, riderId }, 'Dispatch offer timed out after 30s; trying next rider');

  await enqueueDispatchJob({
    orderId,
    attempt: 1,
    excludedRiderIds: result.nextExcluded,
    reason: 'OFFER_TIMEOUT',
  });

  return 'EXPIRED_AND_REDISPATCHED';
}
