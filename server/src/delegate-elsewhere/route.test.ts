// Load-based routing for delegated work (worker-nodes.md section 19): the choice alone, over what the account says.
import { describe, expect, it } from 'vitest';
import type { MachineStatus } from '@kestrel/agent-contract/connect';
import type { Ability, MachineOffersView } from '@kestrel/agent-contract/computers';
import { Refused, type Project, type Session } from '@kestrel/agent-contract/core';
import type { RemoteStartProvider } from '@kestrel/agent-contract/delegation';
import type { ElsewhereBrief } from './delegate.ts';
import { checkNeeds, notStartedNotice, pushedNotice, routeTasks, sentNotice, type RouteDeps } from './route.ts';

const status = (cpu: number, live = true, memAvailable = 50): MachineStatus => ({ load: { v: 1, cpu, cores: 8, load1: null, memTotal: 100, memAvailable }, at: 0, live });
const caller = {} as Session;
const task = (over: Partial<ElsewhereBrief> = {}): ElsewhereBrief => ({ project: 'Shop', brief: 'Do it.', ...over });

interface Computer { cpu: number | null; can?: Ability[]; allowed?: boolean; has?: boolean; live?: boolean; memoryFree?: number; providers?: RemoteStartProvider[] }

function world(o: { on?: boolean; here?: number | null; hereCan?: Ability[]; computers: Record<string, Computer>; refuse?: Record<string, string>; folders?: { id: string; path: string }[] }) {
  const loads = new Map(Object.entries(o.computers).map(([id, c]) => [id, c.cpu === null ? null : status(c.cpu, c.live ?? true, c.memoryFree)]));
  const project = { id: 'shop', name: 'Shop', folders: o.folders ?? [], alsoOn: Object.entries(o.computers).filter(([, c]) => c.has !== false).map(([id]) => ({ id, name: id, projectId: `${id}-shop` })) } as unknown as Project;
  const offers = Object.fromEntries(Object.entries(o.computers).map(([id, c]) => [id, { machine: { id, name: id }, made: 0, offers: { allowed: c.allowed ?? true, providers: c.providers ?? [{}], missing: [], projects: [], can: c.can ?? ['linux'] } }])) as unknown as MachineOffersView;
  const deps: RouteDeps = {
    port: { here: () => ({ id: 'laptop', name: 'laptop' }), computers: () => Object.keys(o.computers).map((id) => ({ id, name: id })) } as RouteDeps['port'],
    routing: {
      prefs: async () => ({ on: o.on ?? true }), can: async () => o.hereCan ?? ['mac'],
      status: (id) => (id === 'laptop' ? (o.here === null ? null : status(o.here ?? 0.5)) : (loads.get(id) ?? null)),
      starting: () => 0,
    },
    projects: async () => [project], offers: async () => offers,
    check: async (_caller, _task, machine) => { const why = o.refuse?.[machine.id]; if (why) throw new Refused(why); },
  };
  const names = async (tasks = [task()], fixed = tasks.map(() => false)) => (await routeTasks(deps, caller, tasks, fixed)).map((r) => r.machine?.name ?? 'here');
  return { deps, names };
}

describe('routeTasks', () => {
  it('picks the lowest CPU use of the four computers that have the project', async () => {
    const w = world({ here: 0.7, computers: { mini: { cpu: 0.4 }, node1: { cpu: 0.05 }, node2: { cpu: 0.3 } } });
    expect(await w.names()).toEqual(['node1']);
    expect((await routeTasks(w.deps, caller, [task()], [false]))[0]).toMatchObject({ load: { cpu: 5, memoryFree: 50 } });
  });
  it('passes over an idle computer that is short of memory, unless no other can take the work', async () => {
    const mini = { cpu: 0.05, memoryFree: 6 };
    expect(await world({ here: 0.7, computers: { mini, node1: { cpu: 0.4 } } }).names()).toEqual(['node1']);
    expect(await world({ here: 0.7, computers: { mini } }).names()).toEqual(['here']);
    expect(await world({ hereCan: [], computers: { mini } }).names([task({ needs: ['linux'] })])).toEqual(['mini']);
  });
  it('sends iOS work only to a computer with Xcode, however idle the others are', async () => {
    const computers = { mini: { cpu: 0.4, can: ['mac', 'xcode'] as Ability[] }, node1: { cpu: 0 } };
    expect(await world({ here: 0.7, hereCan: ['mac', 'xcode'], computers }).names([task({ needs: ['xcode'] })])).toEqual(['mini']);
    expect(await world({ here: 0.2, hereCan: ['mac', 'xcode'], computers }).names([task({ needs: ['xcode'] })])).toEqual(['here']);
    expect(await world({ here: 0.2, hereCan: ['mac'], computers }).names([task({ needs: ['xcode'] })])).toEqual(['mini']);
  });
  it('stays here when this computer is the least busy, or equally busy', async () => {
    expect(await world({ here: 0.1, computers: { mini: { cpu: 0.4 } } }).names()).toEqual(['here']);
    expect(await world({ here: 0.4, computers: { mini: { cpu: 0.4 } } }).names()).toEqual(['here']);
  });
  it('stays here while it is off, before this computer has a load, and for a task that is placed already', async () => {
    const computers = { mini: { cpu: 0 } };
    expect(await world({ on: false, computers }).names()).toEqual(['here']);
    expect(await world({ here: null, computers }).names()).toEqual(['here']);
    expect(await world({ computers }).names([task()], [true])).toEqual(['here']);
  });
  it('leaves out a computer that is offline, says nothing, takes no work or lacks the project', async () => {
    const w = world({ here: 0.9, computers: { off: { cpu: 0, live: false }, silent: { cpu: null }, closed: { cpu: 0, allowed: false }, without: { cpu: 0, has: false }, mini: { cpu: 0.8 } } });
    expect(await w.names()).toEqual(['mini']);
  });
  it('spreads the parts of one call', async () => {
    const w = world({ here: 0.9, computers: { node1: { cpu: 0.1 }, node2: { cpu: 0.15 } } });
    expect(await w.names([task(), task(), task()])).toEqual(['node1', 'node2', 'node1']);
  });
  it('counts the parts of one call only against each other: placing them again gives the same answer', async () => {
    const w = world({ here: 0.9, computers: { node1: { cpu: 0.1 }, node2: { cpu: 0.15 } } });
    expect(await w.names()).toEqual(['node1']);
    expect(await w.names()).toEqual(['node1']);
  });
  it('keeps a task here that names a directory by its path, the only one here too: another computer may have more, and start in a different one', async () => {
    const computers = { node1: { cpu: 0 } };
    const folders = [{ id: 'web', path: '/code/web' }, { id: 'api', path: '/code/api' }];
    expect(await world({ here: 0.9, computers, folders }).names([task({ project: '/code/api' })])).toEqual(['here']);
    expect(await world({ here: 0.9, computers, folders }).names()).toEqual(['node1']);
    expect(await world({ here: 0.9, computers, folders: folders.slice(0, 1) }).names([task({ project: '/code/web' })])).toEqual(['here']);
  });
  it('passes over a computer that refuses, and says why the work stayed when none can take it', async () => {
    const computers = { node1: { cpu: 0.1 }, node2: { cpu: 0.2 } };
    expect(await world({ here: 0.9, computers, refuse: { node1: 'Codex is not signed in on node1.' } }).names()).toEqual(['node2']);
    const none = world({ here: 0.9, computers, refuse: { node1: 'It is on a base branch.', node2: 'It is on a base branch.' } });
    expect(await routeTasks(none.deps, caller, [task()], [false])).toEqual([{ machine: null, stayed: 'It is on a base branch.' }]);
  });
  it('sends work that names an effort only where the model saved there takes it, and none with a role, which is filled there', async () => {
    const provider = (saved: string): RemoteStartProvider => ({ agent: 'claude', name: 'Claude', default: saved, models: [{ id: 'a', name: 'A', efforts: ['low'] }, { id: 'b', name: 'B', efforts: ['high'] }] });
    const computers = { node1: { cpu: 0.1, providers: [provider('a')] }, node2: { cpu: 0.2, providers: [provider('b')] } };
    const w = world({ here: 0.9, computers });
    expect(await w.names([task({ agent: 'claude', effort: 'high' })])).toEqual(['node2']);
    expect(await w.names([task({ agent: 'codex', effort: 'high' })])).toEqual(['here']);
    expect(await w.names([task({ agent: 'claude', role: 'build', effort: 'high' })])).toEqual(['here']);
    await expect(world({ hereCan: [], computers }).names([task({ role: 'build', model: 'b', needs: ['linux'] })])).rejects.toThrow(/cannot tell that node1 or node2 would run the model or effort named.*Name the computer with machine/);
  });
  it('refuses work that no computer can do, saying what is missing', async () => {
    await expect(world({ here: 0.1, computers: { node1: { cpu: 0.1 } } }).names([task({ needs: ['xcode'] })])).rejects.toThrow(/No computer .* has Xcode/);
  });
});

describe('checkNeeds', () => {
  it('refuses a computer known to lack what the task needs, naming one that has it', async () => {
    const w = world({ on: false, computers: { node1: { cpu: 0 }, mini: { cpu: 0, can: ['mac', 'xcode'] } } });
    await expect(checkNeeds(w.deps, [task({ needs: ['xcode'] })], [null])).rejects.toThrow('This computer does not have Xcode, which this task needs. Computers that do: mini. Name one with machine.');
    await expect(checkNeeds(w.deps, [task({ needs: ['xcode'] })], [{ id: 'node1', name: 'node1' }])).rejects.toThrow(/node1 does not have Xcode/);
    await expect(checkNeeds(w.deps, [task({ needs: ['xcode'] })], [{ id: 'mini', name: 'mini' }])).resolves.toBeUndefined();
  });
});

describe('the notices', () => {
  it('says what was committed and pushed, and apart from it how the start went', () => {
    expect(pushedNotice('me/feature', true)).toBe('Kestrel committed the changed files and pushed me/feature to origin, to send work to the least busy computer.');
    expect(pushedNotice('me/feature', false)).not.toMatch(/committed/);
    expect(sentNotice('Tests', { name: 'node1', load: { cpu: 5, memoryFree: 62 } })).toBe('“Tests” runs on node1, the least busy computer that can take it (5% CPU, 62% of memory free).');
    expect(notStartedNotice('Tests', 'node1', 'It is full.')).toBe('“Tests” was sent to node1, the least busy computer that can take it, but did not start: It is full.');
  });
});
