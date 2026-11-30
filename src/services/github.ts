import { Octokit } from '@octokit/rest';
import { createAppAuth } from '@octokit/auth-app';
import fs from 'fs';
import {
  PullRequestInfo,
  ChangedFile,
  Finding,
  ReviewResult,
  BOT_SIGNATURE,
} from '../types';
import { getConfig } from '../config';

// ─── File‑filter patterns (Phase 2) ───

const IGNORED_FILE_PATTERNS = [
  /package-lock\.json$/,
  /yarn\.lock$/,
  /pnpm-lock\.yaml$/,
  /\.d\.ts$/,
  /^dist\//,
  /^\.next\//,
  /^coverage\//,
  /^node_modules\//,
  /\.min\.(js|css)$/,
  /\.map$/,
  /\.snap$/,
];

function shouldSkipFile(filename: string, extraPatterns: string[] = []): boolean {
  for (const pattern of IGNORED_FILE_PATTERNS) {
    if (pattern.test(filename)) return true;
  }
  for (const glob of extraPatterns) {
    // Simple glob: convert * to .* for basic matching
    const regex = new RegExp('^' + glob.replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    if (regex.test(filename)) return true;
  }
  return false;
}

// ─── Octokit factory ───

export function createOctokit(installationId: number): Octokit {
  const config = getConfig();
  const privateKey = fs.readFileSync(config.privateKeyPath, 'utf-8');

  return new Octokit({
    authStrategy: createAppAuth,
    auth: {
      appId: config.appId,
      privateKey,
      installationId,
    },
  });
}

// ─── Diff and file fetching (Phase 2) ───

export async function fetchDiff(
  octokit: Octokit,
  pr: PullRequestInfo,
): Promise<string> {
  const response = await octokit.pulls.get({
    owner: pr.owner,
    repo: pr.repo,
    pull_number: pr.number,
    mediaType: { format: 'diff' },
  });

  return response.data as unknown as string;
}

export async function fetchChangedFiles(
  octokit: Octokit,
  pr: PullRequestInfo,
  ignorePaths: string[] = [],
): Promise<ChangedFile[]> {
  const files: ChangedFile[] = [];
  let page = 1;

  while (true) {
    const response = await octokit.pulls.listFiles({
      owner: pr.owner,
      repo: pr.repo,
      pull_number: pr.number,
      per_page: 100,
      page,
    });

    if (response.data.length === 0) break;

    for (const file of response.data) {
      if (shouldSkipFile(file.filename, ignorePaths)) continue;

      files.push({
        filename: file.filename,
        status: file.status as ChangedFile['status'],
        additions: file.additions,
        deletions: file.deletions,
        patch: file.patch,
      });
    }

    if (response.data.length < 100) break;
    page++;
  }

  return files;
}

/**
 * Fetch the full content of a file from a specific ref.
 * Used by the agentic tools (Phase 9).
 */
export async function fetchFileContent(
  octokit: Octokit,
  owner: string,
  repo: string,
  path: string,
  ref: string,
): Promise<string | null> {
  try {
    const response = await octokit.repos.getContent({ owner, repo, path, ref });
    if ('content' in response.data && response.data.type === 'file') {
      return Buffer.from(response.data.content, 'base64').toString('utf-8');
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Fetch the PR description and linked issues (Phase 2).
 */
export async function fetchPRContext(
  octokit: Octokit,
  pr: PullRequestInfo,
): Promise<{ description: string; linkedIssues: string[] }> {
  const description = pr.body || '(no description)';

  // Extract issue references from PR body: #123, owner/repo#123
  const issuePattern = /(?:(?:[\w.-]+\/[\w.-]+)?#(\d+))/g;
  const linkedIssueNumbers: string[] = [];
  let match;
  while ((match = issuePattern.exec(description)) !== null) {
    linkedIssueNumbers.push(match[0]);
  }

  return { description, linkedIssues: linkedIssueNumbers };
}

// ─── Review posting (Phase 2 + 3) ───

/**
 * Post a single summary comment on the PR (Phase 2 MVP).
 */
export async function postSummaryComment(
  octokit: Octokit,
  pr: PullRequestInfo,
  summary: string,
): Promise<void> {
  await octokit.issues.createComment({
    owner: pr.owner,
    repo: pr.repo,
    issue_number: pr.number,
    body: summary + BOT_SIGNATURE,
  });
}

/**
 * Post a batched review with inline comments (Phase 3).
 */
export async function postBatchedReview(
  octokit: Octokit,
  pr: PullRequestInfo,
  findings: Finding[],
  summary: string,
): Promise<void> {
  if (findings.length === 0) {
    // LGTM path (Phase 8)
    await postSummaryComment(octokit, pr, summary);
    return;
  }

  const comments = findings.map((f) => ({
    path: f.file,
    line: f.line,
    side: f.side as 'LEFT' | 'RIGHT',
    body: formatFindingComment(f),
  }));

  await octokit.pulls.createReview({
    owner: pr.owner,
    repo: pr.repo,
    pull_number: pr.number,
    commit_id: pr.headSha,
    event: 'COMMENT',
    body: summary + BOT_SIGNATURE,
    comments,
  });
}

function formatFindingComment(finding: Finding): string {
  const severityEmoji =
    finding.severity === 'error' ? '🔴' : finding.severity === 'warning' ? '🟡' : 'ℹ️';
  const confidenceStr = `${Math.round(finding.confidence * 100)}%`;

  let body = `${severityEmoji} **${finding.category}** (${finding.severity}, confidence: ${confidenceStr})\n\n`;
  body += `${finding.message}\n\n`;
  body += `**Evidence** (${finding.evidenceSource}):\n`;
  body += `> ${finding.evidence}\n`;

  if (finding.suggestion) {
    body += `\n**Suggestion:** ${finding.suggestion}\n`;
  }

  return body;
}

// ─── Utility: Search repo via code search (Phase 9 tool) ───

export async function searchCode(
  octokit: Octokit,
  owner: string,
  repo: string,
  query: string,
): Promise<Array<{ file: string; matches: string[] }>> {
  try {
    const response = await octokit.search.code({
      q: `${query} repo:${owner}/${repo}`,
      per_page: 10,
    });

    return response.data.items.map((item) => ({
      file: item.path,
      matches: (item.text_matches ?? []).map((m) => m.fragment ?? ''),
    }));
  } catch {
    return [];
  }
}
