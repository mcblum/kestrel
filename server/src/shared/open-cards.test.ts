import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { mirroredCards, openCardsOf, recoverFindingRelays, sameOpenCards } from '@kestrel/agent-contract/shared/open-cards';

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

  it('does not mirror a stale next step after the user has written', () => {
    expect(openCardsOf([msg('n', { next: { recap: 'Ready', replies: ['Go'] } }), msg('u', { author: 'you', text: 'Go' })])).toBeUndefined();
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

  it('leaves out final findings the user closed (Cancel review on optional findings), however many stay open', () => {
    const round = { reviewer: 'R', reviewerId: 'r1', round: 1, rounds: 1, verdict: 'clean' as const, summary: '', final: true as const,
      findings: [{ id: 'f1', brief: 'One.', priority: 'low' as const, blocking: false, refs: [] }] };
    expect(openCardsOf([msg('card', { roundFindings: round })])?.reviews).toEqual([{ reviewerId: 'r1', cardId: 'card' }]);
    expect(openCardsOf([msg('card', { roundFindings: { ...round, closed: true } })])).toBeUndefined();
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

it('uses round order when a late snapshot appends an old result after its closure or a newer clean round', () => {
  const round = { reviewerId: 'r', reviewer: 'Reviewer', round: 1, rounds: 2, verdict: 'clean' as const, final: true as const,
    summary: '', findings: [{ id: 'f1', brief: 'Example', priority: 'low' as const, blocking: false, refs: [] }] };
  const old = msg('first', { roundFindings: round });
  const closed = msg('end', { reviewEnd: { reviewerId: 'r', reviewer: 'Reviewer', rounds: 1, state: 'closed', card: 'first' } });
  const clean = msg('second', { roundFindings: { ...round, round: 2, findings: [] } });
  expect(openCardsOf([closed, old])).toBeUndefined();
  expect(openCardsOf([clean, old])).toBeUndefined();
  expect(openCardsOf([old, clean])).toBeUndefined();
});

it('recovers only previously submitted fixes with the same evidence in a legacy verification', () => {
  const finding = { id: 'f1', brief: 'Example', priority: 'low' as const, blocking: false, refs: [], since: 1 };
  const note = { id: 'f1', brief: finding.brief, priority: finding.priority, status: 'open' as const, note: 'The empty path fails.' };
  const round = { reviewerId: 'r', reviewer: 'Reviewer', round: 2, rounds: 4, verdict: 'findings' as const, final: true as const,
    summary: '', earlier: [note], findings: [finding] };
  const original = msg('original', { roundFindings: { ...round, findings: [{ ...finding, fixAsked: true }] } });
  const repeat = msg('repeat', { roundFindings: { ...round, round: 3 } });
  const fresh = msg('fresh', { roundFindings: { ...round, round: 4, earlier: [{ ...note, note: 'The new fallback fails.' }] } });
  const other = msg('other', { roundFindings: { ...round, reviewerId: 'other' } });
  const recovered = recoverFindingRelays([original, repeat, fresh, other]);
  expect(recovered[1]?.roundFindings?.repeated).toEqual(['f1']);
  expect(recovered[1]?.roundFindings?.findings[0]?.fixAsked).toBeUndefined();
  expect(recovered[2]).toBe(fresh);
  expect(recovered[3]).toBe(other);
  expect(recoverFindingRelays(recovered)).toBe(recovered);
});
