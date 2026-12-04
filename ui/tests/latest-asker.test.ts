// A route asked again while its answer is on its way (src/data/latest.ts): the same key shares the
// question, a newer key gets one follow-up, so a change that arrives mid-fetch is never left stale.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { latestAsker } from '../src/data/latest.ts';

/** A route whose answers are let through by hand: what the "server" holds when each question is answered. */
function route() {
  let server = 'open';
  let held = '';
  const waiting: (() => void)[] = [];
  const ask = () => new Promise<void>((resolve) => waiting.push(() => { held = server; resolve(); }));
  return { ask, asked: () => waiting.length, answer: (index: number) => waiting[index]!(), held: () => held, set: (value: string) => { server = value; } };
}

test('a request closed while the list is on its way is asked for once more, and the newer answer is held', async () => {
  const list = route();
  const askLatest = latestAsker();

  const first = askLatest('/api/pull-requests', 'v1', list.ask);
  // The server gathered the old state; the request closes; the push arrives before the answer does.
  const second = askLatest('/api/pull-requests', 'v2', list.ask);
  assert.equal(list.asked(), 1);
  list.answer(0);
  await first;
  assert.equal(list.held(), 'open');
  list.set('closed');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(list.asked(), 2);
  list.answer(1);
  await second;

  assert.equal(list.held(), 'closed');
});

test('views asking for the same key at the same moment share one question', async () => {
  const list = route();
  const askLatest = latestAsker();

  const a = askLatest('/p', 'v1', list.ask);
  const b = askLatest('/p', 'v1', list.ask);
  list.answer(0);
  await Promise.all([a, b]);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(list.asked(), 1);
});

test('several changes during one question make one follow-up, and a later change asks afresh', async () => {
  const list = route();
  const askLatest = latestAsker();

  void askLatest('/p', 'v1', list.ask);
  void askLatest('/p', 'v2', list.ask);
  const last = askLatest('/p', 'v3', list.ask);
  list.answer(0);
  await new Promise((resolve) => setImmediate(resolve));
  // The follow-up is for v3: the page asking for v3 again shares it.
  void askLatest('/p', 'v3', list.ask);
  assert.equal(list.asked(), 2);
  list.answer(1);
  await last;

  const again = askLatest('/p', 'v4', list.ask);
  assert.equal(list.asked(), 3);
  list.answer(2);
  await again;
});

test('a question that failed still gets its follow-up', async () => {
  const askLatest = latestAsker();
  let calls = 0;
  const ask = () => (++calls === 1 ? Promise.reject(new Error('offline')) : Promise.resolve());

  const first = askLatest('/p', 'v1', ask);
  const second = askLatest('/p', 'v2', ask);
  await assert.rejects(first);
  await second;

  assert.equal(calls, 2);
});

test('a slow Refresh never writes its older answer over a newer one: the change waits for it and asks after', async () => {
  const list = route();
  const askLatest = latestAsker();

  // Refresh gathers the request while it is open, then waits on other hosts.
  const refresh = askLatest('/api/pull-requests', 'v1', list.ask, true);
  list.set('closed');
  // The push about the closure arrives: its question does not start beside the Refresh.
  const pushed = askLatest('/api/pull-requests', 'v2', list.ask);
  assert.equal(list.asked(), 1);
  list.set('open');
  list.answer(0);
  await refresh;
  assert.equal(list.held(), 'open');
  list.set('closed');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(list.asked(), 2);
  list.answer(1);
  await pushed;

  assert.equal(list.held(), 'closed');
});

test('Refresh during a question on its way is the follow-up, asked the Refresh way, even for the same key', async () => {
  const askLatest = latestAsker();
  const ways: string[] = [];
  const release: (() => void)[] = [];
  const asking = (way: string) => () => new Promise<void>((resolve) => { ways.push(way); release.push(resolve); });

  const first = askLatest('/p', 'v1', asking('plain'));
  const refreshed = askLatest('/p', 'v1', asking('refresh'), true);
  release[0]!();
  await first;
  await new Promise((resolve) => setImmediate(resolve));
  release[1]!();
  await refreshed;

  assert.deepEqual(ways, ['plain', 'refresh']);
});

test('a follow-up already waiting becomes the Refresh, and a later change does not weaken it', async () => {
  const askLatest = latestAsker();
  const ways: string[] = [];
  const release: (() => void)[] = [];
  const asking = (way: string) => () => new Promise<void>((resolve) => { ways.push(way); release.push(resolve); });

  void askLatest('/p', 'v1', asking('plain'));
  void askLatest('/p', 'v2', asking('plain'));
  void askLatest('/p', 'v2', asking('refresh'), true);
  const last = askLatest('/p', 'v3', asking('plain'));
  release[0]!();
  await new Promise((resolve) => setImmediate(resolve));
  release[1]!();
  await last;

  assert.deepEqual(ways, ['plain', 'refresh']);
});
