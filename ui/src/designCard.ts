// What a design card (issue 145; server: shared/design-review.ts, suggestions/design-kind.ts) draws, read from the
// suggestion alone: the screens and the pictures to fetch for them, the live preview, why nothing can be shown, whether
// "Looks right" is offered (the server's one rule, `designButtons`, through the card's buttons), and the answer given.
// Pure, so the window's wiring (DesignReview.tsx) stays apart from the card's look (DesignReviewCard.tsx).
import { DESIGN_ANSWER, DESIGN_NOTE_MAX, decisionsOfPayload, drawingKey, drawingsOfPayload, sanitizeDesignResult, screensOf, showingText, spendText, type DrawingDecision, type DrawingState } from '@kestrel/server/design-review';
import type { Suggestion } from '@kestrel/server/suggestions';
import type { PictureRef } from './components/useBlobUrl.ts';
import type { DesignComment } from './designComments.ts';

export type DesignCardAnswer = { kind: 'approved'; detail?: string } | { kind: 'returned'; note: string };

export interface DesignCardView {
  designerId: string;
  title: string;
  designer: string;
  model: string;
  tokens: number;
  /** The spend in words: this pass, and the total once there was more than one. */
  spend: string;
  /** Each screen's variants, by their index in `pictures`. */
  screens: { name: string; variants: { label: string; picture: number }[] }[];
  pictures: PictureRef[];
  previewUrl?: string;
  /** What the card says when it has no screenshot to show and there is a reason (no screen, left elsewhere, a live thing). */
  unavailable?: string;
  paused: boolean;
  /** How many times it was sent back, on a paused card. */
  passes?: number;
  /** Whether the card offers "Looks right": never on one that could show nothing. */
  canApprove: boolean;
  finalPass: boolean;
  answer?: DesignCardAnswer;
  /** When it was answered, for the receipt's "You · Today, 10:54 AM". */
  answeredAt?: number;
  /** Each drawing: its screen, where it stands, the note it was sent back with, and what was decided on it once answered. */
  drawings: DesignCardDrawing[];
  /** A card raised before drawings were items: a send-back goes as one note, composed here. */
  legacy: boolean;
}

export interface DesignCardDrawing {
  key: string;
  name: string;
  /** The line under its name: how it stands, or its appearances. */
  detail: string;
  state: DrawingState;
  note?: string;
  /** Its pictures (indexes into `pictures`), light first: the first is its thumbnail. */
  pictures: number[];
  decision?: DrawingDecision;
}

/**
 * The card as drawn, or null when it is drawn as a quiet line instead: put away unanswered, or withdrawn (its designer's
 * session gone, or a newer pass of it below).
 */
export function designCardView(s: Suggestion): DesignCardView | null {
  const result = sanitizeDesignResult(s.payload);
  if (!result) return null;
  const finalPass = s.payload.finalPass === true;
  const approvalLine = s.line && s.line !== (finalPass ? 'Looks good' : 'Looks right') ? s.line : null;
  const answer: DesignCardAnswer | undefined =
    s.state === 'answered' && s.answer === DESIGN_ANSWER.approve ? { kind: 'approved', ...(approvalLine ? { detail: approvalLine } : {}) } : s.state === 'answered' && s.answer === DESIGN_ANSWER.sendBack ? { kind: 'returned', note: typeof s.payload.note === 'string' ? s.payload.note : '' } : undefined;
  if (s.state !== 'open' && !answer) return null;
  const pictures: PictureRef[] = result.shots.map((shot) => ({ sessionId: shot.sessionId, kind: shot.kind, name: shot.ref, alt: shot.caption ?? shot.name }));
  const screens = screensOf(result.shots).map((screen) => ({ name: screen.name, variants: screen.variants.map((v) => ({ label: v.label, picture: result.shots.indexOf(v.shot) })) }));
  const paused = s.payload.paused === true;
  const stored = drawingsOfPayload(s.payload.drawings);
  const decisions = decisionsOfPayload(s.payload.decisions);
  const drawings: DesignCardDrawing[] = screens.flatMap((screen) => {
    const key = drawingKey(screen.name);
    const d = stored.find((x) => x.key === key);
    const state: DrawingState = d?.state ?? 'waiting';
    const detail = state === 'approved' ? 'Approved on an earlier pass' : state === 'revised' ? 'Revised after your note' : screen.variants.map((v) => v.label).join(' and ');
    const decision = decisions[key] ?? (answer?.kind === 'approved' ? 'approved' : undefined);
    return [{ key, name: screen.name, detail, state, ...(d?.note ? { note: d.note } : {}), pictures: screen.variants.map((v) => v.picture), ...(decision ? { decision } : {}) }];
  });
  return {
    designerId: result.designerId,
    title: result.title,
    designer: result.designer || 'the designer',
    model: [result.model, result.machine ? `on ${result.machine}` : ''].filter(Boolean).join(' '),
    tokens: result.spend?.total ?? 0,
    spend: spendText(result.spend),
    screens,
    pictures,
    ...(result.live?.kind === 'browser' ? { previewUrl: result.live.url } : {}),
    ...(result.shots.length === 0 && (result.noScreen || result.shotsLeft || result.live) ? { unavailable: showingText(result) } : {}),
    paused,
    ...(paused && typeof s.payload.passes === 'number' ? { passes: s.payload.passes } : {}),
    finalPass,
    canApprove: s.buttons.some((b) => b.id === DESIGN_ANSWER.approve),
    ...(answer ? { answer } : {}),
    ...(answer && s.answeredAt ? { answeredAt: s.answeredAt } : {}),
    drawings,
    legacy: stored.length === 0,
  };
}

/**
 * The comments as decisions per drawing, in the form the server reads (`{ revise: { key: note } }`), or null when they
 * are a note for the whole design: a card from before drawings were items, a comment on the whole design, one on a
 * screen that is no drawing of the card, or a drawing's comments too long for one note.
 */
export function decisionsText(view: Pick<DesignCardView, 'drawings' | 'legacy'>, comments: readonly DesignComment[] | undefined): string | null {
  if (view.legacy || !comments?.length) return null;
  const revise: Record<string, string> = {};
  for (const c of comments) {
    const key = c.screen === null ? null : drawingKey(c.screen);
    if (key === null || !view.drawings.some((d) => d.key === key)) return null;
    revise[key] = revise[key] ? `${revise[key]}\n\n${c.body.trim()}` : c.body.trim();
  }
  return Object.values(revise).some((note) => note.length > DESIGN_NOTE_MAX) ? null : JSON.stringify({ revise });
}
