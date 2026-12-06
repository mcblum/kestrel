import { expect, it, vi } from 'vitest';
import { Workspace } from '../workspace.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { workflowShown, workflowStepStates, type PRWorkflowChoices } from '../shared/pr-workflow.ts';
import type { Review } from '../shared/worktree-guests.ts';
import type { PullRequest } from '../shared/details.ts';
import { PRWorkflow } from './workflow.ts';
import { CompletionPrefsStore } from '../completion-prefs/prefs.ts';
import { completionPrefsRoute } from '../completion-prefs/api.ts';

const choices: PRWorkflowChoices = { order: 'draft', ci: false, merge: false, pipeline: false, complete: false };

it('assigns one current step and preserves finished and queued steps', () => {
  const states = (index: number, status: 'working' | 'needs your input' | 'failed') =>
    workflowStepStates({ choices, index, status, line: '' }).map(step => step.state);
  expect(states(1, 'needs your input')).toEqual(['done', 'needs your input', 'queued']);
  expect(states(1, 'failed')).toEqual(['done', 'failed', 'queued']);
  expect(states(3, 'working')).toEqual(['done', 'done', 'done']);
  expect(workflowStepStates({ choices: { ...choices, order: 'review', ci: true, merge: true, pipeline: true, complete: true }, index: 0, status: 'working', line: '' }).map(step => step.id))
    .toEqual(['review', 'open', 'ci', 'merge', 'pipeline', 'complete']);
});

async function setup(order: PRWorkflowChoices['order']) {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'done', note: '', worktreePath: null, branch: 'change', startedIn: null, landedIn: null, groupId: null });
  let review: Review = { reviewer: 'Reviewer', reviewerId: 'guest', round: 1, rounds: 3, status: 'reviewing' };
  let held = true;
  let pr: PullRequest | undefined;
  const publish = vi.fn(async (_session, form) => {
    pr = { number: 17, title: 'Change', url: 'https://example.com/pull/17', state: form.draft ? 'draft' : 'open', checks: 'none', review: 'none' };
    return { number: 17, host: 'github' as const };
  });
  const ready = vi.fn(async () => {});
  const startReview = vi.fn(async () => review);
  const complete = vi.fn(async () => ({ changed: ['author'], unpinned: [], askFollowup: false }));
  const flow = new PRWorkflow({
    workspace, publish, ready, review: startReview, reviewState: async () => ({ review, held }),
    pullRequest: () => pr, autopilot: async () => {}, complete,
  });
  const settle = () => workspace.background.quiesce();
  await workspace.setPRWorkflow('author', {
    choices: { ...choices, order, complete: true }, index: 0, status: 'working', line: '',
    branch: 'change', form: { title: 'Change', base: 'main', body: '', draft: false },
  });
  const reviewDone = (stillHeld: boolean) => {
    review = { ...review, status: 'done' };
    held = stillHeld;
    flow.nudge();
  };
  const steps = async () => workflowStepStates((await workspace.state()).sessions[0]!.prWorkflow!).map(step => step.state);
  return { flow, settle, publish, ready, startReview, reviewDone, complete, steps };
}

it('opens a draft, waits for the review decision, then marks ready and completes', async () => {
  const test = await setup('draft');
  try {
    await test.settle();
    expect(test.publish.mock.calls[0]![1].draft).toBe(true);
    expect(test.startReview).toHaveBeenCalledTimes(1);
    expect(test.ready).not.toHaveBeenCalled();
    test.reviewDone(true);
    await test.settle();
    expect(await test.steps()).toEqual(['done', 'needs your input', 'queued', 'queued']);
    test.reviewDone(false);
    await test.settle();
    expect(test.ready).toHaveBeenCalledTimes(1);
    expect(test.complete).toHaveBeenCalledTimes(1);
    expect(await test.steps()).toEqual(['done', 'done', 'done', 'done']);
  } finally {
    await test.flow.stop();
  }
});

it('waits for review before creating an open request', async () => {
  const test = await setup('review');
  try {
    await test.settle();
    expect(test.startReview).toHaveBeenCalledTimes(1);
    expect(test.publish).not.toHaveBeenCalled();
    test.reviewDone(false);
    await test.settle();
    expect(test.publish.mock.calls[0]![1].draft).toBe(false);
    expect(test.ready).not.toHaveBeenCalled();
    expect(await test.steps()).toEqual(['done', 'done', 'done']);
  } finally {
    await test.flow.stop();
  }
});

it('can watch the pipeline after a manual merge without turning on CI Autopilot', async () => {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'opencode', title: 'Change', state: 'done', note: '', worktreePath: null, branch: 'change', startedIn: null, landedIn: null, groupId: null });
  const pr: PullRequest = { number: 17, title: 'Change', url: 'https://example.com/pull/17', state: 'open', checks: 'passing', review: 'none' };
  const autopilot = vi.fn(async (id: string, merge: boolean, watch: boolean, number: number) => {
    await workspace.setAutopilot(id, { runId: 'watch', number, merge, watch, rounds: 0, maxRounds: 3, watchMinutes: 5, roundMinutes: 5, handled: [] });
  });
  const flow = new PRWorkflow({
    workspace, publish: async () => { throw new Error('Already open'); }, ready: async () => {},
    review: async () => { throw new Error('Review was skipped'); }, reviewState: async () => ({ review: null, held: false }),
    pullRequest: () => pr, autopilot, complete: async () => ({ changed: [], unpinned: [], askFollowup: false }),
  });
  try {
    await workspace.setPRWorkflow('author', {
      choices: { ...choices, order: 'skip', pipeline: true }, existing: 'open', number: 17, host: 'github',
      index: 1, status: 'working', line: '',
    });
    await workspace.background.quiesce();
    expect(autopilot).not.toHaveBeenCalled();
    expect((await workspace.prWorkflowRecords()).author).toMatchObject({ index: 1, status: 'needs your input' });
    pr.state = 'merged';
    flow.nudge();
    await workspace.background.quiesce();
    expect(autopilot).toHaveBeenCalledExactlyOnceWith('author', false, true, 17);
    const record = (await workspace.autopilot('author'))!;
    await workspace.setAutopilot('author', { ...record, pipelineResult: 'passed', stopped: { at: 1, why: 'Pipeline passed', notify: false } });
    await workspace.background.quiesce();
    expect((await workspace.prWorkflowRecords()).author).toMatchObject({ index: 3, line: 'Workflow complete' });
  } finally {
    await flow.stop();
  }
});

it('saves and clears workflow defaults without replacing completion preferences', async () => {
  const store = new CompletionPrefsStore({ settings: memoryPersistence() });
  await store.change({ unpinOnComplete: false, followupItem: 'always' });
  const parts = ['api', 'completion-prefs'];
  const defaults = { ...choices, pipeline: true };
  const patch = (prWorkflow: unknown) => completionPrefsRoute(parts, 'PATCH', async () => ({ prWorkflow }), store);
  expect(await patch(defaults)).toEqual({
    status: 200, body: { unpinOnComplete: false, followupItem: 'always', prWorkflow: defaults },
  });
  expect((await patch({ ...defaults, merge: true }))?.status).toBe(400);
  expect((await patch(null))?.body).toMatchObject({ unpinOnComplete: false, followupItem: 'always', prWorkflow: null });
});

it('marks an existing draft ready even when its review is skipped, so CI is watched on an open request', () => {
  const plan = { ...choices, order: 'skip' as const, ci: true };
  expect(workflowStepStates({ choices: plan, existing: 'draft', index: 1, status: 'working', line: '' }).map(step => step.id))
    .toEqual(['draft', 'ready', 'ci']);
  expect(workflowStepStates({ choices: { ...plan, order: 'draft' }, existing: 'draft', index: 1, status: 'working', line: '' }).map(step => step.id))
    .toEqual(['draft', 'review', 'ready', 'ci']);
});

it('takes a pipeline result only from its own Autopilot run on its own request', async () => {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'claude', title: 'Change', state: 'done', note: '', worktreePath: null, branch: 'change', startedIn: null, landedIn: null, groupId: null });
  const pr: PullRequest = { number: 17, title: 'Change', url: 'https://example.com/pull/17', state: 'merged', checks: 'passing', review: 'none' };
  const complete = vi.fn(async () => ({ changed: ['author'], unpinned: [], askFollowup: false }));
  const flow = new PRWorkflow({
    workspace, publish: async () => { throw new Error('Already open'); }, ready: async () => {},
    review: async () => { throw new Error('Review was skipped'); }, reviewState: async () => ({ review: null, held: false }),
    pullRequest: () => pr, autopilot: async () => {}, complete,
  });
  const run = { number: 17, merge: false, watch: true, rounds: 0, maxRounds: 3, watchMinutes: 5, roundMinutes: 5, handled: [] };
  try {
    await workspace.setAutopilot('author', { ...run, runId: 'mine' });
    await workspace.setPRWorkflow('author', {
      choices: { ...choices, order: 'skip', pipeline: true, complete: true }, existing: 'open', number: 17, host: 'github',
      index: 2, status: 'working', line: '', autopilotRun: 'mine',
    });
    await workspace.background.quiesce();
    // Autopilot is switched to another request, whose pipeline passes: this workflow does not move on.
    await workspace.setAutopilot('author', { ...run, runId: 'other', number: 21, pipelineResult: 'passed', stopped: { at: 1, why: 'Pipeline passed', notify: false } });
    await workspace.background.quiesce();
    expect((await workspace.prWorkflowRecords()).author).toMatchObject({ index: 2, status: 'needs your input' });
    expect(complete).not.toHaveBeenCalled();
    // Started again on this request, the new run's watch is adopted and its result counts.
    await workspace.setAutopilot('author', { ...run, runId: 'again' });
    await workspace.background.quiesce();
    expect((await workspace.prWorkflowRecords()).author).toMatchObject({ index: 2, autopilotRun: 'again', status: 'working' });
    await workspace.setAutopilot('author', { ...run, runId: 'again', pipelineResult: 'passed', stopped: { at: 2, why: 'Pipeline passed', notify: false } });
    await workspace.background.quiesce();
    expect(complete).toHaveBeenCalledTimes(1);
  } finally {
    await flow.stop();
  }
});

it('follows its run through a repair: failed pipeline, a request that fixes it, then a passing pipeline', async () => {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'claude', title: 'Change', state: 'done', note: '', worktreePath: null, branch: 'change', startedIn: null, landedIn: null, groupId: null });
  const pr: PullRequest = { number: 17, title: 'Change', url: 'https://example.com/pull/17', state: 'merged', checks: 'passing', review: 'none' };
  const complete = vi.fn(async () => ({ changed: ['author'], unpinned: [], askFollowup: false }));
  const flow = new PRWorkflow({
    workspace, publish: async () => { throw new Error('Already open'); }, ready: async () => {},
    review: async () => { throw new Error('Review was skipped'); }, reviewState: async () => ({ review: null, held: false }),
    pullRequest: () => pr, autopilot: async () => {}, complete,
  });
  const run = { number: 17, merge: false, watch: true, rounds: 0, maxRounds: 3, watchMinutes: 5, roundMinutes: 5, handled: [] };
  const record = () => workspace.prWorkflowRecords().then(records => records.author);
  try {
    await workspace.setAutopilot('author', { ...run, runId: 'mine' });
    await workspace.setPRWorkflow('author', {
      choices: { ...choices, order: 'skip', pipeline: true, complete: true }, existing: 'open', number: 17, host: 'github',
      index: 2, status: 'working', line: '', autopilotRun: 'mine',
    });
    await workspace.background.quiesce();
    // The pipeline on main failed: a round waits for the request that fixes it (shared/autopilot.ts, pipelineFailedStep).
    await workspace.setAutopilot('author', { ...run, runId: 'mine', number: 0, waiting: true, rounds: 1, repairOf: 'mine', fixing: { request: '#17', base: 'main' }, round: { startedAt: 1, head: '', failed: ['lint'] } });
    await workspace.background.quiesce();
    expect(await record()).toMatchObject({ index: 2, status: 'working' });
    // The fix's request is looked after by a new run that names the first.
    await workspace.setAutopilot('author', { ...run, runId: 'repair', number: 18, rounds: 1, repairOf: 'mine' });
    await workspace.background.quiesce();
    expect(await record()).toMatchObject({ index: 2, status: 'working' });
    expect(complete).not.toHaveBeenCalled();
    await workspace.setAutopilot('author', { ...run, runId: 'repair', number: 18, rounds: 1, repairOf: 'mine', pipelineResult: 'passed', stopped: { at: 2, why: 'Pipeline passed', notify: false } });
    await workspace.background.quiesce();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(await record()).toMatchObject({ line: 'Workflow complete' });
  } finally {
    await flow.stop();
  }
});

it('keeps the side column on the workflow it showed when the session in front has none', () => {
  const flows = ['a', 'b', 'c'];
  const at = { pinned: null, chosen: null, front: null, last: null };
  expect(workflowShown(flows, { ...at, front: 'b' })).toBe('b');
  // A new session, or one with no pull request: nothing changes.
  expect(workflowShown(flows, { ...at, front: 'none', last: 'b' })).toBe('b');
  expect(workflowShown(flows, { ...at, front: null, last: 'c' })).toBe('c');
  // A choice made over another session does not follow to the next one, but stays when that one has no workflow.
  expect(workflowShown(flows, { ...at, chosen: { id: 'c', front: 'a' }, front: 'a', last: 'a' })).toBe('c');
  expect(workflowShown(flows, { ...at, chosen: { id: 'c', front: 'a' }, front: 'b', last: 'c' })).toBe('b');
  expect(workflowShown(flows, { ...at, chosen: { id: 'c', front: 'a' }, front: 'none', last: 'c' })).toBe('c');
  expect(workflowShown(flows, { ...at, pinned: 'a', front: 'b', last: 'b' })).toBe('a');
  // The one shown before is gone, or nothing was shown yet: the first there is.
  expect(workflowShown(flows, { ...at, front: 'none', last: 'gone' })).toBe('a');
  expect(workflowShown([], { ...at, front: 'none', last: 'gone' })).toBeNull();
});
