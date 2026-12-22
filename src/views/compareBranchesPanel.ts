import * as path from 'node:path';
import * as vscode from 'vscode';
import { CompareBranchResult } from '../core/types';
import { GitService } from '../git/gitService';
import { RevisionContentProvider } from '../git/revisionContentProvider';
import { escapeHtml, getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

/**
 * "Compare with Current" editor tab showing commits present in
 * targetBranch but not baseBranch, plus combined changed files and a Swap button.
 */
export class CompareBranchesPanel {
  public static async open(
    git: GitService,
    baseBranch: string,
    targetBranch: string
  ): Promise<void> {
    const panel = vscode.window.createWebviewPanel(
      'pygit.compareBranches',
      `Compare: ${baseBranch} ↔ ${targetBranch}`,
      vscode.ViewColumn.Active,
      { enableScripts: true }
    );

    let currentBase = baseBranch;
    let currentTarget = targetBranch;

    const load = async (): Promise<void> => {
      const result = await git.compareBranches(currentBase, currentTarget);
      panel.title = `Compare: ${currentBase} ← ${currentTarget}`;
      panel.webview.html = CompareBranchesPanel.renderHtml(panel.webview, result);
    };

    panel.webview.onDidReceiveMessage(async (msg) => {
      if (msg.type === 'swap') {
        const tmp = currentBase;
        currentBase = currentTarget;
        currentTarget = tmp;
        await load();
      } else if (msg.type === 'openDiff') {
        const filePath = String(msg.path ?? '');
        if (!filePath) return;
        const left = RevisionContentProvider.buildUri(git.repoRoot, currentBase, filePath);
        const right = RevisionContentProvider.buildUri(git.repoRoot, currentTarget, filePath);
        await vscode.commands.executeCommand(
          'vscode.diff',
          left,
          right,
          `${path.basename(filePath)} (${currentBase} ↔ ${currentTarget})`
        );
      }
    });

    await load();
  }

  private static renderHtml(webview: vscode.Webview, data: CompareBranchResult): string {
    const nonce = getNonce();
    const commitsHtml = data.commits.length
      ? data.commits
          .map(
            (c) => `
          <div class="row">
            <span class="hash">${escapeHtml(c.shortHash)}</span>
            <span class="subj">${escapeHtml(c.subject)}</span>
            <span class="muted">${escapeHtml(c.authorName)}</span>
            <span class="muted">${escapeHtml(c.relativeDate)}</span>
          </div>`
          )
          .join('')
      : '<div class="empty-state">No commits in target branch that are missing from base branch.</div>';

    const filesHtml = data.changedFiles.length
      ? data.changedFiles
          .map(
            (f) => `
          <div class="row clickable" data-path="${escapeHtml(f.path)}">
            <span class="status-pill st-${escapeHtml(f.status)}">${escapeHtml(f.status)}</span>
            <span class="subj">${escapeHtml(f.path)}</span>
          </div>`
          )
          .join('')
      : '<div class="empty-state">No file differences.</div>';

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    ${SHARED_WEBVIEW_CSS}
    body { padding: 16px 20px; overflow-y: auto; }
    .hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 16px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--pg-border);
      gap: 12px;
    }
    .hdr h2 { margin: 0; font-size: 15px; font-weight: 600; }
    .pill {
      padding: 2px 8px;
      border-radius: 10px;
      background: var(--pg-secondary-bg);
      font-size: 12px;
      font-family: var(--vscode-editor-font-family, monospace);
    }
    .cols {
      display: grid;
      grid-template-columns: 1.4fr 1fr;
      gap: 16px;
    }
    @media (max-width: 780px) { .cols { grid-template-columns: 1fr; } }
    .card {
      border: 1px solid var(--pg-border);
      border-radius: 6px;
      overflow: hidden;
    }
    .card-hdr {
      padding: 8px 12px;
      font-weight: 600;
      border-bottom: 1px solid var(--pg-border);
      background: rgba(128,128,128,0.06);
    }
    .row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 12px;
      border-bottom: 1px solid rgba(128,128,128,0.08);
    }
    .row.clickable { cursor: pointer; }
    .row.clickable:hover { background: var(--pg-hover); }
    .hash {
      font-family: var(--vscode-editor-font-family, monospace);
      color: var(--pg-muted);
      font-size: 11px;
    }
    .subj { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .muted { color: var(--pg-muted); font-size: 11px; white-space: nowrap; }
  </style>
</head>
<body>
  <div class="hdr">
    <h2>Commits in <span class="pill">${escapeHtml(data.targetBranch)}</span> not in <span class="pill">${escapeHtml(data.baseBranch)}</span></h2>
    <button class="btn-secondary" id="swapBtn">⇄ Swap Branches</button>
  </div>
  <div class="cols">
    <div class="card">
      <div class="card-hdr">Commits (${data.commits.length})</div>
      <div>${commitsHtml}</div>
    </div>
    <div class="card">
      <div class="card-hdr">Changed Files (${data.changedFiles.length})</div>
      <div id="filesBox">${filesHtml}</div>
    </div>
  </div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('swapBtn').onclick = () => vscode.postMessage({ type: 'swap' });
    document.getElementById('filesBox').addEventListener('click', (e) => {
      const row = e.target.closest('[data-path]');
      if (row) vscode.postMessage({ type: 'openDiff', path: row.dataset.path });
    });
  </script>
</body>
</html>`;
  }
}
