import { Worker } from 'bullmq';
import { getBullConnectionOptions } from '../config/redis';
import { env } from '../config/env';
import { logger } from '../config/logger';
import {
  DispatchOrderJobData,
  DispatchTimeoutJobData,
  QUEUE_NAMES,
  registerRepeatableJobs,
} from '../queues/dispatchQueues';
import {
  processDispatchJob,
  processOfferTimeout,
} from '../services/dispatchService';
import {
  markStaleRidersOffline,
  pruneOldRiderLocations,
} from '../services/riderService';

export interface ActiveWorkers {
  closeAll: () => Promise<void>;
}

export async function startWorkers(): Promise<ActiveWorkers> {
  const connection = getBullConnectionOptions();

  const dispatchWorker = new Worker<DispatchOrderJobData>(
    QUEUE_NAMES.DISPATCH_ORDER,
    async (job) => {
      logger.info({ jobId: job.id, orderId: job.data.orderId, attempt: job.data.attempt }, 'Processing dispatch job');
      return processDispatchJob(job.data);
    },
    {
      connection,
      concurrency: env.DISPATCH_CONCURRENCY,
    }
  );

  const timeoutWorker = new Worker<DispatchTimeoutJobData>(
    QUEUE_NAMES.DISPATCH_TIMEOUT,
    async (job) => {
      logger.info({ jobId: job.id, offerId: job.data.offerId, orderId: job.data.orderId }, 'Processing offer timeout job');
      return processOfferTimeout(
        job.data.offerId,
        job.data.orderId,
        job.data.riderId,
        job.data.excludedRiderIds
      );
    },
    {
      connection,
      concurrency: env.DISPATCH_CONCURRENCY,
    }
  );

  const cleanupWorker = new Worker(
    QUEUE_NAMES.RIDER_CLEANUP,
    async () => {
      return markStaleRidersOffline();
    },
    {
      connection,
      concurrency: 1,
    }
  );

  const retentionWorker = new Worker(
    QUEUE_NAMES.LOCATION_RETENTION,
    async () => {
      return pruneOldRiderLocations();
    },
    {
      connection,
      concurrency: 1,
    }
  );

  for (const [name, worker] of [
    ['dispatch', dispatchWorker],
    ['timeout', timeoutWorker],
    ['cleanup', cleanupWorker],
    ['retention', retentionWorker],
  ] as const) {
    worker.on('failed', (job, err) => {
      logger.error(
        { worker: name, jobId: job?.id, err: err.message },
        'BullMQ job failed'
      );
    });
    worker.on('error', (err) => {
      logger.error({ worker: name, err: err.message }, 'BullMQ worker error');
    });
  }

  await registerRepeatableJobs();
  logger.info(
    { concurrency: env.DISPATCH_CONCURRENCY, offerTimeoutSec: env.OFFER_TIMEOUT_SECONDS, riderStaleSec: env.RIDER_STALE_SECONDS },
    'Tomato Live BullMQ workers started'
  );

  return {
    closeAll: async () => {
      await Promise.all([
        dispatchWorker.close(),
        timeoutWorker.close(),
        cleanupWorker.close(),
        retentionWorker.close(),
      ]);
    },
  };
}
