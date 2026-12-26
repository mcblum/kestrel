import { Refused } from '@kestrel/agent-contract/core';
import { randomUUID } from 'node:crypto';
import type { Background } from '../background/registry.ts';
import { realTimers, Runner, type PassContext, type Timers } from '../background/runner.ts';
import type { Session } from '@kestrel/agent-contract/core';
import { bookWithRun, clipJobSummary, jobFieldsOf, jobOf, jobsOf, jobWithdrawalKey, LOCAL_JOB_MACHINE, jobStays, type Job, type JobClaim, type JobEnd, type JobOutcome } from '@kestrel/factories';
import type { Fields } from '@kestrel/agent-contract/sidebar';
import { catchUpWindow, dueOccurrence, nextOccurrence, startedByHand, testOccurrence, type JobOccurrence } from '@kestrel/agent-contract/workflows';
import { JOB_STAGGER_MS, jobStep, type ClaimAnswer } from '../shared/job-step.ts';
import { isFailureNote, TIMEOUT_NOTE } from '@kestrel/agent-contract/core';
import type { JobAnnouncement, JobsBook } from './book.ts';

export type JobReport = { outcome: 'ok' | 'failed'; summary: string };

/** The job's own command said there is nothing to do this time (`skipUnless`): the run is skipped, quietly. */
export class JobSkipped extends Error {
  constructor() { super('The job’s own check said there was nothing to do.'); }
}

/**
 * A run ready to start: how to start it, and the session it goes on in when that is not a new one. `settled`: the run is
 * over once it started, with this outcome (a workflow's schedule, whose run is starting its run; the run is
 * followed as a run, not as this run).
 */
export interface PreparedRun { start: () => Promise<unknown>; session?: string; settled?: JobReport }

export interface JobClaims {
  /** The client maps already-held to done, and not-open to held. */
  claim(occ: JobOccurrence, job: Job): Promise<ClaimAnswer>;
  report(occ: JobOccurrence, outcome: JobOutcome, summary: string, job: Job): Promise<void>;
  announceNext(occ: JobOccurrence, job: Job): Promise<void | boolean>;
  withdraw(occ: JobOccurrence, job: Pick<Job, 'id'>): Promise<void | boolean>;
}

export const localClaims: JobClaims = {
  claim: async () => 'yours',
  report: async () => {},
  announceNext: async () => {},
  withdraw: async () => {},
};
export const unavailableClaims: JobClaims = { ...localClaims, claim: async () => 'unreachable' };

interface SchedulerDeps {
  book: JobsBook;
  registry: Background;
  timers?: Timers;
  machine(): { id: string; account: boolean };
  keptOff(): Promise<readonly string[]>;
  claims?: JobClaims;
  generation?(): number | null;
  sessions(): Promise<readonly Session[]>;
  prepare(job: Job, occ: JobOccurrence, sessionId: string, privateRun: boolean): Promise<PreparedRun>;
  /**
   * Whether a due run may be claimed yet: null to go on, or when to look again at the latest while something it needs
   * is still under way (a reused session being compacted). Asked before the claim, and never waited on inside a pass.
   */
  ready?(job: Job, occ: JobOccurrence): Promise<{ until: number } | null>;
  /** This computer's turn among a job's computers when load-based routing orders them (load-routing/service.ts); null: the job's own order. */
  turn?(on: readonly string[], me: string): Promise<number | null>;
  /**
   * Why no computer of the account can run a job with these computers, or null when one can or that is not known yet; and
   * what else is told once such a run was recorded as failed here.
   */
  nobody?: { why(on: readonly string[]): string | null; told?(job: Job, occ: JobOccurrence, why: string): Promise<void> };
  stop(sessionId: string): Promise<void>;
  onSessionsChange(run: () => void): () => void;
  changed?(): void;
}

/** A newly saved schedule or resumed job starts with its first future occurrence. */
const enabledAt = (book: Fields, job: Job): number => Math.max(job.head.at, book[`j|${job.id}|paused`]?.[0] ?? 0, book[`j|${job.id}|schedule`]?.[0] ?? 0);

export class JobsScheduler {
  private readonly runner: Runner;
  private readonly timers: Timers;
  private readonly unwatch: (() => void)[];
  // Keep a claimed run's original limit even if the user edits or removes the schedule.
  private readonly active = new Map<string, { job: Job; occurrence: string; claim: JobClaim; claims: JobClaims }>();
  private readonly preparing = new Set<string>();
  /** A due run is held back until `ready` lets it go: a session's change is then worth another pass. */
  private holding = false;
  private readonly reports = new Map<string, JobReport>();
  private announced = new Map<string, JobAnnouncement>();
  private announcementMachine: string | null = null;
  private generation: number | null = null;
  private timer: unknown = null;

  constructor(private readonly deps: SchedulerDeps) {
    this.timers = deps.timers ?? realTimers;
    this.runner = new Runner({
      name: 'scheduled jobs', failure: 'could not check scheduled jobs', registry: deps.registry,
      timers: this.timers, pass: (_, ctx) => this.pass(ctx),
    });
    this.unwatch = [deps.book.onChange(() => this.kick()), deps.onSessionsChange(() => { if (this.active.size || this.holding) this.kick(); })];
    this.kick();
  }

  kick(): void { void this.runner.run(); }

  async report(sessionId: string, report: JobReport): Promise<boolean> {
    const session = (await this.deps.sessions()).find((row) => row.id === sessionId);
    if (!session?.jobRun || session.state !== 'running' || session.turnByUser) return false;
    const job = jobsOf(await this.deps.book.book()).find((row) => row.id === session.jobRun!.job);
    if (!job?.runs.some((run) => run.occurrence === session.jobRun!.occurrence && run.claim?.session === sessionId && !run.end)) return false;
    this.reports.set(sessionId, report);
    return true;
  }

  private async record(job: Job, id: string, value: JobClaim | JobEnd): Promise<void> {
    await this.deps.book.change((book, now) => ({
      book: bookWithRun(book, job.id, id, 'outcome' in value ? 'end' : 'claim', value, now), answer: undefined,
    }));
  }

  private async finish(job: Job, occ: JobOccurrence, end: JobEnd, claims: JobClaims): Promise<void> {
    await this.record(job, occ.id, { ...end, summary: clipJobSummary(end.summary) });
    if (end.outcome !== 'timed-out' && end.outcome !== 'missed') await claims.report(occ, end.outcome, end.summary, job);
  }

  private async pass(ctx: PassContext): Promise<void> {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    const now = this.timers.now();
    this.holding = false;
    const machine = this.deps.machine();
    const claims = machine.account ? this.deps.claims ?? unavailableClaims : localClaims;
    if (machine.id !== this.announcementMachine) {
      this.announced = machine.account ? await this.deps.book.announcements(machine.id) : new Map();
      this.announcementMachine = machine.id;
      this.generation = null;
    }
    const book = await this.deps.book.book();
    const jobs = jobsOf(book);
    if (!jobs.length && !this.announced.size && !this.active.size) return;
    const [sessions, keptOff] = await Promise.all([this.deps.sessions(), this.deps.keptOff()]);
    const byId = new Map(sessions.map((session) => [session.id, session]));
    for (const job of jobs) {
      const privateRun = jobStays(job, { keptOff, me: machine.id });
      for (const run of job.runs) {
        if (!run.claim || (!byId.has(run.claim.session) && run.claim.by !== machine.id && run.claim.by !== LOCAL_JOB_MACHINE)) continue;
        const sessionId = run.claim.session;
        // A reused session has an ended run and may have an open one: the ended one does not close the open one.
        if (run.end) { if (this.active.get(sessionId)?.occurrence === run.occurrence) this.active.delete(sessionId); }
        else if (!this.active.has(sessionId)) this.active.set(sessionId, {
          job, occurrence: run.occurrence, claim: run.claim, claims: privateRun || !machine.account ? localClaims : claims,
        });
      }
    }
    const generation = this.deps.generation?.() ?? null;
    if (generation !== null && generation !== this.generation) {
      for (const run of this.active.values()) {
        if (run.claims !== localClaims) await claims.claim({ id: run.occurrence, at: run.claim.at }, run.job);
      }
      this.generation = generation;
    }
    let wake = await this.settleRuns(byId, now);
    const current = new Set<string>();
    for (const job of jobs) {
      if (ctx.superseded) return;
      const privateRun = jobStays(job, { keptOff, me: machine.id });
      const local = privateRun || !machine.account;
      const jobClaims = local ? localClaims : claims;
      const withdrawnBy = book[jobWithdrawalKey(job.id)]?.[1];
      const privateOwner = typeof withdrawnBy === 'string' ? withdrawnBy : job.head.by;
      if ((!machine.account && machine.id === LOCAL_JOB_MACHINE && privateOwner !== LOCAL_JOB_MACHINE) ||
          job.paused || (privateRun && privateOwner !== machine.id && privateOwner !== LOCAL_JOB_MACHINE)) continue;
      const place = local ? 0 : job.on.indexOf(machine.id);
      const next = nextOccurrence(job.schedule, now);
      if (!local) {
        current.add(job.id);
        const before = this.announced.get(job.id);
        const schedule = JSON.stringify([job.on, job.schedule]);
        if (before?.generation !== generation || before?.occ.id !== next.id || before?.schedule !== schedule) {
          const replaced = before && before.occ.id !== next.id && (before.occ.at > now || before.schedule !== schedule);
          const withdrawn = !replaced || await jobClaims.withdraw(before.occ, job) !== false;
          if (withdrawn && await jobClaims.announceNext(next, job) !== false) {
            this.announced.set(job.id, { occ: next, schedule, generation });
            await this.deps.book.saveAnnouncements(machine.id, this.announced);
          }
        }
      }
      wake = Math.min(wake, next.at);
      if (place < 0) {
        wake = Math.min(wake, await this.failWithoutComputer(job, machine.id, jobClaims, now));
        continue;
      }
      const due = dueOccurrence(job.schedule, now);
      if (!due || due.at < enabledAt(book, job)) continue;
      const turn = local ? place : await this.deps.turn?.(job.on, machine.id) ?? place;
      const stagger = due.at + turn * JOB_STAGGER_MS;
      if (stagger > now) wake = Math.min(wake, stagger);
      let step = jobStep(job, due, machine.id, now, !local, undefined, turn);
      // Before the lock is asked for, so nothing it waits on counts against the service's time limit.
      const hold = step === 'claim' || step === 'run' ? await this.deps.ready?.(job, due) ?? null : null;
      if (hold) {
        this.holding = true;
        wake = Math.min(wake, hold.until);
        continue;
      }
      if (step === 'claim') step = jobStep(job, due, machine.id, now, true, await jobClaims.claim(due, job), turn);
      if (step === 'missed' && (local || job.on.length === 1)) {
        await this.finish(job, due, { outcome: 'missed', summary: 'The scheduled run was missed.', at: now }, jobClaims);
      }
      if (step === 'run') await this.launch(job, due, machine.id, jobClaims, privateRun);
    }
    for (const [id, entry] of this.announced) {
      if (current.has(id)) continue;
      if (await claims.withdraw(entry.occ, { id }) !== false) {
        this.announced.delete(id);
        await this.deps.book.saveAnnouncements(machine.id, this.announced);
      }
    }
    if (this.runner.closed) return;
    if (Number.isFinite(wake)) this.timer = this.timers.set(() => {
      this.deps.changed?.();
      this.kick();
    }, Math.min(2_147_483_647, Math.max(1, wake - this.timers.now())));
  }

  /**
   * An occurrence no computer of the account can run: failed, saying why, instead of passing in silence. None of the
   * job's own computers is there to say it, so any other one does, by the claim every run is taken by: one computer gets
   * it, and the service tells of its failure once. Those the job names go first, should one be back meanwhile. Nothing
   * is said while the account's computers are not known, or the claim cannot be had: a later pass looks again, and past
   * its window the service says the run was missed. Returns when to look again.
   */
  private async failWithoutComputer(job: Job, machine: string, claims: JobClaims, now: number): Promise<number> {
    const due = dueOccurrence(job.schedule, now);
    const why = this.deps.nobody?.why(job.on);
    if (!due || !why || due.at < enabledAt(await this.deps.book.book(), job) || job.runs.some((run) => run.occurrence === due.id)) return Infinity;
    if (now > due.at + catchUpWindow(job.schedule, due.at)) return Infinity;
    const at = due.at + job.on.length * JOB_STAGGER_MS;
    if (now < at) return at;
    const answer = await claims.claim(due, { ...job, def: { ...job.def, retryElsewhere: false } });
    if (answer === 'unreachable') return now + JOB_STAGGER_MS;
    if (answer !== 'yours') return Infinity;
    await this.record(job, due.id, { by: machine, session: randomUUID(), at: now });
    await this.finish({ ...job, def: { ...job.def, retryElsewhere: false } }, due, { outcome: 'failed', summary: why, at: now }, claims);
    await this.deps.nobody?.told?.(job, due, why);
    return Infinity;
  }

  private async settleRuns(sessions: ReadonlyMap<string, Session>, now: number): Promise<number> {
    let wake = Infinity;
    for (const [id, run] of this.active) {
      if (this.preparing.has(id)) continue;
      const session = sessions.get(id);
      const deadline = run.claim.at + run.job.def.timeoutMinutes * 60_000;
      const terminal = session && (session.turnByUser || session.state !== 'running' && session.state !== 'attention' || isFailureNote(session.note));
      if (session && !terminal && now < deadline) {
        wake = Math.min(wake, deadline);
        continue;
      }
      const report = this.reports.get(id);
      const timedOut = session?.note.startsWith(TIMEOUT_NOTE) ||
        (session && (!terminal ? now >= deadline : (session.lastActivityAt ?? session.updatedAt) > deadline));
      if (timedOut && session && !terminal) await this.deps.stop(id);
      const outcome = timedOut ? 'timed-out' : !session || session.state === 'interrupted' || session.stopped || isFailureNote(session.note)
        ? 'failed' : report?.outcome ?? 'no-report';
      const summary = outcome === 'timed-out' ? 'The run reached its time limit.'
        : outcome === 'failed' && report?.outcome !== 'failed' ? session?.note || 'The run was interrupted.'
        : report?.summary ?? 'The run ended without reporting.';
      const at = startedByHand(run.occurrence) ? run.claim.at : Number(run.occurrence) * 60_000;
      await this.finish(run.job, { id: run.occurrence, at }, { outcome, summary, at: now }, run.claims);
      this.reports.delete(id);
      this.active.delete(id);
    }
    return wake;
  }

  /** Runs a person started that are starting now: Run now and tests alike. */
  private readonly tests = new Map<string, Promise<{ sessionId: string }>>();

  testRun(id: string, runId: string): Promise<{ sessionId: string }> {
    if (!/^[\w-]{1,128}$/.test(runId)) return Promise.reject(new Refused('Give the run a valid id.'));
    const key = `${id}|${runId}`;
    const pending = this.tests.get(key);
    if (pending) return pending;
    const running = this.runTest(id, runId).finally(() => this.tests.delete(key));
    this.tests.set(key, running);
    return running;
  }

  private async runTest(id: string, runId: string): Promise<{ sessionId: string }> {
    const job = jobOf(await this.deps.book.book(), id);
    if (!job) throw new Refused('This job no longer exists.');
    const machine = this.deps.machine();
    const privateRun = jobStays(job, { keptOff: await this.deps.keptOff(), me: machine.id });
    if (machine.account && !privateRun && !job.on.includes(machine.id)) throw new Refused('This computer is not in the job’s computer list.');
    const occ = testOccurrence(runId, this.timers.now());
    const alreadyStarted = (await this.deps.sessions()).find((session) =>
      session.jobRun?.job === job.id && session.jobRun.occurrence === occ.id);
    if (alreadyStarted) return { sessionId: alreadyStarted.id };
    const existing = job.runs.find((run) => run.occurrence === occ.id);
    if (existing) throw new Refused(existing.end?.summary || 'This run was already picked up.');
    if (job.runs.some((run) => run.claim && !run.end)) throw new Refused('A run of this job is already in progress.');
    const claims = privateRun || !machine.account ? localClaims : this.deps.claims ?? unavailableClaims;
    if (await claims.claim(occ, job) !== 'yours') throw new Refused('This computer could not claim the run.');
    const sessionId = await this.launch(job, occ, machine.id, claims, privateRun, true);
    if (!sessionId) throw new Refused('This computer could not start the run.');
    return { sessionId };
  }

  private async launch(job: Job, occ: JobOccurrence, machine: string, claims: JobClaims, privateRun: boolean, test = false): Promise<string | undefined> {
    let session: string = randomUUID();
    let start: (() => Promise<unknown>) | undefined;
    let settled: JobReport | undefined;
    let failure: unknown;
    try {
      const prepared = await this.deps.prepare(job, occ, session, privateRun);
      start = prepared.start;
      settled = prepared.settled;
      session = prepared.session ?? session;
    } catch (error) {
      failure = error;
    }
    if (failure instanceof JobSkipped) {
      if (this.runner.closed) return;
      // Claimed by this computer like any run it took, though no session starts: the occurrence is then finished for
      // every rule that asks (`jobStep`, the guard below), and its report is filed again if the service missed it.
      const at = this.timers.now();
      await this.record(job, occ.id, { by: machine, session, at });
      await this.finish(job, occ, { outcome: 'skipped', summary: failure.message, at }, claims);
      this.kick();
      return;
    }
    if (this.runner.closed) return;
    this.preparing.add(session);
    try {
      const claimed = await this.deps.book.change<JobClaim | false>((book, now) => {
        const current = jobOf(book, job.id);
        if (!current || current.runs.some((run) => (run.occurrence === occ.id && (run.claim?.by === machine || !run.claim && run.end?.outcome === 'missed')) || (run.claim && !run.end && (run.occurrence !== occ.id || run.claim.by === machine))) ||
            JSON.stringify(jobFieldsOf(current)) !== JSON.stringify(jobFieldsOf(job))) return { book, answer: false };
        const claim = { by: machine, session, at: now };
        return { book: bookWithRun(book, job.id, occ.id, 'claim', claim, now), answer: claim };
      });
      if (!claimed) return;
      this.active.set(session, { job, occurrence: occ.id, claim: claimed, claims });
      try {
        if (!start) throw failure;
        await start();
        if (settled) {
          await this.finish(job, occ, { ...settled, at: this.timers.now() }, claims);
          this.active.delete(session);
        }
        return session;
      } catch (error) {
        const summary = error instanceof Error ? error.message : 'The session could not start.';
        await this.finish(job, occ, { outcome: start ? 'failed' : 'preflight', summary, at: this.timers.now() }, claims);
        this.active.delete(session);
        if (test) throw error;
      }
    } finally {
      this.preparing.delete(session);
      this.kick();
    }
  }

  async close(): Promise<void> {
    this.unwatch.forEach((unwatch) => unwatch());
    if (this.timer !== null) this.timers.clear(this.timer);
    await this.runner.close();
    await Promise.allSettled(this.tests.values());
  }
}
