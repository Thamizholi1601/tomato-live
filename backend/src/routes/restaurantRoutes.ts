import { Router, Request, Response } from 'express';
import { prisma } from '../config/prisma';
import { toMoney } from '../utils/geo';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

router.get(
  '/',
  asyncHandler(async (_req: Request, res: Response) => {
    const restaurants = await prisma.restaurant.findMany({
      where: { isActive: true },
      include: {
        menuItems: {
          where: { isAvailable: true },
          orderBy: { name: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
    });

    res.status(200).json({
      restaurants: restaurants.map((r) => ({
        id: r.id,
        name: r.name,
        latitude: r.latitude,
        longitude: r.longitude,
        menuItems: r.menuItems.map((m) => ({
          id: m.id,
          name: m.name,
          description: m.description,
          price: toMoney(m.price),
          isAvailable: m.isAvailable,
        })),
      })),
    });
  })
);

export default router;
