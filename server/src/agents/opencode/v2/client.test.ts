// v2/client.ts against a scripted `fetch`: the order requests go out in, and what waits on what. No server, no clocks.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INTERRUPT_UNCONFIRMED, STREAM_LOST, v2Client, type V2ClientOptions } from './client.ts';

interface Sent {
  method: string;
  path: string;
  signal?: AbortSignal | null;
  answer(status?: number, body?: unknown): void;
}

/** A fake OpenCode 2: the event stream is fed by `frame`, every other request waits in `sent` until it is answered. */
function scripted(auto: (sent: Sent) => boolean = () => true, options: V2ClientOptions = {}) {
  const sent: Sent[] = [];
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const encoder = new TextEncoder();
  let n = 0;
  const frame = (type: string, data: Record<string, unknown>) => stream.enqueue(encoder.encode(`data: ${JSON.stringify({ id: `evt_${++n}`, created: n, type, data })}\n\n`));
  vi.stubGlobal('fetch', (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/event') {
      const body = new ReadableStream<Uint8Array>({ start: (controller) => void (stream = controller) });
      // A cancelled stream fails its reader, as a real connection's does.
      init.signal?.addEventListener('abort', () => { try { stream.error(new Error('The stream was cancelled.')); } catch { /* already closed */ } });
      queueMicrotask(() => frame('server.connected', {}));
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    }
    return new Promise<Response>((resolve, reject) => {
      const request: Sent = { method: init.method ?? 'GET', path: url.pathname, signal: init.signal, answer: (status = 204, body) => resolve(new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) };
      init.signal?.addEventListener('abort', () => reject(new Error('The request was cancelled.')));
      sent.push(request);
      if (auto(request)) request.answer(request.path.endsWith('/prompt') ? 200 : 204, request.path.endsWith('/prompt') ? { data: { id: 'msg_1' } } : undefined);
    });
  });
  const client = v2Client({ url: 'http://127.0.0.1:9', authorization: 'Basic x' }, '/work', options);
  const paths = () => sent.map((s) => `${s.method} ${s.path}`);
  return { client, sent, frame, paths, end: () => stream.close(), cut: (error: Error) => stream.error(error) };
}

/** Lets what is already queued run: the stream's reader, then what it started. */
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function open(t: ReturnType<typeof scripted>) {
  const { stream } = await t.client.event.subscribe();
  const events: { type: string; properties: Record<string, unknown> }[] = [];
  let failure: unknown = null;
  void (async () => {
    try {
      for await (const event of stream) events.push(event);
    } catch (error) {
      failure = error;
    }
  })();
  await settle();
  return { events, failure: () => failure };
}

afterEach(() => vi.unstubAllGlobals());

describe('OpenCode 2 client: stop', () => {
  it('interrupts a sub-agent that only starts after its parent was stopped', async () => {
    const t = scripted();
    await open(t);
    t.frame('session.execution.started', { sessionID: 'parent' });
    t.frame('session.created', { sessionID: 'child', parentID: 'parent' });
    await settle();
    await t.client.session.abort({ sessionID: 'parent' });
    expect(t.paths()).toEqual(['POST /api/session/parent/interrupt']);
    // The child had been created but had not started when the stop came: it starts now, and so does one under it.
    t.frame('session.execution.started', { sessionID: 'child' });
    t.frame('session.created', { sessionID: 'grandchild', parentID: 'child' });
    t.frame('session.execution.started', { sessionID: 'grandchild' });
    await settle();
    expect(t.paths().slice(1)).toEqual(['POST /api/session/child/interrupt', 'POST /api/session/grandchild/interrupt']);
  });

  it('sends the next prompt only once an interrupt it sent by itself has been answered', async () => {
    const held: Sent[] = [];
    // The stop's own interrupt is answered at once; the one sent when the session starts again by itself is held.
    const t = scripted((request) => !(request.path.endsWith('/interrupt') && held.length === 0 && t.sent.filter((s) => s.path.endsWith('/interrupt')).length > 1 && held.push(request) > 0));
    await open(t);
    t.frame('session.execution.started', { sessionID: 's1' });
    await settle();
    await t.client.session.abort({ sessionID: 's1' });
    t.frame('session.execution.interrupted', { sessionID: 's1', reason: 'user' });
    t.frame('session.execution.started', { sessionID: 's1' });
    await settle();
    expect(held).toHaveLength(1);
    const prompted = t.client.session.promptAsync({ sessionID: 's1', parts: [{ type: 'text', text: 'next' }] });
    await settle();
    // The interrupt is still on its way: the prompt has not gone out, so it cannot be the thing interrupted.
    expect(t.paths().filter((p) => p.endsWith('/prompt'))).toEqual([]);
    held[0]!.answer();
    await prompted;
    expect(t.paths().slice(-2)).toEqual(['POST /api/session/s1/interrupt', 'POST /api/session/s1/prompt']);
    // Given work again, it is not interrupted when that work starts.
    t.frame('session.execution.started', { sessionID: 's1' });
    await settle();
    expect(t.paths().filter((p) => p.endsWith('/interrupt'))).toHaveLength(2);
  });
});

describe('OpenCode 2 client: an interrupt of its own that OpenCode never answers', () => {
  /** A stopped session that started again by itself, with the interrupt Kestrel then sent left unanswered. */
  async function stalled(options: V2ClientOptions) {
    const t = scripted((request) => !(request.path.endsWith('/interrupt') && t.sent.filter((s) => s.path.endsWith('/interrupt')).length > 1), options);
    const stream = await open(t);
    t.frame('session.execution.started', { sessionID: 's1' });
    await settle();
    await t.client.session.abort({ sessionID: 's1' });
    t.frame('session.execution.interrupted', { sessionID: 's1', reason: 'user' });
    t.frame('session.execution.started', { sessionID: 's1' });
    await settle();
    const interrupt = t.sent.filter((s) => s.path.endsWith('/interrupt'))[1]!;
    return { t, stream, interrupt };
  }

  it('with the stream alive: after its time the next prompt is refused with the reason, the request cancelled and the stream closed', async () => {
    const { t, stream, interrupt } = await stalled({ interruptConfirmMs: 30 });
    const prompted = await t.client.session.promptAsync({ sessionID: 's1', parts: [{ type: 'text', text: 'next' }] });
    expect(prompted).toMatchObject({ error: { data: { message: INTERRUPT_UNCONFIRMED } } });
    expect(interrupt.signal?.aborted).toBe(true);
    expect(t.paths().filter((p) => p.endsWith('/prompt'))).toEqual([]);
    await settle();
    // The client is over: its stream fails with the reason, so the handle ends the process, and it takes no more work.
    expect(stream.failure()).toMatchObject({ message: INTERRUPT_UNCONFIRMED });
    expect(await t.client.session.promptAsync({ sessionID: 's1', parts: [] })).toMatchObject({ error: { data: { message: INTERRUPT_UNCONFIRMED } } });
    expect(await t.client.session.summarize({ sessionID: 's1' })).toMatchObject({ error: {} });
  });

  it('after the stream ended: the waiting prompt is refused at once and the interrupt cancelled, long before its time', async () => {
    const { t, interrupt } = await stalled({ interruptConfirmMs: 60 * 60_000 });
    const prompted = t.client.session.promptAsync({ sessionID: 's1', parts: [{ type: 'text', text: 'next' }] });
    await settle();
    expect(interrupt.signal?.aborted).toBe(false);
    t.end();
    expect(await prompted).toMatchObject({ error: { data: { message: STREAM_LOST } } });
    expect(interrupt.signal?.aborted).toBe(true);
    expect(t.paths().filter((p) => p.endsWith('/prompt'))).toEqual([]);
  });
});

describe('OpenCode 2 client: compaction', () => {
  it('answers when the compaction ends', async () => {
    const t = scripted();
    await open(t);
    const compacting = t.client.session.summarize({ sessionID: 's1' });
    await settle();
    t.frame('session.compaction.ended', { sessionID: 's1', reason: 'manual', text: 'summary' });
    expect(await compacting).toEqual({ data: true });
  });

  it('gives up, and cancels the request, when the stream ends while OpenCode has not answered the request', async () => {
    const t = scripted((request) => !request.path.endsWith('/compact'));
    const stream = await open(t);
    const compacting = t.client.session.summarize({ sessionID: 's1' });
    await settle();
    const request = t.sent.find((s) => s.path.endsWith('/compact'))!;
    expect(request.signal?.aborted).toBe(false);
    t.end();
    expect(await compacting).toMatchObject({ error: { data: { message: STREAM_LOST } } });
    expect(request.signal?.aborted).toBe(true);
    await settle();
    expect(stream.failure()).toBeInstanceOf(Error);
  });

  it('is settled by the compaction\'s own end while the request is still unanswered, and cancels the request', async () => {
    const t = scripted((request) => !request.path.endsWith('/compact'));
    await open(t);
    const compacting = t.client.session.summarize({ sessionID: 's1' });
    await settle();
    const request = t.sent.find((s) => s.path.endsWith('/compact'))!;
    t.frame('session.compaction.ended', { sessionID: 's1', reason: 'manual', text: 'summary' });
    expect(await compacting).toEqual({ data: true });
    expect(request.signal?.aborted).toBe(true);
    // The stream closing afterwards leaves nothing waiting.
    t.end();
    await settle();
  });

  it('reports a failed compaction that is reported before the request is answered', async () => {
    const t = scripted((request) => !request.path.endsWith('/compact'));
    await open(t);
    const compacting = t.client.session.summarize({ sessionID: 's1' });
    await settle();
    t.frame('session.compaction.failed', { sessionID: 's1', reason: 'manual', error: { type: 'compaction.unavailable', message: 'Nothing to compact yet' } });
    expect(await compacting).toMatchObject({ error: { name: 'compaction.unavailable' } });
    expect(t.sent.find((s) => s.path.endsWith('/compact'))!.signal?.aborted).toBe(true);
  });

  it('gives up when the stream ends after the request was taken, and refuses when there is no stream', async () => {
    const t = scripted();
    await open(t);
    const compacting = t.client.session.summarize({ sessionID: 's1' });
    await settle();
    t.end();
    expect(await compacting).toMatchObject({ error: { data: { message: STREAM_LOST } } });
    expect(await t.client.session.summarize({ sessionID: 's1' })).toMatchObject({ error: { data: { message: STREAM_LOST } } });
  });
});

describe('OpenCode 2 client: a stream that ends', () => {
  it('on a clean end, says every working session failed and is idle, then fails the stream', async () => {
    const t = scripted();
    const stream = await open(t);
    t.frame('session.execution.started', { sessionID: 's1' });
    await settle();
    t.end();
    await settle();
    expect(stream.events.slice(-3).map((e) => e.type)).toEqual(['session.error', 'session.status', 'session.idle']);
    expect(stream.events.at(-3)!.properties.error).toMatchObject({ name: 'EventStreamLost' });
    expect(stream.failure()).toMatchObject({ message: STREAM_LOST });
  });

  it('on a cut connection whose read throws (fetch\'s "fetch failed"), still fails it as the stream ending, with the cause', async () => {
    const t = scripted();
    const stream = await open(t);
    t.frame('session.execution.started', { sessionID: 's1' });
    await settle();
    t.cut(new TypeError('fetch failed'));
    await settle();
    expect(stream.events.at(-3)!.properties.error).toMatchObject({ name: 'EventStreamLost' });
    expect(stream.failure()).toMatchObject({ message: `${STREAM_LOST} (fetch failed)` });
  });
});
