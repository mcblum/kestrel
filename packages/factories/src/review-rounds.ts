// How many rounds a review of a session's own work runs between reviewer and author (Matt, 2026-11-28): a setting
// in Settings → Workflow, in the manner of the delegation limits. The default and the range are here, once. Pure: the
// server checks what it stores with these, and the page checks what is typed with the same function. A review under
// way keeps the `rounds` it started with (shared/worktree-guests.ts `Review.rounds`); this is not Autopilot's rounds.

/** Two rounds: the reviewer's findings, the author's fixes, and the reviewer's second look. */
export const DEFAULT_REVIEW_ROUNDS = 2;

/**
 * What it may be set to. One round is a single look with no second one; five is as many as a person waits through
 * (each round is a reviewer turn and an author turn) before deciding on what is left themselves.
 */
export const REVIEW_ROUNDS_RANGE = { min: 1, max: 5 } as const;

export const REVIEW_ROUNDS_LABEL = 'Rounds of an automated review';

/** Why `value` cannot be the number of review rounds, or null when it can. */
export function reviewRoundsProblem(value: unknown): string | null {
  const { min, max } = REVIEW_ROUNDS_RANGE;
  if (typeof value !== 'number' || !Number.isInteger(value)) return `${REVIEW_ROUNDS_LABEL} must be a whole number from ${min} to ${max}.`;
  if (value < min || value > max) return `${REVIEW_ROUNDS_LABEL} must be from ${min} to ${max}; ${value} is outside that.`;
  return null;
}

/** A stored value made safe: absent, unreadable or out of range, it is the default. */
export function sanitizeReviewRounds(raw: unknown): number {
  return reviewRoundsProblem(raw) === null ? (raw as number) : DEFAULT_REVIEW_ROUNDS;
}

/** What GET and PUT answer: the number in force, and the default beside it. */
export interface ReviewRoundsView {
  rounds: number;
  defaultRounds: number;
}
