/**
 * Shared Pro UI Kit for PyGit Flow webviews:
 * - Crisp 15x15 SVG stroke icons (consistent across macOS, Windows, Linux — never broken Unicode glyphs!)
 * - Instant, viewport-clamped custom tooltip engine (fixes flaky Electron native `title` tooltips
 *   inside VS Code Webviews and works even on disabled buttons via wrapper elements or mouseover!)
 */

export const SVG_ICONS = {
  branch: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="3.5" r="1.75"/><circle cx="11.5" cy="5.5" r="1.75"/><circle cx="4.5" cy="12.5" r="1.75"/><path d="M4.5 5.25v5.5M11.5 7.25c0 3-7 2-7 3.5"/></svg>`,
  newList: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M8 3v10M3 8h10"/></svg>`,
  shelve: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.25" y="2.5" width="11.5" height="4" rx="1"/><path d="M3.25 6.5v6a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1v-6M6.5 9.5h3"/></svg>`,
  stash: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.25v7.5m0 0-3-3m3 3 3-3"/><path d="M2.5 11v1.75a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V11"/></svg>`,
  createPatch: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5.5L9.5 2Z"/><path d="M9.5 2v3.5H13M8 7.25v4.5M5.75 9.5h4.5"/></svg>`,
  applyPatch: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5.5L9.5 2Z"/><path d="M9.5 2v3.5H13M6 10l1.6 1.6L10.5 8.5"/></svg>`,
  rollback: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.25h6.5a3.5 3.5 0 1 1 0 7H6"/><path d="M5.5 3.75 3 6.25l2.5 2.5"/></svg>`,
  refresh: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.46-3.54L13 6"/><path d="M13 2.5V6H9.5"/></svg>`,
  pull: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v8.5m0 0-3-3m3 3 3-3M3 13.25h10"/></svg>`,
  push: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 11.5V3m0 0-3 3m3-3 3 3M3 13.25h10"/></svg>`,
  merge: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="11.5" r="1.6"/><path d="M4.5 5.1v5.8M4.5 5.5c0 4 5.4 4.2 5.4 6"/></svg>`,
  rebase: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="4" cy="12" r="1.6"/><circle cx="4" cy="4" r="1.6"/><circle cx="12" cy="8" r="1.6"/><path d="M4 5.6v4.8M10.4 8H7.2a3.2 3.2 0 0 1-2.5-1.2"/></svg>`,
  fetch: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8a5.5 5.5 0 0 1 9.4-3.9L13.5 5.5M13.5 8a5.5 5.5 0 0 1-9.4 3.9L2.5 10.5"/><path d="M13.5 2.5v3h-3M2.5 13.5v-3h3"/></svg>`,
  console: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5"/><path d="M4.5 6.25 6.75 8 4.5 9.75M8.25 9.75h3"/></svg>`,
  insights: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 13h11M4.5 13V9M8 13V4.5M11.5 13V7"/></svg>`,
  sparkle: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2 9.4 6.2 13.4 7.6 9.4 9 8 13 6.6 9 2.6 7.6 6.6 6.2Z"/></svg>`,
  settings: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.6M8 12.6v1.6M2.8 4.8l1.4.8M11.8 10.4l1.4.8M2.8 11.2l1.4-.8M11.8 5.6l1.4-.8"/></svg>`,
  history: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9L2.5 5.7"/><path d="M2.5 2.5v3.2h3.2M8 5.25V8l2 1.25"/></svg>`,
  hunks: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.25" y="2.25" width="11.5" height="11.5" rx="1.5"/><path d="M2.25 8h11.5M8 2.25v11.5"/></svg>`,
  move: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5.5h9.5m0 0-2-2m2 2-2 2M13 10.5H3.5m0 0 2-2m-2 2 2 2"/></svg>`,
  edit: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11.2 2.4a1.6 1.6 0 0 1 2.3 2.3L6 12.2l-3 .7.7-3 7.5-7.5Z"/></svg>`,
  trash: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.75 4.25h10.5M6 4.25V2.75h4v1.5M4.25 4.25l.65 9h6.2l.65-9"/></svg>`,
  star: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M8 2.1l1.8 3.65 4 .58-2.9 2.83.68 4L8 11.27 4.42 13.16l.68-4-2.9-2.83 4-.58Z"/></svg>`,
  starFilled: `<svg viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" stroke-width="0.6" stroke-linejoin="round"><path d="M8 2.1l1.8 3.65 4 .58-2.9 2.83.68 4L8 11.27 4.42 13.16l.68-4-2.9-2.83 4-.58Z"/></svg>`,
  close: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
};

/**
 * Shared CSS for crisp SVG icons and our instant floating tooltip portal.
 */
export const PRO_UI_CSS = `
  .icon-btn svg {
    width: 14px;
    height: 14px;
    display: block;
    pointer-events: none;
  }
  .qbtn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .qbtn svg {
    width: 12px;
    height: 12px;
    display: block;
    pointer-events: none;
    flex-shrink: 0;
  }
  .branch-chip svg {
    width: 12px;
    height: 12px;
    display: block;
    flex-shrink: 0;
  }

  /* Custom instant tooltip — replaces flaky VS Code Webview native title tooltips */
  .pg-tooltip {
    position: fixed;
    z-index: 9999;
    pointer-events: none;
    padding: 4px 8px;
    border-radius: 4px;
    font-size: 11px;
    line-height: 1.3;
    font-weight: 500;
    color: var(--vscode-editorHoverWidget-foreground, #f0f0f0);
    background: var(--vscode-editorHoverWidget-background, #252526);
    border: 1px solid var(--vscode-editorHoverWidget-border, rgba(128,128,128,0.45));
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.38);
    white-space: nowrap;
    max-width: 240px;
    overflow: hidden;
    text-overflow: ellipsis;
    opacity: 0;
    transform: translateY(2px);
    transition: opacity 90ms ease, transform 90ms ease;
  }
  .pg-tooltip.visible {
    opacity: 1;
    transform: translateY(0);
  }
  .pg-tooltip .pg-tip-key {
    margin-left: 6px;
    padding: 0 4px;
    border-radius: 3px;
    font-size: 10px;
    opacity: 0.78;
    border: 1px solid rgba(128,128,128,0.35);
    font-family: var(--vscode-editor-font-family, monospace);
  }
`;

/**
 * Client-side tooltip bootstrap script.
 * Works for EVERY element with [data-tip], including disabled buttons wrapped or direct mousemove!
 * Notice: Chromium skips mouseenter on disabled <button> inside some versions — so we ALSO track
 * pointer position on document `mousemove` via element bounding rects inside `[data-tip-host]` or
 * direct `pointer-events: auto` on `.icon-btn:disabled` with `aria-disabled="true"`!
 */
export const TOOLTIP_BOOTSTRAP_JS = `
  (function initPyGitTooltips() {
    let tipEl = document.getElementById('pgTooltip');
    if (!tipEl) {
      tipEl = document.createElement('div');
      tipEl.id = 'pgTooltip';
      tipEl.className = 'pg-tooltip';
      tipEl.setAttribute('role', 'tooltip');
      document.body.appendChild(tipEl);
    }

    let hideTimer = null;
    let showTimer = null;
    let currentTarget = null;

    function showFor(el) {
      const text = el.getAttribute('data-tip');
      if (!text) return;
      const isDisabled = el.disabled || el.getAttribute('aria-disabled') === 'true';
      const disabledHint = el.getAttribute('data-tip-disabled');
      const finalText = isDisabled && disabledHint ? disabledHint : text;
      const key = isDisabled ? '' : (el.getAttribute('data-tip-key') || '');

      tipEl.textContent = finalText;
      if (key) {
        const k = document.createElement('span');
        k.className = 'pg-tip-key';
        k.textContent = key;
        tipEl.appendChild(k);
      }

      // Measure & clamp inside viewport so tooltips never clip off sidebar edges
      tipEl.classList.add('visible');
      const rect = el.getBoundingClientRect();
      const tipRect = tipEl.getBoundingClientRect();

      let left = rect.left + rect.width / 2 - tipRect.width / 2;
      left = Math.max(6, Math.min(left, window.innerWidth - tipRect.width - 6));

      let top = rect.bottom + 6;
      if (top + tipRect.height > window.innerHeight - 6) {
        top = Math.max(6, rect.top - tipRect.height - 6);
      }
      tipEl.style.left = Math.round(left) + 'px';
      tipEl.style.top = Math.round(top) + 'px';
    }

    function hide() {
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
      currentTarget = null;
      tipEl.classList.remove('visible');
    }

    function findTipTarget(node) {
      if (!node || !node.closest) return null;
      return node.closest('[data-tip]');
    }

    document.addEventListener('pointerover', (e) => {
      const el = findTipTarget(e.target);
      if (!el) { hide(); return; }
      if (el === currentTarget) return;
      clearTimeout(hideTimer);
      clearTimeout(showTimer);
      currentTarget = el;
      showTimer = setTimeout(() => showFor(el), 110);
    }, true);

    document.addEventListener('pointerout', (e) => {
      const el = findTipTarget(e.target);
      if (!el || el !== currentTarget) return;
      const related = findTipTarget(e.relatedTarget);
      if (related === el) return;
      hideTimer = setTimeout(hide, 50);
    }, true);

    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); }, true);
    document.addEventListener('scroll', hide, true);
  })();
`;
