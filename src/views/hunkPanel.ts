import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildSingleHunkPatch, parseUnifiedDiff } from '../core/diffParser';
import { GitService } from '../git/gitService';
import { getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

/**
 * Interactive partial-file / hunk-by-hunk Staging & Rollback panel
 * (visual per-hunk chunk selector).
 */
export class HunkPanel {
  public static async open(
    git: GitService,
    filePath: string,
    onDidMutate: () => Promise<void>
  ): Promise<void> {
    const panel = vscode.window.createWebviewPanel(
      'pygit.hunkPanel',
      `Hunks: ${path.basename(filePath)}`,
      vscode.ViewColumn.Active,
      { enableScripts: true }
    );

    const render = async (): Promise<void> => {
      const [unstagedDiff, stagedDiff] = await Promise.all([
        git.getFileDiff(filePath, false),
        git.getFileDiff(filePath, true),
      ]);
      const unstaged = parseUnifiedDiff(unstagedDiff);
      const staged = parseUnifiedDiff(stagedDiff);
      panel.webview.html = HunkPanel.getHtml(panel.webview, filePath, unstaged, staged);
    };

    panel.webview.onDidReceiveMessage(async (msg) => {
      try {
        const diffText = await git.getFileDiff(filePath, msg.source === 'staged');
        const parsed = parseUnifiedDiff(diffText);
        const idx = Number(msg.hunkIndex);
        const patch = buildSingleHunkPatch(parsed, idx);

        if (msg.type === 'stageHunk') {
          await git.applyPatchText(patch, false, true);
        } else if (msg.type === 'unstageHunk') {
          await git.applyPatchText(patch, true, true);
        } else if (msg.type === 'rollbackHunk') {
          const confirm = await vscode.window.showWarningMessage(
            `Rollback hunk #${idx + 1} in ${filePath}?`,
            { modal: true },
            'Rollback'
          );
          if (confirm !== 'Rollback') return;
          await git.applyPatchText(patch, true, false);
        }
        await render();
        await onDidMutate();
      } catch (err) {
        vscode.window.showErrorMessage(`PyGit Hunk: ${(err as Error).message}`);
      }
    });

    await render();
  }

  private static getHtml(
    webview: vscode.Webview,
    filePath: string,
    unstaged: ReturnType<typeof parseUnifiedDiff>,
    staged: ReturnType<typeof parseUnifiedDiff>
  ): string {
    const nonce = getNonce();
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    const renderSection = (
      title: string,
      parsed: ReturnType<typeof parseUnifiedDiff>,
      source: 'unstaged' | 'staged'
    ): string => {
      if (parsed.hunks.length === 0) {
        return `<div class="sec-hdr">${esc(title)} (0)</div><div class="empty-state" style="padding:12px;">No hunks</div>`;
      }
      return (
        `<div class="sec-hdr">${esc(title)} (${parsed.hunks.length})</div>` +
        parsed.hunks
          .map((h) => {
            const buttons =
              source === 'unstaged'
                ? `<button class="btn-primary" data-act="stageHunk" data-src="unstaged" data-idx="${h.id}">+ Stage Hunk</button>
                   <button class="btn-danger" data-act="rollbackHunk" data-src="unstaged" data-idx="${h.id}">↺ Rollback</button>`
                : `<button class="btn-secondary" data-act="unstageHunk" data-src="staged" data-idx="${h.id}">− Unstage Hunk</button>`;

            const codeHtml = h.lines
              .map((l) => {
                const cls = l.type === 'add' ? 'ln-add' : l.type === 'delete' ? 'ln-del' : 'ln-ctx';
                const prefix = l.type === 'add' ? '+' : l.type === 'delete' ? '-' : ' ';
                return `<div class="ln ${cls}">${prefix}${esc(l.content)}</div>`;
              })
              .join('');

            return `
              <div class="hunk-card">
                <div class="hunk-bar">
                  <code>${esc(h.header)}</code>
                  <div style="display:flex; gap:6px;">${buttons}</div>
                </div>
                <div class="hunk-code">${codeHtml}</div>
              </div>
            `;
          })
          .join('')
      );
    };

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <title>Partial Commit / Hunks</title>
  <style>
    ${SHARED_WEBVIEW_CSS}
    body { padding: 14px 18px; overflow-y: auto; }
    h2 { margin: 0 0 12px; font-size: 15px; }
    .sec-hdr {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--pg-muted);
      margin: 14px 0 8px;
    }
    .hunk-card {
      border: 1px solid var(--pg-border);
      border-radius: 6px;
      margin-bottom: 12px;
      overflow: hidden;
    }
    .hunk-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 10px;
      background: rgba(128,128,128,0.08);
      border-bottom: 1px solid var(--pg-border);
      gap: 10px;
    }
    .hunk-code {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
      line-height: 1.45;
      overflow-x: auto;
    }
    .ln { padding: 1px 10px; white-space: pre; }
    .ln-add { background: rgba(46, 160, 67, 0.16); color: var(--pg-added); }
    .ln-del { background: rgba(228, 103, 107, 0.16); color: var(--pg-deleted); }
    .ln-ctx { opacity: 0.78; }
  </style>
</head>
<body>
  <h2>Partial Commit &amp; Hunks — <code>${esc(filePath)}</code></h2>
  ${renderSection('Unstaged Hunks', unstaged, 'unstaged')}
  ${renderSection('Staged Hunks', staged, 'staged')}
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.body.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      vscode.postMessage({
        type: btn.dataset.act,
        source: btn.dataset.src,
        hunkIndex: Number(btn.dataset.idx),
      });
    });
  </script>
</body>
</html>`;
  }
}
