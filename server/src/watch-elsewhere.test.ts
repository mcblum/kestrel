// Issue 126: a session started on another computer is open here from Enter, before that computer has made it. Nothing
// is asked of that computer about it until the start is answered (or its own head arrives); then what was held back is
// asked once, and only a refusal given after that is shown. Deterministic: the other computer's answers are promises
// the test lets go of; no timers.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AccountReplica } from './account-replica.ts';
import type { RemoteAnswer, RemoteRead } from './connect/link/remote-sessions.ts';
import { startThere } from './delegate-elsewhere/start.ts';
import type { ElsewherePort } from './delegate-elsewhere/port.ts';
import type { LivePatch, SessionView } from '@kestrel/agent-contract/core';
import { SELECTABLE_AGENTS } from '@kestrel/agent-contract/core';
import { memoryPersistence } from './persistence/memory.ts';
import { RemoteConversations } from './remote-conversation.ts';
import { remoteStartRoute } from './remote-starts/start-elsewhere.ts';
import type { ConnectOp } from '@kestrel/agent-contract/connect';
import { WatchElsewhere } from './watch-elsewhere.ts';
import { fakeFunnel } from './held/test-funnel.ts';

const MINI = { id: 'mini-1', name: 'Mac mini' };
const NO_SUCH_SESSION = 'That session is no longer in Kestrel.';

/** A promise and the hand that answers it. */
function held<T>(): { promise: Promise<T>; answer: (value: T) => void } {
  let answer!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (answer = resolve));
  return { promise, answer };
}

/** This computer's replica, the watch and the conversation reader, over a fake other computer that records every ask. */
function laptop() {
  const replica = new AccountReplica(memoryPersistence(), () => undefined);
  const asked: { op: string; sessionId?: unknown }[] = [];
  const published: { sessionId: string; patch: LivePatch }[] = [];
  const watchedThere = new Set<string>();
  let snapshotAnswer: RemoteAnswer = { ok: false, reached: true, reason: NO_SUCH_SESSION };
  // The funnel's session.snapshot, as http.ts hands it to the watch.
  const snapshot = async (sessionId: string): Promise<RemoteAnswer> => {
    asked.push({ op: 'session.snapshot', sessionId });
    return snapshotAnswer;
  };
  const remote = {
    showSnapshot: () => undefined,
    watch: (_machine: string, sessionId: string) => {
      asked.push({ op: 'session.watch', sessionId });
      watchedThere.add(sessionId);
    },
    unwatch: (sessionId: string) => void watchedThere.delete(sessionId),
    watching: (sessionId: string) => watchedThere.has(sessionId),
    readPullRequests: async () => undefined,
  };
  const read = async (_machine: string, sessionId: string): Promise<RemoteRead> => {
    asked.push({ op: 'session.read', sessionId });
    return { ok: true, page: { messages: [], before: null, total: 0 } };
  };
  const find = async (id: string) => {
    const head = await replica.head(id);
    return head ? { session: { id, state: head.state, runsOn: head.runsOn } as unknown as SessionView, machine: MINI } : null;
  };
  const conversations = new RemoteConversations({
    read,
    kept: async () => ({ messages: [], current: true, readAt: null }),
    publish: () => undefined,
    beingMade: (id) => replica.isProvisional(id),
  });
  const windowWatches = new Set<string>();
  const watch = new WatchElsewhere({
    remote,
    snapshot,
    pullRequests: async () => ({ ok: true, result: { pullRequests: {} } }),
    find,
    isWatched: (id) => windowWatches.has(id),
    publish: (sessionId, patch) => published.push({ sessionId, patch }),
    beingMade: (id) => replica.isProvisional(id),
    readConversation: (found) => conversations.follow(found.session, found.machine),
  });
  // As http.ts wires it: a start made there, or taken back, is told to the watch.
  const madeRuns: Promise<void>[] = [];
  replica.onMade((id, made) => void madeRuns.push(watch.made(id, made)));

  /** The window opens the session: it watches it, and reads its conversation. */
  async function open(id: string): Promise<void> {
    windowWatches.add(id);
    await watch.watch(id, true);
    const found = await find(id);
    if (found) await conversations.detail(found.session, found.machine, null);
    await conversations.settled();
    await watch.settled();
  }
  /** Everything the made notification started is answered. */
  async function settled(): Promise<void> {
    await Promise.all(madeRuns);
    await conversations.settled();
    await watch.settled();
  }
  const answer = (answer: RemoteAnswer) => (snapshotAnswer = answer);
  return { replica, asked, published, open, settled, watch, answer };
}

/** The other computer's `session.start`, held until the test answers it; every other op is recorded. */
function heldStart(asked: { op: string; sessionId?: unknown }[]) {
  const arrived = held<void>();
  const reply = held<RemoteAnswer>();
  const ask = async (_machine: string, op: ConnectOp, args: Record<string, unknown>): Promise<RemoteAnswer> => {
    asked.push({ op, sessionId: args.sessionId ?? args.startId });
    if (op !== 'session.start') return { ok: false, reached: true, reason: NO_SUCH_SESSION };
    arrived.answer();
    return reply.promise;
  };
  return { ask, arrived: arrived.promise, reply: reply.answer };
}

const unreachedOrProblem = (published: { patch: LivePatch }[]) => published.filter((p) => p.patch.unreached || p.patch.filesProblem);

describe.each(SELECTABLE_AGENTS)('a %s session opened while it is still being made on another computer', (agent) => {
  it('asks that computer nothing but the start until it is answered, then the snapshot, the watch and the read once', async () => {
    const l = laptop();
    const start = heldStart(l.asked);
    const startId = randomUUID();
    const sent = remoteStartRoute({ machine: MINI.id, agent, projectId: null, prompt: 'fix the build', permission: 'ask', startId }, MINI, {
      held: fakeFunnel(start.ask),
      drafts: null,
      projects: [],
      reposOf: async () => [],
      started: (m, head) => l.replica.started(m, head),
      withdraw: (id) => l.replica.withdraw(id),
      answered: (id) => l.replica.answered(id),
      now: () => 1000,
    });
    await start.arrived;
    expect(l.replica.isProvisional(startId)).toBe(true);

    await l.open(startId);
    expect(l.asked).toEqual([{ op: 'session.start', sessionId: startId }]);
    expect(unreachedOrProblem(l.published)).toEqual([]);

    start.reply({ ok: true, result: { sessionId: startId, agent } });
    expect(await sent).toEqual({ status: 201, body: { id: startId, runsOn: MINI.id } });
    await l.settled();
    expect(l.asked).toEqual([
      { op: 'session.start', sessionId: startId },
      { op: 'session.snapshot', sessionId: startId },
      { op: 'session.watch', sessionId: startId },
      { op: 'session.read', sessionId: startId },
    ]);
    // Asked after the start was accepted, a refusal is that computer's word, and is shown.
    expect(unreachedOrProblem(l.published)).toEqual([{ sessionId: startId, patch: { filesProblem: NO_SUCH_SESSION, unreached: NO_SUCH_SESSION } }]);

    // Watched again (the account changed): the snapshot is not asked a second time.
    await l.watch.rewatch();
    await l.settled();
    expect(l.asked.filter((a) => a.op === 'session.snapshot')).toHaveLength(1);
  });

  it('a start that is refused asks nothing more and shows nothing', async () => {
    const l = laptop();
    const start = heldStart(l.asked);
    const startId = randomUUID();
    const sent = remoteStartRoute({ machine: MINI.id, agent, projectId: null, prompt: 'fix the build', permission: 'ask', startId }, MINI, {
      held: fakeFunnel(start.ask),
      drafts: null,
      projects: [],
      reposOf: async () => [],
      started: (m, head) => l.replica.started(m, head),
      withdraw: (id) => l.replica.withdraw(id),
      answered: (id) => l.replica.answered(id),
      now: () => 1000,
    });
    await start.arrived;
    await l.open(startId);
    start.reply({ ok: false, reached: true, reason: 'Starting sessions on Mac mini from other devices is off in its Settings.' });
    expect((await sent).status).toBe(409);
    await l.settled();
    expect(l.asked).toEqual([{ op: 'session.start', sessionId: startId }]);
    expect(l.published).toEqual([]);
    expect(await l.replica.head(startId)).toBeNull();
  });

  it('a delegated child started there is held back the same way, and asked once it is made', async () => {
    const l = laptop();
    const start = heldStart(l.asked);
    const startId = randomUUID();
    const port: ElsewherePort = { here: () => ({ id: 'laptop-1', name: 'Laptop' }), computers: () => [MINI], ask: start.ask, keptOff: () => [], loads: () => new Map(), loadHere: () => null };
    const project = { id: 'p1', name: 'Shop' } as never;
    const started = startThere(
      { machine: MINI, project, projectThere: 'p-there', repos: [], startId, title: 'Fix the build', text: 'fix the build', agent, role: null, mode: 'auto', link: { parentId: 'parent-1', parentTitle: 'Caller', computer: 'Laptop', kind: 'delegate', depth: 0 }, from: null },
      { held: fakeFunnel(port.ask), started: (m, head) => l.replica.started(m, head), withdraw: (id) => l.replica.withdraw(id), answered: (id) => l.replica.answered(id), now: () => 1000 },
    );
    // Asked, or refused before it was asked (the test's own mistake): either way the test goes on.
    await Promise.race([start.arrived, started]);
    await l.open(startId);
    expect(l.asked).toEqual([{ op: 'session.start', sessionId: startId }]);
    expect(unreachedOrProblem(l.published)).toEqual([]);

    l.answer({ ok: true, result: {} });
    start.reply({ ok: true, result: { sessionId: startId } });
    expect(await started).toEqual({ ok: true, agent: null });
    await l.settled();
    expect(l.asked.map((a) => a.op)).toEqual(['session.start', 'session.snapshot', 'session.watch', 'session.read']);
    expect(l.published).toEqual([{ sessionId: startId, patch: { unreached: null } }]);
  });

  it('is asked once its own head arrives through the feed, before the start is answered', async () => {
    const l = laptop();
    const start = heldStart(l.asked);
    const startId = randomUUID();
    void remoteStartRoute({ machine: MINI.id, agent, projectId: null, prompt: 'fix the build', permission: 'ask', startId }, MINI, {
      held: fakeFunnel(start.ask),
      drafts: null,
      projects: [],
      reposOf: async () => [],
      started: (m, head) => l.replica.started(m, head),
      withdraw: (id) => l.replica.withdraw(id),
      answered: (id) => l.replica.answered(id),
      now: () => 1000,
    });
    await start.arrived;
    await l.open(startId);
    const theirs = { ...(await l.replica.head(startId))!, title: 'Their title', messages: 1, chunks: 1 };
    await l.replica.apply({ heads: [{ machine: MINI, head: theirs }], gone: [], members: [MINI.id], whole: false, mark: null });
    await l.settled();
    expect(l.asked.map((a) => a.op)).toEqual(['session.start', 'session.snapshot', 'session.watch', 'session.read']);
    start.reply({ ok: true, result: { sessionId: startId } });
  });
});

describe('waiting for a start to be made', () => {
  it('resolves true when answered, false when taken back, and at once for any other session', async () => {
    const replica = new AccountReplica(memoryPersistence(), () => undefined);
    const head = { runsOn: MINI.id, title: 't', agent: 'claude' as const, state: 'running' as const, note: '', project: null, repos: [], filing: 'unscoped' as const, branch: null, request: null, createdAt: 1, updatedAt: 1, lastActivityAt: 1, messages: 0, chunks: 0 };
    await replica.started(MINI, { ...head, id: 'a' });
    await replica.started(MINI, { ...head, id: 'b' });
    const a = replica.made('a');
    const b = replica.made('b');
    replica.answered('a');
    await replica.withdraw('b');
    expect(await a).toBe(true);
    expect(await b).toBe(false);
    expect(await replica.made('other')).toBe(true);
  });

  const HEAD = { runsOn: MINI.id, title: 't', agent: 'claude' as const, state: 'running' as const, note: '', project: null, repos: [], filing: 'unscoped' as const, branch: null, request: null, createdAt: 1, updatedAt: 1, lastActivityAt: 1, messages: 0, chunks: 0 };
  /** Whether a promise has settled by now, without waiting on it. */
  const settledNow = async (p: Promise<unknown>): Promise<boolean> => Promise.race([p.then(() => true), Promise.resolve(false)]);

  it('is taken back, and whoever waited is released, when signing out deletes its head', async () => {
    const replica = new AccountReplica(memoryPersistence(), () => undefined);
    await replica.started(MINI, { ...HEAD, id: 'a' });
    const told: [string, boolean][] = [];
    replica.onMade((id, made) => told.push([id, made]));
    const a = replica.made('a');
    await replica.clear();
    expect(await a).toBe(false);
    expect(replica.isProvisional('a')).toBe(false);
    expect(told).toEqual([['a', false]]);
  });

  it('is taken back when its computer leaves the account while the start is not answered', async () => {
    const replica = new AccountReplica(memoryPersistence(), () => undefined);
    await replica.started(MINI, { ...HEAD, id: 'a' });
    const a = replica.made('a');
    await replica.apply({ heads: [], gone: [], members: ['another-1'], whole: false, mark: null });
    expect(await a).toBe(false);
    expect(replica.isProvisional('a')).toBe(false);
    expect(await replica.head('a')).toBeNull();
  });

  it('is not made by a head another computer sends under its id', async () => {
    const replica = new AccountReplica(memoryPersistence(), () => undefined);
    const other = { id: 'another-1', name: 'Studio' };
    await replica.started(MINI, { ...HEAD, id: 'a' });
    const told: [string, boolean][] = [];
    replica.onMade((id, made) => told.push([id, made]));
    const a = replica.made('a');
    await replica.apply({ heads: [{ machine: other, head: { ...HEAD, id: 'a', runsOn: other.id } }], gone: [], members: [MINI.id, other.id], whole: false, mark: null });
    expect(replica.isProvisional('a')).toBe(true);
    expect(await settledNow(a)).toBe(false);
    expect(told).toEqual([]);
    replica.answered('a');
    expect(await a).toBe(true);
  });
});

describe('a window that closes while the start is being confirmed', () => {
  it('asks nothing and is not kept as watched', async () => {
    const asked: string[] = [];
    const watched = new Set<string>(['a']);
    const lookup = held<{ session: SessionView; machine: typeof MINI } | null>();
    let looked = 0;
    let reads = 0;
    const watch = new WatchElsewhere({
      pullRequests: async (): Promise<RemoteAnswer> => ({ ok: true, result: { pullRequests: {} } }),
      snapshot: async (): Promise<RemoteAnswer> => {
        asked.push('session.snapshot');
        return { ok: true, result: {} };
      },
      remote: {
        showSnapshot: () => undefined,
        watch: () => void asked.push('session.watch'),
        unwatch: () => undefined,
        watching: () => false,
        readPullRequests: async () => void asked.push('pullRequests.read'),
      },
      find: () => {
        looked += 1;
        return lookup.promise;
      },
      isWatched: (id) => watched.has(id),
      publish: () => undefined,
      beingMade: () => false,
      readConversation: async () => void (reads += 1),
    });
    const run = watch.made('a', true);
    expect(looked).toBe(1);
    // The last window closes while the session is looked up.
    watched.delete('a');
    await watch.watch('a', false);
    lookup.answer({ session: { id: 'a', state: 'running', runsOn: MINI.id } as unknown as SessionView, machine: MINI });
    await run;
    await watch.settled();
    expect(asked).toEqual([]);
    expect(reads).toBe(0);
    expect(watch.any).toBe(false);
  });
});
