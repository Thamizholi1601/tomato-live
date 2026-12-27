import { Router } from 'express';
import { UserRole } from '@prisma/client';
import * as orderController from '../controllers/orderController';
import { authenticate, authenticateSSE, authorize } from '../middleware/auth';
import { validate } from '../middleware/validate';
import {
  createOrderSchema,
  orderIdParamSchema,
  updateOrderStatusSchema,
} from '../validators/order';

const router = Router();

router.post(
  '/',
  authenticate,
  authorize(UserRole.CUSTOMER),
  validate({ body: createOrderSchema }),
  orderController.createOrder
);

router.get('/', authenticate, orderController.listOrders);

router.get(
  '/:id',
  authenticate,
  validate({ params: orderIdParamSchema }),
  orderController.getOrder
);

router.post(
  '/:id/status',
  authenticate,
  validate({ params: orderIdParamSchema, body: updateOrderStatusSchema }),
  orderController.updateOrderStatus
);

router.get(
  '/:id/track',
  authenticateSSE,
  validate({ params: orderIdParamSchema }),
  orderController.trackOrderSSE
);

export default router;
