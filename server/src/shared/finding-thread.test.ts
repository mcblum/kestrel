// "Show in thread" on a finding of the review-end card: here, in the reviewer's conversation, or why neither (finding-thread.ts).
import { describe, expect, it } from 'vitest';
import type { Finding } from '@kestrel/agent-contract/shared/findings';
import { findingThread, unavailableReason } from './finding-thread.ts';
import type { ReviewEnd, RoundFindings } from '@kestrel/agent-contract/shared/round-findings';

const finding = (id: string): Finding => ({ id, brief: 'It drops the draft.', priority: 'medium', blocking: false, refs: [] });
const round = (over: Partial<RoundFindings> = {}): RoundFindings => ({ reviewer: 'Critic', reviewerId: 'rev', round: 2, rounds: 2, verdict: 'findings', summary: '', findings: [finding('f1'), finding('f3')], final: true, ...over });
const end: ReviewEnd = { reviewer: 'Critic', reviewerId: 'rev', rounds: 2, card: 'round-2', at: 'rev-msg-9', state: 'open' };
const conversation = (card: RoundFindings) => [{ id: 'm1' }, { id: 'round-2', roundFindings: card }, { id: 'review-end-rev' }];
const listed = { kind: 'listed' } as const;

describe('findingThread', () => {
  it('scrolls this conversation to the final round card that holds the finding', () => {
    expect(findingThread(conversation(round()), end, 'f3', listed)).toEqual({ kind: 'here', at: 'round-2', finding: 'f3' });
  });

  it('does the same for a session on another computer, from the messages it was drawn with, whatever the reviewer is', () => {
    expect(findingThread(conversation(round()), end, 'f1', { kind: 'missing', machine: 'Mac mini' })).toEqual({ kind: 'here', at: 'round-2', finding: 'f1' });
  });

  it("opens the reviewer's conversation at the message its review ended on when the finding is not here", () => {
    expect(findingThread(conversation(round()), end, 'f2', listed)).toEqual({ kind: 'reviewer', reviewerId: 'rev', at: 'rev-msg-9' });
    expect(findingThread([{ id: 'm1' }], end, 'f1', listed)).toEqual({ kind: 'reviewer', reviewerId: 'rev', at: 'rev-msg-9' });
  });

  it('goes to the reviewer when the round card is not drawn in full, and to its end when no message is known', () => {
    const { at: _at, ...noAt } = end;
    expect(findingThread(conversation(round({ final: undefined })), noAt, 'f1', listed)).toEqual({ kind: 'reviewer', reviewerId: 'rev' });
    const { card: _card, ...noCard } = end;
    expect(findingThread(conversation(round()), noCard, 'f1', listed)).toEqual({ kind: 'reviewer', reviewerId: 'rev', at: 'rev-msg-9' });
  });

  it('says why when neither can be found', () => {
    expect(findingThread([], end, 'f1', { kind: 'missing' })).toEqual({ kind: 'unavailable', reason: 'Reviewer’s session was deleted.' });
    expect(findingThread([], end, 'f1', { kind: 'archived' })).toEqual({ kind: 'unavailable', reason: 'Reviewer’s session is archived.' });
    expect(findingThread([], end, 'f1', { kind: 'missing', machine: 'Mac mini' })).toEqual({ kind: 'unavailable', reason: 'Reviewer’s session is on Mac mini and cannot be read here.' });
  });
});

describe('unavailableReason', () => {
  it('words each reason once', () => {
    expect(unavailableReason({ kind: 'archived' })).toBe('Reviewer’s session is archived.');
    expect(unavailableReason({ kind: 'missing' })).toBe('Reviewer’s session was deleted.');
    expect(unavailableReason({ kind: 'missing', machine: 'Worker node 1' })).toBe('Reviewer’s session is on Worker node 1 and cannot be read here.');
  });
});
