// The updater carries out `nodeUpdateStep` (shared/node-update.ts): when it looks, what it waits for, that it restarts
// only after a last look behind the closed gate, and what it remembers of a failure. Every outside fact is a stand-in; nothing is installed.
import { describe, expect, test } from 'vitest';
import { NOT_BUSY, type FailedUpdate, type NodeBusy } from '@kestrel/agent-contract/computers';
import type { UpdateOutcome } from './runner.ts';
import { NodeUpdateStore } from './store.ts';
import { NodeUpdater } from './updater.ts';

type Ended = { ok: true } | { ok: false; reason: string };

/** `ready`: preparing ends at once; else when `prepared` is called. */
function node(over: { version?: string; desktops?: (string | null)[]; busy?: NodeBusy; service?: boolean; kind?: 'app' | 'node'; ready?: boolean } = {}) {
  const facts = { desktops: over.desktops ?? ['0.0.35'], busy: over.busy ?? NOT_BUSY, service: over.service ?? true, settled: true };
  const store = new NodeUpdateStore();
  const runs: string[] = [];
  const prepares: string[] = [];
  /** What happened, in order: the gate, each look at the node's work, the switch. */
  const events: string[] = [];
  let finish: (result: Ended) => void = () => undefined;
  let prepared: (failed: FailedUpdate | null) => void = () => undefined;
  let outcome: UpdateOutcome | null = null;
  let closed = 0;
  /** Runs as the gate closes: what slips in between the first look and the last. */
  let onHold: () => void = () => undefined;
  let onLook: () => void = () => undefined;
  const updater = new NodeUpdater({
    kind: over.kind ?? 'node',
    version: over.version ?? '0.0.34',
    name: () => 'Worker node 1',
    store,
    desktops: async () => facts.desktops,
    busy: async () => {
      events.push(closed ? 'look, closed' : 'look');
      const answer = facts.busy;
      onLook();
      return answer;
    },
    service: async () => facts.service,
    hold: () => {
      closed++;
      events.push('close');
      onHold();
      return () => {
        closed--;
        events.push('open');
      };
    },
    startsSettled: async () => facts.settled,
    prepare: (target) => {
      prepares.push(target);
      return over.ready === false ? new Promise((resolve) => (prepared = resolve)) : Promise.resolve(null);
    },
    run: (target) => {
      runs.push(target);
      events.push('switch');
      return new Promise((resolve) => (finish = resolve));
    },
    takeOutcome: () => {
      const left = outcome;
      outcome = null;
      return left;
    },
    log: () => undefined,
  });
  let told = 0;
  updater.onChange(() => told++);
  return {
    updater, store, runs, prepares, events, facts,
    closed: () => closed > 0,
    /** A look, and whatever it leads to by itself. */
    look: async () => {
      await updater.check();
      await settle();
      await updater.settled();
    },
    onHold: (then: () => void) => (onHold = then),
    onLook: (then: () => void) => (onLook = then),
    prepared: (failed: FailedUpdate | null = null) => prepared(failed),
    finish: (r: Ended) => finish(r), leave: (o: UpdateOutcome) => (outcome = o), told: () => told,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the node updater', () => {
  test('an idle node behind its desktops gets exactly their version ready, then restarts into it with the gate closed', async () => {
    const n = node({ desktops: ['0.0.34', '0.0.35', null] });
    await n.look();
    expect(n.runs).toEqual(['0.0.35']);
    expect(n.prepares).toEqual(['0.0.35']);
    expect(n.events).toEqual(['look', 'look', 'close', 'look, closed', 'switch']);
    expect(n.closed()).toBe(true);
    expect(n.updater.line()).toBe('Worker node 1 is updating to 0.0.35.');
    expect(n.told()).toBeGreaterThan(0);
  });

  test('a session that starts while the version is got ready holds the restart back, and what was prepared is kept', async () => {
    const n = node({ ready: false });
    await n.look();
    expect(n.updater.line()).toBe('Worker node 1 is on 0.0.34; it is getting 0.0.35 ready.');
    expect(n.closed()).toBe(false);
    n.facts.busy = { sessions: ['Fix login'], clones: 0, pushes: 0 };
    n.prepared();
    await settle();
    await n.look();
    expect(n.runs).toEqual([]);
    expect(n.updater.line()).toBe('Worker node 1 is on 0.0.34; it updates to 0.0.35 when its sessions finish.');
    n.facts.busy = NOT_BUSY;
    n.updater.maybeIdle();
    await settle();
    await n.updater.settled();
    expect(n.runs).toEqual(['0.0.35']);
    expect(n.prepares).toEqual(['0.0.35']);
  });

  test('work that begins between the first look and the closed gate is seen by the last one: the gate opens and it waits', async () => {
    const n = node();
    n.onHold(() => (n.facts.busy = { sessions: ['Review it'], clones: 0, pushes: 0 }));
    await n.look();
    expect(n.runs).toEqual([]);
    expect(n.closed()).toBe(false);
    expect(n.updater.note()).toMatchObject({ state: 'waiting', busy: { sessions: ['Review it'] } });
    expect(n.events.slice(-3)).toEqual(['close', 'look, closed', 'open']);
  });

  test('a start admitted before the gate closed that still shows nowhere holds it back too', async () => {
    const n = node();
    n.facts.settled = false;
    await n.look();
    expect(n.runs).toEqual([]);
    expect(n.closed()).toBe(false);
    n.facts.settled = true;
    n.updater.maybeIdle();
    await settle();
    await n.updater.settled();
    expect(n.runs).toEqual(['0.0.35']);
  });

  test('work that ends while it is being read is not missed: it looks again', async () => {
    const n = node({ busy: { sessions: ['Fix login'], clones: 0, pushes: 0 } });
    let looks = 0;
    n.onLook(() => {
      // The first look only gets the version ready; at the second it is ready, and the step would be to wait.
      if (++looks !== 2) return;
      // Read as busy; it ends before the answer is used, and nothing else will tell the updater.
      n.facts.busy = NOT_BUSY;
      n.updater.maybeIdle();
    });
    await n.look();
    expect(n.runs).toEqual(['0.0.35']);
  });

  test('a newer version while it waits is got ready in its place', async () => {
    const n = node({ busy: { sessions: ['Fix login'], clones: 0, pushes: 0 } });
    await n.look();
    n.facts.desktops = ['0.0.36'];
    await n.look();
    n.facts.busy = NOT_BUSY;
    await n.look();
    expect(n.prepares).toEqual(['0.0.35', '0.0.36']);
    expect(n.runs).toEqual(['0.0.36']);
  });

  test('a version that could not be got ready is remembered with its reason, with no turn ever held', async () => {
    const n = node({ ready: false });
    await n.look();
    n.prepared({ version: '0.0.35', reason: 'The checksum does not match.' });
    await settle();
    await n.look();
    expect(n.runs).toEqual([]);
    expect(n.events).not.toContain('close');
    expect(n.updater.line()).toContain('its update to 0.0.35 failed: The checksum does not match.');
    expect(n.prepares).toEqual(['0.0.35']);
  });

  test('Update now does not cut a turn off: it is taken, gets the version ready, and the restart waits for the turn', async () => {
    const n = node({ ready: false });
    await n.store.set({ follow: false });
    expect(await n.updater.updateNow()).toMatchObject({ to: '0.0.35', started: true, waitingFor: [], text: 'Worker node 1 is on 0.0.34; it is getting 0.0.35 ready.' });
    n.facts.busy = { sessions: ['Fix login'], clones: 3, pushes: 0 };
    n.prepared();
    await settle();
    await n.look();
    expect(n.runs).toEqual([]);
    expect(await n.updater.updateNow()).toMatchObject({ started: false, waitingFor: ['Fix login'] });
    // Asked for still, though the setting is off; a clone does not hold it.
    n.facts.busy = { sessions: [], clones: 3, pushes: 0 };
    n.updater.maybeIdle();
    await settle();
    await n.updater.settled();
    expect(n.runs).toEqual(['0.0.35']);
  });

  test('nothing on a desktop, nothing with no desktop ahead of it', async () => {
    const app = node({ kind: 'app' });
    await app.look();
    expect(app.runs).toEqual([]);
    expect(app.updater.note()).toBeNull();
    const ahead = node({ version: '0.0.36' });
    await ahead.look();
    expect(ahead.runs).toEqual([]);
    expect(ahead.updater.line()).toBeNull();
  });

  test('waits for its work, naming it, and goes when it becomes idle', async () => {
    const n = node({ busy: { sessions: ['Fix login'], clones: 1, pushes: 0 } });
    await n.look();
    expect(n.runs).toEqual([]);
    expect(n.updater.line()).toBe('Worker node 1 is on 0.0.34; it updates to 0.0.35 when its sessions and clones finish.');
    expect(n.closed()).toBe(false);
    n.facts.busy = NOT_BUSY;
    n.updater.maybeIdle();
    await settle();
    await n.look();
    expect(n.runs).toEqual(['0.0.35']);
  });

  test('a node that is not waiting does not look again when something may have made it idle', async () => {
    const n = node({ desktops: ['0.0.34'] });
    await n.look();
    n.facts.desktops = ['0.0.35'];
    n.updater.maybeIdle();
    await settle();
    expect(n.runs).toEqual([]);
  });

  test('a failure is remembered with its reason and not tried again until Update now, which waits only for running turns', async () => {
    const n = node();
    n.leave({ target: '0.0.35', ok: false, failed: { version: '0.0.35', reason: '0.0.35 was installed but did not answer. It went back to 0.0.34.' } });
    await n.look();
    expect(n.runs).toEqual([]);
    expect((await n.store.current()).failed?.version).toBe('0.0.35');
    expect(n.updater.line()).toBe('Worker node 1 is on 0.0.34; its update to 0.0.35 failed: 0.0.35 was installed but did not answer. It went back to 0.0.34. It is tried again only by Update now.');
    n.facts.busy = { sessions: ['Fix login'], clones: 2, pushes: 1 };
    const waiting = await n.updater.updateNow();
    expect(waiting).toMatchObject({ to: '0.0.35', started: false, waitingFor: ['Fix login'] });
    n.facts.busy = { sessions: [], clones: 2, pushes: 1 };
    n.updater.maybeIdle();
    await settle();
    await n.look();
    expect(n.runs).toEqual(['0.0.35']);
  });

  test('a runner that ends with the node still running clears the update and remembers why', async () => {
    const n = node();
    await n.look();
    n.leave({ target: '0.0.35', ok: false, failed: { version: '0.0.35', reason: '0.0.35 has no build for worker nodes.', noBuild: true } });
    n.finish({ ok: true });
    await settle();
    await n.look();
    expect(n.closed()).toBe(false);
    expect(n.updater.line()).toBe('Worker node 1 is on 0.0.34. 0.0.35 has no build for worker nodes.');
    const couldNotStart = node();
    await couldNotStart.look();
    couldNotStart.finish({ ok: false, reason: 'Could not start the update: no user manager.' });
    await settle();
    await couldNotStart.look();
    expect((await couldNotStart.store.current()).failed).toEqual({ version: '0.0.35', reason: 'Could not start the update: no user manager.' });
  });

  test('the setting off, or no service, holds it, and says how it moves', async () => {
    const off = node();
    await off.store.set({ follow: false });
    await off.look();
    expect(off.runs).toEqual([]);
    expect(off.updater.line()).toMatch(/your desktops are on 0\.0\.35\. Keep this node on my desktops’ version is off/);
    const bare = node({ service: false });
    await bare.look();
    expect(bare.runs).toEqual([]);
    expect(bare.updater.line()).toMatch(/runs without its service/);
  });

  test('a version that arrived clears the failure kept for it', async () => {
    const n = node({ version: '0.0.35', desktops: ['0.0.35'] });
    await n.store.set({ failed: { version: '0.0.35', reason: 'x' } });
    n.leave({ target: '0.0.35', ok: true });
    await n.look();
    expect((await n.store.current()).failed).toBeNull();
  });

  test('Update now on a node that is current says so, and on an app that it is not a node', async () => {
    expect((await node({ version: '0.0.35' }).updater.updateNow()).text).toBe('Worker node 1 is on the newest version your desktops run.');
    expect((await node({ kind: 'app' }).updater.updateNow()).text).toMatch(/is not a worker node/);
  });
});
