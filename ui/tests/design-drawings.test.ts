// A design card's drawings (designCard.ts): each screen a drawing with where it stands, what was decided on it once
// answered, and what a send-back sends: a decision per drawing when every comment is about one screen, else the note.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { designButtons, designShows, type DesignResult } from '@kestrel/agent-contract/shared/design-review';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket ??= class { close() {} send() {} };
g.fetch = () => new Promise(() => {});

import { decisionsText, designCardView } from '../src/designCard.ts';

const shot = (name: string, caption: string) => ({ name, caption, sessionId: 'd1', kind: 'raw' as const, ref: `/w/${name}` });
const result = (over: Partial<DesignResult> = {}): DesignResult => ({
  designerId: 'd1', title: 'Station designs', agent: 'codex', designer: 'Astra', model: 'Codex · gpt-6.2-astra', starterId: 's1',
  shots: [shot('north-light.png', 'North Beach · light'), shot('north-dark.png', 'North Beach · dark'), shot('marina-light.png', 'Marina Pier · light'), shot('index-light.png', 'Station index · light')],
  live: null, spend: { pass: 6100, total: 6100 }, ...over,
});
const DRAWINGS = [{ key: 'north beach', name: 'North Beach', state: 'approved' }, { key: 'marina pier', name: 'Marina Pier', state: 'revised', note: 'Keep the time labels.', revisions: 1 }, { key: 'station index', name: 'Station index', state: 'waiting' }];
const card = (r: DesignResult, over: Partial<Suggestion> = {}, payload: Record<string, unknown> = {}): Suggestion => ({
  id: 'c1', sessionId: 's1', kind: 'design', title: 'Look at the design', buttons: designButtons(designShows(r)), state: 'open', createdAt: 1, ...over, payload: { ...r, ...payload },
});

test('each screen is a drawing, with where it stands and its pictures, light first', () => {
  const view = designCardView(card(result(), {}, { drawings: DRAWINGS }))!;
  assert.deepEqual(view.drawings.map((d) => [d.name, d.state, d.detail, d.pictures]), [
    ['North Beach', 'approved', 'Approved on an earlier pass', [0, 1]],
    ['Marina Pier', 'revised', 'Revised after your note', [2]],
    ['Station index', 'waiting', 'Light', [3]],
  ]);
  assert.equal(view.drawings[1]!.note, 'Keep the time labels.');
  assert.equal(view.legacy, false);
});

test('answered, each drawing carries what was decided; approved all at once, every one approved', () => {
  const returned = designCardView(card(result(), { state: 'answered', answer: 'return', answeredAt: 5 }, { drawings: DRAWINGS, decisions: { 'north beach': 'approved', 'marina pier': { note: 'Bigger.' }, 'station index': 'approved' } }))!;
  assert.deepEqual(returned.drawings.map((d) => d.decision), ['approved', { note: 'Bigger.' }, 'approved']);
  assert.equal(returned.answeredAt, 5);
  const approved = designCardView(card(result(), { state: 'answered', answer: 'approve' }, { drawings: DRAWINGS }))!;
  assert.deepEqual(approved.drawings.map((d) => d.decision), ['approved', 'approved', 'approved']);
});

test('a card from before drawings were items is marked so its send-back goes as one note', () => {
  assert.equal(designCardView(card(result()))!.legacy, true);
});

// ---- what a send-back sends (DesignReview.tsx, `decisionsText`) ------------------------------------------------------

test('comments each about one screen go as a decision per drawing: those screens to revise, their comments joined', () => {
  const view = designCardView(card(result(), {}, { drawings: DRAWINGS }))!;
  const text = decisionsText(view, [{ screen: 'Marina Pier', body: ' Bigger labels. ' }, { screen: 'Marina Pier', body: 'Keep the legend.' }, { screen: 'Station index', body: 'Sort by name.' }]);
  // The screen approved on the card is named with it, so the server reads every screen as decided.
  assert.deepEqual(JSON.parse(text!), { revise: { 'marina pier': 'Bigger labels.\n\nKeep the legend.', 'station index': 'Sort by name.' }, approve: ['north beach'] });
});

test('a comment on the whole design goes once beside the screens’ notes; one on a screen that is no drawing, or a card from before drawings, goes as the one note', () => {
  const view = designCardView(card(result(), {}, { drawings: DRAWINGS }))!;
  assert.deepEqual(JSON.parse(decisionsText(view, [{ screen: null, body: 'Same names throughout.' }, { screen: 'Marina Pier', body: 'Bigger.' }])!), { revise: { 'marina pier': 'Bigger.' }, whole: 'Same names throughout.', approve: ['north beach'] });
  assert.equal(decisionsText(view, [{ screen: 'Harbour', body: 'Bigger.' }]), null);
  assert.equal(decisionsText(view, []), null);
  assert.equal(decisionsText(designCardView(card(result()))!, [{ screen: 'Marina Pier', body: 'Bigger.' }]), null);
});

test('the card in the conversation sends decisions per drawing where the comments allow, else the note', () => {
  const wiring = readFileSync(new URL('../src/components/DesignReview.tsx', import.meta.url), 'utf8');
  const floor = readFileSync(new URL('../src/factories/RunFloor.tsx', import.meta.url), 'utf8');
  assert.match(wiring, /DESIGN_ANSWER\.sendBack, undefined, undefined, decisionsText\(view, a\.comments\) \?\? a\.note\)/);
  assert.match(floor, /<DesignReview sessionId=\{home\} suggestion=\{card\}/);
});
