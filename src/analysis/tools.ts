import { Octokit } from '@octokit/rest';
import { PullRequestInfo } from '../types';
import { fetchFileContent, searchCode } from '../services/github';
import { createOctokit } from '../services/github';

/**
 * Phase 9: Agentic tools for Claude.
 *
 * These functions are called when Claude uses tool_use to explore
 * the repository beyond the diff. Each has a budget cost of 1.
 */

const MAX_TOOL_CALLS = 10;

export interface ToolCallTracker {
  calls: number;
  budget: number;
}

export function createToolTracker(budget: number = MAX_TOOL_CALLS): ToolCallTracker {
  return { calls: 0, budget };
}

export function hasToolBudget(tracker: ToolCallTracker): boolean {
  return tracker.calls < tracker.budget;
}

/**
 * Handle a tool call from Claude.
 */
export async function handleToolCall(
  toolName: string,
  args: Record<string, string>,
  pr: PullRequestInfo,
  tracker: ToolCallTracker,
): Promise<string> {
  if (!hasToolBudget(tracker)) {
    return 'Tool budget exhausted. No more tool calls allowed for this review.';
  }

  tracker.calls++;
  const octokit = createOctokit(pr.installationId);

  switch (toolName) {
    case 'read_file':
      return await toolReadFile(octokit, pr, args.path);

    case 'grep_codebase':
      return await toolGrepCodebase(octokit, pr, args.pattern, args.fileGlob);

    case 'find_callers':
      return await toolFindCallers(octokit, pr, args.functionName);

    case 'view_related_tests':
      return await toolViewRelatedTests(octokit, pr, args.sourceFile);

    default:
      return `Unknown tool: ${toolName}`;
  }
}

// ─── Tool implementations ───

async function toolReadFile(
  octokit: Octokit,
  pr: PullRequestInfo,
  filePath: string,
): Promise<string> {
  const content = await fetchFileContent(
    octokit,
    pr.owner,
    pr.repo,
    filePath,
    pr.headSha,
  );

  if (!content) {
    return `File not found: ${filePath}`;
  }

  // Truncate very large files
  if (content.length > 10000) {
    return content.substring(0, 10000) + '\n\n... [truncated, file is very large] ...';
  }

  return content;
}

async function toolGrepCodebase(
  octokit: Octokit,
  pr: PullRequestInfo,
  pattern: string,
  _fileGlob?: string,
): Promise<string> {
  const results = await searchCode(octokit, pr.owner, pr.repo, pattern);

  if (results.length === 0) {
    return `No matches found for pattern: ${pattern}`;
  }

  return results
    .map((r) => {
      const matches = r.matches.length > 0 ? `\n${r.matches.join('\n')}` : '';
      return `📁 ${r.file}${matches}`;
    })
    .join('\n\n');
}

async function toolFindCallers(
  octokit: Octokit,
  pr: PullRequestInfo,
  functionName: string,
): Promise<string> {
  // Search for the function name being called
  const callPatterns = [
    `${functionName}(`,       // Direct call
    `.${functionName}(`,      // Method call
    `${functionName}<`,       // Generic call
  ];

  const allResults: Array<{ file: string; matches: string[] }> = [];

  for (const pattern of callPatterns) {
    const results = await searchCode(octokit, pr.owner, pr.repo, pattern);
    for (const r of results) {
      if (!allResults.some((existing) => existing.file === r.file)) {
        allResults.push(r);
      }
    }
  }

  if (allResults.length === 0) {
    return `No callers found for: ${functionName}`;
  }

  return `Found ${allResults.length} file(s) calling \`${functionName}\`:\n\n` +
    allResults
      .map((r) => `📁 ${r.file}\n${r.matches.join('\n')}`)
      .join('\n\n');
}

async function toolViewRelatedTests(
  octokit: Octokit,
  pr: PullRequestInfo,
  sourceFile: string,
): Promise<string> {
  // Derive test file candidates from the source file name
  const baseName = sourceFile.replace(/\.(ts|tsx|js|jsx)$/, '');
  const candidates = [
    `${baseName}.test.ts`,
    `${baseName}.test.tsx`,
    `${baseName}.spec.ts`,
    `${baseName}.spec.tsx`,
    `__tests__/${baseName.split('/').pop()}.test.ts`,
    `__tests__/${baseName.split('/').pop()}.test.tsx`,
  ];

  const foundTests: string[] = [];

  for (const testPath of candidates) {
    const content = await fetchFileContent(
      octokit,
      pr.owner,
      pr.repo,
      testPath,
      pr.headSha,
    );

    if (content) {
      const truncated = content.length > 5000
        ? content.substring(0, 5000) + '\n... [truncated]'
        : content;
      foundTests.push(`📁 ${testPath}\n\`\`\`\n${truncated}\n\`\`\``);
    }
  }

  if (foundTests.length === 0) {
    return `No test files found for: ${sourceFile}`;
  }

  return foundTests.join('\n\n');
}
