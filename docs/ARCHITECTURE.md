# PyGit Flow Architecture (`v4.0.0`)

`PyGit Flow` is a clean, self-contained VS Code Git suite designed around fast, safe, visual Git workflows—built exclusively on the VS Code Extension API and safe `execFile('git', ...)` subprocess wrappers.

---

## 1. Design Comparison

| Workflow | Default VS Code Git | `PyGit Flow` Approach |
| :--- | :--- | :--- |
| **Staging & Grouping** | Two-bucket (`Staged` / `Changes`) requiring manual `git add` | **Checkbox-first Changelists** stored in `workspaceState` + 1-step commit of checked and unversioned files |
| **Commit Flow** | Side-bar input + separate Pull/Push actions | Dedicated **Commit Panel** with **Amend**, **Sign-off**, **GPG Sign**, **History**, **Draft Assistant**, **Secret Scanner**, and **Commit & Push** |
| **History & Graph** | Basic timeline | **3-Pane Git Log** with Branches tree, SVG multi-lane graph, regex/author/date/path filters, multi-select, and inline diff preview |
| **Merge & Rebase** | Terminal or buried menus | Visual **Merge Dialog**, **Rebase Dialog**, **3-Pane Merge Conflict Resolver**, and **Interactive Rebase Editor** |
| **Saving WIP** | `git stash` only | Both **Shelf** (external patch JSON in `globalStorageUri`, tracked + untracked) and **Git Stash** |
| **Syncing** | Separate Fetch / Pull / Sync | **Pull Dialog**, **Update Project** (auto-stash), and **Push Commits Review Dialog** |
| **Safety & Insights** | Manual checks | **Secret Leak Scanner**, **Protected Branch Guardrails**, **Reflog Recovery**, and **Insights & Hotspots Dashboard** |

---

## 2. Core Subsystem Architecture

```mermaid
flowchart TD
    UI["VS Code UI Layer"]
    CW["Commit Webview\n(Changelists, Shelf, Stash, Pro Composer)"]
    LW["Git Log Webview\n(Branches, SVG Graph, Filters, Details)"]
    DLG["Visual Dialogs\n(Merge, Rebase, Pull, Push, 3-Pane Merge, Interactive Rebase)"]
    INS["Insights & Recovery\n(Hotspots, Contributors, Reflog, Git Console)"]
    ED["Editor Integrations\n(Blame Annotate, Line Status Markers, Hunks)"]

    SVC["GitService + GitCommandLog\n(Safe execFile wrapper, multi-repo discovery)"]
    CORE["Pure Core Modules (Unit Tested)"]
    GIT["Local git CLI"]

    UI --> CW & LW & DLG & INS & ED
    CW & LW & DLG & INS & ED --> SVC
    SVC --> CORE
    SVC --> GIT
```

---

## 3. Key Implementation Choices

- **Workspace-clean Changelists**: Persisted inside `context.workspaceState` keyed per repository root so tracking files never dirties `git status`.
- **Deterministic Multi-Lane SVG Graph**: Topological lane allocator (`src/core/graphLayout.ts`) with eager lane collapse and crisp inline SVG Bezier curves.
- **Cross-Platform Interactive Rebase**: Uses temporary Node scripts passed via `GIT_SEQUENCE_EDITOR` and `GIT_EDITOR` so `pick`/`reword`/`squash`/`fixup`/`drop` run cleanly without terminal editors.
- **Safe Command Execution**: Always invokes `execFile('git', args)` with `GIT_TERMINAL_PROMPT=0` and commit messages piped via stdin (`-F -`).
- **Instant Webview Tooltips & Inline SVGs**: Custom viewport-clamped `data-tip` tooltip engine (`src/views/uiKit.ts`) replaces unreliable native HTML `title` tooltips in Electron Webviews, including on `aria-disabled` buttons.
