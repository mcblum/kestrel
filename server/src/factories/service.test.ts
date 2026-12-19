// The factories' service: making and changing a factory, default marks, the view with its counts, deleting one with its
// agents and workflows in one transaction (refused while runs of it are under way, naming them), The Nest's refusals,
// and My factory made once for what was made before factories.
import { describe, expect, it } from 'vitest';
import { AgentsBook } from '../agent-book/book.ts';
import { AgentsService } from '../agent-book/service.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { MY_FACTORY_ID, NEST_ID, NEST_REFUSAL } from '@kestrel/agent-contract/shared/account-factories';
import { isRunningNow, newRun } from '@kestrel/agent-contract/shared/workflow-run';
import { WorkflowsBook } from '../workflows/book.ts';
import { Runs } from '../workflows/runs.ts';
import { WorkflowsService } from '../workflows/service.ts';
import { FactoriesBook } from './book.ts';
import { FactoriesService } from './service.ts';

const SHOP = 'example.org/team/shop';
const NOTES = 'example.org/team/notes';
const scopes = async () => [
  { projectId: 'p1', name: 'Shop', keys: [SHOP] },
  { projectId: 'p2', name: 'Notes', keys: [NOTES] },
];
const workflowText = (name: string, project = 'all') => JSON.stringify({ name, project, start: 'build', stages: { build: { does: { role: 'build' }, prompt: 'Build it.', to: [{ stage: 'end' }] } } });
const agentDef = (name: string, role: string, scope = 'all', factory?: string) => ({ name, role, scope, ...(factory ? { factory } : {}), runner: { preset: 'Quick' }, fallbacks: [], servers: [], done: '', run: null });

function setup() {
  const db = memoryPersistence();
  let n = 0;
  const agents = new AgentsService(new AgentsBook(db), () => `a${++n}`);
  const runs = new Runs(db);
  const workflows = new WorkflowsService(new WorkflowsBook(db), runs, async () => ({ roles: (await agents.view()).roles, agents: [] }), () => `w${++n}`);
  const factories = new FactoriesService(new FactoriesBook(db), agents, workflows, scopes, () => `f${++n}`);
  const homes = async () => (await factories.homes()).factories;
  agents.homes = homes;
  workflows.homes = homes;
  return { db, agents, workflows, runs, factories };
}

describe('the factories service', () => {
  it('lists only The Nest on a fresh account, and makes nothing of its own', async () => {
    const { factories } = setup();
    await factories.adopt();
    expect((await factories.view()).factories.map((f) => [f.id, f.builtIn ?? false])).toEqual([[NEST_ID, true]]);
  });

  it('makes and changes a factory, refusing an unknown project, a twin name and The Nest', async () => {
    const { factories } = setup();
    const { id } = await factories.create({ name: 'Shop', projects: [SHOP] });
    await expect(factories.create({ name: 'shop', projects: [] })).rejects.toThrow('There is already a factory called "Shop"');
    await expect(factories.create({ name: 'Other', projects: ['example.org/team/elsewhere'] })).rejects.toThrow(/no project of the account has the repository/);
    await expect(factories.change(NEST_ID, { purpose: 'x' })).rejects.toThrow(NEST_REFUSAL);
    const changed = await factories.change(id, { purpose: 'The shop and its notes.', projects: [SHOP, NOTES] });
    expect(changed).toMatchObject({ name: 'Shop', version: 2, projects: [NOTES, SHOP], defaultFor: [NOTES, SHOP] });
  });

  it('puts an agent or workflow made without naming a factory in the only one, refuses when there are several, and counts them', async () => {
    const { factories, agents, workflows } = setup();
    await expect(agents.create({ def: agentDef('Shop Design', 'design') })).rejects.toThrow(/Make a factory first/);
    const { id } = await factories.create({ name: 'Shop', projects: [SHOP] });
    await agents.create({ def: agentDef('Shop Design', 'design', SHOP) });
    await workflows.save(null, workflowText('Ship'));
    await factories.create({ name: 'Ops', projects: [SHOP] });
    await expect(agents.create({ def: agentDef('Ops Build', 'build') })).rejects.toThrow(/say which, one of/);
    await expect(agents.create({ def: agentDef('Ops Build', 'build', NOTES, id) })).rejects.toThrow(/is not a project of Shop/);
    const shop = (await factories.view()).factories.find((f) => f.id === id)!;
    expect([shop.agents, shop.workflows]).toEqual([1, 1]);
    // A project in two factories with no mark is neither's default until the user marks one.
    expect(shop.defaultFor).toEqual([]);
    await factories.setDefault(SHOP, id);
    expect((await factories.view()).factories.find((f) => f.id === id)!.defaultFor).toEqual([SHOP]);
  });

  it('refuses to take a project out that one of its agents works in', async () => {
    const { factories, agents } = setup();
    const { id } = await factories.create({ name: 'Shop', projects: [SHOP, NOTES] });
    await agents.create({ def: agentDef('Notes Review', 'review', NOTES) });
    await expect(factories.change(id, { projects: [SHOP] })).rejects.toThrow('the agent "Notes Review" (example.org/team/notes) works in');
  });

  it('reads a factory whole: who does each role per project, and where it falls back', async () => {
    const { factories, agents } = setup();
    const { id } = await factories.create({ name: 'Shop', projects: [SHOP, NOTES] });
    await agents.create({ def: agentDef('Shop Design', 'design', SHOP) });
    await agents.create({ def: agentDef('Any Design', 'design') });
    const whole = await factories.factory(id);
    const design = (key: string) => whole.projectRows.find((p) => p.key === key)!.roles.find((r) => r.role === 'design');
    expect(design(SHOP)).toMatchObject({ agent: { name: 'Shop Design' }, from: 'project' });
    expect(design(NOTES)).toMatchObject({ agent: { name: 'Any Design' }, from: 'factory' });
    expect(whole.projectRows.find((p) => p.key === SHOP)!.roles.find((r) => r.role === 'build')).toMatchObject({ agent: null, from: 'preset' });
  });

  it('deletes a factory with its agents and workflows in one write, refused while a run of it is under way, naming it', async () => {
    const { factories, agents, workflows, runs } = setup();
    const { id } = await factories.create({ name: 'Shop', projects: [SHOP] });
    const other = await factories.create({ name: 'Ops', projects: [SHOP] });
    await agents.create({ def: agentDef('Shop Design', 'design', 'all', id) });
    await agents.create({ def: agentDef('Ops Design', 'design', 'all', other.id) });
    const { id: wf } = await workflows.save(null, workflowText('Ship'), id);
    const def = (await workflows.workflow(wf)).def;
    await runs.put(newRun({ id: 'r1', workflow: { id: wf, version: 1, name: 'Ship' }, inFactory: { id, name: 'Shop' }, def, machine: 'local', lead: 's1', project: 'p1', input: { kind: 'session', text: 'Go', session: 's1' } }, 1));
    const d = await factories.deletion(id);
    expect(d.text).toBe('Deleting Shop deletes its agent (Shop Design) and its workflow (Ship) with it. Its projects stay as they are.');
    expect(d.refusal).toMatch(/Shop has a run under way \(Ship \(r1\)\)/);
    await expect(factories.delete(id)).rejects.toThrow(/a run under way/);
    await runs.change('r1', (stored) => ({ write: { ...stored!, state: 'ended' }, answer: undefined }));
    expect(await factories.delete(id)).toEqual({ deleted: id, agents: 1, workflows: 1 });
    expect((await agents.view()).agents.map((a) => a.def.name)).toEqual(['Ops Design']);
    expect((await workflows.view()).workflows.filter((w) => !w.builtIn)).toEqual([]);
    expect((await factories.view()).factories.map((f) => f.name)).toEqual(['Ops', 'The Nest']);
    await expect(factories.deletion(NEST_ID)).rejects.toThrow(NEST_REFUSAL);
  });

  it('counts a paused run under way apart, so a page never calls it running', async () => {
    const { factories, workflows, runs } = setup();
    const { id } = await factories.create({ name: 'Shop', projects: [SHOP] });
    const { id: wf } = await workflows.save(null, workflowText('Ship'), id);
    const def = (await workflows.workflow(wf)).def;
    await runs.put(newRun({ id: 'r1', workflow: { id: wf, version: 1, name: 'Ship' }, inFactory: { id, name: 'Shop' }, def, machine: 'local', lead: 's1', project: 'p1', input: { kind: 'session', text: 'Go', session: 's1' } }, 1));
    const shop = async () => (await factories.view()).factories.find((f) => f.id === id)!.runs;
    expect(await shop()).toEqual({ underWay: 1, running: 1, waiting: 0, paused: 0 });
    await runs.change('r1', (stored) => ({ write: { ...stored!, state: 'paused' }, answer: undefined }));
    expect(await shop()).toEqual({ underWay: 1, running: 0, waiting: 0, paused: 1 });
  });

  it('counts as running exactly the runs the overview lists as running now: not one whose action\'s wait failed', async () => {
    const { factories, workflows, runs } = setup();
    const { id } = await factories.create({ name: 'Shop', projects: [SHOP] });
    const { id: wf } = await workflows.save(null, workflowText('Ship'), id);
    const def = (await workflows.workflow(wf)).def;
    const run = (n: string) => newRun({ id: n, workflow: { id: wf, version: 1, name: 'Ship' }, inFactory: { id, name: 'Shop' }, def, machine: 'local', lead: 's1', project: 'p1', input: { kind: 'session', text: 'Go', session: 's1' } }, 1);
    await runs.put(run('r1'));
    await runs.put({ ...run('r2'), state: 'waiting', wait: { tone: 'failed', line: 'The checks failed.' } });
    await runs.put({ ...run('r3'), state: 'waiting', wait: { tone: 'working', line: 'Waiting for the checks.' } });
    const all = await runs.list();
    expect((await factories.view()).factories.find((f) => f.id === id)!.runs.running).toBe(all.filter(isRunningNow).length);
    expect(all.filter(isRunningNow).map((r) => r.id).sort()).toEqual(['r1', 'r3']);
  });

  it('puts what was made before factories in My factory once, covering every project, and not again once deleted', async () => {
    const { factories, agents } = setup();
    // Written before factories: no factory named, and no factories to check against.
    agents.homes = null;
    await agents.create({ def: agentDef('Old Build', 'build') });
    expect((await agents.view()).agents[0]!.def.factory).toBe(MY_FACTORY_ID);
    await factories.adopt();
    await factories.adopt();
    const mine = (await factories.view()).factories.filter((f) => !f.builtIn);
    expect(mine.map((f) => [f.id, f.name, f.projects, f.agents])).toEqual([[MY_FACTORY_ID, 'My factory', [NOTES, SHOP], 1]]);
    await factories.delete(MY_FACTORY_ID);
    await factories.adopt();
    expect((await factories.view()).factories.map((f) => f.id)).toEqual([NEST_ID]);
  });

  it('moves the inputs a stored workflow named to its factory once, pinned to it, and moving again changes nothing', async () => {
    const { factories, workflows } = setup();
    const { id: shop } = await factories.create({ name: 'Shop', projects: [SHOP] });
    const { id } = await workflows.save(null, workflowText('Nightly', SHOP), shop);
    // A definition written before inputs moved to the factory, as an older Kestrel stored it.
    const text = JSON.stringify({ ...JSON.parse(workflowText('Nightly', SHOP)), inputs: [{ kind: 'session' }, { kind: 'ticket', assigned: true }, { kind: 'hook', id: 'h_0123456789abcdef', dedupe: '/issue/id' }] });
    await workflows.book.change((book) => ({ book: { ...book, [`x|${id}|def`]: [book[`x|${id}|def`]![0] + 1, { version: 1, text }] }, answer: undefined }));
    await factories.moveInputs();
    const moved = await factories.inputs(shop);
    expect(moved.map((i) => [i.name, i.spec.kind, i.pin])).toEqual([['Nightly address', 'hook', { workflow: id, project: SHOP }], ['Nightly tickets', 'ticket', { workflow: id, project: SHOP }]]);
    const stored = (await workflows.book.book())[`x|${id}|def`]![1] as { version: number; text: string };
    expect(stored.version).toBe(1);
    expect(stored.text).not.toContain('inputs');
    const before = await factories.book.book();
    await factories.moveInputs();
    expect(await factories.book.book()).toEqual(before);
    expect((await factories.view()).factories.find((f) => f.id === shop)!.inputs.map((i) => i.words)).toEqual([
      'Nightly address: An incoming address; always goes to Nightly in example.org/team/shop.',
      'Nightly tickets: A ticket in Jira or Linear assigned to you; always goes to Nightly in example.org/team/shop.',
    ]);
  });

  it('keeps inputs per factory, refuses The Nest and a twin name, and pages its arrivals', async () => {
    const { factories, db } = setup();
    const { id: shop } = await factories.create({ name: 'Shop', projects: [SHOP] });
    await expect(factories.saveInput(NEST_ID, null, { name: 'Inbox', spec: { kind: 'ticket', assigned: true } })).rejects.toThrow('The Nest takes no inputs');
    const made = await factories.saveInput(shop, null, { name: 'Tickets', spec: { kind: 'ticket', assigned: true } });
    await expect(factories.saveInput(shop, null, { name: 'tickets', spec: { kind: 'ticket', label: 'bug' } })).rejects.toThrow('already has an input called "Tickets"');
    await factories.saveInput(shop, made.id, { name: 'Assigned tickets', on: false, spec: { kind: 'ticket', assigned: true } });
    expect((await factories.inputs(shop)).map((i) => [i.name, i.on])).toEqual([['Assigned tickets', false]]);
    await factories.removeInput(shop, made.id);
    expect(await factories.inputs(shop)).toEqual([]);
    const { Arrivals } = await import('../workflows/arrivals.ts');
    const arrivals = new Arrivals(db);
    factories.useArrivals(arrivals);
    for (let n = 0; n < 3; n++) {
      await arrivals.change(`a${n}`, () => ({ write: { id: `a${n}`, factory: shop, key: `k${n}`, source: { kind: 'you', name: 'You', input: null, label: 'you' }, text: `Thing ${n}`, data: {}, repository: null, at: n, updatedAt: n, machine: 'local', decision: 'pending', by: null, reason: null, routes: [], runs: [] }, answer: undefined }));
    }
    expect((await factories.view()).arrivals.map((a) => a.firstLine)).toEqual(['Thing 2', 'Thing 1', 'Thing 0']);
    expect(await factories.arrivals(shop, 2)).toMatchObject({ arrivals: [{ id: 'a1' }, { id: 'a0' }], more: false });
  });
});

