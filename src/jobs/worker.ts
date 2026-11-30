import { createReviewWorker } from './reviewWorker';
import { shutdownQueue } from './queue';

/**
 * Standalone worker process.
 * Run with: npm run worker
 */
async function main() {
  console.log('Starting Verdict worker...'); // eslint-disable-line no-console

  const worker = createReviewWorker();

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    console.log(`\n${signal} received, shutting down...`); // eslint-disable-line no-console
    await worker.close();
    await shutdownQueue();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  console.log('Verdict worker is running. Waiting for jobs...'); // eslint-disable-line no-console
}

main().catch((err) => {
  console.error('Worker startup failed:', err); // eslint-disable-line no-console
  process.exit(1);
});
