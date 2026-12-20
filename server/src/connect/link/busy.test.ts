import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { BUSY_PACE_FOR_MS, BUSY_PACE_MS, BUSY_TRIES, BUSY_WAIT_MAX_MS, BusyGate, retryAfterOf, ServiceBusy } from './busy.ts';
import { HttpConnectService, ServiceRefusal } from './service.ts';

beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-20T12:00:00Z') }));
afterEach(() => vi.useRealTimers());

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

describe('a 429 from Kestrel Connect', () => {
  test('without a code of the service (the edge rate limit) is busy, with Retry-After read', async () => {
    const service = new HttpConnectService('https://connect.example.test', async () => answer(429, '<html>429 Too Many Requests</html>', { 'Retry-After': '3' }));
    const error = await service.call('t', 'd', 'POST', '/held/records/read', { ids: [] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceBusy);
    expect((error as ServiceBusy).retryAfterMs).toBe(3_000);
  });

  test("with the service's own limit code stays a refusal with its words", async () => {
    const service = new HttpConnectService('https://connect.example.test', async () => answer(429, { code: 'push-limit', reason: 'Too many pushes.' }));
    const error = await service.call('t', 'd', 'POST', '/push', {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceRefusal);
    expect(error).not.toBeInstanceOf(ServiceBusy);
    expect((error as ServiceRefusal).message).toBe('Too many pushes.');
  });

  test('Retry-After is read as seconds or a date, and capped', () => {
    const now = Date.parse('2026-12-20T12:00:00Z');
    expect(retryAfterOf('2', now)).toBe(2_000);
    expect(retryAfterOf('Sun, 20 Dec 2026 12:00:05 GMT', now)).toBe(5_000);
    expect(retryAfterOf('3600', now)).toBe(BUSY_WAIT_MAX_MS);
    expect(retryAfterOf('soon', now)).toBeNull();
    expect(retryAfterOf(null, now)).toBeNull();
  });
});

describe('the busy gate', () => {
  const clock = () => ({ now: () => Date.now(), random: () => 0.5 });

  test('honours Retry-After, then the call goes through and nothing is thrown', async () => {
    const gate = new BusyGate(clock());
    let calls = 0;
    const done = gate.run(async () => {
      calls++;
      if (calls === 1) throw new ServiceBusy(2_000);
      return 'ok';
    });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(done).resolves.toBe('ok');
    expect(calls).toBe(2);
  });

  test('without Retry-After backs off with jitter, doubling', async () => {
    const gate = new BusyGate(clock());
    const at: number[] = [];
    const done = gate.run(async () => {
      at.push(Date.now());
      if (at.length < 4) throw new ServiceBusy(null);
      return 'ok';
    });
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(done).resolves.toBe('ok');
    const gaps = at.slice(1).map((t, i) => t - at[i]!);
    expect(gaps).toEqual([750, 1_500, 3_000]); // 1 s, 2 s, 4 s, each at 75% with this jitter
  });

  test('while busy, other calls wait too, and are then let out one at a time, not as a burst', async () => {
    const gate = new BusyGate(clock());
    let first = 0;
    const a = gate.run(async () => {
      if (first++ === 0) throw new ServiceBusy(5_000);
      return 'a';
    });
    await vi.advanceTimersByTimeAsync(0);
    const sent: number[] = [];
    const start = Date.now();
    const others = Array.from({ length: 25 }, () => gate.run(async () => { sent.push(Date.now() - start); return 'b'; }));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(Promise.all([a, ...others])).resolves.toHaveLength(26);
    // The retried call went first, at 5 s; the 25 others after it, one every BUSY_PACE_MS: never more than the edge's
    // 10 in any one second.
    expect(sent[0]).toBe(5_000 + BUSY_PACE_MS);
    for (let i = 1; i < sent.length; i++) expect(sent[i]! - sent[i - 1]!).toBe(BUSY_PACE_MS);
    for (const t of sent) expect(sent.filter((u) => u >= t && u < t + 1_000).length).toBeLessThanOrEqual(10);
  });

  test('the probe answered busy again holds the paced calls behind it', async () => {
    const gate = new BusyGate(clock());
    gate.hold(1_000);
    let busyLeft = 1;
    const sent: number[] = [];
    const start = Date.now();
    const calls = Array.from({ length: 3 }, () => gate.run(async () => {
      sent.push(Date.now() - start);
      if (busyLeft-- > 0) throw new ServiceBusy(2_000);
      return 'ok';
    }));
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(Promise.all(calls)).resolves.toEqual(['ok', 'ok', 'ok']);
    expect(sent[0]).toBe(1_000); // the probe
    expect(sent.slice(1).every((t) => t >= 3_000)).toBe(true); // nothing else went until its wait was over
  });

  test('nothing else goes while a slow probe is on its way, and its late busy answer holds everyone again', async () => {
    const gate = new BusyGate(clock());
    gate.hold(1_000);
    const sent: number[] = [];
    const start = Date.now();
    let first = true;
    const probe = gate.run(async () => {
      sent.push(Date.now() - start);
      if (first) {
        first = false;
        await new Promise((r) => setTimeout(r, 800)); // the probe takes 800 ms, then is answered busy
        throw new ServiceBusy(3_000);
      }
      return 'probe';
    });
    await vi.advanceTimersByTimeAsync(1_000);
    const followers = Array.from({ length: 4 }, () => gate.run(async () => { sent.push(Date.now() - start); return 'f'; }));
    await vi.advanceTimersByTimeAsync(799);
    expect(sent).toEqual([1_000]); // only the probe, though more than BUSY_PACE_MS went by
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(sent).toEqual([1_000]); // its busy answer, 1.8 s in, holds everyone for 3 s more
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(Promise.all([probe, ...followers])).resolves.toEqual(['probe', 'f', 'f', 'f', 'f']);
    expect(sent[1]).toBe(4_800); // the next probe
    for (let i = 2; i < sent.length; i++) expect(sent[i]! - sent[i - 1]!).toBeGreaterThanOrEqual(BUSY_PACE_MS);
  });

  test("a caller's last try answered busy still holds every other call for what it said", async () => {
    const gate = new BusyGate(clock());
    let tries = 0;
    const giving = gate.run(async () => {
      tries++;
      throw new ServiceBusy(tries < BUSY_TRIES ? 10 : 5_000);
    }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await giving).toBeInstanceOf(ServiceBusy);
    expect(tries).toBe(BUSY_TRIES);
    const other = vi.fn(async () => 'ok');
    const next = gate.run(other);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(other).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(next).resolves.toBe('ok');
  });

  test('a probe that answers after the pacing window would have ended still has the calls behind it let out one at a time', async () => {
    const gate = new BusyGate(clock());
    gate.hold(1_000);
    const sent: number[] = [];
    const start = Date.now();
    let first = true;
    const probe = gate.run(async () => {
      if (first) {
        first = false;
        await new Promise((r) => setTimeout(r, BUSY_PACE_FOR_MS + 60_000)); // slow, but answered
      }
      return 'probe';
    });
    await vi.advanceTimersByTimeAsync(1_000);
    const followers = Array.from({ length: 25 }, () => gate.run(async () => { sent.push(Date.now() - start); return 'f'; }));
    await vi.advanceTimersByTimeAsync(BUSY_PACE_FOR_MS + 60_000 - 1);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(Promise.all([probe, ...followers])).resolves.toHaveLength(26);
    expect(sent).toHaveLength(25);
    for (let i = 1; i < sent.length; i++) expect(sent[i]! - sent[i - 1]!).toBe(BUSY_PACE_MS);
    for (const t of sent) expect(sent.filter((u) => u >= t && u < t + 1_000).length).toBeLessThanOrEqual(10);
  });

  test('a call that arrives while the queue is still draining takes its turn after it, even past the pacing window', async () => {
    const gate = new BusyGate(clock());
    gate.hold(1_000);
    const sent: { who: string; at: number }[] = [];
    const queued = Array.from({ length: 200 }, (_, i) => gate.run(async () => { sent.push({ who: `q${i}`, at: Date.now() }); }));
    // 200 calls at one per BUSY_PACE_MS take 40 s to drain, longer than the pacing window.
    await vi.advanceTimersByTimeAsync(1_000 + BUSY_PACE_FOR_MS + 1_000);
    const late = gate.run(async () => { sent.push({ who: 'late', at: Date.now() }); });
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all([...queued, late]);
    expect(sent.at(-1)?.who).toBe('late');
    expect(sent.at(-1)!.at - sent.at(-2)!.at).toBe(BUSY_PACE_MS);
  });

  test('timers that fire late together (a stalled event loop) still let paced calls out one per step, by the clock', async () => {
    // The gate's clock stops for 2.5 s while timers keep firing, then jumps: as a stalled event loop delivers overdue
    // timers at once. Calls are spaced by the clock when they go, so no two go within BUSY_PACE_MS of each other.
    let frozenAt: number | null = null;
    const gate = new BusyGate({ now: () => frozenAt ?? Date.now(), random: () => 0.5 });
    gate.hold(1_000);
    const sent: number[] = [];
    const probe = gate.run(async () => 'probe');
    await vi.advanceTimersByTimeAsync(1_000);
    await probe;
    const queued = Array.from({ length: 20 }, () => gate.run(async () => { sent.push(frozenAt ?? Date.now()); }));
    await vi.advanceTimersByTimeAsync(BUSY_PACE_MS); // the first goes
    frozenAt = Date.now();
    await vi.advanceTimersByTimeAsync(2_500); // the stall: timers fire, the clock does not move
    frozenAt = null;
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all(queued);
    expect(sent).toHaveLength(20);
    for (let i = 1; i < sent.length; i++) expect(sent[i]! - sent[i - 1]!).toBeGreaterThanOrEqual(BUSY_PACE_MS);
    for (const t of sent) expect(sent.filter((u) => u >= t && u < t + 1_000).length).toBeLessThanOrEqual(10);
  });

  test('a call given up while in line does not let the calls behind it overtake the ones in front', async () => {
    const gate = new BusyGate(clock());
    gate.hold(1_000);
    const probe = gate.run(async () => 'probe');
    await vi.advanceTimersByTimeAsync(1_000);
    await probe;
    // A while later, still within the pacing window: the first in line may go at once.
    await vi.advanceTimersByTimeAsync(5_000);
    const order: string[] = [];
    const given = new AbortController();
    const calls = ['one', 'two', 'three', 'four'].map((name) =>
      gate.run(async () => { order.push(name); }, name === 'three' ? given.signal : undefined).catch((e: unknown) => e));
    // Given up before anyone in line has gone.
    given.abort(new Error('The Connect account changed.'));
    await vi.advanceTimersByTimeAsync(5_000);
    const results = await Promise.all(calls);
    expect(results[2]).toMatchObject({ message: 'The Connect account changed.' }); // given up at once
    expect(order).toEqual(['one', 'two', 'four']);
  });

  test('pacing ends once the service has not been busy for a while', async () => {
    const gate = new BusyGate(clock());
    gate.hold(1_000);
    const probe = gate.run(async () => 'probe');
    await vi.advanceTimersByTimeAsync(1_000);
    await probe;
    // Pacing counts from the probe's answer.
    await vi.advanceTimersByTimeAsync(BUSY_PACE_FOR_MS);
    const at = Date.now();
    const times: number[] = [];
    await Promise.all(Array.from({ length: 5 }, () => gate.run(async () => { times.push(Date.now()); })));
    expect(times).toEqual([at, at, at, at, at]);
  });

  test('gives the busy answer to the caller only after its tries, and any other refusal at once', async () => {
    const gate = new BusyGate(clock());
    let tries = 0;
    const done = gate.run(async () => {
      tries++;
      throw new ServiceBusy(100);
    }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await done).toBeInstanceOf(ServiceBusy);
    expect(tries).toBe(BUSY_TRIES);
    const refused = vi.fn(async () => { throw new ServiceRefusal(409, 'key-changed', 'no'); });
    await expect(gate.run(refused)).rejects.toMatchObject({ code: 'key-changed' });
    expect(refused).toHaveBeenCalledTimes(1);
  });

  test('a wait is given up when the account changes', async () => {
    const gate = new BusyGate(clock());
    gate.hold(30_000);
    const given = new AbortController();
    const call = vi.fn(async () => 'x');
    const done = gate.run(call, given.signal).catch((e: unknown) => e);
    given.abort(new Error('The Connect account changed.'));
    expect(await done).toMatchObject({ message: 'The Connect account changed.' });
    expect(call).not.toHaveBeenCalled();
  });
});
