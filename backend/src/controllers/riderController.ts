import { Request, Response } from 'express';
import {
  getActiveOffersForRider,
  getAssignedOrdersForRider,
  getRiderProfile,
  updateRiderLocation,
} from '../services/riderService';
import {
  acceptDispatchOffer,
  rejectDispatchOffer,
} from '../services/dispatchService';
import { asyncHandler } from '../utils/asyncHandler';

export const postLocation = asyncHandler(async (req: Request, res: Response) => {
  const result = await updateRiderLocation(
    req.params.id,
    req.body.latitude,
    req.body.longitude,
    req.user!
  );
  res.status(200).json(result);
});

export const getOffers = asyncHandler(async (req: Request, res: Response) => {
  const result = await getActiveOffersForRider(req.params.id, req.user!);
  res.status(200).json(result);
});

export const acceptOffer = asyncHandler(async (req: Request, res: Response) => {
  const result = await acceptDispatchOffer(req.params.id, req.params.offerId, req.user!);
  res.status(200).json(result);
});

export const rejectOffer = asyncHandler(async (req: Request, res: Response) => {
  const result = await rejectDispatchOffer(req.params.id, req.params.offerId, req.user!);
  res.status(200).json(result);
});

export const getAssignedOrders = asyncHandler(async (req: Request, res: Response) => {
  const result = await getAssignedOrdersForRider(req.params.id, req.user!);
  res.status(200).json(result);
});

export const getProfile = asyncHandler(async (req: Request, res: Response) => {
  const result = await getRiderProfile(req.params.id, req.user!);
  res.status(200).json(result);
});
