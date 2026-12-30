// What arrived at a factory, as records (shared/arrivals.ts): one id per factory and key on every computer, read back
// bounded, the factory's bound dropping the oldest finished and never one waiting, a page of the newest first, and across
// the account only this computer's own, never one about or routed to a kept-off project or with a key in it.
import { describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { BULK_STORE_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Arrivals } from '../workflows/arrivals.ts';
import { RESEND_WINDOW_MS } from '@kestrel/agent-contract/factories';
import {
  ARRIVALS_KEPT, REQUEST_ARRIVAL_KEPT_MS, arrivalId, arrivalsAsFields, arrivalsOfFields, arrivalsOverBound, arrivalsPage, asArrival, firstLineOf, FIRST_LINE_MAX, keptArrivals,
  newestPerFactory, travellingArrivals, type ArrivalRecord,
} from '@kestrel/agent-contract/sessions';

vi.setConfig({ testTimeout: BULK_STORE_TEST_TIMEOUT_MS });

const record = (n: number, over: Partial<ArrivalRecord> = {}): ArrivalRecord => ({
  id: `a${n}`, factory: 'shop', key: `hook|h1|${n}`, source: { kind: 'hook', name: 'Errors', input: 'errors', label: 'the address Errors' },
  text: `\nTypeError ${n}\nat checkout`, data: { level: 'error' }, repository: null, at: n, updatedAt: n, machine: 'dev-a',
  decision: 'pinned', by: 'input', reason: null, routes: [{ workflow: 'w1', workflowName: 'Triage', project: 'example.com/app' }], runs: [`w${n}`], ...over,
});

describe('an arrival', () => {
  it('has the same id for one factory and key on every computer, and another for another', () => {
    expect(arrivalId('shop', 'hook|h1|i-1')).toBe(arrivalId('shop', 'hook|h1|i-1'));
    expect(arrivalId('shop', 'hook|h1|i-1')).not.toBe(arrivalId('shop', 'hook|h1|i-2'));
    expect(arrivalId('shop', 'k')).not.toBe(arrivalId('other', 'k'));
    expect(arrivalId('shop', 'k')).toMatch(/^a-[0-9a-z]+$/);
  });

  it('is read back bounded, and refused when it cannot be read', () => {
    expect(asArrival(record(1))).toEqual(record(1));
    expect(asArrival({ ...record(1), decision: 'maybe' })).toBeNull();
    expect(asArrival({ ...record(1), source: { kind: 'email' } })).toBeNull();
    expect(asArrival({ ...record(1), text: 'x'.repeat(100_000) })!.text.length).toBeLessThan(100_000);
    expect(asArrival({ ...record(1), data: { nested: { deep: 1 }, ok: 'yes' } })!.data).toEqual({ ok: 'yes' });
  });

  it('is listed by its first line', () => {
    expect(firstLineOf(record(3))).toBe('TypeError 3');
    expect(firstLineOf({ text: '', source: record(1).source })).toBe('the address Errors');
    expect(firstLineOf({ text: 'y'.repeat(500), source: record(1).source }).length).toBeLessThanOrEqual(FIRST_LINE_MAX);
  });

  it('is listed by its title when it has one, and else by a short line with its preamble dropped', () => {
    const long = 'Requested outcome (approved by Matt): the Ubuntu GitLab runner gitlab-runner03 (GitLab runner id 11) runs with 16 GiB.';
    expect(firstLineOf({ text: long, source: record(1).source, title: 'Runner 03: 16 GiB' })).toBe('Runner 03: 16 GiB');
    expect(firstLineOf({ text: long, source: record(1).source })).toBe('The Ubuntu GitLab runner gitlab-runner03 (GitLab runner id…');
    expect(newestPerFactory([record(1, { text: long, title: 'Runner 03: 16 GiB' })])[0]!.firstLine).toBe('Runner 03: 16 GiB');
  });

  it('keeps its title through a store and a sync, cleaned and bounded, and an older record has none', () => {
    const a = record(1, { title: 'Runner 03: concurrency 2' });
    const b = record(2, { title: 'DNS for shop' });
    expect(asArrival(JSON.parse(JSON.stringify(a)))!.title).toBe('Runner 03: concurrency 2');
    expect(arrivalsOfFields(arrivalsAsFields([a, b])).map((x) => [x.id, x.title])).toEqual([['a1', 'Runner 03: concurrency 2'], ['a2', 'DNS for shop']]);
    expect(asArrival({ ...a, title: 'two\nlines\u0007 here' })!.title).toBe('two lines here');
    expect(asArrival({ ...a, title: 'x '.repeat(200) })!.title!.length).toBeLessThanOrEqual(60);
    expect('title' in asArrival(record(3))!).toBe(false);
    expect('title' in asArrival({ ...a, title: '  ' })!).toBe(false);
  });
});

describe('a factory\'s arrivals', () => {
  it('are bounded: the oldest finished go first, and one waiting is never dropped', () => {
    const list = [record(0, { decision: 'pending' }), ...Array.from({ length: ARRIVALS_KEPT + 2 }, (_, n) => record(n + 1))];
    expect(arrivalsOverBound(list)).toEqual(['a1', 'a2', 'a3']);
    expect(arrivalsOverBound([...list, record(9_999, { factory: 'other' })])).toEqual(['a1', 'a2', 'a3']);
  });

  it('are paged newest first, and the newest few of each factory are pushed', () => {
    const list = [...Array.from({ length: 5 }, (_, n) => record(n)), record(10, { factory: 'other' })];
    const first = arrivalsPage(list, 'shop', null, 2);
    expect(first.arrivals.map((a) => a.id)).toEqual(['a4', 'a3']);
    expect(first.more).toBe(true);
    const next = arrivalsPage(list, 'shop', first.arrivals.at(-1)!.at, 2);
    expect(next.arrivals.map((a) => a.id)).toEqual(['a2', 'a1']);
    expect(arrivalsPage(list, 'shop', 1, 2)).toEqual({ arrivals: [expect.objectContaining({ id: 'a0' })], more: false });
    const pushed = newestPerFactory(list, 2);
    expect(pushed.map((a) => a.id)).toEqual(['a10', 'a4', 'a3']);
    expect(pushed[1]).toEqual({ id: 'a4', factory: 'shop', source: { kind: 'hook', name: 'Errors', label: 'the address Errors' }, firstLine: 'TypeError 4', at: 4, updatedAt: 4, decision: 'pinned', by: 'input', reason: null, routes: record(4).routes, runs: ['w4'], machine: 'dev-a' });
    expect(JSON.stringify(pushed)).not.toContain('at checkout');
  });
});

describe('across the account', () => {
  const privacy = { me: 'dev-a', keptOff: ['example.com/private'] };

  it('only this computer\'s own travel, named by its id, and what comes back is read the same way', () => {
    const fields = arrivalsAsFields([record(1, { machine: 'local' }), record(2, { machine: 'dev-b' })]);
    const out = arrivalsOfFields(travellingArrivals(fields, privacy));
    expect(out.map((a) => [a.id, a.machine])).toEqual([['a1', 'dev-a']]);
    expect(arrivalsOfFields(keptArrivals({ ...fields, 'xa|junk': [1, 'not json'] }))).toHaveLength(2);
  });

  it('never one about or routed to a kept-off project, or with a key shape in it', () => {
    const key = ['ghp_', 'c'.repeat(36)].join('');
    const stays = [
      record(1, { repository: 'example.com/private' }),
      record(2, { routes: [{ workflow: 'w1', workflowName: 'Triage', project: 'example.com/private' }] }),
      record(3, { text: `token ${key}` }),
      record(4, { reason: `failed: ${key}` }),
      record(6, { title: `use ${key}` }),
    ];
    expect(arrivalsOfFields(travellingArrivals(arrivalsAsFields([...stays, record(5)]), privacy)).map((a) => a.id)).toEqual(['a5']);
  });
});

describe('a request\'s arrival is the receipt of its key', () => {
  const request = (n: number, at: number): ArrivalRecord => record(n, { key: `request:k${n}`, source: { kind: 'factory', name: 'a session', input: null, label: 'the session "x"' }, at, updatedAt: at, decision: 'routed' });

  it('is never dropped by the bound while a resend of it is still possible, and is once its keep is over', () => {
    const now = 10 * REQUEST_ARRIVAL_KEPT_MS;
    const list = [request(0, now - REQUEST_ARRIVAL_KEPT_MS + 1), ...Array.from({ length: ARRIVALS_KEPT }, (_, n) => record(n + 1, { at: now - 1_000 + n }))];
    // Within its keep it is outside the bound: the 500 others fit, nothing goes. After it, it is the oldest and goes.
    expect(arrivalsOverBound(list, ARRIVALS_KEPT, now)).toEqual([]);
    expect(arrivalsOverBound(list, ARRIVALS_KEPT, now + 1)).toEqual(['a0']);
    expect(RESEND_WINDOW_MS).toBeLessThan(REQUEST_ARRIVAL_KEPT_MS);
  });

  it('survives a full factory through the real store, inserted in the one transaction that keeps the bound', async () => {
    let now = 10 * REQUEST_ARRIVAL_KEPT_MS;
    const arrivals = new Arrivals(memoryPersistence(), () => now);
    const put = (a: ArrivalRecord) => arrivals.change(a.id, () => ({ write: a, answer: null }));
    await put(request(0, now));
    for (let n = 1; n <= ARRIVALS_KEPT + 5; n += 1) await put(record(n, { at: now + n }));
    // Every other finished one past the bound went; the request's arrival, a day old at most, is still there.
    expect(await arrivals.get('a0')).not.toBeNull();
    now += REQUEST_ARRIVAL_KEPT_MS;
    await put(record(9_000, { at: now }));
    expect(await arrivals.get('a0')).toBeNull();
  });

  it('neither counts toward the bound nor crowds out a new arrival: a manual one recorded routed is kept', async () => {
    const now = 10 * REQUEST_ARRIVAL_KEPT_MS;
    const arrivals = new Arrivals(memoryPersistence(), () => now);
    const put = (a: ArrivalRecord) => arrivals.change(a.id, () => ({ write: a, answer: null }));
    for (let n = 0; n < ARRIVALS_KEPT; n += 1) await put(request(n, now - 1_000 + n));
    // The factory's own history is untouched by the receipts: a manual arrival, recorded directly as routed, stays.
    const manual = record(10_000, { key: 'you|m1', source: { kind: 'you', name: 'You', input: null, label: 'you' }, at: now, decision: 'routed' });
    await put(manual);
    expect(await arrivals.get(manual.id)).not.toBeNull();
    expect((await arrivals.list()).filter((a) => a.factory === 'shop')).toHaveLength(ARRIVALS_KEPT + 1);
    // And the write that makes an arrival never drops it, even when everything else there waits.
    const waiting = Array.from({ length: ARRIVALS_KEPT }, (_, n) => record(20_000 + n, { decision: 'pending', at: now - n - 1, factory: 'busy' }));
    expect(arrivalsOverBound([...waiting, record(30_000, { factory: 'busy', at: now })], ARRIVALS_KEPT, now, 'a30000')).toEqual([]);
  });
});

