import { describe, expect, it } from 'vitest';
import {
  draftVerify, failedBefore, sanitizeVerifyReport, triedLine, verifyAnswerRefusal, verifyButtons, verifyCounts, verifyFailedNote, verifyTitle,
  VERIFY_ANSWER, VERIFY_CLAIMS_MAX, VERIFY_SHOTS_PER_CLAIM, type VerifyClaim, type VerifyRound,
} from '@kestrel/agent-contract/shared/verify-report';

const shot = { name: 'a.png', sessionId: 's', kind: 'raw' as const, ref: 'a.png' };
const c = (result: VerifyClaim['result'], claim = `claim ${result}`, shots = [shot]): VerifyClaim => ({ claim, result, note: result === 'works' ? '' : 'saw it', shots });
const round = (claims: VerifyClaim[], n = 1): VerifyRound => ({ round: n, claims, summary: '', tokens: 0, at: 0 });

describe('draftVerify', () => {
  it('takes claims with results, notes and screenshots', () => {
    expect(draftVerify({ claims: [{ claim: 'Saving shows a toast', result: 'works', shots: ['a.png'] }], summary: ' ok ' })).toEqual({ claims: [{ claim: 'Saving shows a toast', result: 'works', note: '', files: ['a.png'] }], summary: 'ok' });
  });

  it('refuses a claim marked works with no screenshot, naming it', () => {
    const out = draftVerify({ claims: [{ claim: 'Undo restores the row', result: 'works' }] });
    expect('problem' in out && out.problem).toContain('“Undo restores the row” is marked works with no screenshot');
  });

  it('needs a reason for could not try', () => {
    expect(draftVerify({ claims: [{ claim: 'Sign in', result: 'could not try' }] })).toMatchObject({ problem: expect.stringContaining('say why in its note') });
    expect(draftVerify({ claims: [{ claim: 'Sign in', result: 'could not try', note: 'needs a password' }] })).not.toHaveProperty('problem');
  });

  it('is bounded', () => {
    expect(draftVerify({ claims: [] })).toHaveProperty('problem');
    expect(draftVerify({ claims: Array.from({ length: VERIFY_CLAIMS_MAX + 1 }, () => ({ claim: 'x', result: 'fails' })) })).toHaveProperty('problem');
    expect(draftVerify({ claims: [{ claim: 'x', result: 'fails', shots: Array.from({ length: VERIFY_SHOTS_PER_CLAIM + 1 }, (_, i) => `${i}.png`) }] })).toHaveProperty('problem');
    expect(draftVerify({ claims: [{ claim: 'x', result: 'maybe' }] })).toHaveProperty('problem');
  });
});

describe('what the card says and offers', () => {
  it('never counts could not try as working', () => {
    expect(verifyCounts([c('works'), c('could not try'), c('fails')])).toEqual({ works: 1, fails: 1, untried: 1 });
    expect(verifyTitle(round([c('works'), c('could not try')]))).toBe('Some claims could not be tried');
  });

  it('titles the round as drawn', () => {
    expect(verifyTitle(round([c('works')]))).toBe('All claims work');
    expect(verifyTitle(round([c('works')], 2))).toBe('The fix works');
    expect(verifyTitle(round([c('fails')]))).toBe('One claim failed');
    expect(verifyTitle(round([c('fails', 'a'), c('fails', 'b')]))).toBe('2 claims failed');
    expect(verifyTitle(round([c('could not try')]))).toBe('No claims could be tried');
  });

  it('puts the affirmative primary last: send while a claim failed and rounds are left', () => {
    expect(verifyButtons(round([c('works'), c('fails')]), 2).map((b) => [b.id, b.label, !!b.primary])).toEqual([['open', 'Open QA session', false], ['accept', 'Accept as is', false], ['send', 'Send failure to builder', true]]);
    expect(verifyButtons(round([c('fails')], 2), 2).map((b) => [b.id, !!b.primary])).toEqual([['open', false], ['accept', true]]);
    expect(verifyButtons(round([c('works')]), 2).map((b) => [b.label, !!b.primary])).toEqual([['Open QA session', false], ['Accept report', true]]);
    // Nothing to show: nothing to accept.
    expect(verifyButtons(round([c('could not try', 'x', [])]), 2).map((b) => [b.id, !!b.primary])).toEqual([['open', true]]);
  });

  it('refuses an answer the card does not offer, with the reason; red always declines', () => {
    const card = { buttons: verifyButtons(round([c('works')]), 2) };
    expect(verifyAnswerRefusal(card, VERIFY_ANSWER.send)).toMatch(/no failed claim/);
    expect(verifyAnswerRefusal(card, VERIFY_ANSWER.decline)).toBeNull();
    expect(verifyAnswerRefusal(card, VERIFY_ANSWER.accept)).toBeNull();
  });

  it('marks what failed in the round before', () => {
    const report = { rounds: [round([c('fails', 'a'), c('works', 'b')]), round([c('works', 'a'), c('works', 'b')], 2)] };
    expect([...failedBefore(report, 2)]).toEqual(['a']);
  });

  it('notes a failure for notificationsOf, and nothing when everything works', () => {
    expect(verifyFailedNote(round([c('works'), c('fails'), c('could not try')]))).toBe('Verification: 1 of 2 claims tried failed');
    expect(verifyFailedNote(round([c('works')]))).toBeNull();
  });

  it('says in the Build report how trying ended', () => {
    expect(triedLine({ verifier: 'QA', rounds: [round([c('fails')]), round([c('works')], 2)] }, 'accepted')).toBe('Tried by QA in 2 rounds: 1 work · 0 fail · 0 could not try. The user accepted it.');
  });
});

describe('sanitizeVerifyReport', () => {
  it('keeps a whole report and drops what is not one', () => {
    const report = { verifierId: 'v', authorId: 'a', starterId: 'a', title: 'Try', authorTitle: 'Build', agent: 'codex', verifier: 'QA', rounds: [round([c('works')])], limit: 9 };
    expect(sanitizeVerifyReport(report)).toMatchObject({ verifierId: 'v', agent: 'codex', limit: 5, rounds: [{ round: 1 }] });
    expect(sanitizeVerifyReport({ ...report, rounds: [] })).toBeNull();
    expect(sanitizeVerifyReport({ ...report, rounds: [{ round: 1, claims: [{ claim: 'x', result: 'nope' }] }] })).toBeNull();
  });
});
