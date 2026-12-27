import { z } from 'zod';

export const paymentWebhookPayloadSchema = z.object({
  id: z.string().trim().min(1).max(200),
  type: z.enum(['payment.succeeded', 'payment.failed']),
  data: z.object({
    order_id: z.string().uuid('data.order_id must be a valid UUID'),
    amount: z.number().positive().finite(),
  }),
});

export const mockInitiatePaymentSchema = z.object({
  orderId: z.string().uuid('orderId must be a valid UUID'),
  outcome: z.enum(['succeeded', 'failed']).default('succeeded'),
});

export type PaymentWebhookPayload = z.infer<typeof paymentWebhookPayloadSchema>;
export type MockInitiatePaymentInput = z.infer<typeof mockInitiatePaymentSchema>;
