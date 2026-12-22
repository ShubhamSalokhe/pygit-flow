/**
 * Pure repository analytics engine powering the PyGit Pro Insights Dashboard:
 * - 30-day commit activity sparkline
 * - Top contributors leaderboard
 * - Code hotspots (most churned files)
 * - Branch hygiene audit (stale > 30d & merged branches)
 */

export interface ActivityBucket {
  date: string;
  count: number;
}

export interface ContributorStat {
  name: string;
  email: string;
  commits: number;
  sharePct: number;
  lastDate: string;
}

export interface HotspotStat {
  path: string;
  changes: number;
}

export interface RepoInsightsData {
  totalCommits: number;
  activity30d: ActivityBucket[];
  contributors: ContributorStat[];
  hotspots: HotspotStat[];
  staleBranches: Array<{ name: string; ageDays: number; lastDate: string }>;
  mergedBranches: string[];
}

export function buildActivity30d(isoDates: string[], nowMs = Date.now()): ActivityBucket[] {
  const counts = new Map<string, number>();
  const dayKeys: string[] = [];

  for (let i = 29; i >= 0; i--) {
    const d = new Date(nowMs - i * 86400 * 1000);
    const key = d.toISOString().slice(0, 10);
    dayKeys.push(key);
    counts.set(key, 0);
  }

  for (const iso of isoDates) {
    const key = iso.slice(0, 10);
    if (counts.has(key)) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  return dayKeys.map((date) => ({ date, count: counts.get(date) ?? 0 }));
}

export function buildContributors(
  commits: Array<{ authorName: string; authorEmail: string; authorDate: string }>
): ContributorStat[] {
  const map = new Map<string, { name: string; email: string; commits: number; lastDate: string }>();

  for (const c of commits) {
    const key = (c.authorEmail || c.authorName).toLowerCase();
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        name: c.authorName || 'Unknown',
        email: c.authorEmail || '',
        commits: 1,
        lastDate: c.authorDate.slice(0, 10),
      });
    } else {
      existing.commits += 1;
      const d = c.authorDate.slice(0, 10);
      if (d > existing.lastDate) existing.lastDate = d;
    }
  }

  const total = Math.max(1, commits.length);
  return [...map.values()]
    .sort((a, b) => b.commits - a.commits)
    .slice(0, 12)
    .map((c) => ({
      ...c,
      sharePct: Math.round((c.commits / total) * 100),
    }));
}

export function buildHotspots(fileTouchList: string[], limit = 15): HotspotStat[] {
  const counts = new Map<string, number>();
  for (const f of fileTouchList) {
    const trimmed = f.trim();
    if (!trimmed) continue;
    counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([path, changes]) => ({ path, changes }))
    .sort((a, b) => b.changes - a.changes)
    .slice(0, limit);
}
