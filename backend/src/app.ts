import express, { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env';
import { checkDatabaseHealth } from './config/prisma';
import { checkRedisHealth } from './config/redis';
import { openApiSpec } from './config/openapi';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import authRoutes from './routes/authRoutes';
import restaurantRoutes from './routes/restaurantRoutes';
import orderRoutes from './routes/orderRoutes';
import riderRoutes from './routes/riderRoutes';
import paymentRoutes from './routes/paymentRoutes';
import supportRoutes from './routes/supportRoutes';
import adminRoutes from './routes/adminRoutes';
import evalRoutes from './routes/evalRoutes';

export function createApp() {
  const app = express();

  app.set('trust proxy', env.TRUST_PROXY);

  app.use(
    helmet({
      // Allow Swagger UI inline scripts/styles on /docs
      contentSecurityPolicy: false,
    })
  );

  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true,
    })
  );

  const apiLimiter = rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: env.RATE_LIMIT_MAX_REQUESTS,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.path === '/health' || req.path === '/api/health' || req.path === '/api/payments/webhook',
    handler: (_req: Request, res: Response) => {
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests, please try again later',
        },
      });
    },
  });
  app.use(apiLimiter);

  // Root info route so browsers opening the API base URL get helpful links instead of 404
  app.get('/', (_req: Request, res: Response) => {
    res.status(200).json({
      service: 'Tomato Live — Order Dispatch and Live Tracking API',
      status: 'running',
      docs: '/docs',
      openapi: '/docs.json',
      health: '/health',
      frontend: 'https://tomato-live-frontend-y9uc.onrender.com',
      eval_mode: env.EVAL_MODE,
    });
  });

  // Health endpoints (PostgreSQL + Redis checks)
  const healthHandler = async (_req: Request, res: Response) => {
    const [dbOk, redisOk] = await Promise.all([checkDatabaseHealth(), checkRedisHealth()]);
    const healthy = dbOk && redisOk;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      service: 'tomato-live-api',
      database: dbOk ? 'up' : 'down',
      redis: redisOk ? 'up' : 'down',
      eval_mode: env.EVAL_MODE,
      uptime_seconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  };
  app.get('/health', healthHandler);
  app.get('/api/health', healthHandler);

  // OpenAPI & Swagger UI
  app.get('/docs.json', (_req: Request, res: Response) => {
    res.status(200).json(openApiSpec);
  });
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  // CRITICAL: Mount payment routes BEFORE global express.json() so /api/payments/webhook
  // verifies HMAC-SHA256 against the exact raw HTTP request body bytes!
  app.use('/api/payments', paymentRoutes);

  // Global JSON parser for all other API routes
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  app.use('/api/auth', authRoutes);
  app.use('/api/restaurants', restaurantRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/riders', riderRoutes);
  app.use('/api/support', supportRoutes);
  app.use('/api/admin', adminRoutes);

  // Expose evaluation endpoints strictly when EVAL_MODE=true
  if (env.EVAL_MODE) {
    app.use('/api/eval', evalRoutes);
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
