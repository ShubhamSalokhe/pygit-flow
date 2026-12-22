import * as vscode from 'vscode';
import { MergeOptions } from '../core/types';
import { GitService } from '../git/gitService';
import { MergeEditorPanel } from './mergeEditorPanel';
import { getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

/**
 * Visual Merge Dialog (`Git | Merge…`):
 * Select branch/tag to merge into current branch with full flags:
 * --no-ff, --ff-only, --squash, --no-commit, custom message, and -X strategy option.
 */
export class MergeDialogPanel {
  public static async open(
    git: GitService,
    onDidMutate: () => Promise<void>,
    preselectBranch?: string
  ): Promise<void> {
    const [status, branches] = await Promise.all([git.getStatus(), git.getBranches()]);
    const targets = branches
      .filter((b) => !b.isCurrent)
      .map((b) => ({ name: b.name, type: b.type, subject: b.lastCommitSubject }));

    if (targets.length === 0) {
      vscode.window.showInformationMessage('PyGit: No other branches or tags available to merge.');
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'pygit.mergeDialog',
      `Merge into ${status.branch}`,
      vscode.ViewColumn.Active,
      { enableScripts: true }
    );

    const nonce = getNonce();
    const payload = JSON.stringify({
      currentBranch: status.branch,
      targets,
      preselect: preselectBranch || targets[0].name,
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
    select, input[type="text"], textarea {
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
    .hint { font-size: 11px; color: var(--pg-muted); }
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
  <h2>Merge into <code id="curBr"></code></h2>
  <div class="sub">Combine changes from another branch or tag into your current branch.</div>

  <div class="field">
    <label class="lbl" for="targetSel">Branch / Tag to merge</label>
    <select id="targetSel"></select>
  </div>

  <div class="opts-grid">
    <label class="check"><input type="checkbox" id="noFf" /> <span><code>--no-ff</code> Always create merge commit</span></label>
    <label class="check"><input type="checkbox" id="ffOnly" /> <span><code>--ff-only</code> Fast-forward only</span></label>
    <label class="check"><input type="checkbox" id="squash" /> <span><code>--squash</code> Squash commits</span></label>
    <label class="check"><input type="checkbox" id="noCommit" /> <span><code>--no-commit</code> Don't auto-commit</span></label>
  </div>

  <div class="field">
    <label class="lbl" for="stratSel">Conflict Strategy Option (<code>-X</code>)</label>
    <select id="stratSel">
      <option value="">Default (prompt conflicts in 3-Pane Merge)</option>
      <option value="ours">ours — favor current branch hunks</option>
      <option value="theirs">theirs — favor incoming branch hunks</option>
      <option value="patience">patience — better diff alignment</option>
    </select>
  </div>

  <div class="field">
    <label class="lbl" for="msgInput">Custom Merge Commit Message (<code>-m</code>, optional)</label>
    <input type="text" id="msgInput" placeholder="Leave blank for Git's default merge message" />
  </div>

  <div class="preview" id="cmdPreview"></div>

  <div class="footer">
    <button class="btn-secondary" id="cancelBtn">Cancel</button>
    <button class="btn-primary" id="mergeBtn">Merge</button>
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
      const parts = ['git', 'merge'];
      if ($('noFf').checked) parts.push('--no-ff');
      else if ($('ffOnly').checked) parts.push('--ff-only');
      if ($('squash').checked) parts.push('--squash');
      if ($('noCommit').checked) parts.push('--no-commit');
      if ($('stratSel').value) parts.push('-X', $('stratSel').value);
      if ($('msgInput').value.trim() && !$('squash').checked) parts.push('-m', '"' + $('msgInput').value.trim() + '"');
      parts.push($('targetSel').value);
      $('cmdPreview').textContent = parts.join(' ');
    }

    $('noFf').onchange = () => { if ($('noFf').checked) $('ffOnly').checked = false; updatePreview(); };
    $('ffOnly').onchange = () => { if ($('ffOnly').checked) $('noFf').checked = false; updatePreview(); };
    ['squash', 'noCommit', 'stratSel', 'targetSel', 'msgInput'].forEach((id) => {
      $(id).addEventListener('change', updatePreview);
      $(id).addEventListener('input', updatePreview);
    });

    $('cancelBtn').onclick = () => vscode.postMessage({ type: 'cancel' });
    $('mergeBtn').onclick = () => vscode.postMessage({
      type: 'merge',
      branch: $('targetSel').value,
      opts: {
        noFf: $('noFf').checked,
        ffOnly: $('ffOnly').checked,
        squash: $('squash').checked,
        noCommit: $('noCommit').checked,
        strategyOption: $('stratSel').value,
        message: $('msgInput').value.trim(),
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
        if (msg.type === 'merge') {
          const branch = String(msg.branch ?? '');
          const opts = (msg.opts ?? {}) as MergeOptions;
          const out = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `PyGit: Merging ${branch}…` },
            () => git.mergeWithOptions(branch, opts)
          );
          panel.dispose();
          await onDidMutate();
          if (out.startsWith('CONFLICTS:')) {
            vscode.window.showWarningMessage(`PyGit: Merge paused with conflicts. Opening 3-Pane Merge Resolver.`);
            await MergeEditorPanel.openConflictsOverview(git, onDidMutate);
          } else {
            vscode.window.showInformationMessage(`PyGit: ${out}`);
          }
        }
      } catch (err) {
        vscode.window.showErrorMessage(`PyGit Merge failed: ${(err as Error).message}`);
      }
    });
  }
}
