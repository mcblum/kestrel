// Who owns the draft on a design while its cards are renewed and answered (src/designDraft.ts), and comments left on a
// screen a renewed card no longer has (src/designComments.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftAction, hasOwnDraft, openDesignKey, type DraftCard } from '../src/designDraft.ts';
import { strayComments, strayCommentsText } from '../src/designComments.ts';
import { designDraftId, nextDraftId, RENEWED_LINE } from '@kestrel/agent-contract/shared/design-review';

const open = (id: string): DraftCard => ({ id, state: 'open' });
const renewedCard = (id: string): DraftCard => ({ id, state: 'expired', line: RENEWED_LINE });
const sentBack = (id: string): DraftCard => ({ id, state: 'answered', answer: 'return' });
const none = () => false;

test('a renewed card takes over the draft its predecessor owned, and keeps it', () => {
  assert.deepEqual(draftAction(open('b'), 'a', [renewedCard('a'), open('b')], none), { clear: false, migrateFrom: null, owner: 'b' });
});

test('a card after one that was answered starts with no draft', () => {
  assert.deepEqual(draftAction(open('b'), 'a', [sentBack('a'), open('b')], none), { clear: true, migrateFrom: null, owner: 'b' });
});

test('the owner answered anywhere (a phone too) clears the draft; a renewed or put-away card clears nothing', () => {
  assert.deepEqual(draftAction(sentBack('a'), 'a', [sentBack('a')], none), { clear: true, migrateFrom: null, owner: null });
  assert.equal(draftAction(renewedCard('a'), 'b', [renewedCard('a'), open('b')], none), null);
  assert.equal(draftAction({ id: 'a', state: 'answered', answer: 'later' }, 'a', [], none), null);
  // An old card answered after the draft moved on never touches it.
  assert.equal(draftAction(sentBack('a'), 'b', [sentBack('a'), open('b')], none), null);
});

test('a draft written before drafts were the design’s is brought over, from this card or the one it renewed', () => {
  assert.deepEqual(draftAction(open('a'), null, [open('a')], (id) => id === 'a'), { clear: false, migrateFrom: 'a', owner: 'a' });
  assert.deepEqual(draftAction(open('b'), null, [renewedCard('a'), open('b')], (id) => id === 'a'), { clear: false, migrateFrom: 'a', owner: 'b' });
  assert.deepEqual(draftAction(open('b'), null, [sentBack('a'), open('b')], (id) => id === 'a'), { clear: false, migrateFrom: null, owner: 'b' });
});

test('the owning card again changes nothing', () => {
  assert.equal(draftAction(open('a'), 'a', [open('a')], none), null);
});

test('a comment on a screen the card no longer has is named, and holds the send-back', () => {
  const comments = [{ screen: 'Empty', body: 'x' }, { screen: 'Gone', body: 'y' }, { screen: null, body: 'z' }];
  assert.deepEqual(strayComments(comments, ['Empty']), [{ screen: 'Gone', body: 'y' }]);
  assert.match(strayCommentsText(comments, ['Empty'])!, /“Gone”, which is no longer on this card/);
  assert.equal(strayCommentsText(comments, ['Empty', 'Gone']), null);
});

test('an approval still being delivered settles nothing: the draft stays, for the card opened again if it fails', () => {
  const working: DraftCard = { id: 'a', state: 'answered', answer: 'approve', working: true };
  assert.equal(draftAction(working, 'a', [working], none), null);
  assert.equal(draftAction(open('a'), 'a', [open('a')], none), null);
  assert.deepEqual(draftAction({ id: 'a', state: 'answered', answer: 'approve' }, 'a', [], none), { clear: true, migrateFrom: null, owner: null });
});

test('a card that kept only a screen picked, with no comment, still has a draft to bring over', () => {
  const stored = new Map([['design-review.a.screen', '3']]);
  const read = (key: string, initial: string) => stored.get(key) ?? initial;
  assert.equal(hasOwnDraft('a', read), true);
  assert.equal(hasOwnDraft('b', read), false);
  assert.deepEqual(draftAction(open('a'), null, [open('a')], (id) => hasOwnDraft(id, read)), { clear: false, migrateFrom: 'a', owner: 'a' });
});

test('a renewal keeps the draft key wherever it is raised, through more renewals than any list would hold', () => {
  // The first card, in the conversation the work started in, and a draft left on it there.
  const first = { sessionId: 'old-home', payload: { designerId: 'designer', draft: 'old-home.designer.ab12cd34' } };
  const kept = new Map<string, string>([[`${openDesignKey(designDraftId(first))}.comments`, '[{"screen":"A","body":"Less padding."}]'], [`${openDesignKey(designDraftId(first))}.commentEditor`, 'Half a note']]);
  // The tree is folded and twenty passes are raised in the new home before anyone opens it: each inherits the draft.
  let open = { ...first, createdAt: 1 };
  for (let n = 2; n <= 21; n++) open = { sessionId: 'new-home', createdAt: n, payload: { designerId: 'designer', draft: nextDraftId([open], 'new-home', 'designer', `fresh${n}`) } };
  const key = openDesignKey(designDraftId(open));
  assert.equal(kept.get(`${key}.comments`), '[{"screen":"A","body":"Less padding."}]');
  assert.equal(kept.get(`${key}.commentEditor`), 'Half a note');
  // A card raised with nothing open to replace (after an answer) starts a draft of its own.
  assert.notEqual(nextDraftId([], 'new-home', 'designer', 'fresh99'), designDraftId(open));
});

test('a card from before draft ids keeps the key its draft was saved under, and its renewal inherits it', () => {
  const legacy = { sessionId: 'home', createdAt: 1, payload: { designerId: 'designer' } };
  assert.equal(openDesignKey(designDraftId(legacy)), 'design-review.open.home.designer');
  assert.equal(nextDraftId([legacy], 'other-home', 'designer', 'x'), 'home.designer');
  // A malformed id is not trusted as a key.
  assert.equal(designDraftId({ sessionId: 'home', payload: { designerId: 'designer', draft: '../../x' } }), 'home.designer');
});

test('a pass after the card was put away keeps the comments and the one being written', () => {
  const putAway = { sessionId: 'home', createdAt: 1, state: 'dismissed', payload: { designerId: 'designer', draft: 'home.designer.ab12cd34' } };
  const key = openDesignKey(designDraftId(putAway));
  const kept = new Map<string, string>([[`${key}.owner`, 'card-a'], [`${key}.comments`, '[{"screen":"A","body":"Less padding."}]'], [`${key}.commentEditor`, 'Half a note']]);
  // The next pass's card inherits the draft, and taking it over from the card put away clears nothing.
  const next = { sessionId: 'home', payload: { designerId: 'designer', draft: nextDraftId([putAway], 'home', 'designer', 'fresh') } };
  assert.equal(openDesignKey(designDraftId(next)), key);
  assert.deepEqual(draftAction(open('card-b'), 'card-a', [{ id: 'card-a', state: 'dismissed' }, open('card-b')], none), { clear: false, migrateFrom: null, owner: 'card-b' });
  assert.equal(kept.get(`${key}.comments`), '[{"screen":"A","body":"Less padding."}]');
  assert.equal(kept.get(`${key}.commentEditor`), 'Half a note');
});
