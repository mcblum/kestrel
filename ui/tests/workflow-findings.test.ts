// The pull request workflow card steps aside for its review's findings, and comes back when they are submitted
// only if it was open when they came up (src/workflowFindings.ts).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { readCardSetting, saveCardMinimized } from '../src/cardMinimized.ts';
import {
  findingsAppeared, findingsShown, findingsSubmitted, restoresOnSubmit, workflowMinimizedKey, workflowResized, workflowResizedByHand,
} from '../src/workflowFindings.ts';

const minimized = (session: string) => readCardSetting(workflowMinimizedKey(session), '0') === '1';

test('findings coming up beside an open workflow card minimize it, and submitting them restores it', () => {
  assert.deepEqual(findingsAppeared(null, 'card-1', false), { link: { seen: ['card-1'], restore: 'card-1' }, minimize: true });
  findingsShown('open', 'card-1');
  assert.equal(minimized('open'), true);
  findingsSubmitted('open', 'card-1');
  assert.equal(minimized('open'), false);
});

test('a workflow card already minimized when the findings came up stays minimized on submit', () => {
  assert.deepEqual(findingsAppeared(null, 'card-1', true), { link: { seen: ['card-1'], restore: null }, minimize: false });
  saveCardMinimized(workflowMinimizedKey('small'), true);
  findingsShown('small', 'card-1');
  findingsSubmitted('small', 'card-1');
  assert.equal(minimized('small'), true);
});

test('a findings card is answered once: drawn again, it does not minimize a workflow card the user reopened', () => {
  assert.equal(findingsAppeared({ seen: ['card-1'], restore: 'card-1' }, 'card-1', false), null);
  findingsShown('again', 'card-1');
  workflowResized('again');
  saveCardMinimized(workflowMinimizedKey('again'), false);
  findingsShown('again', 'card-1');
  assert.equal(minimized('again'), false);
});

test('a workflow card resized by hand while the findings are up keeps the user’s choice on submit', () => {
  assert.deepEqual(workflowResizedByHand({ seen: ['card-1'], restore: 'card-1' }), { seen: ['card-1'], restore: null });
  assert.equal(workflowResizedByHand(null), null);
  findingsShown('hand', 'card-1');
  // Reopened, then minimized again by the user: submitting leaves it as they left it.
  workflowResized('hand');
  saveCardMinimized(workflowMinimizedKey('hand'), false);
  workflowResized('hand');
  saveCardMinimized(workflowMinimizedKey('hand'), true);
  findingsSubmitted('hand', 'card-1');
  assert.equal(minimized('hand'), true);
});

test('only the findings card that minimized it restores it, once, and the next round’s findings minimize it again', () => {
  assert.equal(restoresOnSubmit({ seen: ['card-1'], restore: 'card-1' }, 'card-2'), false);
  assert.equal(restoresOnSubmit(null, 'card-1'), false);
  findingsShown('rounds', 'card-1');
  findingsSubmitted('rounds', 'other-card');
  assert.equal(minimized('rounds'), true);
  findingsSubmitted('rounds', 'card-1');
  assert.equal(minimized('rounds'), false);
  saveCardMinimized(workflowMinimizedKey('rounds'), true);
  findingsSubmitted('rounds', 'card-1');
  assert.equal(minimized('rounds'), true);
  saveCardMinimized(workflowMinimizedKey('rounds'), false);
  findingsShown('rounds', 'card-2');
  assert.equal(minimized('rounds'), true);
});

test('the restore stays with the findings card that folded the workflow while the picker turns to another and back', () => {
  findingsShown('picker', 'card-a');
  assert.equal(minimized('picker'), true);
  // Findings B come to the front, then A again: neither takes A's restore away.
  findingsShown('picker', 'card-b');
  findingsShown('picker', 'card-a');
  findingsSubmitted('picker', 'card-b');
  assert.equal(minimized('picker'), true);
  findingsSubmitted('picker', 'card-a');
  assert.equal(minimized('picker'), false);
  // Met before, neither folds the workflow card the user now has open.
  findingsShown('picker', 'card-b');
  assert.equal(minimized('picker'), false);
});

test('the drop shadow belongs to the card shell alone: no card sets one of its own above the message box', () => {
  const css = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.match(css('../src/styles/interaction-cards.css'), /\.interaction-card:where\(:not\(\.interaction-card-minimized, \.interaction-card-inline, \.interaction-card \.interaction-card\)\) \{\s*box-shadow: 0 6px 24px/);
  assert.doesNotMatch(css('../src/components/pr-workflow.css'), /composer-wrap > \.pr-wf \{[^}]*box-shadow/);
  assert.doesNotMatch(css('../src/styles/review-requests.css'), /composer-dock \.finding-pager \{[^}]*box-shadow/);
});
