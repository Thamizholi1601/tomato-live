import { OrderStatus, PaymentStatus } from '@prisma/client';
import crypto from 'crypto';
import { env } from '../config/env';
import { generateWebhookSignature } from '../utils/crypto';

export interface PaymentEventResult {
  eventId: string;
  rawBody: string;
  signatureHeader: string;
  type: 'payment.succeeded' | 'payment.failed';
  orderId: string;
  amount: number;
}

export interface PaymentProvider {
  createSignedWebhookEvent(params: {
    orderId: string;
    amount: number;
    outcome: 'succeeded' | 'failed';
  }): PaymentEventResult;
}

/**
 * Mock payment provider used for local development and demo UI flows.
 * Signs payloads with the server-side PAYMENT_WEBHOOK_SECRET so the secret
 * is NEVER exposed to frontend code.
 */
export class MockPaymentProvider implements PaymentProvider {
  createSignedWebhookEvent(params: {
    orderId: string;
    amount: number;
    outcome: 'succeeded' | 'failed';
  }): PaymentEventResult {
    const eventId = `evt_mock_${crypto.randomUUID()}`;
    const type = params.outcome === 'succeeded' ? 'payment.succeeded' : 'payment.failed';
    const rawBody = JSON.stringify({
      id: eventId,
      type,
      data: {
        order_id: params.orderId,
        amount: params.amount,
      },
    });

    const { header } = generateWebhookSignature(env.PAYMENT_WEBHOOK_SECRET, rawBody);

    return {
      eventId,
      rawBody,
      signatureHeader: header,
      type,
      orderId: params.orderId,
      amount: params.amount,
    };
  }
}

export const paymentProvider: PaymentProvider = new MockPaymentProvider();

export function mapWebhookTypeToPaymentStatus(type: 'payment.succeeded' | 'payment.failed'): PaymentStatus {
  return type === 'payment.succeeded' ? PaymentStatus.SUCCEEDED : PaymentStatus.FAILED;
}

export function shouldTransitionToPlaced(
  currentStatus: OrderStatus,
  paymentStatus: PaymentStatus
): boolean {
  return paymentStatus === PaymentStatus.SUCCEEDED && currentStatus === OrderStatus.PENDING_PAYMENT;
}
