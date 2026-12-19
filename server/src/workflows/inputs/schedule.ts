// A factory's schedule input (Factories design, sections 7 and 16: "a job whose work is 'start this workflow'", the
// input now the factory's). There is no second scheduler: each schedule input is kept as a job in the account's jobs book
// (shared/account-jobs.ts, its `def.factoryInput` naming the factory and the input), and the jobs scheduler runs it on
// time, claims it through the expectation on Kestrel Connect, tells the user of a run nobody picked up, and shows its
// runs, by the functions it has. Its run is an arrival at the factory (jobs/start.ts hands it to the intake, already
// claimed), and it is over once the arrival was taken.
//
// `factoryJobsWanted` is the one rule for which jobs the factories want: one per schedule input that is switched on, of
// a factory with a project to keep the job in, paused while the schedule kind is switched off. The reconciler carries it
// out whenever the factories, the switches or the jobs change, through the one background runner; a job from before
// inputs moved (`def.workflow`) is removed by it.
import type { Background } from '../../background/registry.ts';
import { Runner } from '../../background/runner.ts';
import { workflowsOf, inputSwitchesOf } from '../../shared/account-workflows.ts';
import { factoriesOf } from '@kestrel/agent-contract/shared/account-factories';
import { factoryInputsOf, type FactoryInput } from '@kestrel/agent-contract/shared/factory-inputs';
import { bookWithChange, bookWithNew, bookWithout, jobFieldsOf, jobsOf, LOCAL_JOB_MACHINE, type Job, type JobFields } from '../../shared/account-jobs.ts';
import type { Fields } from '@kestrel/agent-contract/shared/arrangement';
import type { Arrival, InputSwitches } from '@kestrel/agent-contract/shared/workflow-input';
import { scheduleWords, type JobOccurrence } from '@kestrel/agent-contract/shared/job-schedule';
import type { FieldBook } from '../../field-book.ts';

/** How long a schedule's run has to start its run. */
const START_MINUTES = 10;

/** The id of the job that keeps a factory's schedule input. */
export const factoryJobId = (factory: string, input: string): string => `fi-${factory}-${input}`.slice(0, 120);

/** A computer of the account, as `on` may name it. */
export interface Computer {
  id: string;
  name: string;
}

/** A factory with its schedule inputs, and the workflows (for a pin's project and computers), as the rule reads them. */
export interface ScheduleFactory {
  id: string;
  name: string;
  projects: readonly string[];
  inputs: readonly FactoryInput[];
}

/** The computers a list of names means: their ids, in order; none named: this computer. */
const computersOf = (names: readonly string[], computers: readonly Computer[], here: string): string[] =>
  names.length === 0 ? [here] : [...new Set(names.flatMap((name) => computers.find((c) => c.id === name || c.name.toLowerCase() === name.toLowerCase())?.id ?? []))];

/** The jobs the factories want: one per schedule input switched on, by its id. */
export function factoryJobsWanted(factories: readonly ScheduleFactory[], workflows: readonly { id: string; def: { project: string; on: readonly string[] } }[], switches: InputSwitches, computers: readonly Computer[], here: string): Map<string, JobFields> {
  const wanted = new Map<string, JobFields>();
  for (const f of factories) {
    for (const input of f.inputs) {
      if (input.spec.kind !== 'schedule' || !input.on) continue;
      const w = input.pin ? workflows.find((x) => x.id === input.pin!.workflow) : undefined;
      // The job is kept in the project the input sends to, else the factory's first: a job lives in a project.
      const project = input.pin?.project ?? (w && w.def.project !== 'all' ? w.def.project : f.projects[0]);
      if (!project) continue;
      const on = computersOf(w?.def.on ?? [], computers, here);
      if (on.length === 0) continue;
      wanted.set(factoryJobId(f.id, input.id), jobFieldsOf({
        def: { name: `${f.name}: ${input.name}`.slice(0, 120), project, prompt: input.spec.text || `What arrives at ${f.name} on its schedule.`, timeoutMinutes: START_MINUTES, needs: [], check: null, factoryInput: { factory: f.id, input: input.id } },
        schedule: input.spec.schedule,
        on,
        paused: !switches.schedule,
      }));
    }
  }
  return wanted;
}

/** The jobs book with the factories' jobs as they want them: added, changed, and removed when their input is gone (or moved). */
export function workflowJobsStep(jobs: Fields, wanted: ReadonlyMap<string, JobFields>, by: string, now: number): Fields {
  let book = jobs;
  const have = new Map<string, Job>(jobsOf(jobs).filter((j) => j.def.workflow || j.def.factoryInput).map((j) => [j.id, j]));
  for (const [id, fields] of wanted) {
    const job = have.get(id);
    if (!job) book = bookWithNew(book, id, { at: now, by }, fields, now);
    else if (JSON.stringify(jobFieldsOf(job)) !== JSON.stringify(fields)) book = bookWithChange(book, id, fields, now);
  }
  for (const id of have.keys()) if (!wanted.has(id)) book = bookWithout(book, id, now);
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
    key: `schedule|${at.input}|${occ.id}`,
    from: { kind: 'schedule', label: `its schedule (${scheduleWords(job.schedule)})`, repository: null },
  };
}

/** Keeps the jobs book in step with the factories' schedule inputs. */
export class FactorySchedules {
  private readonly runner: Runner;
  private readonly unwatch: (() => void)[];

  constructor(private readonly deps: { factories: FieldBook; workflows: FieldBook; jobs: FieldBook; registry: Background | null; computers(): readonly Computer[]; here(): string; switches?: () => Promise<InputSwitches>; onSwitch?: (listener: () => void) => () => void }) {
    this.runner = new Runner({ name: 'factory schedules', failure: "could not keep the factories' schedules", pass: () => this.pass(), registry: deps.registry });
    this.unwatch = [deps.factories.onChange(() => this.kick()), deps.workflows.onChange(() => this.kick()), ...(deps.onSwitch ? [deps.onSwitch(() => this.kick())] : [])];
    this.kick();
  }

  kick(): void {
    void this.runner.run();
  }

  private async pass(): Promise<void> {
    const [factoriesBook, workflowsBook] = await Promise.all([this.deps.factories.book(), this.deps.workflows.book()]);
    const factories = factoriesOf(factoriesBook).map((f) => ({ id: f.id, name: f.name, projects: f.projects, inputs: factoryInputsOf(factoriesBook, f.id) }));
    // With Factories switched off every input kind reads as off (workflows/service.ts `switches`), so no schedule job is wanted.
    const switches = this.deps.switches ? await this.deps.switches() : inputSwitchesOf(workflowsBook);
    const wanted = factoryJobsWanted(factories, workflowsOf(workflowsBook), switches, this.deps.computers(), this.deps.here());
    await this.deps.jobs.change((book, now) => ({ book: workflowJobsStep(book, wanted, this.deps.here() || LOCAL_JOB_MACHINE, now), answer: undefined }));
  }

  async close(): Promise<void> {
    this.unwatch.forEach((off) => off());
    await this.runner.close();
  }
}
