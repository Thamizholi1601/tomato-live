import {
  DispatchOfferStatus,
  OrderStatus,
  Prisma,
  RiderAvailability,
  UserRole,
} from '@prisma/client';
import { prisma } from '../config/prisma';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { AuthUser, TrackingEventPayload } from '../types';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../utils/errors';
import { canonicalJson, sha256Hex } from '../utils/crypto';
import {
  estimateEtaMinutes,
  haversineDistanceKm,
  isLocationFresh,
  toMoney,
} from '../utils/geo';
import { assertRoleCanTransition, isLegalTransition } from '../utils/stateMachine';
import { enqueueDispatchJob } from '../queues/dispatchQueues';
import { publishOrderTrackingEvent } from '../events/trackingPubSub';
import { CreateOrderInput } from '../validators/order';

function serializeOrder(order: {
  id: string;
  customerId: string;
  restaurantId: string;
  assignedRiderId: string | null;
  status: OrderStatus;
  total: Prisma.Decimal;
  paymentStatus: string;
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
  deliveryAddress: string | null;
  readyAt: Date | null;
  acceptedAt: Date | null;
  pickedUpAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  items?: Array<{ id: string; itemName: string; quantity: number; unitPrice: Prisma.Decimal }>;
  restaurant?: { id: string; name: string; latitude: number; longitude: number } | null;
  assignedRider?: {
    id: string;
    latitude: number;
    longitude: number;
    lastLocationAt: Date | null;
    availabilityStatus: RiderAvailability;
    user?: { name: string } | null;
  } | null;
  statusHistory?: Array<{
    id: string;
    previousStatus: OrderStatus | null;
    newStatus: OrderStatus;
    changedBy: string | null;
    reason: string | null;
    changedAt: Date;
  }>;
  payments?: Array<{
    id: string;
    amount: Prisma.Decimal;
    status: string;
    providerEventId: string;
    createdAt: Date;
  }>;
}) {
  return {
    id: order.id,
    customerId: order.customerId,
    restaurantId: order.restaurantId,
    assignedRiderId: order.assignedRiderId,
    status: order.status,
    total: toMoney(order.total),
    paymentStatus: order.paymentStatus,
    deliveryLatitude: order.deliveryLatitude,
    deliveryLongitude: order.deliveryLongitude,
    deliveryAddress: order.deliveryAddress,
    readyAt: order.readyAt,
    acceptedAt: order.acceptedAt,
    pickedUpAt: order.pickedUpAt,
    deliveredAt: order.deliveredAt,
    cancelledAt: order.cancelledAt,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    ...(order.items
      ? {
          items: order.items.map((item) => ({
            id: item.id,
            itemName: item.itemName,
            quantity: item.quantity,
            unitPrice: toMoney(item.unitPrice),
          })),
        }
      : {}),
    ...(order.restaurant ? { restaurant: order.restaurant } : {}),
    ...(order.assignedRider
      ? {
          assignedRider: {
            id: order.assignedRider.id,
            name: order.assignedRider.user?.name ?? undefined,
            latitude: order.assignedRider.latitude,
            longitude: order.assignedRider.longitude,
            lastLocationAt: order.assignedRider.lastLocationAt,
            availabilityStatus: order.assignedRider.availabilityStatus,
          },
        }
      : {}),
    ...(order.statusHistory ? { statusHistory: order.statusHistory } : {}),
    ...(order.payments
      ? {
          payments: order.payments.map((p) => ({
            id: p.id,
            amount: toMoney(p.amount),
            status: p.status,
            providerEventId: p.providerEventId,
            createdAt: p.createdAt,
          })),
        }
      : {}),
  };
}

export async function buildTrackingSnapshot(orderId: string): Promise<TrackingEventPayload> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      restaurant: { select: { latitude: true, longitude: true } },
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
    throw new NotFoundError('Order not found', 'ORDER_NOT_FOUND');
  }

  const rider = order.assignedRider;
  if (!rider) {
    return {
      order_id: order.id,
      rider_id: null,
      latitude: null,
      longitude: null,
      eta_minutes: null,
      distance_km: null,
      status: order.status,
      location_stale: true,
      updated_at: new Date().toISOString(),
    };
  }

  const fresh = isLocationFresh(rider.lastLocationAt, env.RIDER_STALE_SECONDS);
  const hasRealCoords = rider.lastLocationAt !== null;

  if (!hasRealCoords) {
    return {
      order_id: order.id,
      rider_id: rider.id,
      latitude: null,
      longitude: null,
      eta_minutes: null,
      distance_km: null,
      status: order.status,
      location_stale: true,
      updated_at: new Date().toISOString(),
    };
  }

  // Destination is restaurant until PICKED_UP, then customer delivery coordinates (if provided)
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
    order_id: order.id,
    rider_id: rider.id,
    latitude: rider.latitude,
    longitude: rider.longitude,
    eta_minutes: etaMinutes,
    distance_km: distanceKm,
    status: order.status,
    location_stale: !fresh,
    updated_at: (rider.lastLocationAt ?? order.updatedAt).toISOString(),
  };
}

export async function createOrderWithIdempotency(
  customer: AuthUser,
  idempotencyKey: string,
  input: CreateOrderInput
) {
  const restaurantId = input.restaurantId || input.restaurant_id!;
  const normalizedRequestPayload = {
    restaurantId,
    items: input.items.map((item) => ({
      menuItemId: item.menuItemId ?? null,
      itemName: (item.itemName || item.name || '').trim(),
      quantity: item.quantity,
      unitPrice: item.unitPrice ?? item.price ?? null,
    })),
    deliveryLatitude: input.deliveryLatitude ?? null,
    deliveryLongitude: input.deliveryLongitude ?? null,
    deliveryAddress: input.deliveryAddress ?? null,
  };
  const requestHash = sha256Hex(canonicalJson(normalizedRequestPayload));

  // Fast-path idempotency check before resolving menu/items
  const existing = await prisma.idempotencyRecord.findUnique({
    where: {
      key_customerId: {
        key: idempotencyKey,
        customerId: customer.userId,
      },
    },
  });

  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new ConflictError(
        'Idempotency-Key was already used with a different request payload',
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
    return { body: existing.response, statusCode: existing.statusCode, replayed: true };
  }

  // Validate restaurant existence and active status
  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    include: { menuItems: true },
  });

  if (!restaurant || !restaurant.isActive) {
    throw new NotFoundError('Restaurant not found or inactive', 'RESTAURANT_NOT_FOUND');
  }

  // Resolve items and calculate total strictly on the server (never trust client total!)
  const menuById = new Map(restaurant.menuItems.map((m) => [m.id, m]));
  const menuByName = new Map(
    restaurant.menuItems.map((m) => [m.name.toLowerCase(), m])
  );

  const resolvedItems: Array<{ itemName: string; quantity: number; unitPrice: Prisma.Decimal }> = [];
  let serverTotal = new Prisma.Decimal(0);

  for (const rawItem of input.items) {
    let menuMatch = rawItem.menuItemId ? menuById.get(rawItem.menuItemId) : undefined;
    const suppliedName = (rawItem.itemName || rawItem.name || '').trim();
    if (!menuMatch && suppliedName) {
      menuMatch = menuByName.get(suppliedName.toLowerCase());
    }

    if (rawItem.menuItemId && !menuMatch) {
      throw new BadRequestError(
        `Menu item ${rawItem.menuItemId} does not belong to this restaurant`,
        'INVALID_MENU_ITEM'
      );
    }

    if (menuMatch) {
      if (!menuMatch.isAvailable) {
        throw new BadRequestError(
          `Menu item "${menuMatch.name}" is currently unavailable`,
          'ITEM_UNAVAILABLE'
        );
      }
      // Authoritative price from PostgreSQL — ignores any client-supplied unitPrice
      const unitPrice = menuMatch.price;
      resolvedItems.push({
        itemName: menuMatch.name,
        quantity: rawItem.quantity,
        unitPrice,
      });
      serverTotal = serverTotal.add(unitPrice.mul(rawItem.quantity));
    } else {
      const suppliedPrice = rawItem.unitPrice ?? rawItem.price;
      if (suppliedPrice === undefined || !Number.isFinite(suppliedPrice) || suppliedPrice <= 0) {
        throw new BadRequestError(
          `Item "${suppliedName}" is not on the restaurant menu and lacks a valid positive unitPrice`,
          'INVALID_ITEM_PRICE'
        );
      }
      const unitPrice = new Prisma.Decimal(suppliedPrice.toFixed(2));
      resolvedItems.push({
        itemName: suppliedName,
        quantity: rawItem.quantity,
        unitPrice,
      });
      serverTotal = serverTotal.add(unitPrice.mul(rawItem.quantity));
    }
  }

  try {
    const createdOrder = await prisma.$transaction(async (tx) => {
      // Create order in PENDING_PAYMENT; only payment.succeeded webhook transitions it to PLACED
      const order = await tx.order.create({
        data: {
          customerId: customer.userId,
          restaurantId: restaurant.id,
          status: OrderStatus.PENDING_PAYMENT,
          paymentStatus: 'PENDING',
          total: serverTotal,
          deliveryLatitude: input.deliveryLatitude ?? null,
          deliveryLongitude: input.deliveryLongitude ?? null,
          deliveryAddress: input.deliveryAddress ?? null,
          items: {
            create: resolvedItems,
          },
          statusHistory: {
            create: {
              previousStatus: null,
              newStatus: OrderStatus.PENDING_PAYMENT,
              changedBy: customer.userId,
              reason: 'Order created awaiting payment confirmation',
            },
          },
        },
        include: {
          items: true,
          restaurant: { select: { id: true, name: true, latitude: true, longitude: true } },
        },
      });

      const responseBody = serializeOrder(order);

      await tx.idempotencyRecord.create({
        data: {
          key: idempotencyKey,
          customerId: customer.userId,
          requestHash,
          response: JSON.parse(JSON.stringify(responseBody)) as Prisma.InputJsonValue,
          statusCode: 201,
        },
      });

      return responseBody;
    });

    return { body: createdOrder, statusCode: 201, replayed: false };
  } catch (err) {
    // Handle concurrent requests racing with the same Idempotency-Key
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const winner = await prisma.idempotencyRecord.findUnique({
        where: {
          key_customerId: {
            key: idempotencyKey,
            customerId: customer.userId,
          },
        },
      });
      if (winner) {
        if (winner.requestHash !== requestHash) {
          throw new ConflictError(
            'Idempotency-Key was already used with a different request payload',
            'IDEMPOTENCY_KEY_CONFLICT'
          );
        }
        return { body: winner.response, statusCode: winner.statusCode, replayed: true };
      }
    }
    throw err;
  }
}

export async function assertOrderAccess(orderId: string, user: AuthUser): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      restaurant: { select: { userId: true } },
      assignedRider: { select: { userId: true } },
    },
  });

  if (!order) {
    throw new NotFoundError('Order not found', 'ORDER_NOT_FOUND');
  }

  if (user.role === UserRole.ADMIN) return;
  if (user.role === UserRole.CUSTOMER && order.customerId === user.userId) return;
  if (user.role === UserRole.RESTAURANT && order.restaurant.userId === user.userId) return;
  if (user.role === UserRole.RIDER && order.assignedRider?.userId === user.userId) return;

  throw new ForbiddenError('You do not have access to this order', 'ORDER_ACCESS_DENIED');
}

export async function getOrderById(orderId: string, user: AuthUser) {
  await assertOrderAccess(orderId, user);

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      items: true,
      restaurant: { select: { id: true, name: true, latitude: true, longitude: true } },
      assignedRider: {
        select: {
          id: true,
          latitude: true,
          longitude: true,
          lastLocationAt: true,
          availabilityStatus: true,
          user: { select: { name: true } },
        },
      },
      statusHistory: { orderBy: { changedAt: 'asc' } },
      payments: { orderBy: { createdAt: 'desc' } },
    },
  });

  if (!order) {
    throw new NotFoundError('Order not found', 'ORDER_NOT_FOUND');
  }

  return serializeOrder(order);
}

export async function listOrdersForUser(user: AuthUser) {
  let where: Prisma.OrderWhereInput = {};

  if (user.role === UserRole.CUSTOMER) {
    where = { customerId: user.userId };
  } else if (user.role === UserRole.RESTAURANT) {
    where = { restaurant: { userId: user.userId } };
  } else if (user.role === UserRole.RIDER) {
    where = { assignedRider: { userId: user.userId } };
  }
  // ADMIN sees all orders

  const orders = await prisma.order.findMany({
    where,
    include: {
      items: true,
      restaurant: { select: { id: true, name: true, latitude: true, longitude: true } },
      assignedRider: {
        select: {
          id: true,
          latitude: true,
          longitude: true,
          lastLocationAt: true,
          availabilityStatus: true,
          user: { select: { name: true } },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });

  return orders.map(serializeOrder);
}

export async function transitionOrderStatus(
  orderId: string,
  newStatus: OrderStatus,
  user: AuthUser,
  reason?: string
) {
  const updated = await prisma.$transaction(async (tx) => {
    // Row-level lock prevents concurrent illegal state transitions
    const lockedRows = await tx.$queryRaw<
      Array<{
        id: string;
        customerId: string;
        restaurantId: string;
        assignedRiderId: string | null;
        status: OrderStatus;
        paymentStatus: string;
      }>
    >`SELECT id, "customerId", "restaurantId", "assignedRiderId", status, "paymentStatus" FROM "Order" WHERE id = ${orderId} FOR UPDATE`;

    if (lockedRows.length === 0) {
      throw new NotFoundError('Order not found', 'ORDER_NOT_FOUND');
    }

    const lockedOrder = lockedRows[0];

    // Ownership verification inside the transaction
    if (user.role === UserRole.RESTAURANT) {
      const restaurant = await tx.restaurant.findUnique({
        where: { id: lockedOrder.restaurantId },
        select: { userId: true },
      });
      if (!restaurant || restaurant.userId !== user.userId) {
        throw new ForbiddenError('You can only manage orders for your own restaurant');
      }
    } else if (user.role === UserRole.CUSTOMER) {
      if (lockedOrder.customerId !== user.userId) {
        throw new ForbiddenError('You can only manage your own orders');
      }
    } else if (user.role === UserRole.RIDER) {
      if (!lockedOrder.assignedRiderId) {
        throw new ForbiddenError('This order is not assigned to you');
      }
      const rider = await tx.rider.findUnique({
        where: { id: lockedOrder.assignedRiderId },
        select: { userId: true },
      });
      if (!rider || rider.userId !== user.userId) {
        throw new ForbiddenError('Only the assigned rider can update this order status');
      }
    }

    // Strict payment guard: cannot accept before payment succeeds
    if (
      lockedOrder.status === OrderStatus.PENDING_PAYMENT &&
      newStatus === OrderStatus.ACCEPTED
    ) {
      throw new ConflictError(
        'Order cannot be accepted before payment has succeeded',
        'PAYMENT_REQUIRED'
      );
    }

    if (!isLegalTransition(lockedOrder.status, newStatus)) {
      throw new ConflictError(
        `Illegal order transition from ${lockedOrder.status} to ${newStatus}`,
        'ILLEGAL_STATE_TRANSITION'
      );
    }

    assertRoleCanTransition(user.role, lockedOrder.status, newStatus);

    const now = new Date();
    const updateData: Prisma.OrderUpdateInput = { status: newStatus };

    if (newStatus === OrderStatus.ACCEPTED) updateData.acceptedAt = now;
    if (newStatus === OrderStatus.READY) updateData.readyAt = now;
    if (newStatus === OrderStatus.PICKED_UP) updateData.pickedUpAt = now;
    if (newStatus === OrderStatus.DELIVERED) updateData.deliveredAt = now;
    if (newStatus === OrderStatus.CANCELLED) updateData.cancelledAt = now;

    const order = await tx.order.update({
      where: { id: orderId },
      data: updateData,
      include: {
        items: true,
        restaurant: { select: { id: true, name: true, latitude: true, longitude: true } },
        assignedRider: {
          select: {
            id: true,
            latitude: true,
            longitude: true,
            lastLocationAt: true,
            availabilityStatus: true,
            user: { select: { name: true } },
          },
        },
        statusHistory: { orderBy: { changedAt: 'asc' } },
      },
    });

    await tx.orderStatusHistory.create({
      data: {
        orderId,
        previousStatus: lockedOrder.status,
        newStatus,
        changedBy: user.userId,
        reason: reason ?? null,
      },
    });

    // Release rider capacity atomically on DELIVERED or CANCELLED (if assigned)
    if (
      (newStatus === OrderStatus.DELIVERED || newStatus === OrderStatus.CANCELLED) &&
      lockedOrder.assignedRiderId
    ) {
      await tx.$executeRaw`
        UPDATE "Rider"
        SET
          "activeOrderCount" = GREATEST(0, "activeOrderCount" - 1),
          "availabilityStatus" = CASE
            WHEN "availabilityStatus" = 'BUSY'::"RiderAvailability"
              AND GREATEST(0, "activeOrderCount" - 1) < "capacity"
              AND "lastLocationAt" IS NOT NULL
              AND "lastLocationAt" >= NOW() - make_interval(secs => ${env.RIDER_STALE_SECONDS})
            THEN 'ONLINE'::"RiderAvailability"
            ELSE "availabilityStatus"
          END,
          "updatedAt" = NOW()
        WHERE id = ${lockedOrder.assignedRiderId}
      `;
    }

    // Cancel any lingering pending dispatch offers when order is cancelled
    if (newStatus === OrderStatus.CANCELLED) {
      await tx.dispatchOffer.updateMany({
        where: { orderId, status: DispatchOfferStatus.PENDING },
        data: { status: DispatchOfferStatus.CANCELLED, respondedAt: now },
      });
    }

    return order;
  });

  // Publish live tracking status event (non-blocking)
  try {
    const snapshot = await buildTrackingSnapshot(orderId);
    await publishOrderTrackingEvent(orderId, { event: 'status', data: snapshot });
  } catch (err) {
    logger.debug({ orderId, err: (err as Error).message }, 'Failed to publish status tracking event');
  }

  // Enqueue asynchronous dispatch AFTER DB commit — NEVER run dispatch synchronously inside HTTP!
  if (newStatus === OrderStatus.READY && !updated.assignedRiderId) {
    await enqueueDispatchJob({
      orderId,
      attempt: 1,
      excludedRiderIds: [],
      reason: 'ORDER_READY',
    });
  }

  return serializeOrder(updated);
}
