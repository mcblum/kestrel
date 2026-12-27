// What a session's conversation holds open for the user, projected onto its row (2026-12-10). A card belongs to the
// session whose conversation holds it: its suggestions (design sign-offs among them), its next step and its task list.
// An orchestrator's view and the owner's draw the same record and act on it at the owner, so there is one action and one
// settlement wherever it is answered. The row carries only ids; the cards themselves are read from the owner's
// conversation, and only by a view that will draw them. Pure and browser-safe.
import type { ChatMessage, SessionView } from '../core/model.ts';
import { suggestionMark, type Suggestion } from '../core/suggestions.ts';
import { DESIGN_KIND } from '../reviews/design-review.ts';
import { partsOfPayload, shows, slicesOf } from '../reviews/design-review-parts.ts';
import { latestRound, sanitizeVerifyReport, VERIFY_KIND } from '../reviews/verify-report.ts';
import { latestReviewCards, markRepeatedFixes, reviewEndMark, type RoundFindings } from '../reviews/round-findings.ts';
import { nextStepAtEnd } from './conversation-ends.ts';

/** One open suggestion: its id, and the session it acts on when that is not the one holding it (a placed card). */
export interface OpenSuggestionRef {
  id: string;
  about?: string;
  /** Which kind of card it is, so a view knows whether it waits on the user. Added 2026-12-24; absent from older computers. */
  kind?: string;
  /** `Suggestion.reopened`: its work failed and it asks again. */
  reopened?: number;
  /** A review of several designs: the other designers in it, `about` being the first. */
  also?: readonly string[];
}

/** What a card the user has decided showed of another session: its work up to `through` (its activity time then). */
export interface SettledRef {
  about: string;
  through: number;
}
/** As many of these as a row carries, the newest. */
export const SETTLED_MAX = 50;

export interface OpenCards {
  /** Open suggestions in its conversation, oldest first. */
  suggestions?: readonly OpenSuggestionRef[];
  /** The message holding its latest open next step. */
  next?: string;
  /** The message holding its task list, while a task on it is not done. */
  todos?: string;
  /** Latest actionable internal review result by reviewer. */
  reviews?: readonly { reviewerId: string; cardId?: string; endMark?: string }[];
  /** The sessions whose work the user decided on a card here, one entry each: until they work again, that was all of it. */
  settled?: readonly SettledRef[];
}

/** Persisted internal review records, keyed by their stable card id within the owning session. */
export type ReviewCards = Record<string, Pick<ChatMessage, 'id' | 'at' | 'roundFindings' | 'reviewEnd'>>;

export function reviewCardsOf(messages: readonly Pick<ChatMessage, 'id' | 'at' | 'roundFindings' | 'reviewEnd'>[]): ReviewCards {
  return Object.fromEntries(messages.flatMap(({ id, at, roundFindings, reviewEnd }) => id && (roundFindings || reviewEnd)
    ? [[id, { id, at, roundFindings, reviewEnd }]]
    : []));
}

/** Reopen decisions whose dispatch did not finish before the process stopped. */
export function recoverFindingRelays(messages: ChatMessage[]): ChatMessage[] {
  let changed = false;
  const history = new Map<string, RoundFindings[]>();
  const recovered = messages.map((message) => {
    const round = message.roundFindings;
    if (round) {
      const previous = history.get(round.reviewerId) ?? [];
      // Older versions cleared fixAsked even when verification repeated exactly the
      // evidence already submitted. Recover only demonstrable repeats within one review.
      if (!message.reviewRevision && round.final && round.earlier?.length) {
        const restored = markRepeatedFixes(round, previous);
        if (restored !== round) {
          message = { ...message, roundFindings: restored, reviewRevision: 1 };
          changed = true;
        }
      }
      previous.push(round);
      history.set(round.reviewerId, previous);
    }
    const card = message.roundFindings ?? message.review;
    if (!card?.findings.some(finding => finding.pendingRelay)) return message;
    changed = true;
    const findings = card.findings.map(finding => {
      if (!finding.pendingRelay) return finding;
      const { pendingRelay, ...rest } = finding;
      if (pendingRelay.answer) delete rest.answer;
      if (pendingRelay.fixAsked) delete rest.fixAsked;
      return rest;
    });
    if (message.roundFindings) return { ...message, roundFindings: { ...message.roundFindings, findings } };
    return { ...message, review: { ...message.review!, findings } };
  });
  return changed ? recovered : messages;
}

type Held = Partial<Pick<ChatMessage, 'author'>> & Pick<ChatMessage, 'id' | 'suggestion' | 'next' | 'todos' | 'reviewEnd' | 'roundFindings'>;

/** The other designers of an open review of several designs. */
function alsoOf(s: Suggestion): readonly string[] {
  if (s.kind !== DESIGN_KIND) return [];
  return partsOfPayload(s.payload).filter((p) => !p.withdrawn && p.designerId !== (s.about ?? s.sessionId) && p.designerId !== s.sessionId).map((p) => p.designerId);
}

/**
 * What a card the user answered or put away showed of the sessions it is about. A card that expired, or was settled by
 * Kestrel, was not decided by the user; a design it could not show was not seen; and one from another computer that did
 * not say when its turn ended cannot be compared with that computer's clock. None of those counts.
 */
function decidedOn(s: Suggestion): SettledRef[] {
  if ((s.state !== 'answered' && s.state !== 'dismissed') || s.answer === undefined || s.auto) return [];
  if (s.kind === VERIFY_KIND) {
    const report = sanitizeVerifyReport(s.payload);
    const round = report && latestRound(report);
    return round ? [{ about: report.verifierId, through: round.at }] : [];
  }
  if (s.kind !== DESIGN_KIND) return [];
  return slicesOf(s.payload).flatMap(({ part, shots }) => {
    const through = part.endedAt ?? (part.machine ? undefined : part.raisedAt ?? s.createdAt);
    return through !== undefined && !part.withdrawn && (part.signed || shows({ part, shots })) ? [{ about: part.designerId, through }] : [];
  });
}

/** One entry a session, its latest, the newest `SETTLED_MAX`; `undefined` when there is none. */
function settledRefs(refs: readonly SettledRef[]): SettledRef[] | undefined {
  const latest = new Map<string, number>();
  for (const { about, through } of refs) latest.set(about, Math.max(through, latest.get(about) ?? 0));
  if (latest.size === 0) return undefined;
  return [...latest].map(([about, through]) => ({ about, through })).sort((a, b) => b.through - a.through || (a.about < b.about ? -1 : 1)).slice(0, SETTLED_MAX);
}

/** What `messages` holds open; undefined when nothing is. */
export function openCardsOf(messages: readonly Held[], reviewsById = reviewCardsOf(messages)): OpenCards | undefined {
  const suggestions = messages.flatMap(({ suggestion: s }) => {
    if (s?.state !== 'open') return [];
    const also = alsoOf(s);
    return [{ id: s.id, ...(s.about && s.about !== s.sessionId ? { about: s.about } : {}), kind: s.kind, ...(s.reopened !== undefined ? { reopened: s.reopened } : {}), ...(also.length ? { also } : {}) }];
  });
  const decided: SettledRef[] = messages.flatMap((m) => (m.suggestion ? decidedOn(m.suggestion) : []));
  const at = nextStepAtEnd(messages, false);
  const next = at === null ? undefined : messages[at]?.id;
  const list = messages.findLast((m) => m.todos?.length);
  const todos = list?.id && list.todos!.some((t) => t.status !== 'completed') ? list.id : undefined;
  const reviews: NonNullable<OpenCards['reviews']>[number][] = [];
  for (const m of latestReviewCards(Object.values(reviewsById)).values()) {
    if (!m.id) continue;
    const end = m.reviewEnd;
    const round = m.roundFindings;
    if (end?.state === 'open') reviews.push({ reviewerId: end.reviewerId, cardId: end.card, endMark: reviewEndMark(m.id, end) });
    else if (round?.final && !round.submitted && !round.closed && round.findings.some((f) => !f.dismissed && !f.fixAsked)) {
      reviews.push({ reviewerId: round.reviewerId, cardId: m.id });
    } else {
      // Findings the user has decided: what its reviewer had to say. A round with none, or one cut short, was never put to them.
      const said = end ? (end.card ? reviewsById[end.card]?.roundFindings : undefined) : round;
      if (said?.final && said.endedAt !== undefined && said.findings.length > 0) decided.push({ about: said.reviewerId, through: said.endedAt });
    }
  }
  const settled = settledRefs(decided);
  if (!suggestions.length && !next && !todos && !reviews.length && !settled) return undefined;
  return { ...(suggestions.length ? { suggestions } : {}), ...(next ? { next } : {}), ...(todos ? { todos } : {}), ...(reviews.length ? { reviews } : {}), ...(settled ? { settled } : {}) };
}

/** Whether two projections say the same, so an unchanged one keeps its identity and nothing is pushed. */
export function sameOpenCards(a: OpenCards | undefined, b: OpenCards | undefined): boolean {
  if (!a || !b) return a === b;
  const as = a.suggestions ?? [];
  const bs = b.suggestions ?? [];
  return JSON.stringify([a.reviews, a.settled]) === JSON.stringify([b.reviews, b.settled]) && a.next === b.next && a.todos === b.todos && as.length === bs.length && as.every((s, i) => s.id === bs[i]!.id && s.about === bs[i]!.about && s.kind === bs[i]!.kind && s.reopened === bs[i]!.reopened && String(s.also ?? '') === String(bs[i]!.also ?? ''));
}

/** Whether a row says something of other sessions that a projection from before 2026-12-24 left out. */
export const namesOthers = (cards: OpenCards | undefined): boolean => !!cards && (!!cards.settled || (cards.suggestions ?? []).some((s) => s.also));

/** Whether `sent` names a card `now` still holds without its kind: it was projected before cards carried one. */
export function lacksCardKinds(now: OpenCards | undefined, sent: OpenCards | null | undefined): boolean {
  const kinds = new Map((now?.suggestions ?? []).map((s) => [s.id, s.kind]));
  return (sent?.suggestions ?? []).some((s) => s.kind === undefined && kinds.get(s.id) !== undefined);
}

/** A card shown in a view other than its owner's, and where it is held. */
export interface MirroredCard {
  /** The session whose conversation holds it: every answer goes there. */
  holder: string;
  /** The session it is about, which the view names ("From …"): the holder, or the session a placed card acts on. */
  owner: string;
  kind: 'suggestion' | 'next' | 'todos';
  /** The suggestion's id, or the message id of the next step or task list. */
  id: string;
  /** `Suggestion.reopened`. */
  reopened?: number;
}

/**
 * The cards of other sessions that `viewing` shows, oldest owner first: every open card of a session under it
 * (`under`, its delegate subtree without itself), and the open suggestions held elsewhere that act on it (a card about
 * it placed on the top of its tree). A card in `viewing`'s own conversation is drawn there already and is not listed.
 */
export function mirroredCards(viewing: string, sessions: readonly Pick<SessionView, 'id' | 'openCards'>[], under: ReadonlySet<string>): MirroredCard[] {
  const out: MirroredCard[] = [];
  for (const s of sessions) {
    if (s.id === viewing || !s.openCards) continue;
    const below = under.has(s.id);
    for (const ref of s.openCards.suggestions ?? []) {
      const again = ref.reopened !== undefined ? { reopened: ref.reopened } : {};
      // A card placed on an ancestor about `viewing` is drawn here too; one about a third session is that one's.
      if (below && ref.about === undefined) out.push({ holder: s.id, owner: s.id, kind: 'suggestion', id: ref.id, ...again });
      else if (ref.about === viewing) out.push({ holder: s.id, owner: viewing, kind: 'suggestion', id: ref.id, ...again });
    }
    if (!below) continue;
    if (s.openCards.next) out.push({ holder: s.id, owner: s.id, kind: 'next', id: s.openCards.next });
    if (s.openCards.todos) out.push({ holder: s.id, owner: s.id, kind: 'todos', id: s.openCards.todos });
  }
  return out;
}


export const mirroredCardKey = (card: MirroredCard): string => JSON.stringify([card.holder, card.kind, card.id]);

/**
 * The acknowledged keys with `key` added, as they are stored (one per line). One is kept per holder and kind: a newer
 * card acknowledged from the same session replaces the older, which that session can no longer show, so the list grows
 * only with the sessions acknowledged from and an entry is never dropped while its card can still be shown.
 */
export function withAcknowledged(stored: string, key: string): string {
  const slot = (k: string): string => {
    try {
      const [holder, kind] = JSON.parse(k) as unknown[];
      return JSON.stringify([holder, kind]);
    } catch {
      return k;
    }
  };
  const mine = slot(key);
  return [...stored.split('\n').filter((k) => k && slot(k) !== mine), key].join('\n');
}

/**
 * A dismissed suggestion disappears from every view, and so does a card the user acknowledged here (a task list's Done
 * or x; `acknowledged` holds card keys), until its owner makes a new one. Keep the user's choice while it is visible.
 */
export function shownMirroredCards(cards: readonly MirroredCard[], putAway: ReadonlySet<string>, chosen: string | null, acknowledged: ReadonlySet<string> = new Set()) {
  const visible = cards.filter(card => !acknowledged.has(mirroredCardKey(card)) && (card.kind !== 'suggestion' || !putAway.has(suggestionMark(card))));
  return { visible, selected: visible.find(card => mirroredCardKey(card) === chosen) ?? visible[0] };
}
