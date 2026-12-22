import * as path from 'node:path';
import * as vscode from 'vscode';
import { GitService } from '../git/gitService';

const AGE_COLORS = [
  'rgba(46, 160, 67, 0.28)',  // very recent (< 1d)
  'rgba(56, 139, 253, 0.25)', // recent (< 7d)
  'rgba(163, 113, 247, 0.22)',// last month (< 30d)
  'rgba(210, 153, 34, 0.18)', // last quarter (< 90d)
  'rgba(139, 148, 158, 0.14)',// older
];

function ageColor(unixSeconds: number): string {
  const ageDays = (Date.now() / 1000 - unixSeconds) / 86400;
  if (ageDays < 1) return AGE_COLORS[0];
  if (ageDays < 7) return AGE_COLORS[1];
  if (ageDays < 30) return AGE_COLORS[2];
  if (ageDays < 90) return AGE_COLORS[3];
  return AGE_COLORS[4];
}

function formatShortDate(unixSeconds: number): string {
  if (!unixSeconds) return 'unknown';
  const d = new Date(unixSeconds * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function truncateAuthor(name: string, max = 14): string {
  return name.length <= max ? name.padEnd(max, ' ') : name.slice(0, max - 1) + '…';
}

/**
 * Toggleable "Annotate with Git Blame" provider.
 * Renders compact author/date/hash chips before each line with age-coded backgrounds
 * and full hover cards with commit metadata.
 */
export class AnnotateProvider implements vscode.Disposable {
  private activeUris = new Set<string>();
  private decorationType: vscode.TextEditorDecorationType;
  private disposables: vscode.Disposable[] = [];

  constructor(private readonly getGit: () => GitService | null) {
    this.decorationType = vscode.window.createTextEditorDecorationType({});
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor && this.activeUris.has(editor.document.uri.toString())) {
          void this.renderEditor(editor);
        }
      }),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (!this.activeUris.has(doc.uri.toString())) return;
        const editor = vscode.window.visibleTextEditors.find(
          (e) => e.document.uri.toString() === doc.uri.toString()
        );
        if (editor) void this.renderEditor(editor);
      })
    );
  }

  public async toggle(editor?: vscode.TextEditor): Promise<void> {
    const target = editor ?? vscode.window.activeTextEditor;
    if (!target) {
      vscode.window.showInformationMessage('PyGit: Open a file to toggle Git Annotate.');
      return;
    }

    const key = target.document.uri.toString();
    if (this.activeUris.has(key)) {
      this.activeUris.delete(key);
      target.setDecorations(this.decorationType, []);
      vscode.window.setStatusBarMessage('PyGit: Git Annotate hidden', 2000);
      return;
    }

    this.activeUris.add(key);
    await this.renderEditor(target);
  }

  private async renderEditor(editor: vscode.TextEditor): Promise<void> {
    const git = this.getGit();
    if (!git || editor.document.uri.scheme !== 'file') return;

    const relPath = path.relative(git.repoRoot, editor.document.uri.fsPath);
    if (relPath.startsWith('..')) {
      vscode.window.showInformationMessage('PyGit: File is outside the active Git repository.');
      return;
    }

    const lines = await git.getBlame(relPath);
    if (lines.length === 0) {
      vscode.window.showInformationMessage('PyGit: No Git blame history found for this file.');
      this.activeUris.delete(editor.document.uri.toString());
      return;
    }

    const detailed =
      vscode.workspace.getConfiguration('pygit').get<string>('blameFormat', 'compact') ===
      'detailed';

    let prevHash = '';
    const decorations: vscode.DecorationOptions[] = [];

    for (const info of lines) {
      const lineIdx = info.line - 1;
      if (lineIdx < 0 || lineIdx >= editor.document.lineCount) continue;

      const sameBlock = info.hash === prevHash;
      prevHash = info.hash;

      const isUncommitted = /^0+$/.test(info.hash);
      const author = isUncommitted ? 'Not Committed' : truncateAuthor(info.author, 13);
      const dateStr = isUncommitted ? '          ' : formatShortDate(info.authorTime);
      const label = sameBlock
        ? ' '.repeat(detailed ? 35 : 26)
        : detailed
        ? `${info.shortHash} ${dateStr} ${author}`
        : `${dateStr} ${author}`;

      const md = new vscode.MarkdownString();
      md.isTrusted = false;
      if (isUncommitted) {
        md.appendMarkdown('**Uncommitted local change**');
      } else {
        md.appendMarkdown(
          `**${info.summary || '(no message)'}**\n\n` +
            `\`${info.shortHash}\` · **${info.author}** (${info.authorMail})\n\n` +
            `Date: ${formatShortDate(info.authorTime)}`
        );
      }

      decorations.push({
        range: new vscode.Range(lineIdx, 0, lineIdx, 0),
        hoverMessage: md,
        renderOptions: {
          before: {
            contentText: ` ${label} `,
            margin: '0 14px 0 0',
            backgroundColor: isUncommitted ? 'rgba(115, 201, 145, 0.22)' : ageColor(info.authorTime),
            color: new vscode.ThemeColor('editorLineNumber.foreground'),
            fontStyle: 'normal',
            textDecoration: 'none; font-family: var(--vscode-editor-font-family, monospace); font-size: 0.9em; border-right: 1px solid rgba(128,128,128,0.28); white-space: pre;',
          },
        },
      });
    }

    editor.setDecorations(this.decorationType, decorations);
  }

  dispose(): void {
    this.decorationType.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
