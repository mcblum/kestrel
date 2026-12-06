export const PR_ORDERS = ['draft', 'review', 'skip'] as const;
export type PROrder = typeof PR_ORDERS[number];
/**
 * A followup item the workflow checked off when its session completed, for Undo: the item by its key and the session it
 * was checked for, so Undo never unchecks an item since given to a new session (its old one archived).
 */
export interface CheckedFollowup { id: string; launchKey: string; launchedSessionId: string }

export interface PRWorkflowChoices {
  order: PROrder;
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
  return { order: v.order, ci: v.ci, merge: v.merge, pipeline: v.pipeline, complete: v.complete };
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
  choices: PRWorkflowChoices;
  index: number;
  awaitingStart?: boolean;
  existing?: 'open' | 'draft';
  canReview?: boolean;
  number?: number;
  /** The branch the request merges into, for the card's branch line. */
  base?: string;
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

export type PRStepState = PRWorkflowProgress['status'] | 'done' | 'queued';

export function workflowStepStates(progress: PRWorkflowProgress): { id: PRStep; label: string; state: PRStepState }[] {
  return workflowSteps(progress.choices, progress.existing).map((id, index) => ({
    id,
    label: PR_STEPS[id],
    state: index < progress.index ? 'done' : index === progress.index ? (progress.awaitingStart ? 'needs your input' : progress.status) : 'queued',
  }));
}

/**
 * Which session's workflow the side column shows. A pinned one stays; a choice holds while the same session is in
 * front; otherwise the session in front's own. When that session has none (a new session, one with no pull request,
 * a page), nothing changes: the one shown before stays (Matt, 2026-12-06), and only a column that has shown nothing
 * yet falls back to the first there is.
 */
export function workflowShown(flows: readonly string[], at: { pinned: string | null; chosen: { id: string; front: string | null } | null; front: string | null; last: string | null }): string | null {
  const candidates = [at.pinned, at.chosen && at.chosen.front === at.front ? at.chosen.id : at.front, at.last, flows[0]];
  return candidates.find((id): id is string => !!id && flows.includes(id)) ?? null;
}
