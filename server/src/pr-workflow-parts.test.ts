// The pull request workflow's parts (shared/pr-workflow-parts.ts): which are asked, which are saved, where the choices
// begin, and what a Start remembers.
import { describe, expect, it } from 'vitest';
import { ASK_EVERY_TIME, draftAfterChange, draftedWorkflow, NO_WORKFLOW_DRAFT, partsShown, readWorkflowRemember, savedFromStart, workflowPlan, type SavedPRWorkflow } from '@kestrel/agent-contract/shared/pr-workflow-parts';

const last = { order: 'draft', askBeforeFixing: true, ci: true, merge: false, pipeline: true, complete: false } as const;
const after = { ci: false, merge: false, pipeline: false, complete: true };
const prefsWith = (saved: Partial<SavedPRWorkflow>) => ({ lastPRWorkflow: last, prWorkflowSaved: { ...ASK_EVERY_TIME, ...saved } });
const can = { canReview: true, reviewOffered: true };

describe('workflowPlan', () => {
  it('never drops a saved review unasked when no reviewer can run, even for a request whose other settings are settled', () => {
    const merging = { ci: true, merge: true, pipeline: false, complete: false };
    const plan = workflowPlan(prefsWith({ order: 'review', askBeforeFixing: false, after: merging }), { canReview: false, reviewOffered: false, existing: 'open', settled: true });
    expect(plan.startsAlone).toBe(false);
    expect(plan.choices.order).toBe('skip');
    expect(plan.route).toBe('review');
    // With a reviewer, the same settled request still starts on its own, review first.
    expect(workflowPlan(prefsWith({ order: 'review', askBeforeFixing: false, after: merging }), { canReview: true, reviewOffered: false, existing: 'open', settled: true }))
      .toMatchObject({ startsAlone: true, asked: [], choices: { order: 'review' } });
  });

  it('keeps the meant route for a card offered without a reviewer, and the card has it back once one can run', () => {
    const plan = workflowPlan(prefsWith({ order: 'draft', after }), { canReview: false, reviewOffered: true });
    expect(plan).toMatchObject({ choices: { order: 'skip' }, route: 'draft', startsAlone: false });
    const none = NO_WORKFLOW_DRAFT;
    expect(draftedWorkflow(plan.choices, none, { canReview: false, route: plan.route }).order).toBe('skip');
    expect(draftedWorkflow(plan.choices, none, { canReview: true, route: plan.route }).order).toBe('draft');
    // A route the user picked on the card themselves stands.
    expect(draftedWorkflow(plan.choices, { order: 'review' }, { canReview: true, route: plan.route }).order).toBe('review');
    // Asked for the route, offered without a reviewer; one frees up and the user picks Skip review: Start sends skip.
    const asked = workflowPlan(prefsWith({}), { canReview: false, reviewOffered: true });
    expect(asked).toMatchObject({ choices: { order: 'skip' }, route: 'draft', asked: ['route', 'findings', 'after'] });
    const shown = draftedWorkflow(asked.choices, none, { canReview: true, route: asked.route });
    expect(shown.order).toBe('draft');
    const skipped = draftAfterChange(none, shown, { ...shown, order: 'skip' });
    expect(skipped.order).toBe('skip');
    expect(draftedWorkflow(asked.choices, skipped, { canReview: true, route: asked.route }).order).toBe('skip');
    // Review picked, the reviewer lost, an after-opening step changed, the reviewer back: Start still sends review.
    const reviewing = draftAfterChange(none, shown, { ...shown, order: 'review' });
    const outage = draftedWorkflow(asked.choices, reviewing, { canReview: false, route: asked.route });
    expect(outage.order).toBe('skip');
    const edited = draftAfterChange(reviewing, outage, { ...outage, merge: true });
    expect(draftedWorkflow(asked.choices, edited, { canReview: true, route: asked.route })).toMatchObject({ order: 'review', merge: true });
  });

  it('the form: Review first saved, the first edit made while no reviewer can run, then one can: Start sends Review first', () => {
    const prefs = prefsWith({ order: 'review' });
    // The form's plan is worked out again as the reviewer comes and goes; the user's edits are kept beside it.
    const without = workflowPlan(prefs, { canReview: false, reviewOffered: true });
    const shownWithout = draftedWorkflow(without.choices, NO_WORKFLOW_DRAFT, { canReview: false, route: without.route });
    expect(shownWithout.order).toBe('skip');
    const edits = draftAfterChange(NO_WORKFLOW_DRAFT, shownWithout, { ...shownWithout, merge: true });
    expect(edits.order).toBeUndefined();
    const withOne = workflowPlan(prefs, can);
    expect(withOne.asked).not.toContain('route');
    expect(draftedWorkflow(withOne.choices, edits, { canReview: true, route: withOne.route })).toMatchObject({ order: 'review', merge: true });
    // And the waiting card, whose stored choices do not change: the same edit, then the reviewer back.
    expect(draftedWorkflow(without.choices, edits, { canReview: true, route: without.route })).toMatchObject({ order: 'review', merge: true });
    // Nothing is kept when a reviewer could run all along.
    expect(workflowPlan(prefsWith({ order: 'draft', after }), can).route).toBeUndefined();
  });

  it('asks every part when none is saved, beginning from the choices last started with', () => {
    expect(workflowPlan(prefsWith({}), can)).toEqual({ choices: last, asked: ['route', 'findings', 'after'], startsAlone: false });
  });

  it('asks only the parts set to ask, and applies the saved ones without showing them', () => {
    const plan = workflowPlan(prefsWith({ order: 'review', after }), can);
    expect(plan).toEqual({ choices: { ...last, order: 'review', ...after }, asked: ['findings'], startsAlone: false });
    expect(workflowPlan(prefsWith({ askBeforeFixing: false }), can).asked).toEqual(['route', 'after']);
    expect(workflowPlan(prefsWith({ askBeforeFixing: false }), can).choices.askBeforeFixing).toBe(false);
  });

  it('starts with nothing asked when every part that applies is saved', () => {
    expect(workflowPlan(prefsWith({ order: 'review', askBeforeFixing: true, after }), can))
      .toEqual({ choices: { ...last, order: 'review', askBeforeFixing: true, ...after }, asked: [], startsAlone: true });
    // Skip review saved: Review findings does not apply, so it is not asked even when set to ask.
    expect(workflowPlan(prefsWith({ order: 'skip', after }), can)).toMatchObject({ asked: [], startsAlone: true, choices: { order: 'skip' } });
  });

  it('never asks the route or findings when no reviewer can run, and does not drop a saved review quietly', () => {
    const busy = workflowPlan(prefsWith({}), { canReview: false, reviewOffered: true });
    expect(busy).toMatchObject({ choices: { order: 'skip' }, startsAlone: false });
    expect(partsShown(busy.asked, busy.choices, false)).toEqual(['after']);
    // A reviewer free again by the time the card is answered: the route is offered.
    expect(partsShown(busy.asked, busy.choices, true)).toEqual(['route', 'after']);
    expect(workflowPlan(prefsWith({ order: 'skip', after }), { canReview: false, reviewOffered: true })).toMatchObject({ asked: [], startsAlone: true });
    expect(workflowPlan(prefsWith({ order: 'review', after }), { canReview: false, reviewOffered: true })).toMatchObject({ asked: ['findings'], startsAlone: false });
    expect(workflowPlan(prefsWith({ order: 'review', askBeforeFixing: true, after }), { canReview: false, reviewOffered: true }))
      .toMatchObject({ asked: [], startsAlone: false, choices: { order: 'skip' } });
  });

  it('begins an asked route at Skip review when no review is offered, and still asks findings for when one is chosen', () => {
    expect(workflowPlan(prefsWith({}), { canReview: true, reviewOffered: false })).toMatchObject({ asked: ['route', 'findings', 'after'], choices: { order: 'skip' } });
    // A saved route runs its review whether or not one is offered.
    expect(workflowPlan(prefsWith({ order: 'review' }), { canReview: true, reviewOffered: false }).choices.order).toBe('review');
  });

  it('follows an open request: a draft is reviewed then marked ready, an open one reviewed', () => {
    expect(workflowPlan(prefsWith({ order: 'review' }), { ...can, existing: 'draft' }).choices.order).toBe('draft');
    expect(workflowPlan(prefsWith({ order: 'draft' }), { ...can, existing: 'open' }).choices.order).toBe('review');
    expect(workflowPlan(prefsWith({ order: 'skip' }), { ...can, existing: 'open' }).choices.order).toBe('skip');
  });

  it('asks nothing when settings elsewhere already answer for the request', () => {
    expect(workflowPlan(prefsWith({}), { ...can, existing: 'open', settled: true })).toEqual({ choices: { ...last, order: 'review' }, asked: [], startsAlone: true });
  });

  it('shows Review findings only while a review is chosen', () => {
    expect(partsShown(['route', 'findings', 'after'], { order: 'skip' }, true)).toEqual(['route', 'after']);
    expect(partsShown(['route', 'findings', 'after'], { order: 'review' }, true)).toEqual(['route', 'findings', 'after']);
    expect(partsShown(['route', 'findings', 'after'], { order: 'review' }, false)).toEqual(['after']);
  });
});

describe('what a Start remembers', () => {
  it('saves each part its Next time says to remember, alone', () => {
    const choices = { ...last, order: 'review' as const };
    expect(savedFromStart(choices, {})).toEqual({});
    expect(savedFromStart(choices, { route: true })).toEqual({ order: 'review' });
    expect(savedFromStart(choices, { findings: true })).toEqual({ askBeforeFixing: true });
    expect(savedFromStart(choices, { after: true, route: false })).toEqual({ after: { ci: true, merge: false, pipeline: true, complete: false } });
    // Skip review answered nothing about findings.
    expect(savedFromStart({ ...choices, order: 'skip' }, { route: true, findings: true })).toEqual({ order: 'skip' });
  });

  it('reads a Next time form, and refuses one it cannot read', () => {
    expect(readWorkflowRemember(undefined)).toEqual({});
    expect(readWorkflowRemember({ route: true, after: false })).toEqual({ route: true, after: false });
    expect(readWorkflowRemember(true)).toBeNull();
    expect(readWorkflowRemember({ route: 'yes' })).toBeNull();
    expect(readWorkflowRemember({ everything: true })).toBeNull();
    expect(readWorkflowRemember([true])).toBeNull();
  });
});
