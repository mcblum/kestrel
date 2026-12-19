// The built-in pull request workflow gives exactly the step lists, labels and indents the workflow had before it was
// a workflow: the old functions are copied here, as they were, as the reference.
import { describe, expect, it } from 'vitest';
import { PR_WORKFLOW, PR_STEPS, prStart } from '@kestrel/agent-contract/shared/pr-workflow-definition';
import { workflowText, parseWorkflow, STORED } from '@kestrel/agent-contract/shared/workflow';
import { routeProblem } from '@kestrel/agent-contract/shared/workflow-run';
import { stepIsChild, workflowSteps, type PRWorkflowChoices } from '@kestrel/agent-contract/shared/pr-workflow';

type Step = 'draft' | 'review' | 'ready' | 'open' | 'ci' | 'merge' | 'manualMerge' | 'pipeline' | 'complete';

/** `workflowSteps` as it was before the port. */
function oldSteps(choices: PRWorkflowChoices, existing?: 'open' | 'draft'): Step[] {
  const steps: Step[] = choices.order === 'draft' ? ['draft', 'review', 'ready'] : choices.order === 'review' ? ['review', 'open'] : ['open'];
  if (existing) {
    steps.splice(0, steps.length, existing === 'draft' ? 'draft' : 'open');
    if (choices.order !== 'skip') steps.push('review');
    if (existing === 'draft') steps.push('ready');
  }
  if (choices.ci) steps.push('ci');
  if (choices.merge) steps.push('merge');
  else if (choices.pipeline) steps.push('manualMerge');
  if (choices.pipeline) steps.push('pipeline');
  if (choices.complete) steps.push('complete');
  return steps;
}

/** `stepIsChild` as it was. */
function oldChild(steps: readonly Step[], index: number): boolean {
  const id = steps[index];
  const above = steps[index - 1];
  if (id === 'merge') return above === 'ci';
  if (id === 'pipeline') return above === 'ci' || (above === 'merge' && oldChild(steps, index - 1));
  return false;
}

const OLD_LABELS = {
  draft: 'Open a draft PR', review: 'Adversarial review', ready: 'Mark as ready', open: 'Open PR', ci: 'Watch CI with Autopilot',
  merge: 'Merge when checks pass', manualMerge: 'Wait for manual merge', pipeline: 'Monitor main pipeline', complete: 'Mark session complete',
};

/** Every choice the card can make (merge needs CI), with and without a request opened elsewhere. */
function everyChoice(): { choices: PRWorkflowChoices; existing?: 'open' | 'draft' }[] {
  const all: { choices: PRWorkflowChoices; existing?: 'open' | 'draft' }[] = [];
  const bools = [false, true];
  for (const order of ['draft', 'review', 'skip'] as const)
    for (const ci of bools) for (const merge of bools) for (const pipeline of bools) for (const complete of bools) for (const askBeforeFixing of bools) {
      if (merge && !ci) continue;
      for (const existing of [undefined, 'open', 'draft'] as const) all.push({ choices: { order, ci, merge, pipeline, complete, ...(askBeforeFixing ? { askBeforeFixing } : {}) }, existing });
    }
  return all;
}

describe('the built-in pull request workflow', () => {
  it('gives exactly today\'s step lists, each a way through its definition', () => {
    const cases = everyChoice();
    expect(cases.length).toBe(3 * 12 * 2 * 3);
    for (const { choices, existing } of cases) {
      const { route, at } = prStart(choices, existing);
      expect(route).toEqual(oldSteps(choices, existing));
      expect(workflowSteps(choices, existing)).toEqual(route);
      expect(routeProblem(PR_WORKFLOW, route)).toBeNull();
      expect(at).toBe(existing ? 1 : 0);
      for (let i = 0; i < route.length; i++) expect(stepIsChild(route, i)).toBe(oldChild(route, i));
    }
  });

  it('labels each step as the card always has, from its stage\'s name', () => {
    expect(PR_STEPS).toEqual(OLD_LABELS);
  });

  it('is one definition in the workflow format, which reads back as itself', () => {
    const again = parseWorkflow(workflowText(PR_WORKFLOW), STORED);
    expect(again.ok && workflowText(again.workflow)).toBe(workflowText(PR_WORKFLOW));
    expect(Object.values(PR_WORKFLOW.stages).every((stage) => 'action' in stage.does)).toBe(true);
  });
});
