import { Router, Request, Response } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { RiderAvailability, UserRole } from '@prisma/client';
import { prisma } from '../config/prisma';
import { env } from '../config/env';
import {
  REDIS_GEO_KEY,
  RIDER_HEARTBEAT_PREFIX,
  redisClient,
} from '../config/redis';
import { signAuthToken } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../utils/asyncHandler';
import { logger } from '../config/logger';

const evalActorsSchema = z.object({
  riders: z.number().int().min(0).max(500).default(10),
  restaurants: z.number().int().min(0).max(100).default(2),
  customers: z.number().int().min(0).max(500).default(5),
  near: z
    .object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    })
    .default({ lat: 13.0827, lng: 80.2707 }),
  rider_capacity: z.number().int().min(1).max(20).default(2),
});

const router = Router();

/**
 * REQUIRED EVALUATION ENDPOINT: POST /api/eval/actors
 * Mounted ONLY when EVAL_MODE=true.
 * Creates real database records, working JWTs, and registers riders in Redis GEO near `near`.
 */
router.post(
  '/actors',
  validate({ body: evalActorsSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { riders: riderCount, restaurants: restaurantCount, customers: customerCount, near, rider_capacity } = req.body;
    const runTag = crypto.randomBytes(4).toString('hex');
    const now = new Date();
    // Use low salt rounds only for ephemeral eval actor generation speed if many actors are requested
    const sharedPasswordHash = await bcrypt.hash(`eval-${runTag}`, Math.min(env.BCRYPT_SALT_ROUNDS, 8));

    const ridersOut: Array<{ id: string; token: string; capacity: number }> = [];
    const restaurantsOut: Array<{ id: string; token: string }> = [];
    const customersOut: Array<{ id: string; token: string }> = [];

    const geoMulti = redisClient.multi();

    for (let i = 0; i < riderCount; i++) {
      // Spread riders cleanly within ~0.1–1.2 km around `near`
      const angle = (i / Math.max(riderCount, 1)) * 2 * Math.PI;
      const offsetKm = 0.1 + ((i % 10) * 0.1);
      const lat = near.lat + (offsetKm / 111) * Math.cos(angle);
      const lng = near.lng + (offsetKm / (111 * Math.max(Math.cos((near.lat * Math.PI) / 180), 0.1))) * Math.sin(angle);

      const email = `eval-rider-${runTag}-${i}@tomatolive.eval`;
      const user = await prisma.user.create({
        data: {
          name: `Eval Rider ${i + 1}`,
          email,
          passwordHash: sharedPasswordHash,
          role: UserRole.RIDER,
        },
      });

      const rider = await prisma.rider.create({
        data: {
          userId: user.id,
          latitude: lat,
          longitude: lng,
          capacity: rider_capacity,
          activeOrderCount: 0,
          availabilityStatus: RiderAvailability.ONLINE,
          lastLocationAt: now,
        },
      });

      geoMulti.geoadd(REDIS_GEO_KEY, lng, lat, rider.id);
      geoMulti.set(`${RIDER_HEARTBEAT_PREFIX}${rider.id}`, now.toISOString(), 'EX', env.RIDER_STALE_SECONDS);

      const token = signAuthToken({
        userId: user.id,
        email: user.email,
        role: UserRole.RIDER,
        riderId: rider.id,
      });

      ridersOut.push({ id: rider.id, token, capacity: rider.capacity });
    }

    for (let i = 0; i < restaurantCount; i++) {
      const email = `eval-rest-${runTag}-${i}@tomatolive.eval`;
      const lat = near.lat + i * 0.002;
      const lng = near.lng + i * 0.002;

      const user = await prisma.user.create({
        data: {
          name: `Eval Restaurant Owner ${i + 1}`,
          email,
          passwordHash: sharedPasswordHash,
          role: UserRole.RESTAURANT,
        },
      });

      const restaurant = await prisma.restaurant.create({
        data: {
          userId: user.id,
          name: `Eval Restaurant ${i + 1}`,
          latitude: lat,
          longitude: lng,
          isActive: true,
          menuItems: {
            create: [
              { name: 'Eval Dish', description: 'Standard eval item', price: 100, isAvailable: true },
              { name: 'Eval Combo', description: 'Combo eval item', price: 250, isAvailable: true },
            ],
          },
        },
      });

      const token = signAuthToken({
        userId: user.id,
        email: user.email,
        role: UserRole.RESTAURANT,
        restaurantId: restaurant.id,
      });

      restaurantsOut.push({ id: restaurant.id, token });
    }

    for (let i = 0; i < customerCount; i++) {
      const email = `eval-cust-${runTag}-${i}@tomatolive.eval`;
      const user = await prisma.user.create({
        data: {
          name: `Eval Customer ${i + 1}`,
          email,
          passwordHash: sharedPasswordHash,
          role: UserRole.CUSTOMER,
        },
      });

      const token = signAuthToken({
        userId: user.id,
        email: user.email,
        role: UserRole.CUSTOMER,
      });

      customersOut.push({ id: user.id, token });
    }

    if (riderCount > 0) {
      await geoMulti.exec().catch((err) => {
        logger.warn({ err: (err as Error).message }, 'Failed to sync eval riders into Redis GEO');
      });
    }

    res.status(201).json({
      riders: ridersOut,
      restaurants: restaurantsOut,
      customers: customersOut,
    });
  })
);

export default router;
