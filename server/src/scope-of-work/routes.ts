// The Scope of Work's HTTP routes and its own channel (shared/scope-of-work.ts). What the user can do to a scope, each
// one route and the same action a phone asks for (connect/dispatcher.ts, `scope.*`) and the orchestrator's
// scope_of_work tool calls: the book's own changes, every refusal with its reason.
//
//   GET  /api/scopes                                  200 ScopesView
//   POST /api/scopes/<session>/move         { part, by }      200 ScopesView      by: places, negative earlier (isMoveBy)
//   POST /api/scopes/<session>/remove       { parts }         200 { removed }     kept for Undo
//   POST /api/scopes/<session>/restore      { parts }         200 { restored }    the Undo of a removal
//   PUT  /api/scopes/<session>/out-of-scope { lines }         200 { lines }
//
// The view is pushed whole to every window as `{ "type": "scopes", "view": … }` when one connects and whenever it changes.
import type { WebSocket, WebSocketServer } from 'ws';
import { Refused } from '@kestrel/agent-contract/refused';
import type { ScopeBook } from './book.ts';
import { isMoveBy, MOVE_BY_REFUSAL } from '@kestrel/agent-contract/shared/scope-of-work';

export type ScopesAnswer = { status: number; body: unknown };

const ids = (value: unknown): string[] | null => (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string' && v.length > 0 && v.length < 200) ? (value as string[]) : null);

/** One change a person asks of a scope, by its name: the route's and a phone's (`scope.move`, …). */
export async function scopeAction(book: ScopeBook, session: string, action: 'move' | 'remove' | 'restore' | 'out-of-scope', body: Record<string, unknown>): Promise<unknown> {
  if (action === 'move') {
    if (typeof body.part !== 'string' || !isMoveBy(body.by)) throw new Refused(MOVE_BY_REFUSAL);
    await book.move(session, body.part, body.by);
    return book.view();
  }
  if (action === 'remove' || action === 'restore') {
    const parts = ids(body.parts);
    if (!parts) throw new Refused('Choose the queued parts by their ids.');
    return action === 'remove' ? { removed: await book.remove(session, parts) } : { restored: await book.restore(session, parts) };
  }
  // The window's edit names the lines it began from: one made from lines that changed since, by so much as a letter, is refused (`OUT_OF_SCOPE_CHANGED`).
  const from = body.from;
  if (!Array.isArray(from) || from.some((line) => typeof line !== 'string')) throw new Refused('Send the lines the edit began from as from.');
  return { lines: await book.outOfScope(session, body.lines, from as string[]) };
}

const ACTIONS: Record<string, { method: string; action: 'move' | 'remove' | 'restore' | 'out-of-scope' }> = {
  move: { method: 'POST', action: 'move' },
  remove: { method: 'POST', action: 'remove' },
  restore: { method: 'POST', action: 'restore' },
  'out-of-scope': { method: 'PUT', action: 'out-of-scope' },
};

/** Runs a person's change of a scope so that what it changed of the plan shows as a card (`SessionRuntime.scopeReceipt`). */
export type ScopeReceiptRun = <T>(sessionId: string, work: () => Promise<T>) => Promise<T>;

export async function scopesRoute(parts: readonly string[], method: string, readBody: () => Promise<Record<string, unknown>>, book: ScopeBook, receipt?: ScopeReceiptRun): Promise<ScopesAnswer | null> {
  if (parts[1] !== 'scopes') return null;
  if (parts.length === 2 && method === 'GET') return { status: 200, body: await book.view() };
  const named = parts.length === 4 ? ACTIONS[parts[3]!] : undefined;
  if (!named || named.method !== method || !parts[2]) return null;
  try {
    const session = parts[2];
    const body = await readBody();
    const work = () => scopeAction(book, session, named.action, body);
    return { status: 200, body: await (receipt ? receipt(session, work) : work()) };
  } catch (error) {
    if (error instanceof Refused) return { status: 409, body: { error: error.message } };
    throw error;
  }
}

/** The scopes' own channel: the view to each window as it connects, and again whenever it changes. */
export function attachScopes(sockets: WebSocketServer, book: ScopeBook): () => void {
  const sendTo = (ws: WebSocket, json: string) => ws.readyState === ws.OPEN && ws.send(`{"type":"scopes","view":${json}}`);
  const send = (targets: Iterable<WebSocket>) => void book.view().then((view) => {
    const json = JSON.stringify(view);
    for (const ws of targets) sendTo(ws, json);
  }, (error: unknown) => console.error('[kestrel] could not send the Scopes of Work', error instanceof Error ? error.message : 'unknown error'));
  const connected = (ws: WebSocket) => send([ws]);
  sockets.on('connection', connected);
  const unsubscribe = book.onChange(() => send(sockets.clients));
  return () => {
    sockets.off('connection', connected);
    unsubscribe();
  };
}
