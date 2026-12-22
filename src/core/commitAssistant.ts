/**
 * Pure local Conventional Commit message generator (zero API keys needed).
 * Analyzes selected file paths, statuses, and diff text to draft a crisp commit subject.
 */

export interface CommitDraftInput {
  files: Array<{ path: string; status: string }>;
  diffText?: string;
}

const GENERIC_DIRS = new Set(['src', 'lib', 'app', 'pkg', 'packages', 'internal']);

function inferScope(files: Array<{ path: string }>): string {
  if (files.length === 0) return '';
  const buckets = new Map<string, number>();

  for (const f of files) {
    const parts = f.path.split('/').filter(Boolean);
    let candidate = '';
    if (parts.length === 1) {
      candidate = parts[0].replace(/\.[^.]+$/, '');
    } else {
      candidate = GENERIC_DIRS.has(parts[0]) && parts.length >= 2
        ? (parts.length >= 3 ? parts[1] : parts[1].replace(/\.[^.]+$/, ''))
        : parts[0];
    }
    candidate = candidate.toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (candidate) buckets.set(candidate, (buckets.get(candidate) ?? 0) + 1);
  }

  if (buckets.size === 0) return '';
  const sorted = [...buckets.entries()].sort((a, b) => b[1] - a[1]);
  return sorted[0][0].slice(0, 18);
}

function inferType(files: Array<{ path: string; status: string }>, diffText = ''): string {
  if (files.length > 0 && files.every((f) => /\.(md|rst|txt)$/i.test(f.path) || /docs?\//i.test(f.path))) {
    return 'docs';
  }
  if (files.length > 0 && files.every((f) => /(test|spec)\b/i.test(f.path))) {
    return 'test';
  }
  if (files.length > 0 && files.every((f) => /(package(-lock)?\.json|tsconfig|eslint|\.github\/|dockerfile|makefile|\.gitignore)/i.test(f.path))) {
    return 'chore';
  }

  const lowerDiff = diffText.toLowerCase();
  if (/\b(fix|bug|crash|error|null|undefined|guard|fallback|patch|retry)\b/.test(lowerDiff)) {
    return 'fix';
  }
  if (/\b(perf|cache|memo|optimi[sz]|latency|batch)\b/.test(lowerDiff)) {
    return 'perf';
  }
  if (files.some((f) => f.status === 'added' || f.status === 'untracked')) {
    return 'feat';
  }
  if (/\b(rename|extract|refactor|cleanup|simplify)\b/.test(lowerDiff)) {
    return 'refactor';
  }
  return 'feat';
}

function extractPrimarySymbol(diffText = ''): string {
  const addedLines = diffText
    .split(/\r?\n/)
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'));

  for (const line of addedLines) {
    const m =
      line.match(/^\+\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_]\w*)/) ||
      line.match(/^\+\s*def\s+([A-Za-z_]\w*)/) ||
      line.match(/^\+\s*(?:export\s+)?class\s+([A-Za-z_]\w*)/);
    if (m && m[1]) return m[1];
  }
  return '';
}

export function draftCommitMessage(input: CommitDraftInput): string {
  const files = input.files;
  if (files.length === 0) return '';

  const type = inferType(files, input.diffText);
  const scope = inferScope(files);
  const prefix = scope ? `${type}(${scope}): ` : `${type}: `;

  const sym = extractPrimarySymbol(input.diffText);
  const baseName = (p: string) => p.split('/').pop() || p;

  if (files.length === 1) {
    const f = files[0];
    const name = baseName(f.path);
    if (f.status === 'deleted') return `${prefix}remove ${name}`;
    if (f.status === 'added' || f.status === 'untracked') {
      return `${prefix}add ${sym || name}`;
    }
    if (sym) return `${prefix}update ${sym} in ${name}`;
    return `${prefix}update ${name}`;
  }

  const added = files.filter((f) => f.status === 'added' || f.status === 'untracked').length;
  const deleted = files.filter((f) => f.status === 'deleted').length;
  if (added === files.length) return `${prefix}add ${files.length} files`;
  if (deleted === files.length) return `${prefix}remove ${files.length} files`;
  return `${prefix}update ${files.length} files${sym ? ` (${sym})` : ''}`;
}
