import {
  SandboxResult,
  ExecutionResult,
  TestComparison,
  TestFailure,
  CoverageResult,
  ChangedLineCoverage,
  ParsedDiff,
  PullRequestInfo,
} from '../types';
import { getChangedLineNumbers } from './diffParser';

/**
 * Phase 6: Compare test results between base and PR branches.
 *
 * Runs tests on both branches and reports:
 *  - New failures (introduced by the PR)
 *  - Pre-existing failures (already broken on base)
 *  - Fixed tests (passing on PR but failing on base)
 *  - New tests (not present on base)
 */
export async function compareTestResults(
  prResult: SandboxResult,
  baseResult: SandboxResult,
): Promise<TestComparison> {
  const prFailures = parseTestFailures(prResult.test);
  const baseFailures = parseTestFailures(baseResult.test);

  const baseFailureNames = new Set(baseFailures.map((f) => f.testName));
  const prFailureNames = new Set(prFailures.map((f) => f.testName));

  const newFailures: TestFailure[] = prFailures
    .filter((f) => !baseFailureNames.has(f.testName))
    .map((f) => ({ ...f, isNew: true }));

  const preExistingFailures: TestFailure[] = prFailures
    .filter((f) => baseFailureNames.has(f.testName))
    .map((f) => ({ ...f, isNew: false }));

  const fixedTests = baseFailures
    .filter((f) => !prFailureNames.has(f.testName))
    .map((f) => f.testName);

  // New tests: tests that appear in PR output but not in base output
  const baseTestNames = new Set(parseAllTestNames(baseResult.test.stdout));
  const prTestNames = parseAllTestNames(prResult.test.stdout);
  const newTests = prTestNames.filter((name) => !baseTestNames.has(name));

  return { newFailures, preExistingFailures, fixedTests, newTests };
}

/**
 * Phase 6: Compute coverage on changed lines only.
 */
export function computeChangedLineCoverage(
  coverageJson: string,
  parsedDiff: ParsedDiff,
): CoverageResult {
  const changedLineCoverage: ChangedLineCoverage[] = [];
  let totalChanged = 0;
  let coveredChanged = 0;

  try {
    const coverage = JSON.parse(coverageJson);

    for (const file of parsedDiff.files) {
      if (file.isDeleted) continue;

      const changedLines = getChangedLineNumbers(parsedDiff, file.filename);
      if (changedLines.length === 0) continue;

      // Look up coverage data for this file
      // c8/istanbul JSON format: { "/abs/path": { lineMap: {...}, s: {...}, ... } }
      const fileCoverage = findFileCoverage(coverage, file.filename);
      if (!fileCoverage) {
        // No coverage data — mark all changed lines as uncovered
        for (const line of changedLines) {
          changedLineCoverage.push({ file: file.filename, line, covered: false });
          totalChanged++;
        }
        continue;
      }

      for (const line of changedLines) {
        const isCovered = isLineCovered(fileCoverage, line);
        changedLineCoverage.push({ file: file.filename, line, covered: isCovered });
        totalChanged++;
        if (isCovered) coveredChanged++;
      }
    }
  } catch {
    // Coverage parsing failure — return empty
  }

  return {
    totalLines: totalChanged,
    coveredLines: coveredChanged,
    percentage: totalChanged > 0 ? (coveredChanged / totalChanged) * 100 : 100,
    changedLineCoverage,
  };
}

// ─── Helpers ───

/**
 * Parse test failures from test output.
 * Handles Jest, Mocha, and Vitest output formats.
 */
function parseTestFailures(testResult: ExecutionResult): TestFailure[] {
  const failures: TestFailure[] = [];
  const output = testResult.stdout + '\n' + testResult.stderr;

  // Jest-style: "● Test Suite Name › test name"
  const jestPattern = /● (.+?) › (.+?)(?:\n|$)/g;
  let match;
  while ((match = jestPattern.exec(output)) !== null) {
    failures.push({
      testName: `${match[1]} › ${match[2]}`,
      file: match[1],
      message: extractFailureMessage(output, match.index),
      isNew: false,
    });
  }

  // Also try: "FAIL src/path/to/test.ts" then "✕ test name"
  const failFilePattern = /FAIL\s+(\S+)/g;
  const failTestPattern = /[✕×✗]\s+(.+?)(?:\s+\(\d+\s*ms\))?$/gm;

  let currentFile = '';
  while ((match = failFilePattern.exec(output)) !== null) {
    currentFile = match[1];
  }

  while ((match = failTestPattern.exec(output)) !== null) {
    const testName = match[1].trim();
    if (!failures.some((f) => f.testName.includes(testName))) {
      failures.push({
        testName,
        file: currentFile,
        message: '',
        isNew: false,
      });
    }
  }

  return failures;
}

function parseAllTestNames(output: string): string[] {
  const names: string[] = [];
  // Jest: "✓ test name" or "✕ test name"
  const testPattern = /[✓✕×✗√]\s+(.+?)(?:\s+\(\d+\s*ms\))?$/gm;
  let match;
  while ((match = testPattern.exec(output)) !== null) {
    names.push(match[1].trim());
  }
  return names;
}

function extractFailureMessage(output: string, startIndex: number): string {
  const remaining = output.substring(startIndex);
  const lines = remaining.split('\n').slice(1, 10);
  return lines
    .filter((l) => l.trim() && !l.startsWith('●') && !l.startsWith('FAIL'))
    .join('\n')
    .substring(0, 500);
}

function findFileCoverage(
  coverage: Record<string, unknown>,
  filename: string,
): Record<string, unknown> | null {
  // Try exact match first, then suffix match
  for (const [path, data] of Object.entries(coverage)) {
    if (path.endsWith(filename) || path.includes(`/${filename}`)) {
      return data as Record<string, unknown>;
    }
  }
  return null;
}

function isLineCovered(fileCoverage: Record<string, unknown>, line: number): boolean {
  // Istanbul/c8 format: statementMap + s (statement counts)
  const statementMap = fileCoverage.statementMap as Record<string, { start: { line: number }; end: { line: number } }> | undefined;
  const s = fileCoverage.s as Record<string, number> | undefined;

  if (!statementMap || !s) return false;

  for (const [key, range] of Object.entries(statementMap)) {
    if (line >= range.start.line && line <= range.end.line) {
      return (s[key] ?? 0) > 0;
    }
  }

  return false;
}
