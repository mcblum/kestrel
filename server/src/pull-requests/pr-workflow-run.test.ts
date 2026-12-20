// The pull request workflow as a workflow of the built-in workflow (Factories design, section 15, "The pull request
// workflow on the engine"): one started before the change, kept in the old setting, finishes after it; the built-in is
// listed with the account's workflows, with its workflows, and is never changed; and a pull request workflow and an
// ordinary factory workflow of one session go their own ways.
import { describe, expect, it, vi } from 'vitest';
import { Workspace } from '../workspace.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { workflowStepStates, workflowViewRevision, type PRWorkflowChoices } from '@kestrel/agent-contract/shared/pr-workflow';
import { PR_WORKFLOW_ID } from '@kestrel/agent-contract/shared/pr-workflow-definition';
import type { PullRequest } from '@kestrel/agent-contract/shared/details';
import type { Review } from '../shared/worktree-guests.ts';
import type { Persistence } from '../persistence/types.ts';
import { WorkflowsService, BUILT_IN_REFUSAL } from '../workflows/service.ts';
import { WorkflowRunner } from '../workflows/runner.ts';
import { FakeHost } from '../workflows/test-host.ts';
import { workflowTools } from '../workflows/tools.ts';
import { PRWorkflow } from './workflow.ts';
import { FINISHED_WORKFLOWS_KEPT } from './workflow-records.ts';
import type { PRWorkflowRecord } from './pr-runs.ts';

const OLD_SETTING = 'pr-workflows';
const choices: PRWorkflowChoices = { order: 'draft', ci: false, merge: false, pipeline: false, complete: true };
const known = async () => ({ roles: [...BUILT_IN_ROLES], agents: [] });

/** The world a session's workflow acts on: its request, its review, and the calls Kestrel always made for each step. */
function world(workspace: Workspace) {
  let review: Review = { reviewer: 'Reviewer', reviewerId: 'guest', round: 1, rounds: 3, status: 'reviewing' };
  let held = true;
  let pr: PullRequest | undefined = { number: 17, title: 'Change', url: 'https://example.com/pull/17', state: 'draft', checks: 'none', review: 'none' };
  const deps = {
    workspace,
    publish: vi.fn(async (_session: unknown, form: { draft?: boolean }) => {
      pr = { number: 17, title: 'Change', url: 'https://example.com/pull/17', state: form.draft ? 'draft' : 'open', checks: 'none', review: 'none' };
      return { number: 17, host: 'github' as const };
    }),
    ready: vi.fn(async () => {}),
    review: vi.fn(async () => review),
    reviewState: async () => ({ review, held }),
    pullRequest: () => pr,
    autopilot: async () => {},
    complete: vi.fn(async () => ({ changed: ['author'], unpinned: [], askFollowup: false })),
  };
  const reviewDone = () => {
    review = { ...review, status: 'done' };
    held = false;
  };
  return { deps, reviewDone, clearRequest: () => void (pr = undefined) };
}

const addAuthor = (workspace: Workspace) =>
  workspace.addSession({ id: 'author', agent: 'codex', title: 'Change', state: 'done', note: '', worktreePath: null, branch: 'change', startedIn: null, landedIn: null, groupId: null });

/** A record as the old setting kept it: the draft opened, its review under way. */
const reviewing = (id: string): PRWorkflowRecord => ({
  id, choices, index: 1, status: 'needs your input', line: 'Waiting for review', number: 17, host: 'github',
  branch: 'change', form: { title: 'Change', base: 'main', body: '', draft: true },
});
const finished = (id: string): PRWorkflowRecord => ({ ...reviewing(id), index: 4, status: 'working', line: 'Workflow complete' });

describe('a pull request workflow kept before the change', () => {
  it('becomes a workflow of the built-in workflow and finishes after the change', async () => {
    const db = memoryPersistence();
    await db.putSetting(OLD_SETTING, JSON.stringify({ author: [reviewing('old-1')] }));
    const workspace = new Workspace(db);
    await addAuthor(workspace);
    const test = world(workspace);
    const flow = new PRWorkflow(test.deps);
    try {
      expect((await workspace.prWorkflowRecords()).author).toMatchObject({ id: 'old-1', index: 1, status: 'needs your input', number: 17 });
      const run = await workspace.runs.get('old-1');
      expect(run).toMatchObject({ workflow: { id: PR_WORKFLOW_ID }, lead: 'author', at: 'review', state: 'waiting', quiet: true });
      expect(await db.getSetting(OLD_SETTING)).toBeNull();

      test.reviewDone();
      flow.nudge();
      await workspace.background.quiesce();
      expect(test.deps.ready).toHaveBeenCalledTimes(1);
      expect(test.deps.complete).toHaveBeenCalledTimes(1);
      expect(test.deps.publish).not.toHaveBeenCalled();
      expect(workflowStepStates((await workspace.prWorkflowRecords()).author!).map((s) => s.state)).toEqual(['done', 'done', 'done', 'done']);
      expect((await workspace.runs.get('old-1'))?.state).toBe('ended');
    } finally {
      await flow.stop();
    }
  });

  it('is read once: a second reading, or a workflow already there, changes nothing', async () => {
    const db = memoryPersistence();
    const old = JSON.stringify({ author: [reviewing('old-1')] });
    await db.putSetting(OLD_SETTING, old);
    const first = new Workspace(db);
    await first.prWorkflowLists();
    const written = await first.runs.get('old-1');
    // The setting is back (a copy restored from before): the workflow already there is left as it is.
    await db.putSetting(OLD_SETTING, JSON.stringify({ author: [{ ...reviewing('old-1'), index: 0, line: 'Changed meanwhile' }] }));
    const second = new Workspace(db);
    await second.prWorkflowLists();
    expect(await second.runs.get('old-1')).toEqual(written);
    expect(await db.getSetting(OLD_SETTING)).toBeNull();
    expect((await second.runs.list()).filter((w) => w.workflow.id === PR_WORKFLOW_ID)).toHaveLength(1);
  });

  it('keeps the running ones and the newest finished ones, in their order', async () => {
    const db = memoryPersistence();
    const done = Array.from({ length: FINISHED_WORKFLOWS_KEPT + 3 }, (_, n) => finished(`done-${n}`));
    await db.putSetting(OLD_SETTING, JSON.stringify({ author: [...done, reviewing('live')] }));
    const workspace = new Workspace(db);
    const list = (await workspace.prWorkflowLists()).author!;
    expect(list.map((f) => f.id)).toEqual([...done.slice(3).map((f) => f.id), 'live']);
  });

  it('leaves the setting untouched when the workflows holding it cannot be written', async () => {
    const db = memoryPersistence();
    const old = JSON.stringify({ author: [reviewing('old-1')] });
    await db.putSetting(OLD_SETTING, old);
    // Every write of a workflow fails, inside a transaction as outside one.
    const failing = (inner: Persistence): Persistence => new Proxy(inner, {
      get: (target, key) => {
        if (key === 'putRun') return async () => { throw new Error('disk full'); };
        if (key === 'transaction') return <T>(fn: (tx: Persistence) => Promise<T>) => target.transaction((tx) => fn(failing(tx)));
        const value = Reflect.get(target, key) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const workspace = new Workspace(failing(db));
      expect(await workspace.prWorkflowLists()).toEqual({});
      expect(await db.getSetting(OLD_SETTING)).toBe(old);
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
    // The next start reads it.
    expect((await new Workspace(db).prWorkflowLists()).author?.map((f) => f.id)).toEqual(['old-1']);
  });
});

describe('the built-in pull request workflow', () => {
  it('is listed with the account\'s workflows, with its workflows, and is never changed', async () => {
    const workspace = new Workspace(memoryPersistence());
    await addAuthor(workspace);
    const service = new WorkflowsService(workspace.workflows, workspace.runs, known);
    await workspace.setPRWorkflow('author', reviewing('w-1'));
    const view = await service.view();
    const built = view.workflows.find((f) => f.id === PR_WORKFLOW_ID);
    expect(built).toMatchObject({ builtIn: true, by: 'Kestrel', def: { name: 'Pull request workflow' } });
    expect(view.runs.filter((w) => w.workflow.id === PR_WORKFLOW_ID).map((w) => w.id)).toEqual(['w-1']);
    // Its own page reads it whole.
    expect(await service.workflow(PR_WORKFLOW_ID)).toMatchObject({ def: { start: 'draft' }, versions: [] });

    await expect(service.save(PR_WORKFLOW_ID, built!.def)).rejects.toThrow(BUILT_IN_REFUSAL);
    await expect(service.delete(PR_WORKFLOW_ID)).rejects.toThrow(BUILT_IN_REFUSAL);
    await expect(service.save(null, { ...built!.def, name: 'pull request workflow' })).rejects.toThrow(/name/);

    const runner = new WorkflowRunner(service, new FakeHost(), workspace.background);
    const flow = new PRWorkflow({ ...world(workspace).deps, runner });
    const tools = workflowTools('author', { service, runner, suggest: async () => ({ text: '' }), approve: async () => true });
    expect((await tools.workflowPropose({ workflow: PR_WORKFLOW_ID, definition: JSON.stringify(built!.def) })).text).toBe(BUILT_IN_REFUSAL);
    expect((await tools.workflowStart({ workflow: 'Pull request workflow', text: 'Ship it' })).text).toContain('card above the message box');
    await expect(runner.start(PR_WORKFLOW_ID, 'author', 'Ship it')).rejects.toThrow(/card/);
    // Its workflows are the card's: retrying or pausing one from the workflow's page is refused, naming the card.
    await expect(runner.control('w-1', { type: 'retry' })).rejects.toThrow(/card/);
    await expect(runner.control('w-1', { type: 'pause' })).rejects.toThrow(/card/);
    await flow.stop();
    await runner.close();
  });
});

describe('stopping a pull request workflow from Factories', () => {
  const setUp = async () => {
    const workspace = new Workspace(memoryPersistence());
    await addAuthor(workspace);
    const service = new WorkflowsService(workspace.workflows, workspace.runs, known);
    const host = new FakeHost();
    const runner = new WorkflowRunner(service, host, workspace.background);
    const test = world(workspace);
    const cancelOwned = vi.fn(async () => {});
    const flow = new PRWorkflow({ ...test.deps, cancelOwned, runner });
    return { workspace, runner, flow, host, cancelOwned, close: async () => { await flow.stop(); await runner.close(); } };
  };

  it('is the card\'s cancel: the run stops and what it owned is handed back', async () => {
    const t = await setUp();
    try {
      await t.workspace.setPRWorkflow('author', reviewing('w-1'));
      const stopped = await t.runner.control('w-1', { type: 'stop', reason: 'Stopped by you.' });
      expect(stopped).toMatchObject({ state: 'stopped' });
      expect((await t.workspace.prWorkflowRecords()).author).toMatchObject({ id: 'w-1', cancelled: true });
      await t.workspace.background.quiesce();
      expect(t.cancelOwned).toHaveBeenCalled();
      // Stopped already: a second Stop says so.
      await expect(t.runner.control('w-1', { type: 'stop', reason: 'Again' })).rejects.toThrow('not running');
    } finally {
      await t.close();
    }
  });

  it('stops one waiting for its start options, whose card cannot be reached', async () => {
    const t = await setUp();
    try {
      await t.workspace.setPRWorkflow('author', { ...reviewing('w-2'), index: 0, number: undefined, awaitingStart: true, status: 'needs your input', line: 'Choose how to open the pull request.' });
      expect(await t.workspace.runs.get('w-2')).toMatchObject({ state: 'waiting' });
      await t.runner.control('w-2', { type: 'stop', reason: 'Stopped by you.' });
      expect(await t.workspace.runs.get('w-2')).toMatchObject({ state: 'stopped' });
    } finally {
      await t.close();
    }
  });

  it('is refused here for a run another computer runs', async () => {
    const t = await setUp();
    try {
      await t.workspace.setPRWorkflow('author', reviewing('w-3'));
      const run = (await t.workspace.runs.get('w-3'))!;
      await t.workspace.runs.put({ ...run, machine: 'other' });
      await expect(t.runner.control('w-3', { type: 'stop', reason: 'No' })).rejects.toThrow('That run is not on this computer');
    } finally {
      await t.close();
    }
  });
});

describe('a pull request workflow beside an ordinary factory workflow', () => {
  it('goes its own way in the same session, each moved only by its own events', async () => {
    const workspace = new Workspace(memoryPersistence());
    await addAuthor(workspace);
    const host = new FakeHost();
    const service = new WorkflowsService(workspace.workflows, workspace.runs, known);
    let ids = 0;
    const runner = new WorkflowRunner(service, host, workspace.background, () => `f${++ids}`);
    const test = world(workspace);
    test.clearRequest();
    const flow = new PRWorkflow({ ...test.deps, runner });
    const settle = () => workspace.background.quiesce();
    try {
      await service.save(null, {
        name: 'Tidy', start: 'build',
        stages: { build: { does: { role: 'build' }, prompt: 'Tidy it.', retries: 0, to: [{ stage: 'end' }] } },
        limits: { stages: 5, minutes: 60 },
      });
      await runner.start('Tidy', 'author', 'The imports are a mess.');
      await workspace.setPRWorkflow('author', { choices, index: 0, status: 'working', line: '', branch: 'change', form: { title: 'Change', base: 'main', body: '', draft: false } });
      await settle();
      const pr = (await workspace.prWorkflowRecords()).author!;
      // The pull request workflow opened its draft and its review is under way; the other started its build stage.
      expect(test.deps.publish).toHaveBeenCalledTimes(1);
      expect(pr).toMatchObject({ index: 1, status: 'working' });
      expect(workflowViewRevision(pr)).toBeGreaterThan(0);
      expect(host.started).toEqual([expect.objectContaining({ lead: 'author', does: { role: 'build' } })]);
      expect(await workspace.runs.get('f1')).toMatchObject({ at: 'build', state: 'running' });

      // Stopping the ordinary one leaves the pull request workflow where it was.
      host.t += 1_000;
      await runner.control('f1', { type: 'stop', reason: 'Not now' });
      await settle();
      expect((await workspace.prWorkflowRecords()).author).toMatchObject({ id: pr.id, index: 1, status: 'working' });

      // Its review done, the pull request workflow finishes; the stopped one stays stopped, and the session's
      // workflows are still the pull request one alone.
      test.reviewDone();
      flow.nudge();
      await settle();
      expect((await workspace.prWorkflowRecords()).author).toMatchObject({ id: pr.id, index: 4 });
      expect(await workspace.runs.get('f1')).toMatchObject({ state: 'stopped', reason: 'Not now' });
      expect((await workspace.prWorkflowLists()).author!.map((f) => f.id)).toEqual([pr.id]);
      expect(host.told.every((line) => !line.includes('Pull request workflow'))).toBe(true);
    } finally {
      await flow.stop();
      await runner.close();
    }
  });
});
