import { OrderStatus, PaymentStatus, Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import { env } from '../config/env';
import { logger } from '../config/logger';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../utils/errors';
import { verifyWebhookSignature } from '../utils/crypto';
import { toMoney } from '../utils/geo';
import { paymentWebhookPayloadSchema } from '../validators/payment';
import {
  mapWebhookTypeToPaymentStatus,
  paymentProvider,
  shouldTransitionToPlaced,
} from '../integrations/mockPaymentProvider';
import { incrementMetric } from './metricsService';
import { buildTrackingSnapshot } from './orderService';
import { publishOrderTrackingEvent } from '../events/trackingPubSub';
import { AuthUser } from '../types';

export interface ProcessWebhookResult {
  received: boolean;
  duplicate?: boolean;
  event_id: string;
  order_id: string;
  order_status: OrderStatus;
  payment_status: PaymentStatus;
}

/**
 * Verifies X-Signature against the exact raw HTTP request body and processes
 * payment events atomically and idempotently in PostgreSQL.
 */
export async function processPaymentWebhook(
  rawBody: Buffer,
  signatureHeader: string | undefined
): Promise<ProcessWebhookResult> {
  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
    throw new BadRequestError('Webhook raw body is required', 'EMPTY_WEBHOOK_BODY');
  }

  const verification = verifyWebhookSignature(
    rawBody,
    signatureHeader,
    env.PAYMENT_WEBHOOK_SECRET,
    env.WEBHOOK_REPLAY_WINDOW_SECONDS
  );

  if (!verification.valid) {
    logger.warn({ reason: verification.reason }, 'Rejected payment webhook signature verification');
    throw new UnauthorizedError(
      `Webhook signature verification failed: ${verification.reason}`,
      verification.reason === 'TIMESTAMP_OUT_OF_WINDOW'
        ? 'WEBHOOK_TIMESTAMP_EXPIRED'
        : 'INVALID_WEBHOOK_SIGNATURE'
    );
  }

  let jsonPayload: unknown;
  try {
    jsonPayload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new BadRequestError('Webhook body must be valid JSON', 'INVALID_JSON');
  }

  const parsed = paymentWebhookPayloadSchema.safeParse(jsonPayload);
  if (!parsed.success) {
    const message = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new BadRequestError(message, 'INVALID_WEBHOOK_PAYLOAD');
  }

  const event = parsed.data;
  const targetPaymentStatus = mapWebhookTypeToPaymentStatus(event.type);

  const txResult = await prisma.$transaction(async (tx) => {
    // Atomic idempotency check for webhook event ID
    const existingEvent = await tx.webhookEvent.findUnique({
      where: { providerEventId: event.id },
    });

    if (existingEvent) {
      const existingOrder = await tx.order.findUnique({
        where: { id: event.data.order_id },
        select: { status: true, paymentStatus: true },
      });
      return {
        duplicate: true,
        orderStatus: existingOrder?.status ?? OrderStatus.PENDING_PAYMENT,
        paymentStatus: existingOrder?.paymentStatus ?? PaymentStatus.PENDING,
      };
    }

    // Lock the Order row so simultaneous payment events serialize cleanly
    const lockedOrders = await tx.$queryRaw<
      Array<{
        id: string;
        status: OrderStatus;
        paymentStatus: PaymentStatus;
        total: Prisma.Decimal;
      }>
    >`SELECT id, status, "paymentStatus", total FROM "Order" WHERE id = ${event.data.order_id} FOR UPDATE`;

    if (lockedOrders.length === 0) {
      throw new NotFoundError('Order referenced by webhook was not found', 'ORDER_NOT_FOUND');
    }

    const order = lockedOrders[0];
    const expectedAmount = toMoney(order.total);
    const receivedAmount = toMoney(event.data.amount);

    if (Math.abs(expectedAmount - receivedAmount) > 0.009) {
      throw new BadRequestError(
        `Payment amount mismatch: expected ${expectedAmount}, received ${receivedAmount}`,
        'PAYMENT_AMOUNT_MISMATCH'
      );
    }

    // Insert WebhookEvent first to claim unique providerEventId within this transaction
    await tx.webhookEvent.create({
      data: {
        providerEventId: event.id,
        eventType: event.type,
      },
    });

    await tx.payment.create({
      data: {
        orderId: order.id,
        amount: new Prisma.Decimal(receivedAmount.toFixed(2)),
        status: targetPaymentStatus,
        providerEventId: event.id,
      },
    });

    let nextOrderStatus = order.status;
    let nextPaymentStatus = order.paymentStatus;

    if (shouldTransitionToPlaced(order.status, targetPaymentStatus)) {
      nextOrderStatus = OrderStatus.PLACED;
      nextPaymentStatus = PaymentStatus.SUCCEEDED;
      await tx.order.update({
        where: { id: order.id },
        data: { status: nextOrderStatus, paymentStatus: nextPaymentStatus },
      });
      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          previousStatus: order.status,
          newStatus: OrderStatus.PLACED,
          changedBy: 'payment-webhook',
          reason: `Payment succeeded (${event.id})`,
        },
      });
    } else if (
      targetPaymentStatus === PaymentStatus.FAILED &&
      order.paymentStatus !== PaymentStatus.SUCCEEDED
    ) {
      nextPaymentStatus = PaymentStatus.FAILED;
      await tx.order.update({
        where: { id: order.id },
        data: { paymentStatus: nextPaymentStatus },
      });
    }

    return {
      duplicate: false,
      orderStatus: nextOrderStatus,
      paymentStatus: nextPaymentStatus,
    };
  });

  if (txResult.duplicate) {
    await incrementMetric('webhooks_duplicates');
    return {
      received: true,
      duplicate: true,
      event_id: event.id,
      order_id: event.data.order_id,
      order_status: txResult.orderStatus,
      payment_status: txResult.paymentStatus,
    };
  }

  await incrementMetric('webhooks_processed');

  // Notify live SSE subscribers about the status change
  try {
    const snapshot = await buildTrackingSnapshot(event.data.order_id);
    await publishOrderTrackingEvent(event.data.order_id, {
      event: 'status',
      data: snapshot,
    });
  } catch (err) {
    logger.debug({ orderId: event.data.order_id, err: (err as Error).message }, 'SSE notify error after payment');
  }

  return {
    received: true,
    duplicate: false,
    event_id: event.id,
    order_id: event.data.order_id,
    order_status: txResult.orderStatus,
    payment_status: txResult.paymentStatus,
  };
}

/**
 * Convenience helper for the demo frontend so customers can simulate payment
 * without ever exposing PAYMENT_WEBHOOK_SECRET in browser code.
 */
export async function initiateMockPayment(
  orderId: string,
  outcome: 'succeeded' | 'failed',
  user: AuthUser
): Promise<ProcessWebhookResult> {
  if (!env.ENABLE_MOCK_PAYMENT_INITIATE && !env.EVAL_MODE) {
    throw new ForbiddenError('Mock payment initiation is disabled', 'MOCK_PAYMENT_DISABLED');
  }

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, customerId: true, total: true },
  });

  if (!order) {
    throw new NotFoundError('Order not found', 'ORDER_NOT_FOUND');
  }

  if (user.role !== 'ADMIN' && order.customerId !== user.userId) {
    throw new ForbiddenError('You can only pay for your own orders', 'FORBIDDEN');
  }

  const signedEvent = paymentProvider.createSignedWebhookEvent({
    orderId: order.id,
    amount: toMoney(order.total),
    outcome,
  });

  return processPaymentWebhook(
    Buffer.from(signedEvent.rawBody, 'utf8'),
    signedEvent.signatureHeader
  );
}
