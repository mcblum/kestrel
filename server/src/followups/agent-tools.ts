// `followup_read`, `followup_check` (Matt, 2026-12-06) and `followup_archive` (Matt, 2026-12-26): an agent reads the followups that are its own and checks off
// an item when its work is done. Its own are the followups it offered (the row's source session) and the item it was
// started from (the item's `launchedSessionId`). Its started-from item is checked as the agent's completion (the
// Followups tab names the session and offers Undo), through the one write every check goes through (service.patch).
// It archives a followup it offered at any time, and the one it was started from once nothing on it is open.
import type { FollowupRow } from '@kestrel/factories';
import { Refused } from '@kestrel/agent-contract/core';
import type { ToolResult } from '@kestrel/agent-contract';

export interface FollowupToolDeps {
  view(): Promise<{ rows: readonly FollowupRow[] }>;
  /** `allowed` is asked again in the write itself, of the followup as it is then: another window or computer may have changed it. */
  patch(row: FollowupRow, body: Record<string, unknown>, allowed?: (now: Owned) => void): Promise<unknown>;
  titleOf(sessionId: string): Promise<string>;
}

/** What decides whose a followup is, and whether it may be archived. */
type Owned = Pick<FollowupRow, 'title' | 'sessionId' | 'items'>;

const offered = (row: Owned, sessionId: string) => row.sessionId === sessionId;
const startedFrom = (row: Owned, sessionId: string) => row.items.some((item) => item.launchedSessionId === sessionId);

const own = (row: Owned, sessionId: string) => offered(row, sessionId) || startedFrom(row, sessionId);

/** Throws unless this session may archive (or restore) the followup as it is. */
function checkArchive(row: Owned, sessionId: string, archived: boolean): void {
  if (!own(row, sessionId)) throw new Refused(`“${row.title}” is not this session’s any more: a session may archive only a followup it offered, or the one it was started from.`);
  const open = row.items.filter((item) => !item.checked).length;
  if (archived && open && !offered(row, sessionId)) throw new Refused(`“${row.title}” still has ${open} open ${open === 1 ? 'item' : 'items'}, and this session did not offer it. Archive it once every item is checked, or leave it to the user.`);
}

/** The followups this session may read and check: offered by it, or holding the item it was started from. */
export function ownFollowups(rows: readonly FollowupRow[], sessionId: string): FollowupRow[] {
  return rows.filter((row) => !row.followupArchived && own(row, sessionId));
}

/** The followups as the agent reads them: each item numbered, checked or not, and which one is this session's. */
export function followupsText(rows: readonly FollowupRow[], sessionId: string): string {
  if (!rows.length) return 'This session has no followups: it offered none, and it was not started from a followup item.';
  return rows.map((row) => [
    `Followup ${JSON.stringify(row.title)} (id: ${row.id})${offered(row, sessionId) ? ', offered by this session' : ''}`,
    ...(row.description ? [row.description] : []),
    ...row.items.map((item, index) => `${'  '.repeat((item.depth ?? 0) + 1)}${index}. [${item.checked ? 'x' : ' '}] ${item.text}${item.launchedSessionId === sessionId ? '  ← this session was started from this item' : ''}`),
  ].join('\n')).join('\n\n');
}

export function followupTools(sessionId: string, deps: FollowupToolDeps): { followupRead(): Promise<ToolResult>; followupCheck(args: { followup: string; item: number; checked?: boolean }): Promise<ToolResult>; followupArchive(args: { followup: string; archived?: boolean }): Promise<ToolResult> } {
  const answer = async (work: () => Promise<string>): Promise<ToolResult> => {
    try {
      return { text: await work() };
    } catch (error) {
      return { isError: true, text: error instanceof Error ? error.message : String(error) };
    }
  };
  return {
    followupRead: () => answer(async () => followupsText(ownFollowups((await deps.view()).rows, sessionId), sessionId)),
    followupCheck: ({ followup, item, checked = true }) => answer(async () => {
      const row = ownFollowups((await deps.view()).rows, sessionId).find((entry) => entry.id === followup);
      if (!row) throw new Refused(`No followup of this session has the id ${JSON.stringify(followup)}. Call followup_read for the ids. A session may check items only in a followup it offered, or the item it was started from.`);
      const entry = Number.isInteger(item) ? row.items[item] : undefined;
      if (!entry) throw new Refused(`“${row.title}” has no item ${item}. Its items are numbered from 0 to ${row.items.length - 1}.`);
      if (entry.checked === checked) return `Item ${item} of “${row.title}” is already ${checked ? 'checked' : 'unchecked'}.`;
      const mine = entry.launchedSessionId === sessionId;
      if (!mine && !offered(row, sessionId)) throw new Refused(`Item ${item} of “${row.title}” belongs to another session. Check only the item this session was started from.`);
      if (mine && checked && entry.launchKey) {
        await deps.patch(row, { completion: { key: entry.launchKey, worker: sessionId, title: await deps.titleOf(sessionId) } });
      } else {
        await deps.patch(row, { item, checked, outline: row.items.map((each) => [each.text, each.depth ?? 0]) });
      }
      return `${checked ? 'Checked' : 'Unchecked'} “${entry.text}” in “${row.title}”.`;
    }),
    followupArchive: ({ followup, archived = true }) => answer(async () => {
      const row = (await deps.view()).rows.find((entry) => entry.id === followup && own(entry, sessionId));
      if (!row) throw new Refused(`No followup of this session has the id ${JSON.stringify(followup)}. Call followup_read for the ids. A session may archive only a followup it offered, or the one it was started from.`);
      if (Boolean(row.followupArchived) === archived) return `“${row.title}” is already ${archived ? 'archived' : 'listed'}.`;
      checkArchive(row, sessionId, archived);
      await deps.patch(row, { followupArchived: archived }, (now) => checkArchive(now, sessionId, archived));
      return archived ? `Archived “${row.title}”. The user finds it under Archived followups in Bearings, and can restore it there.` : `Restored “${row.title}”.`;
    }),
  };
}
