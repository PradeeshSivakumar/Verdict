import {
  PullRequestInfo,
  VerdictConfig,
  ReviewResult,
  Finding,
  SandboxResult,
  ChangedFile,
  BOT_SIGNATURE,
} from '../types';
import {
  createOctokit,
  fetchDiff,
  fetchChangedFiles,
  fetchPRContext,
  postBatchedReview,
  postSummaryComment,
} from './github';
import {
  generateSummaryReview,
  generateEvidenceGroundedReview,
  runCriticPass,
  TokenUsage,
} from './claude';
import { parseDiff, isLineInDiff } from './diffParser';
import { runInSandbox } from './sandbox';
import { compareTestResults } from './testRunner';
import { filterByConfidence, dedupeWithLintErrors, rankAndCap } from '../analysis/noiseFilter';
import { validateEvidence } from '../analysis/evidenceValidator';
import { loadContributing } from '../config/verdictConfig';
import { updateReviewRun, storeFindingsInDb } from '../db';

/**
 * Main review orchestrator.
 *
 * Coordinates all phases of a review:
 *  Phase 2: Fetch diff and generate summary
 *  Phase 3: Parse diff and map findings to lines
 *  Phase 5: Run sandbox (build, test)
 *  Phase 6: Compare test results with base branch
 *  Phase 7: Evidence-grounded analysis
 *  Phase 8: Noise control (confidence, critic, dedup, cap, LGTM)
 *  Phase 9: Agentic context and config
 */
export async function runReview(
  pr: PullRequestInfo,
  config: VerdictConfig,
): Promise<ReviewResult> {
  const startTime = Date.now();
  const octokit = createOctokit(pr.installationId);

  let totalTokens: TokenUsage = { input: 0, output: 0 };

  // ─── Phase 2: Fetch diff, files, context ───
  const [rawDiff, changedFiles, prContext] = await Promise.all([
    fetchDiff(octokit, pr),
    fetchChangedFiles(octokit, pr, config.ignorePaths),
    fetchPRContext(octokit, pr),
  ]);

  if (changedFiles.length === 0) {
    const lgtmSummary = `✅ LGTM — no reviewable changes detected.`;
    await postSummaryComment(octokit, pr, lgtmSummary);
    return buildResult(pr, 'lgtm', [], lgtmSummary, startTime, totalTokens);
  }

  // ─── Phase 3: Parse the diff ───
  const parsedDiff = parseDiff(rawDiff);

  // ─── Phase 5+6: Sandbox execution (optional) ───
  let sandboxResult: SandboxResult | null = null;
  if (config.enableSandbox) {
    try {
      sandboxResult = await runInSandbox(pr, parsedDiff);
    } catch (err) {
      // Sandbox failure is non-fatal; we still do code review
      // Log but don't block
    }
  }

  // ─── Phase 9: Load contributing guide ───
  // Build a minimal context object for config loading
  const contributingGuide = await loadContributingDirect(octokit, pr);

  // ─── Phase 7: Evidence-grounded analysis ───
  const analysisResult = await generateEvidenceGroundedReview(
    rawDiff,
    changedFiles,
    prContext.description,
    sandboxResult,
    config,
    contributingGuide,
  );
  totalTokens.input += analysisResult.tokens.input;
  totalTokens.output += analysisResult.tokens.output;

  let findings = analysisResult.findings;

  // ─── Phase 7: Validate evidence ───
  findings = validateEvidence(findings);

  // ─── Phase 3: Validate that findings map to actual diff lines ───
  findings = findings.filter((f) => isLineInDiff(parsedDiff, f.file, f.line));

  // ─── Phase 8: Noise control ───

  // 8a: Confidence threshold
  findings = filterByConfidence(findings, config.confidenceThreshold);

  // 8b: Severity floor
  findings = filterBySeverity(findings, config.severityFloor);

  // 8c: Dedup with lint output
  if (sandboxResult?.lint) {
    findings = dedupeWithLintErrors(findings, sandboxResult.lint.stdout);
  }

  // 8d: Critic pass
  if (config.enableCriticPass && findings.length > 0) {
    const criticResult = await runCriticPass(findings, rawDiff, sandboxResult);
    findings = criticResult.surviving;
    totalTokens.input += criticResult.tokens.input;
    totalTokens.output += criticResult.tokens.output;
  }

  // 8e: Rank by severity × confidence and cap
  findings = rankAndCap(findings, config.commentCap);

  // ─── Phase 8: LGTM short-circuit ───
  const allPassing =
    (!sandboxResult || (sandboxResult.build.success && sandboxResult.test.success)) &&
    findings.length === 0;

  if (allPassing) {
    const lgtmSummary = `✅ LGTM`;
    await postSummaryComment(octokit, pr, lgtmSummary);
    return buildResult(pr, 'lgtm', [], lgtmSummary, startTime, totalTokens);
  }

  // ─── Phase 3: Post batched review ───
  const summary = buildReviewSummary(findings, sandboxResult, analysisResult.summary);
  await postBatchedReview(octokit, pr, findings, summary);

  return buildResult(pr, 'comments', findings, summary, startTime, totalTokens);
}

// ─── Helpers ───

function buildResult(
  pr: PullRequestInfo,
  verdict: 'lgtm' | 'comments',
  findings: Finding[],
  summary: string,
  startTime: number,
  tokens: TokenUsage,
): ReviewResult {
  return {
    prId: pr.number,
    headSha: pr.headSha,
    verdict,
    findings,
    summary,
    durationMs: Date.now() - startTime,
    tokenCost: tokens,
  };
}

function filterBySeverity(findings: Finding[], floor: string): Finding[] {
  const levels: Record<string, number> = { info: 0, warning: 1, error: 2 };
  const minLevel = levels[floor] ?? 0;
  return findings.filter((f) => (levels[f.severity] ?? 0) >= minLevel);
}

function buildReviewSummary(
  findings: Finding[],
  sandbox: SandboxResult | null,
  analysisSummary: string,
): string {
  const parts: string[] = [];

  if (sandbox) {
    const buildStatus = sandbox.build.success ? '✅ Build passed' : '❌ Build failed';
    const testStatus = sandbox.test.success ? '✅ Tests passed' : '❌ Tests failed';
    parts.push(`${buildStatus} | ${testStatus}`);
  }

  parts.push(analysisSummary);

  if (findings.length > 0) {
    const errors = findings.filter((f) => f.severity === 'error').length;
    const warnings = findings.filter((f) => f.severity === 'warning').length;
    const infos = findings.filter((f) => f.severity === 'info').length;
    const counts = [
      errors > 0 ? `${errors} error${errors > 1 ? 's' : ''}` : '',
      warnings > 0 ? `${warnings} warning${warnings > 1 ? 's' : ''}` : '',
      infos > 0 ? `${infos} info` : '',
    ]
      .filter(Boolean)
      .join(', ');
    parts.push(`Found ${findings.length} issue${findings.length > 1 ? 's' : ''}: ${counts}`);
  }

  return parts.join('\n\n');
}

/**
 * Direct CONTRIBUTING.md fetch (bypassing the Probot context).
 */
async function loadContributingDirect(
  octokit: ReturnType<typeof createOctokit>,
  pr: PullRequestInfo,
): Promise<string | null> {
  const candidates = ['CONTRIBUTING.md', 'contributing.md', '.github/CONTRIBUTING.md'];

  for (const path of candidates) {
    try {
      const response = await octokit.repos.getContent({
        owner: pr.owner,
        repo: pr.repo,
        path,
        ref: pr.baseSha,
      });

      if ('content' in response.data && response.data.type === 'file') {
        return Buffer.from(response.data.content, 'base64').toString('utf-8');
      }
    } catch {
      // Try next candidate
    }
  }

  return null;
}
