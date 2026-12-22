import * as crypto from 'node:crypto';

export function getNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

/**
 * Shared high-craft CSS variables & base reset that naturally adapt
 * to every VS Code light, dark, and high-contrast theme.
 */
export const SHARED_WEBVIEW_CSS = `
  :root {
    --pg-border: var(--vscode-panel-border, rgba(128,128,128,0.22));
    --pg-hover: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14));
    --pg-active: var(--vscode-list-activeSelectionBackground, rgba(9,71,113,0.7));
    --pg-active-fg: var(--vscode-list-activeSelectionForeground, #fff);
    --pg-muted: var(--vscode-descriptionForeground, #8b949e);
    --pg-accent: var(--vscode-button-background, #0e639c);
    --pg-accent-fg: var(--vscode-button-foreground, #fff);
    --pg-accent-hover: var(--vscode-button-hoverBackground, #1177bb);
    --pg-secondary-bg: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.22));
    --pg-secondary-fg: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
    --pg-input-bg: var(--vscode-input-background, rgba(0,0,0,0.2));
    --pg-input-fg: var(--vscode-input-foreground, var(--vscode-foreground));
    --pg-input-border: var(--vscode-input-border, rgba(128,128,128,0.3));
    --pg-badge-bg: var(--vscode-badge-background, #4d4d4d);
    --pg-badge-fg: var(--vscode-badge-foreground, #fff);
    --pg-added: var(--vscode-gitDecoration-addedResourceForeground, #73c991);
    --pg-modified: var(--vscode-gitDecoration-modifiedResourceForeground, #e2c08d);
    --pg-deleted: var(--vscode-gitDecoration-deletedResourceForeground, #c74e39);
    --pg-untracked: var(--vscode-gitDecoration-untrackedResourceForeground, #73c991);
    --pg-conflict: var(--vscode-gitDecoration-conflictingResourceForeground, #e4676b);
    --pg-radius: 4px;
  }

  * {
    box-sizing: border-box;
  }

  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    width: 100%;
    overflow: hidden;
    font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
    font-size: var(--vscode-font-size, 12px);
    color: var(--vscode-foreground);
    background: transparent;
  }

  button {
    font-family: inherit;
    font-size: inherit;
    color: inherit;
    background: transparent;
    border: none;
    cursor: pointer;
    padding: 0;
  }

  button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .btn-primary {
    background: var(--pg-accent);
    color: var(--pg-accent-fg);
    border-radius: var(--pg-radius);
    padding: 5px 10px;
    font-weight: 500;
    white-space: nowrap;
  }
  .btn-primary:hover:not(:disabled) {
    background: var(--pg-accent-hover);
  }

  .btn-secondary {
    background: var(--pg-secondary-bg);
    color: var(--pg-secondary-fg);
    border-radius: var(--pg-radius);
    padding: 5px 10px;
    font-weight: 500;
    white-space: nowrap;
  }
  .btn-secondary:hover:not(:disabled) {
    filter: brightness(1.12);
  }

  .btn-danger {
    background: rgba(199, 78, 57, 0.22);
    color: var(--pg-conflict);
    border: 1px solid rgba(199, 78, 57, 0.4);
    border-radius: var(--pg-radius);
    padding: 4px 8px;
    font-weight: 500;
  }
  .btn-danger:hover:not(:disabled) {
    background: rgba(199, 78, 57, 0.35);
  }

  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: var(--pg-radius);
    color: var(--vscode-icon-foreground, var(--vscode-foreground));
    opacity: 0.82;
  }
  .icon-btn:hover:not(:disabled) {
    background: var(--pg-hover);
    opacity: 1;
  }

  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 24px 16px;
    color: var(--pg-muted);
    gap: 8px;
  }

  .status-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 14px;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.02em;
    flex-shrink: 0;
  }
  .st-M { color: var(--pg-modified); }
  .st-A { color: var(--pg-added); }
  .st-D { color: var(--pg-deleted); }
  .st-R, .st-C { color: #75beff; }
  .st-U, .st-\\? { color: var(--pg-untracked); }
  .st-conflict { color: var(--pg-conflict); }

  ::-webkit-scrollbar {
    width: 8px;
    height: 8px;
  }
  ::-webkit-scrollbar-thumb {
    background: var(--vscode-scrollbarSlider-background, rgba(128,128,128,0.3));
    border-radius: 4px;
  }
  ::-webkit-scrollbar-thumb:hover {
    background: var(--vscode-scrollbarSlider-hoverBackground, rgba(128,128,128,0.5));
  }
`;

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
