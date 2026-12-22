import { BlameLineInfo } from './types';

/**
 * Parse output of `git blame --line-porcelain <file>`.
 */
export function parseBlamePorcelain(output: string): BlameLineInfo[] {
  if (!output.trim()) return [];

  const lines = output.split(/\r?\n/);
  const result: BlameLineInfo[] = [];
  const metaCache = new Map<
    string,
    { author: string; authorMail: string; authorTime: number; summary: string }
  >();

  let currentHash = '';
  let currentLine = 0;

  for (const raw of lines) {
    if (!raw) continue;

    // Header line: <40-hex-hash> <orig-line> <final-line> [num-lines]
    const headerMatch = raw.match(/^([0-9a-f]{40})\s+\d+\s+(\d+)/);
    if (headerMatch) {
      currentHash = headerMatch[1];
      currentLine = parseInt(headerMatch[2], 10);
      if (!metaCache.has(currentHash)) {
        metaCache.set(currentHash, {
          author: 'Unknown',
          authorMail: '',
          authorTime: 0,
          summary: '',
        });
      }
      continue;
    }

    if (!currentHash) continue;
    const meta = metaCache.get(currentHash)!;

    if (raw.startsWith('author ')) {
      meta.author = raw.slice('author '.length).trim();
    } else if (raw.startsWith('author-mail ')) {
      meta.authorMail = raw.slice('author-mail '.length).trim().replace(/^<|>$/g, '');
    } else if (raw.startsWith('author-time ')) {
      meta.authorTime = parseInt(raw.slice('author-time '.length).trim(), 10) || 0;
    } else if (raw.startsWith('summary ')) {
      meta.summary = raw.slice('summary '.length).trim();
    } else if (raw.startsWith('\t')) {
      // Content line terminates the porcelain entry for this line
      result.push({
        hash: currentHash,
        shortHash: currentHash.slice(0, 7),
        author: meta.author,
        authorMail: meta.authorMail,
        authorTime: meta.authorTime,
        summary: meta.summary,
        line: currentLine,
      });
    }
  }

  return result;
}
