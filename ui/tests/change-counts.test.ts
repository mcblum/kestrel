import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readChangeCounts } from '../src/data/changeCounts.ts';

test('a third Git count waits for a slot and a timed-out request hands its slot to the next', async t => {
  const signals: AbortController[] = [];
  t.mock.method(AbortSignal, 'timeout', () => {
    const controller = new AbortController();
    signals.push(controller);
    return controller.signal;
  });
  const pending = new Map<string, () => void>();
  const read = (url: string, init: RequestInit) => new Promise<void>((resolve, reject) => {
    pending.set(url, resolve);
    init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
  });
  const [first, second, third, fourth] = ['1', '2', '3', '4'].map(url => readChangeCounts(url, read));
  assert.deepEqual([...pending.keys()], ['1', '2']);
  pending.get('2')!();
  await second;
  assert.deepEqual([...pending.keys()], ['1', '2', '3']);
  signals[0].abort(new DOMException('Timed out', 'TimeoutError'));
  await assert.rejects(first, { name: 'TimeoutError' });
  assert.deepEqual([...pending.keys()], ['1', '2', '3', '4']);
  pending.get('3')!();
  pending.get('4')!();
  await Promise.all([third, fourth]);
});
