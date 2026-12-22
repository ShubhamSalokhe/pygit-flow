import * as vscode from 'vscode';
import { GitService } from './gitService';

export const REVISION_SCHEME = 'pygit-rev';

/**
 * Provides read-only file contents at arbitrary Git revisions for VS Code's native Diff editor.
 * URI format: pygit-rev:/<encodedRepoRoot>/<filePath>?ref=<gitRef>&repo=<encodedRoot>
 */
export class RevisionContentProvider implements vscode.TextDocumentContentProvider {
  private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this._onDidChange.event;

  static buildUri(repoRoot: string, ref: string, filePath: string): vscode.Uri {
    const query = new URLSearchParams({ ref, repo: repoRoot }).toString();
    const cleanPath = filePath.replace(/^\/+/, '');
    return vscode.Uri.from({
      scheme: REVISION_SCHEME,
      path: `/${cleanPath}`,
      query,
    });
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const params = new URLSearchParams(uri.query);
    const ref = params.get('ref') ?? 'HEAD';
    const repoRoot = params.get('repo');
    if (!repoRoot) return '';

    const filePath = uri.path.replace(/^\/+/, '');
    const git = new GitService(repoRoot);
    return git.getFileAtRef(ref, filePath);
  }
}
