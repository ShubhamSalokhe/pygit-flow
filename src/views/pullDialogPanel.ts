import * as vscode from 'vscode';
import { PullOptions } from '../core/types';
import { GitService } from '../git/gitService';
import { MergeEditorPanel } from './mergeEditorPanel';
import { getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

/**
 * Visual Pull Dialog (`Git | Pull…`):
 * Pick remote, remote branch, Merge / Rebase / Fast-Forward Only, --squash, --autostash, --no-tags.
 */
export class PullDialogPanel {
  public static async open(
    git: GitService,
    onDidMutate: () => Promise<void>
  ): Promise<void> {
    const [status, remotes] = await Promise.all([git.getStatus(), git.getRemotes()]);
    const defaultRemote = remotes[0]?.name || 'origin';

    const panel = vscode.window.createWebviewPanel(
      'pygit.pullDialog',
      `Pull into ${status.branch}`,
      vscode.ViewColumn.Active,
      { enableScripts: true }
    );

    const nonce = getNonce();
    const payload = JSON.stringify({
      currentBranch: status.branch,
      remotes: remotes.length ? remotes.map((r) => r.name) : ['origin'],
      defaultRemote,
    }).replace(/</g, '\\u003c');

    panel.webview.html = /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    ${SHARED_WEBVIEW_CSS}
    body { padding: 20px 24px; max-width: 640px; }
    h2 { margin: 0 0 6px; font-size: 16px; }
    .sub { color: var(--pg-muted); margin-bottom: 18px; font-size: 12px; }
    .row2 { display: grid; grid-template-columns: 1fr 1.5fr; gap: 12px; margin-bottom: 14px; }
    .field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
    label.lbl { font-weight: 600; font-size: 12px; }
    select, input[type="text"] {
      background: var(--pg-input-bg); color: var(--pg-input-fg);
      border: 1px solid var(--pg-input-border); border-radius: 4px; padding: 6px 8px;
      font-family: inherit; font-size: 12px;
    }
    .opts-grid {
      display: grid; grid-template-columns: 1fr 1fr; gap: 8px 14px;
      padding: 12px; border: 1px solid var(--pg-border); border-radius: 6px;
      background: rgba(128,128,128,0.05); margin-bottom: 16px;
    }
    .check { display: flex; align-items: center; gap: 6px; cursor: pointer; }
    .footer { display: flex; justify-content: flex-end; gap: 8px; }
  </style>
</head>
<body>
  <h2>Pull into <code id="curBr"></code></h2>
  <div class="sub">Fetch and integrate incoming changes from a remote branch.</div>

  <div class="row2">
    <div class="field">
      <label class="lbl">Remote</label>
      <select id="remoteSel"></select>
    </div>
    <div class="field">
      <label class="lbl">Remote Branch</label>
      <input type="text" id="branchInput" />
    </div>
  </div>

  <div class="field">
    <label class="lbl">Integration Mode</label>
    <select id="modeSel">
      <option value="rebase">Rebase (--rebase) — linear history</option>
      <option value="merge">Merge (--no-rebase) — merge commit</option>
      <option value="ff-only">Fast-Forward Only (--ff-only)</option>
    </select>
  </div>

  <div class="opts-grid">
    <label class="check"><input type="checkbox" id="autoStash" checked /> Auto-stash dirty files</label>
    <label class="check"><input type="checkbox" id="squash" /> Squash commits</label>
    <label class="check"><input type="checkbox" id="noTags" /> Don't fetch tags</label>
  </div>

  <div class="footer">
    <button class="btn-secondary" id="cancelBtn">Cancel</button>
    <button class="btn-primary" id="pullBtn">Pull</button>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const DATA = ${payload};
    const $ = (id) => document.getElementById(id);
    $('curBr').textContent = DATA.currentBranch;
    $('branchInput').value = DATA.currentBranch;
    $('remoteSel').innerHTML = DATA.remotes.map((r) => '<option value="' + r + '"' + (r === DATA.defaultRemote ? ' selected' : '') + '>' + r + '</option>').join('');
    $('cancelBtn').onclick = () => vscode.postMessage({ type: 'cancel' });
    $('pullBtn').onclick = () => vscode.postMessage({
      type: 'pull',
      opts: {
        remote: $('remoteSel').value,
        branch: $('branchInput').value.trim() || DATA.currentBranch,
        mode: $('modeSel').value,
        autoStash: $('autoStash').checked,
        squash: $('squash').checked,
        noTags: $('noTags').checked,
      },
    });
  </script>
</body>
</html>`;

    panel.webview.onDidReceiveMessage(async (msg) => {
      try {
        if (msg.type === 'cancel') {
          panel.dispose();
          return;
        }
        if (msg.type === 'pull') {
          const opts = msg.opts as PullOptions;
          const out = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `PyGit: Pulling ${opts.remote}/${opts.branch}…` },
            () => git.pullWithOptions(opts)
          );
          panel.dispose();
          await onDidMutate();
          if (out.startsWith('CONFLICTS:')) {
            vscode.window.showWarningMessage('PyGit: Pull paused with conflicts. Opening 3-Pane Merge Resolver.');
            await MergeEditorPanel.openConflictsOverview(git, onDidMutate);
          } else {
            vscode.window.showInformationMessage(`PyGit: ${out}`);
          }
        }
      } catch (err) {
        vscode.window.showErrorMessage(`PyGit Pull failed: ${(err as Error).message}`);
      }
    });
  }
}
