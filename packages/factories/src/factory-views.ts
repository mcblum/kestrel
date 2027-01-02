// What every window holds of the factories (the store's `factories` slice) and what `factory_list` and `factory_read`
// read: the shapes the server's factories service works out and the UI shows.
import type { AgentFile } from '@kestrel/agent-contract/factories';
import type { FactorySettings, FactoryVersion, Foreman } from '@kestrel/agent-contract/factories';
import type { ArrivalSummary } from '@kestrel/agent-contract/sessions';
import type { CardTemplateListing } from '@kestrel/agent-contract/factories';
import type { DraftRecord } from '@kestrel/agent-contract/factories';
import type { FactoryInput } from '@kestrel/agent-contract/factories';
import type { HookState } from '@kestrel/agent-contract/workflows';
import type { Run } from '@kestrel/agent-contract/workflows';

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
  runList: { id: string; workflowId: string; workflow: string; title?: string; state: Run['state']; at: string | null; waiting: boolean }[];
  /** What came in lately, the newest first, at most ARRIVALS_READ: what `factory_read` tells an agent. */
  arrivalList: ArrivalSummary[];
  /** Its card templates, each with what fills it and the workflows that name it: what `factory_read` tells an agent. */
  cardList: CardTemplateListing[];
}
