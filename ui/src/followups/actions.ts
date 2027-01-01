// What a click on a followup does (design/bearings-followups/): check an item, pin or close the pinned followup, open
// the reply it came from, and start a session from an item. Checks and the pin show at once (the store's copy is
// changed first) and are put back with the reason when the server refuses. A check goes through the session's own
// route, the one write (server session-routes.ts), so the inline card, the Followups tab and the pinned one agree.
import type { Followup, FollowupPlan } from '@kestrel/agent-contract/core';
import type { FollowupRow, FollowupsView, PlanAsk } from '@kestrel/factories';
import { appStore, applyFollowups, call, messageFocus, messageFor, reportRefusal } from '../store.ts';
import { toasts } from '../toasts.ts';
import { openSession } from '../route.ts';

const held = (): FollowupsView | null => appStore.get().followups;

function changeRow(id: string, change: (row: FollowupRow) => FollowupRow): void {
  const view = held();
  if (view) applyFollowups({ ...view, rows: view.rows.map((row) => row.id === id ? change(row) : row) });
}

export const followupEndpoint = (sessionId: string | null, turn: string) => sessionId === null ? `/api/followups/${encodeURIComponent(turn)}` : `/api/sessions/${encodeURIComponent(sessionId)}/followup/${encodeURIComponent(turn)}`;

/** Asks one thing of a followup's plan, and holds the plan as it is afterwards. Throws why it was refused. */
export async function askPlan(id: string, change: PlanAsk): Promise<FollowupPlan | null> {
  const { plan } = await call<{ plan: FollowupPlan | null }>('/api/followups/plan', { method: 'POST', body: JSON.stringify({ id, change }) });
  if (plan) changeRow(id, (row) => ({ ...row, plan }));
  return plan;
}

/** Check or uncheck one item; the store's copy first, back as it was when the server refuses. */
/** True when the server took the check; a refusal is reported and the item put back. */
export async function checkItem(where: { sessionId: string | null; turn: string; id: string }, item: number, checked: boolean, items: Followup['items'], expectSession?: string): Promise<boolean> {
  const before = held()?.rows.find((row) => row.id === where.id);
  changeRow(where.id, (row) => ({ ...row, items: row.items.map((entry, i) => i === item ? { ...entry, checked } : entry) }));
  try {
    await call(followupEndpoint(where.sessionId, where.turn), { method: 'PATCH', body: JSON.stringify({ item, checked, outline: items.map(entry => [entry.text, entry.depth ?? 0]), expectKey: items[item]?.key, ...(expectSession ? { expectSession } : {}) }) });
    return true;
  } catch (error) {
    // The list may have been put in another order meanwhile: the item is the one with its key, wherever it is now.
    const was = before?.items[item];
    if (was) changeRow(where.id, row => ({ ...row, items: row.items.map((entry, i) =>
      (was.key ? entry.key === was.key : i === item && entry.text === was.text && entry.depth === was.depth) && entry.checked === checked
        ? { ...entry, checked: was.checked } : entry) }));
    reportRefusal(messageFor(error));
    return false;
  }
}

/** Reads the followups as the server has them now. What changes here while they are read is newer, so they are read again. */
export async function refreshFollowups(): Promise<void> {
  for (;;) {
    const before = held();
    const latest = await call<FollowupsView>('/api/followups');
    if (held() === before) return applyFollowups(latest);
  }
}

export async function archiveFollowup(row: Pick<FollowupRow, 'id' | 'title'>, archived: boolean, announce = true): Promise<void> {
  try {
    const before = held();
    const wasShown = archived && appStore.get().followupShown === row.id;
    const saved = await call<FollowupsView>('/api/followups/archive', { method: 'PUT', body: JSON.stringify({ id: row.id, archived }) });
    // The push may already have arrived. Keep any newer changes to other lists.
    const current = held();
    if (current === before) applyFollowups(saved);
    else if (Boolean(current?.rows.find(entry => entry.id === row.id)?.followupArchived) !== archived) {
      const latest = await call<FollowupsView>('/api/followups');
      if (held() === current) applyFollowups(latest);
    }
    if (announce) toasts.show(`“${row.title}” ${archived ? 'archived' : 'restored'}`, async () => {
      await archiveFollowup(row, !archived, false);
      // Archived from the sidebar, which has moved on to the next: back to this one, unless the sidebar was closed since.
      if (wasShown && held()?.pinned) await pinFollowup(row.id);
    });
  } catch (error) {
    reportRefusal(messageFor(error));
  }
}

type Details = Pick<Followup['items'][number], 'context' | 'notes'>;
/** Of an item's details, those the user wrote anew. */
function changedDetails(was: Details | undefined, now: Details): Details {
  const differs = (part: keyof Details) => (now[part] ?? '') !== (was?.[part] ?? '');
  return { ...(differs('context') ? { context: now.context ?? '' } : {}), ...(differs('notes') ? { notes: now.notes ?? '' } : {}) };
}

/** `projectId`: the project chosen for a followup written by hand, only when it was changed; one from a reply has its session's. */
export async function editFollowup(sessionId: string | null, turn: string, row: Followup, edited: Followup, itemOrigins: (number | null)[], projectId?: string | null): Promise<void> {
  // Details travel only with the items this edit is about (changed or removed), or a long list would not fit one request.
  const edit = { ...edited, items: edited.items.map((item, n) => ({ text: item.text, depth: item.depth, checked: item.checked, ...changedDetails(itemOrigins[n] == null ? undefined : row.items[itemOrigins[n]], item) })) };
  const isAbout = (place: number): boolean => {
    const at = itemOrigins.indexOf(place);
    return at < 0 || 'context' in edit.items[at]! || 'notes' in edit.items[at]!;
  };
  const original = { title: row.title, description: row.description, items: row.items.map((item, place) => ({
    ...(item.key ? { key: item.key } : {}), text: item.text, depth: item.depth, checked: item.checked, ...(isAbout(place) ? { context: item.context ?? '', notes: item.notes ?? '' } : {}),
  })) };
  await call(followupEndpoint(sessionId, turn), { method: 'PATCH', body: JSON.stringify({ original, edit, itemOrigins, ...(projectId === undefined ? {} : { projectId }) }) });
}

/** The last addition to each followup, which the next one waits for: requests sent at once may arrive in any order. */
const adding = new Map<string, Promise<void>>();

/** Add an item at the end of a list as it is then, after those added before it. Throws why it was refused. */
export async function addItem(row: Pick<FollowupRow, 'id' | 'sessionId' | 'turn'>, text: string, details = ''): Promise<void> {
  const add = () => call<void>(followupEndpoint(row.sessionId, row.turn), { method: 'PATCH', body: JSON.stringify({ addItem: details ? { text, context: details } : text }) });
  // One that was refused is told where it was added; those after it still go.
  const added = (adding.get(row.id) ?? Promise.resolve()).then(add, add);
  adding.set(row.id, added);
  try {
    await added;
  } finally {
    if (adding.get(row.id) === added) adding.delete(row.id);
  }
}

/** Make a followup from a finished reply; null when the reply has none. */
export async function createFollowup(sessionId: string, turn: string): Promise<Followup | null> {
  return (await call<{ followup: Followup | null }>(followupEndpoint(sessionId, turn), { method: 'POST', body: '{}' })).followup;
}

/** Pin a followup beside every page, or (null) close the pinned one, which unpins it. */
export async function pinFollowup(id: string | null): Promise<void> {
  const view = held();
  if (view) applyFollowups({ ...view, pinned: id }, false, 'manual');
  try {
    applyFollowups(await call<FollowupsView>('/api/followups/pinned', { method: 'PUT', body: JSON.stringify({ id }) }));
  } catch (error) {
    if (view) applyFollowups({ ...(held() ?? view), pinned: view.pinned });
    reportRefusal(messageFor(error));
  }
}

/** Open the session a followup came from, at the reply. */
export function openSource(row: Pick<FollowupRow, 'sessionId' | 'replyId' | 'turn'>, newTab = false): void {
  if (!row.sessionId) return;
  messageFocus.set(row.sessionId, row.replyId ?? row.turn);
  openSession(row.sessionId, newTab);
}

/** Whether an item's own start is told to the run: a run from before plans has nothing that starts items by itself. */
const tellsRun = (row: FollowupRow): boolean => row.plan !== undefined || !row.runSessionId;

/**
 * Before the user's own session of an item is made: the item is held for this `attempt` on the computer that runs the
 * list, so its plan does not start it too, then given its launch key. Throws, with nothing to start, when either is refused.
 */
export async function registerItemLaunch(row: FollowupRow, item: number, launchKey: string, attempt: string): Promise<void> {
  const entry = row.items[item];
  if (entry?.key && tellsRun(row)) await askPlan(row.id, { do: 'hold', item: entry.key, attempt });
  await call(followupEndpoint(row.sessionId, row.turn), { method: 'PATCH', body: JSON.stringify({
    item, launchKey, expectKey: entry?.key, expectSession: entry?.launchedSessionId ?? null, outline: row.items.map(entry => [entry.text, entry.depth ?? 0]),
  }) });
}

/** That session did not start: the run's plan may start the item again. A hold that cannot be taken back ends by itself. */
export async function releaseItemLaunch(row: FollowupRow, item: number, attempt: string): Promise<void> {
  const key = row.items[item]?.key;
  if (key && tellsRun(row)) await askPlan(row.id, { do: 'release', item: key, attempt }).catch(() => undefined);
}

export async function linkItemLaunch(row: FollowupRow, launchKey: string, id: string, expectSession: string | null, attempt: string): Promise<void> {
  try {
    await call(followupEndpoint(row.sessionId, row.turn), { method: 'PATCH', body: JSON.stringify({ launchKey, launchedSessionId: id, expectSession, launchAttempt: attempt }) });
  } catch (error) {
    reportRefusal(`Session started, but its followup link could not be saved. ${messageFor(error)}`);
  }
}

export async function saveNewFollowup(checklist: Followup, projectId: string | null): Promise<void> {
  applyFollowups(await call<FollowupsView>('/api/followups', { method: 'POST', body: JSON.stringify({ ...checklist, projectId }) }));
}
