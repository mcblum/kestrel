import { frameIsOurs } from './hook.ts';
import { collectedId } from './collect.ts';
import type { FactoryInputSpec } from '@kestrel/agent-contract/factories';
// One computer takes what arrived at a factory (workflows/inputs/intake.ts): two computers and one arrival record and
// start it once; the next takes over when the first does not answer; a repeat of the same key takes nothing; a kind that
// is off takes nothing; with no account it just takes it; an input that pins a workflow starts its run there (an address's
// run with the outside gate, its messages sent without one), and one that pins none is recorded for the foreman.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JOB_STAGGER_MS } from '../../shared/job-step.ts';
import { MY_FACTORY_ID, type NotifyChannel } from '@kestrel/agent-contract/factories';
import { OUTSIDE_GATE, OUTSIDE_GATE_NAME, type Arrival } from '@kestrel/agent-contract/workflows';
import { sendNotify } from '../notify-send.ts';
import { StepActions } from '../step-actions.ts';
import { claimWindowMs, Intake, LATE_RETRY_MS } from './intake.ts';
import { computer, FakeExpectations, inputOf } from './test-support.ts';
import { until } from '../../test-agent.ts';
import { FakeService } from '../../connect/link/connect-fakes.ts';
import { JobExpectations } from '../../connect/link/job-expectations.ts';

const triage = { name: 'Triage', project: 'example.com/app', on: ['Studio', 'Worker'], start: 'look', stages: { look: { does: { role: 'build' }, prompt: 'Look into it.', readOnly: true, to: [{ stage: 'end' }] } } };
const shipping = { ...triage, name: 'Ship it', on: [], stages: { look: { does: { role: 'build' }, prompt: 'Fix it.', to: [{ stage: 'open' }] }, open: { does: { action: 'open-request' }, to: [{ stage: 'end' }] } } };
const arrival = (input: string, key = 'issue-1'): Arrival => ({ factory: MY_FACTORY_ID, input, text: 'TypeError in checkout', data: { level: 'error' }, key, from: { kind: 'hook', label: 'the address Errors', repository: null } });

describe('one computer takes what arrived at a factory', () => {
  let clock: { t: number };
  let expectations: FakeExpectations;

  beforeEach(() => {
    clock = { t: 1_000_000 };
    expectations = new FakeExpectations();
  });

  /** Two computers of one account holding the same workflow and the same address pinned to it. */
  async function two() {
    const a = computer('dev-a', ['Studio'], expectations, clock);
    const b = computer('dev-b', ['Worker'], expectations, clock);
    const { id } = await a.service.save(null, triage);
    const saved = await a.service.book.book();
    await b.service.book.change(() => ({ book: saved, answer: undefined }));
    for (const c of [a, b]) {
      await c.service.setSwitch('hook', true);
      c.factory.inputs = [inputOf('errors', { kind: 'hook', id: 'h1', signature: null, dedupe: null }, { workflow: id, project: null }, 'Errors')];
    }
    return { a, b, id };
  }

  it('keeps in the factory\'s history a schedule no computer could run, once, and starts nothing', async () => {
    const { a } = await two();
    a.factory.inputs = [inputOf('hourly', { kind: 'schedule', schedule: { rule: 'FREQ=HOURLY', zone: 'UTC', from: '2026-01-01T00:00' }, text: 'Look.' }, null, 'Hourly')];
    const due = { ...arrival('hourly', 'schedule|hourly|1'), from: { kind: 'schedule' as const, label: 'its schedule', repository: null } };
    await a.intake.couldNotStart(due, '"Attic" is not in your account.');
    await a.intake.couldNotStart(due, 'Again.');
    expect(await a.arrivals.list()).toMatchObject([{ decision: 'failed', reason: '"Attic" is not in your account.', source: { name: 'Hourly' }, runs: [] }]);
    expect(await a.service.runs.list()).toEqual([]);
  });

  const collecting: FactoryInputSpec[] = [
    { kind: 'hook', id: 'hook-1', signature: null, dedupe: null },
    { kind: 'schedule', schedule: { rule: 'FREQ=DAILY', zone: 'UTC', from: '2026-12-13T09:00' }, text: 'Check the queue' },
    { kind: 'ticket', source: null, assigned: true, label: null },
    { kind: 'pull-request', on: 'review-request', label: null },
  ];
  it.each(collecting)('collects $kind without a run, an arrivals-book entry, or a notice', async (spec) => {
    const a = computer('dev-a', ['Studio'], expectations, clock);
    const b = computer('dev-b', ['Worker'], expectations, clock);
    for (const c of [a, b]) {
      await c.service.setSwitch(spec.kind, true);
      c.factory.inputs = [{ ...inputOf('collecting', spec), collect: 'inbox' }];
    }
    const source = { ...arrival('collecting', `${spec.kind}|example-1`), from: { kind: spec.kind, label: 'Source', repository: null } };
    const first = await a.intake.take(source);
    expect(first).toEqual({ taken: 'collected', record: collectedId(source.key) });
    expect(frameIsOurs(first)).toBe(true);
    expect(frameIsOurs(await b.intake.take(source))).toBe(false);
    const record = await a.store.get(MY_FACTORY_ID, 'inbox', collectedId(source.key));
    expect(record?.fields).toMatchObject({ seen: false, from: 'Source', level: 'error', arrivalKey: source.key, arrivedAt: clock.t });
    expect(a.host.leads).toEqual([]);
    expect(b.host.leads).toEqual([]);
    expect(await a.service.runs.list()).toEqual([]);
    expect(await a.arrivals.list()).toEqual([]);
    expect(await b.arrivals.list()).toEqual([]);
    expect(expectations.announced.size).toBe(0);
    expect(await a.store.collected(MY_FACTORY_ID)).toEqual([{ collection: 'inbox', input: 'collecting', count: 1, lastAt: clock.t }]);
    if (spec.kind === 'ticket') {
      await a.store.put(MY_FACTORY_ID, 'inbox', record!.id, { seen: true }, 'User');
      clock.t++;
      expect(await a.intake.take({ ...source, text: 'Ticket changed' })).toEqual(first);
      expect(await a.store.get(MY_FACTORY_ID, 'inbox', record!.id)).toMatchObject({ fields: { seen: true, text: 'Ticket changed' } });
      expect(await a.store.collections(MY_FACTORY_ID)).toMatchObject([{ name: 'inbox', count: 1 }]);
    }
  });

  it('collects nothing while the service refuses the quiet claim, and collects once it takes one', async () => {
    const service = new FakeService();
    service.held.generation = 1;
    service.held.expectationNow = () => clock.t;
    service.held.legacyNotices = true;
    const { id: device } = await service.registerDevice('token', 'Studio');
    const key = { idKey: Buffer.alloc(32, 1), adk: Buffer.alloc(32, 2), generation: 1 };
    const claims = new JobExpectations(() => ({ key, device, name: 'Studio', call: (method, path, body) => service.call('token', device, method, path, body) }), () => clock.t);
    const a = computer('dev-a', ['Studio'], Object.assign(new FakeExpectations(), { for: () => claims }), clock);
    await a.service.setSwitch('hook', true);
    a.factory.inputs = [{ ...inputOf('collecting', collecting[0]!), collect: 'inbox' }];
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await a.intake.take(arrival('collecting'))).toMatchObject({ taken: 'wait', why: 'The collection claim is not available yet.' });
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('refused the claim of an arrival (400 bad-request)'));
      // What the input and its factory are called stays out of the log.
      expect(logged.mock.calls.flat().join('\n')).not.toMatch(/My factory|Errors/);
    } finally {
      logged.mockRestore();
    }
    expect(await a.store.collected(MY_FACTORY_ID)).toEqual([]);
    service.held.legacyNotices = false;
    expect(await a.intake.take(arrival('collecting'))).toMatchObject({ taken: 'collected' });
  });

  it('two computers and one arrival: only the first in `on` takes it, records it once and starts its run', async () => {
    const { a, b } = await two();
    const fromA = await a.intake.take(arrival('errors'));
    const fromB0 = await b.intake.take(arrival('errors'));
    expect(fromA).toMatchObject({ taken: 'started' });
    expect(fromB0.taken).toBe('wait');
    clock.t += JOB_STAGGER_MS;
    expect((await b.intake.take(arrival('errors'))).taken).toBe('done');
    await a.background.quiesce();
    expect(a.host.leads).toEqual([{ project: 'p1', does: { role: 'build' }, readOnly: true, id: 'lead1' }]);
    expect(b.host.leads).toEqual([]);
    const [record] = await a.arrivals.list();
    expect(record).toMatchObject({ factory: MY_FACTORY_ID, key: 'issue-1', decision: 'pinned', by: 'input', source: { kind: 'hook', name: 'Errors', input: 'errors' } });
    expect(record!.runs).toHaveLength(1);
    expect(await b.arrivals.list()).toEqual([]);
  });

  it('the next computer takes over when the first does not answer', async () => {
    const { b } = await two();
    // The first claimed it and went quiet.
    await expectations.for('dev-a').claimArrival(MY_FACTORY_ID, 'issue-1', 'x', 60);
    expect((await b.intake.take(arrival('errors'))).taken).toBe('wait');
    clock.t += JOB_STAGGER_MS;
    expect((await b.intake.take(arrival('errors'))).taken).toBe('wait');
    expectations.t = 61_000;
    expect((await b.intake.take(arrival('errors'))).taken).toBe('started');
  });

  it('is never taken twice for one key, and the run is led by its first stage, carrying the arrival', async () => {
    const { a } = await two();
    const first = await a.intake.take(arrival('errors'));
    await a.background.quiesce();
    expect(await a.intake.take(arrival('errors'))).toEqual({ taken: 'done', why: 'It was taken already.', recorded: true });
    const [run] = await a.service.runs.list();
    expect(run!.lead).toBe('lead1');
    expect(run!.input).toMatchObject({ kind: 'hook', key: 'issue-1', from: 'the address Errors', data: { level: 'error' }, session: null, arrival: (first as { arrival: string }).arrival });
  });

  it('a flood for one key takes it once', async () => {
    const { a } = await two();
    const answers = await Promise.all(Array.from({ length: 20 }, () => a.intake.take(arrival('errors'))));
    expect(answers.filter((x) => x.taken === 'started')).toHaveLength(1);
    await a.background.quiesce();
    expect(await a.service.runs.list()).toHaveLength(1);
    expect(await a.arrivals.list()).toHaveLength(1);
  });

  it('a kind that is off, or an input switched off, takes nothing and says why', async () => {
    const { a } = await two();
    await a.service.setSwitch('hook', false);
    expect(await a.intake.take(arrival('errors'))).toMatchObject({ taken: 'refused', why: expect.stringContaining('Settings → Factories → Inputs') });
    await a.service.setSwitch('hook', true);
    a.factory.inputs = [{ ...a.factory.inputs[0]!, on: false }];
    expect(await a.intake.take(arrival('errors'))).toEqual({ taken: 'refused', why: '"Errors" is switched off.' });
    expect(await a.arrivals.list()).toEqual([]);
  });

  it('an input the factory no longer has takes nothing', async () => {
    const { a } = await two();
    expect(await a.intake.take(arrival('gone'))).toEqual({ taken: 'refused', why: 'My factory has no such input any more.' });
  });

  it('with no account and one computer it just takes it', async () => {
    const solo = computer('local', [], null, clock);
    const { id } = await solo.service.save(null, { ...triage, on: [] });
    await solo.service.setSwitch('hook', true);
    solo.factory.inputs = [inputOf('errors', { kind: 'hook', id: 'h1', signature: null, dedupe: null }, { workflow: id, project: null })];
    expect((await solo.intake.take(arrival('errors'))).taken).toBe('started');
  });

  it("an address's run waits at the outside gate before anything leaves the computer, decided when it starts", async () => {
    const solo = computer('local', [], null, clock);
    const { id } = await solo.service.save(null, shipping);
    await solo.service.setSwitch('hook', true);
    solo.factory.inputs = [inputOf('errors', { kind: 'hook', id: 'h1', signature: null, dedupe: null }, { workflow: id, project: null })];
    await solo.intake.take(arrival('errors'));
    await solo.background.quiesce();
    const [run] = await solo.service.runs.list();
    expect(Object.values(run!.def.stages).map((s) => s.name)).toContain(OUTSIDE_GATE_NAME);
    // The workflow itself is unchanged: the gate is the run's.
    expect(Object.values((await solo.service.workflow(id)).def.stages).map((s) => s.name)).not.toContain(OUTSIDE_GATE_NAME);
  });

  it.each([
    { channel: 'Kestrel', posts: [], told: ['Down: TypeError'] },
    { channel: 'On call', posts: [['https://hooks.example.com/a', { text: 'Down: TypeError' }]], told: [] },
  ])("an address's run sends its message to $channel without waiting, then waits before its request", async ({ channel, posts, told }) => {
    const solo = computer('local', [], null, clock);
    const post = vi.fn(async () => {});
    const channels: NotifyChannel[] = [{ name: 'On call', kind: 'slack', secret: 'hook' }];
    solo.runner.useActions(new StepActions({
      now: () => clock.t, current: (id) => solo.service.runs.get(id), tickets: null, requests: null, store: null,
      notify: (run, name, text, pager) => sendNotify({ channels: () => channels, secret: async () => 'https://hooks.example.com/a', transport: { post } }, name, text, { workflow: run.def.name, run: run.id, stage: run.at ?? '' }, run.project, pager),
    }));
    const { id } = await solo.service.save(null, { ...triage, on: [], stages: {
      look: { ...triage.stages.look, to: [{ stage: 'page' }] },
      page: { does: { action: 'notify', channel }, prompt: 'Down: {{look.summary}}', to: [{ stage: 'open' }] },
      open: { does: { action: 'open-request' }, to: [{ stage: 'end' }] },
    } });
    await solo.service.setSwitch('hook', true);
    solo.factory.inputs = [inputOf('errors', { kind: 'hook', id: 'h1', signature: null, dedupe: null }, { workflow: id, project: null })];
    await solo.intake.take(arrival('errors'));
    await solo.background.quiesce();
    await solo.runner.report('lead1', { outcome: 'done', to: 'page', headline: 'Found it', summary: 'TypeError', evidence: [] });
    solo.runner.turnEnded('lead1', null);
    for (let i = 0; i < 2; i++) {
      await solo.runner.actionsNow();
      await solo.background.quiesce();
    }
    const [run] = await solo.service.runs.list();
    expect(post.mock.calls).toEqual(posts);
    expect((run!.told ?? []).map((t) => t.text)).toEqual(told);
    // The message went with no gate shown; the only one is before the request.
    expect(run).toMatchObject({ state: 'waiting', at: OUTSIDE_GATE });
    expect(solo.host.gates).toEqual([OUTSIDE_GATE]);
  });

  it('sends a linked message once after Resume, and not while paused, when Pause came during its lookup', async () => {
    const solo = computer('local', [], null, clock);
    const notify = vi.fn(async () => ({ kestrel: false, line: 'Sent' }));
    let release!: () => void;
    const answered = new Promise<void>((resolve) => { release = resolve; });
    let begun!: () => void;
    const asked = new Promise<void>((resolve) => { begun = resolve; });
    solo.runner.useActions(new StepActions({
      now: () => clock.t, current: (id) => solo.service.runs.get(id), tickets: null, requests: null, store: null, notify,
      artifactUrl: async () => { begun(); await answered; return 'https://example.test/open#x'; },
    }));
    const { id } = await solo.service.save(null, { ...triage, on: [], stages: {
      look: { ...triage.stages.look, to: [{ stage: 'page' }] },
      page: { does: { action: 'notify', channel: 'On call' }, prompt: '{{look.artifactUrl}}', to: [{ stage: 'open' }] },
      open: { does: { action: 'open-request' }, to: [{ stage: 'end' }] },
    } });
    await solo.service.setSwitch('hook', true);
    solo.factory.inputs = [inputOf('errors', { kind: 'hook', id: 'h1', signature: null, dedupe: null }, { workflow: id, project: null })];
    await solo.intake.take(arrival('errors'));
    await solo.background.quiesce();
    await solo.runner.report('lead1', { outcome: 'done', to: 'page', headline: 'Found it', summary: 'TypeError', evidence: [] });
    solo.runner.turnEnded('lead1', null);
    await asked;
    const run = (await solo.service.runs.list())[0]!;
    await solo.runner.control(run.id, { type: 'pause' });
    release();
    await solo.background.quiesce();
    expect(notify).not.toHaveBeenCalled();
    // Nothing else looks at the actions here: Resume does.
    await solo.runner.control(run.id, { type: 'resume' });
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    await solo.background.quiesce();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('leaves an unpinned arrival for a computer that can run a factory workflow', async () => {
    const { a, b, id } = await two();
    for (const c of [a, b]) {
      await c.service.save(id, { ...triage, on: ['worker'] });
      c.factory.inputs = [inputOf('inbox', { kind: 'hook', id: 'h2', signature: null, dedupe: null }, null, 'Inbox')];
    }
    expect(await a.intake.take(arrival('inbox'))).toMatchObject({ taken: 'elsewhere' });
    expect(await a.arrivals.list()).toEqual([]);
    expect(await b.intake.take(arrival('inbox'))).toMatchObject({ taken: 'started', run: null });
    expect(await b.arrivals.list()).toMatchObject([{ decision: 'pending' }]);
  });

  it('what no input pins is recorded for the foreman and starts nothing', async () => {
    const solo = computer('local', [], null, clock);
    await solo.service.setSwitch('hook', true);
    solo.factory.inputs = [inputOf('inbox', { kind: 'hook', id: 'h2', signature: null, dedupe: null }, null, 'Inbox')];
    expect(await solo.intake.take(arrival('inbox'))).toMatchObject({ taken: 'started', run: null });
    expect(await solo.service.runs.list()).toEqual([]);
    expect(await solo.arrivals.list()).toEqual([expect.objectContaining({ decision: 'pending', by: null, routes: [], runs: [], text: 'TypeError in checkout' })]);
  });

  it('a pinned run that cannot start marks the arrival failed with the reason', async () => {
    const solo = computer('local', [], null, clock);
    const { id } = await solo.service.save(null, { ...triage, on: [] });
    await solo.service.setSwitch('hook', true);
    solo.factory.inputs = [inputOf('errors', { kind: 'hook', id: 'h1', signature: null, dedupe: null }, { workflow: id, project: null })];
    solo.host.projectFor = async () => null;
    expect(await solo.intake.take(arrival('errors'))).toMatchObject({ taken: 'started', run: null });
    expect((await solo.arrivals.list())[0]).toMatchObject({ decision: 'failed', reason: expect.stringContaining('not a project on this computer') });
  });

  it('with Kestrel Connect unreachable, an arrival any computer of the account may take waits for the claim, whatever this computer knew of the account before', async () => {
    const a = computer('dev-a', ['Studio'], expectations, clock);
    const { id } = await a.service.save(null, shipping);
    await a.service.setSwitch('hook', true);
    a.factory.inputs = [inputOf('errors', { kind: 'hook', id: 'h1', signature: null, dedupe: null }, { workflow: id, project: null }, 'Errors')];
    const deps = (a.intake as unknown as { deps: ConstructorParameters<typeof Intake>[0] }).deps;
    const offline = new Intake({ ...deps, claims: () => null });
    expect(await offline.take(arrival('errors'))).toMatchObject({ taken: 'wait', why: expect.stringContaining('could not be reached') });
    expect(await a.arrivals.list()).toEqual([]);
    // The claim is the only thing that lets it go on: once the service answers, it is taken.
    expect((await new Intake(deps).take(arrival('errors'))).taken).toBe('started');
    expect(await a.service.runs.list()).toHaveLength(1);
  });

  it('two computers that may both take an arrival, with the claim service unavailable, both wait', async () => {
    const { a, b } = await two();
    for (const c of [a, b]) {
      const { id } = await c.service.save(null, shipping);
      c.factory.inputs = [inputOf('any', { kind: 'hook', id: 'h9', signature: null, dedupe: null }, { workflow: id, project: null }, 'Any')];
      const deps = (c.intake as unknown as { deps: ConstructorParameters<typeof Intake>[0] }).deps;
      const offline = new Intake({ ...deps, claims: () => null });
      expect((await offline.take(arrival('any'))).taken).toBe('wait');
      expect(await c.arrivals.list()).toEqual([]);
      expect(await c.service.runs.list()).toEqual([]);
    }
  });

  it('a run an input starts is first stored already started, so a restart never finds one that has not', async () => {
    const solo = computer('local', [], null, clock);
    const { id } = await solo.service.save(null, { ...triage, on: [] });
    await solo.service.setSwitch('hook', true);
    solo.factory.inputs = [inputOf('errors', { kind: 'hook', id: 'h1', signature: null, dedupe: null }, { workflow: id, project: null })];
    const written: { at: string | null; visits: number; state: string }[] = [];
    solo.service.runs.onChange(async () => {
      for (const run of await solo.service.runs.list()) written.push({ at: run.at, visits: run.visits, state: run.state });
    });
    expect((await solo.intake.take(arrival('errors'))).taken).toBe('started');
    await solo.background.quiesce();
    expect(written.length).toBeGreaterThan(0);
    expect(written.filter((w) => w.at === null && w.visits === 0 && w.state === 'running')).toEqual([]);

    // Kestrel stops right after that first write, before the stage's session starts and before the arrival names the
    // run: the boot starts the stage, and the arrival's next look links the run without starting another.
    const [run] = await solo.service.runs.list();
    await solo.arrivals.change((await solo.arrivals.list())[0]!.id, (held) => ({ write: { ...held!, runs: [] }, answer: undefined }));
    const deps = (solo.intake as unknown as { deps: ConstructorParameters<typeof Intake>[0] }).deps;
    const runsOf = async (record: string) => (await solo.service.runs.list()).filter((r) => r.input.arrival === record).map((r) => r.id);
    expect(await new Intake({ ...deps, runsOf }).take(arrival('errors'))).toMatchObject({ taken: 'started', run: run!.id });
    expect(await solo.service.runs.list()).toHaveLength(1);
  });

  it('an arrival recorded as pinned whose start was cut short is finished on the next look: started once, or its run linked', async () => {
    const solo = computer('local', [], null, clock);
    const { id } = await solo.service.save(null, { ...triage, on: [] });
    await solo.service.setSwitch('hook', true);
    solo.factory.inputs = [inputOf('errors', { kind: 'hook', id: 'h1', signature: null, dedupe: null }, { workflow: id, project: null })];
    const deps = (solo.intake as unknown as { deps: ConstructorParameters<typeof Intake>[0] }).deps;
    // Kestrel stops after the record is written and before the run exists.
    void new Intake({ ...deps, runner: { startFromInput: () => new Promise(() => undefined) } }).take(arrival('errors'));
    await until(async () => (await solo.arrivals.list()).length === 1, 'the arrival record');
    expect((await solo.arrivals.list())[0]).toMatchObject({ decision: 'pinned', runs: [] });
    const again = await new Intake(deps).take(arrival('errors'));
    expect(again).toMatchObject({ taken: 'started', run: expect.any(String) });
    expect(frameIsOurs(again)).toBe(true);
    expect(await solo.service.runs.list()).toHaveLength(1);
    expect((await solo.arrivals.list())[0]!.runs).toHaveLength(1);
    expect((await new Intake(deps).take(arrival('errors'))).taken).toBe('done');

    // Kestrel stops after the run exists and before the record names it: the run is linked, and no second one starts.
    void new Intake({ ...deps, runner: { startFromInput: () => new Promise(() => undefined) } }).take(arrival('errors', 'issue-2'));
    await until(async () => (await solo.arrivals.list()).length === 2, 'the second arrival record');
    const linked = await new Intake({ ...deps, runsOf: async () => ['run-made-before'] }).take(arrival('errors', 'issue-2'));
    expect(linked).toMatchObject({ taken: 'started', run: 'run-made-before' });
    expect(await solo.service.runs.list()).toHaveLength(1);
  });

  it('with no room at the service nothing starts, on one computer or several, and it is taken once when room returns', async () => {
    const { a, b } = await two();
    expectations.room = false;
    const waiting = await a.intake.take(arrival('errors'));
    expect(waiting).toMatchObject({ taken: 'wait', until: clock.t + JOB_STAGGER_MS, room: true });
    await b.intake.take(arrival('errors'));
    clock.t += JOB_STAGGER_MS;
    expect(await b.intake.take(arrival('errors'))).toMatchObject({ taken: 'wait', room: true });
    const alone = computer('dev-c', ['Studio'], expectations, clock);
    const { id } = await alone.service.save(null, { ...triage, on: ['Studio'] });
    await alone.service.setSwitch('hook', true);
    alone.factory.inputs = [inputOf('only', { kind: 'hook', id: 'h2', signature: null, dedupe: null }, { workflow: id, project: null })];
    expect(await alone.intake.take(arrival('only', 'issue-2'))).toMatchObject({ taken: 'wait', room: true });
    for (const c of [a, b, alone]) expect(await c.arrivals.list()).toEqual([]);
    expectations.room = true;
    clock.t += JOB_STAGGER_MS;
    expect(await a.intake.take(arrival('errors'))).toMatchObject({ taken: 'started' });
    expect((await b.intake.take(arrival('errors'))).taken).toBe('done');
    expect((await alone.intake.take(arrival('only', 'issue-2'))).taken).toBe('started');
  });

  it('an arrival with no room for its whole window goes on waiting, asked for more slowly, and is taken when room returns', async () => {
    const { a } = await two();
    expectations.room = false;
    await a.intake.take(arrival('errors'));
    clock.t += claimWindowMs(2) - 1;
    expect((await a.intake.take(arrival('errors'))).taken).toBe('wait');
    clock.t += 1;
    const until = clock.t + LATE_RETRY_MS;
    expect(await a.intake.take(arrival('errors'))).toMatchObject({ taken: 'wait', room: true, until });
    expectations.room = true;
    clock.t += JOB_STAGGER_MS;
    expect(await a.intake.take(arrival('errors'))).toMatchObject({ taken: 'wait', room: true, until });
    clock.t = until;
    expect((await a.intake.take(arrival('errors'))).taken).toBe('started');
    expect((await a.intake.watched()).filter((w) => w.noRoom || w.late)).toEqual([]);
  });

  it('many waiting for room: none loses its time to another, and every one is taken', async () => {
    const { a } = await two();
    // Pinned to no workflow: it waits and is claimed the same, and taking this many then starts no runs, which is slow.
    a.factory.inputs = [inputOf('errors', { kind: 'hook', id: 'h1', signature: null, dedupe: null }, null, 'Errors')];
    expectations.room = false;
    const all = Array.from({ length: 230 }, (_, n) => arrival('errors', `issue-${n}`));
    for (const one of all) await a.intake.take(one);
    const first = await a.intake.watched();
    expect(first).toHaveLength(all.length);
    clock.t += claimWindowMs(2);
    for (const one of all) expect((await a.intake.take(one)).taken).toBe('wait');
    expect((await a.intake.watched()).map((w) => [w.key, w.at])).toEqual(first.map((w) => [w.key, w.at]));
    expectations.room = true;
    clock.t += LATE_RETRY_MS;
    for (const one of all) expect((await a.intake.take(one)).taken).toBe('started');
  });

  it('a schedule\'s occurrence, claimed already as its job, asks the service for nothing and waits for nothing here', async () => {
    const { a } = await two();
    expectations.room = false;
    expect((await a.intake.take(arrival('errors'), { claimed: true })).taken).toBe('started');
    expect(expectations.asked).toBe(0);
    expect(await a.intake.watched()).toEqual([]);
  });

  it('collecting waits for room too, and says so', async () => {
    const a = computer('dev-a', ['Studio'], expectations, clock);
    await a.service.setSwitch('hook', true);
    a.factory.inputs = [{ ...inputOf('collecting', collecting[0]!), collect: 'inbox' }];
    expectations.room = false;
    expect(await a.intake.take(arrival('collecting'))).toMatchObject({ taken: 'wait', room: true });
    expectations.room = true;
    expect(await a.intake.take(arrival('collecting'))).toMatchObject({ taken: 'collected' });
  });

  it('a computer that does not take factory work leaves it to the others', async () => {
    const { a } = await two();
    const off = new Intake({ ...(a.intake as unknown as { deps: ConstructorParameters<typeof Intake>[0] }).deps, takesWork: () => false });
    expect((await off.take(arrival('errors'))).taken).toBe('elsewhere');
  });
});
