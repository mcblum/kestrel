import { describe, expect, it } from 'vitest';
import type { MachineStatus } from '@kestrel/agent-contract/connect';
import { abilitiesHere } from './abilities.ts';
import { loadRoutingRoute } from './api.ts';
import { leastBusyFirst, START_COUNTS_MS, turnByLoad } from './route.ts';
import { LoadRouting } from './service.ts';

const status = (cpu: number, over: { cores?: number; live?: boolean; memAvailable?: number } = {}): MachineStatus => ({ load: { v: 1, cpu, cores: over.cores ?? 8, load1: null, memTotal: 100, memAvailable: over.memAvailable ?? 50 }, at: 0, live: over.live ?? true });

describe('leastBusyFirst', () => {
  it('orders by CPU use and leaves out a computer whose load is not known now', () => {
    const list = [{ id: 'a', status: status(0.6) }, { id: 'b', status: status(0.1) }, { id: 'off', status: status(0, { live: false }) }, { id: 'none', status: null }, { id: 'c', status: status(0.3) }];
    expect(leastBusyFirst(list).map((c) => c.id)).toEqual(['b', 'c', 'a']);
  });
  it('keeps the order given when equally busy', () => {
    expect(leastBusyFirst([{ id: 'here', status: status(0.2) }, { id: 'there', status: status(0.2) }]).map((c) => c.id)).toEqual(['here', 'there']);
  });
  it('puts a computer short of memory after those with room, however idle its CPU', () => {
    const list = [{ id: 'swapping', status: status(0.1, { memAvailable: 6 }) }, { id: 'full too', status: status(0.05, { memAvailable: 14 }) }, { id: 'room', status: status(0.7, { memAvailable: 15 }) }];
    expect(leastBusyFirst(list).map((c) => c.id)).toEqual(['room', 'full too', 'swapping']);
  });
  it('counts a start just sent as one busy core', () => {
    const list = [{ id: 'small', status: status(0.1, { cores: 4 }), starting: 1 }, { id: 'big', status: status(0.2, { cores: 12 }), starting: 1 }];
    expect(leastBusyFirst(list).map((c) => c.id)).toEqual(['big', 'small']);
  });
});

describe('turnByLoad', () => {
  const loads: Record<string, MachineStatus> = { a: status(0.9), c: status(0.1) };
  it('puts the least busy first and those with no known load last, in their own order', () => {
    const order = ['x', 'a', 'y', 'c'];
    expect(order.map((id) => turnByLoad(order, id, (m) => loads[m]))).toEqual([2, 1, 3, 0]);
    expect(turnByLoad(order, 'other', () => null)).toBe(-1);
  });
});

describe('LoadRouting', () => {
  const service = (now = { t: 0 }) => new LoadRouting({ now: () => now.t, port: () => ({ here: () => ({ id: 'me', name: 'Me' }), loadHere: () => status(0.8), loads: () => new Map([['other', status(0.2)]]) }) });

  it('leaves a job its own order until it is on', async () => {
    const routing = service();
    expect(await routing.turn(['me', 'other'], 'me')).toBeNull();
    await routing.set(true);
    expect(await routing.turn(['me', 'other'], 'me')).toBe(1);
    expect(await routing.turn(['me'], 'me')).toBeNull();
  });
  it('forgets a start once the load shows it', () => {
    const now = { t: 0 };
    const routing = service(now);
    routing.sent('other');
    expect(routing.starting('other')).toBe(1);
    now.t = START_COUNTS_MS;
    expect(routing.starting('other')).toBe(0);
  });
  it('is read and changed by its route, and refuses anything but true or false', async () => {
    const routing = service();
    const route = (method: string, body: Record<string, unknown> = {}) => loadRoutingRoute(['api', 'load-routing'], method, async () => body, routing);
    expect(await route('GET')).toEqual({ status: 200, body: { on: false } });
    expect(await route('PATCH', { on: 'yes' })).toMatchObject({ status: 400 });
    expect(await route('PATCH', { on: true })).toEqual({ status: 200, body: { on: true } });
    expect(await route('GET')).toEqual({ status: 200, body: { on: true } });
    expect(await loadRoutingRoute(['api', 'other'], 'GET', async () => ({}), routing)).toBeNull();
  });
});

describe('abilitiesHere', () => {
  it('says the system, and Xcode only on a Mac that has it', async () => {
    let asked = 0;
    const xcode = (answers: boolean[]) => async () => answers[Math.min(asked++, answers.length - 1)]!;
    const mac = abilitiesHere('darwin', xcode([false, true]));
    expect([await mac(), await mac(), await mac()]).toEqual([['mac'], ['mac', 'xcode'], ['mac', 'xcode']]);
    expect(asked).toBe(2);
    expect(await abilitiesHere('linux', xcode([true]))()).toEqual(['linux']);
    expect(await abilitiesHere('win32', xcode([true]))()).toEqual(['windows']);
    expect(asked).toBe(2);
  });
});
