import { ParsedDiff, FileDiff, DiffHunk, DiffLine } from '../types';

/**
 * Parse a unified diff string into a structured representation.
 * Handles multi-hunk files, renames, and binary files.
 *
 * Phase 3: Maps findings to exact file, line, and side.
 */
export function parseDiff(rawDiff: string): ParsedDiff {
  const files: FileDiff[] = [];
  const fileChunks = splitByFiles(rawDiff);

  for (const chunk of fileChunks) {
    const fileDiff = parseFileDiff(chunk);
    if (fileDiff) {
      files.push(fileDiff);
    }
  }

  return { files };
}

/**
 * Split a unified diff into per-file chunks.
 */
function splitByFiles(rawDiff: string): string[] {
  const chunks: string[] = [];
  const lines = rawDiff.split('\n');
  let current: string[] = [];

  for (const line of lines) {
    if (line.startsWith('diff --git') && current.length > 0) {
      chunks.push(current.join('\n'));
      current = [];
    }
    current.push(line);
  }

  if (current.length > 0) {
    chunks.push(current.join('\n'));
  }

  return chunks;
}

/**
 * Parse a single file's diff chunk.
 */
function parseFileDiff(chunk: string): FileDiff | null {
  const lines = chunk.split('\n');
  if (lines.length === 0) return null;

  // Extract filename from the diff header
  const diffLine = lines[0];
  const filenameMatch = diffLine.match(/diff --git a\/(.+) b\/(.+)/);
  if (!filenameMatch) return null;

  const filename = filenameMatch[2]; // Use the "b" (new) path

  // Check for special cases
  const isNew = lines.some((l) => l.startsWith('new file mode'));
  const isDeleted = lines.some((l) => l.startsWith('deleted file mode'));
  const isRenamed = lines.some((l) => l.startsWith('rename from'));
  const isBinary = lines.some((l) => l.includes('Binary files'));

  if (isBinary) {
    return { filename, hunks: [], isNew, isDeleted, isRenamed };
  }

  // Parse hunks
  const hunks: DiffHunk[] = [];
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (const line of lines) {
    const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/);

    if (hunkMatch) {
      if (currentHunk) {
        currentHunk.endLine = newLine > 0 ? newLine - 1 : currentHunk.startLine;
        hunks.push(currentHunk);
      }

      oldLine = parseInt(hunkMatch[1], 10);
      newLine = parseInt(hunkMatch[2], 10);

      currentHunk = {
        file: filename,
        startLine: newLine,
        endLine: newLine,
        header: line,
        lines: [],
      };
      continue;
    }

    if (!currentHunk) continue;

    if (line.startsWith('+') && !line.startsWith('+++')) {
      currentHunk.lines.push({
        type: 'add',
        content: line.substring(1),
        newLineNumber: newLine,
      });
      newLine++;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      currentHunk.lines.push({
        type: 'remove',
        content: line.substring(1),
        oldLineNumber: oldLine,
      });
      oldLine++;
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({
        type: 'context',
        content: line.substring(1),
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      });
      oldLine++;
      newLine++;
    }
  }

  if (currentHunk) {
    currentHunk.endLine = newLine > 0 ? newLine - 1 : currentHunk.startLine;
    hunks.push(currentHunk);
  }

  return { filename, hunks, isNew, isDeleted, isRenamed };
}

/**
 * Check whether a file+line is within the diff's hunk ranges.
 * Used to validate that a finding can actually be posted as an inline comment.
 */
export function isLineInDiff(parsedDiff: ParsedDiff, file: string, line: number): boolean {
  const fileDiff = parsedDiff.files.find((f) => f.filename === file);
  if (!fileDiff) return false;

  return fileDiff.hunks.some((hunk) => {
    return hunk.lines.some(
      (l) =>
        (l.type === 'add' && l.newLineNumber === line) ||
        (l.type === 'remove' && l.oldLineNumber === line) ||
        (l.type === 'context' && (l.newLineNumber === line || l.oldLineNumber === line)),
    );
  });
}

/**
 * Get all added/modified line numbers for a file.
 * Used for coverage comparison (Phase 6).
 */
export function getChangedLineNumbers(parsedDiff: ParsedDiff, file: string): number[] {
  const fileDiff = parsedDiff.files.find((f) => f.filename === file);
  if (!fileDiff) return [];

  const lines: number[] = [];
  for (const hunk of fileDiff.hunks) {
    for (const line of hunk.lines) {
      if (line.type === 'add' && line.newLineNumber !== undefined) {
        lines.push(line.newLineNumber);
      }
    }
  }

  return lines;
}

/**
 * Build a compact diff summary for the model (limits token usage).
 */
export function buildCompactDiff(parsedDiff: ParsedDiff, maxLinesPerFile: number = 200): string {
  const parts: string[] = [];

  for (const file of parsedDiff.files) {
    if (file.isDeleted) {
      parts.push(`--- DELETED: ${file.filename} ---`);
      continue;
    }

    let lineCount = 0;
    const fileLines: string[] = [`--- ${file.filename} ---`];

    for (const hunk of file.hunks) {
      fileLines.push(hunk.header);
      for (const line of hunk.lines) {
        if (lineCount >= maxLinesPerFile) {
          fileLines.push(`... (${file.hunks.reduce((s, h) => s + h.lines.length, 0) - lineCount} more lines)`);
          break;
        }
        const prefix = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
        fileLines.push(`${prefix}${line.content}`);
        lineCount++;
      }
    }

    parts.push(fileLines.join('\n'));
  }

  return parts.join('\n\n');
}
