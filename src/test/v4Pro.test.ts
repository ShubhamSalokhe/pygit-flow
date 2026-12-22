import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { isProtectedBranch } from '../core/branchGuard';
import { draftCommitMessage } from '../core/commitAssistant';
import { analyzeAddedLines } from '../core/commitChecks';
import { buildActivity30d, buildContributors, buildHotspots } from '../core/repoInsights';
import { GitService } from '../git/gitService';
import { SVG_ICONS, TOOLTIP_BOOTSTRAP_JS } from '../views/uiKit';

describe('PyGit Flow v4.0 Pro unit suite', () => {
  it('detects leaked AWS, GitHub, Private Key, and hardcoded secrets', () => {
    const fakeAws = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const fakeGh = 'ghp_' + 'a'.repeat(36);
    const fakePk = '-----BEGIN ' + 'RSA PRIVATE KEY-----';

    const issues = analyzeAddedLines(
      'config.py',
      [
        { line: 1, text: `AWS_KEY = "${fakeAws}"` },
        { line: 2, text: `token = "${fakeGh}"` },
        { line: 3, text: fakePk },
        { line: 4, text: 'api_key = "super_secret_value_12345"' },
      ],
      { checkSecrets: true }
    );
    assert.equal(issues.length, 4);
    assert.ok(issues.every((i) => i.kind === 'secret'));
  });

  it('drafts accurate Conventional Commit messages from files and diff text', () => {
    assert.equal(
      draftCommitMessage({ files: [{ path: 'README.md', status: 'modified' }] }),
      'docs(readme): update README.md'
    );
    assert.equal(
      draftCommitMessage({
        files: [{ path: 'src/auth/token.ts', status: 'modified' }],
        diffText: '+export async function refreshToken() {\n+  // fix null guard\n',
      }),
      'fix(auth): update refreshToken in token.ts'
    );
    assert.equal(
      draftCommitMessage({ files: [{ path: 'tests/auth.test.ts', status: 'added' }] }),
      'test(tests): add auth.test.ts'
    );
  });

  it('computes 30-day activity, contributors, and code hotspots', () => {
    const now = Date.parse('2026-12-22T12:00:00Z');
    const act = buildActivity30d(
      ['2026-12-22T09:00:00Z', '2026-12-22T10:00:00Z', '2026-12-20T09:00:00Z'],
      now
    );
    assert.equal(act.length, 30);
    assert.equal(act[29].count, 2);
    assert.equal(act[27].count, 1);

    const contribs = buildContributors([
      { authorName: 'Ada', authorEmail: 'ada@x.com', authorDate: '2026-12-22T09:00:00Z' },
      { authorName: 'Ada', authorEmail: 'ada@x.com', authorDate: '2026-12-20T09:00:00Z' },
      { authorName: 'Grace', authorEmail: 'g@x.com', authorDate: '2026-12-21T09:00:00Z' },
    ]);
    assert.equal(contribs[0].name, 'Ada');
    assert.equal(contribs[0].commits, 2);
    assert.equal(contribs[0].sharePct, 67);

    const hot = buildHotspots(['a.ts', 'b.ts', 'a.ts', 'c.ts', 'a.ts']);
    assert.deepEqual(hot[0], { path: 'a.ts', changes: 3 });
  });

  it('matches protected branch patterns with wildcards', () => {
    const pats = ['main', 'master', 'release/*', 'prod-*'];
    assert.equal(isProtectedBranch('main', pats), true);
    assert.equal(isProtectedBranch('release/v2.0', pats), true);
    assert.equal(isProtectedBranch('prod-eu', pats), true);
    assert.equal(isProtectedBranch('feature/ui', pats), false);
  });

  it('provides distinct SVG icons for patch actions and instant tooltip engine', () => {
    assert.notEqual(SVG_ICONS.createPatch, SVG_ICONS.applyPatch);
    assert.notEqual(SVG_ICONS.rollback, SVG_ICONS.refresh);
    assert.notEqual(SVG_ICONS.shelve, SVG_ICONS.stash);
    assert.ok(TOOLTIP_BOOTSTRAP_JS.includes('pointerover'));
    assert.ok(TOOLTIP_BOOTSTRAP_JS.includes('data-tip-disabled'));
  });
});

describe('PyGit Flow v4.0 Pro Git integration', () => {
  let root: string;
  let git: GitService;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pygit-v4-'));
    git = await GitService.initRepo(root, 'main');
    await git.run(['config', 'user.name', 'Pro Dev']);
    await git.run(['config', 'user.email', 'pro@example.com']);
    fs.writeFileSync(path.join(root, 'app.py'), 'print("hello")\n', 'utf8');
    await git.run(['add', '.']);
    await git.run(['commit', '-m', 'Initial commit']);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('scans untracked new files for leaked secrets before committing', async () => {
    const fakeKey = 'AKIA' + '1234567890ABCDEF';
    fs.writeFileSync(path.join(root, '.env'), `AWS_ACCESS_KEY_ID=${fakeKey}\n`, 'utf8');
    const issues = await git.runPreCommitChecks(['.env'], { checkSecrets: true });
    assert.equal(issues.length, 1);
    assert.equal(issues[0].kind, 'secret');
    assert.equal(issues[0].file, '.env');
  });

  it('computes real repository insights including merged branches and hotspots', async () => {
    fs.writeFileSync(path.join(root, 'app.py'), 'print("v2")\n', 'utf8');
    await git.commitFiles({ message: 'Update app', files: ['app.py'] });

    await git.createBranch('feature/done', 'HEAD', true);
    fs.writeFileSync(path.join(root, 'app.py'), 'print("v3")\n', 'utf8');
    await git.commitFiles({ message: 'Feature done', files: ['app.py'] });

    await git.checkout('main');
    await git.mergeWithOptions('feature/done', { noFf: true });

    const insights = await git.getInsights(100);
    assert.ok(insights.totalCommits >= 4);
    assert.equal(insights.contributors[0].name, 'Pro Dev');
    assert.equal(insights.hotspots[0].path, 'app.py');
    assert.ok(insights.mergedBranches.includes('feature/done'));
  });
});
