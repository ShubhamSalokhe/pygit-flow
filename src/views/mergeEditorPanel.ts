import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  assembleMergedContent,
  hasConflictMarkers,
  parseConflictSegments,
  suggestSimpleResolution,
} from '../core/conflictParser';
import { ConflictChunkResolution, ConflictSegment } from '../core/types';
import { GitService } from '../git/gitService';
import { getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

/**
 * 3-pane visual Merge Conflict Resolver:
 * Left = Yours (HEAD/Current) | Center = Editable Result | Right = Theirs (Incoming)
 * Supports per-chunk arrows, Apply Non-Conflicting, Accept Both, Ignore,
 * freehand editing of the result, and Save & Next Conflict.
 */
export class MergeEditorPanel {
  public static async openConflictsOverview(
    git: GitService,
    onDidMutate: () => Promise<void>
  ): Promise<void> {
    const status = await git.getStatus();
    const conflicts = status.changes.filter((c) => c.conflicted);
    if (conflicts.length === 0) {
      vscode.window.showInformationMessage('PyGit: No unresolved conflicts in this repository.');
      return;
    }

    const pick = await vscode.window.showQuickPick(
      conflicts.map((c) => ({
        label: `$(warning) ${path.basename(c.path)}`,
        description: path.dirname(c.path) === '.' ? '' : path.dirname(c.path),
        detail: 'Open in PyGit 3-Pane Merge Conflict Resolver',
        filePath: c.path,
      })),
      {
        title: `Merge Conflicts (${conflicts.length} file${conflicts.length === 1 ? '' : 's'})`,
        placeHolder: 'Select a conflicted file to resolve…',
      }
    );
    if (!pick) return;
    await MergeEditorPanel.open(git, pick.filePath, onDidMutate);
  }

  public static async open(
    git: GitService,
    filePath: string,
    onDidMutate: () => Promise<void>
  ): Promise<void> {
    const panel = vscode.window.createWebviewPanel(
      'pygit.mergeEditor',
      `Merge: ${path.basename(filePath)}`,
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true }
    );

    const stages = await git.getConflictStages(filePath);
    const eol: '\n' | '\r\n' = stages.working.includes('\r\n') ? '\r\n' : '\n';
    const segments: ConflictSegment[] = parseConflictSegments(stages.working);
    const status = await git.getStatus();
    const remainingConflicts = status.changes.filter((c) => c.conflicted && c.path !== filePath);

    panel.webview.html = MergeEditorPanel.getHtml(
      panel.webview,
      filePath,
      segments,
      eol,
      remainingConflicts.length
    );

    panel.webview.onDidReceiveMessage(async (msg) => {
      try {
        if (msg.type === 'save') {
          const content = String(msg.content ?? '');
          const openNext = Boolean(msg.openNext);
          if (hasConflictMarkers(content)) {
            const proceed = await vscode.window.showWarningMessage(
              'Result still contains Git conflict markers (<<<<<<< / ======= / >>>>>>>). Save anyway?',
              { modal: true },
              'Save Anyway'
            );
            if (proceed !== 'Save Anyway') return;
          }
          await git.markConflictResolved(filePath, content);
          vscode.window.showInformationMessage(`PyGit: Resolved and staged ${filePath}.`);
          await onDidMutate();
          panel.dispose();

          if (openNext) {
            const updated = await git.getStatus();
            const nextFile = updated.changes.find((c) => c.conflicted);
            if (nextFile) {
              await MergeEditorPanel.open(git, nextFile.path, onDidMutate);
            } else {
              vscode.window.showInformationMessage(
                'PyGit: All conflicts resolved! Click Continue in the Commit panel to finish.'
              );
            }
          }
        } else if (msg.type === 'acceptFileSide') {
          const side = msg.side === 'theirs' ? 'theirs' : 'ours';
          await git.acceptConflictSide(filePath, side);
          vscode.window.showInformationMessage(`PyGit: Accepted ${side} for ${filePath}.`);
          await onDidMutate();
          panel.dispose();
        } else if (msg.type === 'openRaw') {
          await vscode.commands.executeCommand(
            'vscode.open',
            vscode.Uri.file(path.join(git.repoRoot, filePath))
          );
        }
      } catch (err) {
        vscode.window.showErrorMessage(`PyGit Merge: ${(err as Error).message}`);
      }
    });
  }

  private static getHtml(
    webview: vscode.Webview,
    filePath: string,
    segments: ConflictSegment[],
    eol: '\n' | '\r\n',
    otherConflictCount: number
  ): string {
    const nonce = getNonce();
    const initialResolutions: Record<string, ConflictChunkResolution> = {};
    const autoCount = segments.filter((s) => s.kind === 'conflict' && suggestSimpleResolution(s) !== null).length;
    const totalConflicts = segments.filter((s) => s.kind === 'conflict').length;
    const initialMerged = assembleMergedContent(segments, initialResolutions, eol);

    const payloadJson = JSON.stringify({
      filePath,
      segments,
      eol,
      otherConflictCount,
      autoCount,
      totalConflicts,
      initialMerged,
    }).replace(/</g, '\\u003c');

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <title>Merge Conflict Resolver</title>
  <style>
    ${SHARED_WEBVIEW_CSS}
    .app { display: flex; flex-direction: column; height: 100vh; }

    .top-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 14px;
      border-bottom: 1px solid var(--pg-border);
      background: var(--vscode-editorGroupHeader-tabsBackground, rgba(128,128,128,0.06));
      gap: 10px;
      flex-wrap: wrap;
    }
    .title-wrap { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .file-title {
      font-weight: 600;
      font-size: 13px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .counter-pill {
      padding: 2px 8px;
      border-radius: 10px;
      font-size: 11px;
      font-weight: 600;
    }
    .pill-warn { background: rgba(228, 103, 107, 0.2); color: var(--pg-conflict); }
    .pill-ok { background: rgba(46, 160, 67, 0.22); color: var(--pg-added); }

    .top-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

    .panes-hdr {
      display: grid;
      grid-template-columns: 1fr 1.15fr 1fr;
      border-bottom: 1px solid var(--pg-border);
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--pg-muted);
      background: rgba(128,128,128,0.04);
      flex-shrink: 0;
    }
    .panes-hdr > div { padding: 5px 10px; border-right: 1px solid var(--pg-border); }
    .panes-hdr > div:last-child { border-right: none; }

    .chunks-scroll {
      flex: 1;
      overflow-y: auto;
      font-family: var(--vscode-editor-font-family, 'SFMono-Regular', Consolas, monospace);
      font-size: 12px;
      line-height: 1.45;
    }

    .grid-row {
      display: grid;
      grid-template-columns: 1fr 1.15fr 1fr;
      border-bottom: 1px solid rgba(128,128,128,0.12);
    }
    .cell {
      padding: 4px 8px;
      border-right: 1px solid var(--pg-border);
      white-space: pre-wrap;
      word-break: break-word;
      min-width: 0;
    }
    .cell:last-child { border-right: none; }
    .cell-common {
      opacity: 0.72;
      background: transparent;
    }
    .cell-ours {
      background: rgba(46, 160, 67, 0.11);
    }
    .cell-theirs {
      background: rgba(56, 139, 253, 0.12);
    }
    .cell-result-unresolved {
      background: rgba(228, 103, 107, 0.12);
    }
    .cell-result-resolved {
      background: rgba(115, 201, 145, 0.09);
    }

    .conflict-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 10px;
      background: rgba(228, 103, 107, 0.16);
      border-top: 1px solid rgba(228, 103, 107, 0.35);
      border-bottom: 1px solid rgba(228, 103, 107, 0.25);
      font-family: var(--vscode-font-family, sans-serif);
      font-size: 11px;
      gap: 6px;
      flex-wrap: wrap;
    }
    .conflict-bar.resolved {
      background: rgba(46, 160, 67, 0.14);
      border-color: rgba(46, 160, 67, 0.35);
    }
    .cbar-btns { display: flex; gap: 4px; flex-wrap: wrap; }
    .cbtn {
      padding: 2px 7px;
      border-radius: 3px;
      background: var(--pg-secondary-bg);
      color: var(--pg-secondary-fg);
      font-size: 11px;
      font-weight: 500;
    }
    .cbtn:hover { filter: brightness(1.16); }
    .cbtn.active { background: var(--pg-accent); color: var(--pg-accent-fg); }

    textarea.chunk-editor {
      width: 100%;
      min-height: 44px;
      background: var(--pg-input-bg);
      color: var(--pg-input-fg);
      border: 1px solid var(--pg-input-border);
      border-radius: 3px;
      padding: 4px 6px;
      font-family: inherit;
      font-size: inherit;
      line-height: inherit;
      resize: vertical;
      outline: none;
    }
    textarea.chunk-editor:focus {
      border-color: var(--vscode-focusBorder, var(--pg-accent));
    }

    .bottom-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 14px;
      border-top: 1px solid var(--pg-border);
      background: var(--vscode-editorGroupHeader-tabsBackground, rgba(128,128,128,0.06));
      gap: 10px;
      flex-shrink: 0;
    }
    .muted-hint { color: var(--pg-muted); font-size: 11px; }
  </style>
</head>
<body>
  <div class="app">
    <div class="top-bar">
      <div class="title-wrap">
        <span class="file-title" id="fileTitle"></span>
        <span class="counter-pill pill-warn" id="statusPill"></span>
      </div>
      <div class="top-actions">
        <button class="btn-secondary" id="applySimpleBtn" title="Auto-resolve identical or ancestor-unchanged conflicts">✦ Apply Non-Conflicting</button>
        <button class="btn-secondary" id="allOursBtn">Accept All Yours »</button>
        <button class="btn-secondary" id="allTheirsBtn">« Accept All Theirs</button>
        <button class="btn-secondary" id="rawBtn" title="Open raw file in editor">Raw File</button>
      </div>
    </div>

    <div class="panes-hdr">
      <div>Yours (Current / HEAD)</div>
      <div>Merged Result (Editable)</div>
      <div>Theirs (Incoming)</div>
    </div>

    <div class="chunks-scroll" id="chunksRoot"></div>

    <div class="bottom-bar">
      <span class="muted-hint" id="otherHint"></span>
      <div style="display:flex; gap:8px;">
        <button class="btn-secondary" id="saveBtn">Mark Resolved &amp; Stage</button>
        <button class="btn-primary" id="saveNextBtn">Accept &amp; Next Conflict</button>
      </div>
    </div>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const DATA = ${payloadJson};
    const resolutions = {};
    const customTexts = {};

    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    function chunkResultLines(seg) {
      if (Object.prototype.hasOwnProperty.call(customTexts, seg.id)) {
        return customTexts[seg.id].split('\\n');
      }
      const r = resolutions[seg.id] || 'unresolved';
      if (r === 'ours') return seg.oursLines;
      if (r === 'theirs') return seg.theirsLines;
      if (r === 'both-ours-first') return [...seg.oursLines, ...seg.theirsLines];
      if (r === 'both-theirs-first') return [...seg.theirsLines, ...seg.oursLines];
      if (r === 'ignore') return [];
      return [];
    }

    function assembleFinal() {
      const out = [];
      for (const seg of DATA.segments) {
        if (seg.kind === 'common') {
          out.push(...seg.lines);
        } else {
          const r = resolutions[seg.id] || 'unresolved';
          if (r === 'unresolved' && !Object.prototype.hasOwnProperty.call(customTexts, seg.id)) {
            out.push('<<<<<<< ' + seg.oursLabel, ...seg.oursLines, '=======', ...seg.theirsLines, '>>>>>>> ' + seg.theirsLabel);
          } else {
            out.push(...chunkResultLines(seg));
          }
        }
      }
      return out.join(DATA.eol);
    }

    function isSimple(seg) {
      const o = seg.oursLines.join('\\n');
      const t = seg.theirsLines.join('\\n');
      if (o === t) return 'ours';
      if (seg.baseLines.length > 0) {
        const b = seg.baseLines.join('\\n');
        if (o === b && t !== b) return 'theirs';
        if (t === b && o !== b) return 'ours';
      }
      return null;
    }

    function render() {
      $('fileTitle').textContent = DATA.filePath;
      const conflicts = DATA.segments.filter((s) => s.kind === 'conflict');
      const unresolvedCount = conflicts.filter((s) => {
        const hasCustom = Object.prototype.hasOwnProperty.call(customTexts, s.id);
        return !hasCustom && (!resolutions[s.id] || resolutions[s.id] === 'unresolved');
      }).length;

      const pill = $('statusPill');
      if (conflicts.length === 0) {
        pill.textContent = 'No conflict markers found';
        pill.className = 'counter-pill pill-ok';
      } else if (unresolvedCount === 0) {
        pill.textContent = 'All ' + conflicts.length + ' conflict(s) resolved';
        pill.className = 'counter-pill pill-ok';
      } else {
        pill.textContent = unresolvedCount + ' of ' + conflicts.length + ' unresolved';
        pill.className = 'counter-pill pill-warn';
      }

      $('otherHint').textContent = DATA.otherConflictCount > 0
        ? DATA.otherConflictCount + ' other conflicted file(s) remaining'
        : 'Last conflicted file in this repository';
      $('saveNextBtn').style.display = DATA.otherConflictCount > 0 ? 'inline-block' : 'none';
      $('applySimpleBtn').disabled = DATA.autoCount === 0;

      let html = '';
      for (const seg of DATA.segments) {
        if (seg.kind === 'common') {
          const txt = esc(seg.lines.join('\\n'));
          html += \`
            <div class="grid-row">
              <div class="cell cell-common">\${txt}</div>
              <div class="cell cell-common">\${txt}</div>
              <div class="cell cell-common">\${txt}</div>
            </div>
          \`;
        } else {
          const res = resolutions[seg.id] || 'unresolved';
          const isResolved = res !== 'unresolved' || Object.prototype.hasOwnProperty.call(customTexts, seg.id);
          const resultText = isResolved ? chunkResultLines(seg).join('\\n') : '';
          const active = (k) => (res === k && !Object.prototype.hasOwnProperty.call(customTexts, seg.id) ? 'active' : '');

          html += \`
            <div class="conflict-bar \${isResolved ? 'resolved' : ''}">
              <span><strong>\${isResolved ? '✓ Resolved' : '⚠ Conflict'}</strong> (\${esc(seg.oursLabel)} ↔ \${esc(seg.theirsLabel)})</span>
              <div class="cbar-btns">
                <button class="cbtn \${active('ours')}" data-res="ours" data-id="\${seg.id}">» Yours</button>
                <button class="cbtn \${active('theirs')}" data-res="theirs" data-id="\${seg.id}">« Theirs</button>
                <button class="cbtn \${active('both-ours-first')}" data-res="both-ours-first" data-id="\${seg.id}">Both (Y→T)</button>
                <button class="cbtn \${active('both-theirs-first')}" data-res="both-theirs-first" data-id="\${seg.id}">Both (T→Y)</button>
                <button class="cbtn \${active('ignore')}" data-res="ignore" data-id="\${seg.id}">× Drop</button>
              </div>
            </div>
            <div class="grid-row">
              <div class="cell cell-ours">\${esc(seg.oursLines.join('\\n')) || '<span style="opacity:.4">(empty)</span>'}</div>
              <div class="cell \${isResolved ? 'cell-result-resolved' : 'cell-result-unresolved'}">
                <textarea class="chunk-editor" data-edit="\${seg.id}" placeholder="Choose an arrow above or type merged code directly…">\${esc(resultText)}</textarea>
              </div>
              <div class="cell cell-theirs">\${esc(seg.theirsLines.join('\\n')) || '<span style="opacity:.4">(empty)</span>'}</div>
            </div>
          \`;
        }
      }

      $('chunksRoot').innerHTML = html;
    }

    $('chunksRoot').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-res]');
      if (!btn) return;
      const id = btn.dataset.id;
      resolutions[id] = btn.dataset.res;
      delete customTexts[id];
      render();
    });

    $('chunksRoot').addEventListener('input', (e) => {
      const ta = e.target.closest('textarea[data-edit]');
      if (!ta) return;
      const id = ta.dataset.edit;
      customTexts[id] = ta.value;
      resolutions[id] = 'ours';
    });

    $('applySimpleBtn').onclick = () => {
      for (const seg of DATA.segments) {
        if (seg.kind !== 'conflict') continue;
        const s = isSimple(seg);
        if (s) {
          resolutions[seg.id] = s;
          delete customTexts[seg.id];
        }
      }
      render();
    };

    $('allOursBtn').onclick = () => {
      vscode.postMessage({ type: 'acceptFileSide', side: 'ours' });
    };
    $('allTheirsBtn').onclick = () => {
      vscode.postMessage({ type: 'acceptFileSide', side: 'theirs' });
    };
    $('rawBtn').onclick = () => vscode.postMessage({ type: 'openRaw' });
    $('saveBtn').onclick = () => vscode.postMessage({ type: 'save', content: assembleFinal(), openNext: false });
    $('saveNextBtn').onclick = () => vscode.postMessage({ type: 'save', content: assembleFinal(), openNext: true });

    render();
  </script>
</body>
</html>`;
  }
}
