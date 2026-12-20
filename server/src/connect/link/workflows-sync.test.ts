// The workflows' book and the run records between two real desks of one account (agents-sync.ts's workflows and
// runs parts, through the Connect module and the fake service): a definition made on the laptop is on the Mac mini,
// a run the laptop runs is read on the Mac mini and refused for control there, and a workflow for a project kept
// off Kestrel Connect stays on the laptop.
import { afterEach, expect, it } from 'vitest';
import { Background } from '../../background/registry.ts';
import { WorkflowRunner } from '../../workflows/runner.ts';
import { WorkflowsService } from '../../workflows/service.ts';
import { FakeHost } from '../../workflows/test-host.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { unseenFailures, runSeenRef } from '../../shared/run-failures.ts';
import { workflowSeenKey } from '@kestrel/agent-contract/shared/account-seen';
import { account, closeDesks, laptopWindow, type Desk } from './two-desks.ts';

afterEach(closeDesks);

const known = async () => ({ roles: [...BUILT_IN_ROLES], agents: [] });

const SHIP = {
  name: 'Ship it',
  stages: {
    build: { does: { role: 'build' }, prompt: 'Build it.', to: [{ stage: 'decide' }] },
    decide: { does: { gate: true }, prompt: 'Ship?', to: [{ stage: 'end', when: 'Yes' }] },
  },
};

/** A desk's workflows and a runner whose computer is that desk. */
function workflowsOn(desk: Desk) {
  const service = new WorkflowsService(desk.workspace.workflows, desk.workspace.runs, known);
  service.machine = () => desk.id();
  const host = new FakeHost();
  host.machine = () => desk.id();
  host.leadOf = async () => ({ project: 'shop', repositories: [] });
  const background = new Background();
  const runner = new WorkflowRunner(service, host, background, () => 'w1');
  return { service, runner, host, settle: () => background.quiesce() };
}

it('carries a definition and a run to the other desk, which reads the run and is refused its control', async () => {
  const { laptop, mini } = await account({}, { agents: true });
  const exchange = async () => {
    await laptop.desk.agents!.run();
    await mini.desk.agents!.run();
    await laptop.desk.agents!.run();
  };
  const here = workflowsOn(laptop);
  const there = workflowsOn(mini);

  const { id } = await here.service.save(null, SHIP);
  await exchange();
  // The built-in pull request workflow is in every copy's code, so it is listed on both and never travels.
  expect((await there.service.view()).workflows.filter((f) => !f.builtIn).map((f) => [f.id, f.def.name, f.version])).toEqual([[id, 'Ship it', 1]]);

  await here.runner.start('Ship it', 'lead', 'The cart is empty.');
  await here.settle();
  await exchange();
  const read = await mini.workspace.runs.get('w1');
  expect(read).toMatchObject({ machine: laptop.id(), workflow: { id, name: 'Ship it' }, at: 'build' });
  await expect(there.runner.control('w1', { type: 'pause' })).rejects.toThrow(/That run is not on this computer, so it was not changed here/);
  // Paused where it runs, and the other desk reads that too.
  here.host.t += 1_000;
  await here.runner.control('w1', { type: 'pause' });
  await exchange();
  expect((await mini.workspace.runs.get('w1'))?.state).toBe('paused');
});

it('keeps a workflow for a project kept off Kestrel Connect on its own computer', async () => {
  const { laptop, mini, quiesce } = await account({}, { agents: true });
  await laptop.workspace.addProject({ id: 'private', name: 'Private', path: '/repos/private', isGit: false });
  await laptop.desk.setHeld({ keptOff: ['private'] });
  await quiesce();
  const here = workflowsOn(laptop);
  await here.service.save(null, { ...SHIP, name: 'Open', project: 'all' });
  await here.service.save(null, { ...SHIP, name: 'Hidden', project: 'private' });
  await laptop.desk.agents!.run();
  await mini.desk.agents!.run();
  const own = (view: { workflows: { builtIn?: true; def: { name: string } }[] }) => view.workflows.filter((f) => !f.builtIn).map((f) => f.def.name).sort();
  expect(own(await workflowsOn(mini).service.view())).toEqual(['Open']);
  expect(own(await here.service.view())).toEqual(['Hidden', 'Open']);
});

it('shares acknowledgements both ways after the lead is gone, only for shared runs', async () => {
  const { laptop, mini, quiesce } = await account({}, { agents: true });
  await laptop.workspace.addProject({ id: 'private', name: 'Private', path: '/repos/private', isGit: false });
  await laptop.desk.setHeld({ keptOff: ['private'] });
  await quiesce();
  const here = workflowsOn(laptop);
  await here.service.save(null, SHIP);
  await here.runner.start('Ship it', 'gone', 'Build it.');
  await here.settle();
  const run = (await laptop.workspace.runs.get('w1'))!;
  const failed = { ...run, at: null, state: 'ended' as const, endedAs: 'failed' as const, endedAt: run.updatedAt + 1, updatedAt: run.updatedAt + 1 };
  const hidden = { ...failed, id: 'private-run', project: 'private' };
  await laptop.workspace.runs.put(failed);
  await laptop.workspace.runs.put({ ...failed, id: 'w2' });
  await laptop.workspace.runs.put(hidden);
  await laptop.desk.agents!.run();
  await mini.desk.agents!.run();
  const unseen = async (desk: Desk) => unseenFailures(await desk.workspace.runs.list(), await desk.workspace.seen.view()).map(r => r.id).sort();
  expect(await unseen(mini)).toEqual(['w1', 'w2']);
  const acknowledge = async (from: Desk, to: Desk, runs: string[]) => {
    expect((await (await laptopWindow(from, true)).post('/api/seen', { runs })).status).toBe(200);
    await from.desk.seen!.run();
    await to.desk.seen!.run();
  };
  await acknowledge(laptop, mini, ['w1', hidden.id]);
  expect(await unseen(mini)).toEqual(['w2']);
  expect((await mini.workspace.seen.view())[workflowSeenKey(runSeenRef(hidden)!)]).toBeUndefined();
  await acknowledge(mini, laptop, ['w2']);
  expect(await unseen(laptop)).toEqual([]);
});
