import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../core/model.ts';
import type { Suggestion } from '../core/suggestions.ts';
import { DESIGN_KIND, type DesignResult } from '../reviews/design-review.ts';
import { mergedPayload, type DesignSlice } from '../reviews/design-review-parts.ts';
import { lacksCardKinds, mirroredCards, namesOthers, SETTLED_MAX, openCardsOf, recoverFindingRelays, sameOpenCards } from './open-cards.ts';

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
    ])).toEqual({ suggestions: [{ id: 's1', kind: 'tag' }, { id: 's2', about: 'child', kind: 'tag' }], next: 'e', todos: 'd' });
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
    expect(sameOpenCards({ suggestions: [{ id: 'a' }] }, { suggestions: [{ id: 'a', kind: 'design' }] })).toBe(false);
  });

  it('knows a projection sent before cards said their kind, and only while such a card is still open', () => {
    const now = { suggestions: [{ id: 'a', kind: 'design' }] };
    expect(lacksCardKinds(now, { suggestions: [{ id: 'a' }] })).toBe(true);
    expect(lacksCardKinds(now, now)).toBe(false);
    expect(lacksCardKinds(now, { suggestions: [{ id: 'gone' }] })).toBe(false);
    expect(lacksCardKinds(now, null)).toBe(false);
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

describe('the other sessions a card is, or was, about', () => {
  const shot = { name: 'a.png', sessionId: 'd1', kind: 'raw' as const, ref: '/a.png' };
  const slice = (designerId: string, over: Partial<DesignResult> = {}): DesignSlice => ({
    part: { designerId, starterId: 'lead', title: designerId, agent: 'claude', designer: 'Design', model: '', live: null, spend: null, pass: 1, ...over }, drawings: [], shots: [shot], decisions: {},
  });
  const review = (parts: DesignSlice[], extra: Partial<Suggestion> = {}) => msg('m', { suggestion: suggestion('s', 'lead', { kind: DESIGN_KIND, about: parts[0]!.part.designerId, payload: mergedPayload(parts)!, createdAt: 50, ...extra }) });
  const answered = { state: 'answered' as const, answer: 'approve' };

  it('names every designer of an open review, and nothing but the ids', () => {
    expect(openCardsOf([review([slice('d1'), slice('d2'), slice('d3')])])).toEqual({ suggestions: [{ id: 's', kind: 'design', about: 'd1', also: ['d2', 'd3'] }] });
    expect(openCardsOf([review([slice('d1')])])!.suggestions![0]).not.toHaveProperty('also');
  });

  it('keeps, once answered or put away, up to when the card showed each of them', () => {
    const parts = [slice('d1', { endedAt: 30 }), slice('d2')];
    expect(openCardsOf([review(parts, answered)])).toEqual({ settled: [{ about: 'd2', through: 50 }, { about: 'd1', through: 30 }] });
    expect(openCardsOf([review(parts, { state: 'dismissed', answer: 'later' })])!.settled).toHaveLength(2);
  });

  it('keeps nothing of a card the user did not decide, or that could not show the work', () => {
    const settled = (parts: DesignSlice[], extra: Partial<Suggestion>) => openCardsOf([review(parts, extra)])?.settled;
    expect(settled([slice('d1')], answered)).toHaveLength(1);
    expect(settled([slice('d1')], { state: 'expired' })).toBeUndefined();
    expect(settled([slice('d1')], { state: 'answered' })).toBeUndefined();
    expect(settled([slice('d1')], { ...answered, auto: true })).toBeUndefined();
    expect(settled([{ ...slice('d1'), shots: [] }], answered)).toBeUndefined();
    expect(settled([slice('d1', { machine: 'Mac mini' })], answered)).toBeUndefined();
    expect(settled([slice('d1', { machine: 'Mac mini', endedAt: 30 })], answered)).toEqual([{ about: 'd1', through: 30 }]);
  });

  it('keeps a verifier’s latest round, by when it reported', () => {
    const claim = { claim: 'It opens', result: 'works', note: '', shots: [] };
    const payload = { verifierId: 'v', authorId: 'lead', starterId: 'lead', title: 'Try it', rounds: [{ round: 1, claims: [claim], summary: '', tokens: 0, at: 20 }, { round: 2, claims: [claim], summary: '', tokens: 0, at: 40 }] };
    expect(openCardsOf([msg('m', { suggestion: suggestion('s', 'lead', { kind: 'verify', about: 'v', payload, ...answered }) })])).toEqual({ settled: [{ about: 'v', through: 40 }] });
  });

  it('keeps a reviewer once its findings are decided, not while they wait, were cut short or were none', () => {
    const finding = { id: 'f1', brief: 'One.', priority: 'low' as const, blocking: false, refs: [] };
    const round = { reviewer: 'R', reviewerId: 'r', round: 1, rounds: 1, verdict: 'findings' as const, summary: '', final: true as const, endedAt: 60, findings: [finding] };
    const end = (state: 'open' | 'closed') => msg('end', { reviewEnd: { reviewer: 'R', reviewerId: 'r', rounds: 1, state, card: 'round' } });
    const { final: _final, ...cut } = round;
    expect(openCardsOf([msg('round', { roundFindings: round }), end('closed')])).toEqual({ settled: [{ about: 'r', through: 60 }] });
    expect(openCardsOf([msg('round', { roundFindings: { ...round, closed: true } })])).toEqual({ settled: [{ about: 'r', through: 60 }] });
    expect(openCardsOf([msg('round', { roundFindings: round }), end('open')])!.settled).toBeUndefined();
    expect(openCardsOf([msg('round', { roundFindings: cut }), end('closed')])).toBeUndefined();
    expect(openCardsOf([msg('round', { roundFindings: { ...round, findings: [] } })])).toBeUndefined();
  });

  it('keeps one entry a session, its latest, and only the newest of many', () => {
    const many = Array.from({ length: SETTLED_MAX + 5 }, (_, i) => review([slice(`d${i}`, { endedAt: i + 1 })], answered));
    const settled = openCardsOf([...many, review([slice('d9', { endedAt: 900 })], answered)])!.settled!;
    expect(settled).toHaveLength(SETTLED_MAX);
    expect(settled[0]).toEqual({ about: 'd9', through: 900 });
    expect(settled.filter((s) => s.about === 'd9')).toHaveLength(1);
  });

  it('is a change of the row, and says which rows an earlier version left short', () => {
    expect(sameOpenCards({ settled: [{ about: 'a', through: 1 }] }, { settled: [{ about: 'a', through: 2 }] })).toBe(false);
    expect(sameOpenCards({ suggestions: [{ id: 'a', also: ['b'] }] }, { suggestions: [{ id: 'a', also: ['c'] }] })).toBe(false);
    expect([namesOthers({ settled: [{ about: 'a', through: 1 }] }), namesOthers({ suggestions: [{ id: 'a', also: ['b'] }] }), namesOthers({ suggestions: [{ id: 'a', about: 'b' }] }), namesOthers(undefined)]).toEqual([true, true, false, false]);
  });
});
