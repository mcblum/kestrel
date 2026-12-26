// A factory's schedule input (Factories design, sections 7 and 16: "a job whose work is 'start this workflow'", the
// input now the factory's). There is no second scheduler: each schedule input is kept as a job in the account's jobs book
// (shared/account-jobs.ts, its `def.factoryInput` naming the factory and the input), and the jobs scheduler runs it on
// time, claims it through the expectation on Kestrel Connect, tells the user of a run nobody picked up, and shows its
// runs, by the functions it has. Its run is an arrival at the factory (jobs/start.ts hands it to the intake, already
// claimed), and it is over once the arrival was taken.
//
// `factoryJobsWanted` is the one rule for which jobs the factories want: one per schedule input that is switched on, of
// a factory with a project to keep the job in, paused while the schedule kind is switched off. Which computers are there
// now decides nothing about that: a job whose computers cannot be found is kept, naming them as the workflow does, and
// each of its runs says so (jobs/scheduler.ts `failWithoutComputer`). A job goes only when the factories' book shows its
// input is gone, off or left without a project (`inputEnded`). The reconciler carries it out whenever the factories, the
// switches, the account's computers or the jobs change, through the one background runner; a job from before inputs
// moved (`def.workflow`) is removed by it.
import type { Background } from '../../background/registry.ts';
import { Runner } from '../../background/runner.ts';
import { workflowsOf, inputSwitchesOf } from '@kestrel/factories';
import { computersById, computersIn, type AccountComputers } from '@kestrel/agent-contract/computers';
import { factoriesOf, factoryHeadKey, factoryInputsOf, factoryOf, inputKey, inputOfField, type FactoryInput } from '@kestrel/agent-contract/factories';
import { bookWithChange, bookWithNew, bookWithout, jobFieldsOf, jobsOf, LOCAL_JOB_MACHINE, MAX_JOBS, scheduleArrivalKey, type Job, type JobFactoryInput, type JobFields } from '@kestrel/factories';
import type { Fields } from '@kestrel/agent-contract/sidebar';
import type { Arrival, InputSwitches } from '@kestrel/agent-contract/workflows';
import { scheduleWords, type JobOccurrence } from '@kestrel/agent-contract/workflows';
import type { FieldBook } from '../../field-book.ts';

/** How long a schedule's run has to start its run. */
const START_MINUTES = 10;

/** The id of the job that keeps a factory's schedule input. */
export const factoryJobId = (factory: string, input: string): string => `fi-${factory}-${input}`.slice(0, 120);

/** A factory with its schedule inputs, and the workflows (for a pin's project and computers), as the rule reads them. */
export interface ScheduleFactory {
  id: string;
  name: string;
  projects: readonly string[];
  inputs: readonly FactoryInput[];
}

/** What the rule is worked out from. */
export interface ScheduleWorld {
  factories: readonly ScheduleFactory[];
  workflows: readonly { id: string; def: { project: string; on: readonly string[] } }[];
  switches: InputSwitches;
  account: AccountComputers;
  /** The jobs kept now, by id: a job goes on where it is while where it should be cannot be told. */
  jobs: ReadonlyMap<string, Pick<Job, 'head' | 'on' | 'def'>>;
}

/**
 * The computers a schedule's job runs on. `named`: what its pinned workflow names, or null when it is pinned to one that
 * is not here. A list that cannot be read now changes nothing, and what means no computer stays as the workflow names it,
 * never another computer in its place.
 */
function jobComputers(named: readonly string[] | null, account: AccountComputers, job: Pick<Job, 'head' | 'on'> | undefined): string[] {
  const here = account.here ?? LOCAL_JOB_MACHINE;
  // Signed out, a job of the account is not this computer's to move.
  if (account.state === 'none') return job && job.head.by !== LOCAL_JOB_MACHINE ? job.on : [here];
  if (job && (named === null || account.state === 'unread')) return job.on;
  // None named is any of them: where the job is already, so two computers never pass it back and forth.
  if (!named?.length) return job && computersIn(job.on, account).ids.length > 0 ? job.on : [here];
  const { ids } = computersIn(named, account);
  return ids.length > 0 ? ids : computersById(named, account);
}

/** The jobs the factories want: one per schedule input switched on, by its id. */
export function factoryJobsWanted({ factories, workflows, switches, account, jobs }: ScheduleWorld): Map<string, JobFields> {
  const wanted = new Map<string, JobFields>();
  for (const f of factories) {
    for (const input of f.inputs) {
      if (input.spec.kind !== 'schedule' || !input.on) continue;
      const id = factoryJobId(f.id, input.id);
      const job = jobs.get(id);
      const w = input.pin ? workflows.find((x) => x.id === input.pin!.workflow) : undefined;
      // The job is kept in the project the input sends to, else the factory's first: a job lives in a project.
      const project = input.pin?.project ?? (w && w.def.project !== 'all' ? w.def.project : f.projects[0]);
      if (!project) continue;
      wanted.set(id, jobFieldsOf({
        def: { name: `${f.name}: ${input.name}`.slice(0, 120), project, prompt: input.spec.text || `What arrives at ${f.name} on its schedule.`, timeoutMinutes: START_MINUTES, needs: [], check: null, factoryInput: { factory: f.id, input: input.id } },
        schedule: input.spec.schedule,
        on: jobComputers(input.pin && !w ? null : (w?.def.on ?? []), account, job),
        paused: !switches.schedule,
      }));
    }
  }
  return wanted;
}

/**
 * Whether the factories' book shows that a schedule's job is over: its factory deleted, its input removed, switched off or
 * no schedule any more, or the `project` the job is kept in taken out with none left to keep it in. Only what the book
 * says is over is: a removal is written there as null. A factory, an input or a project that is not here (the job may
 * arrive before them), or cannot be read, shows nothing.
 */
export function inputEnded(book: Fields, workflows: ScheduleWorld['workflows'], at: JobFactoryInput, project: string): boolean {
  const head = book[factoryHeadKey(at.factory)];
  if (!head) return false;
  if (head[1] === null) return true;
  const factory = factoryOf(book, at.factory);
  if (!factory) return false;
  const stored = book[inputKey(at.factory, at.input)];
  if (!stored) return false;
  if (stored[1] === null) return true;
  const input = inputOfField(inputKey(at.factory, at.input), stored[1]);
  if (!input) return false;
  if (input.spec.kind !== 'schedule' || !input.on) return true;
  if (input.pin?.project || factory.projects.length > 0) return false;
  if (book[`f|${at.factory}|p|${project}`]?.[1] !== null) return false;
  const w = input.pin ? workflows.find((x) => x.id === input.pin!.workflow) : undefined;
  return input.pin ? w !== undefined && w.def.project === 'all' : true;
}

/**
 * The jobs book with the factories' jobs as they want them: added, changed, and removed when `ended` says their input is
 * over (or it moved). `onlyMissing`: those there are left as they are, for a pass a change of the jobs alone asked for:
 * two computers that know the account differently would otherwise write one job over and over.
 * An account has at most `MAX_JOBS` jobs: with no room left a schedule waits for some, as adding it would push another job
 * out, which the next pass would add again, without end.
 */
export function workflowJobsStep(jobs: Fields, wanted: ReadonlyMap<string, JobFields>, ended: (at: JobFactoryInput, project: string) => boolean, by: string, now: number, onlyMissing = false): Fields {
  let book = jobs;
  for (const job of jobsOf(jobs)) {
    const over = job.def.factoryInput ? !wanted.has(job.id) && ended(job.def.factoryInput, job.def.project) : job.def.workflow !== undefined && !wanted.has(job.id);
    if (over) book = bookWithout(book, job.id, now);
  }
  // Read after the removals, which may have made room.
  const have = new Map(jobsOf(book).map((job) => [job.id, job]));
  let room = MAX_JOBS - have.size;
  for (const [id, fields] of wanted) {
    const job = have.get(id);
    if (job) {
      if (!onlyMissing && JSON.stringify(jobFieldsOf(job)) !== JSON.stringify(fields)) book = bookWithChange(book, id, fields, now);
    } else if (room > 0) {
      book = bookWithNew(book, id, { at: now, by }, fields, now);
      room -= 1;
    }
  }
  return book;
}

/** What a schedule's run hands the intake: the factory, the input's text, and the occurrence it is unique by. */
export function scheduleArrival(job: Pick<Job, 'def' | 'schedule'>, occ: JobOccurrence): Arrival | null {
  const at = job.def.factoryInput;
  if (!at) return null;
  return {
    factory: at.factory,
    input: at.input,
    text: job.def.prompt,
    data: { scheduled: new Date(occ.at).toISOString() },
    key: scheduleArrivalKey(at.input, occ.id),
    from: { kind: 'schedule', label: `its schedule (${scheduleWords(job.schedule)})`, repository: null },
  };
}

export interface FactorySchedulesDeps {
  factories: FieldBook;
  workflows: FieldBook;
  jobs: FieldBook;
  registry: Background | null;
  /** The account's computers as they are known now, and told when that changes: first read, one joined, left or renamed. */
  computers(): AccountComputers;
  onComputers?: (listener: () => void) => () => void;
  switches?: () => Promise<InputSwitches>;
  onSwitch?: (listener: () => void) => () => void;
}

/** What a pass was asked for: everything, or only the jobs that are missing (`workflowJobsStep`). */
type Asked = 'all' | 'missing';

/** Keeps the jobs book in step with the factories' schedule inputs. */
export class FactorySchedules {
  private readonly runner: Runner<Asked>;
  private readonly unwatch: (() => void)[];

  constructor(private readonly deps: FactorySchedulesDeps) {
    this.runner = new Runner<Asked>({
      name: 'factory schedules', failure: "could not keep the factories' schedules", registry: deps.registry,
      pass: (asked) => this.pass(asked), merge: (a, b) => (a === 'all' || b === 'all' ? 'all' : 'missing'),
    });
    const all = () => this.kick();
    this.unwatch = [
      deps.factories.onChange(all), deps.workflows.onChange(all), deps.jobs.onChange(() => this.kick('missing')),
      ...(deps.onComputers ? [deps.onComputers(all)] : []), ...(deps.onSwitch ? [deps.onSwitch(all)] : []),
    ];
    this.kick();
  }

  kick(asked: Asked = 'all'): void {
    void this.runner.run(asked);
  }

  private async pass(asked: Asked): Promise<void> {
    const [factoriesBook, workflowsBook] = await Promise.all([this.deps.factories.book(), this.deps.workflows.book()]);
    const factories = factoriesOf(factoriesBook).map((f) => ({ id: f.id, name: f.name, projects: f.projects, inputs: factoryInputsOf(factoriesBook, f.id) }));
    const workflows = workflowsOf(workflowsBook);
    // With Factories switched off every input kind reads as off (workflows/service.ts `switches`), so every schedule job is paused.
    const switches = this.deps.switches ? await this.deps.switches() : inputSwitchesOf(workflowsBook);
    const account = this.deps.computers();
    // Being signed out of or switched: this computer does not know whose jobs these are. Told again when it does.
    if (account.state === 'unread' && account.here === null) return;
    await this.deps.jobs.change((book, now) => {
      const jobs = new Map(jobsOf(book).map((job) => [job.id, job]));
      const wanted = factoryJobsWanted({ factories, workflows, switches, account, jobs });
      const ended = (at: JobFactoryInput, project: string) => inputEnded(factoriesBook, workflows, at, project);
      return { book: workflowJobsStep(book, wanted, ended, account.here ?? LOCAL_JOB_MACHINE, now, asked === 'missing'), answer: undefined };
    });
  }

  async close(): Promise<void> {
    this.unwatch.forEach((off) => off());
    await this.runner.close();
  }
}
