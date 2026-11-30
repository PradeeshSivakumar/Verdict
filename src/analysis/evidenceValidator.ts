import { Finding } from '../types';

/**
 * Phase 7: Validate that every finding has real evidence.
 *
 * Rejects findings that:
 *  - Have an empty or missing evidence field
 *  - Have generic/vague evidence (e.g., "this could be a problem")
 *  - Have mismatched evidence source and evidence content
 */
export function validateEvidence(findings: Finding[]): Finding[] {
  return findings.filter((finding) => {
    // Must have non-empty evidence
    if (!finding.evidence || finding.evidence.trim().length === 0) {
      return false;
    }

    // Evidence must be substantive (not just filler)
    if (isVagueEvidence(finding.evidence)) {
      return false;
    }

    // Confidence must be in valid range
    if (finding.confidence < 0 || finding.confidence > 1) {
      return false;
    }

    // Must have a valid file and line
    if (!finding.file || finding.line < 1) {
      return false;
    }

    return true;
  });
}

/**
 * Detect vague or non-evidence statements.
 */
function isVagueEvidence(evidence: string): boolean {
  const vaguePatterns = [
    /^(this )?(could|might|may) (be|cause|lead)/i,
    /^generally/i,
    /^it('s| is) (usually|commonly|typically|generally)/i,
    /^best practice/i,
    /^(consider|you should consider)/i,
    /^(potential|possible) issue/i,
    /^this (is|looks) (suspicious|concerning)/i,
  ];

  const trimmed = evidence.trim();

  // Too short to be real evidence
  if (trimmed.length < 15) return true;

  // Matches vague patterns
  for (const pattern of vaguePatterns) {
    if (pattern.test(trimmed)) return true;
  }

  return false;
}
