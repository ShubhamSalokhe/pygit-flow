import { Changelist, ChangelistState, FileChange } from './types';

export const DEFAULT_CHANGELIST_ID = 'default';
export const DEFAULT_CHANGELIST_NAME = 'Changes';

export function createInitialChangelistState(): ChangelistState {
  return {
    lists: [
      {
        id: DEFAULT_CHANGELIST_ID,
        name: DEFAULT_CHANGELIST_NAME,
        isDefault: true,
        isActive: true,
        files: [],
      },
    ],
    assignments: {},
  };
}

/**
 * Reconciles persisted changelist assignments with the current tracked/conflicted file changes.
 * Untracked files are intentionally excluded from changelists so they appear under
 * the "Unversioned Files" node until committed or explicitly moved.
 */
export function reconcileChangelists(
  state: ChangelistState,
  changes: FileChange[]
): { state: ChangelistState; unversioned: FileChange[] } {
  const lists: Changelist[] = state.lists.length
    ? state.lists.map((l) => ({ ...l, files: [] }))
    : createInitialChangelistState().lists;

  if (!lists.some((l) => l.isDefault)) {
    lists.unshift({
      id: DEFAULT_CHANGELIST_ID,
      name: DEFAULT_CHANGELIST_NAME,
      isDefault: true,
      isActive: !lists.some((l) => l.isActive),
      files: [],
    });
  }

  const listById = new Map(lists.map((l) => [l.id, l]));
  let activeList = lists.find((l) => l.isActive);
  if (!activeList) {
    activeList = lists.find((l) => l.isDefault) ?? lists[0];
    activeList.isActive = true;
  }

  const defaultList = lists.find((l) => l.isDefault) ?? lists[0];
  const nextAssignments: Record<string, string> = {};
  const unversioned: FileChange[] = [];

  for (const change of changes) {
    if (change.status === 'untracked') {
      // Preserve explicit assignment only if user intentionally moved an untracked file
      const assignedId = state.assignments[change.path];
      if (assignedId && listById.has(assignedId)) {
        listById.get(assignedId)!.files.push(change.path);
        nextAssignments[change.path] = assignedId;
      } else {
        unversioned.push(change);
      }
      continue;
    }

    const assignedId = state.assignments[change.path];
    const targetList =
      assignedId && listById.has(assignedId)
        ? listById.get(assignedId)!
        : activeList ?? defaultList;

    targetList.files.push(change.path);
    nextAssignments[change.path] = targetList.id;
  }

  return {
    state: {
      lists,
      assignments: nextAssignments,
    },
    unversioned,
  };
}

export function addChangelist(state: ChangelistState, name: string): ChangelistState {
  const trimmed = name.trim();
  if (!trimmed) return state;

  const id = `cl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    ...state,
    lists: [
      ...state.lists,
      {
        id,
        name: trimmed,
        isDefault: false,
        isActive: false,
        files: [],
      },
    ],
  };
}

export function setActiveChangelist(state: ChangelistState, id: string): ChangelistState {
  if (!state.lists.some((l) => l.id === id)) return state;
  return {
    ...state,
    lists: state.lists.map((l) => ({ ...l, isActive: l.id === id })),
  };
}

export function moveFilesToChangelist(
  state: ChangelistState,
  files: string[],
  targetId: string
): ChangelistState {
  if (!state.lists.some((l) => l.id === targetId)) return state;
  const nextAssignments = { ...state.assignments };
  for (const file of files) {
    nextAssignments[file] = targetId;
  }
  return {
    ...state,
    assignments: nextAssignments,
  };
}

export function deleteChangelist(state: ChangelistState, id: string): ChangelistState {
  const target = state.lists.find((l) => l.id === id);
  if (!target || target.isDefault) return state;

  const defaultList = state.lists.find((l) => l.isDefault) ?? state.lists[0];
  const nextAssignments: Record<string, string> = {};
  for (const [file, listId] of Object.entries(state.assignments)) {
    nextAssignments[file] = listId === id ? defaultList.id : listId;
  }

  const remaining = state.lists.filter((l) => l.id !== id);
  const needsActive = !remaining.some((l) => l.isActive);

  return {
    lists: remaining.map((l) =>
      needsActive && l.id === defaultList.id ? { ...l, isActive: true } : l
    ),
    assignments: nextAssignments,
  };
}

export function renameChangelist(
  state: ChangelistState,
  id: string,
  newName: string
): ChangelistState {
  const trimmed = newName.trim();
  if (!trimmed) return state;
  return {
    ...state,
    lists: state.lists.map((l) => (l.id === id ? { ...l, name: trimmed } : l)),
  };
}
