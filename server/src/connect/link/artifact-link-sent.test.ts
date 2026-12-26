// A workflow message that links to a report goes out only once Kestrel Connect holds that version (kestrel-artifacts.md,
// section 22): the real sync, store, step host and engine on a fake service, with the first upload held open.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ARTIFACT_SYNC_WORDS } from '@kestrel/artifacts';
import type { ArtifactScope } from '@kestrel/agent-contract/artifacts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { newRun, parseWorkflow, workflowStep, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { artifactsKey } from '../../artifacts/key.ts';
import { ArtifactStore } from '../../artifacts/store.ts';
import { WorkflowArtifacts } from '../../artifacts/workflow-artifacts.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { SEND_WAIT_MS, StepActions } from '../../workflows/step-actions.ts';
import { stepDeps } from '../../workflows/step-host.ts';
import { ArtifactsSync, BLOCKED_RETRY_MS } from './artifacts-sync.ts';
import { FakeHeldService } from './connect-fakes.ts';
import { HeldApi } from './held-api.ts';
import { HeldObjects } from './held-objects.ts';
import { ServiceRefusal } from './service.ts';

const scope: ArtifactScope = { kind: 'project', project: 'account|example.test/team/app' };
const PAGE = 'https://share.example.test/a/_/open';
const T0 = Date.UTC(2026, 11, 25, 9, 0);
const syncs: ArtifactsSync[] = [];
afterEach(async () => {
  for (const sync of syncs.splice(0)) await sync.close();
});

/** A run whose report stage is done and is now at its notify stage. */
function atNotify(): Run {
  const parsed = parseWorkflow({
    name: 'Daily', start: 'report', limits: { stages: 30, minutes: 600 },
    stages: {
      report: { does: { role: 'build' }, prompt: 'x', to: [{ stage: 'tell' }] },
      tell: { does: { action: 'notify', channel: 'Team' }, prompt: '<{{report.artifactUrl}}|Open the full report>', retries: 0, to: [{ stage: 'end' }] },
    },
  }, { roles: BUILT_IN_ROLES, agents: [] });
  if (!parsed.ok) throw new Error(parsed.problem);
  const run = newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'Daily' }, def: parsed.workflow, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Go.', session: 'lead' }, inFactory: null }, T0);
  const events: RunEvent[] = [{ type: 'started' }, { type: 'session', stage: 'report', session: 's1' }, { type: 'report', stage: 'report', report: { outcome: 'done', to: 'tell', summary: 'Done.', evidence: [] } }];
  return events.reduce((now, event) => workflowStep(now, event, T0).run, run);
}

function world() {
  const held = new FakeHeldService();
  held.generation = 1;
  held.addDevice('desk', 'desk', 'desktop');
  const key = { generation: 1, adk: Buffer.alloc(32, 1), idKey: Buffer.alloc(32, 2) };
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-link-sent-')));
  const db = memoryPersistence();
  let clock = T0;
  const service = {
    /** An upload waits for this before it reaches the service. */
    gate: Promise.resolve() as Promise<void>,
    /** Called as an upload starts. */
    started: () => undefined as void,
    refuseRecords: false,
    /** A record read's answer waits for this. */
    readGate: null as Promise<void> | null,
    /** Called as a record read is answered and held. */
    reading: () => undefined as void,
    /** Records cannot be read, as with the network away. */
    unreachable: false,
  };
  const api = new HeldApi(async (method, path, body) => {
    if (service.refuseRecords && method === 'PUT' && path.startsWith('/held/records/')) throw new ServiceRefusal(413, 'held-full', 'Full.');
    if (service.unreachable && path === '/held/records/read') throw new Error('fetch failed');
    const answer = await held.call('desk', method, path, body);
    if (service.readGate && path === '/held/records/read') {
      service.reading();
      await service.readGate;
    }
    return answer;
  });
  const objects = new HeldObjects(async (method, path, body) => {
    if (method === 'PUT') {
      service.started();
      await service.gate;
    }
    return held.callBytes('desk', method, path, body);
  }, (method, path, body) => held.call('desk', method, path, body));
  const store = new ArtifactStore(db, dir, artifactsKey(dir, null), () => (clock += 1));
  /** The sync as this process has it; again after a restart, over the same store and service. */
  const connect = () => {
    const sync = new ArtifactsSync({
      registry: null, store, settings: db, debounceMs: 3_600_000,
      link: () => ({ api, objects, key }), account: () => true, keyFor: () => key.adk,
      placement: async () => ({ keptOff: null, project: 'p1' }), device: () => 'desk',
      objectStore: async () => ({ maxBytes: held.objectBytes }), now: () => clock,
    });
    syncs.push(sync);
    return sync;
  };
  const artifacts = new WorkflowArtifacts({ store, workflows: async () => [], computer: () => 'desk', factoriesOn: () => true });
  const posted: { text: string }[] = [];
  const steps = new StepActions({
    ...stepDeps({
      channels: async () => [{ name: 'Team', kind: 'slack', secret: 'hook' }],
      secret: async () => 'https://hooks.example.test/x',
      transport: { post: async (_url: string, body: unknown) => void posted.push(body as { text: string }) },
      lastSaved: (run: Run, stage: string) => artifacts.lastSaved(run, stage),
      openPage: async () => PAGE,
    } as unknown as Parameters<typeof stepDeps>[0]),
    now: () => clock,
    current: async () => run,
  });
  let run = atNotify();
  const apply = (event: RunEvent) => (run = workflowStep(run, event, clock).run);
  return {
    held, service, store, posted, connect, apply,
    run: () => run,
    become: (next: Run) => void (run = next),
    later: (ms: number) => void (clock += ms),
    save: (bytes = Buffer.from('# Report\n'), by = 'r1') => store.save({ scope, name: 'report.md', bytes, by: { kind: 'run', run: by, stage: 'report', session: null, title: 'Daily' } }),
    /** One look of the action module, as the runner gives it. */
    look: async () => {
      if (steps.handles(run)) await steps.pass([run], async (_id, event) => apply(event));
    },
  };
}

/** The first upload held open: resolves `begun` once it started; `release` lets it reach the service. */
function hold(service: ReturnType<typeof world>['service']) {
  let release!: () => void;
  service.gate = new Promise((resolve) => { release = resolve; });
  const begun = new Promise<void>((resolve) => { service.started = resolve; });
  return { begun, release };
}

describe('a link to a report still on its way to Kestrel Connect', () => {
  it('sends nothing while the first upload is open, and nothing once it is refused for room', async () => {
    const w = world();
    const sync = w.connect();
    await w.save(randomBytes(4_000));
    w.held.limit = 1_000;
    const upload = hold(w.service);
    const pass = sync.pass();
    await upload.begun;
    await w.look();
    expect(w.run()).toMatchObject({ state: 'waiting', at: 'tell', wait: { tone: 'working', line: expect.stringContaining('has not reached Kestrel Connect yet') } });
    upload.release();
    await pass;
    await w.look();
    expect(w.posted).toEqual([]);
    expect(w.run()).toMatchObject({ state: 'stopped', reason: expect.stringContaining(ARTIFACT_SYNC_WORDS.full) });

    // Room again: the upload's own retry sends it, and Try again posts once.
    w.held.limit = 512 * 1024 * 1024;
    w.later(BLOCKED_RETRY_MS);
    while (await sync.pass());
    w.apply({ type: 'retry' });
    await w.look();
    expect(w.posted).toHaveLength(1);
  });

  it('sends it once, to the version saved, when the upload succeeds, and is told when to look', async () => {
    const w = world();
    const sync = w.connect();
    const saved = await w.save();
    let told = 0;
    w.store.onSent(() => (told += 1));
    const upload = hold(w.service);
    const pass = sync.pass();
    await upload.begun;
    await w.look();
    await w.look();
    expect(w.posted).toEqual([]);
    upload.release();
    await pass;
    w.store.passEnded();
    w.store.passEnded();
    expect(told).toBe(1);
    await w.look();
    await w.look();
    expect(w.posted).toEqual([{ text: `<${PAGE}#artifact/${saved.record.id}/${saved.version.id}|Open the full report>` }]);
    expect(w.run().state).toBe('ended');
  });

  it('wakes the step from the sync itself, a failed pass included', async () => {
    const w = world();
    const sync = w.connect();
    await w.save();
    await w.look();
    const heard = new Promise<void>((resolve) => w.store.onSent(resolve));
    w.service.unreachable = true;
    void (sync as unknown as { runner: { run(): Promise<void> } }).runner.run().catch(() => undefined);
    await heard;
  });

  it('is not sent when the pieces are up and the record that names them was refused', async () => {
    const w = world();
    const sync = w.connect();
    const saved = await w.save();
    w.service.refuseRecords = true;
    await sync.pass();
    expect((await w.store.syncState(saved.record.id)).objects[saved.version.id]).toHaveLength(1);
    await w.look();
    expect(w.posted).toEqual([]);
    expect(w.run()).toMatchObject({ state: 'stopped', reason: expect.stringContaining(ARTIFACT_SYNC_WORDS.full) });
  });

  it('gives up at its deadline without sending, and a later try sends it', async () => {
    const w = world();
    await w.save();
    await w.look();
    w.apply({ type: 'pause' });
    w.apply({ type: 'resume' });
    w.later(SEND_WAIT_MS - 60_000);
    await w.look();
    expect(w.run().state).toBe('waiting');
    w.later(60_000);
    await w.look();
    expect(w.run()).toMatchObject({ state: 'stopped', reason: expect.stringContaining('Nothing was sent. Try again') });
    // Tried again while it is still not there: a fresh wait, not a failure at once.
    w.apply({ type: 'retry' });
    await w.look();
    expect(w.run().state).toBe('waiting');
    while (await w.connect().pass());
    await w.look();
    expect(w.posted).toHaveLength(1);
  });

  it('still waits after a pause that crossed its answer', async () => {
    const w = world();
    const sync = w.connect();
    await w.save();
    const running = w.run();
    await w.look();
    const answer: RunEvent = { type: 'action', stage: 'tell', result: { outcome: 'waiting', wait: w.run().wait! } };
    // The same answer, landing on a run paused just before it.
    const paused = workflowStep(workflowStep(running, { type: 'pause' }, T0).run, answer, T0).run;
    w.become(workflowStep(paused, { type: 'resume' }, T0).run);
    expect(w.run().state).toBe('waiting');
    while (await sync.pass());
    await w.look();
    expect(w.posted).toHaveLength(1);
  });

  it('sends nothing when the run was stopped, skipped, paused or tried again while Connect was asked', async () => {
    const controls: RunEvent[] = [{ type: 'stop', reason: 'Stopped by you.' }, { type: 'skip' }, { type: 'pause' }, { type: 'retry' }];
    for (const waited of [false, true]) for (const control of controls) {
      const w = world();
      const sync = w.connect();
      await w.save();
      if (waited) await w.look();
      expect(w.run().state).toBe(waited ? 'waiting' : 'running');
      while (await sync.pass());
      let release!: () => void;
      w.service.readGate = new Promise((resolve) => { release = resolve; });
      const reading = new Promise<void>((resolve) => { w.service.reading = resolve; });
      const look = w.look();
      await reading;
      w.apply(control);
      const after = w.run();
      w.service.readGate = null;
      release();
      await look;
      expect(w.posted).toEqual([]);
      expect(w.run()).toBe(after);
      if (control.type !== 'pause') continue;
      // Resumed, it is sent then, once.
      w.apply({ type: 'resume' });
      await w.look();
      expect(w.posted).toHaveLength(1);
    }
  });

  it('does not send late: accepted after the deadline, or a check that ends after it, takes another try', async () => {
    for (const during of [false, true]) {
      const w = world();
      const sync = w.connect();
      await w.save();
      await w.look();
      expect(w.run().state).toBe('waiting');
      if (!during) w.later(SEND_WAIT_MS);
      while (await sync.pass());
      if (during) w.service.readGate = new Promise((resolve) => { w.service.reading = () => { w.later(SEND_WAIT_MS); resolve(); }; });
      await w.look();
      w.service.readGate = null;
      expect(w.posted).toEqual([]);
      expect(w.run()).toMatchObject({ state: 'stopped', reason: expect.stringContaining('Try again to send it now') });
      w.apply({ type: 'retry' });
      await w.look();
      expect(w.posted).toHaveLength(1);
    }
  });

  it('answers for each version queued before one pass: a small one goes up past a large one refused, or stays pending', async () => {
    const w = world();
    const sync = w.connect();
    w.held.limit = 2_000;
    const large = await w.save(randomBytes(4_000), 'r0');
    const small = await w.save();
    await sync.pass();
    const record = (await w.store.get(small.record.id))!;
    expect(await w.store.sent(record, large.version)).toEqual({ state: 'refused', reason: ARTIFACT_SYNC_WORDS.full });
    expect(await w.store.sent(record, small.version)).toEqual({ state: 'held' });
    await w.look();
    expect(w.posted).toHaveLength(1);

    // A service that takes nothing just now has answered for no version.
    const busy = world();
    const later = busy.connect();
    const first = await busy.save(randomBytes(40), 'r0');
    const second = await busy.save();
    busy.service.started = () => { throw new ServiceRefusal(503, 'unavailable', 'Busy.'); };
    await later.pass();
    const both = (await busy.store.get(second.record.id))!;
    for (const v of [first.version, second.version]) expect(await busy.store.sent(both, v)).toEqual({ state: 'pending' });
  });

  it('goes by its own version: another one refused stops neither it nor the wait for it', async () => {
    const w = world();
    const sync = w.connect();
    await w.save();
    while (await sync.pass());
    // The next run's report does not fit; the artifact now carries that reason.
    w.held.limit = 1_000;
    const next = await w.save(randomBytes(4_000), 'r2');
    while (await sync.pass());
    expect((await w.store.syncState(next.record.id)).reason).toBe(ARTIFACT_SYNC_WORDS.full);
    await w.look();
    expect(w.posted).toHaveLength(1);
    // One saved after that refusal has not been tried: on its way, not refused.
    const after = await w.save(Buffer.from('small'), 'r3');
    const record = (await w.store.get(after.record.id))!;
    expect(await w.store.sent(record, after.version)).toEqual({ state: 'pending' });
    expect(await w.store.sent(record, next.version)).toEqual({ state: 'refused', reason: ARTIFACT_SYNC_WORDS.full });
  });

  it('knows after a restart what was sent before it, and waits while the service cannot be asked', async () => {
    const w = world();
    const before = w.connect();
    await w.save();
    while (await before.pass());
    await before.close();
    w.connect();
    w.service.unreachable = true;
    await w.look();
    expect(w.run().state).toBe('waiting');
    expect(w.posted).toEqual([]);
    w.service.unreachable = false;
    await w.look();
    expect(w.posted).toHaveLength(1);
  });
});
