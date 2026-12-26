import { JobExpectations } from '../connect/link/job-expectations.ts';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Background } from '../background/registry.ts';
import { manualTimers } from '../background/runner.ts';
import type { Session } from '@kestrel/agent-contract/core';
import { memoryPersistence } from '../persistence/memory.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import { Workspace } from '../workspace.ts';
import { createProject } from '../project-store.ts';
import { SessionRuntime } from '../runtime.ts';
import { COMPACTION, FakeAgents, until, whenQuiet } from '../test-agent.ts';
import { startJobs } from './start.ts';
import { bookWithChange, bookWithNew, bookWithRun, jobOf, kept, travelling, type JobFields } from '@kestrel/factories';
import { mergeFields } from '@kestrel/agent-contract/sidebar';
import { nextOccurrence, nowRunId, occurrencesOf, scheduleProblem } from '@kestrel/agent-contract/workflows';
import { jobStep } from '../shared/job-step.ts';
import { JobsBook } from './book.ts';
import { jobsRoute } from './routes.ts';
import { JobsScheduler, localClaims, JobSkipped, type PreparedRun } from './scheduler.ts';
import { JobsService } from './service.ts';

const hour = 3_600_000;
const start = Date.parse('2026-01-01T03:00Z');
const fields: JobFields = {
  def: { name: 'Check the build', project: 'example.org/team/project', prompt: 'Summarize the build.', agent: 'codex', model: 'default', timeoutMinutes: 30, needs: [], check: null },
  schedule: { rule: 'FREQ=HOURLY', zone: 'UTC', from: '2026-01-01T03:00' },
  on: ['one'],
  paused: false,
};
const book = () => bookWithNew({}, 'example', { at: start - hour, by: 'one' }, fields, start - hour);

describe('job fields and schedule', () => {
  it('merges independent edits and bounds run history', () => {
    const old = book();
    const paused = bookWithChange(old, 'example', { paused: true }, start);
    const moved = bookWithChange(old, 'example', { on: ['two'] }, start);
    let merged = mergeFields([paused, moved]);
    expect(jobOf(merged, 'example')).toMatchObject({ paused: true, on: ['two'] });
    for (let i = 0; i < 31; i++) merged = bookWithRun(merged, 'example', String(i), 'end', { at: i, outcome: 'ok', summary: 'Passed' }, start + i);
    expect(jobOf(merged, 'example')?.runs).toHaveLength(30);
    expect(merged['j|example|r|0|end']).toBeUndefined();
    expect(travelling(merged, { me: 'one', keptOff: [fields.def.project] })).toEqual({});
  });

  it('retains the last scheduled failure through more skips than fit in history', () => {
    let history = bookWithRun(book(), 'example', '1', 'end', { outcome: 'failed', summary: 'Check failed', at: 1 }, start);
    for (let i = 2; i <= 36; i++) history = bookWithRun(history, 'example', String(i), 'end', { outcome: 'skipped', summary: '', at: i }, start + i);
    const runs = jobOf(history, 'example')!.runs;
    expect(runs).toHaveLength(30);
    expect(runs[0]?.occurrence).toBe('36');
    expect(runs.at(-1)?.end?.summary).toBe('Check failed');
  });

  it('keeps the last run that did its work, not a missed or pre-flight decision, through a stretch of skips', () => {
    let history = bookWithRun(book(), 'example', '1', 'end', { outcome: 'ok', summary: 'Built', at: 1 }, start);
    history = bookWithRun(history, 'example', '2', 'end', { outcome: 'missed', summary: '', at: 2 }, start + 2);
    history = bookWithRun(history, 'example', '3', 'end', { outcome: 'preflight', summary: 'No git', at: 3 }, start + 3);
    for (let i = 4; i <= 40; i++) history = bookWithRun(history, 'example', String(i), 'end', { outcome: 'skipped', summary: '', at: i }, start + i);
    const runs = jobOf(history, 'example')!.runs;
    expect(runs).toHaveLength(30);
    expect(runs.at(-1)?.end).toMatchObject({ outcome: 'ok', summary: 'Built' });
    expect(history['j|example|r|1|end']).toBeDefined();
  });

  it('keeps key-shaped prompts local and assigns offline jobs to the device on sign-in', () => {
    const privacy = { me: 'one', keptOff: [] };
    const local = bookWithNew({}, 'offline', { at: start, by: 'local' }, { ...fields, on: ['local'] }, start);
    const adopted = kept(local, null, privacy, start + 1);
    expect(jobOf(adopted, 'offline')).toMatchObject({ head: { by: 'one' }, on: ['one'] });
    const secret = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
    const privateBook = bookWithChange(adopted, 'offline', { def: { ...fields.def, prompt: secret } }, start + 2);
    expect(travelling(privateBook, privacy)).toEqual({});
    expect(jobOf(kept(privateBook, null, privacy), 'offline')?.def.prompt).toBe(secret);
  });

  it('withdraws a job across computers and shares it again after the private edit is removed', () => {
    const privacy = { me: 'one', keptOff: [fields.def.project] };
    const withdrawn = kept(book(), null, privacy, start);
    expect(travelling(withdrawn, privacy)).toEqual({ 'jw|example': [start, 'one'] });
    const peer = { me: 'two', keptOff: [] };
    const dropped = kept(mergeFields([book(), travelling(withdrawn, privacy)]), null, peer, start);
    expect(jobOf(dropped, 'example')).toBeNull();
    const restored = travelling(kept(withdrawn, null, { ...privacy, keptOff: [] }, start + 1), { ...privacy, keptOff: [] });
    expect(jobOf(kept(mergeFields([dropped, restored]), null, peer, start + 1), 'example')?.id).toBe('example');
  });

  it('keeps daily wall time across the spring gap and chooses the first fall-back hour', () => {
    const daily = { ...fields.schedule, rule: 'FREQ=DAILY;BYHOUR=2;BYMINUTE=30', zone: 'America/New_York', from: '2026-03-07T02:30' };
    expect([...occurrencesOf(daily, Date.parse('2026-03-07'), Date.parse('2026-03-10'))].map((occ) => new Date(occ.at).toISOString())).toEqual([
      '2026-03-07T07:30:00.000Z', '2026-03-09T06:30:00.000Z',
    ]);
    const fall = { ...daily, rule: 'FREQ=DAILY;BYHOUR=1;BYMINUTE=30', from: '2026-11-01T01:30' };
    expect(nextOccurrence(fall, Date.parse('2026-11-01')).at).toBe(Date.parse('2026-11-01T05:30Z'));
    expect(scheduleProblem({ ...fall, from: '2026-02-30T01:30' })).toBe('Enter a valid start date and time.');
  });

  it('staggers secondary machines and fails closed when a multi-computer claim is unreachable', () => {
    const job = jobOf(book(), 'example')!;
    const multi = { ...job, on: ['one', 'two'] };
    const occ = { id: String(start / 60_000), at: start };
    expect(jobStep(multi, occ, 'two', start, true)).toBe('wait');
    expect(jobStep(multi, occ, 'two', start + 30_000, true)).toBe('claim');
    expect(jobStep(multi, occ, 'two', start + 30_000, true, 'unreachable')).toBe('wait');
    expect(jobStep(job, occ, 'one', start, true, 'unreachable')).toBe('run');
    expect(jobStep(job, occ, 'elsewhere', start + hour / 2 + 1, false)).toBe('missed');
  });
});

function fixture(account = false) {
  const timers = manualTimers(start - 60_000);
  const background = new Background();
  const storage = new JobsBook(memoryPersistence(), timers.now);
  const service = new JobsService(storage, () => 'one', timers.now);
  const sessions: Session[] = [];
  const claim = vi.fn(async () => 'unreachable' as const);
  const prepare = vi.fn(async (job, occ, id): Promise<PreparedRun> => ({ start: async () => {
    sessions.push({ id, jobRun: { job: job.id, occurrence: occ.id }, state: 'running', note: '' } as Session);
  } }));
  const stop = vi.fn(async () => {});
  const scheduler = new JobsScheduler({
    book: storage, timers, registry: background, machine: () => ({ id: 'one', account }), keptOff: async () => [],
    claims: { ...localClaims, claim }, sessions: async () => sessions, prepare, stop, onSessionsChange: () => () => {},
  });
  return { timers, background, service, storage, sessions, prepare, scheduler, claim, stop };
}

describe('jobs service and scheduler', () => {
  it('persists the job occurrence on the session through the SQLite facade', async () => {
    const db = sqlitePersistence();
    try {
      const workspace = new Workspace(db);
      const jobRun = { job: 'example', occurrence: String(start / 60_000) };
      const session = await workspace.addSession({ title: 'Job run', agent: 'codex', startedIn: null, jobRun });
      expect(await db.getSession(session.id)).toMatchObject({ jobRun });
    } finally {
      await db.close();
    }
  });

  it('validates edits, launches once, and records the report after the turn ends', async () => {
    const f = fixture();
    try {
      const created = await f.service.create({ ...fields });
      const id = created[0]!.id;
      await expect(f.service.edit(id, { on: [] })).rejects.toThrow('Choose one or more distinct computers.');
      await f.background.quiesce();
      expect(f.timers.pending()).toBe(1);
      f.timers.advance(60_000);
      await f.background.quiesce();
      const session = f.sessions[0]!;
      expect(await f.scheduler.report(session.id, { outcome: 'ok', summary: 'Passed' })).toBe(true);
      expect((await f.service.view())[0]?.runs[0]?.end).toBeUndefined();
      session.state = 'done';
      f.scheduler.kick();
      await f.background.quiesce();
      expect((await f.service.view())[0]?.runs[0]?.end).toMatchObject({ outcome: 'ok', summary: 'Passed' });
      expect(f.prepare).toHaveBeenCalledTimes(1);
      expect(await jobsRoute(['api', 'jobs', id, 'pause'], 'POST', async () => ({}), f.service)).toMatchObject({ body: [{ paused: true, nextRun: null }] });
    } finally {
      await f.scheduler.close();
    }
  });

  it('projects private placement, interval words and failed test rows for the jobs pages', async () => {
    const f = fixture();
    try {
      f.service.privateJob = async () => true;
      f.service.projectNames = async () => new Map([[fields.def.project, 'Example project']]);
      const { id } = await f.service.createJob({ ...fields });
      f.prepare.mockRejectedValueOnce(new Error('Required command is unavailable.'));
      await expect(f.scheduler.testRun(id, 'example')).rejects.toThrow('Required command is unavailable.');
      const [view] = await f.service.view();
      expect(view).toMatchObject({
        id, projectName: 'Example project', staysHere: true,
        effectiveComputers: [f.service.here()], runRows: [{
          occurrence: 't-example', test: true, outcome: 'preflight', sessionId: null,
        }],
      });
      expect(view?.scheduleText).toContain('Every ');
      expect(view?.failure).toBeNull();
    } finally {
      await f.scheduler.close();
    }
  });

  it('counts Run now as the latest run, so its success settles an earlier failure where a test does not', async () => {
    const f = fixture();
    try {
      const { id } = await f.service.createJob({ ...fields, paused: true });
      await f.storage.change((book, now) => ({
        book: bookWithRun(book, id, String(start / 60_000 - 60), 'end', { outcome: 'failed', at: start - hour, summary: 'Suite failed' }, now), answer: undefined,
      }));
      const run = async (runId: string, outcome: 'ok' | 'failed') => {
        const { sessionId } = await f.scheduler.testRun(id, runId);
        expect((await f.service.read(id)).runRows[0]).toMatchObject({ outcome: 'running' });
        await f.scheduler.report(sessionId, { outcome, summary: `${runId} ${outcome}` });
        f.sessions.find((session) => session.id === sessionId)!.state = 'done';
        f.timers.advance(1000);
        f.scheduler.kick();
        await f.background.quiesce();
        return f.service.read(id);
      };
      const tested = await run('one', 'ok');
      expect(tested.runRows[0]).toMatchObject({ outcome: 'ok', test: true });
      expect(tested.failure).toContain('Suite failed');
      const ran = await run(nowRunId('two'), 'ok');
      expect(ran.runRows[0]).toMatchObject({ occurrence: 't-now-two', outcome: 'ok', test: false });
      expect(ran.failure).toBeNull();
      expect(f.service.describe(ran).lastRun).toMatchObject({ occurrence: 't-now-two' });
      expect((await run(nowRunId('three'), 'failed')).failure).toContain('three failed');
    } finally {
      await f.scheduler.close();
    }
  });

  it('clears a failure until the next one, keeps the run, and takes the clear back', async () => {
    const f = fixture();
    try {
      const { id } = await f.service.createJob({ ...fields, paused: true });
      const occ = (h: number) => String(start / 60_000 - 60 * h);
      const fail = (h: number, by = 'one') => f.storage.change((book, now) => ({ answer: undefined, book: bookWithRun(
        bookWithRun(book, id, occ(h), 'claim', { by, session: 's', at: start - h * hour }, now),
        id, occ(h), 'end', { outcome: 'failed', at: start - h * hour, summary: `Failure ${h}` }, now) }));
      const clear = (occurrence: string, cleared = true, computer = 'one') => jobsRoute(['api', 'jobs', id, 'clear'], 'POST', async () => ({ occurrence, computer, cleared }), f.service);
      await fail(4);
      await fail(3);
      expect(await f.service.read(id)).toMatchObject({ failedRun: occ(3), failure: expect.stringContaining('Failure 3') });
      await clear(occ(3));
      expect(await f.service.read(id)).toMatchObject({ failedRun: null, failure: null, runRows: [{ outcome: 'failed', cleared: true }, { outcome: 'failed', cleared: true }] });
      await clear(occ(3), false);
      expect((await f.service.read(id)).failedRun).toBe(occ(3));
      await clear(occ(3));
      // The same occurrence failing on the computer that took it over is a new failure.
      await fail(3, 'two');
      expect(await f.service.read(id)).toMatchObject({ failedRun: occ(3), failedOn: 'two' });
      // A click on the first computer's failure, sent before the page showed the second's, clears neither.
      await expect(clear(occ(3))).rejects.toThrow('This job failed again since.');
      expect(await f.service.read(id)).toMatchObject({ failedRun: occ(3), failedOn: 'two' });
      await clear(occ(3), true, 'two');
      await expect(clear(occ(3), false)).rejects.toThrow('A later error');
      expect((await f.service.read(id)).failedRun).toBeNull();
      await fail(2);
      expect((await f.service.read(id)).failedRun).toBe(occ(2));
      await expect(clear(occ(3))).rejects.toThrow('This job failed again since.');
      // Editing the job leaves what was cleared, and the account's other computers get it.
      await clear(occ(2));
      await f.service.edit(id, { paused: false });
      const book = await f.storage.book();
      expect(jobOf(travelling(book, { me: 'one', keptOff: [] }), id)?.cleared).toEqual({ occurrence: occ(2), computer: 'one', at: start - 2 * hour });
      expect((await f.service.read(id)).failedRun).toBeNull();
    } finally {
      await f.scheduler.close();
    }
  });

  it('shows a skip under an ok account verdict and keeps the preceding failure visible', async () => {
    const f = fixture();
    try {
      const { id } = await f.service.createJob({ ...fields, def: { ...fields.def, skipUnless: 'test -f due' } });
      f.timers.advance(2 * hour + 60_000);
      const skipped = String(start / 60_000 + 120);
      const unreplicated = String(start / 60_000 + 60);
      const failed = String(start / 60_000);
      await f.storage.change((book, now) => {
        const claimed = bookWithRun(book, id, skipped, 'claim', { by: 'one', session: 'unused', at: start + 2 * hour }, now);
        const ended = bookWithRun(claimed, id, skipped, 'end', { outcome: 'skipped', at: start + 2 * hour, summary: 'Nothing due' }, now);
        return { book: bookWithRun(ended, id, failed, 'end', { outcome: 'failed', at: start, summary: 'Suite failed' }, now), answer: undefined };
      });
      f.service.verdict = (_id, occ) => [skipped, unreplicated].includes(occ) ? {
        id: occ, state: 'ok', holder: 'one', previousHolder: null, opens: null, claimBy: null, generation: 1,
      } : undefined;
      const [job] = await f.service.view();
      expect(job?.runRows[0]).toMatchObject({ outcome: 'skipped', sessionId: null });
      expect(job?.runRows.find(run => run.occurrence === unreplicated)?.outcome).toBe('checked');
      expect(job?.failure).toContain('Suite failed');
    } finally {
      await f.scheduler.close();
    }
  });

  it('reads skipped from the verdict, never from the job definition, and keeps an unknown finish out of the skips', async () => {
    const f = fixture();
    try {
      // No skipUnless now: a verdict that says it skipped is still a skip, and one that says nothing stays unknown.
      const { id } = await f.service.createJob({ ...fields });
      f.timers.advance(3 * hour + 60_000);
      const occ = (h: number) => String(start / 60_000 + 60 * h);
      const said: Record<string, boolean | undefined> = { [occ(3)]: true, [occ(2)]: false, [occ(1)]: undefined };
      f.service.verdict = (_id, o) => o in said ? {
        id: o, state: 'ok', holder: 'one', previousHolder: null, opens: null, claimBy: null, generation: 1,
        ...(said[o] === undefined ? {} : { skipped: said[o] }),
      } : undefined;
      const [job] = await f.service.view();
      const outcome = (o: string) => job?.runRows.find((run) => run.occurrence === o)?.outcome;
      expect([outcome(occ(3)), outcome(occ(2)), outcome(occ(1))]).toEqual(['skipped', 'ok', 'checked']);
      const described = f.service.describe(job!, true);
      expect(described.lastRun).toMatchObject({ occurrence: occ(2), outcome: 'ok' });
      expect(described.runs?.map((run) => run.outcome)).toEqual(['skipped', 'ok', 'checked']);

      // A job that has skipUnless and a verdict from before the field: unknown, not a skip.
      await f.service.edit(id, { def: { ...fields.def, skipUnless: 'test -f due' } });
      said[occ(3)] = undefined;
      const [again] = await f.service.view();
      expect(again?.runRows.find((run) => run.occurrence === occ(3))?.outcome).toBe('checked');
    } finally {
      await f.scheduler.close();
    }
  });

  it('describes only the takeover holder’s report while its verdict and details arrive separately', async () => {
    const f = fixture();
    try {
      const { id } = await f.service.createJob({ ...fields });
      const occurrence = String(start / 60_000);
      const saveAttempt = (holder: string, outcome: 'ok' | 'failed', summary: string) => f.storage.change((book, now) => {
        const claimed = bookWithRun(book, id, occurrence, 'claim', { by: holder, session: holder, at: now }, now);
        return { book: bookWithRun(claimed, id, occurrence, 'end', { outcome, summary, at: now }, now), answer: undefined };
      });
      const describeRun = async () => f.service.describe(await f.service.read(id), true).runs?.[0];
      await saveAttempt('one', 'failed', 'Original failure');
      let state: 'ok' | 'failed' = 'ok';
      f.service.verdict = (_job, occ) => occ === occurrence ? {
        id: occ, state, holder: 'two', previousHolder: 'one', opens: null, claimBy: null, generation: 1, skipped: false,
      } : undefined;

      expect(await describeRun()).toMatchObject({ outcome: 'ok', summary: '' });
      state = 'failed';
      expect(await describeRun()).toMatchObject({ outcome: 'failed', summary: 'Check the build failed on two.' });
      state = 'ok';
      await saveAttempt('two', 'failed', 'Outdated outcome');
      expect(await describeRun()).toMatchObject({ outcome: 'ok', summary: '' });
      await saveAttempt('two', 'ok', 'Takeover passed');
      expect(await describeRun()).toMatchObject({ outcome: 'ok', summary: 'Takeover passed' });
    } finally {
      await f.scheduler.close();
    }
  });

  it('keeps the last run that did its work in view history, and still tells a newer missed run that history leaves out', async () => {
    const f = fixture();
    try {
      await f.service.createJob({ ...fields });
      f.timers.advance(40 * hour + 60_000);
      const occ = (h: number) => String(start / 60_000 + 60 * h);
      f.service.verdict = (_id, o) => {
        const h = (Number(o) - start / 60_000) / 60;
        if (!Number.isInteger(h) || h > 40) return undefined;
        const base = { id: o, holder: h === 1 ? null : 'one', previousHolder: null, opens: null, claimBy: null, generation: 1 };
        if (h === 0) return { ...base, state: 'ok', skipped: false };
        if (h === 1) return { ...base, state: 'expired' };
        return { ...base, state: 'ok', skipped: true };
      };
      const [job] = await f.service.view();
      expect(job?.runRows).toHaveLength(30);
      expect(job?.runRows.at(-1)).toMatchObject({ occurrence: occ(0), outcome: 'ok' });
      expect(job?.runRows.some((run) => run.occurrence === occ(1))).toBe(false);
      expect(job?.failure).toContain('Check the build');
      expect(f.service.describe(job!).lastRun).toMatchObject({ occurrence: occ(0), outcome: 'ok' });
    } finally {
      await f.scheduler.close();
    }
  });

  it('includes an expired verdict without a replicated run and uses the shared failure wording', async () => {
    const f = fixture();
    try {
      const { id } = await f.service.createJob({ ...fields });
      f.timers.advance(61_000);
      const occurrence = String(start / 60_000);
      f.service.computerName = () => 'Worker';
      f.service.verdict = (_job, run) => run === occurrence
        ? { id: occurrence, state: 'expired', holder: 'worker', previousHolder: null, opens: null, claimBy: null, generation: 1 }
        : undefined;
      const [view] = await f.service.view();
      expect(view?.runRows[0]).toMatchObject({ occurrence, computer: 'worker', outcome: 'timed-out', test: false });
      expect(view?.failure).toBe('Check the build did not finish on Worker.');
      expect(view?.nextRun?.at).toBe(start + hour);
    } finally {
      await f.scheduler.close();
    }
  });

  it('does not start a session if the job is paused during pre-flight', async () => {
    const f = fixture();
    let entered!: () => void;
    let release!: () => void;
    const preparing = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const startSession = vi.fn(async () => {});
    f.prepare.mockImplementationOnce(async () => {
      entered();
      await gate;
      return { start: startSession };
    });
    try {
      const made = await f.service.create({ ...fields });
      await f.background.quiesce();
      f.timers.advance(60_000);
      await preparing;
      await f.service.pause(made[0]!.id);
      release();
      await f.background.quiesce();
      expect(startSession).not.toHaveBeenCalled();
      expect((await f.service.view())[0]?.runs).toEqual([]);
    } finally {
      release();
      await f.scheduler.close();
    }
  });

  it('waits for the account lock before launching a job shared by several computers', async () => {
    const f = fixture(true);
    try {
      await f.service.create({ ...fields, on: ['one', 'two'] });
      await f.background.quiesce();
      f.timers.advance(60_000);
      await f.background.quiesce();
      expect(f.claim).toHaveBeenCalledTimes(1);
      expect(f.prepare).not.toHaveBeenCalled();
    } finally {
      await f.scheduler.close();
    }
  });

  it('offers a run to the least busy computer first when load-based routing says whose turn it is', async () => {
    // 'one' is second in the job's order; `turn` null keeps that order, 0 puts it first.
    for (const [turn, claimsAt] of [[null, start + 30_000], [0, start]] as const) {
      const timers = manualTimers(start - 60_000);
      const book = new JobsBook(memoryPersistence(), timers.now);
      await book.saveBook(bookWithNew({}, 'example', { at: start - hour, by: 'one' }, { ...fields, on: ['two', 'one'] }, start - hour), {});
      const claimed: number[] = [];
      const background = new Background();
      const scheduler = new JobsScheduler({
        book, timers, registry: background, machine: () => ({ id: 'one', account: true }), keptOff: async () => [], turn: async () => turn,
        claims: { ...localClaims, claim: async () => { claimed.push(timers.now()); return 'yours'; } }, sessions: async () => [],
        prepare: async () => ({ start: async () => {} }), stop: async () => {}, onSessionsChange: () => () => {},
      });
      try {
        await background.quiesce();
        for (const at of [start, start + 30_000]) {
          timers.advance(at - timers.now());
          await background.quiesce();
        }
        expect(claimed[0]).toBe(claimsAt);
      } finally {
        await scheduler.close();
      }
    }
  });

  it('records a missed occurrence without reporting to the service', async () => {
    const timers = manualTimers(start + 31 * 60_000);
    const book = new JobsBook(memoryPersistence(), timers.now);
    await book.saveBook(bookWithNew({}, 'example', { at: start - hour, by: 'one' }, fields, start - hour), {});
    const report = vi.fn(async () => {});
    const prepare = vi.fn(async (): Promise<PreparedRun> => ({ start: async () => {} }));
    const background = new Background();
    const scheduler = new JobsScheduler({
      book, timers, registry: background, machine: () => ({ id: 'one', account: true }), keptOff: async () => [],
      claims: { ...localClaims, report }, sessions: async () => [], prepare, stop: async () => {}, onSessionsChange: () => () => {},
    });
    try {
      await background.quiesce();
      expect(jobOf(await book.book(), 'example')?.runs[0]?.end?.outcome).toBe('missed');
      expect(report).not.toHaveBeenCalled();
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      await scheduler.close();
    }
  });

  /** Computers of one account on one service, each with its own copy of a job for `on`; `known` false: the account's list is not read. */
  function without(on: string[], ids: string[], known: () => boolean = () => true) {
    const timers = manualTimers(start - 60_000);
    const records = new Map<string, { holder: string; state: string }>();
    const reports: { by: string; occ: string; outcome: string; summary: string }[] = [];
    const desks = ids.map((id) => {
      const background = new Background();
      const storage = new JobsBook(memoryPersistence(), timers.now);
      const told: string[] = [];
      const prepare = vi.fn(async (): Promise<PreparedRun> => ({ start: async () => {} }));
      const open = async () => {
        await storage.change((_, now) => ({ book: bookWithNew({}, 'example', { at: now, by: 'one' }, { ...fields, on }, now), answer: undefined }));
        return new JobsScheduler({
          book: storage, timers, registry: background, machine: () => ({ id, account: true }), keptOff: async () => [],
          claims: {
            ...localClaims,
            claim: async (occ, job) => {
              expect(job.def.retryElsewhere).toBe(false);
              const held = records.get(occ.id);
              if (held) return held.state === 'held' ? 'held' : 'done';
              records.set(occ.id, { holder: id, state: 'held' });
              return 'yours';
            },
            report: async (occ, outcome, summary) => {
              records.get(occ.id)!.state = outcome;
              reports.push({ by: id, occ: occ.id, outcome, summary });
            },
          },
          nobody: { why: (named) => (known() && !named.some((n) => ids.includes(n)) ? `"${named.join()}" is not in your account.` : null), told: async (_job, _occ, why) => void told.push(why) },
          sessions: async () => [], prepare, stop: async () => {}, onSessionsChange: () => () => {},
        });
      };
      return { background, storage, prepare, told, open };
    });
    const settle = async () => { for (const d of desks) await d.background.quiesce(); };
    return { timers, desks, reports, settle, async open() {
      const schedulers: JobsScheduler[] = [];
      for (const d of desks) schedulers.push(await d.open());
      await settle();
      return async () => { for (const s of schedulers) await s.close(); };
    } };
  }

  it('fails a due run none of whose computers is in the account, once for the account, and tries the next as usual', async () => {
    const f = without(['Attic'], ['one', 'two']);
    const close = await f.open();
    try {
      f.timers.advance(60_000);
      await f.settle();
      // The computers it names go first, should one of them be there after all.
      expect(f.reports).toEqual([]);
      f.timers.advance(30_000);
      await f.settle();
      expect(f.reports).toEqual([{ by: 'one', occ: String(start / 60_000), outcome: 'failed', summary: '"Attic" is not in your account.' }]);
      const runs = await Promise.all(f.desks.map(async (d) => jobOf(await d.storage.book(), 'example')!.runs));
      expect(runs[0]).toMatchObject([{ occurrence: String(start / 60_000), claim: { by: 'one' }, end: { outcome: 'failed', summary: '"Attic" is not in your account.' } }]);
      expect(runs[1]).toEqual([]);
      expect(f.desks.map((d) => d.told.length)).toEqual([1, 0]);
      f.timers.advance(hour - 30_000);
      await f.settle();
      f.timers.advance(30_000);
      await f.settle();
      expect(f.reports.map((r) => r.occ)).toEqual([String(start / 60_000), String((start + hour) / 60_000)]);
      for (const d of f.desks) expect(d.prepare).not.toHaveBeenCalled();
    } finally { await close(); }
  });

  it('says nothing of a run while the account\'s computers are not known, and fails it once they are, within its window', async () => {
    let known = false;
    const f = without(['Attic'], ['one'], () => known);
    const close = await f.open();
    const look = async () => { await f.desks[0]!.storage.change((b, now) => ({ book: bookWithRun(b, 'example', '1', 'end', { outcome: 'ok', summary: String(now), at: 1 }, now), answer: undefined })); await f.settle(); };
    try {
      f.timers.advance(10 * 60_000);
      await look();
      expect(f.reports).toEqual([]);
      known = true;
      await look();
      expect(f.reports).toHaveLength(1);
      // Known only after the next one's window: the service has said that one was missed.
      known = false;
      f.timers.advance(hour + 40 * 60_000);
      known = true;
      await look();
      expect(f.reports).toHaveLength(1);
    } finally { await close(); }
  });

  it('settles a workflow schedule\'s run as soon as its run started, with no session waited on', async () => {
    const timers = manualTimers(start + 60_000);
    const book = new JobsBook(memoryPersistence(), timers.now);
    await book.saveBook(bookWithNew({}, 'example', { at: start - hour, by: 'one' }, fields, start - hour), {});
    const report = vi.fn(async () => {});
    const started = vi.fn(async () => {});
    const prepare = vi.fn(async (): Promise<PreparedRun> => ({ start: started, settled: { outcome: 'ok', summary: 'Its run started.' } }));
    const background = new Background();
    const scheduler = new JobsScheduler({
      book, timers, registry: background, machine: () => ({ id: 'one', account: true }), keptOff: async () => [],
      claims: { ...localClaims, claim: async () => 'yours' as const, report }, sessions: async () => [], prepare, stop: async () => {}, onSessionsChange: () => () => {},
    });
    try {
      await background.quiesce();
      const job = jobOf(await book.book(), 'example')!;
      expect(started).toHaveBeenCalledTimes(1);
      expect(job.runs).toHaveLength(1);
      expect(job.runs[0]).toMatchObject({ claim: { by: 'one' }, end: { outcome: 'ok', summary: 'Its run started.' } });
      expect(report).toHaveBeenCalledWith(expect.anything(), 'ok', 'Its run started.', expect.anything());
      scheduler.kick();
      await background.quiesce();
      expect(prepare).toHaveBeenCalledTimes(1);
    } finally {
      await scheduler.close();
    }
  });

  it('finishes a skipped run on an account with the service unreachable: it is not run again, and its report is the service’s ok', async () => {
    const timers = manualTimers(start + 60_000);
    const book = new JobsBook(memoryPersistence(), timers.now);
    await book.saveBook(bookWithNew({}, 'example', { at: start - hour, by: 'one' }, fields, start - hour), {});
    const report = vi.fn(async () => {});
    const prepare = vi.fn(async (): Promise<PreparedRun> => { throw new JobSkipped(); });
    const background = new Background();
    const scheduler = new JobsScheduler({
      book, timers, registry: background, machine: () => ({ id: 'one', account: true }), keptOff: async () => [],
      claims: { ...localClaims, claim: async () => 'unreachable' as const, report }, sessions: async () => [], prepare,
      stop: async () => {}, onSessionsChange: () => () => {},
    });
    try {
      await background.quiesce();
      const job = jobOf(await book.book(), 'example')!;
      expect(job.runs).toHaveLength(1);
      expect(job.runs[0]).toMatchObject({ claim: { by: 'one' }, end: { outcome: 'skipped' } });
      expect(jobStep(job, { id: job.runs[0]!.occurrence, at: start }, 'one', timers.now(), true)).toBe('skip');
      scheduler.kick();
      await background.quiesce();
      timers.advance(60_000);
      await background.quiesce();
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledWith(expect.anything(), 'skipped', expect.any(String), expect.anything());
    } finally {
      await scheduler.close();
    }
  });

  it('holds a due run, unclaimed, while something it needs is under way, without waiting inside the pass', async () => {
    const timers = manualTimers(start + 60_000);
    const book = new JobsBook(memoryPersistence(), timers.now);
    await book.saveBook(bookWithNew({}, 'example', { at: start - hour, by: 'one' }, fields, start - hour), {});
    const claim = vi.fn(async () => 'yours' as const);
    const prepare = vi.fn(async (): Promise<PreparedRun> => ({ start: async () => {} }));
    let held = true;
    let changed = () => {};
    const background = new Background();
    const scheduler = new JobsScheduler({
      book, timers, registry: background, machine: () => ({ id: 'one', account: true }), keptOff: async () => [],
      claims: { ...localClaims, claim }, sessions: async () => [], prepare, stop: async () => {},
      onSessionsChange: (kick) => { changed = kick; return () => {}; },
      ready: async () => (held ? { until: timers.now() + 5 * 60_000 } : null),
    });
    try {
      await background.quiesce();
      expect(claim).not.toHaveBeenCalled();
      expect(prepare).not.toHaveBeenCalled();
      // Closing does not wait on it: the pass has ended.
      held = false;
      changed();
      await background.quiesce();
      expect(claim).toHaveBeenCalledTimes(1);
      expect(prepare).toHaveBeenCalledTimes(1);
    } finally {
      await scheduler.close();
    }
  });

  it('withdraws a paused announcement after a scheduler restart', async () => {
    const timers = manualTimers(start - 60_000);
    const book = new JobsBook(memoryPersistence(), timers.now);
    const service = new JobsService(book, () => 'one', timers.now);
    const [job] = await service.create(fields as unknown as Record<string, unknown>);
    const announceNext = vi.fn(async () => true);
    const withdraw = vi.fn(async () => true);
    const registry = new Background();
    const open = () => new JobsScheduler({
      book, timers, registry, machine: () => ({ id: 'one', account: true }), keptOff: async () => [],
      claims: { ...localClaims, announceNext, withdraw }, sessions: async () => [], prepare: async () => ({ start: async () => {} }),
      stop: async () => {}, onSessionsChange: () => () => {},
    });
    const first = open();
    await registry.quiesce();
    await first.close();
    expect(announceNext).toHaveBeenCalledTimes(1);
    await service.pause(job!.id);
    const second = open();
    try {
      await registry.quiesce();
      expect(withdraw).toHaveBeenCalledWith(job!.nextRun, { id: job!.id });
      expect(await book.announcements('one')).toEqual(new Map());
    } finally {
      await second.close();
    }
  });

  it('stops a run waiting for an answer at the time limit', async () => {
    const f = fixture();
    try {
      await f.service.create({ ...fields, def: { ...fields.def, timeoutMinutes: 1 } });
      await f.background.quiesce();
      f.timers.advance(60_000);
      await f.background.quiesce();
      f.sessions[0]!.state = 'attention';
      f.timers.advance(60_000);
      await f.background.quiesce();
      expect(f.stop).toHaveBeenCalledTimes(1);
      expect((await f.service.view())[0]?.runs[0]?.end?.outcome).toBe('timed-out');
    } finally {
      await f.scheduler.close();
    }
  });

  it('runs a test idempotently without changing the next scheduled moment', async () => {
    const f = fixture();
    try {
      const [job] = await f.service.create(fields as unknown as Record<string, unknown>);
      const run = () => f.scheduler.testRun(job!.id, 'same-run');
      const results = await Promise.all([run(), run()]);
      expect(results[0]).toEqual(results[1]);
      expect(await run()).toEqual(results[0]);
      expect(f.prepare).toHaveBeenCalledTimes(1);
      const [updated] = await f.service.view();
      expect(updated?.nextRun).toEqual(job!.nextRun);
      expect(updated?.runs[0]?.occurrence).toBe('t-same-run');
    } finally {
      await f.scheduler.close();
    }
  });

  it('starts an Auto session with its job instruction and reads the agent’s final report', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kestrel-job-test-'));
    const timers = manualTimers(start - 60_000);
    const db = memoryPersistence();
    const workspace = new Workspace(db, timers.now);
    const fake = new FakeAgents();
    const runtime = new SessionRuntime(workspace, { claude: fake.adapter() }, join(root, 'server'));
    const jobs = startJobs(workspace, runtime, {
      deviceIdHere: () => null, currentKeptOff: async () => [], onChange: () => () => {},
      jobExpectations: () => new JobExpectations(() => null, timers.now), onJobNotice: () => () => {},
      jobComputerName: () => 'Computer',
    }, true, { hostKind: 'app', hostPlatform: 'mac' }, timers);
    fake.script = async (turn) => {
      expect(turn.options).toMatchObject({ permission: 'auto' });
      expect(turn.options.instruction).toContain('job_report');
      expect(await turn.options.tools?.jobReport?.({ outcome: 'ok', summary: 'Build passed.' })).toEqual({ text: 'The job report was recorded.' });
    };
    try {
      const project = await createProject(workspace, { name: 'Project', folders: [root] });
      await jobs.service.create({ ...fields, def: { ...fields.def, agent: 'claude', project: project.id } });
      const [job] = await jobs.service.view();
      expect(await jobs.service.preflightHere!(job!.id)).toEqual(expect.arrayContaining([
        expect.objectContaining({ check: 'Project', ok: true }),
        expect.objectContaining({ check: 'Disk room', ok: true }),
      ]));
      await workspace.background.quiesce();
      timers.advance(60_000);
      await whenQuiet(async () => (await jobs.service.view())[0]?.runs[0]?.end?.outcome === 'ok', 'the scheduled session reports', workspace, fake);
      const [run] = (await jobs.service.view())[0]!.runs;
      const session = await db.getSession(run!.claim!.session);
      expect(session?.jobRun?.occurrence).toBe(run!.occurrence);
      expect((await workspace.storedDetail(session!.id))?.settings?.dispatchedTimeoutMinutes).toBe(30);
    } finally {
      await jobs.close();
      await runtime.shutdown();
      await db.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('runs read-only when the job says so, goes on in the last session when asked, and skips quietly when its own check says no', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kestrel-job-test-'));
    const timers = manualTimers(start - 60_000);
    const db = memoryPersistence();
    const workspace = new Workspace(db, timers.now);
    const fake = new FakeAgents();
    const runtime = new SessionRuntime(workspace, { claude: fake.adapter() }, join(root, 'server'));
    const jobs = startJobs(workspace, runtime, {
      deviceIdHere: () => null, currentKeptOff: async () => [], onChange: () => () => {},
      jobExpectations: () => new JobExpectations(() => null, timers.now), onJobNotice: () => () => {},
      jobComputerName: () => 'Computer',
    }, true, { hostKind: 'app', hostPlatform: 'mac' }, timers);
    const modes: unknown[] = [];
    const models: unknown[] = [];
    const window = (usedTokens: number) => ({ type: 'context' as const, usage: { model: 'fake', usedTokens, windowTokens: 200_000, rows: [], at: timers.now() } });
    fake.script = async (turn) => {
      // The conversation is compacted before the second run, because the first left its window 70% full.
      if (turn.text === COMPACTION) return turn.emit(window(20_000));
      modes.push(turn.options.permission);
      models.push(turn.options.model);
      turn.emit(window(140_000));
      expect(await turn.options.tools?.jobReport?.({ outcome: 'ok', summary: 'Nothing new.' })).toEqual({ text: 'The job report was recorded.' });
    };
    const ended = async (count: number, outcome: string) => {
      const runs = (await jobs.service.view())[0]?.runs ?? [];
      return runs.length === count && runs[0]?.end?.outcome === outcome;
    };
    try {
      const project = await createProject(workspace, { name: 'Project', folders: [root] });
      await writeFile(join(root, 'go'), '');
      await jobs.service.create({ ...fields, def: { ...fields.def, agent: 'claude', project: project.id, readOnly: true, reuseSession: true, skipUnless: 'test -f go' } });
      await workspace.background.quiesce();
      timers.advance(60_000);
      await whenQuiet(() => ended(1, 'ok'), 'the first run reports', workspace, fake);
      // The job's model is changed between runs: the run that goes on in the same session is given the new one.
      const [made] = await jobs.service.view();
      await jobs.service.edit(made!.id, { def: { ...made!.def, model: 'sonnet' } });
      timers.advance(hour);
      await whenQuiet(() => ended(2, 'ok'), 'the second run reports', workspace, fake);
      const [second, first] = (await jobs.service.view())[0]!.runs;
      expect(modes).toEqual(['readonly', 'readonly']);
      expect(fake.compactions).toHaveLength(1);
      expect(models).toEqual(['default', 'sonnet']);
      expect(second!.claim!.session).toBe(first!.claim!.session);
      expect((await db.getSession(second!.claim!.session))?.jobRun?.occurrence).toBe(second!.occurrence);
      await rm(join(root, 'go'));
      timers.advance(hour);
      await whenQuiet(() => ended(3, 'skipped'), 'the third run is skipped', workspace, fake);
      const [view] = await jobs.service.view();
      expect(modes).toHaveLength(2);
      expect(view!.runRows[0]).toMatchObject({ outcome: 'skipped', sessionId: null });
      expect(view!.failure).toBeNull();
      expect(view!.localFailures).toEqual([]);
    } finally {
      await jobs.close();
      await runtime.shutdown();
      await db.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('gives up a compaction that would outlast the run’s catch-up window and starts the run fresh, in time, instead of missing it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kestrel-job-test-'));
    const timers = manualTimers(start - 60_000);
    const db = memoryPersistence();
    const workspace = new Workspace(db, timers.now);
    const fake = new FakeAgents();
    const runtime = new SessionRuntime(workspace, { claude: fake.adapter() }, join(root, 'server'));
    const connect = {
      deviceIdHere: () => null, currentKeptOff: async () => [], onChange: () => () => {},
      jobExpectations: () => new JobExpectations(() => null, timers.now), onJobNotice: () => () => {},
      jobComputerName: () => 'Computer',
    };
    const open = () => startJobs(workspace, runtime, connect, true, { hostKind: 'app', hostPlatform: 'mac' }, timers);
    let jobs = open();
    const quarter = 15 * 60_000;
    let release = () => {};
    fake.script = async (turn) => {
      // A compaction that never ends.
      if (turn.text === COMPACTION) return new Promise<void>((resolve) => { release = resolve; });
      turn.emit({ type: 'context', usage: { model: 'fake', usedTokens: 140_000, windowTokens: 200_000, rows: [], at: timers.now() } });
      await turn.options.tools?.jobReport?.({ outcome: 'ok', summary: 'Done.' });
    };
    const runs = async () => (await jobs.service.view())[0]?.runs ?? [];
    try {
      const project = await createProject(workspace, { name: 'Project', folders: [root] });
      await jobs.service.create({ ...fields, schedule: { rule: 'FREQ=MINUTELY;INTERVAL=15', zone: 'UTC', from: '2026-01-01T03:00' }, def: { ...fields.def, agent: 'claude', project: project.id, reuseSession: true } });
      await workspace.background.quiesce();
      timers.advance(60_000);
      await whenQuiet(async () => (await runs())[0]?.end?.outcome === 'ok', 'the first run reports', workspace, fake);
      const first = (await runs())[0]!.claim!.session;
      // The computer is away until six minutes into the next run's seven and a half minute window.
      await jobs.close();
      timers.advance(quarter + 6 * 60_000);
      jobs = open();
      await workspace.background.quiesce();
      expect(fake.compactions).toHaveLength(1);
      expect(await runs()).toHaveLength(1);
      // Held for what is left of the window less the margin (a minute), not for five: then the run starts fresh.
      timers.advance(61_000);
      // The compaction is still going, so the agents never go quiet: this waits on the run itself.
      await until(async () => (await runs()).length === 2 && (await runs())[0]?.end?.outcome === 'ok', 'the held run starts fresh and reports');
      const [second] = await runs();
      expect(second!.claim!.session).not.toBe(first);
      expect((await runs()).some((run) => run.end?.outcome === 'missed')).toBe(false);
    } finally {
      release();
      await jobs.close();
      await runtime.shutdown();
      await db.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('compacts nothing for a run caught up with no time left to wait in, and starts it fresh', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kestrel-job-test-'));
    const timers = manualTimers(start - 60_000);
    const db = memoryPersistence();
    const workspace = new Workspace(db, timers.now);
    const fake = new FakeAgents();
    const runtime = new SessionRuntime(workspace, { claude: fake.adapter() }, join(root, 'server'));
    const connect = {
      deviceIdHere: () => null, currentKeptOff: async () => [], onChange: () => () => {},
      jobExpectations: () => new JobExpectations(() => null, timers.now), onJobNotice: () => () => {},
      jobComputerName: () => 'Computer',
    };
    const open = () => startJobs(workspace, runtime, connect, true, { hostKind: 'app', hostPlatform: 'mac' }, timers);
    let jobs = open();
    fake.script = async (turn) => {
      turn.emit({ type: 'context', usage: { model: 'fake', usedTokens: 140_000, windowTokens: 200_000, rows: [], at: timers.now() } });
      await turn.options.tools?.jobReport?.({ outcome: 'ok', summary: 'Done.' });
    };
    const runs = async () => (await jobs.service.view())[0]?.runs ?? [];
    try {
      const project = await createProject(workspace, { name: 'Project', folders: [root] });
      await jobs.service.create({ ...fields, schedule: { rule: 'FREQ=MINUTELY;INTERVAL=15', zone: 'UTC', from: '2026-01-01T03:00' }, def: { ...fields.def, agent: 'claude', project: project.id, reuseSession: true } });
      await workspace.background.quiesce();
      timers.advance(60_000);
      await whenQuiet(async () => (await runs())[0]?.end?.outcome === 'ok', 'the first run reports', workspace, fake);
      const first = (await runs())[0]!.claim!.session;
      // Back fifteen seconds before the next run's seven and a half minute window ends: inside the margin.
      await jobs.close();
      timers.advance(15 * 60_000 + 7 * 60_000 + 15_000);
      jobs = open();
      await whenQuiet(async () => (await runs()).length === 2 && (await runs())[0]?.end?.outcome === 'ok', 'the late run starts fresh and reports', workspace, fake);
      expect(fake.compactions).toHaveLength(0);
      expect((await runs())[0]!.claim!.session).not.toBe(first);
    } finally {
      await jobs.close();
      await runtime.shutdown();
      await db.close();
      await rm(root, { recursive: true, force: true });
    }
  });

});
