// The agents' book, Who does what and the agents' parts across the account's computers (shared/account-agents.ts; Factories design section 3): this
// computer's record is `agents|<its id>` in the `agents` list, merged per field with every other computer's. An agent
// scoped to a project kept off Kestrel Connect, or with a key shape in its text, stays here, as a job does.
//
// Beside it, the parts the agents ran (shared/agent-parts.ts), the scorecard's facts: a book of their own,
// `agent-parts|<its id>` in the `agent-parts` list, because they are written only by the computer that ran each part
// and grow with the work, where the agents' book is edited from anywhere and stays small. Each computer's record holds
// only its own parts, the newest PARTS_PER_AGENT of each agent, never one of a project kept off Kestrel Connect.
import { arrivingWho, keptWho, travellingWho, WHO_LIST, whoLabel } from '../../shared/account-who.ts';
import { AGENTS_LIST, agentsLabel, agentsOf, arriving, isLocalAgentProject, kept, travelling, type AgentPrivacy } from '@kestrel/agent-contract/shared/account-agents';
import { AGENT_PARTS_LIST, agentPartsLabel, arrivingParts, keptParts, travellingParts, type PartsPrivacy } from '../../shared/agent-parts.ts';
import { WORKFLOWS_LIST, workflowsLabel, arrivingWorkflows, keptWorkflows, travellingWorkflows, type WorkflowPrivacy } from '../../shared/account-workflows.ts';
import { ARRIVALS_LIST, arrivalsLabel, arrivingArrivals, keptArrivals, travellingArrivals, type ArrivalPrivacy } from '@kestrel/agent-contract/shared/arrivals';
import { RUNS_LIST, runsLabel, arrivingRuns, keptRuns, travellingRuns, type RunPrivacy } from '../../shared/account-runs.ts';
import { FACTORIES_LIST, factoriesLabel, arrivingFactories, keptFactories, travellingFactories, type FactoryPrivacy } from '@kestrel/agent-contract/shared/account-factories';
import { DRAFTS_LIST, draftsLabel, arrivingDrafts, keptDrafts, travellingDrafts, type DraftPrivacy } from '@kestrel/agent-contract/shared/factory-draft';
import type { Workspace } from '../../workspace.ts';
import { BookSync, type BookPart, type BookSyncDeps } from './book-sync.ts';
import { keptJobProjects } from './jobs-sync.ts';
import { sessionsOf } from './followups-sync.ts';

export function agentsPart(workspace: Workspace): BookPart<AgentPrivacy> {
  return {
    name: 'agents-sync',
    what: 'the agents',
    list: AGENTS_LIST,
    label: agentsLabel,
    kind: 'agents',
    book: workspace.agents,
    // Kept off by project id and by its repositories' keys, which is how an agent names its project.
    context: async (desk, off) => ({ me: desk.id, keptOff: await keptJobProjects(workspace, off) }),
    outgoing: travelling,
    incoming: arriving,
    kept,
    sessions: async () => new Set(),
  };
}

export function agentPartsPart(workspace: Workspace): BookPart<PartsPrivacy> {
  return {
    name: 'agent-parts-sync',
    what: 'what the agents did',
    list: AGENT_PARTS_LIST,
    label: agentPartsLabel,
    kind: 'agent-parts',
    book: workspace.agentParts,
    // A part names its project by id on the computer that ran it, the only one that sends it.
    context: async (desk, off) => {
      const localAgents = new Set(agentsOf(await workspace.agents.book()).filter(({ def }) => def.factory === null && isLocalAgentProject(def.scope)).map(({ id }) => id));
      return { me: desk.id, keptOff: off, localAgents };
    },
    outgoing: travellingParts,
    incoming: arrivingParts,
    kept: (fields, known) => keptParts(fields, known),
    sessions: () => sessionsOf(workspace),
  };
}

/**
 * Who does what (shared/account-who.ts): the model presets and the roles table, `who-does-what|<its id>` in the
 * `who-does-what` list. A book of its own beside the agents' because what travels and what is kept differ: a preset or
 * the instruction with a key shape stays here field by field (an agent stays whole), and every pass folds the same
 * preset made twice into one (`settleWho`). It goes in the same pass because the agents name its presets.
 */
export function whoPart(workspace: Workspace): BookPart<null> {
  return {
    name: 'who-does-what-sync',
    what: 'the model presets and who does what',
    list: WHO_LIST,
    label: whoLabel,
    kind: 'who-does-what',
    book: workspace.whoDoesWhat,
    context: async () => null,
    outgoing: (book) => travellingWho(book),
    incoming: (fields) => arrivingWho(fields),
    kept: (book, _known, _context, now) => keptWho(book, now),
    sessions: async () => new Set(),
  };
}

/**
 * The workflows (shared/account-workflows.ts; Factories design section 15): `factories|<its id>` in the `factories` list (the names from before the rename).
 * A book of its own beside the agents' because the agents' `kept` keeps only the agents' keys, and a workflow names roles
 * and agents that are checked only when it runs. One for a project kept off Kestrel Connect, or with a key shape in any
 * version, stays here.
 */
export function workflowsPart(workspace: Workspace): BookPart<WorkflowPrivacy> {
  return {
    name: 'factories-sync',
    what: 'the workflows',
    list: WORKFLOWS_LIST,
    label: workflowsLabel,
    kind: 'factories',
    book: workspace.workflows,
    context: async (desk, off) => ({ me: desk.id, keptOff: await keptJobProjects(workspace, off) }),
    outgoing: travellingWorkflows,
    incoming: arrivingWorkflows,
    kept: (book, _known, context, now) => keptWorkflows(book, context, now),
    sessions: async () => new Set(),
  };
}

/**
 * The runs (shared/account-runs.ts): `workflows|<its id>` in the `workflows` list, each computer's record its
 * own runs only (written by the computer that runs them, as the agents' parts are), never one of a project kept off.
 */
export function runsPart(workspace: Workspace): BookPart<RunPrivacy> {
  return {
    name: 'workflows-sync',
    what: 'the runs',
    list: RUNS_LIST,
    label: runsLabel,
    kind: 'workflows',
    book: workspace.runs,
    context: async (desk, off) => ({ me: desk.id, keptOff: off }),
    outgoing: travellingRuns,
    incoming: (fields) => arrivingRuns(fields),
    kept: (fields) => keptRuns(fields),
    sessions: async () => new Set(),
  };
}

/**
 * What arrived at the factories (shared/arrivals.ts): `arrivals|<its id>` in the `arrivals` list, each computer's record
 * the arrivals it took only (as the runs travel), never one about or routed to a project kept off, or with a key shape.
 */
export function arrivalsPart(workspace: Workspace): BookPart<ArrivalPrivacy> {
  return {
    name: 'arrivals-sync',
    what: 'what arrived at the factories',
    list: ARRIVALS_LIST,
    label: arrivalsLabel,
    kind: 'arrivals',
    book: workspace.arrivals,
    context: async (desk, off) => ({ me: desk.id, keptOff: await keptJobProjects(workspace, off) }),
    outgoing: travellingArrivals,
    incoming: (fields) => arrivingArrivals(fields),
    kept: (fields) => keptArrivals(fields),
    sessions: async () => new Set(),
  };
}

/**
 * The factories (shared/account-factories.ts; Factories design, section 16): `factory-book|<its id>` in the
 * `factory-book` list (`factories` is the workflows' list, from before the rename). A book of its own because a factory is
 * edited field by field from anywhere and travels without naming its kept-off projects; one whose every project is kept
 * off, or with a key shape in its text, stays here. It goes in the same pass because its agents and workflows name it.
 */
export function factoriesPart(workspace: Workspace): BookPart<FactoryPrivacy> {
  return {
    name: 'factory-book-sync',
    what: 'the factories',
    list: FACTORIES_LIST,
    label: factoriesLabel,
    kind: 'factory-book',
    book: workspace.factories,
    context: async (desk, off) => ({ me: desk.id, keptOff: await keptJobProjects(workspace, off) }),
    outgoing: travellingFactories,
    incoming: arrivingFactories,
    kept: (book, _known, context, now) => keptFactories(book, context, now),
    sessions: async () => new Set(),
  };
}

/**
 * The factory drafts (shared/factory-draft.ts; Factories design, section 15, "New factory and changing one"):
 * `factory-drafts|<its id>` in the `factory-drafts` list, each computer's record its own drafting sessions' drafts only
 * (as the arrivals travel), never one naming a kept-off project or with a key shape. A draft whose session is gone is
 * dropped from the book, and an applied or discarded one after a week.
 */
export function draftsPart(workspace: Workspace): BookPart<DraftPrivacy> {
  return {
    name: 'factory-drafts-sync',
    what: 'the factory drafts',
    list: DRAFTS_LIST,
    label: draftsLabel,
    kind: 'factory-drafts',
    book: workspace.factoryDrafts,
    context: async (desk, off) => ({ me: desk.id, keptOff: await keptJobProjects(workspace, off) }),
    outgoing: travellingDrafts,
    incoming: (fields) => arrivingDrafts(fields),
    kept: (fields, known, _context, now) => keptDrafts(fields, known, now),
    sessions: () => sessionsOf(workspace),
  };
}

/** The books, carried the same way and asked for together. */
export class AgentsSync {
  readonly agents: BookSync<AgentPrivacy>;
  readonly parts: BookSync<PartsPrivacy>;
  readonly who: BookSync<null>;
  readonly workflows: BookSync<WorkflowPrivacy>;
  readonly runs: BookSync<RunPrivacy>;
  readonly arrivals: BookSync<ArrivalPrivacy>;
  readonly factories: BookSync<FactoryPrivacy>;
  readonly drafts: BookSync<DraftPrivacy>;

  constructor(deps: BookSyncDeps & { source: Workspace }) {
    this.who = new BookSync(whoPart(deps.source), deps);
    this.factories = new BookSync(factoriesPart(deps.source), deps);
    this.agents = new BookSync(agentsPart(deps.source), deps);
    this.parts = new BookSync(agentPartsPart(deps.source), deps);
    this.workflows = new BookSync(workflowsPart(deps.source), deps);
    this.runs = new BookSync(runsPart(deps.source), deps);
    this.arrivals = new BookSync(arrivalsPart(deps.source), deps);
    this.drafts = new BookSync(draftsPart(deps.source), deps);
  }

  private get all(): BookSync<unknown>[] {
    return [this.who, this.factories, this.agents, this.parts, this.workflows, this.runs, this.arrivals, this.drafts] as BookSync<unknown>[];
  }

  kick(): void {
    for (const book of this.all) book.kick();
  }

  async run(read = true): Promise<void> {
    for (const book of this.all) await book.run(read);
  }

  async settled(): Promise<void> {
    await Promise.all(this.all.map((book) => book.settled()));
  }

  async forget(): Promise<void> {
    await Promise.all(this.all.map((book) => book.forget()));
  }

  async close(): Promise<void> {
    await Promise.all(this.all.map((book) => book.close()));
  }
}
