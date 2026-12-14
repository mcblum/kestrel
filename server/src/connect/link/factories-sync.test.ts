// The factories' book between two real desks of one account (agents-sync.ts's factories part, through the Connect
// module and the fake service): a factory made on the laptop is on the Mac mini, edits to different fields made on both
// at once both stand, a deletion reaches the other, and a factory whose every project is kept off Kestrel Connect stays
// on the laptop while one with only some kept off travels without naming them.
import { afterEach, expect, it, vi } from 'vitest';
import { AgentsService } from '../../agent-book/service.ts';
import { FactoriesService } from '../../factories/service.ts';
import { WorkflowsService } from '../../workflows/service.ts';
import { account, closeDesks, type Desk } from './two-desks.ts';

afterEach(closeDesks);

const SHOP = 'example.org/team/shop';
const NOTES = 'example.org/team/notes';
const PRIVATE = 'example.org/team/private';

function factoriesOn(desk: Desk): FactoriesService {
  const agents = new AgentsService(desk.workspace.agents);
  const workflows = new WorkflowsService(desk.workspace.workflows, desk.workspace.runs, async () => ({ roles: (await agents.view()).roles, agents: [] }));
  const scopes = async () => [{ projectId: 'shop', name: 'Shop', keys: [SHOP] }, { projectId: 'notes', name: 'Notes', keys: [NOTES] }, { projectId: 'private', name: 'Private', keys: [PRIVATE] }];
  const service = new FactoriesService(desk.workspace.factories, agents, workflows, scopes);
  service.machine = () => desk.id();
  return service;
}

const own = async (service: FactoriesService) => (await service.view()).factories.filter((f) => !f.builtIn);

it('carries a factory to the other desk, keeps both desks’ edits to different fields, and carries its deletion', async () => {
  const { laptop, mini } = await account({}, { agents: true });
  const exchange = async () => {
    await laptop.desk.agents!.run();
    await mini.desk.agents!.run();
    await laptop.desk.agents!.run();
  };
  const here = factoriesOn(laptop);
  const there = factoriesOn(mini);

  const { id } = await here.create({ name: 'Shop', purpose: 'The shop.', projects: [SHOP] });
  await here.setDefault(SHOP, id);
  await exchange();
  expect((await own(there)).map((f) => [f.id, f.name, f.projects, f.defaultFor])).toEqual([[id, 'Shop', [SHOP], [SHOP]]]);

  // Both change a different field before either hears of the other's.
  await Promise.all([here.change(id, { purpose: 'The shop and its storefront.' }), there.change(id, { context: 'Prices are in cents.' })]);
  await exchange();
  for (const side of [here, there]) expect((await own(side))[0]).toMatchObject({ purpose: 'The shop and its storefront.', context: 'Prices are in cents.' });

  await there.delete(id);
  await exchange();
  expect(await own(here)).toEqual([]);
});

it('keeps a factory whose every project is kept off at home, and sends one with some kept off without naming them', async () => {
  const { laptop, mini, quiesce } = await account({}, { agents: true });
  await laptop.workspace.addProject({ id: 'private', name: 'Private', path: '/repos/private', isGit: false });
  // The project's repository, as a git project with a remote would have it.
  vi.spyOn(laptop.workspace.repos, 'ofProject').mockImplementation(async (project) => (project.id === 'private' ? [PRIVATE] : []));
  await laptop.desk.setHeld({ keptOff: ['private'] });
  await quiesce();
  const here = factoriesOn(laptop);
  await here.create({ name: 'Hidden', projects: [PRIVATE] });
  await here.create({ name: 'Mixed', projects: [SHOP, PRIVATE] });
  await laptop.desk.agents!.run();
  await mini.desk.agents!.run();
  const there = await own(factoriesOn(mini));
  expect(there.map((f) => [f.name, f.projects])).toEqual([['Mixed', [SHOP]]]);
  expect((await own(here)).map((f) => f.name).sort()).toEqual(['Hidden', 'Mixed']);
});

it('carries a factory’s inputs, never one pinned to a kept-off project, and the arrivals one desk took, never a kept-off one', async () => {
  const { laptop, mini, quiesce } = await account({}, { agents: true });
  await laptop.workspace.addProject({ id: 'private', name: 'Private', path: '/repos/private', isGit: false });
  vi.spyOn(laptop.workspace.repos, 'ofProject').mockImplementation(async (project) => (project.id === 'private' ? [PRIVATE] : []));
  await laptop.desk.setHeld({ keptOff: ['private'] });
  await quiesce();
  const here = factoriesOn(laptop);
  const { id } = await here.create({ name: 'Mixed', projects: [SHOP, PRIVATE] });
  const shopWork = await new WorkflowsService(laptop.workspace.workflows, laptop.workspace.runs, async () => ({ roles: (await new AgentsService(laptop.workspace.agents).view()).roles, agents: [] }))
    .save(null, { name: 'Shop work', project: 'all', start: 'a', stages: { a: { does: { role: 'build' }, prompt: 'Do it.', to: [{ stage: 'end' }] } } }, id);
  await here.saveInput(id, null, { name: 'Shop tickets', spec: { kind: 'ticket', assigned: true }, pin: { workflow: shopWork.id, project: SHOP } });
  await here.saveInput(id, null, { name: 'Private tickets', spec: { kind: 'ticket', label: 'private' }, pin: { workflow: shopWork.id, project: PRIVATE } });
  const arrival = (key: string, project: string) => ({
    id: `a-${key}`, factory: id, key, source: { kind: 'ticket' as const, name: 'Shop tickets', input: null, label: `Jira ${key}` }, text: `${key}: checkout fails`, data: {},
    repository: null, at: 1, updatedAt: 1, machine: 'local', decision: 'pinned' as const, by: 'input' as const, reason: null, routes: [{ workflow: shopWork.id, workflowName: 'Shop work', project }], runs: [],
  });
  await laptop.workspace.arrivals.change('a-APP-1', () => ({ write: arrival('APP-1', SHOP), answer: undefined }));
  await laptop.workspace.arrivals.change('a-SEC-1', () => ({ write: arrival('SEC-1', PRIVATE), answer: undefined }));
  await laptop.desk.agents!.run();
  await mini.desk.agents!.run();
  expect((await factoriesOn(mini).inputs(id)).map((i) => i.name)).toEqual(['Shop tickets']);
  expect((await mini.workspace.arrivals.list()).map((a) => [a.key, a.machine])).toEqual([['APP-1', laptop.id()]]);
  expect((await laptop.workspace.arrivals.list()).map((a) => a.key).sort()).toEqual(['APP-1', 'SEC-1']);
});
