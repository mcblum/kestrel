// Bearings' HTTP routes and its own channel (docs/designs/bearings.md, stage 1). The UI's only; a phone has no
// operation for it yet.
//
//   GET   /api/bearings                                        200 BearingsView (shared/bearings-status.ts)
//   PUT   /api/bearings/on        { on, backfill? }            200 BearingsView | 400 { error }
//                                  backfill: { days: '7' | '30' | '90' | 'all', includeImported? }
//   PATCH /api/bearings/settings  { reading?, placing?, limits? } 200 BearingsView | 400 | 409 { error }
//   PUT   /api/bearings/hidden    { id, hidden }                200 BearingsView | 400 { error }
//   POST  /api/bearings/refresh                                200 BearingsView | 409 { error }
//   GET   /api/bearings/backfill?days=30&includeImported=1     200 BackfillCount | 400 { error }
//   POST  /api/bearings/backfill  { days, includeImported? }   200 BearingsView | 400 | 409 { error }
//   POST  /api/bearings/stop                                   200 BearingsView
//
// The view is pushed whole to every window as `{ "type": "bearings", "view": … }` when one connects and whenever it
// changes; never through the workspace state.
import type { WebSocket, WebSocketServer } from 'ws';
import { isBackfillChoice, type BackfillChoice } from '@kestrel/bearings';
import { BearingsRefused, type BearingsService } from './service.ts';

export type BearingsAnswer = { status: number; body: unknown };
type ReadBody = () => Promise<Record<string, unknown>>;

const BACKFILL_WORDS = "days must be '7', '30', '90' or 'all'.";

const choiceOf = (raw: unknown): BackfillChoice | null => {
  const text = typeof raw === 'number' ? String(raw) : raw;
  return isBackfillChoice(text) ? text : null;
};

const bad = (error: string): BearingsAnswer => ({ status: 400, body: { error } });

async function act(service: BearingsService, run: () => Promise<unknown>): Promise<BearingsAnswer> {
  try {
    await run();
  } catch (error) {
    if (error instanceof BearingsRefused) return { status: 409, body: { error: error.message } };
    throw error;
  }
  return { status: 200, body: await service.viewJson() };
}

export async function bearingsRoute(parts: readonly string[], method: string, readBody: ReadBody, query: URLSearchParams, service: BearingsService): Promise<BearingsAnswer | null> {
  if (parts[1] !== 'bearings' || parts.length > 3) return null;
  const what = parts[2] ?? '';
  if (what === '' && method === 'GET') return { status: 200, body: await service.viewJson() };
  if (what === 'on' && method === 'PUT') {
    const body = await readBody();
    if (typeof body.on !== 'boolean') return bad('on must be true or false.');
    if (body.backfill === undefined || body.backfill === null) return act(service, () => service.setOn(body.on as boolean));
    if (!body.on) return bad('A backfill is chosen only when switching on.');
    const backfill = body.backfill as Record<string, unknown>;
    const choice = typeof backfill === 'object' ? choiceOf(backfill.days) : null;
    if (!choice) return bad(BACKFILL_WORDS);
    return act(service, () => service.setOn(true, { choice, includeImported: backfill.includeImported === true }));
  }
  if (what === 'dismissed' && method === 'PUT') {
    const { id, dismissed } = await readBody();
    if (typeof id !== 'string' || id.length > 1024 || !/^[^\s:]+:\S+:(?:0|[1-9]\d*)$/u.test(id) || typeof dismissed !== 'boolean') return bad('A moment id and dismissed state are required.');
    return act(service, () => service.dismissFollowUp(id, dismissed));
  }
  if (what === 'hidden' && method === 'PUT') {
    const { id, hidden } = await readBody();
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || typeof hidden !== 'boolean') {
      return bad('A bearing id and hidden state are required.');
    }
    return act(service, () => service.setHidden(id, hidden));
  }
  if (what === 'settings' && method === 'PATCH') {
    const body = await readBody();
    return act(service, () => service.setSettings({ ...('customModel' in body ? { customModel: body.customModel } : {}), ...('reading' in body ? { reading: body.reading } : {}), ...('placing' in body ? { placing: body.placing } : {}), ...('limits' in body ? { limits: body.limits } : {}), ...('lead' in body ? { lead: body.lead } : {}) }));
  }
  if (what === 'regenerate' && method === 'GET') return { status: 200, body: await service.regenerateCount() };
  if (what === 'daily-sessions' && method === 'GET') {
    const start = Number(query.get('start') || NaN);
    const end = Number(query.get('end') || NaN);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end || end - start > 73 * 3_600_000)
      return bad('A daily brief period of up to three local calendar days is required.');
    return { status: 200, body: await service.dailySessions(start, end) };
  }
  if (what === 'regenerate-day' && method === 'POST') {
    const { start, end } = await readBody();
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start >= end || end - start > 73 * 3_600_000) return bad('A daily brief period of up to three local calendar days is required.');
    return act(service, () => service.regenerate({ start, end }));
  }
  if (what === 'regenerate' && method === 'POST') return act(service, () => service.regenerate());
  if (what === 'refresh' && method === 'POST') return act(service, () => service.refresh());
  if (what === 'backfill' && method === 'GET') {
    const choice = choiceOf(query.get('days'));
    if (!choice) return bad(BACKFILL_WORDS);
    return { status: 200, body: await service.backfillCount(choice, query.get('includeImported') === '1' || query.get('includeImported') === 'true') };
  }
  if (what === 'backfill' && method === 'POST') {
    const body = await readBody();
    const choice = choiceOf(body.days);
    if (!choice) return bad(BACKFILL_WORDS);
    return act(service, () => service.backfill(choice, body.includeImported === true));
  }
  if (what === 'stop' && method === 'POST') return act(service, () => service.stop());
  return null;
}

/**
 * Bearings' own channel: the view to each window as it connects, and again whenever it changes. It listens only while a
 * window is connected: a computer nobody is looking at (a worker node) never works the view out.
 */
export function attachBearings(sockets: WebSocketServer, service: BearingsService): () => void {
  const sendTo = (ws: WebSocket, json: string) => ws.readyState === ws.OPEN && ws.send(`{"type":"bearings","view":${json}}`);
  let unsubscribe: (() => void) | null = null;
  const push = (json: string) => {
    for (const ws of sockets.clients) sendTo(ws, json);
  };
  const connected = (ws: WebSocket) => {
    unsubscribe ??= service.onChange(push);
    ws.once('close', () => {
      if ([...sockets.clients].some((other) => other !== ws && other.readyState === other.OPEN)) return;
      unsubscribe?.();
      unsubscribe = null;
    });
    void service.viewJson().then((json) => sendTo(ws, json), (error: unknown) => console.error('[kestrel] could not send Bearings', error instanceof Error ? error.message : 'unknown error'));
  };
  sockets.on('connection', connected);
  return () => {
    sockets.off('connection', connected);
    unsubscribe?.();
  };
}
