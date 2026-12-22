import { DiffHunk, DiffLine } from './types';

export interface ParsedFileDiff {
  headerLines: string[];
  hunks: DiffHunk[];
}

/**
 * Parse a single-file unified diff (`git diff -U3 -- <file>`) into structured hunks
 * that can be rendered as editor gutter status bars and applied/reverted independently.
 */
export function parseUnifiedDiff(diffText: string): ParsedFileDiff {
  const headerLines: string[] = [];
  const hunks: DiffHunk[] = [];
  if (!diffText.trim()) return { headerLines, hunks };

  const rawLines = diffText.split(/\r?\n/);
  let current: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  let sawHunk = false;

  for (const raw of rawLines) {
    const hunkMatch = raw.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/);
    if (hunkMatch) {
      sawHunk = true;
      const oldStart = parseInt(hunkMatch[1], 10);
      const oldLines = hunkMatch[2] !== undefined ? parseInt(hunkMatch[2], 10) : 1;
      const newStart = parseInt(hunkMatch[3], 10);
      const newLines = hunkMatch[4] !== undefined ? parseInt(hunkMatch[4], 10) : 1;
      oldLine = oldStart;
      newLine = newStart;

      current = {
        id: hunks.length,
        header: raw,
        oldStart,
        oldLines,
        newStart,
        newLines,
        lines: [],
        kind: 'modify',
      };
      hunks.push(current);
      continue;
    }

    if (!sawHunk) {
      if (raw.length > 0) headerLines.push(raw);
      continue;
    }

    if (!current) continue;
    // Skip trailing empty line after final newline
    if (raw === '' && current.lines.length > 0) continue;

    if (raw.startsWith('+')) {
      current.lines.push({ type: 'add', content: raw.slice(1), newLine: newLine++ });
    } else if (raw.startsWith('-')) {
      current.lines.push({ type: 'delete', content: raw.slice(1), oldLine: oldLine++ });
    } else if (raw.startsWith('\\')) {
      current.lines.push({ type: 'meta', content: raw });
    } else if (raw.startsWith(' ')) {
      current.lines.push({
        type: 'context',
        content: raw.slice(1),
        oldLine: oldLine++,
        newLine: newLine++,
      });
    }
  }

  for (const h of hunks) {
    const hasAdd = h.lines.some((l) => l.type === 'add');
    const hasDel = h.lines.some((l) => l.type === 'delete');
    if (hasAdd && !hasDel) h.kind = 'add';
    else if (hasDel && !hasAdd) h.kind = 'delete';
    else h.kind = 'modify';
  }

  return { headerLines, hunks };
}

/**
 * Reconstruct a valid standalone unified patch containing only a single hunk,
 * suitable for `git apply --cached` (stage hunk) or `git apply -R` (rollback hunk).
 */
export function buildSingleHunkPatch(parsed: ParsedFileDiff, hunkIndex: number): string {
  const hunk = parsed.hunks[hunkIndex];
  if (!hunk) throw new Error(`Hunk index ${hunkIndex} out of range.`);

  const bodyLines = hunk.lines.map((l: DiffLine) => {
    if (l.type === 'add') return `+${l.content}`;
    if (l.type === 'delete') return `-${l.content}`;
    if (l.type === 'meta') return l.content;
    return ` ${l.content}`;
  });

  return [...parsed.headerLines, hunk.header, ...bodyLines].join('\n') + '\n';
}

/**
 * Compute gutter change ranges (0-indexed inclusive line ranges) for an editor document.
 */
export interface GutterRange {
  kind: 'add' | 'modify' | 'delete';
  startLine: number;
  endLine: number;
  hunkIndex: number;
}

export function extractGutterRanges(parsed: ParsedFileDiff): GutterRange[] {
  const ranges: GutterRange[] = [];
  for (const h of parsed.hunks) {
    const changedNew = h.lines
      .filter((l) => l.type === 'add' && l.newLine !== undefined)
      .map((l) => (l.newLine as number) - 1);
    const hasDel = h.lines.some((l) => l.type === 'delete');

    if (changedNew.length > 0) {
      ranges.push({
        kind: hasDel ? 'modify' : 'add',
        startLine: changedNew[0],
        endLine: changedNew[changedNew.length - 1],
        hunkIndex: h.id,
      });
    } else if (hasDel) {
      const anchor = Math.max(0, h.newStart - 1);
      ranges.push({
        kind: 'delete',
        startLine: anchor,
        endLine: anchor,
        hunkIndex: h.id,
      });
    }
  }
  return ranges;
}
