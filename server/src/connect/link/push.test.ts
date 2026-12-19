// Push notifications from the desk (push.ts) against the fake service: the window's own rule run in the
// server, so a phone is told with no window open; sealed under the account key, never readable by the
// service; each phone's own choices; an Allow / Deny card for the banner only when it is plain (D6).
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentAdapter } from '@kestrel/agent-contract';
import { SELECTABLE_AGENTS, type Agent, type ChatMessage } from '@kestrel/agent-contract/model';
import { memoryPersistence } from '../../persistence/memory.ts';
import { createProject } from '../../project-store.ts';
import { SessionRuntime } from '../../runtime.ts';
import { ReviewRequestStore } from '../../review-requests/store.ts';
import { ready, unavailable } from '@kestrel/agent-contract/shared/sourced';
import type { NotifyNow } from '../../shared/notifications.ts';
import { FakeAgents } from '../../test-agent.ts';
import { Workspace } from '../../workspace.ts';
import { openRecord, sealRecord } from '../account-key.ts';
import { newIdentity } from '../keys.ts';
import { AccountKeys, type KeysTrust } from './account-keys.ts';
import { FakeHeldService } from './connect-fakes.ts';
import { HeldApi } from './held-api.ts';
import { PushApi } from './push-api.ts';
import { phoneEvents, plainCard, PushNotices, pushSource, type PushPayload, type PushSource } from './push.ts';

const MAC = 'mac-1';
let closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing) close();
  closing = [];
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

function sender(service: FakeHeldService, keys: AccountKeys, source: PushSource, online: () => boolean = () => true) {
  const push = new PushNotices({
    source,
    api: () => (online() ? new PushApi((m, p, b) => service.call(MAC, m, p, b)) : null),
    key: () => keys.ready(),
    keyFor: (g) => keys.keyFor(g),
    desk: () => ({ id: MAC, name: 'Studio Mac' }),
    changed: () => undefined,
    lookMs: 60_000,
  });
  closing.push(() => push.close());
  return push;
}

/** What a phone's extension does with a push: opens it with the account key. */
function opened(keys: AccountKeys, push: { id: string; generation: number; body: string }): PushPayload {
  return openRecord(keys.keyFor(push.generation), push.body, 'push', push.id, push.generation) as PushPayload;
}

function phone(service: FakeHeldService, keys: AccountKeys, id: string, events?: Record<string, boolean>) {
  service.addDevice(id, `Phone ${id}`, 'phone');
  const key = keys.ready()!;
  service.registerPhone(id, `token-${id}`, events ? { generation: key.generation, body: sealRecord(key.adk, 'push-prefs', id, key.generation, { v: 1, events }) } : null);
}

const approval = (id: string, options = [{ id: 'yes', label: 'Allow', role: 'allow' as const }, { id: 'no', label: 'Deny', role: 'deny' as const }]) => ({
  type: 'needs-input' as const,
  request: { id, kind: 'approval' as const, title: 'Run a command', detail: 'pnpm install', tool: 'Bash', options },
});

describe.each(SELECTABLE_AGENTS)('a push for a %s session', (agent) => {
  it('is sent with no window open when the session needs an answer, sealed, with the card the banner may answer', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    phone(service, keys, 'phone-1');
    const workspace = new Workspace(memoryPersistence());
    const fakes = Object.fromEntries(SELECTABLE_AGENTS.map((a) => [a, new FakeAgents()])) as Record<Agent, FakeAgents>;
    const adapters = Object.fromEntries(SELECTABLE_AGENTS.map((a): [Agent, AgentAdapter] => [a, { ...fakes[a].adapter(), agent: a }]));
    const runtime = new SessionRuntime(workspace, adapters, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-push-'))));
    const project = await createProject(workspace, { name: 'Shop' });
    const session = await runtime.start({ agent, projectId: project.id, prompt: 'set it up' });
    await fakes[agent].settled();
    await runtime.idle(session.id);

    const push = sender(service, keys, pushSource(workspace, runtime, null, null));
    await push.settle(); // the first look: nothing is news
    expect(service.pushed).toEqual([]);

    fakes[agent].hold = true;
    fakes[agent].script = (turn) => turn.emit(approval('req-1'));
    await runtime.reply(session.id, 'install the packages', {});
    for (let i = 0; i < 20 && !(await workspace.state()).sessions.some((s) => s.id === session.id && s.state === 'attention'); i++) await new Promise((r) => setTimeout(r, 5));
    await push.settle();

    expect(service.pushed).toHaveLength(1);
    const sent = service.pushed[0]!;
    expect(sent.deviceId).toBe('phone-1');
    expect(opened(keys, sent)).toMatchObject({ v: 1, kind: 'needs-you', sessionId: session.id, desk: { id: MAC, name: 'Studio Mac' }, card: { sessionId: session.id, requestId: 'req-1', allow: 'yes', deny: 'no' } });
    // The service has the ciphertext only.
    const dump = JSON.stringify(service.pushed);
    for (const secret of ['pnpm', 'Shop', session.id, 'Studio Mac', 'needs-you']) expect(dump).not.toContain(secret);
  });
});

/** A source the test drives by hand. */
function stubSource(initial: NotifyNow) {
  let now = initial;
  const listeners = new Set<() => void>();
  const source: PushSource = {
    now: async () => now,
    card: async () => null,
    onChange: (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
  };
  return { source, set: (next: Partial<NotifyNow>) => ((now = { ...now, ...next }), listeners.forEach((l) => l())) };
}

const session = (id: string, state: 'running' | 'done' | 'attention', note = '') => ({ id, title: `Session ${id}`, state, note });
const nothing: NotifyNow = { sessions: [], links: [], pullRequests: new Map(), reviewRequests: { requests: [], unread: [] }, tickets: { tickets: [], unread: [], sources: [], settings: { on: true, off: [], show: 'page' } } };

describe('which phones are told', () => {
  it('each phone by its own choices; one with no choices is told everything; one with no token nothing', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    phone(service, keys, 'quiet', { done: false });
    phone(service, keys, 'all');
    service.addDevice('no-token', 'Old phone', 'phone');
    const stub = stubSource({ ...nothing, sessions: [session('a', 'running'), session('b', 'running')] });
    const push = sender(service, keys, stub.source);
    await push.settle();
    stub.set({ sessions: [session('a', 'done'), session('b', 'attention', 'Needs you · Approve?')] });
    await push.settle();
    const told = service.pushed.map((p) => [p.deviceId, opened(keys, p).kind]);
    expect(told).toEqual([['all', 'done'], ['quiet', 'needs-you'], ['all', 'needs-you']]);
    expect(push.view().phones.sort()).toEqual(['Phone all', 'Phone quiet']);
  });

  it('refreshes unread reviews after a restart without repeating their phone notifications', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    phone(service, keys, 'p');
    const workspace = new Workspace(memoryPersistence());
    const runtime = new SessionRuntime(workspace, {}, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-push-'))));
    const request = (key: string) => ({ key, host: 'github' as const, hostName: 'github.com', repository: 'acme/shop', number: 7, title: key, author: 'sam', url: '', updatedAt: 0, projectId: null });
    const store = new ReviewRequestStore({ arrivals: { known: ['old'], quiet: [] } });
    const push = sender(service, keys, pushSource(workspace, runtime, store, null));
    await push.settle();
    store.set('github.com', unavailable('temporarily offline'));
    await push.settle();
    store.set('github.com', ready([request('old'), request('new')]));
    await push.settle();
    expect(store.view().unread).toEqual(['new', 'old']);
    expect(service.pushed.map(p => opened(keys, p).requestKey)).toEqual(['new']);

    store.set('github.com', ready([]));
    await push.settle();
    store.set('github.com', ready([request('old')]));
    await push.settle();
    expect(service.pushed.map(p => opened(keys, p).requestKey)).toEqual(['new', 'old']);
  });

  it('tells of a review request and a ticket, as the window does', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    phone(service, keys, 'p');
    const stub = stubSource(nothing);
    const push = sender(service, keys, stub.source);
    await push.settle();
    const request = { key: 'r1', host: 'github' as const, hostName: 'github.com', repository: 'acme/shop', number: 7, title: 'Faster checkout', author: 'sam', url: '', updatedAt: 0, projectId: null };
    const ticket = { key: 'fake:T-1', source: 'fake', tracker: 'Tracker', ref: 'T-1', title: 'Fix it', status: { name: 'To Do', category: 'todo' as const }, project: 'Shop', url: '', openedAt: 0, updatedAt: 0 };
    stub.set({ reviewRequests: { requests: [request], unread: ['r1'] }, tickets: { tickets: [ticket], unread: ['fake:T-1'], sources: ['fake'], settings: { on: true, off: [], show: 'page' } } });
    await push.settle();
    // The ticket's source was first asked in this push, so it is not news yet (the window's rule).
    expect(service.pushed.map((p) => opened(keys, p))).toMatchObject([{ kind: 'review-request', requestKey: 'r1', title: 'Faster checkout' }]);
  });

  it('carries a typed target: the scope and part of a queued part that cannot start, and the run of workflow news (2026-12-17)', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    phone(service, keys, 'p');
    const stub = stubSource({ ...nothing, scopeProblems: [], runs: [] });
    const push = sender(service, keys, stub.source);
    await push.settle();
    const scope = { key: 'orch|p1|5', sessionId: 'orch', partId: 'p1', title: 'Orchestrator', body: 'The queued part "Build it" cannot start: No room.' };
    const run = { id: 'w7', state: 'running' as const, at: 'tell', reason: null, lead: null, history: [], workflow: { id: 'wf1', name: 'Fix it' }, told: [{ key: 'k0', stage: 'tell', text: 'Said it.', at: 1 }] };
    stub.set({ scopeProblems: [scope], runs: [run as never] });
    await push.settle();
    const payloads = service.pushed.map((p) => opened(keys, p));
    expect(payloads).toMatchObject([
      { kind: 'workflow', sessionId: null, runId: 'w7', workflowId: 'wf1', body: 'Said it.' },
      { kind: 'failed', sessionId: 'orch', scopePartId: 'p1', body: 'The queued part "Build it" cannot start: No room.' },
    ].sort((a, b) => payloads.findIndex((p) => p.kind === a.kind) - payloads.findIndex((p) => p.kind === b.kind)));
    expect(payloads.find((p) => p.kind === 'failed')).not.toHaveProperty('runId');
    expect(payloads.find((p) => p.kind === 'workflow')).not.toHaveProperty('scopePartId');
  });

  it('never tells a phone of a queued part of a project kept off, and words a part with a key shape without its title or reason (2026-12-17)', async () => {
    const workspace = new Workspace(memoryPersistence());
    const fakes = Object.fromEntries(SELECTABLE_AGENTS.map((a) => [a, new FakeAgents()])) as Record<Agent, FakeAgents>;
    const adapters = Object.fromEntries(SELECTABLE_AGENTS.map((a): [Agent, AgentAdapter] => [a, { ...fakes[a].adapter(), agent: a }]));
    const runtime = new SessionRuntime(workspace, adapters, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-push-'))));
    const shop = await createProject(workspace, { name: 'Shop' });
    const away = await createProject(workspace, { name: 'Private' });
    const shown = await runtime.start({ agent: 'claude', projectId: shop.id, prompt: 'go' });
    const kept = await runtime.start({ agent: 'claude', projectId: away.id, prompt: 'go' });
    await fakes.claude.settled();
    for (const s of [shown, kept]) await runtime.idle(s.id);
    const key = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
    const part = (id: string, title: string) => ({ id, title, role: 'build', brief: 'Do it.', project: 'x', at: 1 });
    await workspace.scopes.queue(shown.id, part('p1', 'Plain part'));
    await workspace.scopes.queue(shown.id, part('p2', 'Keyed part'));
    await workspace.scopes.queue(kept.id, part('k1', 'Secret part'));
    await workspace.scopes.problem(shown.id, 'p1', { reason: 'No room.', at: 2 });
    await workspace.scopes.problem(shown.id, 'p2', { reason: `Token ${key} expired.`, at: 3 });
    await workspace.scopes.problem(kept.id, 'k1', { reason: 'Private reason.', at: 4 });

    const now = await pushSource(workspace, runtime, null, null, null, (id) => id === away.id).now();
    expect(now.scopeProblems?.map((n) => [n.sessionId, n.partId, n.body])).toEqual([
      [shown.id, 'p1', 'The queued part "Plain part" cannot start: No room.'],
      [shown.id, 'p2', 'A queued part cannot start.'],
    ]);
    const text = JSON.stringify(now.scopeProblems);
    for (const never of [kept.id, 'Secret part', 'Private reason', key, 'Keyed part']) expect(text).not.toContain(never);
  });

  it('sends nothing on the first look, and drops what happens while the link is down, with no backlog after', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    phone(service, keys, 'p');
    let online = false;
    const stub = stubSource({ ...nothing, sessions: [session('a', 'running')] });
    const push = sender(service, keys, stub.source, () => online);
    await push.settle();
    stub.set({ sessions: [session('a', 'done')] });
    await push.settle();
    online = true;
    stub.set({ sessions: [session('a', 'done')] });
    await push.settle();
    expect(service.pushed).toEqual([]);
  });

  it('a phone whose choices were sealed under a key since replaced is told every kind until it seals them again', async () => {
    const service = new FakeHeldService();
    const keys = await openKeys(service);
    expect(phoneEvents(null, null, 'p', (g) => keys.keyFor(g))).toMatchObject({ done: true, 'needs-you': true, ticket: true });
    expect(phoneEvents('not sealed', 1, 'p', (g) => keys.keyFor(g)).done).toBe(true);
    const key = keys.ready()!;
    expect(phoneEvents(sealRecord(key.adk, 'push-prefs', 'p', key.generation, { v: 1, events: { done: false } }), key.generation, 'p', (g) => keys.keyFor(g)).done).toBe(false);
    // Sealed for another phone: not this one's.
    expect(phoneEvents(sealRecord(key.adk, 'push-prefs', 'q', key.generation, { v: 1, events: { done: false } }), key.generation, 'p', (g) => keys.keyFor(g)).done).toBe(true);
  });
});

describe('the card a banner may answer (D6)', () => {
  const card = (input: ChatMessage['input']): ChatMessage => ({ id: 'm', role: 'assistant', text: '', at: 0, input }) as unknown as ChatMessage;
  it('only a plain approval with one allow and one deny, still open', () => {
    const plain = approval('r').request;
    expect(plainCard('s', [card(plain)])).toEqual({ sessionId: 's', requestId: 'r', allow: 'yes', deny: 'no' });
    expect(plainCard('s', [card({ ...plain, resolved: 'yes' })])).toBeNull();
    expect(plainCard('s', [card({ ...plain, options: [...plain.options, { id: 'always', label: 'Always allow', role: 'allow' }] })])).toBeNull();
    expect(plainCard('s', [card({ ...plain, kind: 'question' })])).toBeNull();
  });
});
