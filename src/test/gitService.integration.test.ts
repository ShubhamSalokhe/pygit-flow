import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { GitService } from '../git/gitService';

describe('GitService integration (real git repo)', () => {
  let tmpDir: string;
  let git: GitService;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pygit-test-'));
    git = new GitService(tmpDir);
    await git.run(['init', '-b', 'main']);
    await git.run(['config', 'user.name', 'Test User']);
    await git.run(['config', 'user.email', 'test@example.com']);
    fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'hello v1\n', 'utf8');
    await git.run(['add', '.']);
    await git.run(['commit', '-m', 'Initial commit']);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('supports selective checkbox commit including untracked file while leaving other edits untouched', async () => {
    fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'hello v2\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'keep-dirty.txt'), 'stay uncommitted\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'added.txt'), 'brand new\n', 'utf8');

    await git.commitFiles({
      message: 'Commit selected files',
      files: ['hello.txt', 'added.txt'],
    });

    const status = await git.getStatus();
    assert.deepEqual(
      status.changes.map((c) => c.path),
      ['keep-dirty.txt']
    );

    const log = await git.getLog();
    assert.equal(log[0].subject, 'Commit selected files');
    const changed = await git.getCommitFiles(log[0].hash);
    assert.deepEqual(
      changed.map((f) => f.path).sort(),
      ['added.txt', 'hello.txt']
    );
  });

  it('supports editHeadCommitMessage and undoLastCommit', async () => {
    fs.writeFileSync(path.join(tmpDir, 'a.txt'), 'alpha\n', 'utf8');
    await git.commitFiles({ message: 'Wrong message', files: ['a.txt'] });
    await git.editHeadCommitMessage('Corrected message');
    assert.equal(await git.getHeadMessage(), 'Corrected message');

    await git.undoLastCommit();
    const log = await git.getLog();
    assert.equal(log.length, 1);
    const status = await git.getStatus();
    assert.ok(status.changes.some((c) => c.path === 'a.txt'));
  });

  it('creates, compares, merges, and detects conflicts between branches', async () => {
    await git.createBranch('feature/greet', 'HEAD', true);
    fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'hello from feature\n', 'utf8');
    await git.commitFiles({ message: 'Feature greeting', files: ['hello.txt'] });

    await git.checkout('main');
    fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'hello from main\n', 'utf8');
    await git.commitFiles({ message: 'Main greeting', files: ['hello.txt'] });

    const cmp = await git.compareBranches('main', 'feature/greet');
    assert.equal(cmp.commits.length, 1);
    assert.equal(cmp.commits[0].subject, 'Feature greeting');
    assert.equal(cmp.changedFiles[0].path, 'hello.txt');

    const mergeOut = await git.mergeBranch('feature/greet');
    assert.ok(mergeOut.startsWith('CONFLICTS:1'));

    const conflictStatus = await git.getStatus();
    assert.equal(conflictStatus.operation, 'merge');
    assert.equal(conflictStatus.conflictCount, 1);

    await git.acceptConflictSide('hello.txt', 'theirs');
    await git.continueOperation('merge');

    const after = await git.getStatus();
    assert.equal(after.operation, null);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'hello.txt'), 'utf8'), 'hello from feature\n');
  });

  it('shelves and unshelves tracked and untracked files cleanly', async () => {
    fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'shelved edit\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'scratch.md'), 'draft notes\n', 'utf8');

    const shelf = await git.createShelf('Save WIP', ['hello.txt', 'scratch.md']);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'hello.txt'), 'utf8'), 'hello v1\n');
    assert.equal(fs.existsSync(path.join(tmpDir, 'scratch.md')), false);

    await git.applyShelf(shelf);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'hello.txt'), 'utf8'), 'shelved edit\n');
    assert.equal(fs.readFileSync(path.join(tmpDir, 'scratch.md'), 'utf8'), 'draft notes\n');
  });

  it('reads stash list, applies, and reads blame metadata', async () => {
    fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'stashed edit\n', 'utf8');
    await git.stashSave('My stash');
    const stashes = await git.getStashes();
    assert.equal(stashes.length, 1);
    assert.ok(stashes[0].message.includes('My stash'));

    await git.stashApply(stashes[0].ref, true);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'hello.txt'), 'utf8'), 'stashed edit\n');

    await git.rollbackFiles(['hello.txt']);
    const blame = await git.getBlame('hello.txt');
    assert.equal(blame.length, 1);
    assert.equal(blame[0].author, 'Test User');
    assert.equal(blame[0].summary, 'Initial commit');
  });

  it('executes non-interactive rebase (reword, fixup, drop) cleanly', async () => {
    fs.writeFileSync(path.join(tmpDir, 'f1.txt'), 'one\n', 'utf8');
    await git.commitFiles({ message: 'First feature', files: ['f1.txt'] });
    const h1 = (await git.getLog())[0].hash;

    fs.writeFileSync(path.join(tmpDir, 'f2.txt'), 'two\n', 'utf8');
    await git.commitFiles({ message: 'Temporary drop me', files: ['f2.txt'] });
    const h2 = (await git.getLog())[0].hash;

    fs.writeFileSync(path.join(tmpDir, 'f1.txt'), 'one updated\n', 'utf8');
    await git.commitFiles({ message: 'Fixup f1', files: ['f1.txt'] });
    const h3 = (await git.getLog())[0].hash;

    const base = (await git.run(['rev-parse', `${h1}^`])).stdout.trim();
    const out = await git.executeInteractiveRebase(base, [
      { hash: h1, shortHash: h1.slice(0, 7), subject: 'First feature', authorName: 'Test', action: 'reword', newMessage: 'First feature (clean)' },
      { hash: h3, shortHash: h3.slice(0, 7), subject: 'Fixup f1', authorName: 'Test', action: 'fixup' },
      { hash: h2, shortHash: h2.slice(0, 7), subject: 'Temporary drop me', authorName: 'Test', action: 'drop' },
    ]);

    assert.ok(!out.startsWith('CONFLICTS:'));
    const log = await git.getLog();
    assert.equal(log.length, 2);
    assert.equal(log[0].subject, 'First feature (clean)');
    assert.equal(fs.existsSync(path.join(tmpDir, 'f2.txt')), false);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'f1.txt'), 'utf8'), 'one updated\n');
  });

  it('supports pre-commit checks, whitespace trimming, and patches', async () => {
    fs.writeFileSync(path.join(tmpDir, 'code.py'), 'x = 1   \n# TODO: optimize\nbreakpoint()\n', 'utf8');
    await git.run(['add', 'code.py']);
    const issues = await git.runPreCommitChecks(['code.py'], {
      checkTodo: true,
      checkDebugger: true,
      trimWhitespace: true,
    });
    assert.ok(issues.some((i) => i.kind === 'todo'));
    assert.ok(issues.some((i) => i.kind === 'debugger'));
    assert.equal(fs.readFileSync(path.join(tmpDir, 'code.py'), 'utf8'), 'x = 1\n# TODO: optimize\nbreakpoint()\n');

    const patch = await git.createPatch(['code.py']);
    assert.ok(patch.includes('# TODO: optimize'));
  });

  it('manages remotes, worktrees, reflog, selection history, and multi-repo discovery', async () => {
    // Remotes CRUD
    await git.addRemote('upstream', 'https://example.com/org/repo.git');
    assert.equal((await git.getRemotes())[0].name, 'upstream');
    await git.setRemoteUrl('upstream', 'https://example.com/org/repo2.git');
    assert.equal((await git.getRemotes())[0].fetchUrl, 'https://example.com/org/repo2.git');
    await git.renameRemote('upstream', 'origin');
    assert.equal((await git.getRemotes())[0].name, 'origin');
    await git.removeRemote('origin');
    assert.equal((await git.getRemotes()).length, 0);

    // Worktree CRUD
    const wtDir = path.join(os.tmpdir(), `pygit-wt-${Date.now()}`);
    await git.addWorktree(wtDir, 'wt/branch', true);
    try {
      const wts = await git.getWorktrees();
      assert.equal(wts.length, 2);
      assert.ok(wts.some((w) => w.branch === 'wt/branch'));
    } finally {
      await git.removeWorktree(wtDir, true);
    }

    // Reflog & Selection History
    const reflog = await git.getReflog(10);
    assert.ok(reflog.length >= 1);
    const selHist = await git.getSelectionHistory('hello.txt', 1, 1);
    assert.ok(selHist.includes('Initial commit'));

    // Multi-repo discovery
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pygit-mono-'));
    try {
      const r1 = path.join(parent, 'api');
      const r2 = path.join(parent, 'web');
      fs.mkdirSync(r1);
      fs.mkdirSync(r2);
      await GitService.runRaw(['init'], r1);
      await GitService.runRaw(['init'], r2);
      const discovered = await GitService.discoverAllRepos([parent]);
      assert.equal(discovered.length, 2);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('supports 3-way conflict stages and markConflictResolved', async () => {
    await git.createBranch('side', 'HEAD', true);
    fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'side version\n', 'utf8');
    await git.commitFiles({ message: 'Side', files: ['hello.txt'] });

    await git.checkout('main');
    fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'main version\n', 'utf8');
    await git.commitFiles({ message: 'Main', files: ['hello.txt'] });

    await git.mergeBranch('side');
    const stages = await git.getConflictStages('hello.txt');
    assert.equal(stages.base, 'hello v1\n');
    assert.equal(stages.ours, 'main version\n');
    assert.equal(stages.theirs, 'side version\n');

    await git.markConflictResolved('hello.txt', 'merged version\n');
    await git.continueOperation('merge');
    assert.equal(fs.readFileSync(path.join(tmpDir, 'hello.txt'), 'utf8'), 'merged version\n');
  });
});
