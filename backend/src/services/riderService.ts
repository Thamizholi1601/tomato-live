import { DispatchOfferStatus, OrderStatus, RiderAvailability } from '@prisma/client';
import { prisma } from '../config/prisma';
import { env } from '../config/env';
import {
  REDIS_GEO_KEY,
  RIDER_HEARTBEAT_PREFIX,
  redisClient,
} from '../config/redis';
import { logger } from '../config/logger';
import { AuthUser } from '../types';
import { ForbiddenError, NotFoundError } from '../utils/errors';
import { estimateEtaMinutes, haversineDistanceKm, toMoney } from '../utils/geo';
import { publishOrderTrackingEvent } from '../events/trackingPubSub';
import { incrementMetric } from './metricsService';

export async function assertRiderOwnership(riderId: string, user: AuthUser) {
  const rider = await prisma.rider.findUnique({
    where: { id: riderId },
    select: {
      id: true,
      userId: true,
      capacity: true,
      activeOrderCount: true,
      availabilityStatus: true,
      latitude: true,
      longitude: true,
      lastLocationAt: true,
    },
  });

  if (!rider) {
    throw new NotFoundError('Rider not found', 'RIDER_NOT_FOUND');
  }

  if (user.role !== 'ADMIN' && rider.userId !== user.userId) {
    throw new ForbiddenError('You can only access or modify your own rider resource', 'RIDER_ACCESS_DENIED');
  }

  return rider;
}

/**
 * Updates rider location in both Redis GEO (fast nearby lookup) and PostgreSQL (authoritative state).
 * Uses time-based sampling so 5-second location pings do not flood the RiderLocation history table.
 */
export async function updateRiderLocation(
  riderId: string,
  latitude: number,
  longitude: number,
  user: AuthUser
) {
  const existing = await prisma.rider.findUnique({
    where: { id: riderId },
    select: {
      id: true,
      userId: true,
      latitude: true,
      longitude: true,
      capacity: true,
      activeOrderCount: true,
      lastLocationAt: true,
    },
  });

  if (!existing) {
    throw new NotFoundError('Rider not found', 'RIDER_NOT_FOUND');
  }

  // Strictly only the authenticated rider can update their own location
  if (existing.userId !== user.userId) {
    throw new ForbiddenError('Only the authenticated rider can update their own location', 'RIDER_ACCESS_DENIED');
  }

  const now = new Date();
  const nextStatus =
    existing.activeOrderCount >= existing.capacity
      ? RiderAvailability.BUSY
      : RiderAvailability.ONLINE;

  const updated = await prisma.rider.update({
    where: { id: riderId },
    data: {
      latitude,
      longitude,
      lastLocationAt: now,
      availabilityStatus: nextStatus,
    },
  });

  // Update Redis GEO index and heartbeat TTL key
  try {
    await redisClient
      .multi()
      .geoadd(REDIS_GEO_KEY, longitude, latitude, riderId)
      .set(`${RIDER_HEARTBEAT_PREFIX}${riderId}`, now.toISOString(), 'EX', env.RIDER_STALE_SECONDS)
      .exec();
  } catch (err) {
    logger.warn({ riderId, err: (err as Error).message }, 'Failed to update Redis GEO for rider');
  }

  // Sample history writes: record at most once every LOCATION_HISTORY_MIN_INTERVAL_SECONDS
  // OR if the rider moved more than 50 meters (0.05 km).
  const shouldRecordHistory =
    !existing.lastLocationAt ||
    now.getTime() - existing.lastLocationAt.getTime() >=
      env.LOCATION_HISTORY_MIN_INTERVAL_SECONDS * 1000 ||
    haversineDistanceKm(existing.latitude, existing.longitude, latitude, longitude) >= 0.05;

  if (shouldRecordHistory) {
    await prisma.riderLocation.create({
      data: {
        riderId,
        latitude,
        longitude,
        recordedAt: now,
      },
    });
  }

  // Publish real-time location + freshly computed ETA to all active assigned orders
  const activeOrders = await prisma.order.findMany({
    where: {
      assignedRiderId: riderId,
      status: { in: [OrderStatus.READY, OrderStatus.PICKED_UP] },
    },
    include: {
      restaurant: { select: { latitude: true, longitude: true } },
    },
  });

  await Promise.all(
    activeOrders.map(async (order) => {
      const destLat =
        order.status === OrderStatus.PICKED_UP && order.deliveryLatitude !== null
          ? order.deliveryLatitude
          : order.restaurant.latitude;
      const destLng =
        order.status === OrderStatus.PICKED_UP && order.deliveryLongitude !== null
          ? order.deliveryLongitude
          : order.restaurant.longitude;

      const distanceKm = haversineDistanceKm(latitude, longitude, destLat, destLng);
      const etaMinutes = estimateEtaMinutes(distanceKm, env.AVG_RIDER_SPEED_KMH, {
        includePickupBuffer: order.status === OrderStatus.READY,
      });

      await publishOrderTrackingEvent(order.id, {
        event: 'location',
        data: {
          order_id: order.id,
          rider_id: riderId,
          latitude,
          longitude,
          eta_minutes: etaMinutes,
          distance_km: distanceKm,
          status: order.status,
          location_stale: false,
          updated_at: now.toISOString(),
        },
      });
    })
  );

  return {
    id: updated.id,
    latitude: updated.latitude,
    longitude: updated.longitude,
    availabilityStatus: updated.availabilityStatus,
    activeOrderCount: updated.activeOrderCount,
    capacity: updated.capacity,
    lastLocationAt: updated.lastLocationAt,
  };
}

/**
 * Required evaluation endpoint helper: GET /api/riders/:id/offers
 * Returns only valid, non-expired PENDING offers belonging to the rider.
 */
export async function getActiveOffersForRider(riderId: string, user: AuthUser) {
  await assertRiderOwnership(riderId, user);

  const now = new Date();
  const offers = await prisma.dispatchOffer.findMany({
    where: {
      riderId,
      status: DispatchOfferStatus.PENDING,
      expiresAt: { gt: now },
    },
    include: {
      order: {
        select: {
          id: true,
          status: true,
          total: true,
          restaurant: { select: { name: true, latitude: true, longitude: true } },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  return {
    offers: offers.map((offer) => ({
      offer_id: offer.id,
      order_id: offer.orderId,
      status: offer.status,
      expires_at: offer.expiresAt.toISOString(),
      distance_km: offer.distanceKm,
      order_total: toMoney(offer.order.total),
      restaurant_name: offer.order.restaurant.name,
    })),
  };
}

export async function getAssignedOrdersForRider(riderId: string, user: AuthUser) {
  await assertRiderOwnership(riderId, user);

  const orders = await prisma.order.findMany({
    where: {
      assignedRiderId: riderId,
      status: { in: [OrderStatus.READY, OrderStatus.PICKED_UP, OrderStatus.DELIVERED] },
    },
    include: {
      items: true,
      restaurant: { select: { id: true, name: true, latitude: true, longitude: true } },
    },
    orderBy: { updatedAt: 'desc' },
    take: 50,
  });

  return {
    orders: orders.map((o) => ({
      id: o.id,
      status: o.status,
      total: toMoney(o.total),
      restaurant: o.restaurant,
      deliveryAddress: o.deliveryAddress,
      deliveryLatitude: o.deliveryLatitude,
      deliveryLongitude: o.deliveryLongitude,
      items: o.items.map((i) => ({
        id: i.id,
        itemName: i.itemName,
        quantity: i.quantity,
        unitPrice: toMoney(i.unitPrice),
      })),
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
    })),
  };
}

export async function getRiderProfile(riderId: string, user: AuthUser) {
  return assertRiderOwnership(riderId, user);
}

/**
 * Queries Redis GEOSEARCH to find nearby riders ordered by ascending distance.
 * Falls back cleanly to a PostgreSQL bounding-box query if Redis GEO is empty/unavailable.
 */
export async function findNearbyRiderCandidates(
  latitude: number,
  longitude: number,
  radiusKm: number,
  limit = 50
): Promise<Array<{ riderId: string; distanceKm: number }>> {
  try {
    const raw = (await redisClient.call(
      'GEOSEARCH',
      REDIS_GEO_KEY,
      'FROMLONLAT',
      String(longitude),
      String(latitude),
      'BYRADIUS',
      String(radiusKm),
      'km',
      'ASC',
      'COUNT',
      String(limit),
      'WITHDIST'
    )) as Array<[string, string]>;

    if (Array.isArray(raw) && raw.length > 0) {
      return raw.map(([riderId, distStr]) => ({
        riderId,
        distanceKm: Number(Number(distStr).toFixed(3)),
      }));
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Redis GEOSEARCH failed; falling back to PostgreSQL distance scan');
  }

  // Fallback keeps dispatch resilient during transient Redis hiccups
  const staleCutoff = new Date(Date.now() - env.RIDER_STALE_SECONDS * 1000);
  const riders = await prisma.rider.findMany({
    where: {
      availabilityStatus: RiderAvailability.ONLINE,
      lastLocationAt: { gte: staleCutoff },
    },
    select: { id: true, latitude: true, longitude: true, activeOrderCount: true, capacity: true },
  });

  return riders
    .filter((r) => r.activeOrderCount < r.capacity)
    .map((r) => ({
      riderId: r.id,
      distanceKm: haversineDistanceKm(latitude, longitude, r.latitude, r.longitude),
    }))
    .filter((r) => r.distanceKm <= radiusKm)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, limit);
}

/**
 * Background sweeper: marks riders silent for more than RIDER_STALE_SECONDS (60s)
 * as OFFLINE in PostgreSQL and removes them from Redis GEO.
 */
export async function markStaleRidersOffline(): Promise<number> {
  const cutoff = new Date(Date.now() - env.RIDER_STALE_SECONDS * 1000);

  const staleRiders = await prisma.rider.findMany({
    where: {
      availabilityStatus: { in: [RiderAvailability.ONLINE, RiderAvailability.BUSY] },
      OR: [{ lastLocationAt: null }, { lastLocationAt: { lt: cutoff } }],
    },
    select: { id: true },
  });

  if (staleRiders.length === 0) {
    return 0;
  }

  const ids = staleRiders.map((r) => r.id);

  await prisma.rider.updateMany({
    where: { id: { in: ids } },
    data: { availabilityStatus: RiderAvailability.OFFLINE },
  });

  try {
    await redisClient.zrem(REDIS_GEO_KEY, ...ids);
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Failed to remove stale riders from Redis GEO');
  }

  await incrementMetric('riders_marked_offline', ids.length);
  logger.info({ count: ids.length }, 'Marked stale riders OFFLINE');
  return ids.length;
}

/** Retention job: prunes RiderLocation history older than LOCATION_HISTORY_RETENTION_HOURS. */
export async function pruneOldRiderLocations(): Promise<number> {
  const cutoff = new Date(Date.now() - env.LOCATION_HISTORY_RETENTION_HOURS * 60 * 60 * 1000);
  const result = await prisma.riderLocation.deleteMany({
    where: { recordedAt: { lt: cutoff } },
  });
  if (result.count > 0) {
    logger.info({ deleted: result.count }, 'Pruned old RiderLocation history records');
  }
  return result.count;
}
