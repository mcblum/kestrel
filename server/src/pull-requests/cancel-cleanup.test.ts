// What follows a cancelled pull request workflow's answer (cancel-cleanup.ts): its own lane, its step still under way,
// a restart in the middle, a failure tried again, and nothing of it starting after the answer.
import { afterEach, expect, it, vi } from 'vitest';
import { manualTimers } from '../background/runner.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import type { PRWorkflowChoices } from '@kestrel/agent-contract/reviews';
import type { Review } from '@kestrel/factories';
import { until } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';
import { actionsOnlyHost } from '../workflows/actions-host.ts';
import { WorkflowRunner } from '../workflows/runner.ts';
import { WorkflowsService } from '../workflows/service.ts';
import { CLEANUP_LATER_MS, CLEANUP_RETRIES_MS } from './cancel-cleanup.ts';
import type { PublishHow } from './pr-actions.ts';
import { assertAllowed } from './push.ts';
import { NotAllowed } from './step-failure.ts';
import { PRWorkflow } from './workflow.ts';

const choices: PRWorkflowChoices = { order: 'skip', ci: false, merge: false, pipeline: false, complete: true };
const review: Review = { reviewer: 'Reviewer', reviewerId: 'guest', round: 1, rounds: 3, status: 'reviewing' };

/** Something held until it is let go; `reached` when something waits on it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  const g = { waiting: 0, open: () => open(), wait: () => (g.waiting++, opened) };
  return g;
}

let closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(closing.map((close) => close()));
  closing = [];
});

async function world(over: Partial<ConstructorParameters<typeof PRWorkflow>[0]> = {}, sessions = ['one', 'two']) {
  const workspace = new Workspace(memoryPersistence());
  for (const id of sessions) await workspace.addSession({ id, agent: 'codex', title: id, state: 'done', note: '', worktreePath: null, branch: id, startedIn: null, landedIn: null, groupId: null });
  const deps = {
    workspace,
    publish: vi.fn(async () => ({ number: 17, host: 'github' as const })), ready: vi.fn(async () => {}),
    review: vi.fn(async () => review), reviewState: async () => ({ review: null, held: false }), pullRequest: () => undefined,
    autopilot: vi.fn(async () => 'run-1'), complete: vi.fn(async () => ({ changed: [], unpinned: [], askFollowup: false })),
    cancelOwned: vi.fn(async () => {}), cleanupFailed: vi.fn(), ...over,
  };
  const make = () => {
    const flow = new PRWorkflow(deps);
    closing.push(() => flow.stop());
    return flow;
  };
  const start = (id: string, order: PRWorkflowChoices['order'] = 'skip', more: object = {}) => workspace.setPRWorkflow(id, { choices: { ...choices, order }, index: 0, ...more, status: 'working', line: '', branch: id, form: { title: id, base: 'main', body: '', draft: false } });
  const record = async (id: string) => (await workspace.prWorkflowRecords())[id]!;
  return { workspace, deps, make, start, record };
}

it('answers while another session’s publish and its own clean-up are slow, and one clean-up never waits for the other', async () => {
  const host = gate();
  const slow = gate();
  const w = await world({
    publish: vi.fn(async (session: { id: string }) => { if (session.id === 'busy') await host.wait(); return { number: 1, host: 'github' as const }; }),
    cancelOwned: vi.fn(async (id: string) => { if (id === 'one') await slow.wait(); }),
    review: vi.fn(() => new Promise<Review>(() => undefined)),
  }, ['busy', 'one', 'two']);
  const flow = w.make();
  await w.start('busy');
  await until(() => host.waiting === 1, 'the publish is under way');
  await w.start('one');
  await w.start('two');
  await flow.cancel('one', (await w.record('one')).id);
  await flow.cancel('two', (await w.record('two')).id);
  await until(async () => (await w.record('two')).cancellationPending === undefined, 'the second is clean');
  expect(await w.record('one')).toMatchObject({ cancelled: true, cancellationPending: true });
  // Pressed again meanwhile: the same yes.
  await flow.cancel('one', (await w.record('one')).id);
  slow.open();
  await until(async () => (await w.record('one')).cancellationPending === undefined, 'the first is clean');
  expect(host.waiting).toBe(1);
  host.open();
  await w.workspace.background.quiesce();
  expect(w.deps.publish).toHaveBeenCalledTimes(1);
});

it('answers while the engine is at another run’s step', async () => {
  const held = gate();
  const w = await world();
  const host = { ...actionsOnlyHost(), holdWorktree: async (lead: string) => { if (lead === 'two') await held.wait(); return () => undefined; } };
  const runner = new WorkflowRunner(new WorkflowsService(w.workspace.workflows, w.workspace.runs, async () => ({ roles: [], agents: [] })), host, w.workspace.background);
  closing.push(() => runner.close());
  await w.start('one');
  await w.start('two');
  const flow = new PRWorkflow({ ...w.deps, runner, publish: vi.fn(() => new Promise<never>(() => undefined)) });
  void runner.act((await w.record('two')).id!, { type: 'note', data: {} });
  await until(() => held.waiting === 1, 'the engine is held');
  await flow.cancel('one', (await w.record('one')).id);
  expect(await w.record('one')).toMatchObject({ cancelled: true });
  held.open();
});

it('opens no request when cancelled between the push and the request', async () => {
  const pushed = gate();
  let opened = false;
  const w = await world({ publish: vi.fn(async (_s: unknown, _f: unknown, _b: unknown, how?: PublishHow) => {
    await pushed.wait();
    if (!(await how!.allowed!())) throw new NotAllowed('No.');
    opened = true;
    return { number: 1, host: 'github' as const };
  }) });
  const flow = w.make();
  await w.start('one');
  await until(() => pushed.waiting === 1, 'the push is under way');
  await flow.cancel('one', (await w.record('one')).id);
  pushed.open();
  await w.workspace.background.quiesce();
  expect(opened).toBe(false);
  expect(w.deps.complete).not.toHaveBeenCalled();
  expect(await w.record('one')).toMatchObject({ cancelled: true, line: 'Workflow cancelled' });
});

it('writes nothing to the host when cancelled while what the run may do is being read', async () => {
  const reading = gate();
  let asked = 0;
  let pushed = false;
  const w = await world({
    granted: vi.fn(async () => { if (++asked === 2) await reading.wait(); return { open: true, autopilot: true, merge: true }; }),
    publish: vi.fn(async (_s: unknown, _f: unknown, _b: unknown, how?: PublishHow) => {
      if (!(await how!.allowed!())) throw new NotAllowed('No.');
      pushed = true;
      return { number: 1, host: 'github' as const };
    }),
  });
  const flow = w.make();
  await w.start('one', 'skip', { grant: { followup: 'f1', combine: 'one' } });
  await until(() => reading.waiting === 1, 'the grant is read right before the push');
  await flow.cancel('one', (await w.record('one')).id);
  reading.open();
  await w.workspace.background.quiesce();
  expect(pushed).toBe(false);
  expect(await w.record('one')).toMatchObject({ cancelled: true, line: 'Workflow cancelled' });
});

it('does not mark the request ready when cancelled while its checkout is looked up', async () => {
  const looking = gate();
  let marked = false;
  const w = await world({
    pullRequest: () => ({ number: 7, url: 'https://example.com/7', state: 'draft' }) as never,
    ready: vi.fn(async (_s: unknown, _u: unknown, _h: unknown, wanted: () => Promise<boolean>) => {
      await looking.wait();
      await assertAllowed(wanted);
      marked = true;
    }),
  });
  const flow = w.make();
  await w.start('one', 'draft', { index: 2, number: 7, host: 'github' });
  await until(() => looking.waiting === 1, 'the checkout is looked up');
  await flow.cancel('one', (await w.record('one')).id);
  looking.open();
  await w.workspace.background.quiesce();
  expect(marked).toBe(false);
  expect((await w.record('one')).repair).toBeUndefined();
});

it('hands back a review whose start was under way when it was cancelled', async () => {
  const starting = gate();
  const w = await world({ review: vi.fn(async () => { await starting.wait(); return review; }) });
  const flow = w.make();
  await w.start('one', 'review');
  await until(() => starting.waiting === 1, 'the review starts');
  await flow.cancel('one', (await w.record('one')).id);
  await until(() => vi.mocked(w.deps.cancelOwned).mock.calls.length === 1, 'what it has already is handed back at once');
  expect((await w.record('one')).cancellationPending).toBe(true);
  starting.open();
  await w.workspace.background.quiesce();
  expect(w.deps.cancelOwned).toHaveBeenLastCalledWith('one', expect.objectContaining({ reviewerId: 'guest' }));
  expect(await w.record('one')).not.toHaveProperty('cancellationPending');
  expect(w.deps.publish).not.toHaveBeenCalled();
});

it('takes an interrupted clean-up up again after a restart', async () => {
  const never = gate();
  const w = await world({ cancelOwned: vi.fn(() => never.wait()), publish: vi.fn(() => new Promise<never>(() => undefined)) });
  await w.start('one');
  const before = new PRWorkflow(w.deps);
  await before.cancel('one', (await w.record('one')).id);
  await until(() => never.waiting === 1, 'the clean-up is under way');
  // Kestrel stops there. The next one reads what the first stored.
  const again = vi.fn(async () => {});
  const restarted = new PRWorkflow({ ...w.deps, cancelOwned: again });
  closing.push(async () => { never.open(); await restarted.stop(); });
  await until(async () => (await w.record('one')).cancellationPending === undefined, 'the clean-up is over');
  expect(again).toHaveBeenCalledOnce();
});

it('tries a failed clean-up again, says so once when the tries are used up, and goes on trying', async () => {
  const timers = manualTimers();
  let failing = true;
  const w = await world({ cancelOwned: vi.fn(async () => { if (failing) throw new Error('The agent would not stop.'); }), cleanupTimers: timers });
  const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const flow = w.make();
    await w.start('one', 'review');
    await flow.cancel('one', (await w.record('one')).id);
    const tried = async (n: number) => { await until(() => vi.mocked(w.deps.cancelOwned).mock.calls.length === n, `try ${n}`); await w.workspace.background.quiesce(); };
    await tried(1);
    // Anything changing in the account meanwhile does not hurry it.
    flow.nudge();
    await w.workspace.background.quiesce();
    expect(w.deps.cancelOwned).toHaveBeenCalledTimes(1);
    for (const [i, ms] of CLEANUP_RETRIES_MS.entries()) {
      expect(w.deps.cleanupFailed).not.toHaveBeenCalled();
      timers.advance(ms);
      await tried(i + 2);
    }
    expect(w.deps.cleanupFailed).toHaveBeenCalledExactlyOnceWith('one', 'The agent would not stop.');
    timers.advance(CLEANUP_LATER_MS);
    await tried(CLEANUP_RETRIES_MS.length + 2);
    expect(w.deps.cleanupFailed).toHaveBeenCalledOnce();
    expect((await w.record('one')).cancellationPending).toBe(true);
    failing = false;
    timers.advance(CLEANUP_LATER_MS);
    await until(async () => (await w.record('one')).cancellationPending === undefined, 'the clean-up is over');
  } finally {
    said.mockRestore();
  }
});
