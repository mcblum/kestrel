// Which open question a pinned followup turns to (ui/src/followups/decision-place.ts), and what is remembered of its sidebar.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withDesktopDOM } from './desktop-dom.ts';

test('the question on show keeps its page, a settled one gives way to the next, and an earlier sidebar names no list', () => withDesktopDOM(async (vite) => {
  const { pageOf } = await vite.ssrLoadModule('/src/followups/decision-place.ts') as typeof import('../src/followups/decision-place.ts');
  assert.equal(pageOf([0, 2, 5], 2), 1);
  assert.equal(pageOf([0, 5], 2), 1, 'settled: the next one');
  assert.equal(pageOf([0, 2], 5), 1, 'settled last: the one before it');
  assert.equal(pageOf([3, 4], -1), 0, 'none shown yet, or it was removed');
  const { parseDiscussion } = await vite.ssrLoadModule('/src/followups/discussion.ts') as typeof import('../src/followups/discussion.ts');
  assert.deepEqual(parseDiscussion('aside\nkey'), { asideId: 'aside', asideKey: 'key', list: null });
  assert.deepEqual(parseDiscussion('aside\nkey\nlist'), { asideId: 'aside', asideKey: 'key', list: 'list' });
  assert.equal(parseDiscussion(''), null);
}));
