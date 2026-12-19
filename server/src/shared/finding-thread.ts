// Where "Show in thread" on a finding of the review-end card takes the user (Matt, 2026-11-30, issue 138). One of
// three, decided here and nowhere else: `here`, the finding's full card is in this conversation (the final round's
// card, `ReviewEnd.card`, drawn in full, holds it), so this conversation scrolls to that card and marks the finding;
// `reviewer`, it is not, but the reviewer's session can be read, so it opens in a new tab at the message its review
// ended on; `unavailable`, neither, with the reason in plain words in the link's place: never a dead link, never
// hidden. Whatever agent either session runs on. Pure and browser-safe: it takes what it needs, never the store.
import type { ReviewEnd, RoundFindings } from '@kestrel/agent-contract/shared/round-findings';

/**
 * What this window knows of the reviewer's session. `listed`: it is in the workspace (here, or another computer's
 * from the account's copy) and can be opened. `archived`: it is archived. `missing`: it is in neither, so it was
 * deleted, or it is on `machine` (the computer the reviewed session runs on, when not this one) and was never shared.
 */
export type ReviewerSession = { kind: 'listed' } | { kind: 'archived' } | { kind: 'missing'; machine?: string };

export type FindingThread =
  /** Scroll this conversation to its message `at` (the final round's card) and mark `finding` there. */
  | { kind: 'here'; at: string; finding: string }
  /** Open the reviewer's session in a new tab, at its message `at` when known (its end otherwise). */
  | { kind: 'reviewer'; reviewerId: string; at?: string }
  | { kind: 'unavailable'; reason: string };

type Messages = readonly { id?: string; roundFindings?: RoundFindings }[];

/** Why "Show in thread" can go nowhere, in the words shown in the link's place. */
export function unavailableReason(reviewer: Exclude<ReviewerSession, { kind: 'listed' }>): string {
  if (reviewer.kind === 'archived') return 'Reviewer’s session is archived.';
  return reviewer.machine ? `Reviewer’s session is on ${reviewer.machine} and cannot be read here.` : 'Reviewer’s session was deleted.';
}

/**
 * Where a finding of the review-end card `end` is shown in full. `messages`: this conversation's; `findingId`: the
 * finding's id on the round's card. The reviewer's conversation has no card of its findings (they go through
 * `post_review`, a tool call), so `reviewer` lands on the message its review ended on, `end.at`.
 */
export function findingThread(messages: Messages, end: Pick<ReviewEnd, 'card' | 'at' | 'reviewerId'>, findingId: string, reviewer: ReviewerSession): FindingThread {
  const round = end.card ? messages.find((m) => m.id === end.card)?.roundFindings : undefined;
  if (end.card && round?.final && round.findings.some((f) => f.id === findingId)) return { kind: 'here', at: end.card, finding: findingId };
  if (reviewer.kind === 'listed') return { kind: 'reviewer', reviewerId: end.reviewerId, ...(end.at ? { at: end.at } : {}) };
  return { kind: 'unavailable', reason: unavailableReason(reviewer) };
}
