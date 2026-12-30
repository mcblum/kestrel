// Held conversations on the desk (held.ts) against the fake service, with the real runtime and one
// fake agent per provider: a turn is held encrypted, only what changed is sent again, a kept-off
// project and a deleted session leave the service, attachments only when switched on, the queue
// survives a restart, and a message a phone left while the desk was away is delivered once.
import { PROMPT_MS } from '../../background/runner.ts';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter } from '@kestrel/agent-contract';
import { SELECTABLE_AGENTS, type Agent, type ChatMessage, type WorkspaceState } from '@kestrel/agent-contract/core';
import { memoryPersistence } from '../../persistence/memory.ts';
import type { ContextUsage } from '@kestrel/agent-contract';
import { createProject } from '../../project-store.ts';
import { SessionRuntime } from '../../runtime.ts';
import { FakeAgents, until } from '../../test-agent.ts';
import { Workspace } from '../../workspace.ts';
import { turnFactoriesOn } from '../../test-factories.ts';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import { ServiceRefusal } from './service.ts';
import { newIdentity } from '../keys.ts';
import { AccountKeys, type KeysTrust } from './account-keys.ts';
import { FakeHeldService } from './connect-fakes.ts';
import { HeldApi } from './held-api.ts';
import { HELD_REDACTION, memoryQueueStore, type QueueStore } from './held-queue.ts';
import { connectLists, type ConnectLists, type ListKind } from '../lists.ts';
import { NO_REVIEW_REQUESTS, type ReviewRequest } from '@kestrel/agent-contract/reviews';
import { REVIEWS_OFF_REASON } from '@kestrel/agent-contract/reviews';
import { NO_TICKETS, TICKETS_OFF_REASON, type Ticket } from '@kestrel/agent-contract/tickets';
import type { PullRequestsAnswer, ReviewsAnswer, TicketsAnswer } from '../../shared/connect-lists.ts';
import { DEFAULT_ATTENTION_PREFS } from '@kestrel/agent-contract/sessions';
import { asHeadRecord, ASIDE_HEAD_KIND, headLabel } from '@kestrel/agent-contract/computers';
import { mirroredCards, openCardsOf } from '@kestrel/agent-contract/sessions';
import { CHUNK_MESSAGES, DEFAULT_HELD_PREFS, HeldConversations, heldSource, NO_PROJECT, PHONE_RECORDS_MS, type HeldPrefs, type HeldSource } from './held.ts';

const MAC = 'mac-1';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing) await close();
  closing = [];
  vi.useRealTimers();
});

async function openKeys(service: FakeHeldService) {
  service.addDevice(MAC, 'Studio Mac', 'desktop');
  const identity = newIdentity();
  let trust: KeysTrust | null = null;
  const keys = new AccountKeys({
    api: () => new HeldApi((m, p, b) => service.call(MAC, m, p, b)),
    me: () => ({ id: MAC, name: 'Studio Mac', identity }),
    trust: () => trust,
    saveTrust: async (next) => void (trust = next),
    changed: () => undefined,
  });
  await keys.sync();
  return keys;
}

function uploader(service: FakeHeldService, keys: AccountKeys, source: HeldSource, opts: { prefs?: () => HeldPrefs; queue?: QueueStore; online?: () => boolean; streamMs?: number; key?: () => null; phoneMs?: number; now?: () => number } = {}) {
  const held = new HeldConversations({
    source,
    api: () => (opts.online?.() ?? true ? new HeldApi((m, p, b) => service.call(MAC, m, p, b)) : null),
    key: opts.key ?? (() => keys.ready()),
    keyFor: (g) => keys.keyFor(g),
    resync: () => keys.sync(),
    desk: () => ({ id: MAC, name: 'Studio Mac' }),
    prefs: opts.prefs ?? (() => DEFAULT_HELD_PREFS),
    queue: opts.queue ?? memoryQueueStore(),
    changed: () => undefined,
    here: 'your Mac',
    settleMs: 60_000,
    streamMs: opts.streamMs ?? 60_000,
    ...(opts.phoneMs !== undefined ? { phoneMs: opts.phoneMs } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });
  closing.push(() => held.close());
  return held;
}

/** A real desk: workspace, runtime, one fake agent per provider, one project. */
async function desk() {
  const workspace = new Workspace(memoryPersistence());
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-held-')));
  const fakes = Object.fromEntries(SELECTABLE_AGENTS.map((a) => [a, new FakeAgents()])) as Record<Agent, FakeAgents>;
  const adapters = Object.fromEntries(SELECTABLE_AGENTS.map((a): [Agent, AgentAdapter] => [a, { ...fakes[a].adapter(), agent: a }]));
  const runtime = new SessionRuntime(workspace, adapters, data);
  const project = await createProject(workspace, { name: 'Shop' });
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      for (const f of Object.values(fakes)) await f.settled();
      for (const s of (await workspace.state()).sessions) await runtime.idle(s.id);
    }
  };
  return { workspace, runtime, fakes, project, settle, source: heldSource(workspace, runtime, connectLists(runtime.reviewPrefs, null, null)) };
}

/** What the service holds, opened as a phone with the key would open it. */
function opened(service: FakeHeldService, keys: AccountKeys, label: string): any {
  const key = keys.ready()!;
  const id = tagOf(key.idKey, label);
  const record = service.records.get(id);
  return record ? openRecord(keys.keyFor(record.generation), record.body, 'record', id, record.generation) : undefined;
}

describe.each(SELECTABLE_AGENTS)('held conversations, for a %s session', (agent) => {
  it('holds a turn encrypted, with an index the phone can open, and no plaintext on the service', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const d = await desk();
    d.fakes[agent].script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'the invoice total is 4211', delta: 'the invoice total is 4211', done: true });
    const session = await d.runtime.start({ agent, projectId: d.project.id, prompt: 'what is the invoice total' });
    await d.settle();
    const held = uploader(service, keys, d.source);
    await held.run();

    const index = opened(service, keys, `index|${MAC}`);
    expect(index).toMatchObject({ v: 1, kind: 'index', desk: { id: MAC, name: 'Studio Mac' }, sessions: [{ id: session.id, agent, project: { id: d.project.id, name: 'Shop' }, messages: 2, chunks: 1 }] });
    const chunk = opened(service, keys, `chunk|${MAC}|${session.id}|0`);
    expect(chunk.messages.map((m: ChatMessage) => m.text)).toEqual(['what is the invoice total', 'the invoice total is 4211']);
    const record = service.records.get(tagOf(keys.ready()!.idKey, `chunk|${MAC}|${session.id}|0`))!;
    expect(record.session).toBe(tagOf(keys.ready()!.idKey, `session|${MAC}|${session.id}`));
    expect(record.project).toBe(tagOf(keys.ready()!.idKey, `project|${MAC}|${d.project.id}`));
    // The service's copy says nothing: not the text, the title, the project or the session id.
    const dump = JSON.stringify([...service.records.values()]);
    for (const secret of ['invoice', '4211', 'Shop', session.id, 'Studio Mac', agent]) expect(dump).not.toContain(secret);
  });

  it('says the session’s model and mode in its head, not in the index, and again when they change (issue 79)', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const d = await desk();
    d.fakes[agent].script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'done', delta: 'done', done: true });
    const session = await d.runtime.start({ agent, projectId: d.project.id, prompt: 'start', permission: 'ask' });
    await d.settle();
    const held = uploader(service, keys, d.source);
    await held.run();
    expect(opened(service, keys, `head|${session.id}`).session.settings).toMatchObject({ permission: 'ask' });
    // The index a phone reads is as it was.
    expect(opened(service, keys, `index|${MAC}`).sessions[0]).not.toHaveProperty('settings');

    await d.runtime.reply(session.id, 'faster now', { model: 'faster-model', permission: 'auto' });
    await d.settle();
    await held.run();
    expect(opened(service, keys, `head|${session.id}`).session.settings).toMatchObject({ model: 'faster-model', permission: 'auto' });
  });

  it('reads the model and mode once for a session held before heads carried them (issue 79)', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const d = await desk();
    d.fakes[agent].script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'done', delta: 'done', done: true });
    const session = await d.runtime.start({ agent, projectId: d.project.id, prompt: 'start', permission: 'ask' });
    await d.settle();
    const queue = memoryQueueStore();
    // An older Kestrel's uploader: no settings to read.
    const { settings: _none, ...older } = d.source;
    const before = uploader(service, keys, older, { queue });
    await before.run();
    await before.close();
    expect(opened(service, keys, `head|${session.id}`).session).not.toHaveProperty('settings');
    expect(queue.current().held[session.id]).not.toHaveProperty('settings');

    await uploader(service, keys, d.source, { queue }).run();
    expect(opened(service, keys, `head|${session.id}`).session.settings).toMatchObject({ permission: 'ask' });
    expect(queue.current().held[session.id]!.settings).toMatchObject({ permission: 'ask' });
  });

  it('delivers a message a phone left while the desk was away, once, and says so in the index', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const d = await desk();
    const session = await d.runtime.start({ agent, projectId: d.project.id, prompt: 'start' });
    await d.settle();
    const key = keys.ready()!;
    const body = { v: 1, sessionId: session.id, text: 'from the train', attachments: [{ name: 'a.png', mediaType: 'image/png', data: PNG }], sentAt: 1, from: { id: 'phone-1', name: 'iPhone' } };
    service.addDevice('phone-1', 'iPhone', 'phone');
    service.post({ id: 'm1', from: 'phone-1', to: MAC, generation: key.generation, body: sealRecord(key.adk, 'message', 'm1', key.generation, body) });
    const held = uploader(service, keys, d.source);
    await held.deliverWaiting();
    await d.settle();
    const turn = d.fakes[agent].turns.at(-1)!;
    expect(turn.text).toContain('from the train');
    expect(turn.attachments).toHaveLength(1);
    expect(service.messages.size).toBe(0);
    // Taken already: offered again (a delete that did not reach the service), it is not sent twice.
    service.post({ id: 'm1', from: 'phone-1', to: MAC, generation: key.generation, body: sealRecord(key.adk, 'message', 'm1', key.generation, body) });
    const turns = d.fakes[agent].turns.length;
    await held.deliverWaiting();
    await d.settle();
    expect(d.fakes[agent].turns.length).toBe(turns);
    expect(service.messages.size).toBe(0);
    await held.run();
    expect(opened(service, keys, `index|${MAC}`).deliveries).toEqual([{ id: 'm1', ok: true, at: expect.any(Number) }]);
  });
});

/** A source the test drives by hand. */
function stubSource(initial: { sessions: { id: string; project: string | null; messages: ChatMessage[]; extra?: Record<string, unknown> }[] }) {
  let sessions = initial.sessions;
  // How the sessions were started and the workstreams they are in, as the state says them (issue 83).
  let tree: { links: WorkspaceState['links']; workstreams: WorkspaceState['workstreams'] } = { links: [], workstreams: [] };
  let stamp = 1;
  const changes = new Set<() => void>();
  const lives = new Set<(id: string, streaming: boolean) => void>();
  const files = new Map<string, string>();
  const counts = { passes: 0 };
  const contexts = new Map<string, ContextUsage>();
  const measured = new Set<() => void>();
  let reviews: ReviewsAnswer = { on: false, reason: REVIEWS_OFF_REASON };
  let tickets: TicketsAnswer = { on: false, reason: TICKETS_OFF_REASON };
  let pullRequests: PullRequestsAnswer = { pullRequests: {}, attention: {}, prefs: DEFAULT_ATTENTION_PREFS };
  const listChanges = new Set<(kind: ListKind) => void>();
  // A pass reads the Code reviews list once, at its end; the state it reads again as it sends each owed conversation.
  const lists: ConnectLists = { reviews: async () => (counts.passes++, reviews), tickets: () => tickets, pullRequests: async () => pullRequests, onChange: (l) => (listChanges.add(l), () => listChanges.delete(l)) };
  const source: HeldSource = {
    lists,
    state: async () => {
      return {
        projects: [{ id: 'p1', name: 'Shop', folders: [] }, { id: 'p2', name: 'Secret', folders: [] }],
        sessions: sessions.map((s) => ({ id: s.id, title: `t-${s.id}`, agent: 'claude', state: 'done', note: '', startedIn: s.project, landedIn: s.project, branch: null, request: null, filing: { projectId: s.project, status: s.project ? 'landed' : 'unscoped', discarded: false }, createdAt: 1, updatedAt: stamp, lastActivityAt: stamp, ...s.extra })),
        archived: { sessions: [] },
        links: tree.links,
        workstreams: tree.workstreams,
        archivedWorkstreams: [],
      } as unknown as WorkspaceState;
    },
    messages: async (id) => sessions.find((s) => s.id === id)?.messages ?? null,
    attachment: (_s, id) => (files.has(id) ? { path: files.get(id)!, type: 'image/png', name: 'a.png' } : null),
    media: () => null,
    onChange: (l) => (changes.add(l), () => changes.delete(l)),
    onLive: (l) => (lives.add(l), () => lives.delete(l)),
    onContext: (l) => (measured.add(l), () => measured.delete(l)),
    context: (session) => {
      const usage = contexts.get(session.id);
      return usage ? { context: usage } : { context: null, contextNote: 'Not measured yet. It is measured each time a turn ends.' };
    },
    reply: async () => undefined,
  };
  return {
    source,
    counts,
    files,
    set(next: typeof sessions) {
      sessions = next;
      stamp += 1;
      for (const l of changes) l();
    },
    live(id: string) {
      for (const l of lives) l(id, true);
    },
    /** The links and workstreams changed. */
    setTree(next: typeof tree) {
      tree = next;
      for (const l of changes) l();
    },
    /** The Code reviews or Tickets list changed. */
    lists(next: { reviews?: ReviewsAnswer; tickets?: TicketsAnswer; pullRequests?: PullRequestsAnswer }) {
      reviews = next.reviews ?? reviews;
      tickets = next.tickets ?? tickets;
      pullRequests = next.pullRequests ?? pullRequests;
      for (const l of listChanges) l(next.reviews ? 'reviews' : next.tickets ? 'tickets' : 'pull-requests');
    },
    /** A new measurement (null: the desk restarted and knows none now). */
    measure(id: string, usage: ContextUsage | null) {
      if (usage) contexts.set(id, usage);
      else contexts.delete(id);
      for (const l of measured) l();
    },
  };
}

const msgs = (n: number, prefix = 'm'): ChatMessage[] => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, author: i % 2 ? 'agent' : 'you', time: '', text: `${prefix} ${i}` }));
const puts = (service: FakeHeldService) => service.calls.filter((c) => c.startsWith('PUT')).length;
/** Batch writes (`POST /held/records/write`): the heads that changed and the index go in one. */
const batches = (service: FakeHeldService) => service.calls.filter((c) => c.startsWith('POST /held/records/write')).length;

describe("the phone's records, written at most every 30 s (2026-12-20)", () => {
  const usage = (used: number): ContextUsage => ({ model: 'claude-opus-5-5', usedTokens: used, windowTokens: 200_000, rows: [{ name: 'Messages', tokens: used, kind: 'used' }], at: 5 });
  const contextOf = (service: FakeHeldService, keys: AccountKeys) => opened(service, keys, `index|${MAC}`).sessions[0].context?.usedTokens ?? null;

  async function setup() {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const s = stubSource({ sessions: [{ id: 's1', project: 'p1', messages: msgs(2) }] });
    let clock = 1_000_000;
    const held = uploader(service, keys, s.source, { phoneMs: PHONE_RECORDS_MS, now: () => clock });
    return { service, keys, s, held, tick: (ms: number) => (clock += ms) };
  }

  it('writes the index when it changes, but not again within 30 s; the change waits for its time, and heads go at once', async () => {
    const { service, keys, s, held, tick } = await setup();
    await held.run();
    expect(contextOf(service, keys)).toBeNull();
    s.measure('s1', usage(10_000));
    tick(1_000);
    await held.run();
    expect(contextOf(service, keys)).toBeNull();
    // A head still goes as soon as it changes.
    s.set([{ id: 's1', project: 'p1', messages: msgs(3) }]);
    tick(1_000);
    await held.run();
    expect(opened(service, keys, 'head|s1').session.messages).toBe(3);
    expect(opened(service, keys, `index|${MAC}`).sessions[0].messages).toBe(2);
    tick(PHONE_RECORDS_MS);
    await held.run();
    expect(contextOf(service, keys)).toBe(10_000);
    expect(opened(service, keys, `index|${MAC}`).sessions[0].messages).toBe(3);
  });

  it('writes the lists at most every 30 s too', async () => {
    const { service, keys, s, held, tick } = await setup();
    await held.run();
    const first = service.records.get(tagOf(keys.ready()!.idKey, `pull-requests|${MAC}`))!.seq;
    s.lists({ pullRequests: { pullRequests: { s1: { host: 'gitlab', number: 1, state: 'open', title: 'One', url: 'https://example.test/1', checks: null } as never }, attention: {}, prefs: DEFAULT_ATTENTION_PREFS } });
    tick(1_000);
    await held.run();
    expect(service.records.get(tagOf(keys.ready()!.idKey, `pull-requests|${MAC}`))!.seq).toBe(first);
    tick(PHONE_RECORDS_MS);
    await held.run();
    expect(service.records.get(tagOf(keys.ready()!.idKey, `pull-requests|${MAC}`))!.seq).toBeGreaterThan(first);
  });

  it('going to sleep writes what waits at once (quitting: phone-records-across.test.ts)', async () => {
    const { service, keys, s, held, tick } = await setup();
    await held.run();
    s.measure('s1', usage(20_000));
    tick(1_000);
    await held.run();
    expect(contextOf(service, keys)).toBeNull();
    await held.flushPhone();
    expect(contextOf(service, keys)).toBe(20_000);

  });

  it('going to sleep also writes a change still settling before its pass', async () => {
    const { service, keys, s, held, tick } = await setup();
    await held.run();
    tick(1_000);
    // Measured, and the pass for it waits its settle time (60 s here): nothing has found the index owed yet.
    s.measure('s1', usage(40_000));
    await held.flushPhone();
    expect(contextOf(service, keys)).toBe(40_000);
  });

  it('going to sleep while a pass that already wrote the index is still running writes the change made since', async () => {
    const { service, keys, s, held, tick } = await setup();
    await held.run();
    tick(PHONE_RECORDS_MS);
    // The next pass writes the index, then waits in the lists (the Code reviews list is read last).
    const reviews = s.source.lists.reviews;
    let release!: () => void;
    let paused!: () => void;
    const reached = new Promise<void>((resolve) => (paused = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    s.source.lists.reviews = async () => (paused(), await gate, reviews());
    s.measure('s1', usage(10_000));
    const running = held.run();
    await reached;
    expect(contextOf(service, keys)).toBe(10_000);
    // A change while it waits, then sleep: the pass under way does not answer for it.
    s.source.lists.reviews = reviews;
    s.measure('s1', usage(20_000));
    const sleeping = held.flushPhone();
    release();
    await running;
    await sleeping;
    expect(contextOf(service, keys)).toBe(20_000);
  });

  it('with nothing waiting, going to sleep sends nothing', async () => {
    const { service, held } = await setup();
    await held.run();
    const calls = service.calls.length;
    await held.flushPhone();
    expect(service.calls.length).toBe(calls);
  });
});

describe('how full the context window is, in the index', () => {
  const usage = (used: number): ContextUsage => ({ model: 'claude-opus-5-5', usedTokens: used, windowTokens: 200_000, rows: [{ name: 'Messages', tokens: used, kind: 'used' }], at: 5 });

  it('carries the measurement, or the words in its place, and keeps the last one sent across a restart', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const queue = memoryQueueStore();
    const s = stubSource({ sessions: [{ id: 's1', project: 'p1', messages: msgs(2) }] });
    const held = uploader(service, keys, s.source, { queue });
    await held.run();
    expect(opened(service, keys, `index|${MAC}`).sessions[0]).toMatchObject({ context: null, contextNote: 'Not measured yet. It is measured each time a turn ends.' });
    s.measure('s1', usage(50_000));
    await held.run();
    expect(opened(service, keys, `index|${MAC}`).sessions[0]).toMatchObject({ context: usage(50_000) });
    expect(opened(service, keys, `index|${MAC}`).sessions[0].contextNote).toBeUndefined();
    // The desk restarts: nothing is measured now, but the last one sent is kept, from the queue file.
    await held.close();
    s.measure('s1', null);
    const again = uploader(service, keys, s.source, { queue });
    s.set([{ id: 's1', project: 'p1', messages: msgs(3) }]);
    await again.run();
    expect(opened(service, keys, `index|${MAC}`).sessions[0]).toMatchObject({ context: usage(50_000) });
    await again.close();
  });
});

// Matt, 2026-11-24: "please add the code review and tickets pages". Held for when the desk is away.
describe('the Code reviews and Tickets lists, held', () => {
  const request = (n: number, projectId: string | null): ReviewRequest => ({ host: 'github', hostName: 'github.com', repository: 'acme/shop', number: n, title: `Change ${n}`, author: 'sam', url: 'https://github.com/acme/shop/pull/1', updatedAt: n, key: `r${n}`, projectId });
  const ticket = (n: number): Ticket => ({ key: `t${n}`, source: 'github', tracker: 'GitHub', ref: `#${n}`, title: `Bug ${n}`, status: { name: 'Open', category: 'todo' }, project: 'acme/shop', url: 'https://github.com/acme/shop/issues/1', openedAt: n, updatedAt: n });

  it('holds off as off, then each list without what is kept off or the ticket pages, and sends it again only when it changed', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const s = stubSource({ sessions: [{ id: 's1', project: 'p1', messages: msgs(1) }, { id: 's2', project: 'p2', messages: msgs(1) }] });
    const held = uploader(service, keys, s.source, { prefs: () => ({ ...DEFAULT_HELD_PREFS, keptOff: ['p2'] }) });
    await held.run();
    expect(opened(service, keys, `reviews|${MAC}`)).toMatchObject({ v: 1, kind: 'reviews', desk: MAC, reviews: { on: false, reason: REVIEWS_OFF_REASON } });
    expect(opened(service, keys, `tickets|${MAC}`)).toMatchObject({ kind: 'tickets', tickets: { on: false, reason: TICKETS_OFF_REASON } });

    s.lists({ reviews: { on: true, view: { ...NO_REVIEW_REQUESTS, requests: [request(1, 'p1'), request(2, 'p2'), request(3, null)] } } });
    s.lists({
      tickets: {
        on: true,
        sourcesOff: [],
        view: { ...NO_TICKETS, tickets: [ticket(1)], settings: { on: true, off: [], show: 'page' }, details: { t1: { state: 'loading' } as never }, links: [{ ticketKey: 't1', attachedTo: 'session', id: 's1', role: 'lead', at: 1 }, { ticketKey: 't1', attachedTo: 'session', id: 's2', role: 'part', at: 1 }, { ticketKey: 't1', attachedTo: 'workstream', id: 'w1', role: 'lead', at: 1 }] },
      },
    });
    await held.run();
    expect(opened(service, keys, `reviews|${MAC}`).reviews.view.requests.map((r: ReviewRequest) => r.key)).toEqual(['r1', 'r3']);
    const t = opened(service, keys, `tickets|${MAC}`).tickets;
    expect(t.view.details).toEqual({});
    expect(t.view.links.map((l: { id: string }) => l.id)).toEqual(['s1', 'w1']);

    const before = puts(service);
    await held.run();
    expect(puts(service)).toBe(before);
    await held.close();
  });
});

describe('the day’s desk changes, held (2026-11-24)', () => {
  const lookup = { state: 'ready', value: { host: 'github', pullRequests: [] } } as unknown as PullRequestsAnswer['pullRequests'][string];
  const attention = { host: 'github', number: 7, title: 'Fix it', url: 'https://github.com/acme/shop/pull/7', commit: 'abc', reasons: [{ reason: 'conflicts', occurrence: 'abc', base: 'main' }] } as PullRequestsAnswer['attention'][string];

  it('holds the pull requests of the sessions the index holds only, a guest’s host; a sidebar is held for desktops under its own kind, never in what a phone reads', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const s = stubSource({
      sessions: [
        { id: 's1', project: 'p1', messages: msgs(1) },
        { id: 's2', project: 'p2', messages: msgs(1) },
        { id: 'g1', project: 'p1', messages: msgs(1), extra: { hostId: 's1' } },
        { id: 'a1', project: 'p1', messages: msgs(1), extra: { hostId: 's1', filing: { projectId: 'p1', status: 'hidden', discarded: false }, aside: { sessionId: 's1', at: 'm1', key: 'point:m1', summary: 'a point' } } },
        // A sidebar of a session kept off goes with it.
        { id: 'a2', project: 'p2', messages: msgs(1), extra: { hostId: 's2', aside: { sessionId: 's2', at: 'm1', key: 'point:m1', summary: 'a point' } } },
      ],
    });
    s.lists({ pullRequests: { pullRequests: { s1: lookup, s2: lookup, a1: lookup }, attention: { s1: attention, s2: attention }, prefs: DEFAULT_ATTENTION_PREFS } });
    const held = uploader(service, keys, s.source, { prefs: () => ({ ...DEFAULT_HELD_PREFS, keptOff: ['p2'] }) });
    await held.run();
    const record = opened(service, keys, `pull-requests|${MAC}`);
    expect(record).toMatchObject({ v: 1, kind: 'pull-requests', desk: MAC, pullRequests: { pullRequests: { s1: lookup }, attention: { s1: attention }, prefs: DEFAULT_ATTENTION_PREFS } });
    expect(Object.keys(record.pullRequests.pullRequests)).toEqual(['s1']);
    const index = opened(service, keys, `index|${MAC}`);
    expect(index.sessions.map((x: { id: string }) => x.id)).toEqual(['s1', 'g1']);
    expect(index.sessions.find((x: { id: string }) => x.id === 'g1').hostId).toBe('s1');
    expect(index.sessions.find((x: { id: string }) => x.id === 's1')).not.toHaveProperty('hostId');
    expect(service.records.has(tagOf(keys.ready()!.idKey, `chunk|${MAC}|g1|0`))).toBe(true);
    // The sidebar: its conversation and head are held, so the account's other desktops draw it in its pane; its head goes
    // under a kind a computer from before sidebars travelled does not open, and nothing a phone reads names it.
    expect(service.records.has(tagOf(keys.ready()!.idKey, `chunk|${MAC}|a1|0`))).toBe(true);
    const head = opened(service, keys, headLabel('a1'));
    expect(head).toMatchObject({ v: 1, kind: ASIDE_HEAD_KIND, session: { id: 'a1', hostId: 's1', aside: { sessionId: 's1', key: 'point:m1' } } });
    expect(asHeadRecord(head)?.head.aside).toMatchObject({ sessionId: 's1' });
    expect(opened(service, keys, headLabel('s1')).kind).toBe('head');
    expect(service.records.has(tagOf(keys.ready()!.idKey, headLabel('a2')))).toBe(false);
    expect(service.records.has(tagOf(keys.ready()!.idKey, `chunk|${MAC}|a2|0`))).toBe(false);

    const before = puts(service);
    await held.run();
    expect(puts(service)).toBe(before);
    s.lists({ pullRequests: { pullRequests: { s1: lookup }, attention: {}, prefs: DEFAULT_ATTENTION_PREFS } });
    await held.run();
    expect(opened(service, keys, `pull-requests|${MAC}`).pullRequests.attention).toEqual({});
    await held.close();
  });
});

describe('what is sent, and when', () => {
  it('writes the queue file once for a pass, not after every record it sends', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const s = stubSource({ sessions: [1, 2, 3, 4].map((n) => ({ id: `s${n}`, project: 'p1', messages: msgs(CHUNK_MESSAGES + 10) })) });
    const memory = memoryQueueStore();
    let writes = 0;
    const queue: QueueStore = { read: () => memory.read(), write: async (state) => { writes += 1; await memory.write(state); } };
    const held = uploader(service, keys, s.source, { queue });
    await held.run();
    // Four conversations (two chunks each) and three lists were put; the four heads and the index went in one batch;
    // the file was written once, as the pass ended.
    expect(puts(service)).toBe(11);
    expect(batches(service)).toBe(1);
    expect(writes).toBe(1);
    expect(Object.keys(memory.current().held)).toEqual(['s1', 's2', 's3', 's4']);
    expect(Object.keys(memory.current().heads)).toHaveLength(4);
    // A pass with nothing to send writes nothing.
    await held.run();
    expect(writes).toBe(1);
  });

  it('sends only the chunks whose content changed', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const s = stubSource({ sessions: [{ id: 's1', project: 'p1', messages: msgs(CHUNK_MESSAGES + 10) }] });
    const held = uploader(service, keys, s.source);
    await held.run();
    expect(puts(service)).toBe(5); // two chunks, and the Code reviews, Tickets and pull-request lists
    expect(batches(service)).toBe(1); // the session's head and the index, together
    s.set([{ id: 's1', project: 'p1', messages: msgs(CHUNK_MESSAGES + 11) }]);
    service.calls = [];
    await held.run();
    expect(service.calls.filter((c) => c.startsWith('PUT'))).toHaveLength(1); // the second chunk
    expect(batches(service)).toBe(1); // the session's head (its message count moved) and the index
    expect(opened(service, keys, `chunk|${MAC}|s1|1`).messages).toHaveLength(11);
  });

  it('a service from before the batch route has the heads and the index put one at a time, as before', async () => {
    const service = new FakeHeldService();
    service.beforeBatchWrites = true;
    const keys = await openKeys(service);
    const s = stubSource({ sessions: [1, 2].map((n) => ({ id: `s${n}`, project: 'p1', messages: msgs(2) })) });
    const held = uploader(service, keys, s.source);
    await held.run();
    expect(puts(service)).toBe(2 + 2 + 1 + 3); // two chunks, two heads, the index, three lists
    expect(batches(service)).toBe(1); // asked once, answered 404
  });

  it('a batch split on a 413 whose second half meets a 404 keeps what was written: each head and the index is written once', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const s = stubSource({ sessions: [1, 2, 3].map((n) => ({ id: `s${n}`, project: 'p1', messages: msgs(2) })) });
    const real = service.call.bind(service);
    const written: string[] = [];
    let batch = 0;
    let inBatch = false;
    // The first batch is too big as a whole; its first half is taken; then the route is gone (a rollback mid-rollout).
    vi.spyOn(service, 'call').mockImplementation(async (device, method, path, body) => {
      if (method === 'POST' && path === '/held/records/write') {
        batch++;
        if (batch === 1) throw new ServiceRefusal(413, 'payload-too-large', 'Request body too large.');
        if (batch > 2) throw new ServiceRefusal(404, 'not-found', 'Not found.');
        written.push(...(body as { records: { id: string }[] }).records.map((r) => r.id));
        // The fake's batch route writes each record through its own PUT: those are not this computer's writes.
        inBatch = true;
        try {
          return await real(device, method, path, body);
        } finally {
          inBatch = false;
        }
      }
      if (method === 'PUT' && !inBatch && path.startsWith('/held/records/')) written.push(decodeURIComponent(path.slice('/held/records/'.length)));
      return real(device, method, path, body);
    });
    const held = uploader(service, keys, s.source);
    await held.run();
    const tag = (label: string) => tagOf(keys.ready()!.idKey, label);
    const ids = [...[1, 2, 3].map((n) => tag(`head|s${n}`)), tag(`index|${MAC}`)];
    expect(batch).toBe(3);
    for (const id of ids) expect(written.filter((w) => w === id)).toHaveLength(1);
    for (const n of [1, 2, 3]) expect(opened(service, keys, `head|s${n}`)).toMatchObject({ kind: 'head' });
  });

  it('uploads almost at once after a quiet time, a second apart while changes go on, and at most once per interval while one streams; never in the listener', async () => {
    vi.useFakeTimers();
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const s = stubSource({ sessions: [{ id: 's1', project: 'p1', messages: msgs(2) }] });
    service.calls = [];
    const held = new HeldConversations({ source: s.source, api: () => new HeldApi((m, p, b) => service.call(MAC, m, p, b)), key: () => keys.ready(), keyFor: (g) => keys.keyFor(g), resync: () => keys.sync(), desk: () => ({ id: MAC, name: 'Mac' }), prefs: () => DEFAULT_HELD_PREFS, queue: memoryQueueStore(), changed: () => undefined, here: 'your Mac' });
    closing.push(() => held.close());
    s.set([{ id: 's1', project: 'p1', messages: msgs(3) }]);
    expect(service.calls).toEqual([]); // nothing ran inside the change
    await vi.advanceTimersByTimeAsync(PROMPT_MS - 1);
    expect(service.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(10);
    expect(puts(service)).toBe(4); // the chunk and the three lists
    expect(batches(service)).toBe(1); // the session's head and the index
    const passes = s.counts.passes;
    for (let i = 0; i < 20; i++) {
      s.live('s1');
      await vi.advanceTimersByTimeAsync(200);
    }
    // Four seconds of streaming: no pass yet (the last was under five seconds ago).
    expect(s.counts.passes).toBe(passes);
    await vi.advanceTimersByTimeAsync(2_000);
    // Then one pass, not twenty.
    expect(s.counts.passes).toBe(passes + 1);
  });

  it('says in an archived head which archive took it along, only when that session is published too (issue 123)', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const prefs: HeldPrefs = { ...DEFAULT_HELD_PREFS, keptOff: ['p2'] };
    const s = stubSource({ sessions: [{ id: 'top', project: 'p1', messages: msgs(1) }, { id: 'child', project: 'p1', messages: msgs(1) }, { id: 'under-secret', project: 'p1', messages: msgs(1) }, { id: 'secret', project: 'p2', messages: msgs(1) }, { id: 'alone', project: 'p1', messages: msgs(1) }] });
    // Everything archived: `child` went along with `top`, `under-secret` with `secret` (kept off), `alone` by itself.
    const source: HeldSource = {
      ...s.source,
      state: async () => {
        const state = await s.source.state();
        // `alone` is out of sight with its archived group.
        const sessions = state.sessions.map((each) => (each.id === 'alone' ? { ...each, groupId: 'g-off' } : each));
        return { ...state, sessions: [], archived: { ...state.archived, sessions, groups: [{ id: 'g-off', name: 'Old', auto: false, createdAt: 1 }] } };
      },
      archivedWith: async () => new Map([['child', 'top'], ['under-secret', 'secret']]),
    };
    await uploader(service, keys, source, { prefs: () => prefs }).run();
    const head = (id: string) => opened(service, keys, `head|${id}`).session;
    expect(head('child')).toMatchObject({ archived: true, archivedWith: 'top' });
    expect(head('top')).not.toHaveProperty('archivedWith');
    expect(head('alone')).not.toHaveProperty('archivedWith');
    expect(head('alone')).toMatchObject({ archived: true, archivedWithContainer: true });
    expect(head('top')).not.toHaveProperty('archivedWithContainer');
    expect(head('under-secret')).toMatchObject({ archived: true });
    expect(head('under-secret')).not.toHaveProperty('archivedWith');
  });

  it('says where an imported session came from, in the index, its head and an archived head, and nothing of its place at the source (kestrel/ios#1)', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const importedFrom = { origin: 'Claude Code', id: 'source-id', at: 11, importId: 'imp-1', continuedAt: 22, filedAt: 33, folder: '/somewhere/private', branch: 'secret-branch' };
    const s = stubSource({ sessions: [{ id: 'came', project: 'p1', messages: msgs(1), extra: { importedFrom } }, { id: 'born', project: 'p1', messages: msgs(1) }, { id: 'old', project: 'p1', messages: msgs(1), extra: { importedFrom: { origin: 'Codex', id: 'x', at: 44, importId: 'imp-1' } } }] });
    const source: HeldSource = {
      ...s.source,
      state: async () => {
        const state = await s.source.state();
        return { ...state, sessions: state.sessions.filter((each) => each.id !== 'old'), archived: { ...state.archived, groups: [], sessions: state.sessions.filter((each) => each.id === 'old') } };
      },
    };
    await uploader(service, keys, source).run();
    const said = { origin: 'Claude Code', at: 11, continuedAt: 22, filedAt: 33 };
    const index = opened(service, keys, `index|${MAC}`);
    const row = (id: string) => index.sessions.find((each: { id: string }) => each.id === id);
    expect(row('came').importedFrom).toEqual(said);
    expect(row('born')).not.toHaveProperty('importedFrom');
    expect(asHeadRecord(opened(service, keys, 'head|came'))?.head.importedFrom).toEqual(said);
    expect(asHeadRecord(opened(service, keys, 'head|born'))?.head).not.toHaveProperty('importedFrom');
    // An archived session is in its head only, as every archived session is.
    expect(row('old')).toBeUndefined();
    expect(asHeadRecord(opened(service, keys, 'head|old'))?.head).toMatchObject({ archived: true, importedFrom: { origin: 'Codex', at: 44 } });
    for (const label of [`index|${MAC}`, 'head|came']) for (const kept of ['source-id', 'imp-1', '/somewhere/private', 'secret-branch']) expect(JSON.stringify(opened(service, keys, label))).not.toContain(kept);
  });

  it('holds no followup checklist with a key in it, and the others as offered', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const key = `ghp_${'a1B2'.repeat(9)}`;
    const [first, second] = msgs(2);
    const plain = { title: 'Release', items: [{ text: 'Tag it', checked: false }] };
    const s = stubSource({ sessions: [{ id: 's1', project: 'p1', messages: [{ ...first!, followup: { title: 'Deploy', items: [{ text: `Use ${key}`, checked: false }] } }, { ...second!, followup: plain }] }] });
    await uploader(service, keys, s.source).run();
    const chunk = opened(service, keys, `chunk|${MAC}|s1|0`);
    expect(chunk.messages).toEqual([first, { ...second, followup: plain }]);
    expect(opened(service, keys, `index|${MAC}`).sessions.find((each: { id: string }) => each.id === 's1').messages).toBe(2);
  });

  it('saves a dirty conversation on shutdown even before the next upload', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const source = stubSource({ sessions: [{ id: 'child', project: 'p1', messages: msgs(1) }] });
    const queue = memoryQueueStore();
    const held = uploader(service, keys, source.source, { queue });
    await held.run();
    expect(queue.current().dirty).toEqual([]);
    source.live('child');
    await held.close();
    expect(queue.current().dirty).toEqual(['child']);
    await uploader(service, keys, source.source, { queue }).run();
    expect(queue.current().dirty).toEqual([]);
  });

  it('shows delegated review decisions and other open cards on another desktop until settled', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const reviewer = { id: 'reviewer', project: 'p1', messages: msgs(1) };
    const review = { reviewerId: reviewer.id, reviewer: 'Reviewer', rounds: 2 };
    const end = { ...review, card: 'round', state: 'open' as const };
    const finding = { id: 'f1', brief: 'Fix this', priority: 'high' as const, blocking: true, refs: [] };
    const design = { id: 'approval', sessionId: 'child', kind: 'design', state: 'open' as const, title: 'Sign off', buttons: [], payload: {}, createdAt: 1 };
    const base = { author: 'agent' as const, time: '', text: '' };
    const messages: ChatMessage[] = [
      { ...base, id: 'round', roundFindings: { ...review, round: 2, final: true, verdict: 'findings', summary: 'Read this', findings: [finding] } },
      { ...base, id: 'end', reviewEnd: end },
      { ...base, id: 'design', suggestion: design },
      { ...base, id: 'next', next: { recap: 'Ready', replies: ['Go'] } },
      { ...base, id: 'list', todos: [{ text: 'Test', status: 'pending' }] },
    ];
    const privateJob = { ...design, kind: 'job-action', id: 'private', payload: { privateJob: true } };
    const child = {
      id: 'child', project: 'p1',
      messages: [...messages, { ...base, id: 'job', suggestion: privateJob }],
      extra: { state: 'attention', note: 'Needs you · Review findings', pendingInputIds: ['permission'], lastReply: { id: 'next', text: 'Which one?' }, requestRef: { host: 'gitlab', number: 3, url: 'https://git.example.test/3' } },
    };
    const source = stubSource({ sessions: [child, reviewer] });
    const held = uploader(service, keys, source.source);
    const receiver = new Workspace(memoryPersistence());
    const sync = async () => {
      await held.run();
      const record = asHeadRecord(opened(service, keys, 'head|child'))!;
      await receiver.account.apply({ heads: [record], gone: [], members: [MAC], whole: true, mark: null });
      return (await receiver.view()).sessions.find(s => s.id === 'child')!;
    };
    const remote = await sync();
    expect(remote.openCards).toEqual(openCardsOf(messages));
    expect(remote.pendingInputIds).toEqual(['permission']);
    expect(remote).toMatchObject({ lastReply: { id: 'next', text: 'Which one?' }, requestRef: { number: 3 } });
    for (const field of ['lastReply', 'requestRef']) expect(opened(service, keys, `index|${MAC}`).sessions[0]).not.toHaveProperty(field);
    expect(mirroredCards('lead', [remote], new Set(['child'])).map(c => c.id)).toEqual(['approval', 'next', 'list']);
    expect(opened(service, keys, `index|${MAC}`).sessions[0]).not.toHaveProperty('openCards');
    expect(opened(service, keys, `index|${MAC}`).sessions[0]).not.toHaveProperty('pendingInputIds');
    const settled = [messages[0]!, { ...base, id: 'end', reviewEnd: { ...end, state: 'closed' as const } }];
    source.set([{ ...child, messages: settled, extra: {} }, reviewer]);
    const closed = await sync();
    expect(closed.openCards).toBeUndefined();
    expect(closed.pendingInputIds).toBeUndefined();
    expect(closed.lastReply).toBeUndefined();
  });

  it('sends a head again once when it was sent before cards said their kind, and not again after', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const design = { id: 'approval', sessionId: 'child', kind: 'design', state: 'open' as const, title: 'Sign off', buttons: [], payload: {}, createdAt: 1 };
    const messages: ChatMessage[] = [...msgs(1), { id: 'design', author: 'agent', time: '', text: '', suggestion: design }];
    const source = stubSource({ sessions: [{ id: 'child', project: 'p1', messages, extra: { openCards: openCardsOf(messages) } }] });
    const queue = memoryQueueStore();
    const first = uploader(service, keys, source.source, { queue });
    await first.run();
    await first.close();
    expect(JSON.stringify(opened(service, keys, 'head|child'))).toContain('"kind":"design"');
    // As an earlier version left it: the card is named, its kind is not.
    const stored = JSON.stringify(queue.current());
    const older = stored.replaceAll('"kind":"design"', '"was":"design"');
    expect(older).not.toBe(stored);
    const before = JSON.parse(older);
    await queue.write({ ...before, heads: { child: 'the head without it' } });
    const again = uploader(service, keys, source.source, { queue });
    await again.run();
    expect(JSON.stringify(queue.current())).toContain('"kind":"design"');
    expect(JSON.stringify(opened(service, keys, 'head|child'))).toContain('"kind":"design"');
    const after = service.seq;
    await again.run();
    expect(service.seq).toBe(after);
  });

  it('sends a head again once when it was sent before cards named the sessions they settled, and not again after', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const settled = { id: 'approval', sessionId: 'lead', kind: 'design', about: 'child', state: 'answered' as const, answer: 'approve', title: 'Sign off', buttons: [], createdAt: 7,
      payload: { designerId: 'child', starterId: 'lead', shots: [{ name: 'a.png', sessionId: 'child', kind: 'raw', ref: '/a.png' }] } };
    const messages: ChatMessage[] = [...msgs(1), { id: 'design', author: 'agent', time: '', text: '', suggestion: settled }];
    const source = stubSource({ sessions: [{ id: 'lead', project: 'p1', messages, extra: { openCards: openCardsOf(messages) } }, { id: 'child', project: 'p1', messages: msgs(1) }] });
    const queue = memoryQueueStore();
    const first = uploader(service, keys, source.source, { queue });
    await first.run();
    await first.close();
    const names = () => asHeadRecord(opened(service, keys, 'head|lead'))!.head.openCards?.settled;
    expect(names()).toEqual([{ about: 'child', through: 7 }]);
    // As an earlier version left it: the settled card is not named, and no version is kept.
    const before = JSON.parse(JSON.stringify(queue.current()));
    before.held.lead = { ...before.held.lead, openCards: null };
    delete before.held.lead.cards;
    await queue.write({ ...before, heads: { ...before.heads, lead: 'the head without it' } });
    const again = uploader(service, keys, source.source, { queue });
    await again.run();
    expect(queue.current().held.lead).toMatchObject({ openCards: { settled: [{ about: 'child', through: 7 }] } });
    expect(names()).toEqual([{ about: 'child', through: 7 }]);
    const after = service.seq;
    await again.run();
    expect(service.seq).toBe(after);
  });

  it('says in each head how the session was started and its workstream, naming only sessions whose heads are published (issue 83)', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const prefs: HeldPrefs = { ...DEFAULT_HELD_PREFS, keptOff: ['p2'] };
    const s = stubSource({ sessions: [{ id: 'lead', project: 'p1', messages: msgs(1) }, { id: 'child', project: 'p1', messages: msgs(1) }, { id: 'secret', project: 'p2', messages: msgs(1) }] });
    s.setTree({
      links: [
        { id: 'l1', parentId: 'lead', childId: 'child', kind: 'delegate' },
        { id: 'l2', parentId: 'lead', childId: 'secret', kind: 'delegate' },
        { id: 'l3', parentId: 'secret', childId: 'lead', kind: 'fork' },
      ],
      workstreams: [{ id: 'w1', name: 'Invoice export', objective: 'Ship it', createdAt: 5, sessionIds: ['lead', 'child', 'secret'] }],
    });
    const held = uploader(service, keys, s.source, { prefs: () => prefs });
    await held.run();
    const lead = opened(service, keys, 'head|lead').session;
    const child = opened(service, keys, 'head|child').session;
    // The kept-off project's session is never named: not as a parent, not in the workstream.
    expect(lead).not.toHaveProperty('link');
    expect(child.link).toEqual({ parentId: 'lead', kind: 'delegate' });
    expect(lead.workstream).toEqual({ id: 'w1', name: 'Invoice export', objective: 'Ship it', createdAt: 5, sessionIds: ['lead', 'child'], status: 'active', archivedAt: null });
    expect(child.workstream).toEqual(lead.workstream);
    expect(opened(service, keys, 'head|secret')).toBeUndefined();
    // The index a phone reads is as it was.
    expect(opened(service, keys, `index|${MAC}`).sessions.every((x: object) => !('link' in x) && !('workstream' in x))).toBe(true);
    // Renamed: the heads say so on the next pass.
    s.setTree({ links: [{ id: 'l1', parentId: 'lead', childId: 'child', kind: 'delegate' }], workstreams: [{ id: 'w1', name: 'Exports', objective: '', createdAt: 5, sessionIds: ['lead', 'child'], status: 'complete' }] });
    await held.run();
    expect(opened(service, keys, 'head|child').session.workstream).toMatchObject({ name: 'Exports', status: 'complete' });
  });

  it('says who started a session apart from its link when that link is out of sight, in the head alone and only of a published session', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const prefs: HeldPrefs = { ...DEFAULT_HELD_PREFS, keptOff: ['p2'] };
    const s = stubSource({ sessions: [{ id: 'leaf', project: 'p1', messages: msgs(1) }, { id: 'merged', project: 'p1', messages: msgs(1) }, { id: 'secret', project: 'p2', messages: msgs(1) }, { id: 'under-secret', project: 'p1', messages: msgs(1) }] });
    const source: HeldSource = {
      ...s.source,
      async state() {
        const state = await s.source.state();
        return { ...state, sessions: state.sessions.filter((x) => x.id !== 'merged'), archived: { ...state.archived, groups: [], projects: [], sessions: state.sessions.filter((x) => x.id === 'merged') } };
      },
      everyLink: async () => [
        { id: 'elsewhere|merged', parentId: 'far-lead', childId: 'merged', kind: 'delegate' },
        { id: 'l1', parentId: 'merged', childId: 'leaf', kind: 'delegate' },
        { id: 'l2', parentId: 'secret', childId: 'under-secret', kind: 'delegate' },
      ],
    };
    await uploader(service, keys, source, { prefs: () => prefs }).run();
    const read = (id: string) => asHeadRecord(opened(service, keys, `head|${id}`))!.head;
    expect(read('leaf')).toMatchObject({ hiddenParent: 'merged' });
    expect(read('leaf')).not.toHaveProperty('link');
    expect(read('merged')).toMatchObject({ archived: true, hiddenParent: 'far-lead' });
    expect(read('under-secret')).not.toHaveProperty('hiddenParent');
    expect(opened(service, keys, `index|${MAC}`).sessions.every((x: object) => !('hiddenParent' in x))).toBe(true);
  });

  it('deletes a deleted session, and keeps a kept-off project off, deleting what it held', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    let prefs: HeldPrefs = DEFAULT_HELD_PREFS;
    const s = stubSource({ sessions: [{ id: 's1', project: 'p1', messages: msgs(2) }, { id: 's2', project: 'p2', messages: msgs(2) }, { id: 's3', project: null, messages: msgs(2) }] });
    const held = uploader(service, keys, s.source, { prefs: () => prefs });
    await held.run();
    expect(opened(service, keys, `chunk|${MAC}|s2|0`)).toBeDefined();
    const before = prefs;
    prefs = { ...prefs, keptOff: ['p2', NO_PROJECT] };
    await held.prefsChanged(before, prefs);
    await held.run();
    expect(opened(service, keys, `chunk|${MAC}|s2|0`)).toBeUndefined();
    expect(opened(service, keys, `chunk|${MAC}|s3|0`)).toBeUndefined();
    expect(opened(service, keys, `index|${MAC}`).sessions.map((x: { id: string }) => x.id)).toEqual(['s1']);
    s.set([{ id: 's2', project: 'p2', messages: msgs(2) }, { id: 's3', project: null, messages: msgs(2) }]);
    await held.run();
    expect(opened(service, keys, `chunk|${MAC}|s1|0`)).toBeUndefined();
    expect([...service.records.values()]).toHaveLength(4); // the index and the three lists alone
    // Switched back on: held again in full.
    await held.prefsChanged(prefs, DEFAULT_HELD_PREFS);
    prefs = DEFAULT_HELD_PREFS;
    await held.run();
    expect(opened(service, keys, `chunk|${MAC}|s2|0`)).toBeDefined();
  });

  it('holds a sidebar in its parent’s project, where the parent landed, so keeping that project off takes it at once', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    let prefs: HeldPrefs = DEFAULT_HELD_PREFS;
    const s = stubSource({ sessions: [
      // Started in p1, landed in p2; its sidebar was started in p1 too and never moved.
      { id: 's1', project: 'p2', messages: msgs(2), extra: { startedIn: 'p1' } },
      { id: 'a1', project: 'p1', messages: msgs(2), extra: { landedIn: null, hostId: 's1', filing: { projectId: 'p1', status: 'hidden', discarded: false }, aside: { sessionId: 's1', at: 'm1', key: 'point:m1', summary: 'a point' } } },
    ] });
    const held = uploader(service, keys, s.source, { prefs: () => prefs });
    await held.run();
    const idKey = keys.ready()!.idKey;
    const p2 = tagOf(idKey, `project|${MAC}|p2`);
    expect(opened(service, keys, headLabel('a1')).session.project).toMatchObject({ id: 'p2' });
    expect(service.records.get(tagOf(idKey, `chunk|${MAC}|a1|0`))?.project).toBe(p2);
    expect(service.records.get(tagOf(idKey, headLabel('a1')))?.project).toBe(p2);
    // Its parent's project kept off: both go, by the project's tag.
    const before = prefs;
    prefs = { ...prefs, keptOff: ['p2'] };
    await held.prefsChanged(before, prefs);
    await held.run();
    expect(opened(service, keys, `chunk|${MAC}|a1|0`)).toBeUndefined();
    expect(opened(service, keys, headLabel('a1'))).toBeUndefined();
  });

  it('stops a sidebar’s upload when its parent’s project is kept off during it, though its own row names another', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    let prefs: HeldPrefs = DEFAULT_HELD_PREFS;
    const s = stubSource({ sessions: [
      { id: 's1', project: 'p2', messages: msgs(2), extra: { startedIn: 'p1' } },
      { id: 'a1', project: 'p1', messages: msgs(120), extra: { landedIn: null, hostId: 's1', filing: { projectId: 'p1', status: 'hidden', discarded: false }, aside: { sessionId: 's1', at: 'm1', key: 'point:m1', summary: 'a point' } } },
    ] });
    const idKey = keys.ready()!.idKey;
    const firstChunk = tagOf(idKey, `chunk|${MAC}|a1|0`);
    // The parent's project is kept off as soon as the sidebar's first chunk is written.
    const held = uploader(service, keys, s.source, { prefs: () => (service.records.has(firstChunk) ? { ...prefs, keptOff: ['p2'] } : prefs) });
    await held.run();
    expect(service.records.has(tagOf(idKey, `chunk|${MAC}|a1|1`))).toBe(false);
    expect(service.records.has(tagOf(idKey, headLabel('a1')))).toBe(false);
  });

  it('holds attachments only when switched on, and deletes them when switched off', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    let prefs: HeldPrefs = DEFAULT_HELD_PREFS;
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-held-file-')));
    const path = join(dir, 'a.png');
    (await import('node:fs')).writeFileSync(path, Buffer.from(PNG, 'base64'));
    const withFile: ChatMessage[] = [{ id: 'u', author: 'you', time: '', text: 'see', attachments: [{ id: 'att1', name: 'a.png', mediaType: 'image/png', size: 70, kind: 'image' }] }];
    const s = stubSource({ sessions: [{ id: 's1', project: 'p1', messages: withFile }] });
    s.files.set('att1', path);
    const held = uploader(service, keys, s.source, { prefs: () => prefs });
    await held.run();
    expect(opened(service, keys, `attachment|${MAC}|s1|att1`)).toBeUndefined();
    expect(await held.readAttachment(MAC, 's1', 'att1')).toBeNull();
    expect(opened(service, keys, `chunk|${MAC}|s1|0`).messages[0].attachments[0].name).toBe('a.png');
    await held.prefsChanged(prefs, (prefs = { ...prefs, attachments: true }));
    await held.run();
    expect(opened(service, keys, `attachment|${MAC}|s1|att1`)).toMatchObject({ kind: 'attachment', name: 'a.png', type: 'image/png', data: PNG });
    const reader = uploader(service, keys, s.source);
    expect(await reader.readAttachment(MAC, 's1', 'att1')).toEqual({ type: 'image/png', bytes: Buffer.from(PNG, 'base64') });
    expect(await reader.readAttachment(MAC, 's2', 'att1')).toBeNull();
    expect(await uploader(service, keys, s.source, { key: () => null }).readAttachment(MAC, 's1', 'att1')).toBeNull();
    await held.prefsChanged(prefs, (prefs = { ...prefs, attachments: false }));
    await held.run();
    expect(opened(service, keys, `attachment|${MAC}|s1|att1`)).toBeUndefined();
    expect(await reader.readAttachment(MAC, 's1', 'att1')).toBeNull();
    await held.prefsChanged(prefs, (prefs = { ...prefs, attachments: true }));
    await held.run();
    expect(await reader.readAttachment(MAC, 's1', 'att1')).not.toBeNull();
    await held.prefsChanged(prefs, (prefs = { ...prefs, keptOff: ['p1'] }));
    await held.run();
    expect(await reader.readAttachment(MAC, 's1', 'att1')).toBeNull();
  });

  it('a project switched to kept off part-way through a pass sends nothing more of it, and switched back on is sent again in full', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    let prefs: HeldPrefs = DEFAULT_HELD_PREFS;
    const s = stubSource({ sessions: ['s1', 's2', 's3', 's4'].map((id) => ({ id, project: 'p2', messages: msgs(2) })) });
    const p2 = () => tagOf(keys.ready()!.idKey, `project|${MAC}|p2`);
    let switched = false;
    const sentAfter: unknown[] = [];
    const call = service.call.bind(service);
    service.call = async (device, method, path, body) => {
      if (switched && method === 'PUT' && (body as { project?: string } | undefined)?.project === p2()) sentAfter.push(path);
      return call(device, method, path, body);
    };
    let reads = 0;
    const source: HeldSource = {
      ...s.source,
      async messages(id) {
        if (++reads === 2) {
          const before = prefs;
          prefs = { ...prefs, keptOff: ['p2'] };
          await held.prefsChanged(before, prefs);
          switched = true;
        }
        return s.source.messages(id);
      },
    };
    const held = uploader(service, keys, source, { prefs: () => prefs });
    await held.run();
    expect(sentAfter).toEqual([]);
    await held.run();
    expect([...service.records.values()].filter((r) => r.project === p2())).toEqual([]);
    // Switched back on: every one of them is sent, the one being read at the switch too.
    switched = false;
    await held.prefsChanged(prefs, (prefs = DEFAULT_HELD_PREFS));
    await held.run();
    for (const id of ['s1', 's2', 's3', 's4']) expect(opened(service, keys, `chunk|${MAC}|${id}|0`)).toBeDefined();
  });

  it('attachments switched off part-way through a pass are not sent, and none is left on the service', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    let prefs: HeldPrefs = { ...DEFAULT_HELD_PREFS, attachments: true };
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-held-file-')));
    const path = join(dir, 'a.png');
    (await import('node:fs')).writeFileSync(path, Buffer.from(PNG, 'base64'));
    const withFile = (n: string): ChatMessage[] => [{ id: `u-${n}`, author: 'you', time: '', text: 'see', attachments: [{ id: `att-${n}`, name: 'a.png', mediaType: 'image/png', size: 70, kind: 'image' }] }];
    const s = stubSource({ sessions: ['s1', 's2'].map((id) => ({ id, project: 'p1', messages: withFile(id) })) });
    s.files.set('att-s1', path);
    s.files.set('att-s2', path);
    let switched = false;
    const source: HeldSource = {
      ...s.source,
      async messages(id) {
        if (!switched) {
          switched = true;
          const before = prefs;
          prefs = { ...prefs, attachments: false };
          await held.prefsChanged(before, prefs);
        }
        return s.source.messages(id);
      },
    };
    const held = uploader(service, keys, source, { prefs: () => prefs });
    await held.run();
    await held.run();
    expect(opened(service, keys, `attachment|${MAC}|s1|att-s1`)).toBeUndefined();
    expect(opened(service, keys, `attachment|${MAC}|s2|att-s2`)).toBeUndefined();
  });

  it('keeps what it owes across a restart, and sends nothing while offline or with no key', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const queue = memoryQueueStore();
    let online = false;
    const s = stubSource({ sessions: [{ id: 's1', project: 'p1', messages: msgs(2) }] });
    const first = uploader(service, keys, s.source, { queue, online: () => online });
    await first.run();
    expect(service.records.size).toBe(0);
    online = true;
    await first.run();
    expect(service.records.size).toBe(6);
    await first.close();
    // Restarted: nothing changed, nothing is sent again.
    service.calls = [];
    const second = uploader(service, keys, s.source, { queue });
    await second.run();
    expect(puts(service)).toBe(0);
  });

  it('refuses a waiting message for a session that is gone, and says why in the index', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const s = stubSource({ sessions: [{ id: 's1', project: 'p1', messages: msgs(2) }] });
    const key = keys.ready()!;
    service.post({ id: 'm9', from: 'phone-1', to: MAC, generation: key.generation, body: sealRecord(key.adk, 'message', 'm9', key.generation, { v: 1, sessionId: 'gone', text: 'hi', sentAt: 1, from: { id: 'phone-1', name: 'iPhone' } }) });
    service.post({ id: 'm10', from: 'phone-1', to: MAC, generation: key.generation, body: 'not-sealed' });
    const held = uploader(service, keys, s.source);
    await held.deliverWaiting();
    await held.run();
    expect(opened(service, keys, `index|${MAC}`).deliveries).toEqual([
      { id: 'm9', ok: false, reason: 'That session is no longer in Kestrel.', at: expect.any(Number) },
      { id: 'm10', ok: false, reason: 'The message could not be read on your Mac.', at: expect.any(Number) },
    ]);
  });

  it('says when the account is full, and tries again only after something changes', async () => {
    const service = new FakeHeldService();
    service.limit = 10;
    const keys = await openKeys(service);
    const s = stubSource({ sessions: [{ id: 's1', project: 'p1', messages: msgs(2) }] });
    const held = uploader(service, keys, s.source);
    await held.run();
    expect(held.view().problem).toMatch(/holds as much as it can/);
  });
});

// An import of many (docs/designs/import.md, section 9a): every imported session is held like any other,
// behind live sessions, newest first; a project kept off sends none; Undo leaves nothing on the service.
describe('imported sessions, held', () => {
  const DAY = 86_400_000;
  const conversation = (text: string) => ({ messages: [{ id: `u-${text}`, author: 'you' as const, time: '', text }], files: [], agentOutput: '', kestrelTools: 'unknown' as const });
  async function importMany(d: Awaited<ReturnType<typeof desk>>, n: number, projectId: string | null, prefix = 'thread') {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const session = await d.workspace.addImported({ agent: 'codex', title: `Found ${i}`, startedIn: projectId, startedFolderId: null, createdAt: (10 + i) * DAY, lastActivityAt: (11 + i) * DAY, importedFrom: { origin: 'Codex', id: `${prefix}-${i}`, at: 500 * DAY, importId: 'imp-1' }, archived: false, detail: conversation(`asked ${i}`) });
      ids.push(session!.id);
    }
    return ids;
  }
  const heldOf = (service: FakeHeldService, keys: AccountKeys, id: string) => [...service.records.values()].filter((r) => r.session === tagOf(keys.ready()!.idKey, `session|${MAC}|${id}`));

  it('sends a live session first, then the imported ones newest first, and a live change during the import goes ahead of those still owed', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const d = await desk();
    const live = await d.runtime.start({ agent: 'claude', projectId: d.project.id, prompt: 'what is the invoice total' });
    await d.settle();
    const imported = await importMany(d, 4, d.project.id);
    const newest = [...imported].reverse();
    // As the first imported one is read, the live session has a turn: it is sent next, not after the import.
    let changed = false;
    let toSendThen: number | null = null;
    const read: string[] = [];
    // A turn reaches the uploader as the runtime's live patch of its messages (`onLive`), not only as the
    // workspace write: the activity time alone has a millisecond's grain, and a write in the same millisecond
    // as the one already sent keeps it (this test failed about one run in four while it faked the turn with the write alone).
    const turns: ((sessionId: string, streaming: boolean) => void)[] = [];
    const source: HeldSource = {
      ...d.source,
      onLive(listener) {
        turns.push(listener);
        return d.source.onLive(listener);
      },
      async messages(id) {
        read.push(id);
        if (id === newest[0] && !changed) {
          changed = true;
          await d.workspace.setState(live.id, 'done', 'Answered again', { activity: true });
          for (const told of turns) told(live.id, true);
        }
        if (id === newest[2]) toSendThen = held.view().toSend;
        const messages = (await d.source.messages(id)) ?? [];
        // The turn it had: one more message in its conversation.
        return id === live.id && changed ? [...messages, { id: 'again', author: 'agent' as const, time: '', text: 'the total is 4212' }] : messages;
      },
    };
    const held = uploader(service, keys, source, { streamMs: 0 });
    await held.run();
    // The live session first, then the newest imported one; the live change goes next, before the three still owed.
    expect(read).toEqual([live.id, newest[0], live.id, ...newest.slice(1)]);
    expect(opened(service, keys, `chunk|${MAC}|${live.id}|0`).messages.at(-1).text).toBe('the total is 4212');
    // Settings → Connections can say how many are still to send.
    expect(toSendThen).toBe(2);
    expect(held.view().toSend).toBe(0);
    // Every imported one is listed on the other devices, as any session is.
    const index = opened(service, keys, `index|${MAC}`);
    expect(index.sessions.map((x: { id: string }) => x.id).sort()).toEqual([live.id, ...imported].sort());
  });

  it('a project kept off sends none of what was imported into it', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const d = await desk();
    const imported = await importMany(d, 3, d.project.id);
    const held = uploader(service, keys, d.source, { prefs: () => ({ ...DEFAULT_HELD_PREFS, keptOff: [d.project.id] }) });
    await held.run();
    for (const id of imported) expect(heldOf(service, keys, id)).toEqual([]);
    expect(held.view().toSend).toBe(0);
  });

  it('a kept-off project’s imported sessions are never counted as owed nor read, even part-way through a pass', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const d = await desk();
    const kept = await importMany(d, 3, d.project.id);
    const sent = await importMany(d, 2, null, 'loose');
    const counts: number[] = [];
    const read: string[] = [];
    const source: HeldSource = {
      ...d.source,
      async messages(id) {
        read.push(id);
        counts.push(held.view().toSend);
        return d.source.messages(id);
      },
    };
    const held = uploader(service, keys, source, { prefs: () => ({ ...DEFAULT_HELD_PREFS, keptOff: [d.project.id] }) });
    await held.run();
    for (const id of kept) expect(read).not.toContain(id);
    for (const id of sent) expect(read).toContain(id);
    expect(counts.length).toBeGreaterThan(0);
    expect(Math.max(...counts)).toBeLessThanOrEqual(sent.length);
    expect(held.view().toSend).toBe(0);
  });

  // Sorting (docs/designs/import.md, section 5a; issue 96): filing is a change of `startedIn` and nothing else,
  // so the uploader's change listener alone takes a session off the service when it is filed into a project
  // kept off, and sends it when the filing is undone; no call from the filing to Kestrel Connect.
  it('a session filed into a project kept off stops being held, and one moved out of it is held again, from the change alone', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const d = await desk();
    const secret = await createProject(d.workspace, { name: 'Private' });
    const [id] = await importMany(d, 1, null);
    const held = new HeldConversations({ source: d.source, api: () => new HeldApi((m, p, b) => service.call(MAC, m, p, b)), key: () => keys.ready(), keyFor: (g) => keys.keyFor(g), resync: () => keys.sync(), desk: () => ({ id: MAC, name: 'Studio Mac' }), prefs: () => ({ ...DEFAULT_HELD_PREFS, keptOff: [secret.id] }), queue: memoryQueueStore(), changed: () => undefined, here: 'your Mac', settleMs: 5, streamMs: 5 });
    closing.push(() => held.close());
    await held.run();
    expect(heldOf(service, keys, id!).length).toBeGreaterThan(0);

    const before = await d.workspace.fileImported([id!], secret.id);
    await until(() => heldOf(service, keys, id!).length === 0, 'the filed session to leave the service');
    await until(() => !opened(service, keys, `index|${MAC}`).sessions.some((x: { id: string }) => x.id === id), 'the index to drop it');

    await d.workspace.unfileImported(before);
    await until(() => heldOf(service, keys, id!).length > 0, 'the unfiled session to be held again');
    // Into a project that is held, it stays held.
    await d.workspace.fileImported([id!], d.project.id);
    await until(() => opened(service, keys, `index|${MAC}`).sessions.some((x: { id: string; project: { id: string } | null }) => x.id === id && x.project?.id === d.project.id), 'the index to show it in Shop');
    expect(heldOf(service, keys, id!).length).toBeGreaterThan(0);
  });

  it('Undo of an import leaves nothing of it on the service, and the rest as it was', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const d = await desk();
    const mine = await d.workspace.addImported({ agent: 'claude', title: 'Other import', startedIn: null, startedFolderId: null, createdAt: DAY, lastActivityAt: DAY, importedFrom: { origin: 'Claude Code', id: 'other', at: 500 * DAY, importId: 'imp-0' }, archived: false, detail: conversation('kept') });
    const imported = await importMany(d, 3, d.project.id);
    const held = uploader(service, keys, d.source);
    await held.run();
    for (const id of imported) expect(heldOf(service, keys, id).length).toBeGreaterThan(0);
    const otherBefore = heldOf(service, keys, mine!.id).map((r) => r.id);

    await d.workspace.removeImport('imp-1');
    await held.run();
    for (const id of imported) expect(heldOf(service, keys, id)).toEqual([]);
    expect(heldOf(service, keys, mine!.id).map((r) => r.id)).toEqual(otherBefore);
    const index = opened(service, keys, `index|${MAC}`);
    expect(index.sessions.map((x: { id: string }) => x.id)).toEqual([mine!.id]);
  });
});

it('reconciles kept-off records when a saved device returns with a cleared upload queue', async () => {
  const service = new FakeHeldService();
  const keys = await openKeys(service);
  const { source } = stubSource({ sessions: [{ id: 'local', project: 'private', messages: msgs(1) }] });
  let prefs = DEFAULT_HELD_PREFS;
  const held = uploader(service, keys, source, { prefs: () => prefs });
  await held.run();
  expect(opened(service, keys, 'head|local')).toBeDefined();

  prefs = { ...prefs, keptOff: ['private'] };
  await held.forget();
  held.reconcileSharing();
  await held.run();
  expect(opened(service, keys, 'head|local')).toBeUndefined();
});

// A chained run can be in a project kept off while its lead's conversation is not (workflows/runner.ts): its cards are
// raised in that conversation, and the held copy carries them with nothing of their content, by the dispatcher's rule.
describe('Factory Cards in a held conversation', () => {
  it('seals a card of a run in a kept-off project, or one not known here, with nothing of its content', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const d = await desk();
    await turnFactoriesOn(d.runtime);
    d.fakes.claude.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'on it', delta: 'on it', done: true });
    const session = await d.runtime.start({ agent: 'claude', projectId: d.project.id, prompt: 'run the scan' });
    await d.settle();
    const projects: Record<string, string> = { 'run-off': 'p-private', 'run-on': d.project.id };
    const source: HeldSource = { ...d.source, runProject: async (id) => (id in projects ? { project: projects[id]! } : null) };
    const raise = (runId: string, title: string, expiresAt = '2099-03-04T05:06:07.000Z') => d.runtime.suggestions.raise(session.id, session.id, {
      kind: 'factory-card', v: 1, mode: 'decision', revision: `sha256:${'e'.repeat(64)}`, complete: true, runId, workflow: 'Scan', stage: 'review', stageName: 'Review', visit: 1, raise: 1,
      title, summary: `${title} summary`, plan: null, expiresAt,
      decisions: [{ id: 'to:end', label: 'Dismiss', role: 'decline', note: 'optional' }], blocks: [{ type: 'text', text: `${title} detail` }],
    });
    await raise('run-off', 'Breach on intranet-db-7');
    await raise('run-gone', 'Unknown run payroll');
    await raise('run-on', 'Outdated parser', '2098-01-01T00:00:00.000Z');
    let off = ['p-private'];
    const held = uploader(service, keys, source, { prefs: () => ({ ...DEFAULT_HELD_PREFS, keptOff: off }) });
    await held.run();

    const sealed = JSON.stringify(opened(service, keys, `chunk|${MAC}|${session.id}|0`));
    for (const leak of ['Breach on intranet-db-7', 'Unknown run payroll', '2099-03-04']) expect(sealed).not.toContain(leak);
    expect(sealed).toContain('Kept off Kestrel Connect');
    // A card of a run in a project that is held goes as it is.
    expect(sealed).toContain('Outdated parser detail');

    // The project switched back on: the card's content is held at the next pass.
    off = [];
    await held.prefsChanged({ ...DEFAULT_HELD_PREFS, keptOff: ['p-private'] }, { ...DEFAULT_HELD_PREFS, keptOff: off });
    await held.run();
    expect(JSON.stringify(opened(service, keys, `chunk|${MAC}|${session.id}|0`))).toContain('Breach on intranet-db-7 detail');

    // And switched off again after it was held: the lead's conversation, in a project still held, is sealed again without it.
    off = ['p-private'];
    await held.prefsChanged({ ...DEFAULT_HELD_PREFS, keptOff: [] }, { ...DEFAULT_HELD_PREFS, keptOff: off });
    await held.run();
    const again = JSON.stringify(opened(service, keys, `chunk|${MAC}|${session.id}|0`));
    expect(again).not.toContain('Breach on intranet-db-7');
    expect(again).toContain('Outdated parser detail');
  });

  /** A conversation in a held project with a card of `runId`, as the run lookup `projects` says, and the source to read it. */
  async function withCard(projects: Record<string, string>) {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    const d = await desk();
    await turnFactoriesOn(d.runtime);
    d.fakes.claude.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'on it', delta: 'on it', done: true });
    const session = await d.runtime.start({ agent: 'claude', projectId: d.project.id, prompt: 'run the scan' });
    await d.settle();
    await d.runtime.suggestions.raise(session.id, session.id, {
      kind: 'factory-card', v: 1, mode: 'decision', revision: `sha256:${'e'.repeat(64)}`, complete: true, runId: 'run-off', workflow: 'Scan', stage: 'review', stageName: 'Review', visit: 1, raise: 1,
      title: 'Breach on intranet-db-7', plan: null, expiresAt: null, decisions: [{ id: 'to:end', label: 'Dismiss', role: 'decline', note: 'optional' }], blocks: [{ type: 'text', text: 'payroll host detail' }],
    });
    const source = (map: Record<string, string>): HeldSource => ({ ...d.source, runProject: async (id) => (id in map ? { project: map[id]! } : null) });
    const chunk = () => JSON.stringify(opened(service, keys, `chunk|${MAC}|${session.id}|0`));
    return { service, keys, d, session, source, chunk, projects };
  }

  it('reads every held conversation again once after an upgrade, with nothing changed, and seals it without the card', async () => {
    const w = await withCard({ 'run-off': 'p-private' });
    const queue = memoryQueueStore();
    const prefs = () => ({ ...DEFAULT_HELD_PREFS, keptOff: ['p-private'] });
    // As a version before the redaction held it: the card went as it was.
    const before = uploader(w.service, w.keys, w.source({ 'run-off': w.d.project.id }), { prefs, queue });
    await before.run();
    await before.close();
    expect(w.chunk()).toContain('payroll host detail');
    const { redaction: _r, ...older } = queue.current();
    await queue.write(older);

    // The new version starts on that queue: same session, same settings, nothing marked.
    const after = uploader(w.service, w.keys, w.source(w.projects), { prefs, queue });
    await after.run();
    expect(w.chunk()).not.toContain('payroll host detail');
    expect(w.chunk()).not.toContain('Breach on intranet-db-7');
    expect(queue.current().redaction).toBe(HELD_REDACTION);
  });

  it('keeps a conversation owed when its chunk could not be replaced, so a retry with no activity still withholds the card', async () => {
    const w = await withCard({ 'run-off': 'p-private' });
    let off: string[] = [];
    let failPut = false;
    const held = new HeldConversations({
      source: w.source(w.projects),
      api: () => new HeldApi((m, p, b) => {
        if (failPut && m === 'PUT' && p.startsWith('/held/records/')) throw new Error('The service could not be reached.');
        return w.service.call(MAC, m, p, b);
      }),
      key: () => w.keys.ready(),
      keyFor: (g) => w.keys.keyFor(g),
      resync: () => w.keys.sync(),
      desk: () => ({ id: MAC, name: 'Studio Mac' }),
      prefs: () => ({ ...DEFAULT_HELD_PREFS, keptOff: off }),
      queue: memoryQueueStore(),
      changed: () => undefined,
      here: 'your Mac',
      settleMs: 60_000,
      streamMs: 60_000,
    });
    closing.push(() => held.close());
    await held.run();
    expect(w.chunk()).toContain('payroll host detail');

    off = ['p-private'];
    failPut = true;
    await held.prefsChanged({ ...DEFAULT_HELD_PREFS, keptOff: [] }, { ...DEFAULT_HELD_PREFS, keptOff: off });
    await held.run().catch(() => undefined);
    expect(w.chunk()).toContain('payroll host detail');

    failPut = false;
    await held.run();
    expect(w.chunk()).not.toContain('payroll host detail');
  });

  it('reads a first upload again when the run\'s project was switched off while it was sent, with no new activity', async () => {
    const w = await withCard({ 'run-off': 'p-private' });
    let off: string[] = [];
    let pause: Promise<void> | null = null;
    let paused: () => void = () => undefined;
    let release: () => void = () => undefined;
    const reached = new Promise<void>((r) => (paused = r));
    pause = new Promise<void>((r) => (release = r));
    const queue = memoryQueueStore();
    const held = new HeldConversations({
      source: w.source(w.projects),
      api: () => new HeldApi(async (m, p, b) => {
        // The first chunk's write waits: the card in it was read while the run's project was still held.
        if (pause && m === 'PUT' && p === `/held/records/${encodeURIComponent(tagOf(w.keys.ready()!.idKey, `chunk|${MAC}|${w.session.id}|0`))}`) {
          const wait = pause;
          pause = null;
          paused();
          await wait;
        }
        return w.service.call(MAC, m, p, b);
      }),
      key: () => w.keys.ready(),
      keyFor: (g) => w.keys.keyFor(g),
      resync: () => w.keys.sync(),
      desk: () => ({ id: MAC, name: 'Studio Mac' }),
      prefs: () => ({ ...DEFAULT_HELD_PREFS, keptOff: off }),
      queue,
      changed: () => undefined,
      here: 'your Mac',
      settleMs: 60_000,
      streamMs: 60_000,
    });
    closing.push(() => held.close());
    const first = held.run();
    await reached;
    off = ['p-private'];
    await held.prefsChanged({ ...DEFAULT_HELD_PREFS, keptOff: [] }, { ...DEFAULT_HELD_PREFS, keptOff: off });
    release();
    await first;
    // It finished with the card as it was read, and it is still owed, written down.
    expect(w.chunk()).toContain('payroll host detail');
    expect(queue.current().dirty).toContain(w.session.id);

    await held.run();
    expect(w.chunk()).not.toContain('payroll host detail');
    expect(w.chunk()).not.toContain('Breach on intranet-db-7');
  });
});
