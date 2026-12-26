import type { TitleProvider } from '../agents/title-providers.ts';
import { scheduleWords, upcoming } from '@kestrel/agent-contract/workflows';
import { Refused } from '@kestrel/agent-contract/core';
import { scheduleFromWords } from './schedule-from-words.ts';
import type { WebSocket, WebSocketServer } from 'ws';
import type { JobsService } from './service.ts';

export async function jobsRoute(parts: readonly string[], method: string, body: () => Promise<Record<string, unknown>>, service: JobsService, providers?: readonly TitleProvider[]) {
  if (parts[1] !== 'jobs') return null;
  const id = parts[2];
  if (parts.length === 2 && method === 'GET') return { status: 200, body: await service.view() };
  if (parts.length === 2 && method === 'POST') return { status: 201, body: await service.createJob(await body()) };
  if (parts.length === 3 && id === 'schedule-from-words' && method === 'POST') {
    const { text, zone } = await body();
    const now = Date.now();
    const result = await scheduleFromWords(text, zone, now, providers);
    if ('reason' in result) throw new Refused(result.reason);
    const { schedule } = result;
    return { status: 200, body: { schedule, words: scheduleWords(schedule), upcoming: upcoming(schedule, now, 3) } };
  }
  if (!id) return null;
  if (parts.length === 4 && method === 'POST' && (parts[3] === 'preflight' || parts[3] === 'run')) {
    return { status: 200, body: await service.action(id, parts[3] === 'run' ? 'job.run' : 'job.preflight', await body()) };
  }
  if (parts.length === 3 && method === 'PATCH') return { status: 200, body: await service.edit(id, await body()) };
  if (parts.length === 3 && method === 'DELETE') return { status: 200, body: await service.delete(id) };
  if (parts.length === 4 && method === 'POST' && parts[3] === 'pause') return { status: 200, body: await service.pause(id) };
  if (parts.length === 4 && method === 'POST' && parts[3] === 'resume') return { status: 200, body: await service.resume(id) };
  if (parts.length === 4 && method === 'POST' && parts[3] === 'clear') {
    const { occurrence, computer, cleared } = await body();
    return { status: 200, body: await service.clearFailure(id, occurrence, computer, cleared !== false) };
  }
  return null;
}

export function attachJobs(sockets: WebSocketServer, service: JobsService): () => void {
  const send = (ws: WebSocket, json: string) => ws.readyState === ws.OPEN && ws.send(json);
  const view = async () => JSON.stringify({ type: 'jobs', view: await service.view(), computers: service.computers(), here: service.here() });
  const failure = (error: unknown) => console.error('[kestrel] could not send jobs', error);
  const connected = (ws: WebSocket) => void view().then((json) => send(ws, json), failure);
  let previous: string | null = null;
  let pending = false;
  let closed = false;
  const refresh = () => {
    if (pending || closed) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      void view().then((json) => {
        if (closed || previous === json) return;
        previous = json;
        for (const ws of sockets.clients) send(ws, json);
      }, failure);
    });
  };
  sockets.on('connection', connected);
  const unsubscribe = service.onChange(refresh);
  return () => {
    closed = true;
    unsubscribe();
    sockets.off('connection', connected);
  };
}
