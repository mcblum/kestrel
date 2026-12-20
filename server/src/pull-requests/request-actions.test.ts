// The request actions as stages of any workflow (request-actions.ts; shared/request-actions.ts): a drafted workflow's run
// opens its lead's request, has Autopilot watch and merge it, by the steps the pull request workflow runs, and never
// opens one from a base branch, never acts on a request it does not have, never merges without a merge stage.
import { describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import type { PullRequest } from '@kestrel/agent-contract/shared/details';
import { baseBranchRefusal, noRequestRefusal, requestChoicesOf, requestStepOf, unsupportedAction } from '../shared/request-actions.ts';
import { parseWorkflow, STORED, WORKFLOW_ACTIONS } from '@kestrel/agent-contract/shared/workflow';
import { STEP_ACTIONS } from '@kestrel/agent-contract/shared/workflow-steps';
import { WorkflowRunner } from '../workflows/runner.ts';
import { WorkflowsService } from '../workflows/service.ts';
import { FakeHost } from '../workflows/test-host.ts';
import { Workspace } from '../workspace.ts';
import { CommitRequired } from './create.ts';
import { RequestActions } from './request-actions.ts';
import { PRActions } from './pr-actions.ts';

const known = async () => ({ roles: [...BUILT_IN_ROLES], agents: [] });
type Stages = Record<string, { does: Record<string, unknown>; prompt?: string; to: { stage: string; when?: string; on?: string }[] }>;
const def = (stages: Stages, start = 'build') => ({ name: 'Ship a fix', start, stages, limits: { stages: 20, minutes: 600 } });
const SHIP: Stages = {
  build: { does: { role: 'build' }, prompt: 'Fix it and commit.', to: [{ stage: 'open' }] },
  open: { does: { action: 'open-request' }, to: [{ stage: 'ci' }] },
  ci: { does: { action: 'watch-ci' }, to: [{ stage: 'merge' }] },
  merge: { does: { action: 'merge-when-green' }, to: [{ stage: 'end' }] },
};

async function world(opts: { branch?: string; open?: number | null } = {}) {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addSession({ id: 'lead', agent: 'claude', title: 'Lead', state: 'done', note: '', worktreePath: null, branch: opts.branch ?? 'fix', startedIn: null, landedIn: null, groupId: null });
  const host = new FakeHost();
  const service = new WorkflowsService(workspace.workflows, workspace.runs, known);
  let ids = 0;
  const runner = new WorkflowRunner(service, host, workspace.background, () => `r${++ids}`);
  const requests = new Map<number, PullRequest>();
  if (opts.open) requests.set(opts.open, { number: opts.open, title: 'Open', url: 'https://example.com/pull/1', state: 'open', checks: 'none', review: 'none' });
  const publish = vi.fn(async (_s: unknown, form: { draft: boolean }) => {
    requests.set(7, { number: 7, title: 'Fix', url: 'https://example.com/pull/7', state: form.draft ? 'draft' : 'open', checks: 'none', review: 'none' });
    return { number: 7, host: 'github' as const };
  });
  const autopilot = vi.fn(async (id: string, merge: boolean, watch: boolean, number: number) => {
    await workspace.setAutopilot(id, { runId: `ap-${number}`, number, merge, watch, watchMinutes: 10, rounds: 0, maxRounds: 2, roundMinutes: 10, handled: [] });
    return `ap-${number}`;
  });
  const deps = {
    workspace, publish, ready: vi.fn(async () => {}), review: vi.fn(), reviewState: async () => ({ review: null, held: false }),
    pullRequest: (_id: string, number: number) => requests.get(number), autopilot, complete: vi.fn(async () => ({ changed: ['lead'], unpinned: [], askFollowup: false })),
    askToCommit: vi.fn(async (_session: unknown) => {}),
    prepare: vi.fn(async () => ({ form: { title: 'Fix the button', body: 'It works now.', base: 'main' }, branch: opts.branch ?? 'fix' })),
    openRequest: async () => (opts.open ? { number: opts.open, host: 'github' as const } : null),
  };
  runner.useActions(new PRActions(deps));
  runner.useActions(new RequestActions(deps));
  const settle = async () => {
    await runner.actionsNow();
    await workspace.background.quiesce();
  };
  const run = async () => (await service.runs.get('r1'))!;
  const start = async (stages: Stages, first = 'build') => {
    const saved = await service.save(null, def(stages, first));
    await runner.start(saved.id, 'lead', 'The button does nothing.');
    await settle();
    if (first === 'build') {
      await runner.report('s1', { outcome: 'done', to: 'open', headline: 'Stage reported', summary: 'Fixed and committed.' });
      runner.turnEnded('s1', null);
      await settle();
    }
  };
  return { workspace, runner, requests, publish, autopilot, deps, settle, run, start };
}

describe('which actions are carried out, and as which step', () => {
  it('maps every request action to its step of the pull request workflow, and leaves out only the pre-made steps', () => {
    expect(WORKFLOW_ACTIONS.filter((a) => requestStepOf(a) === null).sort()).toEqual([...STEP_ACTIONS].sort());
    expect(requestStepOf('open-draft')).toBe('draft');
    expect(requestStepOf('watch-base-pipeline')).toBe('pipeline');
  });

  it('gives Autopilot the merge and the pipeline only where those stages can still come', () => {
    const parsed = parseWorkflow(def(SHIP), STORED);
    if (!parsed.ok) throw new Error(parsed.problem);
    expect(requestChoicesOf(parsed.workflow, 'ci')).toMatchObject({ ci: true, merge: true, pipeline: false, complete: false });
    const { merge: _merge, ...withoutMerge } = SHIP;
    const noMerge = parseWorkflow(def({ ...withoutMerge, ci: { does: { action: 'watch-ci' }, to: [{ stage: 'end' }] } }), STORED);
    if (!noMerge.ok) throw new Error(noMerge.problem);
    expect(requestChoicesOf(noMerge.workflow, 'ci').merge).toBe(false);
  });
});

describe('a drafted workflow\'s run', () => {
  it('asks the branch owner to commit and opens once the same stage is ready', async () => {
    const w = await world();
    w.deps.prepare.mockRejectedValueOnce(new CommitRequired('The run has uncommitted changes.'));
    await w.start({ open: { does: { action: 'open-request' }, to: [{ stage: 'end' }] } }, 'open');
    await w.settle();
    expect(w.deps.askToCommit).toHaveBeenCalledOnce();
    expect(w.deps.askToCommit.mock.calls[0]![0]).toMatchObject({ id: 'lead' });
    expect(w.publish).toHaveBeenCalledOnce();
    expect(await w.run()).toMatchObject({ state: 'ended' });
  });

  it('stops with the reason when the commit turn leaves the branch without any commits', async () => {
    const w = await world();
    w.deps.prepare.mockRejectedValue(new CommitRequired('Nothing is committed.'));
    await w.start({ open: { does: { action: 'open-request' }, to: [{ stage: 'end' }] } }, 'open');
    await w.settle();
    expect(w.deps.askToCommit).toHaveBeenCalledTimes(2);
    expect(w.publish).not.toHaveBeenCalled();
    expect(await w.run()).toMatchObject({ state: 'stopped', at: 'open', reason: expect.stringContaining('Nothing is committed.') });
    w.deps.prepare.mockResolvedValue({ form: { title: 'Fix the button', body: 'It works now.', base: 'main' }, branch: 'fix' });
    await w.runner.control('r1', { type: 'retry' });
    await w.settle();
    expect(w.publish).toHaveBeenCalledOnce();
    expect(await w.run()).toMatchObject({ state: 'ended', stages: { open: { tries: 1 } } });
  });

  it('opens its lead\'s request from the prepared form, has Autopilot watch and merge it, and ends when it merged', async () => {
    const w = await world();
    await w.start(SHIP);
    expect(w.publish).toHaveBeenCalledOnce();
    expect(w.publish.mock.calls[0]![1]).toEqual({ title: 'Fix the button', body: 'It works now.', base: 'main', draft: false });
    expect((await w.run()).data.request).toMatchObject({ number: 7, host: 'github', branch: 'fix' });
    // Autopilot watches it, merging: a merge stage comes after.
    expect(w.autopilot).toHaveBeenCalledWith('lead', true, false, 7, 'r1');
    expect((await w.run())).toMatchObject({ at: 'ci', state: 'waiting' });
    // Green: on to the merge, which waits for Autopilot's merge.
    const ap = (await w.workspace.autopilot('lead'))!;
    await w.workspace.setAutopilot('lead', { ...ap, green: true } as never);
    await w.settle();
    expect(await w.run()).toMatchObject({ at: 'merge' });
    w.requests.set(7, { ...w.requests.get(7)!, state: 'merged' });
    w.runner.nudgeActions();
    await w.settle();
    expect(await w.run()).toMatchObject({ state: 'ended' });
  });

  it('watches checks without merging when no merge stage follows', async () => {
    const w = await world();
    await w.start({ build: SHIP.build!, open: { does: { action: 'open-draft' }, to: [{ stage: 'ready' }] }, ready: { does: { action: 'mark-ready' }, to: [{ stage: 'ci' }] }, ci: { does: { action: 'watch-ci' }, to: [{ stage: 'end' }] } });
    expect(w.publish.mock.calls[0]![1]).toMatchObject({ draft: true });
    expect(w.deps.ready).toHaveBeenCalledOnce();
    expect(w.autopilot).toHaveBeenCalledWith('lead', false, false, 7, 'r1');
  });

  it('never opens a request from the base branch', async () => {
    const w = await world({ branch: 'main' });
    await w.start(SHIP);
    expect(w.publish).not.toHaveBeenCalled();
    expect(await w.run()).toMatchObject({ state: 'stopped', reason: baseBranchRefusal('main') });
  });

  it('takes the branch\'s open request for a step that acts on one, and stops when there is none', async () => {
    const adopted = await world({ open: 12 });
    await adopted.start({ ci: { does: { action: 'watch-ci' }, to: [{ stage: 'end' }] } }, 'ci');
    expect(adopted.autopilot).toHaveBeenCalledWith('lead', false, false, 12, 'r1');
    const none = await world();
    await none.start({ ci: { does: { action: 'watch-ci' }, to: [{ stage: 'end' }] } }, 'ci');
    expect(none.autopilot).not.toHaveBeenCalled();
    expect(await none.run()).toMatchObject({ state: 'stopped', reason: noRequestRefusal('ci') });
  });

  it('stops at an action no module here carries out, with the reason', async () => {
    // The pre-made steps' module (workflows/step-actions.ts) is the server's, not this world's.
    const w = await world();
    await w.start({ move: { does: { action: 'propose-ticket-move', to: 'in-review' }, to: [{ stage: 'end' }] } }, 'move');
    expect(await w.run()).toMatchObject({ state: 'stopped', reason: unsupportedAction('move', 'propose-ticket-move') });
  });
});
