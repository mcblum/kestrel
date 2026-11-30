// A jump asked of a conversation that is open now (Show in thread on a review finding, issue 138): the open page of
// that session takes it, and nothing else does (messageJumps.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findingSelector, jumpTo, listenForJumps } from '../src/messageJumps.ts';

test('the open page of the session takes its jumps, with the element to bring to the middle', () => {
  const asked: [string, string | undefined][] = [];
  const stop = listenForJumps('s1', (at, focus) => (asked.push([at, focus]), at === 'round-2'));
  assert.equal(jumpTo('s1', 'round-2', '[x]'), true);
  assert.equal(jumpTo('s1', 'gone'), false, 'a message not in the list is not jumped to');
  assert.deepEqual(asked, [['round-2', '[x]'], ['gone', undefined]]);
  stop();
  assert.equal(jumpTo('s1', 'round-2'), false, 'no page listens once it has gone');
});

test('a jump for another session, or a page that went, is not taken', () => {
  const first = listenForJumps('s1', () => true);
  assert.equal(jumpTo('s2', 'm'), false);
  // The page of the same session drawn again: the old one stopping later leaves the new one listening.
  const second = listenForJumps('s1', () => true);
  first();
  assert.equal(jumpTo('s1', 'm'), true);
  second();
  assert.equal(jumpTo('s1', 'm'), false);
});

test("a finding's selector names its card and the finding on it", () => {
  assert.equal(findingSelector('round-findings-r-2', 'f3', (s) => s), '[data-card="round-findings-r-2"] [data-finding="f3"]');
});
