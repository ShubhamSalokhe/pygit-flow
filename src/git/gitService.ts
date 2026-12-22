import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseBlamePorcelain } from '../core/blameParser';
import {
  analyzeAddedLines,
  extractAddedLinesFromDiff,
  stripTrailingWhitespace,
} from '../core/commitChecks';
import { LOG_FORMAT, parseGitLog, parseNameStatus } from '../core/logParser';
import { buildRewordQueue, formatRebaseTodo, validateRebasePlan } from '../core/rebasePlan';
import {
  buildActivity30d,
  buildContributors,
  buildHotspots,
  RepoInsightsData,
} from '../core/repoInsights';
import { parsePorcelainV2Status } from '../core/statusParser';
import {
  BlameLineInfo,
  BranchInfo,
  CommitChangedFile,
  CommitCheckOptions,
  CommitEntry,
  CompareBranchResult,
  LogFilterOptions,
  MergeOptions,
  OutgoingCommit,
  PreCommitIssue,
  PullOptions,
  PushOptions,
  RebaseOptions,
  RebasePlanItem,
  ReflogEntry,
  RemoteInfo,
  RepoOperation,
  RepoStatus,
  RepoSummary,
  ShelfEntry,
  StashEntry,
  SubmoduleInfo,
  WorktreeInfo,
} from '../core/types';
import { recordGitCommand } from './gitCommandLog';

export interface GitRunResult {
  stdout: string;
  stderr: string;
  code: number;
}

export interface CommitOptions {
  message: string;
  files: string[];
  amend?: boolean;
  signoff?: boolean;
  gpgSign?: boolean;
  author?: string;
}

export class GitError extends Error {
  constructor(
    message: string,
    public readonly stderr: string,
    public readonly code: number
  ) {
    super(message);
    this.name = 'GitError';
  }
}

export class GitService {
  constructor(public readonly repoRoot: string) {}

  /**
   * Discover the top-level Git repository root containing `cwd`.
   */
  static async discoverRepoRoot(cwd: string): Promise<string | null> {
    try {
      const res = await GitService.runRaw(['rev-parse', '--show-toplevel'], cwd);
      if (res.code === 0 && res.stdout.trim()) {
        return res.stdout.trim();
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Discover all Git repositories within workspace roots (scans up to depth 2 for monorepos).
   */
  static async discoverAllRepos(roots: string[]): Promise<string[]> {
    const found = new Set<string>();
    const skipDirs = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.venv', 'venv', '__pycache__']);

    const scan = async (dir: string, depth: number): Promise<void> => {
      if (depth > 2) return;
      try {
        if (fs.existsSync(path.join(dir, '.git'))) {
          const top = await GitService.discoverRepoRoot(dir);
          if (top) found.add(top);
          return;
        }
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const e of entries) {
          if (e.isDirectory() && !skipDirs.has(e.name) && !e.name.startsWith('.')) {
            await scan(path.join(dir, e.name), depth + 1);
          }
        }
      } catch {
        // Ignore unreadable directories
      }
    };

    for (const r of roots) {
      const direct = await GitService.discoverRepoRoot(r);
      if (direct) {
        found.add(direct);
      } else {
        await scan(r, 0);
      }
    }
    return Array.from(found).sort();
  }

  static async initRepo(dir: string, initialBranch = 'main'): Promise<GitService> {
    await GitService.runRaw(['init', '-b', initialBranch], dir);
    return new GitService(dir);
  }

  static async cloneRepo(url: string, targetDir: string): Promise<GitService> {
    const parent = path.dirname(targetDir);
    const res = await GitService.runRaw(['clone', url, targetDir], parent, undefined, 120000);
    if (res.code !== 0) {
      throw new GitError(res.stderr.trim() || res.stdout.trim() || 'Clone failed', res.stderr, res.code);
    }
    return new GitService(targetDir);
  }

  static runRaw(
    args: string[],
    cwd: string,
    stdin?: string,
    timeoutMs = 30000,
    extraEnv?: Record<string, string>
  ): Promise<GitRunResult> {
    const startedAt = Date.now();
    return new Promise((resolve, reject) => {
      const child = execFile(
        'git',
        args,
        {
          cwd,
          maxBuffer: 25 * 1024 * 1024,
          timeout: timeoutMs,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: '0',
            LC_ALL: 'C',
            ...(extraEnv ?? {}),
          },
        },
        (error, stdout, stderr) => {
          if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
            reject(new Error('Git executable not found on PATH.'));
            return;
          }
          const exitCode = error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code: number }).code)
            : error
            ? 1
            : 0;
          const outStr = String(stdout ?? '');
          const errStr = String(stderr ?? '');
          recordGitCommand({
            timestamp: new Date().toISOString(),
            cwd,
            args,
            code: exitCode,
            durationMs: Date.now() - startedAt,
            stdout: outStr.slice(0, 2000),
            stderr: errStr.slice(0, 2000),
          });
          resolve({
            stdout: outStr,
            stderr: errStr,
            code: exitCode,
          });
        }
      );

      if (stdin !== undefined && child.stdin) {
        child.stdin.write(stdin, 'utf8');
        child.stdin.end();
      }
    });
  }

  async run(
    args: string[],
    stdin?: string,
    allowFail = false,
    extraEnv?: Record<string, string>
  ): Promise<GitRunResult> {
    const res = await GitService.runRaw(args, this.repoRoot, stdin, 30000, extraEnv);
    if (!allowFail && res.code !== 0) {
      const detail = (res.stderr || res.stdout || `git ${args[0]} failed`).trim();
      throw new GitError(detail, res.stderr, res.code);
    }
    return res;
  }

  async getSummary(): Promise<RepoSummary> {
    const st = await this.getStatus();
    return {
      root: this.repoRoot,
      name: path.basename(this.repoRoot),
      branch: st.branch,
      changeCount: st.changes.length,
      ahead: st.ahead,
      behind: st.behind,
      operation: st.operation,
    };
  }

  async getGitDir(): Promise<string> {
    const res = await this.run(['rev-parse', '--git-dir']);
    const dir = res.stdout.trim();
    return path.isAbsolute(dir) ? dir : path.join(this.repoRoot, dir);
  }

  async detectOperation(): Promise<RepoOperation> {
    try {
      const gitDir = await this.getGitDir();
      if (
        fs.existsSync(path.join(gitDir, 'rebase-merge')) ||
        fs.existsSync(path.join(gitDir, 'rebase-apply'))
      ) {
        return 'rebase';
      }
      if (fs.existsSync(path.join(gitDir, 'MERGE_HEAD'))) return 'merge';
      if (fs.existsSync(path.join(gitDir, 'CHERRY_PICK_HEAD'))) return 'cherry-pick';
      if (fs.existsSync(path.join(gitDir, 'REVERT_HEAD'))) return 'revert';
      if (fs.existsSync(path.join(gitDir, 'BISECT_LOG'))) return 'bisect';
      return null;
    } catch {
      return null;
    }
  }

  async getStatus(): Promise<RepoStatus> {
    const [statusRes, operation] = await Promise.all([
      this.run(['status', '--porcelain=v2', '--branch', '-uall']),
      this.detectOperation(),
    ]);
    return parsePorcelainV2Status(statusRes.stdout, operation);
  }

  async getLog(options: LogFilterOptions = {}): Promise<CommitEntry[]> {
    const maxCount = options.maxCount ?? 500;
    const args = [
      'log',
      '--topo-order',
      '--decorate=full',
      `--max-count=${maxCount}`,
      `--pretty=format:${LOG_FORMAT}`,
    ];

    if (options.branch && options.branch !== '__ALL__') {
      args.push(options.branch);
    } else {
      args.push('--all');
    }

    if (options.author?.trim()) {
      args.push(`--author=${options.author.trim()}`);
    }
    if (options.search?.trim()) {
      const q = options.search.trim();
      if (/^[0-9a-f]{6,40}$/i.test(q)) {
        // Check if query resolves as a commit object first
        const check = await this.run(['cat-file', '-t', q], undefined, true);
        if (check.code === 0 && check.stdout.trim() === 'commit') {
          const single = await this.run([
            'show',
            '-s',
            '--decorate=full',
            `--pretty=format:${LOG_FORMAT}`,
            q,
          ]);
          return parseGitLog(single.stdout);
        }
      }
      if (options.regex) {
        args.push('--extended-regexp', '-i', `--grep=${q}`);
      } else {
        args.push('-i', '--fixed-strings', `--grep=${q}`);
      }
    }
    if (options.since?.trim()) {
      args.push(`--since=${options.since.trim()}`);
    }
    if (options.path?.trim()) {
      args.push('--', options.path.trim());
    }

    const res = await this.run(args, undefined, true);
    if (res.code !== 0) {
      // Empty repo with no commits yet
      if (res.stderr.includes('does not have any commits')) {
        return [];
      }
      throw new GitError(res.stderr.trim() || 'Failed to read git log', res.stderr, res.code);
    }
    return parseGitLog(res.stdout);
  }

  async getCommitFiles(hash: string): Promise<CommitChangedFile[]> {
    const res = await this.run([
      'diff-tree',
      '--root',
      '--no-commit-id',
      '--name-status',
      '-r',
      '-m',
      '--first-parent',
      hash,
    ]);
    return parseNameStatus(res.stdout);
  }

  async getBranches(): Promise<BranchInfo[]> {
    const sep = '\x1f';
    const format = [
      '%(refname)',
      '%(refname:short)',
      '%(HEAD)',
      '%(upstream:short)',
      '%(upstream:track)',
      '%(objectname:short)',
      '%(subject)',
      '%(committerdate:relative)',
    ].join(sep);

    const res = await this.run(
      [
        'for-each-ref',
        '--sort=-committerdate',
        `--format=${format}`,
        'refs/heads',
        'refs/remotes',
        'refs/tags',
      ],
      undefined,
      true
    );

    if (res.code !== 0) return [];

    const branches: BranchInfo[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split(sep);
      const [fullName, shortName, headMark, upstream, track, hash, subject, date] = parts;
      if (!fullName || fullName.endsWith('/HEAD')) continue;

      let type: BranchInfo['type'] = 'local';
      if (fullName.startsWith('refs/remotes/')) type = 'remote';
      else if (fullName.startsWith('refs/tags/')) type = 'tag';

      let ahead = 0;
      let behind = 0;
      if (track) {
        const aMatch = track.match(/ahead (\d+)/);
        const bMatch = track.match(/behind (\d+)/);
        if (aMatch) ahead = parseInt(aMatch[1], 10);
        if (bMatch) behind = parseInt(bMatch[1], 10);
      }

      branches.push({
        name: shortName,
        fullName,
        type,
        isCurrent: headMark?.trim() === '*',
        upstream: upstream || undefined,
        ahead,
        behind,
        lastCommitHash: hash || '',
        lastCommitSubject: subject || '',
        lastCommitDate: date || '',
      });
    }
    return branches;
  }

  async getHeadMessage(): Promise<string> {
    const res = await this.run(['log', '-1', '--pretty=%B'], undefined, true);
    return res.code === 0 ? res.stdout.trim() : '';
  }

  async getFileAtRef(ref: string, filePath: string): Promise<string> {
    const res = await this.run(['show', `${ref}:${filePath}`], undefined, true);
    return res.code === 0 ? res.stdout : '';
  }

  async getBlame(filePath: string): Promise<BlameLineInfo[]> {
    const res = await this.run(['blame', '--line-porcelain', '--', filePath], undefined, true);
    if (res.code !== 0) return [];
    return parseBlamePorcelain(res.stdout);
  }

  /**
   * Commit selected files (Checkbox-first commit, supporting unversioned files in 1 step).
   */
  async commitFiles(opts: CommitOptions): Promise<string> {
    const message = opts.message.trim();
    if (!message) {
      throw new Error('Commit message cannot be empty.');
    }

    const uniqueFiles = Array.from(new Set(opts.files)).filter(Boolean);
    if (uniqueFiles.length === 0 && !opts.amend) {
      throw new Error('Select at least one file to commit.');
    }

    // Stage selected files (handles untracked & deletions gracefully)
    if (uniqueFiles.length > 0) {
      await this.run(['add', '-A', '--', ...uniqueFiles]);
    }

    const args = ['commit', '-F', '-'];
    if (opts.amend) args.push('--amend');
    if (opts.signoff) args.push('--signoff');
    if (opts.gpgSign) args.push('-S');
    if (opts.author?.trim()) args.push(`--author=${opts.author.trim()}`);
    if (uniqueFiles.length > 0 && !opts.amend) {
      args.push('--only', '--', ...uniqueFiles);
    }

    const res = await this.run(args, message + '\n');
    return res.stdout.trim();
  }

  async rollbackFiles(files: string[]): Promise<void> {
    if (files.length === 0) return;
    const status = await this.getStatus();
    const byPath = new Map(status.changes.map((c) => [c.path, c]));

    const tracked: string[] = [];
    const untracked: string[] = [];

    for (const f of files) {
      const entry = byPath.get(f);
      if (entry?.status === 'untracked') {
        untracked.push(f);
      } else {
        tracked.push(f);
      }
    }

    if (tracked.length > 0) {
      // Unstage first if staged
      await this.run(['reset', 'HEAD', '--', ...tracked], undefined, true);
      // Restore tracked files that exist in HEAD; remove newly-added staged files
      for (const f of tracked) {
        const existsInHead = await this.run(['cat-file', '-e', `HEAD:${f}`], undefined, true);
        if (existsInHead.code === 0) {
          await this.run(['checkout', 'HEAD', '--', f]);
        } else {
          const abs = path.join(this.repoRoot, f);
          if (fs.existsSync(abs)) {
            fs.rmSync(abs, { force: true });
          }
        }
      }
    }

    for (const f of untracked) {
      const abs = path.join(this.repoRoot, f);
      if (fs.existsSync(abs)) {
        fs.rmSync(abs, { force: true });
      }
    }
  }

  async fetch(): Promise<string> {
    const res = await this.run(['fetch', '--all', '--prune']);
    return res.stderr.trim() || res.stdout.trim() || 'Fetched all remotes.';
  }

  async push(forceWithLease = false): Promise<string> {
    const status = await this.getStatus();
    if (status.detached) {
      throw new Error('Cannot push from a detached HEAD. Create a branch first.');
    }
    const args = ['push'];
    if (forceWithLease) args.push('--force-with-lease');
    if (!status.upstream) {
      args.push('-u', 'origin', status.branch);
    }
    const res = await this.run(args);
    return res.stderr.trim() || res.stdout.trim() || `Pushed ${status.branch}.`;
  }

  /**
   * Smart Update Project (Smart Pull with Rebase/Merge + Auto-Stash).
   */
  async updateProject(strategy: 'rebase' | 'merge', autoStash = true): Promise<string> {
    const status = await this.getStatus();
    const isDirty = status.changes.some((c) => c.status !== 'untracked');
    let stashed = false;

    if (isDirty && autoStash) {
      const stashRes = await this.run([
        'stash',
        'push',
        '-m',
        `PyGit auto-stash before update (${new Date().toISOString()})`,
      ]);
      stashed = !stashRes.stdout.includes('No local changes to save');
    }

    try {
      const pullArgs = ['pull', strategy === 'rebase' ? '--rebase' : '--no-rebase'];
      const res = await this.run(pullArgs);
      const summary = res.stdout.trim() || res.stderr.trim() || 'Project is up to date.';

      if (stashed) {
        const popRes = await this.run(['stash', 'pop'], undefined, true);
        if (popRes.code !== 0) {
          return `${summary}\nUpdated, but restoring auto-stashed changes reported conflicts. Review the Commit panel.`;
        }
        return `${summary}\nRestored auto-stashed changes.`;
      }
      return summary;
    } catch (err) {
      if (stashed) {
        throw new Error(
          `${(err as Error).message}\nYour local changes are safely preserved in Git Stash.`
        );
      }
      throw err;
    }
  }

  async checkout(branchName: string, isRemote = false): Promise<string> {
    if (isRemote && branchName.includes('/')) {
      const localName = branchName.slice(branchName.indexOf('/') + 1);
      // Try checking out existing local branch or creating a tracking branch
      const res = await this.run(['checkout', localName], undefined, true);
      if (res.code === 0) return `Switched to ${localName}`;
      const trackRes = await this.run(['checkout', '-t', branchName]);
      return trackRes.stdout.trim() || trackRes.stderr.trim() || `Switched to ${localName}`;
    }
    const res = await this.run(['checkout', branchName]);
    return res.stdout.trim() || res.stderr.trim() || `Switched to ${branchName}`;
  }

  async createBranch(name: string, startPoint = 'HEAD', checkout = true): Promise<void> {
    const args = checkout ? ['checkout', '-b', name, startPoint] : ['branch', name, startPoint];
    await this.run(args);
  }

  async renameBranch(oldName: string, newName: string): Promise<void> {
    await this.run(['branch', '-m', oldName, newName]);
  }

  async deleteBranch(name: string, force = false): Promise<void> {
    await this.run(['branch', force ? '-D' : '-d', name]);
  }

  async mergeBranch(branchName: string): Promise<string> {
    const res = await this.run(['merge', branchName], undefined, true);
    if (res.code !== 0) {
      const status = await this.getStatus();
      if (status.conflictCount > 0) {
        return `CONFLICTS:${status.conflictCount}`;
      }
      throw new GitError(res.stderr.trim() || res.stdout.trim() || 'Merge failed', res.stderr, res.code);
    }
    return res.stdout.trim() || `Merged ${branchName}.`;
  }

  async rebaseOnto(branchName: string): Promise<string> {
    const res = await this.run(['rebase', branchName], undefined, true);
    if (res.code !== 0) {
      const status = await this.getStatus();
      if (status.conflictCount > 0 || status.operation === 'rebase') {
        return `CONFLICTS:${status.conflictCount}`;
      }
      throw new GitError(res.stderr.trim() || res.stdout.trim() || 'Rebase failed', res.stderr, res.code);
    }
    return res.stdout.trim() || `Rebased onto ${branchName}.`;
  }

  async cherryPick(hashes: string[]): Promise<string> {
    const res = await this.run(['cherry-pick', ...hashes], undefined, true);
    if (res.code !== 0) {
      const status = await this.getStatus();
      if (status.conflictCount > 0 || status.operation === 'cherry-pick') {
        return `CONFLICTS:${status.conflictCount}`;
      }
      throw new GitError(res.stderr.trim() || res.stdout.trim() || 'Cherry-pick failed', res.stderr, res.code);
    }
    return `Cherry-picked ${hashes.length} commit(s).`;
  }

  async revertCommit(hash: string): Promise<string> {
    const res = await this.run(['revert', '--no-edit', hash], undefined, true);
    if (res.code !== 0) {
      const status = await this.getStatus();
      if (status.conflictCount > 0 || status.operation === 'revert') {
        return `CONFLICTS:${status.conflictCount}`;
      }
      throw new GitError(res.stderr.trim() || res.stdout.trim() || 'Revert failed', res.stderr, res.code);
    }
    return `Reverted ${hash.slice(0, 7)}.`;
  }

  async resetToCommit(hash: string, mode: 'soft' | 'mixed' | 'hard'): Promise<void> {
    await this.run(['reset', `--${mode}`, hash]);
  }

  async undoLastCommit(): Promise<void> {
    await this.run(['reset', '--soft', 'HEAD~1']);
  }

  async createTag(name: string, target = 'HEAD', message?: string): Promise<void> {
    const args = message?.trim()
      ? ['tag', '-a', name, target, '-m', message.trim()]
      : ['tag', name, target];
    await this.run(args);
  }

  async editHeadCommitMessage(message: string): Promise<void> {
    const trimmed = message.trim();
    if (!trimmed) throw new Error('Commit message cannot be empty.');
    await this.run(['commit', '--amend', '--only', '-F', '-'], trimmed + '\n');
  }

  async compareBranches(baseBranch: string, targetBranch: string): Promise<CompareBranchResult> {
    const [logRes, diffRes] = await Promise.all([
      this.run(
        ['log', '--topo-order', `--pretty=format:${LOG_FORMAT}`, `${baseBranch}..${targetBranch}`],
        undefined,
        true
      ),
      this.run(['diff', '--name-status', `${baseBranch}...${targetBranch}`], undefined, true),
    ]);

    return {
      baseBranch,
      targetBranch,
      commits: logRes.code === 0 ? parseGitLog(logRes.stdout) : [],
      changedFiles: diffRes.code === 0 ? parseNameStatus(diffRes.stdout) : [],
    };
  }

  // --- Conflict / Operation resolution ---

  async continueOperation(operation: RepoOperation): Promise<void> {
    if (!operation) return;
    if (operation === 'merge') {
      await this.run(['commit', '--no-edit']);
    } else if (operation === 'rebase') {
      await this.run(['-c', 'core.editor=true', 'rebase', '--continue']);
    } else if (operation === 'cherry-pick') {
      await this.run(['-c', 'core.editor=true', 'cherry-pick', '--continue']);
    } else if (operation === 'revert') {
      await this.run(['-c', 'core.editor=true', 'revert', '--continue']);
    }
  }

  async abortOperation(operation: RepoOperation): Promise<void> {
    if (!operation) return;
    if (operation === 'bisect') {
      await this.run(['bisect', 'reset']);
      return;
    }
    await this.run([operation, '--abort']);
  }

  async acceptConflictSide(filePath: string, side: 'ours' | 'theirs'): Promise<void> {
    await this.run(['checkout', `--${side}`, '--', filePath]);
    await this.run(['add', '--', filePath]);
  }

  // --- Git Stash ---

  async getStashes(): Promise<StashEntry[]> {
    const sep = '\x1f';
    const res = await this.run(
      ['stash', 'list', `--pretty=format:%gd${sep}%gs${sep}%cr`],
      undefined,
      true
    );
    if (res.code !== 0 || !res.stdout.trim()) return [];
    const items: StashEntry[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      const [ref, message, relativeDate] = line.split(sep);
      if (!ref) continue;
      const idxMatch = ref.match(/\{(\d+)\}/);
      items.push({
        index: idxMatch ? parseInt(idxMatch[1], 10) : items.length,
        ref,
        message: message || ref,
        relativeDate: relativeDate || '',
      });
    }
    return items;
  }

  async stashSave(message?: string, includeUntracked = true): Promise<string> {
    const args = ['stash', 'push'];
    if (includeUntracked) args.push('-u');
    if (message?.trim()) args.push('-m', message.trim());
    const res = await this.run(args);
    return res.stdout.trim() || 'Changes stashed.';
  }

  async stashApply(ref: string, pop = false): Promise<void> {
    await this.run(['stash', pop ? 'pop' : 'apply', ref]);
  }

  async stashDrop(ref: string): Promise<void> {
    await this.run(['stash', 'drop', ref]);
  }

  async getStashDiff(ref: string): Promise<string> {
    const res = await this.run(['stash', 'show', '-p', ref], undefined, true);
    return res.stdout;
  }

  // --- External Patch Shelve / Unshelve ---

  /**
   * Capture selected files into a standalone ShelfEntry patch object and revert them cleanly.
   */
  async createShelf(name: string, files: string[]): Promise<ShelfEntry> {
    if (files.length === 0) {
      throw new Error('Select at least one file to shelve.');
    }

    const status = await this.getStatus();
    const byPath = new Map(status.changes.map((c) => [c.path, c]));
    const trackedFiles: string[] = [];
    const untrackedFiles: Array<{ path: string; contentBase64: string }> = [];
    const deletedFiles: string[] = [];

    for (const file of files) {
      const change = byPath.get(file);
      if (!change) continue;
      if (change.status === 'untracked') {
        const abs = path.join(this.repoRoot, file);
        if (fs.existsSync(abs)) {
          untrackedFiles.push({
            path: file,
            contentBase64: fs.readFileSync(abs).toString('base64'),
          });
        }
      } else {
        trackedFiles.push(file);
        if (change.status === 'deleted') deletedFiles.push(file);
      }
    }

    let patch = '';
    if (trackedFiles.length > 0) {
      const diffRes = await this.run(['diff', '--binary', 'HEAD', '--', ...trackedFiles], undefined, true);
      patch = diffRes.stdout;
    }

    const entry: ShelfEntry = {
      id: `shelf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: name.trim() || `Shelved on ${status.branch}`,
      createdAt: new Date().toISOString(),
      baseBranch: status.branch,
      patch,
      trackedFiles,
      untrackedFiles,
      deletedFiles,
    };

    // Safely revert the shelved files from the working tree
    await this.rollbackFiles(files);
    return entry;
  }

  /**
   * Restore a previously created ShelfEntry back into the working tree.
   */
  async applyShelf(entry: ShelfEntry): Promise<void> {
    if (entry.patch.trim()) {
      const tmpPatch = path.join(os.tmpdir(), `pygit-shelf-${Date.now()}.patch`);
      fs.writeFileSync(tmpPatch, entry.patch, 'utf8');
      try {
        const res3 = await this.run(['apply', '--3way', tmpPatch], undefined, true);
        if (res3.code !== 0) {
          const resPlain = await this.run(['apply', '--whitespace=nowarn', tmpPatch], undefined, true);
          if (resPlain.code !== 0) {
            throw new GitError(
              resPlain.stderr.trim() || res3.stderr.trim() || 'Failed to apply shelved patch.',
              resPlain.stderr,
              resPlain.code
            );
          }
        }
      } finally {
        if (fs.existsSync(tmpPatch)) fs.rmSync(tmpPatch, { force: true });
      }
    }

    for (const u of entry.untrackedFiles) {
      const abs = path.join(this.repoRoot, u.path);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.from(u.contentBase64, 'base64'));
    }
  }

  // --- v2.0 Push Dialog & "Push All up to Here" ---

  async getOutgoingCommits(branch?: string): Promise<OutgoingCommit[]> {
    const status = await this.getStatus();
    const targetBranch = branch || status.branch;
    const range = status.upstream ? `${status.upstream}..${targetBranch}` : `${targetBranch}`;
    const args = [
      'log',
      '--topo-order',
      '--decorate=full',
      `--max-count=${status.upstream ? 200 : 30}`,
      `--pretty=format:${LOG_FORMAT}`,
      range,
    ];
    const res = await this.run(args, undefined, true);
    if (res.code !== 0 || !res.stdout.trim()) return [];
    const commits = parseGitLog(res.stdout);
    const enriched: OutgoingCommit[] = [];
    for (const c of commits) {
      const files = await this.getCommitFiles(c.hash);
      enriched.push({ ...c, files });
    }
    return enriched;
  }

  async pushDetailed(opts: PushOptions = {}): Promise<string> {
    const status = await this.getStatus();
    if (status.detached && !opts.upToHash) {
      throw new Error('Cannot push from a detached HEAD. Create a branch first.');
    }

    const remote = opts.remote?.trim() || 'origin';
    const localBranch = opts.branch?.trim() || status.branch;
    const targetBranch = opts.targetRef?.trim() || localBranch;
    const args = ['push'];

    if (opts.forceWithLease) args.push('--force-with-lease');
    if (opts.pushTags) args.push('--tags');

    if (opts.upToHash) {
      args.push(remote, `${opts.upToHash}:refs/heads/${targetBranch}`);
    } else if (!status.upstream && !opts.remote) {
      args.push('-u', remote, `${localBranch}:${targetBranch}`);
    } else if (opts.remote || opts.targetRef) {
      args.push(remote, `${localBranch}:${targetBranch}`);
    }

    const res = await this.run(args);
    return res.stderr.trim() || res.stdout.trim() || `Pushed ${localBranch} to ${remote}/${targetBranch}.`;
  }

  async isCommitPushed(hash: string): Promise<boolean> {
    const res = await this.run(['branch', '-r', '--contains', hash], undefined, true);
    return res.code === 0 && res.stdout.trim().length > 0;
  }

  async getContainingBranches(hash: string): Promise<string[]> {
    const res = await this.run(
      ['branch', '-a', '--contains', hash, '--format=%(refname:short)'],
      undefined,
      true
    );
    if (res.code !== 0) return [];
    return res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.endsWith('/HEAD'));
  }

  // --- v2.0 Interactive Rebase, Fixup, Drop, Reword Any Commit ---

  /**
   * List commits in chronological order (oldest first) suitable for interactive rebase
   * from `baseRef` (exclusive) up to `HEAD` (inclusive).
   */
  async getRebaseCandidates(baseRef: string): Promise<RebasePlanItem[]> {
    const res = await this.run(
      [
        'log',
        '--reverse',
        '--topo-order',
        `--pretty=format:${LOG_FORMAT}`,
        `${baseRef}..HEAD`,
      ],
      undefined,
      true
    );
    if (res.code !== 0 || !res.stdout.trim()) return [];
    return parseGitLog(res.stdout).map((c) => ({
      hash: c.hash,
      shortHash: c.shortHash,
      subject: c.subject,
      authorName: c.authorName,
      action: 'pick',
    }));
  }

  /**
   * Execute a fully automated, non-interactive `git rebase -i` using a temporary Node helper
   * script for `GIT_SEQUENCE_EDITOR` and `GIT_EDITOR` (works identically on Linux, macOS, Windows).
   */
  async executeInteractiveRebase(
    baseRef: string,
    plan: RebasePlanItem[],
    rootMode = false
  ): Promise<string> {
    const validationError = validateRebasePlan(plan);
    if (validationError) throw new Error(validationError);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pygit-rebase-'));
    const todoFile = path.join(tmpDir, 'todo.txt');
    const rewordFile = path.join(tmpDir, 'reword.json');
    const seqScript = path.join(tmpDir, 'seq-editor.js');
    const msgScript = path.join(tmpDir, 'msg-editor.js');

    fs.writeFileSync(todoFile, formatRebaseTodo(plan), 'utf8');
    fs.writeFileSync(rewordFile, JSON.stringify(buildRewordQueue(plan)), 'utf8');

    // Cross-platform node editor scripts
    fs.writeFileSync(
      seqScript,
      `const fs = require('fs'); fs.writeFileSync(process.argv[2], fs.readFileSync(${JSON.stringify(todoFile)}, 'utf8'));\n`,
      'utf8'
    );
    fs.writeFileSync(
      msgScript,
      `const fs = require('fs');
const qPath = ${JSON.stringify(rewordFile)};
const q = JSON.parse(fs.readFileSync(qPath, 'utf8'));
if (q.length > 0) {
  const next = q.shift();
  fs.writeFileSync(qPath, JSON.stringify(q), 'utf8');
  fs.writeFileSync(process.argv[2], next.message + '\\n', 'utf8');
}
`,
      'utf8'
    );

    const quoteCmd = (scriptPath: string) =>
      `"${process.execPath.replace(/"/g, '\\"')}" "${scriptPath.replace(/"/g, '\\"')}"`;

    try {
      const targetArgs = rootMode ? ['rebase', '-i', '--root'] : ['rebase', '-i', baseRef];
      const res = await this.run(targetArgs, undefined, true, {
        GIT_SEQUENCE_EDITOR: quoteCmd(seqScript),
        GIT_EDITOR: quoteCmd(msgScript),
      });

      if (res.code !== 0) {
        const st = await this.getStatus();
        if (st.conflictCount > 0 || st.operation === 'rebase') {
          return `CONFLICTS:${st.conflictCount}`;
        }
        throw new GitError(
          res.stderr.trim() || res.stdout.trim() || 'Interactive rebase failed.',
          res.stderr,
          res.code
        );
      }
      return res.stdout.trim() || res.stderr.trim() || 'Interactive rebase completed.';
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  /**
   * Drop a single commit cleanly from current branch history.
   */
  async dropCommit(hash: string): Promise<string> {
    const parentRes = await this.run(['rev-parse', '--verify', `${hash}^`], undefined, true);
    if (parentRes.code !== 0) {
      throw new Error('Cannot drop the root commit.');
    }
    const base = parentRes.stdout.trim();
    const candidates = await this.getRebaseCandidates(base);
    if (candidates.length === 0) throw new Error('Commit is not an ancestor of HEAD.');
    const plan = candidates.map((c) =>
      c.hash === hash ? { ...c, action: 'drop' as const } : c
    );
    return this.executeInteractiveRebase(base, plan);
  }

  /**
   * Reword any commit on the current branch (HEAD uses fast --amend; older commits use rebase).
   */
  async rewordCommit(hash: string, newMessage: string): Promise<string> {
    const status = await this.getStatus();
    if (status.headOid === hash) {
      await this.editHeadCommitMessage(newMessage);
      return 'Updated HEAD commit message.';
    }
    const parentRes = await this.run(['rev-parse', '--verify', `${hash}^`], undefined, true);
    const rootMode = parentRes.code !== 0;
    const base = rootMode ? '' : parentRes.stdout.trim();
    const candidates = rootMode
      ? parseGitLog((await this.run(['log', '--reverse', '--topo-order', `--pretty=format:${LOG_FORMAT}`, 'HEAD'])).stdout)
          .map((c) => ({ hash: c.hash, shortHash: c.shortHash, subject: c.subject, authorName: c.authorName, action: 'pick' as const }))
      : await this.getRebaseCandidates(base);

    const plan = candidates.map((c) =>
      c.hash === hash ? { ...c, action: 'reword' as const, newMessage } : c
    );
    return this.executeInteractiveRebase(base, plan, rootMode);
  }

  /**
   * Create a fixup commit targeting `targetHash` ("Fixup…" workflow).
   */
  async createFixupCommit(targetHash: string, files: string[]): Promise<string> {
    if (files.length === 0) {
      throw new Error('Select at least one file to fixup.');
    }
    await this.run(['add', '-A', '--', ...files]);
    const res = await this.run(['commit', `--fixup=${targetHash}`, '--only', '--', ...files]);
    return res.stdout.trim();
  }

  // --- v2.0 3-Way Conflict Resolution Stages ---

  async getConflictStages(filePath: string): Promise<{
    base: string;
    ours: string;
    theirs: string;
    working: string;
  }> {
    const [baseRes, oursRes, theirsRes] = await Promise.all([
      this.run(['show', `:1:${filePath}`], undefined, true),
      this.run(['show', `:2:${filePath}`], undefined, true),
      this.run(['show', `:3:${filePath}`], undefined, true),
    ]);
    const abs = path.join(this.repoRoot, filePath);
    const working = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
    return {
      base: baseRes.code === 0 ? baseRes.stdout : '',
      ours: oursRes.code === 0 ? oursRes.stdout : '',
      theirs: theirsRes.code === 0 ? theirsRes.stdout : '',
      working,
    };
  }

  async markConflictResolved(filePath: string, mergedContent: string): Promise<void> {
    const abs = path.join(this.repoRoot, filePath);
    fs.writeFileSync(abs, mergedContent, 'utf8');
    await this.run(['add', '--', filePath]);
  }

  // --- v2.0 Patches & Pre-Commit Checks ---

  async createPatch(files: string[], commitHash?: string): Promise<string> {
    if (commitHash) {
      const res = await this.run(['format-patch', '-1', '--stdout', commitHash]);
      return res.stdout;
    }
    if (files.length === 0) {
      const res = await this.run(['diff', '--binary', 'HEAD']);
      return res.stdout;
    }
    const res = await this.run(['diff', '--binary', 'HEAD', '--', ...files]);
    return res.stdout;
  }

  async applyPatchFile(patchFilePath: string, threeWay = true): Promise<void> {
    const args = threeWay
      ? ['apply', '--3way', patchFilePath]
      : ['apply', '--whitespace=nowarn', patchFilePath];
    const res = await this.run(args, undefined, true);
    if (res.code !== 0) {
      if (threeWay) {
        await this.run(['apply', '--whitespace=nowarn', patchFilePath]);
        return;
      }
      throw new GitError(res.stderr.trim() || 'Failed to apply patch.', res.stderr, res.code);
    }
  }

  async runPreCommitChecks(
    files: string[],
    opts: CommitCheckOptions
  ): Promise<PreCommitIssue[]> {
    const issues: PreCommitIssue[] = [];
    if (files.length === 0) return issues;

    if (opts.trimWhitespace) {
      for (const rel of files) {
        const abs = path.join(this.repoRoot, rel);
        if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
        const orig = fs.readFileSync(abs, 'utf8');
        // Skip likely binary files
        if (orig.includes('\u0000')) continue;
        const trimmed = stripTrailingWhitespace(orig);
        if (trimmed !== orig) {
          fs.writeFileSync(abs, trimmed, 'utf8');
        }
      }
    }

    if (opts.checkSecrets || opts.checkTodo || opts.checkDebugger) {
      const checkCfg = {
        checkSecrets: opts.checkSecrets,
        checkTodo: opts.checkTodo,
        checkDebugger: opts.checkDebugger,
      };
      const status = await this.getStatus();
      const untrackedSet = new Set(
        status.changes.filter((c) => c.status === 'untracked').map((c) => c.path)
      );
      const tracked = files.filter((f) => !untrackedSet.has(f));
      const untracked = files.filter((f) => untrackedSet.has(f));

      if (tracked.length > 0) {
        const diffRes = await this.run(['diff', '-U0', 'HEAD', '--', ...tracked], undefined, true);
        const added = extractAddedLinesFromDiff(diffRes.stdout);
        const byFile = new Map<string, Array<{ line: number; text: string }>>();
        for (const item of added) {
          const arr = byFile.get(item.file) ?? [];
          arr.push({ line: item.line, text: item.text });
          byFile.set(item.file, arr);
        }
        for (const [file, lines] of byFile) {
          issues.push(...analyzeAddedLines(file, lines, checkCfg));
        }
      }

      for (const rel of untracked) {
        const abs = path.join(this.repoRoot, rel);
        if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
        const content = fs.readFileSync(abs, 'utf8');
        if (content.includes('\u0000')) continue;
        const lines = content.split(/\r?\n/).map((text, idx) => ({ line: idx + 1, text }));
        issues.push(...analyzeAddedLines(rel, lines, checkCfg));
      }
    }

    return issues;
  }

  // --- v2.0 Hunk-Level Stage / Rollback & Gutter Diffs ---

  async getFileDiff(filePath: string, staged = false): Promise<string> {
    const args = staged
      ? ['diff', '--cached', '-U3', '--', filePath]
      : ['diff', '-U3', '--', filePath];
    const res = await this.run(args, undefined, true);
    return res.stdout;
  }

  async applyPatchText(patchText: string, reverse = false, cached = false): Promise<void> {
    const args = ['apply', '--whitespace=nowarn'];
    if (cached) args.push('--cached');
    if (reverse) args.push('-R');
    await this.run(args, patchText);
  }

  // --- v2.0 Selection History, Single-File Revert & Compare Two Commits ---

  async getSelectionHistory(
    filePath: string,
    startLine: number,
    endLine: number
  ): Promise<string> {
    const res = await this.run(
      ['log', `-L`, `${startLine},${endLine}:${filePath}`, '--max-count=30'],
      undefined,
      true
    );
    if (res.code !== 0) {
      throw new GitError(res.stderr.trim() || 'Could not load selection history.', res.stderr, res.code);
    }
    return res.stdout;
  }

  async revertCommitFile(hash: string, filePath: string): Promise<void> {
    // Check out the file as it existed in the commit's parent (into working tree)
    await this.run(['checkout', `${hash}^`, '--', filePath]);
  }

  async getDiffBetweenRefs(refA: string, refB: string): Promise<CommitChangedFile[]> {
    const res = await this.run(['diff', '--name-status', `${refA}..${refB}`], undefined, true);
    return res.code === 0 ? parseNameStatus(res.stdout) : [];
  }

  async getCherryPickedHashes(targetBranch: string): Promise<Set<string>> {
    // `git cherry -v <targetBranch> HEAD` marks already-applied patch-equivalents with `-`
    const res = await this.run(['cherry', targetBranch, 'HEAD'], undefined, true);
    const picked = new Set<string>();
    if (res.code !== 0) return picked;
    for (const line of res.stdout.split(/\r?\n/)) {
      if (line.startsWith('- ')) {
        picked.add(line.slice(2).trim());
      }
    }
    return picked;
  }

  // --- v2.0 Branches, Remotes, Tags, Worktrees & Reflog Recovery ---

  async deleteRemoteBranch(remote: string, branch: string): Promise<void> {
    await this.run(['push', remote, '--delete', branch]);
  }

  async pushTag(tagName: string, remote = 'origin'): Promise<void> {
    await this.run(['push', remote, `refs/tags/${tagName}`]);
  }

  async deleteTag(tagName: string, deleteRemote = false, remote = 'origin'): Promise<void> {
    await this.run(['tag', '-d', tagName]);
    if (deleteRemote) {
      await this.run(['push', remote, '--delete', `refs/tags/${tagName}`]);
    }
  }

  async getRemotes(): Promise<RemoteInfo[]> {
    const res = await this.run(['remote', '-v'], undefined, true);
    if (res.code !== 0 || !res.stdout.trim()) return [];
    const map = new Map<string, RemoteInfo>();
    for (const line of res.stdout.split(/\r?\n/)) {
      const m = line.match(/^(\S+)\s+(\S+)\s+\((fetch|push)\)$/);
      if (!m) continue;
      const existing = map.get(m[1]) ?? { name: m[1], fetchUrl: '', pushUrl: '' };
      if (m[3] === 'fetch') existing.fetchUrl = m[2];
      else existing.pushUrl = m[2];
      map.set(m[1], existing);
    }
    return Array.from(map.values());
  }

  async addRemote(name: string, url: string): Promise<void> {
    await this.run(['remote', 'add', name, url]);
  }

  async renameRemote(oldName: string, newName: string): Promise<void> {
    await this.run(['remote', 'rename', oldName, newName]);
  }

  async setRemoteUrl(name: string, url: string): Promise<void> {
    await this.run(['remote', 'set-url', name, url]);
  }

  async removeRemote(name: string): Promise<void> {
    await this.run(['remote', 'remove', name]);
  }

  async getWorktrees(): Promise<WorktreeInfo[]> {
    const res = await this.run(['worktree', 'list', '--porcelain'], undefined, true);
    if (res.code !== 0 || !res.stdout.trim()) return [];
    const blocks = res.stdout.trim().split(/\n\n+/);
    const list: WorktreeInfo[] = [];
    blocks.forEach((blk, idx) => {
      let wtPath = '';
      let head = '';
      let branch = '';
      let isBare = false;
      let isDetached = false;
      for (const line of blk.split(/\r?\n/)) {
        if (line.startsWith('worktree ')) wtPath = line.slice('worktree '.length).trim();
        else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length).trim();
        else if (line.startsWith('branch ')) branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
        else if (line === 'bare') isBare = true;
        else if (line === 'detached') isDetached = true;
      }
      if (wtPath) {
        list.push({
          path: wtPath,
          head: head.slice(0, 7),
          branch: isDetached ? '(detached)' : branch || '(bare)',
          isMain: idx === 0,
          isBare,
          isDetached,
        });
      }
    });
    return list;
  }

  async addWorktree(targetDir: string, branch: string, createNew = false): Promise<void> {
    const args = createNew
      ? ['worktree', 'add', '-b', branch, targetDir]
      : ['worktree', 'add', targetDir, branch];
    await this.run(args);
  }

  async removeWorktree(targetDir: string, force = false): Promise<void> {
    const args = force
      ? ['worktree', 'remove', '--force', targetDir]
      : ['worktree', 'remove', targetDir];
    await this.run(args);
  }

  async getReflog(maxCount = 80): Promise<ReflogEntry[]> {
    const sep = '\x1f';
    const res = await this.run(
      ['reflog', `-n${maxCount}`, `--pretty=format:%H${sep}%h${sep}%gd${sep}%gs${sep}%cr`],
      undefined,
      true
    );
    if (res.code !== 0 || !res.stdout.trim()) return [];
    const entries: ReflogEntry[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      const [hash, shortHash, ref, subject, relativeDate] = line.split(sep);
      if (!hash) continue;
      const colonIdx = (subject ?? '').indexOf(':');
      entries.push({
        hash,
        shortHash: shortHash || hash.slice(0, 7),
        ref: ref || '',
        action: colonIdx > 0 ? subject.slice(0, colonIdx).trim() : 'update',
        message: colonIdx > 0 ? subject.slice(colonIdx + 1).trim() : subject || '',
        relativeDate: relativeDate || '',
      });
    }
    return entries;
  }

  // --- v3.0 Full Merge Dialog, Rebase Dialog, Pull Dialog, Submodules & Bisect ---

  async mergeWithOptions(branch: string, opts: MergeOptions = {}): Promise<string> {
    const args = ['merge'];
    if (opts.noFf) args.push('--no-ff');
    else if (opts.ffOnly) args.push('--ff-only');
    if (opts.squash) args.push('--squash');
    if (opts.noCommit) args.push('--no-commit');
    if (opts.strategyOption) args.push('-X', opts.strategyOption);
    if (opts.message?.trim() && !opts.squash) args.push('-m', opts.message.trim());
    args.push(branch);

    const res = await this.run(args, undefined, true);
    if (res.code !== 0) {
      const status = await this.getStatus();
      if (status.conflictCount > 0 || status.operation === 'merge') {
        return `CONFLICTS:${status.conflictCount}`;
      }
      throw new GitError(res.stderr.trim() || res.stdout.trim() || 'Merge failed', res.stderr, res.code);
    }
    return res.stdout.trim() || res.stderr.trim() || `Merged ${branch}.`;
  }

  async rebaseWithOptions(targetBranch: string, opts: RebaseOptions = {}): Promise<string> {
    const args = ['rebase'];
    if (opts.rebaseMerges) args.push('--rebase-merges');
    if (opts.autoSquash) args.push('--autosquash');
    if (opts.autoStash) args.push('--autostash');
    if (opts.onto?.trim()) {
      args.push('--onto', opts.onto.trim());
    }
    args.push(targetBranch);

    const res = await this.run(args, undefined, true);
    if (res.code !== 0) {
      const status = await this.getStatus();
      if (status.conflictCount > 0 || status.operation === 'rebase') {
        return `CONFLICTS:${status.conflictCount}`;
      }
      throw new GitError(res.stderr.trim() || res.stdout.trim() || 'Rebase failed', res.stderr, res.code);
    }
    return res.stdout.trim() || res.stderr.trim() || `Rebased onto ${targetBranch}.`;
  }

  async skipRebaseCommit(): Promise<string> {
    const res = await this.run(['rebase', '--skip'], undefined, true);
    if (res.code !== 0) {
      const status = await this.getStatus();
      if (status.conflictCount > 0 || status.operation === 'rebase') {
        return `CONFLICTS:${status.conflictCount}`;
      }
      throw new GitError(res.stderr.trim() || res.stdout.trim() || 'Rebase skip failed', res.stderr, res.code);
    }
    return res.stdout.trim() || 'Skipped rebase commit.';
  }

  async pullWithOptions(opts: PullOptions): Promise<string> {
    const status = await this.getStatus();
    const isDirty = status.changes.some((c) => c.status !== 'untracked');
    let stashed = false;

    if (isDirty && opts.autoStash) {
      const sr = await this.run(['stash', 'push', '-m', `PyGit auto-stash before pull (${new Date().toISOString()})`]);
      stashed = !sr.stdout.includes('No local changes to save');
    }

    const args = ['pull'];
    if (opts.mode === 'rebase') args.push('--rebase');
    else if (opts.mode === 'ff-only') args.push('--ff-only');
    else args.push('--no-rebase');
    if (opts.squash) args.push('--squash');
    if (opts.noTags) args.push('--no-tags');
    args.push(opts.remote || 'origin');
    if (opts.branch?.trim()) args.push(opts.branch.trim());

    try {
      const res = await this.run(args, undefined, true);
      if (res.code !== 0) {
        const after = await this.getStatus();
        if (after.conflictCount > 0 || after.operation === 'merge' || after.operation === 'rebase') {
          return `CONFLICTS:${after.conflictCount}`;
        }
        throw new GitError(res.stderr.trim() || res.stdout.trim() || 'Pull failed', res.stderr, res.code);
      }
      const summary = res.stdout.trim() || res.stderr.trim() || 'Already up to date.';
      if (stashed) {
        const pop = await this.run(['stash', 'pop'], undefined, true);
        if (pop.code !== 0) {
          return `${summary}\nRestoring auto-stash had conflicts. Check Commit panel.`;
        }
        return `${summary}\nRestored auto-stashed changes.`;
      }
      return summary;
    } catch (err) {
      if (stashed) {
        throw new Error(`${(err as Error).message}\nLocal changes are safely preserved in Git Stash.`);
      }
      throw err;
    }
  }

  // --- Submodules ---

  async getSubmodules(): Promise<SubmoduleInfo[]> {
    const res = await this.run(['submodule', 'status', '--recursive'], undefined, true);
    if (res.code !== 0 || !res.stdout.trim()) return [];
    const list: SubmoduleInfo[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const prefix = line[0];
      const rest = line.slice(1).trim();
      const parts = rest.split(/\s+/);
      if (parts.length < 2) continue;
      const head = parts[0];
      const subPath = parts[1];
      const description = parts.slice(2).join(' ').replace(/^\(|\)$/g, '');
      const status: SubmoduleInfo['status'] =
        prefix === '-'
          ? 'uninitialized'
          : prefix === '+'
          ? 'modified'
          : prefix === 'U'
          ? 'conflict'
          : 'clean';
      list.push({
        name: path.basename(subPath),
        path: subPath,
        head: head.slice(0, 7),
        status,
        description,
      });
    }
    return list;
  }

  async updateSubmodules(init = true, recursive = true): Promise<string> {
    const args = ['submodule', 'update'];
    if (init) args.push('--init');
    if (recursive) args.push('--recursive');
    const res = await this.run(args);
    return res.stdout.trim() || res.stderr.trim() || 'Submodules updated.';
  }

  async syncSubmodules(): Promise<string> {
    const res = await this.run(['submodule', 'sync', '--recursive']);
    return res.stdout.trim() || res.stderr.trim() || 'Submodules synced.';
  }

  // --- Git Bisect ---

  async bisectStart(badRef = 'HEAD', goodRef?: string): Promise<string> {
    const args = ['bisect', 'start', badRef];
    if (goodRef?.trim()) args.push(goodRef.trim());
    const res = await this.run(args);
    return res.stdout.trim() || res.stderr.trim() || 'Bisect started.';
  }

  async bisectGood(ref?: string): Promise<string> {
    const args = ref?.trim() ? ['bisect', 'good', ref.trim()] : ['bisect', 'good'];
    const res = await this.run(args);
    return res.stdout.trim() || res.stderr.trim();
  }

  async bisectBad(ref?: string): Promise<string> {
    const args = ref?.trim() ? ['bisect', 'bad', ref.trim()] : ['bisect', 'bad'];
    const res = await this.run(args);
    return res.stdout.trim() || res.stderr.trim();
  }

  async bisectSkip(ref?: string): Promise<string> {
    const args = ref?.trim() ? ['bisect', 'skip', ref.trim()] : ['bisect', 'skip'];
    const res = await this.run(args);
    return res.stdout.trim() || res.stderr.trim();
  }

  async bisectReset(): Promise<string> {
    const res = await this.run(['bisect', 'reset']);
    return res.stdout.trim() || res.stderr.trim() || 'Bisect finished.';
  }

  // --- v4.0 Pro: Commit Assistant Diff & Repository Insights ---

  async getDiffForDraft(files: string[]): Promise<string> {
    if (files.length === 0) return '';
    const res = await this.run(['diff', '-U1', 'HEAD', '--', ...files], undefined, true);
    return res.stdout.slice(0, 12000);
  }

  async getInsights(maxCommits = 400): Promise<RepoInsightsData> {
    const [commits, status, branchDatesRes, mergedRes, filesRes] = await Promise.all([
      this.getLog({ branch: '__ALL__', maxCount: maxCommits }),
      this.getStatus(),
      this.run(
        ['for-each-ref', '--format=%(refname:short)\t%(committerdate:iso-strict)', 'refs/heads'],
        undefined,
        true
      ),
      this.run(['branch', '--merged', 'HEAD', '--format=%(refname:short)'], undefined, true),
      this.run(
        ['log', `--max-count=${Math.min(maxCommits, 250)}`, '--name-only', '--pretty=format:'],
        undefined,
        true
      ),
    ]);

    const nowMs = Date.now();
    const staleBranches: RepoInsightsData['staleBranches'] = [];
    if (branchDatesRes.code === 0) {
      for (const line of branchDatesRes.stdout.split(/\r?\n/)) {
        const [name, iso] = line.split('\t');
        if (!name || !iso || name === status.branch) continue;
        const ts = Date.parse(iso);
        if (!Number.isNaN(ts)) {
          const ageDays = Math.floor((nowMs - ts) / 86400000);
          if (ageDays >= 30) {
            staleBranches.push({ name, ageDays, lastDate: iso.slice(0, 10) });
          }
        }
      }
      staleBranches.sort((a, b) => b.ageDays - a.ageDays);
    }

    const mergedBranches =
      mergedRes.code === 0
        ? mergedRes.stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l && l !== status.branch && l !== 'main' && l !== 'master')
        : [];

    const touchedFiles = filesRes.code === 0 ? filesRes.stdout.split(/\r?\n/) : [];

    return {
      totalCommits: commits.length,
      activity30d: buildActivity30d(commits.map((c) => c.authorDate), nowMs),
      contributors: buildContributors(commits),
      hotspots: buildHotspots(touchedFiles, 15),
      staleBranches,
      mergedBranches,
    };
  }
}



