import { CommitEntry, CommitRef } from './types';

export const LOG_RECORD_SEP = '\x1e';
export const LOG_FIELD_SEP = '\x1f';

export const LOG_FORMAT = [
  '%H',  // full hash
  '%h',  // short hash
  '%P',  // space-separated parent hashes
  '%an', // author name
  '%ae', // author email
  '%aI', // ISO 8601 author date
  '%cr', // relative commit date
  '%D',  // ref names
  '%s',  // subject
  '%b',  // body
].join(LOG_FIELD_SEP) + LOG_RECORD_SEP;

/**
 * Parse git log `%D` ref decoration string into structured badges.
 */
export function parseDecorations(raw: string): CommitRef[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const refs: CommitRef[] = [];
  const parts = trimmed.split(',').map((p) => p.trim()).filter(Boolean);

  for (const part of parts) {
    if (part.startsWith('HEAD -> ')) {
      const target = part.slice('HEAD -> '.length).trim();
      const name = target.startsWith('refs/heads/')
        ? target.slice('refs/heads/'.length)
        : target;
      refs.push({ name, type: 'branch', isCurrent: true });
    } else if (part === 'HEAD') {
      refs.push({ name: 'HEAD', type: 'head', isCurrent: true });
    } else if (part.startsWith('tag: refs/tags/')) {
      refs.push({ name: part.slice('tag: refs/tags/'.length).trim(), type: 'tag' });
    } else if (part.startsWith('tag: ')) {
      refs.push({ name: part.slice('tag: '.length).trim(), type: 'tag' });
    } else if (part.startsWith('refs/remotes/')) {
      const name = part.slice('refs/remotes/'.length).trim();
      if (name.endsWith('/HEAD')) continue;
      refs.push({ name, type: 'remote' });
    } else if (part.startsWith('refs/heads/')) {
      refs.push({ name: part.slice('refs/heads/'.length).trim(), type: 'branch' });
    } else if (part.startsWith('refs/tags/')) {
      refs.push({ name: part.slice('refs/tags/'.length).trim(), type: 'tag' });
    } else if (part.startsWith('origin/') || part.startsWith('upstream/')) {
      if (part.endsWith('/HEAD')) continue;
      refs.push({ name: part, type: 'remote' });
    } else {
      refs.push({ name: part, type: 'branch' });
    }
  }

  return refs;
}

/**
 * Parse structured `git log` output generated using `LOG_FORMAT`.
 */
export function parseGitLog(output: string): CommitEntry[] {
  if (!output.trim()) return [];

  const records = output.split(LOG_RECORD_SEP);
  const commits: CommitEntry[] = [];

  for (const record of records) {
    const cleaned = record.replace(/^\r?\n/, '');
    if (!cleaned.trim()) continue;

    const fields = cleaned.split(LOG_FIELD_SEP);
    if (fields.length < 9) continue;

    const [
      hash,
      shortHash,
      parentsRaw,
      authorName,
      authorEmail,
      authorDate,
      relativeDate,
      decorations,
      subject,
      body = '',
    ] = fields;

    if (!hash || !hash.trim()) continue;

    commits.push({
      hash: hash.trim(),
      shortHash: (shortHash || hash.slice(0, 7)).trim(),
      parents: parentsRaw ? parentsRaw.trim().split(/\s+/).filter(Boolean) : [],
      authorName: authorName ?? '',
      authorEmail: authorEmail ?? '',
      authorDate: authorDate ?? '',
      relativeDate: relativeDate ?? '',
      refs: parseDecorations(decorations ?? ''),
      subject: (subject ?? '').trim(),
      body: body.trim(),
    });
  }

  return commits;
}

/**
 * Parse `git diff-tree --no-commit-id --name-status -r -m <hash>` or `git diff --name-status` output.
 */
export function parseNameStatus(output: string): Array<{ status: string; path: string; origPath?: string }> {
  const results: Array<{ status: string; path: string; origPath?: string }> = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = line.split('\t');
    if (cols.length < 2) continue;
    const statusCode = cols[0].trim();
    if ((statusCode.startsWith('R') || statusCode.startsWith('C')) && cols.length >= 3) {
      results.push({ status: statusCode[0], origPath: cols[1], path: cols[2] });
    } else {
      results.push({ status: statusCode[0] || statusCode, path: cols[1] });
    }
  }
  return results;
}
