// The pull request workflow a followup's run may start: its choices are the ones the user granted the run
// (agent-contract core/followup-plan.ts `RunPolicy`), whole and nothing more. Pure.
import type { RunPolicy } from '@kestrel/agent-contract/core';
import type { PRWorkflowChoices, WorkflowPlan } from '@kestrel/agent-contract/reviews';

export const GRANT_TAKEN_BACK = 'This run may not do that for you any more. You can turn it on yourself.';
/** What its workflow waits with before a pull request nobody allows any more; allowed again, it goes on. */
export const OPENING_TAKEN_BACK = 'This run may not open a pull request by itself any more. Allow it again on the plan, or cancel this workflow.';

/**
 * `usual`: what the user's saved choices make of the workflow. They fill in a card that waits, and never start one. A
 * review the grant asks for that nobody can do now is not skipped: the card waits instead.
 */
export function grantedWorkflow(usual: WorkflowPlan, policy: RunPolicy, canReview: boolean): { choices: PRWorkflowChoices; asked: WorkflowPlan['asked'] | undefined; startsAlone: boolean; route?: PRWorkflowChoices['order'] } {
  const order: PRWorkflowChoices['order'] = policy.review ? 'review' : 'skip';
  const merge = policy.autopilot && policy.merge;
  if (policy.open && (canReview || !policy.review)) {
    return { choices: { order, unattended: true, ci: policy.autopilot, merge, pipeline: false, complete: false }, asked: undefined, startsAlone: true };
  }
  // A card that would ask nothing asks everything: it is there to be answered.
  return { choices: { ...usual.choices, order: canReview ? order : 'skip' }, asked: usual.startsAlone ? undefined : usual.asked, startsAlone: false, ...(policy.review && !canReview ? { route: 'review' as const } : {}) };
}
