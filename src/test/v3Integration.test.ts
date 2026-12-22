import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { clearGitCommandHistory, getGitCommandHistory } from '../git/gitCommandLog';
import { GitService } from '../git/gitService';

describe('PyGit Flow v3.0 end-to-end integration', () => {
  let root: string;
  let git: GitService;

  beforeEach(async () => {
    clearGitCommandHistory();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pygit-v3-'));
    git = await GitService.initRepo(root, 'main');
    await git.run(['config', 'user.name', 'V3 Tester']);
    await git.run(['config', 'user.email', 'v3@example.com']);
    fs.writeFileSync(path.join(root, 'base.txt'), 'v1\n', 'utf8');
    await git.run(['add', '.']);
    await git.run(['commit', '-m', 'Initial v1']);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('supports mergeWithOptions (--no-ff with custom message, and --squash)', async () => {
    await git.createBranch('feat/a', 'HEAD', true);
    fs.writeFileSync(path.join(root, 'a.txt'), 'feature a\n', 'utf8');
    await git.commitFiles({ message: 'Add a.txt', files: ['a.txt'] });

    await git.checkout('main');
    await git.mergeWithOptions('feat/a', { noFf: true, message: 'Merge feat/a explicitly' });
    const logAfterMerge = await git.getLog();
    assert.equal(logAfterMerge[0].subject, 'Merge feat/a explicitly');
    assert.equal(logAfterMerge[0].parents.length, 2);

    // Squash merge leaves changes staged without creating a merge commit
    await git.createBranch('feat/b', 'HEAD', true);
    fs.writeFileSync(path.join(root, 'b1.txt'), '1\n', 'utf8');
    await git.commitFiles({ message: 'b1', files: ['b1.txt'] });
    fs.writeFileSync(path.join(root, 'b2.txt'), '2\n', 'utf8');
    await git.commitFiles({ message: 'b2', files: ['b2.txt'] });

    await git.checkout('main');
    await git.mergeWithOptions('feat/b', { squash: true });
    const st = await git.getStatus();
    assert.ok(st.changes.some((c) => c.path === 'b1.txt' && c.staged));
    assert.ok(st.changes.some((c) => c.path === 'b2.txt' && c.staged));
  });

  it('supports rebaseWithOptions (--autostash) and records commands in Git Console log', async () => {
    await git.createBranch('feat/r', 'HEAD', true);
    fs.writeFileSync(path.join(root, 'r.txt'), 'rebase me\n', 'utf8');
    await git.commitFiles({ message: 'Commit on feat/r', files: ['r.txt'] });

    await git.checkout('main');
    fs.writeFileSync(path.join(root, 'm.txt'), 'main advance\n', 'utf8');
    await git.commitFiles({ message: 'Main moves forward', files: ['m.txt'] });

    await git.checkout('feat/r');
    // Dirty working tree file to verify --autostash
    fs.writeFileSync(path.join(root, 'base.txt'), 'dirty edit\n', 'utf8');
    await git.rebaseWithOptions('main', { autoStash: true });

    const log = await git.getLog({ branch: 'HEAD' });
    assert.equal(log[0].subject, 'Commit on feat/r');
    assert.equal(log[1].subject, 'Main moves forward');
    assert.equal(fs.readFileSync(path.join(root, 'base.txt'), 'utf8'), 'dirty edit\n');

    const history = getGitCommandHistory();
    assert.ok(history.length > 5);
    assert.ok(history.some((e) => e.args[0] === 'rebase'));
  });

  it('supports cloneRepo and pullWithOptions against a real bare remote', async () => {
    const bareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pygit-bare-'));
    const cloneDir = path.join(os.tmpdir(), `pygit-clone-${Date.now()}`);
    try {
      await GitService.runRaw(['init', '--bare', '-b', 'main'], bareDir);
      await git.addRemote('origin', bareDir);
      await git.pushDetailed({ remote: 'origin', branch: 'main' });

      const cloned = await GitService.cloneRepo(bareDir, cloneDir);
      assert.equal(fs.readFileSync(path.join(cloneDir, 'base.txt'), 'utf8'), 'v1\n');

      fs.writeFileSync(path.join(root, 'remote-change.txt'), 'from origin\n', 'utf8');
      await git.commitFiles({ message: 'Origin commit', files: ['remote-change.txt'] });
      await git.pushDetailed({ remote: 'origin', branch: 'main' });

      await cloned.pullWithOptions({ remote: 'origin', branch: 'main', mode: 'rebase', autoStash: true });
      assert.equal(fs.readFileSync(path.join(cloneDir, 'remote-change.txt'), 'utf8'), 'from origin\n');
    } finally {
      fs.rmSync(bareDir, { recursive: true, force: true });
      fs.rmSync(cloneDir, { recursive: true, force: true });
    }
  });

  it('supports bisect start, operation detection, and reset', async () => {
    const goodHash = (await git.getLog())[0].hash;
    fs.writeFileSync(path.join(root, 'bug.txt'), 'bad\n', 'utf8');
    await git.commitFiles({ message: 'Introduce bug', files: ['bug.txt'] });

    await git.bisectStart('HEAD', goodHash);
    const during = await git.getStatus();
    assert.equal(during.operation, 'bisect');

    await git.bisectReset();
    const after = await git.getStatus();
    assert.equal(after.operation, null);
  });
});
