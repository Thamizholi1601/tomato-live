import http from 'http';
import { createApp } from './app';
import { env } from './config/env';
import { logger } from './config/logger';
import { prisma } from './config/prisma';
import { redisClient } from './config/redis';
import { trackingPubSub } from './events/trackingPubSub';
import { closeAllQueues } from './queues/dispatchQueues';
import { ActiveWorkers, startWorkers } from './workers/dispatchWorker';

async function bootstrap() {
  const app = createApp();
  const server = http.createServer(app);

  // Tune HTTP timeouts for SSE keep-alive behind reverse proxies (e.g., Render)
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let embeddedWorkers: ActiveWorkers | null = null;
  if (env.EMBED_WORKER) {
    logger.info('EMBED_WORKER=true — starting BullMQ workers inside API process');
    embeddedWorkers = await startWorkers();
  }

  server.listen(env.PORT, () => {
    logger.info(
      {
        port: env.PORT,
        nodeEnv: env.NODE_ENV,
        evalMode: env.EVAL_MODE,
        embedWorker: env.EMBED_WORKER,
        docsUrl: `http://localhost:${env.PORT}/docs`,
      },
      'Tomato Live API server listening'
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated for API server');

    server.close(async () => {
      try {
        if (embeddedWorkers) {
          await embeddedWorkers.closeAll();
        }
        await trackingPubSub.close();
        await closeAllQueues();
        await redisClient.quit().catch(() => redisClient.disconnect());
        await prisma.$disconnect();
        logger.info('API server shut down cleanly');
        process.exit(0);
      } catch (err) {
        logger.error({ err: (err as Error).message }, 'Error during API shutdown');
        process.exit(1);
      }
    });

    // Force exit after 10s if connections hang
    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  logger.fatal({ err: err.message }, 'Failed to start Tomato Live API server');
  process.exit(1);
});
