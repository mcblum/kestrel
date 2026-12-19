// The followups' HTTP routes and their own channel (design/bearings-followups/). The UI's only.
//
//   GET /api/followups                     200 FollowupsView (shared/followups.ts)
//   PUT /api/followups/pinned  { id }      200 FollowupsView | 400 | 409 { error }    id: a followup's id, or null to unpin
//
// An item is checked through the session's own route (PATCH /api/sessions/<id>/followup/<turn>, session-routes.ts),
// the one write; the view is pushed whole to every window as `{ "type": "followups", "view": … }` when one connects and
// whenever it changes.
import type { WebSocket, WebSocketServer } from 'ws';
import { Refused } from '@kestrel/agent-contract/refused';
import type { FollowupsService } from './service.ts';

export type FollowupsAnswer = { status: number; body: unknown };

export async function followupsRoute(parts: readonly string[], method: string, readBody: () => Promise<Record<string, unknown>>, service: FollowupsService): Promise<FollowupsAnswer | null> {
  if (parts[1] !== 'followups' || parts.length > 3) return null;
  if (parts.length === 2 && method === 'GET') return { status: 200, body: await service.view() };
  if (parts.length === 2 && method === 'POST') return { status: 201, body: await service.saveManual(null, await readBody()) };
  if (parts.length === 3 && method === 'PATCH') return { status: 200, body: await service.saveManual(parts[2]!, await readBody()) };
  if (parts[2] === 'archive' && method === 'PUT') {
    const { id, archived } = await readBody();
    if (typeof id !== 'string' || !id || typeof archived !== 'boolean') return { status: 400, body: { error: 'Choose a followup and its archive state.' } };
    await service.patch({ id }, { followupArchived: archived }, false);
    return { status: 200, body: await service.view() };
  }
  if (parts[2] === 'pinned' && method === 'PUT') {
    const { id } = await readBody();
    if (id !== null && (typeof id !== 'string' || !id || id.length > 1024)) return { status: 400, body: { error: 'id must be a followup id or null.' } };
    try {
      return { status: 200, body: await service.setPinned(id) };
    } catch (error) {
      if (error instanceof Refused) return { status: 409, body: { error: error.message } };
      throw error;
    }
  }
  return null;
}

/** The followups' own channel: the view to each window as it connects, and again whenever it changes. */
export function attachFollowups(sockets: WebSocketServer, service: FollowupsService): () => void {
  const sendTo = (ws: WebSocket, json: string) => ws.readyState === ws.OPEN && ws.send(`{"type":"followups","view":${json}}`);
  const connected = (ws: WebSocket) => void service.viewJson().then((json) => sendTo(ws, json), (error: unknown) => console.error('[kestrel] could not send followups', error instanceof Error ? error.message : 'unknown error'));
  sockets.on('connection', connected);
  const unsubscribe = service.onChange((json) => {
    for (const ws of sockets.clients) sendTo(ws, json);
  });
  return () => {
    sockets.off('connection', connected);
    unsubscribe();
  };
}
