import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  buildSingleHunkPatch,
  extractGutterRanges,
  GutterRange,
  parseUnifiedDiff,
  ParsedFileDiff,
} from '../core/diffParser';
import { GitService } from '../git/gitService';

/**
 * Editor gutter line-change markers with navigation,
 * Stage Hunk, and Rollback Hunk commands right at the cursor.
 */
export class LineStatusProvider implements vscode.Disposable {
  private addDeco: vscode.TextEditorDecorationType;
  private modDeco: vscode.TextEditorDecorationType;
  private delDeco: vscode.TextEditorDecorationType;
  private cache = new Map<string, { parsed: ParsedFileDiff; ranges: GutterRange[] }>();
  private disposables: vscode.Disposable[] = [];
  private debounce?: NodeJS.Timeout;

  constructor(
    private readonly getGitForPath: (fsPath: string) => GitService | null,
    private readonly onDidMutate: () => Promise<void>
  ) {
    this.addDeco = vscode.window.createTextEditorDecorationType({
      isWholeLine: false,
      overviewRulerColor: '#2ea043',
      overviewRulerLane: vscode.OverviewRulerLane.Left,
      borderWidth: '0 0 0 3px',
      borderStyle: 'solid',
      borderColor: '#2ea043',
    });
    this.modDeco = vscode.window.createTextEditorDecorationType({
      isWholeLine: false,
      overviewRulerColor: '#388bfd',
      overviewRulerLane: vscode.OverviewRulerLane.Left,
      borderWidth: '0 0 0 3px',
      borderStyle: 'solid',
      borderColor: '#388bfd',
    });
    this.delDeco = vscode.window.createTextEditorDecorationType({
      isWholeLine: false,
      overviewRulerColor: '#e5534b',
      overviewRulerLane: vscode.OverviewRulerLane.Left,
      borderWidth: '0 0 2px 0',
      borderStyle: 'solid',
      borderColor: '#e5534b',
    });

    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((ed) => {
        if (ed) void this.refreshEditor(ed);
      }),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        const ed = vscode.window.visibleTextEditors.find(
          (e) => e.document.uri.toString() === doc.uri.toString()
        );
        if (ed) void this.refreshEditor(ed);
      }),
      vscode.workspace.onDidChangeTextDocument((e) => {
        const ed = vscode.window.visibleTextEditors.find(
          (v) => v.document.uri.toString() === e.document.uri.toString()
        );
        if (!ed) return;
        if (this.debounce) clearTimeout(this.debounce);
        this.debounce = setTimeout(() => void this.refreshEditor(ed), 450);
      })
    );
  }

  public async refreshAllVisible(): Promise<void> {
    for (const ed of vscode.window.visibleTextEditors) {
      await this.refreshEditor(ed);
    }
  }

  private isEnabled(): boolean {
    const mode = vscode.workspace
      .getConfiguration('pygit')
      .get<string>('lineStatusMarkers', 'on');
    return mode !== 'off';
  }

  public async refreshEditor(editor: vscode.TextEditor): Promise<void> {
    if (!this.isEnabled() || editor.document.uri.scheme !== 'file') {
      editor.setDecorations(this.addDeco, []);
      editor.setDecorations(this.modDeco, []);
      editor.setDecorations(this.delDeco, []);
      return;
    }

    const git = this.getGitForPath(editor.document.uri.fsPath);
    if (!git) return;

    const rel = path.relative(git.repoRoot, editor.document.uri.fsPath);
    if (rel.startsWith('..')) return;

    const diffText = await git.getFileDiff(rel, false);
    const parsed = parseUnifiedDiff(diffText);
    const ranges = extractGutterRanges(parsed);
    this.cache.set(editor.document.uri.toString(), { parsed, ranges });

    const adds: vscode.Range[] = [];
    const mods: vscode.Range[] = [];
    const dels: vscode.Range[] = [];

    for (const r of ranges) {
      if (r.startLine >= editor.document.lineCount) continue;
      const end = Math.min(r.endLine, editor.document.lineCount - 1);
      const range = new vscode.Range(r.startLine, 0, end, 0);
      if (r.kind === 'add') adds.push(range);
      else if (r.kind === 'delete') dels.push(range);
      else mods.push(range);
    }

    editor.setDecorations(this.addDeco, adds);
    editor.setDecorations(this.modDeco, mods);
    editor.setDecorations(this.delDeco, dels);
  }

  public navigateChange(direction: 'next' | 'prev'): void {
    const ed = vscode.window.activeTextEditor;
    if (!ed) return;
    const entry = this.cache.get(ed.document.uri.toString());
    if (!entry || entry.ranges.length === 0) {
      vscode.window.setStatusBarMessage('PyGit: No changes in this file', 2000);
      return;
    }

    const cur = ed.selection.active.line;
    const sorted = entry.ranges;
    let target: GutterRange | undefined;
    if (direction === 'next') {
      target = sorted.find((r) => r.startLine > cur) ?? sorted[0];
    } else {
      target = [...sorted].reverse().find((r) => r.endLine < cur) ?? sorted[sorted.length - 1];
    }

    if (target) {
      const pos = new vscode.Position(target.startLine, 0);
      ed.selection = new vscode.Selection(pos, pos);
      ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    }
  }

  public async actOnCurrentHunk(action: 'stage' | 'rollback'): Promise<void> {
    const ed = vscode.window.activeTextEditor;
    if (!ed || ed.document.uri.scheme !== 'file') return;
    const git = this.getGitForPath(ed.document.uri.fsPath);
    if (!git) return;

    await this.refreshEditor(ed);
    const entry = this.cache.get(ed.document.uri.toString());
    if (!entry || entry.ranges.length === 0) {
      vscode.window.showInformationMessage('PyGit: No unstaged hunks in this file.');
      return;
    }

    const cur = ed.selection.active.line;
    const found =
      entry.ranges.find((r) => cur >= r.startLine && cur <= r.endLine) ??
      entry.ranges.reduce((best, r) =>
        Math.abs(r.startLine - cur) < Math.abs(best.startLine - cur) ? r : best
      );

    const patch = buildSingleHunkPatch(entry.parsed, found.hunkIndex);
    if (action === 'rollback') {
      const confirm = await vscode.window.showWarningMessage(
        `Rollback change hunk around line ${found.startLine + 1}?`,
        { modal: true },
        'Rollback Hunk'
      );
      if (confirm !== 'Rollback Hunk') return;
      await git.applyPatchText(patch, true, false);
      vscode.window.setStatusBarMessage('PyGit: Rolled back hunk', 2000);
    } else {
      await git.applyPatchText(patch, false, true);
      vscode.window.setStatusBarMessage('PyGit: Staged hunk', 2000);
    }
    await this.refreshEditor(ed);
    await this.onDidMutate();
  }

  dispose(): void {
    if (this.debounce) clearTimeout(this.debounce);
    this.addDeco.dispose();
    this.modDeco.dispose();
    this.delDeco.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
