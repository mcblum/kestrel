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

test('a Next step sends once, unlocks on refusal and disappears on acceptance in both views', async () => {
  const { withDesktopDOM } = await import('./desktop-dom.ts');
  const { act, createElement } = await import('react');
  await withDesktopDOM(async (vite, root) => {
    const { actions, setApp } = await vite.ssrLoadModule('/src/store.ts');
    const { MirroredCardsDock } = await vite.ssrLoadModule('/src/components/MirroredCards.tsx');
    const { Message } = await vite.ssrLoadModule('/src/components/Conversation.tsx');
    const child = { id: 'child', title: 'Worker', openCards: { next: 'question' } };
    const message = { id: 'question', author: 'agent', text: '', time: '', next: { recap: 'Ready', ask: 'Go on?', replies: ['Proceed'] } };
    actions.loadDetail = () => {};
    const calls: unknown[] = [];
    let finish!: (ok: boolean) => void;
    actions.reply = (id: string, text: string) => new Promise<boolean>(resolve => {
      calls.push([id, text]);
      finish = resolve;
    });
    const buttons = (label: string) => Array.from(document.querySelectorAll('button')).filter(b => b.textContent === label);
    await act(() => {
      setApp({
        workspace: { sessions: [child], links: [{ parentId: 'parent', childId: 'child', kind: 'delegate' }] },
        sessionsById: new Map([['child', child]]),
        details: new Map([['child', { messages: [message] }]]),
      });
      root.render(createElement('div', null,
        createElement(Message, { sessionId: 'child', message, onReply: (text: string, source: string) => {
          assert.equal(source, 'next');
          return actions.reply('child', text);
        } }),
        createElement(MirroredCardsDock, { sessionId: 'parent' })));
    });
    assert.equal(buttons('Dismiss').length, 2);
    assert.equal(buttons('Proceed').length, 2);
    await act(() => { for (const button of buttons('Proceed')) button.click(); });
    assert.deepEqual(calls, [['child', 'Proceed']]);
    assert.ok(buttons('Dismiss').every(b => b.disabled));
    await act(async () => finish(false));
    assert.equal(buttons('Proceed').length, 2);
    await act(() => buttons('Proceed')[1]!.click());
    await act(async () => finish(true));
    assert.equal(calls.length, 2);
    assert.equal(buttons('Proceed').length, 0);
    assert.equal(buttons('Dismiss').length, 0);
    assert.doesNotMatch(document.body.textContent ?? '', /Waiting on you/);
  });
});

test('a held Next step stays visible and removing its answer unlocks both views', async () => {
  const { withDesktopDOM } = await import('./desktop-dom.ts');
  const { act, createElement } = await import('react');
  await withDesktopDOM(async (vite, root) => {
    const { actions, setApp, appStore } = await vite.ssrLoadModule('/src/store.ts');
    const { MirroredCardsDock } = await vite.ssrLoadModule('/src/components/MirroredCards.tsx');
    const { Message } = await vite.ssrLoadModule('/src/components/Conversation.tsx');
    const child = { id: 'child', runsOn: 'remote', title: 'Worker', openCards: { next: 'question' } };
    const message = { id: 'question', author: 'agent', text: '', time: '', next: { recap: 'Ready', ask: 'Go on?', replies: ['Proceed'] } };
    const queue = (held: boolean) => setApp({ live: new Map([['child', { messages: [message], queue: { held, items: held ? [{ id: 'one', text: 'Proceed', nextStepId: 'question' }] : [{ id: 'old', text: 'Proceed', nextStepId: 'older' }] } }]]) });
    actions.loadDetail = () => {};
    actions.reply = async () => 'queued';
    const buttons = (label: string) => Array.from(document.querySelectorAll('button')).filter(b => b.textContent === label);
    await act(() => {
      setApp({
        workspace: { sessions: [child], links: [{ parentId: 'parent', childId: 'child', kind: 'delegate' }] },
        sessionsById: new Map([['child', child]]),
      });
      queue(false);
      root.render(createElement('div', null,
        createElement(Message, { sessionId: 'child', message, onReply: actions.reply }),
        createElement(MirroredCardsDock, { sessionId: 'parent' })));
    });
    await act(async () => buttons('Proceed')[1]!.click());
    assert.equal(appStore.get().cardSubmissions.size, 0);
    await act(() => queue(true));
    assert.equal(buttons('Queued').length, 2);
    assert.ok(buttons('Queued').every(b => b.disabled));
    await act(() => queue(false));
    assert.equal(buttons('Proceed').length, 2);
    assert.ok(buttons('Proceed').every(b => !b.disabled));
  });
});

test('a remote review reserves the decision while loading and falls back if unreachable', async () => {
  const { withDesktopDOM } = await import('./desktop-dom.ts');
  const { act, createElement } = await import('react');
  await withDesktopDOM(async (vite, root) => {
    const { actions, setApp } = await vite.ssrLoadModule('/src/store.ts');
    const { BlockingCards } = await vite.ssrLoadModule('/src/blockingCards.tsx');
    const { ComposerFoot } = await vite.ssrLoadModule('/src/components/ComposerFoot.tsx');
    const { ReviewEndDock } = await vite.ssrLoadModule('/src/components/ReviewEndCard.tsx');
    const child = { id: 'child', runsOn: 'remote', title: 'Worker', state: 'attention', note: 'Needs you · Review findings',
      openCards: { reviews: [{ reviewerId: 'reviewer', endMark: 'end|round|', cardId: 'round' }] } };
    const end = { id: 'end', reviewEnd: { reviewer: 'Review', reviewerId: 'reviewer', rounds: 1, state: 'open', card: 'round' } };
    const round = { id: 'round', roundFindings: { reviewer: 'Review', reviewerId: 'reviewer', round: 1, rounds: 1, final: true,
      verdict: 'findings', summary: 'Review ready', findings: [{ id: 'finding', brief: 'Keep this visible', fix: 'Fix it', refs: [], priority: 'medium' }] } };
    const detail = (messages: unknown[], reachable = true) => setApp({ details: new Map([['child', { messages, remote: { reachable } }]]) });
    actions.loadDetail = () => {};
    const needsYou = () => document.querySelectorAll('.needs-you-card').length;
    await act(() => {
      const early = { ...child, openCards: undefined };
      setApp({ workspace: { sessions: [early], links: [{ parentId: 'parent', childId: 'child', kind: 'delegate' }] }, sessionsById: new Map([['child', early]]) });
      detail([]);
      root.render(createElement(BlockingCards, null,
        createElement(ReviewEndDock, { sessionId: 'parent', messages: [] }),
        createElement(ComposerFoot, { sessionId: 'parent', messages: [], queue: { items: [] } })));
    });
    assert.equal(needsYou(), 0);
    await act(() => setApp({ sessionsById: new Map([['child', child]]) }));
    assert.equal(needsYou(), 0);
    await act(() => detail([end]));
    assert.equal(needsYou(), 0);
    assert.doesNotMatch(document.body.textContent ?? '', /unavailable/);
    await act(() => detail([end], false));
    assert.equal(needsYou(), 1);
    await act(() => detail([round, end]));
    assert.equal(needsYou(), 0);
    assert.match(document.body.textContent ?? '', /Review ready.*1 finding.*View first finding/);
  });
});
