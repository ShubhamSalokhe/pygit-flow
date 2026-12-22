import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseBlamePorcelain } from '../core/blameParser';
import {
  addChangelist,
  createInitialChangelistState,
  deleteChangelist,
  moveFilesToChangelist,
  reconcileChangelists,
  setActiveChangelist,
} from '../core/changelistStore';
import { computeGraphLayout } from '../core/graphLayout';
import { LOG_FIELD_SEP, LOG_RECORD_SEP, parseDecorations, parseGitLog, parseNameStatus } from '../core/logParser';
import { parsePorcelainV2Status } from '../core/statusParser';
import { CommitEntry, FileChange } from '../core/types';

describe('parsePorcelainV2Status', () => {
  it('parses branch metadata, ahead/behind, staged, modified, renamed, conflicted, and untracked files', () => {
    const sample = [
      '# branch.oid 0123456789abcdef0123456789abcdef01234567',
      '# branch.head feature/pygit',
      '# branch.upstream origin/feature/pygit',
      '# branch.ab +3 -1',
      '1 .M N... 100644 100644 100644 aaa bbb src/app.ts',
      '1 A. N... 000000 100644 100644 000 ccc src/new file.ts',
      '2 R. N... 100644 100644 100644 ddd eee R100 src/renamed.ts\tsrc/old.ts',
      'u UU N... 100644 100644 100644 100644 111 222 333 src/conflict.ts',
      '? notes/todo.md',
    ].join('\n');

    const res = parsePorcelainV2Status(sample, 'merge');
    assert.equal(res.branch, 'feature/pygit');
    assert.equal(res.upstream, 'origin/feature/pygit');
    assert.equal(res.ahead, 3);
    assert.equal(res.behind, 1);
    assert.equal(res.operation, 'merge');
    assert.equal(res.conflictCount, 1);
    assert.equal(res.changes.length, 5);

    assert.equal(res.changes[0].status, 'modified');
    assert.equal(res.changes[0].path, 'src/app.ts');
    assert.equal(res.changes[1].status, 'added');
    assert.equal(res.changes[1].path, 'src/new file.ts');
    assert.equal(res.changes[2].status, 'renamed');
    assert.equal(res.changes[2].origPath, 'src/old.ts');
    assert.equal(res.changes[3].conflicted, true);
    assert.equal(res.changes[4].status, 'untracked');
  });

  it('handles detached HEAD cleanly', () => {
    const sample = [
      '# branch.oid abcdef1234567890abcdef1234567890abcdef12',
      '# branch.head (detached)',
    ].join('\n');

    const res = parsePorcelainV2Status(sample);
    assert.equal(res.detached, true);
    assert.equal(res.branch, 'abcdef1');
  });
});

describe('logParser & decorations', () => {
  it('parses decorations into current branch, remote, and tag badges', () => {
    const refs = parseDecorations(
      'HEAD -> refs/heads/main, tag: refs/tags/v1.0.0, refs/remotes/origin/main, refs/remotes/origin/HEAD, refs/heads/feature/ui'
    );
    assert.equal(refs.length, 4);
    assert.deepEqual(refs[0], { name: 'main', type: 'branch', isCurrent: true });
    assert.deepEqual(refs[1], { name: 'v1.0.0', type: 'tag' });
    assert.deepEqual(refs[2], { name: 'origin/main', type: 'remote' });
    assert.deepEqual(refs[3], { name: 'feature/ui', type: 'branch' });

    const shortRefs = parseDecorations('HEAD -> main, origin/main, feature/ui');
    assert.deepEqual(shortRefs[2], { name: 'feature/ui', type: 'branch' });
  });

  it('parses structured git log records', () => {
    const raw =
      ['aaa111', 'aaa111', 'bbb222 ccc333', 'Ada', 'ada@example.com', '2026-12-20T10:00:00Z', '2 days ago', 'HEAD -> main', 'Merge feature', 'Full body line'].join(LOG_FIELD_SEP) +
      LOG_RECORD_SEP;

    const commits = parseGitLog(raw);
    assert.equal(commits.length, 1);
    assert.deepEqual(commits[0].parents, ['bbb222', 'ccc333']);
    assert.equal(commits[0].subject, 'Merge feature');
    assert.equal(commits[0].body, 'Full body line');
  });

  it('parses name-status lines including renames', () => {
    const parsed = parseNameStatus('M\tsrc/a.ts\nA\tsrc/b.ts\nR100\tsrc/old.ts\tsrc/new.ts\n');
    assert.deepEqual(parsed, [
      { status: 'M', path: 'src/a.ts' },
      { status: 'A', path: 'src/b.ts' },
      { status: 'R', origPath: 'src/old.ts', path: 'src/new.ts' },
    ]);
  });
});

describe('computeGraphLayout', () => {
  it('assigns multiple lanes for merge commits and collapses cleanly at branch base', () => {
    const make = (hash: string, parents: string[]): CommitEntry => ({
      hash,
      shortHash: hash.slice(0, 7),
      parents,
      authorName: 'Dev',
      authorEmail: 'dev@example.com',
      authorDate: '2026-12-20',
      relativeDate: '1 day ago',
      subject: hash,
      body: '',
      refs: [],
    });

    const commits = [
      make('c4', ['c3', 'c2']), // merge commit
      make('c3', ['c1']),       // main branch
      make('c2', ['c1']),       // feature branch
      make('c1', []),           // root commit
    ];

    const rows = computeGraphLayout(commits);
    assert.equal(rows.length, 4);
    assert.equal(rows[0].isMerge, true);
    assert.equal(rows[0].lane, 0);
    assert.ok(rows[0].laneCount >= 2, 'merge row should expand to at least 2 lanes');
    assert.equal(rows[1].lane, 0);
    assert.equal(rows[2].lane, 1);
    assert.equal(rows[3].lane, 0);
    // Lane 1 merges eagerly into lane 0 expecting c1
    assert.ok(rows[2].edges.some((e) => e.kind === 'toParent' && e.fromLane === 1 && e.toLane === 0));
  });
});

describe('changelistStore', () => {
  it('reconciles active changelist, custom changelist, unversioned files, and deletion fallback', () => {
    let state = createInitialChangelistState();
    state = addChangelist(state, 'Refactor');
    const refactorId = state.lists[1].id;

    state = moveFilesToChangelist(state, ['src/b.ts'], refactorId);
    state = setActiveChangelist(state, 'default');

    const changes: FileChange[] = [
      { path: 'src/a.ts', indexStatus: '.', worktreeStatus: 'M', status: 'modified', staged: false, unstaged: true, conflicted: false },
      { path: 'src/b.ts', indexStatus: '.', worktreeStatus: 'M', status: 'modified', staged: false, unstaged: true, conflicted: false },
      { path: 'tmp.txt', indexStatus: '?', worktreeStatus: '?', status: 'untracked', staged: false, unstaged: true, conflicted: false },
    ];

    const r1 = reconcileChangelists(state, changes);
    assert.deepEqual(r1.state.lists[0].files, ['src/a.ts']);
    assert.deepEqual(r1.state.lists[1].files, ['src/b.ts']);
    assert.deepEqual(r1.unversioned.map((u) => u.path), ['tmp.txt']);

    // Delete custom changelist -> its files safely move back to Default
    const afterDel = deleteChangelist(r1.state, refactorId);
    const r2 = reconcileChangelists(afterDel, changes);
    assert.equal(r2.state.lists.length, 1);
    assert.deepEqual(r2.state.lists[0].files.sort(), ['src/a.ts', 'src/b.ts']);
  });
});

describe('parseBlamePorcelain', () => {
  it('reuses cached commit metadata for repeated lines from same commit', () => {
    const hash = '0123456789abcdef0123456789abcdef01234567';
    const raw = [
      `${hash} 1 1 2`,
      'author Grace Hopper',
      'author-mail <grace@navy.mil>',
      'author-time 1766000000',
      'summary Initial compiler',
      '\tline one',
      `${hash} 2 2`,
      '\tline two',
    ].join('\n');

    const lines = parseBlamePorcelain(raw);
    assert.equal(lines.length, 2);
    assert.equal(lines[0].author, 'Grace Hopper');
    assert.equal(lines[1].author, 'Grace Hopper');
    assert.equal(lines[1].summary, 'Initial compiler');
    assert.equal(lines[1].line, 2);
  });
});
