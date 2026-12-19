// Nobody took it (workflows/inputs/missed.ts): an arrival is announced to the service once, on first sight, even by a
// computer that does not take factory work; once the service's verdict says nobody claimed it in time, it is listed with
// the factory's name and why, and once it was taken (its arrival recorded), it is not.
import { describe, expect, it } from 'vitest';
import { MY_FACTORY_ID } from '@kestrel/agent-contract/shared/factory-ids';
import type { Arrival } from '@kestrel/agent-contract/shared/workflow-input';
import type { ArrivalVerdict, FactoryComputer } from '../../shared/factory-computers.ts';
import { claimWindowMs } from './intake.ts';
import { missedArrivals } from './missed.ts';
import { computer, FakeExpectations, inputOf } from './test-support.ts';

const triage = { name: 'Triage', project: 'example.com/app', on: ['Studio', 'Worker'], start: 'look', stages: { look: { does: { role: 'build' }, prompt: 'Look into it.', readOnly: true, to: [{ stage: 'end' }] } } };
const arrival = (key = 'issue-1'): Arrival => ({ factory: MY_FACTORY_ID, input: 'errors', text: 'TypeError in checkout', data: {}, key, from: { kind: 'hook', label: 'the address Errors', repository: null } });
const hook = { kind: 'hook', id: 'h1', signature: null, dedupe: null } as const;
const OFF: FactoryComputer[] = [{ id: 'dev-a', name: 'Studio', takes: false }, { id: 'dev-b', name: 'Worker', takes: false }];

async function offComputer() {
  const clock = { t: 1_000_000 };
  const expectations = new FakeExpectations();
  const a = computer('dev-a', ['Studio'], expectations, clock, async () => [], () => false);
  const { id } = await a.service.save(null, triage);
  await a.service.setSwitch('hook', true);
  a.factory.inputs = [inputOf('errors', hook, { workflow: id, project: null }, 'Errors')];
  return { a, id, clock, expectations };
}

describe('nobody took it', () => {
  it('is announced once on first sight, by a computer that does not take factory work too', async () => {
    const { a, clock, expectations } = await offComputer();
    expect((await a.intake.take(arrival())).taken).toBe('elsewhere');
    await a.intake.take(arrival());
    expect([...expectations.announced]).toEqual([[`${MY_FACTORY_ID}|issue-1`, clock.t + claimWindowMs(2)]]);
    expect(a.intake.watched()).toMatchObject([{ factory: MY_FACTORY_ID, factoryName: 'My factory', key: 'issue-1', label: 'the address Errors', on: ['Studio', 'Worker'] }]);
  });

  it('is listed with why once the verdict says nobody claimed it, and not while it still may be or once it started', async () => {
    const { a, clock } = await offComputer();
    await a.intake.take(arrival());
    let verdict: ArrivalVerdict | undefined = { holder: null, state: 'open', claimBy: null };
    const look = (computers = OFF) => missedArrivals({
      watched: () => a.intake.watched(), verdict: () => verdict, factories: async () => [a.factory],
      arrivals: () => a.arrivals.list(), computers: async () => computers, nameOf: (d) => (d === 'dev-a' ? 'Studio' : d), now: () => clock.t,
    });
    expect(await look()).toEqual([]);
    verdict = { holder: null, state: 'expired', claimBy: null };
    expect(await look()).toEqual([{ key: `${MY_FACTORY_ID}|issue-1|expired|`, factory: MY_FACTORY_ID, factoryName: 'My factory', label: 'the address Errors', at: clock.t, why: 'Every computer it runs on has "Takes factory work" off (Settings → Factories → Computers).' }]);
    expect((await look([{ ...OFF[0]! }, { id: 'dev-b', name: 'Worker', takes: true }]))[0]!.why).toBe('No computer took it in time: Studio has "Takes factory work" off, and the others did not answer.');
    verdict = { holder: 'dev-a', state: 'expired', claimBy: null };
    expect((await look())[0]!.why).toBe('Studio took it and did not start it in time.');
    // Failed, while the window to take it over is still open: not yet.
    verdict = { holder: 'dev-a', state: 'failed', claimBy: new Date(clock.t + 60_000).toISOString() };
    expect(await look()).toEqual([]);
    clock.t += 120_000;
    expect((await look())[0]!.why).toBe('Studio could not start it, and no other computer took it over in time.');
  });

  it('is not listed once it was taken', async () => {
    const clock = { t: 1_000_000 };
    const expectations = new FakeExpectations();
    const a = computer('dev-a', ['Studio'], expectations, clock);
    const { id } = await a.service.save(null, { ...triage, on: ['Studio'] });
    await a.service.setSwitch('hook', true);
    a.factory.inputs = [inputOf('errors', hook, { workflow: id, project: null }, 'Errors')];
    expect((await a.intake.take(arrival())).taken).toBe('started');
    const listed = await missedArrivals({
      watched: () => a.intake.watched(), verdict: () => ({ holder: null, state: 'expired', claimBy: null }), factories: async () => [a.factory],
      arrivals: () => a.arrivals.list(), computers: async () => OFF, nameOf: (d) => d, now: () => clock.t,
    });
    expect(listed).toEqual([]);
  });

  it('puts the list in the workflows\' view, changing it only when the list changed', async () => {
    const { a } = await offComputer();
    let told = 0;
    a.service.onChange(() => told++);
    const m = { key: 'k', factory: 'f', factoryName: 'Shop', label: 'x', at: 1, why: 'y' };
    a.service.setMissed([m]);
    a.service.setMissed([m]);
    expect(told).toBe(1);
    expect((await a.service.view()).missed).toEqual([m]);
  });
});
