import { Queue, Worker, Job, QueueEvents } from 'bullmq';
import IORedis from 'ioredis';
import {
  PullRequestInfo,
  VerdictConfig,
  ReviewJobData,
  ReviewJobResult,
} from '../types';
import { getConfig } from '../config';

// ─── Redis connection ───

let _redis: IORedis | null = null;

export function getRedis(): IORedis {
  if (!_redis) {
    _redis = new IORedis(getConfig().redisUrl, {
      maxRetriesPerRequest: null, // Required by BullMQ
    });
  }
  return _redis;
}

// ─── Queue ───

const QUEUE_NAME = 'verdict:reviews';

let _queue: Queue<ReviewJobData, ReviewJobResult> | null = null;

export function getQueue(): Queue<ReviewJobData, ReviewJobResult> {
  if (!_queue) {
    _queue = new Queue(QUEUE_NAME, { connection: getRedis() });
  }
  return _queue;
}

/**
 * Phase 4: Enqueue a review job.
 *
 * Job ID is based on `owner/repo#number@sha` to ensure idempotency:
 * the same SHA won't be reviewed twice.
 */
export async function enqueueReview(
  pr: PullRequestInfo,
  config: VerdictConfig,
): Promise<string> {
  const queue = getQueue();
  const jobId = `${pr.owner}/${pr.repo}#${pr.number}@${pr.headSha}`;

  const job = await queue.add(
    'review',
    {
      pr,
      config,
      timestamp: Date.now(),
    },
    {
      jobId,
      // If a job with this ID already exists, don't create another
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 5000,
      },
      removeOnComplete: { age: 7 * 24 * 60 * 60 }, // 7 days
      removeOnFail: { age: 30 * 24 * 60 * 60 }, // 30 days
    },
  );

  return job.id ?? jobId;
}

/**
 * Phase 4: Cancel stale runs when a new commit arrives.
 *
 * When a `synchronize` event fires, we cancel any queued or running
 * review for the same PR (but a different SHA).
 */
export async function cancelStaleRuns(
  owner: string,
  repo: string,
  prNumber: number,
  currentSha: string,
): Promise<number> {
  const queue = getQueue();
  let cancelledCount = 0;

  // Check waiting and active jobs
  const [waiting, active] = await Promise.all([
    queue.getWaiting(),
    queue.getActive(),
  ]);

  const allJobs = [...waiting, ...active];

  for (const job of allJobs) {
    if (!job.data) continue;

    const { pr } = job.data;
    if (
      pr.owner === owner &&
      pr.repo === repo &&
      pr.number === prNumber &&
      pr.headSha !== currentSha
    ) {
      try {
        // Move to failed state to cancel
        await job.moveToFailed(
          new Error(`Cancelled: superseded by newer commit ${currentSha.substring(0, 7)}`),
          job.token ?? '',
          false,
        );
        cancelledCount++;
      } catch {
        // Job may have already completed or been removed
      }
    }
  }

  return cancelledCount;
}

/**
 * Graceful shutdown: close Redis connection and queue.
 */
export async function shutdownQueue(): Promise<void> {
  if (_queue) {
    await _queue.close();
    _queue = null;
  }
  if (_redis) {
    _redis.disconnect();
    _redis = null;
  }
}
