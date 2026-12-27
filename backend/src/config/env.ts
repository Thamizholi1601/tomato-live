import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required').default('redis://localhost:6379'),

  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters').default('dev-only-jwt-secret-change-me-in-prod'),
  JWT_EXPIRES_IN: z.string().default('24h'),
  BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(4).max(14).default(10),

  PAYMENT_WEBHOOK_SECRET: z.string().min(1, 'PAYMENT_WEBHOOK_SECRET is required').default(''),
  WEBHOOK_REPLAY_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
  ENABLE_MOCK_PAYMENT_INITIATE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),

  EVAL_MODE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),

  EMBED_WORKER: z
    .string()
    .optional()
    .transform((v) => v === 'true'),

  OFFER_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(30),
  RIDER_STALE_SECONDS: z.coerce.number().int().positive().default(60),
  DISPATCH_SEARCH_RADIUS_KM: z.coerce.number().positive().default(5),
  DISPATCH_MAX_RADIUS_KM: z.coerce.number().positive().default(25),
  DISPATCH_MAX_ATTEMPTS: z.coerce.number().int().positive().default(12),
  DISPATCH_CONCURRENCY: z.coerce.number().int().positive().default(10),
  LOCATION_HISTORY_MIN_INTERVAL_SECONDS: z.coerce.number().int().positive().default(15),
  LOCATION_HISTORY_RETENTION_HOURS: z.coerce.number().int().positive().default(24),

  AVG_RIDER_SPEED_KMH: z.coerce.number().positive().default(25),
  SSE_HEARTBEAT_SECONDS: z.coerce.number().int().positive().default(15),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(300),

  AI_API_KEY: z.string().optional().default(''),
  AI_BASE_URL: z.string().optional().default('https://api.openai.com/v1'),
  AI_MODEL: z.string().optional().default('gpt-4o-mini'),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
});

function loadEnv() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  const cfg = parsed.data;

  // Fail fast in production if JWT_SECRET is the default placeholder
  if (
    cfg.NODE_ENV === 'production' &&
    cfg.JWT_SECRET === 'dev-only-jwt-secret-change-me-in-prod'
  ) {
    throw new Error('JWT_SECRET must be explicitly configured in production');
  }

  return cfg;
}

export const env = loadEnv();
export type Env = typeof env;
