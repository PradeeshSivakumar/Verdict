import { Context } from 'probot';
import { PullRequestInfo, PRWebhookContext } from '../types';
import { loadRepoConfig } from '../config/verdictConfig';
import { enqueueReview, cancelStaleRuns } from '../jobs/queue';

/**
 * Handle pull_request.opened, synchronize, and reopened events.
 *
 * Phase 1: Log the payload.
 * Phase 4: Enqueue review job via BullMQ; cancel stale runs.
 */
export async function handlePullRequest(context: PRWebhookContext): Promise<void> {
  const { pull_request: pr, action, installation } = context.payload;

  const prInfo: PullRequestInfo = {
    owner: context.repo().owner,
    repo: context.repo().repo,
    number: pr.number,
    title: pr.title,
    body: pr.body,
    headSha: pr.head.sha,
    baseSha: pr.base.sha,
    headRef: pr.head.ref,
    baseRef: pr.base.ref,
    author: pr.user.login,
    isFork: pr.head.repo?.fork ?? false,
    installationId: installation?.id ?? 0,
  };

  context.log.info(
    {
      action,
      pr: prInfo.number,
      head: prInfo.headSha.substring(0, 7),
      base: prInfo.baseSha.substring(0, 7),
      author: prInfo.author,
      isFork: prInfo.isFork,
    },
    `PR #${prInfo.number} ${action}: ${prInfo.title}`,
  );

  // Load per-repo config
  const config = await loadRepoConfig(context);

  // Cancel any stale runs for this PR (Phase 4)
  if (action === 'synchronize') {
    await cancelStaleRuns(prInfo.owner, prInfo.repo, prInfo.number, prInfo.headSha);
  }

  // Enqueue a review job (Phase 4)
  await enqueueReview(prInfo, config);

  context.log.info(
    { pr: prInfo.number, sha: prInfo.headSha.substring(0, 7) },
    'Review job enqueued',
  );
}
