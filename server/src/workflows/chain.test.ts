// One workflow starting another (shared/workflow-chain.ts, workflows/chain.ts, `WorkflowRunner.startChained`): the stage
// is checked when it is saved (a target in the factory, not itself, no way round, its literal answers), and at run time
// the other run starts led by the same lead with this run's what-came-in, the stage waits for it or hands over, a stopped
// one fails the stage, and the chain's depth is bounded. A workflow others start is not deleted, nor changed so their
// answers no longer fit.
import { beforeEach, describe, expect, it } from 'vitest';
import { Background } from '../background/registry.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { chainedInVisit, parseWorkflow, workflowStep, workflowText, type KnownWorkflow, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { CHAIN_DEPTH_MAX, chainTooDeep, OUTSIDE_GATE } from '@kestrel/agent-contract/workflows';
import type { AccountFactory } from '@kestrel/agent-contract/factories';
import { WorkflowsBook } from './book.ts';
import { ChainActions } from './chain.ts';
import { WorkflowRunner } from './runner.ts';
import { FakeHost } from './test-host.ts';
import { WorkflowsService } from './service.ts';
import { Runs } from './runs.ts';

const roles = [...BUILT_IN_ROLES];
const known = async () => ({ roles, agents: [] });
const FACTORY = 'F1';
const factories = [{ id: FACTORY, name: 'App', projects: ['example.com/app'] }] as unknown as AccountFactory[];

const fix = (options?: unknown) => ({
  name: 'Fix',
  ...(options ? { options } : {}),
  start: 'ok',
  stages: { ok: { does: { gate: true }, prompt: 'Done?', to: [{ stage: 'end', when: 'Yes' }] } },
});
const triage = (call: Record<string, unknown>, retries = 0) => ({
  name: 'Triage',
  start: 'hand',
  stages: { hand: { does: { workflow: 'Fix', ...call }, prompt: 'Fix what triage found.', retries, to: [{ stage: 'end', when: 'Fixed', on: 'pass' }] } },
});

describe('a workflow stage, as it is read', () => {
  const others: KnownWorkflow[] = [
    { id: 'w-fix', name: 'Fix', options: [{ id: 'area', label: 'Area', kind: 'text' }], starts: [] },
    { id: 'w-loop', name: 'Loop', options: [], starts: ['w-self'] },
  ];
  const read = (call: Record<string, unknown>, self?: string) => parseWorkflow(triage(call), { roles, agents: [], workflows: others, ...(self ? { self } : {}), builtIn: (id) => id === 'pull-request' });

  it('names its target by id, waits by default, and writes the same text back', () => {
    const parsed = read({ options: { area: 'login' } });
    if (!parsed.ok) throw new Error(parsed.problem);
    expect(parsed.workflow.stages.hand!.does).toEqual({ workflow: 'w-fix', options: { area: 'login' }, waits: true });
    const again = parseWorkflow(workflowText(parsed.workflow), { roles, agents: [], lenient: true });
    expect(again.ok && workflowText(again.workflow)).toBe(workflowText(parsed.workflow));
  });

  it('refuses a target not in the factory, a built-in one, itself, a way back round, and answers its options do not take', () => {
    expect(read({ workflow: 'Nope' })).toMatchObject({ ok: false, problem: expect.stringContaining('there is no workflow "Nope" in this factory') });
    expect(read({ workflow: 'pull-request' })).toMatchObject({ ok: false, problem: expect.stringContaining('built into Kestrel') });
    expect(read({ workflow: 'w-fix' }, 'w-fix')).toMatchObject({ ok: false, problem: expect.stringContaining('cannot start itself') });
    expect(read({ workflow: 'Loop' }, 'w-self')).toMatchObject({ ok: false, problem: expect.stringContaining('Loop → this workflow') });
    expect(read({ options: { colour: 'red' } })).toMatchObject({ ok: false, problem: expect.stringContaining('there is no field "colour"') });
    expect(read({ waits: 'yes' })).toMatchObject({ ok: false, problem: expect.stringContaining('waits') });
  });
});

describe('a workflow stage, as it runs', () => {
  let host: FakeHost;
  let service: WorkflowsService;
  let runner: WorkflowRunner;
  let background: Background;
  let ids: number;

  beforeEach(() => {
    const db = memoryPersistence();
    host = new FakeHost();
    background = new Background();
    service = new WorkflowsService(new WorkflowsBook(db, () => host.t), new Runs(db), known);
    service.homes = async () => factories;
    ids = 0;
    runner = new WorkflowRunner(service, host, background, () => `r${++ids}`);
  });

  const settle = async () => {
    await runner.actionsNow();
    await background.quiesce();
    await runner.actionsNow();
    await background.quiesce();
  };
  const run = async (id: string) => (await service.runs.get(id))!;
  const startTriage = async (call: Record<string, unknown>, retries = 0, fixOptions?: unknown) => {
    await service.save(null, fix(fixOptions), FACTORY);
    await service.save(null, triage(call, retries), FACTORY);
    await runner.start('Triage', 'lead', 'The login page is blank.');
    await settle();
  };

  it('starts the other run led by the same lead with what came in, waits for it, and passes when it ends', async () => {
    await startTriage({});
    const child = await run('r2');
    expect(child).toMatchObject({ lead: 'lead', workflow: { name: 'Fix' }, input: { kind: 'session', session: 'lead', chain: { run: 'r1', stage: 'hand', depth: 1, workflowName: 'Triage' } } });
    expect(child.input.text).toContain('Fix what triage found.');
    expect(child.input.text).toContain('The login page is blank.');
    expect(await run('r1')).toMatchObject({ state: 'waiting', at: 'hand', data: { chained: { 'hand:1:1': 'r2' } } });
    await runner.control('r2', { type: 'answer', stage: 'ok', to: 'end' });
    await settle();
    const parent = await run('r1');
    expect(parent.state).toBe('ended');
    expect(parent.history.find((h) => h.stage === 'hand')?.summary).toContain('The run "Fix" (r2) finished.');
  });

  it('hands over and goes on at once when it does not wait', async () => {
    await startTriage({ waits: false });
    expect(await run('r2')).toMatchObject({ state: 'waiting', workflow: { name: 'Fix' } });
    expect((await run('r1')).state).toBe('ended');
  });

  it('fails the stage when the other run stops', async () => {
    await startTriage({});
    await runner.control('r2', { type: 'stop', reason: 'Not now.' });
    await settle();
    expect(await run('r1')).toMatchObject({ state: 'stopped', reason: expect.stringContaining('The run "Fix" (r2) stopped: Not now.') });
  });

  it('starts a new run each time the stage is entered again, waiting or handing over', async () => {
    await service.save(null, fix(), FACTORY);
    for (const waits of [true, false]) {
      ids = waits ? 0 : 10;
      const name = waits ? 'Loop' : 'Loop on';
      await service.save(null, { name, start: 'hand', stages: {
        hand: { does: { workflow: 'Fix', waits }, prompt: 'Fix it.', to: [{ stage: 'look' }] },
        look: { does: { gate: true }, prompt: 'Again?', to: [{ stage: 'hand', when: 'Again' }, { stage: 'end', when: 'Enough' }] },
      } }, FACTORY);
      const [parent, first, second] = waits ? ['r1', 'r2', 'r3'] : ['r11', 'r12', 'r13'];
      await runner.start(name, 'lead', 'Twice.');
      await settle();
      if (waits) await runner.control(first!, { type: 'answer', stage: 'ok', to: 'end' });
      await settle();
      expect(await run(parent!)).toMatchObject({ state: 'waiting', at: 'look' });
      await runner.control(parent!, { type: 'answer', stage: 'look', to: 'hand' });
      await settle();
      expect(await run(second!)).toMatchObject({ state: 'waiting', workflow: { name: 'Fix' } });
      expect(await run(parent!)).toMatchObject({ state: 'waiting', at: waits ? 'hand' : 'look', data: { chained: { 'hand:1:1': first, 'hand:2:1': second } } });
    }
  });

  it('Retry stage starts a new run after one that stopped, and takes over one still under way', async () => {
    await startTriage({});
    await runner.control('r2', { type: 'stop', reason: 'Not now.' });
    await settle();
    await runner.control('r1', { type: 'retry' });
    await settle();
    expect(await run('r1')).toMatchObject({ state: 'waiting', at: 'hand', wait: { on: { run: 'r3' } } });
    await runner.control('r1', { type: 'stop', reason: 'By mistake.' });
    await settle();
    expect((await run('r3')).state).toBe('waiting');
    await runner.control('r1', { type: 'retry' });
    await settle();
    expect(await run('r1')).toMatchObject({ state: 'waiting', wait: { on: { run: 'r3' } } });
    expect(await service.runs.list()).toHaveLength(3);
  });

  /** A run at its workflow stage, taken through the engine by `ChainActions` alone, with each child it starts. */
  const alone = async () => {
    await startTriage({});
    let parent = await run('r1');
    const children = new Map([['r2', await run('r2')]]);
    const apply = (event: RunEvent) => { parent = workflowStep(parent, event, host.t).run; };
    const start = { hold: async () => {} };
    const actions = new ChainActions({
      startChained: async () => { await start.hold(); const child = { ...children.get('r2')!, id: `c${children.size}`, state: 'waiting' as const }; children.set(child.id, child); return child; },
      runOf: async (id) => children.get(id) ?? null,
      sendRequest: async () => ({ arrival: 'a', factoryName: 'B' }),
    });
    const pass = () => actions.pass([parent], async (_id, event) => { apply(event); return parent; });
    return { apply, pass, start, children, parent: () => parent, set: (change: Partial<Run>) => { parent = { ...parent, ...change }; } };
  };

  it('Retry stage while the run is starting takes that run over and starts no other', async () => {
    const p = await alone();
    p.children.set('r2', { ...p.children.get('r2')!, state: 'stopped' });
    p.apply({ type: 'stop', reason: 'Again.' });
    p.apply({ type: 'retry' });
    let release = () => {};
    p.start.hold = () => new Promise<void>((resolve) => { release = resolve; });
    const starting = p.pass();
    await new Promise((resolve) => setImmediate(resolve));
    p.apply({ type: 'retry' });
    release();
    await starting;
    expect(p.parent()).toMatchObject({ state: 'running', wait: null });
    await p.pass();
    expect(p.parent()).toMatchObject({ state: 'waiting', wait: { on: { run: 'c1' } } });
    expect([...p.children.keys()]).toEqual(['r2', 'c1']);
  });

  it.each<[string, RunEvent['type'][], number]>([
    ['Retry stage', [], 1], ['Stop and Retry stage', ['stop'], 1], ['Retry stage in a later visit', [], 2],
    ['Stop and Retry stage in a later visit', ['stop'], 2], ['Pause, Stop and Retry stage in a later visit', ['pause', 'stop'], 2],
    ['Pause, Resume and Retry stage in a later visit', ['pause', 'resume'], 2],
  ])('%s takes over the run an older version started and kept by its try alone', async (_name, before, visit) => {
    const p = await alone();
    const { stages } = p.parent();
    p.set({ data: { chained: { 'hand:1': 'r2' } }, stages: { ...stages, hand: { ...stages.hand!, runs: visit } } });
    for (const type of before) p.apply((type === 'stop' ? { type, reason: 'By mistake.' } : { type }) as RunEvent);
    p.apply({ type: 'retry' });
    await p.pass();
    expect(p.parent()).toMatchObject({ state: 'waiting', wait: { on: { run: 'r2' } } });
    expect(p.children.size).toBe(1);
  });

  it('reads the key of an older version on the first visit only, where a run was already stopped', async () => {
    const p = await alone();
    p.apply({ type: 'stop', reason: 'By mistake.' });
    const { stages } = p.parent();
    const at = (runs: number): Run => ({ ...p.parent(), data: { chained: { 'hand:1': 'r2' } }, stages: { ...stages, hand: { ...stages.hand!, runs } } });
    expect([chainedInVisit(at(1), 'hand')?.id, chainedInVisit(at(2), 'hand')]).toEqual(['r2', null]);
  });

  it('asks for a required option the stage leaves out on the other run\'s options card', async () => {
    await startTriage({}, 0, [{ id: 'area', label: 'Area', kind: 'text', required: true }]);
    expect((await run('r2')).startWait).not.toBeNull();
    expect(host.optionAsks).toContain('r2');
  });

  it('starts no run past the chain\'s depth', async () => {
    await service.save(null, fix(), FACTORY);
    await service.save(null, triage({}), FACTORY);
    const parent = await runner.start('Triage', 'lead', 'Deep.');
    const deep = { ...parent, input: { ...parent.input, chain: { run: 'r0', stage: 'x', workflowName: 'Triage', depth: CHAIN_DEPTH_MAX } } };
    await expect(runner.startChained(deep, 'hand')).rejects.toThrow(chainTooDeep('hand'));
  });

  it('keeps the outside gate of what came from outside', async () => {
    await service.save(null, { ...fix(), stages: { ok: { does: { action: 'open-request' }, to: [{ stage: 'end' }] } } }, FACTORY);
    await service.save(null, triage({}), FACTORY);
    const parent = await runner.start('Triage', 'lead', 'From outside.');
    const fromHook = { ...parent, input: { ...parent.input, kind: 'hook' as const, session: null, key: 'k1', from: 'the address Support', data: {} } };
    const child = await runner.startChained(fromHook, 'hand');
    expect(Object.keys(child.def.stages).length).toBeGreaterThan(1);
    expect(child.input).toMatchObject({ kind: 'hook', from: 'the address Support, through the run "Triage"' });
  });

  it('puts no gate before a message in a run that one from outside starts, only before what is held', async () => {
    const paging = { ok: { does: { action: 'notify', channel: 'On call' }, prompt: 'Look now.', to: [{ stage: 'open' }] }, open: { does: { action: 'open-request' }, to: [{ stage: 'end' }] } };
    await service.save(null, { ...fix(), stages: paging }, FACTORY);
    await service.save(null, triage({}), FACTORY);
    const parent = await runner.start('Triage', 'lead', 'From outside.');
    const child = await runner.startChained({ ...parent, input: { ...parent.input, kind: 'hook' as const, session: null, key: 'k1', from: 'the address Support', data: {} } }, 'hand');
    expect(child.def.start).toBe('ok');
    expect(child.def.stages.ok!.to).toEqual([expect.objectContaining({ stage: OUTSIDE_GATE })]);
    expect(Object.keys(child.def.stages).sort()).toEqual([OUTSIDE_GATE, 'ok', 'open']);
  });

  it('refuses to delete a workflow others start, or change it so their answers no longer fit, naming them', async () => {
    const target = await service.save(null, fix([{ id: 'area', label: 'Area', kind: 'text' }]), FACTORY);
    await service.save(null, triage({ options: { area: 'login' } }), FACTORY);
    await expect(service.delete(target.id)).rejects.toThrow('"Fix" is started by "Triage"');
    await expect(service.save(target.id, { ...fix(), stages: { ok: { does: { gate: true }, prompt: 'Done now?', to: [{ stage: 'end', when: 'Yes' }] } } }, FACTORY)).rejects.toThrow('"Fix" is started by "Triage", so it cannot be changed this way');
  });
});
