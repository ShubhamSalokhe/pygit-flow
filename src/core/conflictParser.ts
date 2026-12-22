import { ConflictChunkResolution, ConflictSegment } from './types';

/**
 * Parse a conflicted working-tree file containing standard or diff3 conflict markers
 * (`<<<<<<<`, optional `|||||||`, `=======`, `>>>>>>>`) into alternating common and conflict segments.
 */
export function parseConflictSegments(content: string): ConflictSegment[] {
  const lines = content.split(/\r?\n/);
  const segments: ConflictSegment[] = [];
  let commonBuf: string[] = [];
  let conflictCounter = 0;

  const flushCommon = (): void => {
    if (commonBuf.length > 0) {
      segments.push({
        kind: 'common',
        id: `common-${segments.length}`,
        lines: commonBuf,
        oursLines: [],
        baseLines: [],
        theirsLines: [],
        oursLabel: '',
        theirsLabel: '',
      });
      commonBuf = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('<<<<<<<')) {
      flushCommon();
      const oursLabel = line.slice('<<<<<<<'.length).trim() || 'HEAD (Ours)';
      const oursLines: string[] = [];
      const baseLines: string[] = [];
      const theirsLines: string[] = [];
      let theirsLabel = 'Incoming (Theirs)';
      let state: 'ours' | 'base' | 'theirs' = 'ours';
      let closed = false;
      i += 1;

      while (i < lines.length) {
        const cur = lines[i];
        if (cur.startsWith('|||||||') && state === 'ours') {
          state = 'base';
        } else if (cur.startsWith('=======') && (state === 'ours' || state === 'base')) {
          state = 'theirs';
        } else if (cur.startsWith('>>>>>>>') && state === 'theirs') {
          theirsLabel = cur.slice('>>>>>>>'.length).trim() || 'Incoming (Theirs)';
          closed = true;
          i += 1;
          break;
        } else {
          if (state === 'ours') oursLines.push(cur);
          else if (state === 'base') baseLines.push(cur);
          else theirsLines.push(cur);
        }
        i += 1;
      }

      if (!closed) {
        // Malformed marker: preserve verbatim as common text so data is never lost
        commonBuf.push(line, ...oursLines);
        if (baseLines.length) commonBuf.push('|||||||', ...baseLines);
        if (theirsLines.length) commonBuf.push('=======', ...theirsLines);
      } else {
        segments.push({
          kind: 'conflict',
          id: `conflict-${conflictCounter++}`,
          lines: [],
          oursLines,
          baseLines,
          theirsLines,
          oursLabel,
          theirsLabel,
        });
      }
    } else {
      commonBuf.push(line);
      i += 1;
    }
  }

  flushCommon();
  return segments;
}

/**
 * Determine whether a conflict chunk is identical on both sides or cleanly empty on one side.
 */
export function resolveConflictChunkLines(
  segment: ConflictSegment,
  resolution: ConflictChunkResolution
): string[] {
  switch (resolution) {
    case 'ours':
      return [...segment.oursLines];
    case 'theirs':
      return [...segment.theirsLines];
    case 'both-ours-first':
      return [...segment.oursLines, ...segment.theirsLines];
    case 'both-theirs-first':
      return [...segment.theirsLines, ...segment.oursLines];
    case 'ignore':
      return [];
    case 'unresolved':
    default:
      return [
        `<<<<<<< ${segment.oursLabel}`,
        ...segment.oursLines,
        '=======',
        ...segment.theirsLines,
        `>>>>>>> ${segment.theirsLabel}`,
      ];
  }
}

/**
 * Build the merged result text from parsed segments and a map of chunk resolutions.
 */
export function assembleMergedContent(
  segments: ConflictSegment[],
  resolutions: Record<string, ConflictChunkResolution>,
  eol: '\n' | '\r\n' = '\n'
): string {
  const out: string[] = [];
  for (const seg of segments) {
    if (seg.kind === 'common') {
      out.push(...seg.lines);
    } else {
      const res = resolutions[seg.id] ?? 'unresolved';
      out.push(...resolveConflictChunkLines(seg, res));
    }
  }
  return out.join(eol);
}

/**
 * Auto-detect "non-conflicting" trivial conflicts where both sides match identically,
 * or one side matches the common ancestor (base) while only the other side changed.
 */
export function suggestSimpleResolution(segment: ConflictSegment): ConflictChunkResolution | null {
  if (segment.kind !== 'conflict') return null;
  const ours = segment.oursLines.join('\n');
  const theirs = segment.theirsLines.join('\n');
  if (ours === theirs) return 'ours';
  if (segment.baseLines.length > 0) {
    const base = segment.baseLines.join('\n');
    if (ours === base && theirs !== base) return 'theirs';
    if (theirs === base && ours !== base) return 'ours';
  }
  return null;
}

/**
 * Check whether text still contains unresolved Git conflict markers.
 */
export function hasConflictMarkers(content: string): boolean {
  return /^(<<<<<<<|=======|>>>>>>>)/m.test(content);
}
