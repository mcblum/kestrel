// Reading and changing the workflows' book (shared/account-workflows.ts) and reading the runs
// (workflows/runs.ts): what the routes, the push, the tools and the runner call. The view is worked out once per
// change of either and kept until the next, so a read never recomputes it. Every refusal is `Refused` with the reason.
import { randomUUID } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/core';
import { bookWithInputSwitch, inputSwitchesOf } from '@kestrel/factories';
import { INPUTS_OFF, isSwitchedKind, SWITCHED_INPUT_KINDS, type InputSwitches, type SwitchedInputKind } from '@kestrel/agent-contract/workflows';
import { bookWithWorkflow, bookWithoutWorkflow, workflowsOf, workflowOf, workflowVersion, isWorkflowId, LOCAL_WORKFLOW_MACHINE, MAX_WORKFLOWS, type AccountWorkflow } from '@kestrel/factories';
import { computersById, NO_ACCOUNT_COMPUTERS, type AccountComputers } from '@kestrel/agent-contract/computers';
import { shownWorkflowText, workflowText, parseWorkflow, startsOf, type KnownFactory, type KnownWorkflow, type Workflow, type WorkflowKnown } from '@kestrel/agent-contract/workflows';
import type { CardTemplate } from '@kestrel/agent-contract/factories';
import { checkAnswers } from '@kestrel/agent-contract/workflows';
import { startedByRefusal } from '@kestrel/agent-contract/workflows';
import type { Fields } from '@kestrel/agent-contract/sidebar';
import type { Run } from '@kestrel/agent-contract/workflows';
import { workflowLately } from '@kestrel/factories';
import { instructionsDiff } from '../agent-book/propose.ts';
import type { WorkflowsBook } from './book.ts';
import type { Runs } from './runs.ts';
import type { MissedArrival } from '@kestrel/factories';
import type { WorkflowsView, WorkflowSummary } from '@kestrel/factories';
import { BUILT_IN_REFUSAL, PR_WORKFLOW, PR_WORKFLOW_ID, PR_WORKFLOW_VERSION } from '@kestrel/agent-contract/reviews';
import { MY_FACTORY_ID as MY_FACTORY, NEST_ID, NEST_NAME, soleFactory, workflowHomeProblem, type AccountFactory } from '@kestrel/agent-contract/factories';

/**
 * The workflows built into Kestrel (the pull request workflow's, shared/pr-workflow.ts): listed with the account's, never
 * in its book, so never deleted; not changed in this release.
 */
const BUILT_IN: readonly AccountWorkflow[] = [{ id: PR_WORKFLOW_ID, head: { at: 0, by: 'Kestrel' }, def: PR_WORKFLOW, version: PR_WORKFLOW_VERSION, at: 0, versions: [], factory: NEST_ID }];
const builtIn = (id: string): AccountWorkflow | undefined => BUILT_IN.find((f) => f.id === id);
export { BUILT_IN_REFUSAL };

const summaryOf = (f: AccountWorkflow, runs: readonly Run[], now: number): WorkflowSummary => ({ id: f.id, def: f.def, version: f.version, at: f.at, by: f.head.by, versions: f.versions.map((v) => v.version), factory: f.factory, lately: workflowLately(runs, f.id, now) });

/** The other workflows of a factory, as a workflow stage is checked against them. */
function knownWorkflows(book: Fields, factory: string, self: string | null): KnownWorkflow[] {
  return workflowsOf(book).filter((f) => f.factory === factory && f.id !== self).map((f) => ({ id: f.id, name: f.def.name, options: f.def.options ?? [], starts: startsOf(f.def.stages) }));
}

/** The workflows of a factory whose stages start `id`. */
const startersOf = (book: Fields, factory: string, id: string): AccountWorkflow[] => workflowsOf(book).filter((f) => f.factory === factory && f.id !== id && startsOf(f.def.stages).includes(id));

/** Why a new version breaks a workflow that starts it: the answers that workflow's stage gives no longer fit its options. */
function startersProblem(book: Fields, factory: string, id: string, def: Workflow): string | null {
  for (const starter of startersOf(book, factory, id)) {
    for (const stage of Object.values(starter.def.stages)) {
      if (!('workflow' in stage.does) || stage.does.workflow !== id || !stage.does.options) continue;
      const read = checkAnswers(def.options ?? [], stage.does.options, `The stage "${stage.name}" of "${starter.def.name}"`, true);
      if (!read.ok) return `${startedByRefusal(def.name, [starter.def.name], 'changed')} ${read.problem}`;
    }
  }
  return null;
}

export class WorkflowsService {
  private cached: Promise<WorkflowsView> | null = null;
  private readonly listeners = new Set<() => void>();
  private missed: MissedArrival[] = [];
  private noRoom: string[] = [];
  /** This computer's id on the account, or `local` before it has one. Set where Kestrel Connect starts. */
  machine: () => string = () => LOCAL_WORKFLOW_MACHINE;
  /** The account's computers as they are known now, which a definition names by id. Set where Kestrel Connect starts. */
  computers: () => AccountComputers = () => NO_ACCOUNT_COMPUTERS;
  /** The clock the view's last 30 days are counted by. */
  now: () => number = () => Date.now();
  /**
   * The account's factories, which a workflow's factory and project are checked against (set where the factories' book
   * is made, runtime.ts); null in a test of this book alone, where a workflow goes to My factory unchecked.
   */
  homes: (() => Promise<AccountFactory[]>) | null = null;

  constructor(
    readonly book: WorkflowsBook,
    readonly runs: Runs,
    /** The account's roles and agents, which a definition is checked against. */
    private readonly known: () => Promise<WorkflowKnown>,
    private readonly newId: () => string = () => randomUUID(),
  ) {
    book.onChange(() => this.changed());
    runs.onChange(() => this.changed());
  }

  private changed(): void {
    this.cached = null;
    for (const listener of this.listeners) listener();
  }

  /** A computer of the account joined, left or was renamed (workflows/computers.ts): the view names them. */
  computersChanged(): void {
    this.changed();
  }

  /** What nobody took, as the "nobody took it" pass worked it out; the view changes only when the list did. */
  setMissed(missed: readonly MissedArrival[]): void {
    if (missed.length === this.missed.length && missed.every((m, n) => m.key === this.missed[n]!.key)) return;
    this.missed = [...missed];
    this.changed();
  }

  /** The factories something waits at because Kestrel Connect has no room for it; the view changes only when they did. */
  setNoRoom(factories: readonly string[]): void {
    if (factories.length === this.noRoom.length && factories.every((id, n) => id === this.noRoom[n])) return;
    this.noRoom = [...factories];
    this.changed();
  }

  view(): Promise<WorkflowsView> {
    this.cached ??= Promise.all([this.book.book(), this.runs.list()]).then(([book, runs]) => ({
      workflows: [...workflowsOf(book).map((f) => summaryOf(f, runs, this.now())), ...BUILT_IN.map((f) => ({ ...summaryOf(f, runs, this.now()), builtIn: true as const }))],
      runs,
      inputs: inputSwitchesOf(book),
      missed: this.missed,
      ...(this.noRoom.length > 0 ? { noRoom: this.noRoom } : {}),
      computers: this.computers(),
    }));
    return this.cached;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** One workflow whole, its kept versions included. */
  async workflow(id: string): Promise<AccountWorkflow> {
    const found = builtIn(id) ?? (isWorkflowId(id) ? workflowOf(await this.book.book(), id) : null);
    if (!found) throw new Refused('There is no such workflow.');
    return found;
  }

  /** A workflow by its id or its name (ignoring case), as an agent names it. */
  async named(given: string): Promise<AccountWorkflow> {
    const all = [...workflowsOf(await this.book.book()), ...BUILT_IN];
    const found = all.find((f) => f.id === given) ?? all.find((f) => f.def.name.toLowerCase() === given.trim().toLowerCase());
    if (!found) throw new Refused(all.length > 0 ? `There is no workflow "${given}". The workflows are: ${all.map((f) => f.def.name).join(', ')}.` : `There is no workflow "${given}": the account has none yet.`);
    return found;
  }

  /**
   * A definition read and checked against the account's roles, agents and computers: the workflow, or `Refused` with the
   * place and the reason. `replaces`: the workflow it is a new version of, whose computers (its earlier versions' too, so
   * one can be restored) stay allowed when one of them is gone from the account. `proposed`: an agent wrote it.
   */
  async parse(raw: unknown, chain?: { factory: string; self: string | null }, replaces: string | null = chain?.self ?? null, proposed = false): Promise<Workflow> {
    const before = replaces && isWorkflowId(replaces) ? workflowOf(await this.book.book(), replaces) : null;
    const known: WorkflowKnown = { ...(await this.known()), ...(proposed ? { proposed } : {}), computers: this.computers(), ...(before ? { keptComputers: [before.def, ...before.versions.map((v) => v.workflow)].flatMap((f) => f.on) } : {}) };
    const factories = await this.knownFactories();
    const home = chain ? factories.find((f) => f.id === chain.factory) : undefined;
    const cards = await this.cardLibrary(chain?.factory ?? null);
    const withFactories: WorkflowKnown = { ...known, factories: factories.filter((f) => f.id !== chain?.factory), ...(home ? { home: { id: home.id, name: home.name } } : {}), ...(Object.keys(cards).length > 0 ? { cards } : {}) };
    const parsed = parseWorkflow(raw, chain ? { ...withFactories, workflows: knownWorkflows(await this.book.book(), chain.factory, chain.self), ...(chain.self ? { self: chain.self } : {}), builtIn: (id) => !!builtIn(id) } : withFactories);
    if (!parsed.ok) throw new Refused(`The definition cannot be saved. ${parsed.problem}`, parsed.path);
    return parsed.workflow;
  }

  /**
   * A definition saved: a new workflow, or the next version of `id`. Refused when it does not parse, when its name is
   * another workflow's, or when it is unchanged.
   */
  async save(id: string | null, raw: unknown, factory?: string): Promise<{ id: string; version: number }> {
    if (id && builtIn(id)) throw new Refused(BUILT_IN_REFUSAL);
    const home = await this.homeFor(id, await this.parse(raw, undefined, id), factory);
    // Read again against the other workflows of its factory: the ones its stages start (shared/workflow-chain.ts).
    const def = await this.parse(raw, { factory: home, self: id });
    const target = id ?? this.newId();
    const saved = await this.book.change((book, now) => {
      const all = workflowsOf(book);
      const existing = id ? workflowOf(book, id) : null;
      if (id && !existing) throw new Refused('There is no such workflow.');
      if (!existing && all.length >= MAX_WORKFLOWS) throw new Refused(`There can be at most ${MAX_WORKFLOWS} workflows.`);
      const twin = [...all, ...BUILT_IN].find((f) => f.id !== target && f.def.name.toLowerCase() === def.name.toLowerCase());
      if (twin) throw new Refused(`There is already a workflow called "${twin.def.name}". Give this one another name.`);
      if (existing && this.unchanged(existing.def, def)) throw new Refused(`That is version ${existing.version} as it is: nothing changed.`);
      if (existing) {
        const problem = startersProblem(book, existing.factory, target, def);
        if (problem) throw new Refused(problem, 'options');
      }
      const next = bookWithWorkflow(book, target, existing?.head ?? { at: now, by: this.machine() }, def, now, home);
      return { book: next, answer: { id: target, version: workflowOf(next, target)!.version } };
    });
    // Naming an artifact holds it from this save on (docs/designs/kestrel-artifacts.md, section 8).
    await this.saved?.(home, def).catch((error: unknown) => console.error('[kestrel] could not hold the artifacts a workflow names', error instanceof Error ? error.message : String(error)));
    return saved;
  }

  /** Whether a definition is the one saved already, one saved by its computers' names included. */
  unchanged(saved: Workflow, def: Workflow): boolean {
    return workflowText({ ...saved, on: computersById(saved.on, this.computers()) }) === workflowText(def);
  }

  /** Told after a definition is saved by the user here, with its factory: the runtime holds the artifacts it names. */
  saved: ((factory: string, def: Workflow) => Promise<void>) | null = null;

  /**
   * The factory a workflow saved goes in, checked (shared/account-factories.ts `workflowHomeProblem`): the one named, else
   * the one it is in, else the only factory of the user's. Refused with the reason.
   */
  private async homeFor(id: string | null, def: Workflow, factory: string | undefined): Promise<string> {
    const existing = id ? workflowOf(await this.book.book(), id) : null;
    if (!this.homes) return factory ?? existing?.factory ?? MY_FACTORY;
    const factories = await this.homes();
    const sole = soleFactory(factories, `The workflow ${def.name}`);
    const home = factory ?? existing?.factory ?? ('id' in sole ? sole.id : null);
    if (home === null) throw new Refused((sole as { refusal: string }).refusal);
    const problem = workflowHomeProblem(def.name, home, def.project, factories);
    if (problem) throw new Refused(problem);
    return home;
  }

  /** A factory by id as a run records it: its id and name; null where it is no factory there is (one from before factories). */
  async factoryOf(id: string): Promise<{ id: string; name: string } | null> {
    if (id === NEST_ID) return { id: NEST_ID, name: NEST_NAME };
    const found = this.homes ? (await this.homes()).find((f) => f.id === id) : undefined;
    return found ? { id: found.id, name: found.name } : null;
  }

  /** Whether a workflow's factory covers a project with these repository keys (a run of a workflow for every project of it). */
  async covers(factory: string, keys: readonly string[]): Promise<boolean> {
    if (!this.homes || factory === NEST_ID) return true;
    return (await this.homes()).some((f) => f.id === factory && f.projects.some((p) => keys.includes(p)));
  }

  /** What changed between two kept versions of a workflow, as a unified diff of their texts as they are shown. */
  async diff(id: string, from: number, to: number): Promise<{ diff: string }> {
    const f = await this.workflow(id);
    const a = workflowVersion(f, from);
    const b = workflowVersion(f, to);
    if (!a || !b) throw new Refused(`Version ${!a ? from : to} of "${f.def.name}" is not kept.`);
    return { diff: await instructionsDiff(shownWorkflowText(a, this.computers()), shownWorkflowText(b, this.computers()), from, to) };
  }

  delete(id: string): Promise<{ deleted: string }> {
    if (builtIn(id)) return Promise.reject(new Refused(BUILT_IN_REFUSAL));
    return this.book.change((book, now) => {
      const f = isWorkflowId(id) ? workflowOf(book, id) : null;
      if (!f) throw new Refused('There is no such workflow.');
      const by = startersOf(book, f.factory, id).map((w) => w.def.name);
      if (by.length > 0) throw new Refused(startedByRefusal(f.def.name, by, 'deleted'));
      return { book: bookWithoutWorkflow(book, id, now), answer: { deleted: id } };
    });
  }

  /** Which input kinds start workflows now. */
  async switches(): Promise<InputSwitches> {
    // Factories switched off (shared/factories-switch.ts): every input kind is off, so nothing is watched or taken.
    if (!this.factoriesOn()) return INPUTS_OFF;
    return inputSwitchesOf(await this.book.book());
  }

  /** Whether Factories is switched on for the account; set where the agents' book is (runtime.ts). */
  factoriesOn: () => boolean = () => true;
  /** The factories of the user's, for a request stage (set where the runtime is built; none until then). */
  knownFactories: () => Promise<KnownFactory[]> = async () => [];
  /**
   * A factory's card templates (shared/factory-card-library.ts), which a definition's card stages are resolved against;
   * with null, every factory's, for the first reading that only finds where a workflow goes (set in runtime.ts).
   */
  cardLibrary: (factory: string | null) => Promise<Record<string, CardTemplate>> = async () => ({});

  /** An input kind switched on or off, for every computer of the account. */
  setSwitch(kind: unknown, on: unknown): Promise<{ kind: SwitchedInputKind; on: boolean }> {
    if (!isSwitchedKind(kind)) throw new Refused(`There is no input "${String(kind)}". The inputs are: ${SWITCHED_INPUT_KINDS.join(', ')}.`);
    if (typeof on !== 'boolean') throw new Refused('Say whether it is on: true or false.');
    return this.book.change((book, now) => ({ book: bookWithInputSwitch(book, kind, on, now), answer: { kind, on } }));
  }

  /** A run held here, this computer's or another's. */
  async run(id: string): Promise<Run> {
    const found = await this.runs.get(id);
    if (!found) throw new Refused('There is no such run.');
    return found;
  }
}
