import * as vscode from 'vscode';
import { GitService } from '../git/gitService';
import { getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

/**
 * Git Reflog Recovery Viewer — Safety net to inspect HEAD history
 * and recover dropped commits, deleted branches, or accidental hard resets.
 */
export class ReflogPanel {
  public static async open(
    git: GitService,
    onDidMutate: () => Promise<void>
  ): Promise<void> {
    const entries = await git.getReflog(100);
    const panel = vscode.window.createWebviewPanel(
      'pygit.reflog',
      'Git Reflog (Recovery)',
      vscode.ViewColumn.Active,
      { enableScripts: true }
    );

    const nonce = getNonce();
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const rows = entries.length
      ? entries
          .map(
            (e) => `
          <tr>
            <td class="mono">${esc(e.ref)}</td>
            <td class="mono">${esc(e.shortHash)}</td>
            <td><span class="act-pill">${esc(e.action)}</span></td>
            <td>${esc(e.message)}</td>
            <td class="muted">${esc(e.relativeDate)}</td>
            <td class="actions">
              <button class="btn-secondary" data-op="branch" data-hash="${esc(e.hash)}">New Branch</button>
              <button class="btn-secondary" data-op="cherry" data-hash="${esc(e.hash)}">Cherry-Pick</button>
              <button class="btn-danger" data-op="reset" data-hash="${esc(e.hash)}">Reset</button>
            </td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="6" style="padding:18px;text-align:center;color:var(--pg-muted);">No reflog entries found.</td></tr>';

    panel.webview.html = /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    ${SHARED_WEBVIEW_CSS}
    body { padding: 16px 20px; overflow-y: auto; }
    h2 { margin: 0 0 4px; font-size: 16px; }
    .sub { color: var(--pg-muted); margin-bottom: 14px; font-size: 12px; }
    table { width: 100%; border-collapse: collapse; }
    th {
      text-align: left;
      padding: 6px 8px;
      border-bottom: 1px solid var(--pg-border);
      font-size: 11px;
      text-transform: uppercase;
      color: var(--pg-muted);
    }
    td { padding: 6px 8px; border-bottom: 1px solid rgba(128,128,128,0.1); vertical-align: middle; }
    tr:hover td { background: var(--pg-hover); }
    .mono { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; white-space: nowrap; }
    .muted { color: var(--pg-muted); font-size: 11px; white-space: nowrap; }
    .act-pill { padding: 1px 6px; border-radius: 3px; background: var(--pg-secondary-bg); font-size: 10.5px; }
    .actions { display: flex; gap: 5px; white-space: nowrap; }
    .actions button { padding: 3px 7px; font-size: 11px; }
  </style>
</head>
<body>
  <h2>Git Reflog — Recovery Time Machine</h2>
  <div class="sub">Recover commits after hard resets, rewrites, or deleted branches.</div>
  <table>
    <thead><tr><th>Ref</th><th>Hash</th><th>Action</th><th>Message</th><th>Date</th><th>Recover</th></tr></thead>
    <tbody id="tb">${rows}</tbody>
  </table>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('tb').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-op]');
      if (btn) vscode.postMessage({ type: btn.dataset.op, hash: btn.dataset.hash });
    });
  </script>
</body>
</html>`;

    panel.webview.onDidReceiveMessage(async (msg) => {
      const hash = String(msg.hash ?? '');
      if (!hash) return;
      try {
        if (msg.type === 'branch') {
          const name = await vscode.window.showInputBox({
            prompt: `Recover ${hash.slice(0, 7)} into new branch`,
            value: `recovered/${hash.slice(0, 7)}`,
          });
          if (!name?.trim()) return;
          await git.createBranch(name.trim(), hash, true);
          vscode.window.showInformationMessage(`PyGit: Recovered into branch ${name.trim()}.`);
          await onDidMutate();
        } else if (msg.type === 'cherry') {
          await git.cherryPick([hash]);
          vscode.window.showInformationMessage(`PyGit: Cherry-picked ${hash.slice(0, 7)}.`);
          await onDidMutate();
        } else if (msg.type === 'reset') {
          const confirm = await vscode.window.showWarningMessage(
            `Reset current branch (mixed) to ${hash.slice(0, 7)}?`,
            { modal: true },
            'Reset'
          );
          if (confirm !== 'Reset') return;
          await git.resetToCommit(hash, 'mixed');
          vscode.window.showInformationMessage(`PyGit: Reset to ${hash.slice(0, 7)}.`);
          await onDidMutate();
        }
      } catch (err) {
        vscode.window.showErrorMessage(`PyGit Reflog: ${(err as Error).message}`);
      }
    });
  }
}
