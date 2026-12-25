// The OpenCode adapter against a fake OpenCode 2 server (fixtures/fake-opencode2-serve.mjs): the same
// adapter as for OpenCode 1, through v2/client.ts. No clocks: every wait is for an event.
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NO_TOOLS } from '../../test-support.ts';
import type { AgentEvent, StartOptions } from '@kestrel/agent-contract';
import { STREAM_ENDED } from '@kestrel/provider-opencode/adapter/handle';
import { nodeLauncher, opencodeAdapter } from '@kestrel/provider-opencode';
import { NOT_SIGNED_IN, type Launch } from '@kestrel/provider-opencode/adapter/process';
import { FORM_NOT_SHOWN, MODELS_SETTLE_MS, v2Client } from '@kestrel/provider-opencode/client';

const FAKE = join(import.meta.dirname, '..', 'fixtures', 'fake-opencode2-serve.mjs');
const servers: Awaited<ReturnType<Launch>>[] = [];
const fakeLaunch: Launch = async (options) => {
  // The fake lists its models at once: a short quiet time keeps every Default session from waiting MODELS_QUIET_MS.
  const server = { ...(await nodeLauncher(FAKE, [], 2)(options)), clientOptions: { modelsQuietMs: 50 } };
  servers.push(server);
  return server;
};
afterEach(() => {
  for (const server of servers.splice(0)) server.kill();
});

const KESTREL_MCP = { url: 'http://127.0.0.1:1/mcp/s-1', token: 'session-token' };

function setup(scenario: string, permission: StartOptions['permission'] = 'ask', more: Partial<StartOptions> = {}, extraEnv: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kestrel-opencode2-'));
  const log = join(dir, 'received.jsonl');
  const env = { PATH: process.env.PATH, HOME: dir, FAKE_OPENCODE_SCENARIO: scenario, FAKE_OPENCODE_LOG: log, ...extraEnv };
  const adapter = opencodeAdapter({ launch: fakeLaunch, env, probeDirectory: dir, log: () => undefined });
  const options: StartOptions = { directory: dir, instruction: 'Standing instruction.', tools: NO_TOOLS, permission, kestrelMcp: KESTREL_MCP, ...more };
  const events: AgentEvent[] = [];
  const watchers: { pred: (e: AgentEvent) => boolean; resolve: (e: AgentEvent) => void }[] = [];
  const emit = (e: AgentEvent) => {
    events.push(e);
    for (const w of [...watchers]) if (w.pred(e)) watchers.splice(watchers.indexOf(w), 1) && w.resolve(e);
  };
  const next = <T extends AgentEvent['type']>(type: T, after = 0) =>
    new Promise<Extract<AgentEvent, { type: T }>>((resolve) => {
      const match = (e: AgentEvent) => e.type === type;
      const seen = events.slice(after).find(match);
      if (seen) return resolve(seen as Extract<AgentEvent, { type: T }>);
      watchers.push({ pred: match, resolve: resolve as (e: AgentEvent) => void });
    });
  const received = (): Record<string, any>[] => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const requests = (method: string, path: RegExp) => received().filter((m) => m.kind === 'request' && m.method === method && path.test(m.path));
  return { adapter, options, events, emit, next, received, requests, dir };
}

describe('OpenCode adapter, against a fake OpenCode 2 server', () => {
  it('starts a session under /api, streams the reply and ends the turn with its cost and context', async () => {
    const t = setup('reply', 'ask', { model: 'fakeprov/fake-1', effort: 'high' });
    const handle = t.adapter.start(t.options, 'hi', t.emit);
    expect(await t.next('started')).toMatchObject({ agentSessionId: 'ses_fake1', model: 'fakeprov/fake-1', kestrelTools: 'connected', missing: [] });
    await t.next('prompt-accepted');
    expect(await t.next('done')).toEqual({ type: 'done', reason: 'complete', costUsd: 0.0042, tokens: { input: 2000, output: 30 } });
    expect(t.events.filter((e) => e.type === 'message').map((e) => (e as { text: string }).text)).toEqual(['hel', 'hello', 'hello']);
    expect(await t.next('context')).toMatchObject({ usage: { model: 'fakeprov/fake-1', usedTokens: 2020, windowTokens: 200000 } });
    expect(t.requests('POST', /^\/api\/session$/)[0]!.body).toEqual({ title: 'Kestrel', location: { directory: t.dir }, permissions: [] });
    expect(t.requests('POST', /\/model$/)[0]!.body).toEqual({ model: { id: 'fake-1', providerID: 'fakeprov', variant: 'high' } });
    expect(t.requests('POST', /\/agent$/)[0]!.body).toEqual({ agent: 'build' });
    expect(t.requests('POST', /\/prompt$/)[0]!.body).toEqual({ text: 'hi' });
    expect(t.requests('GET', /^\/api\/command$/)[0]!.directory).toBe(t.dir);
    await handle.close!();
  });

  it("gives the process OpenCode 2's configuration and no --pure", async () => {
    const t = setup('reply', 'ask', { setup: { loadSettings: false, inProject: true, mcpServers: {} } as StartOptions['setup'] });
    const handle = t.adapter.start(t.options, 'hi', t.emit);
    await t.next('done');
    const launch = t.received().find((m) => m.kind === 'launch' && m.config.mcp?.servers?.kestrel)!;
    expect(launch.args).toEqual(['serve', '--hostname=127.0.0.1', '--port=0']);
    expect(launch.config.mcp.servers.kestrel).toMatchObject({ type: 'remote', url: KESTREL_MCP.url, codemode: false, oauth: false, headers: { Authorization: 'Bearer session-token' } });
    expect(launch.config.mcp.servers.kestrel.enabled).toBeUndefined();
    expect(launch.config.permissions.slice(0, 2)).toEqual([{ action: '*', resource: '*', effect: 'ask' }, { action: 'read', resource: '*', effect: 'allow' }]);
    expect(launch.config.permissions).toContainEqual({ action: 'subagent', resource: '*', effect: 'allow' });
    expect(launch.config).toMatchObject({ update: 'disable', share: 'disabled' });
    expect(launch.config.permission).toBeUndefined();
    await handle.close!();
  });

  it('shows an edit OpenCode 2 asks about as a card and answers it at the session', async () => {
    const t = setup('edit');
    const handle = t.adapter.start(t.options, 'edit it', t.emit);
    const card = await t.next('needs-input');
    expect(card.request).toMatchObject({ kind: 'approval', tool: 'edit' });
    expect(card.request.title).toContain('notes.txt');
    expect(card.request.detail).toContain('+b');
    handle.answer(card.request.id, { optionId: 'allow' });
    expect(await t.next('done')).toMatchObject({ reason: 'complete' });
    const reply = t.requests('POST', /\/permission\/[^/]+\/reply$/)[0]!;
    expect(reply.path).toMatch(/^\/api\/session\/ses_fake1\/permission\/per_/);
    expect(reply.body).toEqual({ decision: 'once' });
    expect(t.events.filter((e) => e.type === 'tool').map((e) => [(e as { name: string }).name, (e as { status: string }).status])).toEqual([['Edit', 'started'], ['Edit', 'finished']]);
    await handle.close!();
  });

  it('accepts an edit in Accept edits and a command in Auto without a card, and refuses both in Read only', async () => {
    const edits = setup('edit', 'edits');
    const a = edits.adapter.start(edits.options, 'edit it', edits.emit);
    await edits.next('done');
    expect(edits.events.some((e) => e.type === 'needs-input')).toBe(false);
    await a.close!();

    const auto = setup('shell', 'auto');
    const b = auto.adapter.start(auto.options, 'list', auto.emit);
    await auto.next('done');
    expect(auto.requests('POST', /\/reply$/)[0]!.body).toEqual({ decision: 'once' });
    expect(auto.events.filter((e) => e.type === 'tool')[0]).toMatchObject({ name: 'Bash', command: 'ls' });
    await b.close!();

    const readonly = setup('edit', 'readonly');
    const c = readonly.adapter.start(readonly.options, 'edit it', readonly.emit);
    await readonly.next('done');
    expect(readonly.requests('POST', /\/reply$/)[0]!.body).toMatchObject({ decision: 'reject' });
    expect(readonly.requests('POST', /^\/api\/session$/)[0]!.body.permissions).toEqual(expect.arrayContaining([{ action: 'edit', resource: '*', effect: 'deny' }, { action: 'shell', resource: '*', effect: 'deny' }]));
    await c.close!();
  });

  it("shows OpenCode 2's question form as a question card and answers the form", async () => {
    const t = setup('question');
    const handle = t.adapter.start(t.options, 'ask me', t.emit);
    const card = await t.next('needs-input');
    expect(card.request).toMatchObject({ kind: 'question', detail: 'Which colour?', options: [{ id: '0', label: 'Red' }, { id: '1', label: 'Blue' }] });
    handle.answer(card.request.id, { optionId: '1' });
    await t.next('done');
    expect(t.requests('POST', /\/form\/[^/]+\/reply$/)[0]!.body).toEqual({ answer: { q0: 'Blue' } });
    expect(t.events.filter((e) => e.type === 'message').at(-1)).toMatchObject({ text: 'you chose Blue' });
    await handle.close!();
  });

  it('stops a turn with interrupt, and reports a failed turn with its reason', async () => {
    const t = setup('hang');
    const handle = t.adapter.start(t.options, 'wait', t.emit);
    await t.next('started');
    await new Promise<void>((resolve) => {
      const poll = () => (t.requests('POST', /\/prompt$/).length ? resolve() : setImmediate(poll));
      poll();
    });
    await handle.stop();
    expect(await t.next('done')).toMatchObject({ reason: 'stopped' });
    expect(t.requests('POST', /\/interrupt$/)[0]!.path).toBe('/api/session/ses_fake1/interrupt');
    await handle.close!();

    const f = setup('fail');
    const failing = f.adapter.start(f.options, 'hi', f.emit);
    expect(await f.next('failed')).toMatchObject({ kind: 'auth', reason: 'OpenCode: Invalid API key (provider.auth)' });
    await failing.close!();
  });

  it('lists the models and says so when no model can be used', async () => {
    const t = setup('reply');
    expect(await t.adapter.availability!()).toEqual({ available: true });
    expect((await t.adapter.models!()).models).toEqual([
      expect.objectContaining({ id: '', label: 'Default' }),
      expect.objectContaining({ id: 'fakeprov/fake-1', label: 'Fake One', description: 'Fake Provider', efforts: ['low', 'high'] }),
    ]);
    const none = setup('reply', 'ask', {}, { FAKE_OPENCODE_MODELS: 'none' });
    // Real time: an empty list is asked again until MODELS_SETTLE_MS is up (OpenCode 2 loads its models after it starts).
    expect(await none.adapter.availability!()).toMatchObject({ available: false, reason: NOT_SIGNED_IN });
  }, MODELS_SETTLE_MS + 10_000);

  it('Stop after the session finished while its sub-agent still works: the sub-agent is interrupted and the turn ends', async () => {
    const t = setup('subagent', 'auto');
    const handle = t.adapter.start(t.options, 'look around', t.emit);
    // The parent's own text is in; its execution has ended and the turn is held for the child.
    await new Promise<void>((resolve) => {
      const poll = () => (t.events.some((e) => e.type === 'message' && (e as { done?: boolean }).done) ? resolve() : setImmediate(poll));
      poll();
    });
    expect(handle.busy()).toBe(true);
    await handle.stop();
    expect(await t.next('done')).toMatchObject({ reason: 'stopped' });
    // Only the sub-agent is interrupted: the session's own execution had already ended.
    const interrupted = t.requests('POST', /\/interrupt$/).map((r) => r.path);
    expect(interrupted).toHaveLength(1);
    expect(interrupted[0]).not.toBe('/api/session/ses_fake1/interrupt');
    expect(handle.busy()).toBe(false);
    await handle.close!();
  });

  it('fails the turn with the reason when the event stream is cut after the prompt was taken, and starts afresh on the next message', async () => {
    const t = setup('drop');
    const handle = t.adapter.start(t.options, 'hi', t.emit);
    expect(await t.next('failed')).toMatchObject({ reason: expect.stringContaining("OpenCode's event stream ended") });
    expect(handle.busy()).toBe(false);
    // The process whose stream was lost is ended: the next message starts another.
    const after = t.events.length;
    handle.send('again');
    await t.next('failed', after);
    expect(t.received().filter((m) => m.kind === 'launch')).toHaveLength(2);
    await handle.close!();
  });

  it('says the stream ended, not "fetch failed", when the stream is cut before the prompt is answered', async () => {
    const t = setup('reply', 'ask', {}, { FAKE_OPENCODE_DROP: 'prompting' });
    const handle = t.adapter.start(t.options, 'hi', t.emit);
    expect(await t.next('failed')).toMatchObject({ reason: STREAM_ENDED });
    expect(handle.busy()).toBe(false);
    await handle.close!();
  });

  it('says the stream ended when the prompt\'s connection breaks just before the stream is seen to end', async () => {
    const t = setup('reply', 'ask', {}, { FAKE_OPENCODE_DROP: 'prompt-first' });
    const handle = t.adapter.start(t.options, 'hi', t.emit);
    expect(await t.next('failed')).toMatchObject({ reason: STREAM_ENDED });
    await handle.close!();
  });

  it('keeps the request\'s own reason when its connection breaks and the stream stays up', async () => {
    const t = setup('reply', 'ask', {}, { FAKE_OPENCODE_DROP: 'prompt-only' });
    const handle = t.adapter.start(t.options, 'hi', t.emit);
    expect(await t.next('failed')).toMatchObject({ reason: expect.stringMatching(/fetch failed/i) });
    // Up, but the message was never taken: what Kestrel sent with it is given again.
    expect(t.events.map((e) => e.type)).toContain('started');
    expect(t.events.map((e) => e.type)).not.toContain('prompt-accepted');
    await handle.close!();
  });

  it('compacts, and a compaction whose stream is cut fails instead of waiting for ever', async () => {
    const t = setup('reply,reply,drop');
    const handle = t.adapter.start(t.options, 'hi', t.emit);
    await t.next('done');
    let after = t.events.length;
    handle.compact!();
    expect(await t.next('done', after)).toMatchObject({ reason: 'complete' });
    expect(t.events.slice(after)).toContainEqual({ type: 'status', text: 'Compacted the conversation' });
    after = t.events.length;
    handle.compact!();
    expect(await t.next('failed', after)).toMatchObject({ reason: expect.stringContaining("OpenCode's event stream ended") });
    expect(handle.busy()).toBe(false);
    await handle.close!();
  });

  it('fails a compaction for the stream ending when its request\'s connection breaks just before the stream is seen to end', async () => {
    const t = setup('reply', 'ask', {}, { FAKE_OPENCODE_DROP: 'compact-first' });
    const handle = t.adapter.start(t.options, 'hi', t.emit);
    await t.next('done');
    const after = t.events.length;
    handle.compact!();
    expect(await t.next('failed', after)).toMatchObject({ reason: STREAM_ENDED });
    await handle.close!();
  });

  it('a slash command refused after its turn ended does not fail the next turn', async () => {
    // The first prompt replies, the command's turn replies, and the next turn keeps working (hang).
    const t = setup('reply,reply,hang', 'ask', {}, { FAKE_OPENCODE_COMMAND: 'late-refusal' });
    const handle = t.adapter.start(t.options, 'hi', t.emit);
    await t.next('done');
    let after = t.events.length;
    handle.send('/init');
    await t.next('done', after);
    // The next turn is under way when the command's refusal arrives (300 ms after it was sent): it is not this turn's.
    after = t.events.length;
    handle.send('hello');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(t.events.slice(after).filter((e) => e.type === 'failed')).toEqual([]);
    expect(handle.busy()).toBe(true);
    await handle.close!();
  });

  it('cancels a form Kestrel has no card for, with the reason, so its tool does not wait', async () => {
    const t = setup('elicit');
    const handle = t.adapter.start(t.options, 'hi', t.emit);
    await t.next('done');
    await new Promise<void>((resolve) => {
      const poll = () => (t.requests('DELETE', /\/form\//).length ? resolve() : setImmediate(poll));
      poll();
    });
    expect(t.requests('DELETE', /\/form\//)[0]).toMatchObject({ path: '/api/session/ses_fake1/form/frm_mcp', message: FORM_NOT_SHOWN });
    expect(t.events.some((e) => e.type === 'needs-input')).toBe(false);
    await handle.close!();
  });

  it('fails the start when the event stream is cut while the session is being opened, instead of taking a prompt nobody would hear the end of', async () => {
    const t = setup('reply', 'ask', {}, { FAKE_OPENCODE_DROP: 'opening' });
    const handle = t.adapter.start(t.options, 'hi', t.emit);
    expect(await t.next('failed')).toMatchObject({ reason: STREAM_ENDED });
    expect(handle.busy()).toBe(false);
    expect(t.requests('POST', /\/prompt$/)).toEqual([]);
    await handle.close!();
  });

  it('a waited prompt is an answer only when OpenCode says the execution succeeded', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kestrel-opencode2-'));
    const launch = (scenario: string) => fakeLaunch({ env: { PATH: process.env.PATH, HOME: dir, FAKE_OPENCODE_SCENARIO: scenario }, config: {}, pure: false, onExit: () => undefined });
    const ask = async (scenario: string) => {
      const client = v2Client(await launch(scenario), dir, { modelsQuietMs: 50 });
      const session = await client.session.create({ title: 'ask' });
      return client.session.prompt({ sessionID: String(session.data!.id), parts: [{ type: 'text', text: 'hi' }] });
    };
    expect(await ask('reply')).toMatchObject({ data: { parts: [{ type: 'text', text: 'hello' }], info: { tokens: { input: 1500, output: 20 } } } });
    const cut = await ask('drop');
    expect(cut.data).toBeUndefined();
    expect(cut.error).toMatchObject({ data: { message: expect.stringContaining("OpenCode's event stream ended") } });
  });
});
