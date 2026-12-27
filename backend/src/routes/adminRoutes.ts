import { Router, Request, Response } from 'express';
import { UserRole } from '@prisma/client';
import { prisma } from '../config/prisma';
import { authenticate, authorize } from '../middleware/auth';
import { getDispatchMetrics } from '../services/metricsService';
import { toMoney } from '../utils/geo';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

router.use(authenticate, authorize(UserRole.ADMIN));

router.get(
  '/metrics',
  asyncHandler(async (_req: Request, res: Response) => {
    const [ordersByStatus, ridersByStatus, offerStats, dispatchMetrics] = await Promise.all([
      prisma.order.groupBy({ by: ['status'], _count: { id: true } }),
      prisma.rider.groupBy({ by: ['availabilityStatus'], _count: { id: true } }),
      prisma.dispatchOffer.groupBy({ by: ['status'], _count: { id: true } }),
      getDispatchMetrics(),
    ]);

    const formatCounts = <T extends { _count: { id: number } }, K extends keyof T>(
      rows: T[],
      key: K
    ) => Object.fromEntries(rows.map((r) => [String(r[key]), r._count.id]));

    res.status(200).json({
      orders_by_status: formatCounts(ordersByStatus, 'status'),
      riders_by_status: formatCounts(ridersByStatus, 'availabilityStatus'),
      offers_by_status: formatCounts(offerStats, 'status'),
      dispatch_metrics: dispatchMetrics,
      timestamp: new Date().toISOString(),
    });
  })
);

router.get(
  '/riders',
  asyncHandler(async (_req: Request, res: Response) => {
    const riders = await prisma.rider.findMany({
      include: { user: { select: { name: true, email: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    res.status(200).json({ riders });
  })
);

router.get(
  '/orders',
  asyncHandler(async (_req: Request, res: Response) => {
    const orders = await prisma.order.findMany({
      include: {
        restaurant: { select: { id: true, name: true } },
        customer: { select: { id: true, name: true, email: true } },
        assignedRider: { select: { id: true, availabilityStatus: true, activeOrderCount: true, capacity: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    res.status(200).json({
      orders: orders.map((o) => ({
        ...o,
        total: toMoney(o.total),
      })),
    });
  })
);

router.get(
  '/dispatch',
  asyncHandler(async (_req: Request, res: Response) => {
    const offers = await prisma.dispatchOffer.findMany({
      include: {
        order: { select: { id: true, status: true, assignedRiderId: true } },
        rider: { select: { id: true, availabilityStatus: true, activeOrderCount: true, capacity: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.status(200).json({ offers });
  })
);

export default router;
