import { Router } from 'express';
import { UserRole } from '@prisma/client';
import * as riderController from '../controllers/riderController';
import { authenticate, authorize } from '../middleware/auth';
import { validate } from '../middleware/validate';
import {
  offerParamsSchema,
  riderIdParamSchema,
  updateLocationSchema,
} from '../validators/rider';

const router = Router();

router.get(
  '/:id',
  authenticate,
  authorize(UserRole.RIDER, UserRole.ADMIN),
  validate({ params: riderIdParamSchema }),
  riderController.getProfile
);

router.post(
  '/:id/location',
  authenticate,
  authorize(UserRole.RIDER),
  validate({ params: riderIdParamSchema, body: updateLocationSchema }),
  riderController.postLocation
);

router.get(
  '/:id/offers',
  authenticate,
  authorize(UserRole.RIDER, UserRole.ADMIN),
  validate({ params: riderIdParamSchema }),
  riderController.getOffers
);

router.post(
  '/:id/offers/:offerId/accept',
  authenticate,
  authorize(UserRole.RIDER),
  validate({ params: offerParamsSchema }),
  riderController.acceptOffer
);

router.post(
  '/:id/offers/:offerId/reject',
  authenticate,
  authorize(UserRole.RIDER),
  validate({ params: offerParamsSchema }),
  riderController.rejectOffer
);

router.get(
  '/:id/orders',
  authenticate,
  authorize(UserRole.RIDER, UserRole.ADMIN),
  validate({ params: riderIdParamSchema }),
  riderController.getAssignedOrders
);

export default router;
