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
import { DESIGN_ANSWER, DESIGN_KIND } from '@kestrel/agent-contract/shared/design-review';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';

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
  at: number;
  /** Renewed after a turn the user started in the designer's session. */
  own: boolean;
}

/** The design cards among these suggestions, as the gate reads them, oldest first. */
export function designFacts(cards: readonly Suggestion[]): DesignCardFact[] {
  return cards
    .filter((s) => s.kind === DESIGN_KIND && typeof s.payload.designerId === 'string' && typeof s.payload.starterId === 'string')
    .map((s) => ({ id: s.id, home: s.sessionId, designerId: s.payload.designerId as string, starterId: s.payload.starterId as string, title: typeof s.payload.title === 'string' ? s.payload.title : 'Design', state: stateOf(s), at: s.createdAt, own: s.payload.own === true }))
    .sort((a, b) => a.at - b.at);
}

function stateOf(s: Suggestion): DesignCardState {
  if (s.payload.withdrawn === true) return 'withdrawn';
  if (s.state === 'open') return s.payload.paused === true ? 'paused' : 'open';
  if (s.state === 'expired') return 'withdrawn';
  if (s.state === 'dismissed') return 'dismissed';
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
