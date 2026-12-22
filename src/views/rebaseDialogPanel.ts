import * as vscode from 'vscode';
import { RebaseOptions } from '../core/types';
import { GitService } from '../git/gitService';
import { InteractiveRebasePanel } from './interactiveRebasePanel';
import { MergeEditorPanel } from './mergeEditorPanel';
import { getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

/**
 * Visual Rebase Dialog (`Git | Rebase…`):
 * Choose target branch/tag, optional `--onto` transplant, `--interactive`,
 * `--rebase-merges`, `--autosquash`, and `--autostash`.
 */
export class RebaseDialogPanel {
  public static async open(
    git: GitService,
    onDidMutate: () => Promise<void>,
    preselectTarget?: string
  ): Promise<void> {
    const [status, branches] = await Promise.all([git.getStatus(), git.getBranches()]);
    const targets = branches
      .filter((b) => !b.isCurrent)
      .map((b) => ({ name: b.name, type: b.type }));

    if (targets.length === 0) {
      vscode.window.showInformationMessage('PyGit: No other branches or tags available to rebase onto.');
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'pygit.rebaseDialog',
      `Rebase ${status.branch}`,
      vscode.ViewColumn.Active,
      { enableScripts: true }
    );

    const nonce = getNonce();
    const payload = JSON.stringify({
      currentBranch: status.branch,
      targets,
      preselect: preselectTarget || targets[0].name,
    }).replace(/</g, '\\u003c');

    panel.webview.html = /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    ${SHARED_WEBVIEW_CSS}
    body { padding: 20px 24px; overflow-y: auto; max-width: 680px; }
    h2 { margin: 0 0 6px; font-size: 16px; }
    .sub { color: var(--pg-muted); margin-bottom: 18px; font-size: 12px; }
    .field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
    label.lbl { font-weight: 600; font-size: 12px; }
    select, input[type="text"] {
      background: var(--pg-input-bg);
      color: var(--pg-input-fg);
      border: 1px solid var(--pg-input-border);
      border-radius: 4px;
      padding: 6px 8px;
      font-family: inherit;
      font-size: 12px;
    }
    .opts-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px 16px;
      padding: 12px;
      border: 1px solid var(--pg-border);
      border-radius: 6px;
      background: rgba(128,128,128,0.05);
      margin-bottom: 14px;
    }
    .check { display: flex; align-items: center; gap: 6px; cursor: pointer; }
    .preview {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11.5px;
      padding: 8px 10px;
      background: rgba(128,128,128,0.08);
      border-radius: 4px;
      margin-bottom: 16px;
    }
    .footer { display: flex; justify-content: flex-end; gap: 8px; }
  </style>
</head>
<body>
  <h2>Rebase <code id="curBr"></code></h2>
  <div class="sub">Replay commits from your current branch on top of another branch, tag, or commit.</div>

  <div class="field">
    <label class="lbl" for="targetSel">Upstream / Base branch</label>
    <select id="targetSel"></select>
  </div>

  <div class="field">
    <label class="lbl" for="ontoInput">Optional <code>--onto</code> new base (for transplanting commits)</label>
    <input type="text" id="ontoInput" placeholder="Leave blank for standard rebase onto upstream branch" />
  </div>

  <div class="opts-grid">
    <label class="check"><input type="checkbox" id="interactive" /> <span><code>--interactive</code> Open Rebase Editor</span></label>
    <label class="check"><input type="checkbox" id="autoStash" checked /> <span><code>--autostash</code> Auto-stash dirty changes</span></label>
    <label class="check"><input type="checkbox" id="rebaseMerges" /> <span><code>--rebase-merges</code> Preserve merges</span></label>
    <label class="check"><input type="checkbox" id="autoSquash" /> <span><code>--autosquash</code> Apply fixup!/squash!</span></label>
  </div>

  <div class="preview" id="cmdPreview"></div>

  <div class="footer">
    <button class="btn-secondary" id="cancelBtn">Cancel</button>
    <button class="btn-primary" id="rebaseBtn">Rebase</button>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const DATA = ${payload};
    const $ = (id) => document.getElementById(id);

    $('curBr').textContent = DATA.currentBranch;
    $('targetSel').innerHTML = DATA.targets
      .map((t) => '<option value="' + t.name + '"' + (t.name === DATA.preselect ? ' selected' : '') + '>' + t.name + ' (' + t.type + ')</option>')
      .join('');

    function updatePreview() {
      const parts = ['git', 'rebase'];
      if ($('interactive').checked) parts.push('-i');
      if ($('rebaseMerges').checked) parts.push('--rebase-merges');
      if ($('autoSquash').checked) parts.push('--autosquash');
      if ($('autoStash').checked) parts.push('--autostash');
      if ($('ontoInput').value.trim()) parts.push('--onto', $('ontoInput').value.trim());
      parts.push($('targetSel').value);
      $('cmdPreview').textContent = parts.join(' ');
    }

    ['interactive', 'autoStash', 'rebaseMerges', 'autoSquash', 'targetSel', 'ontoInput'].forEach((id) => {
      $(id).addEventListener('change', updatePreview);
      $(id).addEventListener('input', updatePreview);
    });

    $('cancelBtn').onclick = () => vscode.postMessage({ type: 'cancel' });
    $('rebaseBtn').onclick = () => vscode.postMessage({
      type: 'rebase',
      target: $('targetSel').value,
      interactive: $('interactive').checked,
      opts: {
        onto: $('ontoInput').value.trim(),
        rebaseMerges: $('rebaseMerges').checked,
        autoSquash: $('autoSquash').checked,
        autoStash: $('autoStash').checked,
      },
    });
    updatePreview();
  </script>
</body>
</html>`;

    panel.webview.onDidReceiveMessage(async (msg) => {
      try {
        if (msg.type === 'cancel') {
          panel.dispose();
          return;
        }
        if (msg.type === 'rebase') {
          const target = String(msg.target ?? '');
          const interactive = Boolean(msg.interactive);
          const opts = (msg.opts ?? {}) as RebaseOptions;
          panel.dispose();

          if (interactive) {
            await InteractiveRebasePanel.open(git, target, onDidMutate);
            return;
          }

          const out = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `PyGit: Rebasing onto ${target}…` },
            () => git.rebaseWithOptions(target, opts)
          );
          await onDidMutate();
          if (out.startsWith('CONFLICTS:')) {
            vscode.window.showWarningMessage(`PyGit: Rebase paused with conflicts. Opening 3-Pane Merge Resolver.`);
            await MergeEditorPanel.openConflictsOverview(git, onDidMutate);
          } else {
            vscode.window.showInformationMessage(`PyGit: ${out}`);
          }
        }
      } catch (err) {
        vscode.window.showErrorMessage(`PyGit Rebase failed: ${(err as Error).message}`);
      }
    });
  }
}
