// What a design card (issue 145; server: shared/design-review.ts, suggestions/design-kind.ts) draws, read from the
// suggestion alone: the screens and the pictures to fetch for them, the live preview, why nothing can be shown, whether
// "Looks right" is offered (the server's one rule, `designButtons`, through the card's buttons), and the answer given.
// Pure, so the window's wiring (DesignReview.tsx) stays apart from the card's look (DesignReviewCard.tsx).
import { DESIGN_ANSWER, sanitizeDesignResult, screensOf, showingText, spendText } from '@kestrel/server/design-review';
import type { Suggestion } from '@kestrel/server/suggestions';
import type { PictureRef } from './components/useBlobUrl.ts';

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
  /** What the card says when it has no screenshot to show. */
  unavailable?: string;
  paused: boolean;
  /** How many times it was sent back, on a paused card. */
  passes?: number;
  /** Whether the card offers "Looks right": never on one that could show nothing. */
  canApprove: boolean;
  finalPass: boolean;
  answer?: DesignCardAnswer;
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
    ...(result.shots.length === 0 ? { unavailable: showingText(result) } : {}),
    paused,
    ...(paused && typeof s.payload.passes === 'number' ? { passes: s.payload.passes } : {}),
    finalPass,
    canApprove: s.buttons.some((b) => b.id === DESIGN_ANSWER.approve),
    ...(answer ? { answer } : {}),
  };
}
