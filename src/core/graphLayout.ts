import { CommitEntry, GraphEdge, GraphRow } from './types';

interface LaneSlot {
  expectedHash: string;
  colorIndex: number;
}

const PALETTE_SIZE = 8;

/**
 * Computes deterministic, Multi-lane SVG graph geometry
 * for a topologically ordered list of Git commits.
 */
export function computeGraphLayout(commits: CommitEntry[]): GraphRow[] {
  const rows: GraphRow[] = [];
  let lanes: Array<LaneSlot | null> = [];
  let nextColor = 0;

  const allocColor = (): number => {
    const c = nextColor % PALETTE_SIZE;
    nextColor += 1;
    return c;
  };

  const firstFreeLane = (arr: Array<LaneSlot | null>): number => {
    const idx = arr.findIndex((s) => s === null);
    if (idx >= 0) return idx;
    arr.push(null);
    return arr.length - 1;
  };

  const trimTrailingNulls = (arr: Array<LaneSlot | null>): void => {
    while (arr.length > 0 && arr[arr.length - 1] === null) {
      arr.pop();
    }
  };

  for (const commit of commits) {
    const edges: GraphEdge[] = [];

    // 1. Find all incoming lanes expecting this commit
    const matchingLanes: number[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i]?.expectedHash === commit.hash) {
        matchingLanes.push(i);
      }
    }

    let commitLane: number;
    let commitColor: number;

    if (matchingLanes.length > 0) {
      commitLane = matchingLanes[0];
      commitColor = lanes[commitLane]!.colorIndex;
    } else {
      commitLane = firstFreeLane(lanes);
      commitColor = allocColor();
      lanes[commitLane] = { expectedHash: commit.hash, colorIndex: commitColor };
    }

    // Incoming edges from child rows above
    for (let i = 0; i < lanes.length; i++) {
      const slot = lanes[i];
      if (!slot) continue;
      if (i === commitLane) {
        if (matchingLanes.length > 0) {
          edges.push({
            fromLane: i,
            toLane: commitLane,
            kind: 'fromChild',
            colorIndex: slot.colorIndex,
          });
        }
      } else if (slot.expectedHash === commit.hash) {
        // Converging duplicate lane merges into commitLane
        edges.push({
          fromLane: i,
          toLane: commitLane,
          kind: 'fromChild',
          colorIndex: slot.colorIndex,
        });
        lanes[i] = null;
      }
    }

    const activeBeforeParents = lanes.length;

    // Track pass-through lanes that are neither commitLane nor closed duplicate lanes
    const passThroughLanes = new Set<number>();
    for (let i = 0; i < lanes.length; i++) {
      if (i !== commitLane && lanes[i] !== null) {
        passThroughLanes.add(i);
        edges.push({
          fromLane: i,
          toLane: i,
          kind: 'pass',
          colorIndex: lanes[i]!.colorIndex,
        });
      }
    }

    // 2. Route outgoing edges to parents
    const parents = commit.parents;
    if (parents.length === 0) {
      lanes[commitLane] = null;
    } else {
      // First parent stays on commitLane if no other lane already tracks it
      const firstParent = parents[0];
      const existingFirstIdx = lanes.findIndex(
        (s, idx) => idx !== commitLane && s?.expectedHash === firstParent
      );

      if (existingFirstIdx >= 0) {
        // Merge cleanly into existing lane expecting firstParent
        edges.push({
          fromLane: commitLane,
          toLane: existingFirstIdx,
          kind: 'toParent',
          colorIndex: commitColor,
        });
        lanes[commitLane] = null;
      } else {
        lanes[commitLane] = { expectedHash: firstParent, colorIndex: commitColor };
        edges.push({
          fromLane: commitLane,
          toLane: commitLane,
          kind: 'toParent',
          colorIndex: commitColor,
        });
      }

      // Secondary parents (merges)
      for (let p = 1; p < parents.length; p++) {
        const parentHash = parents[p];
        const existingIdx = lanes.findIndex((s) => s?.expectedHash === parentHash);
        if (existingIdx >= 0) {
          edges.push({
            fromLane: commitLane,
            toLane: existingIdx,
            kind: 'toParent',
            colorIndex: lanes[existingIdx]!.colorIndex,
          });
        } else {
          const newLane = firstFreeLane(lanes);
          const newColor = allocColor();
          lanes[newLane] = { expectedHash: parentHash, colorIndex: newColor };
          edges.push({
            fromLane: commitLane,
            toLane: newLane,
            kind: 'toParent',
            colorIndex: newColor,
          });
        }
      }
    }

    const rowLaneCount = Math.max(activeBeforeParents, lanes.length, commitLane + 1);
    trimTrailingNulls(lanes);

    rows.push({
      hash: commit.hash,
      lane: commitLane,
      colorIndex: commitColor,
      isMerge: parents.length > 1,
      edges,
      laneCount: rowLaneCount,
    });
  }

  return rows;
}
