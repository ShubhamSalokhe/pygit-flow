import { FileChange, FileChangeStatus, RepoOperation, RepoStatus } from './types';

function mapStatusCode(code: string): FileChangeStatus {
  switch (code) {
    case 'A':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    case 'C':
      return 'copied';
    case 'U':
      return 'conflicted';
    case '?':
      return 'untracked';
    case 'M':
    case 'T':
    default:
      return 'modified';
  }
}

/**
 * Parse output of `git status --porcelain=v2 --branch -uall`.
 * Handles regular changes, renames/copies, conflicts, and untracked files cleanly.
 */
export function parsePorcelainV2Status(
  output: string,
  operation: RepoOperation = null
): RepoStatus {
  let branch = '(no branch)';
  let detached = false;
  let headOid: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const changes: FileChange[] = [];

  const lines = output.split(/\r?\n/);
  for (const line of lines) {
    if (!line) continue;

    if (line.startsWith('# branch.oid ')) {
      const oid = line.slice('# branch.oid '.length).trim();
      headOid = oid === '(initial)' ? null : oid;
    } else if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length).trim();
      if (head === '(detached)') {
        detached = true;
        branch = headOid ? headOid.slice(0, 7) : 'HEAD';
      } else {
        branch = head;
      }
    } else if (line.startsWith('# branch.upstream ')) {
      upstream = line.slice('# branch.upstream '.length).trim();
    } else if (line.startsWith('# branch.ab ')) {
      const match = line.match(/\+(\d+)\s+-(\d+)/);
      if (match) {
        ahead = parseInt(match[1], 10);
        behind = parseInt(match[2], 10);
      }
    } else if (line.startsWith('1 ')) {
      // Ordinary changed entry: 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      const parts = line.split(' ');
      if (parts.length < 9) continue;
      const xy = parts[1];
      const indexStatus = xy[0] ?? '.';
      const worktreeStatus = xy[1] ?? '.';
      const filePath = parts.slice(8).join(' ');
      const staged = indexStatus !== '.';
      const unstaged = worktreeStatus !== '.';
      const status = staged ? mapStatusCode(indexStatus) : mapStatusCode(worktreeStatus);

      changes.push({
        path: filePath,
        indexStatus,
        worktreeStatus,
        status,
        staged,
        unstaged,
        conflicted: false,
      });
    } else if (line.startsWith('2 ')) {
      // Renamed/copied entry: 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\t<origPath>
      const tabIndex = line.indexOf('\t');
      const left = tabIndex >= 0 ? line.slice(0, tabIndex) : line;
      const origPath = tabIndex >= 0 ? line.slice(tabIndex + 1) : undefined;
      const parts = left.split(' ');
      if (parts.length < 10) continue;
      const xy = parts[1];
      const indexStatus = xy[0] ?? '.';
      const worktreeStatus = xy[1] ?? '.';
      const filePath = parts.slice(9).join(' ');
      const staged = indexStatus !== '.';
      const unstaged = worktreeStatus !== '.';
      const status = staged ? mapStatusCode(indexStatus) : mapStatusCode(worktreeStatus);

      changes.push({
        path: filePath,
        origPath,
        indexStatus,
        worktreeStatus,
        status,
        staged,
        unstaged,
        conflicted: false,
      });
    } else if (line.startsWith('u ')) {
      // Unmerged (conflicted) entry: u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
      const parts = line.split(' ');
      if (parts.length < 11) continue;
      const xy = parts[1];
      const filePath = parts.slice(10).join(' ');
      changes.push({
        path: filePath,
        indexStatus: xy[0] ?? 'U',
        worktreeStatus: xy[1] ?? 'U',
        status: 'conflicted',
        staged: false,
        unstaged: true,
        conflicted: true,
      });
    } else if (line.startsWith('? ')) {
      const filePath = line.slice(2);
      changes.push({
        path: filePath,
        indexStatus: '?',
        worktreeStatus: '?',
        status: 'untracked',
        staged: false,
        unstaged: true,
        conflicted: false,
      });
    }
  }

  const conflictCount = changes.filter((c) => c.conflicted).length;

  return {
    branch,
    detached,
    headOid,
    upstream,
    ahead,
    behind,
    changes,
    operation,
    conflictCount,
  };
}
