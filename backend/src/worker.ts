import { env } from './config/env';
import { logger } from './config/logger';
import { prisma } from './config/prisma';
import { redisClient } from './config/redis';
import { closeAllQueues } from './queues/dispatchQueues';
import { startWorkers } from './workers/dispatchWorker';

async function bootstrap() {
  logger.info({ nodeEnv: env.NODE_ENV }, 'Starting Tomato Live background worker process...');
  const workers = await startWorkers();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated for worker process');
    try {
      await workers.closeAll();
      await closeAllQueues();
      await redisClient.quit().catch(() => redisClient.disconnect());
      await prisma.$disconnect();
      logger.info('Worker process shut down cleanly');
      process.exit(0);
    } catch (err) {
      logger.error({ err: (err as Error).message }, 'Error during worker shutdown');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  logger.fatal({ err: err.message }, 'Failed to start Tomato Live worker process');
  process.exit(1);
});
