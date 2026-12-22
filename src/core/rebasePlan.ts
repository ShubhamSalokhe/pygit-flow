import { RebasePlanItem } from './types';

/**
 * Validate an interactive rebase plan (Safety safeguards).
 */
export function validateRebasePlan(plan: RebasePlanItem[]): string | null {
  if (plan.length === 0) return 'Rebase plan is empty.';
  const nonDrop = plan.filter((p) => p.action !== 'drop');
  if (nonDrop.length === 0) return 'Cannot drop every commit in the rebase plan.';

  const first = plan.find((p) => p.action !== 'drop');
  if (first && (first.action === 'squash' || first.action === 'fixup')) {
    return 'The first kept commit cannot be set to "squash" or "fixup" (there is no previous commit to combine into).';
  }
  return null;
}

/**
 * Format a `git-rebase-todo` sequence script from a structured RebasePlanItem list.
 */
export function formatRebaseTodo(plan: RebasePlanItem[]): string {
  return (
    plan
      .map((item) => `${item.action} ${item.hash} ${item.subject.replace(/\r?\n/g, ' ')}`)
      .join('\n') + '\n'
  );
}

/**
 * Build the ordered list of custom commit messages consumed by our non-interactive GIT_EDITOR
 * for any commits marked as `reword` (and keeping git's default message for squashes).
 */
export function buildRewordQueue(plan: RebasePlanItem[]): Array<{ hash: string; message: string }> {
  return plan
    .filter((item) => item.action === 'reword' && item.newMessage && item.newMessage.trim())
    .map((item) => ({
      hash: item.hash,
      message: item.newMessage!.trim(),
    }));
}
