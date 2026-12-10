import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../model.ts';
import type { Suggestion } from './suggestions.ts';
import { mirroredCards, openCardsOf, sameOpenCards } from './open-cards.ts';

const suggestion = (id: string, sessionId: string, extra: Partial<Suggestion> = {}): Suggestion => ({
  id, sessionId, kind: 'tag', title: 'Tag it', payload: {}, buttons: [], state: 'open', createdAt: 1, ...extra,
});
const msg = (id: string, extra: Partial<ChatMessage>): ChatMessage => ({ id, author: 'agent', time: '', text: '', ...extra });

describe('openCardsOf', () => {
  it('lists open suggestions with the session a placed one acts on, the open next step and an unfinished task list', () => {
    expect(openCardsOf([
      msg('a', { suggestion: suggestion('s1', 'lead') }),
      msg('b', { suggestion: suggestion('s2', 'lead', { about: 'child' }) }),
      msg('c', { suggestion: suggestion('s3', 'lead', { state: 'answered' }) }),
      msg('d', { todos: [{ text: 'One', status: 'completed' }, { text: 'Two', status: 'pending' }] }),
      msg('e', { next: { recap: 'Done.', replies: ['Ship it'] } }),
    ])).toEqual({ suggestions: [{ id: 's1' }, { id: 's2', about: 'child' }], next: 'e', todos: 'd' });
  });

  it('says nothing when everything is settled: a spent next step, a finished task list, answered cards', () => {
    expect(openCardsOf([
      msg('a', { suggestion: suggestion('s1', 'x', { state: 'dismissed' }) }),
      msg('b', { todos: [{ text: 'One', status: 'completed' }] }),
      msg('c', { next: { recap: 'Done.', replies: ['Ship it'], done: true } }),
    ])).toBeUndefined();
  });

  it('keeps another reviewer’s decision available when one review closes', () => {
    const first = { reviewer: 'First', reviewerId: 'r1', rounds: 1, state: 'open' as const };
    const second = { ...first, reviewer: 'Second', reviewerId: 'r2' };
    const messages = [msg('first', { reviewEnd: first }), msg('second', { reviewEnd: second })];
    expect(openCardsOf(messages)?.reviews?.map((r) => r.reviewerId)).toEqual(['r1', 'r2']);
    expect(openCardsOf([...messages, msg('second', { reviewEnd: { ...second, state: 'closed' } })])?.reviews?.map((r) => r.reviewerId)).toEqual(['r1']);
  });

  it('compares by what it says', () => {
    expect(sameOpenCards({ suggestions: [{ id: 'a' }] }, { suggestions: [{ id: 'a' }] })).toBe(true);
    expect(sameOpenCards({ suggestions: [{ id: 'a' }] }, { suggestions: [{ id: 'a', about: 'b' }] })).toBe(false);
    expect(sameOpenCards(undefined, { next: 'x' })).toBe(false);
  });
});

describe('mirroredCards', () => {
  const sessions = [
    { id: 'lead', openCards: { suggestions: [{ id: 'own' }, { id: 'placed', about: 'child' }] } },
    { id: 'child', openCards: { suggestions: [{ id: 'tag' }], next: 'n1', todos: 't1' } },
    { id: 'other', openCards: { next: 'n2' } },
  ];

  it('shows an orchestrator the cards of the sessions under it, held where they are', () => {
    expect(mirroredCards('lead', sessions, new Set(['child']))).toEqual([
      { holder: 'child', owner: 'child', kind: 'suggestion', id: 'tag' },
      { holder: 'child', owner: 'child', kind: 'next', id: 'n1' },
      { holder: 'child', owner: 'child', kind: 'todos', id: 't1' },
    ]);
  });

  it('shows the owning session a card about it that was placed on the top of its tree, and nothing of an unrelated one', () => {
    expect(mirroredCards('child', sessions, new Set())).toEqual([{ holder: 'lead', owner: 'child', kind: 'suggestion', id: 'placed' }]);
  });
});
