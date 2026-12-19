// What a phone reads of the workflows (Factories design, sections 10, 15 and 16): the `workflows` part of what `state.read`
// answers and a `state` push carries. One function makes it (`phoneWorkflowsOf`), bounded: the factories by name (never
// one whose every project is kept off, nor its context or foreman), which factory each workflow and run is in, each workflow's name, version
// and stages (name and kind) with what starts it in words; each run with its workflow, its state, the stage it is at
// and its reason, which action an action stage is by name, and what a waiting run waits for as a typed reason (`PhoneWait`,
// derived from the run's typed fields, never its wait line); and the factories' newest arrivals, each its input's name, its first line and what was decided. Never a
// definition's prompts, an input as written (an address's id), what came in beyond its first line, an address or a
// secret, or a frame, and nothing that arrived for a project kept off Kestrel Connect. A phone answers a run's gate as it answers every card (the gate is a card on the lead); it
// has no operation that creates, changes, starts, retries, skips, pauses or stops a workflow or a run. Pure.
import type { Workflow, WorkflowAction, WorkflowStage } from '@kestrel/agent-contract/shared/workflow';
import { stageKind, WORKFLOW_ACTIONS, type StageKind } from '@kestrel/agent-contract/shared/workflow';
import { endedFailed, type Run, type RunState } from '@kestrel/agent-contract/shared/workflow-run';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';
import type { ArrivalDecision, ArrivalSummary } from '@kestrel/agent-contract/shared/arrivals';
import { PR_WORKFLOW_ID } from '@kestrel/agent-contract/shared/pr-workflow-definition';
import { atDeskOf, waitingForm } from './workflow-gates.ts';

/** At most this many workflows and runs go to a phone; the runs most recently changed first. */
export const PHONE_WORKFLOWS_MAX = 50;
export const PHONE_RUNS_MAX = 50;
export const PHONE_FACTORIES_MAX = 50;
/** At most this many arrivals go to a phone, the newest first. */
export const PHONE_ARRIVALS_MAX = 50;
/** At most this many of the foremen's open questions go to a phone, the oldest first. */
export const PHONE_QUESTIONS_MAX = 20;

/**
 * A foreman's open question (factories/foreman-kind.ts), as a card the phone answers as it answers every card: by
 * `suggestion.answer` on `sessionId` with `card` (the choices' buttons, the typed answer, or the red ×).
 */
export interface PhoneQuestion {
  arrival: string;
  factory: string;
  from: string;
  firstLine: string;
  question: string;
  /** The factory's foreman session the card is in, and the card; null when no foreman session could take it. */
  sessionId: string | null;
  card: string | null;
}
/** A stage's and a reason's words are cut to this. */
const WORDS_MAX = 300;

export interface PhoneStage {
  id: string;
  name: string;
  kind: StageKind;
  /** For a stage of kind `action`: which action, by its name (`notify`, `wait`, `create-ticket`, `open-request`, …). Absent otherwise. */
  action?: WorkflowAction;
}

/**
 * What a waiting run waits for, typed (never the run's own wait line, which is free text): a `timer` (a wait stage;
 * `until` is when it resumes, epoch milliseconds), a `ticket-card` (a ticket step's card waits on the user), a `gate`
 * (a gate's card), `options` (its start form), `asked` (a session stage asked the user), a `request` (a request to
 * another factory), a `workflow` (a run of another workflow it started), or the `outside` world (a request's checks, a
 * merge). `needsYou`: it waits on the person rather than on something else.
 */
export type PhoneWaitKind = 'timer' | 'ticket-card' | 'gate' | 'options' | 'asked' | 'request' | 'workflow' | 'outside';
export interface PhoneWait {
  kind: PhoneWaitKind;
  needsYou: boolean;
  /** For a `timer`: when it resumes, epoch milliseconds. */
  until?: number;
}

/** A factory as a phone names it: its id and name, nothing else of it. */
export interface PhoneFactory {
  id: string;
  name: string;
  /** How many things arrived for it that no computer took (workflows/inputs/missed.ts). */
  missed: number;
}

/** What came into a factory as a phone is told it: where from, its first line and what was decided; never the rest of it. */
export interface PhoneArrival {
  id: string;
  factory: string;
  /** The input's name and what it came as ("the address Errors", "Jira APP-12"). */
  from: string;
  firstLine: string;
  decision: ArrivalDecision;
  at: number;
}

export interface PhoneWorkflow {
  id: string;
  name: string;
  /** The factory it belongs to, by id; null when that factory is not named to a phone. */
  factory: string | null;
  version: number;
  /** Every project (`all`), or the repository it works in. */
  project: string;
  start: string;
  stages: PhoneStage[];
  /** What starts it: its factory's inputs pinned to it, in the page's words (`inputWords`). */
  starts: string[];
  /** Kept for phones that read it; what no computer took is counted on the factory now. */
  missed: number;
}

export interface PhoneRun {
  id: string;
  workflow: { id: string; name: string };
  /** The factory it runs in, by id; null when that factory is not named to a phone. */
  factory: string | null;
  state: RunState;
  /** The stage it is at, by id and name (and, for an action stage, which action); null once it ended. */
  at: { id: string; name: string; action?: WorkflowAction } | null;
  /** While it waits (`state` is `waiting`): what for, typed. Absent otherwise, and from a desk older than it. */
  waiting?: PhoneWait;
  /** The session the gate's card and its stages hang under. */
  lead: string | null;
  /** The computer that runs it. */
  machine: string;
  startedAt: number;
  updatedAt: number;
  reason: string | null;
  /** Ended by a way that ends it as failed: over, and a failure (shared/workflow-run.ts `endedFailed`). */
  endedAs?: 'failed';
  /**
   * While it waits on the person to fill in a form (its options, or a gate's) with a field a phone cannot draw yet: that
   * it waits at the desk. Its card still answers from a phone; an answer with no form fills the defaults or is refused.
   */
  atDesk?: string;
}

export interface PhoneWorkflows {
  /** The factories, The Nest included, at most PHONE_FACTORIES_MAX. */
  factories: PhoneFactory[];
  workflows: PhoneWorkflow[];
  runs: PhoneRun[];
  /** What came into the factories lately, at most PHONE_ARRIVALS_MAX: first lines and decisions only. */
  arrivals: PhoneArrival[];
  /** The foremen's open questions, at most PHONE_QUESTIONS_MAX. */
  questions: PhoneQuestion[];
}

/** What the workflows' view holds, as this reads it (workflows/service.ts `WorkflowsView`). */
export interface WorkflowsForPhone {
  workflows: readonly { id: string; def: Workflow; version: number; factory?: string }[];
  runs: readonly Run[];
  /** The factories (factories/service.ts `FactorySummary`): what a phone may be told of them is their id and name. */
  factories?: readonly { id: string; name: string; projects: readonly string[]; builtIn?: true; inputs?: readonly { on: boolean; pin: { workflow: string } | null; words: string }[] }[];
  missed?: readonly { factory: string }[];
  /** The factories' newest arrivals (factories/service.ts `FactoriesView.arrivals`). */
  arrivals?: readonly ArrivalSummary[];
  /** The foremen's open cards, by arrival (factories/foreman.ts `openCards`). */
  foremanCards?: readonly { arrival: string; sessionId: string; card: string }[];
}

const words = (text: string): string => text.slice(0, WORDS_MAX);

/** What starts a workflow, in words (`inputWords`): the inputs of its factory pinned to it that are on (shared/factory-inputs.ts). */
const startsOf = (view: WorkflowsForPhone, workflow: string): string[] =>
  (view.factories ?? []).flatMap((f) => f.inputs ?? []).filter((i) => i.on && i.pin?.workflow === workflow && !holdsKey(i.words)).map((i) => words(i.words));

const atDeskFor = (run: Run): { atDesk?: string } => {
  const form = waitingForm(run);
  const line = form ? atDeskOf(form.fields) : null;
  return line ? { atDesk: line } : {};
};

/** An action stage's action by name, only one of the closed list (`WORKFLOW_ACTIONS`). */
const actionOf = (stage: WorkflowStage | undefined): { action?: WorkflowAction } => {
  const action = stage && 'action' in stage.does ? stage.does.action : undefined;
  return action && (WORKFLOW_ACTIONS as readonly string[]).includes(action) ? { action } : {};
};

const stagesOf = (def: Workflow): PhoneStage[] => Object.entries(def.stages).map(([id, s]) => ({ id, name: words(s.name), kind: stageKind(s.does), ...actionOf(s) }));

/** The steps whose wait is a ticket card the user answers (workflows/step-actions.ts). */
const TICKET_CARD_ACTIONS: readonly string[] = ['create-ticket', 'ticket-comment', 'propose-ticket-move'];

/** What a waiting run waits for, from its typed fields alone: never `wait.line`, which is free text. */
export function phoneWaitOf(run: Pick<Run, 'state' | 'at' | 'def' | 'wait' | 'ask' | 'startWait'>): PhoneWait | undefined {
  if (run.state !== 'waiting') return undefined;
  const { wait } = run;
  if (wait) {
    const needsYou = wait.tone === 'needs-you';
    const action = actionOf(run.at ? run.def.stages[run.at] : undefined).action;
    if (typeof wait.until === 'number' && Number.isFinite(wait.until)) return { kind: 'timer', needsYou, until: wait.until };
    if (wait.session || wait.on?.arrival) return { kind: 'request', needsYou };
    if (wait.on?.run) return { kind: 'workflow', needsYou };
    if (action && TICKET_CARD_ACTIONS.includes(action) && needsYou) return { kind: 'ticket-card', needsYou };
    return { kind: 'outside', needsYou };
  }
  if (run.ask) return { kind: 'asked', needsYou: true };
  if (run.startWait) return { kind: 'options', needsYou: true };
  return { kind: 'gate', needsYou: true };
}

/**
 * The phone's workflows: those of a project not kept off, then their runs, bounded. The built-in pull request
 * workflow and its runs are left out: a phone has each request's run on that session's card already, as it
 * always had, and they would only use up its bound. `keptOff`: a project (by id or
 * repository key) kept off Kestrel Connect, whose workflows and runs a phone is not given.
 */
export function phoneWorkflowsOf(view: WorkflowsForPhone, keptOff: (project: string | null) => boolean = () => false): PhoneWorkflows {
  // A factory whose every project is kept off stays on its computer (shared/account-factories.ts), and so does its name here.
  const factories = (view.factories ?? [])
    .filter((f) => f.builtIn || f.projects.length === 0 || !f.projects.every((p) => keptOff(p)))
    .filter((f) => !holdsKey(f.name))
    .slice(0, PHONE_FACTORIES_MAX)
    .map((f): PhoneFactory => ({ id: f.id, name: words(f.name), missed: (view.missed ?? []).filter((m) => m.factory === f.id).length }));
  const named = (id: string | null | undefined): string | null => (id && factories.some((f) => f.id === id) ? id : null);
  const factoryOfWorkflow = (id: string): string | undefined => view.workflows.find((f) => f.id === id)?.factory;
  const workflows = view.workflows
    .filter((f) => f.id !== PR_WORKFLOW_ID && (f.def.project === 'all' || !keptOff(f.def.project)))
    .slice(0, PHONE_WORKFLOWS_MAX)
    .map((f): PhoneWorkflow => ({
      id: f.id, name: f.def.name, factory: named(f.factory), version: f.version, project: f.def.project, start: f.def.start, stages: stagesOf(f.def),
      starts: startsOf(view, f.id), missed: 0,
    }));
  const runs = view.runs
    .filter((w) => w.workflow.id !== PR_WORKFLOW_ID && !keptOff(w.project) && (w.def.project === 'all' || !keptOff(w.def.project)))
    .slice(0, PHONE_RUNS_MAX)
    .map((w): PhoneRun => {
      const stage = w.at ? w.def.stages[w.at] : undefined;
      const waiting = phoneWaitOf(w);
      return {
        id: w.id, workflow: { id: w.workflow.id, name: w.workflow.name }, factory: named(w.inFactory?.id ?? factoryOfWorkflow(w.workflow.id)), state: w.state,
        at: w.at ? { id: w.at, name: words(stage?.name ?? w.at), ...actionOf(stage) } : null,
        lead: w.lead, machine: w.machine, startedAt: w.startedAt, updatedAt: w.updatedAt,
        reason: w.reason && !holdsKey(w.reason) ? words(w.reason) : null,
        ...(endedFailed(w) ? { endedAs: 'failed' as const } : {}),
        ...atDeskFor(w),
        ...(waiting ? { waiting } : {}),
      };
    });
  const arrivals = (view.arrivals ?? [])
    .filter((a) => named(a.factory) && !a.routes.some((r) => keptOff(r.project)) && !holdsKey(a.firstLine) && !holdsKey(a.source.label))
    .sort((a, b) => b.at - a.at)
    .slice(0, PHONE_ARRIVALS_MAX)
    .map((a): PhoneArrival => ({ id: a.id, factory: a.factory, from: words(`${a.source.name}: ${a.source.label}`), firstLine: words(a.firstLine), decision: a.decision, at: a.at }));
  const shown = (view.arrivals ?? []).filter((a) => a.decision === 'asked' && named(a.factory) && !a.routes.some((r) => keptOff(r.project)) && !holdsKey(a.firstLine) && !holdsKey(a.source.label) && !holdsKey(a.reason ?? ''));
  const questions = shown
    .sort((a, b) => a.at - b.at)
    .slice(0, PHONE_QUESTIONS_MAX)
    .map((a): PhoneQuestion => {
      const card = (view.foremanCards ?? []).find((c) => c.arrival === a.id);
      return { arrival: a.id, factory: a.factory, from: words(`${a.source.name}: ${a.source.label}`), firstLine: words(a.firstLine), question: words(a.reason ?? 'Where should this go?'), sessionId: card?.sessionId ?? null, card: card?.card ?? null };
    });
  return { factories, workflows, runs, arrivals, questions };
}
