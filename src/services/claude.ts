import Anthropic from '@anthropic-ai/sdk';
import { getConfig } from '../config';
import {
  Finding,
  FindingCategory,
  Severity,
  EvidenceSource,
  ChangedFile,
  SandboxResult,
  VerdictConfig,
} from '../types';

// ─── Claude client singleton ───

let _client: Anthropic | null = null;

function getClient(): Anthropic {
  if (!_client) {
    _client = new Anthropic({ apiKey: getConfig().anthropicApiKey });
  }
  return _client;
}

// ─── Structured output schema for findings (Phase 3 / 7) ───

const FINDING_SCHEMA = {
  type: 'object' as const,
  properties: {
    findings: {
      type: 'array' as const,
      items: {
        type: 'object' as const,
        required: ['file', 'line', 'side', 'severity', 'category', 'confidence', 'message', 'evidence', 'evidenceSource'],
        properties: {
          file: { type: 'string' as const, description: 'Path to the file' },
          line: { type: 'number' as const, description: 'Line number in the diff (new file side for additions)' },
          side: { type: 'string' as const, enum: ['LEFT', 'RIGHT'], description: 'LEFT for deletions, RIGHT for additions' },
          severity: { type: 'string' as const, enum: ['info', 'warning', 'error'] },
          category: { type: 'string' as const, enum: ['bug', 'security', 'performance', 'style', 'logic', 'error_handling', 'type_safety', 'test_coverage', 'other'] },
          confidence: { type: 'number' as const, minimum: 0, maximum: 1, description: 'Confidence 0.0–1.0' },
          message: { type: 'string' as const, description: 'Clear explanation of the issue' },
          evidence: { type: 'string' as const, description: 'Concrete evidence: test output, coverage gap, type error, lint error, or quoted code from the diff' },
          evidenceSource: { type: 'string' as const, enum: ['test', 'coverage', 'type_error', 'lint', 'code'] },
          suggestion: { type: 'string' as const, description: 'Optional fix suggestion' },
        },
      },
    },
    summary: { type: 'string' as const, description: 'One-paragraph summary of the review' },
  },
  required: ['findings', 'summary'],
};

// ─── Token tracking ───

export interface TokenUsage {
  input: number;
  output: number;
}

// ─── Phase 2: MVP summary review ───

export async function generateSummaryReview(
  diff: string,
  files: ChangedFile[],
  prDescription: string,
  linkedIssues: string[],
): Promise<{ summary: string; tokens: TokenUsage }> {
  const client = getClient();

  const fileList = files.map((f) => `${f.status} ${f.filename} (+${f.additions} -${f.deletions})`).join('\n');

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 1024,
    messages: [
      {
        role: 'user',
        content: `You are Verdict, a code-review bot. Review this pull request and provide a brief, helpful summary.

## PR Description
${prDescription}

${linkedIssues.length > 0 ? `## Linked Issues\n${linkedIssues.join(', ')}` : ''}

## Changed Files
${fileList}

## Diff
\`\`\`diff
${truncateDiff(diff, 30000)}
\`\`\`

Provide a concise summary (2–4 sentences) of what this PR does. If everything looks clean, say so. If you spot obvious issues, mention them briefly. Keep your response short and actionable.`,
      },
    ],
  });

  const summary = extractText(response);
  const tokens: TokenUsage = {
    input: response.usage.input_tokens,
    output: response.usage.output_tokens,
  };

  return { summary, tokens };
}

// ─── Phase 7: Evidence-grounded analysis ───

export async function generateEvidenceGroundedReview(
  diff: string,
  files: ChangedFile[],
  prDescription: string,
  sandboxResult: SandboxResult | null,
  config: VerdictConfig,
  contributingGuide: string | null,
): Promise<{ findings: Finding[]; summary: string; tokens: TokenUsage }> {
  const client = getClient();

  const fileList = files
    .map((f) => `${f.status} ${f.filename} (+${f.additions} -${f.deletions})`)
    .join('\n');

  let executionContext = '';
  if (sandboxResult) {
    executionContext = formatSandboxResults(sandboxResult);
  }

  let customRulesSection = '';
  if (config.customRules.length > 0) {
    customRulesSection = `\n## Custom Rules\n${config.customRules.map((r) => `- ${r}`).join('\n')}`;
  }

  let contributingSection = '';
  if (contributingGuide) {
    contributingSection = `\n## Project Contributing Guide\n${truncate(contributingGuide, 3000)}`;
  }

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 4096,
    messages: [
      {
        role: 'user',
        content: `You are Verdict, a precise code-review bot for Node/TypeScript projects.

RULES:
1. Every finding MUST include concrete evidence. If you cannot point to a specific test failure, coverage gap, type error, lint error, or problematic code pattern in the diff, DO NOT report it.
2. Prioritize bugs, security issues, and logic errors over style.
3. Be specific: cite the exact line, the exact problem, and why it matters.
4. If the code is correct and well-written, return an empty findings array.
5. Keep confidence values honest. Only use > 0.8 for findings backed by tool output (test failures, type errors).

## PR Description
${prDescription}

## Changed Files
${fileList}

## Diff
\`\`\`diff
${truncateDiff(diff, 25000)}
\`\`\`
${executionContext}${customRulesSection}${contributingSection}

Return your analysis as JSON matching this schema:
${JSON.stringify(FINDING_SCHEMA, null, 2)}

Respond ONLY with valid JSON.`,
      },
    ],
  });

  const text = extractText(response);
  const tokens: TokenUsage = {
    input: response.usage.input_tokens,
    output: response.usage.output_tokens,
  };

  try {
    const parsed = JSON.parse(cleanJsonResponse(text));
    const findings: Finding[] = (parsed.findings || []).map((f: Record<string, unknown>, i: number) => ({
      id: `finding-${i}`,
      file: f.file as string,
      line: f.line as number,
      side: (f.side as string) || 'RIGHT',
      severity: f.severity as Severity,
      category: f.category as FindingCategory,
      confidence: f.confidence as number,
      message: f.message as string,
      evidence: f.evidence as string,
      evidenceSource: f.evidenceSource as EvidenceSource,
      suggestion: (f.suggestion as string) || undefined,
    }));

    return { findings, summary: parsed.summary || '', tokens };
  } catch (err) {
    return {
      findings: [],
      summary: `Review analysis completed but output parsing failed. Raw summary: ${text.substring(0, 200)}`,
      tokens,
    };
  }
}

// ─── Phase 8: Critic pass ───

export async function runCriticPass(
  findings: Finding[],
  diff: string,
  sandboxResult: SandboxResult | null,
): Promise<{ surviving: Finding[]; rejected: Finding[]; tokens: TokenUsage }> {
  if (findings.length === 0) {
    return { surviving: [], rejected: [], tokens: { input: 0, output: 0 } };
  }

  const client = getClient();

  const findingDescriptions = findings
    .map((f, i) => `[${i}] ${f.severity} in ${f.file}:${f.line} — ${f.message}\n    Evidence: ${f.evidence}`)
    .join('\n\n');

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 2048,
    messages: [
      {
        role: 'user',
        content: `You are a critic reviewing code-review findings for false positives.

For each finding below, try to REFUTE it. Consider:
- Is the evidence actually valid?
- Could the code be correct despite the concern?
- Is this a stylistic preference rather than a real issue?
- Is there context in the diff that makes this finding wrong?

## Findings
${findingDescriptions}

## Diff (for context)
\`\`\`diff
${truncateDiff(diff, 15000)}
\`\`\`

${sandboxResult ? `## Execution Results\n${formatSandboxResults(sandboxResult)}` : ''}

Return JSON: { "verdicts": [{ "index": <number>, "keep": <boolean>, "reason": "<why keep or reject>" }] }

Respond ONLY with valid JSON.`,
      },
    ],
  });

  const text = extractText(response);
  const tokens: TokenUsage = {
    input: response.usage.input_tokens,
    output: response.usage.output_tokens,
  };

  try {
    const parsed = JSON.parse(cleanJsonResponse(text));
    const verdicts: Array<{ index: number; keep: boolean; reason: string }> = parsed.verdicts || [];

    const keepIndices = new Set(verdicts.filter((v) => v.keep).map((v) => v.index));
    const surviving = findings.filter((_, i) => keepIndices.has(i));
    const rejected = findings.filter((_, i) => !keepIndices.has(i));

    return { surviving, rejected, tokens };
  } catch {
    // If critic fails, keep all findings (conservative)
    return { surviving: findings, rejected: [], tokens };
  }
}

// ─── Phase 9: Agentic tool definitions ───

export function getAgenticTools(): Anthropic.Tool[] {
  return [
    {
      name: 'read_file',
      description: 'Read the full contents of a file from the repository at the PR head ref.',
      input_schema: {
        type: 'object' as const,
        properties: {
          path: { type: 'string' as const, description: 'File path relative to repo root' },
        },
        required: ['path'],
      },
    },
    {
      name: 'grep_codebase',
      description: 'Search for a pattern across the codebase. Returns matching file paths and line snippets.',
      input_schema: {
        type: 'object' as const,
        properties: {
          pattern: { type: 'string' as const, description: 'Search pattern (regex supported)' },
          fileGlob: { type: 'string' as const, description: 'Optional glob to restrict files, e.g. "**/*.ts"' },
        },
        required: ['pattern'],
      },
    },
    {
      name: 'find_callers',
      description: 'Find all call sites of a function or method in the codebase.',
      input_schema: {
        type: 'object' as const,
        properties: {
          functionName: { type: 'string' as const, description: 'Name of the function or method' },
        },
        required: ['functionName'],
      },
    },
    {
      name: 'view_related_tests',
      description: 'Find and read test files related to a given source file.',
      input_schema: {
        type: 'object' as const,
        properties: {
          sourceFile: { type: 'string' as const, description: 'Path to the source file' },
        },
        required: ['sourceFile'],
      },
    },
  ];
}

// ─── Helpers ───

function extractText(response: Anthropic.Message): string {
  return response.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

function truncateDiff(diff: string, maxChars: number): string {
  if (diff.length <= maxChars) return diff;
  return diff.substring(0, maxChars) + '\n\n... [diff truncated] ...';
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.substring(0, maxChars) + '\n... [truncated] ...';
}

function cleanJsonResponse(text: string): string {
  // Strip markdown code fences if present
  const match = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (match) return match[1].trim();
  return text.trim();
}

function formatSandboxResults(result: SandboxResult): string {
  let output = '\n## Execution Results\n';

  output += `### Build: ${result.build.success ? '✅ Passed' : '❌ Failed'}\n`;
  if (!result.build.success) {
    output += `\`\`\`\n${truncate(result.build.stderr || result.build.stdout, 3000)}\n\`\`\`\n`;
  }

  output += `### Tests: ${result.test.success ? '✅ Passed' : '❌ Failed'}\n`;
  if (!result.test.success) {
    output += `\`\`\`\n${truncate(result.test.stderr || result.test.stdout, 3000)}\n\`\`\`\n`;
  }

  if (result.coverage) {
    output += `### Coverage: ${result.coverage.percentage.toFixed(1)}% overall\n`;
    const uncovered = result.coverage.changedLineCoverage.filter((l) => !l.covered);
    if (uncovered.length > 0) {
      output += `Uncovered changed lines:\n`;
      for (const line of uncovered.slice(0, 20)) {
        output += `  - ${line.file}:${line.line}\n`;
      }
    }
  }

  if (result.tsc && !result.tsc.success) {
    output += `### TypeScript: ❌ Type errors\n`;
    output += `\`\`\`\n${truncate(result.tsc.stdout || result.tsc.stderr, 2000)}\n\`\`\`\n`;
  }

  if (result.lint && !result.lint.success) {
    output += `### ESLint: ⚠️ Lint issues\n`;
    output += `\`\`\`\n${truncate(result.lint.stdout || result.lint.stderr, 2000)}\n\`\`\`\n`;
  }

  return output;
}
