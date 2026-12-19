// What a verify card draws, read from the suggestion alone (verifyCard.ts; Factories, design section 5).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyButtons, type VerifyRound } from '@kestrel/agent-contract/shared/verify-report';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { roundName, verifyCardView } from '../src/verifyCard.ts';

const shot = (name: string) => ({ name, sessionId: 'v', kind: 'raw' as const, ref: `/w/${name}` });
const r1: VerifyRound = { round: 1, claims: [{ claim: 'Reload keeps it', result: 'fails', note: 'It reset.', shots: [shot('a.png')] }, { claim: 'Opens', result: 'works', note: '', shots: [shot('b.png')] }], summary: '', tokens: 8420, at: 1 };
const r2: VerifyRound = { round: 2, claims: [{ claim: 'Reload keeps it', result: 'works', note: 'It stayed.', shots: [shot('c.png')] }, { claim: 'Opens', result: 'works', note: '', shots: [shot('d.png')] }], summary: '', tokens: 3160, at: 2 };
const card = (rounds: VerifyRound[], state: Suggestion['state'] = 'open'): Suggestion => ({
  id: 'c1', sessionId: 'h', about: 'v', kind: 'verify', state, title: '', reason: '', buttons: verifyButtons(rounds.at(-1)!, 2), createdAt: 1,
  payload: { verifierId: 'v', authorId: 'b', starterId: 'h', title: 'Try', authorTitle: 'Build', agent: 'opencode', verifier: 'Coastal QA', machine: 'Browser worker', rounds, limit: 2 },
} as unknown as Suggestion);

test('draws each round with its counts, meta, the claim that failed before and its earlier screenshot', () => {
  const view = verifyCardView(card([r1, r2]))!;
  assert.deepEqual(view.rounds.map((r) => [r.round, r.title, r.countsText, r.meta]), [
    [1, 'One claim failed', '1 work · 1 fail · 0 could not try', 'Coastal QA · Browser worker · 8,420 tokens'],
    [2, 'The fix works', '2 work · 0 fail · 0 could not try', 'Coastal QA · Browser worker · 3,160 tokens'],
  ]);
  const row = view.rounds[1]!.rows[0]!;
  assert.equal(row.failedBefore, 1);
  assert.equal(view.pictures[row.shots[0]!.picture]!.name, '/w/c.png');
  assert.equal(view.pictures[row.before!.picture]!.name, '/w/a.png');
  assert.equal(view.rounds[1]!.rows[1]!.failedBefore, null);
  assert.deepEqual([view.canAccept, view.acceptLabel, view.acceptPrimary, view.canSend], [true, 'Accept report', true, false]);
});

test('offers sending back while a claim failed and rounds are left', () => {
  const view = verifyCardView(card([r1]))!;
  assert.deepEqual([view.canSend, view.sendLabel, view.acceptLabel, view.acceptPrimary], [true, 'Send failure to builder', 'Accept as is', false]);
});

test('is a quiet line once answered', () => {
  assert.equal(verifyCardView(card([r1], 'answered')), null);
  assert.equal(roundName(2), 'Round 2 · After fix');
});
