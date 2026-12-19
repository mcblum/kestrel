import { expect, it, vi } from 'vitest';
import { Workspace } from '../workspace.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { sessionWorkflows, workflowRef, workflowSignature, type PRWorkflowChoices } from '@kestrel/agent-contract/shared/pr-workflow';
import type { Review } from '../shared/worktree-guests.ts';
import type { PullRequest } from '@kestrel/agent-contract/shared/details';
import { PRWorkflow, type PRWorkflowRecord } from './workflow.ts';
import { FINISHED_WORKFLOWS_KEPT, findWorkflow, primaryWorkflow, putWorkflow, readWorkflowLists, visibleWorkflows } from './workflow-records.ts';

const choices: PRWorkflowChoices = { order: 'skip', ci: false, merge: false, pipeline: false, complete: false };
const flow = (id: string, extra: Partial<PRWorkflowRecord> = {}): PRWorkflowRecord =>
  ({ id, choices, index: 0, status: 'working', line: 'Open PR', ...extra });

it('reads the one record a session held before as a list of one, and leaves out what is not a record', () => {
  const legacy = flow('a', { number: 3 });
  const lists = readWorkflowLists({ s1: legacy, s2: [flow('b'), flow('c')], s3: 'nonsense', s4: [{ index: 'x' }] });
  expect(lists.s1).toEqual([legacy]);
  expect(lists.s2!.map(f => f.id)).toEqual(['b', 'c']);
  expect(lists.s3).toBeUndefined();
  expect(lists.s4).toBeUndefined();
});

it('changes only the workflow a write names, and refuses a write over someone else’s change', () => {
  const list = [flow('a'), flow('b')];
  const changed = putWorkflow(list, { ...list[1]!, line: 'next' }, list[1]!);
  expect(changed!.map(f => f.line)).toEqual(['Open PR', 'next']);
  expect(changed![0]).toBe(list[0]);
  expect(putWorkflow(changed!, { ...list[1]!, line: 'again' }, list[1]!)).toBeNull();
  expect(putWorkflow(list, flow('c'), null)!.map(f => f.id)).toEqual(['a', 'b', 'c']);
  // A caller from before several, writing with no instance id, replaces the session's workflows as it always did.
  expect(putWorkflow(list, flow('d'), undefined, undefined)!.map(f => f.id)).toEqual(['d']);
  expect(putWorkflow(list, { ...list[0]!, line: 'by id' }, undefined, 'a')!.map(f => f.line)).toEqual(['by id', 'Open PR']);
});

it('keeps every running workflow and only the newest finished ones', () => {
  const finished = Array.from({ length: FINISHED_WORKFLOWS_KEPT + 3 }, (_, i) => flow(`done-${i}`, { index: 1 }));
  const list = putWorkflow([flow('running'), ...finished], flow('new'), null)!;
  expect(list.filter(f => f.index === 1)).toHaveLength(FINISHED_WORKFLOWS_KEPT);
  expect(list.map(f => f.id)).toContain('running');
  expect(list.map(f => f.id)).not.toContain('done-0');
});

it('draws the running workflows and the newest when it has finished, never a skipped or cancelled one', () => {
  const list = [flow('old', { index: 1 }), flow('a'), flow('skipped', { terminal: true, skipped: true }), flow('b'), flow('cancelled', { terminal: true, cancelled: true })];
  expect(visibleWorkflows(list).map(f => f.id)).toEqual(['a', 'b']);
  expect(visibleWorkflows([flow('a'), flow('done', { index: 1 })]).map(f => f.id)).toEqual(['a', 'done']);
  expect(primaryWorkflow(list)!.id).toBe('b');
  expect(findWorkflow(list, 'a')!.id).toBe('a');
  expect(findWorkflow([flow('x', { number: 4 }), flow('y', { number: 5 })], undefined, 4)!.id).toBe('x');
});

it('reads a session from before several, or from another computer, by its one workflow', () => {
  const one = flow('a');
  expect(sessionWorkflows({ prWorkflow: one })).toEqual([one]);
  expect(sessionWorkflows({ prWorkflow: one, prWorkflows: [one, flow('b')] })).toHaveLength(2);
  expect(sessionWorkflows({})).toEqual([]);
  expect(workflowRef('s', { id: 'a' })).not.toBe(workflowRef('s', { id: 'b' }));
  expect(workflowRef('s', { number: 4 })).toBe(JSON.stringify(['s', 4]));
  expect(workflowSignature(one)).not.toBe(workflowSignature({ ...one, index: 1 }));
});

async function twoRequests(review: Partial<PRWorkflowChoices> = {}, useAutopilot = false) {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'done', note: '', worktreePath: null, branch: 'change', startedIn: null, landedIn: null, groupId: null });
  const requests = new Map<number, PullRequest>([17, 18].map(number => [number, { number, title: `#${number}`, url: `https://example.com/pull/${number}`, state: 'open', checks: 'none', review: 'none' }]));
  let current: Review | null = null;
  const startReview = vi.fn(async () => {
    current = { reviewer: 'Reviewer', reviewerId: `guest-${startReview.mock.calls.length}`, round: 1, rounds: 3, status: 'reviewing' };
    return current;
  });
  const startAutopilot = vi.fn(async (id: string, merge: boolean, watch: boolean, number: number) => {
    if (!useAutopilot) return undefined;
    const runId = `run-${number}`;
    await workspace.setAutopilot(id, { runId, number, merge, watch, watchMinutes: 10, rounds: 0, maxRounds: 2, roundMinutes: 10, handled: [] });
    return runId;
  });
  const runner = new PRWorkflow({
    workspace, publish: vi.fn(), ready: vi.fn(async () => {}), review: startReview,
    reviewState: async () => ({ review: current, held: false }),
    pullRequest: (_id, number) => requests.get(number), autopilot: startAutopilot, complete: async () => ({ changed: [], unpinned: [], askFollowup: false }),
  });
  const plan = { ...choices, ...review };
  for (const number of [17, 18]) {
    await workspace.setPRWorkflow('author', { choices: plan, existing: 'open', index: 1, status: 'working', line: '', number, host: 'github' }, null);
  }
  const flows = async () => (await workspace.prWorkflowLists()).author!;
  return { workspace, runner, flows, startReview, startAutopilot, finishReview: () => { current = { ...current!, status: 'done' }; runner.nudge(); }, settle: () => workspace.background.quiesce() };
}

it('hands Autopilot to the next workflow when the holder stops', async () => {
  const test = await twoRequests({ ci: true, merge: true }, true);
  try {
    await test.settle();
    expect(test.startAutopilot.mock.calls.map(call => call[3])).toEqual([17]);
    expect((await test.flows())[1]).toMatchObject({ line: expect.stringContaining('Waiting for Autopilot') });
    const pilot = (await test.workspace.autopilot('author'))!;
    await test.workspace.setAutopilot('author', { ...pilot, stopped: { at: 1, why: 'Stopped the first request.', notify: true } });
    test.runner.nudge();
    await test.settle();
    expect(test.startAutopilot.mock.calls.map(call => call[3])).toEqual([17, 18]);
    expect((await test.flows())[1]).toMatchObject({ autopilotRun: 'run-18', status: 'working' });
  } finally {
    await test.runner.stop();
  }
});

it('does not report another request’s stopped Autopilot as the merge failure', async () => {
  const test = await twoRequests({ ci: true, merge: true }, true);
  try {
    await test.settle();
    const [first, second] = await test.flows();
    await test.workspace.setPRWorkflow('author', { ...second!, index: 2 }, second);
    await test.settle();
    expect((await test.flows())[1]).toMatchObject({ line: expect.stringContaining('Waiting for Autopilot') });
    const pilot = (await test.workspace.autopilot('author'))!;
    await test.workspace.setAutopilot('author', { ...pilot, stopped: { at: 1, why: 'Stopped the first request.', notify: true } });
    test.runner.nudge();
    await test.settle();
    expect((await test.flows())[0]).toMatchObject({ id: first!.id, status: 'failed', line: 'Stopped the first request.' });
    expect((await test.flows())[1]).toMatchObject({ status: 'needs your input', line: 'Enable Merge when green in Autopilot to continue.' });
  } finally {
    await test.runner.stop();
  }
});

it('runs a workflow per request in one session and shows them all', async () => {
  const test = await twoRequests({ order: 'review' });
  try {
    await test.settle();
    const session = (await test.workspace.state()).sessions[0]!;
    expect(session.prWorkflows!.map(f => f.number)).toEqual([17, 18]);
    expect(session.prWorkflow!.number).toBe(18);
  } finally {
    await test.runner.stop();
  }
});

it('cancels one workflow without touching the other request’s', async () => {
  const test = await twoRequests({ order: 'review' });
  try {
    await test.settle();
    const [first, second] = await test.flows();
    await test.runner.cancel('author', first!.id);
    await test.settle();
    const [a, b] = await test.flows();
    expect(a).toMatchObject({ cancelled: true, number: 17 });
    // Untouched by the cancel: still running, and now free to take the session's review its sibling held.
    expect(second!.line).toContain('Waiting for the review');
    expect(b).toMatchObject({ id: second!.id, number: 18, status: 'working', reviewerId: 'guest-2' });
    expect(b!.cancelled).toBeUndefined();
    expect((await test.workspace.state()).sessions[0]!.prWorkflows!.map(f => f.number)).toEqual([18]);
  } finally {
    await test.runner.stop();
  }
});

it('lets one workflow at a time hold the session’s review; the other waits, then takes its turn', async () => {
  const test = await twoRequests({ order: 'review' });
  try {
    await test.settle();
    expect(test.startReview).toHaveBeenCalledTimes(1);
    const [first, second] = await test.flows();
    expect(first).toMatchObject({ reviewerId: 'guest-1' });
    expect(second).toMatchObject({ status: 'working', line: expect.stringContaining('Waiting for the review') });
    expect(second!.reviewerId).toBeUndefined();
    test.finishReview();
    await test.settle();
    expect(test.startReview).toHaveBeenCalledTimes(2);
    const [done, now] = await test.flows();
    expect(done!.index).toBe(2);
    expect(now).toMatchObject({ reviewerId: 'guest-2' });
  } finally {
    await test.runner.stop();
  }
});

it('resumes the workflow its id names, not its sibling on the same step', async () => {
  const test = await twoRequests({ ci: true });
  const failed = { status: 'failed' as const, line: 'Autopilot stopped.', terminal: true as const, index: 1 };
  try {
    await test.settle();
    const lists = await test.flows();
    for (const f of lists) await test.workspace.setPRWorkflow('author', { ...f, ...failed }, f);
    const [, second] = await test.flows();
    await test.runner.resume('author', 1, 18, second!.id);
    const [a, b] = await test.flows();
    expect(a).toMatchObject({ status: 'failed', terminal: true });
    expect(b).toMatchObject({ retry: true, status: 'working' });
  } finally {
    await test.runner.stop();
  }
});

it('keeps several workflows through a restart, read from what was stored', async () => {
  const db = memoryPersistence();
  const first = new Workspace(db);
  await first.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'done', note: '', worktreePath: null, branch: 'change', startedIn: null, landedIn: null, groupId: null });
  await first.setPRWorkflow('author', { choices, index: 0, status: 'working', line: '', number: 1 }, null);
  await first.setPRWorkflow('author', { choices, index: 0, status: 'working', line: '', number: 2 }, null);
  const again = new Workspace(db);
  const shown = (await again.state()).sessions[0]!.prWorkflows!;
  expect(shown.map(f => f.number)).toEqual([1, 2]);
  expect(new Set(shown.map(f => f.id)).size).toBe(2);
});
