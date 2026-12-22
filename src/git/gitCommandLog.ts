import { GitCommandLogEntry } from '../core/types';

type LogListener = (entry: GitCommandLogEntry) => void;

const MAX_ENTRIES = 300;
const entries: GitCommandLogEntry[] = [];
const listeners = new Set<LogListener>();

export function recordGitCommand(entry: GitCommandLogEntry): void {
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) {
    entries.splice(0, entries.length - MAX_ENTRIES);
  }
  for (const fn of listeners) {
    try {
      fn(entry);
    } catch {
      // Never break git execution due to log listeners
    }
  }
}

export function getGitCommandHistory(): GitCommandLogEntry[] {
  return [...entries];
}

export function clearGitCommandHistory(): void {
  entries.length = 0;
}

export function onGitCommandRecorded(listener: LogListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
