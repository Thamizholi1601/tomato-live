import Redis, { RedisOptions } from 'ioredis';
import { env } from './env';
import { logger } from './logger';

export const REDIS_GEO_KEY = 'riders:geo';
export const RIDER_HEARTBEAT_PREFIX = 'rider:heartbeat:';
export const ORDER_TRACKING_CHANNEL_PREFIX = 'order:tracking:';
export const RIDER_OFFER_CHANNEL_PREFIX = 'rider:offers:';

export function buildRedisOptions(overrides?: Partial<RedisOptions>): RedisOptions {
  const useTls = env.REDIS_URL.startsWith('rediss://');
  return {
    maxRetriesPerRequest: null, // Required by BullMQ
    enableReadyCheck: false,
    retryStrategy(times: number) {
      const delay = Math.min(times * 200, 3000);
      return delay;
    },
    ...(useTls ? { tls: { rejectUnauthorized: true } } : {}),
    ...overrides,
  };
}

function attachListeners(client: Redis, name: string): Redis {
  client.on('connect', () => logger.info({ redis: name }, 'Redis connected'));
  client.on('error', (err) => logger.warn({ redis: name, err: err.message }, 'Redis error'));
  client.on('reconnecting', () => logger.info({ redis: name }, 'Redis reconnecting'));
  return client;
}

/** Shared Redis client for GEO queries, heartbeat keys, and publishing events. */
export const redisClient = attachListeners(
  new Redis(env.REDIS_URL, buildRedisOptions({ maxRetriesPerRequest: 3 })),
  'main'
);

/** Factory for dedicated connections (BullMQ workers, Pub/Sub subscriber). */
export function createRedisConnection(name: string): Redis {
  return attachListeners(new Redis(env.REDIS_URL, buildRedisOptions()), name);
}

/** Parse Redis URL into BullMQ connection options without sharing subscriber client. */
export function getBullConnectionOptions(): RedisOptions {
  const parsed = new URL(env.REDIS_URL);
  const useTls = parsed.protocol === 'rediss:';
  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 6379,
    username: parsed.username || undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    db: parsed.pathname && parsed.pathname.length > 1 ? Number(parsed.pathname.slice(1)) : 0,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    ...(useTls ? { tls: { rejectUnauthorized: true } } : {}),
  };
}

export async function checkRedisHealth(): Promise<boolean> {
  try {
    const res = await redisClient.ping();
    return res === 'PONG';
  } catch {
    return false;
  }
}
