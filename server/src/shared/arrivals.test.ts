// What arrived at a factory, as records (shared/arrivals.ts): one id per factory and key on every computer, read back
// bounded, the factory's bound dropping the oldest finished and never one waiting, a page of the newest first, and across
// the account only this computer's own, never one about or routed to a kept-off project or with a key in it.
import { describe, expect, it } from 'vitest';
import {
  ARRIVALS_KEPT, arrivalId, arrivalsAsFields, arrivalsOfFields, arrivalsOverBound, arrivalsPage, asArrival, firstLineOf, FIRST_LINE_MAX, keptArrivals,
  newestPerFactory, travellingArrivals, type ArrivalRecord,
} from './arrivals.ts';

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
    expect(firstLineOf({ text: 'y'.repeat(500), source: record(1).source }).length).toBe(FIRST_LINE_MAX);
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
    ];
    expect(arrivalsOfFields(travellingArrivals(arrivalsAsFields([...stays, record(5)]), privacy)).map((a) => a.id)).toEqual(['a5']);
  });
});
