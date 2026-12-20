// Who owns the window's draft on a design (the comments, the one being written, the screen and full screen): one draft
// per design while a card of it is open (`openDesignKey`, by the card's draft id, which a renewal inherits wherever it is
// raised: server `designDraftId`), owned by one card at a time, and given
// to the card that replaces it (server design-reviews.ts renews an open card when the designer hands over more). It is
// cleared only when the card that owns it is answered, read from the card itself as every window and phone sees it,
// never from whichever request happened to come back: an answer given on a phone clears it, and an answer that comes
// back late never clears what was written on the card after it. Pure, so the rule is tested apart from the card.
import { designDraftId, draftGoesOn, RENEWED_LINE } from '@kestrel/agent-contract/shared/design-review';

/** What the rule reads of a design card. */
export interface DraftCard {
  id: string;
  state: string;
  answer?: string;
  line?: string;
  /** Its answer is still being carried out (an approval on its way to the session to build on it): not settled yet. */
  working?: boolean;
}

/** The parts of a draft, and what each is when there is none. */
// `typed`: what is in each screen's comment box, not posted yet; `revise`: the screens asked to be revised (designComments.ts).
export const DRAFT_PARTS = { comments: '[]', commentEditor: '', commentsOpen: '', large: '', screen: '', appearance: '', zoom: '', version: '', approvedOpen: '', typed: '', revise: '' } as const;
export type DraftPart = keyof typeof DRAFT_PARTS;

/**
 * Where an open design card keeps the person's work on it, whichever pass's card is open and whichever conversation it
 * is in: by its draft id (server `designDraftId`; for a card from before, its conversation and designer, as it was kept).
 */
export const openDesignKey = (draftId: string): string => `design-review.open.${draftId}`;
/**
 * The review a card's screen and version on show are kept for (designRounds.ts `stampKept`): an open card's draft id, which
 * a renewal keeps and an answer ends, so the person keeps their place across renewals (Matt, 2026-12-20) and the pass after
 * an answer opens on what changed; an answered card is the record of its own pass.
 */
export const reviewIdOf = (card: { id: string; sessionId: string; state: string; payload: Record<string, unknown> }): string => (card.state === 'open' ? designDraftId(card) : card.id);

/** Where a card kept its own draft before drafts were the design's (and where an answered card keeps its choices). */
export const cardKey = (cardId: string): string => `design-review.${cardId}`;

/** Whether a card left any part of a draft under its own key: a comment, one being written, a screen picked, anything. */
export function hasOwnDraft(cardId: string, read: (key: string, initial: string) => string): boolean {
  return (Object.keys(DRAFT_PARTS) as DraftPart[]).some((part) => read(`${cardKey(cardId)}.${part}`, DRAFT_PARTS[part]) !== DRAFT_PARTS[part]);
}

const renewed = (c: DraftCard): boolean => c.state === 'expired' && (c.line ?? '').startsWith(RENEWED_LINE);
/** Its draft is done with: answered for good, or withdrawn (its designer gone); the server's rule (`draftGoesOn`). */
const finished = (c: DraftCard): boolean => !draftGoesOn(c);

/** What to do with the design's draft for this card: clear it, copy a card's own old draft into it, and who owns it now. */
export interface DraftAction {
  clear: boolean;
  migrateFrom: string | null;
  owner: string | null;
}

/**
 * The step for `card`, given the draft's owner and this designer's cards in the conversation, oldest first; null when
 * nothing changes. `hasOwnDraft` says whether a card left a draft under its own key (from before this rule).
 */
export function draftAction(card: DraftCard, owner: string | null, cards: readonly DraftCard[], hasOwnDraft: (cardId: string) => boolean): DraftAction | null {
  if (card.state !== 'open') return owner === card.id && finished(card) ? { clear: true, migrateFrom: null, owner: null } : null;
  if (owner === card.id) return null;
  if (owner) {
    const held = cards.find((c) => c.id === owner);
    return { clear: held ? finished(held) : false, migrateFrom: null, owner: card.id };
  }
  // Nobody owns it yet: a draft written before this rule, on this card or on the card it renewed, is brought over.
  const at = cards.findIndex((c) => c.id === card.id);
  const before = (at < 0 ? [] : cards.slice(0, at)).filter(renewed).reverse();
  const from = [card, ...before].find((c) => hasOwnDraft(c.id));
  return { clear: false, migrateFrom: from?.id ?? null, owner: card.id };
}

