/**
 * Pure wildcard branch-protection matcher for Pro safety guardrails.
 * Supports exact names ("main") and trailing/inline wildcards ("release/*", "hotfix/*").
 */
export function isProtectedBranch(branchName: string, patterns: string[]): boolean {
  const clean = branchName.trim();
  if (!clean) return false;

  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim();
    if (!pattern) continue;
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    const regex = new RegExp(`^${escaped}$`);
    if (regex.test(clean)) return true;
  }
  return false;
}
