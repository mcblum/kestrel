import { stampSet } from '@kestrel/agent-contract/sidebar';
import { holdsKey } from '@kestrel/agent-contract/projects';
import type { JobPreflightLine } from '@kestrel/factories';
import type { JobRoom, JobRunRow, JobsView, JobVerdict } from '@kestrel/factories';
import { jobNotice } from '../shared/job-notices.ts';
import { randomUUID } from 'node:crypto';
import { computerIdOf, type AccountComputers } from '@kestrel/agent-contract/computers';
import { Refused } from '@kestrel/agent-contract/core';
import { missedForRoom, workflowJobRefusal, quietOutcome, bookWithChange, bookWithCleared, bookWithNew, bookWithout, jobFieldsOf, jobOf, jobProblem, jobsOf, jobWithdrawalKey, JOB_RUNS_KEPT, isCleared, isExecutedRun, isScheduledResult, recentJobRuns, LOCAL_JOB_MACHINE, MAX_JOBS, type Job, type JobFields, type JobRun, type JobRunStatus, type JobOutcome } from '@kestrel/factories';
import { isTestRun, startedByHand, occurrencesOf, nextOccurrence, scheduleWords, upcoming } from '@kestrel/agent-contract/workflows';
import type { JobsBook } from './book.ts';

export class JobsService {
  privateJob?: (job: Job) => Promise<boolean>;
  preflightHere?: (id: string, remote?: boolean) => Promise<JobPreflightLine[]>;
  runHere?: (id: string, runId: string, remote?: boolean) => Promise<{ sessionId: string }>;
  /** A pre-flight, Run now or test run on another computer of the job's list, through the funnel (`held.perform(op, args, { at })`). */
  perform?: (machine: string, op: 'job.preflight' | 'job.run', args: { jobId: string; runId?: string }) => Promise<unknown>;

  /** Whether this computer has the job (the funnel's `job`). */
  async exists(id: string): Promise<boolean> {
    return jobOf(await this.book.book(), id) !== null;
  }

  async action(id: string, op: 'job.preflight' | 'job.run', input: Record<string, unknown>) {
    const job = jobOf(await this.book.book(), id);
    if (!job) throw new Refused('This job no longer exists.');
    if (input.machine !== undefined && typeof input.machine !== 'string') throw new Refused('Choose a computer.');
    const runId = input.runId;
    if (op === 'job.run' && (typeof runId !== 'string' || !/^[\w-]{1,128}$/.test(runId))) throw new Refused('Give the run a valid id.');
    const machines = typeof input.machine === 'string' ? [input.machine] : op === 'job.preflight' && !(await this.privateJob?.(job)) ? job.on : [this.machine()];
    const onMachine = async (machine: string) => {
      if (!job.on.includes(machine) && machine !== this.machine()) throw new Refused('This computer is not in the job’s computer list.');
      if (machine === this.machine() || machine === LOCAL_JOB_MACHINE) {
        if (op === 'job.preflight' && this.preflightHere) return this.preflightHere(id);
        if (op === 'job.run' && this.runHere) return this.runHere(id, runId as string);
        throw new Refused('Scheduled job actions are unavailable here.');
      }
      if (await this.privateJob?.(job)) throw new Refused('This job stays on this computer.');
      if (!this.perform) throw new Refused('Scheduled job actions on other computers are unavailable here.');
      try {
        return await this.perform(machine, op, { jobId: id, ...(op === 'job.run' ? { runId: runId as string } : {}) });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (reason.includes('not something Kestrel Connect does')) throw new Refused(`Update Kestrel on ${this.computerName?.(machine) ?? 'that computer'} to use scheduled job actions.`);
        throw error;
      }
    };
    if (op === 'job.run') return onMachine(machines[0]!);
    return Promise.all(machines.map(async (machine) => {
      try {
        return { machine, lines: await onMachine(machine) };
      } catch (error) {
        return { machine, lines: [{ check: 'Computer', ok: false, detail: error instanceof Error ? error.message : 'That computer cannot be reached.' }] };
      }
    }));
  }

  computers: () => { id: string; name: string }[] = () => [{ id: this.here(), name: 'This computer' }];
  /** The account's computers with what is known of the list, by which a name is read; the plain list when not set. */
  accountComputers: () => AccountComputers = () => ({ state: 'read', here: this.here(), computers: this.computers() });
  projectNames?: () => Promise<ReadonlyMap<string, string>>;
  resolveProject?: (given: string) => Promise<string>;
  /** A preset named by id or name, as the job stores it: its id (shared/who-does-what.ts `presetNamed`). Refused when there is none. */
  resolvePreset?: (given: string) => Promise<string>;

  here(): string { return this.machine(); }

  nameOf(id: string): string {
    return this.computers().find((computer) => computer.id === id)?.name ?? this.computerName?.(id) ?? id;
  }

  resolveComputer(name: string): string {
    const found = computerIdOf(name, this.accountComputers());
    if ('problem' in found) throw new Refused(found.problem);
    return found.id;
  }

  requireKnownComputers(on: readonly string[]): void {
    const known = new Set(this.computers().map(({ id }) => id));
    if (on.some((id) => !known.has(id))) throw new Refused('A selected computer is no longer in your account.');
  }

  requireRunComputer(job: Job, machine: string): void {
    this.requireKnownComputers([machine]);
    if (!job.on.includes(machine)) throw new Refused('This computer is not in the job’s computer list.');
  }

  async read(id: string): Promise<JobsView[number]> {
    const job = (await this.view()).find((row) => row.id === id);
    if (!job) throw new Refused('This job no longer exists.');
    return job;
  }

  describe(job: JobsView[number], full = false) {
    // The same rows the page reads (this computer's records merged with the service's verdicts), so a skip reported only
    // to the service is a skip here too and an unknown one stays unknown.
    const records = new Map(job.runs.map(run => [run.occurrence, run]));
    const summaryOf = (row: JobRunRow) => {
      const record = records.get(row.occurrence);
      if ((record?.claim?.by ?? null) === row.computer && record?.end?.outcome === row.outcome) return record.end.summary;
      const verdict = job.verdicts?.[row.occurrence];
      if (!verdict) return '';
      return job.jobEvents?.find(({ key }) => key === `${job.id}|${row.occurrence}|${verdict.state}|${verdict.holder}`)?.body ?? '';
    };
    const finished = job.runRows.filter((row) => row.outcome !== 'running');
    const history = finished.slice(0, JOB_RUNS_KEPT)
      .map((row) => ({ occurrence: row.occurrence, at: row.at, outcome: row.outcome, ...(row.test ? { test: true } : {}), ...(full ? { summary: summaryOf(row).slice(0, 1000) } : {}) }));
    const last = finished.find(isExecutedRun);
    return {
      id: job.id, name: job.def.name.slice(0, 200), paused: job.paused,
      schedule: scheduleWords(job.schedule), zone: job.schedule.zone, nextRun: job.nextRun,
      computers: job.on.map((id) => this.nameOf(id)),
      lastRun: last ? { occurrence: last.occurrence, at: last.at, outcome: last.outcome } : null,
      ...(full ? { definition: job.def, startDate: job.schedule.from, runs: history } : {}),
    };
  }

  async checkProposal(raw: Record<string, unknown>, existing?: Job) {
    if (typeof raw.project !== 'string' || !this.resolveProject) throw new Refused('Choose a registered project.');
    const project = await this.resolveProject(raw.project);
    if (!Array.isArray(raw.on) || !raw.on.every((name) => typeof name === 'string')) throw new Refused('Choose computers by name.');
    const on = raw.on.map((name: string) => this.resolveComputer(name));
    const { name, prompt, preset: named, agent, model, timeoutMinutes, retryElsewhere, tellWhenDone, readOnly, skipUnless = null, reuseSession, needs = [], check = null } = raw;
    const preset = typeof named === 'string' && named.trim() && this.resolvePreset ? await this.resolvePreset(named.trim()) : named;
    const candidate = { def: { name, project, prompt, preset, agent, model, timeoutMinutes, retryElsewhere, tellWhenDone, readOnly, skipUnless, reuseSession, needs, check }, schedule: raw.schedule, on, paused: existing?.paused ?? false };
    const problem = jobProblem(candidate);
    if (problem) throw new Refused(problem);
    if (!existing && (await this.view()).length >= MAX_JOBS) throw new Refused('Delete a job before creating another.');
    const fields = jobFieldsOf(candidate as JobFields);
    const privateJob = await this.privateJob?.({ ...fields, id: existing?.id ?? '', head: existing?.head ?? { by: this.machine(), at: this.now() }, runs: [] }) ?? false;
    if (privateJob) fields.on = [this.machine()];
    return { fields, privateJob, nextRuns: upcoming(fields.schedule, this.now(), 3) };
  }

  verdict?: (job: string, occurrence: string) => JobVerdict | undefined;
  /** The service's verdict on something that arrived for a workflow (workflows/inputs/missed.ts reads it). */
  arrivalVerdict?: (workflow: string, arrival: string) => JobVerdict | undefined;
  computerName?: (id: string) => string;
  /** What of a job the service has no room for now (scheduler.ts `roomOf`). */
  room?: (job: string) => JobRoom | undefined;
  private readonly listeners = new Set<() => void>();

  refresh(): void { for (const listener of this.listeners) listener(); }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    const off = this.book.onChange(listener);
    return () => { off(); this.listeners.delete(listener); };
  }

  constructor(
    readonly book: JobsBook,
    private readonly machine: () => string,
    private readonly now = Date.now,
    private readonly projectKey: (project: string) => Promise<string> = async (project) => project,
  ) {}

  private async definition(value: unknown): Promise<unknown> {
    const def = value as Partial<JobFields['def']> | null;
    if (!def || typeof def.project !== 'string') return value;
    return { ...def, project: await this.projectKey(def.project) };
  }

  async view(): Promise<JobsView> {
    const jobs = jobsOf(await this.book.book());
    const machine = this.machine();
    const now = this.now();
    const projects = jobs.length ? await this.projectNames?.() : undefined;
    return Promise.all(jobs.map(async (job) => {
      const staysHere = await this.privateJob?.(job) ?? false;
      const nextRun = job.paused ? null : nextOccurrence(job.schedule, now);
      const occurrences = new Set(job.runs.map((run) => run.occurrence));
      if (nextRun) occurrences.add(nextRun.id);
      if (machine !== LOCAL_JOB_MACHINE) {
        for (const occ of occurrencesOf(job.schedule, Math.max(job.head.at, now - 30 * 86_400_000), now)) occurrences.add(occ.id);
      }
      const verdicts = Object.fromEntries([...occurrences].flatMap((occ) => {
        const row = machine === LOCAL_JOB_MACHINE ? undefined : this.verdict?.(job.id, occ);
        return row ? [[occ, row] as const] : [];
      }));
      const localFailures = job.runs.filter((run) => run.end &&
        (run.end.outcome === 'skipped' ? false : run.end.outcome === 'ok' ? job.def.tellWhenDone && run.claim?.by === machine :
          machine === LOCAL_JOB_MACHINE ? !run.claim || run.claim.by === machine :
            // The service tells of every other failure; of a run it had no room for it knows nothing.
            missedForRoom(run) && !verdicts[run.occurrence])).map((run) => run.occurrence);
      const jobEvents = Object.entries(verdicts).flatMap(([occ, row]) => {
        const run = job.runs.find((run) => run.occurrence === occ);
        const takeover = row.state === 'held' && row.previousHolder && row.holder;
        if (!takeover && row.state !== 'expired' && row.state !== 'failed') return [];
        const holder = takeover ? row.previousHolder : row.holder;
        const name = (id: string | null) => id ? this.computerName?.(id) ?? id : '';
        const cause = !holder ? 'unclaimed' : row.state === 'failed' || takeover && row.previousState === 'failed' ? 'failed' : 'expired';
        const claim = run?.claim?.by === holder ? run.claim : undefined;
        const summary = claim && run?.end && reportedStateOf(run.end.outcome) === 'failed' ? run.end.summary : undefined;
        return [{ key: `${job.id}|${occ}|${row.state}|${row.holder}`, sessionId: claim?.session ?? '',
          body: jobNotice(job.def.name, cause, name(holder), summary, takeover ? name(row.holder) : undefined) }];
      });
      const byOccurrence = new Map(job.runs.map((run) => [run.occurrence, run]));
      const ordered = [...occurrences].flatMap((occurrence): JobRunRow[] => {
        const run = byOccurrence.get(occurrence);
        const verdict = verdicts[occurrence];
        const test = isTestRun(occurrence);
        const holder = verdict?.holder ?? run?.claim?.by ?? null;
        const outcome = runStatusOf(run, verdict, holder, startedByHand(occurrence));
        if (!outcome) return [];
        const at = run?.claim?.at ?? run?.end?.at ?? Number(occurrence) * 60_000;
        return [{
          occurrence, at,
          outcome, computer: holder,
          sessionId: outcome !== 'preflight' && outcome !== 'skipped' && run?.claim?.by === holder ? run?.claim?.session ?? null : null,
          test,
          ...(!test && !quietOutcome(outcome) && isCleared(job.cleared, { occurrence, computer: holder, at }) ? { cleared: true as const } : {}),
        }];
      }).sort((a, b) => b.at - a.at);
      // History keeps the latest run that did its work, as Last run reads it; the failure notice is read from every
      // occurrence, so what history leaves out never hides one.
      const runRows = recentJobRuns(ordered, isExecutedRun);
      const last = ordered.find(isScheduledResult);
      const failed = last && !quietOutcome(last.outcome) && !last.cleared ? last : null;
      const failedRun = failed && byOccurrence.get(failed.occurrence);
      const failure = failedRun && failed.outcome === 'missed' && missedForRoom(failedRun)
        ? `${jobNotice(job.def.name, 'unclaimed', '')}\n${failedRun.end!.summary}`
        : failed
        ? jobEvents.find(({ key }) => key.startsWith(`${job.id}|${failed.occurrence}|`))?.body
          ?? jobNotice(job.def.name,
            failed.outcome === 'missed' ? 'unclaimed' : failed.outcome === 'timed-out' || failed.outcome === 'no-report' ? 'expired' : 'failed',
            failed.computer ? this.nameOf(failed.computer) : 'this computer', byOccurrence.get(failed.occurrence)?.end?.summary)
        : null;
      const room = staysHere || job.paused ? undefined : this.room?.(job.id);
      return { ...job, ...(room ? { room } : {}), effectiveComputers: staysHere ? [machine] : job.on, zone: job.schedule.zone, projectName: projects?.get(job.def.project) ?? job.def.project,
        nextRun, scheduleText: scheduleWords(job.schedule), staysHere, runRows, failure, failedRun: failed?.occurrence ?? null, failedOn: failed?.computer ?? null, localFailures, verdicts, jobEvents };
    }));
  }

  async accountView(): Promise<JobsView> {
    const jobs = this.machine() === LOCAL_JOB_MACHINE ? [] : await this.view();
    const visible = await Promise.all(jobs.map(async (job) => {
      if (job.staysHere) return null;
      const runs = job.runs.map((run) => run.end && holdsKey(run.end.summary) ? { ...run, end: { ...run.end, summary: '' } } : run);
      const jobEvents = job.jobEvents?.filter(({ body }) => !holdsKey(body));
      return { ...job, runs, jobEvents, failure: job.failure && !holdsKey(job.failure) ? job.failure : null };
    }));
    return visible.filter((job) => job !== null);
  }

  async create(raw: Record<string, unknown>): Promise<JobsView> {
    await this.createJob(raw);
    return this.view();
  }

  async createJob(raw: Record<string, unknown>): Promise<{ id: string }> {
    const id = randomUUID();
    const fields = { def: await this.definition(raw.def), schedule: raw.schedule, on: raw.on, paused: raw.paused ?? false };
    const problem = jobProblem(fields);
    if (problem) throw new Refused(problem);
    await this.book.change((book, at) => {
      if (jobsOf(book).length >= MAX_JOBS) throw new Refused('Delete a job before creating another.');
      return { book: bookWithNew(book, id, { at, by: this.machine() }, jobFieldsOf(fields as JobFields), at), answer: undefined };
    });
    return { id };
  }

  async edit(id: string, raw: Record<string, unknown>): Promise<JobsView> {
    const def = 'def' in raw ? await this.definition(raw.def) : undefined;
    // Privacy reads the workspace. Resolve it before the book's database transaction owns the access queue.
    const current = 'def' in raw || 'schedule' in raw ? jobOf(await this.book.book(), id) : null;
    const candidate = current && {
      ...current, def: def ?? current.def, schedule: 'schedule' in raw ? raw.schedule : current.schedule,
    };
    const stays = candidate && !jobProblem(candidate) && await this.privateJob?.(candidate as Job);
    await this.book.change((book, at) => {
      const job = jobOf(book, id);
      if (!job) throw new Refused('This job no longer exists.');
      const kept = workflowJobRefusal(job);
      if (kept) throw new Refused(kept);
      const fields = {
        def: 'def' in raw ? def : job.def,
        schedule: 'schedule' in raw ? raw.schedule : job.schedule,
        on: 'on' in raw ? raw.on : job.on,
        paused: 'paused' in raw ? raw.paused : job.paused,
      };
      const problem = jobProblem(fields);
      if (problem) throw new Refused(problem);
      const definition = jobFieldsOf(fields as JobFields);
      const changed = bookWithChange(book, id, definition, at);
      const withdrawn = stays && this.machine() !== LOCAL_JOB_MACHINE
        ? stampSet(changed, { [jobWithdrawalKey(id)]: this.machine() }, at) : changed;
      return { book: withdrawn, answer: undefined };
    });
    return this.view();
  }

  pause(id: string): Promise<JobsView> { return this.edit(id, { paused: true }); }
  resume(id: string): Promise<JobsView> { return this.edit(id, { paused: false }); }

  /**
   * Clears a job's failure, or takes that back: the run stays in the history and the job no longer needs attention, on
   * every computer. `occurrence` and `computer` are the failure the user saw; a newer one, or the same occurrence failing on
   * the computer that took it over, is not cleared with it, nor does Undo take back a later clear.
   */
  async clearFailure(id: string, occurrence: unknown, computer: unknown, cleared = true): Promise<JobsView> {
    const job = await this.read(id);
    if (cleared && job.failedRun === null) return this.view();
    if (cleared && (job.failedRun !== occurrence || job.failedOn !== computer)) throw new Refused('This job failed again since. Look at the newer error first.');
    const row = job.runRows.find((run) => run.occurrence === occurrence);
    // A failure older than the history kept still clears: by its occurrence, whose moment its id says.
    const value = { occurrence: String(occurrence), computer: job.failedOn, at: row?.at ?? Number(occurrence) * 60_000 };
    await this.book.change((book, at) => {
      const current = jobOf(book, id);
      if (!current) throw new Refused('This job no longer exists.');
      if (!cleared && !current.cleared) return { book, answer: undefined };
      if (!cleared && (current.cleared!.occurrence !== occurrence || current.cleared!.computer !== computer)) throw new Refused('A later error of this job was cleared since, so this one stays cleared.');
      return { book: bookWithCleared(book, id, cleared ? value : null, at), answer: undefined };
    });
    return this.view();
  }

  async delete(id: string): Promise<JobsView> {
    await this.book.change((book, at) => {
      const job = jobOf(book, id);
      if (!job) throw new Refused('This job no longer exists.');
      const kept = workflowJobRefusal(job);
      if (kept) throw new Refused(kept);
      return { book: bookWithout(book, id, at), answer: undefined };
    });
    return this.view();
  }
}

function reportedStateOf(outcome: JobOutcome) {
  return outcome === 'skipped' || outcome === 'ok' ? 'ok' : 'failed';
}

/**
 * One occurrence's status. The holder's own record wins when it agrees with the service's terminal verdict; otherwise a
 * finished verdict says skipped or not only through its `skipped` field. Without one (a service or computer from before
 * it) a scheduled run is `checked`: finished, its detail unknown; one started by hand never skips, so it is `ok`. Never read from the job's current definition.
 */
export function runStatusOf(run: JobRun | undefined, verdict: JobVerdict | undefined, holder: string | null, byHand: boolean): JobRunStatus | null {
  const end = run?.claim?.by === holder ? run?.end : undefined;
  if (end && reportedStateOf(end.outcome) === verdict?.state) return end.outcome;
  if (verdict?.state === 'held') return 'running';
  if (verdict?.state === 'expired') return holder ? 'timed-out' : 'missed';
  if (verdict?.state === 'ok') return verdict.skipped === true ? 'skipped' : verdict.skipped === false || byHand ? 'ok' : 'checked';
  if (verdict?.state === 'failed') return 'failed';
  return run?.end?.outcome ?? (run?.claim ? 'running' : null);
}
