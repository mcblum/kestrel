import { describe, expect, test, vi } from 'vitest';
import type { Agent, ChatMessage, Link, SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { memoryPersistence } from '../persistence/memory.ts';
import { CODEX_LEFT_OUT, scriptedSideAsk, SideAskFailed, type SideAsk, type SideAskAnswer, type SideAskRequest } from '@kestrel/agent-host/agents/side-ask';
import { codexSideAsk } from '@kestrel/provider-codex/adapter/side-ask';
import type { ModelPreset } from '@kestrel/agent-contract';
import type { PlanUsageView } from '@kestrel/agent-contract';
import type { BearingsView } from '@kestrel/bearings';
import { BearingsService } from './service.ts';
import { storedBearingsSettings } from './settings-store.ts';
import { BearingsBook } from './book.ts';
import { bearingsRoute } from './routes.ts';
import { noteTurnEnd, onTurnEnd } from './turn-ends.ts';
import { Background } from '../background/registry.ts';
import { quiesce } from '../test-agent.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const T0 = Date.UTC(2026, 10, 30, 9);
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const nextUtcDay = (ms: number) => (Math.floor(ms / DAY) + 1) * DAY;
// An invented token of GitHub's shape, built here so no file holds one whole.
const TOKEN = `ghp_${'A1b2C3d4'.repeat(4)}`;

const sessionOf = (id: string, activity: number, extra: Partial<SessionView> = {}): SessionView =>
  ({ id, title: `Session ${id}`, agent: 'claude', state: 'done', note: '', startedIn: null, startedFolderId: null, landedIn: null, worktreePath: null, branch: null, worktreeDiscarded: false, groupId: null, createdAt: activity, updatedAt: activity, lastActivityAt: activity, tags: [], ...extra }) as SessionView;

/** One turn: the user's message and the agent's answer, keyed under the session. */
const turn = (sid: string, n: number, at: number, text = `Answer ${n} of ${sid}: we chose the plain route.`): ChatMessage[] => [
  { id: `${sid}-u${n}`, author: 'you', time: '', text: `Question ${n} for ${sid}?`, sentAt: at, turnEndedAt: at + MINUTE },
  { id: `${sid}-a${n}`, author: 'agent', time: '', text },
];

const TOKENS = { input: 100, cacheRead: 10, cacheWrite: 5, output: 20 };

/** Calls of one store method held until the test lets them go: each answers what the store held when it was called. */
function holder() {
  const held: (() => void)[] = [];
  let armed = 0;
  return {
    /** Hold the next `n` calls. */
    arm(n = Number.MAX_SAFE_INTEGER) {
      armed = n;
    },
    get count() {
      return held.length;
    },
    async pass<T>(value: T): Promise<T> {
      if (armed <= 0) return value;
      armed -= 1;
      await new Promise<void>((resolve) => held.push(resolve));
      return value;
    },
    release() {
      armed = 0;
      for (const go of held.splice(0)) go();
    },
  };
}

function harness() {
  const store = memoryPersistence();
  const holdMoments = holder();
  let objectiveReads = 0;
  const holdSpend = holder();
  // The store as Bearings sees it: its moments and tally lists can be held, so a view build is still in flight when a pass ends.
  const db = new Proxy(store, {
    get(target, key) {
      if (key === 'listMoments') return async (limit: number) => {
        if (limit === 40) objectiveReads += 1;
        const rows = await target.listMoments(limit);
        return limit === Number.MAX_SAFE_INTEGER ? holdMoments.pass(rows) : rows;
      };
      if (key === 'listSpend') return async (from: string) => holdSpend.pass(await target.listSpend(from));
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const clock = { now: T0 };
  const book = new BearingsBook(db, () => clock.now);
  const sessions: SessionView[] = [];
  const archived: SessionView[] = [];
  const links: Link[] = [];
  const messages = new Map<string, ChatMessage[]>();
  const wakes: { when: number; run: () => void; cancelled: boolean; fired: boolean }[] = [];
  const source = { available: ['claude'] as Agent[], presets: [] as ModelPreset[], planUsage: {} as PlanUsageView, keptOff: [] as string[], failMessages: null as string | null, recent: null as Agent[] | null };
  const byId = () => new Map([...messages.values()].flat().map((m) => [m.id!, m]));

  /** Answers with one decision on the span's last agent message, quoting its first words. */
  const answerFor = (request: SideAskRequest, tokens: SideAskAnswer['tokens'] = TOKENS): SideAskAnswer => {
    const keys = [...request.input.matchAll(/\[key=([^\]]+)\] agent:/g)].map((m) => m[1]!);
    const key = keys.at(-1)!;
    const quote = byId().get(key)!.text.slice(0, 12);
    return { text: JSON.stringify({ moments: [{ kind: 'decision', text: `Decided in ${key}.`, objective: `Decide ${key}`, completed: false, quote, ref: { at: key } }] }), tokens };
  };
  const claude = scriptedSideAsk('claude', [(r) => answerFor(r)]);
  const sideAsks: Partial<Record<Agent, SideAsk>> = { claude, codex: codexSideAsk() };
  const runtime = {};

  const state = async (): Promise<WorkspaceState> => ({ projects: [], groups: [], sessions: [...sessions], links: [...links], workstreams: [], archivedWorkstreams: [], trees: {}, archived: { sessions: [...archived], projects: [], groups: [] }, pins: [] }) as unknown as WorkspaceState;
  const make = () =>
    new BearingsService({
      db,
      settings: storedBearingsSettings(book),
      book,
      source: {
        state,
        messages: async (id) => {
          if (source.failMessages !== null) throw new Error(source.failMessages);
          return messages.get(id) ?? null;
        },
        onChange: () => () => undefined,
        available: async () => source.available,
        recentlyAvailable: async () => source.recent ?? source.available,
        presets: async () => source.presets,
        planUsage: () => source.planUsage,
        keptOff: () => source.keptOff,
        projectName: async (p) => `account|${p.id}`,
      },
      sideAsks,
      now: () => clock.now,
      scheduler: {
        at(when, run) {
          const wake = { when, run, cancelled: false, fired: false };
          wakes.push(wake);
          return () => void (wake.cancelled = true);
        },
      },
      dayOf: utcDay,
      nextDay: nextUtcDay,
      turnEnds: (listener) => onTurnEnd(runtime, listener),
      registry: background,
    });
  const background = new Background();
  const service = make();

  return {
    db,
    book,
    background,
    holdMoments,
    objectiveReads: () => objectiveReads,
    holdSpend,
    clock,
    sessions,
    archived,
    links,
    messages,
    wakes,
    source,
    claude,
    sideAsks,
    runtime,
    service,
    make,
    answerFor,
    async add(session: SessionView, conversation: ChatMessage[], where: 'live' | 'archived' = 'live') {
      await db.insertSession(session);
      (where === 'live' ? sessions : archived).push(session);
      messages.set(session.id, conversation);
    },
    /** A turn of a session ended at `at`: its new messages, its activity, and the runtime's word. */
    ended(id: string, more: ChatMessage[], at: number) {
      clock.now = Math.max(clock.now, at);
      const i = sessions.findIndex((s) => s.id === id);
      sessions[i] = { ...sessions[i]!, lastActivityAt: at, updatedAt: at, state: 'done' };
      messages.set(id, [...(messages.get(id) ?? []), ...more]);
      noteTurnEnd(runtime, id);
    },
    pending: () => wakes.filter((w) => !w.cancelled && !w.fired),
    /** Fires every wake that is due by its time, moving the clock there. */
    async fire(svc: BearingsService = service) {
      for (const wake of wakes.filter((w) => !w.cancelled && !w.fired).sort((a, b) => a.when - b.when)) {
        clock.now = Math.max(clock.now, wake.when);
        wake.fired = true;
        wake.run();
      }
      await svc.settled();
    },
    async view(svc: BearingsService = service): Promise<BearingsView> {
      return svc.view();
    },
  };
}

/** Lets the async turn-end note reach the service. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('Bearings: when a session is read', () => {
  test('a pass asks which agents can run afresh, whatever the view was last shown', async () => {
    const h = harness();
    await h.add(sessionOf('s1', T0), turn('s1', 1, T0 - MINUTE));
    await h.service.setOn(true);
    await h.service.settled();
    const before = h.claude.requests.length;
    // The view was worked out while Claude was signed out; it was signed in since, and nothing has asked.
    h.source.recent = [];
    h.ended('s1', turn('s1', 2, T0 + MINUTE), T0 + 2 * MINUTE);
    h.clock.now = T0 + 60 * MINUTE;
    expect((await h.view()).status.reader.agent).toBeNull();
    await h.service.refresh();
    await h.service.settled();
    expect(h.claude.requests.length).toBeGreaterThan(before);
    await h.service.regenerate();
    await h.service.settled();
  });

  test('off, nothing is read and a turn end wakes nothing', async () => {
    const h = harness();
    await h.add(sessionOf('s1', T0), turn('s1', 1, T0 - MINUTE));
    h.ended('s1', [], T0);
    await tick();
    expect(h.pending()).toEqual([]);
    await h.service.pass();
    expect(h.claude.requests).toEqual([]);
    expect((await h.view()).status.on).toBe(false);
  });

  test('the daily recap finds personal contributions in unfinished sessions across midnight', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.service.settled();
    const end = T0 + DAY;
    await h.add(sessionOf('ongoing', end, { createdAt: T0, state: 'running' }), [
      ...turn('ongoing', 1, T0), ...turn('ongoing', 2, end),
    ]);
    await h.add(sessionOf('automatic', T0), turn('automatic', 1, T0).map(m => ({ ...m, composed: true })));
    await h.add(sessionOf('sidebar', T0, { aside: { sessionId: 'ongoing', at: 'opening', key: 'aside', summary: 'Side question' } }), turn('sidebar', 1, T0));
    expect(await h.service.dailySessions(T0, end)).toEqual([
      { title: 'Session ongoing', sessions: [{ id: 'ongoing', title: 'Session ongoing', turns: ['ongoing-u1'] }] },
    ]);
    expect(await h.service.dailySessions(T0 + MINUTE, end)).toEqual([]);
    expect(h.claude.requests).toEqual([]);
  });

  test('startup waits for a late turn to become quiet and reads its outcome before spending on a recap', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.service.settled();
    const end = +new Date(2026, 11, 1);
    h.clock.now = end;
    await h.add(sessionOf('late', end - MINUTE, { createdAt: end - 2 * MINUTE }), turn('late', 1, end - 2 * MINUTE));
    h.service.startRecaps();
    await h.service.settled();
    expect(h.claude.requests).toHaveLength(0);
    const wake = h.pending().find(w => w.when === end + 4 * MINUTE)!;
    h.clock.now = wake.when;
    wake.run();
    await h.service.settled();
    expect(h.claude.requests).toHaveLength(1);
    expect((await h.view()).moments).toHaveLength(1);
    expect((await h.view()).spend.today.byKind.summary.asks).toBe(0);
    h.service.close();
  });

  async function recapHarness(answers: (SideAskAnswer | SideAskFailed)[]) {
    const h = harness();
    await h.service.setOn(true);
    await h.service.settled();
    const end = +new Date(2026, 11, 1);
    const start = +new Date(2026, 10, 30);
    h.clock.now = end + MINUTE;
    await h.add(sessionOf('deploy', T0), turn('deploy', 1, T0, 'Smoke test passed.'));
    await h.db.putMoments('deploy', { mark: 'deploy-a1', through: T0, moments: [] });
    const reader = scriptedSideAsk('claude', answers);
    h.sideAsks.claude = reader;
    await h.service.refresh();
    await h.service.settled();
    return { ...h, reader, start, end };
  }

  const validRecap = { tokens: TOKENS, text: JSON.stringify({ features: [
    { title: 'Deployment', sources: [0], summary: 'You ran the smoke test.', next: 'Watch a deployment.' },
  ] }) };

  test.each(['private malformed reply', JSON.stringify({ features: [] })])(
    'records an invalid recap without exposing it and retries once without a refresh (%s)', async text => {
      const h = await recapHarness([{ text, tokens: TOKENS }, validRecap]);
      const view = await h.view();
      expect(view.status.lastFailure).toMatchObject({ agent: 'claude', title: 'Yesterday recap', sessionId: null,
        reason: 'The daily recap response was invalid.' });
      expect(view.status.lastRead).toBeNull();
      expect(view.status.lastChecked).toBeNull();
      expect(view.spend.today.byKind.summary).toMatchObject({ asks: 1, failed: 1, input: 100 });
      expect(h.reader.requests).toHaveLength(1);
      expect(h.pending()).toHaveLength(1);
      await h.fire();
      expect(h.reader.requests).toHaveLength(2);
      expect(await h.service.dailySessions(h.start, h.end)).toMatchObject([{ summary: 'You ran the smoke test.', next: 'Watch a deployment.' }]);
      expect((await h.view()).spend.today.byKind.summary).toMatchObject({ asks: 2, failed: 1 });
      expect(h.pending()).toHaveLength(0);
      h.service.close();
    });

  test('a repeated recap failure stops after one retry and a later refresh can recover', async () => {
    const failed = new SideAskFailed('Reader unavailable.', TOKENS);
    const h = await recapHarness([failed, failed, validRecap]);
    await h.fire();
    expect(h.reader.requests).toHaveLength(2);
    expect((await h.view()).status.lastFailure?.reason).toBe('Reader unavailable.');
    expect(h.pending()).toHaveLength(0);
    await h.service.refresh();
    await h.service.settled();
    expect(h.reader.requests).toHaveLength(3);
    expect((await h.view()).spend.today.byKind.summary).toMatchObject({ asks: 3, failed: 2 });
    h.service.close();
  });

  test('a failed daily regeneration keeps the old copy visible until its retry replaces it', async () => {
    const updated = { ...validRecap, text: validRecap.text.replace('You ran the smoke test.', 'The smoke test passed.') };
    const h = await recapHarness([validRecap, { text: '{}', tokens: TOKENS }, updated]);
    await h.service.regenerate({ start: h.start, end: h.end });
    await h.service.settled();
    expect(await h.service.dailySessions(h.start, h.end)).toMatchObject([{ summary: 'You ran the smoke test.' }]);
    await h.fire();
    expect(await h.service.dailySessions(h.start, h.end)).toMatchObject([{ summary: 'The smoke test passed.' }]);
    expect(h.reader.requests).toHaveLength(3);
    h.service.close();
  });

  test('a refused recap records the reason without spending or scheduling another ask', async () => {
    const h = await recapHarness([new SideAskFailed('Unsupported reader.', null, true)]);
    const view = await h.view();
    expect(view.status.lastFailure?.reason).toBe('Unsupported reader.');
    expect(view.spend.today.byKind.summary.asks).toBe(0);
    expect(h.pending()).toHaveLength(0);
    h.service.close();
  });

  test.each(['attention', 'running'] as const)('an unmarked %s session cannot hold yesterday’s recap or schedule a quiet wake', async state => {
    const h = harness();
    await h.service.setOn(true);
    await h.service.settled();
    const end = +new Date(2026, 11, 1);
    h.clock.now = end;
    const at = state === 'attention' ? T0 : end - 2 * MINUTE;
    await h.add(sessionOf('deploy', at, { state }), turn('deploy', 1, at, 'Smoke test passed.'));
    const reader = scriptedSideAsk('claude', [validRecap]);
    h.sideAsks.claude = reader;
    await h.service.refresh();
    await h.service.settled();
    expect(await h.service.dailySessions(+new Date(2026, 10, 30), end)).toMatchObject([
      { summary: 'You ran the smoke test.', sessions: [{ id: 'deploy' }] },
    ]);
    expect(reader.requests).toHaveLength(1);
    expect(h.pending()).toHaveLength(0);
    h.service.close();
  });

  test('one background summary combines sessions, survives restart and is discarded when a source leaves scope', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.service.settled();
    const end = +new Date(2026, 11, 1);
    const start = +new Date(2026, 10, 30);
    h.clock.now = end + MINUTE;
    await h.add(sessionOf('setup', T0, { state: 'running' }), turn('setup', 1, T0, 'Added reporting. ' + TOKEN));
    await h.add(sessionOf('deploy', T0 + MINUTE, { state: 'running' }), [
      ...turn('deploy', 1, T0 + MINUTE, 'Smoke test passed.'),
      ...turn('deploy', 2, end, 'Outside the period.'),
    ]);
    const summary = 'You added reporting and the smoke test passed.';
    const reader = scriptedSideAsk('claude', [{ tokens: TOKENS, text: JSON.stringify({ features: [
      { title: 'Deployment versioning service', summary, next: 'Watch a deployment.', sources: [0, 1] },
    ] }) }]);
    h.sideAsks.claude = reader;
    h.service.startRecaps();
    await h.service.settled();
    expect(reader.requests[0]?.input).toContain('Added reporting.');
    expect(reader.requests[0]?.input).toContain('Smoke test passed.');
    expect(reader.requests[0]?.input).not.toContain(TOKEN);
    expect(reader.requests[0]?.input).not.toContain('Outside the period.');
    expect((await h.view()).spend.today.byKind.summary.asks).toBe(1);
    const recap = await h.service.dailySessions(start, end);
    expect(recap).toMatchObject([{ title: 'Deployment versioning service', summary, next: 'Watch a deployment.',
      sessions: [{ id: 'deploy', turns: ['deploy-u1'] }, { id: 'setup', turns: ['setup-u1'] }] }]);
    h.service.close();
    const again = h.make();
    again.startRecaps();
    await again.settled();
    expect(await again.dailySessions(start, end)).toEqual(recap);
    expect(reader.requests).toHaveLength(1);
    // Leave the recap due, just as a startup with no available reader does.
    h.source.available = [];
    again.startRecaps();
    await again.settled();
    h.source.available = ['claude'];
    await again.regenerate();
    await again.settled();
    expect(reader.requests).toHaveLength(1);
    await again.regenerate({ start, end });
    await again.settled();
    expect(reader.requests).toHaveLength(2);
    h.sessions.shift();
    expect(await again.dailySessions(start, end)).toMatchObject([{ title: 'Session deploy' }]);
    again.close();
  });

  test('switched on, the scope starts now: a session from before is not read; one whose turn ends is read once quiet', async () => {
    const h = harness();
    await h.add(sessionOf('old', T0 - DAY), turn('old', 1, T0 - DAY - MINUTE));
    await h.add(sessionOf('s1', T0 - DAY), turn('s1', 1, T0 - DAY - MINUTE));
    await h.service.setOn(true);
    await h.service.settled();
    expect(h.claude.requests).toEqual([]);

    h.clock.now = T0 + MINUTE;
    h.ended('s1', turn('s1', 2, T0 + 30_000), T0 + MINUTE);
    await tick();
    // One wake, at the end of the quiet minutes: no timer that looks for work.
    expect(h.pending().map((w) => w.when)).toEqual([T0 + MINUTE + 5 * MINUTE]);
    await h.fire();
    expect(h.claude.requests).toHaveLength(1);
    expect(h.claude.requests[0]!.input).toContain('[key=s1-a2]');
    expect(h.claude.requests[0]!.input).not.toContain('s1-a1');
    expect(h.claude.requests[0]!.model).toBe('haiku');

    const stored = await h.db.getMoments('s1');
    expect(stored?.mark).toBe('s1-a2');
    expect(stored?.through).toBe(T0 + MINUTE);
    expect(stored?.moments.map((m) => [m.id, m.kind, m.ref.from, m.ref.at])).toEqual([['s1:s1-a2:0', 'decision', 's1-u2', 's1-a2']]);

    const view = await h.view();
    expect(view.moments.map((m) => [m.sessionId, m.title, m.text])).toEqual([['s1', 'Session s1', 'Decided in s1-a2.']]);
    expect(view.status.lastRead).toMatchObject({ sessions: 1, moments: 1, asks: 1 });
    expect(view.status.waiting).toBe(0);
  });

  test('a second turn is read from the mark on, and ids stay stable', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.add(sessionOf('s1', T0), []);
    h.ended('s1', turn('s1', 1, T0 + 1_000), T0 + 2_000);
    await tick();
    await h.fire();
    h.clock.now += MINUTE;
    h.ended('s1', turn('s1', 2, h.clock.now), h.clock.now + 1_000);
    await tick();
    await h.fire();
    expect(h.claude.requests).toHaveLength(2);
    expect(h.claude.requests[1]!.input).not.toContain('[key=s1-a1]');
    expect(h.claude.requests[1]!.input).toContain('s1-a2');
    expect((await h.db.getMoments('s1'))?.moments.map((m) => m.id)).toEqual(['s1:s1-a1:0', 's1:s1-a2:0']);
  });

  test('what is owed is derived: after a restart a session whose turn end was never heard is read by Refresh', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.add(sessionOf('s1', T0 + MINUTE), turn('s1', 1, T0 + 1_000));
    h.service.close();
    h.clock.now = T0 + 30 * MINUTE;
    const again = h.make();
    expect((await h.view(again)).status.waiting).toBe(1);
    await again.refresh();
    await again.settled();
    expect(h.claude.requests).toHaveLength(1);
    expect((await h.view(again)).status.waiting).toBe(0);
  });

  test('never while a session is working, and never before its quiet minutes are over', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.add(sessionOf('busy', T0 + 1_000, { state: 'running' }), turn('busy', 1, T0 + 500));
    await h.add(sessionOf('fresh', T0 + 9 * MINUTE), turn('fresh', 1, T0 + 8 * MINUTE));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    expect(h.claude.requests).toEqual([]);
    expect((await h.view()).status.waiting).toBe(2);
  });

  test('one ask at a time, however many passes are asked for', async () => {
    const h = harness();
    let active = 0;
    let most = 0;
    h.sideAsks.claude = {
      agent: 'claude',
      async ask(request) {
        active += 1;
        most = Math.max(most, active);
        await tick();
        active -= 1;
        return h.answerFor(request);
      },
    };
    await h.service.setOn(true);
    for (const id of ['a', 'b', 'c']) await h.add(sessionOf(id, T0 + 1_000), turn(id, 1, T0 + 500));
    h.clock.now = T0 + 10 * MINUTE;
    await Promise.all([h.service.refresh(), h.service.refresh(), h.service.pass(), h.service.pass()]);
    await h.service.settled();
    expect(most).toBe(1);
    expect((await h.db.listMomentMarks()).map((m) => m.sessionId).sort()).toEqual(['a', 'b', 'c']);
  });

  test('a long session is cut into spans, at most four asks a pass, and the rest is read by the next', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.service.setSettings({ limits: { charsAnAsk: 10_000 } });
    const long = (n: number) => turn('long', n, T0 + n * 1_000, `Answer ${n}: ${'x'.repeat(8_000)}`);
    await h.add(sessionOf('long', T0 + 20_000), [1, 2, 3, 4, 5, 6].flatMap(long));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    expect(h.claude.requests.length).toBe(4);
    const after = await h.db.getMoments('long');
    expect(after?.through).toBe(0);
    expect((await h.view()).status.waiting).toBe(1);
    await h.service.refresh();
    await h.service.settled();
    expect(h.claude.requests.length).toBeGreaterThan(4);
    expect((await h.db.getMoments('long'))?.through).toBe(T0 + 20_000);
  });

  test('a key in a message is blanked before it is given', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.add(sessionOf('k', T0 + 1_000), [{ id: 'k-u1', author: 'you', time: '', text: `Use ${TOKEN} for the deploy.`, sentAt: T0 + 500 }, { id: 'k-a1', author: 'agent', time: '', text: 'Deployed with it.' }]);
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    expect(h.claude.requests[0]!.input).not.toContain(TOKEN);
  });
});

describe('Bearings: what is never read', () => {
  test('reviews, a delegate child whose parent is read, kept-off projects and (unless included) imported sessions', async () => {
    const h = harness();
    await h.service.setOn(true);
    const at = T0 + 1_000;
    await h.add(sessionOf('review', at, { review: { key: 'k' } as never }), turn('review', 1, at - 1));
    await h.add(sessionOf('parent', at), turn('parent', 1, at - 1));
    await h.add(sessionOf('child', at), turn('child', 1, at - 1));
    h.links.push({ parentId: 'parent', childId: 'child', kind: 'delegate' } as Link);
    await h.add(sessionOf('off', at, { startedIn: 'secret-project' }), turn('off', 1, at - 1));
    h.source.keptOff = ['secret-project'];
    await h.add(sessionOf('imported', at, { importedFrom: { origin: 'Claude Code', id: 'x', at: 1, importId: 'i' } as never }), turn('imported', 1, at - 1));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    const given = h.claude.requests.map((r) => r.input).join('\n');
    expect(given).toContain('parent-a1');
    for (const never of ['review-', 'child-', 'off-', 'imported-']) expect(given).not.toContain(never);
    expect((await h.view()).status.keptOffNote).toBe('Projects kept off Kestrel Connect are not considered.');
  });

  test('ten review cards across repositories share a bearing and cite their own exchanges without a model ask', async () => {
    const h = harness();
    const at = T0 - DAY;
    for (let number = 1; number <= 10; number++) {
      const id = 'review' + number;
      const messages = turn(id, 1, at);
      messages[1]!.review = { sha: 'abc', verdict: 'approve', findings: [], summary: 'Retries now reuse the original invoice.', posted: { at, verdict: 'approve' } };
      await h.add(sessionOf(id, at, { startedIn: 'repo' + number, review: { key: 'example.org/team/repo' + number + '/12', number: 12, host: 'github' } as never }), messages);
    }
    await h.service.setOn(true, { choice: '7', includeImported: false });
    await h.service.settled();
    const { moments } = await h.view();
    expect(moments).toHaveLength(10);
    expect(new Set(moments.map((moment) => moment.bearingId)).size).toBe(1);
    for (const m of moments) expect(m).toMatchObject({ objective: 'Code reviews', completed: true, ref: { at: m.sessionId + '-a1' } });
    expect(new Set(moments.map(m => m.text)).size).toBe(10);
    expect(moments.map(m => m.text)).toContain('Approved team/repo1#12. Retries now reuse the original invoice.');
    expect(h.claude.requests).toHaveLength(0);
  });

  test.each(['wake', 'restart'])('a posted card replaces its prepared moment at the same source exchange after a %s', async (trigger) => {
    const h = harness();
    const at = T0 - DAY;
    const messages = turn('review', 1, at);
    const card = { sha: 'abc', verdict: 'approve' as const, findings: [], summary: 'Ready' };
    messages[1]!.text = '';
    messages[1]!.review = card;
    await h.add(sessionOf('review', at, { review: { key: 'example.org/team/app/12', number: 12, host: 'gitlab' } as never }), messages);
    await h.service.setOn(true, { choice: '7', includeImported: false });
    await h.service.settled();
    const prepared = (await h.view()).moments[0]!;
    expect(prepared).toMatchObject({ brief: { role: 'detail' }, completed: false, text: 'Review ready for team/app!12.', quote: 'Ready' });
    const saved = (await h.db.getMoments('review'))!;
    expect(saved.moments[0]!.brief?.role).toBe('detail');
    await h.db.putMoments('review', { ...saved, moments: saved.moments.map(m => ({ ...m, brief: { ...m.brief!, role: 'open' } })) });
    const reopened = h.make();
    expect((await h.view(reopened)).moments[0]).toEqual(prepared);
    reopened.close();
    messages[1]!.review = { ...card, posted: { at: T0, verdict: 'approve' } };
    await h.db.noteReviewPost('review', T0);
    let service = h.service;
    if (trigger === 'restart') {
      service.close();
      service = h.make();
      await service.resumeHistory();
    } else {
      noteTurnEnd(h.runtime, 'review');
      await tick();
      await h.fire();
    }
    expect(h.sessions[0]!.lastActivityAt).toBe(at);
    expect((await h.view(service)).moments).toEqual([{ ...prepared, brief: { topic: 'team/app!12', headline: 'Approved team/app!12', role: 'resolved' }, ref: prepared.ref, at: T0, completed: true, kind: 'change', text: 'Approved team/app!12.' }]);
    expect(h.claude.requests).toHaveLength(0);
    service.close();
  });

  test('an archived session is read once', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.add(sessionOf('arch', T0 + 1_000), turn('arch', 1, T0 + 500), 'archived');
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    await h.service.refresh();
    await h.service.settled();
    expect(h.claude.requests).toHaveLength(1);
    expect((await h.view()).moments[0]?.archived).toBe(true);
  });
});

describe('Bearings: limits, the plan and failures', () => {
  test("the day's limit pauses with the reason and wakes once, tomorrow", async () => {
    const h = harness();
    await h.db.putSpend({ day: utcDay(T0 + 10 * MINUTE), kind: 'read', agent: 'claude', model: 'haiku', asks: 10, failed: 0, unreported: 0, passedOver: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, moments: 0 });
    await h.service.setOn(true);
    await h.service.setSettings({ limits: { asksADay: 10 } });
    await h.add(sessionOf('s1', T0 + 1_000), turn('s1', 1, T0 + 500));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    expect(h.claude.requests).toEqual([]);
    const { status } = await h.view();
    expect(status.paused).toEqual({ kind: 'day-limit', used: 10, limit: 10, text: 'Paused until tomorrow: 10 of 10 asks used.' });
    expect(h.pending().map((w) => w.when)).toEqual([nextUtcDay(h.clock.now)]);
    await h.fire();
    expect(h.claude.requests).toHaveLength(1);
  });

  test("the plan's hold-back pauses before the window is used up, and wakes when it resets", async () => {
    const h = harness();
    const resetsAt = T0 + 3 * 60 * MINUTE;
    h.source.planUsage = { claude: { windows: [{ id: 'five_hour', label: '5-hour', usedPercent: 85, resetsAt, order: 0 }], at: T0 } };
    await h.service.setOn(true);
    await h.add(sessionOf('s1', T0 + 1_000), turn('s1', 1, T0 + 500));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    expect(h.claude.requests).toEqual([]);
    const { status } = await h.view();
    expect(status.paused).toMatchObject({ kind: 'plan', agent: 'claude', percent: 85, holdBack: 80 });
    expect(h.pending().map((w) => w.when)).toEqual([resetsAt]);
  });

  test.each([
    ['seven_day_fable', false],
    ['seven_day_opus', true],
    ['seven_day', true],
  ])('applies the %s quota to Opus 5.5 only when relevant', async (id, held) => {
    const h = harness();
    h.source.presets = [{ id: 'opus', name: 'Opus 5.5', agent: 'claude', model: 'claude-opus-5-5', effort: '', fast: false }];
    h.source.planUsage = { claude: { windows: [{ id, label: id, usedPercent: 85, resetsAt: T0 + 60 * MINUTE, order: 0 }], at: T0 } };
    await h.service.setSettings({ reading: 'opus' });
    await h.service.setOn(true);
    await h.add(sessionOf('s1', T0 + 1_000), turn('s1', 1, T0 + 500));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    expect(h.claude.requests).toHaveLength(held ? 0 : 1);
    expect((await h.view()).status.paused?.kind).toBe(held ? 'plan' : undefined);
  });

  test('a custom summary model survives reload and reaches the reader with its effort', async () => {
    const h = harness();
    const customModel = { agent: 'claude', model: 'sonnet', effort: 'high' };
    await h.service.setSettings({ customModel });
    const reopened = h.make();
    expect((await h.view(reopened)).status.settings.customModel).toEqual(customModel);
    reopened.close();
    await h.service.setOn(true);
    await h.add(sessionOf('s1', T0 + 1_000), turn('s1', 1, T0 + 500));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    expect(h.claude.requests[0]).toMatchObject({ model: 'sonnet', effort: 'high' });
    expect(h.claude.requests[0]?.instruction).toContain('User asked for ticket');
    await h.service.setSettings({ reading: null });
    expect((await h.view()).status.settings.customModel).toBeUndefined();
    await expect(h.service.setSettings({ customModel: { ...customModel, agent: 'codex' } })).rejects.toThrow('supported Bearings provider');
  });

  test('a failed ask is recorded with the reason, counted, and not tried again until the next pass', async () => {
    const h = harness();
    h.sideAsks.claude = scriptedSideAsk('claude', [new SideAskFailed('Claude is not signed in.', null), (r) => h.answerFor(r)]);
    await h.service.setOn(true);
    await h.add(sessionOf('a', T0 + 1_000), turn('a', 1, T0 + 500));
    await h.add(sessionOf('b', T0 + 900), turn('b', 1, T0 + 400));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    const asks = h.sideAsks.claude as ReturnType<typeof scriptedSideAsk>;
    expect(asks.requests).toHaveLength(1);
    expect(h.pending()).toEqual([]);
    const stored = await h.db.getMoments('a');
    expect(stored).toMatchObject({ mark: null, failed: { agent: 'claude', reason: 'Claude is not signed in.' } });
    const view = await h.view();
    expect(view.status.lastFailure).toMatchObject({ agent: 'claude', reason: 'Claude is not signed in.', sessionId: 'a', title: 'Session a' });
    expect(view.spend.today.byKind.read).toMatchObject({ asks: 1, failed: 1, unreported: 1 });
    await h.service.refresh();
    await h.service.settled();
    expect(asks.requests).toHaveLength(3);
    expect((await h.db.getMoments('a'))?.failed).toBeUndefined();
  });

  test('the tally keeps the four token numbers by model, and an answer with no tokens as unreported', async () => {
    const h = harness();
    h.sideAsks.claude = scriptedSideAsk('claude', [(r) => h.answerFor(r), (r) => h.answerFor(r, null)]);
    await h.service.setOn(true);
    await h.add(sessionOf('a', T0 + 1_000), turn('a', 1, T0 + 500));
    await h.add(sessionOf('b', T0 + 900), turn('b', 1, T0 + 400));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    const { spend } = await h.view();
    expect(spend.today.byModel).toEqual([{ agent: 'claude', model: 'haiku', totals: { asks: 2, failed: 0, unreported: 1, passedOver: 0, input: 100, cacheRead: 10, cacheWrite: 5, output: 20, moments: 2 } }]);
    expect(spend.last7.byKind.read.asks).toBe(2);
  });
});

describe('Bearings: reading earlier sessions', () => {
  test('the count comes first; then newest first, imported left out unless included', async () => {
    const h = harness();
    await h.add(sessionOf('older', T0 - 2 * DAY), turn('older', 1, T0 - 2 * DAY - MINUTE));
    await h.add(sessionOf('newer', T0 - DAY), turn('newer', 1, T0 - DAY - MINUTE));
    await h.add(sessionOf('imp', T0 - DAY, { importedFrom: { origin: 'Codex', id: 'x', at: 1, importId: 'i' } as never }), turn('imp', 1, T0 - DAY - MINUTE));
    await h.add(sessionOf('ancient', T0 - 40 * DAY), turn('ancient', 1, T0 - 40 * DAY - MINUTE));
    expect(await h.service.backfillCount('7', false)).toEqual({ sessions: 2, asks: 2, imported: 1 });
    expect(await h.service.backfillCount('7', true)).toEqual({ sessions: 3, asks: 3, imported: 1 });
    await h.service.setOn(true, { choice: '7', includeImported: false });
    await h.service.settled();
    expect(h.claude.requests.map((r) => r.input.match(/\[key=(\w+)-a1\]/)?.[1])).toEqual(['newer', 'older']);
  });

  test('Stop ends the backfill after the ask under way and moves the scope back to now', async () => {
    const h = harness();
    let release: () => void = () => undefined;
    const given: string[] = [];
    h.sideAsks.claude = {
      agent: 'claude',
      async ask(request) {
        given.push(request.input);
        await new Promise<void>((resolve) => (release = resolve));
        return h.answerFor(request);
      },
    };
    await h.add(sessionOf('a', T0 - DAY), turn('a', 1, T0 - DAY - MINUTE));
    await h.add(sessionOf('b', T0 - 2 * DAY), turn('b', 1, T0 - 2 * DAY - MINUTE));
    await h.service.setOn(true, { choice: '30', includeImported: true });
    await tick();
    expect(given).toHaveLength(1);
    await h.service.stop();
    release();
    await h.service.settled();
    expect(given).toHaveLength(1);
    const { status } = await h.view();
    expect(status).toMatchObject({ on: true, since: T0, includeImported: false, waiting: 0, backfilling: false });
  });

  test('Read earlier is refused while Bearings is off', async () => {
    const h = harness();
    await expect(h.service.backfill('7', false)).rejects.toThrow('Bearings is off: switch it on first.');
  });
});

describe('Bearings: who reads', () => {
  test('Automatic reads with Claude on the small model; a computer with only Codex reads nothing and says why', async () => {
    const h = harness();
    expect((await h.view()).status.reader).toMatchObject({ agent: 'claude', model: 'haiku' });
    h.source.available = ['codex'];
    await h.service.setOn(true);
    expect((await h.view()).status.reader).toEqual({ agent: null, reason: `Bearings reads with Claude or OpenCode, and this computer has only Codex. ${CODEX_LEFT_OUT}` });
    await h.add(sessionOf('s1', T0 + 1_000), turn('s1', 1, T0 + 500));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    expect(h.claude.requests).toEqual([]);
  });

  test('a preset on Codex is refused with the reason; one on Claude is used with its model', async () => {
    const h = harness();
    h.source.presets = [
      { id: 'cx', name: 'Codex', agent: 'codex', model: 'gpt', effort: '', fast: false },
      { id: 'son', name: 'Sonnet', agent: 'claude', model: 'sonnet', effort: '', fast: false },
    ];
    await expect(h.service.setSettings({ reading: 'cx' })).rejects.toThrow(CODEX_LEFT_OUT);
    await expect(h.service.setSettings({ reading: 'nope' })).rejects.toThrow('There is no model preset with that id for reading.');
    await h.service.setSettings({ reading: 'son' });
    expect((await h.view()).status.reader).toMatchObject({ agent: 'claude', model: 'sonnet', preset: 'son' });
  });
});

describe('Bearings: the view is never older than what is stored', () => {
  /** Lets every promise that can settle now settle. */
  const flush = async () => {
    for (let i = 0; i < 20; i += 1) await tick();
  };

  test('a view build still in flight when a pass ends is not kept or pushed: the stored moments show, with nothing more asked', async () => {
    const h = harness();
    h.holdMoments.arm();
    const pushed: BearingsView[] = [];
    h.service.onChange((json) => pushed.push(JSON.parse(json) as BearingsView));
    await h.service.setOn(true);
    await h.add(sessionOf('s1', T0 + 1_000), turn('s1', 1, T0 + 500));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.settled();
    await flush();

    // The cold view started a read before Refresh wrote the first moment.
    expect(h.holdMoments.count).toBeGreaterThan(0);
    await h.service.refresh();
    await h.service.settled();
    await flush();
    expect(h.holdMoments.count).toBeGreaterThan(1);
    expect(await h.db.getMoments('s1')).toMatchObject({ mark: 's1-a1' });

    h.holdMoments.release();
    await flush();
    const last = pushed.at(-1)!;
    expect(last.moments.map((m) => m.text)).toEqual(['Decided in s1-a1.']);
    expect(last.status).toMatchObject({ reading: false, waiting: 0, lastRead: { sessions: 1, moments: 1, asks: 1 } });
    const view = await h.view();
    expect(view).toEqual(last);
    expect(h.claude.requests).toHaveLength(1);
  });

  test('a tally read still in flight when an ask is counted is not kept: the next view counts the ask', async () => {
    const h = harness();
    const pushed: BearingsView[] = [];
    h.service.onChange((json) => pushed.push(JSON.parse(json) as BearingsView));
    await h.service.setOn(true);
    await h.add(sessionOf('s1', T0 + DAY), turn('s1', 1, T0 + DAY - 1_000));
    await h.service.settled();
    await flush();
    // A new day: the kept tally is read again, and the first read of it is held with no ask in it.
    h.clock.now = T0 + DAY + 10 * MINUTE;
    h.holdSpend.arm(1);
    await h.service.turnEnded('other');
    await flush();
    expect(h.holdSpend.count).toBe(1);
    await h.service.refresh();
    await h.service.settled();
    await flush();
    h.holdSpend.release();
    await flush();
    await h.service.turnEnded('other');
    await flush();
    expect((await h.view()).spend.today.byKind.read.asks).toBe(1);
    expect(pushed.at(-1)!.spend.today.byKind.read.asks).toBe(1);
  });
});

describe('Bearings: what Settings says of the last read', () => {
  test('a pass with nothing to read keeps the last read and says when it looked', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.service.settled();
    await h.add(sessionOf('s1', T0 + 1_000), turn('s1', 1, T0 + 500));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    expect((await h.view()).status).toMatchObject({ lastRead: { at: T0 + 10 * MINUTE, sessions: 1, moments: 1, asks: 1 }, lastChecked: null });
    h.clock.now = T0 + 17 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    expect((await h.view()).status).toMatchObject({ lastRead: { at: T0 + 10 * MINUTE, sessions: 1, moments: 1, asks: 1 }, lastChecked: T0 + 17 * MINUTE });
    expect(h.claude.requests).toHaveLength(1);
  });
});

describe('Bearings: an answer that cannot be read', () => {
  const UNREADABLE = { text: 'Here are the moments: none.', tokens: TOKENS };

  test('keeps nothing and leaves the mark, once: the next pass asks again, and a readable answer is kept with nothing passed over', async () => {
    const h = harness();
    const asks = scriptedSideAsk('claude', [UNREADABLE, (r) => h.answerFor(r), (r) => h.answerFor(r)]);
    h.sideAsks.claude = asks;
    await h.service.setOn(true);
    await h.service.settled();
    await h.add(sessionOf('a', T0 + 1_000), turn('a', 1, T0 + 500));
    await h.add(sessionOf('b', T0 + 900), turn('b', 1, T0 + 400));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    // The unreadable answer ends a's reading for this pass, and b is still read.
    expect(asks.requests.map((r) => r.input.includes('[key=a-a1]') ? 'a' : 'b')).toEqual(['a', 'b']);
    expect(await h.db.getMoments('a')).toEqual({ mark: null, through: 0, moments: [], tries: 1 });
    expect((await h.view()).status.waiting).toBe(1);

    await h.service.refresh();
    await h.service.settled();
    expect(asks.requests).toHaveLength(3);
    expect(asks.requests[2]!.input).toContain('[key=a-a1]');
    const stored = await h.db.getMoments('a');
    expect(stored).toMatchObject({ mark: 'a-a1', moments: [{ text: 'Decided in a-a1.' }] });
    expect(stored?.tries).toBeUndefined();
    const view = await h.view();
    expect(view.spend.today.byKind.read).toMatchObject({ asks: 3, passedOver: 0 });
    expect(view.status.waiting).toBe(0);
  });

  test('unreadable twice: the stretch is passed over, the mark moves on, and it is counted once', async () => {
    const h = harness();
    const asks = scriptedSideAsk('claude', [UNREADABLE]);
    h.sideAsks.claude = asks;
    await h.service.setOn(true);
    await h.service.settled();
    await h.add(sessionOf('a', T0 + 1_000), turn('a', 1, T0 + 500));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    await h.service.refresh();
    await h.service.settled();
    expect(asks.requests).toHaveLength(2);
    expect(await h.db.getMoments('a')).toEqual({ mark: 'a-a1', through: T0 + 1_000, moments: [] });
    expect((await h.view()).spend.today.byKind.read).toMatchObject({ asks: 2, passedOver: 1 });
    // Nothing is owed any more: never an ask a pass for ever.
    await h.service.refresh();
    await h.service.settled();
    expect(asks.requests).toHaveLength(2);
    expect((await h.view()).spend.today.byKind.read.passedOver).toBe(1);
  });

  test('how many times it was tried survives a restart', async () => {
    const h = harness();
    h.sideAsks.claude = scriptedSideAsk('claude', [UNREADABLE]);
    await h.service.setOn(true);
    await h.service.settled();
    await h.add(sessionOf('a', T0 + 1_000), turn('a', 1, T0 + 500));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    h.service.close();
    const again = h.make();
    await again.refresh();
    await again.settled();
    expect(await h.db.getMoments('a')).toMatchObject({ mark: 'a-a1', moments: [] });
    expect((await h.view(again)).spend.today.byKind.read).toMatchObject({ asks: 2, passedOver: 1 });
  });
});

describe('Bearings: routes', () => {
  const route = (h: ReturnType<typeof harness>, method: string, path: string, body: Record<string, unknown> = {}) => {
    const url = new URL(path, 'http://localhost');
    return bearingsRoute(url.pathname.split('/').filter(Boolean), method, async () => body, url.searchParams, h.service);
  };

  test('read, switch on with a backfill, the count, refresh and stop', async () => {
    const h = harness();
    const first = await route(h, 'GET', '/api/bearings');
    expect(first?.status).toBe(200);
    expect(JSON.parse(first!.body as string).status.on).toBe(false);
    expect((await route(h, 'POST', '/api/bearings/refresh'))).toEqual({ status: 409, body: { error: 'Bearings is off: switch it on first.' } });
    expect((await route(h, 'GET', '/api/bearings/backfill?days=30&includeImported=1'))).toEqual({ status: 200, body: { sessions: 0, asks: 0, imported: 0 } });
    const on = await route(h, 'PUT', '/api/bearings/on', { on: true, backfill: { days: 30, includeImported: false } });
    expect(on?.status).toBe(200);
    expect(JSON.parse(on!.body as string).status).toMatchObject({ on: true, since: T0 - 30 * DAY });
    expect((await route(h, 'POST', '/api/bearings/refresh'))?.status).toBe(200);
    expect((await route(h, 'POST', '/api/bearings/backfill', { days: '90' }))?.status).toBe(200);
    const stopped = await route(h, 'POST', '/api/bearings/stop');
    expect(JSON.parse(stopped!.body as string).status.since).toBe(T0);
    expect(await route(h, 'DELETE', '/api/bearings')).toBeNull();
    expect(await route(h, 'GET', '/api/state')).toBeNull();
  });

  test('a follow-up dismissal survives a restart and can be undone', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.add(sessionOf('a', T0 + 1_000), turn('a', 1, T0 + 500));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    const { moments } = await h.view();
    const id = moments[0]!.id;
    expect((await route(h, 'PUT', '/api/bearings/dismissed', { id, dismissed: true }))?.status).toBe(200);
    h.service.close();
    const restarted = h.make();
    expect((await h.view(restarted)).moments).toEqual([{ ...moments[0], dismissed: true }]);
    await restarted.dismissFollowUp(id, false);
    expect((await h.view(restarted)).moments).toEqual(moments);
    restarted.close();
  });

  test('dismissal validates moment ids and prunes dismissed moments after session deletion', async () => {
    const h = harness();
    const dismiss = (id: string) => route(h, 'PUT', '/api/bearings/dismissed', { id, dismissed: true });
    for (const id of ['arbitrary', 's::0', 's:msg:-1', 's:msg:01', 's:' + 'x'.repeat(1024) + ':0']) {
      expect((await dismiss(id))?.status).toBe(400);
    }
    expect((await dismiss('missing:message:0'))?.status).toBe(409);
    await h.service.setOn(true);
    for (const id of ['a', 'b']) await h.add(sessionOf(id, T0 + 1_000), turn(id, 1, T0 + 500));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();
    const { moments } = await h.view();
    const a = moments.find(moment => moment.sessionId === 'a')!.id;
    const b = moments.find(moment => moment.sessionId === 'b')!.id;
    expect((await dismiss(a))?.status).toBe(200);
    await h.db.deleteSession('a');
    h.sessions.splice(h.sessions.findIndex(session => session.id === 'a'), 1);
    expect((await dismiss(b))?.status).toBe(200);
    expect([...(await h.book.dismissed())]).toEqual([b]);
    h.service.close();
  });

  test('one objective spans source sessions and keeps its hidden state across service restarts', async () => {
    const h = harness();
    const objective = 'Ship the staging rollback policy';
    const ask = scriptedSideAsk('claude', [(request) => {
      const answer = h.answerFor(request);
      const { moments } = JSON.parse(answer.text);
      return { ...answer, text: JSON.stringify({ moments: moments.map((moment: object) => ({
        ...moment, objective, completed: request.input.includes('[key=a-a1]'),
      })) }) };
    }]);
    h.sideAsks.claude = ask;
    await h.service.setOn(true);
    await h.add(sessionOf('a', T0 + 1_000), turn('a', 1, T0 + 500));
    await h.add(sessionOf('b', T0 + 2_000), turn('b', 1, T0 + 1_500));
    h.clock.now = T0 + 10 * MINUTE;
    await h.service.refresh();
    await h.service.settled();

    const { moments } = await h.view();
    expect(moments.map((m) => [m.sessionId, m.completed])).toEqual([['b', false], ['a', true]]);
    const id = moments[0]!.bearingId!;
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    expect(moments[1]!.bearingId).toBe(id);
    expect(ask.requests[1]!.input).toContain(objective);
    expect(h.objectiveReads()).toBe(1);

    expect((await route(h, 'PUT', '/api/bearings/hidden', { id, hidden: true }))?.status).toBe(200);
    h.service.close();
    const restarted = h.make();
    expect((await h.view(restarted)).hiddenBearings).toEqual([id]);
    const restored = await bearingsRoute(['api', 'bearings', 'hidden'], 'PUT', async () => ({ id, hidden: false }), new URLSearchParams(), restarted);
    expect(JSON.parse(restored!.body as string)).toMatchObject({ hiddenBearings: [], moments });
    restarted.close();
  });

  test('Regenerate revisits previously grouped and exhausted rows across sessions with a clean catalog', async () => {
    const h = harness();
    expect((await route(h, 'POST', '/api/bearings/regenerate'))?.status).toBe(409);
    await h.service.setOn(true);
    await h.service.settled();
    for (const [i, id] of ['review-a', 'review-b'].entries()) {
      const at = T0 - DAY;
      await h.add(sessionOf(id, at), []);
      await h.db.putMoments(id, { mark: 'answer', through: at, moments: [{
        id, session: id, project: null, kind: 'change', text: 'Posted a review.', quote: 'Posted', at,
        objective: 'Old PR-specific heading ' + i, completed: true,
        activityGrouped: i === 0, activityGroupingAttempts: i === 0 ? undefined : 2,
        ref: { from: 'question', at: 'answer', place: 1 },
      }] });
    }
    expect((await route(h, 'GET', '/api/bearings/regenerate'))?.body).toEqual({ moments: 2, sessions: 2, asks: 1 });
    expect(h.claude.requests).toHaveLength(0);
    await h.service.setSettings({ customModel: { agent: 'claude', model: 'sonnet', effort: 'high' } });
    h.source.failMessages = 'Saved reviews must use their retained evidence';
    const ask = scriptedSideAsk('claude', [(request) => {
      expect(request).toMatchObject({ model: 'sonnet', effort: 'high' });
      expect(request.instruction).toContain('User asked for ticket');
      expect(request.input).not.toContain('Old PR-specific heading');
      return { tokens: TOKENS, text: JSON.stringify({ moments: [0, 1].map(index => ({ index, objective: 'Code reviews', completed: true, brief: { topic: 'Review feedback', role: 'outcome', headline: 'The review is ready', summary: 'You posted the review.' } })) }) };
    }]);
    h.sideAsks.claude = ask;
    expect((await route(h, 'POST', '/api/bearings/regenerate'))?.status).toBe(200);
    await h.service.settled();
    const { moments } = await h.view();
    expect(moments.map(m => m.objective)).toEqual(['Code reviews', 'Code reviews']);
    expect(moments[0]).toMatchObject({ brief: { summary: 'You posted the review.' }, text: 'Posted a review.', quote: 'Posted', ref: { at: 'answer' } });
    expect(moments[0]!.bearingId).toBe(moments[1]!.bearingId);
    await h.service.refresh();
    await h.service.settled();
    expect(ask.requests).toHaveLength(1);
  });

  test.each([24, 73])('regenerating a %i-hour brief classifies only its rows, even with pending history in the same session', async hours => {
    const h = harness();
    await h.service.setOn(true);
    await h.service.settled();
    const end = T0 - DAY;
    const start = end - hours * 3_600_000;
    await h.add(sessionOf('release', end), []);
    const rows = [start - 1, start, end - 1, end].map((at, i) => ({
      id: String(i), session: 'release', project: null, kind: 'change' as const,
      text: 'Outcome number ' + i, quote: 'Outcome', at, objective: 'Release',
      activityGrouped: i !== 0, completed: true, ref: { from: 'u', at: 'a', place: 1 },
    }));
    await h.db.putMoments('release', { mark: 'a', through: end, moments: rows });
    const ask = scriptedSideAsk('claude', [request => {
      expect(request.input).not.toMatch(/Outcome number [03]/);
      expect(request.input).toContain('Outcome number 1');
      expect(request.input).toContain('Outcome number 2');
      return { tokens: TOKENS, text: JSON.stringify({ moments: [0, 1].map(index => ({
        index, objective: 'Release tooling', completed: true,
      })) }) };
    }]);
    h.sideAsks.claude = ask;
    expect((await route(h, 'POST', '/api/bearings/regenerate-day', { start, end }))?.status).toBe(200);
    await h.service.settled();
    expect(ask.requests).toHaveLength(1);
    expect((await h.db.getMoments('release'))?.moments.map(m => m.objective))
      .toEqual(['Release', 'Release tooling', 'Release tooling', 'Release']);
  });

  test('startup classifies saved history in place and keeps hidden legacy work separate from visible work', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.service.settled();
    const at = T0 - DAY;
    const rows = [
      ['followup', 'deferred', 'Check comments on PR #123 after the rollout.'],
      ['review2', 'change', 'Updated the review.'],
      ['review', 'change', 'Posted a review on PR #123 and asked for comments.'],
      ['private', 'change', 'Private deployment details.'],
    ] as const;
    for (const [sessionId, kind, text] of rows) {
      await h.add(sessionOf(sessionId, at, sessionId === 'private' ? { startedIn: 'secret-project' } : {}), []);
      await h.db.putMoments(sessionId, {
        mark: 'old-answer', through: at, moments: [{
          id: sessionId + ':saved', session: sessionId, project: null, kind, text, quote: text, at,
          ...(sessionId.startsWith('review') ? { objective: 'Post the review', completed: true } : {}),
          ref: { at: 'old-answer', from: 'old-question', place: 1 },
        }],
      });
    }
    h.source.keptOff = ['secret-project'];
    const legacy = (await h.view()).moments.find((moment) => moment.sessionId === 'review')!;
    await route(h, 'PUT', '/api/bearings/hidden', { id: legacy.bearingId, hidden: true });
    h.service.close();

    const ask = scriptedSideAsk('claude', [(request) => {
      expect(request.instruction).toContain('A posted review is completed');
      expect(request.input).not.toContain('Private deployment details.');
      const evidence = JSON.parse(request.input.split('<conversation>')[1]!.split('</conversation>')[0]!);
      return { tokens: TOKENS, text: JSON.stringify({ moments: evidence.map((row: { index: number; kind: string }) => ({
        index: row.index, objective: 'Close out the rollout review on PR #123', completed: row.kind === 'change',
      })) }) };
    }]);
    h.sideAsks.claude = ask;
    const restarted = h.make();
    h.source.planUsage = {
      claude: { windows: [{ id: 'five_hour', label: 'Five hours', usedPercent: 85, resetsAt: T0 + MINUTE, order: 0 }], at: T0 },
    };
    await restarted.resumeHistory();
    expect(ask.requests).toHaveLength(0);
    expect((await h.view(restarted)).status.paused?.kind).toBe('plan');
    h.source.planUsage = {};
    await h.fire(restarted);
    const view = await h.view(restarted);
    const review = view.moments.find((moment) => moment.sessionId === 'review')!;
    const followup = view.moments.find((moment) => moment.sessionId === 'followup')!;
    expect(review).toMatchObject({ id: legacy.id, ref: legacy.ref, completed: true });
    expect(followup.completed).toBe(false);
    expect(followup.bearingId).not.toBe(review.bearingId);
    expect(view.moments.find((row) => row.sessionId === 'review2')?.bearingId).toBe(legacy.bearingId);
    expect(view.hiddenBearings).toEqual([review.bearingId]);
    expect(await h.db.getMoments('review')).toMatchObject({ mark: 'old-answer', through: at });
    expect((await h.db.getMoments('private'))!.moments[0]!.objective).toBeUndefined();
    expect(view.spend.today.byKind.read).toMatchObject({ asks: 1, moments: 0 });
    await restarted.setHidden(legacy.bearingId!, false);
    expect((await h.view(restarted)).hiddenBearings).toEqual([]);
    await restarted.resumeHistory();
    expect(ask.requests).toHaveLength(1);
    restarted.close();
  });

  test('history persists valid rows and stops retrying invalid rows across restarts', async () => {
    const h = harness();
    await h.service.setOn(true);
    await h.service.settled();
    const at = T0 - DAY;
    for (const sessionId of ['valid', 'invalid', 'unrelated']) {
      await h.add(sessionOf(sessionId, at), []);
      await h.db.putMoments(sessionId, { mark: 'answer', through: at, moments: [{
        id: sessionId, session: sessionId, project: null, kind: 'decision', text: sessionId, quote: sessionId, at,
        ref: { from: 'question', at: 'answer', place: 1 },
      }] });
    }
    await h.service.setSettings({ limits: { momentsAnAsk: 2 } });
    const ask = scriptedSideAsk('claude', [(request) => {
      const evidence = JSON.parse(request.input.split('<conversation>')[1]!.split('</conversation>')[0]!);
      return { tokens: TOKENS, text: JSON.stringify({ moments: evidence.map((row: { index: number; text: string }) => ({
        index: row.index, objective: row.text === 'invalid' ? '' : 'Publish the release notes', completed: true,
      })) }) };
    }]);
    h.sideAsks.claude = ask;
    await h.service.resumeHistory();
    expect(await h.db.listUnclassifiedSessionIds()).toEqual(['invalid']);
    expect((await h.db.getMoments('valid'))?.moments[0]).toMatchObject({ completed: true });
    expect((await h.db.getMoments('unrelated'))?.moments[0]).toMatchObject({ completed: true });
    expect((await h.view()).status.lastFailure).toBeNull();
    h.service.close();
    const restarted = h.make();
    await restarted.resumeHistory();
    await restarted.resumeHistory();
    expect((await h.db.getMoments('invalid'))?.moments[0]).toMatchObject({ activityGroupingAttempts: 2 });
    expect(await h.db.listUnclassifiedSessionIds()).toEqual([]);
    expect(ask.requests).toHaveLength(3);
    expect((await h.view(restarted)).status.lastFailure).toBeNull();
    restarted.close();
  });

  test('the live route retains older moments and can restore their bearing', async () => {
    const h = harness();
    await h.add(sessionOf('release', T0), []);
    await h.db.putMoments('release', {
      mark: 'answer', through: T0, moments: Array.from({ length: 203 }, (_, index) => ({
        id: String(index), session: 'release', project: null, kind: index === 202 ? 'change' : 'deferred',
        objective: index === 202 ? 'Ship the release' : 'Prepare the next release', completed: index === 202,
        text: String(index), quote: String(index), at: T0 - index, ref: { from: 'question', at: 'answer', place: 1 },
      })),
    });
    const initial = await route(h, 'GET', '/api/bearings');
    const { moments } = JSON.parse(initial!.body as string) as BearingsView;
    expect(moments).toHaveLength(203);
    const id = moments.at(-1)!.bearingId!;
    const hidden = await route(h, 'PUT', '/api/bearings/hidden', { id, hidden: true });
    expect(JSON.parse(hidden!.body as string)).toMatchObject({ hiddenBearings: [id], moments });
    const restored = await route(h, 'PUT', '/api/bearings/hidden', { id, hidden: false });
    expect(JSON.parse(restored!.body as string)).toMatchObject({ hiddenBearings: [], moments });
  });

  test('refusals carry a reason', async () => {
    const h = harness();
    expect(await route(h, 'PUT', '/api/bearings/on', { on: 'yes' })).toEqual({ status: 400, body: { error: 'on must be true or false.' } });
    expect(await route(h, 'PUT', '/api/bearings/on', { on: true, backfill: { days: '12' } })).toEqual({ status: 400, body: { error: "days must be '7', '30', '90' or 'all'." } });
    expect(await route(h, 'GET', '/api/bearings/backfill?days=1')).toEqual({ status: 400, body: { error: "days must be '7', '30', '90' or 'all'." } });
    const low = await route(h, 'PATCH', '/api/bearings/settings', { limits: { asksADay: 5 } });
    expect(low?.status).toBe(409);
    expect((low!.body as { error: string }).error).toMatch(/10/);
    expect(await route(h, 'PATCH', '/api/bearings/settings', { limits: { surprise: 1 } })).toEqual({ status: 409, body: { error: 'Bearings has no limit named "surprise".' } });
    expect((await route(h, 'PATCH', '/api/bearings/settings', { limits: { asksADay: 50 } }))?.status).toBe(200);
    expect((await h.view()).status.settings.limits.asksADay).toBe(50);
  });
});

describe('Bearings: background work a test waits out', () => {
  test('quiesce() waits for a pass under way, and is told when it ends', async () => {
    const h = harness();
    await h.add(sessionOf('s1', T0 - 30 * MINUTE), turn('s1', 1, T0 - 31 * MINUTE));
    let release!: () => void;
    const answered = new Promise<void>((resolve) => (release = resolve));
    h.sideAsks.claude = {
      agent: 'claude',
      async ask(request) {
        await answered;
        return h.answerFor(request);
      },
    };
    await h.service.setOn(true, { choice: '7', includeImported: false });
    expect(h.background.busy()).toEqual(['bearings (a pass running)']);
    let quiet = false;
    const waiting = quiesce(h).then(() => (quiet = true));
    await tick();
    expect(quiet).toBe(false);
    release();
    await waiting;
    expect(h.background.busy()).toEqual([]);
    expect((await h.db.getMoments('s1'))?.moments).toHaveLength(1);
  });

  test('a pass that throws is logged in fixed words, with nothing from the conversation, and the next one runs', async () => {
    const h = harness();
    const secret = 'Question 1 for s1? the plain route';
    await h.add(sessionOf('s1', T0 - 30 * MINUTE), turn('s1', 1, T0 - 31 * MINUTE));
    h.source.failMessages = secret;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await h.service.setOn(true, { choice: '7', includeImported: false });
      await quiesce(h);
      const lines = logged.mock.calls.map((call) => call.map(String).join(' '));
      expect(lines).toEqual(['[kestrel] A Bearings pass failed; it is tried again with the next (Error).']);
      expect(lines.join('\n')).not.toContain('Question');
    } finally {
      logged.mockRestore();
    }
    h.source.failMessages = null;
    await h.service.refresh();
    await quiesce(h);
    expect((await h.db.getMoments('s1'))?.moments).toHaveLength(1);
  });

  test('closed, it leaves the registry once its pass has ended', async () => {
    const h = harness();
    expect(h.background.all()).toEqual([h.service]);
    h.service.close();
    await quiesce(h);
    expect(h.background.all()).toEqual([]);
  });
});
