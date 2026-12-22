import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { computeGraphLayout } from '../core/graphLayout';
import {
  CommitChangedFile,
  GraphRow,
  LogFilterOptions,
  RepoSummary,
} from '../core/types';
import { GitService } from '../git/gitService';
import { RevisionContentProvider } from '../git/revisionContentProvider';
import { InteractiveRebasePanel } from './interactiveRebasePanel';
import { MergeDialogPanel } from './mergeDialogPanel';
import { PushDialogPanel } from './pushDialogPanel';
import { RebaseDialogPanel } from './rebaseDialogPanel';
import { ReflogPanel } from './reflogPanel';
import { PRO_UI_CSS, SVG_ICONS, TOOLTIP_BOOTSTRAP_JS } from './uiKit';
import { getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

export class LogViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'pygit.logView';

  private _view?: vscode.WebviewView;
  private _filter: LogFilterOptions = { branch: '__ALL__' };
  private _favoritesKey = 'pygit.favoriteBranches';
  private _currentBranch = '';

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly getGit: () => GitService | null,
    private readonly getRepoSummaries: () => Promise<RepoSummary[]>,
    private readonly onSelectRepo: (repoRoot: string) => Promise<void>,
    private readonly onDidMutate: () => Promise<void>,
    private readonly onCompareBranches: (base: string, target: string) => Promise<void>
  ) {}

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
        vscode.window.showErrorMessage(`PyGit Log: ${(err as Error).message}`);
      }
    });

    void this.refresh();
  }

  public async showFileHistory(filePath: string): Promise<void> {
    this._filter = { ...this._filter, path: filePath, branch: '__ALL__' };
    await vscode.commands.executeCommand('pygit.logView.focus');
    await this.refresh();
  }

  private getFavorites(git: GitService): string[] {
    return this.context.workspaceState.get<string[]>(`${this._favoritesKey}:${git.repoRoot}`, []);
  }

  private async toggleFavorite(git: GitService, branchName: string): Promise<void> {
    const current = this.getFavorites(git);
    const next = current.includes(branchName)
      ? current.filter((b) => b !== branchName)
      : [...current, branchName];
    await this.context.workspaceState.update(`${this._favoritesKey}:${git.repoRoot}`, next);
  }

  public async refresh(): Promise<void> {
    const git = this.getGit();
    const repos = await this.getRepoSummaries();
    if (!git) {
      this.post({
        type: 'state',
        payload: {
          hasRepo: false,
          repoRoot: '',
          repos,
          commits: [],
          graph: [],
          branches: [],
          favorites: [],
          currentBranch: '',
          filter: this._filter,
        },
      });
      return;
    }

    const maxCount = vscode.workspace
      .getConfiguration('pygit')
      .get<number>('maxLogCommits', 500);

    const [commits, branches, status] = await Promise.all([
      git.getLog({ ...this._filter, maxCount }),
      git.getBranches(),
      git.getStatus(),
    ]);

    this._currentBranch = status.branch;
    const graph: GraphRow[] = computeGraphLayout(commits);

    this.post({
      type: 'state',
      payload: {
        hasRepo: true,
        repoRoot: git.repoRoot,
        repos,
        commits,
        graph,
        branches,
        favorites: this.getFavorites(git),
        currentBranch: status.branch,
        headOid: status.headOid,
        filter: this._filter,
      },
    });
  }

  private post(msg: unknown): void {
    void this._view?.webview.postMessage(msg);
  }

  private async handleMessage(msg: Record<string, unknown>): Promise<void> {
    if (msg.type === 'switchRepo') {
      await this.onSelectRepo(String(msg.root ?? ''));
      return;
    }

    const git = this.getGit();
    if (!git) return;

    switch (msg.type) {
      case 'ready':
      case 'refresh':
        await this.refresh();
        break;

      case 'setFilter': {
        this._filter = {
          branch: typeof msg.branch === 'string' ? msg.branch : '__ALL__',
          author: typeof msg.author === 'string' ? msg.author : undefined,
          search: typeof msg.search === 'string' ? msg.search : undefined,
          regex: Boolean(msg.regex),
          since: typeof msg.since === 'string' ? msg.since : undefined,
          path: typeof msg.path === 'string' ? msg.path : undefined,
        };
        await this.refresh();
        break;
      }

      case 'selectCommit': {
        const hash = String(msg.hash ?? '');
        if (!hash) break;
        const [files, containingBranches] = await Promise.all([
          git.getCommitFiles(hash),
          git.getContainingBranches(hash),
        ]);
        this.post({ type: 'commitDetails', hash, files, containingBranches });
        break;
      }

      case 'openCommitFileDiff': {
        const hash = String(msg.hash ?? '');
        const filePath = String(msg.path ?? '');
        const status = String(msg.status ?? 'M');
        if (!hash || !filePath) break;
        const rightUri = RevisionContentProvider.buildUri(git.repoRoot, hash, filePath);
        if (status === 'A') {
          await vscode.window.showTextDocument(rightUri, { preview: true });
          break;
        }
        const leftUri = RevisionContentProvider.buildUri(git.repoRoot, `${hash}^`, filePath);
        await vscode.commands.executeCommand(
          'vscode.diff',
          leftUri,
          rightUri,
          `${path.basename(filePath)} (${hash.slice(0, 7)})`
        );
        break;
      }

      case 'openRepoVersion': {
        const hash = String(msg.hash ?? '');
        const filePath = String(msg.path ?? '');
        if (!hash || !filePath) break;
        const uri = RevisionContentProvider.buildUri(git.repoRoot, hash, filePath);
        await vscode.window.showTextDocument(uri, { preview: true });
        break;
      }

      case 'revertCommitFile': {
        const hash = String(msg.hash ?? '');
        const filePath = String(msg.path ?? '');
        if (!hash || !filePath) break;
        const confirm = await vscode.window.showWarningMessage(
          `Revert "${filePath}" to its state before ${hash.slice(0, 7)}?`,
          { modal: true },
          'Revert File'
        );
        if (confirm !== 'Revert File') break;
        await git.revertCommitFile(hash, filePath);
        vscode.window.showInformationMessage(`PyGit: Reverted ${filePath} in working tree.`);
        await this.onDidMutate();
        break;
      }

      case 'toggleFavorite': {
        const branch = String(msg.branch ?? '');
        if (!branch) break;
        await this.toggleFavorite(git, branch);
        await this.refresh();
        break;
      }

      case 'checkoutBranch': {
        const branch = String(msg.branch ?? '');
        const isRemote = Boolean(msg.isRemote);
        if (!branch) break;
        try {
          const out = await git.checkout(branch, isRemote);
          vscode.window.showInformationMessage(`PyGit: ${out}`);
          await this.onDidMutate();
        } catch (err) {
          const action = await vscode.window.showWarningMessage(
            `Checkout blocked: ${(err as Error).message}`,
            'Stash & Checkout',
            'Cancel'
          );
          if (action === 'Stash & Checkout') {
            await git.stashSave(`PyGit smart checkout before ${branch}`, true);
            const out = await git.checkout(branch, isRemote);
            vscode.window.showInformationMessage(`PyGit: Stashed changes and ${out}`);
            await this.onDidMutate();
          }
        }
        break;
      }

      case 'compareWithCurrent': {
        const branch = String(msg.branch ?? '');
        if (!branch || !this._currentBranch) break;
        await this.onCompareBranches(this._currentBranch, branch);
        break;
      }

      case 'compareCommits': {
        const refA = String(msg.refA ?? '');
        const refB = String(msg.refB ?? '');
        if (!refA || !refB) break;
        await this.onCompareBranches(refA, refB);
        break;
      }

      case 'cherryPick': {
        const hashes = Array.isArray(msg.hashes)
          ? msg.hashes.map(String)
          : msg.hash
          ? [String(msg.hash)]
          : [];
        if (hashes.length === 0) break;
        const out = await git.cherryPick(hashes);
        if (out.startsWith('CONFLICTS:')) {
          vscode.window.showWarningMessage('PyGit: Cherry-pick has conflicts. Use 3-Pane Merge in the Commit panel.');
        } else {
          vscode.window.showInformationMessage(`PyGit: ${out}`);
        }
        await this.onDidMutate();
        break;
      }

      case 'revertCommit': {
        const hash = String(msg.hash ?? '');
        if (!hash) break;
        const confirm = await vscode.window.showWarningMessage(
          `Create a new commit reverting ${hash.slice(0, 7)}?`,
          { modal: true },
          'Revert'
        );
        if (confirm !== 'Revert') break;
        const out = await git.revertCommit(hash);
        if (out.startsWith('CONFLICTS:')) {
          vscode.window.showWarningMessage('PyGit: Revert has conflicts. Use 3-Pane Merge in the Commit panel.');
        } else {
          vscode.window.showInformationMessage(`PyGit: ${out}`);
        }
        await this.onDidMutate();
        break;
      }

      case 'interactiveRebase': {
        const hash = String(msg.hash ?? '');
        if (!hash) break;
        await InteractiveRebasePanel.open(git, hash, this.onDidMutate);
        break;
      }

      case 'pushUpToHere': {
        const hash = String(msg.hash ?? '');
        if (!hash) break;
        await PushDialogPanel.open(git, this.onDidMutate, hash);
        break;
      }

      case 'dropCommit': {
        const hash = String(msg.hash ?? '');
        if (!hash) break;
        const confirm = await vscode.window.showWarningMessage(
          `Drop commit ${hash.slice(0, 7)} from current branch history?`,
          { modal: true },
          'Drop Commit'
        );
        if (confirm !== 'Drop Commit') break;
        const out = await git.dropCommit(hash);
        if (out.startsWith('CONFLICTS:')) {
          vscode.window.showWarningMessage('PyGit: Dropping commit paused with conflicts.');
        } else {
          vscode.window.showInformationMessage(`PyGit: Dropped ${hash.slice(0, 7)}.`);
        }
        await this.onDidMutate();
        break;
      }

      case 'rewordCommit': {
        const hash = String(msg.hash ?? '');
        const currentSubject = String(msg.subject ?? '');
        if (!hash) break;
        const updated = await vscode.window.showInputBox({
          prompt: `Edit commit message for ${hash.slice(0, 7)}`,
          value: currentSubject,
        });
        if (!updated?.trim() || updated.trim() === currentSubject.trim()) break;
        const out = await git.rewordCommit(hash, updated.trim());
        vscode.window.showInformationMessage(`PyGit: ${out}`);
        await this.onDidMutate();
        break;
      }

      case 'undoLastCommit': {
        const confirm = await vscode.window.showWarningMessage(
          'Undo last commit? Its changes will return to your working tree (soft reset).',
          { modal: true },
          'Undo Commit'
        );
        if (confirm !== 'Undo Commit') break;
        await git.undoLastCommit();
        vscode.window.showInformationMessage('PyGit: Undid last commit (changes preserved).');
        await this.onDidMutate();
        break;
      }

      case 'createPatchFromCommit': {
        const hash = String(msg.hash ?? '');
        if (!hash) break;
        const patch = await git.createPatch([], hash);
        const saveUri = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(path.join(git.repoRoot, `${hash.slice(0, 7)}.patch`)),
          filters: { 'Patch Files': ['patch', 'diff'] },
          title: 'Save Commit as Patch',
        });
        if (!saveUri) break;
        fs.writeFileSync(saveUri.fsPath, patch, 'utf8');
        vscode.window.showInformationMessage(`PyGit: Saved ${path.basename(saveUri.fsPath)}.`);
        break;
      }

      case 'resetToCommit': {
        const hash = String(msg.hash ?? '');
        if (!hash) break;
        const pick = await vscode.window.showQuickPick(
          [
            { label: 'Soft', description: 'Keep all changes staged', mode: 'soft' as const },
            { label: 'Mixed', description: 'Keep changes unstaged in working tree', mode: 'mixed' as const },
            { label: 'Hard', description: 'DISCARD all local changes and commits after this point', mode: 'hard' as const },
          ],
          { placeHolder: `Reset current branch (${this._currentBranch}) to ${hash.slice(0, 7)}` }
        );
        if (!pick) break;
        if (pick.mode === 'hard') {
          const confirm = await vscode.window.showWarningMessage(
            `Hard reset ${this._currentBranch} to ${hash.slice(0, 7)}? Uncommitted changes will be permanently lost.`,
            { modal: true },
            'Hard Reset'
          );
          if (confirm !== 'Hard Reset') break;
        }
        await git.resetToCommit(hash, pick.mode);
        vscode.window.showInformationMessage(`PyGit: Reset (${pick.mode}) to ${hash.slice(0, 7)}.`);
        await this.onDidMutate();
        break;
      }

      case 'newBranchFrom': {
        const hash = String(msg.hash ?? '');
        if (!hash) break;
        const name = await vscode.window.showInputBox({
          prompt: `New branch name from ${hash.slice(0, 7)}`,
          placeHolder: 'feature/my-change',
        });
        if (!name?.trim()) break;
        await git.createBranch(name.trim(), hash, true);
        vscode.window.showInformationMessage(`PyGit: Created & switched to ${name.trim()}.`);
        await this.onDidMutate();
        break;
      }

      case 'newTagAt': {
        const hash = String(msg.hash ?? '');
        if (!hash) break;
        const name = await vscode.window.showInputBox({
          prompt: `Create tag at ${hash.slice(0, 7)}`,
          placeHolder: 'v1.0.0',
        });
        if (!name?.trim()) break;
        await git.createTag(name.trim(), hash);
        vscode.window.showInformationMessage(`PyGit: Created tag ${name.trim()}.`);
        await this.onDidMutate();
        break;
      }

      case 'tagAction': {
        const tag = String(msg.tag ?? '');
        if (!tag) break;
        const pick = await vscode.window.showQuickPick(
          [
            { label: '$(cloud-upload) Push Tag to origin', id: 'push' },
            { label: '$(trash) Delete Local Tag', id: 'delLocal' },
            { label: '$(trash) Delete Local & Remote Tag', id: 'delBoth' },
          ],
          { title: `Tag: ${tag}` }
        );
        if (!pick) break;
        if (pick.id === 'push') await git.pushTag(tag);
        else if (pick.id === 'delLocal') await git.deleteTag(tag, false);
        else if (pick.id === 'delBoth') await git.deleteTag(tag, true);
        vscode.window.showInformationMessage(`PyGit: Tag action "${pick.id}" completed for ${tag}.`);
        await this.onDidMutate();
        break;
      }

      case 'copyHash': {
        const hash = String(msg.hash ?? '');
        if (!hash) break;
        await vscode.env.clipboard.writeText(hash);
        vscode.window.showInformationMessage(`Copied ${hash.slice(0, 7)}`);
        break;
      }

      case 'openReflog':
        await ReflogPanel.open(git, this.onDidMutate);
        break;

      case 'openInsights':
        await vscode.commands.executeCommand('pygit.openInsights');
        break;

      case 'openComparePicker':
        await vscode.commands.executeCommand('pygit.compareBranches');
        break;

      case 'openMergeDialog': {
        const branch = typeof msg.branch === 'string' && msg.branch ? msg.branch : undefined;
        await MergeDialogPanel.open(git, this.onDidMutate, branch);
        break;
      }

      case 'openRebaseDialog': {
        const branch = typeof msg.branch === 'string' && msg.branch ? msg.branch : undefined;
        await RebaseDialogPanel.open(git, this.onDidMutate, branch);
        break;
      }

      case 'checkoutAndRebase': {
        const branch = String(msg.branch ?? '');
        const isRemote = Boolean(msg.isRemote);
        if (!branch || !this._currentBranch) break;
        const base = this._currentBranch;
        await git.checkout(branch, isRemote);
        const out = await git.rebaseOnto(base);
        if (out.startsWith('CONFLICTS:')) {
          vscode.window.showWarningMessage('PyGit: Rebase has conflicts. Open 3-Pane Merge in Commit panel.');
        } else {
          vscode.window.showInformationMessage(`PyGit: Checked out ${branch} and rebased onto ${base}.`);
        }
        await this.onDidMutate();
        break;
      }

      case 'renameBranch': {
        const branch = String(msg.branch ?? '');
        if (!branch) break;
        const newName = await vscode.window.showInputBox({ prompt: `Rename branch ${branch}`, value: branch });
        if (!newName?.trim() || newName.trim() === branch) break;
        await git.renameBranch(branch, newName.trim());
        await this.onDidMutate();
        break;
      }

      case 'deleteBranch': {
        const branch = String(msg.branch ?? '');
        if (!branch) break;
        const choice = await vscode.window.showWarningMessage(
          `Delete local branch "${branch}"?`,
          { modal: true },
          'Delete',
          'Force Delete'
        );
        if (!choice) break;
        await git.deleteBranch(branch, choice === 'Force Delete');
        await this.onDidMutate();
        break;
      }

      case 'fixupCommit': {
        const hash = String(msg.hash ?? '');
        if (!hash) break;
        const st = await git.getStatus();
        const files = st.changes.filter((c) => c.status !== 'untracked').map((c) => c.path);
        if (files.length === 0) {
          vscode.window.showInformationMessage('PyGit: No modified tracked files to fixup.');
          break;
        }
        await git.createFixupCommit(hash, files);
        vscode.window.showInformationMessage(`PyGit: Created fixup commit for ${hash.slice(0, 7)}.`);
        await this.onDidMutate();
        break;
      }

      case 'bisectStart': {
        const badHash = String(msg.hash ?? 'HEAD');
        const out = await git.bisectStart(badHash);
        vscode.window.showInformationMessage(`PyGit Bisect: ${out} (Mark a good commit from the Commit banner or Log menu.)`);
        await this.onDidMutate();
        break;
      }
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
  <title>PyGit Log</title>
  <style>
    ${SHARED_WEBVIEW_CSS}
    ${PRO_UI_CSS}
    .layout { display: grid; grid-template-columns: 205px 1fr 275px; height: 100vh; width: 100%; }
    @media (max-width: 820px) { .layout { grid-template-columns: 155px 1fr 215px; } }
    .pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
    .pane-left { border-right: 1px solid var(--pg-border); }
    .pane-right { border-left: 1px solid var(--pg-border); }

    .pane-toolbar { display: flex; align-items: center; gap: 4px; padding: 5px 8px; border-bottom: 1px solid var(--pg-border); flex-shrink: 0; }
    .filter-input {
      background: var(--pg-input-bg); color: var(--pg-input-fg);
      border: 1px solid var(--pg-input-border); border-radius: var(--pg-radius);
      padding: 3px 7px; font-family: inherit; font-size: 11.5px; outline: none; min-width: 0;
    }
    .filter-input:focus { border-color: var(--vscode-focusBorder, var(--pg-accent)); }
    .search-grow { flex: 1; }
    .author-input { width: 110px; }
    select.filter-select {
      background: var(--pg-input-bg); color: var(--pg-input-fg);
      border: 1px solid var(--pg-input-border); border-radius: var(--pg-radius);
      padding: 2px 4px; font-family: inherit; font-size: 11px; max-width: 115px;
    }
    .toggle-btn {
      padding: 2px 5px; border-radius: 3px; font-size: 10.5px;
      border: 1px solid var(--pg-input-border); color: var(--pg-muted);
    }
    .toggle-btn.active { background: var(--pg-accent); color: var(--pg-accent-fg); border-color: var(--pg-accent); }
    .path-chip { display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; border-radius: 10px; background: var(--pg-accent); color: var(--pg-accent-fg); font-size: 10.5px; white-space: nowrap; }

    .scroll-y { flex: 1; overflow-y: auto; padding: 4px 0; }
    .br-section { padding: 6px 10px 2px; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--pg-muted); }
    .br-folder { display: flex; align-items: center; gap: 4px; padding: 2px 8px 2px 12px; cursor: pointer; font-size: 11px; color: var(--pg-muted); font-weight: 600; }
    .br-folder:hover { background: var(--pg-hover); }
    .br-item { display: flex; align-items: center; gap: 5px; padding: 3px 8px 3px 12px; cursor: pointer; white-space: nowrap; overflow: hidden; }
    .br-item.indented { padding-left: 24px; }
    .br-item:hover { background: var(--pg-hover); }
    .br-item.selected { background: var(--pg-active); color: var(--pg-active-fg); }
    .br-name { flex: 1; overflow: hidden; text-overflow: ellipsis; font-size: 11.5px; }
    .br-item.is-current .br-name { font-weight: 700; }
    .br-actions { display: none; gap: 1px; }
    .br-item:hover .br-actions { display: inline-flex; }

    .commit-list { flex: 1; overflow: auto; }
    .commit-row {
      display: grid; grid-template-columns: auto 1fr 105px 86px 62px;
      align-items: center; height: 24px; padding-right: 8px;
      cursor: pointer; border-bottom: 1px solid rgba(128,128,128,0.06); user-select: none;
    }
    .commit-row:hover { background: var(--pg-hover); }
    .commit-row.selected { background: var(--pg-active); color: var(--pg-active-fg); }
    .commit-row.current-head:not(.selected) { background: rgba(56, 139, 253, 0.08); }
    .graph-cell { height: 24px; display: flex; align-items: center; padding-left: 6px; flex-shrink: 0; }
    .subject-cell { display: flex; align-items: center; gap: 5px; min-width: 0; padding: 0 6px; overflow: hidden; }
    .subject-text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 11.5px; }
    .ref-pill { display: inline-flex; align-items: center; font-size: 10px; font-weight: 600; padding: 0 5px; height: 16px; border-radius: 3px; white-space: nowrap; flex-shrink: 0; }
    .ref-current { background: #2ea043; color: #fff; }
    .ref-branch { background: rgba(56, 139, 253, 0.25); color: #79c0ff; border: 1px solid rgba(56, 139, 253, 0.45); }
    .ref-remote { background: rgba(163, 113, 247, 0.22); color: #d2a8ff; border: 1px solid rgba(163, 113, 247, 0.45); }
    .ref-tag { background: rgba(210, 153, 34, 0.22); color: #e3b341; border: 1px solid rgba(210, 153, 34, 0.45); }
    .meta-cell { font-size: 11px; color: var(--pg-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 0 4px; }
    .commit-row.selected .meta-cell { color: var(--pg-active-fg); opacity: 0.85; }
    .hash-cell { font-family: var(--vscode-editor-font-family, monospace); font-size: 10.5px; text-align: right; }

    .files-pane { flex: 1.2; min-height: 80px; overflow-y: auto; border-bottom: 1px solid var(--pg-border); }
    .details-pane { flex: 1; min-height: 80px; overflow-y: auto; padding: 8px 10px; }
    .cfile-row { display: flex; align-items: center; gap: 5px; padding: 3px 6px; cursor: pointer; }
    .cfile-row:hover { background: var(--pg-hover); }
    .cfile-actions { display: none; gap: 1px; flex-shrink: 0; }
    .cfile-row:hover .cfile-actions { display: inline-flex; }
    .detail-subject { font-weight: 600; font-size: 12.5px; margin-bottom: 6px; word-break: break-word; }
    .detail-body { font-size: 11.5px; white-space: pre-wrap; opacity: 0.88; margin-bottom: 10px; line-height: 1.45; }
    .detail-meta { font-size: 11px; color: var(--pg-muted); line-height: 1.6; }
    .detail-hash { font-family: var(--vscode-editor-font-family, monospace); }

    .ctx-menu {
      position: fixed; min-width: 215px;
      background: var(--vscode-menu-background, #252526);
      color: var(--vscode-menu-foreground, #eee);
      border: 1px solid var(--vscode-menu-border, var(--pg-border));
      border-radius: 5px; box-shadow: 0 6px 20px rgba(0,0,0,0.4);
      padding: 4px 0; z-index: 200; display: none;
    }
    .ctx-menu.open { display: block; }
    .ctx-item { padding: 5px 12px; cursor: pointer; font-size: 11.5px; display: flex; justify-content: space-between; }
    .ctx-item:hover { background: var(--vscode-menu-selectionBackground, var(--pg-active)); color: var(--vscode-menu-selectionForeground, var(--pg-active-fg)); }
    .ctx-sep { height: 1px; background: var(--pg-border); margin: 3px 0; }
  </style>
</head>
<body>
  <div class="layout">
    <div class="pane pane-left">
      <div class="pane-toolbar" style="justify-content:space-between;">
        <strong style="font-size:11px; text-transform:uppercase; letter-spacing:0.04em;">Branches</strong>
        <div style="display:flex; gap:1px;">
          <button class="icon-btn" id="mergeTopBtn" data-tip="Merge Branch into Current…" data-tip-key="Ctrl+Alt+M">${SVG_ICONS.merge}</button>
          <button class="icon-btn" id="rebaseTopBtn" data-tip="Rebase Current Branch onto…" data-tip-key="Ctrl+Alt+R">${SVG_ICONS.rebase}</button>
          <button class="icon-btn" id="reflogBtn" data-tip="Reflog Recovery Viewer">${SVG_ICONS.history}</button>
          <button class="icon-btn" id="insightsTopBtn" data-tip="Repository Insights &amp; Hotspots">${SVG_ICONS.insights}</button>
          <button class="icon-btn" id="compareTopBtn" data-tip="Compare Branches">${SVG_ICONS.move}</button>
        </div>
      </div>
      <div class="scroll-y" id="branchesRoot"></div>
    </div>

    <div class="pane">
      <div class="pane-toolbar">
        <select class="filter-select" id="repoSelect" style="display:none;" data-tip="Switch repository"></select>
        <input class="filter-input search-grow" id="searchInput" placeholder="Search message or hash…" />
        <button class="toggle-btn" id="regexBtn" data-tip="Use Regular Expression">.*</button>
        <input class="filter-input author-input" id="authorInput" placeholder="Author…" />
        <select class="filter-select" id="sinceSelect" data-tip="Date range">
          <option value="">All dates</option>
          <option value="1 day ago">24h</option>
          <option value="7 days ago">7d</option>
          <option value="30 days ago">30d</option>
          <option value="90 days ago">90d</option>
        </select>
        <span id="pathChipWrap"></span>
        <button class="icon-btn" id="refreshBtn" data-tip="Refresh Log">${SVG_ICONS.refresh}</button>
      </div>
      <div class="commit-list" id="commitsRoot">
        <div class="empty-state">Loading Git Log…</div>
      </div>
    </div>

    <div class="pane pane-right">
      <div class="pane-toolbar">
        <strong style="font-size:11px; text-transform:uppercase; letter-spacing:0.04em;" id="filesHeader">Changed Files</strong>
      </div>
      <div class="files-pane" id="filesRoot"><div class="empty-state">Select a commit</div></div>
      <div class="details-pane" id="detailsRoot"></div>
    </div>
  </div>

  <div class="ctx-menu" id="ctxMenu"></div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const LANE_COLORS = ['#4fc3f7', '#81c784', '#ffb74d', '#ba68c8', '#e57373', '#4dd0e1', '#aed581', '#f06292'];
    const LANE_W = 14;
    const ROW_H = 24;

    let state = { hasRepo: false, repoRoot: '', repos: [], commits: [], graph: [], branches: [], favorites: [], currentBranch: '', headOid: null, filter: { branch: '__ALL__' } };
    const selectedHashes = new Set();
    let activeHash = null;
    let lastClickedIndex = -1;
    let selectedFiles = [];
    let containingBranches = [];
    let useRegex = false;
    const collapsedFolders = new Set();
    let debounceTimer = null;

    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    function drawGraphSvg(row, maxLanes) {
      const lanes = Math.max(1, Math.min(maxLanes, 10));
      const width = lanes * LANE_W + 6;
      const cy = ROW_H / 2;
      const xOf = (lane) => Math.min(lane, lanes - 1) * LANE_W + LANE_W / 2;
      let paths = '';
      for (const e of row.edges) {
        const color = LANE_COLORS[e.colorIndex % LANE_COLORS.length];
        const x1 = xOf(e.fromLane);
        const x2 = xOf(e.toLane);
        if (e.kind === 'pass') paths += \`<line x1="\${x1}" y1="0" x2="\${x1}" y2="\${ROW_H}" stroke="\${color}" stroke-width="1.8" />\`;
        else if (e.kind === 'fromChild') {
          paths += x1 === x2
            ? \`<line x1="\${x1}" y1="0" x2="\${x2}" y2="\${cy}" stroke="\${color}" stroke-width="1.8" />\`
            : \`<path d="M \${x1} 0 C \${x1} \${cy * 0.65}, \${x2} \${cy * 0.35}, \${x2} \${cy}" fill="none" stroke="\${color}" stroke-width="1.8" />\`;
        } else if (e.kind === 'toParent') {
          paths += x1 === x2
            ? \`<line x1="\${x1}" y1="\${cy}" x2="\${x2}" y2="\${ROW_H}" stroke="\${color}" stroke-width="1.8" />\`
            : \`<path d="M \${x1} \${cy} C \${x1} \${cy + 6}, \${x2} \${cy + 4}, \${x2} \${ROW_H}" fill="none" stroke="\${color}" stroke-width="1.8" />\`;
        }
      }
      const cx = xOf(row.lane);
      const nodeColor = LANE_COLORS[row.colorIndex % LANE_COLORS.length];
      const circle = row.isMerge
        ? \`<circle cx="\${cx}" cy="\${cy}" r="4.2" fill="var(--vscode-panel-background, #1e1e1e)" stroke="\${nodeColor}" stroke-width="2" />\`
        : \`<circle cx="\${cx}" cy="\${cy}" r="3.6" fill="\${nodeColor}" />\`;
      return \`<svg width="\${width}" height="\${ROW_H}" viewBox="0 0 \${width} \${ROW_H}" xmlns="http://www.w3.org/2000/svg">\${paths}\${circle}</svg>\`;
    }

    function renderBranchGroup(branches, prefix, favSet, activeBranch, groupKey) {
      const grouped = new Map();
      const ungrouped = [];
      for (const b of branches) {
        const displayName = groupKey === 'remote' && b.name.includes('/') ? b.name.slice(b.name.indexOf('/') + 1) : b.name;
        const slashIdx = displayName.indexOf('/');
        if (slashIdx > 0) {
          const folder = displayName.slice(0, slashIdx);
          const arr = grouped.get(folder) || [];
          arr.push(b);
          grouped.set(folder, arr);
        } else {
          ungrouped.push(b);
        }
      }

      const itemHtml = (b, indented, icon) => {
        const sel = activeBranch === b.name ? 'selected' : '';
        const cur = b.isCurrent ? 'is-current' : '';
        const fav = favSet.has(b.name) ? '★' : '☆';
        const shortLabel = indented && b.name.includes('/') ? b.name.slice(b.name.lastIndexOf('/') + 1) : b.name;
        const actions = b.type === 'tag'
          ? \`<button class="icon-btn" data-tag="\${esc(b.name)}" title="Tag Actions">⋯</button>\`
          : \`<button class="icon-btn" data-fav="\${esc(b.name)}" title="Favorite">\${fav}</button>
             \${!b.isCurrent ? \`<button class="icon-btn" data-co="\${esc(b.name)}" data-remote="\${b.type === 'remote'}" title="Checkout">↪</button>\` : ''}
             \${!b.isCurrent ? \`<button class="icon-btn" data-cmp="\${esc(b.name)}" title="Compare with Current">⇄</button>\` : ''}\`;
        return \`
          <div class="br-item \${indented ? 'indented' : ''} \${sel} \${cur}" data-br="\${esc(b.name)}" title="\${esc(b.name)}">
            <span>\${icon}</span>
            <span class="br-name">\${esc(shortLabel)}</span>
            <div class="br-actions">\${actions}</div>
          </div>
        \`;
      };

      let html = ungrouped.map((b) => itemHtml(b, false, b.isCurrent ? '●' : prefix)).join('');
      for (const [folder, items] of grouped) {
        const fKey = groupKey + ':' + folder;
        const collapsed = collapsedFolders.has(fKey);
        html += \`<div class="br-folder" data-folder="\${esc(fKey)}"><span>\${collapsed ? '▸' : '▾'}</span><span>\${esc(folder)}</span><span style="opacity:.6; margin-left:auto;">\${items.length}</span></div>\`;
        if (!collapsed) html += items.map((b) => itemHtml(b, true, b.isCurrent ? '●' : prefix)).join('');
      }
      return html;
    }

    function renderBranches() {
      const activeBranch = (state.filter && state.filter.branch) || '__ALL__';
      const favSet = new Set(state.favorites || []);
      const local = state.branches.filter((b) => b.type === 'local');
      const remote = state.branches.filter((b) => b.type === 'remote');
      const tags = state.branches.filter((b) => b.type === 'tag');
      const favorites = state.branches.filter((b) => favSet.has(b.name));

      let html = \`
        <div class="br-item \${activeBranch === '__ALL__' ? 'selected' : ''}" data-br="__ALL__"><span>◎</span><span class="br-name">All Branches</span></div>
        <div class="br-item \${activeBranch === 'HEAD' ? 'selected' : ''}" data-br="HEAD"><span>◉</span><span class="br-name">HEAD (\${esc(state.currentBranch)})</span></div>
      \`;
      if (favorites.length) html += '<div class="br-section">Favorites</div>' + renderBranchGroup(favorites, '★', favSet, activeBranch, 'fav');
      html += '<div class="br-section">Local</div>' + (local.length ? renderBranchGroup(local, '⎇', favSet, activeBranch, 'local') : '<div style="padding:2px 12px;color:var(--pg-muted);font-size:11px;">None</div>');
      if (remote.length) html += '<div class="br-section">Remote</div>' + renderBranchGroup(remote, '☁', favSet, activeBranch, 'remote');
      if (tags.length) html += '<div class="br-section">Tags</div>' + renderBranchGroup(tags, '🏷', favSet, activeBranch, 'tag');
      $('branchesRoot').innerHTML = html;
    }

    function renderCommits() {
      if (state.repos && state.repos.length > 1) {
        $('repoSelect').style.display = 'inline-block';
        $('repoSelect').innerHTML = state.repos.map((r) => \`<option value="\${esc(r.root)}" \${r.root === state.repoRoot ? 'selected' : ''}>\${esc(r.name)}</option>\`).join('');
      } else {
        $('repoSelect').style.display = 'none';
      }

      if (!state.hasRepo) {
        $('commitsRoot').innerHTML = '<div class="empty-state">No Git repository open.</div>';
        return;
      }
      if (state.commits.length === 0) {
        $('commitsRoot').innerHTML = '<div class="empty-state">No commits match the current filter.</div>';
        return;
      }

      const maxLanes = Math.max(1, ...state.graph.map((g) => g.laneCount));
      let html = '';
      for (let i = 0; i < state.commits.length; i++) {
        const c = state.commits[i];
        const g = state.graph[i];
        const sel = selectedHashes.has(c.hash) || c.hash === activeHash ? 'selected' : '';
        const isHead = c.hash === state.headOid ? 'current-head' : '';
        const refsHtml = (c.refs || []).map((r) => {
          const cls = r.isCurrent ? 'ref-current' : r.type === 'remote' ? 'ref-remote' : r.type === 'tag' ? 'ref-tag' : 'ref-branch';
          return \`<span class="ref-pill \${cls}">\${esc(r.name)}</span>\`;
        }).join('');
        html += \`
          <div class="commit-row \${sel} \${isHead}" data-hash="\${esc(c.hash)}" data-idx="\${i}">
            <div class="graph-cell">\${drawGraphSvg(g, maxLanes)}</div>
            <div class="subject-cell">\${refsHtml}<span class="subject-text">\${esc(c.subject)}</span></div>
            <div class="meta-cell">\${esc(c.authorName)}</div>
            <div class="meta-cell">\${esc(c.relativeDate)}</div>
            <div class="meta-cell hash-cell">\${esc(c.shortHash)}</div>
          </div>
        \`;
      }
      $('commitsRoot').innerHTML = html;
    }

    function renderDetails() {
      const commit = state.commits.find((c) => c.hash === activeHash);
      if (!commit) {
        $('filesHeader').textContent = 'Changed Files';
        $('filesRoot').innerHTML = '<div class="empty-state">Select a commit</div>';
        $('detailsRoot').innerHTML = '';
        return;
      }

      $('filesHeader').textContent = \`Changed Files (\${selectedFiles.length})\`;
      $('filesRoot').innerHTML = selectedFiles.length === 0
        ? '<div class="empty-state" style="padding:12px;">No file changes</div>'
        : selectedFiles.map((f) => {
            const parts = f.path.split('/');
            const name = parts.pop();
            const dir = parts.join('/');
            return \`
              <div class="cfile-row" data-diff-path="\${esc(f.path)}" data-diff-status="\${esc(f.status)}" title="\${esc(f.path)}">
                <span class="status-pill st-\${esc(f.status || 'M')}">\${esc(f.status)}</span>
                <span style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis; flex:1;">\${esc(name)} <span style="font-size:10px; color:var(--pg-muted);">\${esc(dir)}</span></span>
                <div class="cfile-actions">
                  <button class="icon-btn" data-open-ver="\${esc(f.path)}" title="Open Version at Commit">📄</button>
                  <button class="icon-btn" data-revert-file="\${esc(f.path)}" title="Revert Selected File">↺</button>
                </div>
              </div>
            \`;
          }).join('');

      const refsLine = commit.refs.length ? commit.refs.map((r) => r.name).join(', ') : '';
      const branchesLine = containingBranches.length ? containingBranches.slice(0, 8).join(', ') + (containingBranches.length > 8 ? '…' : '') : '';
      $('detailsRoot').innerHTML = \`
        <div class="detail-subject">\${esc(commit.subject)}</div>
        \${commit.body ? \`<div class="detail-body">\${esc(commit.body)}</div>\` : ''}
        <div class="detail-meta">
          <div><strong>Hash:</strong> <span class="detail-hash">\${esc(commit.hash)}</span></div>
          <div><strong>Author:</strong> \${esc(commit.authorName)} &lt;\${esc(commit.authorEmail)}&gt;</div>
          <div><strong>Date:</strong> \${esc(commit.authorDate)} (\${esc(commit.relativeDate)})</div>
          \${commit.parents.length ? \`<div><strong>Parents:</strong> <span class="detail-hash">\${esc(commit.parents.map((p) => p.slice(0, 7)).join(', '))}</span></div>\` : ''}
          \${refsLine ? \`<div><strong>Refs:</strong> \${esc(refsLine)}</div>\` : ''}
          \${branchesLine ? \`<div><strong>In branches:</strong> \${esc(branchesLine)}</div>\` : ''}
        </div>
      \`;
    }

    function applyFilter(overrides = {}) {
      const next = {
        branch: state.filter.branch || '__ALL__',
        search: $('searchInput').value.trim(),
        regex: useRegex,
        author: $('authorInput').value.trim(),
        since: $('sinceSelect').value,
        path: state.filter.path,
        ...overrides,
      };
      state.filter = next;
      vscode.postMessage({ type: 'setFilter', ...next });
    }

    function renderFilterChip() {
      const wrap = $('pathChipWrap');
      if (state.filter.path) {
        wrap.innerHTML = \`<span class="path-chip" title="\${esc(state.filter.path)}">📄 \${esc(state.filter.path.split('/').pop())} <button id="clearPathBtn" style="color:inherit;font-weight:bold;">×</button></span>\`;
        $('clearPathBtn').onclick = () => applyFilter({ path: undefined });
      } else {
        wrap.innerHTML = '';
      }
    }

    function showContextMenu(x, y, hash) {
      const menu = $('ctxMenu');
      const isHead = hash === state.headOid;
      const multi = Array.from(selectedHashes);
      const commit = state.commits.find((c) => c.hash === hash);
      const items = [
        multi.length > 1 ? { label: \`Cherry-Pick \${multi.length} Commits\`, act: 'cherryPickMulti' } : { label: 'Cherry-Pick Commit', act: 'cherryPick' },
        multi.length === 2 ? { label: 'Compare Selected 2 Commits', act: 'compareTwo' } : null,
        { label: 'Revert Commit', act: 'revertCommit' },
        { sep: true },
        { label: 'Interactively Rebase from Here…', act: 'interactiveRebase' },
        { label: 'Push All up to Here…', act: 'pushUpToHere' },
        { label: 'Fixup with Modified Files', act: 'fixupCommit' },
        { sep: true },
        isHead ? { label: 'Undo Last Commit (Soft)', act: 'undoLastCommit' } : null,
        { label: 'Edit / Reword Commit Message…', act: 'rewordCommit' },
        !isHead ? { label: 'Drop Commit', act: 'dropCommit' } : null,
        { label: 'Reset Current Branch to Here…', act: 'resetToCommit' },
        { sep: true },
        { label: 'New Branch from Here…', act: 'newBranchFrom' },
        { label: 'New Tag Here…', act: 'newTagAt' },
        { label: 'Create Patch from Commit…', act: 'createPatchFromCommit' },
        { label: 'Start Bisect (Bad Commit)', act: 'bisectStart' },
        { sep: true },
        { label: 'Copy Full Hash', act: 'copyHash' },
      ].filter(Boolean);

      menu.innerHTML = items.map((it) => it.sep ? '<div class="ctx-sep"></div>' : \`<div class="ctx-item" data-ctx="\${it.act}">\${esc(it.label)}</div>\`).join('');
      menu.style.left = Math.min(x, window.innerWidth - 230) + 'px';
      menu.style.top = Math.min(y, window.innerHeight - 390) + 'px';
      menu.classList.add('open');

      menu.onclick = (e) => {
        const el = e.target.closest('[data-ctx]');
        if (!el) return;
        menu.classList.remove('open');
        const act = el.dataset.ctx;
        if (act === 'cherryPickMulti') vscode.postMessage({ type: 'cherryPick', hashes: multi });
        else if (act === 'compareTwo') vscode.postMessage({ type: 'compareCommits', refA: multi[1], refB: multi[0] });
        else if (act === 'rewordCommit') vscode.postMessage({ type: 'rewordCommit', hash, subject: commit ? commit.subject : '' });
        else vscode.postMessage({ type: act, hash });
      };
    }

    function showBranchContextMenu(x, y, branchName) {
      const b = state.branches.find((item) => item.name === branchName);
      if (!b) return;
      const menu = $('ctxMenu');
      const isRemote = b.type === 'remote';
      const isTag = b.type === 'tag';
      const items = [
        !b.isCurrent && !isTag ? { label: 'Checkout', act: 'checkoutBranch' } : null,
        !b.isCurrent && !isTag ? { label: 'Checkout & Rebase onto Current', act: 'checkoutAndRebase' } : null,
        !b.isCurrent ? { label: 'Merge into Current…', act: 'openMergeDialog' } : null,
        !b.isCurrent && !isTag ? { label: 'Rebase Current onto This…', act: 'openRebaseDialog' } : null,
        !b.isCurrent ? { sep: true } : null,
        !b.isCurrent ? { label: 'Compare with Current', act: 'compareWithCurrent' } : null,
        isTag ? { label: 'Push / Delete Tag…', act: 'tagAction' } : null,
        !isRemote && !isTag && !b.isCurrent ? { label: 'Rename…', act: 'renameBranch' } : null,
        !isRemote && !isTag && !b.isCurrent ? { label: 'Delete…', act: 'deleteBranch' } : null,
      ].filter(Boolean);

      if (items.length === 0) return;
      menu.innerHTML = items.map((it) => it.sep ? '<div class="ctx-sep"></div>' : \`<div class="ctx-item" data-bctx="\${it.act}">\${esc(it.label)}</div>\`).join('');
      menu.style.left = Math.min(x, window.innerWidth - 230) + 'px';
      menu.style.top = Math.min(y, window.innerHeight - 280) + 'px';
      menu.classList.add('open');

      menu.onclick = (e) => {
        const el = e.target.closest('[data-bctx]');
        if (!el) return;
        menu.classList.remove('open');
        const act = el.dataset.bctx;
        if (act === 'tagAction') vscode.postMessage({ type: 'tagAction', tag: b.name });
        else vscode.postMessage({ type: act, branch: b.name, isRemote });
      };
    }

    $('repoSelect').onchange = () => {
      selectedHashes.clear();
      activeHash = null;
      vscode.postMessage({ type: 'switchRepo', root: $('repoSelect').value });
    };

    $('branchesRoot').addEventListener('click', (e) => {
      const folder = e.target.closest('[data-folder]');
      if (folder) {
        const k = folder.dataset.folder;
        if (collapsedFolders.has(k)) collapsedFolders.delete(k); else collapsedFolders.add(k);
        renderBranches();
        return;
      }
      const tagBtn = e.target.closest('[data-tag]');
      if (tagBtn) { e.stopPropagation(); vscode.postMessage({ type: 'tagAction', tag: tagBtn.dataset.tag }); return; }
      const favBtn = e.target.closest('[data-fav]');
      if (favBtn) { e.stopPropagation(); vscode.postMessage({ type: 'toggleFavorite', branch: favBtn.dataset.fav }); return; }
      const coBtn = e.target.closest('[data-co]');
      if (coBtn) { e.stopPropagation(); vscode.postMessage({ type: 'checkoutBranch', branch: coBtn.dataset.co, isRemote: coBtn.dataset.remote === 'true' }); return; }
      const cmpBtn = e.target.closest('[data-cmp]');
      if (cmpBtn) { e.stopPropagation(); vscode.postMessage({ type: 'compareWithCurrent', branch: cmpBtn.dataset.cmp }); return; }
      const item = e.target.closest('[data-br]');
      if (item) applyFilter({ branch: item.dataset.br });
    });

    $('branchesRoot').addEventListener('contextmenu', (e) => {
      const item = e.target.closest('[data-br]');
      if (!item) return;
      const br = item.dataset.br;
      if (br === '__ALL__' || br === 'HEAD') return;
      e.preventDefault();
      showBranchContextMenu(e.clientX, e.clientY, br);
    });

    $('commitsRoot').addEventListener('click', (e) => {
      const row = e.target.closest('[data-hash]');
      if (!row) return;
      const hash = row.dataset.hash;
      const idx = Number(row.dataset.idx);
      if (e.shiftKey && lastClickedIndex >= 0) {
        const start = Math.min(lastClickedIndex, idx);
        const end = Math.max(lastClickedIndex, idx);
        selectedHashes.clear();
        for (let i = start; i <= end; i++) selectedHashes.add(state.commits[i].hash);
      } else if (e.ctrlKey || e.metaKey) {
        if (selectedHashes.has(hash)) selectedHashes.delete(hash);
        else selectedHashes.add(hash);
      } else {
        selectedHashes.clear();
        selectedHashes.add(hash);
      }
      activeHash = hash;
      lastClickedIndex = idx;
      selectedFiles = [];
      containingBranches = [];
      renderCommits();
      renderDetails();
      vscode.postMessage({ type: 'selectCommit', hash });
    });

    $('commitsRoot').addEventListener('contextmenu', (e) => {
      const row = e.target.closest('[data-hash]');
      if (!row) return;
      e.preventDefault();
      const hash = row.dataset.hash;
      if (!selectedHashes.has(hash)) {
        selectedHashes.clear();
        selectedHashes.add(hash);
      }
      activeHash = hash;
      renderCommits();
      vscode.postMessage({ type: 'selectCommit', hash });
      showContextMenu(e.clientX, e.clientY, hash);
    });

    $('filesRoot').addEventListener('click', (e) => {
      const verBtn = e.target.closest('[data-open-ver]');
      if (verBtn && activeHash) { e.stopPropagation(); vscode.postMessage({ type: 'openRepoVersion', hash: activeHash, path: verBtn.dataset.openVer }); return; }
      const revBtn = e.target.closest('[data-revert-file]');
      if (revBtn && activeHash) { e.stopPropagation(); vscode.postMessage({ type: 'revertCommitFile', hash: activeHash, path: revBtn.dataset.revertFile }); return; }
      const row = e.target.closest('[data-diff-path]');
      if (!row || !activeHash) return;
      vscode.postMessage({ type: 'openCommitFileDiff', hash: activeHash, path: row.dataset.diffPath, status: row.dataset.diffStatus });
    });

    const debouncedApply = () => { clearTimeout(debounceTimer); debounceTimer = setTimeout(() => applyFilter(), 240); };
    $('searchInput').addEventListener('input', debouncedApply);
    $('authorInput').addEventListener('input', debouncedApply);
    $('sinceSelect').addEventListener('change', () => applyFilter());
    $('regexBtn').onclick = () => { useRegex = !useRegex; $('regexBtn').classList.toggle('active', useRegex); applyFilter(); };
    $('refreshBtn').onclick = () => vscode.postMessage({ type: 'refresh' });
    $('mergeTopBtn').onclick = () => vscode.postMessage({ type: 'openMergeDialog' });
    $('rebaseTopBtn').onclick = () => vscode.postMessage({ type: 'openRebaseDialog' });
    $('compareTopBtn').onclick = () => vscode.postMessage({ type: 'openComparePicker' });
    $('reflogBtn').onclick = () => vscode.postMessage({ type: 'openReflog' });
    $('insightsTopBtn').onclick = () => vscode.postMessage({ type: 'openInsights' });
    document.addEventListener('click', () => $('ctxMenu').classList.remove('open'));

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg.type === 'state') {
        state = msg.payload;
        renderFilterChip();
        renderBranches();
        if (!activeHash && state.commits.length > 0) {
          activeHash = state.commits[0].hash;
          selectedHashes.add(activeHash);
          vscode.postMessage({ type: 'selectCommit', hash: activeHash });
        } else if (activeHash && !state.commits.some((c) => c.hash === activeHash)) {
          activeHash = state.commits[0]?.hash || null;
          selectedHashes.clear();
          if (activeHash) {
            selectedHashes.add(activeHash);
            vscode.postMessage({ type: 'selectCommit', hash: activeHash });
          }
          selectedFiles = [];
          containingBranches = [];
        }
        renderCommits();
        renderDetails();
      } else if (msg.type === 'commitDetails' && msg.hash === activeHash) {
        selectedFiles = msg.files || [];
        containingBranches = msg.containingBranches || [];
        renderDetails();
      }
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}
