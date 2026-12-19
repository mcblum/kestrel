// v2/client.ts against a scripted `fetch`: the order requests go out in, and what waits on what. No server, no clocks.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NO_TOOLS } from '../../test-support.ts';
import type { StartOptions } from '@kestrel/agent-contract';
import type { OpencodeClient } from '@kestrel/provider-opencode/adapter/client';
import { startedEvent } from '@kestrel/provider-opencode/adapter/started';
import { CONFIG_WAIT_MS, configuredModelOf, INTERRUPT_UNCONFIRMED, STREAM_LOST, v2Client, type V2ClientOptions } from '@kestrel/provider-opencode/client';

interface Sent {
  method: string;
  path: string;
  signal?: AbortSignal | null;
  answer(status?: number, body?: unknown): void;
}

const MODEL = { id: 'm1', providerID: 'p1' };
/** What a request answered by itself gets: a message for a prompt, one model for the model list, nothing for the rest. */
function autoAnswer(path: string): [number, unknown?] {
  if (path.endsWith('/prompt')) return [200, { data: { id: 'msg_1' } }];
  if (path === '/api/model') return [200, { data: [MODEL] }];
  if (path === '/api/model/default') return [200, { data: MODEL }];
  return [204];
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
      if (auto(request)) request.answer(...autoAnswer(request.path));
    });
  });
  // Models are listed at once and counted as loaded at once, unless a test says otherwise.
  const client = v2Client({ url: 'http://127.0.0.1:9', authorization: 'Basic x' }, '/work', { modelsQuietMs: 0, ...options });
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
    expect(t.paths().filter((p) => p !== 'GET /api/model' && p !== 'GET /api/config').slice(-2)).toEqual(['POST /api/session/s1/interrupt', 'POST /api/session/s1/prompt']);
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

describe('OpenCode 2 client: models still loading after the start', () => {
  /** A server whose model list answers come from `lists` in turn (the last one again once they run out). */
  function loading(lists: unknown[][], options: V2ClientOptions) {
    let asked = 0;
    const t = scripted((request) => {
      if (request.path !== '/api/model') return true;
      request.answer(200, { data: lists[Math.min(asked++, lists.length - 1)] });
      return false;
    }, options);
    return { t, asked: () => asked };
  }
  const copilot = { id: 'gpt-6.3-astra', providerID: 'github-copilot', name: 'Astra 6.3' };
  const copilotMini = { id: 'gpt-6.3-astra-mini', providerID: 'github-copilot', name: 'Astra 6.3 mini' };
  const bedrock = { id: 'claude-opus-5-5', providerID: 'amazon-bedrock', name: 'Opus 5.5' };
  const cisco = { id: 'gpt-oss', providerID: 'cisco', name: 'GPT OSS' };
  const allProviders = (listed: Awaited<ReturnType<ReturnType<typeof scripted>['client']['provider']['list']>>) => (listed.data!.all as { id: string }[]).map((p) => p.id);

  it('takes the list only once the same models have been listed for the quiet time, not when the count repeats', async () => {
    // Two lists of the same length that are not the same list, then a provider that arrives after them: stopping at
    // the repeated count would miss Cisco.
    const { t } = loading([[copilot], [copilot, copilotMini], [copilot, bedrock], [copilot, bedrock, cisco]], { modelsQuietMs: 150 });
    const listed = await t.client.provider.list();
    const providers = (listed.data!.all as { id: string; models: Record<string, unknown> }[]).map((p) => [p.id, Object.keys(p.models)]);
    expect(providers).toEqual([['github-copilot', ['gpt-6.3-astra']], ['amazon-bedrock', ['claude-opus-5-5']], ['cisco', ['gpt-oss']]]);
  });

  it('gives up waiting after its time and takes the list as it is', async () => {
    const { t } = loading([[]], { modelsQuietMs: 150, modelsSettleMs: 300 });
    const started = Date.now();
    const listed = await t.client.provider.list();
    expect(listed.data!.all).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("reads OpenCode's default only once the models are loaded", async () => {
    const { t } = loading([[copilot], [copilot, bedrock]], { modelsQuietMs: 150 });
    await t.client.config.get();
    const paths = t.paths();
    expect(paths.indexOf('GET /api/model/default')).toBeGreaterThan(paths.lastIndexOf('GET /api/model'));
    expect(paths.filter((p) => p === 'GET /api/model').length).toBeGreaterThan(2);
  });

  it("holds a session's first prompt with no model until the models are loaded, so OpenCode's default is chosen from all of them", async () => {
    const { t } = loading([[copilot], [copilot, bedrock]], { modelsQuietMs: 150 });
    await open(t);
    await t.client.session.promptAsync({ sessionID: 's1', parts: [{ type: 'text', text: 'hello' }] });
    const paths = t.paths();
    expect(paths.indexOf('POST /api/session/s1/prompt')).toBeGreaterThan(paths.lastIndexOf('GET /api/model'));
    expect(paths.filter((p) => p === 'GET /api/model').length).toBeGreaterThan(2);
    // Once loaded, the server is not asked again: a second session's first prompt goes straight out.
    const before = paths.length;
    await t.client.session.promptAsync({ sessionID: 's2', parts: [{ type: 'text', text: 'hello' }] });
    expect(t.paths().slice(before)).toEqual(['POST /api/session/s2/prompt']);
  });

  it('does not hold a prompt that names its model', async () => {
    const { t, asked } = loading([[copilot], [copilot, bedrock]], { modelsQuietMs: 60_000 });
    await open(t);
    await t.client.session.promptAsync({ sessionID: 's1', model: 'amazon-bedrock/claude-opus-5-5', parts: [{ type: 'text', text: 'hello' }] });
    expect(asked()).toBe(0);
    expect(t.paths()).toEqual(['POST /api/session/s1/model', 'POST /api/session/s1/prompt']);
  });

  it('cancels a model-list request OpenCode never answers at the deadline, and takes the list it had last', async () => {
    let asked = 0;
    const t = scripted((request) => {
      if (request.path !== '/api/model') return true;
      // The first answer comes; every one after it never does.
      if (asked++ === 0) request.answer(200, { data: [copilot] });
      return false;
    }, { modelsQuietMs: 60_000, modelsSettleMs: 300 });
    const started = Date.now();
    expect(allProviders(await t.client.provider.list())).toEqual(['github-copilot']);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(t.sent.filter((s) => s.path === '/api/model').at(-1)!.signal?.aborted).toBe(true);
  });

  it("still sends a Default session's first prompt when the models cannot be listed: not answered in time, or refused", async () => {
    const silent = scripted((request) => request.path !== '/api/model', { modelsSettleMs: 200 });
    await open(silent);
    expect(await silent.client.session.promptAsync({ sessionID: 's1', parts: [{ type: 'text', text: 'hello' }] })).toMatchObject({ data: { id: 'msg_1' } });
    expect(silent.paths().at(-1)).toBe('POST /api/session/s1/prompt');

    const refused = scripted((request) => {
      if (request.path === '/api/model') return request.answer(503, { _tag: 'ServiceUnavailable', message: 'starting' }), false;
      return true;
    });
    await open(refused);
    expect(await refused.client.session.promptAsync({ sessionID: 's1', parts: [{ type: 'text', text: 'hello' }] })).toMatchObject({ data: { id: 'msg_1' } });
    // The picker still hears that the list could not be read.
    expect(await refused.client.provider.list()).toMatchObject({ error: { data: { message: 'starting' } } });
  });

  it('asks for the list again after the first wait, so a provider that loaded later is in the next list', async () => {
    const { t } = loading([[copilot], [copilot, bedrock]], { modelsQuietMs: 0 });
    expect(allProviders(await t.client.provider.list())).toEqual(['github-copilot']);
    expect(allProviders(await t.client.provider.list())).toEqual(['github-copilot', 'amazon-bedrock']);
  });

  it('holds a session with a silent model list once, shared by its start and its first prompt, not once each', async () => {
    const t = scripted((request) => request.path !== '/api/model', { modelsSettleMs: 300 });
    await open(t);
    const options = { directory: '/work', instruction: '', tools: NO_TOOLS, permission: 'ask' } as StartOptions;
    const started = Date.now();
    await startedEvent(t.client as unknown as OpencodeClient, 's1', options);
    expect(await t.client.session.promptAsync({ sessionID: 's1', parts: [{ type: 'text', text: 'hello' }] })).toMatchObject({ data: { id: 'msg_1' } });
    expect(Date.now() - started).toBeLessThan(550);
    expect(t.paths().filter((p) => p === 'GET /api/model')).toHaveLength(1);
    // The picker still asks afresh after the attempt that failed.
    await t.client.provider.list();
    expect(t.paths().filter((p) => p === 'GET /api/model')).toHaveLength(2);
  });

  /** A server listing `providers` from the start and its models from `lists` in turn. */
  function providersFirst(providers: string[], lists: unknown[][], options: V2ClientOptions) {
    let asked = 0;
    return scripted((request) => {
      if (request.path === '/api/provider') return request.answer(200, { data: providers.map((id) => ({ id, name: id })) }), false;
      if (request.path === '/api/model') return request.answer(200, { data: lists[Math.min(asked++, lists.length - 1)] }), false;
      return true;
    }, options);
  }

  it('the picker waits past the quiet time while a provider OpenCode lists has no model yet', async () => {
    // Copilot's list stays the same well past the quiet time; Bedrock's models come only later.
    const t = providersFirst(['github-copilot', 'amazon-bedrock'], [...Array(12).fill([copilot]), [copilot, bedrock]], { modelsQuietMs: 50, modelsSettleMs: 5_000 });
    expect(allProviders(await t.client.provider.list())).toEqual(['github-copilot', 'amazon-bedrock']);
  });

  it('the picker takes the list as it is when a listed provider never gets a model', async () => {
    const t = providersFirst(['github-copilot', 'amazon-bedrock'], [[copilot]], { modelsQuietMs: 50, modelsSettleMs: 400 });
    const started = Date.now();
    expect(allProviders(await t.client.provider.list())).toEqual(['github-copilot']);
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it("reads the configured model from OpenCode's configuration documents, the highest priority last, and nothing else", () => {
    const doc = (info: Record<string, unknown>) => ({ type: 'document', path: '/x/opencode.json', info });
    expect(configuredModelOf([doc({ model: 'github-copilot/gpt-6.3-astra' }), doc({ model: 'amazon-bedrock/claude-opus-5-5#high' })])).toBe('amazon-bedrock/claude-opus-5-5');
    expect(configuredModelOf({ data: [doc({ model: { providerID: 'groq', model: 'openai/gpt-oss-120b', variant: 'low' } })] })).toBe('groq/openai/gpt-oss-120b');
    expect(configuredModelOf([doc({ mcp: { servers: {} } }), { type: 'directory', path: '/x' }])).toBeNull();
    expect(configuredModelOf(undefined)).toBeNull();
  });

  /** A server whose configuration names `configured` and whose model list answers come from `lists` in turn. */
  function configuredAs(configured: string, lists: unknown[][], options: V2ClientOptions) {
    let asked = 0;
    return scripted((request) => {
      if (request.path === '/api/config') return request.answer(200, [{ type: 'document', path: '/x/opencode.json', info: { model: configured } }]), false;
      if (request.path === '/api/model') return request.answer(200, { data: lists[Math.min(asked++, lists.length - 1)] }), false;
      return true;
    }, options);
  }

  it("holds a Default session's first prompt past the quiet time until the model the configuration names is listed", async () => {
    // Copilot's list stays the same well past the quiet time; the configured Bedrock model comes only later.
    const t = configuredAs('amazon-bedrock/claude-opus-5-5', [...Array(12).fill([copilot]), [copilot, bedrock]], { modelsQuietMs: 50, modelsSettleMs: 5_000 });
    await open(t);
    await t.client.session.promptAsync({ sessionID: 's1', parts: [{ type: 'text', text: 'hello' }] });
    expect(t.paths().filter((p) => p === 'GET /api/model').length).toBeGreaterThanOrEqual(13);
    expect(t.paths().indexOf('POST /api/session/s1/prompt')).toBeGreaterThan(t.paths().lastIndexOf('GET /api/model'));
  });

  it('lets the prompt go at the deadline when the configured model is never listed', async () => {
    const t = configuredAs('amazon-bedrock/no-such-model', [[copilot]], { modelsQuietMs: 50, modelsSettleMs: 400 });
    await open(t);
    const started = Date.now();
    expect(await t.client.session.promptAsync({ sessionID: 's1', parts: [{ type: 'text', text: 'hello' }] })).toMatchObject({ data: { id: 'msg_1' } });
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('reads the model list beside a configuration that never answers, and the picker gets OpenCode\'s models', async () => {
    // The configuration is silent; the model list answers at once.
    const t = scripted((request) => request.path !== '/api/config', { modelsQuietMs: 50, modelsSettleMs: 12_000 });
    const started = Date.now();
    const listing = t.client.provider.list();
    await settle();
    // The list is asked for while the configuration has not answered.
    expect(t.paths().slice(0, 2).sort()).toEqual(['GET /api/config', 'GET /api/model']);
    expect(allProviders(await listing)).toEqual(['p1']);
    // Held only for the configuration's own deadline, never the list's.
    expect(Date.now() - started).toBeLessThan(CONFIG_WAIT_MS + 1_000);
    expect(t.sent.find((s) => s.path === '/api/config')!.signal?.aborted).toBe(true);

    const s2 = scripted((request) => request.path !== '/api/config', { modelsQuietMs: 50, modelsSettleMs: 12_000 });
    await open(s2);
    const prompted = Date.now();
    expect(await s2.client.session.promptAsync({ sessionID: 's1', parts: [{ type: 'text', text: 'hello' }] })).toMatchObject({ data: { id: 'msg_1' } });
    expect(Date.now() - prompted).toBeLessThan(CONFIG_WAIT_MS + 1_000);
  }, 15_000);
});
