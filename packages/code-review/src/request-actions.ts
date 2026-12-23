// The request actions as stages any workflow may use (Matt, 2026-12-12: "drafted workflows should be able to use the
// same pull request stages the built-in one has"; Factories design, section 15, "Request actions in any workflow"). The
// closed set is WORKFLOW_ACTIONS (shared/workflow.ts); this module says which of them Kestrel carries out in a run of the
// account's workflows and as which step of the pull request workflow: each is carried out by the very code that step runs
// in the built-in one (pull-requests/pr-actions.ts `advanceStep`), never a second implementation. Pure and browser-safe.
import { PR_STEPS, type PRStep } from '@kestrel/agent-contract/reviews';
import type { PRWorkflowChoices } from '@kestrel/agent-contract/reviews';
import { END, stageKind, type Workflow, type WorkflowAction } from '@kestrel/agent-contract/workflows';
import { isStepAction, STEP_LABEL } from '@kestrel/agent-contract/workflows';

/** Each request action, as the step of the pull request workflow that carries it out. */
export const REQUEST_ACTION_STEPS: Readonly<Partial<Record<WorkflowAction, PRStep>>> = {
  'open-draft': 'draft',
  'open-request': 'open',
  'mark-ready': 'ready',
  review: 'review',
  'watch-ci': 'ci',
  'merge-when-green': 'merge',
  'wait-for-merge': 'manualMerge',
  'watch-base-pipeline': 'pipeline',
  'mark-complete': 'complete',
};

/** The step an action is carried out as, or null for one that is no pull request step (the pre-made steps, shared/workflow-steps.ts). */
export const requestStepOf = (action: string): PRStep | null => (REQUEST_ACTION_STEPS as Record<string, PRStep>)[action] ?? null;

/** An action stage in words, for its row and its page: the pull request step it is ("Open PR"), else its name. */
export const actionLabel = (action: string): string => {
  const step = requestStepOf(action);
  if (step) return PR_STEPS[step];
  return isStepAction(action) ? STEP_LABEL[action] : action;
};

/** Steps that act on a request already open: with none, the run's branch's open request is taken, or the run stops. */
export const NEEDS_REQUEST: ReadonlySet<PRStep> = new Set(['ready', 'ci', 'merge', 'manualMerge', 'pipeline']);

/** Why an action stage cannot be carried out in a run of the account's workflows. */
export const unsupportedAction = (stage: string, action: string): string =>
  `The stage "${stage}" uses the action "${action}", which Kestrel does not carry out in a workflow yet. Skip the stage or change the workflow.`;

/** Why a step that acts on a request found none. */
export const noRequestRefusal = (stage: string): string =>
  `No pull request is open for this run's branch, so "${stage}" has nothing to act on. Put an "open-draft" or "open-request" stage before it.`;

/** Why Kestrel will not open a request from a base branch. */
export const baseBranchRefusal = (branch: string): string =>
  `The run's branch is "${branch}", the base branch. Kestrel never pushes to a base branch: the run works on its lead session's own branch.`;

/** Whether the stage `id` carries out `action`. */
const stageIsAction = (def: Pick<Workflow, 'stages'>, id: string, action: WorkflowAction): boolean => {
  const stage = def.stages[id];
  return !!stage && stageKind(stage.does) === 'action' && (stage.does as { action: string }).action === action;
};

/** The actions of every stage that can come after `from` (itself included), on any way. */
function actionsAhead(def: Pick<Workflow, 'stages'>, from: string): Set<string> {
  const seen = new Set<string>([from]);
  const queue = [from];
  const actions = new Set<string>();
  while (queue.length > 0) {
    const stage = def.stages[queue.shift()!];
    if (!stage) continue;
    if (stageKind(stage.does) === 'action') actions.add((stage.does as { action: string }).action);
    for (const t of stage.to) if (t.stage !== END && !seen.has(t.stage)) (seen.add(t.stage), queue.push(t.stage));
  }
  return actions;
}

/**
 * The pull request workflow's choices a run of another workflow stands for at `from`: Autopilot merges only at a
 * merge-when-green stage (it watches without merging until the run gets there), and watches the base branch's pipeline only where a watch-base-pipeline stage
 * can. Review rounds never ask before fixing here, and an approving review's findings that do not block never hold the
 * run (`unattended`): only findings that must change, left after the last round, wait for the user. The workflow's own
 * gates ask.
 */
export function requestChoicesOf(def: Pick<Workflow, 'stages'>, from: string): PRWorkflowChoices {
  const ahead = actionsAhead(def, from);
  return {
    order: ahead.has('open-draft') ? 'draft' : ahead.has('review') ? 'review' : 'skip',
    ci: ahead.has('watch-ci') || ahead.has('merge-when-green'),
    // Autopilot merges only once the run is at its merge stage: a final review or a gate before it still holds the merge.
    merge: stageIsAction(def, from, 'merge-when-green'),
    pipeline: ahead.has('watch-base-pipeline'),
    complete: ahead.has('mark-complete'),
    unattended: true,
  };
}
