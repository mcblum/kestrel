import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_STATUS_BODY, type MachineLoad } from '@kestrel/agent-contract/connect';
import { newAccountKey } from '../account-key.ts';
import { MachineStatuses, openStatus, sealStatus, StatusPushThrottle } from './machine-status.ts';

const LOAD: MachineLoad = { v: 1, cpu: 0.4, cores: 8, load1: 3.2, memTotal: 16e9, memAvailable: 6e9 };
const OTHER: MachineLoad = { ...LOAD, cpu: 0.9 };
const BEAT = 15_000;

const key = { adk: newAccountKey(), generation: 3 };
const keyFor = (generation: number) => {
  if (generation !== key.generation) throw new Error('no key');
  return key.adk;
};

describe('sealing a status', () => {
  it('round-trips under the account key, bound to the device', () => {
    const body = sealStatus(key, 'd-mini', LOAD)!;
    expect(body.length).toBeLessThanOrEqual(MAX_STATUS_BODY);
    expect(body).not.toContain('0.4');
    expect(openStatus(keyFor, 'd-mini', body)).toEqual(LOAD);
  });

  it("will not open one device's status as another's", () => {
    expect(openStatus(keyFor, 'd-node', sealStatus(key, 'd-mini', LOAD)!)).toBeNull();
  });

  it('gives null, never a throw, for another key, an unknown generation or a damaged body', () => {
    const body = sealStatus(key, 'd-mini', LOAD)!;
    expect(openStatus(() => newAccountKey(), 'd-mini', body)).toBeNull();
    expect(openStatus(keyFor, 'd-mini', body.replace(/^3\./, '4.'))).toBeNull();
    expect(openStatus(keyFor, 'd-mini', `${body.slice(0, -2)}AA`)).toBeNull();
    expect(openStatus(keyFor, 'd-mini', 'not a status')).toBeNull();
    expect(openStatus(keyFor, 'd-mini', `3.${'A'.repeat(MAX_STATUS_BODY)}`)).toBeNull();
  });

  it('opens to null when what was sealed is not a load', async () => {
    const { sealRecord } = await import('../account-key.ts');
    expect(openStatus(keyFor, 'd-mini', `3.${sealRecord(key.adk, 'status', 'd-mini', 3, { v: 1, cpu: 7 })}`)).toBeNull();
  });
});

describe('MachineStatuses', () => {
  let now = 1_000_000;
  const computers = [{ id: 'd-mini', name: 'Mac mini' }, { id: 'd-node', name: 'Node' }];
  function make(statusMs: number | null = BEAT) {
    const changed = vi.fn();
    const statuses = new MachineStatuses({ keyFor, computers: () => computers, statusMs: () => statusMs, changed, now: () => now });
    return { statuses, changed };
  }
  const iso = (t: number) => new Date(t).toISOString();
  const pushed = (device: string, load: MachineLoad, at: number, sealedFor = device) => ({ service: 'status', device, body: sealStatus(key, sealedFor, load), at: iso(at) });

  beforeEach(() => (now = 1_000_000));

  it('a status notice replaces what the device said before', () => {
    const { statuses, changed } = make();
    statuses.pushed(pushed('d-mini', LOAD, now - 1000));
    expect(statuses.loads().get('d-mini')).toEqual({ load: LOAD, at: now - 1000, live: true });
    statuses.pushed(pushed('d-mini', OTHER, now));
    expect(statuses.loads().get('d-mini')?.load).toEqual(OTHER);
    expect(statuses.loads().get('d-node')).toBeNull();
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("a notice whose body does not open (another device's binding) leaves that computer with none", () => {
    const { statuses } = make();
    statuses.pushed(pushed('d-mini', LOAD, now));
    statuses.pushed(pushed('d-mini', OTHER, now, 'd-node'));
    expect(statuses.loads().get('d-mini')).toBeNull();
    statuses.pushed({ service: 'status', device: 'd-mini', body: 42, at: iso(now) });
    statuses.pushed({ service: 'status', body: sealStatus(key, 'd-mini', LOAD), at: iso(now) });
    expect(statuses.loads().get('d-mini')).toBeNull();
  });

  it('the snapshot after welcome fills every computer, last-known ones too, without going back in time', () => {
    const { statuses } = make();
    statuses.pushed(pushed('d-mini', OTHER, now));
    statuses.snapshot({ service: 'statuses', statuses: [pushed('d-mini', LOAD, now - 5000), pushed('d-node', LOAD, now - 600_000), { device: 'd-x', body: 'junk', at: iso(now) }, 'junk'] });
    expect(statuses.loads()).toEqual(new Map([
      ['d-mini', { load: OTHER, at: now, live: true }],
      ['d-node', { load: LOAD, at: now - 600_000, live: false }],
    ]));
  });

  it('the device list fills as a fallback and drops a device no longer on it', () => {
    const { statuses } = make();
    statuses.pushed(pushed('d-node', LOAD, now));
    statuses.took([{ id: 'd-mini', status: { body: sealStatus(key, 'd-mini', LOAD)!, at: now } }]);
    expect(statuses.of('d-mini')?.load).toEqual(LOAD);
    expect(statuses.of('d-node')).toBeNull();
  });

  it('ages out of live after 2.5 beats of the service’s statusMs', () => {
    const { statuses } = make(10_000);
    statuses.pushed(pushed('d-mini', LOAD, now));
    now += 25_000;
    expect(statuses.loads().get('d-mini')?.live).toBe(true);
    expect(statuses.nextAgeing()).toBe(now);
    now += 1;
    expect(statuses.loads().get('d-mini')?.live).toBe(false);
    expect(statuses.nextAgeing()).toBeNull();
  });

  it('forget drops everything', () => {
    const { statuses } = make();
    statuses.pushed(pushed('d-mini', LOAD, now));
    statuses.forget();
    expect(statuses.of('d-mini')).toBeNull();
  });
});

describe('StatusPushThrottle', () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => vi.useRealTimers());

  it('pushes at most once per beat however many computers beat in it', async () => {
    const push = vi.fn();
    const throttle = new StatusPushThrottle({ push, beat: () => BEAT, nextAgeing: () => null });
    throttle.changed(); // the first goes at once
    expect(push).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(500);
      throttle.changed();
    }
    expect(push).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(BEAT - 10_000);
    expect(push).toHaveBeenCalledTimes(2); // the rest together at the end of the beat
    await vi.advanceTimersByTimeAsync(10 * BEAT);
    expect(push).toHaveBeenCalledTimes(2); // nothing more changed
    throttle.stop();
  });

  it('pushes again when a live status ages out, with no beat from it', async () => {
    const push = vi.fn();
    let ageing: number | null = 30_000;
    const throttle = new StatusPushThrottle({ push, beat: () => BEAT, nextAgeing: () => ageing });
    throttle.changed();
    ageing = null;
    await vi.advanceTimersByTimeAsync(29_999);
    expect(push).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(push).toHaveBeenCalledTimes(2);
    throttle.stop();
  });

  it('pushes again after a push so slow that the status aged out while it ran', async () => {
    // The status ages out at 1_000. The push starts before that, shows it live, and takes until 1_005 (a busy runner):
    // the next ageing must be judged as of the push's start, or no timer is armed and the row stays live.
    const ageingAt = 1_000;
    let now = 999;
    const shownLive: boolean[] = [];
    const throttle = new StatusPushThrottle({
      now: () => now,
      push: () => {
        shownLive.push(now <= ageingAt);
        now += 6;
      },
      beat: () => BEAT,
      nextAgeing: (at) => (ageingAt >= at ? ageingAt : null),
    });
    throttle.changed();
    expect(shownLive).toEqual([true]);
    now = BEAT + 2_000;
    await vi.advanceTimersByTimeAsync(BEAT + 2_000);
    expect(shownLive).toEqual([true, false]);
    throttle.stop();
  });

  it('stop cancels a waiting push', async () => {
    const push = vi.fn();
    const throttle = new StatusPushThrottle({ push, beat: () => BEAT, nextAgeing: () => null });
    throttle.changed();
    throttle.changed();
    throttle.stop();
    await vi.advanceTimersByTimeAsync(BEAT * 2);
    expect(push).toHaveBeenCalledTimes(1);
  });
});
