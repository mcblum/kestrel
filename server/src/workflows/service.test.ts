// The workflows' service as the workflow's page reads it: the view carries each workflow's last 30 days, worked out with
// the view; two kept versions are compared as a diff; restoring an earlier one saves it as the next version.
import { describe, expect, it, vi } from 'vitest';
import { Background } from '../background/registry.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import type { AccountComputers } from '@kestrel/agent-contract/computers';
import { workflowText } from '@kestrel/agent-contract/workflows';
import { WorkflowsBook } from './book.ts';
import { workflowsRoute } from './routes.ts';
import { WorkflowRunner } from './runner.ts';
import { WorkflowsService } from './service.ts';
import { workflowListText, workflowProposalKind, workflowReadText, workflowTools, type WorkflowProposal } from './tools.ts';
import { FakeHost } from './test-host.ts';
import { Runs } from './runs.ts';

const known = async () => ({ roles: [...BUILT_IN_ROLES], agents: [] });
const def = (retries: number) => JSON.stringify({ name: 'Ship', start: 'build', stages: { build: { does: { role: 'build' }, prompt: 'Build it.', retries, to: [{ stage: 'decide' }] }, decide: { does: { gate: true }, prompt: 'Ship it?', to: [{ stage: 'end', when: 'Approve.' }, { stage: 'build', when: 'Again.' }] } } });

function setup() {
  const db = memoryPersistence();
  const host = new FakeHost();
  const service = new WorkflowsService(new WorkflowsBook(db, () => host.t), new Runs(db), known);
  service.now = () => host.t;
  const runner = new WorkflowRunner(service, host, new Background(), () => 'w1');
  return { service, runner, host };
}

describe('the workflows service for the workflow page', () => {
  it('counts waits at the gate in the view', async () => {
    const { service, runner, host } = setup();
    const { id } = await service.save(null, def(1));
    await runner.start(id, 'lead', 'Work');
    await runner.report('s1', { outcome: 'done', to: 'decide', headline: 'Stage reported', summary: 'Built.', evidence: [] });
    await runner.turnEnded('s1', null);
    await runner.control('w1', { type: 'answer', stage: 'decide', to: 'build' });
    host.t += 1000;
    const view = await service.view();
    expect(view.workflows[0]!.lately.waits).toEqual({ decide: 1 });
  });

  it('gives the diff between two kept versions, refuses one not kept, and restores an earlier one as a new version', async () => {
    const { service, runner } = setup();
    const { id } = await service.save(null, def(1));
    await service.save(id, def(3));
    const body = async () => ({});
    const answer = await workflowsRoute(['api', 'workflows', id, 'diff', '1', '2'], 'GET', body, service, runner);
    expect((answer!.body as { diff: string }).diff).toContain('-      "retries": 1,');
    expect((answer!.body as { diff: string }).diff).toContain('+      "retries": 3,');
    await expect(service.diff(id, 1, 9)).rejects.toThrow('Version 9 of "Ship" is not kept.');
    const first = (await service.workflow(id)).versions.find((v) => v.version === 1)!;
    expect(await service.save(id, workflowText(first.workflow))).toEqual({ id, version: 3 });
    await expect(service.save(id, workflowText(first.workflow))).rejects.toThrow('That is version 3 as it is');
  });

  it('publishes the next version through PUT, retains the run version, and reports refusal paths', async () => {
    const { service, runner } = setup();
    const { id } = await service.save(null, def(1));
    const run = await runner.start(id, 'lead', 'Work');
    const broken = JSON.parse(def(2));
    broken.stages.build.to[0].stage = 'missing';
    await expect(workflowsRoute(['api', 'workflows', id], 'PUT', async () => ({ def: JSON.stringify(broken) }), service, runner))
      .rejects.toMatchObject({ field: 'stages.build.to[0].stage', message: expect.stringContaining('there is no stage "missing"') });
    expect(await workflowsRoute(['api', 'workflows', id], 'PUT', async () => ({ def: def(2) }), service, runner))
      .toEqual({ status: 200, body: { id, version: 2 } });
    expect(run.workflow.version).toBe(1);
    expect((await service.workflow(id)).version).toBe(2);
  });

  it('carries every control of a run to the computer that runs it, Stop and the rest alike', async () => {
    const { service, runner } = setup();
    const controlRun = vi.fn(async (id: string, event: unknown) => ({ id, event }));
    const route = (control: string, body: Record<string, unknown> = {}) => workflowsRoute(['api', 'runs', 'w9', control], 'POST', async () => body, service, runner, controlRun);
    expect(await route('stop')).toEqual({ status: 200, body: { id: 'w9', event: { type: 'stop', reason: 'Stopped by you.' } } });
    expect(await route('skip', { to: 'open' })).toEqual({ status: 200, body: { id: 'w9', event: { type: 'skip', to: 'open' } } });
    for (const control of ['retry', 'pause', 'resume']) await route(control);
    await route('answer', { stage: 'approve', to: 'execute', revision: 'rev-1' });
    await route('options', { answers: { operation: 'inspect' } });
    expect(controlRun.mock.calls.map(([, event]) => (event as { type: string }).type)).toEqual(['stop', 'skip', 'retry', 'pause', 'resume', 'answer', 'options']);
    expect(controlRun.mock.calls[5]![1]).toEqual({ type: 'answer', stage: 'approve', to: 'execute', card: { revision: 'rev-1' } });
    expect(await route('nonsense')).toBeNull();
  });
});

describe('the computers a workflow runs on', () => {
  const STUDIO = '0b9d6d0e-6c1e-4b8e-9a37-1f0d2c3b4a5e';
  const WORKER = '1c8e7f1f-7d2f-4c9f-8b48-2e1c3d4b5a6f';
  const account = (studio: string, worker: string | null = 'Worker'): AccountComputers => ({ state: 'read', here: STUDIO, computers: [{ id: STUDIO, name: studio }, ...(worker ? [{ id: WORKER, name: worker }] : [])] });
  const on = (computers: string[], retries = 1) => JSON.stringify({ ...JSON.parse(def(retries)), on: computers });

  it('are named when it is saved and kept by id, an unknown or doubled name refused with what to write', async () => {
    const { service } = setup();
    service.computers = () => account('Studio');
    const { id } = await service.save(null, on(['worker', 'Studio']));
    expect((await service.workflow(id)).def.on).toEqual([WORKER, STUDIO]);
    await expect(service.save(null, on(['Attic']))).rejects.toThrow('on[0]: There is no computer "Attic" in your account. The computers are: Studio, Worker.');
    service.computers = () => account('Worker');
    await expect(service.save(null, on(['Worker']))).rejects.toThrow('More than one computer has that name');
  });

  it('are the same workflow after a rename: nothing to save, and no new version', async () => {
    const { service } = setup();
    service.computers = () => account('Studio');
    const { id } = await service.save(null, on(['Studio']));
    service.computers = () => account('Study');
    const read = workflowReadText(await service.workflow(id), [], service.computers());
    expect(read).toContain('"Study"');
    expect(read).not.toContain(STUDIO);
    await expect(service.save(id, on(['Study']))).rejects.toThrow('nothing changed');
    const list = workflowListText((await service.view()).workflows, [], service.computers());
    expect(list).toContain('; runs on Study;');
    expect(list).not.toContain(STUDIO);
    expect((await service.view()).computers).toEqual(service.computers());
  });

  it('may be restored from an earlier version whose computer is gone, and a new one may not name it', async () => {
    const { service } = setup();
    service.computers = () => account('Studio');
    const { id } = await service.save(null, on(['Worker']));
    await service.save(id, on(['Studio']));
    service.computers = () => account('Studio', null);
    const { diff } = await service.diff(id, 1, 2);
    expect(diff).toContain('+    "Studio"');
    const first = (await service.workflow(id)).versions[0]!.workflow;
    await service.save(id, workflowText(first));
    expect((await service.workflow(id)).def.on).toEqual([WORKER]);
    await expect(service.save(null, JSON.stringify({ ...first, name: 'Another' }))).rejects.toThrow('That computer is not in your account.');
  });

  it('are shown by name on a proposal, and saved as the computers they were then', async () => {
    const { service, runner } = setup();
    service.computers = () => account('Studio');
    const { id } = await service.save(null, on(['Studio']));
    let shown: WorkflowProposal | null = null;
    const tools = workflowTools('s1', { service, runner, approve: async () => true, suggest: async (_id, args) => { shown = args.proposal as WorkflowProposal; return { text: '' }; } });
    expect((await tools.workflowPropose({ workflow: id, definition: on(['Studio']) })).text).toContain('nothing changed');
    await tools.workflowPropose({ workflow: id, definition: on(['Studio', 'Worker'], 2) });
    expect(JSON.parse(shown!.text).on).toEqual(['Studio', 'Worker']);
    // The two swap names before it is pressed.
    service.computers = () => account('Worker', 'Studio');
    const kind = workflowProposalKind({ save: (...args) => service.save(...args) });
    await kind.press({} as never, { payload: { proposal: shown } } as never, 'save');
    expect((await service.workflow(id)).def.on).toEqual([STUDIO, WORKER]);
  });
});
