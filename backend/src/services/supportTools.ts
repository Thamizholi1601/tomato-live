import { DispatchOfferStatus, OrderStatus, PaymentStatus } from '@prisma/client';
import { prisma } from '../config/prisma';
import { env } from '../config/env';
import {
  estimateEtaMinutes,
  getLocationAgeSeconds,
  haversineDistanceKm,
  isLocationFresh,
  toMoney,
} from '../utils/geo';

export type DelayReasonCode =
  | 'PAYMENT_DELAY'
  | 'RESTAURANT_PREPARATION_DELAY'
  | 'RIDER_UNAVAILABLE'
  | 'DISPATCH_DELAY'
  | 'RIDER_MOVEMENT_DELAY'
  | 'UNKNOWN';

/**
 * Tool 1: get_order_status
 * Fetches authoritative order status, payment status, items, and timestamps from PostgreSQL.
 */
export async function get_order_status(args: { orderId: string }) {
  const order = await prisma.order.findUnique({
    where: { id: args.orderId },
    include: {
      restaurant: { select: { name: true } },
      items: { select: { itemName: true, quantity: true, unitPrice: true } },
    },
  });

  if (!order) {
    return { found: false, order_id: args.orderId };
  }

  return {
    found: true,
    order_id: order.id,
    status: order.status,
    payment_status: order.paymentStatus,
    total: toMoney(order.total),
    restaurant_name: order.restaurant.name,
    assigned_rider_id: order.assignedRiderId,
    items: order.items.map((i) => ({
      item_name: i.itemName,
      quantity: i.quantity,
      unit_price: toMoney(i.unitPrice),
    })),
    timestamps: {
      created_at: order.createdAt.toISOString(),
      accepted_at: order.acceptedAt?.toISOString() ?? null,
      ready_at: order.readyAt?.toISOString() ?? null,
      picked_up_at: order.pickedUpAt?.toISOString() ?? null,
      delivered_at: order.deliveredAt?.toISOString() ?? null,
      cancelled_at: order.cancelledAt?.toISOString() ?? null,
    },
  };
}

/**
 * Tool 2: get_order_tracking
 * Fetches latest REAL rider coordinates and calculates ETA honestly.
 * Never fabricates coordinates or ETA when rider location is missing or stale.
 */
export async function get_order_tracking(args: { orderId: string }) {
  const order = await prisma.order.findUnique({
    where: { id: args.orderId },
    include: {
      restaurant: { select: { name: true, latitude: true, longitude: true } },
      assignedRider: {
        select: {
          id: true,
          latitude: true,
          longitude: true,
          lastLocationAt: true,
          availabilityStatus: true,
        },
      },
    },
  });

  if (!order) {
    return { found: false, available: false, order_id: args.orderId, reason: 'Order not found' };
  }

  if (!order.assignedRider) {
    return {
      found: true,
      available: false,
      order_id: order.id,
      status: order.status,
      rider_id: null,
      latitude: null,
      longitude: null,
      eta_minutes: null,
      distance_km: null,
      reason: 'No rider has been assigned to this order yet',
    };
  }

  const rider = order.assignedRider;
  if (!rider.lastLocationAt) {
    return {
      found: true,
      available: false,
      order_id: order.id,
      status: order.status,
      rider_id: rider.id,
      latitude: null,
      longitude: null,
      eta_minutes: null,
      distance_km: null,
      reason: 'Rider has not reported a GPS location yet',
    };
  }

  const ageSeconds = getLocationAgeSeconds(rider.lastLocationAt);
  const fresh = isLocationFresh(rider.lastLocationAt, env.RIDER_STALE_SECONDS);

  const destLat =
    order.status === OrderStatus.PICKED_UP && order.deliveryLatitude !== null
      ? order.deliveryLatitude
      : order.restaurant.latitude;
  const destLng =
    order.status === OrderStatus.PICKED_UP && order.deliveryLongitude !== null
      ? order.deliveryLongitude
      : order.restaurant.longitude;

  const distanceKm = haversineDistanceKm(rider.latitude, rider.longitude, destLat, destLng);
  const etaMinutes =
    order.status === OrderStatus.DELIVERED || order.status === OrderStatus.CANCELLED
      ? 0
      : fresh
      ? estimateEtaMinutes(distanceKm, env.AVG_RIDER_SPEED_KMH, {
          includePickupBuffer: order.status === OrderStatus.READY,
        })
      : null;

  return {
    found: true,
    available: true,
    order_id: order.id,
    status: order.status,
    rider_id: rider.id,
    rider_availability: rider.availabilityStatus,
    latitude: rider.latitude,
    longitude: rider.longitude,
    location_fresh: fresh,
    location_age_seconds: ageSeconds,
    last_location_at: rider.lastLocationAt.toISOString(),
    distance_km: distanceKm,
    eta_minutes: etaMinutes,
    reason: fresh
      ? null
      : `Rider location is stale (last updated ${ageSeconds}s ago); ETA unavailable until next ping`,
  };
}

/**
 * Tool 3: classify_delay_reason
 * Analyzes actual order timestamps, dispatch offers, payment status, and rider freshness.
 * Reports supporting facts and avoids claiming unverified causes as certain.
 */
export async function classify_delay_reason(args: { orderId: string }) {
  const order = await prisma.order.findUnique({
    where: { id: args.orderId },
    include: {
      dispatchOffers: { orderBy: { createdAt: 'asc' } },
      assignedRider: {
        select: { id: true, lastLocationAt: true, availabilityStatus: true },
      },
    },
  });

  if (!order) {
    return {
      found: false,
      reason: 'UNKNOWN' as DelayReasonCode,
      confidence: 'low',
      facts: ['Order record was not found in the database.'],
    };
  }

  const now = Date.now();
  const facts: string[] = [];
  const minutesSince = (date: Date | null) =>
    date ? Number(((now - date.getTime()) / 60_000).toFixed(1)) : null;

  const createdMinAgo = minutesSince(order.createdAt) ?? 0;
  facts.push(`Order is currently in ${order.status} status (payment: ${order.paymentStatus}), created ${createdMinAgo} min ago.`);

  // 1. Payment delay
  if (order.status === OrderStatus.PENDING_PAYMENT || order.paymentStatus === PaymentStatus.FAILED) {
    if (order.paymentStatus === PaymentStatus.FAILED) {
      facts.push('The latest payment attempt failed, so the order cannot proceed to restaurant acceptance.');
    } else {
      facts.push(`Payment has been pending for ${createdMinAgo} min; restaurants can only accept paid orders.`);
    }
    return {
      found: true,
      reason: 'PAYMENT_DELAY' as DelayReasonCode,
      confidence: 'high',
      facts,
      note: 'Based on authoritative payment status recorded in PostgreSQL.',
    };
  }

  // 2. Delivered or cancelled — not actively delayed
  if (order.status === OrderStatus.DELIVERED || order.status === OrderStatus.CANCELLED) {
    facts.push(`Order has already reached terminal status ${order.status}.`);
    return {
      found: true,
      reason: 'UNKNOWN' as DelayReasonCode,
      confidence: 'high',
      facts,
      note: 'Order is no longer in progress.',
    };
  }

  // 3. Restaurant preparation delay
  if (order.status === OrderStatus.PLACED) {
    facts.push(`Order has waited ${createdMinAgo} min for restaurant acceptance.`);
    if (createdMinAgo >= 5) {
      return {
        found: true,
        reason: 'RESTAURANT_PREPARATION_DELAY' as DelayReasonCode,
        confidence: 'medium',
        facts,
        note: 'Possible delay awaiting restaurant confirmation; exact kitchen cause is not recorded.',
      };
    }
  }

  if (order.status === OrderStatus.ACCEPTED && order.acceptedAt) {
    const prepMin = minutesSince(order.acceptedAt) ?? 0;
    facts.push(`Restaurant accepted the order ${prepMin} min ago and has not marked it READY yet.`);
    if (prepMin >= 15) {
      return {
        found: true,
        reason: 'RESTAURANT_PREPARATION_DELAY' as DelayReasonCode,
        confidence: 'medium',
        facts,
        note: 'Based on time elapsed since acceptance; kitchen-side details are unavailable.',
      };
    }
  }

  // 4. Rider unavailable / dispatch delay when READY without rider
  if (order.status === OrderStatus.READY && !order.assignedRiderId) {
    const readyMin = minutesSince(order.readyAt) ?? 0;
    const totalOffers = order.dispatchOffers.length;
    const expiredOffers = order.dispatchOffers.filter((o) => o.status === DispatchOfferStatus.EXPIRED).length;
    const rejectedOffers = order.dispatchOffers.filter((o) => o.status === DispatchOfferStatus.REJECTED).length;
    const pendingOffers = order.dispatchOffers.filter((o) => o.status === DispatchOfferStatus.PENDING).length;

    facts.push(
      `Order has been READY for ${readyMin} min without an assigned rider. Dispatch offers: ${totalOffers} total (${expiredOffers} expired, ${rejectedOffers} rejected, ${pendingOffers} pending).`
    );

    if (totalOffers === 0) {
      return {
        found: true,
        reason: 'RIDER_UNAVAILABLE' as DelayReasonCode,
        confidence: 'medium',
        facts,
        note: 'No dispatch offer has been created yet, which commonly occurs when no eligible online rider is nearby.',
      };
    }

    if (expiredOffers > 0 || rejectedOffers > 0) {
      return {
        found: true,
        reason: 'DISPATCH_DELAY' as DelayReasonCode,
        confidence: 'high',
        facts,
        note: 'Offer timeouts or rejections have prolonged rider assignment.',
      };
    }

    return {
      found: true,
      reason: 'DISPATCH_DELAY' as DelayReasonCode,
      confidence: 'medium',
      facts,
      note: 'A dispatch offer is currently awaiting rider response.',
    };
  }

  // 5. Rider movement / stale location delay when assigned
  if (
    order.assignedRider &&
    (order.status === OrderStatus.READY || order.status === OrderStatus.PICKED_UP)
  ) {
    const fresh = isLocationFresh(order.assignedRider.lastLocationAt, env.RIDER_STALE_SECONDS);
    const ageSeconds = getLocationAgeSeconds(order.assignedRider.lastLocationAt);
    facts.push(
      fresh
        ? `Assigned rider ${order.assignedRider.id} is reporting fresh locations (last ping ${ageSeconds}s ago).`
        : `Assigned rider ${order.assignedRider.id} location is stale or missing (${ageSeconds ?? 'never'}s ago).`
    );

    if (!fresh) {
      return {
        found: true,
        reason: 'RIDER_MOVEMENT_DELAY' as DelayReasonCode,
        confidence: 'medium',
        facts,
        note: 'Rider location pings have paused beyond the 60-second threshold; exact road cause is unknown.',
      };
    }

    if (order.status === OrderStatus.PICKED_UP && order.pickedUpAt) {
      const transitMin = minutesSince(order.pickedUpAt) ?? 0;
      facts.push(`Order was picked up ${transitMin} min ago and is currently in transit.`);
      if (transitMin >= 25) {
        return {
          found: true,
          reason: 'RIDER_MOVEMENT_DELAY' as DelayReasonCode,
          confidence: 'medium',
          facts,
          note: 'Transit duration is elevated, though traffic or routing causes are not directly observable.',
        };
      }
    }
  }

  return {
    found: true,
    reason: 'UNKNOWN' as DelayReasonCode,
    confidence: 'low',
    facts,
    note: 'Available database records do not indicate an abnormal delay beyond normal fulfillment.',
  };
}

export const SUPPORT_TOOL_DEFINITIONS = [
  {
    type: 'function' as const,
    function: {
      name: 'get_order_status',
      description: 'Fetch the actual order status, payment status, items, and timestamps from PostgreSQL.',
      parameters: {
        type: 'object',
        properties: {
          orderId: { type: 'string', description: 'The UUID of the order.' },
        },
        required: ['orderId'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_order_tracking',
      description: 'Fetch the latest real rider coordinates and live ETA for the order.',
      parameters: {
        type: 'object',
        properties: {
          orderId: { type: 'string', description: 'The UUID of the order.' },
        },
        required: ['orderId'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'classify_delay_reason',
      description: 'Analyze real timestamps, dispatch offers, payment status, and rider freshness to classify any delay reason.',
      parameters: {
        type: 'object',
        properties: {
          orderId: { type: 'string', description: 'The UUID of the order.' },
        },
        required: ['orderId'],
      },
    },
  },
];

export async function executeSupportTool(
  toolName: string,
  orderId: string
): Promise<unknown> {
  switch (toolName) {
    case 'get_order_status':
      return get_order_status({ orderId });
    case 'get_order_tracking':
      return get_order_tracking({ orderId });
    case 'classify_delay_reason':
      return classify_delay_reason({ orderId });
    default:
      return { error: `Unknown tool: ${toolName}` };
  }
}
