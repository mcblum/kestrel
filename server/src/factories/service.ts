// Reading and changing the factories' book (shared/account-factories.ts): what the routes, the push, the tools and the
// delegation call. The view is worked out once per change of the factories', agents' or workflows' book or of the runs,
// and kept until the next, so a read never recomputes it. Every refusal is `Refused` with the reason the book's problem
// functions word. Deleting a factory takes its agents and workflows with it, in one transaction across the three books.
import { randomUUID } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/refused';
import {
  adoptionOf, bookWithDefault, bookWithFactoryChange, bookWithNewFactory, bookWithoutFactory, cleanChange, defaultFactoryOf, defaultProblem, defaultsOf,
  factoriesOf, factoryIdProblem, factoryOf, factoryProblem, isFactoryId, LOCAL_FACTORY_MACHINE, MAX_FACTORIES, MY_FACTORY_ID, NEST, NEST_ID, NEST_REFUSAL,
  runFactoryOf, whoDoes, withNest, type AccountFactory, type FactoryChange, type FactorySettings, type Foreman, type FactoryVersion,
} from '@kestrel/agent-contract/shared/account-factories';
import { agentOf, agentsOf, bookWithDefinition, bookWithInstructions, bookWithNewAgent, bookWithoutAgent, bookWithRole, type AccountAgent } from '@kestrel/agent-contract/shared/account-agents';
import { bookWithoutLegacyInputs, bookWithoutWorkflow, bookWithWorkflow, legacyInputsOf, workflowOf, workflowsOf } from '../shared/account-workflows.ts';
import type { DraftPlan, DraftWorld } from '../shared/factory-draft-check.ts';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { allFactoryInputs, bookWithInput, bookWithoutInput, cleanInput, factoryInputProblem, factoryInputsOf, inputWords, isInputId, movedInputs, type FactoryInput, type InputContext } from '@kestrel/agent-contract/shared/factory-inputs';
import { arrivalsPage, arrivalSummaryOf, newestPerFactory, type ArrivalRecord, type ArrivalSummary } from '@kestrel/agent-contract/shared/arrivals';
import type { Arrivals } from '../workflows/arrivals.ts';
import type { InputRef } from '../workflows/inputs/sources.ts';
import type { HookState } from '@kestrel/agent-contract/shared/workflow-input';
import { isRunningNow, runGroup, type Run } from '@kestrel/agent-contract/shared/workflow-run';
import type { AgentFile } from '@kestrel/agent-contract/shared/account-agents';
import type { RoleDef } from '@kestrel/agent-contract/shared/roles';
import type { AgentScope } from '../agent-book/scope.ts';
import type { AgentsService } from '../agent-book/service.ts';
import type { WorkflowsService, WorkflowSummary } from '../workflows/service.ts';
import type { FactoriesBook, FactoryDraftsBook } from './book.ts';
import { draftsOf, type DraftRecord } from '@kestrel/agent-contract/shared/factory-draft';
import { bookWithCardTemplate, cardListing, cardTemplateRefusal, factoryCardsOf, type CardTemplateListing } from '@kestrel/agent-contract/shared/factory-card-library';
import { cardAtDesk, checkCardData, parseTemplate, resolveCard, type CardBlock, type CardTemplate } from '@kestrel/agent-contract/shared/factory-cards';
import { digestOf } from '@kestrel/agent-contract/shared/sha256';

/** What a template preview answers: the blocks as a card draws them, and why it is not complete. */
export interface CardPreview {
  blocks: CardBlock[];
  complete: boolean;
  incomplete?: string;
  path?: string;
  atDesk: string | null;
}
import { Runner } from '../background/runner.ts';
import type { Background } from '../background/registry.ts';

/** A factory as every window holds it (the store's `factories` slice) and `factory_list` reads it. */
export interface FactorySummary {
  id: string;
  name: string;
  purpose: string;
  /** Its projects, by repository key. */
  projects: string[];
  /** The projects it is the default factory of (marked, or the only factory of the user's covering them). */
  defaultFor: string[];
  context: string;
  files: AgentFile[];
  foreman: Foreman;
  settings: FactorySettings;
  version: number;
  at: number;
  by: string;
  agents: number;
  workflows: number;
  /** Its runs under way (running or waiting), and of those, the ones waiting on the user. */
  /** Runs under way (not ended or stopped), those of them waiting on the user, and those paused. */
  /** Its runs not finished or stopped, and of those the ones running now (`isRunningNow`), waiting on the user and paused. */
  runs: { underWay: number; running: number; waiting: number; paused: number };
  /** Its inputs, as a page lists them: never a hook's address, id or secret. */
  inputs: FactoryInputSummary[];
  /** Its card templates (shared/factory-card-library.ts): how many, and a key that changes whenever one does. */
  cards: { count: number; key: string };
  /** The Nest: built into Kestrel, not changed or deleted. */
  builtIn?: true;
}

/** What `GET /api/factories/:id/inputs` answers (factories/routes.ts): never an address or a secret. */
export interface FactoryInputsState {
  inputs: (FactoryInputSummary & { dropped: Partial<Record<string, number>>; collected?: { count: number; lastAt: number | null } | null })[];
  hooks: (HookState & { input: string; name: string; on: boolean; pin: FactoryInput['pin']; collect?: string })[];
  refused: { input: string; at: number; words: string }[];
}

/** One input of a factory as every window holds it (shared/factory-inputs.ts), without a hook's id. */
export interface FactoryInputSummary {
  id: string;
  name: string;
  kind: FactoryInput['spec']['kind'];
  on: boolean;
  pin: FactoryInput['pin'];
  collect?: string;
  /** What it is and where it goes, in words (`inputWords`). */
  words: string;
  /** A hook's options, shown as set or not: its signature header's name and de-duplication field. */
  signature?: string | null;
  dedupe?: string | null;
  /** A schedule's, tickets' or pull requests' own spec, for the by-hand editor; never a hook's (its address's id). */
  spec?: Exclude<FactoryInput['spec'], { kind: 'hook' }>;
}

/** How many arrivals waiting on the user the view carries beyond each factory's newest: a question is never pushed out of sight. */
const OPEN_QUESTIONS_PUSHED = 50;

/** The newest of each factory, and every arrival that waits on the user (oldest first), bounded. */
function withOpenQuestions(newest: ArrivalSummary[], all: readonly ArrivalRecord[]): ArrivalSummary[] {
  const shown = new Set(newest.map((a) => a.id));
  const open = all.filter((a) => a.decision === 'asked' && !shown.has(a.id)).sort((a, b) => a.at - b.at).slice(0, OPEN_QUESTIONS_PUSHED).map(arrivalSummaryOf);
  return [...newest, ...open];
}

export interface FactoriesView {
  /** The account's factories, newest first, then The Nest. */
  factories: FactorySummary[];
  /** Each project's default mark, by repository key (only the marks the user set). */
  defaults: Record<string, string>;
  /** What arrived at each factory, the newest ARRIVALS_PUSHED of each, newest first (shared/arrivals.ts). */
  arrivals: ArrivalSummary[];
  /** The factory drafts, this computer's and the others', the newest first, at most DRAFTS_PUSHED (shared/factory-draft.ts). */
  drafts: DraftRecord[];
}

/** Drafts in the pushed view, the newest. */
const DRAFTS_PUSHED = 30;

/** Who does a role in one project of a factory, and where it falls back: an agent of the project, the factory's, or the role's preset. */
export interface RoleCover {
  role: string;
  name: string;
  agent: { id: string; name: string } | null;
  from: 'project' | 'factory' | 'preset';
}

/** One project of a factory, as its page and `factory_read` show it. */
export interface FactoryProject {
  key: string;
  /** The project on this computer with that repository, or null when this computer has none. */
  projectId: string | null;
  name: string | null;
  isDefault: boolean;
  roles: RoleCover[];
}

/** A factory whole: its summary, its versions, its projects with who does each role there, its agents, workflows and runs under way. */
export interface FactoryWhole extends FactorySummary {
  versions: FactoryVersion[];
  projectRows: FactoryProject[];
  agentList: { id: string; name: string; role: string; scope: string }[];
  workflowList: { id: string; name: string; version: number; project: string; builtIn?: true }[];
  runList: { id: string; workflow: string; state: Run['state']; at: string | null; waiting: boolean }[];
  /** What came in lately, the newest first, at most ARRIVALS_READ: what `factory_read` tells an agent. */
  arrivalList: ArrivalSummary[];
  /** Its card templates, each with what fills it and the workflows that name it: what `factory_read` tells an agent. */
  cardList: CardTemplateListing[];
}

/** How many of a factory's newest arrivals `factory_read` gives. */
export const ARRIVALS_READ = 10;

/** What deleting a factory takes with it, said on the confirmation before it is done. */
export interface FactoryDeletion {
  id: string;
  name: string;
  agents: string[];
  workflows: string[];
  /** Runs under way, which refuse the deletion while there are any. */
  runs: string[];
}

export { runFactoryOf } from '@kestrel/agent-contract/shared/account-factories';

const underWay = (run: Run): boolean => run.state !== 'ended' && run.state !== 'stopped';

/** Why a factory cannot be deleted while runs of it are under way, naming them; null when it can. */
export function deletionProblem(d: FactoryDeletion): string | null {
  if (d.runs.length === 0) return null;
  return `${d.name} has ${d.runs.length === 1 ? 'a run' : `${d.runs.length} runs`} under way (${d.runs.slice(0, 10).join(', ')}${d.runs.length > 10 ? ', …' : ''}). Let ${d.runs.length === 1 ? 'it' : 'them'} finish, or stop ${d.runs.length === 1 ? 'it' : 'them'}, before deleting the factory.`;
}

/** What the confirmation says before a factory is deleted. */
export function deletionText(d: FactoryDeletion): string {
  const parts = [d.agents.length ? `${d.agents.length === 1 ? 'its agent' : `its ${d.agents.length} agents`} (${d.agents.join(', ')})` : '', d.workflows.length ? `${d.workflows.length === 1 ? 'its workflow' : `its ${d.workflows.length} workflows`} (${d.workflows.join(', ')})` : ''].filter(Boolean);
  return parts.length ? `Deleting ${d.name} deletes ${parts.join(' and ')} with it. Its projects stay as they are.` : `Deleting ${d.name} deletes nothing else: it has no agents or workflows. Its projects stay as they are.`;
}

export class FactoriesService {
  private cached: Promise<FactoriesView> | null = null;
  private readonly listeners = new Set<() => void>();
  /** This computer's id on the account, or `local` before it has one. Set where Kestrel Connect starts. */
  machine: () => string = () => LOCAL_FACTORY_MACHINE;
  /** What arrived at the factories (workflows/arrivals.ts); set where the workspace is made (runtime.ts), null in a test of this alone. */
  private arrivalsStore: Arrivals | null = null;
  /** The factory drafts (factories/drafts.ts); set where the workspace is made, null in a test of this alone. */
  private draftsBook: FactoryDraftsBook | null = null;

  constructor(
    readonly book: FactoriesBook,
    private readonly agents: AgentsService,
    private readonly workflows: WorkflowsService,
    /** Every project of this computer and its repository keys (the agents' scopes route). */
    private readonly scopes: () => Promise<AgentScope[]>,
    private readonly newId: () => string = () => randomUUID(),
    /** The server's background registry; null for a test of this alone, where nothing is put in My factory on its own. */
    registry: Background | null = null,
  ) {
    book.onChange(() => this.changed());
    agents.onChange(() => this.changed());
    workflows.onChange(() => this.changed());
    if (registry) {
      // My factory, once, for agents and workflows made before factories: at start, and when either book changes (one arrives from another computer).
      // Then the inputs a workflow's definition named before inputs moved to the factory, moved once (`moveInputs`).
      const adopting = new Runner({ name: 'my-factory', failure: 'could not put what was made before factories in a factory', pass: async () => {
        // Not while Factories is switched off (shared/factories-switch.ts): nothing is moved until it is on.
        await agents.switch.whenRead();
        if (!agents.switch.on) return;
        await this.adopt();
        await this.moveInputs();
      }, registry });
      const again = () => void adopting.run();
      agents.switch.onChange(again);
      agents.book.onChange(again);
      workflows.book.onChange(again);
      again();
    }
  }

  /** The arrivals store the view's arrivals are read from. */
  useArrivals(arrivals: Arrivals): void {
    this.arrivalsStore = arrivals;
    arrivals.onChange(() => this.changed());
    this.changed();
  }

  /** The drafts book the view's drafts are read from. */
  useDrafts(book: FactoryDraftsBook): void {
    this.draftsBook = book;
    book.onChange(() => this.changed());
    this.changed();
  }

  private changed(): void {
    this.cached = null;
    for (const listener of this.listeners) listener();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The account's own factories as the book holds them now (The Nest not among them). */
  async own(): Promise<AccountFactory[]> {
    return factoriesOf(await this.book.book());
  }

  /** The factories and the default marks, what a part is resolved against. */
  async homes(): Promise<{ factories: AccountFactory[]; defaults: Record<string, string> }> {
    const book = await this.book.book();
    const factories = factoriesOf(book);
    return { factories, defaults: defaultsOf(book, factories) };
  }

  view(): Promise<FactoriesView> {
    this.cached ??= Promise.all([this.book.book(), this.agents.view(), this.workflows.view(), this.arrivalsStore?.list() ?? Promise.resolve([]), this.draftsBook?.book() ?? Promise.resolve({})]).then(([book, agents, workflows, arrivals, draftsBook]) => {
      const factories = factoriesOf(book);
      const defaults = defaultsOf(book, factories);
      const ids = new Set(factories.map((f) => f.id));
      return { factories: withNest(factories).map((f) => this.summaryOf(f, factories, defaults, agents.agents, workflows.workflows, workflows.runs, factoryInputsOf(book, f.id), factoryCardsOf(book, f.id))), defaults, arrivals: withOpenQuestions(newestPerFactory(arrivals.filter((a) => ids.has(a.factory))), arrivals.filter((a) => ids.has(a.factory))), drafts: draftsOf(draftsBook).slice(0, DRAFTS_PUSHED) };
    });
    return this.cached;
  }

  private summaryOf(f: AccountFactory, all: readonly AccountFactory[], defaults: Record<string, string>, agents: readonly AccountAgent[], workflows: readonly WorkflowSummary[], runs: readonly Run[], inputs: readonly FactoryInput[], cards: Readonly<Record<string, CardTemplate>> = {}): FactorySummary {
    const mine = runs.filter((r) => runFactoryOf(r, workflows) === f.id && underWay(r));
    return {
      id: f.id, name: f.name, purpose: f.purpose, projects: f.projects,
      defaultFor: f.projects.filter((key) => defaultFactoryOf([key], all, defaults) === f.id),
      context: f.context, files: f.files, foreman: f.foreman, settings: f.settings, version: f.version, at: f.head.at, by: f.head.by,
      agents: agents.filter((a) => a.def.factory === f.id).length,
      workflows: workflows.filter((w) => w.factory === f.id).length,
      runs: { underWay: mine.length, running: mine.filter(isRunningNow).length, waiting: mine.filter((r) => runGroup(r) === 'waiting').length, paused: mine.filter((r) => r.state === 'paused').length },
      inputs: inputs.map((i) => inputSummaryOf(i, workflows)),
      cards: { count: Object.keys(cards).length, key: Object.keys(cards).length ? digestOf(cards) : '' },
      ...(f.builtIn ? { builtIn: true as const } : {}),
    };
  }

  /** A factory named by its id or name, The Nest included; refused naming the factories there are. */
  async named(given: string): Promise<FactorySummary> {
    const view = await this.view();
    const wanted = given.trim().toLowerCase();
    const found = view.factories.find((f) => f.id === given.trim()) ?? view.factories.find((f) => f.name.toLowerCase() === wanted);
    if (!found) throw new Refused(`There is no factory "${given}". The factories are: ${view.factories.map((f) => f.name).join(', ')}.`);
    return found;
  }

  /** One factory whole: its versions, its projects with who does each role there, its agents, workflows and runs under way. */
  async factory(id: string): Promise<FactoryWhole> {
    const [view, book, agents, workflows, scopes] = await Promise.all([this.view(), this.book.book(), this.agents.view(), this.workflows.view(), this.scopes()]);
    const summary = view.factories.find((f) => f.id === id);
    const f = id === NEST_ID ? NEST : factoryOf(book, id);
    if (!summary || !f) throw new Refused('There is no such factory.');
    const projectRows = f.projects.map((key): FactoryProject => {
      const here = scopes.find((s) => s.keys.includes(key)) ?? null;
      return { key, projectId: here?.projectId ?? null, name: here?.name ?? null, isDefault: summary.defaultFor.includes(key), roles: coverOf(agents.roles, here?.keys ?? [key], f.id, agents.agents) };
    });
    const mine = workflows.runs.filter((r) => runFactoryOf(r, workflows.workflows) === f.id && underWay(r));
    return {
      ...summary,
      versions: f.versions,
      projectRows,
      agentList: agents.agents.filter((a) => a.def.factory === f.id).map((a) => ({ id: a.id, name: a.def.name, role: a.def.role, scope: a.def.scope })),
      workflowList: workflows.workflows.filter((w) => w.factory === f.id).map((w) => ({ id: w.id, name: w.def.name, version: w.version, project: w.def.project, ...(w.builtIn ? { builtIn: true as const } : {}) })),
      runList: mine.map((r) => ({ id: r.id, workflow: r.workflow.name, state: r.state, at: r.at, waiting: runGroup(r) === 'waiting' })),
      arrivalList: view.arrivals.filter((a) => a.factory === f.id).slice(0, ARRIVALS_READ),
      cardList: id === NEST_ID ? [] : cardListing(factoryCardsOf(book, f.id), workflows.workflows.filter((w) => w.factory === f.id).map((w) => ({ id: w.id, name: w.def.name, ...(w.def.cards ? { cards: w.def.cards } : {}) }))),
    };
  }

  /** The repository keys of this computer's projects: what a factory's projects are checked against. */
  private async known(): Promise<string[]> {
    return [...new Set((await this.scopes()).flatMap((s) => s.keys))];
  }

  /** A new factory; its id. */
  async create(raw: unknown): Promise<{ id: string }> {
    const known = await this.known();
    const problem = factoryProblem(raw, true, known);
    if (problem) throw new Refused(problem);
    const change = cleanChange(raw) as FactoryChange & { name: string };
    const id = this.newId();
    return this.book.change((book, now) => {
      const all = factoriesOf(book);
      if (all.length >= MAX_FACTORIES) throw new Refused(`There can be at most ${MAX_FACTORIES} factories.`);
      const twin = all.find((f) => f.name.toLowerCase() === change.name.toLowerCase());
      if (twin) throw new Refused(`There is already a factory called "${twin.name}". Give this one another name.`);
      return { book: bookWithNewFactory(book, id, { at: now, by: this.machine() }, change, now), answer: { id } };
    });
  }

  /** Its name, purpose, projects, context, foreman or settings changed; what is left out stays. A text change is the next version. */
  async change(id: string, raw: unknown): Promise<FactorySummary> {
    if (id === NEST_ID) throw new Refused(NEST_REFUSAL);
    // A project already in it stays allowed when this computer does not have it (another computer's project).
    const book0 = await this.book.book();
    const known = [...(await this.known()), ...(factoryOf(book0, id)?.projects ?? [])];
    const problem = factoryProblem(raw, false, known);
    if (problem) throw new Refused(problem);
    const change = cleanChange(raw);
    const outside = change.projects ? await this.scopedOutside(id, change.projects) : null;
    if (outside) throw new Refused(outside);
    await this.book.change((book, now) => {
      const idProblem = factoryIdProblem(book, id);
      if (idProblem) throw new Refused(idProblem);
      const twin = change.name ? factoriesOf(book).find((f) => f.id !== id && f.name.toLowerCase() === change.name!.toLowerCase()) : undefined;
      if (twin) throw new Refused(`There is already a factory called "${twin.name}". Give this one another name.`);
      return { book: bookWithFactoryChange(book, id, change, now), answer: undefined };
    });
    return (await this.view()).factories.find((f) => f.id === id)!;
  }

  /** The templates a definition is resolved against: one factory's library, or with null every factory's (later ids win). */
  async cardLibrary(factory: string | null): Promise<Record<string, CardTemplate>> {
    const book = await this.book.book();
    if (factory !== null) return factory === NEST_ID ? {} : factoryCardsOf(book, factory);
    return Object.assign({}, ...factoriesOf(book).map((f) => factoryCardsOf(book, f.id))) as Record<string, CardTemplate>;
  }

  /** A factory's card templates, each with the workflows of the factory that name it and whether their copy is this one. */
  async cards(id: string): Promise<CardTemplateListing[]> {
    if (id === NEST_ID) return [];
    const book = await this.book.book();
    if (!factoryOf(book, id)) throw new Refused('There is no such factory.');
    const workflows = (await this.workflows.view()).workflows.filter((w) => w.factory === id).map((w) => ({ id: w.id, name: w.def.name, ...(w.def.cards ? { cards: w.def.cards } : {}) }));
    return cardListing(factoryCardsOf(book, id), workflows);
  }

  /**
   * A card template saved in a factory's library, new or changed. A workflow naming it keeps the copy it was saved with
   * until it is saved again (shared/factory-card-library.ts).
   */
  async setCard(id: string, template: string, raw: unknown): Promise<CardTemplateListing[]> {
    await this.book.change((book, now) => {
      const refusal = cardTemplateRefusal(book, id, template, raw, !!factoryOf(book, id));
      if (refusal) throw new Refused(refusal.problem, refusal.path);
      const read = parseTemplate(raw, template);
      if (!read.ok) throw new Refused(read.problem, read.path);
      return { book: bookWithCardTemplate(book, id, template, read.value, now), answer: undefined };
    });
    return this.cards(id);
  }

  /**
   * A template filled with sample data, as a run would draw it: the template given (not saved) or the library's, and the
   * data checked by the same rule a stage's report is. Kept nowhere.
   */
  async previewCard(id: string, template: string, raw: unknown, data: unknown): Promise<CardPreview> {
    const given = raw === undefined ? (await this.cardLibrary(id))[template] : undefined;
    const read = given ? { ok: true as const, value: given } : parseTemplate(raw, template);
    if (!read.ok) throw new Refused(raw === undefined ? `The factory has no card template "${template}".` : read.problem, raw === undefined ? undefined : read.path);
    const checked = checkCardData(read.value, data ?? {});
    const resolved = resolveCard(read.value, checked.ok ? checked.value : null);
    return { blocks: resolved.blocks, complete: checked.ok && resolved.complete, ...(checked.ok ? (resolved.incomplete ? { incomplete: resolved.incomplete } : {}) : { incomplete: checked.problem, path: checked.path }), atDesk: cardAtDesk(resolved.blocks, false) };
  }

  /** A card template taken out of a factory's library. Workflows holding a copy keep it and go on using it, saved again too. */
  async removeCard(id: string, template: string): Promise<CardTemplateListing[]> {
    if (id === NEST_ID) throw new Refused(NEST_REFUSAL);
    await this.book.change((book, now) => {
      if (!factoryOf(book, id)) throw new Refused('There is no such factory.');
      if (!factoryCardsOf(book, id)[template]) throw new Refused(`The factory has no card template "${template}".`);
      return { book: bookWithCardTemplate(book, id, template, null, now), answer: undefined };
    });
    return this.cards(id);
  }

  /** Why these projects cannot be the factory's: an agent or workflow of it is scoped to a project taken out. Null when they can. */
  private async scopedOutside(id: string, projects: readonly string[]): Promise<string | null> {
    const [agents, workflows] = await Promise.all([this.agents.view(), this.workflows.view()]);
    const out = [
      ...agents.agents.filter((a) => a.def.factory === id && a.def.scope !== 'all' && !projects.includes(a.def.scope)).map((a) => `the agent "${a.def.name}" (${a.def.scope})`),
      ...workflows.workflows.filter((w) => w.factory === id && w.def.project !== 'all' && !projects.includes(w.def.project)).map((w) => `the workflow "${w.def.name}" (${w.def.project})`),
    ];
    return out.length ? `That would take a project out of the factory that ${out.join(', ')} ${out.length === 1 ? 'works' : 'work'} in. Change ${out.length === 1 ? 'it' : 'them'} first.` : null;
  }

  /** A project's default factory set, or cleared (`factory` null). */
  setDefault(repo: unknown, factory: unknown): Promise<{ project: string; factory: string | null }> {
    if (typeof repo !== 'string' || (factory !== null && !isFactoryId(factory))) return Promise.reject(new Refused('Say the project, by its repository, and the factory (or null for none).'));
    return this.book.change((book, now) => {
      const problem = defaultProblem(book, repo, factory as string | null);
      if (problem) throw new Refused(problem);
      return { book: bookWithDefault(book, repo, factory as string | null, now), answer: { project: repo, factory: factory as string | null } };
    });
  }

  /** What deleting a factory takes with it, for the confirmation; refused for The Nest and one that is not there. */
  async deletion(id: string): Promise<FactoryDeletion & { text: string; refusal: string | null }> {
    const book = await this.book.book();
    const idProblem = factoryIdProblem(book, id);
    if (idProblem) throw new Refused(idProblem);
    const [agents, workflows] = await Promise.all([this.agents.view(), this.workflows.view()]);
    const d: FactoryDeletion = {
      id, name: factoryOf(book, id)!.name,
      agents: agents.agents.filter((a) => a.def.factory === id).map((a) => a.def.name),
      workflows: workflows.workflows.filter((w) => !w.builtIn && w.factory === id).map((w) => w.def.name),
      runs: workflows.runs.filter((r) => runFactoryOf(r, workflows.workflows) === id && underWay(r)).map((r) => `${r.workflow.name} (${r.id})`),
    };
    return { ...d, text: deletionText(d), refusal: deletionProblem(d) };
  }

  /** A factory deleted, its agents and workflows with it, in one transaction. Refused while it has runs under way, naming them. */
  async delete(id: string): Promise<{ deleted: string; agents: number; workflows: number }> {
    const d = await this.deletion(id);
    if (d.refusal) throw new Refused(d.refusal);
    const tell: (() => void)[] = [];
    const answer = await this.book.change(async (book, now, tx) => {
      if (factoryIdProblem(book, id)) throw new Refused('There is no such factory.');
      let agentsGone = 0;
      let workflowsGone = 0;
      tell.push(await this.agents.book.within(tx, (agentsBook) => {
        const gone = agentsOf(agentsBook).filter((a) => a.def.factory === id);
        agentsGone = gone.length;
        return gone.reduce((b, a) => bookWithoutAgent(b, a.id, now), agentsBook);
      }));
      tell.push(await this.workflows.book.within(tx, (workflowsBook) => {
        const gone = workflowsOf(workflowsBook).filter((w) => w.factory === id);
        workflowsGone = gone.length;
        return gone.reduce((b, w) => bookWithoutWorkflow(b, w.id, now), workflowsBook);
      }));
      return { book: bookWithoutFactory(book, id, now), answer: { deleted: id, agents: agentsGone, workflows: workflowsGone } };
    });
    for (const told of tell) told();
    return answer;
  }

  /** The account as a factory draft is checked against (shared/factory-draft-check.ts), for the factory changed (null: a new one). */
  async draftWorld(factoryId: string | null, who: Pick<WhoDoesWhat, 'presets' | 'roles'>): Promise<{ target: AccountFactory | null; world: DraftWorld }> {
    const [book, agents, workflows, known] = await Promise.all([this.book.book(), this.agents.view(), this.workflows.view(), this.known()]);
    const target = factoryId ? factoryOf(book, factoryId) : null;
    if (factoryId && !target) throw new Refused(factoryIdProblem(book, factoryId) ?? 'There is no such factory.');
    return {
      target,
      world: {
        factories: factoriesOf(book),
        roles: agents.roles,
        agents: agents.agents,
        workflows: workflows.workflows.filter((w) => !w.builtIn).map((w) => ({ id: w.id, name: w.def.name, factory: w.factory, project: w.def.project, ...(w.def.options ? { options: w.def.options } : {}) })),
        builtInNames: workflows.workflows.filter((w) => w.builtIn).map((w) => w.def.name),
        inputs: factoryId ? factoryInputsOf(book, factoryId) : [],
        cards: factoryId ? factoryCardsOf(book, factoryId) : {},
        known,
        who,
      },
    };
  }

  /**
   * A factory draft applied (shared/factory-draft-check.ts `draftPlan`, factories/drafts.ts): the factory made or changed,
   * its inputs, the roles and agents, and the workflows, in one transaction across the three books, as the separate
   * proposal cards' saves would write them. The plan was worked out against the books as they are; a new factory whose
   * name was taken meanwhile is refused here too. Its incoming addresses are made after, by the caller.
   */
  /**
   * Saves a draft's scripts as the factory's artifacts, held and current, inside the draft's transaction
   * (artifacts/store.ts `saveIn`); set where the runtime is built. Each save's `discard` undoes its pieces if the
   * transaction does not commit, and `told` says it once it has.
   */
  draftArtifacts: ((tx: Parameters<Parameters<FactoriesBook['change']>[0]>[2], factory: string, artifacts: DraftPlan['artifacts']) => Promise<{ discard: () => void; told: () => void }[]>) | null = null;

  async applyDraft(plan: DraftPlan): Promise<{ id: string }> {
    const tell: (() => void)[] = [];
    const scripts: { discard: () => void; told: () => void }[] = [];
    if (plan.artifacts.length && !this.draftArtifacts) throw new Refused('The draft carries scripts, and Kestrel Artifacts is unavailable here.');
    const answer = await this.book.change(async (book, now, tx) => {
      let next = book;
      if (plan.isNew) {
        const change = cleanChange(plan.factory) as FactoryChange & { name: string };
        const twin = factoriesOf(book).find((f) => f.name.toLowerCase() === change.name.toLowerCase());
        if (twin) throw new Refused(`There is already a factory called "${twin.name}". Ask the agent for another name.`);
        next = bookWithNewFactory(next, plan.factoryId, { at: now, by: this.machine() }, change, now);
      } else {
        const idProblem = factoryIdProblem(book, plan.factoryId);
        if (idProblem) throw new Refused(idProblem);
        next = bookWithFactoryChange(next, plan.factoryId, cleanChange(plan.factory), now);
      }
      next = plan.removeInputs.reduce((b, id) => bookWithoutInput(b, plan.factoryId, id, now), next);
      next = plan.inputs.reduce((b, input) => bookWithInput(b, input, now), next);
      next = (plan.removeCards ?? []).reduce((b, id) => bookWithCardTemplate(b, plan.factoryId, id, null, now), next);
      next = Object.entries(plan.cards ?? {}).reduce((b, [id, template]) => bookWithCardTemplate(b, plan.factoryId, id, template, now), next);
      tell.push(await this.agents.book.within(tx, (agentsBook) => {
        let b = plan.roles.reduce((acc, r) => bookWithRole(acc, r.id, r.role, now), agentsBook);
        b = plan.removeAgents.reduce((acc, id) => bookWithoutAgent(acc, id, now), b);
        for (const a of plan.agents) {
          if (a.isNew || !agentOf(b, a.id)) b = bookWithNewAgent(b, a.id, { at: now, by: this.machine() }, a.def, a.text, now);
          else b = bookWithInstructions(bookWithDefinition(b, a.id, a.def, now), a.id, a.text, now);
        }
        return b;
      }));
      tell.push(await this.workflows.book.within(tx, (workflowsBook) => {
        let b = plan.removeWorkflows.reduce((acc, id) => bookWithoutWorkflow(acc, id, now), workflowsBook);
        for (const w of plan.workflows) b = bookWithWorkflow(b, w.id, workflowOf(b, w.id)?.head ?? { at: now, by: this.machine() }, w.def, now, plan.factoryId);
        return b;
      }));
      // The scripts the workflows run, in the same transaction: held and current (kestrel-artifacts.md, section 8).
      if (plan.artifacts.length) scripts.push(...await this.draftArtifacts!(tx, plan.factoryId, plan.artifacts));
      return { book: next, answer: { id: plan.factoryId } };
    }).catch((error: unknown) => {
      for (const s of scripts) s.discard();
      throw error;
    });
    for (const told of tell) told();
    for (const s of scripts) s.told();
    return answer;
  }

  // ---- inputs (shared/factory-inputs.ts) ------------------------------------------------------------------------------

  /** The workflows' view, for an input's words (the workflow it names). */
  workflowsView(): ReturnType<WorkflowsService['view']> {
    return this.workflows.view();
  }

  /** A factory's inputs as the book holds them; The Nest has none. */
  async inputs(id: string): Promise<FactoryInput[]> {
    return id === NEST_ID ? [] : factoryInputsOf(await this.book.book(), id);
  }

  /** Every factory's inputs, each with its factory's id, name and projects: what the input sources read. */
  async allInputs(): Promise<InputRef[]> {
    const book = await this.book.book();
    const factories = new Map(factoriesOf(book).map((f) => [f.id, f]));
    return allFactoryInputs(book).flatMap((input) => {
      const f = factories.get(input.factory);
      return f ? [{ factory: { id: f.id, name: f.name, projects: f.projects }, input }] : [];
    });
  }

  /** A factory with its inputs, as the intake reads it; null for none (or The Nest). */
  async withInputs(id: string): Promise<{ factory: { id: string; name: string; projects: string[] }; inputs: FactoryInput[] } | null> {
    if (id === NEST_ID) return null;
    const book = await this.book.book();
    const f = factoryOf(book, id);
    return f ? { factory: { id: f.id, name: f.name, projects: f.projects }, inputs: factoryInputsOf(book, id) } : null;
  }

  private async inputContext(book: Awaited<ReturnType<FactoriesBook['book']>>, id: string): Promise<InputContext> {
    const f = id === NEST_ID ? NEST : factoryOf(book, id);
    const workflows = (await this.workflows.view()).workflows.map((w) => ({ id: w.id, name: w.def.name, factory: w.factory, project: w.def.project, ...(w.def.options ? { options: w.def.options } : {}) }));
    return { factory: f ? { id: f.id, name: f.name, projects: f.projects, ...(f.builtIn ? { builtIn: true as const } : {}) } : null, others: id === NEST_ID ? [] : factoryInputsOf(book, id), workflows };
  }

  /** Why this input cannot be saved in the factory now, or null (`factoryInputProblem`). */
  async inputProblem(factoryId: string, inputId: string | null, raw: unknown): Promise<string | null> {
    return factoryInputProblem(raw, await this.inputContext(await this.book.book(), factoryId), inputId);
  }

  /**
   * An input made (`inputId` null) or changed: `raw` is { name, on?, pin?, spec }, each checked (`factoryInputProblem`).
   * `makeId`: the id a new input gets (a hook's caller makes it first). Answers the input as stored.
   */
  async saveInput(factoryId: string, inputId: string | null, raw: unknown, makeId?: string): Promise<FactoryInput> {
    const ctx = await this.inputContext(await this.book.book(), factoryId);
    const problem = factoryInputProblem(raw, ctx, inputId);
    if (problem) throw new Refused(problem);
    return this.book.change((book, now) => {
      const fresh = factoryInputProblem(raw, { ...ctx, others: factoryInputsOf(book, factoryId) }, inputId);
      if (fresh) throw new Refused(fresh);
      const existing = inputId ? factoryInputsOf(book, factoryId).find((i) => i.id === inputId) : undefined;
      if (inputId && !existing) throw new Refused('There is no such input.');
      const input = cleanInput(raw, { id: existing?.id ?? makeId ?? `in-${this.newId().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 36)}`, factory: factoryId, at: existing?.at ?? now }, ctx.workflows);
      return { book: bookWithInput(book, input, now), answer: input };
    });
  }

  /**
   * One input switched on or off, as it is in the book at that moment: no other field is taken from the caller or checked
   * again, so a switch never restores an older destination and still works when its workflow was deleted.
   */
  setInputOn(factoryId: string, inputId: string, on: boolean): Promise<FactoryInput> {
    return this.book.change((book, now) => {
      const existing = isInputId(inputId) ? factoryInputsOf(book, factoryId).find((i) => i.id === inputId) : undefined;
      if (!existing) throw new Refused('There is no such input.');
      if (existing.on === on) return { book, answer: existing };
      const input = { ...existing, on };
      return { book: bookWithInput(book, input, now), answer: input };
    });
  }

  /** An input removed from its factory; nothing else is touched. */
  removeInput(factoryId: string, inputId: string): Promise<{ removed: string }> {
    return this.book.change((book, now) => {
      if (!isInputId(inputId) || !factoryInputsOf(book, factoryId).some((i) => i.id === inputId)) throw new Refused('There is no such input.');
      return { book: bookWithoutInput(book, factoryId, inputId, now), answer: { removed: inputId } };
    });
  }

  /** One page of a factory's arrivals, newest first, those that arrived before `before`. */
  async arrivals(factoryId: string, before: number | null): Promise<{ arrivals: ArrivalSummary[]; more: boolean }> {
    return arrivalsPage(await (this.arrivalsStore?.list() ?? Promise.resolve([])), factoryId, before);
  }

  /**
   * The inputs a workflow's definition named before inputs moved to the factory, moved once: each becomes an input of the
   * workflow's factory pinned to it, and the definition is written again without them, in one transaction across the two
   * books. Safe to run again, and on two computers at once (`movedInputs` makes the same ids); a workflow whose factory is
   * gone keeps them until it is in one.
   */
  async moveInputs(): Promise<void> {
    const legacy = legacyInputsOf(await this.workflows.book.book());
    if (legacy.length === 0) return;
    const tell: (() => void)[] = [];
    await this.book.change(async (book, now, tx) => {
      let next = book;
      const moved: string[] = [];
      for (const { workflow, inputs } of legacy) {
        if (!factoryOf(next, workflow.factory)) continue;
        const add = movedInputs({ workflow: { id: workflow.id, name: workflow.def.name, factory: workflow.factory, project: workflow.def.project }, inputs }, factoryInputsOf(next, workflow.factory), now);
        next = add.reduce((b, input) => bookWithInput(b, input, now), next);
        moved.push(workflow.id);
      }
      if (moved.length > 0) tell.push(await this.workflows.book.within(tx, (wb) => moved.reduce((b, id) => bookWithoutLegacyInputs(b, id, now), wb)));
      return { book: next, answer: undefined };
    });
    for (const told of tell) told();
  }

  /**
   * My factory, made once when agents or workflows made before factories exist (shared/account-factories.ts
   * `adoptionOf`): safe to call again, and called at start and whenever the agents' or workflows' book changes.
   */
  async adopt(): Promise<void> {
    if ((await this.book.book())[`fh|${MY_FACTORY_ID}`] !== undefined) return;
    const [agentsBook, workflowsBook] = await Promise.all([this.agents.book.book(), this.workflows.book.book()]);
    const homeless = agentsOf(agentsBook).some((a) => a.def.factory === MY_FACTORY_ID) || workflowsOf(workflowsBook).some((w) => w.factory === MY_FACTORY_ID);
    if (!homeless) return;
    const keys = await this.known();
    await this.book.change((book, now) => ({ book: adoptionOf(book, true, keys, { at: now, by: this.machine() }, now), answer: undefined }));
  }
}

/** An input as a window holds it: its words and options, never a hook's id, address or secret. */
export function inputSummaryOf(i: FactoryInput, workflows: readonly Pick<WorkflowSummary, 'id' | 'def'>[]): FactoryInputSummary {
  return {
    id: i.id, name: i.name, kind: i.spec.kind, on: i.on, pin: i.pin, ...(i.collect ? { collect: i.collect } : {}),
    words: inputWords(i, (id) => workflows.find((w) => w.id === id)?.def.name ?? null),
    ...(i.spec.kind === 'hook' ? { signature: i.spec.signature, dedupe: i.spec.dedupe } : { spec: i.spec }),
  };
}

/** Who does each role in a project of a factory (`whoDoes`), and where it falls back. */
export function coverOf(roles: readonly RoleDef[], keys: readonly string[], factory: string, agents: readonly AccountAgent[]): RoleCover[] {
  return roles.map((role) => {
    const agent = whoDoes(role.id, keys, factory, agents);
    return { role: role.id, name: role.name, agent: agent ? { id: agent.id, name: agent.def.name } : null, from: !agent ? 'preset' : agent.def.scope === 'all' ? 'factory' : 'project' };
  });
}
