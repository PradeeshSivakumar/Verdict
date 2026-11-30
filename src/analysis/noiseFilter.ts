import { Finding } from '../types';

/**
 * Phase 8: Noise control — confidence filtering, dedup, ranking, and capping.
 */

// ─── 8a: Confidence threshold ───

export function filterByConfidence(findings: Finding[], threshold: number): Finding[] {
  return findings.filter((f) => f.confidence >= threshold);
}

// ─── 8c: Dedup with lint output ───

/**
 * Remove findings that duplicate ESLint output.
 * If a finding's message matches a lint error on the same file+line, it's redundant.
 */
export function dedupeWithLintErrors(findings: Finding[], lintOutput: string): Finding[] {
  const lintErrors = parseLintErrors(lintOutput);

  return findings.filter((finding) => {
    // If this finding is about a lint issue and there's already a lint error on the same line,
    // the linter already caught it — no need to report it twice.
    if (finding.evidenceSource === 'lint') {
      const isDuplicate = lintErrors.some(
        (lint) =>
          lint.file === finding.file &&
          lint.line === finding.line,
      );
      if (isDuplicate) return false;
    }
    return true;
  });
}

// ─── 8e: Rank and cap ───

/**
 * Rank findings by severity × confidence and cap at the maximum.
 */
export function rankAndCap(findings: Finding[], cap: number): Finding[] {
  const severityWeights: Record<string, number> = {
    error: 3,
    warning: 2,
    info: 1,
  };

  return findings
    .sort((a, b) => {
      const scoreA = (severityWeights[a.severity] ?? 1) * a.confidence;
      const scoreB = (severityWeights[b.severity] ?? 1) * b.confidence;
      return scoreB - scoreA; // Descending
    })
    .slice(0, cap);
}

// ─── Helpers ───

interface LintError {
  file: string;
  line: number;
  rule: string;
  message: string;
}

function parseLintErrors(lintOutput: string): LintError[] {
  const errors: LintError[] = [];

  try {
    // ESLint JSON format
    const results = JSON.parse(lintOutput);
    if (Array.isArray(results)) {
      for (const fileResult of results) {
        const filePath = fileResult.filePath || '';
        const messages = fileResult.messages || [];
        for (const msg of messages) {
          errors.push({
            file: normalizeFilePath(filePath),
            line: msg.line || 0,
            rule: msg.ruleId || '',
            message: msg.message || '',
          });
        }
      }
    }
  } catch {
    // Try line-by-line format: "file:line:col: message (rule)"
    const linePattern = /^(.+?):(\d+):\d+:\s+(.+?)(?:\s+\((.+?)\))?$/gm;
    let match;
    while ((match = linePattern.exec(lintOutput)) !== null) {
      errors.push({
        file: normalizeFilePath(match[1]),
        line: parseInt(match[2], 10),
        message: match[3],
        rule: match[4] || '',
      });
    }
  }

  return errors;
}

function normalizeFilePath(filepath: string): string {
  // Remove absolute path prefixes to match relative finding paths
  return filepath.replace(/^.*\/workspace\/repo\//, '').replace(/^\//, '');
}
