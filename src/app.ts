import { Probot } from 'probot';
import { handlePullRequest } from './handlers/pullRequest';

export default (app: Probot) => {
  app.log.info('Verdict bot loaded');

  // ─── Phase 1: Webhook handlers ───
  app.on(
    ['pull_request.opened', 'pull_request.synchronize', 'pull_request.reopened'],
    handlePullRequest,
  );

  // ─── Phase 9: Feedback tracking ───
  app.on('pull_request_review.submitted', async (context) => {
    context.log.info(
      {
        action: context.payload.action,
        pr: context.payload.pull_request.number,
        state: context.payload.review.state,
      },
      'Review submitted on PR',
    );
  });

  app.on('issue_comment.created', async (context) => {
    // Track reactions/dismissals on our comments for the feedback loop
    if (context.payload.comment.user?.type === 'Bot') {
      return; // Ignore our own comments
    }
    context.log.debug(
      { pr: context.payload.issue.number, comment: context.payload.comment.id },
      'Comment created on PR',
    );
  });
};
