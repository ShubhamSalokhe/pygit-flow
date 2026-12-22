import * as vscode from 'vscode';
import { RebasePlanItem } from '../core/types';
import { GitService } from '../git/gitService';
import { getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

/**
 * Visual Interactive Rebase editor:
 * Reorder commits, choose Pick / Reword / Squash / Fixup / Drop, edit messages inline,
 * and execute cleanly without opening a terminal editor.
 */
export class InteractiveRebasePanel {
  public static async open(
    git: GitService,
    baseCommitHash: string,
    onDidMutate: () => Promise<void>
  ): Promise<void> {
    const parentRes = await git.run(['rev-parse', '--verify', `${baseCommitHash}^`], undefined, true);
    const rootMode = parentRes.code !== 0;
    const baseRef = rootMode ? '' : parentRes.stdout.trim();

    const candidates = rootMode
      ? []
      : await git.getRebaseCandidates(baseRef);

    if (!rootMode && candidates.length === 0) {
      vscode.window.showWarningMessage(
        'PyGit: Selected commit is not an ancestor of HEAD. Pick a commit on the current branch.'
      );
      return;
    }

    const isPushed = await git.isCommitPushed(baseCommitHash);
    const status = await git.getStatus();

    const panel = vscode.window.createWebviewPanel(
      'pygit.interactiveRebase',
      `Interactive Rebase (${status.branch})`,
      vscode.ViewColumn.Active,
      { enableScripts: true }
    );

    panel.webview.html = InteractiveRebasePanel.getHtml(
      panel.webview,
      status.branch,
      baseCommitHash.slice(0, 7),
      candidates,
      isPushed
    );

    panel.webview.onDidReceiveMessage(async (msg) => {
      try {
        if (msg.type === 'cancel') {
          panel.dispose();
          return;
        }
        if (msg.type === 'start') {
          const plan = (msg.plan ?? []) as RebasePlanItem[];
          const out = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'PyGit: Running interactive rebase…' },
            () => git.executeInteractiveRebase(baseRef, plan, rootMode)
          );
          if (out.startsWith('CONFLICTS:')) {
            vscode.window.showWarningMessage(
              'PyGit: Interactive rebase paused with conflicts. Resolve them in the Commit panel.'
            );
          } else {
            vscode.window.showInformationMessage(`PyGit: ${out}`);
          }
          await onDidMutate();
          panel.dispose();
        }
      } catch (err) {
        vscode.window.showErrorMessage(`PyGit Rebase: ${(err as Error).message}`);
      }
    });
  }

  private static getHtml(
    webview: vscode.Webview,
    branch: string,
    baseShort: string,
    commits: RebasePlanItem[],
    isPushed: boolean
  ): string {
    const nonce = getNonce();
    const dataJson = JSON.stringify({ branch, baseShort, commits, isPushed }).replace(/</g, '\\u003c');

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <title>Interactive Rebase</title>
  <style>
    ${SHARED_WEBVIEW_CSS}
    body { padding: 18px 22px; overflow-y: auto; }
    .hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--pg-border);
      padding-bottom: 12px;
      margin-bottom: 14px;
    }
    .hdr h2 { margin: 0; font-size: 16px; }
    .sub { color: var(--pg-muted); font-size: 12px; margin-top: 4px; }
    .warn-box {
      padding: 8px 12px;
      margin-bottom: 14px;
      border-radius: 5px;
      background: rgba(210, 153, 34, 0.16);
      border: 1px solid rgba(210, 153, 34, 0.45);
      color: #e3b341;
      font-size: 12px;
    }
    .error-box {
      padding: 8px 12px;
      margin-top: 10px;
      border-radius: 5px;
      background: rgba(228, 103, 107, 0.16);
      border: 1px solid rgba(228, 103, 107, 0.45);
      color: var(--pg-conflict);
      font-size: 12px;
      display: none;
    }
    .list {
      border: 1px solid var(--pg-border);
      border-radius: 6px;
      overflow: hidden;
    }
    .row {
      display: grid;
      grid-template-columns: 56px 104px 72px 1fr 110px;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      border-bottom: 1px solid rgba(128,128,128,0.12);
    }
    .row:last-child { border-bottom: none; }
    .row.is-drop { opacity: 0.45; text-decoration: line-through; }
    .row.is-squash, .row.is-fixup { background: rgba(56, 139, 253, 0.08); }
    .row.is-reword { background: rgba(210, 153, 34, 0.08); }
    select.act-sel {
      background: var(--pg-input-bg);
      color: var(--pg-input-fg);
      border: 1px solid var(--pg-input-border);
      border-radius: 4px;
      padding: 4px 6px;
      font-family: inherit;
    }
    .hash {
      font-family: var(--vscode-editor-font-family, monospace);
      color: var(--pg-muted);
      font-size: 11.5px;
    }
    .reword-input {
      width: 100%;
      margin-top: 5px;
      background: var(--pg-input-bg);
      color: var(--pg-input-fg);
      border: 1px solid var(--pg-input-border);
      border-radius: 4px;
      padding: 4px 7px;
      font-family: inherit;
    }
    .footer {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 16px;
    }
  </style>
</head>
<body>
  <div class="hdr">
    <div>
      <h2>Interactively Rebase <span id="branchLabel"></span></h2>
      <div class="sub">Oldest commit at top → newest commit (HEAD) at bottom · base <code id="baseLabel"></code></div>
    </div>
  </div>

  <div class="warn-box" id="pushedWarn" style="display:none">
    ⚠ Warning: Some of these commits appear to already be pushed to a remote branch. Rebasing will rewrite history and require a force-push (<code>--force-with-lease</code>).
  </div>

  <div class="list" id="planList"></div>
  <div class="error-box" id="errBox"></div>

  <div class="footer">
    <button class="btn-secondary" id="cancelBtn">Cancel</button>
    <button class="btn-primary" id="startBtn">Start Rebasing</button>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const DATA = ${dataJson};
    const plan = DATA.commits.map((c) => ({ ...c, newMessage: c.subject }));

    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    $('branchLabel').textContent = DATA.branch;
    $('baseLabel').textContent = DATA.baseShort;
    if (DATA.isPushed) $('pushedWarn').style.display = 'block';

    function validate() {
      const kept = plan.filter((p) => p.action !== 'drop');
      if (kept.length === 0) return 'Cannot drop every commit.';
      if (kept[0].action === 'squash' || kept[0].action === 'fixup') {
        return 'The first kept commit cannot be Squash or Fixup.';
      }
      return '';
    }

    function render() {
      const err = validate();
      $('errBox').textContent = err;
      $('errBox').style.display = err ? 'block' : 'none';
      $('startBtn').disabled = Boolean(err);

      $('planList').innerHTML = plan.map((item, i) => \`
        <div class="row is-\${item.action}">
          <div style="display:flex; gap:2px;">
            <button class="icon-btn" data-move="up" data-idx="\${i}" \${i === 0 ? 'disabled' : ''} title="Move Up">↑</button>
            <button class="icon-btn" data-move="down" data-idx="\${i}" \${i === plan.length - 1 ? 'disabled' : ''} title="Move Down">↓</button>
          </div>
          <select class="act-sel" data-act-idx="\${i}">
            <option value="pick" \${item.action === 'pick' ? 'selected' : ''}>Pick</option>
            <option value="reword" \${item.action === 'reword' ? 'selected' : ''}>Reword</option>
            <option value="squash" \${item.action === 'squash' ? 'selected' : ''}>Squash</option>
            <option value="fixup" \${item.action === 'fixup' ? 'selected' : ''}>Fixup</option>
            <option value="drop" \${item.action === 'drop' ? 'selected' : ''}>Drop</option>
          </select>
          <span class="hash">\${esc(item.shortHash)}</span>
          <div>
            <div>\${esc(item.subject)}</div>
            \${item.action === 'reword' ? \`<input class="reword-input" data-msg-idx="\${i}" value="\${esc(item.newMessage)}" placeholder="New commit message…" />\` : ''}
          </div>
          <span style="color:var(--pg-muted); font-size:11px; text-align:right;">\${esc(item.authorName)}</span>
        </div>
      \`).join('');
    }

    $('planList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-move]');
      if (!btn) return;
      const idx = Number(btn.dataset.idx);
      const target = btn.dataset.move === 'up' ? idx - 1 : idx + 1;
      if (target < 0 || target >= plan.length) return;
      const tmp = plan[idx];
      plan[idx] = plan[target];
      plan[target] = tmp;
      render();
    });

    $('planList').addEventListener('change', (e) => {
      const sel = e.target.closest('select[data-act-idx]');
      if (!sel) return;
      plan[Number(sel.dataset.actIdx)].action = sel.value;
      render();
    });

    $('planList').addEventListener('input', (e) => {
      const inp = e.target.closest('input[data-msg-idx]');
      if (!inp) return;
      plan[Number(inp.dataset.msgIdx)].newMessage = inp.value;
    });

    $('cancelBtn').onclick = () => vscode.postMessage({ type: 'cancel' });
    $('startBtn').onclick = () => vscode.postMessage({ type: 'start', plan });

    render();
  </script>
</body>
</html>`;
  }
}
