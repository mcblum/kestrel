import type { Link, SessionView, Workstream } from '../model.ts';
import { childLinkOf, subtreeIds } from '../tree.ts';
import { activityAt } from './session-order.ts';
import { leadOf } from './workstreams.ts';
import { workflowSeenKey } from './account-seen.ts';
import type { PRWorkflowPart } from './pr-workflow-parts.ts';

export const PR_ORDERS = ['review', 'draft', 'skip'] as const;
export type PROrder = typeof PR_ORDERS[number];
/**
 * A followup item the workflow checked off when its session completed, for Undo: the item by its key and the session it
 * was checked for, so Undo never unchecks an item since given to a new session (its old one archived).
 */
export interface CheckedFollowup { id: string; launchKey: string; launchedSessionId: string }

export interface PRWorkflowChoices {
  order: PROrder;
  askBeforeFixing?: boolean;
  ci: boolean;
  merge: boolean;
  pipeline: boolean;
  complete: boolean;
}

/** Before the user has chosen anything: only Watch CI with Autopilot (Matt, 2026-12-06). */
export const DEFAULT_PR_WORKFLOW: PRWorkflowChoices = { order: 'draft', ci: true, merge: false, pipeline: false, complete: false };

export function readPRWorkflow(value: unknown): PRWorkflowChoices | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v.order !== 'draft' && v.order !== 'review' && v.order !== 'skip') return null;
  if (typeof v.ci !== 'boolean' || typeof v.merge !== 'boolean' || typeof v.pipeline !== 'boolean' || typeof v.complete !== 'boolean') return null;
  if (v.merge && !v.ci) return null;
  return { ...(v.askBeforeFixing === true ? { askBeforeFixing: true } : {}), order: v.order, ci: v.ci, merge: v.merge, pipeline: v.pipeline, complete: v.complete };
}

export const PR_STEPS = {
  draft: 'Open a draft PR',
  review: 'Adversarial review',
  ready: 'Mark as ready',
  open: 'Open PR',
  ci: 'Watch CI with Autopilot',
  merge: 'Merge when checks pass',
  manualMerge: 'Wait for manual merge',
  pipeline: 'Monitor main pipeline',
  complete: 'Mark session complete',
} as const;
export type PRStep = keyof typeof PR_STEPS;

export interface PRWorkflowProgress {
  /** Monotonic revision of the visible workflow state. Older records start at revision one. */
  viewRevision?: number;
  /**
   * This workflow, as one instance: given when it is made, kept through every step (publishing its request included),
   * and new when another workflow replaces it in the same session. Absent only on one stored before instances had ids.
   */
  id?: string;
  /** The reviewer session owned by this workflow. */
  reviewerId?: string;
  choices: PRWorkflowChoices;
  index: number;
  awaitingStart?: boolean;
  /**
   * While it waits to start: the parts its card asks (`workflowPlan`), the others being saved. Absent on one stored
   * before the parts: its card asks all three.
   */
  asked?: readonly PRWorkflowPart[];
  /** While it waits to start with no reviewer able to run: the route it has once one can (`WorkflowPlan.route`). */
  route?: PROrder;
  existing?: 'open' | 'draft';
  canReview?: boolean;
  number?: number;
  /** The branch the request merges into, for the card's branch line. */
  base?: string;
  /** The request's title as the workflow opened it, for the card while the PR store has not read the request. */
  title?: string;
  /** When the workflow first saw its request merged (ms since the epoch): the card above the message box goes then, and the column says so. */
  mergedAt?: number;
  completion?: { changed: string[]; unpinned: string[]; askFollowup: boolean; checkedFollowups?: CheckedFollowup[] };
  status: 'working' | 'needs your input' | 'failed';
  line: string;
}

export function workflowSteps(choices: PRWorkflowChoices, existing?: PRWorkflowProgress['existing']): PRStep[] {
  const steps: PRStep[] = choices.order === 'draft' ? ['draft', 'review', 'ready'] : choices.order === 'review' ? ['review', 'open'] : ['open'];
  if (existing) {
    steps.splice(0, steps.length, existing === 'draft' ? 'draft' : 'open');
    if (choices.order !== 'skip') steps.push('review');
    // A draft is marked ready whether or not it is reviewed first: Autopilot watches only an open request.
    if (existing === 'draft') steps.push('ready');
  }
  if (choices.ci) steps.push('ci');
  if (choices.merge) steps.push('merge');
  else if (choices.pipeline) steps.push('manualMerge');
  if (choices.pipeline) steps.push('pipeline');
  if (choices.complete) steps.push('complete');
  return steps;
}

/** An explicit retry keeps the plan and the finished steps. Decisions on findings and manual merges use their own controls. */
export function resumableStep(flow: PRWorkflowProgress | undefined): PRStep | undefined {
  if (!flow || flow.awaitingStart || flow.status === 'working' || flow.line === 'The pull request was closed.') return;
  const step = workflowSteps(flow.choices, flow.existing)[flow.index];
  if (step === 'ci' || step === 'merge' || step === 'pipeline') return step;
  if (flow.status === 'failed') return step;
}

/** The reason shown beside the current step, including workflows saved with the original takeover wording. */
export function workflowIssue(progress: PRWorkflowProgress): string | undefined {
  if (progress.awaitingStart) return 'Choose how to run this workflow.';
  if (progress.status === 'working') return;
  if (progress.line === 'You sent a message, so it is yours again') return 'Autopilot paused because you sent a message.';
  return progress.line.trim() || undefined;
}

export type PRStepState = PRWorkflowProgress['status'] | 'incomplete' | 'done' | 'queued';

/**
 * Whether a step is drawn indented, as part of the step above it (Matt, 2026-12-07: "nothing should be indented unless
 * it's a child of the above step"). Only Autopilot's own continuation is: merging when checks pass, and watching the
 * main pipeline, while they follow Watch CI with Autopilot with nothing of the user's in between. A pipeline watch
 * after a manual merge, or with no CI step, stands on its own.
 */
export function stepIsChild(steps: readonly PRStep[], index: number): boolean {
  const id = steps[index];
  const above = steps[index - 1];
  if (id === 'merge') return above === 'ci';
  if (id === 'pipeline') return above === 'ci' || (above === 'merge' && stepIsChild(steps, index - 1));
  return false;
}

export function workflowStepStates(progress: PRWorkflowProgress): { id: PRStep; label: string; state: PRStepState; child: boolean }[] {
  const steps = workflowSteps(progress.choices, progress.existing);
  let current: PRStepState = progress.status;
  if (progress.awaitingStart) current = 'needs your input';
  else if (steps[progress.index] === 'review' && current !== 'working') current = 'incomplete';
  return steps.map((id, index) => ({
    id,
    label: PR_STEPS[id],
    child: stepIsChild(steps, index),
    state: index < progress.index ? 'done' : index === progress.index ? current : 'queued',
  }));
}

/**
 * A pin or a choice for the current tab takes precedence. Then show the front session if it has
 * a workflow or leads child workflows. Otherwise keep the last selection, or use the first listed workflow.
 */
export function workflowShown(flows: readonly string[], at: { pinned: string | null; chosen: { id: string; front: string | null } | null; front: string | null; last: string | null }, leads: readonly string[] = [], fallback = flows[0]): string | null {
  const chosen = at.chosen?.front === at.front ? at.chosen.id : null;
  const candidates = [at.pinned && flows.includes(at.pinned) ? at.pinned : null, chosen, at.front, at.last, fallback];
  return candidates.find((id): id is string => !!id && (flows.includes(id) || leads.includes(id))) ?? null;
}

/** Every step is done: the workflow has nothing left to do. */
export const workflowFinished = (progress: PRWorkflowProgress): boolean =>
  !progress.awaitingStart && progress.status === 'working' && progress.index >= workflowSteps(progress.choices, progress.existing).length;

/**
 * Whether a session's workflow card is drawn above its message box. Once the request is merged it is not (Matt,
 * 2026-12-07), minimized or whole: what is left of the workflow is read in the column. Nor once the user closed it;
 * but a card asking how the workflow should run is always drawn, since nothing starts without that answer.
 */
export const workflowCardShown = (progress: PRWorkflowProgress, closed: boolean): boolean =>
  progress.mergedAt === undefined && (!closed || progress.awaitingStart === true);

/**
 * What a closed card is remembered by: its session and its workflow instance. So a card closed before its request
 * opens stays closed when the request is published, and closing one workflow's card never hides the card of the
 * next workflow the same session starts. One stored before instances had ids falls back to its request's number.
 */
export const workflowCardKey = (sessionId: string, progress: Pick<PRWorkflowProgress, 'id' | 'number'>): string =>
  JSON.stringify(['pr-workflow', sessionId, 'closed', progress.id ?? progress.number ?? null]);

/** How many finished workflows the column's selector lists. */
export const FINISHED_WORKFLOWS_LISTED = 10;

/**
 * The workflows the column's selector lists, in order (Matt, 2026-12-07): those with something left to do first, as
 * they came; then the finished ones, the most recently finished first, and only the last `FINISHED_WORKFLOWS_LISTED`
 * of them. `at` is when a workflow last moved (its merge, else its session's last activity).
 */
export function workflowsListed(flows: readonly { id: string; progress: PRWorkflowProgress; at: number }[], finishedLimit = FINISHED_WORKFLOWS_LISTED): string[] {
  const finished = flows.filter(flow => workflowFinished(flow.progress)).sort((a, b) => (b.progress.mergedAt ?? b.at) - (a.progress.mergedAt ?? a.at));
  return [...flows.filter(flow => !workflowFinished(flow.progress)), ...finished.slice(0, finishedLimit)].map(flow => flow.id);
}


/** Workflows under a lead, including workstream members and delegated descendants at every depth. */
export function childWorkflows<S extends Pick<SessionView, 'id' | 'prWorkflow' | 'updatedAt' | 'lastActivityAt'>>(
  leadId: string, sessions: readonly S[], links: readonly Link[], workstreams: readonly Pick<Workstream, 'sessionIds'>[],
): (S & { prWorkflow: PRWorkflowProgress })[] {
  const workstream = workstreams.find(work => leadOf(work) === leadId);
  if (!workstream && childLinkOf(leadId, links)) return [];
  const under = new Set([...subtreeIds(leadId, links), ...(workstream?.sessionIds ?? [])]);
  under.delete(leadId);
  const children = sessions.filter((session): session is S & { prWorkflow: PRWorkflowProgress } => under.has(session.id) && !!session.prWorkflow);
  const byId = new Map(children.map(session => [session.id, session]));
  return workflowsListed(children.map(session => ({ id: session.id, progress: session.prWorkflow, at: activityAt(session) })), Infinity)
    .flatMap(id => byId.get(id) ?? []);
}

/** Whether a workflow still has something to do: a step left, or the user's choice of how to run it. */
export const workflowActive = (flow: Pick<PRWorkflowProgress, 'choices' | 'existing' | 'index' | 'awaitingStart'> & { terminal?: true }): boolean =>
  !flow.terminal && (!!flow.awaitingStart || flow.index < workflowSteps(flow.choices, flow.existing).length);

/**
 * A session's workflows, oldest first. Several run at once when a session has several requests (Matt, 2026-12-10,
 * design/workflow-dock/). A session's view from before that, or from a computer that sends only one, has `prWorkflow`.
 */
export function sessionWorkflows(session: Pick<SessionView, 'prWorkflow' | 'prWorkflows'>): readonly PRWorkflowProgress[] {
  return session.prWorkflows ?? (session.prWorkflow ? [session.prWorkflow] : []);
}

/** One workflow among every session's, by its session and its instance (its request's number for one stored before ids). */
export const workflowRef = (sessionId: string, flow: Pick<PRWorkflowProgress, 'id' | 'number'>): string =>
  JSON.stringify([sessionId, flow.id ?? flow.number ?? null]);

/**
 * What the user has seen of a workflow: where it stands. A workflow is unviewed while what it shows differs from what
 * was there when the user last had it in front of them in the card (a new one has never been seen).
 */
export const workflowSignature = (flow: PRWorkflowProgress): string =>
  JSON.stringify([flow.index, flow.status, !!flow.awaitingStart, flow.line, flow.mergedAt, flow.number, flow.title, flow.choices]);

/** One workflow as the dock above the message box lists it: by its session, which the list groups by. */
export interface DockWorkflow {
  ref: string;
  sessionId: string;
  sessionTitle: string;
  progress: PRWorkflowProgress;
}

/** The dock's list, grouped by the session each workflow belongs to, in the order the sessions first appear. */
export function dockGroups(entries: readonly DockWorkflow[]): { sessionId: string; title: string; workflows: DockWorkflow[] }[] {
  const groups = new Map<string, { sessionId: string; title: string; workflows: DockWorkflow[] }>();
  for (const entry of entries) {
    const group = groups.get(entry.sessionId) ?? { sessionId: entry.sessionId, title: entry.sessionTitle, workflows: [] };
    groups.set(entry.sessionId, { ...group, workflows: [...group.workflows, entry] });
  }
  return [...groups.values()];
}

export const workflowViewRevision = (flow: PRWorkflowProgress): number => flow.viewRevision ?? 1;

/** Whether the account has looked at the workflow as it stands now. */
export const dockUnviewed = (entry: DockWorkflow, viewed: Readonly<Record<string, number>>): boolean =>
  (viewed[workflowSeenKey(entry.ref)] ?? 0) < workflowViewRevision(entry.progress);

/** The workflow in front: the one chosen while it is still listed, else the first. */
export const dockSelected = (entries: readonly DockWorkflow[], chosen: string | null): DockWorkflow | undefined =>
  entries.find(entry => entry.ref === chosen) ?? entries[0];
