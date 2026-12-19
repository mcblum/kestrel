// Who is told that a session's turn ended, and as what. One turn, one message per session: a
// session that is at once an asker (`ask_session`), the delegate parent and a waiter (`wait_for`)
// hears it once, as the most specific of them (design doc, "Hearing back"). Pure.

export type CompletionMode = 'wake' | 'record';

export const ASSIGNMENT_GUIDANCE = 'Kestrel forwards your final answer to the requester. Put the result there once. Use send_note during the work only if the recipient needs the information before you finish. Use ask_session only to assign new work.';

/** Why a session is told: it asked for this turn, it delegated the work, or it was waiting on it. */
export type ReportRole = 'asker' | 'parent' | 'waiter';

export interface ReportCandidates {
  /** Sessions that asked for this turn (`ask_session`). */
  askers: readonly string[];
  /** The delegate parent, when it is to hear about this turn at all (`parentHears`); else null. */
  parent: string | null;
  /** Sessions whose wait on this one ended with this turn. */
  waiters: readonly string[];
}

/** Most specific first: what a session asked for, then the work it delegated, then a wait. */
const ORDER: readonly ReportRole[] = ['asker', 'parent', 'waiter'];

/** Each session to tell, once, with the role it is told in. In the order they were named. */
export function turnReports(c: ReportCandidates): { to: string; as: ReportRole }[] {
  const byRole: Record<ReportRole, readonly string[]> = { asker: c.askers, parent: c.parent ? [c.parent] : [], waiter: c.waiters };
  const seen = new Set<string>();
  return ORDER.flatMap((as) =>
    byRole[as].flatMap((to) => {
      if (seen.has(to)) return [];
      seen.add(to);
      return [{ to, as }];
    }),
  );
}

/** A turn that ended, as those who might hear of it see it. */
export interface EndedTurn {
  /** The user started it by writing in the session. */
  byUser: boolean;
  /**
   * It was a step of a review of the session's own work that is still under way (`reviewPhase` in
   * shared/worktree-guests.ts): answering a round of findings, a fix asked for from a findings card or the
   * review-end card, or any other turn while the review runs.
   */
  inReview?: boolean;
}

/**
 * Whether a delegate parent hears that its child's turn ended. A turn the user started by writing in
 * the child is theirs: the parent did not ask for it and is not woken by it (Matt, 2026-11-18). A turn
 * while a review of the child's work is under way is a step of that review, not news: the parent hears
 * once, when the review is over (`reviewOverReports`; Matt, 2026-11-29). The delegated work itself, news
 * from other sessions, and a turn someone asked for all report.
 */
export const parentHears = (turn: EndedTurn): boolean => !turn.byUser && !turn.inReview;

/**
 * Whether the waits on a session (`wait_for`) end with this turn. Not while a review of its work is under
 * way: the session is not finished in any sense a waiter means, and the review's end releases them, once,
 * with how it ended (`reviewOverReports`). Askers (`ask_session`) always hear the turn they asked for.
 */
export const waitsEnd = (turn: Pick<EndedTurn, 'inReview'>): boolean => !turn.inReview;

/**
 * Who hears that a review of a session's own work is over: its delegate parent and whoever waited on it,
 * once each, whether or not the turn it ended with was the user's (a fix asked for from a card is). One
 * report for the whole review, never one per round or per finding. The session that asked for the review by naming
 * this one (`askedBy`, issue 140) hears it too, as its asker: once, even when it is also the parent or a waiter.
 */
export const reviewOverReports = (c: Omit<ReportCandidates, 'askers'> & { askedBy?: string | null }): { to: string; as: ReportRole }[] => turnReports({ askers: c.askedBy ? [c.askedBy] : [], parent: c.parent, waiters: c.waiters });
