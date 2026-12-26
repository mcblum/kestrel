// A factory's incoming addresses, end to end on the fake service (connect-fakes.ts): each made with its own name, address
// shown once and secret only in the sealed store; a frame sealed by the service is opened, checked and taken on one
// computer of two, its run waiting at the outside gate; a frame replayed, a bad signature and a flood start at most one
// run; two addresses of one factory each go their own way, and removing one leaves the other; the service's limit on
// addresses is read from its config; an address pinned to a project kept off Kestrel Connect is refused, with the reason.
// The payloads are made up: no sender is named.
import { pinnedProject } from '@kestrel/agent-contract/factories';
import { createHmac, randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentsBook } from '../../agent-book/book.ts';
import { AgentsService } from '../../agent-book/service.ts';
import { Background } from '../../background/registry.ts';
import { manualTimers } from '../../background/runner.ts';
import { FakeHeldService } from '../../connect/link/connect-fakes.ts';
import { HookLink } from '../../connect/link/hooks.ts';
import { FactoriesBook } from '../../factories/book.ts';
import { factoriesRoute } from '../../factories/routes.ts';
import { FactoriesService } from '../../factories/service.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { DEFAULT_NOTIFY, NOTHING_SEEN, notificationsOf } from '@kestrel/factories';
import { Refused } from '@kestrel/agent-contract/core';
import { JOB_STAGGER_MS } from '../../shared/job-step.ts';
import { OUTSIDE_GATE_NAME } from '@kestrel/agent-contract/workflows';
import { Arrivals } from '../arrivals.ts';
import { WorkflowsBook } from '../book.ts';
import { WorkflowRunner } from '../runner.ts';
import { Runs } from '../runs.ts';
import { WorkflowsService } from '../service.ts';
import { FakeHost } from '../test-host.ts';
import { memoryHookSecrets, type HookSecretStore } from './hook-secrets.ts';
import { HeldFunnel, registerComputers } from '@kestrel/held';
import { registerHookOps } from './held-ops.ts';
import { hookInputSource, hookNotices } from './hook.ts';
import { ALL_KEPT_OFF, FactoryHooks, HELD_ON_BACKFILL, hookKeptOffRefusal, hooksFullRefusal } from './hooks-service.ts';
import { claimWindowMs, Intake } from './intake.ts';
import { missedArrivals } from './missed.ts';
import { InputSources } from './sources.ts';
import { FakeExpectations } from './test-support.ts';

const REPO = 'example.com/app';
const OTHER = 'example.com/other';
const shipping = {
  name: 'Triage',
  project: REPO,
  on: ['Studio', 'Worker'],
  start: 'look',
  stages: {
    look: { does: { role: 'build' }, prompt: 'Look into it.', readOnly: true, to: [{ stage: 'draft' }] },
    draft: { does: { action: 'open-draft' }, to: [{ stage: 'end' }] },
  },
};
const body = (id: string, extra: Record<string, unknown> = {}) => Buffer.from(JSON.stringify({ issue: { id, title: 'TypeError in checkout' }, ...extra }), 'utf8');
const json: [string, string][] = [['Content-Type', 'application/json']];
const secretOf = (address: string): string => address.split('/').at(-1)!;

describe('an incoming hook', () => {
  let held: FakeHeldService;
  let clock: { t: number };
  let expectations: FakeExpectations;
  const adk = randomBytes(32);
  const idKey = randomBytes(32);

  beforeEach(() => {
    held = new FakeHeldService();
    held.addDevice('dev-a', 'Studio', 'desktop');
    held.addDevice('dev-b', 'Worker', 'desktop');
    held.generation = 1;
    clock = { t: 1_000_000 };
    expectations = new FakeExpectations();
  });

  const linkFor = (device: string) => new HookLink({ link: () => ({ call: (method, path, b) => held.call(device, method, path, b), key: { idKey, adk, generation: 1 } }), keyFor: () => adk });

  /**
   * One computer of the account: its own store, workflows, factories (one factory, Shop, made with id `shop`), arrivals,
   * intake, hook source and sealed store.
   */
  function desk(id: string, name: string, secrets: HookSecretStore = memoryHookSecrets(), keptOff: string[] = [], db = memoryPersistence(), takesWork: () => boolean = () => true) {
    const host = new FakeHost();
    host.machine = () => id;
    host.now = () => clock.t;
    const background = new Background();
    const timers = manualTimers();
    let n = 0;
    let made = 0;
    const agents = new AgentsService(new AgentsBook(db), () => `${id}-a${++n}`);
    const service = new WorkflowsService(new WorkflowsBook(db, () => clock.t), new Runs(db), async () => ({ roles: (await agents.view()).roles, agents: [] }), () => `${id}-x${++n}`);
    service.machine = () => id;
    const factories = new FactoriesService(new FactoriesBook(db, () => clock.t), agents, service, async () => [{ projectId: 'p1', name: 'App', keys: [REPO] }, { projectId: 'p2', name: 'Other', keys: [OTHER] }], () => (made++ === 0 ? 'shop' : `${id}-i${made}`));
    const runner = new WorkflowRunner(service, host, background, () => `${id}-w${++n}`);
    runner.computerNames = () => [name];
    const arrivals = new Arrivals(db);
    const intake = new Intake({
      factory: (fid) => factories.withInputs(fid),
      workflows: service,
      arrivals, runner,
      machine: () => ({ id, account: true, names: [name] }),
      claims: () => expectations.for(id),
      keptOff: async () => keptOff,
      takesWork,
      kept: db,
      now: () => clock.t,
    });
    const link = linkFor(id);
    const workflowProject = (wid: string): Promise<string | null> => service.named(wid).then((w) => w.def.project, () => null);
    // As wiring.ts wires it: the source looks again on the service's notices and when this computer's secrets change.
    const notices = hookNotices(() => () => undefined);
    const source = hookInputSource({ link, connected: () => true, secrets, keptOff: async (ref) => { const project = ref.input.pin ? pinnedProject(ref.input.pin, await workflowProject(ref.input.pin.workflow)) : null; return project !== null && keptOff.includes(project); }, onNotice: notices.onNotice });
    const reader = { inputs: () => factories.allInputs(), switches: () => service.switches(), onChange: () => () => undefined };
    const sources = new InputSources({ reader, intake, sources: [source], registry: background, now: () => clock.t, looked: (noRoom) => service.setNoRoom(noRoom), timers });
    const missed = async () => missedArrivals({
      watched: () => intake.watched(), verdict: () => undefined, factories: async () => (await factories.own()).map((f) => ({ id: f.id, name: f.name })), arrivals: () => arrivals.list(),
      computers: async () => [], nameOf: (d) => d, now: () => clock.t,
    });
    // This computer's window, open since it started: what it tells of the arrivals nobody took.
    const told: string[] = [];
    let seen = NOTHING_SEEN;
    const window = async () => {
      const next = notificationsOf(seen, { sessions: [], links: [], pullRequests: new Map(), reviewRequests: { requests: [], unread: [], alreadyWaiting: [] }, tickets: { tickets: [], unread: [], sources: [], settings: {} }, missedArrivals: await missed() } as never, DEFAULT_NOTIFY, { focused: false, openSessionId: null });
      seen = next.seen;
      told.push(...next.events.map((e) => e.body));
    };
    const hooks = new FactoryHooks({ factories, link, secrets, address: async (hook, secret) => `https://connect.example.test/h/${hook}/${secret}`, limit: async () => held.hooksPerAccount ?? null, keptOff: async (repo) => (keptOff.includes(repo) ? 'App' : null), workflowProject, secretsChanged: notices.secretsChanged });
    /** One pass; a pass that is told to wait sets a debounce, which a test leaves rather than flushing round after round. */
    const pass = async (debounces: 'flush' | 'leave' = 'flush') => {
      sources.kick();
      await background.quiesce({ debounces });
    };
    return { db, timers, intake, missed, told, window, close: () => sources.close(), host, service, factories, arrivals, background, link, source, sources, hooks, secrets, pass };
  }

  /** Two computers holding one factory and workflow, with an address pinned to it made on the first. */
  async function two(opts: { signature?: string; signing?: string; dedupe?: string } = {}) {
    const a = desk('dev-a', 'Studio');
    const b = desk('dev-b', 'Worker');
    await a.factories.create({ name: 'Shop', projects: [REPO] });
    const { id } = await a.service.save(null, shipping, 'shop');
    const made = await a.hooks.create('shop', { name: 'Errors', pin: { workflow: id, project: null }, dedupe: opts.dedupe ?? '/issue/id', ...opts });
    await b.service.book.change(async () => ({ book: await a.service.book.book(), answer: undefined }));
    await b.factories.book.change(async () => ({ book: await a.factories.book.book(), answer: undefined }));
    for (const c of [a, b]) await c.service.setSwitch('hook', true);
    const hook = (await a.hooks.state('shop'))[0]!.id;
    return { a, b, id, input: made.input, hook, secret: secretOf(made.address), made };
  }

  it('is made named, with its address shown once and its secret only in the sealed store; the factory holds no secret', async () => {
    const { a, input, hook, secret, made } = await two();
    expect(made.address).toBe(`https://connect.example.test/h/${hook}/${secret}`);
    expect(held.hooksHeld.get(hook)?.secretHash).not.toContain(secret);
    expect((await a.secrets.read())[hook]).toEqual({ address: secret, signing: null });
    expect(JSON.stringify(await a.factories.book.book())).not.toContain(secret);
    expect(await a.hooks.state('shop')).toEqual([expect.objectContaining({ input, name: 'Errors', id: hook, address: true, signing: false, dedupe: '/issue/id' })]);
  });

  it('two computers and one frame: only one takes it, records the arrival and starts its run behind the outside gate', async () => {
    const { a, b, hook, secret } = await two();
    expect(held.receive(hook, secret, json, body('i-1'), clock.t)).toBe(202);
    await a.pass();
    await b.pass();
    clock.t += JOB_STAGGER_MS;
    await b.pass();
    expect(await a.service.runs.list()).toHaveLength(1);
    expect(await b.service.runs.list()).toHaveLength(0);
    expect(a.host.leads).toHaveLength(1);
    expect(b.host.leads).toHaveLength(0);
    expect(held.frames.size).toBe(0);
    const [run] = await a.service.runs.list();
    expect(run!.input).toMatchObject({ kind: 'hook', key: `hook|${hook}|i-1`, text: expect.stringContaining('TypeError in checkout') });
    expect(Object.values(run!.def.stages).map((s) => s.name)).toContain(OUTSIDE_GATE_NAME);
    expect(await a.arrivals.list()).toEqual([expect.objectContaining({ factory: 'shop', decision: 'pinned', source: expect.objectContaining({ kind: 'hook', name: 'Errors' }), runs: [run!.id] })]);
  });

  it('a frame is never lost to a wait: one told to wait or that another took it leaves it, and only the computer that recorded it deletes it', async () => {
    const { a, b, hook, secret } = await two();
    held.receive(hook, secret, json, body('i-5'), clock.t);
    const key = `hook|${hook}|i-5`;
    // The first computer claims it and goes away before it writes the arrival.
    expect(await expectations.for('dev-a').claimArrival('shop', key, 'x', 60)).toBe('yours');
    clock.t += JOB_STAGGER_MS;
    await b.pass('leave');
    expect(held.frames.size).toBe(1);
    expect(await b.arrivals.list()).toEqual([]);
    // Its claim runs out; the second takes it, records it and only then lets the frame go.
    expectations.t = 61_000;
    clock.t += JOB_STAGGER_MS;
    await b.pass('leave');
    expect(await b.arrivals.list()).toEqual([expect.objectContaining({ key, machine: 'dev-b', decision: 'pinned' })]);
    expect(held.frames.size).toBe(0);
  });

  it('a computer told another took it leaves the frame to the one that recorded it', async () => {
    const { a, b, hook, secret } = await two();
    held.receive(hook, secret, json, body('i-6'), clock.t);
    const key = `hook|${hook}|i-6`;
    // The service says it is done (another computer claimed and reported) before any record reaches this one.
    await expectations.for('dev-a').claimArrival('shop', key, 'x', 60);
    await expectations.for('dev-a').reportArrival('shop', key, 'x', 'ok', '');
    clock.t += JOB_STAGGER_MS;
    await b.pass('leave');
    expect(await b.arrivals.list()).toEqual([]);
    expect(held.frames.size).toBe(1);
    void a;
  });

  // The account is at Kestrel Connect's limit when a frame arrives, and stays so past the time it may be taken in.
  const WAIT = 5 * 60_000;
  /** The service tells every computer once that a frame came, and nothing after: what follows is the runner's own. */
  const arrives = async (computers: ReturnType<typeof desk>[], hook: string, secret: string, issue: string) => {
    held.receive(hook, secret, json, body(issue), clock.t);
    for (const c of computers) await c.pass('leave');
  };
  /** Time goes by, a minute at a time: the passes are those the runner woke for, each computer's window looking after. */
  async function passes(computers: ReturnType<typeof desk>[], ms: number) {
    for (const end = clock.t + ms; clock.t < end; clock.t += 60_000) {
      expectations.t = clock.t;
      for (const c of computers) {
        c.timers.advance(60_000);
        await c.background.quiesce({ debounces: 'leave' });
        await c.window();
      }
    }
  }

  it('with no room past its window a frame goes on waiting, is told of once, and is taken once when room returns, with no restart', async () => {
    const { a, hook, secret } = await two();
    await a.window();
    expectations.room = false;
    await arrives([a], hook, secret, 'i-20');
    await passes([a], claimWindowMs(2) + 60 * 60_000);
    expect(await a.arrivals.list()).toEqual([]);
    expect(held.frames.size).toBe(1);
    expect(await a.missed()).toEqual([expect.objectContaining({ label: 'the address Errors', why: expect.stringMatching(/still waiting/) })]);
    expect(a.sources.notesOf('shop')).toEqual([]);
    expect(a.told).toHaveLength(1);
    expectations.room = true;
    await passes([a], 2 * WAIT);
    expect(await a.service.runs.list()).toHaveLength(1);
    expect(await a.arrivals.list()).toHaveLength(1);
    expect(held.frames.size).toBe(0);
    expect(await a.missed()).toEqual([]);
    expect((await a.service.view()).noRoom).toBeUndefined();
    expect(a.told).toHaveLength(1);
  });

  it('past its window it is asked for at a slower pace, however often a pass runs', async () => {
    const { a, hook, secret } = await two();
    expectations.room = false;
    await arrives([a], hook, secret, 'i-21');
    await passes([a], claimWindowMs(2) + WAIT);
    const before = expectations.asked;
    for (let n = 0; n < 60; n++) {
      await a.pass('leave');
      await passes([a], 60_000);
    }
    expect(expectations.asked - before).toBeLessThanOrEqual(2 * 12);
    expect(expectations.asked - before).toBeGreaterThanOrEqual(12);
  });

  it('on two computers it is taken by one of them once, which alone deletes the frame, and each tells of it once', async () => {
    const { a, b, hook, secret } = await two();
    const deleted: string[] = [];
    for (const [name, c] of [['a', a], ['b', b]] as const) {
      await c.window();
      const real = c.link.deleteFrame.bind(c.link);
      c.link.deleteFrame = async (h, f) => { deleted.push(name); await real(h, f); };
    }
    expectations.room = false;
    await arrives([a, b], hook, secret, 'i-22');
    await passes([a, b], claimWindowMs(2) + 60 * 60_000);
    expect([a.told.length, b.told.length]).toEqual([1, 1]);
    expect(held.frames.size).toBe(1);
    expectations.room = true;
    await passes([a, b], 3 * WAIT);
    const taken = [...await a.arrivals.list(), ...await b.arrivals.list()];
    expect(taken).toHaveLength(1);
    expect(deleted).toEqual([taken[0]!.machine === 'dev-a' ? 'a' : 'b']);
    expect((await a.service.runs.list()).length + (await b.service.runs.list()).length).toBe(1);
    expect(held.frames.size).toBe(0);
    // The account's sync brings the record to the other computer, whose list and kept wait then let it go.
    const [taker, other] = taken[0]!.machine === 'dev-a' ? [a, b] : [b, a];
    await other.arrivals.saveBook(await taker.arrivals.book(), await other.arrivals.book());
    expect([await a.missed(), await b.missed()]).toEqual([[], []]);
    expect(await other.db.getSetting('arrivals.waiting')).toBe('[]');
    expect([a.told.length, b.told.length]).toEqual([1, 1]);
  });

  it.each([['after it was told of', claimWindowMs(2) + 10 * 60_000], ['before its window ended', 10 * 60_000]])('over a restart %s it is told of once, and taken once when room returns', async (_when, before) => {
    const { a, hook, secret } = await two();
    await a.window();
    expectations.room = false;
    await arrives([a], hook, secret, 'i-23');
    await passes([a], before);
    await a.close();
    // Longer than the window with the computer off: its time ended with nobody there to be told.
    clock.t += 2 * claimWindowMs(2);
    const again = desk('dev-a', 'Studio', a.secrets, [], a.db);
    await again.window();
    await passes([again], claimWindowMs(2) + 60 * 60_000);
    expect(await again.missed()).toHaveLength(1);
    expect(held.frames.size).toBe(1);
    expect([...a.told, ...again.told]).toHaveLength(1);
    expectations.room = true;
    await passes([again], 2 * WAIT);
    expect(await again.service.runs.list()).toHaveLength(1);
    expect(held.frames.size).toBe(0);
    expect(await again.missed()).toEqual([]);
    // And nothing of it is kept for the next start.
    const last = desk('dev-a', 'Studio', a.secrets, [], a.db);
    expect(await last.missed()).toEqual([]);
    expect([...a.told, ...again.told]).toHaveLength(1);
  });

  it('a computer that takes no factory work keeps a frame whose announcement is owed, and takes it once it may', async () => {
    const { a, hook, secret } = await two();
    let takes = false;
    const off = desk('dev-a', 'Studio', a.secrets, [], a.db, () => takes);
    await off.window();
    expectations.room = false;
    await arrives([off], hook, secret, 'i-24');
    await passes([off], claimWindowMs(2) + 60 * 60_000);
    expect(off.told).toHaveLength(1);
    expect((await off.service.view()).noRoom).toEqual(['shop']);
    takes = true;
    await passes([off], WAIT);
    expect(await off.arrivals.list()).toEqual([]);
    expectations.room = true;
    await passes([off], 2 * WAIT);
    expect(await off.arrivals.list()).toHaveLength(1);
    expect(held.frames.size).toBe(0);
    expect(off.told).toHaveLength(1);
  });

  it('a first announcement the service never answered is still owed: the frame is taken once this computer may, with no restart', async () => {
    const { a, hook, secret } = await two();
    let takes = false;
    const off = desk('dev-a', 'Studio', a.secrets, [], a.db, () => takes);
    await off.window();
    expectations.down = true;
    await arrives([off], hook, secret, 'i-26');
    await passes([off], claimWindowMs(2) + 20 * 60_000);
    // Not for lack of room, so nothing says so.
    expect((await off.service.view()).noRoom).toBeUndefined();
    expect(off.told).toEqual([]);
    expectations.down = false;
    takes = true;
    await passes([off], 2 * WAIT);
    expect(await off.arrivals.list()).toHaveLength(1);
    expect(held.frames.size).toBe(0);
  });

  it('once the service answers, a frame another computer is to take is left to it', async () => {
    const { a, hook, secret } = await two();
    const off = desk('dev-a', 'Studio', a.secrets, [], a.db, () => false);
    expectations.down = true;
    await arrives([off], hook, secret, 'i-27');
    await passes([off], 2 * 60_000);
    expectations.down = false;
    await passes([off], 2 * 60_000);
    expect(expectations.announced.size).toBe(1);
    const asked = expectations.asked;
    await passes([off], 60 * 60_000);
    expect(expectations.asked).toBe(asked);
    expect(held.frames.size).toBe(1);
  });

  it('more than 200 frames waiting for room on a computer that may take none yet: every one is told of as late, and taken once it may', async () => {
    const { a, hook, secret } = await two();
    const more = await a.hooks.create('shop', { name: 'More', pin: { workflow: (await a.factories.inputs('shop'))[0]!.pin!.workflow, project: null }, dedupe: '/issue/id' });
    const second = (await a.hooks.state('shop')).find((h) => h.input === more.input)!.id;
    let takes = false;
    const off = desk('dev-a', 'Studio', a.secrets, [], a.db, () => takes);
    expectations.room = false;
    for (let n = 0; n < 201; n++) {
      const [to, by] = n < 150 ? [hook, secret] : [second, secretOf(more.address)];
      expect(held.receive(to, by, json, body(`n-${n}`), clock.t)).toBe(202);
    }
    await off.pass('leave');
    await passes([off], 60_000);
    clock.t += claimWindowMs(2);
    await passes([off], 2 * 60_000);
    expect((await off.intake.watched()).filter((w) => w.late)).toHaveLength(201);
    takes = true;
    expectations.room = true;
    for (let n = 0; n < 2; n++) {
      clock.t += WAIT;
      off.timers.advance(WAIT);
      await off.background.quiesce({ debounces: 'leave' });
    }
    expect(held.frames.size).toBe(0);
  }, 30_000); // it opens 201 sealed frames at every look, slow on a busy machine

  it('goes on waiting over a look that failed and a while without Kestrel Connect', async () => {
    const { a, hook, secret } = await two();
    await a.window();
    expectations.room = false;
    await arrives([a], hook, secret, 'i-25');
    await passes([a], claimWindowMs(2) + 10 * 60_000);
    const real = a.link.frames.bind(a.link);
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    a.link.frames = async () => { throw new Error('no answer'); };
    await passes([a], 10 * 60_000);
    expect(said).toHaveBeenCalled();
    a.link.frames = real;
    said.mockRestore();
    expectations.down = true;
    await passes([a], 20 * 60_000);
    expectations.down = false;
    expect(await a.missed()).toHaveLength(1);
    expectations.room = true;
    await passes([a], 2 * WAIT);
    expect(await a.arrivals.list()).toHaveLength(1);
    expect(held.frames.size).toBe(0);
    expect(a.told).toHaveLength(1);
  });

  it('a wrong address secret is refused by the service and nothing arrives', async () => {
    const { a, hook } = await two();
    expect(held.receive(hook, 'not-the-secret-at-all-000000', json, body('i-1'))).toBe(404);
    await a.pass();
    expect(await a.service.runs.list()).toHaveLength(0);
  });

  it('a frame replayed starts nothing more', async () => {
    const { a, hook, secret } = await two();
    held.receive(hook, secret, json, body('i-1'), clock.t);
    await a.pass();
    held.receive(hook, secret, json, body('i-1'), clock.t);
    await a.pass();
    expect(await a.service.runs.list()).toHaveLength(1);
    expect(held.frames.size).toBe(0);
  });

  it('a flood for one issue is de-duplicated to one run', async () => {
    const { a, hook, secret } = await two();
    for (let n = 0; n < 25; n++) held.receive(hook, secret, json, body('i-7', { n }), clock.t);
    await a.pass();
    expect(await a.service.runs.list()).toHaveLength(1);
    expect(held.frames.size).toBe(0);
  });

  it('a bad signature is dropped and counted, never started, and a good one starts', async () => {
    const signing = ['sign', 'ing-secret-for-tests'].join('');
    const { a, input, hook, secret } = await two({ signature: 'X-Signature', signing });
    const raw = body('i-2');
    held.receive(hook, secret, [...json, ['X-Signature', `sha256=${'0'.repeat(64)}`]], raw, clock.t);
    held.receive(hook, secret, json, body('i-3'), clock.t);
    await a.pass();
    expect(await a.service.runs.list()).toHaveLength(0);
    expect(a.source.counts('shop', input)).toEqual({ dropped: { badSignature: 1, unsigned: 1 } });
    expect(held.frames.size).toBe(0);
    const mac = createHmac('sha256', signing).update(raw).digest('hex');
    held.receive(hook, secret, [...json, ['X-Signature', `sha256=${mac}`]], raw, clock.t);
    await a.pass();
    expect(await a.service.runs.list()).toHaveLength(1);
  });

  it('a computer without the signing secret leaves a signed frame for one that has it', async () => {
    const signing = ['sign', 'ing-secret-for-tests'].join('');
    const { a, b, hook, secret } = await two({ signature: 'X-Signature', signing });
    const raw = body('i-4');
    held.receive(hook, secret, [...json, ['X-Signature', createHmac('sha256', signing).update(raw).digest('hex')]], raw, clock.t);
    await b.pass();
    expect(held.frames.size).toBe(1);
    await a.pass();
    expect(await a.service.runs.list()).toHaveLength(1);
  });

  it('a frame left for want of the signing secret is taken by the same computer once it has the secret, without a restart', async () => {
    const signing = ['sign', 'ing-secret-for-tests'].join('');
    const { a, b, hook, secret } = await two({ signature: 'X-Signature', signing });
    const raw = body('i-5');
    held.receive(hook, secret, [...json, ['X-Signature', createHmac('sha256', signing).update(raw).digest('hex')]], raw, clock.t);
    await b.pass();
    expect(held.frames.size).toBe(1);
    expect(await b.service.runs.list()).toEqual([]);
    // The secret reaches this computer too: its next looks read the frame again.
    await b.secrets.write(await a.secrets.read());
    await b.pass('leave');
    clock.t += JOB_STAGGER_MS;
    await b.pass();
    expect(await b.service.runs.list()).toHaveLength(1);
    expect(held.frames.size).toBe(0);
  });

  it('pasting the signing secret in the address’s settings takes the frames that waited for it, with no pass asked for', async () => {
    const signing = ['sign', 'ing-secret-for-tests'].join('');
    const { a, input, hook, secret } = await two({ signature: 'X-Signature', signing });
    // The header stays and this computer holds no signing secret: a signed frame waits.
    await a.hooks.configure('shop', input, { signing: null });
    const raw = body('i-6');
    held.receive(hook, secret, [...json, ['X-Signature', createHmac('sha256', signing).update(raw).digest('hex')]], raw, clock.t);
    await a.pass();
    expect(held.frames.size).toBe(1);
    expect(await a.service.runs.list()).toEqual([]);
    // Only the settings route's own function is called: the watcher is told by it.
    await a.hooks.configure('shop', input, { signing });
    await a.background.quiesce();
    expect(await a.service.runs.list()).toHaveLength(1);
    expect(held.frames.size).toBe(0);
  });

  it('takes the signature option and the de-duplication field after the fact, the secret only in the sealed store', async () => {
    const signing = ['sign', 'ing-secret-for-tests'].join('');
    const { a, input, hook, secret } = await two();
    await expect(a.hooks.configure('shop', input, { signature: 'X-Signature' })).rejects.toThrow("Paste the sender's signing secret");
    await expect(a.hooks.configure('shop', input, { signature: 'not a header', signing })).rejects.toThrow('letters, digits and dashes');
    await a.hooks.configure('shop', input, { signature: 'X-Signature', signing, dedupe: '/event/id' });
    expect((await a.factories.inputs('shop'))[0]!.spec).toMatchObject({ signature: 'X-Signature', dedupe: '/event/id' });
    expect(JSON.stringify(await a.factories.book.book())).not.toContain(signing);
    expect((await a.secrets.read())[hook]?.signing).toBe(signing);
    expect((await a.hooks.state('shop'))[0]).toMatchObject({ signature: 'X-Signature', signing: true, dedupe: '/event/id' });
    const raw = Buffer.from(JSON.stringify({ event: { id: 'e-1' } }), 'utf8');
    held.receive(hook, secret, [...json, ['X-Signature', createHmac('sha256', signing).update(raw).digest('hex')]], raw, clock.t);
    await a.pass();
    expect(await a.service.runs.list()).toHaveLength(1);
    // Cleared here: the header stays, and this computer holds no secret for it.
    await a.hooks.configure('shop', input, { signing: null });
    expect((await a.hooks.state('shop'))[0]).toMatchObject({ signature: 'X-Signature', signing: false });
    await a.hooks.configure('shop', input, { signature: null, dedupe: null });
    expect((await a.hooks.state('shop'))[0]).toMatchObject({ signature: null, dedupe: null });
  });

  it('is refused when pinned to a project kept off Kestrel Connect, or when every project of the factory is, with the reason', async () => {
    const off = desk('dev-a', 'Studio', memoryHookSecrets(), [REPO]);
    await off.factories.create({ name: 'Shop', projects: [REPO] });
    const { id } = await off.service.save(null, shipping, 'shop');
    await expect(off.hooks.create('shop', { name: 'Errors', pin: { workflow: id, project: REPO } })).rejects.toThrow(new Refused(hookKeptOffRefusal('App')));
    // A pin that names no project still goes where its workflow is tied: that project being kept off refuses it too.
    const { id: tied } = await off.service.save(null, { ...shipping, name: 'Tied', project: REPO }, 'shop');
    await expect(off.hooks.create('shop', { name: 'Tied errors', pin: { workflow: tied, project: null } })).rejects.toThrow(new Refused(hookKeptOffRefusal('App')));
    await expect(off.hooks.create('shop', { name: 'Inbox' })).rejects.toThrow(new Refused(ALL_KEPT_OFF));
    expect(held.hooksHeld.size).toBe(0);
    expect(await off.factories.inputs('shop')).toEqual([]);
  });

  it('in a factory with a kept-off project and one that is not, refuses a pin that names its workflow by name and no project', async () => {
    const mixed = desk('dev-a', 'Studio', memoryHookSecrets(), [REPO]);
    await mixed.factories.create({ name: 'Shop', projects: [REPO, OTHER] });
    const { id } = await mixed.service.save(null, shipping, 'shop');
    // A project sent as an empty string is stored as none, so it is checked as none too.
    for (const project of [null, '']) {
      for (const workflow of [id, 'Triage', 'triage']) {
        await expect(mixed.hooks.create('shop', { name: 'Errors', pin: { workflow, project } })).rejects.toThrow(new Refused(hookKeptOffRefusal('App')));
      }
    }
    expect(held.hooksHeld.size).toBe(0);
    expect(await mixed.factories.inputs('shop')).toEqual([]);
    // Changing an address that goes to the foreman so that it names that workflow is refused the same way.
    const open = await mixed.hooks.create('shop', { name: 'Inbox' });
    for (const project of [null, '']) await expect(mixed.hooks.configure('shop', open.input, { pin: { workflow: 'triage', project } })).rejects.toThrow(new Refused(hookKeptOffRefusal('App')));
  });

  it('drops a frame for an address whose workflow’s project was kept off after it was made, though its pin names no project', async () => {
    const kept: string[] = [];
    const d = desk('dev-a', 'Studio', memoryHookSecrets(), kept);
    await d.factories.create({ name: 'Shop', projects: [REPO] });
    const { id } = await d.service.save(null, shipping, 'shop');
    const made = await d.hooks.create('shop', { name: 'Errors', pin: { workflow: id, project: null } });
    await d.service.setSwitch('hook', true);
    const state = (await d.hooks.state('shop'))[0]!;
    kept.push(REPO);
    held.receive(state.id, secretOf(made.address), json, body('i-1'), clock.t);
    await d.pass();
    expect(await d.service.runs.list()).toEqual([]);
    expect(d.source.counts('shop', made.input).dropped.keptOff).toBe(1);
  });

  it('a factory has many addresses, each its own; one frame per address goes its own way, and removing one leaves the other', async () => {
    const { a, id, input, hook, secret } = await two();
    const { id: other } = await a.service.save(null, { ...shipping, name: 'Other' }, 'shop');
    clock.t += 1; // Inputs created in the same millisecond are ordered by name.
    const second = await a.hooks.create('shop', { name: 'Billing', pin: { workflow: other, project: null } });
    await expect(a.hooks.create('shop', { name: 'billing' })).rejects.toThrow('Billing');
    const states = await a.hooks.state('shop');
    expect(states.map((h) => h.name)).toEqual(['Errors', 'Billing']);
    const hook2 = states.find((h) => h.input === second.input)!.id;
    expect(hook2).not.toBe(hook);
    held.receive(hook, secret, json, body('i-1'), clock.t);
    held.receive(hook2, secretOf(second.address), json, body('i-1'), clock.t);
    await a.pass();
    const runs = await a.service.runs.list();
    expect(runs.map((r) => r.workflow.id).sort()).toEqual([id, other].sort());
    expect((await a.arrivals.list()).map((r) => r.source.name).sort()).toEqual(['Billing', 'Errors']);
    await a.hooks.remove('shop', input);
    expect([...held.hooksHeld.keys()]).toEqual([hook2]);
    expect(Object.keys(await a.secrets.read())).toEqual([hook2]);
    expect((await a.factories.inputs('shop')).map((i) => i.name)).toEqual(['Billing']);
  });

  it('is refused past the number of addresses the service keeps for an account, the number read from its config', async () => {
    const { a } = await two();
    held.hooksPerAccount = 1;
    await expect(a.hooks.create('shop', { name: 'Billing' })).rejects.toThrow(new Refused(hooksFullRefusal(1)));
    expect(held.hooksHeld.size).toBe(1);
    expect((await a.factories.inputs('shop')).map((i) => i.name)).toEqual(['Errors']);
  });

  it('replaces and clears the signing secret from another computer, sealed to the one that holds the address (one account, one view)', async () => {
    const a = desk('dev-a', 'Studio');
    await a.factories.create({ name: 'Shop', projects: [REPO] });
    const address = async (hook: string, secret: string) => `https://connect.example.test/h/${hook}/${secret}`;
    const studio = new FactoryHooks({ factories: a.factories, link: a.link, secrets: a.secrets, address, limit: async () => null, keptOff: async () => null, workflowProject: async () => null, me: () => 'dev-a' });
    const made = await studio.create('shop', { name: 'Support inbox' });
    // The Studio's funnel answers `hook.signing` with its own hooks; the Worker's asks it by name through a port to it.
    const atStudio = new HeldFunnel({ port: () => null });
    registerComputers(atStudio, () => 'dev-a');
    registerHookOps(atStudio, { here: () => 'Studio', hooks: () => studio });
    const asked: string[] = [];
    const atWorker = new HeldFunnel({ port: () => ({ ask: async (machine, op, args) => { asked.push(`${machine} ${op}`); try { return { ok: true, result: await atStudio.receive(op, args as never, 'dev-b') }; } catch (error) { return { ok: false, reached: true, reason: (error as Error).message }; } } }) });
    // The Worker sees the same factory (the account's), and holds none of the address's secrets.
    const worker = new FactoryHooks({ factories: a.factories, link: a.link, secrets: memoryHookSecrets(), address, limit: async () => null, keptOff: async () => null, workflowProject: async () => null, me: () => 'dev-b', signingThere: (machine, factoryId, inputId, signing) => atWorker.perform('hook.signing', { factoryId, inputId, signing }, { at: machine }) });
    // Every computer registers the same handler, as the runtime does.
    registerComputers(atWorker, () => 'dev-b');
    registerHookOps(atWorker, { here: () => 'Worker', hooks: () => worker });
    expect((await worker.state('shop'))[0]).toMatchObject({ heldOn: 'dev-a', address: false });

    await worker.configure('shop', made.input, { signature: 'X-Signature', signing: 'whsec-new' });
    expect(asked).toEqual(['dev-a hook.signing']);
    const book = await a.secrets.read();
    expect(Object.values(book)[0]).toMatchObject({ signing: 'whsec-new' });
    expect((await studio.state('shop'))[0]).toMatchObject({ signature: 'X-Signature', signing: true });

    await worker.configure('shop', made.input, { signature: null, signing: null });
    expect(Object.values(await a.secrets.read())[0]).toMatchObject({ signing: null });
    // A computer that holds nothing and is named by none is refused in words, and asks no one.
    await expect(new FactoryHooks({ factories: a.factories, link: a.link, secrets: memoryHookSecrets(), address, limit: async () => null, keptOff: async () => null, workflowProject: async () => null, me: () => 'dev-a' }).configure('shop', made.input, { signing: 'x' })).rejects.toThrow('does not hold');
    expect(asked).toHaveLength(2);
  });

  it('an address made before heldOn becomes controllable from another computer once its holder backfills, without Replace', async () => {
    const a = desk('dev-a', 'Studio');
    await a.factories.create({ name: 'Shop', projects: [REPO] });
    const address = async (hook: string, secret: string) => `https://connect.example.test/h/${hook}/${secret}`;
    const base = { factories: a.factories, link: a.link, address, limit: async () => null, keptOff: async () => null, workflowProject: async () => null };
    // Made by a Kestrel from before: no computer is named as its holder.
    const made = await new FactoryHooks({ ...base, secrets: a.secrets }).create('shop', { name: 'Support inbox' });
    expect((await a.factories.inputs('shop'))[0]!.spec).not.toHaveProperty('heldOn');
    const marks = new Map<string, string>();
    const backfillMark = { get: async () => marks.get('m') ?? null, put: async (v: string) => void marks.set('m', v) };
    let me: string | null = null;
    const studio = new FactoryHooks({ ...base, secrets: a.secrets, me: () => me, backfillMark });
    // No account id yet: it waits, marks nothing, and is tried again.
    expect(await studio.backfillHeldOn()).toBeNull();
    expect(marks.size).toBe(0);
    me = 'dev-a';
    expect(await studio.backfillHeldOn()).toBe(1);
    expect(marks.get('m')).toBe(HELD_ON_BACKFILL);
    // Once per version: a second run names nothing more.
    expect(await studio.backfillHeldOn()).toBe(0);

    const atStudio = new HeldFunnel({ port: () => null });
    registerComputers(atStudio, () => 'dev-a');
    registerHookOps(atStudio, { here: () => 'Studio', hooks: () => studio });
    const atWorker = new HeldFunnel({ port: () => ({ ask: async (_m, op, args) => ({ ok: true, result: await atStudio.receive(op, args as never, 'dev-b') }) }) });
    const worker = new FactoryHooks({ ...base, secrets: memoryHookSecrets(), me: () => 'dev-b', signingThere: (machine, factoryId, inputId, signing) => atWorker.perform('hook.signing', { factoryId, inputId, signing }, { at: machine }) });
    registerComputers(atWorker, () => 'dev-b');
    registerHookOps(atWorker, { here: () => 'Worker', hooks: () => worker });
    // A computer that does not hold the secret names nobody: the backfill is only the holder's.
    expect(await worker.state('shop')).toMatchObject([{ heldOn: 'dev-a' }]);
    await worker.configure('shop', made.input, { signing: 'whsec-late' });
    expect(Object.values(await a.secrets.read())[0]).toMatchObject({ signing: 'whsec-late' });
  });

  it('is refused with the reason, not an internal error, when Kestrel Connect is not connected', async () => {
    const a = desk('dev-a', 'Studio');
    await a.factories.create({ name: 'Shop', projects: [REPO] });
    const offline = new FactoryHooks({ factories: a.factories, link: new HookLink({ link: () => null, keyFor: () => adk }), secrets: memoryHookSecrets(), address: async (hook, secret) => `https://connect.example.test/h/${hook}/${secret}`, limit: async () => null, keptOff: async () => null, workflowProject: async () => null });
    const made = offline.create('shop', { name: 'Support inbox' });
    await expect(made).rejects.toBeInstanceOf(Refused);
    await expect(made).rejects.toThrow(/Kestrel Connect/);
    expect((await a.factories.inputs('shop')).map((i) => i.name)).toEqual([]);
  });

  it('what arrives at an address that pins no workflow is recorded for the foreman and starts nothing', async () => {
    const { a } = await two();
    const inbox = await a.hooks.create('shop', { name: 'Inbox' });
    const hook2 = (await a.hooks.state('shop')).find((h) => h.input === inbox.input)!.id;
    held.receive(hook2, secretOf(inbox.address), json, body('i-9'), clock.t);
    await a.pass();
    expect(await a.service.runs.list()).toEqual([]);
    expect(await a.arrivals.list()).toEqual([expect.objectContaining({ decision: 'pending', source: expect.objectContaining({ name: 'Inbox' }) })]);
  });

  it('rotates one address, and removes it with what waits in it', async () => {
    const { a, input, hook, secret } = await two();
    const { address } = await a.hooks.rotate('shop', input);
    expect(address).not.toContain(secret);
    expect(held.receive(hook, secret, json, body('i-1'))).toBe(404);
    held.receive(hook, secretOf(address), json, body('i-1'));
    await a.hooks.remove('shop', input);
    expect(held.hooksHeld.size).toBe(0);
    expect(held.frames.size).toBe(0);
    expect(await a.secrets.read()).toEqual({});
    expect(await a.factories.inputs('shop')).toEqual([]);
  });
  /** The inputs' routes as the server answers them, for one desk. */
  const route = (d: ReturnType<typeof desk>, parts: string[], method: string, b: Record<string, unknown>) =>
    factoriesRoute(['api', 'factories', ...parts], method, async () => b, d.factories, { hooks: d.hooks, counts: () => ({ dropped: {} }) as never, notes: () => [] });

  it('keeps an address\'s saved answers when it is renamed through the route with the same pin, and takes new ones checked', async () => {
    const a = desk('dev-a', 'Studio');
    await a.factories.create({ name: 'Shop', projects: [REPO] });
    const { id } = await a.service.save(null, { ...shipping, options: [{ id: 'area', label: 'Area', kind: 'text', required: true }] }, 'shop');
    const made = await a.hooks.create('shop', { name: 'Errors', pin: { workflow: id, project: null, options: { area: 'checkout' } } });
    // The window sends the pin it shows, without the answers: they stay.
    await route(a, ['shop', 'hooks', made.input], 'PUT', { name: 'Checkout errors', pin: { workflow: id, project: null } });
    expect((await a.factories.inputs('shop'))[0]).toMatchObject({ name: 'Checkout errors', pin: { workflow: id, options: { area: 'checkout' } } });
    // Answers the route is given travel with the pin.
    await route(a, ['shop', 'hooks', made.input], 'PUT', { pin: { workflow: id, project: null, options: { area: 'billing' } } });
    expect((await a.factories.inputs('shop'))[0]!.pin?.options).toEqual({ area: 'billing' });
  });

  it('switches an input on or off by the route alone: its other fields as they are now, even when its workflow was deleted', async () => {
    const a = desk('dev-a', 'Studio');
    await a.factories.create({ name: 'Shop', projects: [REPO] });
    const { id } = await a.service.save(null, shipping, 'shop');
    const spec = { kind: 'schedule', schedule: { rule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', zone: 'Europe/London', from: '2026-12-11T09:00' }, text: 'Look.' };
    const input = await a.factories.saveInput('shop', null, { name: 'Nightly', on: true, pin: { workflow: id, project: null }, spec });
    // Another window renames it meanwhile: the switch keeps that.
    await a.factories.saveInput('shop', input.id, { name: 'Nightly look', on: true, pin: { workflow: id, project: null }, spec });
    await route(a, ['shop', 'inputs', input.id], 'PATCH', { on: false });
    expect((await a.factories.inputs('shop'))[0]).toMatchObject({ name: 'Nightly look', on: false });
    await a.service.delete(id);
    await route(a, ['shop', 'inputs', input.id], 'PATCH', { on: true });
    expect((await a.factories.inputs('shop'))[0]).toMatchObject({ on: true, pin: { workflow: id } });
    await expect(route(a, ['shop', 'inputs', input.id], 'PATCH', {})).rejects.toThrow('Say whether the input is on.');
  });
});
