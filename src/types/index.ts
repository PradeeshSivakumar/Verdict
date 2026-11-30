// ─── Verdict Type Definitions ───

import { Context } from 'probot';

// ─── GitHub / PR types ───

export interface PullRequestInfo {
  owner: string;
  repo: string;
  number: number;
  title: string;
  body: string | null;
  headSha: string;
  baseSha: string;
  headRef: string;
  baseRef: string;
  author: string;
  isFork: boolean;
  installationId: number;
}

export interface ChangedFile {
  filename: string;
  status: 'added' | 'modified' | 'removed' | 'renamed';
  additions: number;
  deletions: number;
  patch?: string;
}

export interface DiffHunk {
  file: string;
  startLine: number;
  endLine: number;
  header: string;
  lines: DiffLine[];
}

export interface DiffLine {
  type: 'add' | 'remove' | 'context';
  content: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

export interface ParsedDiff {
  files: FileDiff[];
}

export interface FileDiff {
  filename: string;
  hunks: DiffHunk[];
  isNew: boolean;
  isDeleted: boolean;
  isRenamed: boolean;
}

// ─── Review / Finding types ───

export type Severity = 'info' | 'warning' | 'error';
export type EvidenceSource = 'test' | 'coverage' | 'type_error' | 'lint' | 'code';
export type FindingCategory =
  | 'bug'
  | 'security'
  | 'performance'
  | 'style'
  | 'logic'
  | 'error_handling'
  | 'type_safety'
  | 'test_coverage'
  | 'other';

export interface Finding {
  id: string;
  file: string;
  line: number;
  side: 'LEFT' | 'RIGHT';
  severity: Severity;
  category: FindingCategory;
  confidence: number; // 0.0 – 1.0
  message: string;
  evidence: string;
  evidenceSource: EvidenceSource;
  suggestion?: string;
}

export interface ReviewResult {
  prId: number;
  headSha: string;
  verdict: 'lgtm' | 'comments';
  findings: Finding[];
  summary: string;
  durationMs: number;
  tokenCost: { input: number; output: number };
}

// ─── Sandbox / execution types ───

export interface SandboxResult {
  build: ExecutionResult;
  test: ExecutionResult;
  coverage?: CoverageResult;
  tsc?: ExecutionResult;
  lint?: ExecutionResult;
}

export interface ExecutionResult {
  success: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export interface CoverageResult {
  totalLines: number;
  coveredLines: number;
  percentage: number;
  changedLineCoverage: ChangedLineCoverage[];
}

export interface ChangedLineCoverage {
  file: string;
  line: number;
  covered: boolean;
}

export interface TestComparison {
  newFailures: TestFailure[];
  preExistingFailures: TestFailure[];
  fixedTests: string[];
  newTests: string[];
}

export interface TestFailure {
  testName: string;
  file: string;
  message: string;
  isNew: boolean;
}

// ─── Configuration types ───

export interface VerdictConfig {
  ignorePaths: string[];
  severityFloor: Severity;
  commentCap: number;
  confidenceThreshold: number;
  enableSandbox: boolean;
  enableCriticPass: boolean;
  customRules: string[];
  language?: string;
  framework?: string;
}

export const DEFAULT_CONFIG: VerdictConfig = {
  ignorePaths: [
    '*.lock',
    '*.generated.*',
    'dist/**',
    'coverage/**',
    '__snapshots__/**',
  ],
  severityFloor: 'warning',
  commentCap: 8,
  confidenceThreshold: 0.7,
  enableSandbox: true,
  enableCriticPass: true,
  customRules: [],
};

// ─── Job queue types ───

export interface ReviewJobData {
  pr: PullRequestInfo;
  config: VerdictConfig;
  timestamp: number;
}

export interface ReviewJobResult {
  success: boolean;
  review?: ReviewResult;
  error?: string;
}

// ─── Database model types ───

export interface PRRecord {
  id: number;
  owner: string;
  repo: string;
  number: number;
  title: string;
  author: string;
  created_at: string;
  updated_at: string;
}

export interface ReviewRunRecord {
  id: number;
  pr_id: number;
  head_sha: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  verdict: 'lgtm' | 'comments' | null;
  summary: string | null;
  finding_count: number;
  duration_ms: number | null;
  input_tokens: number;
  output_tokens: number;
  created_at: string;
  completed_at: string | null;
}

export interface FindingRecord {
  id: number;
  review_run_id: number;
  file: string;
  line: number;
  severity: Severity;
  category: FindingCategory;
  confidence: number;
  message: string;
  evidence: string;
  evidence_source: EvidenceSource;
  feedback: 'resolved' | 'dismissed' | 'downvoted' | null;
  created_at: string;
}

// ─── Utility types ───

export type PRWebhookContext = Context<'pull_request'>;

export const BOT_SIGNATURE = '\n\n---\n*Reviewed by Verdict*';
