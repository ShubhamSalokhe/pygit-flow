import * as path from 'node:path';
import * as vscode from 'vscode';
import { BranchInfo, RepoSummary } from './core/types';
import { AnnotateProvider } from './editor/annotateProvider';
import { LineStatusProvider } from './editor/lineStatusProvider';
import { onGitCommandRecorded } from './git/gitCommandLog';
import { GitService } from './git/gitService';
import { REVISION_SCHEME, RevisionContentProvider } from './git/revisionContentProvider';
import { CommitViewProvider } from './views/commitViewProvider';
import { CompareBranchesPanel } from './views/compareBranchesPanel';
import { GitConsolePanel } from './views/consolePanel';
import { InsightsPanel } from './views/insightsPanel';
import { InteractiveRebasePanel } from './views/interactiveRebasePanel';
import { LogViewProvider } from './views/logViewProvider';
import { MergeDialogPanel } from './views/mergeDialogPanel';
import { MergeEditorPanel } from './views/mergeEditorPanel';
import { PullDialogPanel } from './views/pullDialogPanel';
import { PushDialogPanel } from './views/pushDialogPanel';
import { RebaseDialogPanel } from './views/rebaseDialogPanel';
import { ReflogPanel } from './views/reflogPanel';

let repoServices: GitService[] = [];
let activeRepoRoot = '';
let statusBarItem: vscode.StatusBarItem;
let refreshTimer: NodeJS.Timeout | undefined;

function getActiveGit(): GitService | null {
  if (repoServices.length === 0) return null;
  const found = repoServices.find((g) => g.repoRoot === activeRepoRoot);
  return found ?? repoServices[0];
}

function getGitForFile(fsPath: string): GitService | null {
  // Match deepest containing repo root for nested/monorepo workspaces
  const matches = repoServices
    .filter((g) => fsPath === g.repoRoot || fsPath.startsWith(g.repoRoot + path.sep))
    .sort((a, b) => b.repoRoot.length - a.repoRoot.length);
  return matches[0] ?? getActiveGit();
}

async function discoverWorkspaceRepos(): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    repoServices = [];
    activeRepoRoot = '';
    return;
  }
  const roots = await GitService.discoverAllRepos(folders.map((f) => f.uri.fsPath));
  repoServices = roots.map((r) => new GitService(r));
  if (!repoServices.some((g) => g.repoRoot === activeRepoRoot)) {
    activeRepoRoot = repoServices[0]?.repoRoot ?? '';
  }
}

async function getRepoSummaries(): Promise<RepoSummary[]> {
  const summaries: RepoSummary[] = [];
  for (const g of repoServices) {
    try {
      summaries.push(await g.getSummary());
    } catch {
      // Skip transient repo error
    }
  }
  return summaries;
}

async function updateStatusBar(): Promise<void> {
  const git = getActiveGit();
  if (!git) {
    statusBarItem.text = '$(git-branch) PyGit: No Repo';
    statusBarItem.tooltip = 'Open a Git repository folder';
    statusBarItem.show();
    return;
  }

  try {
    const st = await git.getStatus();
    const repoPrefix = repoServices.length > 1 ? `${path.basename(git.repoRoot)}: ` : '';
    const parts: string[] = [];
    if (st.ahead > 0) parts.push(`↑${st.ahead}`);
    if (st.behind > 0) parts.push(`↓${st.behind}`);
    const sync = parts.length ? ` ${parts.join(' ')}` : '';
    const dirty = st.changes.length > 0 ? ' •' : '';
    const op = st.operation ? ` (${st.operation})` : '';
    statusBarItem.text = `$(git-branch) ${repoPrefix}${st.branch}${sync}${dirty}${op}`;
    statusBarItem.tooltip = `PyGit Flow — Click to open Branches Popup\nRepo: ${git.repoRoot}\nChanges: ${st.changes.length}`;
    statusBarItem.show();
  } catch {
    statusBarItem.text = '$(git-branch) PyGit';
    statusBarItem.show();
  }
}

async function openBranchesPopup(
  git: GitService,
  refreshAll: () => Promise<void>
): Promise<void> {
  const [status, branches] = await Promise.all([git.getStatus(), git.getBranches()]);

  type PopupItem = vscode.QuickPickItem & { action: string; branch?: BranchInfo };

  const items: PopupItem[] = [
    { label: '$(add) New Branch…', description: `from ${status.branch}`, action: 'newBranch' },
    { label: '$(git-merge) Merge Branch into Current…', description: `into ${status.branch}`, action: 'merge' },
    { label: '$(git-compare) Rebase Current Branch onto…', description: `rebase ${status.branch}`, action: 'rebase' },
    {
      label: '$(cloud-download) Pull (Dialog)…',
      description: status.behind > 0 ? `${status.behind} behind` : 'Choose remote / strategy',
      action: 'pull',
    },
    {
      label: '$(cloud-upload) Push Commits (Review Dialog)…',
      description: status.ahead > 0 ? `${status.ahead} ahead` : status.branch,
      action: 'push',
    },
    { label: '$(sync) Fetch All Remotes', action: 'fetch' },
    { label: '$(folder-opened) Manage Worktrees…', action: 'worktrees' },
    { label: '$(file-submodule) Manage Submodules…', action: 'submodules' },
    { label: '$(remote) Manage Remotes…', action: 'remotes' },
    { label: '$(search) Bisect…', action: 'bisect' },
    { label: '$(terminal) Show Git Console', action: 'console' },
    { label: 'Local Branches', kind: vscode.QuickPickItemKind.Separator, action: 'sep' },
  ];

  for (const b of branches.filter((b) => b.type === 'local')) {
    const track = [b.ahead ? `↑${b.ahead}` : '', b.behind ? `↓${b.behind}` : '']
      .filter(Boolean)
      .join(' ');
    items.push({
      label: `${b.isCurrent ? '$(check) ' : '$(git-branch) '}${b.name}`,
      description: [b.isCurrent ? 'Current' : '', track, b.lastCommitDate].filter(Boolean).join(' · '),
      detail: b.lastCommitSubject,
      action: 'branchMenu',
      branch: b,
    });
  }

  const remotes = branches.filter((b) => b.type === 'remote');
  if (remotes.length > 0) {
    items.push({ label: 'Remote Branches', kind: vscode.QuickPickItemKind.Separator, action: 'sep' });
    for (const b of remotes) {
      items.push({
        label: `$(cloud) ${b.name}`,
        description: b.lastCommitDate,
        detail: b.lastCommitSubject,
        action: 'branchMenu',
        branch: b,
      });
    }
  }

  const pick = await vscode.window.showQuickPick(items, {
    title: `Git Branches — ${path.basename(git.repoRoot)} (${status.branch})`,
    placeHolder: 'Search branches or choose an action…',
    matchOnDescription: true,
  });

  if (!pick) return;
  if (pick.action === 'newBranch') return createBranchInteractive(git, branches, status.branch, refreshAll);
  if (pick.action === 'merge') return void vscode.commands.executeCommand('pygit.merge');
  if (pick.action === 'rebase') return void vscode.commands.executeCommand('pygit.rebase');
  if (pick.action === 'pull') return void vscode.commands.executeCommand('pygit.pull');
  if (pick.action === 'push') return void vscode.commands.executeCommand('pygit.push');
  if (pick.action === 'fetch') return void vscode.commands.executeCommand('pygit.fetch');
  if (pick.action === 'worktrees') return void vscode.commands.executeCommand('pygit.manageWorktrees');
  if (pick.action === 'submodules') return void vscode.commands.executeCommand('pygit.manageSubmodules');
  if (pick.action === 'remotes') return void vscode.commands.executeCommand('pygit.manageRemotes');
  if (pick.action === 'bisect') return void vscode.commands.executeCommand('pygit.bisect');
  if (pick.action === 'console') return void vscode.commands.executeCommand('pygit.openConsole');
  if (pick.action === 'branchMenu' && pick.branch) {
    await openBranchActionsMenu(git, pick.branch, status.branch, refreshAll);
  }
}

async function openBranchActionsMenu(
  git: GitService,
  branch: BranchInfo,
  currentBranch: string,
  refreshAll: () => Promise<void>
): Promise<void> {
  const isRemote = branch.type === 'remote';
  const actions: Array<vscode.QuickPickItem & { id: string }> = [];

  if (!branch.isCurrent) {
    actions.push({ label: '$(arrow-right) Checkout', id: 'checkout' });
    actions.push({
      label: '$(git-compare) Checkout & Rebase onto Current',
      description: `checkout ${branch.name} & rebase onto ${currentBranch}`,
      id: 'checkoutRebase',
    });
    actions.push({ label: '$(diff) Compare with Current', description: `${currentBranch} ↔ ${branch.name}`, id: 'compare' });
    actions.push({ label: '$(git-merge) Merge into Current', description: `into ${currentBranch}`, id: 'merge' });
    actions.push({ label: '$(git-compare) Rebase Current onto This', description: `rebase ${currentBranch}`, id: 'rebase' });
  }
  actions.push({ label: '$(add) New Branch from Here…', id: 'newFrom' });
  if (branch.isCurrent) actions.push({ label: '$(cloud-upload) Push (Review Dialog)…', id: 'push' });
  if (!isRemote && !branch.isCurrent) {
    actions.push({ label: '$(edit) Rename…', id: 'rename' });
    actions.push({ label: '$(trash) Delete…', id: 'delete' });
  }
  if (isRemote && branch.name.includes('/')) {
    actions.push({ label: '$(trash) Delete Remote Branch…', id: 'deleteRemote' });
  }

  const pick = await vscode.window.showQuickPick(actions, {
    title: `Branch: ${branch.name}`,
    placeHolder: 'Choose action…',
  });
  if (!pick) return;

  switch (pick.id) {
    case 'checkout':
    case 'checkoutRebase': {
      try {
        await git.checkout(branch.name, isRemote);
      } catch (err) {
        const smart = await vscode.window.showWarningMessage(
          `Checkout blocked by local changes: ${(err as Error).message}`,
          'Stash & Checkout',
          'Cancel'
        );
        if (smart !== 'Stash & Checkout') return;
        await git.stashSave(`PyGit smart checkout before ${branch.name}`, true);
        await git.checkout(branch.name, isRemote);
      }
      if (pick.id === 'checkoutRebase') {
        const out = await git.rebaseOnto(currentBranch);
        if (out.startsWith('CONFLICTS:')) {
          vscode.window.showWarningMessage('PyGit: Rebase has conflicts. Open 3-Pane Merge in Commit panel.');
        } else {
          vscode.window.showInformationMessage(`PyGit: Checked out and rebased onto ${currentBranch}.`);
        }
      }
      await refreshAll();
      break;
    }
    case 'compare':
      await CompareBranchesPanel.open(git, currentBranch, branch.name);
      break;
    case 'merge':
      await MergeDialogPanel.open(git, refreshAll, branch.name);
      break;
    case 'rebase':
      await RebaseDialogPanel.open(git, refreshAll, branch.name);
      break;
    case 'newFrom': {
      const name = await vscode.window.showInputBox({ prompt: `New branch from ${branch.name}`, placeHolder: 'feature/my-branch' });
      if (!name?.trim()) return;
      await git.createBranch(name.trim(), branch.name, true);
      await refreshAll();
      break;
    }
    case 'push':
      await PushDialogPanel.open(git, refreshAll);
      break;
    case 'rename': {
      const newName = await vscode.window.showInputBox({ prompt: `Rename branch ${branch.name}`, value: branch.name });
      if (!newName?.trim() || newName.trim() === branch.name) return;
      await git.renameBranch(branch.name, newName.trim());
      await refreshAll();
      break;
    }
    case 'delete': {
      const choice = await vscode.window.showWarningMessage(
        `Delete local branch "${branch.name}"?`,
        { modal: true },
        'Delete',
        'Force Delete',
        'Delete Local + Remote'
      );
      if (!choice) return;
      await git.deleteBranch(branch.name, choice !== 'Delete');
      if (choice === 'Delete Local + Remote' && branch.upstream?.includes('/')) {
        const remote = branch.upstream.slice(0, branch.upstream.indexOf('/'));
        const remoteBr = branch.upstream.slice(branch.upstream.indexOf('/') + 1);
        await git.deleteRemoteBranch(remote, remoteBr);
      }
      await refreshAll();
      break;
    }
    case 'deleteRemote': {
      const remote = branch.name.slice(0, branch.name.indexOf('/'));
      const remoteBr = branch.name.slice(branch.name.indexOf('/') + 1);
      const confirm = await vscode.window.showWarningMessage(
        `Delete remote branch "${branch.name}"?`,
        { modal: true },
        'Delete Remote Branch'
      );
      if (confirm !== 'Delete Remote Branch') return;
      await git.deleteRemoteBranch(remote, remoteBr);
      await refreshAll();
      break;
    }
  }
}

async function createBranchInteractive(
  git: GitService,
  branches: BranchInfo[],
  currentBranch: string,
  refreshAll: () => Promise<void>
): Promise<void> {
  const prefixes = new Set<string>();
  for (const b of branches) {
    if (b.type === 'local' && b.name.includes('/')) {
      prefixes.add(b.name.slice(0, b.name.indexOf('/') + 1));
    }
  }
  const hint = prefixes.size > 0
    ? `Existing prefixes: ${Array.from(prefixes).join(', ')}`
    : 'e.g. feature/login, fix/crash-on-start';

  const name = await vscode.window.showInputBox({
    prompt: `New branch from ${currentBranch}`,
    placeHolder: hint,
  });
  if (!name?.trim()) return;
  await git.createBranch(name.trim(), 'HEAD', true);
  await refreshAll();
}

async function manageWorktreesInteractive(
  git: GitService,
  refreshAll: () => Promise<void>
): Promise<void> {
  const wts = await git.getWorktrees();
  const pick = await vscode.window.showQuickPick(
    [
      { label: '$(add) Add New Worktree…', id: '__ADD__', wtPath: '' },
      ...wts.map((w) => ({
        label: `${w.isMain ? '$(home) ' : '$(folder) '}${path.basename(w.path)}`,
        description: `${w.branch} (${w.head})${w.isMain ? ' · Main' : ''}`,
        detail: w.path,
        id: w.isMain ? '__MAIN__' : '__WT__',
        wtPath: w.path,
      })),
    ],
    { title: 'Git Worktrees', placeHolder: 'Select a worktree or create a new one' }
  );
  if (!pick) return;

  if (pick.id === '__ADD__') {
    const dir = await vscode.window.showInputBox({
      prompt: 'Directory path for new worktree',
      value: path.join(path.dirname(git.repoRoot), `${path.basename(git.repoRoot)}-wt`),
    });
    if (!dir?.trim()) return;
    const branch = await vscode.window.showInputBox({
      prompt: 'Branch name for worktree (new branch will be created if needed)',
      placeHolder: 'feature/parallel-task',
    });
    if (!branch?.trim()) return;
    const branches = await git.getBranches();
    const exists = branches.some((b) => b.type === 'local' && b.name === branch.trim());
    await git.addWorktree(dir.trim(), branch.trim(), !exists);
    const open = await vscode.window.showInformationMessage(
      `PyGit: Created worktree at ${dir.trim()}.`,
      'Open in New Window'
    );
    if (open === 'Open in New Window') {
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir.trim()), true);
    }
    await refreshAll();
    return;
  }

  if (pick.wtPath) {
    const action = await vscode.window.showQuickPick(
      [
        { label: '$(window) Open in New Window', id: 'open' },
        ...(pick.id !== '__MAIN__' ? [{ label: '$(trash) Remove Worktree', id: 'remove' }] : []),
      ],
      { title: pick.wtPath }
    );
    if (!action) return;
    if (action.id === 'open') {
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(pick.wtPath), true);
    } else if (action.id === 'remove') {
      await git.removeWorktree(pick.wtPath, false);
      vscode.window.showInformationMessage(`PyGit: Removed worktree ${pick.wtPath}.`);
      await refreshAll();
    }
  }
}

async function manageRemotesInteractive(
  git: GitService,
  refreshAll: () => Promise<void>
): Promise<void> {
  const remotes = await git.getRemotes();
  const pick = await vscode.window.showQuickPick(
    [
      { label: '$(add) Add Remote…', id: '__ADD__', remoteName: '', url: '' },
      ...remotes.map((r) => ({
        label: `$(remote) ${r.name}`,
        description: r.fetchUrl,
        id: '__REMOTE__',
        remoteName: r.name,
        url: r.fetchUrl,
      })),
    ],
    { title: 'Git Remotes' }
  );
  if (!pick) return;

  if (pick.id === '__ADD__') {
    const name = await vscode.window.showInputBox({ prompt: 'Remote name', placeHolder: 'upstream' });
    if (!name?.trim()) return;
    const url = await vscode.window.showInputBox({ prompt: 'Remote URL', placeHolder: 'https://github.com/org/repo.git' });
    if (!url?.trim()) return;
    await git.addRemote(name.trim(), url.trim());
    vscode.window.showInformationMessage(`PyGit: Added remote ${name.trim()}.`);
    await refreshAll();
    return;
  }

  const action = await vscode.window.showQuickPick(
    [
      { label: '$(edit) Edit URL…', id: 'url' },
      { label: '$(tag) Rename…', id: 'rename' },
      { label: '$(trash) Remove Remote', id: 'remove' },
    ],
    { title: `Remote: ${pick.remoteName}` }
  );
  if (!action) return;
  if (action.id === 'url') {
    const newUrl = await vscode.window.showInputBox({ prompt: `New URL for ${pick.remoteName}`, value: pick.url });
    if (!newUrl?.trim()) return;
    await git.setRemoteUrl(pick.remoteName, newUrl.trim());
  } else if (action.id === 'rename') {
    const newName = await vscode.window.showInputBox({ prompt: `Rename ${pick.remoteName}`, value: pick.remoteName });
    if (!newName?.trim()) return;
    await git.renameRemote(pick.remoteName, newName.trim());
  } else if (action.id === 'remove') {
    const confirm = await vscode.window.showWarningMessage(
      `Remove remote "${pick.remoteName}"?`,
      { modal: true },
      'Remove'
    );
    if (confirm !== 'Remove') return;
    await git.removeRemote(pick.remoteName);
  }
  await refreshAll();
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  await discoverWorkspaceRepos();

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(
      REVISION_SCHEME,
      new RevisionContentProvider()
    )
  );

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.command = 'pygit.branchesPopup';
  context.subscriptions.push(statusBarItem);

  let commitProvider: CommitViewProvider;
  let logProvider: LogViewProvider;
  let lineStatusProvider: LineStatusProvider;

  const refreshAll = async (): Promise<void> => {
    await Promise.all([
      updateStatusBar(),
      commitProvider.refresh(),
      logProvider.refresh(),
      lineStatusProvider.refreshAllVisible(),
    ]);
  };

  const selectRepo = async (root: string): Promise<void> => {
    if (repoServices.some((g) => g.repoRoot === root)) {
      activeRepoRoot = root;
      await refreshAll();
    }
  };

  const outputChannel = vscode.window.createOutputChannel('PyGit Flow — Console');
  const unsubLog = onGitCommandRecorded((entry) => {
    const statusLabel = entry.code === 0 ? 'OK' : `ERR(${entry.code})`;
    outputChannel.appendLine(`[${entry.timestamp.slice(11, 19)}] [${statusLabel} ${entry.durationMs}ms] git ${entry.args.join(' ')}`);
    if (entry.code !== 0 && entry.stderr.trim()) {
      outputChannel.appendLine(`  stderr: ${entry.stderr.trim()}`);
    }
  });
  context.subscriptions.push(outputChannel, { dispose: unsubLog });

  const scheduleRefresh = (): void => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      void refreshAll();
    }, 350);
  };

  commitProvider = new CommitViewProvider(
    context,
    getActiveGit,
    getRepoSummaries,
    selectRepo,
    refreshAll
  );
  logProvider = new LogViewProvider(
    context,
    getActiveGit,
    getRepoSummaries,
    selectRepo,
    refreshAll,
    async (base, target) => {
      const git = getActiveGit();
      if (git) await CompareBranchesPanel.open(git, base, target);
    }
  );
  const annotateProvider = new AnnotateProvider(() => {
    const ed = vscode.window.activeTextEditor;
    return ed ? getGitForFile(ed.document.uri.fsPath) : getActiveGit();
  });
  lineStatusProvider = new LineStatusProvider(getGitForFile, refreshAll);

  context.subscriptions.push(
    annotateProvider,
    lineStatusProvider,
    vscode.window.registerWebviewViewProvider(CommitViewProvider.viewType, commitProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewViewProvider(LogViewProvider.viewType, logProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  const requireGit = (): GitService | null => {
    const git = getActiveGit();
    if (!git) vscode.window.showWarningMessage('PyGit: No Git repository detected in the workspace.');
    return git;
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('pygit.openCommit', () => vscode.commands.executeCommand('pygit.commitView.focus')),
    vscode.commands.registerCommand('pygit.openLog', () => vscode.commands.executeCommand('pygit.logView.focus')),
    vscode.commands.registerCommand('pygit.refresh', async () => {
      await discoverWorkspaceRepos();
      await refreshAll();
    }),
    vscode.commands.registerCommand('pygit.switchRepo', async () => {
      await discoverWorkspaceRepos();
      const summaries = await getRepoSummaries();
      if (summaries.length === 0) {
        vscode.window.showInformationMessage('PyGit: No Git repositories found.');
        return;
      }
      const pick = await vscode.window.showQuickPick(
        summaries.map((s) => ({
          label: `$(repo) ${s.name}`,
          description: `${s.branch}${s.changeCount ? ` · ${s.changeCount} change(s)` : ''}`,
          detail: s.root,
          root: s.root,
        })),
        { title: 'Switch Active Git Repository' }
      );
      if (pick) await selectRepo(pick.root);
    }),
    vscode.commands.registerCommand('pygit.branchesPopup', async () => {
      const git = requireGit();
      if (git) await openBranchesPopup(git, refreshAll);
    }),
    vscode.commands.registerCommand('pygit.createBranch', async () => {
      const git = requireGit();
      if (!git) return;
      const [status, branches] = await Promise.all([git.getStatus(), git.getBranches()]);
      await createBranchInteractive(git, branches, status.branch, refreshAll);
    }),
    vscode.commands.registerCommand('pygit.updateProject', async () => {
      const git = requireGit();
      if (!git) return;
      const cfg = vscode.workspace.getConfiguration('pygit');
      let strategy = cfg.get<'ask' | 'rebase' | 'merge'>('defaultUpdateStrategy', 'ask');
      const autoStash = cfg.get<boolean>('autoStashOnUpdate', true);
      if (strategy === 'ask') {
        const pick = await vscode.window.showQuickPick(
          [
            { label: '$(git-compare) Rebase current branch onto incoming', description: 'Clean linear history (recommended)', value: 'rebase' as const },
            { label: '$(git-merge) Merge incoming changes into current branch', description: 'Creates a merge commit if diverged', value: 'merge' as const },
          ],
          { title: 'Update Project', placeHolder: autoStash ? 'Auto-stash dirty files enabled' : 'Select update strategy' }
        );
        if (!pick) return;
        strategy = pick.value;
      }
      try {
        const out = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: `PyGit: Updating project (${strategy})…` },
          () => git.updateProject(strategy as 'rebase' | 'merge', autoStash)
        );
        vscode.window.showInformationMessage(`PyGit: ${out}`);
        await refreshAll();
      } catch (err) {
        vscode.window.showErrorMessage(`PyGit Update failed: ${(err as Error).message}`);
        await refreshAll();
      }
    }),
    vscode.commands.registerCommand('pygit.fetch', async () => {
      const git = requireGit();
      if (!git) return;
      const out = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'PyGit: Fetching all remotes…' },
        () => git.fetch()
      );
      vscode.window.showInformationMessage(`PyGit: ${out}`);
      await refreshAll();
    }),
    vscode.commands.registerCommand('pygit.push', async () => {
      const git = requireGit();
      if (git) await PushDialogPanel.open(git, refreshAll);
    }),
    vscode.commands.registerCommand('pygit.pull', async () => {
      const git = requireGit();
      if (git) await PullDialogPanel.open(git, refreshAll);
    }),
    vscode.commands.registerCommand('pygit.merge', async () => {
      const git = requireGit();
      if (git) await MergeDialogPanel.open(git, refreshAll);
    }),
    vscode.commands.registerCommand('pygit.rebase', async () => {
      const git = requireGit();
      if (git) await RebaseDialogPanel.open(git, refreshAll);
    }),
    vscode.commands.registerCommand('pygit.continueOperation', async () => {
      const git = requireGit();
      if (!git) return;
      const st = await git.getStatus();
      if (!st.operation) {
        vscode.window.showInformationMessage('PyGit: No active merge, rebase, cherry-pick, or revert.');
        return;
      }
      await git.continueOperation(st.operation);
      vscode.window.showInformationMessage(`PyGit: Continued ${st.operation}.`);
      await refreshAll();
    }),
    vscode.commands.registerCommand('pygit.skipRebase', async () => {
      const git = requireGit();
      if (!git) return;
      const out = await git.skipRebaseCommit();
      if (out.startsWith('CONFLICTS:')) {
        await MergeEditorPanel.openConflictsOverview(git, refreshAll);
      } else {
        vscode.window.showInformationMessage(`PyGit: ${out}`);
      }
      await refreshAll();
    }),
    vscode.commands.registerCommand('pygit.abortOperation', async () => {
      const git = requireGit();
      if (!git) return;
      const st = await git.getStatus();
      if (!st.operation) {
        vscode.window.showInformationMessage('PyGit: No active operation to abort.');
        return;
      }
      const confirm = await vscode.window.showWarningMessage(
        `Abort ongoing ${st.operation}?`,
        { modal: true },
        'Abort'
      );
      if (confirm !== 'Abort') return;
      await git.abortOperation(st.operation);
      vscode.window.showInformationMessage(`PyGit: Aborted ${st.operation}.`);
      await refreshAll();
    }),
    vscode.commands.registerCommand('pygit.initRepo', async () => {
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const target = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        defaultUri: folder ? vscode.Uri.file(folder) : undefined,
        openLabel: 'Initialize Git Repository Here',
      });
      if (!target || target.length === 0) return;
      const branch = await vscode.window.showInputBox({
        prompt: 'Default branch name',
        value: 'main',
      });
      await GitService.initRepo(target[0].fsPath, branch?.trim() || 'main');
      vscode.window.showInformationMessage(`PyGit: Initialized Git repo in ${path.basename(target[0].fsPath)}.`);
      await discoverWorkspaceRepos();
      await refreshAll();
    }),
    vscode.commands.registerCommand('pygit.cloneRepo', async () => {
      const url = await vscode.window.showInputBox({
        prompt: 'Git repository URL to clone',
        placeHolder: 'https://github.com/org/repo.git',
      });
      if (!url?.trim()) return;
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Select Parent Folder',
      });
      if (!picked || picked.length === 0) return;
      const repoName = path.basename(url.trim().replace(/\.git$/, '')) || 'repo';
      const targetDir = path.join(picked[0].fsPath, repoName);
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `PyGit: Cloning ${repoName}…` },
        () => GitService.cloneRepo(url.trim(), targetDir)
      );
      const open = await vscode.window.showInformationMessage(
        `PyGit: Cloned ${repoName}.`,
        'Open Repository'
      );
      if (open === 'Open Repository') {
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(targetDir), false);
      }
    }),
    vscode.commands.registerCommand('pygit.fixupCommit', async () => {
      const git = requireGit();
      if (!git) return;
      const st = await git.getStatus();
      const files = st.changes.filter((c) => c.status !== 'untracked').map((c) => c.path);
      if (files.length === 0) {
        vscode.window.showInformationMessage('PyGit: No modified tracked files to fixup.');
        return;
      }
      const commits = await git.getLog({ branch: 'HEAD', maxCount: 25 });
      const pick = await vscode.window.showQuickPick(
        commits.map((c) => ({
          label: `${c.shortHash} ${c.subject}`,
          description: `${c.authorName} · ${c.relativeDate}`,
          hash: c.hash,
        })),
        { title: 'Fixup Commit', placeHolder: `Choose commit to fixup (${files.length} file(s))…` }
      );
      if (!pick) return;
      await git.createFixupCommit(pick.hash, files);
      vscode.window.showInformationMessage(`PyGit: Created fixup commit for ${pick.hash.slice(0, 7)}.`);
      await refreshAll();
    }),
    vscode.commands.registerCommand('pygit.openConsole', () => GitConsolePanel.open()),
    vscode.commands.registerCommand('pygit.openInsights', async () => {
      const git = requireGit();
      if (!git) return;
      await InsightsPanel.open(
        git,
        async (relPath) => {
          await logProvider.showFileHistory(relPath);
        },
        refreshAll
      );
    }),
    vscode.commands.registerCommand('pygit.manageSubmodules', async () => {
      const git = requireGit();
      if (!git) return;
      const subs = await git.getSubmodules();
      const pick = await vscode.window.showQuickPick(
        [
          { label: '$(cloud-download) Update All Submodules (--init --recursive)', id: 'update' },
          { label: '$(sync) Sync Submodule URLs (--recursive)', id: 'sync' },
          ...subs.map((s) => ({
            label: `$(file-submodule) ${s.path}`,
            description: `${s.status} · ${s.head}`,
            detail: s.description,
            id: 'info',
          })),
        ],
        { title: `Git Submodules (${subs.length})` }
      );
      if (!pick) return;
      if (pick.id === 'update') {
        vscode.window.showInformationMessage(`PyGit: ${await git.updateSubmodules(true, true)}`);
        await refreshAll();
      } else if (pick.id === 'sync') {
        vscode.window.showInformationMessage(`PyGit: ${await git.syncSubmodules()}`);
        await refreshAll();
      }
    }),
    vscode.commands.registerCommand('pygit.bisect', async () => {
      const git = requireGit();
      if (!git) return;
      const st = await git.getStatus();
      const items = st.operation === 'bisect'
        ? [
            { label: '$(check) Mark Current as Good', id: 'good' },
            { label: '$(bug) Mark Current as Bad', id: 'bad' },
            { label: '$(debug-step-over) Skip Current', id: 'skip' },
            { label: '$(circle-slash) Reset (End Bisect)', id: 'reset' },
          ]
        : [{ label: '$(play) Start Bisect (current HEAD = bad)', id: 'start' }];
      const pick = await vscode.window.showQuickPick(items, { title: 'Git Bisect' });
      if (!pick) return;
      let out = '';
      if (pick.id === 'start') {
        const goodRef = await vscode.window.showInputBox({
          prompt: 'Known good commit / tag / branch (optional)',
          placeHolder: 'e.g. v1.0.0 or abc1234',
        });
        out = await git.bisectStart('HEAD', goodRef);
      } else if (pick.id === 'good') out = await git.bisectGood();
      else if (pick.id === 'bad') out = await git.bisectBad();
      else if (pick.id === 'skip') out = await git.bisectSkip();
      else if (pick.id === 'reset') out = await git.bisectReset();
      if (out) vscode.window.showInformationMessage(`PyGit Bisect: ${out}`);
      await refreshAll();
    }),
    vscode.commands.registerCommand('pygit.createChangelist', () => commitProvider.createChangelistInteractive()),
    vscode.commands.registerCommand('pygit.stashChanges', async () => {
      const git = requireGit();
      if (!git) return;
      const msg = await vscode.window.showInputBox({ prompt: 'Stash message (optional)', placeHolder: 'Work in progress' });
      if (msg === undefined) return;
      vscode.window.showInformationMessage(`PyGit: ${await git.stashSave(msg, true)}`);
      await refreshAll();
    }),
    vscode.commands.registerCommand('pygit.shelveChanges', () => commitProvider.shelveInteractive()),
    vscode.commands.registerCommand('pygit.resolveConflicts', async () => {
      const git = requireGit();
      if (git) await MergeEditorPanel.openConflictsOverview(git, refreshAll);
    }),
    vscode.commands.registerCommand('pygit.interactiveRebase', async () => {
      const git = requireGit();
      if (!git) return;
      const commits = await git.getLog({ branch: 'HEAD', maxCount: 40 });
      if (commits.length < 2) {
        vscode.window.showInformationMessage('PyGit: Need at least 2 commits to interactively rebase.');
        return;
      }
      const pick = await vscode.window.showQuickPick(
        commits.slice(0, -1).map((c) => ({
          label: `${c.shortHash} ${c.subject}`,
          description: `${c.authorName} · ${c.relativeDate}`,
          hash: c.hash,
        })),
        { title: 'Interactive Rebase', placeHolder: 'Select oldest commit to include in rebase…' }
      );
      if (pick) await InteractiveRebasePanel.open(git, pick.hash, refreshAll);
    }),
    vscode.commands.registerCommand('pygit.openReflog', async () => {
      const git = requireGit();
      if (git) await ReflogPanel.open(git, refreshAll);
    }),
    vscode.commands.registerCommand('pygit.createPatch', () => commitProvider.createPatchInteractive()),
    vscode.commands.registerCommand('pygit.applyPatch', () => commitProvider.applyPatchInteractive()),
    vscode.commands.registerCommand('pygit.manageWorktrees', async () => {
      const git = requireGit();
      if (git) await manageWorktreesInteractive(git, refreshAll);
    }),
    vscode.commands.registerCommand('pygit.manageRemotes', async () => {
      const git = requireGit();
      if (git) await manageRemotesInteractive(git, refreshAll);
    }),
    vscode.commands.registerCommand('pygit.toggleAnnotate', () => annotateProvider.toggle()),
    vscode.commands.registerCommand('pygit.compareBranches', async () => {
      const git = requireGit();
      if (!git) return;
      const [status, branches] = await Promise.all([git.getStatus(), git.getBranches()]);
      const candidates = branches.filter((b) => b.name !== status.branch);
      if (candidates.length === 0) return;
      const pick = await vscode.window.showQuickPick(
        candidates.map((b) => ({ label: b.name, description: b.type, detail: b.lastCommitSubject })),
        { placeHolder: `Compare branch with current (${status.branch})` }
      );
      if (pick) await CompareBranchesPanel.open(git, status.branch, pick.label);
    }),
    vscode.commands.registerCommand('pygit.compareFileWithBranch', async () => {
      const ed = vscode.window.activeTextEditor;
      if (!ed || ed.document.uri.scheme !== 'file') return;
      const git = getGitForFile(ed.document.uri.fsPath);
      if (!git) return;
      const rel = path.relative(git.repoRoot, ed.document.uri.fsPath);
      if (rel.startsWith('..')) return;
      const branches = await git.getBranches();
      const pick = await vscode.window.showQuickPick(
        branches.map((b) => ({ label: b.name, description: b.type })),
        { title: `Compare ${path.basename(rel)} with…` }
      );
      if (!pick) return;
      const leftUri = RevisionContentProvider.buildUri(git.repoRoot, pick.label, rel);
      await vscode.commands.executeCommand(
        'vscode.diff',
        leftUri,
        ed.document.uri,
        `${path.basename(rel)} (${pick.label} ↔ Working Tree)`
      );
    }),
    vscode.commands.registerCommand('pygit.fileHistory', async () => {
      const ed = vscode.window.activeTextEditor;
      if (!ed || ed.document.uri.scheme !== 'file') return;
      const git = getGitForFile(ed.document.uri.fsPath);
      if (!git) return;
      const rel = path.relative(git.repoRoot, ed.document.uri.fsPath);
      if (rel.startsWith('..')) return;
      activeRepoRoot = git.repoRoot;
      await logProvider.showFileHistory(rel);
    }),
    vscode.commands.registerCommand('pygit.selectionHistory', async () => {
      const ed = vscode.window.activeTextEditor;
      if (!ed || ed.document.uri.scheme !== 'file') return;
      const git = getGitForFile(ed.document.uri.fsPath);
      if (!git) return;
      const rel = path.relative(git.repoRoot, ed.document.uri.fsPath);
      if (rel.startsWith('..')) return;
      const start = ed.selection.start.line + 1;
      const end = Math.max(start, ed.selection.end.line + 1);
      const out = await git.getSelectionHistory(rel, start, end);
      const doc = await vscode.workspace.openTextDocument({
        language: 'diff',
        content: `# Selection History: ${rel} (lines ${start}-${end})\n\n${out}`,
      });
      await vscode.window.showTextDocument(doc, { preview: true });
    }),
    vscode.commands.registerCommand('pygit.rollbackFile', async () => {
      const ed = vscode.window.activeTextEditor;
      if (!ed || ed.document.uri.scheme !== 'file') return;
      const git = getGitForFile(ed.document.uri.fsPath);
      if (!git) return;
      const rel = path.relative(git.repoRoot, ed.document.uri.fsPath);
      if (rel.startsWith('..')) return;
      const confirm = await vscode.window.showWarningMessage(
        `Rollback "${rel}"? Local modifications will be discarded.`,
        { modal: true },
        'Rollback'
      );
      if (confirm !== 'Rollback') return;
      await git.rollbackFiles([rel]);
      await refreshAll();
    }),
    vscode.commands.registerCommand('pygit.nextChange', () => lineStatusProvider.navigateChange('next')),
    vscode.commands.registerCommand('pygit.prevChange', () => lineStatusProvider.navigateChange('prev')),
    vscode.commands.registerCommand('pygit.stageHunk', () => lineStatusProvider.actOnCurrentHunk('stage')),
    vscode.commands.registerCommand('pygit.rollbackHunk', () => lineStatusProvider.actOnCurrentHunk('rollback'))
  );

  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  watcher.onDidCreate(() => scheduleRefresh());
  watcher.onDidChange(() => scheduleRefresh());
  watcher.onDidDelete(() => scheduleRefresh());
  context.subscriptions.push(
    watcher,
    vscode.workspace.onDidChangeWorkspaceFolders(async () => {
      await discoverWorkspaceRepos();
      await refreshAll();
    })
  );

  await updateStatusBar();
  void lineStatusProvider.refreshAllVisible();
}

export function deactivate(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
}
