// A design review across rounds (design/design-review-rounds): each screen's history as the card draws it
// (src/designCard.ts), and the review's rules both hosts read (src/designRounds.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { designButtons, designShows, type DesignResult, type DesignShot } from '@kestrel/agent-contract/shared/design-review';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket ??= class { close() {} send() {} };
g.fetch = () => new Promise(() => {});

import { designCardView, PICTURE_GONE, REPLACED_PICTURE } from '../src/designCard.ts';
import { footerPlan, liveMarks, nextOpen, progressText, receiptText, screenCommentsTooLong, screenGroups, screenStatus, versionShown } from '../src/designRounds.ts';
import { postedOn, readMarks, readTyped, saveComment, settledDrafts } from '../src/designComments.ts';

const shot = (name: string, ref: string, caption?: string): DesignShot => ({ name, sessionId: 'd1', kind: 'raw', ref, ...(caption ? { caption } : {}) });
const result = (shots: DesignShot[]): DesignResult => ({ designerId: 'd1', title: 'Scheduled jobs', agent: 'codex', designer: 'Astra', model: 'Codex', starterId: 's1', shots, live: null, spend: null });
const card = (r: DesignResult, payload: Record<string, unknown>, over: Partial<Suggestion> = {}): Suggestion => ({
  id: 'c1', sessionId: 's1', kind: 'design', title: 'Look at the design', buttons: designButtons(designShows(r)), state: 'open', createdAt: 1, ...over, payload: { ...r, ...payload },
});

test('a screen’s history: each version with its own pictures, what was sent on it and the designer’s reply; the newest is the current picture', () => {
  const r = result([shot('jobs-light.png', '/w/v2/jobs-light.png'), shot('jobs-dark.png', '/w/v2/jobs-dark.png')]);
  const drawings = [{ key: 'jobs', name: 'jobs', state: 'revised', note: 'Next run?', versions: [
    { pass: 1, shots: [shot('jobs-light.png', '/w/v1/jobs-light.png'), shot('jobs-dark.png', '/w/v1/jobs-dark.png')], sent: 'Show me when each job will run next.' },
    { pass: 2, shots: [shot('jobs-light.png', '/w/v2/jobs-light.png'), shot('jobs-dark.png', '/w/v2/jobs-dark.png')], reply: 'Each row now includes the next run.' },
  ] }];
  const view = designCardView(card(r, { drawings, pass: 2 }))!;
  const [jobs] = view.drawings;
  assert.equal(view.pass, 2);
  assert.deepEqual(jobs!.versions.map((v) => [v.pass, v.sent ?? '', v.reply ?? '', v.variants.map((x) => view.pictures[x.picture]!.name)]), [
    [1, 'Show me when each job will run next.', '', ['/w/v1/jobs-light.png', '/w/v1/jobs-dark.png']],
    [2, '', 'Each row now includes the next run.', ['/w/v2/jobs-light.png', '/w/v2/jobs-dark.png']],
  ]);
});

test('an old version whose file a later one overwrote, or whose pictures are gone, stays readable and says why', () => {
  const r = result([shot('jobs-light.png', '/w/jobs-light.png')]);
  const drawings = [{ key: 'jobs', name: 'jobs', state: 'waiting', versions: [
    { pass: 1, shots: [shot('jobs-light.png', '/w/jobs-light.png')], sent: 'Bigger.' },
    { pass: 2, shots: [], sent: 'Smaller.' },
    { pass: 3, shots: [shot('jobs-light.png', '/w/jobs-light.png')] },
  ] }];
  const view = designCardView(card(r, { drawings, pass: 3 }))!;
  const versions = view.drawings[0]!.versions;
  assert.deepEqual(versions.map((v) => [v.unavailable ?? '', v.sent ?? '']), [[REPLACED_PICTURE, 'Bigger.'], [PICTURE_GONE, 'Smaller.'], ['', '']]);
});

test('a card sent back shows what this round sent on each screen’s newest version, and the whole-design note', () => {
  const r = result([shot('a-light.png', '/w/a.png'), shot('b-light.png', '/w/b.png')]);
  const view = designCardView(card(r, { drawings: [{ key: 'a', name: 'a', state: 'waiting' }, { key: 'b', name: 'b', state: 'approved', approved: 1 }], decisions: { a: { note: 'Bigger.' }, b: 'approved' }, whole: 'Calmer.' }, { state: 'answered', answer: 'return' }))!;
  assert.deepEqual(view.drawings.map((d) => [d.versions.at(-1)!.sent ?? '', d.versions.at(-1)!.whole ?? '', d.detail]), [['Bigger.', 'Calmer.', 'Light'], ['', '', 'Approved']]);
});

const D = (name: string, state: 'waiting' | 'approved' | 'revised') => ({ key: name.toLowerCase(), name, state });

test('each screen says where it stands; open screens come first and approved ones after', () => {
  const ds = [D('Jobs', 'revised'), D('Detail', 'approved'), D('Runs', 'waiting')];
  assert.deepEqual(ds.map((d) => screenStatus(d, ['runs'])), ['Revised', 'Approved', 'Revision requested']);
  assert.deepEqual(screenGroups(ds).open.map((d) => d.name), ['Jobs', 'Runs']);
  assert.equal(progressText(ds), '2 open · 1 approved');
  // A request on a screen approved since no longer counts.
  assert.deepEqual(liveMarks(ds, ['detail', 'runs']), ['runs']);
});

test('Next open screen goes to the next screen not asked to be revised, else any open one, else the one on show', () => {
  const ds = [D('A', 'waiting'), D('B', 'approved'), D('C', 'waiting'), D('D', 'waiting')];
  assert.equal(nextOpen(ds, 'a', ['c'])?.name, 'D');
  assert.equal(nextOpen(ds, 'd', [])?.name, 'A');
  assert.equal(nextOpen(ds, 'a', ['c', 'd'])?.name, 'C');
  assert.equal(nextOpen([D('A', 'waiting'), D('B', 'approved')], 'a', [])?.name, 'A');
  assert.equal(nextOpen([D('A', 'approved')], 'a', []), undefined);
});

test('commenting decides nothing: an open screen with comments offers Ask for revision, Approve with comments beside it', () => {
  const ds = [D('A', 'waiting'), D('B', 'approved'), D('C', 'waiting')];
  const plan = (current: number, over: Partial<Parameters<typeof footerPlan>[0]> = {}) => footerPlan({ drawings: ds, current: ds[current], earlier: false, commented: false, marked: [], ...over });
  assert.deepEqual(plan(0), { primary: 'approve-screen', approveWithComments: false, undo: null, next: { key: 'c', disabled: false }, revisions: 0 });
  assert.deepEqual(plan(0, { commented: true }), { primary: 'ask-revision', approveWithComments: true, undo: null, next: { key: 'c', disabled: false }, revisions: 0 });
  // An approved screen keeps its undo; while a screen is undecided, Next open screen is the primary.
  assert.deepEqual(plan(1), { primary: 'next-open', approveWithComments: false, undo: 'reopen', next: null, revisions: 0 });
  // Asked to be revised: its undo, and Next open screen while another is undecided; once none is, Send back.
  assert.deepEqual(plan(0, { marked: ['a'] }), { primary: 'next-open', approveWithComments: false, undo: 'undo-revision', next: null, revisions: 1 });
  assert.deepEqual(plan(2, { marked: ['a', 'c'] }), { primary: 'send-back', approveWithComments: false, undo: 'undo-revision', next: { key: 'a', disabled: false }, revisions: 2 });
  // An earlier version on show: back to the latest; Next open screen stays, and goes back to its newest when it is the only one open.
  const one = [D('A', 'waiting'), D('B', 'approved')];
  assert.deepEqual(footerPlan({ drawings: one, current: one[0], earlier: true, commented: false, marked: [] }), { primary: 'view-latest', approveWithComments: false, undo: null, next: { key: 'a', disabled: false }, revisions: 0 });
  // The only open screen, its newest on show: Next open screen stays visible but cannot go anywhere.
  assert.deepEqual(footerPlan({ drawings: one, current: one[0], earlier: false, commented: false, marked: [] }).next, { key: 'a', disabled: true });
  // Every screen approved: Looks right, and no Next open screen.
  const all = ds.map((d) => ({ ...d, state: 'approved' as const }));
  assert.deepEqual(footerPlan({ drawings: all, current: all[0], earlier: false, commented: true, marked: ['a'] }), { primary: 'looks-right', approveWithComments: false, undo: 'reopen', next: null, revisions: 0 });
});

test('a card of one screen: Looks right itself without comments; with them, the same two decisions, then Looks right or Send back', () => {
  const a = D('A', 'waiting');
  const plan = (over: Partial<Parameters<typeof footerPlan>[0]>) => footerPlan({ drawings: [a], current: a, earlier: false, commented: false, marked: [], ...over });
  assert.equal(plan({}).primary, 'looks-right');
  assert.equal(plan({}).next, null);
  assert.equal(plan({ commented: true }).primary, 'ask-revision');
  assert.equal(plan({ marked: ['a'] }).primary, 'send-back');
  const approved = { ...a, state: 'approved' as const };
  assert.equal(footerPlan({ drawings: [approved], current: approved, earlier: false, commented: true, marked: [] }).primary, 'looks-right');
});

test('a screen’s comments: the card’s first, then the draft’s; a draft comment the card now holds is let go', () => {
  const drafts = [{ screen: 'A', body: 'Bigger.' }, { screen: 'B', body: 'Calmer.' }, { screen: 'A', body: 'Denser.' }];
  assert.deepEqual(postedOn('A', ['Bigger.'], drafts), [{ body: 'Bigger.', on: 'card', index: 0 }, { body: 'Denser.', on: 'draft', index: 2 }]);
  assert.deepEqual(postedOn('A', undefined, drafts).map((c) => c.index), [0, 2]);
  // Approved with them, wherever that was done: the card shows them, so the draft keeps only the rest.
  assert.deepEqual(settledDrafts(drafts, [{ name: 'A', comments: ['Bigger.', 'Denser.'] }, { name: 'B' }]), [{ screen: 'B', body: 'Calmer.' }]);
  assert.deepEqual(readTyped('{"A":"half","B":"","C":3}'), { A: 'half' });
  assert.deepEqual(readTyped('not json'), {});
  assert.deepEqual(readMarks('["a","a",1,"b"]'), ['a', 'b']);
  assert.deepEqual(readMarks(''), []);
  assert.equal(screenCommentsTooLong('A', ['x'.repeat(4001)]), 'Your comments on “A” are 1 character over the 4,000 one screen can carry. Shorten or remove one.');
  assert.equal(screenCommentsTooLong('A', ['Fine.']), null);
  assert.equal(receiptText(3, 1), '3 screens · 1 comment');
  assert.equal(receiptText(1, 2), '1 screen · 2 comments');
});

test('the version on show falls back to the latest, and a draft keeps the version it was written on', () => {
  assert.equal(versionShown([1, 2, 3], 2), 2);
  assert.equal(versionShown([1, 2, 3], 9), 3);
  assert.equal(versionShown([1, 2, 3], null), 3);
  const saved = saveComment([], { index: -1, screen: 'A', body: ' Bigger. ', version: 2 });
  assert.deepEqual(saved, [{ screen: 'A', body: 'Bigger.', version: 2 }]);
  assert.deepEqual(saveComment(saved, { index: 0, screen: 'A', body: 'Bigger still.' }), [{ screen: 'A', body: 'Bigger still.', version: 2 }]);
});

test('the card view carries each drawing’s approval comments', () => {
  const r = result([shot('a-light.png', '/w/a.png'), shot('b-light.png', '/w/b.png')]);
  const view = designCardView(card(r, { drawings: [{ key: 'a', name: 'a', state: 'approved', approved: 1, comments: ['Bigger.'] }, { key: 'b', name: 'b', state: 'waiting' }] }))!;
  assert.deepEqual(view.drawings.map((d) => [d.key, d.comments ?? []]), [['a', ['Bigger.']], ['b', []]]);
});
