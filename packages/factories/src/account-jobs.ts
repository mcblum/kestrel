import { boundFields, fieldFits, keepFields, sameValue, stampSet, type Fields, type FieldValue } from '@kestrel/agent-contract/sidebar';
import { isTestRun, scheduleProblem, startedByHand, type JobSchedule } from '@kestrel/agent-contract/workflows';
import { repositoryKey } from '@kestrel/agent-contract/factories';
import { holdsKey } from '@kestrel/agent-contract/projects';

export const JOBS_LIST = 'jobs';
export const jobsLabel = (machine: string): string => `jobs|${machine}`;
export const LOCAL_JOB_MACHINE = 'local';
export const MAX_JOBS = 100;
export const MAX_JOB_PROMPT = 20_000;
export const JOB_RUNS_KEPT = 30;

export interface JobDefinition {
  name: string;
  project: string;
  prompt: string;
  preset?: string;
  agent?: 'claude' | 'codex' | 'opencode';
  model?: string;
  timeoutMinutes: number;
  retryElsewhere?: boolean;
  tellWhenDone?: boolean;
  /** The run may read and may not edit files or run commands; absent or false, it runs in Auto. */
  readOnly?: boolean;
  /** A shell line run in the project's folder before a scheduled run: any exit but 0 skips the run, quietly. */
  skipUnless?: string | null;
  /** A scheduled run goes on in the session the last one left on this computer, instead of a new one. */
  reuseSession?: boolean;
  needs: string[];
  check: string | null;
  /**
   * A workflow's schedule input (Factories design, section 7): its run starts a run of that workflow instead of a
   * session with the prompt, and it is kept by the workflow (workflows/inputs/schedule.ts), never edited as a job.
   */
  workflow?: JobWorkflow;
  /**
   * A factory's schedule input (Factories design, section 16): its run is an arrival at that factory through that input,
   * taken by the intake (workflows/inputs/schedule.ts); kept by the factory, never edited as a job. `workflow` is the
   * same from before inputs moved to the factory, and such a job is removed once its input moved.
   */
  factoryInput?: JobFactoryInput;
}

/** Which factory, and which of its inputs, a job's runs arrive through. */
export interface JobFactoryInput { factory: string; input: string }
const isJobFactoryInput = (value: unknown): value is JobFactoryInput => {
  const v = value as Partial<JobFactoryInput> | null;
  return typeof v === 'object' && v !== null && typeof v.factory === 'string' && /^[\w-]{1,80}$/.test(v.factory) && typeof v.input === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(v.input);
};

/** What a factory schedule's run is unique by at its factory: the arrival's key, which the run it starts keeps (`input.key`). */
export const scheduleArrivalKey = (input: string, occurrence: string): string => `schedule|${input}|${occurrence}`;

/** Which workflow, and which of its inputs, a job's runs start. */
export interface JobWorkflow { id: string; input: number }
const isJobWorkflow = (value: unknown): value is JobWorkflow => {
  const v = value as Partial<JobWorkflow> | null;
  return typeof v === 'object' && v !== null && typeof v.id === 'string' && /^[\w-]{1,80}$/.test(v.id) && Number.isInteger(v.input) && (v.input as number) >= 0 && (v.input as number) < 8;
};
/** Why a job cannot be changed as a job: it is a workflow's schedule. Null for any other. */
export const workflowJobRefusal = (job: Pick<Job, 'def'> | null): string | null =>
  job?.def.factoryInput ? "This schedule is an input of the factory it belongs to; change it on that factory's inputs."
  : job?.def.workflow ? `This schedule starts the workflow it belongs to; change it on that workflow (Factories → its definition).` : null;

export interface JobFields {
  def: JobDefinition;
  schedule: JobSchedule;
  on: string[];
  paused: boolean;
}
export interface JobHead { at: number; by: string }
export interface JobClaim { by: string; session: string; at: number }
export type JobOutcome = 'ok' | 'failed' | 'no-report' | 'timed-out' | 'preflight' | 'missed' | 'skipped';
/**
 * `checked`: the account saw the run finish without a failure, but neither this computer's record nor the service said
 * whether it did its work or its own check skipped it (a service or computer from before reports carried `skipped`).
 * It is never read as a skip, and never as a run that did its work.
 */
export type JobRunStatus = JobOutcome | 'running' | 'checked';
const OUTCOME_WORDS: Record<JobRunStatus, string> = {
  ok: 'Succeeded', failed: 'Failed', 'no-report': 'No report', 'timed-out': 'Timed out', preflight: 'Pre-flight failed',
  missed: 'Missed', skipped: 'Skipped', checked: 'Finished · report unavailable', running: 'Running',
};
/** What a run's result is called, from its recorded outcome alone: never read from what the agent wrote. */
export const jobOutcomeWords = (outcome: JobRunStatus): string => OUTCOME_WORDS[outcome];
/** A run, scheduled or by Run now, that did its work and came to a result: what Last run reports, and what history always keeps one of. */
export const isExecutedRun = (run: { test: boolean; outcome: JobRunStatus }): boolean =>
  !run.test && (run.outcome === 'ok' || run.outcome === 'failed' || run.outcome === 'no-report' || run.outcome === 'timed-out');
/** An outcome of a run that counts (never a test's) someone may need telling about or that settles whether the job needs attention (failure notices). */
export const isScheduledResult = (run: { test: boolean; outcome: JobRunStatus }): boolean =>
  !run.test && run.outcome !== 'running' && run.outcome !== 'skipped' && run.outcome !== 'checked';
/** An outcome nobody needs telling about: the run worked, or its own check said there was nothing to do. */
export const quietOutcome = (outcome: JobRunStatus): boolean => outcome === 'checked' || outcome === 'ok' || outcome === 'skipped' || outcome === 'running';
/** The longest command a job carries (its check, and the one that decides whether to run). */
export const JOB_COMMAND_MAX = 2000;
/** The longest report a run keeps; a longer one is cut and ends with an ellipsis. A report this long may have been cut. */
export const JOB_SUMMARY_MAX = 2000;
export const clipJobSummary = (text: string): string => text.length > JOB_SUMMARY_MAX ? `${text.slice(0, JOB_SUMMARY_MAX - 1)}…` : text;
export interface JobEnd { outcome: JobOutcome; summary: string; at: number }
export interface JobRun { occurrence: string; claim?: JobClaim; end?: JobEnd }
/**
 * Why a scheduled run was missed when Kestrel Connect had no room for it on the account until its window passed. The
 * words are the mark (`missedForRoom`): every computer that saw it writes the same end, and one from before the words
 * carries them on as any other summary.
 */
export const NO_ROOM_SUMMARY = 'Kestrel Connect had no room for another run on your account until its time had passed.';
/** A run missed for lack of room: the service never had it, so no notice of the service tells of it. */
export const missedForRoom = (run: Pick<JobRun, 'claim' | 'end'>): boolean =>
  !run.claim && run.end?.outcome === 'missed' && run.end.summary === NO_ROOM_SUMMARY;
/** The failure the user cleared: that occurrence as the computer named had it, and every result before `at`. */
export interface JobCleared { occurrence: string; computer: string | null; at: number }
export interface Job extends JobFields { id: string; head: JobHead; runs: JobRun[]; cleared?: JobCleared }

const headKey = (id: string) => `jh|${id}`;
export const jobWithdrawalKey = (id: string) => `jw|${id}`;
const prefix = (id: string) => `j|${id}|`;
const clearedKey = (id: string) => `${prefix(id)}cleared`;
const parts = ['def', 'schedule', 'on', 'paused'] as const;
const outcomes: readonly JobOutcome[] = ['ok', 'failed', 'no-report', 'timed-out', 'preflight', 'missed', 'skipped'];
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function jobProblem(value: unknown): string | null {
  const job = value as Partial<JobFields> | null;
  const def = job?.def;
  if (!def || !nonempty(def.name)) return 'Give the job a name.';
  if (!nonempty(def.project)) return 'Choose a project.';
  if (!nonempty(def.prompt) || def.prompt.length > MAX_JOB_PROMPT) return 'Enter a prompt of at most 20,000 characters.';
  if (def.factoryInput !== undefined) {
    if (!isJobFactoryInput(def.factoryInput) || def.workflow !== undefined || def.preset !== undefined || def.agent !== undefined || def.model !== undefined) return 'A factory\'s schedule names its factory and input, and no agent.';
  } else if (def.workflow !== undefined) {
    if (!isJobWorkflow(def.workflow) || def.preset !== undefined || def.agent !== undefined || def.model !== undefined) return 'A workflow\'s schedule names its workflow and input, and no agent.';
  } else if (def.preset === undefined ? !['claude', 'codex', 'opencode'].includes(def.agent ?? '') || typeof def.model !== 'string'
    : !nonempty(def.preset) || def.agent !== undefined || def.model !== undefined) return 'Choose a preset or an agent and model.';
  if (!Number.isInteger(def.timeoutMinutes) || def.timeoutMinutes < 1 || def.timeoutMinutes > 1440) return 'Choose a time limit between 1 minute and 24 hours.';
  if ([def.retryElsewhere, def.tellWhenDone, def.readOnly, def.reuseSession].some((flag) => flag !== undefined && typeof flag !== 'boolean')) return 'Choose whether to retry elsewhere, tell when done, run read-only or reuse the session.';
  if (def.skipUnless !== undefined && def.skipUnless !== null && (typeof def.skipUnless !== 'string' || def.skipUnless.length > JOB_COMMAND_MAX)) return `Use at most ${JOB_COMMAND_MAX} characters for the command that decides whether to run.`;
  if (!Array.isArray(def.needs) || !def.needs.every((name) => typeof name === 'string' && /^[\w.+-]+$/.test(name))) return 'List required commands by name.';
  if (def.check !== null && !nonempty(def.check)) return 'Enter a pre-flight command or leave it empty.';
  if (!Array.isArray(job.on) || !job.on.length || !job.on.every(nonempty) || new Set(job.on).size !== job.on.length) return 'Choose one or more distinct computers.';
  if (typeof job.paused !== 'boolean') return 'Choose whether the job is paused.';
  const problem = scheduleProblem(job.schedule);
  if (problem) return problem;
  return parts.every((part) => fieldFits(`j|job|${part}`, [1, jsonValue(job[part])])) ? null : 'The job has a field that is too large.';
}

const jsonValue = (value: unknown): FieldValue => value as FieldValue;

/** Reserve one history slot for the latest run that did its work (`isExecutedRun`) across long stretches of skips. */
export function recentJobRuns<T>(ordered: T[], isResult: (run: T) => boolean): T[] {
  const recent = ordered.slice(0, JOB_RUNS_KEPT);
  if (ordered.length > recent.length && !recent.some(isResult)) {
    const result = ordered.find(isResult);
    if (result) recent[recent.length - 1] = result;
  }
  return recent;
}

function runsOf(book: Fields, id: string): JobRun[] {
  const start = `${prefix(id)}r|`;
  const runs = new Map<string, JobRun>();
  for (const [key, [, value]] of Object.entries(book)) {
    if (!key.startsWith(start) || !value) continue;
    const [occurrence, part] = key.slice(start.length).split('|');
    if (!occurrence || !/^(?:-?\d+|t-[\w-]+)$/.test(occurrence)) continue;
    const run = runs.get(occurrence) ?? { occurrence };
    if (part === 'claim') {
      const claim = value as unknown as JobClaim;
      if (nonempty(claim.by) && nonempty(claim.session) && finite(claim.at)) run.claim = claim;
    }
    if (part === 'end') {
      const end = value as unknown as JobEnd;
      if (outcomes.includes(end.outcome) && typeof end.summary === 'string' && finite(end.at)) run.end = end;
    }
    if (run.claim || run.end) runs.set(occurrence, run);
  }
  const when = (run: JobRun) => startedByHand(run.occurrence) ? (run.claim?.at ?? run.end!.at) : Number(run.occurrence) * 60_000;
  const ordered = [...runs.values()].sort((a, b) => when(b) - when(a) || a.occurrence.localeCompare(b.occurrence));
  return recentJobRuns(ordered, run => !!run.end && isExecutedRun({ test: isTestRun(run.occurrence), outcome: run.end.outcome }));
}

/** Pull just the job fields from validated data before storing or displaying them. */
export function jobFieldsOf({ def, schedule, on, paused }: JobFields): JobFields {
  return {
    def: {
      name: def.name, project: def.project, prompt: def.prompt, timeoutMinutes: def.timeoutMinutes,
      needs: [...def.needs], check: def.check, retryElsewhere: def.retryElsewhere ?? false, tellWhenDone: def.tellWhenDone ?? false, readOnly: def.readOnly ?? false,
      skipUnless: def.skipUnless?.trim() || null, reuseSession: def.reuseSession ?? false,
      ...(def.factoryInput ? { factoryInput: { factory: def.factoryInput.factory, input: def.factoryInput.input } } : def.workflow ? { workflow: { id: def.workflow.id, input: def.workflow.input } } : def.preset === undefined ? { agent: def.agent!, model: def.model! } : { preset: def.preset }),
    },
    schedule: { rule: schedule.rule, zone: schedule.zone, from: schedule.from, ...(schedule.said !== undefined ? { said: schedule.said } : {}) },
    on: [...on], paused,
  };
}

/**
 * A workflow's schedule names its workflow as `workflow`, and as `factory` too, its name from before the rename (Factories
 * design, section 16), which a computer not yet updated reads. Written with both; read from either.
 */
const defOnWire = (def: unknown): unknown => {
  const d = def as JobFields['def'] | undefined;
  return d?.workflow ? { ...d, factory: d.workflow } : def;
};
const defOffWire = (def: unknown): unknown => {
  if (!def || typeof def !== 'object') return def;
  const { factory, ...rest } = def as JobFields['def'] & { factory?: JobWorkflow };
  return rest.workflow || !factory ? rest : { ...rest, workflow: factory };
};
const onWire = (part: (typeof parts)[number], value: unknown): unknown => (part === 'def' ? defOnWire(value) : value);

function clearedOf(book: Fields, id: string): JobCleared | null {
  const value = book[clearedKey(id)]?.[1] as unknown as JobCleared | null | undefined;
  if (!value || !nonempty(value.occurrence) || !finite(value.at) || (value.computer !== null && !nonempty(value.computer))) return null;
  return { occurrence: value.occurrence, computer: value.computer, at: value.at };
}

/** Whether a failed run was cleared. The same occurrence failing again on another computer is a new failure. */
export const isCleared = (cleared: JobCleared | undefined, run: { occurrence: string; computer: string | null; at: number }): boolean =>
  !!cleared && (run.occurrence === cleared.occurrence ? run.computer === cleared.computer : run.at < cleared.at);

/** The book with a job's failure cleared, or with that taken back (null). */
export const bookWithCleared = (book: Fields, id: string, cleared: JobCleared | null, now: number): Fields =>
  stampSet(book, { [clearedKey(id)]: cleared && jsonValue(cleared) }, now);

export function jobOf(book: Fields, id: string): Job | null {
  const head = book[headKey(id)]?.[1] as unknown as JobHead | null;
  if (!head || !finite(head.at) || !nonempty(head.by)) return null;
  const fields = Object.fromEntries(parts.map((part) => [part, part === 'def' ? defOffWire(book[prefix(id) + part]?.[1]) : book[prefix(id) + part]?.[1]])) as unknown as JobFields;
  if (jobProblem(fields)) return null;
  const cleared = clearedOf(book, id);
  return { id, head: { at: head.at, by: head.by }, ...jobFieldsOf(fields), runs: runsOf(book, id), ...(cleared ? { cleared } : {}) };
}

export function jobsOf(book: Fields): Job[] {
  return Object.keys(book).flatMap((key) => key.startsWith('jh|') ? jobOf(book, key.slice(3)) ?? [] : [])
    .sort((a, b) => b.head.at - a.head.at || a.id.localeCompare(b.id)).slice(0, MAX_JOBS);
}

export function bookWithNew(book: Fields, id: string, head: JobHead, fields: JobFields, now: number): Fields {
  return stampSet(book, { [headKey(id)]: jsonValue(head), ...Object.fromEntries(parts.map((part) => [prefix(id) + part, jsonValue(onWire(part, fields[part]))])) }, now);
}

export function bookWithChange(book: Fields, id: string, fields: Partial<JobFields>, now: number): Fields {
  const changes = parts.flatMap((part) => {
    const key = prefix(id) + part;
    const value = jsonValue(onWire(part, fields[part]));
    return part in fields && !sameValue(book[key]?.[1], value) ? [[key, value]] as const : [];
  });
  return changes.length ? stampSet(book, Object.fromEntries(changes), now) : book;
}

export function bookWithout(book: Fields, id: string, now: number): Fields {
  return stampSet(keepFields(book, (key) => !key.startsWith(prefix(id))), { [headKey(id)]: null, ...(book[jobWithdrawalKey(id)] ? { [jobWithdrawalKey(id)]: null } : {}) }, now);
}

export function bookWithRun(book: Fields, id: string, occurrence: string, part: 'claim' | 'end', value: JobClaim | JobEnd, now: number): Fields {
  if (!jobOf(book, id)) return book;
  const run = `${prefix(id)}r|${occurrence}|`;
  const changes = { [run + part]: jsonValue(value) };
  if (part === 'claim' && book[run + 'end']?.[1]) changes[run + 'end'] = null;
  return kept(stampSet(book, changes, now));
}

export interface JobPrivacy { keptOff: readonly string[]; me: string }
export const jobStays = (job: Job, privacy: JobPrivacy): boolean =>
  repositoryKey(`https://${job.def.project}`) !== job.def.project || privacy.keptOff.includes(job.def.project) ||
  [job.def.name, job.def.prompt, job.def.project, job.def.model ?? '', job.def.preset ?? '', job.def.check ?? '', job.def.skipUnless ?? '', job.schedule.said ?? '', ...job.def.needs].some(holdsKey);

function jobId(key: string): string | undefined {
  return /^(?:jh\||j\|)([^|]+)/.exec(key)?.[1];
}

export function kept(book: Fields, _known?: ReadonlySet<string> | null, privacy?: JobPrivacy, now = 0): Fields {
  const marks: Record<string, FieldValue> = {};
  const runs = new Map(jobsOf(book).filter((job) => {
    if (!privacy) return true;
    const key = jobWithdrawalKey(job.id);
    const by = book[key]?.[1];
    if (typeof by === 'string' && by !== privacy.me) return false;
    if (jobStays(job, privacy)) {
      if (job.head.by === LOCAL_JOB_MACHINE) return true;
      marks[key] = privacy.me;
      return true;
    }
    if (by === privacy.me) marks[key] = null;
    return true;
  })
    .map((job) => [job.id, new Set(job.runs.map((run) => run.occurrence))]));
  const bounded = keepFields(book, (key, stamped) => {
    if (key.startsWith('jw|')) return stamped[1] === null || typeof stamped[1] === 'string';
    const id = jobId(key);
    if (!id) return false;
    if (key === headKey(id) && stamped[1] === null) return true;
    if (!runs.has(id)) return false;
    const run = /^j\|[^|]+\|r\|([^|]+)\|(claim|end)$/.exec(key);
    return run ? runs.get(id)!.has(run[1]!) : key === headKey(id) || key === clearedKey(id) || parts.some((part) => key === prefix(id) + part);
  });
  if (!privacy) return bounded;
  const adopted = Object.fromEntries(Object.entries(marks).filter(([key, value]) => book[key]?.[1] !== value));
  for (const job of jobsOf(bounded)) {
    if (job.head.by !== LOCAL_JOB_MACHINE || jobStays(job, privacy)) continue;
    adopted[headKey(job.id)] = { ...job.head, by: privacy.me };
    if (job.on.includes(LOCAL_JOB_MACHINE)) {
      adopted[`${prefix(job.id)}on`] = [...new Set(job.on.map((id) => id === LOCAL_JOB_MACHINE ? privacy.me : id))];
    }
    if (job.cleared?.computer === LOCAL_JOB_MACHINE) adopted[clearedKey(job.id)] = jsonValue({ ...job.cleared, computer: privacy.me });
    for (const run of job.runs) {
      if (run.claim?.by === LOCAL_JOB_MACHINE) adopted[`${prefix(job.id)}r|${run.occurrence}|claim`] = { ...run.claim, by: privacy.me };
    }
  }
  return Object.keys(adopted).length ? stampSet(bounded, adopted, now) : bounded;
}

export function travelling(book: Fields, privacy: JobPrivacy): Fields {
  const blocked = new Set(jobsOf(book).filter((job) => jobStays(job, privacy)).map((job) => job.id));
  for (const [key, value] of Object.entries(book)) if (!fieldFits(key, value) && jobId(key)) blocked.add(jobId(key)!);
  const fields = keepFields(kept(book), (key) => !blocked.has(jobId(key)!) && typeof book[jobWithdrawalKey(jobId(key)!)]?.[1] !== 'string');
  const shared = Object.entries(fields).map(([key, stamped]) => {
    const [at, value] = stamped;
    if (key.endsWith('|end') && value !== null) {
      const end = value as unknown as JobEnd;
      return [key, [at, { outcome: end.outcome, at: end.at, summary: holdsKey(end.summary) ? '' : end.summary }]] as const;
    }
    return [key, stamped] as const;
  });
  return boundFields(Object.fromEntries(shared));
}

export const arriving = (book: Fields, privacy: JobPrivacy): Fields => travelling(book, privacy);

/** The mode a job's run starts in: Auto, or read-only when the job says so. Never Bypass, and never a mode that waits on an approval nobody is there to give. */
export const jobPermission = (def: Pick<JobFields['def'], 'readOnly'>): 'auto' | 'readonly' => (def.readOnly ? 'readonly' : 'auto');
/** How that is said on a job's page, its card and to an agent. */
export const jobModeWords = (def: Pick<JobFields['def'], 'readOnly'>): string => (def.readOnly ? 'Runs read-only: it can read, and cannot edit files or run commands.' : 'Runs in Auto.');

/**
 * How full a session's context window may be when a run goes on in it (`reuseSession`). At or past it the conversation
 * is compacted before the run starts; fixed, not a setting (Matt, 2026-12-10: "I agree with fixed!").
 */
export const REUSE_COMPACT_AT = 0.6;
/** Whether a reused session is compacted before its next run: only when its agent says how full it is, and it is this full. */
export const compactsBeforeRun = (usage: { usedTokens: number; windowTokens: number } | null): boolean =>
  usage !== null && usage.windowTokens > 0 && usage.usedTokens / usage.windowTokens >= REUSE_COMPACT_AT;
