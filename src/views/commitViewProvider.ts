import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { isProtectedBranch } from '../core/branchGuard';
import {
  addChangelist,
  createInitialChangelistState,
  deleteChangelist,
  moveFilesToChangelist,
  reconcileChangelists,
  renameChangelist,
  setActiveChangelist,
} from '../core/changelistStore';
import { draftCommitMessage } from '../core/commitAssistant';
import {
  ChangelistState,
  FileChange,
  RepoStatus,
  RepoSummary,
  ShelfEntry,
  StashEntry,
} from '../core/types';
import { GitService } from '../git/gitService';
import { RevisionContentProvider } from '../git/revisionContentProvider';
import { HunkPanel } from './hunkPanel';
import { MergeEditorPanel } from './mergeEditorPanel';
import { PushDialogPanel } from './pushDialogPanel';
import { PRO_UI_CSS, SVG_ICONS, TOOLTIP_BOOTSTRAP_JS } from './uiKit';
import { getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

export interface CommitViewSnapshot {
  hasRepo: boolean;
  repoName: string;
  repoRoot: string;
  repos: RepoSummary[];
  status: RepoStatus | null;
  changelists: ChangelistState;
  unversioned: FileChange[];
  stashes: StashEntry[];
  shelves: ShelfEntry[];
  messageHistory: string[];
  commitTemplate: string;
  isProtectedBranch: boolean;
}

export class CommitViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'pygit.commitView';

  private _view?: vscode.WebviewView;
  private _lastStatus: RepoStatus | null = null;
  private _messageHistory: string[] = [];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly getGit: () => GitService | null,
    private readonly getRepoSummaries: () => Promise<RepoSummary[]>,
    private readonly onSelectRepo: (repoRoot: string) => Promise<void>,
    private readonly onDidMutate: () => Promise<void>
  ) {
    this._messageHistory = this.context.workspaceState.get<string[]>('pygit.commitHistory', []);
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this._view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.context.extensionUri],
    };

    webviewView.webview.html = this.getHtml(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(async (msg) => {
      try {
        await this.handleMessage(msg);
      } catch (err) {
        vscode.window.showErrorMessage(`PyGit: ${(err as Error).message}`);
      }
    });

    void this.refresh();
  }

  public getSelectedRepoStateKey(git: GitService, suffix: string): string {
    return `pygit.${suffix}:${git.repoRoot}`;
  }

  public getChangelistState(git: GitService): ChangelistState {
    return (
      this.context.workspaceState.get<ChangelistState>(
        this.getSelectedRepoStateKey(git, 'changelists')
      ) ?? createInitialChangelistState()
    );
  }

  private async saveChangelistState(git: GitService, state: ChangelistState): Promise<void> {
    await this.context.workspaceState.update(
      this.getSelectedRepoStateKey(git, 'changelists'),
      state
    );
  }

  public getShelves(git: GitService): ShelfEntry[] {
    const filePath = this.getShelfFilePath(git);
    if (!fs.existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private getShelfFilePath(git: GitService): string {
    const safeHash = Buffer.from(git.repoRoot).toString('base64url').slice(0, 32);
    return path.join(this.context.globalStorageUri.fsPath, `shelves-${safeHash}.json`);
  }

  private saveShelves(git: GitService, shelves: ShelfEntry[]): void {
    fs.mkdirSync(this.context.globalStorageUri.fsPath, { recursive: true });
    fs.writeFileSync(this.getShelfFilePath(git), JSON.stringify(shelves, null, 2), 'utf8');
  }

  private async pushMessageHistory(message: string): Promise<void> {
    const trimmed = message.trim();
    if (!trimmed) return;
    this._messageHistory = [
      trimmed,
      ...this._messageHistory.filter((m) => m !== trimmed),
    ].slice(0, 25);
    await this.context.workspaceState.update('pygit.commitHistory', this._messageHistory);
  }

  public async refresh(): Promise<void> {
    const git = this.getGit();
    const repos = await this.getRepoSummaries();
    const cfg = vscode.workspace.getConfiguration('pygit');
    const commitTemplate = cfg.get<string>('commitTemplate', '');

    if (!git) {
      this._lastStatus = null;
      this.updateBadge(0);
      this.postSnapshot({
        hasRepo: false,
        repoName: '',
        repoRoot: '',
        repos,
        status: null,
        changelists: createInitialChangelistState(),
        unversioned: [],
        stashes: [],
        shelves: [],
        messageHistory: this._messageHistory,
        commitTemplate,
        isProtectedBranch: false,
      });
      return;
    }

    const [status, stashes] = await Promise.all([git.getStatus(), git.getStashes()]);
    this._lastStatus = status;

    const rawState = this.getChangelistState(git);
    const reconciled = reconcileChangelists(rawState, status.changes);
    await this.saveChangelistState(git, reconciled.state);

    const showBadge = cfg.get<boolean>('showCommitBadge', true);
    this.updateBadge(showBadge ? status.changes.length : 0);

    const protectedPatterns = cfg.get<string[]>('protectedBranches', [
      'main',
      'master',
      'production',
      'release/*',
    ]);

    this.postSnapshot({
      hasRepo: true,
      repoName: path.basename(git.repoRoot),
      repoRoot: git.repoRoot,
      repos,
      status,
      changelists: reconciled.state,
      unversioned: reconciled.unversioned,
      stashes,
      shelves: this.getShelves(git),
      messageHistory: this._messageHistory,
      commitTemplate,
      isProtectedBranch: isProtectedBranch(status.branch, protectedPatterns),
    });
  }

  private updateBadge(count: number): void {
    if (!this._view) return;
    this._view.badge = count > 0
      ? { value: count, tooltip: `${count} modified file(s)` }
      : undefined;
  }

  private postSnapshot(snapshot: CommitViewSnapshot): void {
    void this._view?.webview.postMessage({ type: 'state', payload: snapshot });
  }

  public async createChangelistInteractive(): Promise<void> {
    const git = this.getGit();
    if (!git) return;
    const name = await vscode.window.showInputBox({
      prompt: 'New changelist name',
      placeHolder: 'e.g. Refactor auth, Feature WIP, Bug #142',
    });
    if (!name?.trim()) return;
    const next = addChangelist(this.getChangelistState(git), name);
    await this.saveChangelistState(git, next);
    await this.refresh();
  }

  public async shelveInteractive(files?: string[]): Promise<void> {
    const git = this.getGit();
    if (!git) return;
    const status = await git.getStatus();
    const targets = files && files.length > 0 ? files : status.changes.map((c) => c.path);
    if (targets.length === 0) {
      vscode.window.showInformationMessage('PyGit: No local changes to shelve.');
      return;
    }
    const name = await vscode.window.showInputBox({
      prompt: `Shelve ${targets.length} file(s)`,
      placeHolder: `WIP on ${status.branch}`,
      value: `WIP on ${status.branch}`,
    });
    if (name === undefined) return;
    const entry = await git.createShelf(name, targets);
    const shelves = [entry, ...this.getShelves(git)];
    this.saveShelves(git, shelves);
    vscode.window.showInformationMessage(`PyGit: Shelved "${entry.name}" (${targets.length} file(s)).`);
    await this.onDidMutate();
  }

  public async createPatchInteractive(files?: string[], commitHash?: string): Promise<void> {
    const git = this.getGit();
    if (!git) return;
    const patch = await git.createPatch(files ?? [], commitHash);
    if (!patch.trim()) {
      vscode.window.showInformationMessage('PyGit: No changes to export as a patch.');
      return;
    }
    const defaultName = commitHash ? `${commitHash.slice(0, 7)}.patch` : 'changes.patch';
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(git.repoRoot, defaultName)),
      filters: { 'Patch Files': ['patch', 'diff'] },
      title: 'Save Git Patch',
    });
    if (!saveUri) return;
    fs.writeFileSync(saveUri.fsPath, patch, 'utf8');
    vscode.window.showInformationMessage(`PyGit: Saved patch to ${path.basename(saveUri.fsPath)}.`);
  }

  public async applyPatchInteractive(): Promise<void> {
    const git = this.getGit();
    if (!git) return;
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { 'Patch Files': ['patch', 'diff'] },
      title: 'Apply Git Patch File',
    });
    if (!picked || picked.length === 0) return;
    await git.applyPatchFile(picked[0].fsPath, true);
    vscode.window.showInformationMessage(`PyGit: Applied patch ${path.basename(picked[0].fsPath)}.`);
    await this.onDidMutate();
  }

  private async handleMessage(msg: Record<string, unknown>): Promise<void> {
    if (msg.type === 'switchRepo') {
      await this.onSelectRepo(String(msg.root ?? ''));
      return;
    }
    if (msg.type === 'initRepo') {
      await vscode.commands.executeCommand('pygit.initRepo');
      return;
    }
    if (msg.type === 'cloneRepo') {
      await vscode.commands.executeCommand('pygit.cloneRepo');
      return;
    }
    if (msg.type === 'openConsole') {
      await vscode.commands.executeCommand('pygit.openConsole');
      return;
    }
    if (msg.type === 'openInsights') {
      await vscode.commands.executeCommand('pygit.openInsights');
      return;
    }

    const git = this.getGit();
    if (!git) return;

    switch (msg.type) {
      case 'ready':
      case 'refresh':
        await this.refresh();
        break;

      case 'draftMessage': {
        const files = Array.isArray(msg.files) ? msg.files.map(String) : [];
        const status = await git.getStatus();
        const byPath = new Map(status.changes.map((c) => [c.path, c]));
        const targetPaths = files.length > 0 ? files : status.changes.map((c) => c.path);
        const fileInfos = targetPaths.map((p) => ({
          path: p,
          status: byPath.get(p)?.status ?? 'modified',
        }));
        const tracked = fileInfos.filter((f) => f.status !== 'untracked').map((f) => f.path);
        const diffText = await git.getDiffForDraft(tracked);
        const draft = draftCommitMessage({ files: fileInfos, diffText });
        void this._view?.webview.postMessage({ type: 'draftedMessage', message: draft });
        break;
      }

      case 'openDiff': {
        const filePath = String(msg.path ?? '');
        const status = String(msg.status ?? '');
        if (!filePath) break;
        if (status === 'conflicted') {
          await MergeEditorPanel.open(git, filePath, this.onDidMutate);
          break;
        }
        const absUri = vscode.Uri.file(path.join(git.repoRoot, filePath));
        if (status === 'untracked' || status === 'added') {
          await vscode.commands.executeCommand('vscode.open', absUri);
          break;
        }
        const leftUri = RevisionContentProvider.buildUri(git.repoRoot, 'HEAD', filePath);
        await vscode.commands.executeCommand(
          'vscode.diff',
          leftUri,
          absUri,
          `${path.basename(filePath)} (HEAD ↔ Working Tree)`
        );
        break;
      }

      case 'openHunks': {
        const filePath = String(msg.path ?? '');
        if (!filePath) break;
        await HunkPanel.open(git, filePath, this.onDidMutate);
        break;
      }

      case 'openConflicts':
        await MergeEditorPanel.openConflictsOverview(git, this.onDidMutate);
        break;

      case 'createPatch': {
        const files = Array.isArray(msg.files) ? msg.files.map(String) : [];
        await this.createPatchInteractive(files);
        break;
      }

      case 'applyPatch':
        await this.applyPatchInteractive();
        break;

      case 'commit': {
        const files = Array.isArray(msg.files) ? msg.files.map(String) : [];
        const message = String(msg.message ?? '');
        const amend = Boolean(msg.amend);
        const signoff = Boolean(msg.signoff);
        const gpgSign = Boolean(msg.gpgSign);
        const pushAfter = Boolean(msg.push);
        const author = typeof msg.author === 'string' && msg.author.trim() ? msg.author.trim() : undefined;
        const checkSecrets = Boolean(msg.checkSecrets);
        const checkTodo = Boolean(msg.checkTodo);
        const checkDebugger = Boolean(msg.checkDebugger);
        const trimWhitespace = Boolean(msg.trimWhitespace);

        // Protected branch guardrail
        const cfg = vscode.workspace.getConfiguration('pygit');
        const warnProtected = cfg.get<boolean>('warnOnProtectedBranch', false);
        const protectedPatterns = cfg.get<string[]>('protectedBranches', [
          'main',
          'master',
          'production',
          'release/*',
        ]);
        const currentBranch = this._lastStatus?.branch ?? '';
        if (warnProtected && isProtectedBranch(currentBranch, protectedPatterns)) {
          const proceed = await vscode.window.showWarningMessage(
            `You are committing directly to protected branch "${currentBranch}". Continue?`,
            { modal: true },
            'Commit Anyway'
          );
          if (proceed !== 'Commit Anyway') return;
        }

        // Pro pre-commit checks (Secrets, TODOs, Debuggers, Whitespace)
        if (files.length > 0 && (checkSecrets || checkTodo || checkDebugger || trimWhitespace)) {
          const issues = await git.runPreCommitChecks(files, {
            checkSecrets,
            checkTodo,
            checkDebugger,
            trimWhitespace,
          });
          if (issues.length > 0) {
            const hasSecrets = issues.some((i) => i.kind === 'secret');
            const header = hasSecrets
              ? `⚠ SECURITY: ${issues.filter((i) => i.kind === 'secret').length} possible secret/credential leak(s) found!`
              : `Pre-commit checks found ${issues.length} issue(s):`;
            const summary = issues
              .slice(0, 6)
              .map((i) => `${path.basename(i.file)}:${i.line} [${i.kind.toUpperCase()}] ${i.message}`)
              .join('\n');
            const more = issues.length > 6 ? `\n…and ${issues.length - 6} more.` : '';
            const choice = await vscode.window.showWarningMessage(
              `${header}\n${summary}${more}`,
              { modal: true },
              'Review in Editor',
              'Commit Anyway'
            );
            if (choice === 'Review in Editor') {
              const first = issues[0];
              const doc = await vscode.workspace.openTextDocument(path.join(git.repoRoot, first.file));
              const ed = await vscode.window.showTextDocument(doc);
              const pos = new vscode.Position(Math.max(0, first.line - 1), 0);
              ed.selection = new vscode.Selection(pos, pos);
              ed.revealRange(new vscode.Range(pos, pos));
              return;
            }
            if (choice !== 'Commit Anyway') return;
          }
        }

        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'PyGit: Committing…',
          },
          async () => {
            await git.commitFiles({ message, files, amend, signoff, gpgSign, author });
            await this.pushMessageHistory(message);
          }
        );

        void this._view?.webview.postMessage({ type: 'commitSucceeded' });
        await this.onDidMutate();

        if (pushAfter) {
          await PushDialogPanel.open(git, this.onDidMutate);
        } else {
          vscode.window.showInformationMessage(`PyGit: Committed ${files.length || 'amended'} change(s).`);
        }
        break;
      }

      case 'requestHeadMessage': {
        const headMsg = await git.getHeadMessage();
        void this._view?.webview.postMessage({ type: 'headMessage', message: headMsg });
        break;
      }

      case 'rollback': {
        const files = Array.isArray(msg.files) ? msg.files.map(String) : [];
        if (files.length === 0) break;
        const choice = await vscode.window.showWarningMessage(
          `Rollback ${files.length} file(s)? Local modifications will be discarded.`,
          { modal: true },
          'Rollback'
        );
        if (choice !== 'Rollback') break;
        await git.rollbackFiles(files);
        await this.onDidMutate();
        break;
      }

      case 'newChangelist':
        await this.createChangelistInteractive();
        break;

      case 'setActiveChangelist': {
        const id = String(msg.id ?? '');
        await this.saveChangelistState(git, setActiveChangelist(this.getChangelistState(git), id));
        await this.refresh();
        break;
      }

      case 'renameChangelist': {
        const id = String(msg.id ?? '');
        const currentName = String(msg.name ?? '');
        const newName = await vscode.window.showInputBox({
          prompt: 'Rename changelist',
          value: currentName,
        });
        if (!newName?.trim()) break;
        await this.saveChangelistState(
          git,
          renameChangelist(this.getChangelistState(git), id, newName)
        );
        await this.refresh();
        break;
      }

      case 'deleteChangelist': {
        const id = String(msg.id ?? '');
        await this.saveChangelistState(git, deleteChangelist(this.getChangelistState(git), id));
        await this.refresh();
        break;
      }

      case 'moveFiles': {
        const files = Array.isArray(msg.files) ? msg.files.map(String) : [];
        const lists = this.getChangelistState(git).lists;
        if (files.length === 0 || lists.length === 0) break;
        const pick = await vscode.window.showQuickPick(
          [
            ...lists.map((l) => ({
              label: l.name,
              description: l.isActive ? 'Active' : l.isDefault ? 'Default' : undefined,
              id: l.id,
            })),
            { label: '$(add) New Changelist...', id: '__NEW__' },
          ],
          { placeHolder: `Move ${files.length} file(s) to changelist` }
        );
        if (!pick) break;
        let targetId = pick.id;
        let state = this.getChangelistState(git);
        if (targetId === '__NEW__') {
          const name = await vscode.window.showInputBox({ prompt: 'New changelist name' });
          if (!name?.trim()) break;
          state = addChangelist(state, name);
          targetId = state.lists[state.lists.length - 1].id;
        }
        await this.saveChangelistState(git, moveFilesToChangelist(state, files, targetId));
        await this.refresh();
        break;
      }

      case 'shelve': {
        const files = Array.isArray(msg.files) ? msg.files.map(String) : [];
        await this.shelveInteractive(files);
        break;
      }

      case 'unshelve': {
        const id = String(msg.id ?? '');
        const remove = Boolean(msg.remove);
        const shelves = this.getShelves(git);
        const target = shelves.find((s) => s.id === id);
        if (!target) break;
        await git.applyShelf(target);
        if (remove) {
          this.saveShelves(git, shelves.filter((s) => s.id !== id));
        }
        vscode.window.showInformationMessage(`PyGit: Unshelved "${target.name}".`);
        await this.onDidMutate();
        break;
      }

      case 'viewShelfPatch': {
        const id = String(msg.id ?? '');
        const target = this.getShelves(git).find((s) => s.id === id);
        if (!target) break;
        const content = target.patch || target.untrackedFiles.map((u) => `+++ new file: ${u.path}`).join('\n');
        const doc = await vscode.workspace.openTextDocument({
          language: 'diff',
          content: `# Shelf: ${target.name}\n# Created: ${target.createdAt}\n# Base branch: ${target.baseBranch}\n\n${content}`,
        });
        await vscode.window.showTextDocument(doc, { preview: true });
        break;
      }

      case 'deleteShelf': {
        const id = String(msg.id ?? '');
        const shelves = this.getShelves(git);
        const target = shelves.find((s) => s.id === id);
        if (!target) break;
        const confirm = await vscode.window.showWarningMessage(
          `Delete shelved patch "${target.name}"?`,
          { modal: true },
          'Delete'
        );
        if (confirm !== 'Delete') break;
        this.saveShelves(git, shelves.filter((s) => s.id !== id));
        await this.refresh();
        break;
      }

      case 'stashSave': {
        const name = await vscode.window.showInputBox({
          prompt: 'Stash message (optional)',
          placeHolder: 'Quick work in progress',
        });
        if (name === undefined) break;
        const out = await git.stashSave(name, true);
        vscode.window.showInformationMessage(`PyGit: ${out}`);
        await this.onDidMutate();
        break;
      }

      case 'stashApply': {
        const ref = String(msg.ref ?? '');
        const pop = Boolean(msg.pop);
        if (!ref) break;
        await git.stashApply(ref, pop);
        vscode.window.showInformationMessage(`PyGit: ${pop ? 'Popped' : 'Applied'} ${ref}.`);
        await this.onDidMutate();
        break;
      }

      case 'stashDiff': {
        const ref = String(msg.ref ?? '');
        if (!ref) break;
        const patch = await git.getStashDiff(ref);
        const doc = await vscode.workspace.openTextDocument({
          language: 'diff',
          content: patch || '(Empty stash diff)',
        });
        await vscode.window.showTextDocument(doc, { preview: true });
        break;
      }

      case 'stashDrop': {
        const ref = String(msg.ref ?? '');
        if (!ref) break;
        const confirm = await vscode.window.showWarningMessage(
          `Drop ${ref}?`,
          { modal: true },
          'Drop'
        );
        if (confirm !== 'Drop') break;
        await git.stashDrop(ref);
        await this.onDidMutate();
        break;
      }

      case 'continueOp': {
        const op = this._lastStatus?.operation;
        if (!op) break;
        await git.continueOperation(op);
        vscode.window.showInformationMessage(`PyGit: Continued ${op}.`);
        await this.onDidMutate();
        break;
      }

      case 'skipRebase': {
        const out = await git.skipRebaseCommit();
        if (out.startsWith('CONFLICTS:')) {
          await MergeEditorPanel.openConflictsOverview(git, this.onDidMutate);
        } else {
          vscode.window.showInformationMessage(`PyGit: ${out}`);
        }
        await this.onDidMutate();
        break;
      }

      case 'abortOp': {
        const op = this._lastStatus?.operation;
        if (!op) break;
        const confirm = await vscode.window.showWarningMessage(
          `Abort ongoing ${op}?`,
          { modal: true },
          'Abort'
        );
        if (confirm !== 'Abort') break;
        await git.abortOperation(op);
        vscode.window.showInformationMessage(`PyGit: Aborted ${op}.`);
        await this.onDidMutate();
        break;
      }

      case 'bisectAction': {
        const kind = String(msg.kind ?? '');
        let out = '';
        if (kind === 'good') out = await git.bisectGood();
        else if (kind === 'bad') out = await git.bisectBad();
        else if (kind === 'skip') out = await git.bisectSkip();
        else if (kind === 'reset') out = await git.bisectReset();
        if (out) vscode.window.showInformationMessage(`PyGit Bisect: ${out}`);
        await this.onDidMutate();
        break;
      }

      case 'acceptConflict': {
        const filePath = String(msg.path ?? '');
        const side = msg.side === 'theirs' ? 'theirs' : 'ours';
        if (!filePath) break;
        await git.acceptConflictSide(filePath, side);
        await this.onDidMutate();
        break;
      }

      case 'openBranchesPopup':
        await vscode.commands.executeCommand('pygit.branchesPopup');
        break;

      case 'openMerge':
        await vscode.commands.executeCommand('pygit.merge');
        break;

      case 'openRebase':
        await vscode.commands.executeCommand('pygit.rebase');
        break;

      case 'openPull':
        await vscode.commands.executeCommand('pygit.pull');
        break;

      case 'openPush':
        await vscode.commands.executeCommand('pygit.push');
        break;

      case 'fetch':
        await vscode.commands.executeCommand('pygit.fetch');
        break;
    }
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = getNonce();
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PyGit Commit</title>
  <style>
    ${SHARED_WEBVIEW_CSS}
    ${PRO_UI_CSS}
    .app { display: flex; flex-direction: column; height: 100vh; }

    .repo-bar { padding: 4px 8px; border-bottom: 1px solid var(--pg-border); display: none; }
    .repo-bar select {
      width: 100%; background: var(--pg-input-bg); color: var(--pg-input-fg);
      border: 1px solid var(--pg-input-border); border-radius: 4px; padding: 2px 6px;
      font-family: inherit; font-size: 11px;
    }

    .toolbar {
      display: flex; align-items: center; justify-content: space-between;
      padding: 6px 8px; border-bottom: 1px solid var(--pg-border);
      gap: 4px; flex-shrink: 0;
    }
    .toolbar-left { display: flex; align-items: center; gap: 4px; min-width: 0; }
    .branch-chip {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 2px 8px; border-radius: 10px;
      background: var(--pg-secondary-bg); font-size: 11px; font-weight: 500;
      max-width: 130px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .branch-chip.protected { border: 1px solid rgba(210, 153, 34, 0.55); }
    .branch-chip:hover { filter: brightness(1.15); }
    .ab-badge { font-size: 10px; color: var(--pg-muted); white-space: nowrap; }
    .toolbar-actions { display: flex; align-items: center; gap: 1px; flex-shrink: 0; }
    .icon-btn[aria-disabled="true"] { opacity: 0.36; cursor: not-allowed; }
    .icon-btn[aria-disabled="true"]:hover { background: transparent; opacity: 0.45; }

    .quick-strip {
      display: flex; flex-wrap: wrap; align-items: center; gap: 4px;
      padding: 5px 8px; border-bottom: 1px solid var(--pg-border);
      background: rgba(128,128,128,0.04); flex-shrink: 0;
    }
    .qbtn {
      font-size: 10.5px; font-weight: 500; padding: 3px 7px; border-radius: 4px;
      background: var(--pg-secondary-bg); color: var(--pg-secondary-fg);
      white-space: nowrap; border: 1px solid transparent;
    }
    .qbtn:hover { border-color: var(--pg-accent); filter: brightness(1.12); }

    .op-banner {
      padding: 7px 10px; background: rgba(228, 103, 107, 0.14);
      border-bottom: 1px solid rgba(228, 103, 107, 0.35);
      display: flex; flex-direction: column; gap: 6px; flex-shrink: 0;
    }
    .op-banner-title { font-weight: 600; color: var(--pg-conflict); font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; }
    .op-banner-actions { display: flex; gap: 5px; flex-wrap: wrap; }

    .tree-scroll { flex: 1; overflow-y: auto; padding: 4px 0; }
    .group-header {
      display: flex; align-items: center; gap: 5px; padding: 4px 8px;
      user-select: none; cursor: pointer; font-weight: 600; font-size: 11.5px;
    }
    .group-header:hover { background: var(--pg-hover); }
    .group-chevron { width: 12px; font-size: 10px; opacity: 0.7; text-align: center; flex-shrink: 0; }
    .group-title { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .group-count { font-size: 10.5px; color: var(--pg-muted); font-weight: 500; }
    .active-tag { font-size: 9.5px; padding: 1px 5px; border-radius: 8px; background: var(--pg-accent); color: var(--pg-accent-fg); font-weight: 600; }
    .group-actions { display: none; align-items: center; gap: 1px; }
    .group-header:hover .group-actions { display: inline-flex; }

    .file-row { display: flex; align-items: center; gap: 5px; padding: 3px 6px 3px 22px; cursor: pointer; user-select: none; }
    .file-row:hover { background: var(--pg-hover); }
    .file-meta { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 5px; overflow: hidden; }
    .file-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .file-dir { font-size: 10.5px; color: var(--pg-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex-shrink: 10; }
    .file-actions { display: none; align-items: center; gap: 1px; flex-shrink: 0; }
    .file-row:hover .file-actions { display: inline-flex; }

    .mini-btn { font-size: 10px; padding: 1px 5px; border-radius: 3px; background: var(--pg-secondary-bg); color: var(--pg-secondary-fg); }
    .mini-btn:hover { filter: brightness(1.15); }
    .divider { height: 1px; background: var(--pg-border); margin: 4px 0; }

    .shelf-row { display: flex; align-items: center; gap: 6px; padding: 3px 8px 3px 22px; }
    .shelf-row:hover { background: var(--pg-hover); }
    .shelf-info { flex: 1; min-width: 0; cursor: pointer; }
    .shelf-title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 11.5px; }
    .shelf-sub { font-size: 10px; color: var(--pg-muted); }
    .shelf-actions { display: none; gap: 2px; flex-shrink: 0; }
    .shelf-row:hover .shelf-actions { display: inline-flex; }

    .composer {
      border-top: 1px solid var(--pg-border); padding: 8px;
      display: flex; flex-direction: column; gap: 6px; flex-shrink: 0;
      background: var(--vscode-sideBar-background);
    }
    .composer-options { display: flex; align-items: center; justify-content: space-between; gap: 4px; font-size: 11px; }
    .check-label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; user-select: none; }

    .cc-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 3px; }
    .cc-chip {
      font-size: 10px; padding: 1px 5px; border-radius: 3px;
      background: rgba(128,128,128,0.14); color: var(--pg-muted);
      border: 1px solid transparent; font-family: var(--vscode-editor-font-family, monospace);
    }
    .cc-chip:hover { color: var(--vscode-foreground); border-color: var(--pg-accent); }

    .checks-drawer {
      border: 1px solid var(--pg-border); border-radius: 4px; padding: 6px 8px;
      background: rgba(128,128,128,0.06); display: none;
      flex-direction: column; gap: 5px; font-size: 11px;
    }
    .checks-drawer.open { display: flex; }
    .checks-drawer input[type="text"] {
      background: var(--pg-input-bg); color: var(--pg-input-fg);
      border: 1px solid var(--pg-input-border); border-radius: 3px; padding: 3px 6px;
      font-family: inherit; font-size: 11px;
    }

    .msg-box-wrap { position: relative; display: flex; flex-direction: column; }
    textarea#commitMsg {
      width: 100%; min-height: 68px; max-height: 150px; resize: vertical;
      background: var(--pg-input-bg); color: var(--pg-input-fg);
      border: 1px solid var(--pg-input-border); border-radius: var(--pg-radius);
      padding: 6px 8px; font-family: inherit; font-size: 12px; line-height: 1.4; outline: none;
    }
    textarea#commitMsg:focus { border-color: var(--vscode-focusBorder, var(--pg-accent)); }

    .msg-meta { display: flex; align-items: center; justify-content: space-between; font-size: 10px; color: var(--pg-muted); }
    .char-ok { color: var(--pg-muted); }
    .char-warn { color: #e3b341; }
    .char-over { color: var(--pg-conflict); font-weight: 600; }

    .history-menu {
      position: absolute; bottom: calc(100% + 4px); left: 0; right: 0;
      max-height: 180px; overflow-y: auto;
      background: var(--vscode-menu-background, #252526); color: var(--vscode-menu-foreground, #eee);
      border: 1px solid var(--vscode-menu-border, var(--pg-border)); border-radius: var(--pg-radius);
      box-shadow: 0 4px 16px rgba(0,0,0,0.35); z-index: 50; display: none;
    }
    .history-menu.open { display: block; }
    .history-item { padding: 5px 8px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; border-bottom: 1px solid rgba(128,128,128,0.1); }
    .history-item:hover { background: var(--vscode-menu-selectionBackground, var(--pg-active)); color: var(--vscode-menu-selectionForeground, var(--pg-active-fg)); }

    .composer-footer { display: flex; align-items: center; gap: 6px; }
    .composer-footer .btn-primary { flex: 1; }
    .sel-hint { font-size: 10.5px; color: var(--pg-muted); }
    input[type="checkbox"] { accent-color: var(--pg-accent); cursor: pointer; margin: 0; }
  </style>
</head>
<body>
  <div class="app">
    <div class="repo-bar" id="repoBar">
      <select id="repoSelect" data-tip="Switch active repository"></select>
    </div>

    <div class="toolbar">
      <div class="toolbar-left">
        <button class="branch-chip" id="branchBtn" data-tip="Open Branches Popup" data-tip-key="Ctrl+Alt+G">
          ${SVG_ICONS.branch}
          <span id="branchLabel">—</span>
        </button>
        <span class="ab-badge" id="abBadge"></span>
      </div>
      <div class="toolbar-actions">
        <button class="icon-btn" id="newListBtn" data-tip="New Changelist" aria-label="New Changelist">${SVG_ICONS.newList}</button>
        <button class="icon-btn" id="shelveSelBtn" data-tip="Shelve Selected Files" data-tip-disabled="Select files to shelve" aria-label="Shelve Selected Files">${SVG_ICONS.shelve}</button>
        <button class="icon-btn" id="stashBtn" data-tip="Stash All Changes" aria-label="Stash All Changes">${SVG_ICONS.stash}</button>
        <button class="icon-btn" id="patchBtn" data-tip="Create Patch from Selected" aria-label="Create Patch from Selected">${SVG_ICONS.createPatch}</button>
        <button class="icon-btn" id="applyPatchBtn" data-tip="Apply Patch File…" aria-label="Apply Patch File">${SVG_ICONS.applyPatch}</button>
        <button class="icon-btn" id="rollbackSelBtn" data-tip="Rollback Selected Files" data-tip-disabled="Select files to rollback" aria-label="Rollback Selected Files">${SVG_ICONS.rollback}</button>
        <button class="icon-btn" id="refreshBtn" data-tip="Refresh Repository Status" aria-label="Refresh">${SVG_ICONS.refresh}</button>
      </div>
    </div>

    <div class="quick-strip" id="quickStrip">
      <button class="qbtn" id="qPull" data-tip="Pull Dialog (Remote, Strategy, Auto-Stash)">${SVG_ICONS.pull}<span>Pull</span></button>
      <button class="qbtn" id="qPush" data-tip="Push Commits Review Dialog" data-tip-key="Ctrl+Alt+P">${SVG_ICONS.push}<span>Push</span></button>
      <button class="qbtn" id="qMerge" data-tip="Merge Branch Dialog" data-tip-key="Ctrl+Alt+M">${SVG_ICONS.merge}<span>Merge</span></button>
      <button class="qbtn" id="qRebase" data-tip="Rebase Branch Dialog" data-tip-key="Ctrl+Alt+R">${SVG_ICONS.rebase}<span>Rebase</span></button>
      <button class="qbtn" id="qFetch" data-tip="Fetch All Remotes">${SVG_ICONS.fetch}<span>Fetch</span></button>
      <button class="qbtn" id="qInsights" data-tip="Repository Insights, Hotspots &amp; Hygiene">${SVG_ICONS.insights}<span>Insights</span></button>
      <button class="qbtn" id="qConsole" data-tip="Open Git Console (Command Log)">${SVG_ICONS.console}<span>Console</span></button>
    </div>

    <div id="opBanner" class="op-banner" style="display:none"></div>

    <div class="tree-scroll" id="treeRoot">
      <div class="empty-state">Loading repository status…</div>
    </div>

    <div class="composer">
      <div class="composer-options">
        <div style="display:flex; gap:8px;">
          <label class="check-label" data-tip="Amend the previous commit"><input type="checkbox" id="amendChk" /> Amend</label>
          <label class="check-label" data-tip="Append Signed-off-by trailer"><input type="checkbox" id="signoffChk" /> Sign-off</label>
        </div>
        <div style="display:flex; align-items:center; gap:2px;">
          <span class="sel-hint" id="selCount">0 sel</span>
          <button class="icon-btn" id="draftBtn" data-tip="Auto-Draft Conventional Commit Message">${SVG_ICONS.sparkle}</button>
          <button class="icon-btn" id="checksBtn" data-tip="Pre-Commit Checks, Secrets &amp; Author">${SVG_ICONS.settings}</button>
          <button class="icon-btn" id="historyBtn" data-tip="Recent Commit Messages">${SVG_ICONS.history}</button>
        </div>
      </div>

      <div class="cc-bar">
        <button class="cc-chip" data-cc="feat" data-tip="Insert feat: prefix">feat</button>
        <button class="cc-chip" data-cc="fix" data-tip="Insert fix: prefix">fix</button>
        <button class="cc-chip" data-cc="refactor" data-tip="Insert refactor: prefix">refactor</button>
        <button class="cc-chip" data-cc="test" data-tip="Insert test: prefix">test</button>
        <button class="cc-chip" data-cc="docs" data-tip="Insert docs: prefix">docs</button>
        <button class="cc-chip" data-cc="chore" data-tip="Insert chore: prefix">chore</button>
      </div>

      <div class="checks-drawer" id="checksDrawer">
        <label class="check-label"><input type="checkbox" id="chkSecrets" checked /> Scan for leaked secrets / API keys</label>
        <label class="check-label"><input type="checkbox" id="chkDebug" checked /> Check debugger / breakpoint statements</label>
        <label class="check-label"><input type="checkbox" id="chkTodo" /> Check TODO / FIXME comments</label>
        <label class="check-label"><input type="checkbox" id="chkTrim" /> Trim trailing whitespace</label>
        <label class="check-label"><input type="checkbox" id="gpgChk" /> GPG sign commit (<code>-S</code>)</label>
        <input type="text" id="authorInput" placeholder="Override Author (Name &lt;email&gt;)" />
      </div>

      <div class="msg-box-wrap">
        <div class="history-menu" id="historyMenu"></div>
        <textarea id="commitMsg" placeholder="Commit message (Ctrl+Enter to commit)"></textarea>
      </div>
      <div class="msg-meta">
        <span id="protectedHint"></span>
        <span id="charCount" class="char-ok">0 / 72</span>
      </div>

      <div class="composer-footer">
        <button class="btn-primary" id="commitBtn">Commit</button>
        <button class="btn-secondary" id="commitPushBtn">Commit &amp; Push</button>
      </div>
    </div>
  </div>

  <script nonce="${nonce}">
    ${TOOLTIP_BOOTSTRAP_JS}

    const vscode = acquireVsCodeApi();
    const ICONS = {
      hunks: ${JSON.stringify(SVG_ICONS.hunks)},
      move: ${JSON.stringify(SVG_ICONS.move)},
      shelve: ${JSON.stringify(SVG_ICONS.shelve)},
      rollback: ${JSON.stringify(SVG_ICONS.rollback)},
      star: ${JSON.stringify(SVG_ICONS.star)},
      edit: ${JSON.stringify(SVG_ICONS.edit)},
      close: ${JSON.stringify(SVG_ICONS.close)},
    };

    let state = null;
    const checkedFiles = new Set();
    const collapsedGroups = new Set(['shelves', 'stashes']);
    let initializedSelection = false;
    let templateApplied = false;

    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    function splitPath(p) {
      const idx = p.lastIndexOf('/');
      return idx < 0 ? { name: p, dir: '' } : { name: p.slice(idx + 1), dir: p.slice(0, idx) };
    }

    function badgeFor(status) {
      switch (status) {
        case 'added': return { ch: 'A', cls: 'st-A' };
        case 'deleted': return { ch: 'D', cls: 'st-D' };
        case 'renamed': return { ch: 'R', cls: 'st-R' };
        case 'copied': return { ch: 'C', cls: 'st-C' };
        case 'untracked': return { ch: 'U', cls: 'st-U' };
        case 'conflicted': return { ch: '!', cls: 'st-conflict' };
        default: return { ch: 'M', cls: 'st-M' };
      }
    }

    function updateCharCount() {
      const firstLine = ($('commitMsg').value.split('\\n')[0] || '');
      const len = firstLine.length;
      const el = $('charCount');
      el.textContent = len + ' / 72';
      el.className = len > 72 ? 'char-over' : len > 50 ? 'char-warn' : 'char-ok';
    }

    function updateSelectionUi() {
      const count = checkedFiles.size;
      const amend = $('amendChk').checked;
      $('selCount').textContent = count + ' sel';
      $('commitBtn').disabled = !state?.hasRepo || (count === 0 && !amend);
      $('commitPushBtn').disabled = !state?.hasRepo || (count === 0 && !amend);
      // Use aria-disabled instead of native disabled so hover tooltips explain WHY it's inactive!
      $('shelveSelBtn').setAttribute('aria-disabled', count === 0 ? 'true' : 'false');
      $('rollbackSelBtn').setAttribute('aria-disabled', count === 0 ? 'true' : 'false');
    }

    function renderFileRow(change) {
      const { name, dir } = splitPath(change.path);
      const badge = badgeFor(change.status);
      const checked = checkedFiles.has(change.path) ? 'checked' : '';
      const actions = change.conflicted
        ? \`<button class="mini-btn" data-act="openDiff" data-path="\${esc(change.path)}" data-status="conflicted" data-tip="Open 3-Pane Merge Editor">Merge</button>
           <button class="mini-btn" data-act="acceptOurs" data-path="\${esc(change.path)}" data-tip="Accept Yours (HEAD)">Ours</button>
           <button class="mini-btn" data-act="acceptTheirs" data-path="\${esc(change.path)}" data-tip="Accept Theirs (Incoming)">Theirs</button>\`
        : \`\${change.status === 'modified' ? \`<button class="icon-btn" data-act="hunks" data-path="\${esc(change.path)}" data-tip="Stage / Rollback Individual Hunks">\${ICONS.hunks}</button>\` : ''}
           <button class="icon-btn" data-act="move" data-path="\${esc(change.path)}" data-tip="Move to Changelist">\${ICONS.move}</button>
           <button class="icon-btn" data-act="shelveOne" data-path="\${esc(change.path)}" data-tip="Shelve File">\${ICONS.shelve}</button>
           <button class="icon-btn" data-act="rollbackOne" data-path="\${esc(change.path)}" data-tip="Rollback File">\${ICONS.rollback}</button>\`;

      return \`
        <div class="file-row" data-act="openDiff" data-path="\${esc(change.path)}" data-status="\${esc(change.status)}">
          <input type="checkbox" data-file-chk="\${esc(change.path)}" \${checked} />
          <span class="status-pill \${badge.cls}">\${badge.ch}</span>
          <div class="file-meta" data-tip="\${esc(change.path)}">
            <span class="file-name">\${esc(name)}</span>
            \${dir ? \`<span class="file-dir">\${esc(dir)}</span>\` : ''}
          </div>
          <div class="file-actions">\${actions}</div>
        </div>
      \`;
    }

    function render() {
      if (!state) return;

      if (state.repos && state.repos.length > 1) {
        $('repoBar').style.display = 'block';
        $('repoSelect').innerHTML = state.repos
          .map((r) => \`<option value="\${esc(r.root)}" \${r.root === state.repoRoot ? 'selected' : ''}>\${esc(r.name)} (\${esc(r.branch)})\${r.changeCount ? ' · ' + r.changeCount : ''}</option>\`)
          .join('');
      } else {
        $('repoBar').style.display = 'none';
      }

      if (!templateApplied && state.commitTemplate && !$('commitMsg').value.trim()) {
        $('commitMsg').value = state.commitTemplate;
        templateApplied = true;
        updateCharCount();
      }

      if (!state.hasRepo) {
        $('branchLabel').textContent = 'No repo';
        $('abBadge').textContent = '';
        $('protectedHint').textContent = '';
        $('branchBtn').classList.remove('protected');
        $('opBanner').style.display = 'none';
        $('quickStrip').style.display = 'none';
        $('treeRoot').innerHTML = \`
          <div class="empty-state">
            <strong>No Git repository found</strong>
            <span>Initialize a new repository or clone one directly.</span>
            <div style="display:flex; gap:8px; margin-top:6px;">
              <button class="btn-primary" id="initRepoBtn">Initialize Repo</button>
              <button class="btn-secondary" id="cloneRepoBtn">Clone…</button>
            </div>
          </div>\`;
        $('initRepoBtn').onclick = () => vscode.postMessage({ type: 'initRepo' });
        $('cloneRepoBtn').onclick = () => vscode.postMessage({ type: 'cloneRepo' });
        updateSelectionUi();
        return;
      }

      $('quickStrip').style.display = 'flex';
      const st = state.status;
      $('branchLabel').textContent = st.branch;
      $('branchBtn').classList.toggle('protected', Boolean(state.isProtectedBranch));
      $('protectedHint').textContent = state.isProtectedBranch ? '🛡 Protected branch' : '';

      const abParts = [];
      if (st.ahead > 0) abParts.push('↑' + st.ahead);
      if (st.behind > 0) abParts.push('↓' + st.behind);
      $('abBadge').textContent = abParts.join(' ');

      if (st.operation === 'bisect') {
        $('opBanner').style.display = 'flex';
        $('opBanner').innerHTML = \`
          <div class="op-banner-title">git bisect in progress</div>
          <div class="op-banner-actions">
            <button class="btn-primary" id="bisGoodBtn">Good</button>
            <button class="btn-danger" id="bisBadBtn">Bad</button>
            <button class="btn-secondary" id="bisSkipBtn">Skip</button>
            <button class="btn-secondary" id="bisResetBtn">Reset</button>
          </div>
        \`;
        $('bisGoodBtn').onclick = () => vscode.postMessage({ type: 'bisectAction', kind: 'good' });
        $('bisBadBtn').onclick = () => vscode.postMessage({ type: 'bisectAction', kind: 'bad' });
        $('bisSkipBtn').onclick = () => vscode.postMessage({ type: 'bisectAction', kind: 'skip' });
        $('bisResetBtn').onclick = () => vscode.postMessage({ type: 'bisectAction', kind: 'reset' });
      } else if (st.operation) {
        $('opBanner').style.display = 'flex';
        $('opBanner').innerHTML = \`
          <div class="op-banner-title">\${esc(st.operation)} in progress\${st.conflictCount ? ' · ' + st.conflictCount + ' conflict(s)' : ''}</div>
          <div class="op-banner-actions">
            \${st.conflictCount > 0 ? '<button class="btn-secondary" id="resolveAllBtn">3-Pane Merge…</button>' : ''}
            <button class="btn-primary" id="continueOpBtn">Continue</button>
            \${st.operation === 'rebase' ? '<button class="btn-secondary" id="skipRebaseBtn">Skip</button>' : ''}
            <button class="btn-danger" id="abortOpBtn">Abort</button>
          </div>
        \`;
        const resolveBtn = $('resolveAllBtn');
        if (resolveBtn) resolveBtn.onclick = () => vscode.postMessage({ type: 'openConflicts' });
        const skipBtn = $('skipRebaseBtn');
        if (skipBtn) skipBtn.onclick = () => vscode.postMessage({ type: 'skipRebase' });
        $('continueOpBtn').onclick = () => vscode.postMessage({ type: 'continueOp' });
        $('abortOpBtn').onclick = () => vscode.postMessage({ type: 'abortOp' });
      } else {
        $('opBanner').style.display = 'none';
      }

      const changeMap = new Map(st.changes.map((c) => [c.path, c]));
      for (const p of Array.from(checkedFiles)) {
        if (!changeMap.has(p)) checkedFiles.delete(p);
      }
      if (!initializedSelection && st.changes.length > 0) {
        const active = state.changelists.lists.find((l) => l.isActive);
        if (active) active.files.forEach((f) => checkedFiles.add(f));
        initializedSelection = true;
      }

      let html = '';
      for (const list of state.changelists.lists) {
        const key = 'cl:' + list.id;
        const collapsed = collapsedGroups.has(key);
        const listChanges = list.files.map((f) => changeMap.get(f)).filter(Boolean);
        const allChecked = listChanges.length > 0 && listChanges.every((c) => checkedFiles.has(c.path));

        html += \`
          <div class="group-header" data-toggle="\${esc(key)}">
            <span class="group-chevron">\${collapsed ? '▸' : '▾'}</span>
            <input type="checkbox" data-group-chk="\${esc(key)}" data-files="\${esc(JSON.stringify(list.files))}" \${allChecked ? 'checked' : ''} \${listChanges.length === 0 ? 'disabled' : ''} />
            <span class="group-title">\${esc(list.name)}</span>
            \${list.isActive ? '<span class="active-tag">Active</span>' : ''}
            <span class="group-count">\${listChanges.length}</span>
            <div class="group-actions">
              \${!list.isActive ? \`<button class="icon-btn" data-cl-active="\${esc(list.id)}" data-tip="Set as Active Changelist">\${ICONS.star}</button>\` : ''}
              <button class="icon-btn" data-cl-rename="\${esc(list.id)}" data-cl-name="\${esc(list.name)}" data-tip="Rename Changelist">\${ICONS.edit}</button>
              \${!list.isDefault ? \`<button class="icon-btn" data-cl-del="\${esc(list.id)}" data-tip="Delete Changelist">\${ICONS.close}</button>\` : ''}
            </div>
          </div>
        \`;
        if (!collapsed) {
          html += listChanges.length === 0
            ? '<div style="padding: 3px 8px 6px 36px; color: var(--pg-muted); font-size: 11px;">No changes</div>'
            : listChanges.map(renderFileRow).join('');
        }
      }

      if (state.unversioned.length > 0) {
        const key = 'unversioned';
        const collapsed = collapsedGroups.has(key);
        const paths = state.unversioned.map((u) => u.path);
        const allChecked = paths.every((p) => checkedFiles.has(p));
        html += \`
          <div class="group-header" data-toggle="\${esc(key)}">
            <span class="group-chevron">\${collapsed ? '▸' : '▾'}</span>
            <input type="checkbox" data-group-chk="\${esc(key)}" data-files="\${esc(JSON.stringify(paths))}" \${allChecked ? 'checked' : ''} />
            <span class="group-title">Unversioned Files</span>
            <span class="group-count">\${state.unversioned.length}</span>
          </div>
        \`;
        if (!collapsed) html += state.unversioned.map(renderFileRow).join('');
      }

      html += '<div class="divider"></div>';
      const shelfCollapsed = collapsedGroups.has('shelves');
      html += \`<div class="group-header" data-toggle="shelves"><span class="group-chevron">\${shelfCollapsed ? '▸' : '▾'}</span><span class="group-title">Shelf</span><span class="group-count">\${state.shelves.length}</span></div>\`;
      if (!shelfCollapsed) {
        html += state.shelves.length === 0
          ? '<div style="padding: 3px 8px 6px 22px; color: var(--pg-muted); font-size: 11px;">No shelved patches</div>'
          : state.shelves.map((s) => \`
              <div class="shelf-row">
                <div class="shelf-info" data-shelf-view="\${esc(s.id)}" data-tip="Click to inspect shelved patch">
                  <div class="shelf-title">\${esc(s.name)}</div>
                  <div class="shelf-sub">\${s.trackedFiles.length + s.untrackedFiles.length} file(s) · \${esc(s.baseBranch)}</div>
                </div>
                <div class="shelf-actions">
                  <button class="mini-btn" data-shelf-unshelve="\${esc(s.id)}" data-remove="true" data-tip="Unshelve &amp; Remove">Pop</button>
                  <button class="mini-btn" data-shelf-unshelve="\${esc(s.id)}" data-remove="false" data-tip="Apply &amp; Keep">Apply</button>
                  <button class="icon-btn" data-shelf-del="\${esc(s.id)}" data-tip="Delete Shelf">\${ICONS.close}</button>
                </div>
              </div>
            \`).join('');
      }

      const stashCollapsed = collapsedGroups.has('stashes');
      html += \`<div class="group-header" data-toggle="stashes"><span class="group-chevron">\${stashCollapsed ? '▸' : '▾'}</span><span class="group-title">Git Stash</span><span class="group-count">\${state.stashes.length}</span></div>\`;
      if (!stashCollapsed) {
        html += state.stashes.length === 0
          ? '<div style="padding: 3px 8px 6px 22px; color: var(--pg-muted); font-size: 11px;">No stashes</div>'
          : state.stashes.map((stEntry) => \`
              <div class="shelf-row">
                <div class="shelf-info" data-stash-view="\${esc(stEntry.ref)}" data-tip="Click to inspect stash diff">
                  <div class="shelf-title">\${esc(stEntry.message)}</div>
                  <div class="shelf-sub">\${esc(stEntry.ref)} · \${esc(stEntry.relativeDate)}</div>
                </div>
                <div class="shelf-actions">
                  <button class="mini-btn" data-stash-apply="\${esc(stEntry.ref)}" data-pop="true" data-tip="Pop Stash">Pop</button>
                  <button class="mini-btn" data-stash-apply="\${esc(stEntry.ref)}" data-pop="false" data-tip="Apply Stash">Apply</button>
                  <button class="icon-btn" data-stash-drop="\${esc(stEntry.ref)}" data-tip="Drop Stash">\${ICONS.close}</button>
                </div>
              </div>
            \`).join('');
      }

      $('treeRoot').innerHTML = html;

      $('historyMenu').innerHTML = state.messageHistory.length === 0
        ? '<div style="padding:8px; color:var(--pg-muted);">No previous commit messages</div>'
        : state.messageHistory.map((m) => \`<div class="history-item" data-hist="\${esc(m)}">\${esc(m.split('\\n')[0])}</div>\`).join('');

      updateSelectionUi();
    }

    $('repoSelect').onchange = () => {
      checkedFiles.clear();
      initializedSelection = false;
      vscode.postMessage({ type: 'switchRepo', root: $('repoSelect').value });
    };

    $('treeRoot').addEventListener('click', (e) => {
      const target = e.target;
      if (target.matches('input[data-file-chk]')) {
        e.stopPropagation();
        if (target.checked) checkedFiles.add(target.getAttribute('data-file-chk'));
        else checkedFiles.delete(target.getAttribute('data-file-chk'));
        render();
        return;
      }
      if (target.matches('input[data-group-chk]')) {
        e.stopPropagation();
        const files = JSON.parse(target.getAttribute('data-files') || '[]');
        if (target.checked) files.forEach((f) => checkedFiles.add(f));
        else files.forEach((f) => checkedFiles.delete(f));
        render();
        return;
      }
      const activeBtn = target.closest('[data-cl-active]');
      if (activeBtn) { e.stopPropagation(); vscode.postMessage({ type: 'setActiveChangelist', id: activeBtn.dataset.clActive }); return; }
      const renameBtn = target.closest('[data-cl-rename]');
      if (renameBtn) { e.stopPropagation(); vscode.postMessage({ type: 'renameChangelist', id: renameBtn.dataset.clRename, name: renameBtn.dataset.clName }); return; }
      const delBtn = target.closest('[data-cl-del]');
      if (delBtn) { e.stopPropagation(); vscode.postMessage({ type: 'deleteChangelist', id: delBtn.dataset.clDel }); return; }
      const toggle = target.closest('[data-toggle]');
      if (toggle) {
        const key = toggle.getAttribute('data-toggle');
        if (collapsedGroups.has(key)) collapsedGroups.delete(key); else collapsedGroups.add(key);
        render();
        return;
      }
      const shelfView = target.closest('[data-shelf-view]');
      if (shelfView) { vscode.postMessage({ type: 'viewShelfPatch', id: shelfView.dataset.shelfView }); return; }
      const shelfUnshelve = target.closest('[data-shelf-unshelve]');
      if (shelfUnshelve) { vscode.postMessage({ type: 'unshelve', id: shelfUnshelve.dataset.shelfUnshelve, remove: shelfUnshelve.dataset.remove === 'true' }); return; }
      const shelfDel = target.closest('[data-shelf-del]');
      if (shelfDel) { vscode.postMessage({ type: 'deleteShelf', id: shelfDel.dataset.shelfDel }); return; }
      const stashView = target.closest('[data-stash-view]');
      if (stashView) { vscode.postMessage({ type: 'stashDiff', ref: stashView.dataset.stashView }); return; }
      const stashApply = target.closest('[data-stash-apply]');
      if (stashApply) { vscode.postMessage({ type: 'stashApply', ref: stashApply.dataset.stashApply, pop: stashApply.dataset.pop === 'true' }); return; }
      const stashDrop = target.closest('[data-stash-drop]');
      if (stashDrop) { vscode.postMessage({ type: 'stashDrop', ref: stashDrop.dataset.stashDrop }); return; }

      const actEl = target.closest('[data-act]');
      if (!actEl) return;
      const act = actEl.dataset.act;
      const filePath = actEl.dataset.path;
      if (act === 'hunks') { e.stopPropagation(); vscode.postMessage({ type: 'openHunks', path: filePath }); }
      else if (act === 'move') { e.stopPropagation(); vscode.postMessage({ type: 'moveFiles', files: [filePath] }); }
      else if (act === 'shelveOne') { e.stopPropagation(); vscode.postMessage({ type: 'shelve', files: [filePath] }); }
      else if (act === 'rollbackOne') { e.stopPropagation(); vscode.postMessage({ type: 'rollback', files: [filePath] }); }
      else if (act === 'acceptOurs') { e.stopPropagation(); vscode.postMessage({ type: 'acceptConflict', path: filePath, side: 'ours' }); }
      else if (act === 'acceptTheirs') { e.stopPropagation(); vscode.postMessage({ type: 'acceptConflict', path: filePath, side: 'theirs' }); }
      else if (act === 'openDiff') { vscode.postMessage({ type: 'openDiff', path: filePath, status: actEl.dataset.status }); }
    });

    $('branchBtn').onclick = () => vscode.postMessage({ type: 'openBranchesPopup' });
    $('newListBtn').onclick = () => vscode.postMessage({ type: 'newChangelist' });
    $('shelveSelBtn').onclick = () => {
      if (checkedFiles.size === 0) return;
      vscode.postMessage({ type: 'shelve', files: Array.from(checkedFiles) });
    };
    $('stashBtn').onclick = () => vscode.postMessage({ type: 'stashSave' });
    $('patchBtn').onclick = () => vscode.postMessage({ type: 'createPatch', files: Array.from(checkedFiles) });
    $('applyPatchBtn').onclick = () => vscode.postMessage({ type: 'applyPatch' });
    $('rollbackSelBtn').onclick = () => {
      if (checkedFiles.size === 0) return;
      vscode.postMessage({ type: 'rollback', files: Array.from(checkedFiles) });
    };
    $('refreshBtn').onclick = () => vscode.postMessage({ type: 'refresh' });
    $('checksBtn').onclick = () => $('checksDrawer').classList.toggle('open');
    $('draftBtn').onclick = () => vscode.postMessage({ type: 'draftMessage', files: Array.from(checkedFiles) });
    $('qPull').onclick = () => vscode.postMessage({ type: 'openPull' });
    $('qPush').onclick = () => vscode.postMessage({ type: 'openPush' });
    $('qMerge').onclick = () => vscode.postMessage({ type: 'openMerge' });
    $('qRebase').onclick = () => vscode.postMessage({ type: 'openRebase' });
    $('qFetch').onclick = () => vscode.postMessage({ type: 'fetch' });
    $('qInsights').onclick = () => vscode.postMessage({ type: 'openInsights' });
    $('qConsole').onclick = () => vscode.postMessage({ type: 'openConsole' });

    document.querySelectorAll('[data-cc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const type = btn.getAttribute('data-cc');
        const cur = $('commitMsg').value;
        const stripped = cur.replace(/^(feat|fix|refactor|test|docs|chore|perf)(\([^)]*\))?:\s*/i, '');
        $('commitMsg').value = type + ': ' + stripped;
        $('commitMsg').focus();
        updateCharCount();
      });
    });

    $('commitMsg').addEventListener('input', updateCharCount);

    function submitCommit(push) {
      const message = $('commitMsg').value.trim();
      if (!message) { $('commitMsg').focus(); return; }
      vscode.postMessage({
        type: 'commit',
        files: Array.from(checkedFiles),
        message,
        amend: $('amendChk').checked,
        signoff: $('signoffChk').checked,
        gpgSign: $('gpgChk').checked,
        push,
        checkSecrets: $('chkSecrets').checked,
        checkTodo: $('chkTodo').checked,
        checkDebugger: $('chkDebug').checked,
        trimWhitespace: $('chkTrim').checked,
        author: $('authorInput').value.trim(),
      });
    }
    $('commitBtn').onclick = () => submitCommit(false);
    $('commitPushBtn').onclick = () => submitCommit(true);

    $('amendChk').onchange = () => {
      if ($('amendChk').checked && !$('commitMsg').value.trim()) vscode.postMessage({ type: 'requestHeadMessage' });
      updateSelectionUi();
    };
    $('commitMsg').addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        submitCommit(e.altKey);
      }
    });
    $('historyBtn').onclick = (e) => { e.stopPropagation(); $('historyMenu').classList.toggle('open'); };
    $('historyMenu').addEventListener('click', (e) => {
      const item = e.target.closest('[data-hist]');
      if (!item) return;
      $('commitMsg').value = item.dataset.hist;
      $('historyMenu').classList.remove('open');
      updateCharCount();
    });
    document.addEventListener('click', () => $('historyMenu').classList.remove('open'));

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg.type === 'state') { state = msg.payload; render(); }
      else if (msg.type === 'headMessage') {
        if (!$('commitMsg').value.trim() && msg.message) {
          $('commitMsg').value = msg.message;
          updateCharCount();
        }
      } else if (msg.type === 'draftedMessage') {
        if (msg.message) {
          $('commitMsg').value = msg.message;
          updateCharCount();
          $('commitMsg').focus();
        }
      } else if (msg.type === 'commitSucceeded') {
        $('commitMsg').value = '';
        $('amendChk').checked = false;
        checkedFiles.clear();
        initializedSelection = false;
        templateApplied = false;
        updateCharCount();
        updateSelectionUi();
      }
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}
