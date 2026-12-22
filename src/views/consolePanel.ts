import * as vscode from 'vscode';
import {
  clearGitCommandHistory,
  getGitCommandHistory,
  onGitCommandRecorded,
} from '../git/gitCommandLog';
import { getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

/**
 * Visual Git Console Viewer: shows every executed `git` command with
 * timestamp, duration (ms), exit code, stdout, and stderr.
 */
export class GitConsolePanel {
  private static _panel?: vscode.WebviewPanel;
  private static _unsubscribe?: () => void;

  public static open(): void {
    if (GitConsolePanel._panel) {
      GitConsolePanel._panel.reveal(vscode.ViewColumn.Active);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'pygit.console',
      'PyGit Console',
      vscode.ViewColumn.Active,
      { enableScripts: true }
    );
    GitConsolePanel._panel = panel;

    const render = (): void => {
      const nonce = getNonce();
      const esc = (s: string) =>
        s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const items = [...getGitCommandHistory()].reverse();
      const rows = items.length
        ? items
            .map((e) => {
              const ok = e.code === 0;
              const cmd = `git ${e.args.join(' ')}`;
              const out = (e.stderr || e.stdout).trim();
              return `
                <div class="entry">
                  <div class="entry-hdr">
                    <span class="pill ${ok ? 'ok' : 'err'}">${ok ? '0' : e.code}</span>
                    <code class="cmd">${esc(cmd)}</code>
                    <span class="meta">${e.durationMs}ms · ${esc(e.timestamp.slice(11, 19))}</span>
                  </div>
                  ${out ? `<pre class="out">${esc(out.slice(0, 600))}</pre>` : ''}
                </div>`;
            })
            .join('')
        : '<div class="empty-state">No Git commands recorded yet.</div>';

      panel.webview.html = /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    ${SHARED_WEBVIEW_CSS}
    body { padding: 14px 18px; overflow-y: auto; }
    .hdr { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; border-bottom: 1px solid var(--pg-border); padding-bottom: 8px; }
    .entry { border-bottom: 1px solid rgba(128,128,128,0.14); padding: 7px 0; }
    .entry-hdr { display: flex; align-items: center; gap: 8px; }
    .cmd { font-family: var(--vscode-editor-font-family, monospace); font-size: 11.5px; flex: 1; word-break: break-all; }
    .meta { color: var(--pg-muted); font-size: 10.5px; white-space: nowrap; }
    .pill { font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 3px; }
    .ok { background: rgba(46, 160, 67, 0.22); color: var(--pg-added); }
    .err { background: rgba(228, 103, 107, 0.22); color: var(--pg-conflict); }
    pre.out { margin: 5px 0 0 28px; padding: 5px 8px; background: rgba(128,128,128,0.08); border-radius: 4px; font-size: 11px; white-space: pre-wrap; max-height: 140px; overflow-y: auto; }
  </style>
</head>
<body>
  <div class="hdr">
    <h2 style="margin:0; font-size:15px;">PyGit Console (${items.length})</h2>
    <button class="btn-secondary" id="clearBtn">Clear Log</button>
  </div>
  <div>${rows}</div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('clearBtn').onclick = () => vscode.postMessage({ type: 'clear' });
  </script>
</body>
</html>`;
    };

    render();
    GitConsolePanel._unsubscribe = onGitCommandRecorded(() => render());

    panel.webview.onDidReceiveMessage((msg) => {
      if (msg.type === 'clear') {
        clearGitCommandHistory();
        render();
      }
    });
    panel.onDidDispose(() => {
      GitConsolePanel._unsubscribe?.();
      GitConsolePanel._unsubscribe = undefined;
      GitConsolePanel._panel = undefined;
    });
  }
}
