# PyGit Flow v4.0.0 — All-in-One Visual Git Pro for VS Code

A complete, self-contained VS Code Git suite built cleanly on the VS Code Extension API and safe `execFile('git', ...)` wrappers—combining changelists, visual merge/rebase dialogs, a 3-pane conflict resolver, interactive rebase, Git insights, secret scanning, and instant hover tooltips.

## Feature Flows

### 1. Commit & Changelists Panel (`Alt+0` / `Cmd+0`)
- **Changelists**: Group edits into named lists (`Changes`, custom Active lists) stored cleanly in `workspaceState`.
- **1-Step Checkbox Commit**: Commit checked tracked or unversioned files without touching unchecked edits.
- **Quick Action Strip** (wraps cleanly on narrow sidebars): `Pull`, `Push`, `Merge`, `Rebase`, `Fetch`, `Insights`, `Console`.
- **Crisp SVG Toolbar + Instant Tooltips**: Custom viewport-clamped hover tooltips (`data-tip`) that work reliably in Electron Webviews—even on `aria-disabled` buttons.
- **Partial Commit / Hunks (`⊞`)**: Stage, unstage, or rollback individual hunks per file.
- **Shelf & Unshelf** (external patch storage for tracked + untracked files) + **Git Stash**.
- **Create / Apply Patch** (`.patch` / `.diff` with `--3way`).
- **Operation Banner**: Live controls for Merge, Rebase (`Continue` / `Skip` / `Abort`), Cherry-Pick, Revert, and Bisect (`Good` / `Bad` / `Skip` / `Reset`).

### 2. Pro Commit Composer & Safety Guardrails
- **Local Conventional Commit Assistant (`✦`)**: Drafts commit messages from checked files and `git diff` locally with zero API keys required.
- **Conventional Commit Chips** (`feat`, `fix`, `refactor`, `test`, `docs`, `chore`) + **live `0 / 72` subject counter** + **commit templates** (`pygit.commitTemplate`).
- **Secret & Credential Leak Scanner (ON by default)**: Scans tracked diffs *and* untracked new files for AWS keys, GitHub tokens, private keys, Google/OpenAI keys, Slack tokens, and hardcoded credentials.
- **Pre-Commit Checks**: Debugger/breakpoint detection, TODO/FIXME check, trailing whitespace trimmer, GPG sign (`-S`), and author override.
- **Protected Branch Guardrails**: Highlights branches matching `pygit.protectedBranches` and optionally confirms before committing directly (`pygit.warnOnProtectedBranch`).

### 3. Visual Merge, Rebase, Pull & Push Dialogs
- **Merge Dialog (`Ctrl+Alt+M` / `Cmd+Alt+M`)**: `--no-ff`, `--ff-only`, `--squash`, `--no-commit`, `-X ours/theirs/patience`, custom `-m`, live command preview.
- **3-Pane Visual Merge Conflict Resolver**: Left (`Yours`) | Center (`Editable Result`) | Right (`Theirs`) with **Apply Non-Conflicting**, per-chunk arrows, **Both**, **Drop**, and **Accept & Next Conflict**.
- **Rebase Dialog (`Ctrl+Alt+R` / `Cmd+Alt+R`)**: Branch/tag picker, optional `--onto`, `--interactive`, `--autostash`, `--rebase-merges`, `--autosquash`.
- **Interactive Rebase Editor**: Reorder commits Up/Down, set `Pick` / `Reword` / `Squash` / `Fixup` / `Drop` with automated cross-platform Node `GIT_SEQUENCE_EDITOR`.
- **Pull Dialog** & **Push Commits Review Dialog (`Ctrl+Alt+P` / `Cmd+Alt+P`)**: Review outgoing commits and files, target remote/branch, `--force-with-lease`, `--tags`, and **Push All up to Here…**.

### 4. 3-Pane Git Log Graph (`Alt+9` / `Cmd+9`) & Recovery
- **Branches Tree**: Prefix grouping (`feature/*`, `fix/*`), Favorites, Local, Remote, Tags, and **full right-click context menu** (`Checkout`, `Checkout & Rebase`, `Merge into Current…`, `Rebase Current onto This…`, `Compare`, `Rename`, `Delete`).
- **Colored SVG Multi-Lane Commit Graph** with branch/remote/tag badges and current-HEAD highlight.
- **Filters**: Text/hash search, **Regex (`.*`)**, Author, Date range, and File path filter.
- **Multi-Select Commits**: Batch Cherry-Pick and **Compare Selected 2 Commits**.
- **Reflog Recovery Viewer**: Recover lost commits after hard resets or deleted branches.
- **Git Console (`PyGit Flow — Console`)**: Live log of every executed `git` command with duration, exit code, stdout, and stderr.

### 5. Repository Insights, Multi-Repo, Worktrees, Submodules & Editor Tools
- **Insights & Hotspots Dashboard**: 30-day commit activity SVG chart, Top Contributors, Code Hotspots, Stale branches (`>30d`), and one-click **Clean All Merged**.
- **Multi-Repository Support**: Monorepo auto-discovery with switcher dropdowns.
- **Repo Lifecycle**: `Initialize Git Repository`, `Clone Repository…`, **Worktrees**, **Submodules**, **Remotes**, and **Bisect**.
- **Editor Integration**: Gutter line status markers + **Next/Prev Change (`Ctrl+Alt+Shift+↓/↑`)**, **Stage/Rollback Hunk**, **Git Annotate / Blame (`Ctrl+Alt+B`)**, **File History**, **Selection History (`git log -L`)**, and **Compare File with Branch / Tag**.

## Build, Test & Install

```bash
npm install
npm run typecheck
npm test
npm run build
npm run package
code --install-extension pygit-flow-4.0.0.vsix --force
```
