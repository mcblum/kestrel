// What a change to a followup's checklist does beside the change itself: a list a workflow keeps remembers what was
// taken off it, and a list being run has its headings follow the items under them. Pure.
import type { Followup, FollowupSource } from '@kestrel/agent-contract/core';

/** As many items no longer on a kept list as are remembered; past it, the ones no run reports any more are forgotten first. */
export const REMOVED_MAX = 300;

/** What a workflow remembers of a list, with these items of it taken off: a run does not add them again until they come back. */
export function withRemoved(source: FollowupSource, items: Followup['items']): FollowupSource {
  const gone = items.flatMap(({ source: from }) => (from ? [{ id: from.id, ...(from.state === 'done' || from.state === 'gone' ? { gone: true } : {}), ...(from.again !== undefined ? { again: from.again } : {}) }] : []));
  if (!gone.length) return source;
  const ids = new Set(gone.map((r) => r.id));
  const all = [...(source.removed ?? []).filter((r) => !ids.has(r.id)), ...gone];
  return { ...source, removed: [...all.filter((r) => r.gone), ...all.filter((r) => !r.gone)].slice(-REMOVED_MAX) };
}

/** The list with every heading's check following its children, while it runs. */
export function summarized(next: Followup): Followup {
  if (!next.runSessionId) return next;
  const complete = new Map<number, boolean>();
  const items = [...next.items];
  for (let i = items.length - 1; i >= 0; i--) {
    const entry = items[i]!;
    const depth = entry.depth ?? 0;
    const childrenDone = complete.get(depth + 1);
    if (childrenDone !== undefined && entry.checked !== childrenDone) {
      items[i] = { ...entry, checked: childrenDone };
    }
    complete.delete(depth + 1);
    complete.set(depth, (complete.get(depth) ?? true) && items[i]!.checked);
  }
  return { ...next, items };
}
