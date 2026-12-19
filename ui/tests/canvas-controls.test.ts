import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PullRequest } from '@kestrel/agent-contract/shared/details';
import { canvasCardState, canvasRequestMarks, canvasRequestState, matchesCanvasFocus, readCanvasSize, saveCanvasSize, toggleCanvasFocus } from '../src/pages/canvas-controls.ts';

function stubStorage(context: { after: (restore: () => void) => void }, storage: Pick<Storage, 'getItem' | 'setItem'>) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  context.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
}

test('card size defaults to Comfortable and is read back from local storage', (context) => {
  const values = new Map<string, string>();
  stubStorage(context, {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  assert.equal(readCanvasSize(), 'comfortable');
  saveCanvasSize('compact');
  assert.equal(readCanvasSize(), 'compact');
  saveCanvasSize('comfortable');
  assert.equal(readCanvasSize(), 'comfortable');
  values.set('kestrel.canvas-card-size', 'unknown');
  assert.equal(readCanvasSize(), 'comfortable');
});

test('blocked local storage leaves the size control usable', (context) => {
  const blocked = () => { throw new Error('Storage disabled'); };
  stubStorage(context, { getItem: blocked, setItem: blocked });
  assert.equal(readCanvasSize(), 'comfortable');
  assert.doesNotThrow(() => saveCanvasSize('compact'));
});

test('focus selects one state, toggles the active state off and clears to all sessions', () => {
  let focus = toggleCanvasFocus(null, 'working');
  assert.equal(focus, 'working');
  focus = toggleCanvasFocus(focus, 'attention');
  assert.equal(focus, 'attention');
  assert.equal(toggleCanvasFocus(focus, 'attention'), null);
  assert.equal(toggleCanvasFocus(focus, null), null);
});

test('cards needing attention keep that state even if working or unread', () => {
  assert.equal(canvasCardState(true, true, true), 'attention');
  assert.equal(canvasCardState(false, true, true), 'working');
  assert.equal(canvasCardState(false, false, true), 'unread');
  assert.equal(canvasCardState(false, false, false), 'quiet');
});

function lookup(...prs: Partial<PullRequest>[]) {
  const pullRequests = prs.map((pr, i) => ({ number: i + 1, title: 'x', state: 'open', checks: 'passing', review: 'none', url: 'u', ...pr }) as PullRequest);
  return { state: 'ready', value: { host: 'github', pullRequests } } as const;
}

test('a request with checks running counts as running checks; a merged one as merged', () => {
  assert.equal(canvasRequestState(undefined), null);
  assert.equal(canvasRequestState({ state: 'loading' }), null);
  assert.equal(canvasRequestState(lookup()), null);
  assert.equal(canvasRequestState(lookup({ checks: 'running' })), 'checks');
  assert.equal(canvasRequestState(lookup({ state: 'draft', checks: 'running' })), 'checks');
  assert.equal(canvasRequestState(lookup({ checks: 'passing' })), null);
  assert.equal(canvasRequestState(lookup({ checks: 'passing', readiness: 'ready' })), 'ready');
  assert.equal(canvasRequestState(lookup({ checks: 'failing', readiness: 'ready' })), 'failed');
  assert.equal(canvasRequestState(lookup({ state: 'draft', checks: 'failing' })), 'failed');
  assert.equal(canvasRequestState(lookup({ state: 'merged', checks: 'failing' })), 'merged');
  assert.equal(canvasRequestState(lookup({ state: 'draft', readiness: 'ready' })), null);
  assert.equal(canvasRequestState(lookup({ state: 'merged', checks: 'running' })), 'merged');
  assert.equal(canvasRequestState(lookup({ state: 'closed', checks: 'running' })), null);
});

test('an open request wins over an earlier merged one', () => {
  assert.equal(canvasRequestState(lookup({ state: 'merged' }, { checks: 'running' })), 'checks');
});

test('a newer closed request does not hide a merged one', () => {
  assert.equal(canvasRequestState(lookup({ state: 'closed' }, { state: 'merged' })), 'merged');
  assert.equal(canvasRequestState(lookup({ state: 'closed', checks: 'running' })), null);
});

test('focus on a state matches the card state, focus on a request matches the request', () => {
  assert.equal(matchesCanvasFocus('working', 'working', null), true);
  assert.equal(matchesCanvasFocus('attention', 'working', 'checks'), false);
  assert.equal(matchesCanvasFocus('checks', 'working', 'checks'), true);
  assert.equal(matchesCanvasFocus('checks', 'quiet', 'merged'), false);
  assert.equal(matchesCanvasFocus('merged', 'quiet', 'merged'), true);
});

test('a card shows a mark per request but a closed one, the primary carrying the needs-you cross', () => {
  const marks = canvasRequestMarks(lookup({ state: 'merged' }, { checks: 'failing' }, { state: 'closed' }, { checks: 'running' }));
  assert.deepEqual(marks.map(m => [m.number, m.tone, m.alert, m.running]), [[2, 'red', true, false], [4, 'amber', false, true], [1, 'purple', false, false]]);
  assert.equal(marks[0]!.label, 'Pull request #2 · Checks failed');
  assert.deepEqual(canvasRequestMarks({ state: 'loading' }), []);
});
