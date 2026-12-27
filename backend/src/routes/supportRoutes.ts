import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { UserRole } from '@prisma/client';
import { authenticate, authorize } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { askSupport } from '../services/supportService';
import { asyncHandler } from '../utils/asyncHandler';

const askSchema = z
  .object({
    orderId: z.string().uuid().optional(),
    order_id: z.string().uuid().optional(),
    question: z.string().trim().min(2).max(1000),
  })
  .refine((d) => Boolean(d.orderId || d.order_id), {
    message: 'orderId is required',
  });

const router = Router();

router.post(
  '/ask',
  authenticate,
  authorize(UserRole.CUSTOMER, UserRole.ADMIN),
  validate({ body: askSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const orderId = req.body.orderId || req.body.order_id;
    const result = await askSupport(orderId, req.body.question, req.user!);
    res.status(200).json(result);
  })
);

export default router;
