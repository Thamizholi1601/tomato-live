import dotenv from 'dotenv';

dotenv.config({ path: '.env.test' });
dotenv.config();

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://postgres:postgres@localhost:5432/tomato_live?schema=public';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-jwt-secret-with-plenty-of-entropy-12345';
process.env.PAYMENT_WEBHOOK_SECRET =
  process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
process.env.EVAL_MODE = 'true';
process.env.ENABLE_MOCK_PAYMENT_INITIATE = 'true';
process.env.WEBHOOK_REPLAY_WINDOW_SECONDS = '300';
process.env.OFFER_TIMEOUT_SECONDS = '30';
process.env.RIDER_STALE_SECONDS = '60';
