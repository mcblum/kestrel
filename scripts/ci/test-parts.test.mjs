import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assign, MIN_RUNS, readTimes, split, TARGET_SECONDS, timesFrom } from './test-parts.mjs';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-01-20T00:00:00Z');
const at = ago => new Date(NOW - ago).toISOString();
const run = (ago, files, more = {}) => ({ pipeline: ago, at: at(ago), suites: { server: { files, pages: {}, steps: {}, atOnce: 4, ...more } } });
const history = runs => JSON.stringify({ runs });
const times = (files, more = {}) => ({ files: new Map(Object.entries(files)), pages: new Map(), steps: new Map(), atOnce: 4, ...more });

/** Numbers that look random and are the same every time. */
function numbers(seed) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

test('a file’s time is the median of the newest runs, so one slow run changes nothing', () => {
  const runs = [run(1, { a: 10 }), run(2, { a: 900 }), run(3, { a: 12 }), run(4, { a: 11 }), run(5, { a: 9 }), run(6, { a: 500 }), run(7, { a: 500 })];
  assert.equal(timesFrom(history(runs), 'server', at(0)).files.get('a'), 11);
  assert.equal(timesFrom(history(runs.toReversed()), 'server', at(0)).files.get('a'), 11);
});

test('too few runs, old ones, or no history at all give no times', () => {
  const runs = Array.from({ length: MIN_RUNS }, (_, i) => run(i + 1, { a: 1 }));
  assert.ok(timesFrom(history(runs), 'server', at(0)));
  assert.equal(timesFrom(history(runs.slice(1)), 'server', at(0)), null);
  assert.equal(timesFrom(history(runs), 'server', at(-15 * DAY)), null);
  assert.equal(timesFrom(history(runs), 'ui', at(0)), null);
  assert.equal(timesFrom(history(runs), 'server', undefined), null);
  for (const text of ['', '{}', 'null', '<html>', '{"runs":3}', '{"runs":[null,{"at":"x"}]}']) assert.equal(timesFrom(text, 'server', at(0)), null, text);
  assert.equal(timesFrom(history(runs.map(({ at }) => ({ at, suites: { server: { files: { a: 'slow', b: -1 } } } }))), 'server', at(0)), null);
  assert.equal(readTimes('/no/such/file', 'server', at(0)), null);
});

test('a run recorded after the pipeline was created is not used, so a part retried later splits as the others did', () => {
  const runs = Array.from({ length: MIN_RUNS }, (_, i) => run(i + 1, { a: 1 }));
  assert.deepEqual(timesFrom(history([run(-DAY, { a: 99 }), ...runs]), 'server', at(0)), timesFrom(history(runs), 'server', at(0)));
});

test('the parts together hold every file exactly once, whatever the times, and none is empty', () => {
  const next = numbers(7);
  for (let round = 0; round < 200; round++) {
    const files = Array.from({ length: 1 + Math.floor(next() * 60) }, (_, i) => `f${i}`);
    // Some files are new, and some recorded ones are gone.
    const known = Object.fromEntries([...files.filter(() => next() < 0.8), 'gone'].map(file => [file, next() < 0.1 ? 0 : next() * 120]));
    const pages = new Map([['p0', next() * 60], ['p1', next() * 60]]);
    const pagesOf = ([file]) => (Number(file.slice(1)) % 3 ? [] : [`p${Number(file.slice(1)) % 2}`]);
    const parts = split(files, times(known, { pages }), 4, { pagesOf, pin: { at: next() < 0.5 ? 'first' : 'last', seconds: next() * 200 } });
    assert.ok(parts.length <= Math.min(4, files.length));
    assert.ok(parts.every(part => part.files.length > 0));
    assert.deepEqual(parts.flatMap(part => part.files).toSorted(), files.toSorted());
  }
});

test('the order the files are listed in changes nothing: every part works the split out for itself', () => {
  const files = Array.from({ length: 30 }, (_, i) => `f${i}`);
  const same = times(Object.fromEntries(files.map((file, i) => [file, i % 4])));
  assert.deepEqual(assign(files.toReversed(), same, 3), assign(files, same, 3));
});

test('parts are as long as each other, counting what one does besides', () => {
  const files = Array.from({ length: 100 }, (_, i) => `f${i}`);
  const even = times(Object.fromEntries(files.map((file, i) => [file, 1 + (i % 10)])));
  const parts = assign(files, even, 3, { pinned: { part: 1, seconds: 20 } }).map(part => part.seconds);
  assert.ok(Math.max(...parts) - Math.min(...parts) < 5, String(parts));
});

test('files that open the same page go together when building it costs more than waiting', () => {
  const files = ['a1', 'a2', 'a3', 'b1', 'b2', 'b3'];
  const pagesOf = ([file]) => [file[0]];
  const slowPages = times(Object.fromEntries(files.map(file => [file, 10])), { pages: new Map([['a', 60], ['b', 60]]) });
  const parts = assign(files, slowPages, 2, { pagesOf });
  assert.deepEqual(parts.map(part => part.files.map(file => file[0]).join('')).toSorted(), ['aaa', 'bbb']);
});

test('only as many parts as reach the target, and none that would save next to nothing', () => {
  const files = Array.from({ length: 40 }, (_, i) => `f${i}`);
  const each = seconds => times(Object.fromEntries(files.map(file => [file, seconds])));
  const wall = parts => (TARGET_SECONDS * 4 * parts * 0.9) / files.length;
  for (const count of [1, 2, 3, 4]) assert.equal(split(files, each(wall(count)), 4).length, count);
  assert.equal(split(files, each(wall(9)), 4).length, 4);
  // One file no part can shorten: the rest needs one part beside it.
  const long = times({ ...Object.fromEntries(files.map(file => [file, 10])), f0: 400 });
  assert.equal(split(files, long, 4).length, 1);
});
