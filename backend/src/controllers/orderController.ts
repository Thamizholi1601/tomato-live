import { Request, Response } from 'express';
import {
  assertOrderAccess,
  buildTrackingSnapshot,
  createOrderWithIdempotency,
  getOrderById,
  listOrdersForUser,
  transitionOrderStatus,
} from '../services/orderService';
import { trackingPubSub } from '../events/trackingPubSub';
import { env } from '../config/env';
import { asyncHandler } from '../utils/asyncHandler';
import { BadRequestError } from '../utils/errors';

export const createOrder = asyncHandler(async (req: Request, res: Response) => {
  const idempotencyKey = req.header('Idempotency-Key')?.trim();
  if (!idempotencyKey) {
    throw new BadRequestError(
      'Missing required Idempotency-Key header',
      'MISSING_IDEMPOTENCY_KEY'
    );
  }
  if (idempotencyKey.length > 200) {
    throw new BadRequestError(
      'Idempotency-Key header must be 200 characters or fewer',
      'INVALID_IDEMPOTENCY_KEY'
    );
  }

  const result = await createOrderWithIdempotency(req.user!, idempotencyKey, req.body);
  if (result.replayed) {
    res.setHeader('X-Idempotency-Replayed', 'true');
  }
  res.status(result.statusCode).json(result.body);
});

export const listOrders = asyncHandler(async (req: Request, res: Response) => {
  const orders = await listOrdersForUser(req.user!);
  res.status(200).json({ orders });
});

export const getOrder = asyncHandler(async (req: Request, res: Response) => {
  const order = await getOrderById(req.params.id, req.user!);
  res.status(200).json(order);
});

export const updateOrderStatus = asyncHandler(async (req: Request, res: Response) => {
  const order = await transitionOrderStatus(
    req.params.id,
    req.body.status,
    req.user!,
    req.body.reason
  );
  res.status(200).json(order);
});

/**
 * GET /api/orders/:id/track — Server-Sent Events (SSE) real-time tracking stream.
 */
export const trackOrderSSE = asyncHandler(async (req: Request, res: Response) => {
  const orderId = req.params.id;
  await assertOrderAccess(orderId, req.user!);

  const initialSnapshot = await buildTrackingSnapshot(orderId);

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const writeEvent = (event: string, data: unknown) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  // Send immediate snapshot with real PostgreSQL state (no fake coordinates)
  writeEvent('snapshot', initialSnapshot);
  writeEvent('location', initialSnapshot);

  // Subscribe via shared Redis Pub/Sub mux
  const unsubscribe = await trackingPubSub.subscribeOrder(orderId, (msg) => {
    writeEvent(msg.event, msg.data);
  });

  const heartbeatInterval = setInterval(() => {
    writeEvent('heartbeat', { order_id: orderId, timestamp: new Date().toISOString() });
  }, env.SSE_HEARTBEAT_SECONDS * 1000);

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeatInterval);
    void unsubscribe();
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
});
