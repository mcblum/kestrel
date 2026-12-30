import { describe, expect, it, vi } from 'vitest';
import { CONNECT_OPS, type RunControlArgs } from '@kestrel/agent-contract/connect';
import type { RunEvent } from '@kestrel/agent-contract/workflows';
import { SessionRuntime } from '../runtime.ts';
import { HeldFunnel } from '@kestrel/held';
import { controlArgsOf, controlOf } from './run-controls.ts';
import { registerRunOps } from './held-ops.ts';

// Matt, 2026-12-20: every control of a run works from any computer of the account, not only Stop.
const CONTROLS: RunEvent[] = [
  { type: 'retry' },
  { type: 'skip' },
  { type: 'skip', to: 'open' },
  { type: 'pause' },
  { type: 'resume' },
  { type: 'answer', stage: 'approve' },
  { type: 'answer', stage: 'approve', to: 'execute', answers: { size: '16384', ok: true }, card: { revision: 'rev-1', note: 'Go ahead.' } },
  { type: 'options', answers: { operation: 'resize-11' } },
  { type: 'answer', stage: 'approve', to: 'execute', card: { revision: 'rev-1', phone: true } },
  { type: 'declined', stage: 'approve', reason: 'You put its card away.' },
];

describe('a run\'s controls as they go to the computer that runs it', () => {
  it.each(CONTROLS)('reads back what it sent: %j', (event) => {
    const args = controlArgsOf('run-1', event);
    expect(CONNECT_OPS['run.control'].check(args as unknown as Record<string, unknown>)).toMatchObject({ ok: true });
    expect(controlOf(args.control, { ...args })).toEqual(event);
  });

  it('never sends a Stop (it has run.stop) or anything that is not a person\'s control', () => {
    expect(() => controlArgsOf('run-1', { type: 'stop', reason: 'Stopped by you.' })).toThrow(/Retry, Skip, Pause, Resume/);
    expect(() => controlArgsOf('run-1', { type: 'timeout' })).toThrow(/Retry, Skip, Pause, Resume/);
  });

  it('refuses arguments out of bounds before they reach the run', () => {
    const check = (a: Record<string, unknown>) => CONNECT_OPS['run.control'].check(a);
    expect(check({ run: 'run-1', control: 'stop' })).toMatchObject({ ok: false });
    expect(check({ run: 'run-1', control: 'answer', stage: 'approve', note: 'x'.repeat(4_001) })).toMatchObject({ ok: false });
    expect(check({ run: 'run-1', control: 'options', answers: ['not', 'an', 'object'] })).toMatchObject({ ok: false });
  });
});

/**
 * The runtime's controls over the real funnel (@kestrel/held) with the run operations registered as production
 * registers them, one funnel per runtime; only the workflow runner and the other computers are fakes.
 */
function runtimeOn(me: string, runs: Record<string, { machine: string }>) {
  const control = vi.fn(async (id: string, event: RunEvent) => ({ id, event, on: me }));
  const takeNote = vi.fn(async () => ({ text: 'noted' }));
  const ask = vi.fn(async (_machine: string, _op: string, args: Record<string, unknown>) => ({ ok: true as const, result: { id: args.run, asked: true } }));
  const self: { elsewhere: { ask: typeof ask } | null; held?: HeldFunnel } = { elsewhere: { ask } };
  const held = new HeldFunnel({ port: () => self.elsewhere as never });
  self.held = held;
  registerRunOps(held, { workspace: { runs: { get: async (id: string) => runs[id] ?? null } }, machine: () => me, runner: { control } as never, takeNote, leads: { apply: vi.fn() as never, takeTicketAnswer: vi.fn() as never } });
  const rt = Object.assign(Object.create(SessionRuntime.prototype) as SessionRuntime, self);
  return {
    controlRun: (id: string, event: RunEvent) => rt.controlRun(id, event),
    stopRun: (id: string, reason?: string, now?: boolean) => rt.stopRun(id, reason, now),
    receive: (args: RunControlArgs) => held.receive('run.control', args),
    control, ask, takeNote, self, held,
  };
}

describe('SessionRuntime.controlRun', () => {
  it('carries out a control here when this computer runs the run', async () => {
    const r = runtimeOn('laptop', { 'run-1': { machine: 'laptop' } });
    await r.controlRun('run-1', { type: 'skip' });
    expect(r.control).toHaveBeenCalledWith('run-1', { type: 'skip' });
    expect(r.ask).not.toHaveBeenCalled();
  });

  it('asks the computer that runs it for every control, a gate\'s answer included', async () => {
    const r = runtimeOn('laptop', { 'run-1': { machine: 'node02' } });
    expect(await r.controlRun('run-1', { type: 'skip' })).toEqual({ id: 'run-1', asked: true });
    await r.controlRun('run-1', { type: 'answer', stage: 'approve', to: 'execute', card: { revision: 'rev-1' } });
    expect(r.ask.mock.calls).toEqual([
      ['node02', 'run.control', { run: 'run-1', control: 'skip' }, undefined],
      ['node02', 'run.control', { run: 'run-1', control: 'answer', stage: 'approve', to: 'execute', revision: 'rev-1' }, undefined],
    ]);
    expect(r.control).not.toHaveBeenCalled();
  });

  it('sends a Stop as run.stop, here or there, by the same funnel', async () => {
    const r = runtimeOn('laptop', { 'run-1': { machine: 'node02' }, 'run-2': { machine: 'laptop' } });
    await r.controlRun('run-1', { type: 'stop', reason: 'Stopped by you.' });
    expect(r.ask).toHaveBeenCalledWith('node02', 'run.stop', { run: 'run-1', reason: 'Stopped by you.' }, undefined);
    await r.stopRun('run-2');
    expect(r.control).toHaveBeenCalledWith('run-2', { type: 'stop', reason: 'Stopped by you.' });
    // Stop now, for a run that is stopping, goes the same way.
    await r.controlRun('run-1', controlOf('stop', { now: true })!);
    expect(r.ask).toHaveBeenLastCalledWith('node02', 'run.stop', { run: 'run-1', reason: 'Stopped by you.', now: true }, undefined);
    await r.stopRun('run-2', undefined, true);
    expect(r.control).toHaveBeenLastCalledWith('run-2', { type: 'stop', reason: 'Stopped by you.', now: true });
  });

  it('says why when the other computer refuses, or when this one is not connected', async () => {
    const r = runtimeOn('laptop', { 'run-1': { machine: 'node02' } });
    r.ask.mockResolvedValueOnce({ ok: false, reason: 'kestrel-node02 is offline.' } as never);
    await expect(r.controlRun('run-1', { type: 'retry' })).rejects.toThrow('kestrel-node02 is offline.');
    r.self.elsewhere = null;
    await expect(r.controlRun('run-1', { type: 'retry' })).rejects.toThrow(/not connected to the account/);
    await expect(r.controlRun('missing', { type: 'retry' })).rejects.toThrow(/no such run/);
  });
});

describe('run.control asked of this computer (the funnel\'s receive)', () => {
  it('carries out a control on a run this computer runs', async () => {
    const r = runtimeOn('node02', { 'run-1': { machine: 'node02' } });
    await r.receive({ run: 'run-1', control: 'skip', to: 'open' });
    expect(r.control).toHaveBeenCalledWith('run-1', { type: 'skip', to: 'open' });
  });

  it('never passes a control on again: a run held elsewhere is refused', async () => {
    const r = runtimeOn('node02', { 'run-1': { machine: 'node01' } });
    await expect(r.receive({ run: 'run-1', control: 'retry' })).rejects.toThrow(/not on this computer/);
    expect(r.ask).not.toHaveBeenCalled();
    expect(r.control).not.toHaveBeenCalled();
  });
});

describe('a card\'s decision and a gate\'s red × on a run another computer runs', () => {
  it('carries a phone\'s decision with its phone mark, so the run keeps its at-desk check there', async () => {
    const r = runtimeOn('laptop', { 'run-1': { machine: 'node02' } });
    await r.controlRun('run-1', { type: 'answer', stage: 'approve', to: 'execute', card: { revision: 'rev-1', phone: true } });
    expect(r.ask).toHaveBeenCalledWith('node02', 'run.control', { run: 'run-1', control: 'answer', stage: 'approve', to: 'execute', revision: 'rev-1', phone: true }, undefined);
    const there = runtimeOn('node02', { 'run-1': { machine: 'node02' } });
    await there.receive(r.ask.mock.calls[0]![2] as RunControlArgs);
    expect(there.control).toHaveBeenCalledWith('run-1', { type: 'answer', stage: 'approve', to: 'execute', card: { revision: 'rev-1', phone: true } });
  });

  it('carries a decline (the red ×), which pauses the run at the gate there', async () => {
    const r = runtimeOn('laptop', { 'run-1': { machine: 'node02' } });
    await r.controlRun('run-1', { type: 'declined', stage: 'approve', reason: 'Paused at the gate "Approve".' });
    const sent = r.ask.mock.calls[0]![2] as RunControlArgs;
    expect(sent).toEqual({ run: 'run-1', control: 'decline', stage: 'approve', note: 'Paused at the gate "Approve".' });
    const there = runtimeOn('node02', { 'run-1': { machine: 'node02' } });
    await there.receive(sent);
    expect(there.control).toHaveBeenCalledWith('run-1', { type: 'declined', stage: 'approve', reason: 'Paused at the gate "Approve".' });
  });
});
