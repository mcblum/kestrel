// Build waits for "Looks right", and the passes stop (issue 145, parts 4 and 5). THE ONE PLACE A CARD GATES WORK:
// every other card in Kestrel informs and never blocks. Read from the design cards themselves (the suggestions in the
// conversation where each is shown), so there is no second record to drift from them. Pure.
//
// - The gate: a `delegate` or `spawn` with role build from a session S is refused while a Design part S started has a
//   card that is unanswered, or was last sent back (or put away) with no "Looks right" since. A card
//   that could show nothing has no "Looks right", so it holds until the user answers in the designer's session (a turn
//   they start there renews the card) or types in S. Off (Settings → Models & roles → Who does what): nothing is refused.
// - The stop: after `maxDesignPasses` send-backs for S's design work since its last "Looks right" (or a renewed card, or
//   a message the user typed in S), no further pass is relayed and a `delegate` or `spawn` with role design from S is
//   refused.
// - Never a deadlock: a message the user TYPES in S releases both for every card raised before it; a card withdrawn
//   (its designer's session archived or deleted: open, it expires; answered, its payload says `withdrawn`) releases
//   its own hold.
// - One review per conversation (Matt, 2026-12-21): a card showing several designs is read as one fact per designer,
//   each with its own state, so each Design part holds and is released on its own. A send-back of the review is a
//   send-back of each design it sent notes to; a design all of whose screens were approved in it is approved.
import { DESIGN_ANSWER, DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import { idsOfPayload, isMultiDesign, notesOfPayload, partsOfPayload, type DesignPart } from '@kestrel/agent-contract/reviews';
import type { Suggestion } from '@kestrel/agent-contract/core';

/** Where a design card stands. */
export type DesignCardState = 'open' | 'paused' | 'approved' | 'returned' | 'dismissed' | 'withdrawn';

/** A design card as the gate reads it. */
export interface DesignCardFact {
  id: string;
  /** The conversation it is shown in. */
  home: string;
  designerId: string;
  starterId: string;
  title: string;
  state: DesignCardState;
  /**
   * When this design's pass was raised: what a message typed in its starter, and the moment a part was given the work,
   * are weighed against. On a review of several designs, each design's own (`raisedAt`), carried when another joins.
   */
  at: number;
  /** When the card it stands on was raised (its `at` when absent): the order cards are read in. */
  cardAt?: number;
  /** Renewed after a turn the user started in the designer's session. */
  own: boolean;
}

/**
 * The design cards among these suggestions, as the gate reads them, oldest first: one fact per designer a card shows.
 * Within one card, a design approved comes before one sent back, so the approval does not undo the send-back's count.
 */
export function designFacts(cards: readonly Suggestion[]): DesignCardFact[] {
  return cards
    .filter((s) => s.kind === DESIGN_KIND && typeof s.payload.designerId === 'string' && typeof s.payload.starterId === 'string')
    .flatMap((s) => {
      const own = typeof s.payload.raisedAt === 'number' && s.payload.raisedAt > 0 ? s.payload.raisedAt : s.createdAt;
      if (!isMultiDesign(s.payload)) return [{ id: s.id, home: s.sessionId, designerId: s.payload.designerId as string, starterId: s.payload.starterId as string, title: typeof s.payload.title === 'string' ? s.payload.title : 'Design', state: stateOf(s), at: Math.min(own, s.createdAt), cardAt: s.createdAt, own: s.payload.own === true }];
      const facts = partsOfPayload(s.payload).map((p) => ({ id: s.id, home: s.sessionId, designerId: p.designerId, starterId: p.starterId, title: p.title, state: partStateOf(s, p), at: Math.min(p.raisedAt ?? s.createdAt, s.createdAt), cardAt: s.createdAt, own: p.own === true }));
      return [...facts.filter((f) => f.state === 'approved'), ...facts.filter((f) => f.state !== 'approved')];
    })
    // In the order the cards came (stable within a card), so the newest card of each design is read last.
    .sort((a, b) => (a.cardAt ?? a.at) - (b.cardAt ?? b.at));
}

/**
 * Where one design of a review stands: as the card does, but withdrawn on its own (its session gone), approved once its
 * starter heard it, and after a send-back, sent back only when notes went to it: a design whose every screen was
 * approved in that round is approved, unless that approval never reached its starter (`unheard`, held as put away).
 * A design whose approval was delivered (`signed`) stays approved when the card is put away or cancelled.
 */
function partStateOf(s: Suggestion, p: DesignPart): DesignCardState {
  if (p.withdrawn) return 'withdrawn';
  // A cancelled review withdraws what it still asked about; a design whose approval was already delivered stays approved.
  if (s.payload.withdrawn === true) return p.signed && s.payload.cancelled === true ? 'approved' : 'withdrawn';
  if (s.state === 'open') return p.signed ? 'approved' : s.payload.paused === true ? 'paused' : 'open';
  if (s.state === 'answered' && s.answer === DESIGN_ANSWER.sendBack) {
    if (notesOfPayload(s.payload.notes)[p.designerId] !== undefined) return 'returned';
    // Neither sent back nor approved in that round (a design not every screen of which was approved, or with nothing to
    // show): still to decide, on the review carried on below.
    if (idsOfPayload(s.payload.pending).includes(p.designerId)) return 'open';
    return idsOfPayload(s.payload.unheard).includes(p.designerId) ? 'dismissed' : 'approved';
  }
  // Put away with the rest unanswered: a design whose approval already reached its starter stays approved.
  if (s.state === 'dismissed' && p.signed) return 'approved';
  return stateOf(s);
}

function stateOf(s: Suggestion): DesignCardState {
  // Cancelled after its approval was delivered: approved, until its designer goes (`designerGone`).
  if (s.payload.withdrawn === true) return s.payload.signed === true && s.payload.cancelled === true && s.payload.designerGone !== true ? 'approved' : 'withdrawn';
  // A card come down to one design whose approval was already delivered (`signed`) is approved, as it was on the review.
  if (s.state === 'open') return s.payload.signed === true ? 'approved' : s.payload.paused === true ? 'paused' : 'open';
  if (s.state === 'expired') return 'withdrawn';
  if (s.state === 'dismissed') return s.payload.signed === true ? 'approved' : 'dismissed';
  if (s.answer === DESIGN_ANSWER.approve) return 'approved';
  return s.answer === DESIGN_ANSWER.sendBack ? 'returned' : 'dismissed';
}

/** What a starter's design cards are weighed against: what the user did in S, and the settings. */
export interface GateFacts {
  /** When the user last typed a message in S (ms), or null: cards raised before it are released. */
  typedAt: number | null;
  /** Settings → Models & roles → Who does what, "Check a design before it is built on". */
  checkDesigns: boolean;
  /** Settings → Workflow → Delegation limits, `maxDesignPasses`. */
  maxPasses: number;
}

const HOLDS: ReadonlySet<DesignCardState> = new Set(['open', 'paused', 'returned', 'dismissed']);

/** S's cards the user has not released by typing in S since. */
const live = (facts: readonly DesignCardFact[], starterId: string, typedAt: number | null) => facts.filter((f) => f.starterId === starterId && (typedAt === null || f.at > typedAt));

/** The card that holds S's Build back: per Design part, its newest card, when that is not "Looks right" or withdrawn. Null when nothing holds it. */
export function designHold(facts: readonly DesignCardFact[], starterId: string, g: Pick<GateFacts, 'typedAt' | 'checkDesigns'>): DesignCardFact | null {
  if (!g.checkDesigns) return null;
  const newest = new Map<string, DesignCardFact>();
  for (const f of live(facts, starterId, g.typedAt)) newest.set(f.designerId, f);
  return [...newest.values()].reverse().find((f) => HOLDS.has(f.state)) ?? null;
}

/**
 * The card that holds back one piece of S's work (the answer to a round of review findings): as `designHold`, over
 * the cards of the Design parts S gave that work to only. `designers`: each such part, with when it was given the
 * work (0 for a part started for it; the moment an existing part was asked). A card that part raised before then, and
 * any other design of S's, is not part of the work, however it stands, so it never keeps that work waiting.
 */
export function designHoldAmong(facts: readonly DesignCardFact[], starterId: string, g: Pick<GateFacts, 'typedAt' | 'checkDesigns'>, designers: ReadonlyMap<string, number>): DesignCardFact | null {
  return designHold(facts.filter((f) => f.at >= (designers.get(f.designerId) ?? Infinity)), starterId, g);
}

/** How many times S's design work was sent back since its last "Looks right", renewed card, or message the user typed in S. */
export function sendBacks(facts: readonly DesignCardFact[], starterId: string, typedAt: number | null): number {
  let n = 0;
  for (const f of live(facts, starterId, typedAt)) {
    if (f.state === 'approved' || f.own) n = 0;
    if (f.state === 'returned') n++;
  }
  return n;
}

/** Whether S's design passes have stopped: as many send-backs as the limit allows. */
export const passesStopped = (facts: readonly DesignCardFact[], starterId: string, g: Pick<GateFacts, 'typedAt' | 'maxPasses'>): boolean => sendBacks(facts, starterId, g.typedAt) >= g.maxPasses;

/** S's cards that have not been answered "Looks right" (newest per Design part): what its report to its own starter says. */
export function unsignedDesigns(facts: readonly DesignCardFact[], starterIds: ReadonlySet<string>): DesignCardFact[] {
  const newest = new Map<string, DesignCardFact>();
  for (const f of facts) if (starterIds.has(f.starterId)) newest.set(f.designerId, f);
  return [...newest.values()].filter((f) => f.state !== 'approved' && f.state !== 'withdrawn');
}
