// What a click on a followup does (design/bearings-followups/): check an item, pin or close the pinned followup, open
// the reply it came from, and start a session from an item. Checks and the pin show at once (the store's copy is
// changed first) and are put back with the reason when the server refuses. A check goes through the session's own
// route, the one write (server session-routes.ts), so the inline card, the Followups tab and the pinned one agree.
import type { Agent, Followup } from '@kestrel/server/model';
import { itemPrompt, type FollowupRow, type FollowupsView } from '@kestrel/server/followups';
import { appStore, applyFollowups, call, messageFocus, messageFor, reportRefusal } from '../store.ts';
import { toasts } from '../toasts.ts';
import { openSession } from '../route.ts';

const held = (): FollowupsView | null => appStore.get().followups;

function changeRow(id: string, change: (row: FollowupRow) => FollowupRow): void {
  const view = held();
  if (view) applyFollowups({ ...view, rows: view.rows.map((row) => row.id === id ? change(row) : row) });
}

const endpoint = (sessionId: string | null, turn: string) => sessionId === null ? `/api/followups/${encodeURIComponent(turn)}` : `/api/sessions/${encodeURIComponent(sessionId)}/followup/${encodeURIComponent(turn)}`;

/** Check or uncheck one item; the store's copy first, back as it was when the server refuses. */
export async function checkItem(where: { sessionId: string | null; turn: string; id: string }, item: number, checked: boolean, items: Followup['items']): Promise<void> {
  const before = held()?.rows.find((row) => row.id === where.id);
  changeRow(where.id, (row) => ({ ...row, items: row.items.map((entry, i) => i === item ? { ...entry, checked } : entry) }));
  try {
    await call(endpoint(where.sessionId, where.turn), { method: 'PATCH', body: JSON.stringify({ item, checked, outline: items.map(entry => [entry.text, entry.depth ?? 0]) }) });
  } catch (error) {
    if (before) changeRow(where.id, row => ({ ...row, items: row.items.map((entry, i) =>
      i === item && entry.text === before.items[i]?.text && entry.depth === before.items[i]?.depth && entry.checked === checked
        ? { ...entry, checked: before.items[i]!.checked } : entry) }));
    reportRefusal(messageFor(error));
  }
}

export async function archiveFollowup(row: Pick<FollowupRow, 'sessionId' | 'turn' | 'title'>, archived: boolean, announce = true): Promise<void> {
  try {
    await call(endpoint(row.sessionId, row.turn), { method: 'PATCH', body: JSON.stringify({ followupArchived: archived }) });
    if (announce) toasts.show(`“${row.title}” ${archived ? 'archived' : 'restored'}`, () => archiveFollowup(row, !archived, false));
  } catch (error) {
    reportRefusal(messageFor(error));
  }
}

export async function editFollowup(sessionId: string | null, turn: string, original: Followup, edit: Followup, itemOrigins: (number | null)[]): Promise<void> {
  await call(endpoint(sessionId, turn), { method: 'PATCH', body: JSON.stringify({ original, edit, itemOrigins }) });
}

/** Make a followup from a finished reply; null when the reply has none. */
export async function createFollowup(sessionId: string, turn: string): Promise<Followup | null> {
  return (await call<{ followup: Followup | null }>(endpoint(sessionId, turn), { method: 'POST', body: '{}' })).followup;
}

/** Pin a followup beside every page, or (null) close the pinned one, which unpins it. */
export async function pinFollowup(id: string | null): Promise<void> {
  const view = held();
  if (view) applyFollowups({ ...view, pinned: id });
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

/** Start a new session from one item (Start session) or to ask about it (Ask a question), in the source's project with its agent. */
export async function startFromItem(kind: 'start' | 'ask', row: FollowupRow, item: number, typed: string, { projectId, folderId }: { projectId: string | null; folderId: string | null }, availableAgent?: Agent, launchKey?: string): Promise<void> {
  const state = appStore.get();
  const session = row.sessionId ? state.sessionsById.get(row.sessionId) ?? state.workspace?.archived.sessions.find(s => s.id === row.sessionId) : null;
  if (row.sessionId && !session) throw new Error('The source session is unavailable.');
  const agent = session?.agent ?? availableAgent;
  if (!agent) throw new Error('Connect an agent in Settings to start a session.');
  const project = state.workspace?.projects.find(p => p.id === projectId);
  if (projectId && !project) throw new Error('This project is no longer available.');
  if (project?.folders.length && !project.folders.some(folder => folder.id === folderId)) throw new Error('Choose a project folder first.');
  const entry = row.items[item];
  if (!entry) throw new Error('That item was removed.');
  const url = endpoint(row.sessionId, row.turn);
  if (kind === 'start' && launchKey) {
    await call(url, { method: 'PATCH', body: JSON.stringify({
      item, launchKey, outline: row.items.map(entry => [entry.text, entry.depth ?? 0]),
    }) });
  }
  const { id } = await call<{ id: string }>('/api/sessions', {
    method: 'POST',
    body: JSON.stringify({ agent, projectId, folderId, groupId: null, prompt: itemPrompt(kind, row, item, typed) }),
  });
  if (kind === 'start' && launchKey) {
    try {
      await call(url, { method: 'PATCH', body: JSON.stringify({ launchKey, launchedSessionId: id }) });
    } catch (error) {
      reportRefusal(`Session started, but its followup link could not be saved. ${messageFor(error)}`);
    }
  }
  openSession(id);
}

export async function saveNewFollowup(checklist: Followup, projectId: string | null): Promise<void> {
  applyFollowups(await call<FollowupsView>('/api/followups', { method: 'POST', body: JSON.stringify({ ...checklist, projectId }) }));
}
