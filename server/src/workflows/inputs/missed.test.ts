// Nobody took it (workflows/inputs/missed.ts): an arrival is announced to the service once, on first sight, even by a
// computer that does not take factory work; once the service's verdict says nobody claimed it in time, it is listed with
// the factory's name and why, and once it was taken (its arrival recorded), it is not.
import { describe, expect, it, vi } from 'vitest';
import { bookWithNewFactory, MY_FACTORY_ID } from '@kestrel/agent-contract/factories';
import type { Arrival } from '@kestrel/agent-contract/workflows';
import type { ArrivalVerdict, FactoryComputer } from '@kestrel/factories';
import { claimWindowMs, Intake, LATE_RETRY_MS } from './intake.ts';
import { missedArrivals } from './missed.ts';
import { startWorkflowInputs } from './start.ts';
import { InputSources } from './sources.ts';
import { Background } from '../../background/registry.ts';
import { FakeService } from '../../connect/link/connect-fakes.ts';
import { JobExpectations, JobVerdicts } from '../../connect/link/job-expectations.ts';
import { ServiceRefusal } from '../../connect/link/service.ts';
import { account, closeDesks } from '../../connect/link/two-desks.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { JOB_STAGGER_MS } from '../../shared/job-step.ts';
import { computer, FakeExpectations, inputOf } from './test-support.ts';

const triage = { name: 'Triage', project: 'example.com/app', on: ['Studio', 'Worker'], start: 'look', stages: { look: { does: { role: 'build' }, prompt: 'Look into it.', readOnly: true, to: [{ stage: 'end' }] } } };
const arrival = (key = 'issue-1'): Arrival => ({ factory: MY_FACTORY_ID, input: 'errors', text: 'TypeError in checkout', data: {}, key, from: { kind: 'hook', label: 'the address Errors', repository: null } });
const hook = { kind: 'hook', id: 'h1', signature: null, dedupe: null } as const;
const OFF: FactoryComputer[] = [{ id: 'dev-a', name: 'Studio', takes: false }, { id: 'dev-b', name: 'Worker', takes: false }];

const depsOf = (intake: Intake) => (intake as unknown as { deps: ConstructorParameters<typeof Intake>[0] }).deps;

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
    expect(await a.intake.watched()).toMatchObject([{ factory: MY_FACTORY_ID, factoryName: 'My factory', key: 'issue-1', label: 'the address Errors', on: ['Studio', 'Worker'] }]);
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

  it('is listed with the reason when the service had no room for it all along, by a computer that takes nothing too', async () => {
    const { a, clock, expectations } = await offComputer();
    expectations.room = false;
    const look = () => missedArrivals({
      watched: () => a.intake.watched(), verdict: () => undefined, factories: async () => [a.factory],
      arrivals: () => a.arrivals.list(), computers: async () => OFF, nameOf: (d) => d, now: () => clock.t,
    });
    const at = clock.t;
    // It asks to be looked at again, so the announcement is made when room returns.
    expect(await a.intake.take(arrival())).toMatchObject({ taken: 'elsewhere', room: true, until: expect.any(Number) });
    expect(await look()).toEqual([]);
    clock.t = at + claimWindowMs(2);
    // Its time is over: it is listed, and goes on waiting for its announcement at a slower pace.
    expect(await a.intake.take(arrival())).toMatchObject({ taken: 'elsewhere', room: true, until: clock.t + LATE_RETRY_MS });
    const listed = await look();
    expect(listed).toEqual([{ key: `${MY_FACTORY_ID}|issue-1|no-room`, factory: MY_FACTORY_ID, factoryName: 'My factory', label: 'the address Errors', at, why: expect.stringMatching(/no room/) }]);
    clock.t += 60_000;
    await a.intake.take(arrival());
    expect(await look()).toEqual(listed);
    // Room after all: announced as if it had just arrived, so the computers have their time to take it, and off the list.
    expectations.room = true;
    clock.t += LATE_RETRY_MS;
    expect(await a.intake.take(arrival())).not.toHaveProperty('until');
    expect([...expectations.announced]).toEqual([[`${MY_FACTORY_ID}|issue-1`, clock.t + claimWindowMs(2)]]);
    expect(await look()).toEqual([]);
  });

  it('keeps its announcement owed when Kestrel Connect does not answer, and reads what was kept only where it can', async () => {
    const { a, clock, expectations } = await offComputer();
    expectations.room = false;
    await a.intake.take(arrival());
    expectations.down = true;
    clock.t += claimWindowMs(2);
    expect(await a.intake.take(arrival())).toMatchObject({ taken: 'elsewhere', room: true });
    expect(await a.intake.watched()).toMatchObject([{ noRoom: true, late: true }]);
    const deps = depsOf(a.intake);
    for (const stored of ['not json', '{}', '[["x",{"noRoom":true}],["y",null],3]']) {
      const again = new Intake({ ...deps, kept: { getSetting: async () => stored, putSetting: async () => undefined } });
      expect(await again.watched()).toEqual([]);
    }
  });

  it('is announced when room returns, and then the service\'s verdict decides', async () => {
    const { a, clock, expectations } = await offComputer();
    expectations.room = false;
    const at = clock.t;
    await a.intake.take(arrival());
    expectations.room = true;
    clock.t += 5 * 60_000;
    const answer = await a.intake.take(arrival());
    expect(answer.taken).toBe('elsewhere');
    expect(answer).not.toHaveProperty('room');
    expect([...expectations.announced]).toEqual([[`${MY_FACTORY_ID}|issue-1`, at + claimWindowMs(2)]]);
    clock.t = at + claimWindowMs(2);
    expect(await missedArrivals({
      watched: () => a.intake.watched(), verdict: () => undefined, factories: async () => [a.factory],
      arrivals: () => a.arrivals.list(), computers: async () => OFF, nameOf: (d) => d, now: () => clock.t,
    })).toEqual([]);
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

/** An intake on the fake service itself, through the real claims; `call` may answer in its place. */
async function onService(a: Awaited<ReturnType<typeof offComputer>>['a'], clock: { t: number }, call: (answer: () => Promise<unknown>) => Promise<unknown>) {
  const service = new FakeService();
  service.held.generation = 1;
  service.held.expectationNow = () => clock.t;
  const device = await service.registerDevice('token', 'Studio');
  const claims = new JobExpectations(() => ({
    key: { idKey: Buffer.alloc(32, 1), adk: Buffer.alloc(32, 2), generation: 1 }, device: device.id, name: device.name,
    call: (method, path, body) => call(() => service.call('token', device.id, method, path, body)),
  }), () => clock.t);
  const state = async () => {
    const verdicts = new JobVerdicts(claims, () => clock.t);
    await verdicts.read();
    return verdicts.getArrival(MY_FACTORY_ID, 'issue-1')?.state;
  };
  return { service, state, intake: new Intake({ ...depsOf(a.intake), claims: () => claims }) };
}

it('a first announcement the service refuses with a time limit of its own is made again', async () => {
  const { a, clock } = await offComputer();
  let slow = true;
  const { intake, state } = await onService(a, clock, async (answer) => { if (slow) throw new ServiceRefusal(408, 'http', 'The service answered 408.'); return answer(); });
  expect(await intake.take(arrival())).toMatchObject({ taken: 'elsewhere', until: clock.t + JOB_STAGGER_MS });
  slow = false;
  clock.t += JOB_STAGGER_MS;
  expect(await intake.take(arrival())).not.toHaveProperty('until');
  expect(await state()).toBe('open');
});

it('an announcement that gets there just after its deadline is made again with a new one', async () => {
  const { a, clock } = await offComputer();
  let down = true;
  const { intake, service, state } = await onService(a, clock, async (answer) => { if (down) throw new Error('fetch failed'); return answer(); });
  await intake.take(arrival());
  // Just before the deadline here, just after it on the service.
  down = false;
  clock.t += claimWindowMs(2) - 10;
  service.held.expectationNow = () => clock.t + 20;
  const until = clock.t + 10;
  expect(await intake.take(arrival())).toMatchObject({ taken: 'elsewhere', until });
  expect(await state()).toBeUndefined();
  clock.t = until;
  expect(await intake.take(arrival())).not.toHaveProperty('until');
  expect(await state()).toBe('open');
});

it('one the service has not answered for never says the account is full, also once this computer may take it', async () => {
  const { a, clock, expectations } = await offComputer();
  let takes = false;
  const intake = new Intake({ ...depsOf(a.intake), takesWork: () => takes });
  expectations.down = true;
  await intake.take(arrival());
  clock.t += claimWindowMs(2);
  const until = clock.t + LATE_RETRY_MS;
  expect(await intake.take(arrival())).toMatchObject({ taken: 'elsewhere', until });
  takes = true;
  expectations.down = false;
  clock.t += 60_000;
  const waits = await intake.take(arrival());
  expect(waits).toMatchObject({ taken: 'wait', until });
  expect(waits).not.toHaveProperty('room');
  clock.t = until;
  expect((await intake.take(arrival())).taken).toBe('started');
});

it('arrivals that keep coming do not put off asking the service again', async () => {
  const { a, clock, expectations } = await offComputer();
  expectations.room = false;
  await a.intake.take(arrival('first'));
  expectations.room = true;
  const came = ['first'];
  for (let n = 0; n < 15; n++) {
    clock.t += 20_000;
    came.push(`later-${n}`);
    for (const key of came) await a.intake.take(arrival(key));
  }
  expect(expectations.announced.size).toBe(came.length);
});

it('a claim refused for room is what its deadline and a restart go by, when its announcement was never answered', async () => {
  const { a, clock, expectations } = await offComputer();
  const settings = memoryPersistence();
  const claims = { ...expectations.for('dev-a'), announceArrival: async () => 'unreachable' as const };
  const start = () => new Intake({ ...depsOf(a.intake), takesWork: () => true, claims: () => claims, kept: settings });
  const intake = start();
  expectations.down = true;
  expect(await intake.take(arrival())).toMatchObject({ taken: 'wait' });
  expectations.down = false;
  expectations.room = false;
  clock.t += claimWindowMs(2);
  expect(await intake.take(arrival())).toMatchObject({ taken: 'wait', room: true });
  const late = await intake.watched();
  expect(late).toMatchObject([{ key: 'issue-1', noRoom: true, late: true }]);
  expect(await start().watched()).toEqual(late);
});

it.each([
  ['nothing is answered any more', 'unreachable', 'unreachable'],
  ['only the claim is not answered', 'no-room', 'unreachable'],
  ['the key changed', 'unreachable', 'again'],
] as const)('one known to lack room still says so, and is listed at its deadline, when %s', async (_name, announce, claim) => {
  const { a, clock, expectations } = await offComputer();
  let full = true;
  let asked = 0;
  const service = expectations.for('dev-a');
  const intake = new Intake({ ...depsOf(a.intake), takesWork: () => true, claims: () => ({
    ...service,
    announceArrival: async (...args: Parameters<NonNullable<typeof service.announceArrival>>) => (full ? 'no-room' as const : announce === 'no-room' ? announce : service.announceArrival!(...args)),
    claimArrival: async (...args: Parameters<typeof service.claimArrival>) => { asked++; return full ? 'no-room' as const : expectations.down ? claim : service.claimArrival(...args); },
  }) });
  expect(await intake.take(arrival())).toMatchObject({ taken: 'wait', room: true });
  full = false;
  expectations.down = true;
  clock.t += JOB_STAGGER_MS;
  expect(await intake.take(arrival())).toMatchObject({ taken: 'wait', room: true });
  expect(await intake.watched()).toMatchObject([{ noRoom: true }]);
  clock.t += claimWindowMs(2);
  expect(await intake.take(arrival())).toMatchObject({ taken: 'wait', room: true, until: clock.t + LATE_RETRY_MS });
  expect(await intake.watched()).toMatchObject([{ noRoom: true, late: true }]);
  // Asked at the slower pace from then on, and taken once the service answers.
  const before = asked;
  clock.t += JOB_STAGGER_MS;
  await intake.take(arrival());
  expect(asked).toBe(before);
  expectations.down = false;
  clock.t += LATE_RETRY_MS;
  expect((await intake.take(arrival())).taken).toBe('started');
});

it('is listed again before a window is let in after a restart, so it is not told twice', async () => {
  const { laptop } = await account();
  const at = Date.now();
  await laptop.workspace.factories.change((b) => ({ book: bookWithNewFactory(b, 'shop', { at, by: laptop.id() }, { name: 'Shop', projects: ['example.com/app'] }, at), answer: undefined }));
  const waits = (key: string, more: object) => [`shop|${key}`, { factory: 'shop', factoryName: 'Shop', key, label: 'the address Errors', at, on: [], until: at - 1, noRoom: true, ...more }];
  await laptop.workspace.settings.putSetting('arrivals.waiting', JSON.stringify([waits('told', { late: true }), waits('untold', {})]));
  const inputs = startWorkflowInputs(laptop.workspace, laptop.runtime, laptop.desk, [], { takesWork: () => true, verdicts: { arrival: () => undefined, onChange: () => () => undefined } });
  try {
    await inputs.ready;
    // The one whose time ended while this computer was off comes later, and is told then.
    expect((await laptop.runtime.workflows.view()).missed.map((m) => m.key)).toEqual(['shop|told|no-room']);
  } finally {
    await inputs.close();
    await closeDesks();
  }
});

it('one source that cannot be read hides nothing of the others, and what was last known of it stays', async () => {
  const { a, clock } = await offComputer();
  await a.service.setSwitch('ticket', true);
  const tickets = { ...inputOf('tickets', { kind: 'ticket', source: null, assigned: true, label: null }, a.factory.inputs[0]!.pin, 'Tickets') };
  a.factory.inputs = [a.factory.inputs[0]!, tickets];
  const other = { ...a.factory, id: 'other', name: 'Other' };
  const background = new Background();
  let broken = false;
  let waits = true;
  const looks: string[][] = [];
  const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const sources = new InputSources({
    reader: { inputs: async () => [{ factory: other, input: tickets }, { factory: a.factory, input: a.factory.inputs[0]! }], switches: () => a.service.switches(), onChange: () => () => {} },
    intake: { take: async (one) => (one.factory === 'other' || waits ? { taken: 'wait', until: clock.t + 60_000, room: true, why: 'x' } : { taken: 'started', arrival: 'a', run: null }) },
    registry: background, now: () => clock.t, looked: (noRoom) => looks.push([...noRoom]),
    sources: [
      { kind: 'ticket', look: async () => { if (broken) throw new Error('no answer'); return [{ ...arrival('t'), factory: 'other', input: 'tickets' }]; }, onChange: () => () => {} },
      { kind: 'hook', look: async () => [arrival()], onChange: () => () => {} },
    ],
  });
  const pass = async () => { sources.kick(); await background.quiesce({ debounces: 'leave' }); return looks.at(-1); };
  try {
    waits = false;
    expect(await pass()).toEqual(['other']);
    broken = true;
    waits = true;
    expect(await pass()).toEqual([MY_FACTORY_ID, 'other'].sort());
    waits = false;
    expect(await pass()).toEqual(['other']);
    await a.service.setSwitch('ticket', false);
    expect(await pass()).toEqual([]);
  } finally { said.mockRestore(); await sources.close(); }
});

it('a pass over the inputs says which factories wait for room, on a computer that takes nothing too, and clears it', async () => {
  const { a, clock, expectations } = await offComputer();
  const background = new Background();
  let settled = 0;
  const sources = new InputSources({
    reader: { inputs: async () => [{ factory: a.factory, input: a.factory.inputs[0]! }], switches: () => a.service.switches(), onChange: () => () => {} },
    intake: a.intake, registry: background, now: () => clock.t, looked: (noRoom) => a.service.setNoRoom(noRoom),
    sources: [{ kind: 'hook', look: async () => [arrival()], settled: async () => { settled++; }, onChange: () => () => {} }],
  });
  try {
    expectations.room = false;
    sources.kick();
    await expect.poll(async () => (await a.service.view()).noRoom).toEqual([MY_FACTORY_ID]);
    // Not settled: its source keeps it, so its announcement can still be made.
    expect(settled).toBe(0);
    expectations.room = true;
    clock.t += 60_000;
    sources.kick();
    await expect.poll(async () => (await a.service.view()).noRoom).toBeUndefined();
    expect(settled).toBeGreaterThan(0);
  } finally { await sources.close(); }
});
