# PyGit Flow — Feature Matrix (`v4.0.0`)

| Category | Capability | Status |
| :--- | :--- | :---: |
| **Repo Lifecycle** | Auto-detect single & monorepo workspaces | ✅ |
| | `Initialize Git Repository` (`git init`) & `Clone Repository` (`git clone`) | ✅ |
| **Commit & Changes** | Changelists + Active list + 1-step checkbox commit (including unversioned) | ✅ |
| | Amend, Sign-off, GPG Sign (`-S`), Author override, Commit Message History | ✅ |
| | Local **Conventional Commit Assistant (`✦ Draft`)** + type chips + template + char counter | ✅ |
| | **Secret & Credential Leak Scanner** (tracked diffs + untracked files) | ✅ |
| | Pre-commit checks (Debugger, TODO/FIXME, trailing whitespace trimmer) | ✅ |
| | Partial Commit / Hunk-level Stage, Unstage & Rollback (`⊞`) | ✅ |
| | **Shelf / Unshelf** (external patches) + **Git Stash** + Create/Apply **Patch** | ✅ |
| **Merge & Rebase** | Visual **Merge Dialog** (`--no-ff`, `--ff-only`, `--squash`, `--no-commit`, `-m`, `-X`) | ✅ |
| | **3-Pane Visual Merge Conflict Resolver** (Apply Non-Conflicting, per-chunk arrows, freehand edit, Accept & Next) | ✅ |
| | Visual **Rebase Dialog** (`--onto`, `-i`, `--rebase-merges`, `--autosquash`, `--autostash`) | ✅ |
| | **Interactive Rebase Editor** (Pick, Reword, Squash, Fixup, Drop, reorder) | ✅ |
| | Operation Banner: Continue, **Skip Commit** (rebase), Abort, Bisect controls | ✅ |
| **Sync & Remotes** | Fetch all remotes (`--prune`), **Pull Dialog**, Smart Update Project | ✅ |
| | **Push Commits Review Dialog** (outgoing commits/files, tags, `--force-with-lease`, Push All up to Here) | ✅ |
| | Manage Remotes (add, edit URL, rename, remove) | ✅ |
| **Branches, Log & Debug** | Status Bar Branches Popup + Smart Checkout + Checkout & Rebase | ✅ |
| | 3-Pane Git Log + SVG graph + prefix grouping + Favorites + Branch right-click menu | ✅ |
| | Search (text/hash/regex), Author, Date, File path filters, Multi-select Cherry-Pick & Compare 2 Commits | ✅ |
| | **Reflog Recovery Viewer**, **Git Console**, **Git Bisect** | ✅ |
| **Pro Analytics & Safety** | **Repository Insights & Hotspots Dashboard** (30d chart, contributors, churn, stale/merged cleanup) | ✅ |
| | **Protected Branch Guardrails** (`pygit.protectedBranches`, `pygit.warnOnProtectedBranch`) | ✅ |
| **Advanced & Editor** | **Worktrees Manager**, **Submodules Manager**, **Tags** (push/delete local/remote) | ✅ |
| | Gutter Line Status Markers + Next/Prev Change + Stage/Rollback Hunk | ✅ |
| | **Git Annotate (Blame)**, File History, Selection History (`git log -L`), Compare File with Branch/Tag | ✅ |
