// What a design card (issue 145; server: shared/design-review.ts, suggestions/design-kind.ts) draws, read from the
// suggestion alone: the screens and the pictures to fetch for them, the live preview, why nothing can be shown, whether
// "Looks right" is offered (the server's one rule, `designButtons`, through the card's buttons), and the answer given.
// Pure, so the window's wiring (DesignReview.tsx) stays apart from the card's look (DesignReviewCard.tsx).
import { DESIGN_ANSWER, DESIGN_NOTE_MAX, decisionsOfPayload, drawingKey, drawingsOfPayload, passOfPayload, sanitizeDesignResult, screenDrawing, screensOf, showingText, spendText, type DesignShot, type DesignVersion, type DrawingDecision, type DrawingState } from '@kestrel/agent-contract/shared/design-review';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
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
  /** Why an open card is open again (an approval that did not reach the session to build on it): the card's line. */
  notice?: string;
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
  /** Which pass this card is. */
  pass: number;
}

/** One version in a drawing's history, as the card draws it (design/design-review-rounds). */
export interface DesignCardVersion {
  pass: number;
  /** Its appearances, by their index in `pictures`; [] when its pictures are gone. */
  variants: { label: string; picture: number }[];
  /** Why its picture cannot be shown, when it cannot: the history stays readable without it. */
  unavailable?: string;
  /** The comments sent back on it, as sent. */
  sent?: string;
  /** A note on the whole design sent in its round. */
  whole?: string;
  /** What the designer said handing it over. */
  reply?: string;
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
  /** Its versions, oldest first; the last is what the card shows now. */
  versions: DesignCardVersion[];
  /** The pass of the version approved, once approved. */
  approved?: number;
  /** The comments on the card for it: given with its approval (for the session that builds on it), kept through Reopen. */
  comments?: string[];
}

/** Said of an old version whose picture the designer wrote over with a later one (the same file). */
export const REPLACED_PICTURE = 'Its picture was replaced by a later version of the same file.';
/** Said of a version whose picture could not be fetched. */
export const PICTURE_GONE = 'Its picture is no longer available.';

const shotId = (s: Pick<DesignShot, 'sessionId' | 'kind' | 'ref'>) => `${s.sessionId}\u0000${s.kind}\u0000${s.ref}`;

/**
 * A drawing's versions as drawn, its older pictures added to `pictures` (a version's pictures are kept apart from the
 * card's current set). A version whose file a later one overwrote says so instead of showing the newer picture. The
 * newest version is the current screen's pictures; on a card sent back, what was sent on it is the card's own decision.
 */
function versionsOf(stored: readonly DesignVersion[] | undefined, current: { label: string; picture: number }[], pass: number, pictures: PictureRef[], sentNow: string | undefined, wholeNow: string | undefined): DesignCardVersion[] {
  const history = stored && stored.length ? stored : [{ pass, shots: [] }];
  const index = new Map(pictures.map((p, i) => [`${p.sessionId}\u0000${p.kind}\u0000${p.name}`, i]));
  const later = (from: number) => new Set(history.slice(from + 1).flatMap((v) => v.shots.filter((s) => s.kind === 'raw').map(shotId)));
  return history.map((v, i) => {
    const last = i === history.length - 1;
    const base = { pass: v.pass, ...(v.sent ?? (last ? sentNow : undefined) ? { sent: v.sent ?? sentNow } : {}), ...(v.whole ?? (last ? wholeNow : undefined) ? { whole: v.whole ?? wholeNow } : {}), ...(v.reply ? { reply: v.reply } : {}) };
    if (last && current.length) return { ...base, variants: current };
    if (v.shots.length === 0) return { ...base, variants: [], unavailable: PICTURE_GONE };
    const overwritten = later(i);
    if (v.shots.some((s) => overwritten.has(shotId(s)))) return { ...base, variants: [], unavailable: REPLACED_PICTURE };
    const variants = (screensOf(v.shots)[0]?.variants ?? []).map((x) => {
      const at = shotId(x.shot);
      let n = index.get(at);
      if (n === undefined) {
        n = pictures.push({ sessionId: x.shot.sessionId, kind: x.shot.kind, name: x.shot.ref, alt: x.shot.caption ?? x.shot.name }) - 1;
        index.set(at, n);
      }
      return { label: x.label, picture: n };
    });
    return { ...base, variants };
  });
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
  const paused = s.payload.paused === true;
  const stored = drawingsOfPayload(s.payload.drawings);
  // Each screen as the drawing it is (`screenDrawing`), by that drawing's key and name: a pair stored in another order
  // than it was handed over reads with its other caption, and approving it by that name's key would be refused.
  const screens = screensOf(result.shots).map((screen) => {
    const d = screenDrawing(screen, stored);
    return { name: d?.name ?? screen.name, key: d?.key ?? drawingKey(screen.name), variants: screen.variants.map((v) => ({ label: v.label, picture: result.shots.indexOf(v.shot) })) };
  });
  const decisions = decisionsOfPayload(s.payload.decisions);
  const pass = passOfPayload(s.payload);
  const whole = answer?.kind === 'returned' && typeof s.payload.whole === 'string' ? s.payload.whole : undefined;
  const drawings: DesignCardDrawing[] = screens.flatMap((screen) => {
    const key = screen.key;
    const d = stored.find((x) => x.key === key);
    const state: DrawingState = d?.state ?? 'waiting';
    const detail = state === 'approved' ? (d?.approved && d.approved >= pass ? 'Approved' : 'Approved on an earlier pass') : state === 'revised' ? 'Revised after your note' : screen.variants.map((v) => v.label).join(' and ');
    const decision = decisions[key] ?? (answer?.kind === 'approved' ? 'approved' : undefined);
    const sentNow = answer?.kind === 'returned' && decision && decision !== 'approved' ? decision.note : undefined;
    const versions = versionsOf(d?.versions, screen.variants, pass, pictures, sentNow, decision !== 'approved' ? whole : undefined);
    return [{ key, name: screen.name, detail, state, ...(d?.note ? { note: d.note } : {}), pictures: screen.variants.map((v) => v.picture), ...(decision ? { decision } : {}), versions, ...(d?.approved ? { approved: d.approved } : {}), ...(d?.comments?.length ? { comments: d.comments } : {}) }];
  });
  return {
    designerId: result.designerId,
    title: result.title,
    designer: result.designer || 'the designer',
    model: [result.model, result.machine ? `on ${result.machine}` : ''].filter(Boolean).join(' '),
    tokens: result.spend?.total ?? 0,
    spend: spendText(result.spend),
    screens: screens.map(({ key: _key, ...screen }) => screen),
    pictures,
    ...(result.live?.kind === 'browser' ? { previewUrl: result.live.url } : {}),
    ...(result.shots.length === 0 && (result.noScreen || result.shotsLeft || result.live) ? { unavailable: showingText(result) } : {}),
    ...(s.state === 'open' && s.line ? { notice: s.line } : {}),
    paused,
    ...(paused && typeof s.payload.passes === 'number' ? { passes: s.payload.passes } : {}),
    finalPass,
    canApprove: s.buttons.some((b) => b.id === DESIGN_ANSWER.approve),
    ...(answer ? { answer } : {}),
    ...(answer && s.answeredAt ? { answeredAt: s.answeredAt } : {}),
    drawings,
    legacy: stored.length === 0,
    pass,
  };
}

/**
 * The comments as decisions per drawing, in the form the server reads (`{ revise: { key: note }, whole?, approve }`), or
 * null when they must go as one note: a card from before drawings were items, a comment on a screen that is no drawing of
 * the card, or a drawing's comments too long for one note. Every drawing not commented on and approved on the card is
 * named in `approve`; the server holds the send-back while any other is undecided. Only unsent comments are here: what
 * an earlier round sent is on its version, never sent again.
 */
export function decisionsText(view: Pick<DesignCardView, 'drawings' | 'legacy'>, comments: readonly DesignComment[] | undefined): string | null {
  if (view.legacy || !comments?.length) return null;
  const revise: Record<string, string> = {};
  const whole: string[] = [];
  for (const c of comments) {
    if (c.screen === null) { whole.push(c.body.trim()); continue; }
    const key = (view.drawings.find((d) => d.name === c.screen) ?? view.drawings.find((d) => d.key === drawingKey(c.screen!)))?.key;
    if (!key) return null;
    revise[key] = revise[key] ? `${revise[key]}\n\n${c.body.trim()}` : c.body.trim();
  }
  const wholeNote = whole.join('\n\n');
  if (Object.values(revise).some((note) => note.length > DESIGN_NOTE_MAX) || wholeNote.length > DESIGN_NOTE_MAX) return null;
  const approve = view.drawings.filter((d) => !revise[d.key] && d.state === 'approved').map((d) => d.key);
  return JSON.stringify({ revise, ...(wholeNote ? { whole: wholeNote } : {}), approve });
}
