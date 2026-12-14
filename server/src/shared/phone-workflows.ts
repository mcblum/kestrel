// What a phone reads of the workflows (Factories design, sections 10, 15 and 16): the `workflows` part of what `state.read`
// answers and a `state` push carries. One function makes it (`phoneWorkflowsOf`), bounded: the factories by name (never
// one whose every project is kept off, nor its context or foreman), which factory each workflow and run is in, each workflow's name, version
// and stages (name and kind) with what starts it in words; each run with its workflow, its state, the stage it is at
// and its reason; and the factories' newest arrivals, each its input's name, its first line and what was decided. Never a
// definition's prompts, an input as written (an address's id), what came in beyond its first line, an address or a
// secret, or a frame, and nothing that arrived for a project kept off Kestrel Connect. A phone answers a run's gate as it answers every card (the gate is a card on the lead); it
// has no operation that creates, changes, starts, retries, skips, pauses or stops a workflow or a run. Pure.
import type { Workflow } from './workflow.ts';
import { stageKind, type StageKind } from './workflow.ts';
import type { Run, RunState } from './workflow-run.ts';
import { holdsKey } from './project-material-record.ts';
import type { ArrivalDecision, ArrivalSummary } from './arrivals.ts';
import { PR_WORKFLOW_ID } from './pr-workflow-definition.ts';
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
  /** The stage it is at, by id and name; null once it ended. */
  at: { id: string; name: string } | null;
  /** The session the gate's card and its stages hang under. */
  lead: string | null;
  /** The computer that runs it. */
  machine: string;
  startedAt: number;
  updatedAt: number;
  reason: string | null;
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

const stagesOf = (def: Workflow): PhoneStage[] => Object.entries(def.stages).map(([id, s]) => ({ id, name: words(s.name), kind: stageKind(s.does) }));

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
      return {
        id: w.id, workflow: { id: w.workflow.id, name: w.workflow.name }, factory: named(w.inFactory?.id ?? factoryOfWorkflow(w.workflow.id)), state: w.state,
        at: w.at ? { id: w.at, name: words(stage?.name ?? w.at) } : null,
        lead: w.lead, machine: w.machine, startedAt: w.startedAt, updatedAt: w.updatedAt,
        reason: w.reason && !holdsKey(w.reason) ? words(w.reason) : null,
        ...atDeskFor(w),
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
