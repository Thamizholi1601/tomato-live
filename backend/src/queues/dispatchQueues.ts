import { Queue } from 'bullmq';
import { getBullConnectionOptions } from '../config/redis';
import { env } from '../config/env';
import { logger } from '../config/logger';

export const QUEUE_NAMES = {
  DISPATCH_ORDER: 'dispatch-order',
  DISPATCH_TIMEOUT: 'dispatch-timeout',
  RIDER_CLEANUP: 'rider-cleanup',
  LOCATION_RETENTION: 'location-retention',
} as const;

export interface DispatchOrderJobData {
  orderId: string;
  attempt: number;
  excludedRiderIds: string[];
  reason?: string;
}

export interface DispatchTimeoutJobData {
  offerId: string;
  orderId: string;
  riderId: string;
  excludedRiderIds: string[];
}

const defaultConnection = getBullConnectionOptions();

export const dispatchOrderQueue = new Queue<DispatchOrderJobData>(QUEUE_NAMES.DISPATCH_ORDER, {
  connection: defaultConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: { age: 3600, count: 2000 },
    removeOnFail: { age: 86400, count: 5000 },
  },
});

export const dispatchTimeoutQueue = new Queue<DispatchTimeoutJobData>(QUEUE_NAMES.DISPATCH_TIMEOUT, {
  connection: defaultConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: { age: 3600, count: 2000 },
    removeOnFail: { age: 86400, count: 5000 },
  },
});

export const riderCleanupQueue = new Queue(QUEUE_NAMES.RIDER_CLEANUP, {
  connection: defaultConnection,
  defaultJobOptions: {
    removeOnComplete: true,
    removeOnFail: { count: 100 },
  },
});

export const locationRetentionQueue = new Queue(QUEUE_NAMES.LOCATION_RETENTION, {
  connection: defaultConnection,
  defaultJobOptions: {
    removeOnComplete: true,
    removeOnFail: { count: 100 },
  },
});

/**
 * Enqueues an asynchronous dispatch job for an order.
 * Safe to call multiple times: deterministic jobId prevents duplicate queued jobs for the same attempt.
 */
export async function enqueueDispatchJob(
  data: DispatchOrderJobData,
  delayMs = 0
): Promise<void> {
  const safeExcludedSuffix = data.excludedRiderIds.length;
  // Bucket prevents exact double-enqueue burst while allowing legitimate re-dispatches after reject/timeout
  const bucket = data.reason === 'ORDER_READY' ? 'init' : `${Math.floor(Date.now() / 1000)}`;
  const jobId = `dispatch-${data.orderId}-a${data.attempt}-e${safeExcludedSuffix}-${bucket}`;
  try {
    await dispatchOrderQueue.add('dispatch', data, {
      jobId,
      delay: delayMs,
    });
    logger.info(
      { orderId: data.orderId, attempt: data.attempt, excludedCount: safeExcludedSuffix, delayMs },
      'Enqueued dispatch job'
    );
  } catch (err) {
    logger.error({ orderId: data.orderId, err: (err as Error).message }, 'Failed to enqueue dispatch job');
    throw err;
  }
}

/**
 * Schedules a delayed offer timeout job (default 30 seconds).
 * Deterministic jobId guarantees at most one timeout job per offer.
 */
export async function enqueueOfferTimeoutJob(
  data: DispatchTimeoutJobData,
  timeoutSeconds = env.OFFER_TIMEOUT_SECONDS
): Promise<void> {
  const delayMs = timeoutSeconds * 1000;
  const jobId = `timeout-${data.offerId}`;
  await dispatchTimeoutQueue.add('offer-timeout', data, {
    jobId,
    delay: delayMs,
  });
  logger.info(
    { offerId: data.offerId, orderId: data.orderId, riderId: data.riderId, delayMs },
    'Scheduled dispatch offer timeout job'
  );
}

/** Registers periodic background maintenance jobs on the worker. */
export async function registerRepeatableJobs(): Promise<void> {
  await riderCleanupQueue.add(
    'sweep-stale-riders',
    {},
    {
      repeat: { every: 15_000 },
      jobId: 'sweep-stale-riders-repeatable',
    }
  );

  await locationRetentionQueue.add(
    'prune-location-history',
    {},
    {
      repeat: { every: 10 * 60 * 1000 },
      jobId: 'prune-location-history-repeatable',
    }
  );
}

export async function closeAllQueues(): Promise<void> {
  await Promise.all([
    dispatchOrderQueue.close(),
    dispatchTimeoutQueue.close(),
    riderCleanupQueue.close(),
    locationRetentionQueue.close(),
  ]);
}
