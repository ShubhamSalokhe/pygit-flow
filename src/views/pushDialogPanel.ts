import * as path from 'node:path';
import * as vscode from 'vscode';
import { OutgoingCommit } from '../core/types';
import { GitService } from '../git/gitService';
import { RevisionContentProvider } from '../git/revisionContentProvider';
import { getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

/**
 * Visual Push Commits dialog (`Ctrl+Shift+K`):
 * Review every outgoing commit and its changed files before pushing,
 * edit target remote/branch, toggle Force Push (`--force-with-lease`) & Push Tags,
 * or push only up to a specific commit ("Push All up to Here…").
 */
export class PushDialogPanel {
  public static async open(
    git: GitService,
    onDidMutate: () => Promise<void>,
    upToHash?: string
  ): Promise<void> {
    const [status, remotes, outgoingAll] = await Promise.all([
      git.getStatus(),
      git.getRemotes(),
      git.getOutgoingCommits(),
    ]);

    let commits: OutgoingCommit[] = outgoingAll;
    if (upToHash) {
      const idx = outgoingAll.findIndex((c) => c.hash === upToHash);
      commits = idx >= 0 ? outgoingAll.slice(idx) : outgoingAll;
    }

    const defaultRemote = remotes[0]?.name || 'origin';
    const panel = vscode.window.createWebviewPanel(
      'pygit.pushDialog',
      upToHash ? `Push up to ${upToHash.slice(0, 7)}` : `Push Commits — ${status.branch}`,
      vscode.ViewColumn.Active,
      { enableScripts: true }
    );

    panel.webview.html = PushDialogPanel.getHtml(
      panel.webview,
      status.branch,
      defaultRemote,
      remotes.map((r) => r.name),
      commits,
      upToHash
    );

    panel.webview.onDidReceiveMessage(async (msg) => {
      try {
        if (msg.type === 'cancel') {
          panel.dispose();
          return;
        }
        if (msg.type === 'openFileDiff') {
          const hash = String(msg.hash ?? '');
          const filePath = String(msg.path ?? '');
          if (!hash || !filePath) return;
          const left = RevisionContentProvider.buildUri(git.repoRoot, `${hash}^`, filePath);
          const right = RevisionContentProvider.buildUri(git.repoRoot, hash, filePath);
          await vscode.commands.executeCommand(
            'vscode.diff',
            left,
            right,
            `${path.basename(filePath)} (${hash.slice(0, 7)})`
          );
          return;
        }
        if (msg.type === 'push') {
          const out = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'PyGit: Pushing commits…' },
            () =>
              git.pushDetailed({
                remote: String(msg.remote || defaultRemote),
                branch: status.branch,
                targetRef: String(msg.targetBranch || status.branch),
                upToHash,
                forceWithLease: Boolean(msg.force),
                pushTags: Boolean(msg.pushTags),
              })
          );
          vscode.window.showInformationMessage(`PyGit: ${out}`);
          await onDidMutate();
          panel.dispose();
        }
      } catch (err) {
        vscode.window.showErrorMessage(`PyGit Push failed: ${(err as Error).message}`);
      }
    });
  }

  private static getHtml(
    webview: vscode.Webview,
    branch: string,
    defaultRemote: string,
    remotes: string[],
    commits: OutgoingCommit[],
    upToHash?: string
  ): string {
    const nonce = getNonce();
    const payload = JSON.stringify({
      branch,
      defaultRemote,
      remotes: remotes.length ? remotes : ['origin'],
      commits,
      upToHash: upToHash || '',
    }).replace(/</g, '\\u003c');

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <title>Push Commits</title>
  <style>
    ${SHARED_WEBVIEW_CSS}
    .app { display: flex; flex-direction: column; height: 100vh; padding: 16px 20px; gap: 12px; }
    .hdr { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; border-bottom: 1px solid var(--pg-border); padding-bottom: 10px; }
    .hdr h2 { margin: 0; font-size: 15px; }
    .target-input {
      background: var(--pg-input-bg);
      color: var(--pg-input-fg);
      border: 1px solid var(--pg-input-border);
      border-radius: 4px;
      padding: 3px 7px;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
    }
    .cols { display: grid; grid-template-columns: 1.3fr 1fr; gap: 14px; flex: 1; min-height: 0; }
    .card { border: 1px solid var(--pg-border); border-radius: 6px; display: flex; flex-direction: column; overflow: hidden; min-height: 0; }
    .card-hdr { padding: 7px 12px; font-weight: 600; border-bottom: 1px solid var(--pg-border); background: rgba(128,128,128,0.06); }
    .card-body { flex: 1; overflow-y: auto; }
    .row { display: flex; align-items: center; gap: 8px; padding: 6px 10px; cursor: pointer; border-bottom: 1px solid rgba(128,128,128,0.08); }
    .row:hover { background: var(--pg-hover); }
    .row.selected { background: var(--pg-active); color: var(--pg-active-fg); }
    .hash { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; color: var(--pg-muted); }
    .row.selected .hash { color: var(--pg-active-fg); opacity: 0.85; }
    .subj { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .footer { display: flex; align-items: center; justify-content: space-between; border-top: 1px solid var(--pg-border); padding-top: 10px; gap: 10px; flex-wrap: wrap; }
    .check-label { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; font-size: 12px; }
    .force-warn { color: var(--pg-conflict); font-weight: 500; }
  </style>
</head>
<body>
  <div class="app">
    <div class="hdr">
      <h2>Push <code id="srcBranch"></code> →</h2>
      <select class="target-input" id="remoteSel"></select>
      <span>/</span>
      <input class="target-input" id="targetBranch" />
      <span id="upToTag" style="font-size:11px; color:var(--pg-muted);"></span>
    </div>

    <div class="cols">
      <div class="card">
        <div class="card-hdr" id="commitsHdr">Outgoing Commits</div>
        <div class="card-body" id="commitsBody"></div>
      </div>
      <div class="card">
        <div class="card-hdr" id="filesHdr">Affected Files</div>
        <div class="card-body" id="filesBody"></div>
      </div>
    </div>

    <div class="footer">
      <div style="display:flex; gap:14px;">
        <label class="check-label"><input type="checkbox" id="tagsChk" /> Push tags</label>
        <label class="check-label force-warn"><input type="checkbox" id="forceChk" /> Force push (<code>--force-with-lease</code>)</label>
      </div>
      <div style="display:flex; gap:8px;">
        <button class="btn-secondary" id="cancelBtn">Cancel</button>
        <button class="btn-primary" id="pushBtn">Push</button>
      </div>
    </div>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const DATA = ${payload};
    let selectedIdx = 0;

    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    $('srcBranch').textContent = DATA.branch;
    $('targetBranch').value = DATA.branch;
    $('remoteSel').innerHTML = DATA.remotes.map((r) => \`<option value="\${esc(r)}" \${r === DATA.defaultRemote ? 'selected' : ''}>\${esc(r)}</option>\`).join('');
    if (DATA.upToHash) $('upToTag').textContent = '(up to ' + DATA.upToHash.slice(0, 7) + ')';

    function render() {
      $('commitsHdr').textContent = \`Outgoing Commits (\${DATA.commits.length})\`;
      if (DATA.commits.length === 0) {
        $('commitsBody').innerHTML = '<div class="empty-state">Everything is already up to date with remote.</div>';
        $('filesBody').innerHTML = '';
        return;
      }

      $('commitsBody').innerHTML = DATA.commits.map((c, i) => \`
        <div class="row \${i === selectedIdx ? 'selected' : ''}" data-idx="\${i}">
          <span class="hash">\${esc(c.shortHash)}</span>
          <span class="subj">\${esc(c.subject)}</span>
          <span style="font-size:11px; opacity:.75;">\${esc(c.relativeDate)}</span>
        </div>
      \`).join('');

      const active = DATA.commits[selectedIdx];
      $('filesHdr').textContent = \`Affected Files (\${active ? active.files.length : 0})\`;
      $('filesBody').innerHTML = active && active.files.length
        ? active.files.map((f) => \`
            <div class="row" data-diff="\${esc(f.path)}">
              <span class="status-pill st-\${esc(f.status)}">\${esc(f.status)}</span>
              <span class="subj">\${esc(f.path)}</span>
            </div>
          \`).join('')
        : '<div class="empty-state">No file changes</div>';
    }

    $('commitsBody').addEventListener('click', (e) => {
      const row = e.target.closest('[data-idx]');
      if (!row) return;
      selectedIdx = Number(row.dataset.idx);
      render();
    });

    $('filesBody').addEventListener('click', (e) => {
      const row = e.target.closest('[data-diff]');
      if (!row || !DATA.commits[selectedIdx]) return;
      vscode.postMessage({
        type: 'openFileDiff',
        hash: DATA.commits[selectedIdx].hash,
        path: row.dataset.diff,
      });
    });

    $('cancelBtn').onclick = () => vscode.postMessage({ type: 'cancel' });
    $('pushBtn').onclick = () => vscode.postMessage({
      type: 'push',
      remote: $('remoteSel').value,
      targetBranch: $('targetBranch').value.trim() || DATA.branch,
      force: $('forceChk').checked,
      pushTags: $('tagsChk').checked,
    });

    render();
  </script>
</body>
</html>`;
  }
}
