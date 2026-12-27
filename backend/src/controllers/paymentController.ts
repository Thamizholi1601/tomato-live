import { Request, Response } from 'express';
import { initiateMockPayment, processPaymentWebhook } from '../services/paymentService';
import { asyncHandler } from '../utils/asyncHandler';

export const handleWebhook = asyncHandler(async (req: Request, res: Response) => {
  const signatureHeader = req.header('X-Signature');
  const rawBody = Buffer.isBuffer(req.body)
    ? req.body
    : Buffer.isBuffer(req.rawBody)
    ? req.rawBody
    : Buffer.alloc(0);

  const result = await processPaymentWebhook(rawBody, signatureHeader);
  res.status(200).json(result);
});

export const mockInitiate = asyncHandler(async (req: Request, res: Response) => {
  const result = await initiateMockPayment(
    req.body.orderId,
    req.body.outcome,
    req.user!
  );
  res.status(200).json(result);
});
