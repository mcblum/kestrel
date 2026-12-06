// Which followup items a session was started from (ItemDialog links each launch by the item's launchedSessionId). Pure.
import type { FollowupRow } from '@kestrel/server/followups';

export interface Pending {
  row: FollowupRow;
  index: number;
  text: string;
  /** The session started from it: the item is found again by this at each write, so a reorder never moves the check. */
  launchedSessionId: string;
  launchKey?: string;
}

/** Where the item is in `row` now, or -1 when it is gone. */
export function indexNow(row: FollowupRow, item: Pick<Pending, 'launchedSessionId' | 'launchKey'>): number {
  return row.items.findIndex((entry) => item.launchKey ? entry.launchKey === item.launchKey : entry.launchedSessionId === item.launchedSessionId);
}

/** The unchecked items these sessions were started from, in followups still listed. */
export function itemsStartedFrom(rows: readonly FollowupRow[], sessionIds: readonly string[]): Pending[] {
  const ids = new Set(sessionIds);
  return rows.filter((row) => !row.followupArchived).flatMap((row) => row.items.flatMap((entry, index) =>
    !entry.checked && entry.launchedSessionId && ids.has(entry.launchedSessionId) ? [{ row, index, text: entry.text, launchedSessionId: entry.launchedSessionId, ...(entry.launchKey ? { launchKey: entry.launchKey } : {}) }] : []));
}
