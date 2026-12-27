// Which computer a box of a plan runs on: the set the user chose for the plan or the box, and never another.
import { afterEach, expect, it, vi } from 'vitest';
import { Refused, type Project } from '@kestrel/agent-contract/core';
import type { MachineStatus } from '@kestrel/agent-contract/connect';
import type { PlanProposal } from '@kestrel/factories';
import type { ElsewherePort } from '../delegate-elsewhere/port.ts';
import { startMayHaveHappened } from '@kestrel/agent-contract/delegation';
import { PlanComputers } from './plan-computers.ts';
import { FOLLOWUP_STAYS_HERE } from './plan-places.ts';
import { keyOf, ask, confirm, planDesk, repo, reviewed, rowOf, saved, settle, type PlanDesk } from './plan-test-support.ts';

const ME = { id: 'me', name: 'Laptop' };
const open: PlanDesk[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of open.splice(0)) d.service.close();
});

const step = (name: string, more: Partial<PlanProposal['tracks'][number]['steps'][number]> = {}) => ({ name, by: 'session', items: [name], ...more });
const beside = (...names: string[]): PlanProposal => ({ tracks: names.map((n) => ({ steps: [step(n)] })) });
const load = (cpu: number, more: Partial<MachineStatus> = {}): MachineStatus => ({ load: { v: 1, cpu, cores: 8, load1: null, memTotal: 100, memAvailable: 50 }, at: Date.now(), live: true, ...more }) as MachineStatus;

/** A desk on an account with other computers that clone its project. `down`: the ones that do not answer. */
async function on(others: string[], d: PlanDesk = planDesk()) {
  open.push(d);
  const shop = await repo(d, 'Shop');
  const machines = others.map((id) => ({ id, name: `Computer ${id}` }));
  const down = new Set<string>();
  const loads = new Map<string, MachineStatus | null>();
  const here: { load: MachineStatus | null; keptOff: string[] } = { load: null, keptOff: [] };
  const choices = (project: Project) => ({ allowed: true, agents: ['claude'], providers: [{ agent: 'claude', models: [] }], missing: [], projects: [{ id: 'clone', name: project.name, clone: { of: [project.id] } }], start: { agent: 'claude' } });
  d.runtime.elsewhere = { here: () => ME, computers: () => machines, ask: async () => ({ ok: false, reached: false, reason: 'no' }), keptOff: () => here.keptOff, loads: () => loads, loadHere: () => here.load } as unknown as ElsewherePort;
  vi.spyOn(d.workspace.accountOffers, 'view').mockImplementation(async () => Object.fromEntries(machines.map((m) => [m.id, { offers: choices(shop), at: 1 }])) as never);
  const perform = d.runtime.held.perform.bind(d.runtime.held);
  vi.spyOn(d.runtime.held, 'perform').mockImplementation((async (op: never, args: never, to?: { at?: string }) => {
    if (op !== 'session.startChoices') return perform(op, args, to as never);
    if (down.has(to!.at!)) throw new Refused(`Computer ${to!.at} is asleep.`);
    return choices(shop);
  }) as never);
  const sent: [string, string][] = [];
  const start = vi.spyOn(d.runtime.delegation, 'startPlanned').mockImplementation(async (_parent, w) => {
    await w.validate();
    sent.push([w.title, w.machine?.id ?? ME.id]);
    await w.linked(w.id);
  });
  const planned = async (items: string[], proposal: PlanProposal) => {
    const id = await saved(d, items, shop.id);
    await reviewed(d, id, proposal);
    return id;
  };
  const box = async (id: string, name: string) => Object.values((await rowOf(d, id)).plan!.boxes).find((b) => b.name === name)!;
  /** Later than any answer that is used again. */
  let ahead = 0;
  const later = async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + (ahead += 6000));
    await d.runs.engine.run();
    clock.mockRestore();
    await settle(d);
  };
  return { d, shop, down, loads, here, sent, start, planned, box, later };
}

it('may use every computer that takes the work, until the user chooses, and says nothing of computers on an account of one', async () => {
  const w = await on(['n1', 'n2', 'n3']);
  w.down.add('n2');
  const id = await w.planned(['Schema'], beside('Schema'));
  expect((await rowOf(w.d, id)).plan!.computers).toEqual(['me', 'n1', 'n3']);
  const alone = await on([]);
  const other = await alone.planned(['Schema'], beside('Schema'));
  expect((await rowOf(alone.d, other)).plan).not.toHaveProperty('computers');
  await confirm(alone.d, other);
  expect(alone.sent).toEqual([['Schema', 'me']]);
});

it('spreads what runs side by side over the set, the least busy first, and never uses one outside it', async () => {
  const w = await on(['n1', 'n2', 'n3']);
  w.loads.set('n1', load(0.6)).set('n2', load(0.1)).set('n3', load(0));
  const id = await w.planned(['A1', 'B1', 'C1', 'D1'], beside('A1', 'B1', 'C1', 'D1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1', 'n2'] });
  await confirm(w.d, id);
  expect(w.sent).toEqual([['A1', 'n2'], ['B1', 'n1'], ['C1', 'n2'], ['D1', 'n1']]);
  expect((await rowOf(w.d, id)).plan!.work[(await w.box(id, 'A1')).id]).toMatchObject([{ machine: 'n2', state: 'started' }]);
});

it('sends the Build choice to another computer as the account’s preset, and falls back when its agent is not there', async () => {
  const w = await on(['n1']);
  const preset = (id: string, agent: 'claude' | 'codex') => ({ id, name: id, agent, model: `${id}-model`, effort: 'high', fast: false });
  const who = await w.d.runtime.whoDoesWhat.current();
  await w.d.runtime.whoDoesWhat.set({ ...who, presets: [preset('first', 'codex'), preset('second', 'claude')], roles: { ...who.roles, build: 'first' }, fallbacks: { ...who.fallbacks, build: ['second'] } });
  const id = await w.planned(['A1'], beside('A1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1'] });
  await confirm(w.d, id);
  expect(w.start.mock.calls[0]![1]).toMatchObject({ machine: { id: 'n1' }, agent: 'claude', picked: { model: 'second-model', effort: 'high', presetId: 'second' } });
});

it('gives the next steps to other computers once one refused a start, and Try again too', async () => {
  const w = await on(['n1', 'n2']);
  w.loads.set('n1', load(0)).set('n2', load(0.5));
  const took = w.start.getMockImplementation()!;
  w.start.mockImplementation(async (parent, work) => {
    if (work.machine?.id === 'n1') throw new Refused('Computer n1 has no git key of its own yet.');
    return took(parent, work);
  });
  const id = await w.planned(['A1', 'B1', 'C1'], beside('A1', 'B1', 'C1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1', 'n2'] });
  await confirm(w.d, id);
  const { id: refused } = await w.box(id, 'A1');
  expect((await rowOf(w.d, id)).plan!.work[refused]).toMatchObject([{ machine: 'n1', state: 'refused' }]);
  expect(w.sent).toEqual([['B1', 'n2'], ['C1', 'n2']]);
  await ask(w.d, id, { do: 'retry', box: refused });
  await settle(w.d);
  expect(w.sent.at(-1)).toEqual(['A1', 'n2']);
});

it('spreads the steps again once refusals on every computer were tried again', async () => {
  const w = await on(['n1', 'n2', 'n3']);
  const took = w.start.getMockImplementation()!;
  w.start.mockImplementation(async () => { throw new Refused('The repository did not answer.'); });
  const id = await w.planned(['A1', 'B1', 'C1'], beside('A1', 'B1', 'C1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1', 'n2', 'n3'] });
  await confirm(w.d, id);
  w.start.mockImplementation(took);
  for (const name of ['A1', 'B1', 'C1']) await ask(w.d, id, { do: 'retry', box: (await w.box(id, name)).id });
  await settle(w.d);
  expect(w.sent.map(([name]) => name)).toEqual(['A1', 'B1', 'C1']);
  expect(new Set(w.sent.map(([, at]) => at)).size).toBeGreaterThan(1);
});

it('gives a full computer work only when every other one is full, and does not trust a silent one', async () => {
  const w = await on(['n1', 'n2']);
  w.loads.set('n1', load(0.97)).set('n2', load(0.3));
  const id = await w.planned(['A1', 'B1'], beside('A1', 'B1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1', 'n2'] });
  await confirm(w.d, id);
  expect(w.sent.map(([, at]) => at)).toEqual(['n2', 'n2']);
});

it('waits for a computer of the set that is away, says why, and starts when it is back', async () => {
  const w = await on(['n1', 'n2']);
  const id = await w.planned(['A1'], beside('A1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1'] });
  w.down.add('n1');
  await w.later();
  await confirm(w.d, id);
  const { id: box } = await w.box(id, 'A1');
  await w.later();
  expect(w.sent).toEqual([]);
  expect((await rowOf(w.d, id)).plan).toMatchObject({ holds: { [box]: 'Computer n1 is asleep.' }, work: {} });
  // Another pass with nothing new keeps waiting, and writes nothing more.
  const before = JSON.stringify((await rowOf(w.d, id)).plan);
  await w.later();
  expect(w.sent).toEqual([]);
  expect(JSON.stringify((await rowOf(w.d, id)).plan)).toBe(before);
  w.down.clear();
  await w.later();
  expect(w.sent).toEqual([['A1', 'n1']]);
  expect((await rowOf(w.d, id)).plan!.holds ?? {}).toEqual({});
});

it('starts a waiting box elsewhere once the user chooses another computer', async () => {
  const w = await on(['n1', 'n2']);
  w.down.add('n1');
  const id = await w.planned(['A1'], beside('A1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1'] });
  await confirm(w.d, id);
  expect(w.sent).toEqual([]);
  await ask(w.d, id, { do: 'computers', computers: ['n1', 'n2'] });
  await settle(w.d);
  expect(w.sent).toEqual([['A1', 'n2']]);
});

it('goes to another of the set when the one picked stops taking work, and asks again of one that may have started it', async () => {
  const w = await on(['n1', 'n2']);
  w.loads.set('n1', load(0)).set('n2', load(0.5));
  const id = await w.planned(['A1'], beside('A1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1', 'n2'] });
  w.start.mockImplementationOnce(async () => {
    w.down.add('n1');
    throw new Refused('The link went away.');
  });
  await confirm(w.d, id);
  const { id: box } = await w.box(id, 'A1');
  // It may be at work there, so no second session starts on the other one.
  expect(w.sent).toEqual([]);
  const [first] = (await rowOf(w.d, id)).plan!.work[box]!;
  expect(first).toMatchObject({ state: 'starting', machine: 'n1', why: 'Computer n1 has not answered yet.' });
  w.down.clear();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
  await w.d.runs.engine.run();
  clock.mockRestore();
  expect(w.sent).toEqual([['A1', 'n1']]);
  expect((await rowOf(w.d, id)).plan!.work[box]).toMatchObject([{ id: first!.id, state: 'started' }]);
});

it('keeps a box to computers of its own, whatever the plan’s are changed to, until it follows the plan again', async () => {
  const w = await on(['n1', 'n2', 'n3']);
  const id = await w.planned(['A1', 'B1'], beside('A1', 'B1'));
  const own = (await w.box(id, 'A1')).id;
  await ask(w.d, id, { do: 'box', box: own, set: { machines: ['n3'] } });
  await ask(w.d, id, { do: 'computers', computers: ['n2'] });
  expect((await w.box(id, 'A1')).machines).toEqual(['n3']);
  expect(await w.box(id, 'B1')).not.toHaveProperty('machines');
  await confirm(w.d, id);
  expect(w.sent).toEqual([['A1', 'n3'], ['B1', 'n2']]);
  const next = await w.planned(['C1'], beside('C1'));
  const box = (await w.box(next, 'C1')).id;
  await ask(w.d, next, { do: 'box', box, set: { machines: ['n3'] } });
  await ask(w.d, next, { do: 'box', box, set: { machines: null } });
  expect(await w.box(next, 'C1')).not.toHaveProperty('machines');
  await expect(ask(w.d, next, { do: 'box', box, set: { machines: [] } })).rejects.toThrow('at least one computer');
  await expect(ask(w.d, next, { do: 'computers', computers: ['stranger'] })).rejects.toThrow('cannot take work');
});

it('tries again where the work is, and elsewhere only when the user takes that computer out', async () => {
  const w = await on(['n1', 'n2']);
  w.loads.set('n1', load(0)).set('n2', load(0.5));
  const id = await w.planned(['A1'], beside('A1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1', 'n2'] });
  await confirm(w.d, id);
  const { id: box } = await w.box(id, 'A1');
  const again = async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 200_000);
    await ask(w.d, id, { do: 'retry', box });
    clock.mockRestore();
    await settle(w.d);
  };
  w.loads.set('n1', load(0.95)).set('n2', load(0));
  await again();
  expect(w.sent.map(([, at]) => at)).toEqual(['n1', 'n1']);
  await ask(w.d, id, { do: 'computers', computers: ['n2'] });
  await again();
  expect(w.sent.map(([, at]) => at)).toEqual(['n1', 'n1', 'n2']);
});

it('does not confirm work none of its computers could ever do: a project kept off, or no project at all', async () => {
  const w = await on(['n1']);
  const id = await w.planned(['A1'], beside('A1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1'] });
  w.here.keptOff = [w.shop.id];
  await expect(confirm(w.d, id)).rejects.toThrow('None of the computers chosen for “A1”');
  w.here.keptOff = [];
  await ask(w.d, id, { do: 'box', box: (await w.box(id, 'A1')).id, set: { project: null } });
  await expect(confirm(w.d, id)).rejects.toThrow('work with no project');
  await ask(w.d, id, { do: 'computers', computers: ['me', 'n1'] });
  await confirm(w.d, id);
  expect(w.sent).toEqual([['A1', 'me']]);
});

it('goes on from the box above where its work is, though another computer does less', async () => {
  const w = await on(['n1', 'n2']);
  w.loads.set('n1', load(0)).set('n2', load(0.4));
  const id = await w.planned(['A1', 'B1'], { tracks: [{ steps: [step('A1'), step('B1')] }] });
  await ask(w.d, id, { do: 'computers', computers: ['n1', 'n2'] });
  await confirm(w.d, id);
  w.loads.set('n1', load(0.7)).set('n2', load(0));
  await w.d.service.saveManual(id, { item: 0, checked: true });
  await settle(w.d);
  expect(w.sent).toEqual([['A1', 'n1'], ['B1', 'n1']]);
});

it('keeps the limit for the whole run, not for each computer', async () => {
  const w = await on(['n1', 'n2']);
  const room = vi.spyOn(w.d.runtime.delegation, 'planRoom').mockImplementation(async () => (w.sent.length >= 1 ? 'Full.' : null));
  const id = await w.planned(['A1', 'B1'], beside('A1', 'B1'));
  await confirm(w.d, id);
  expect(w.sent).toHaveLength(1);
  expect((await rowOf(w.d, id)).plan!.holds ?? {}).toEqual({});
  room.mockRestore();
});

it('sends nothing to a computer taken out of the set while its start was being made ready', async () => {
  const w = await on(['n1', 'n2']);
  w.loads.set('n1', load(0)).set('n2', load(0.5));
  const id = await w.planned(['A1'], beside('A1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1'] });
  const original = PlanComputers.prototype.place;
  vi.spyOn(PlanComputers.prototype, 'place').mockImplementationOnce(async function (this: PlanComputers, p) {
    const picked = await original.call(this, p);
    await w.d.service.plan(id, (plan) => plan && { ...plan, computers: ['n2'] });
    return picked;
  });
  await confirm(w.d, id);
  await settle(w.d);
  await w.later();
  expect(w.sent).toEqual([['A1', 'n2']]);
});

it('makes the computer a phone chose for the run the plan’s only one', async () => {
  const w = await on(['n1', 'n2']);
  const id = await saved(w.d, ['A1'], w.shop.id);
  await reviewed(w.d, id, beside('A1'), { machine: 'n2' });
  expect((await rowOf(w.d, id)).plan!.computers).toEqual(['n2']);
});

/** The user's edit of what a list is about, its items as they are. */
const describeAs = async (d: PlanDesk, id: string, description: string) => {
  const { title, items, description: was } = await rowOf(d, id);
  const outline = items.map(({ text, depth, checked, context, launchKey, launchedSessionId, agentCompletion }) => ({ text, checked, ...(depth ? { depth } : {}), ...(context ? { context } : {}), ...(launchKey ? { launchKey } : {}), ...(launchedSessionId ? { launchedSessionId } : {}), ...(agentCompletion ? { agentCompletion } : {}) }));
  await d.service.saveManual(id, { original: { title, items: outline, ...(was ? { description: was } : {}) }, edit: { title, description, items: items.map(({ text, checked }) => ({ text, checked })) }, itemOrigins: items.map((_, i) => i) });
};

it('sends nothing to another computer once the list came to hold a key, and goes on when the key is out', async () => {
  const w = await on(['n1']);
  const id = await w.planned(['A1', 'B1'], { tracks: [{ steps: [step('A1'), step('B1')] }] });
  await ask(w.d, id, { do: 'computers', computers: ['n1'] });
  await confirm(w.d, id);
  const describe = (description: string) => describeAs(w.d, id, description);
  await describe(`Use ${'ghp_'}${'a1B2'.repeat(9)}`);
  await w.d.service.saveManual(id, { item: 0, checked: true });
  await settle(w.d);
  expect(w.sent).toEqual([['A1', 'n1']]);
  const { id: box } = await w.box(id, 'B1');
  expect((await rowOf(w.d, id)).plan!.holds).toEqual({ [box]: FOLLOWUP_STAYS_HERE });
  await describe('Use the vault.');
  await settle(w.d);
  await w.later();
  expect(w.sent).toEqual([['A1', 'n1'], ['B1', 'n1']]);
});

it.each([false, true])('takes a start back when the list may not go there any more (left half started: %s)', async (left) => {
  const w = await on(['n1']);
  const id = await w.planned(['A1'], beside('A1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1'] });
  let keptOff = false;
  w.d.runtime.connectKeptOff = () => keptOff;
  const took = w.start.getMockImplementation()!;
  w.start.mockImplementationOnce(async (parent, work) => {
    if (left) throw new Refused(startMayHaveHappened('Computer n1'));
    keptOff = true;
    return took(parent, work);
  });
  await confirm(w.d, id);
  const { id: box } = await w.box(id, 'A1');
  if (left) {
    expect((await rowOf(w.d, id)).plan!.work[box]).toMatchObject([{ state: 'starting' }]);
    keptOff = true;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    await w.d.runs.engine.run();
    clock.mockRestore();
    expect(w.start).toHaveBeenCalledTimes(1);
    expect((await rowOf(w.d, id)).plan!.work[box]).toMatchObject([{ state: 'starting', why: FOLLOWUP_STAYS_HERE }]);
  } else expect((await rowOf(w.d, id)).plan).toMatchObject({ holds: { [box]: FOLLOWUP_STAYS_HERE } });
  expect(w.sent).toEqual([]);
});

it('starts nothing on another computer once the box goes back to the one that runs the list', async () => {
  const w = await on(['n1']);
  const id = await w.planned(['A1'], beside('A1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1'] });
  const original = PlanComputers.prototype.place;
  vi.spyOn(PlanComputers.prototype, 'place').mockImplementationOnce(async function (this: PlanComputers, p) {
    const picked = await original.call(this, p);
    await w.d.service.plan(id, (plan) => {
      const { computers: _computers, ...rest } = plan!;
      return rest;
    });
    return picked;
  });
  await confirm(w.d, id);
  await w.later();
  expect(w.sent).toEqual([['A1', 'me']]);
});

it('gives a worker the words of its own item, though the list was put in another order while a computer was picked', async () => {
  const w = await on(['n1']);
  const id = await w.planned(['A1', 'B1'], { tracks: [{ steps: [step('A1'), step('B1')] }] });
  await ask(w.d, id, { do: 'computers', computers: ['n1'] });
  const original = PlanComputers.prototype.place;
  vi.spyOn(PlanComputers.prototype, 'place').mockImplementationOnce(async function (this: PlanComputers, p) {
    const picked = await original.call(this, p);
    const { title, items } = await rowOf(w.d, id);
    const bare = items.map(({ text, checked, launchKey }) => ({ text, checked, ...(launchKey ? { launchKey } : {}) }));
    await w.d.service.saveManual(id, { original: { title, items: bare }, edit: { title, items: [{ text: 'New', checked: false }, { text: 'B1', checked: false }, { text: 'A1', checked: false }] }, itemOrigins: [null, 1, 0] });
    return picked;
  });
  await confirm(w.d, id);
  expect(w.sent).toEqual([['A1', 'n1']]);
  const { brief } = w.start.mock.calls[0]![1];
  expect(brief).toContain(`Item key: "${keyOf(await rowOf(w.d, id), 'A1')}"`);
  // A computer on an older Kestrel takes only numbers there, and is told how to give the right one.
  expect(brief).toMatch(/takes only a number, call followup_read/);
  expect(brief).toContain('A1');
  expect(brief).not.toContain('B1');
});

it('never sends a key that was in the list only while a step was reserved', async () => {
  const w = await on(['n1']);
  const id = await w.planned(['A1'], beside('A1'));
  await ask(w.d, id, { do: 'computers', computers: ['n1'] });
  const key = `${'ghp_'}${'a1B2'.repeat(9)}`;
  const took = w.start.getMockImplementation()!;
  /** What went past the last look, so what the other computer is sent. */
  const briefs: string[] = [];
  w.start.mockImplementation(async (parent, work) => {
    await took(parent, work);
    briefs.push(work.brief);
  });
  const original = PlanComputers.prototype.place;
  vi.spyOn(PlanComputers.prototype, 'place').mockImplementationOnce(async function (this: PlanComputers, p) {
    const picked = await original.call(this, p);
    await describeAs(w.d, id, `Use ${key}`);
    return picked;
  });
  // Reserved with the key in it: the user takes it out before the last look.
  const write = w.d.service.plan.bind(w.d.service);
  let cleaned = false;
  vi.spyOn(w.d.service, 'plan').mockImplementation(async (list, change) => {
    const answer = await write(list, change);
    if (!cleaned && answer && Object.values(answer.work).flat().some((t) => t.state === 'starting')) {
      cleaned = true;
      await describeAs(w.d, id, 'Use the vault.');
    }
    return answer;
  });
  await confirm(w.d, id);
  await w.later();
  expect(cleaned).toBe(true);
  expect(briefs).toHaveLength(1);
  expect(briefs[0]).not.toContain(key);
  expect(w.sent).toEqual([['A1', 'n1']]);
});
