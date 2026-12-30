// The request actions as stages of any workflow (request-actions.ts; shared/request-actions.ts): a drafted workflow's run
// opens its lead's request, has Autopilot watch and merge it, by the steps the pull request workflow runs, and never
// opens one from a base branch, never acts on a request it does not have, never merges without a merge stage.
import { describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import type { PullRequest } from '@kestrel/agent-contract/core';
import { baseBranchRefusal, noRequestRefusal, requestChoicesOf, requestStepOf, unsupportedAction } from '@kestrel/code-review';
import { parseWorkflow, STORED, WORKFLOW_ACTIONS } from '@kestrel/agent-contract/workflows';
import { STEP_ACTIONS } from '@kestrel/agent-contract/workflows';
import { WorkflowRunner } from '../workflows/runner.ts';
import { WorkflowsService } from '../workflows/service.ts';
import { FakeHost } from '../workflows/test-host.ts';
import { Workspace } from '../workspace.ts';
import { CommitRequired } from './create.ts';
import { NotAllowed } from './step-failure.ts';
import { RequestActions, runMayMerge, runOwnsRequestsOf, RunPublications } from './request-actions.ts';
import { PRActions, type PRActionDeps } from './pr-actions.ts';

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

  it('gives Autopilot the merge only at the merge stage, and the pipeline only where that stage can still come', () => {
    const parsed = parseWorkflow(def(SHIP), STORED);
    if (!parsed.ok) throw new Error(parsed.problem);
    // Watching CI, with a merge stage still to come: Autopilot watches without merging until the run is at the merge.
    expect(requestChoicesOf(parsed.workflow, 'ci')).toMatchObject({ ci: true, merge: false, pipeline: false, complete: false });
    expect(requestChoicesOf(parsed.workflow, 'merge')).toMatchObject({ ci: true, merge: true });
    const { merge: _merge, ...withoutMerge } = SHIP;
    const noMerge = parseWorkflow(def({ ...withoutMerge, ci: { does: { action: 'watch-ci' }, to: [{ stage: 'end' }] } }), STORED);
    if (!noMerge.ok) throw new Error(noMerge.problem);
    expect(requestChoicesOf(noMerge.workflow, 'ci').merge).toBe(false);
  });

  it('marks a run\'s review unattended, so an approving review\'s findings that do not block never hold it', () => {
    const parsed = parseWorkflow(def(SHIP), STORED);
    if (!parsed.ok) throw new Error(parsed.problem);
    expect(requestChoicesOf(parsed.workflow, 'ci').unattended).toBe(true);
  });
});

describe('a request stage stopped or skipped while it prepares, with an always step after it', () => {
  // Nothing carries the step out here, so the run stays live and at the stage, closing, when what was held is let go.
  const after = [{ action: 'notify', channel: 'Kestrel', text: 'Cleaned up.', on: 'always' }];
  const held = () => {
    let began = (): void => undefined;
    let release = (): void => undefined;
    const looking = new Promise<void>((r) => { began = r; });
    const gate = new Promise<void>((r) => { release = r; });
    return { looking, release: () => release(), wait: async () => { began(); await gate; } };
  };
  const cut = async (w: Awaited<ReturnType<typeof world>>, h: ReturnType<typeof held>, stages: Stages, type: 'stop' | 'skip') => {
    const started = w.start(stages, Object.keys(stages)[0]);
    await h.looking;
    await w.runner.control('r1', type === 'stop' ? { type, reason: 'Not now.' } : { type });
    expect(await w.run()).toMatchObject({ state: 'running', closing: { step: 'after-1' } });
    h.release();
    await started;
    await w.settle();
  };

  it.each(['stop', 'skip'] as const)('opens nothing after a %s, held in its preparation or right before the host is written to', async (type) => {
    for (const where of ['prepare', 'allowed'] as const) {
      const w = await world();
      const h = held();
      const wrote = vi.fn();
      if (where === 'prepare') w.deps.prepare.mockImplementation(async () => (await h.wait(), { form: { title: 'Fix the button', body: 'It works now.', base: 'main' }, branch: 'fix' }));
      (w.deps as { publish: unknown }).publish = async (_s: unknown, _form: unknown, _branch: unknown, how: { allowed: () => Promise<boolean> }) => {
        if (where === 'allowed') await h.wait();
        if (!(await how.allowed())) throw new NotAllowed();
        wrote();
        return { number: 7, host: 'github' };
      };
      await cut(w, h, { open: { does: { action: 'open-request' }, after, to: [{ stage: 'end' }] } } as Stages, type);
      expect(wrote, where).not.toHaveBeenCalled();
    }
  });

  it.each(['stop', 'skip'] as const)('turns no Autopilot on after a %s', async (type) => {
    const w = await world({ open: 5 });
    const h = held();
    (w.deps as { openRequest: unknown }).openRequest = async () => (await h.wait(), { number: 5, host: 'github' });
    await cut(w, h, { merge: { does: { action: 'merge-when-green' }, after, to: [{ stage: 'end' }] } } as Stages, type);
    expect(w.autopilot).not.toHaveBeenCalled();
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

  it('repairs a stage that failed with the lead’s own agent, and stops with what was tried only then', async () => {
    const w = await world();
    const sent: string[] = [];
    (w.deps as unknown as PRActionDeps).repair = { send: async (_session, text) => { sent.push(text); }, busy: () => false, minutes: async () => 60 };
    w.publish.mockRejectedValue(new Error('the host says no'));
    await w.start({ open: { does: { action: 'open-request' }, to: [{ stage: 'end' }] } }, 'open');
    for (let i = 0; i < 4; i++) await w.settle();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain('> the host says no');
    expect(await w.run()).toMatchObject({ state: 'stopped', reason: 'the host says no. The agent looked into it twice (its last message says what it found).' });
    // Retry stage begins afresh: nothing of the old repair is left to cut it short.
    expect((await w.run()).data.request).not.toHaveProperty('repair');
    await w.runner.act('r1', { type: 'retry' });
    for (let i = 0; i < 4; i++) await w.settle();
    expect(sent).toHaveLength(4);
  });

  it('goes on by itself when the repair helped', async () => {
    const w = await world();
    (w.deps as unknown as PRActionDeps).repair = { send: async () => undefined, busy: () => false, minutes: async () => 60 };
    w.publish.mockRejectedValueOnce(new Error('the host says no'));
    await w.start({ open: { does: { action: 'open-request' }, to: [{ stage: 'end' }] } }, 'open');
    for (let i = 0; i < 3; i++) await w.settle();
    expect(await w.run()).toMatchObject({ state: 'ended' });
    expect(w.publish).toHaveBeenCalledTimes(2);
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
    // Autopilot watches it without merging: the merge stage has not come yet.
    expect(w.autopilot).toHaveBeenCalledWith('lead', false, false, 7, 'r1');
    expect((await w.run())).toMatchObject({ at: 'ci', state: 'waiting' });
    // Green: on to the merge, where Autopilot is told it may merge, and the stage waits for its merge.
    const ap = (await w.workspace.autopilot('lead'))!;
    await w.workspace.setAutopilot('lead', { ...ap, green: true } as never);
    await w.settle();
    expect(await w.run()).toMatchObject({ at: 'merge' });
    expect(w.autopilot).toHaveBeenLastCalledWith('lead', true, false, 7, 'r1');
    expect((await w.workspace.autopilot('lead'))?.merge).toBe(true);
    w.requests.set(7, { ...w.requests.get(7)!, state: 'merged' });
    w.runner.nudgeActions();
    await w.settle();
    expect(await w.run()).toMatchObject({ state: 'ended' });
  });

  /** The run's reviews, faked: each start is a new reviewer, `finish` ends the current one approving. */
  function reviews(w: Awaited<ReturnType<typeof world>>) {
    let current: { reviewerId: string; reviewer: string; round: number; rounds: number; status: 'reviewing' | 'done'; verdict?: 'clean' } | null = null;
    const started: string[] = [];
    w.deps.review.mockImplementation(async () => {
      current = { reviewerId: `rv${started.length + 1}`, reviewer: 'Critic', round: 1, rounds: 2, status: 'reviewing' };
      started.push(current.reviewerId);
      return current;
    });
    (w.deps as { reviewState: unknown }).reviewState = async () => ({ review: current, held: false });
    // Only the session's review by the reviewer asked about reports; this one left a finding that does not block.
    (w.deps as { reviewReport?: unknown }).reviewReport = (_s: unknown, reviewerId: string) =>
      current?.reviewerId === reviewerId && current.status === 'done' ? `Reviewed by Critic (${reviewerId}): nothing must change.\n\nNot blocking, left for later:\n- Finding 1 (low): Improve the message.` : '';
    const finish = async () => {
      current = { ...current!, status: 'done', verdict: 'clean' };
      w.runner.nudgeActions();
      await w.settle();
    };
    /** Another review of the session, finished, that is not the run's (a manual one by the user). */
    const unrelated = () => { current = { reviewerId: 'manual', reviewer: 'Critic', round: 1, rounds: 2, status: 'done', verdict: 'clean' }; };
    /** Another review of the session, under way, that is not the run's. */
    const unrelatedActive = () => { current = { reviewerId: 'manual', reviewer: 'Critic', round: 1, rounds: 2, status: 'reviewing' }; };
    return { started, finish, unrelated, unrelatedActive };
  }

  it('reports a review stage\'s findings that do not block, puts them in the request, and starts a new reviewer for a later review stage', async () => {
    const w = await world();
    const r = reviews(w);
    await w.start({
      review: { does: { action: 'review' }, to: [{ stage: 'open' }] },
      open: { does: { action: 'open-request' }, to: [{ stage: 'finalreview' }] },
      finalreview: { does: { action: 'review' }, to: [{ stage: 'end' }] },
    }, 'review');
    expect(r.started).toEqual(['rv1']);
    await r.finish();
    expect((await w.run()).history.find((h) => h.stage === 'review')?.summary).toContain('Not blocking, left for later');
    expect(w.publish.mock.calls[0]![1]).toMatchObject({ body: expect.stringContaining('## Review\n\nReviewed by Critic (rv1)') });
    expect(await w.run()).toMatchObject({ at: 'finalreview', state: 'waiting' });
    // The final review is a review of its own: never the first stage's finished one taken for its sign-off.
    expect(r.started).toEqual(['rv1', 'rv2']);
    expect((await w.run()).data.request).toMatchObject({ reviewerId: 'rv2' });
    await r.finish();
    expect(await w.run()).toMatchObject({ state: 'ended' });
  });

  it('starts a new reviewer when a loop through a build comes back to the same review stage', async () => {
    const w = await world();
    const r = reviews(w);
    await w.start({
      review: { does: { action: 'review' }, to: [{ stage: 'build' }] },
      build: { does: { role: 'build' }, prompt: 'Fix it and commit.', to: [{ stage: 'review', when: 'Again' }, { stage: 'end', when: 'Done' }] },
    }, 'review');
    await r.finish();
    expect(await w.run()).toMatchObject({ at: 'build' });
    await w.runner.report('s1', { outcome: 'done', to: 'review', headline: 'Changed', summary: 'Changed the code.' });
    w.runner.turnEnded('s1', null);
    await w.settle();
    // Back at the review: the changed code gets a reviewer of its own, never the first visit's finished sign-off.
    expect(await w.run()).toMatchObject({ at: 'review', state: 'waiting' });
    expect(r.started).toEqual(['rv1', 'rv2']);
  });

  it('never puts another review of the session in the request it opens', async () => {
    const w = await world();
    const r = reviews(w);
    r.unrelated();
    await w.start({ open: { does: { action: 'open-request' }, to: [{ stage: 'end' }] } }, 'open');
    expect(w.publish.mock.calls[0]![1]).toMatchObject({ body: 'It works now.' });
  });

  it('holds the merge through a final review after green checks, and lets Autopilot merge only at the merge stage', async () => {
    const w = await world();
    const r = reviews(w);
    w.requests.set(7, { number: 7, title: 'Fix', url: 'https://example.com/pull/7', state: 'open', checks: 'passing', review: 'none' });
    await w.start({
      open: { does: { action: 'open-request' }, to: [{ stage: 'ci' }] },
      ci: { does: { action: 'watch-ci' }, to: [{ stage: 'finalreview' }] },
      finalreview: { does: { action: 'review' }, to: [{ stage: 'merge' }] },
      merge: { does: { action: 'merge-when-green' }, to: [{ stage: 'end' }] },
    }, 'open');
    w.requests.set(7, { ...w.requests.get(7)!, checks: 'passing' });
    const ap = (await w.workspace.autopilot('lead'))!;
    await w.workspace.setAutopilot('lead', { ...ap, green: true } as never);
    await w.settle();
    // Green, at the final review: Autopilot was told to watch only, so it cannot merge before the review signs off.
    expect(await w.run()).toMatchObject({ at: 'finalreview' });
    expect((await w.workspace.autopilot('lead'))?.merge).toBe(false);
    expect(w.autopilot).toHaveBeenCalledTimes(1);
    await r.finish();
    expect(await w.run()).toMatchObject({ at: 'merge' });
    expect(w.autopilot).toHaveBeenLastCalledWith('lead', true, false, 7, 'r1');
  });

  it('starts a new reviewer on a later visit kept in the old form, never adopting another review as a retry', async () => {
    const w = await world();
    const r = reviews(w);
    await w.start({
      review: { does: { action: 'review' }, to: [{ stage: 'build' }] },
      build: { does: { role: 'build' }, prompt: 'Fix it and commit.', to: [{ stage: 'review', when: 'Again' }, { stage: 'end', when: 'Done' }] },
    }, 'review');
    await r.finish();
    // Kept before visits were recorded, its first visit done on try 2; meanwhile a review not the run's is under way.
    const at = await w.run();
    await w.workspace.runs.put({ ...at, data: { ...at.data, request: { attempt: 'review:2', reviewerId: 'rv1' } } });
    r.unrelatedActive();
    await w.runner.report('s1', { outcome: 'done', to: 'review', headline: 'Changed', summary: 'Changed the code.' });
    w.runner.turnEnded('s1', null);
    await w.settle();
    expect(await w.run()).toMatchObject({ at: 'review' });
    expect((await w.run()).data.request).toMatchObject({ reviewerId: 'rv2' });
    expect(r.started).toEqual(['rv1', 'rv2']);
  });

  it('lets a run\'s Autopilot merge only while the run is at its merge stage', async () => {
    const w = await world();
    await w.start(SHIP);
    const run = await w.run();
    expect(run.at).toBe('ci');
    expect(runMayMerge(run)).toBe(false);
    expect(runMayMerge({ ...run, at: 'merge' })).toBe(true);
    expect(runMayMerge({ ...run, at: 'merge', state: 'stopped' })).toBe(false);
    // Stopped or skipped with steps after the stage still to run: the run is live and at the merge, its work over.
    expect(runMayMerge({ ...run, at: 'merge', closing: { stage: 'merge', attempt: 'merge:1:1', result: 'stopped', summary: '', endedAt: 1, to: null, step: null } as never })).toBe(false);
    // Autopilot nobody's run turned on is not held here.
    expect(runMayMerge(null)).toBe(true);
  });

  it('holds a link seen while a run publishes until the host answers, and claims only the request the host named', async () => {
    const w = await world();
    const publications = new RunPublications();
    const held: Promise<boolean>[] = [];
    const elsewhere: Promise<boolean>[] = [];
    w.publish.mockImplementation(async () => {
      // Seen during the push, on the branch being pushed: the run's own #7, and #8 opened by hand or already there.
      held.push(publications.owns('lead', { number: 7, host: 'github', branch: 'fix' }), publications.owns('lead', { number: 8, host: 'github', branch: 'fix' }));
      elsewhere.push(publications.owns('lead', { number: 9, host: 'github', branch: 'other' }));
      w.requests.set(7, { number: 7, title: 'Fix', url: 'https://example.com/pull/7', state: 'open', checks: 'none', review: 'none' });
      return { number: 7, host: 'github' as const };
    });
    (w.deps as { publications?: unknown }).publications = publications;
    await w.start({ open: { does: { action: 'open-request' }, to: [{ stage: 'end' }] } }, 'open');
    expect(await Promise.all(held)).toEqual([true, false]);
    expect(await Promise.all(elsewhere)).toEqual([false]);
    // Kept now: the publication is over, and the run's own record answers from here on.
    expect(await publications.owns('lead', { number: 7, host: 'github', branch: 'fix' })).toBe(false);
  });

  it('offers a link held during a publication that failed', async () => {
    const publications = new RunPublications();
    publications.begin('lead', 'fix');
    const held = publications.owns('lead', { number: 8, host: 'github', branch: 'fix' });
    publications.end('lead');
    expect(await held).toBe(false);
  });

  it('lets a run waiting for its target-branch pipeline merge only the repair request Autopilot opened for it', async () => {
    const w = await world();
    await w.start(SHIP);
    const run = await w.run();
    const watching = { ...run, at: 'merge', data: { request: { number: 7, host: 'github', autopilotRun: 'ap-7' } } };
    const pipeline = parseWorkflow(def({ ...SHIP, merge: { does: { action: 'merge-when-green' }, to: [{ stage: 'pipeline' }] }, pipeline: { does: { action: 'watch-base-pipeline' }, to: [{ stage: 'end' }] } }), STORED);
    if (!pipeline.ok) throw new Error(pipeline.problem);
    const atPipeline = { ...watching, def: pipeline.workflow, at: 'pipeline' };
    const repair = { repairOf: 'ap-7', number: 11 };
    expect(runMayMerge(atPipeline, repair, 11)).toBe(true);
    // Not the repair's request, not a repair of this run, or the run's own request again: held.
    expect(runMayMerge(atPipeline, repair, 12)).toBe(false);
    expect(runMayMerge(atPipeline, { repairOf: 'someone-else', number: 11 }, 11)).toBe(false);
    expect(runMayMerge(atPipeline, { repairOf: 'ap-7', number: 7 }, 7)).toBe(false);
    expect(runMayMerge({ ...atPipeline, state: 'stopped' }, repair, 11)).toBe(false);
    expect(runMayMerge({ ...atPipeline, at: 'ci' }, repair, 11)).toBe(false);
  });

  it('says a request is the run\'s only when it is the one the run keeps', async () => {
    const w = await world();
    await w.start(SHIP);
    const run = await w.run();
    const runs = [run];
    expect(run.data.request).toMatchObject({ number: 7, published: true });
    expect(runOwnsRequestsOf(runs, 'lead', { number: 7, host: 'github' })).toBe(true);
    // The same number kept without the run having opened it (looked up for a stage): not the run's.
    expect(runOwnsRequestsOf([{ ...run, data: { request: { number: 7, host: 'github' } } }], 'lead', { number: 7, host: 'github' })).toBe(false);
    // Another request on the same session, opened by hand: offered as usual.
    expect(runOwnsRequestsOf(runs, 'lead', { number: 8, host: 'github' })).toBe(false);
    expect(runOwnsRequestsOf(runs, 'someone else', { number: 7, host: 'github' })).toBe(false);
    expect(runOwnsRequestsOf([{ ...run, state: 'ended' }], 'lead', { number: 7, host: 'github' })).toBe(false);
    // At its open stage with nothing published yet (paused, or waiting for a commit): a request seen is not the run's.
    expect(runOwnsRequestsOf([{ ...run, at: 'open', data: {} }], 'lead', { number: 9, host: 'github' })).toBe(false);
    expect(runOwnsRequestsOf([{ ...run, at: 'build', data: {} }], 'lead', { number: 9, host: 'github' })).toBe(false);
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
    // Found for the stage, not opened by the run: acted on, but a link seen later is still offered to the session.
    const found = await adopted.run();
    expect(found.state).toBe('waiting');
    expect(found.data.request).toMatchObject({ number: 12, host: 'github' });
    expect(found.data.request).not.toHaveProperty('published');
    expect(runOwnsRequestsOf([found], 'lead', { number: 12, host: 'github' })).toBe(false);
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
