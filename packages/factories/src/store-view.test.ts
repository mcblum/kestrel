import { describe, expect, it } from 'vitest';
import type { StoreRecord, StoreValue } from '@kestrel/agent-contract/factories';
import {
  compareStoreKeys, STORE_CHOICES_MAX, STORE_UNSYNCED, storeChildPath, storeQueryFits, storeChoicesOf, storeFactsOf, storeFocus, storePreview,
  storeRecordMatches, storeRow, storeRowsAsked, storeSortKey, storeValueAt,
} from './store-view.ts';

const record = (id: string, fields: Record<string, StoreValue>, changedAt = 1): StoreRecord => ({ id, fields, madeAt: 1, changedAt, writer: 'User' });
const none = { search: '', path: '', is: '' };
const factsOf = (records: StoreRecord[], query = { path: '', sort: '' }) => {
  const facts = storeFactsOf(query);
  for (const r of records) facts.add(r, false);
  return facts.facts();
};

describe('a factory store as its page reads it', () => {
  it('finds a value by a path whose keys hold slashes, tildes, dots and nothing', () => {
    const keys = ['a/b', 'c~d', '~1', 'e.f', ''];
    const fields = { x: Object.fromEntries(keys.map((key, i) => [key, i])) };
    expect(keys.map((key) => storeValueAt(fields, storeChildPath('/x', key)))).toEqual([0, 1, 2, 3, 4]);
    expect(storeValueAt(fields, '/x/constructor')).toBeUndefined();
    expect(storeValueAt({ list: [1, { a: null }] }, '/list/1/a')).toBeNull();
    expect(storeValueAt({ list: [1] }, '/list/length')).toBeUndefined();
  });

  it('searches the id, names at any depth and values as they read, not as JSON escapes them', () => {
    const r = record('Rec-1', { note: 'say "hi"\nthere', deep: [{ innerName: 42 }], off: null });
    for (const search of ['rec-1', 'INNERNAME', '"hi"', 'hi"\nthere', '42', 'null', ' note ']) expect(storeRecordMatches(r, false, { ...none, search }), search).toBe(true);
    expect(storeRecordMatches(r, false, { ...none, search: 'absent' })).toBe(false);
    // A list's positions are not names.
    expect(storeRecordMatches(record('x', { list: ['a'] }), false, { ...none, search: '0' })).toBe(false);
  });

  it('tells a null, an empty list and a missing field apart, and ignores the order of an object’s keys', () => {
    const is = (fields: Record<string, StoreValue>, value: string) => storeRecordMatches(record('x', fields), false, { ...none, path: '/f', is: value });
    expect([is({ f: null }, 'set'), is({ f: [] }, 'set'), is({}, 'set')]).toEqual([true, true, false]);
    expect([is({ f: null }, 'unset'), is({}, 'unset')]).toEqual([false, true]);
    expect([is({ f: null }, 'null'), is({ f: 'null' }, 'null'), is({ f: 'set' }, '"set"')]).toEqual([true, false, true]);
    expect(is({ f: { b: 1, a: 2 } }, '{"a":2,"b":1}')).toBe(true);
    expect(storeRecordMatches(record('x', {}), true, { ...none, path: STORE_UNSYNCED })).toBe(true);
  });

  it('sorts mixed values in one order, records without the value last both ways', () => {
    const values: (StoreValue | undefined)[] = ['v10', undefined, 2, 'v9', true, null, 10, false];
    const keys = values.map((v, i) => ({ id: String(i), ...storeSortKey(record(String(i), v === undefined ? {} : { f: v }), '/f') }));
    const order = (descending: boolean) => [...keys].sort((a, b) => compareStoreKeys(a, b, descending)).map((k) => values[Number(k.id)]);
    expect(order(false)).toEqual([null, false, true, 2, 10, 'v9', 'v10', undefined]);
    expect(order(true)).toEqual(['v10', 'v9', 10, 2, true, false, null, undefined]);
  });

  it('shows columns only while every value is plain, null included, and puts the field in use first', () => {
    const records = [record('a', { one: 1, two: null }), record('b', { three: 'x'.repeat(30), four: true, five: '' })];
    expect(factsOf(records)).toMatchObject({ documents: false, total: 2, idChars: 1, columns: ['/one', '/two', '/three', '/four', '/five'], long: ['/three'] });
    expect(factsOf(records, { path: '/five', sort: '/four' }).columns).toEqual(['/five', '/four', '/one', '/two', '/three']);
    expect(factsOf(records, { path: STORE_UNSYNCED, sort: '/absent' }).columns).toHaveLength(5);
    expect(storeRow(record('b', { five: '' }), 'r', undefined, { documents: false, columns: ['/five', '/one'], focus: '' }).cells).toEqual(['""', null]);
    expect(factsOf([record('a', { one: 1 }), record('b', { list: [] })]).documents).toBe(true);
    expect(storeFocus(true, { path: STORE_UNSYNCED, sort: '/a' })).toBe('/a');
  });

  it('keeps its facts small, and the field in use among the columns, however many names a collection has', () => {
    const names = Array.from({ length: 2_000 }, (_, i) => record(`r${i}`, Object.fromEntries(Array.from({ length: 40 }, (_, n) => [`f${i}_${n}`, 'x'.repeat(30)]))));
    const started = performance.now();
    const facts = factsOf(names, { path: '', sort: '/f1999_39' });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(facts.columns).toEqual(['/f1999_39', ...Array.from({ length: 11 }, (_, n) => `/f0_${n}`)]);
    expect(facts.long).toEqual(facts.columns);
    expect(facts.morePaths).toBe(true);
    expect(JSON.stringify(facts).length).toBeLessThan(20_000);
  });

  it('sorts long texts by what follows a start they share', () => {
    const start = 'the same words '.repeat(400);
    const texts: Record<string, string> = { c: `${start}2 a`, b: `${start}10 a`, a: `${start}10 b`, d: `${start}10 a` };
    const keys = Object.entries(texts).map(([id, f]) => ({ id, ...storeSortKey(record(id, { f }), '/f') }));
    const order = (descending: boolean) => [...keys].sort((x, y) => compareStoreKeys(x, y, descending)).map(({ id }) => id).join('');
    expect([order(false), order(true)]).toEqual(['cbda', 'abdc']);
    // As the whole values are ordered, wherever they begin to differ: in a number, an accent, a letter's case.
    const whole = new Intl.Collator('en', { numeric: true });
    const ends = ['9', '10', '1', '', ' 9', ' 10', 'e', 'e\u0301', 'é', 'E', 'E b', 'e c', '\u0301', 'a9', 'A10', 'a 2', 'A 1'];
    for (const pad of ['', 'a'.repeat(199), `${'word '.repeat(40)}7`, 'x '.repeat(100)]) {
      const key = (end: string) => ({ id: 'same', ...storeSortKey(record('same', { f: pad + end }), '/f') });
      for (const x of ends) for (const y of ends) {
        const expected = Math.sign(whole.compare(pad + x, pad + y));
        expect([pad.length, x, y, Math.sign(compareStoreKeys(key(x), key(y), false))]).toEqual([pad.length, x, y, expected]);
        expect(Math.sign(compareStoreKeys(key(x), key(y), true)) + expected).toBe(0);
      }
    }
  });

  it('asks for a page ahead of what is drawn, past what one computer lets a collection grow to', () => {
    expect([20, 9_980, 10_000, 99_990].map((drawn) => storeRowsAsked(drawn, 20))).toEqual([40, 10_000, 10_020, 100_000]);
  });

  it('previews what is nested as far as there is room for, from the start of the record on', () => {
    const preview = storePreview({ a: { b: [1, { c: 'x' }], d: {} }, long: { text: 'y'.repeat(900) }, last: { z: 1 } });
    expect(preview).toMatchObject({ kind: 'object', entries: [
      { key: 'a', value: { text: '{…}', inside: { kind: 'object', more: false, entries: [{ key: 'b', value: { inside: { kind: 'array', entries: [{ value: { text: '1' } }, { value: { text: '{…}' } }] } } }, { key: 'd', value: { text: '{}' } }] } } },
      { key: 'long' }, { key: 'last' },
    ] });
    const many = storePreview({ list: Array.from({ length: 500 }, (_, i) => i), after: { z: 1 } });
    if (many.kind === 'value') throw new Error('an object');
    expect(many.entries[0]!.value.inside).toMatchObject({ more: true });
    expect(many.entries[1]!.value).toEqual({ text: '{…}', string: false });
  });

  it('keeps a row and the choices small however large the records are', () => {
    const big = record('big', Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, { text: 'x'.repeat(1500), list: Array.from({ length: 50 }, (_, n) => n) }])));
    expect(JSON.stringify(storeRow(big, 'r', undefined, { documents: true, columns: [], focus: '' })).length).toBeLessThan(4_000);
    expect(JSON.stringify(storePreview('y'.repeat(60_000))).length).toBeLessThan(500);
    const facts = factsOf([big]);
    expect(facts.paths).toHaveLength(STORE_CHOICES_MAX);
    expect(facts.morePaths).toBe(true);
    expect(facts.paths.filter((p) => p.split('/').length === 2)).toHaveLength(40);
    const choices = storeChoicesOf('/f');
    for (let i = 0; i < 600; i++) choices.add(record(String(i), { f: i }));
    expect(choices.choices()).toMatchObject({ more: true });
    expect(choices.choices().values).toHaveLength(STORE_CHOICES_MAX);
  });
});

it('A path too long to ask with is not offered, and said to be left out, in any script', () => {
  const deep = (key: string) => ({ id: 'a', madeAt: 1, changedAt: 1, writer: 'x', fields: { plain: 1, list: { [key]: 1 } } });
  const offered = (key: string) => {
    const facts = storeFactsOf({ path: '', sort: '' });
    facts.add(deep(key), false);
    const { paths, morePaths } = facts.facts();
    return { paths: paths.length, morePaths };
  };
  expect(offered('k'.repeat(2_000))).toEqual({ paths: 3, morePaths: false });
  expect(offered('k'.repeat(4_001))).toEqual({ paths: 2, morePaths: true });
  expect(offered('\u6f22'.repeat(1_000))).toEqual({ paths: 2, morePaths: true });
  // Four of the longest, once in an address, leave room in 16 KB for the rest of a request's head.
  const longest = '\u6f22'.repeat(333);
  expect([longest, `${longest}\u6f22`].map(storeQueryFits)).toEqual([true, false]);
  expect(new URLSearchParams({ search: longest, path: longest, is: longest, sort: longest }).toString().length).toBeLessThan(12_100);
});
