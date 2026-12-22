export type FileChangeStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'untracked'
  | 'conflicted';

export interface FileChange {
  path: string;
  origPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  status: FileChangeStatus;
  staged: boolean;
  unstaged: boolean;
  conflicted: boolean;
}

export type RepoOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect' | null;

export interface MergeOptions {
  noFf?: boolean;
  ffOnly?: boolean;
  squash?: boolean;
  noCommit?: boolean;
  message?: string;
  strategyOption?: '' | 'ours' | 'theirs' | 'patience';
}

export interface RebaseOptions {
  onto?: string;
  rebaseMerges?: boolean;
  autoSquash?: boolean;
  autoStash?: boolean;
}

export interface PullOptions {
  remote: string;
  branch?: string;
  mode: 'merge' | 'rebase' | 'ff-only';
  squash?: boolean;
  autoStash?: boolean;
  noTags?: boolean;
}

export interface SubmoduleInfo {
  name: string;
  path: string;
  head: string;
  status: 'clean' | 'modified' | 'uninitialized' | 'conflict';
  description: string;
}

export interface GitCommandLogEntry {
  timestamp: string;
  cwd: string;
  args: string[];
  code: number;
  durationMs: number;
  stdout: string;
  stderr: string;
}

export interface RepoStatus {
  branch: string;
  detached: boolean;
  headOid: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  changes: FileChange[];
  operation: RepoOperation;
  conflictCount: number;
}

export interface RepoSummary {
  root: string;
  name: string;
  branch: string;
  changeCount: number;
  ahead: number;
  behind: number;
  operation: RepoOperation;
}

export interface CommitRef {
  name: string;
  type: 'head' | 'branch' | 'remote' | 'tag';
  isCurrent?: boolean;
}

export interface CommitEntry {
  hash: string;
  shortHash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorDate: string;
  relativeDate: string;
  subject: string;
  body: string;
  refs: CommitRef[];
}

export interface GraphEdge {
  fromLane: number;
  toLane: number;
  /** 'pass' = straight vertical through row, 'toParent' = bottom half to parent, 'fromChild' = top half from child */
  kind: 'pass' | 'toParent' | 'fromChild';
  colorIndex: number;
}

export interface GraphRow {
  hash: string;
  lane: number;
  colorIndex: number;
  isMerge: boolean;
  edges: GraphEdge[];
  laneCount: number;
}

export interface BranchInfo {
  name: string;
  fullName: string;
  type: 'local' | 'remote' | 'tag';
  isCurrent: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  lastCommitHash: string;
  lastCommitSubject: string;
  lastCommitDate: string;
}

export interface Changelist {
  id: string;
  name: string;
  isDefault: boolean;
  isActive: boolean;
  files: string[];
}

export interface ChangelistState {
  lists: Changelist[];
  /** Explicit file -> changelistId assignment */
  assignments: Record<string, string>;
}

export interface ShelfEntry {
  id: string;
  name: string;
  createdAt: string;
  baseBranch: string;
  patch: string;
  trackedFiles: string[];
  untrackedFiles: Array<{ path: string; contentBase64: string }>;
  deletedFiles: string[];
}

export interface StashEntry {
  index: number;
  ref: string;
  message: string;
  relativeDate: string;
}

export interface CommitChangedFile {
  path: string;
  origPath?: string;
  status: string;
}

export interface BlameLineInfo {
  hash: string;
  shortHash: string;
  author: string;
  authorMail: string;
  authorTime: number;
  summary: string;
  line: number;
}

export interface LogFilterOptions {
  branch?: string;
  author?: string;
  search?: string;
  regex?: boolean;
  path?: string;
  maxCount?: number;
  since?: string;
  highlightNotCherryPicked?: boolean;
}

export interface CompareBranchResult {
  baseBranch: string;
  targetBranch: string;
  commits: CommitEntry[];
  changedFiles: CommitChangedFile[];
}

export interface WorktreeInfo {
  path: string;
  head: string;
  branch: string;
  isMain: boolean;
  isBare: boolean;
  isDetached: boolean;
}

export interface RemoteInfo {
  name: string;
  fetchUrl: string;
  pushUrl: string;
}

export interface ReflogEntry {
  hash: string;
  shortHash: string;
  ref: string;
  action: string;
  message: string;
  relativeDate: string;
}

export type RebaseAction = 'pick' | 'reword' | 'squash' | 'fixup' | 'drop';

export interface RebasePlanItem {
  hash: string;
  shortHash: string;
  subject: string;
  authorName: string;
  action: RebaseAction;
  newMessage?: string;
}

export type ConflictChunkResolution =
  | 'unresolved'
  | 'ours'
  | 'theirs'
  | 'both-ours-first'
  | 'both-theirs-first'
  | 'ignore';

export interface ConflictSegment {
  kind: 'common' | 'conflict';
  id: string;
  /** Present when kind === 'common' */
  lines: string[];
  /** Present when kind === 'conflict' */
  oursLines: string[];
  baseLines: string[];
  theirsLines: string[];
  oursLabel: string;
  theirsLabel: string;
}

export interface DiffLine {
  type: 'context' | 'add' | 'delete' | 'meta';
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffHunk {
  id: number;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
  kind: 'add' | 'modify' | 'delete';
}

export interface PreCommitIssue {
  file: string;
  line: number;
  kind: 'secret' | 'todo' | 'debugger' | 'whitespace';
  message: string;
}

export interface CommitCheckOptions {
  checkSecrets?: boolean;
  checkTodo?: boolean;
  checkDebugger?: boolean;
  trimWhitespace?: boolean;
  customCommand?: string;
}

export interface OutgoingCommit extends CommitEntry {
  files: CommitChangedFile[];
}

export interface PushOptions {
  remote?: string;
  branch?: string;
  targetRef?: string;
  upToHash?: string;
  forceWithLease?: boolean;
  pushTags?: boolean;
}
