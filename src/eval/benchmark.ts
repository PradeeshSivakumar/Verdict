import {
  Finding,
  ReviewResult,
  Severity,
  FindingCategory,
  EvidenceSource,
} from '../types';

/**
 * Phase 10: Evaluation benchmark.
 *
 * Tests Verdict against a suite of PRs with known bugs and clean PRs.
 * Measures precision, recall, and false-alarm rate.
 */

// ─── Benchmark types ───

export interface BenchmarkCase {
  id: string;
  description: string;
  type: 'seeded_bug' | 'clean';
  diff: string;
  expectedFindings: ExpectedFinding[];
}

export interface ExpectedFinding {
  file: string;
  lineRange: [number, number];
  category: FindingCategory;
  severity: Severity;
}

export interface BenchmarkResult {
  caseId: string;
  type: 'seeded_bug' | 'clean';
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  findings: Finding[];
}

export interface BenchmarkSummary {
  totalCases: number;
  seededBugCases: number;
  cleanCases: number;
  totalSeededBugs: number;
  caughtBugs: number;
  missedBugs: number;
  falseAlarms: number;
  precision: number;
  recall: number;
  f1Score: number;
  falseAlarmRate: number; // false alarms per clean PR
  results: BenchmarkResult[];
}

// ─── Evaluation logic ───

export function evaluateResults(
  cases: BenchmarkCase[],
  reviews: Map<string, ReviewResult>,
): BenchmarkSummary {
  const results: BenchmarkResult[] = [];

  for (const benchmarkCase of cases) {
    const review = reviews.get(benchmarkCase.id);
    if (!review) continue;

    const result = evaluateSingleCase(benchmarkCase, review);
    results.push(result);
  }

  return computeSummary(cases, results);
}

function evaluateSingleCase(
  benchmarkCase: BenchmarkCase,
  review: ReviewResult,
): BenchmarkResult {
  if (benchmarkCase.type === 'clean') {
    // For clean PRs, any finding is a false positive
    return {
      caseId: benchmarkCase.id,
      type: 'clean',
      truePositives: 0,
      falsePositives: review.findings.length,
      falseNegatives: 0,
      findings: review.findings,
    };
  }

  // For seeded-bug PRs, match findings to expected bugs
  let truePositives = 0;
  let falseNegatives = 0;
  const matchedFindings = new Set<string>();

  for (const expected of benchmarkCase.expectedFindings) {
    const matched = review.findings.find(
      (f) =>
        f.file === expected.file &&
        f.line >= expected.lineRange[0] &&
        f.line <= expected.lineRange[1] &&
        !matchedFindings.has(f.id),
    );

    if (matched) {
      truePositives++;
      matchedFindings.add(matched.id);
    } else {
      falseNegatives++;
    }
  }

  const falsePositives = review.findings.filter((f) => !matchedFindings.has(f.id)).length;

  return {
    caseId: benchmarkCase.id,
    type: 'seeded_bug',
    truePositives,
    falsePositives,
    falseNegatives,
    findings: review.findings,
  };
}

function computeSummary(
  cases: BenchmarkCase[],
  results: BenchmarkResult[],
): BenchmarkSummary {
  const seededBugCases = cases.filter((c) => c.type === 'seeded_bug').length;
  const cleanCases = cases.filter((c) => c.type === 'clean').length;
  const totalSeededBugs = cases.reduce((sum, c) => sum + c.expectedFindings.length, 0);

  const totalTP = results.reduce((s, r) => s + r.truePositives, 0);
  const totalFP = results.reduce((s, r) => s + r.falsePositives, 0);
  const totalFN = results.reduce((s, r) => s + r.falseNegatives, 0);

  const precision = totalTP + totalFP > 0 ? totalTP / (totalTP + totalFP) : 1;
  const recall = totalTP + totalFN > 0 ? totalTP / (totalTP + totalFN) : 0;
  const f1Score = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  const cleanFalseAlarms = results
    .filter((r) => r.type === 'clean')
    .reduce((s, r) => s + r.falsePositives, 0);
  const falseAlarmRate = cleanCases > 0 ? cleanFalseAlarms / cleanCases : 0;

  return {
    totalCases: cases.length,
    seededBugCases,
    cleanCases,
    totalSeededBugs,
    caughtBugs: totalTP,
    missedBugs: totalFN,
    falseAlarms: totalFP,
    precision,
    recall,
    f1Score,
    falseAlarmRate,
    results,
  };
}

/**
 * Format the benchmark summary as a markdown table for the README.
 */
export function formatBenchmarkTable(summary: BenchmarkSummary): string {
  const lines = [
    '## Verdict Evaluation Results\n',
    '| Metric | Value |',
    '|--------|-------|',
    `| Total test cases | ${summary.totalCases} |`,
    `| Seeded-bug PRs | ${summary.seededBugCases} |`,
    `| Clean PRs | ${summary.cleanCases} |`,
    `| Total seeded bugs | ${summary.totalSeededBugs} |`,
    `| Bugs caught | ${summary.caughtBugs} |`,
    `| Bugs missed | ${summary.missedBugs} |`,
    `| False alarms | ${summary.falseAlarms} |`,
    `| **Precision** | **${(summary.precision * 100).toFixed(1)}%** |`,
    `| **Recall** | **${(summary.recall * 100).toFixed(1)}%** |`,
    `| **F1 Score** | **${(summary.f1Score * 100).toFixed(1)}%** |`,
    `| False alarm rate (per clean PR) | ${summary.falseAlarmRate.toFixed(2)} |`,
    '',
    '### Per-Case Results\n',
    '| Case | Type | TP | FP | FN | Findings |',
    '|------|------|----|----|-----|----------|',
  ];

  for (const r of summary.results) {
    lines.push(
      `| ${r.caseId} | ${r.type} | ${r.truePositives} | ${r.falsePositives} | ${r.falseNegatives} | ${r.findings.length} |`,
    );
  }

  return lines.join('\n');
}
