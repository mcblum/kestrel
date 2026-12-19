import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mirroredCardKey, mirroredCards, shownMirroredCards, withAcknowledged } from '@kestrel/agent-contract/shared/open-cards';

const sessions = [
  { id: 'parent', openCards: { suggestions: [{ id: 'signoff', about: 'child' }] } },
  { id: 'child', openCards: { suggestions: [{ id: 'tag' }], next: 'prompt', todos: 'tasks' } },
  { id: 'unrelated', openCards: { next: 'outside' } },
];

test('a parent can reopen its remembered child card, with the correct session as action target', () => {
  const cards = mirroredCards('parent', sessions, new Set(['child']));
  const next = cards.find(card => card.kind === 'next')!;
  assert.deepEqual(shownMirroredCards(cards, new Set(), mirroredCardKey(next)).selected,
    { holder: 'child', owner: 'child', kind: 'next', id: 'prompt' });
  assert.equal(cards.some(card => card.holder === 'unrelated'), false);
});

test('sign-off mirrors to its child but actions still route to the holding session', () => {
  const cards = mirroredCards('child', sessions, new Set());
  assert.deepEqual(cards, [{ holder: 'parent', owner: 'child', kind: 'suggestion', id: 'signoff' }]);
  assert.equal(shownMirroredCards(cards, new Set(['signoff']), mirroredCardKey(cards[0]!)).selected, undefined);
});

test('when the chosen suggestion is dismissed, the next visible card takes its place', () => {
  const cards = mirroredCards('parent', sessions, new Set(['child']));
  const selection = shownMirroredCards(cards, new Set(['tag']), mirroredCardKey(cards[0]!));
  assert.equal(selection.selected?.kind, 'next');
  assert.deepEqual(selection.visible.map(card => card.kind), ['next', 'todos']);
});

test('a task list acknowledged from another session stays away until its owner writes a new one', () => {
  const list = { holder: 'child', owner: 'child', kind: 'todos' as const, id: 'm1' };
  const next = { holder: 'child', owner: 'child', kind: 'next' as const, id: 'm2' };
  const stored = withAcknowledged('', mirroredCardKey(list));
  const shown = shownMirroredCards([list, next], new Set(), mirroredCardKey(list), new Set(stored.split('\n')));
  assert.deepEqual(shown.visible, [next]);
  assert.deepEqual(shown.selected, next);
  assert.deepEqual(shownMirroredCards([{ ...list, id: 'm3' }], new Set(), null, new Set(stored.split('\n'))).visible.length, 1);
  assert.equal(withAcknowledged(stored, mirroredCardKey(list)), stored);
  // A newer list acknowledged from the same session replaces the older; other sessions' are never dropped.
  let many = stored;
  for (let i = 0; i < 500; i++) many = withAcknowledged(many, mirroredCardKey({ ...list, holder: `other${i}`, owner: `other${i}` }));
  assert.ok(many.split('\n').includes(mirroredCardKey(list)));
  const newer = withAcknowledged(many, mirroredCardKey({ ...list, id: 'm3' }));
  assert.equal(newer.split('\n').length, many.split('\n').length);
  assert.ok(!newer.split('\n').includes(mirroredCardKey(list)));
});

test('a remote next step is read again when its reference arrives before the message', async () => {
  const { withDesktopDOM } = await import('./desktop-dom.ts');
  const { act, createElement } = await import('react');
  await withDesktopDOM(async (vite, root) => {
    const { actions, setApp } = await vite.ssrLoadModule('/src/store.ts');
    const { MirroredCardsDock } = await vite.ssrLoadModule('/src/components/MirroredCards.tsx');
    const remote = { id: 'child', title: 'Worker', runsOn: 'worker', openCards: { next: 'prompt' } };
    const reads: unknown[][] = [];
    actions.loadDetail = (...args: unknown[]) => {
      reads.push(args);
      if (args[1]) setApp({ details: new Map([['child', { messages: [{ id: 'prompt', next: { recap: 'Ready', replies: ['Proceed'] } }] }]]) });
    };
    await act(() => {
      setApp({
        workspace: { sessions: [remote], links: [{ parentId: 'parent', childId: 'child', kind: 'delegate' }] },
        sessionsById: new Map([['child', remote]]),
        details: new Map([['child', { messages: [] }]]),
      });
      root.render(createElement(MirroredCardsDock, { sessionId: 'parent' }));
    });
    assert.match(document.body.textContent ?? '', /Proceed/);
    assert.deepEqual(reads.filter(args => args[1]), [['child', true, true]]);
  });
});
