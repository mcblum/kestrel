// A rounds review's findings from round to round, and the card that stays when it ends (round-findings.ts).
import { describe, expect, it } from 'vitest';
import type { Finding } from './findings.ts';
import { newFindings, carryForward, checkEarlier, highestNumber, owedFindings, passedOverText, earlierText, earlierUnknown, fixAllMessage, openFindings, fixLeftText, reviewEndDecided, reviewEndLine, reviewEndMark, reviewEndsOf, undecidedFindings, roundFindingsText, sanitizeReviewEnd, shownReviewEnd, unstructuredFinding, type ReviewEnd, type RoundFindings } from './round-findings.ts';

const finding = (over: Partial<Finding> = {}): Finding => ({ id: 'f1', brief: 'It drops the draft.', priority: 'medium', blocking: false, refs: [], ...over });
const round1: RoundFindings = {
  reviewer: 'Critic',
  reviewerId: 'r',
  round: 1,
  rounds: 2,
  verdict: 'findings',
  summary: '',
  findings: [finding({ id: 'f1', priority: 'high', blocking: true, fixAsked: true }), finding({ id: 'f2', brief: 'No test.', priority: 'low' }), finding({ id: 'f3', brief: 'Gone.', dismissed: true })],
};

it('recognizes repeats from any round while keeping distinct explanations and locations', () => {
  const refs = [{ path: 'a.ts', line: 1 }, { path: 'b.ts', line: 2 }];
  const second = { ...round1, round: 2, findings: [finding({ refs })] };
  const elsewhere = finding({ refs: [refs[0]!] });
  const distinct = finding({ detail: 'Only when restoring a saved draft.' });
  expect(newFindings([round1, second], [
    finding({ brief: 'Gone.', blocking: true }), finding({ refs: [...refs].reverse() }),
    elsewhere, distinct, distinct,
  ])).toEqual([elsewhere, distinct]);
});

it.each(['fixed', 'withdrawn'] as const)('allows a regression after a finding was %s and suppresses a second copy', status => {
  const resolved = { ...round1, round: 2, findings: [], earlier: [
    { id: 'f1', brief: 'It drops the draft.', priority: 'high' as const, status },
  ] };
  const history = [round1, resolved];
  const regression = finding({ id: 'f4' });
  expect(newFindings(history, [regression, finding({ brief: 'No test.' })])).toEqual([regression]);
  expect(newFindings([...history, { ...round1, round: 3, findings: [regression] }], [regression])).toEqual([]);
});

describe('what became of the round before’s findings', () => {
  it('takes the reviewer’s word on each kept finding, the open ones first', () => {
    const checked = checkEarlier([{ id: 'f2', status: 'fixed', author_says_fixed: true, commit: 'abc1234def' }, { id: 'f1', status: 'open', author_says_fixed: true, commit: 'abc1234', note: 'Still divides by zero.' }], round1.findings);
    expect(checked).toEqual({
      earlier: [
        { id: 'f1', brief: 'It drops the draft.', priority: 'high', status: 'open', claimed: true, commit: 'abc1234', note: 'Still divides by zero.' },
        { id: 'f2', brief: 'No test.', priority: 'low', status: 'fixed', claimed: true, commit: 'abc1234def' },
      ],
    });
  });

  it('refuses, with what to do, a finding left out, one named twice, one that is not there, or a bad commit', () => {
    expect(checkEarlier([{ id: 'f1', status: 'fixed' }], round1.findings)).toEqual({ problem: expect.stringContaining('Say in earlier what became of f2 ("No test.")') });
    expect(checkEarlier([{ id: 'f1', status: 'fixed' }, { id: 'f1', status: 'open' }], round1.findings)).toEqual({ problem: 'earlier names f1 twice.' });
    expect(checkEarlier([{ id: 'f3', status: 'fixed' }], round1.findings)).toEqual({ problem: expect.stringContaining('not a finding of the round before. Its findings are f1, f2') });
    expect(checkEarlier([{ id: 'f1', status: 'fixed', commit: 'HEAD' }, { id: 'f2', status: 'fixed' }], round1.findings)).toEqual({ problem: expect.stringContaining("commit must be a commit's hash") });
    expect(checkEarlier([{ id: 'f1', status: 'gone' }], round1.findings)).toEqual({ problem: 'f1: status must be one of fixed, open, withdrawn.' });
  });

  it.each([undefined, '  ', round1.findings[0]!.brief])('asks for current evidence when an open note is %s', (note) => {
    expect(checkEarlier([{ id: 'f1', status: 'open', note }], round1.findings)).toEqual({ problem: expect.stringContaining('f1: explain in note') });
  });

  it('asks for nothing in the first round, and refuses earlier there', () => {
    expect(checkEarlier(undefined, [])).toEqual({ earlier: [] });
    expect(checkEarlier([{ id: 'f1', status: 'open' }], [])).toEqual({ problem: expect.stringContaining('no finding of an earlier round') });
  });

  it('says each one’s fate in words', () => {
    expect(earlierText({ id: 'f2', brief: '', priority: 'low', status: 'fixed', commit: 'abc1234def' })).toBe('Finding 2: fixed in abc1234.');
    expect(earlierText({ id: 'f1', brief: '', priority: 'high', status: 'open', claimed: true, commit: 'abc1234', note: 'Still divides.' })).toBe('Finding 1: still open, though the author says it fixed it in abc1234. Still divides.');
    expect(earlierText({ id: 'f4', brief: '', priority: 'low', status: 'withdrawn' })).toBe('Finding 4: withdrawn by the reviewer.');
  });
});

describe('a finding carried forward', () => {
  it('is the same finding with the same number, marked with its first round; new ones are numbered on from the last', () => {
    const earlier = [{ id: 'f1', brief: '', priority: 'high' as const, status: 'open' as const }, { id: 'f2', brief: '', priority: 'low' as const, status: 'fixed' as const }];
    const findings = carryForward(round1, earlier, [finding({ id: 'f1', brief: 'New, low.', priority: 'low' }), finding({ id: 'f2', brief: 'New, high.', priority: 'high' })]);
    expect(findings.map((f) => [f.id, f.brief, f.since])).toEqual([
      ['f1', 'It drops the draft.', 1],
      ['f4', 'New, high.', undefined],
      ['f5', 'New, low.', undefined],
    ]);
    // A fix asked for in the round before was answered by that round: not carried.
    expect(findings[0]!.fixAsked).toBeUndefined();
    const text = roundFindingsText({ summary: '', findings, earlier });
    expect(text).toContain('Since the round before:\nFinding 1: still open.\nFinding 2: fixed.');
    expect(text).toContain('Finding 1 · High priority · Blocks. It drops the draft.');
  });

  it('keeps the round it was first raised in when it is carried again', () => {
    const round2 = { ...round1, round: 2, findings: [finding({ id: 'f1', since: 1 })] };
    expect(carryForward(round2, [{ id: 'f1', brief: '', priority: 'medium', status: 'open' }], [])[0]!.since).toBe(1);
  });
});

describe('a reviewer that answers in text only', () => {
  it('becomes one finding with its words, marked as unstructured with why, numbered after the round before', () => {
    const f = unstructuredFinding('1. app.ts:3 divides by zero.\n\nVERDICT: FIX FIRST', 'Critic', round1);
    expect(f).toMatchObject({ id: 'f4', priority: 'high', blocking: true, refs: [], detail: '1. app.ts:3 divides by zero.\n\nVERDICT: FIX FIRST' });
    expect(f.brief).toBe('Critic says something must change, but gave its findings only as text. Its words are under the explanation.');
    expect(f.unstructured).toContain('was asked twice to hand its findings over as findings');
    expect(earlierUnknown(round1.findings).map((e) => [e.id, e.status])).toEqual([['f1', 'unknown'], ['f2', 'unknown']]);
  });
});

describe('the card that stays when the review ends with findings', () => {
  const end: ReviewEnd = { reviewer: 'Critic', reviewerId: 'r', rounds: 2, card: 'round-1', state: 'open' };
  const messages = [{ id: 'round-1', roundFindings: round1 }, { id: 'end', reviewEnd: end }];

  it('reads its findings from the last round’s card, kept ones only, highest priority first', () => {
    const { findings, numberOf } = openFindings(messages, end);
    expect(findings.map((f) => f.id)).toEqual(['f1', 'f2']);
    expect(numberOf.get('f2')).toBe(2);
  });

  it('sits above the message box while open, and not once the user carried on', () => {
    expect(shownReviewEnd(messages)).toEqual({ id: 'end', end });
    expect(shownReviewEnd([...messages.slice(0, 1), { id: 'end', reviewEnd: { ...end, state: 'closed' } }])).toBeNull();
    expect(shownReviewEnd(undefined)).toBeNull();
  });

  it('is hidden by this window\'s mark only for the ending it was put away at, never a later review\'s card with the same id (issue 138)', () => {
    const mark = reviewEndMark('end', end);
    expect(shownReviewEnd(messages, new Set([mark]))).toBeNull();
    expect(shownReviewEnd(messages, new Set(['other']))).toEqual({ id: 'end', end });
    // A later review by the same reviewer: the same id, another round card and message, open again.
    const later: ReviewEnd = { ...end, card: 'round-1b', at: 'r9' };
    expect(shownReviewEnd([...messages.slice(0, 1), { id: 'end', reviewEnd: later }], new Set([mark]))).toEqual({ id: 'end', end: later });
    expect(reviewEndMark('end', { ...end, at: 'r1' })).not.toBe(reviewEndMark('end', { ...end, at: 'r2' }));
  });

  it('says in a toast what a fix asked for from it left on the round card, and nothing when none is left', () => {
    expect(fixLeftText(0)).toBeNull();
    expect(fixLeftText(1)).toBe('Fix asked for. The finding not chosen stays on the round card.');
    expect(fixLeftText(2)).toBe('Fix asked for. The 2 findings not chosen stay on the round card.');
  });

  it('says how it ended in a line, and asks for several fixes in one message', () => {
    expect(reviewEndLine(end, 2)).toBe('Critic reviewed this work (2 rounds): 2 findings are still open.');
    // One that was cut short never reads as a review that found nothing.
    expect(reviewEndLine({ ...end, rounds: 1, problem: 'Kestrel restarted.', early: 'interrupted' }, 0)).toBe('The review by Critic was interrupted in round 1: Kestrel restarted. Nothing was concluded.');
    expect(reviewEndLine({ ...end, problem: 'The user stopped it.', early: 'stopped' }, 1)).toBe('The review by Critic was stopped in round 2: The user stopped it. 1 finding from the last round it finished is still open.');
    expect(sanitizeReviewEnd({ ...end, problem: 'x', early: 'failed' })).toMatchObject({ early: 'failed' });
    expect(sanitizeReviewEnd({ ...end, early: 'other' })).not.toHaveProperty('early');
    expect(reviewEndLine({ ...end, rounds: 1, problem: 'It could not look again.' }, 1)).toBe('Critic reviewed this work (1 round): 1 finding is still open. It could not look again.');
    const text = fixAllMessage([{ finding: round1.findings[0]!, number: 1 }, { finding: round1.findings[1]!, number: 2 }], 'Critic');
    expect(text).toMatch(/^Please fix these 2 findings from Critic's review:/);
    expect(text).toContain('Finding 2 · Low priority. No test.');
  });

  it('is read back from storage, an unknown state as open', () => {
    expect(sanitizeReviewEnd({ reviewer: 'Critic', reviewerId: 'r', rounds: 2, state: 'weird', card: 'c' })).toEqual({ reviewer: 'Critic', reviewerId: 'r', rounds: 2, card: 'c', state: 'open' });
    expect(sanitizeReviewEnd({ reviewer: 1 })).toBeNull();
  });
});

describe('a review-end card with nothing left to decide on its round card (Matt, 2026-11-28)', () => {
  const finding = (id: string, more: Partial<Finding> = {}): Finding => ({ id, brief: `Brief ${id}`, priority: 'high', blocking: true, refs: [], ...more }) as Finding;
  const messages = (findings: Finding[], state: ReviewEnd['state'] = 'open') => [
    { id: 'round-2', roundFindings: { reviewer: 'Critic', reviewerId: 'r1', round: 2, rounds: 2, verdict: 'findings', summary: '', findings } as RoundFindings },
    { id: 'end', reviewEnd: { reviewer: 'Critic', reviewerId: 'r1', rounds: 2, card: 'round-2', state } as ReviewEnd },
  ];
  const end = { card: 'round-2' };

  it('leaves once every finding is dismissed or has a fix asked for, and not while one is undecided', () => {
    expect(reviewEndDecided(messages([finding('f1', { fixAsked: true }), finding('f2')]), end)).toBe(false);
    expect(undecidedFindings(messages([finding('f1', { fixAsked: true }), finding('f2')]), end).map((f) => f.id)).toEqual(['f2']);
    expect(reviewEndDecided(messages([finding('f1', { fixAsked: true }), finding('f2', { dismissed: true })]), end)).toBe(true);
    expect(reviewEndDecided(messages([finding('f1', { dismissed: true })]), end)).toBe(true);
  });

  it('counts a choice the server has not answered yet, and leaves a card that never had findings for Carry on', () => {
    expect(reviewEndDecided(messages([finding('f1', { fixAsked: true }), finding('f2')]), end, { asked: ['f2'] })).toBe(true);
    expect(reviewEndDecided(messages([finding('f1'), finding('f2')]), end, { dismissed: ['f1'] })).toBe(false);
    expect(reviewEndDecided(messages([]), end)).toBe(false);
    expect(reviewEndDecided(messages([finding('f1', { fixAsked: true })]), {})).toBe(false);
  });

  it('finds the open cards about a round card', () => {
    expect(reviewEndsOf(messages([finding('f1')]), 'round-2').map((c) => c.id)).toEqual(['end']);
    expect(reviewEndsOf(messages([finding('f1')], 'closed'), 'round-2')).toEqual([]);
    expect(reviewEndsOf(messages([finding('f1')]), 'round-1')).toEqual([]);
  });
});

it('selects the workflow review independently of a newer standalone review', () => {
  const owned: ReviewEnd = { reviewer: 'Critic', reviewerId: 'workflow-reviewer', rounds: 1, state: 'open' };
  const other: ReviewEnd = { ...owned, reviewerId: 'standalone-reviewer', state: 'closed' };
  const messages = [{ id: 'owned', reviewEnd: owned }, { id: 'other', reviewEnd: other }];
  expect(shownReviewEnd(messages)).toBeNull();
  expect(shownReviewEnd(messages, undefined, id => id === owned.reviewerId)).toEqual({ id: 'owned', end: owned });
  expect(shownReviewEnd(messages, new Set([reviewEndMark('owned', owned)]), id => id === owned.reviewerId)).toBeNull();
});

describe('what the reviewer answers for after the user decided (Matt, 2026-12-10)', () => {
  const f = (id: string, more: Partial<Finding> = {}): Finding => ({ id, brief: `${id} is wrong.`, priority: 'medium', blocking: false, refs: [], ...more });
  const card = { findings: [f('f1'), f('f2'), f('f3', { dismissed: true })] };

  it('owes every finding of a round passed between reviewer and author, and of any round when nothing was asked for', () => {
    expect(owedFindings(null, ['f1'])).toEqual([]);
    expect(owedFindings(card, ['f1']).map((x) => x.id)).toEqual(['f1', 'f2', 'f3']);
    expect(owedFindings({ ...card, final: true }).map((x) => x.id)).toEqual(['f1', 'f2', 'f3']);
    expect(passedOverText(card, ['f1'])).toBe('');
  });

  it('owes only what the user asked for from a card they decided on, and tells the reviewer the rest is closed', () => {
    expect(owedFindings({ ...card, final: true }, ['f1']).map((x) => x.id)).toEqual(['f1']);
    // A dismissed one was never owed, so it is not named.
    expect(passedOverText({ ...card, final: true }, ['f1'])).toBe('The user saw f2 and did not ask for it to be fixed: it is closed. Leave it out of earlier and do not raise it again in findings.');
    expect(passedOverText({ ...card, final: true }, ['f1', 'f2'])).toBe('');
    expect(passedOverText({ findings: [f('f1'), f('f2'), f('f4')], final: true }, ['f4'])).toContain('The user saw f1, f2 and did not ask for them to be fixed: they are closed.');
  });
});

describe('a finding number is never given twice in one review', () => {
  const f = (id: string): Finding => ({ id, brief: `${id} is wrong.`, priority: 'medium', blocking: false, refs: [] });
  const card = (round: number, findings: Finding[], final?: true): RoundFindings => ({ reviewer: 'Critic', reviewerId: 'r', round, rounds: 4, verdict: 'findings', summary: '', findings, ...(final ? { final } : {}) });

  it('numbers a third round on from the whole review, when the highest number was passed over in the first', () => {
    // Round 1 raised f1 and f2; the user asked for f1 only, so f2 stays on round 1's card and round 2 carries f1 alone.
    const first = card(1, [f('f1'), f('f2')], true);
    const second = card(2, carryForward(first, [{ id: 'f1', brief: '', priority: 'medium', status: 'open' }], [], highestNumber([first])));
    expect(second.findings.map((x) => x.id)).toEqual(['f1']);
    const third = carryForward(second, [{ id: 'f1', brief: '', priority: 'medium', status: 'fixed' }], [f('f1')], highestNumber([first, second]));
    expect(third.map((x) => x.id)).toEqual(['f3']);
    // From the round before alone, the new finding would have taken the passed-over one's id.
    expect(carryForward(second, [], [f('f1')]).map((x) => x.id)).toEqual(['f2']);
  });
});
