import { Worker, Job } from 'bullmq';
import {
  ReviewJobData,
  ReviewJobResult,
} from '../types';
import { getRedis } from './queue';
import { runReview } from '../services/reviewer';
import { upsertPR, createReviewRun, updateReviewRun, storeFindingsInDb } from '../db';

const QUEUE_NAME = 'verdict:reviews';

/**
 * Phase 4: BullMQ worker that processes review jobs.
 *
 * Each job:
 *  1. Upserts the PR in the database
 *  2. Creates a review run record
 *  3. Runs the full review pipeline
 *  4. Stores findings and updates the run status
 */
export function createReviewWorker(): Worker<ReviewJobData, ReviewJobResult> {
  const worker = new Worker<ReviewJobData, ReviewJobResult>(
    QUEUE_NAME,
    async (job: Job<ReviewJobData, ReviewJobResult>) => {
      const { pr, config } = job.data;
      const logPrefix = `[${pr.owner}/${pr.repo}#${pr.number}@${pr.headSha.substring(0, 7)}]`;

      console.log(`${logPrefix} Starting review`); // eslint-disable-line no-console

      // Upsert PR record
      const prId = await upsertPR(pr);

      // Create a review run
      const runId = await createReviewRun(prId, pr.headSha);

      try {
        // Update status to running
        await updateReviewRun(runId, { status: 'running' });

        // Progress reporting
        await job.updateProgress(10);

        // Run the full review
        const result = await runReview(pr, config);

        await job.updateProgress(90);

        // Store findings
        if (result.findings.length > 0) {
          await storeFindingsInDb(runId, result.findings);
        }

        // Update the run record
        await updateReviewRun(runId, {
          status: 'completed',
          verdict: result.verdict,
          summary: result.summary,
          finding_count: result.findings.length,
          duration_ms: result.durationMs,
          input_tokens: result.tokenCost.input,
          output_tokens: result.tokenCost.output,
          completed_at: new Date().toISOString(),
        });

        await job.updateProgress(100);

        console.log( // eslint-disable-line no-console
          `${logPrefix} Review complete: ${result.verdict} (${result.findings.length} findings, ${result.durationMs}ms)`,
        );

        return { success: true, review: result };
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        console.error(`${logPrefix} Review failed: ${errorMsg}`); // eslint-disable-line no-console

        await updateReviewRun(runId, {
          status: 'failed',
          summary: `Review failed: ${errorMsg}`,
          completed_at: new Date().toISOString(),
        });

        return { success: false, error: errorMsg };
      }
    },
    {
      connection: getRedis(),
      concurrency: 3, // Process up to 3 reviews at once
      limiter: {
        max: 10,
        duration: 60 * 1000, // Max 10 jobs per minute (rate limiting)
      },
    },
  );

  worker.on('completed', (job) => {
    console.log(`Job ${job.id} completed`); // eslint-disable-line no-console
  });

  worker.on('failed', (job, err) => {
    console.error(`Job ${job?.id} failed:`, err.message); // eslint-disable-line no-console
  });

  return worker;
}
