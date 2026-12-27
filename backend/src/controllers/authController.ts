import { Request, Response } from 'express';
import { getCurrentUserProfile, loginUser, registerUser } from '../services/authService';
import { asyncHandler } from '../utils/asyncHandler';

export const register = asyncHandler(async (req: Request, res: Response) => {
  const result = await registerUser(req.body);
  res.status(201).json(result);
});

export const login = asyncHandler(async (req: Request, res: Response) => {
  const result = await loginUser(req.body);
  res.status(200).json(result);
});

export const me = asyncHandler(async (req: Request, res: Response) => {
  const profile = await getCurrentUserProfile(req.user!.userId);
  res.status(200).json(profile);
});
