// The account at Kestrel Connect's limit (docs/designs/scheduled-jobs.md, section 5): a due run waits for room without
// starting, runs once when room returns, and is recorded and told once when its window passes, on one computer or
// several, with a service that has one limit and with one that has an allowance each for upcoming and active runs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeFields } from '@kestrel/agent-contract/sidebar';
import { nowRunId } from '@kestrel/agent-contract/workflows';
import { bookWithChange, bookWithNew, jobOf, notificationsOf, travelling, DEFAULT_NOTIFY, NOTHING_SEEN, type JobFields, type NotifyNow } from '@kestrel/factories';
import { Background } from '../background/registry.ts';
import { manualTimers } from '../background/runner.ts';
import { FakeService } from '../connect/link/connect-fakes.ts';
import { JobExpectations, JobVerdicts } from '../connect/link/job-expectations.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { JobsBook } from './book.ts';
import { JobsScheduler, type PreparedRun } from './scheduler.ts';
import { JobsService } from './service.ts';
import { startJobs } from './start.ts';
import { SessionRuntime } from '../runtime.ts';
import { Workspace } from '../workspace.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hour = 3_600_000;
const minute = 60_000;
const start = Date.parse('2026-01-01T03:00Z');
const occurrence = String(start / minute);
const fields: JobFields = {
  def: { name: 'Check the build', project: 'example.org/team/project', prompt: 'Summarize the build.', agent: 'codex', model: 'default', timeoutMinutes: 30, needs: [], check: null },
  schedule: { rule: 'FREQ=HOURLY', zone: 'UTC', from: '2026-01-01T03:00' }, on: [], paused: false,
};
type Room = FakeService['held']['expectationRoom'];
const SERVICES: [string, Room, Room][] = [
  ['one limit', 0, 100],
  ['two allowances', { upcoming: 0, active: 0 }, { upcoming: 100, active: 100 }],
];

/** Computers of one account on one service, each with its own book; the first `on` of them run the job. */
async function account(count: number, on: number, full: Room) {
  const timers = manualTimers(start - minute);
  const service = new FakeService();
  service.held.generation = 1;
  service.held.expectationNow = timers.now;
  service.held.expectationRoom = full;
  const key = { idKey: Buffer.alloc(32, 1), adk: Buffer.alloc(32, 2), generation: 1 };
  const net = { down: false };
  const ids = await Promise.all(Array.from({ length: count }, async (_, n) => (await service.registerDevice('token', `Computer ${n}`)).id));
  const desks = ids.map((id) => {
    const db = memoryPersistence();
    const book = new JobsBook(db, timers.now);
    const background = new Background();
    const claims = new JobExpectations(() => ({ key, device: id, name: id, call: async (method, path, body) => { if (net.down) throw new Error('fetch failed'); return service.call('token', id, method, path, body); } }), timers.now);
    const verdicts = new JobVerdicts(claims, timers.now);
    const jobs = new JobsService(book, () => id, timers.now);
    jobs.verdict = (job, occ) => verdicts.get(job, occ);
    const start_ = vi.fn(async () => {});
    const prepare = vi.fn(async (): Promise<PreparedRun> => ({ start: start_, settled: { outcome: 'ok', summary: 'Done.' } }));
    const open = () => {
      const scheduler = new JobsScheduler({
        book, timers, registry: background, machine: () => ({ id, account: true }), keptOff: async () => [], claims,
        sessions: async () => [], prepare, stop: async () => {}, onSessionsChange: () => () => {},
      });
      jobs.room = (job) => scheduler.roomOf(job);
      jobs.runHere = (job, runId) => scheduler.testRun(job, runId);
      return scheduler;
    };
    return { id, book, background, verdicts, jobs, prepare, open, scheduler: null as JobsScheduler | null };
  });
  const settle = async () => { for (const d of desks) await d.background.quiesce(); };
  /** Every computer's book reaches the others, as the account's sync carries it, and each reads the service's verdicts. */
  const sync = async () => {
    const sent = await Promise.all(desks.map(async (d) => travelling(await d.book.book(), { me: d.id, keptOff: [] })));
    for (const d of desks) {
      const merged = mergeFields([await d.book.book(), ...sent]);
      await d.book.change(() => ({ book: merged, answer: undefined }));
      await d.verdicts.read();
    }
    await settle();
  };
  const made = bookWithNew({}, 'example', { at: start - hour, by: ids[0]! }, { ...fields, on: ids.slice(0, on) }, start - hour);
  for (const d of desks) {
    await d.book.change(() => ({ book: made, answer: undefined }));
    d.scheduler = d.open();
  }
  await settle();
  const pass = async (ms: number, step = 30_000) => {
    for (let gone = 0; gone < ms; gone += step) { timers.advance(Math.min(step, ms - gone)); await settle(); }
  };
  const runs = async () => Promise.all(desks.map(async (d) => jobOf(await d.book.book(), 'example')!.runs));
  const started = () => desks.reduce((n, d) => n + d.prepare.mock.calls.length, 0);
  const row = async (n: number) => (await desks[n]!.jobs.view())[0]!;
  return { key, net, service, timers, desks, settle, sync, pass, runs, started, row, close: async () => { for (const d of desks) await d.scheduler?.close(); } };
}

const NOW: NotifyNow = { sessions: [], pullRequests: new Map(), links: [], reviewRequests: { requests: [], unread: [], alreadyWaiting: [] }, tickets: { tickets: [], unread: [], sources: [], settings: {} } } as unknown as NotifyNow;
const AWAY = { focused: false, openSessionId: null };

describe.each(SERVICES)('the account at the limit of a service with %s', (_name, full, roomy) => {
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { logged = vi.spyOn(console, 'error').mockImplementation(() => undefined); });
  afterEach(() => {
    // Nothing of it is written to the log, on any pass.
    expect(logged.mock.calls).toEqual([]);
    logged.mockRestore();
  });

  it.each([[1, 1], [3, 2]])('%i computers, the job on %i: nothing starts, and the missed run is recorded and told once with the reason', async (count, on) => {
    const a = await account(count, on, full);
    try {
      expect((await a.row(0)).room).toBe('next');
      let seen = notificationsOf(NOTHING_SEEN, { ...NOW, jobs: await a.desks[0]!.jobs.view() }, DEFAULT_NOTIFY, AWAY).seen;
      await a.pass(10 * minute);
      expect(a.started()).toBe(0);
      expect((await a.runs()).flat()).toEqual([]);
      for (let n = 0; n < count; n++) expect((await a.row(n)).room).toBe('due');
      await a.pass(25 * minute);
      await a.sync();
      await a.sync();
      const held = await a.runs();
      for (const runs of held) {
        expect(runs).toHaveLength(1);
        expect(runs[0]).toEqual({ occurrence, end: { outcome: 'missed', at: start + hour / 2, summary: expect.stringMatching(/no room/) } });
        expect(runs).toEqual(held[0]);
      }
      const events: string[] = [];
      for (let look = 0; look < 3; look++) {
        const next = notificationsOf(seen, { ...NOW, jobs: await a.desks[0]!.jobs.view() }, DEFAULT_NOTIFY, AWAY);
        events.push(...next.events.map((e) => `${e.kind}: ${e.body}`));
        seen = next.seen;
        await a.pass(minute);
        await a.sync();
      }
      expect(events).toEqual([expect.stringMatching(/^job: .*no room/)]);
      expect((await a.row(0)).failure).toMatch(/no room/);
      expect((await a.row(0)).runRows).toMatchObject([{ occurrence, outcome: 'missed', computer: null }]);
      expect(a.started()).toBe(0);
    } finally { await a.close(); }
  });

  it.each([[1, 1], [2, 2]])('%i computers: a due run starts once, soon after room returns', async (count, on) => {
    const a = await account(count, on, full);
    try {
      await a.pass(5 * minute);
      expect(a.started()).toBe(0);
      a.service.held.expectationRoom = roomy;
      await a.pass(minute);
      expect(a.started()).toBe(1);
      await a.sync();
      await a.pass(40 * minute);
      await a.sync();
      expect((await a.runs())[0]).toMatchObject([{ occurrence, end: { outcome: 'ok' } }]);
      for (let n = 0; n < count; n++) expect((await a.row(n)).room).toBeUndefined();
      expect(a.started()).toBe(1);
    } finally { await a.close(); }
  });

  it('a computer that has not heard of the run asks the service before it calls the run missed', async () => {
    const a = await account(3, 2, full);
    try {
      await a.pass(5 * minute);
      a.service.held.expectationRoom = roomy;
      await a.pass(40 * minute);
      const held = await a.runs();
      expect(held.map((runs) => runs.length).sort()).toEqual([0, 0, 1]);
      expect(held.flat()).toMatchObject([{ occurrence, claim: {}, end: { outcome: 'ok' } }]);
    } finally { await a.close(); }
  });

  it('room that returns only after the window leaves one record, and the service tells of it', async () => {
    const a = await account(2, 2, full);
    try {
      await a.pass(31 * minute);
      a.service.held.expectationRoom = roomy;
      await a.pass(6 * minute);
      await a.sync();
      await a.sync();
      expect(a.started()).toBe(0);
      const [one, two] = await a.runs();
      expect(one).toMatchObject([{ occurrence, end: { outcome: 'failed', summary: expect.stringMatching(/no room/) } }]);
      expect(two).toEqual(one);
      expect(a.service.held.expectationPushes).toHaveLength(1);
      // The service told of it, so no computer tells of it again by itself.
      expect((await a.row(0)).localFailures).toEqual([]);
    } finally { await a.close(); }
  });

  it('a run its computers were not there to take is told by another computer, without blaming room there was', async () => {
    const a = await account(3, 2, full);
    try {
      for (const d of a.desks.slice(0, 2)) await d.scheduler!.close();
      await a.pass(2 * minute);
      a.service.held.expectationRoom = roomy;
      await a.pass(32 * minute);
      expect((await a.runs())[2]).toMatchObject([{ occurrence, end: { outcome: 'failed', summary: 'No computer took it before its time had passed.' } }]);
      expect(a.service.held.expectationPushes).toHaveLength(1);
    } finally { await a.close(); }
  });

  it('a computer restarted after the window still records what had no room', async () => {
    const a = await account(1, 1, full);
    try {
      await a.pass(10 * minute);
      await a.close();
      a.timers.advance(2 * hour);
      a.desks[0]!.scheduler = a.desks[0]!.open();
      await a.settle();
      expect((await a.runs())[0]!.find((run) => run.occurrence === occurrence)?.end).toMatchObject({ outcome: 'missed', summary: expect.stringMatching(/no room/) });
    } finally { await a.close(); }
  });

  it.each([[1, 1], [2, 2]])('%i computers: a key change before the last claim does not lose the run that waited', async (count, on) => {
    const a = await account(count, on, full);
    try {
      await a.pass(5 * minute);
      // The service has the new key; the computers do not yet, so each claim is refused without a word on the run.
      a.service.held.generation = 2;
      await a.pass(27 * minute);
      expect((await a.runs()).flat()).toEqual([]);
      for (let n = 0; n < count; n++) expect((await a.row(n)).room).toBe('due');
      a.key.generation = 2;
      await a.pass(minute);
      await a.sync();
      await a.sync();
      for (const runs of await a.runs()) expect(runs).toEqual([{ occurrence, end: { outcome: 'missed', at: start + hour / 2, summary: expect.stringMatching(/no room/) } }]);
      expect(a.started()).toBe(0);
    } finally { await a.close(); }
  });

  it.each([[1, 1], [2, 2]])('%i computers: a run that waited through a key change starts once when there is room', async (count, on) => {
    const a = await account(count, on, full);
    try {
      await a.pass(5 * minute);
      a.service.held.generation = 2;
      a.service.held.expectationRoom = roomy;
      await a.pass(2 * minute);
      expect(a.started()).toBe(0);
      for (let n = 0; n < count; n++) expect((await a.row(n)).room).toBe('due');
      a.key.generation = 2;
      await a.pass(minute);
      expect(a.started()).toBe(1);
      expect((await a.row(0)).room).toBeUndefined();
    } finally { await a.close(); }
  });

  it('a job disabled while it waits is let go: nothing is recorded, and the notice goes', async () => {
    const a = await account(2, 2, full);
    try {
      await a.pass(5 * minute);
      for (const d of a.desks) await d.jobs.pause('example');
      await a.settle();
      expect((await a.row(0)).room).toBeUndefined();
      await a.pass(40 * minute);
      expect((await a.runs()).flat()).toEqual([]);
    } finally { await a.close(); }
  });

  it.each([[1, 1], [3, 2]])('%i computers, the job on %i: a run missed for lack of room is cleared for good, stays in the history, and is told once', async (count, on) => {
    const a = await account(count, on, full);
    try {
      const seen = await Promise.all(a.desks.map(async (d) => notificationsOf(NOTHING_SEEN, { ...NOW, jobs: await d.jobs.view() }, DEFAULT_NOTIFY, AWAY).seen));
      const told = a.desks.map((): string[] => []);
      const look = async () => {
        for (const [n, d] of a.desks.entries()) {
          const next = notificationsOf(seen[n]!, { ...NOW, jobs: await d.jobs.view() }, DEFAULT_NOTIFY, AWAY);
          told[n]!.push(...next.events.map((e) => e.body));
          seen[n] = next.seen;
        }
      };
      await a.pass(35 * minute);
      await a.sync();
      await a.sync();
      await look();
      const missed = await a.row(0);
      expect(missed).toMatchObject({ failedRun: occurrence, failedOn: null, failure: 'Check the build did not run.\nKestrel Connect had no room for another run on your account until its time had passed.' });

      await a.desks[0]!.jobs.clearFailure('example', missed.failedRun, missed.failedOn);
      await a.sync();
      await look();
      // Looked at again after more passes and a restart, before the next run is due.
      await a.pass(10 * minute);
      for (const d of a.desks) { await d.scheduler!.close(); d.scheduler = d.open(); }
      await a.settle();
      await a.pass(5 * minute);
      await a.sync();
      await look();
      for (let n = 0; n < count; n++) {
        expect(await a.row(n)).toMatchObject({ failedRun: null, failure: null });
        expect((await a.row(n)).runRows).toEqual([expect.objectContaining({ occurrence, outcome: 'missed', cleared: true })]);
      }
      expect(told).toEqual(a.desks.map(() => [expect.stringMatching(/no room/)]));

      // The next one missed is a failure of its own.
      await a.pass(hour);
      await a.sync();
      expect((await a.row(0)).failedRun).toBe(String((start + hour) / minute));
    } finally { await a.close(); }
  });

  it('Run now is refused in words that fit a run, and leaves nothing behind', async () => {
    const a = await account(1, 1, full);
    try {
      const refusal = await a.desks[0]!.jobs.action('example', 'job.run', { runId: nowRunId('one') }).catch((error: Error) => error.message);
      expect(refusal).toBe('Kestrel Connect has no room for another run on your account now. Try again once another run has finished.');
      expect(a.started()).toBe(0);
      expect((await a.row(0)).runRows).toEqual([]);
      expect((await a.row(0)).failure).toBeNull();
    } finally { await a.close(); }
  });

  it('a test run is refused with the reason', async () => {
    const a = await account(1, 1, full);
    try {
      await expect(a.desks[0]!.scheduler!.testRun('example', 'try')).rejects.toThrow(/no room/);
      expect(a.started()).toBe(0);
    } finally { await a.close(); }
  });
});

it.each([[1, 1], [2, 1], [2, 2]])('one limit, one slot freed: the run that waits takes it before any later one is announced (%i computers, the job on %i)', async (count, on) => {
  const a = await account(count, on, 0);
  try {
    // Another job, first in the list, whose next run is as eager for the slot.
    for (const d of a.desks) {
      const with2 = bookWithNew(await d.book.book(), 'another', { at: start, by: a.desks[0]!.id }, { ...fields, schedule: { ...fields.schedule, rule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' }, on: a.desks.slice(0, on).map((x) => x.id) }, start);
      await d.book.change(() => ({ book: with2, answer: undefined }));
    }
    await a.settle();
    await a.pass(5 * minute);
    expect(a.started()).toBe(0);
    a.service.held.expectationRoom = 1;
    await a.pass(2 * minute);
    expect(a.started()).toBe(1);
  } finally { await a.close(); }
});

it('two allowances: later runs are still announced while a due one waits for an active one', async () => {
  const a = await account(1, 1, { upcoming: 0, active: 0 });
  try {
    await a.pass(3 * minute);
    a.service.held.expectationRoom = { upcoming: 1, active: 0 };
    await a.pass(6 * minute);
    expect((await a.row(0)).room).toBe('due');
    expect((await a.desks[0]!.book.announcements(a.desks[0]!.id)).get('example')?.occ.at).toBe(start + hour);
  } finally { await a.close(); }
});

it('a schedule changed and changed back while announcements are held is announced again once there is room', async () => {
  const a = await account(1, 1, 0);
  const desk = a.desks[0]!;
  const at = (hourOfDay: number) => ({ ...fields.schedule, rule: `FREQ=DAILY;BYHOUR=${hourOfDay};BYMINUTE=0` });
  const change = async (work: Parameters<typeof desk.book.change<undefined>>[0]) => { await desk.book.change(work); await a.settle(); };
  const registered = async () => { await desk.verdicts.read(); return desk.verdicts.get('another', String((start + 6 * hour) / minute))?.state; };
  try {
    // One slot, which the other job's announcement takes; the hourly run then comes due and finds none.
    a.service.held.expectationRoom = 1;
    await change((book) => ({ book: bookWithNew(book, 'another', { at: start - minute, by: desk.id }, { ...fields, schedule: at(9), on: [desk.id] }, start - minute), answer: undefined }));
    expect(await registered()).toBe('open');
    a.service.held.expectationRoom = 0;
    await a.pass(3 * minute);
    expect(desk.scheduler!.roomOf('example')).toBe('due');
    await change((book, now) => ({ book: bookWithChange(book, 'another', { schedule: at(10) }, now), answer: undefined }));
    expect(await registered()).toBeUndefined();
    await change((book, now) => ({ book: bookWithChange(book, 'another', { schedule: at(9) }, now), answer: undefined }));
    a.service.held.expectationRoom = 100;
    await a.pass(6 * minute);
    expect(await registered()).toBe('open');
  } finally { await a.close(); }
});

it('a due run refused for room is asked for again after a request that failed, with nothing else to wake it', async () => {
  const a = await account(2, 2, 0);
  try {
    await a.pass(5 * minute);
    a.net.down = true;
    await a.pass(2 * minute);
    a.net.down = false;
    a.service.held.expectationRoom = 100;
    await a.pass(minute);
    expect(a.started()).toBe(1);
  } finally { await a.close(); }
});

it('an announcement refused for room is made again after a request that failed, with nothing else to wake it', async () => {
  const a = await account(1, 1, 0);
  try {
    await a.pass(34 * minute); // the first run is settled, and the next one's announcement waits
    expect((await a.row(0)).room).toBe('next');
    a.net.down = true;
    await a.pass(6 * minute);
    a.net.down = false;
    a.service.held.expectationRoom = 100;
    await a.pass(6 * minute);
    expect((await a.row(0)).room).toBeUndefined();
  } finally { await a.close(); }
});

it('an announced run is claimed and started though the account has filled since', async () => {
  const a = await account(2, 2, { upcoming: 100, active: 100 });
  try {
    a.service.held.expectationRoom = { upcoming: 0, active: 0 };
    await a.pass(2 * minute);
    expect(a.started()).toBe(1);
  } finally { await a.close(); }
});

it('verdicts that could not be read are read again by themselves, the failure logged once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kestrel-verdicts-test-'));
  const timers = manualTimers(start);
  const db = memoryPersistence();
  const workspace = new Workspace(db, timers.now);
  const runtime = new SessionRuntime(workspace, {}, join(root, 'server'));
  const service = new FakeService();
  service.held.generation = 1;
  service.held.expectationNow = timers.now;
  const device = await service.registerDevice('token', 'Worker');
  const key = { idKey: Buffer.alloc(32, 1), adk: Buffer.alloc(32, 2), generation: 1 };
  let down = true;
  let asked = 0;
  const claims = new JobExpectations(() => ({ key, device: device.id, name: device.name, call: async (method, path, body) => {
    if (method === 'GET') asked++;
    if (method === 'GET' && down) throw new Error('fetch failed');
    return service.call('token', device.id, method, path, body);
  } }), timers.now);
  await claims.claimArrival('f1', 'APP-12', 'Triage', 600);
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const jobs = startJobs(workspace, runtime, {
    deviceIdHere: () => device.id, currentKeptOff: async () => [], onChange: () => () => {},
    jobExpectations: () => claims, onJobNotice: () => () => {}, jobComputerName: () => 'Worker',
  } as never, true, { hostKind: 'app', hostPlatform: 'mac' }, timers);
  try {
    await workspace.background.quiesce();
    timers.advance(30_000);
    await workspace.background.quiesce();
    expect(asked).toBe(2);
    expect(logged.mock.calls).toEqual([['[kestrel] could not read job verdicts: fetch failed']]);
    expect(jobs.service.arrivalVerdict!('f1', 'APP-12')).toBeUndefined();
    down = false;
    timers.advance(60_000);
    await workspace.background.quiesce();
    expect(jobs.service.arrivalVerdict!('f1', 'APP-12')).toMatchObject({ state: 'held' });
  } finally {
    logged.mockRestore();
    await jobs.close();
    await db.close();
    await rm(root, { recursive: true, force: true });
  }
});
