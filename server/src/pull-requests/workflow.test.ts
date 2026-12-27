import { expect, it, vi } from 'vitest';
import { Workspace } from '../workspace.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { DEFAULT_AUTOPILOT_PREFS, newRecord, PR_STEPS, workflowIssue, FINISHED_WORKFLOWS_LISTED, childWorkflows, workflowCardKey, workflowCardShown, workflowShown, workflowsListed, workflowStepStates, type PRWorkflowChoices } from '@kestrel/agent-contract/reviews';
import type { Review } from '@kestrel/factories';
import type { PullRequest } from '@kestrel/agent-contract/core';
import { PRWorkflow } from './workflow.ts';
import { GRANT_TAKEN_BACK, OPENING_TAKEN_BACK } from './run-grant.ts';
import { NotAllowed } from './step-failure.ts';
import { CompletionPrefsStore } from '../completion-prefs/prefs.ts';
import { completionPrefsRoute } from '../completion-prefs/api.ts';

const choices: PRWorkflowChoices = { order: 'draft', ci: false, merge: false, pipeline: false, complete: false };

it('assigns one current step and preserves finished and queued steps', () => {
  const states = (index: number, status: 'working' | 'needs your input' | 'failed') =>
    workflowStepStates({ choices, index, status, line: '' }).map(step => step.state);
  expect(states(1, 'needs your input')).toEqual(['done', 'incomplete', 'queued']);
  expect(states(1, 'working')).toEqual(['done', 'working', 'queued']);
  expect(states(2, 'failed')).toEqual(['done', 'done', 'failed']);
  expect(states(1, 'failed')).toEqual(['done', 'incomplete', 'queued']);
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
  return { workspace, flow, settle, publish, ready, startReview, reviewDone, complete, steps };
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
    expect(await test.steps()).toEqual(['done', 'incomplete', 'queued', 'queued']);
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

it.each(['missing', 'active', 'saved'])('handles a reviewer change on resume (%s) without discarding prior findings', async mode => {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'done', note: '', branch: 'change', startedIn: null, landedIn: null, groupId: null });
  const replacement: Review = { reviewer: 'Reviewer', reviewerId: 'second', round: 1, rounds: 3, status: 'reviewing' };
  let review = mode === 'missing' ? null : replacement;
  const start = vi.fn(async () => (review = replacement));
  const flow = new PRWorkflow({
    workspace, publish: vi.fn(), ready: vi.fn(), review: start,
    reviewState: async () => ({ review, held: !!review, savedFindings: mode === 'saved' }),
    pullRequest: () => undefined, autopilot: vi.fn(), complete: vi.fn(),
  });
  try {
    await workspace.setPRWorkflow('author', { choices: { ...choices, order: 'review' }, index: 0,
      reviewerId: 'first', terminal: true, status: 'failed', line: 'Interrupted' });
    await workspace.background.quiesce();
    await flow.resume('author', 0, undefined);
    await workspace.background.quiesce();
    expect(start).toHaveBeenCalledTimes(mode === 'missing' ? 1 : 0);
    expect((await workspace.prWorkflowRecords()).author).toMatchObject(mode === 'saved'
      ? { reviewerId: 'first', status: 'needs your input', line: expect.stringContaining('no longer available') } : { reviewerId: 'second', status: 'working' });
  } finally {
    await flow.stop();
  }
});

it('resumes a saved terminal review failure on its draft and waits for the replacement review', async () => {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'attention', note: 'Review ended', branch: 'change', startedIn: null, landedIn: null, groupId: null });
  const pr: PullRequest = { number: 17, title: 'Change', url: '', state: 'draft', checks: 'none', review: 'none' };
  let review: Review = { reviewer: 'Reviewer', reviewerId: 'first', round: 1, rounds: 3, status: 'done' };
  let problem: string | undefined = 'Reviewer interrupted';
  let held = true;
  const publish = vi.fn();
  const ready = vi.fn();
  const start = vi.fn(async () => {
    problem = undefined;
    review = { ...review, reviewerId: 'second', status: 'reviewing' };
    return review;
  });
  const closeFailedReview = vi.fn(async () => {
    held = false;
    await workspace.setState('author', 'done', 'Finished');
  });
  const flow = new PRWorkflow({
    workspace, publish, ready, review: start, closeFailedReview, reviewState: async () => ({ review, held, problem }),
    pullRequest: () => pr, autopilot: vi.fn(), complete: vi.fn(),
  });
  try {
    await workspace.setPRWorkflow('author', { choices, index: 1, number: 17, host: 'github',
      reviewerId: 'first', terminal: true, status: 'failed', line: problem! });
    await workspace.background.quiesce();
    expect(start).not.toHaveBeenCalled();
    await expect(flow.resume('author', 1, 18)).rejects.toThrow();
    await flow.resume('author', 1, 17);
    await expect(flow.resume('author', 1, 17)).rejects.toThrow();
    await workspace.background.quiesce();
    expect(closeFailedReview).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect((await workspace.prWorkflowRecords()).author).toMatchObject({ reviewerId: 'second', status: 'working', index: 1 });
    expect(ready).not.toHaveBeenCalled();
    review.status = 'done';
    held = true;
    flow.nudge();
    await workspace.background.quiesce();
    await expect(flow.resume('author', 1, 17)).rejects.toThrow();
    held = false;
    flow.nudge();
    await workspace.background.quiesce();
    expect(publish).not.toHaveBeenCalled();
    expect(ready).toHaveBeenCalledTimes(1);
  } finally {
    await flow.stop();
  }
});

it('re-engages CI on the workflow request with its saved merge and pipeline choices', async () => {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'done', note: '', branch: 'change', startedIn: null, landedIn: null, groupId: null });
  const pr: PullRequest = { number: 9, title: 'Change', url: '', state: 'open', checks: 'running', review: 'none' };
  const autopilot = vi.fn(async (id: string, merge: boolean, watch: boolean, number: number) => {
    await workspace.setAutopilot(id, { runId: 'resumed', number, merge, watch, rounds: 0, maxRounds: 3, watchMinutes: 5, roundMinutes: 5, handled: [] });
  });
  const flow = new PRWorkflow({ workspace, publish: vi.fn(), ready: vi.fn(), review: vi.fn(), reviewState: vi.fn(),
    pullRequest: () => pr, autopilot, complete: vi.fn() });
  try {
    await workspace.setPRWorkflow('author', { choices: { ...choices, order: 'skip', ci: true, merge: true, pipeline: true },
      index: 1, number: 9, autopilotRun: 'stopped', status: 'needs your input', line: 'Autopilot stopped' });
    await workspace.background.quiesce();
    await flow.resume('author', 1, 9);
    await workspace.background.quiesce();
    expect(autopilot).toHaveBeenCalledExactlyOnceWith('author', true, true, 9, expect.any(String));
    expect((await workspace.prWorkflowRecords()).author).toMatchObject({ index: 1, status: 'working', autopilotRun: 'resumed' });
  } finally {
    await flow.stop();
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
    expect(autopilot).toHaveBeenCalledExactlyOnceWith('author', false, true, 17, expect.any(String));
    const record = (await workspace.autopilot('author'))!;
    await workspace.setAutopilot('author', { ...record, pipelineResult: 'passed', stopped: { at: 1, why: 'Pipeline passed', notify: false } });
    await workspace.background.quiesce();
    expect((await workspace.prWorkflowRecords()).author).toMatchObject({ index: 3, line: 'Workflow complete' });
  } finally {
    await flow.stop();
  }
});

it('saves and clears each workflow part without replacing the others or completion preferences', async () => {
  const store = new CompletionPrefsStore({ settings: memoryPersistence() });
  await store.change({ unpinOnComplete: false, followupItem: 'always' });
  const parts = ['api', 'completion-prefs'];
  const after = { ci: true, merge: false, pipeline: true, complete: false };
  const patch = (prWorkflowSaved: unknown) => completionPrefsRoute(parts, 'PATCH', async () => ({ prWorkflowSaved }), store);
  expect(await patch({ after })).toEqual({
    status: 200, body: { unpinOnComplete: false, followupItem: 'always', designFirst: 'light', prWorkflowSaved: { order: null, askBeforeFixing: null, after } },
  });
  expect((await patch({ order: 'review' }))?.body).toMatchObject({ prWorkflowSaved: { order: 'review', askBeforeFixing: null, after } });
  expect((await patch({ after: { ...after, ci: false, merge: true } }))?.status).toBe(400);
  expect((await patch({ order: 'later' }))?.status).toBe(400);
  expect((await patch({ steps: after }))?.status).toBe(400);
  expect((await patch({ after: null }))?.body).toMatchObject({ unpinOnComplete: false, followupItem: 'always', prWorkflowSaved: { order: 'review', askBeforeFixing: null, after: null } });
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

it('notes once when the request merged, even after the workflow has finished', async () => {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'done', note: '', worktreePath: null, branch: 'change', startedIn: null, landedIn: null, groupId: null });
  let pr: PullRequest = { number: 17, title: 'Change', url: 'https://example.com/pull/17', state: 'open', checks: 'none', review: 'none' };
  const flow = new PRWorkflow({
    workspace, publish: async () => ({ number: 17, host: 'github' as const }), ready: async () => {}, review: async () => { throw new Error('no review'); },
    reviewState: async () => ({ review: null, held: false }), pullRequest: () => pr, autopilot: async () => {}, complete: async () => ({ changed: [], unpinned: [], askFollowup: false }),
  });
  try {
    // Finished already: its one step, opening the request, is done.
    await workspace.setPRWorkflow('author', { choices: { ...choices, order: 'skip' }, index: 1, status: 'working', line: 'Workflow complete', number: 17, host: 'github' });
    await workspace.background.quiesce();
    expect((await workspace.state()).sessions[0]!.prWorkflow!.mergedAt).toBeUndefined();
    pr = { ...pr, state: 'merged' };
    flow.nudge();
    await workspace.background.quiesce();
    const at = (await workspace.state()).sessions[0]!.prWorkflow!.mergedAt;
    expect(at).toBeTypeOf('number');
    await expect(flow.cancel('author', (await workspace.prWorkflowRecords()).author!.id)).rejects.toThrow('already finished');
    flow.nudge();
    await workspace.background.quiesce();
    expect((await workspace.state()).sessions[0]!.prWorkflow!.mergedAt).toBe(at);
  } finally {
    await flow.stop();
  }
});

it('shows a session its workflow card until the request is merged or the card is closed', () => {
  const progress = { choices, index: 1, status: 'working' as const, line: '' };
  expect(workflowCardShown(progress, false)).toBe(true);
  expect(workflowCardShown(progress, true)).toBe(false);
  expect(workflowCardShown({ ...progress, mergedAt: 5 }, false)).toBe(false);
});

it('lists workflows with something left first, then only the last ten finished, the most recent first', () => {
  const open = (id: string) => ({ id, at: 1, progress: { choices, index: 1, status: 'working' as const, line: '' } });
  const done = (id: string, at: number, mergedAt?: number) => ({ id, at, progress: { choices, index: 3, status: 'working' as const, line: '', ...(mergedAt === undefined ? {} : { mergedAt }) } });
  const finished = Array.from({ length: 12 }, (_, i) => done(`d${i}`, i));
  expect(workflowsListed([finished[0]!, open('a'), ...finished.slice(1), open('b')])).toEqual(['a', 'b', 'd11', 'd10', 'd9', 'd8', 'd7', 'd6', 'd5', 'd4', 'd3', 'd2']);
  expect(FINISHED_WORKFLOWS_LISTED).toBe(10);
  // A merge time, where there is one, says when it finished, over the session's last activity.
  expect(workflowsListed([done('old', 900, 10), done('new', 5, 20)])).toEqual(['new', 'old']);
  // A stopped or waiting workflow is not finished, whatever its step.
  expect(workflowsListed([done('x', 1), { id: 'f', at: 1, progress: { choices, index: 3, status: 'failed' as const, line: '' } }])).toEqual(['f', 'x']);
});

it('shows a lead with child workflows ahead of the previous selection and preserves choices and pins', () => {
  const at = { pinned: null, chosen: null, front: 'lead', last: 'child' };
  expect(workflowShown(['child'], at, ['lead'])).toBe('lead');
  expect(workflowShown(['child'], { ...at, pinned: 'child' }, ['lead'])).toBe('child');
  expect(workflowShown(['child'], { ...at, chosen: { id: 'child', front: 'lead' } }, ['lead'])).toBe('child');
  expect(workflowShown(['child'], { ...at, front: 'elsewhere', last: 'lead' }, ['lead'])).toBe('lead');
});

it('lists all child workflows under leads, preserving active work first and newest merges first', () => {
  const link = (parentId: string, childId: string, kind: 'delegate' | 'fork' = 'delegate') => ({ id: childId, parentId, childId, kind });
  const flow = (id: string, index: number, mergedAt?: number) => ({ id, updatedAt: 1, prWorkflow: { choices, index, status: 'working' as const, line: '', mergedAt } });
  const links = [link('lead', 'child'), link('child', 'grandchild'), link('lead', 'unrelated', 'fork')];
  const done = Array.from({ length: 11 }, (_, i) => flow(`done-${i}`, 3, i));
  const sessions = [flow('lead', 0), flow('grandchild', 3, 20), flow('child', 1, 10), flow('unrelated', 0), ...done];
  const ids = (rows: { id: string }[]) => rows.map(row => row.id);
  expect(ids(childWorkflows('lead', sessions, links, []))).toEqual(['child', 'grandchild']);
  expect(childWorkflows('child', sessions, links, [])).toEqual([]);
  const workstreams = [{ sessionIds: ['lead', ...done.map(row => row.id)] }];
  expect(ids(childWorkflows('lead', sessions, links, workstreams))).toEqual(['child', 'grandchild', ...done.map(row => row.id).reverse()]);
});

it('sets in only the steps that are part of Watch CI with Autopilot', () => {
  const children = (c: Partial<PRWorkflowChoices>) => workflowStepStates({ choices: { ...choices, order: 'skip', ...c }, index: 0, status: 'working', line: '' }).filter(step => step.child).map(step => step.id);
  expect(children({ ci: true, merge: true, pipeline: true, complete: true })).toEqual(['merge', 'pipeline']);
  expect(children({ ci: true, pipeline: true })).toEqual([]); // after a manual merge, the pipeline watch stands on its own
  expect(children({ pipeline: true, complete: true })).toEqual([]);
  expect(children({ ci: true, complete: true })).toEqual([]);
});

it('keeps a closed card closed through publishing, and shows the next workflow of the same session', async () => {
  const test = await setup('review');
  try {
    const progress = async () => (await test.workspace.state()).sessions[0]!.prWorkflow!;
    await test.settle();
    // Review first: the workflow has no request yet. Its card is closed now.
    const before = await progress();
    expect(before.number).toBeUndefined();
    expect(before.id).toBeTypeOf('string');
    const closed = new Set([workflowCardKey('author', before)]);
    test.reviewDone(false);
    await test.settle();
    // Published: the same workflow now has its number, and is still the closed one.
    const published = await progress();
    expect(published.number).toBe(17);
    expect(published.id).toBe(before.id);
    expect(workflowCardShown(published, closed.has(workflowCardKey('author', published)))).toBe(false);
    // A later workflow in the same session is another instance: its card shows.
    await test.workspace.setPRWorkflow('author', { choices, index: 0, status: 'working', line: '', number: 18, host: 'github' });
    const later = await progress();
    expect(later.id).not.toBe(before.id);
    expect(workflowCardShown(later, closed.has(workflowCardKey('author', later)))).toBe(true);
  } finally {
    await test.flow.stop();
  }
});

it('always draws a card that asks how to run, and one stored without an instance id is closed by its request', () => {
  const progress = { choices, index: 3, status: 'working' as const, line: '' };
  expect(workflowCardKey('author', { number: 17 })).not.toBe(workflowCardKey('author', { number: 18 }));
  expect(workflowCardKey('author', { number: 17 })).not.toBe(workflowCardKey('other', { number: 17 }));
  expect(workflowCardKey('author', { id: 'a', number: 17 })).toBe(workflowCardKey('author', { id: 'a' }));
  // Even remembered as closed, a prompt is drawn: nothing starts without its answer.
  expect(workflowCardShown({ ...progress, awaitingStart: true }, true)).toBe(true);
  expect(workflowCardShown({ ...progress, awaitingStart: true, mergedAt: 1 }, true)).toBe(false);
});

it('shows the specific issue for a stopped workflow and clears it once work resumes', () => {
  const paused = { choices, index: 1, status: 'needs your input' as const, line: 'You sent a message, so it is yours again' };
  expect(workflowIssue(paused)).toBe('Autopilot paused because you sent a message.');
  expect(workflowIssue({ ...paused, status: 'failed', line: 'Checkout failed twice.' })).toBe('Checkout failed twice.');
  expect(workflowIssue({ ...paused, awaitingStart: true })).toBe('Choose how to run this workflow.');
  expect(workflowIssue({ ...paused, status: 'working' })).toBeUndefined();
});

it('cancels an awaiting workflow before it has published or started a review', async () => {
  const test = await setup('draft');
  try {
    const record = (await test.workspace.prWorkflowRecords()).author!;
    await test.workspace.setPRWorkflow('author', { ...record, awaitingStart: true }, record);
    await test.flow.cancel('author', record.id);
    await test.settle();
    expect(test.publish).not.toHaveBeenCalled();
    expect(test.startReview).not.toHaveBeenCalled();
    expect((await test.workspace.prWorkflowRecords()).author).toMatchObject({ cancelled: true, terminal: true, awaitingStart: false, endedByUserAt: expect.any(Number) });
    expect((await test.workspace.state()).sessions[0]!.prWorkflow).toBeUndefined();
  } finally {
    await test.flow.stop();
  }
});

it('records the result of a publish already underway without starting the queued review or completing the session', async () => {
  const test = await setup('draft');
  let published!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(done => { published = done; });
  const hold = new Promise<void>(done => { release = done; });
  test.publish.mockImplementationOnce(async () => {
    published();
    await hold;
    return { number: 17, host: 'github' };
  });
  try {
    await entered;
    const record = (await test.workspace.prWorkflowRecords()).author!;
    const cancelled = test.flow.cancel('author', record.id);
    await vi.waitFor(async () => expect((await test.workspace.prWorkflowRecords()).author?.cancellationPending).toBe(true));
    release();
    await cancelled;
    await test.settle();
    expect((await test.workspace.prWorkflowRecords()).author).toMatchObject({ number: 17, index: 1, cancelled: true });
    expect(test.startReview).not.toHaveBeenCalled();
    expect(test.complete).not.toHaveBeenCalled();
    await expect(test.flow.resume('author', 1, 17)).rejects.toThrow();
  } finally {
    release();
    await test.flow.stop();
  }
});

it('retries cleanup of only the cancelled workflow’s owned work after a restart', async () => {
  const test = await setup('draft');
  await test.flow.stop();
  const record = (await test.workspace.prWorkflowRecords()).author!;
  await test.workspace.setPRWorkflow('author', {
    ...record, cancelled: true, terminal: true, reviewerId: 'owned-review', autopilotRun: 'owned-run',
  }, record);
  const cancelOwned = vi.fn(async () => {});
  const restarted = new PRWorkflow({
    workspace: test.workspace, publish: test.publish, ready: test.ready, review: test.startReview,
    reviewState: async () => ({ review: null, held: false }), pullRequest: () => undefined,
    autopilot: async () => {}, complete: test.complete, cancelOwned,
  });
  try {
    restarted.nudge();
    await test.settle();
    expect(cancelOwned).toHaveBeenCalledExactlyOnceWith('author', expect.objectContaining({ reviewerId: 'owned-review', autopilotRun: 'owned-run' }));
    expect((await test.workspace.prWorkflowRecords()).author?.autopilotRun).toBeUndefined();
    expect(test.publish).not.toHaveBeenCalled();
    expect(test.startReview).not.toHaveBeenCalled();
  } finally {
    await restarted.stop();
  }
});

it.each([
  ['Autopilot while the review ran', { open: true, autopilot: false, merge: false }, { published: 1, pilots: [], line: GRANT_TAKEN_BACK }],
  ['only the merge while the review ran', { open: true, autopilot: true, merge: false }, { published: 1, pilots: [false], line: PR_STEPS.ci }],
  ['opening while the review ran', { open: false, autopilot: false, merge: false }, { published: 0, pilots: [], line: OPENING_TAKEN_BACK }],
])('lets the review end and does no more than is still granted, when the user took back %s', async (_what, left, wanted) => {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'done', note: '', worktreePath: null, branch: 'change', startedIn: null, landedIn: null, groupId: null });
  let review: Review = { reviewer: 'Reviewer', reviewerId: 'guest', round: 1, rounds: 3, status: 'reviewing' };
  let granted = { open: true, autopilot: true, merge: true };
  const publish = vi.fn(async () => ({ number: 17, host: 'github' as const }));
  const autopilot = vi.fn(async (_id: string, _merge: boolean) => 'run-1');
  const flow = new PRWorkflow({
    workspace, publish, ready: vi.fn(), review: async () => review, reviewState: async () => ({ review, held: false }), autopilot, complete: vi.fn(), granted: async () => granted,
    pullRequest: () => ({ number: 17, title: 'Change', url: 'https://example.com/pull/17', state: 'open', checks: 'pending', review: 'none' }) as never,
  });
  try {
    await workspace.setPRWorkflow('author', {
      choices: { ...choices, order: 'review', ci: true, merge: true, unattended: true }, index: 0, status: 'working', line: '', branch: 'change',
      form: { title: 'Change', base: 'main', body: '', draft: false }, grant: { followup: 'f1', combine: 'author' },
    });
    await workspace.background.quiesce();
    granted = left;
    review = { ...review, status: 'done' };
    flow.nudge();
    await workspace.background.quiesce();
    expect(publish).toHaveBeenCalledTimes(wanted.published);
    if (wanted.pilots.length) expect(autopilot.mock.calls[0]![1]).toBe(false);
    else expect(autopilot).not.toHaveBeenCalled();
    if (!wanted.pilots.length) expect((await workspace.prWorkflowRecords()).author).toMatchObject({ status: 'needs your input', line: wanted.line });
  } finally {
    await flow.stop();
  }
});

it('waits, as no failure, when opening is taken back during its push, and opens once it is allowed again', async () => {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'done', note: '', worktreePath: null, branch: 'change', startedIn: null, landedIn: null, groupId: null });
  let open = true;
  let pushing = () => { open = false; };
  const opened = vi.fn();
  const flow = new PRWorkflow({
    workspace, ready: vi.fn(), review: vi.fn(), reviewState: vi.fn(), autopilot: vi.fn(), complete: vi.fn(), granted: async () => ({ open, autopilot: false, merge: false }), pullRequest: () => undefined,
    publish: async (_session, _form, _branch, how) => {
      pushing();
      if (!(await how!.allowed!())) throw new NotAllowed('no');
      opened();
      return { number: 17, host: 'github' };
    },
  });
  const now = async () => (await workspace.prWorkflowRecords()).author!;
  try {
    await workspace.setPRWorkflow('author', { choices: { ...choices, order: 'skip' }, index: 0, status: 'working', line: '', branch: 'change', form: { title: 'Change', base: 'main', body: '', draft: false }, grant: { followup: 'f1', combine: 'author' } });
    await workspace.background.quiesce();
    expect(await now()).toMatchObject({ status: 'needs your input', line: OPENING_TAKEN_BACK, index: 0 });
    expect(await now()).not.toHaveProperty('repair');
    expect(opened).not.toHaveBeenCalled();
    [open, pushing] = [true, () => undefined];
    flow.nudge();
    await workspace.background.quiesce();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(await now()).toMatchObject({ number: 17 });
  } finally {
    await flow.stop();
  }
});

it('goes on with the Autopilot the user turned on, also after a retry that was not allowed, once it is green', async () => {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'done', note: '', worktreePath: null, branch: 'change', startedIn: null, landedIn: null, groupId: null });
  const autopilot = vi.fn();
  const flow = new PRWorkflow({
    workspace, publish: vi.fn(), ready: vi.fn(), review: vi.fn(), reviewState: vi.fn(), autopilot, complete: vi.fn(), granted: async () => ({ open: true, autopilot: false, merge: false }),
    pullRequest: () => ({ number: 17, title: 'Change', url: 'https://example.com/pull/17', state: 'open', checks: 'pending', review: 'none' }) as never,
  });
  const now = async () => (await workspace.prWorkflowRecords()).author!;
  try {
    await workspace.setPRWorkflow('author', { choices: { ...choices, order: 'skip', ci: true }, index: 1, number: 17, host: 'github', status: 'working', line: '', branch: 'change', grant: { followup: 'f1', combine: 'author' } });
    await workspace.background.quiesce();
    expect(await now()).toMatchObject({ status: 'needs your input', line: GRANT_TAKEN_BACK });
    await flow.resume('author', 1, 17);
    await workspace.background.quiesce();
    expect(await now()).toMatchObject({ status: 'needs your input', line: GRANT_TAKEN_BACK });
    const pilot = { ...newRecord(17, { merge: false, watch: false }, DEFAULT_AUTOPILOT_PREFS), runId: 'mine' };
    await workspace.setAutopilot('author', pilot);
    await workspace.background.quiesce();
    expect(await now()).toMatchObject({ autopilotRun: 'mine', status: 'working', index: 1 });
    await workspace.setAutopilot('author', { ...pilot, green: 'abc123' });
    await workspace.background.quiesce();
    expect((await now()).index).toBe(2);
    expect(autopilot).not.toHaveBeenCalled();
  } finally {
    await flow.stop();
  }
});
