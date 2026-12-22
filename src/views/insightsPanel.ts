import * as path from 'node:path';
import * as vscode from 'vscode';
import { RepoInsightsData } from '../core/repoInsights';
import { GitService } from '../git/gitService';
import { escapeHtml, getNonce, SHARED_WEBVIEW_CSS } from './webviewUtils';

/**
 * PyGit Pro — Repository Health & Insights Dashboard:
 * - 30-day commit activity bar chart (pure inline SVG)
 * - Top contributors leaderboard
 * - Code hotspots (most churned files — click to view file history!)
 * - Branch hygiene audit (stale > 30 days & one-click cleanup for merged branches)
 */
export class InsightsPanel {
  public static async open(
    git: GitService,
    onShowFileHistory: (relPath: string) => Promise<void>,
    onDidMutate: () => Promise<void>
  ): Promise<void> {
    const panel = vscode.window.createWebviewPanel(
      'pygit.insights',
      `Insights — ${path.basename(git.repoRoot)}`,
      vscode.ViewColumn.Active,
      { enableScripts: true }
    );

    const load = async (): Promise<void> => {
      const data = await git.getInsights(400);
      panel.webview.html = InsightsPanel.renderHtml(panel.webview, path.basename(git.repoRoot), data);
    };

    panel.webview.onDidReceiveMessage(async (msg) => {
      try {
        if (msg.type === 'refresh') {
          await load();
        } else if (msg.type === 'fileHistory') {
          await onShowFileHistory(String(msg.path ?? ''));
        } else if (msg.type === 'deleteMergedBranch') {
          const branch = String(msg.branch ?? '');
          if (!branch) return;
          const confirm = await vscode.window.showWarningMessage(
            `Delete merged local branch "${branch}"?`,
            { modal: true },
            'Delete Branch'
          );
          if (confirm !== 'Delete Branch') return;
          await git.deleteBranch(branch, false);
          await onDidMutate();
          await load();
        } else if (msg.type === 'cleanAllMerged') {
          const branches = Array.isArray(msg.branches) ? msg.branches.map(String) : [];
          if (branches.length === 0) return;
          const confirm = await vscode.window.showWarningMessage(
            `Delete ${branches.length} already-merged local branch(es)?`,
            { modal: true },
            'Clean Up'
          );
          if (confirm !== 'Clean Up') return;
          for (const b of branches) {
            await git.deleteBranch(b, false);
          }
          vscode.window.showInformationMessage(`PyGit Pro: Cleaned up ${branches.length} merged branch(es).`);
          await onDidMutate();
          await load();
        }
      } catch (err) {
        vscode.window.showErrorMessage(`PyGit Insights: ${(err as Error).message}`);
      }
    });

    await load();
  }

  private static renderSparkline(data: RepoInsightsData['activity30d']): string {
    const w = 600;
    const h = 92;
    const maxVal = Math.max(1, ...data.map((d) => d.count));
    const barW = (w - 8) / Math.max(1, data.length);
    const bars = data
      .map((d, i) => {
        const bh = Math.max(2, Math.round((d.count / maxVal) * (h - 22)));
        const x = (i * barW + 4).toFixed(1);
        const y = (h - 16 - bh).toFixed(1);
        const fill = d.count === 0 ? 'rgba(128,128,128,0.2)' : '#2ea043';
        return `<rect x="${x}" y="${y}" width="${Math.max(4, barW - 3).toFixed(1)}" height="${bh}" rx="2" fill="${fill}"><title>${escapeHtml(d.date)}: ${d.count} commit(s)</title></rect>`;
      })
      .join('');
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" xmlns="http://www.w3.org/2000/svg">${bars}
      <text x="4" y="${h - 2}" fill="var(--pg-muted)" font-size="10">${escapeHtml(data[0]?.date ?? '')}</text>
      <text x="${w - 4}" y="${h - 2}" fill="var(--pg-muted)" font-size="10" text-anchor="end">${escapeHtml(data[data.length - 1]?.date ?? '')} (peak: ${maxVal}/day)</text>
    </svg>`;
  }

  private static renderHtml(webview: vscode.Webview, repoName: string, data: RepoInsightsData): string {
    const nonce = getNonce();
    const total30 = data.activity30d.reduce((s, d) => s + d.count, 0);
    const maxHot = Math.max(1, ...data.hotspots.map((h) => h.changes));

    const contribHtml = data.contributors.length
      ? data.contributors
          .map(
            (c) => `
          <div class="bar-row">
            <div class="bar-label"><strong>${escapeHtml(c.name)}</strong> <span class="muted">(${c.commits} · ${c.sharePct}%)</span></div>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.max(3, c.sharePct)}%"></div></div>
            <div class="muted" style="font-size:10px; min-width:74px; text-align:right;">${escapeHtml(c.lastDate)}</div>
          </div>`
          )
          .join('')
      : '<div class="empty-state">No contributors found.</div>';

    const hotHtml = data.hotspots.length
      ? data.hotspots
          .map(
            (h) => `
          <div class="bar-row clickable" data-hist="${escapeHtml(h.path)}" title="Click to view file history">
            <div class="bar-label mono">${escapeHtml(h.path)}</div>
            <div class="bar-track"><div class="bar-fill hot" style="width:${Math.max(4, Math.round((h.changes / maxHot) * 100))}%"></div></div>
            <div class="muted" style="font-size:10.5px; min-width:56px; text-align:right;">${h.changes} edits</div>
          </div>`
          )
          .join('')
      : '<div class="empty-state">No churn data yet.</div>';

    const mergedHtml = data.mergedBranches.length
      ? `<div style="margin-bottom:8px; display:flex; justify-content:flex-end;">
           <button class="btn-secondary" id="cleanAllBtn">Clean All Merged (${data.mergedBranches.length})</button>
         </div>` +
        data.mergedBranches
          .map(
            (b) => `
          <div class="hygiene-row">
            <span class="mono">${escapeHtml(b)}</span>
            <button class="btn-danger" data-del="${escapeHtml(b)}" style="padding:2px 8px; font-size:11px;">Delete</button>
          </div>`
          )
          .join('')
      : '<div class="empty-state" style="padding:10px;">No merged branches waiting for cleanup.</div>';

    const staleHtml = data.staleBranches.length
      ? data.staleBranches
          .map(
            (b) => `
          <div class="hygiene-row">
            <span class="mono">${escapeHtml(b.name)}</span>
            <span class="muted">${b.ageDays}d old (${escapeHtml(b.lastDate)})</span>
          </div>`
          )
          .join('')
      : '<div class="empty-state" style="padding:10px;">No stale branches (&gt;30 days).</div>';

    const mergedJson = JSON.stringify(data.mergedBranches).replace(/</g, '\\u003c');

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    ${SHARED_WEBVIEW_CSS}
    body { padding: 18px 22px; overflow-y: auto; }
    .hdr { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; border-bottom: 1px solid var(--pg-border); padding-bottom: 10px; }
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 16px; }
    @media (max-width: 720px) { .kpis { grid-template-columns: repeat(2, 1fr); } }
    .kpi { border: 1px solid var(--pg-border); border-radius: 6px; padding: 10px 12px; background: rgba(128,128,128,0.05); }
    .kpi-val { font-size: 20px; font-weight: 700; }
    .kpi-lbl { font-size: 11px; color: var(--pg-muted); margin-top: 2px; }
    .card { border: 1px solid var(--pg-border); border-radius: 6px; padding: 12px 14px; margin-bottom: 14px; }
    .card h3 { margin: 0 0 10px; font-size: 12.5px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--pg-muted); }
    .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    @media (max-width: 820px) { .grid2 { grid-template-columns: 1fr; } }
    .bar-row { display: grid; grid-template-columns: 1.4fr 1fr auto; align-items: center; gap: 10px; padding: 5px 4px; border-bottom: 1px solid rgba(128,128,128,0.08); }
    .bar-row.clickable { cursor: pointer; }
    .bar-row.clickable:hover { background: var(--pg-hover); }
    .bar-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 11.5px; }
    .bar-track { height: 7px; border-radius: 4px; background: rgba(128,128,128,0.18); overflow: hidden; }
    .bar-fill { height: 100%; background: #388bfd; border-radius: 4px; }
    .bar-fill.hot { background: #e3b341; }
    .hygiene-row { display: flex; align-items: center; justify-content: space-between; padding: 5px 4px; border-bottom: 1px solid rgba(128,128,128,0.08); }
    .mono { font-family: var(--vscode-editor-font-family, monospace); font-size: 11.5px; }
    .muted { color: var(--pg-muted); }
  </style>
</head>
<body>
  <div class="hdr">
    <div>
      <h2 style="margin:0; font-size:16px;">Repository Insights &amp; Health — <code>${escapeHtml(repoName)}</code></h2>
      <div class="muted" style="font-size:11.5px; margin-top:2px;">Analyzed latest ${data.totalCommits} commits across all branches</div>
    </div>
    <button class="btn-secondary" id="refreshBtn">Refresh</button>
  </div>

  <div class="kpis">
    <div class="kpi"><div class="kpi-val">${total30}</div><div class="kpi-lbl">Commits (last 30d)</div></div>
    <div class="kpi"><div class="kpi-val">${data.contributors.length}</div><div class="kpi-lbl">Contributors</div></div>
    <div class="kpi"><div class="kpi-val">${data.mergedBranches.length}</div><div class="kpi-lbl">Merged Branches</div></div>
    <div class="kpi"><div class="kpi-val">${data.staleBranches.length}</div><div class="kpi-lbl">Stale (&gt;30d)</div></div>
  </div>

  <div class="card">
    <h3>30-Day Commit Activity</h3>
    ${InsightsPanel.renderSparkline(data.activity30d)}
  </div>

  <div class="grid2">
    <div class="card">
      <h3>Top Contributors</h3>
      ${contribHtml}
    </div>
    <div class="card">
      <h3>Code Hotspots (Most Churned Files)</h3>
      ${hotHtml}
    </div>
  </div>

  <div class="grid2">
    <div class="card">
      <h3>Merged Branches Ready to Clean Up</h3>
      ${mergedHtml}
    </div>
    <div class="card">
      <h3>Stale Branches (&gt; 30 days)</h3>
      ${staleHtml}
    </div>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const MERGED = ${mergedJson};
    document.getElementById('refreshBtn').onclick = () => vscode.postMessage({ type: 'refresh' });
    document.body.addEventListener('click', (e) => {
      const h = e.target.closest('[data-hist]');
      if (h) { vscode.postMessage({ type: 'fileHistory', path: h.dataset.hist }); return; }
      const d = e.target.closest('[data-del]');
      if (d) { vscode.postMessage({ type: 'deleteMergedBranch', branch: d.dataset.del }); return; }
    });
    const cleanAll = document.getElementById('cleanAllBtn');
    if (cleanAll) cleanAll.onclick = () => vscode.postMessage({ type: 'cleanAllMerged', branches: MERGED });
  </script>
</body>
</html>`;
  }
}
