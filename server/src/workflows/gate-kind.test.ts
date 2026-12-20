// The red × on a gate card (workflows/gate-kind.ts): it always puts the card away, and a pause or stop the run's computer
// refused is said on the card's line, never dropped (runtime.ts once swallowed it with `.catch(() => undefined)`).
import { describe, expect, it, vi } from 'vitest';
import { Refused } from '@kestrel/agent-contract/refused';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { gateKind, type GateKindDeps } from './gate-kind.ts';

const deps = (over: Partial<GateKindDeps> = {}): GateKindDeps => ({
  answer: vi.fn(async () => undefined),
  decline: vi.fn(async () => undefined),
  options: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined),
  ...over,
});

const card = (payload: Record<string, unknown>): Suggestion => ({ id: 'card-1', kind: 'workflow-gate', payload } as unknown as Suggestion);
const gate = card({ runId: 'run-1', workflow: 'Ship', stage: 'approve', stageName: 'Approve', question: 'Go on?', choices: [{ stage: 'end', when: 'Yes' }] });
const options = card({ runId: 'run-1', workflow: 'Ship', stage: '', stageName: 'Start', question: 'Options', choices: [], options: true });
const press = (d: GateKindDeps, c: Suggestion) => gateKind(d).press({} as never, c, 'stop', [], [], undefined, undefined as never);

describe('the red × on a gate card', () => {
  it('pauses the run at the gate', async () => {
    const d = deps();
    expect(await press(d, gate)).toEqual({ state: 'dismissed', line: 'Paused the run at "Approve"' });
    expect(d.decline).toHaveBeenCalledWith('run-1', 'approve', expect.stringContaining('Paused at the gate "Approve"'));
  });

  it('puts the card away and says why when the run could not be paused', async () => {
    const d = deps({ decline: vi.fn(async () => { throw new Refused('kestrel-node02 is offline.'); }) });
    expect(await press(d, gate)).toEqual({ state: 'dismissed', line: 'Put away; the run was not paused: kestrel-node02 is offline.' });
  });

  it('puts an options card away and says why when the run could not be stopped', async () => {
    const d = deps({ stop: vi.fn(async () => { throw new Refused('There is no such run.'); }) });
    expect(await press(d, options)).toEqual({ state: 'dismissed', line: 'Put away; the run was not stopped: There is no such run.' });
    const ok = deps();
    expect(await press(ok, options)).toEqual({ state: 'dismissed', line: 'Did not start Ship' });
  });
});
