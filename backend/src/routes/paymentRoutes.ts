import express, { Router } from 'express';
import * as paymentController from '../controllers/paymentController';
import { authenticate, authorize } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { mockInitiatePaymentSchema } from '../validators/payment';
import { UserRole } from '@prisma/client';

const router = Router();

/**
 * Raw body middleware is intentionally applied ONLY to /webhook BEFORE any
 * JSON parsing so HMAC-SHA256 verification runs over the exact bytes received.
 */
router.post(
  '/webhook',
  express.raw({
    type: ['application/json', 'application/*+json', 'text/plain'],
    limit: '1mb',
  }),
  paymentController.handleWebhook
);

router.post(
  '/mock-initiate',
  express.json({ limit: '64kb' }),
  authenticate,
  authorize(UserRole.CUSTOMER, UserRole.ADMIN),
  validate({ body: mockInitiatePaymentSchema }),
  paymentController.mockInitiate
);

export default router;
