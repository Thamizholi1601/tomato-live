import { redisClient } from '../config/redis';
import { logger } from '../config/logger';

const METRICS_HASH_KEY = 'metrics:dispatch';

export type MetricField =
  | 'dispatch_attempts'
  | 'offers_created'
  | 'offers_accepted'
  | 'offers_rejected'
  | 'offers_expired'
  | 'assignment_failures'
  | 'no_rider_retries'
  | 'riders_marked_offline'
  | 'webhooks_processed'
  | 'webhooks_duplicates';

export async function incrementMetric(field: MetricField, amount = 1): Promise<void> {
  try {
    await redisClient.hincrby(METRICS_HASH_KEY, field, amount);
  } catch (err) {
    logger.debug({ field, err: (err as Error).message }, 'Failed to increment metric');
  }
}

export async function getDispatchMetrics(): Promise<Record<MetricField, number>> {
  const defaults: Record<MetricField, number> = {
    dispatch_attempts: 0,
    offers_created: 0,
    offers_accepted: 0,
    offers_rejected: 0,
    offers_expired: 0,
    assignment_failures: 0,
    no_rider_retries: 0,
    riders_marked_offline: 0,
    webhooks_processed: 0,
    webhooks_duplicates: 0,
  };

  try {
    const raw = await redisClient.hgetall(METRICS_HASH_KEY);
    for (const key of Object.keys(defaults) as MetricField[]) {
      if (raw[key] !== undefined) {
        defaults[key] = Number(raw[key]) || 0;
      }
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Could not read metrics from Redis');
  }

  return defaults;
}
