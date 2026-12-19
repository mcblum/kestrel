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
import { nextOpen, primaryAction, progressText, screenGroups, screenStatus, undecided, unsentScopes, versionShown } from '../src/designRounds.ts';
import { saveComment } from '../src/designComments.ts';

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

const D = (name: string, state: 'waiting' | 'approved' | 'revised') => ({ name, state });

test('each screen says where it stands; open screens come first and approved ones after', () => {
  const ds = [D('Jobs', 'revised'), D('Detail', 'approved'), D('Runs', 'waiting')];
  const comments = [{ screen: 'Runs', body: 'Denser.' }];
  assert.deepEqual(ds.map((d) => screenStatus(d, comments)), ['Revised', 'Approved', 'Draft']);
  assert.deepEqual(screenGroups(ds).open.map((d) => d.name), ['Jobs', 'Runs']);
  assert.equal(progressText(ds), '2 open · 1 approved');
  // A whole-design note is no screen's own note.
  assert.deepEqual(undecided(ds, [{ screen: null, body: 'Calmer.' }]).map((d) => d.name), ['Jobs', 'Runs']);
});

test('approving moves to the next undecided screen; the primary decision follows the drawing', () => {
  const ds = [D('A', 'waiting'), D('B', 'approved'), D('C', 'waiting'), D('D', 'waiting')];
  assert.equal(nextOpen(ds, 'A', [{ screen: 'C', body: 'x' }])?.name, 'D');
  assert.equal(nextOpen(ds, 'D', [])?.name, 'A');
  const none: never[] = [];
  assert.equal(primaryAction({ drawings: ds, current: ds[0], earlier: true, comments: none }), 'view-latest');
  assert.equal(primaryAction({ drawings: ds, current: ds[0], earlier: false, comments: none }), 'approve-screen');
  assert.equal(primaryAction({ drawings: ds, current: ds[1], earlier: false, comments: none }), 'next-open');
  // Every open screen approved or with its own note: send back; all approved: Looks right.
  const noted = [{ screen: 'A', body: 'x' }, { screen: 'C', body: 'y' }, { screen: 'D', body: 'z' }];
  assert.equal(primaryAction({ drawings: ds, current: ds[0], earlier: false, comments: noted }), 'send-back');
  const all = ds.map((d) => ({ ...d, state: 'approved' as const }));
  assert.equal(primaryAction({ drawings: all, current: all[0], earlier: false, comments: none }), 'looks-right');
  // One screen: its decision is Looks right itself.
  assert.equal(primaryAction({ drawings: [D('A', 'waiting')], current: D('A', 'waiting'), earlier: false, comments: none }), 'looks-right');
  // One screen with a comment on the whole design: that is its note, so the decision is to send it back, never Looks right.
  const whole = [{ screen: null, body: 'Calmer.' }];
  assert.equal(primaryAction({ drawings: [D('A', 'waiting')], current: D('A', 'waiting'), earlier: false, comments: whole }), 'send-back');
  assert.equal(screenStatus(D('A', 'waiting'), whole, true), 'Draft');
  assert.deepEqual(undecided([D('A', 'waiting')], whole), []);
});

test('unsent scopes are listed once each, the version on show falls back to the latest, and a draft keeps the version it was written on', () => {
  assert.deepEqual(unsentScopes([{ screen: 'A', body: '1' }, { screen: null, body: '2' }, { screen: 'A', body: '3' }]), ['A', 'Whole design']);
  assert.equal(versionShown([1, 2, 3], 2), 2);
  assert.equal(versionShown([1, 2, 3], 9), 3);
  assert.equal(versionShown([1, 2, 3], null), 3);
  const saved = saveComment([], { index: -1, screen: 'A', body: ' Bigger. ', version: 2 });
  assert.deepEqual(saved, [{ screen: 'A', body: 'Bigger.', version: 2 }]);
  assert.deepEqual(saveComment(saved, { index: 0, screen: 'A', body: 'Bigger still.' }), [{ screen: 'A', body: 'Bigger still.', version: 2 }]);
});
