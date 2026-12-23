// The pull request workflow as a workflow (Factories design, section 6: "The pull request workflow is the first
// workflow"). One definition, in the workflow format, shipped in code: it is listed with the account's workflows, marked
// built in, and is not changed in this release. Its stages are the workflow's steps, each an action Kestrel carries out
// (pull-requests/pr-actions.ts); the user's choices (draft first, review first or skip; CI, merge, the pipeline,
// completion) pick its path as a route through its ways, by one pure function, `prStart`. The step lists the card shows
// (`workflowSteps`) and their labels (`PR_STEPS`) come from here. Pure and browser-safe.
import { parseWorkflow, type Workflow } from '../workflows/workflow.ts';
import type { PRWorkflowChoices } from './pr-workflow.ts';

/** The built-in workflow's id, which no workflow of the account's book can have (theirs are UUIDs). */
export const PR_WORKFLOW_ID = 'pull-request';
export const PR_WORKFLOW_VERSION = 1;
/** Why the built-in workflow is not changed, in the words its page and the tools give. */
export const BUILT_IN_REFUSAL = 'The pull request workflow is built into Kestrel and is not changed in this release. Its choices are made on its card above a session\'s message box, and in Settings → Workflow.';
/** Why one of its workflows is not stopped, retried or paused from the workflow's page or a tool. */
export const PR_CONTROL_REFUSAL = 'A pull request workflow is controlled from its card above its session\'s message box.';
/** A workflow, or a workflow's workflow, built into Kestrel. */
export const isBuiltInWorkflow = (id: string): boolean => id === PR_WORKFLOW_ID;

/** The workflow's steps, by their stage ids, in the order a full route takes them. */
export const PR_STEP_IDS = ['draft', 'review', 'ready', 'open', 'ci', 'merge', 'manualMerge', 'pipeline', 'complete'] as const;
export type PRStep = (typeof PR_STEP_IDS)[number];

const MINUTES = 24 * 60;
const stage = (name: string, action: string, to: [string, string][], partOf?: string) => ({
  name,
  does: { action },
  ...(partOf ? { partOf } : {}),
  retries: 0,
  timeoutMinutes: MINUTES,
  to: to.map(([id, when]) => ({ stage: id, when })),
});

/** The definition as written: every way a choice of the user's can take, each a way out of the step before. */
const DEFINITION = {
  name: 'Pull request workflow',
  project: 'all',
  on: [],
  inputs: [{ kind: 'session' }],
  start: 'draft',
  stages: {
    draft: stage('Open a draft PR', 'open-draft', [['review', 'Review it before it is ready.'], ['ready', 'A draft opened elsewhere, not reviewed.']]),
    review: stage('Adversarial review', 'review', [['ready', 'The draft is reviewed.'], ['open', 'Reviewed before it opens.'], ['ci', 'Watch its checks.'], ['manualMerge', 'Wait for a person to merge it.'], ['complete', 'Mark the session complete.'], ['end', 'Nothing more.']]),
    ready: stage('Mark as ready', 'mark-ready', [['ci', 'Watch its checks.'], ['manualMerge', 'Wait for a person to merge it.'], ['complete', 'Mark the session complete.'], ['end', 'Nothing more.']]),
    open: stage('Open PR', 'open-request', [['review', 'Review the request opened elsewhere.'], ['ci', 'Watch its checks.'], ['manualMerge', 'Wait for a person to merge it.'], ['complete', 'Mark the session complete.'], ['end', 'Nothing more.']]),
    ci: stage('Watch CI with Autopilot', 'watch-ci', [['merge', 'Merge it when its checks pass.'], ['manualMerge', 'Wait for a person to merge it.'], ['complete', 'Mark the session complete.'], ['end', 'Nothing more.']]),
    // Merging and watching the pipeline are Autopilot's own continuation of watching CI, drawn as part of it.
    merge: stage('Merge when checks pass', 'merge-when-green', [['pipeline', 'Watch the target branch\'s pipeline.'], ['complete', 'Mark the session complete.'], ['end', 'Nothing more.']], 'ci'),
    manualMerge: stage('Wait for manual merge', 'wait-for-merge', [['pipeline', 'Watch the target branch\'s pipeline.']]),
    pipeline: stage('Monitor main pipeline', 'watch-base-pipeline', [['complete', 'Mark the session complete.'], ['end', 'Nothing more.']], 'ci'),
    complete: stage('Mark session complete', 'mark-complete', [['end', 'Nothing more.']]),
  },
  limits: { stages: 20, minutes: 7 * 24 * 60 },
};

function built(): Workflow {
  const parsed = parseWorkflow(DEFINITION, { roles: [], agents: [] });
  if (!parsed.ok) throw new Error(`The pull request workflow does not parse: ${parsed.problem}`);
  return parsed.workflow;
}

/** The built-in pull request workflow, read once. */
export const PR_WORKFLOW: Workflow = built();

/** Each step's label, as the card draws it: its stage's name. */
export const PR_STEPS = Object.fromEntries(PR_STEP_IDS.map((id) => [id, PR_WORKFLOW.stages[id]!.name])) as Record<PRStep, string>;

/**
 * How a pull request workflow starts, from the user's choices and, for a request opened elsewhere, its state: the route
 * through the definition, and where on it the work begins (a request opened elsewhere has its first step done).
 */
export function prStart(choices: PRWorkflowChoices, existing?: 'open' | 'draft'): { route: PRStep[]; at: number } {
  const route: PRStep[] = existing
    ? [existing === 'draft' ? 'draft' : 'open', ...(choices.order !== 'skip' ? (['review'] as const) : []), ...(existing === 'draft' ? (['ready'] as const) : [])]
    : choices.order === 'draft' ? ['draft', 'review', 'ready'] : choices.order === 'review' ? ['review', 'open'] : ['open'];
  // A draft is marked ready whether or not it is reviewed first: Autopilot watches only an open request.
  if (choices.ci) route.push('ci');
  if (choices.merge) route.push('merge');
  else if (choices.pipeline) route.push('manualMerge');
  if (choices.pipeline) route.push('pipeline');
  if (choices.complete) route.push('complete');
  return { route, at: existing ? 1 : 0 };
}
