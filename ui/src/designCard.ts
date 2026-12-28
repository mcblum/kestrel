// What a design card (issue 145; server: shared/design-review.ts, suggestions/design-kind.ts) draws, read from the
// suggestion alone: the screens and the pictures to fetch for them, the live preview, why nothing can be shown, whether
// "Looks right" is offered (the server's one rule, `designButtons`, through the card's buttons), and the answer given.
// Pure, so the window's wiring (DesignReview.tsx) stays apart from the card's look (DesignReviewCard.tsx).
import { DESIGN_ANSWER, DESIGN_NOTE_MAX, decisionsOfPayload, drawingKey, drawingsOfPayload, passOfPayload, sanitizeDesignResult, screenDrawing, screensOf, showingText, spendText, type DesignShot, type DesignVersion, type DrawingDecision, type DrawingState } from '@kestrel/agent-contract/reviews';
import { isMultiDesign, localKey, missingShotsText, ownerOf, partsOfPayload, reviewTitle, unseenParts } from '@kestrel/agent-contract/reviews';
import type { Suggestion } from '@kestrel/agent-contract/core';
import type { PictureRef } from './components/useBlobUrl.ts';
import type { DesignComment } from './designComments.ts';

/**
 * A screen's identity in the window: its drawing's own key and its designer (`<key>#<designerId>`), the same for the first
 * designer as for any other and whatever the card's order, so a design taken off the review, or a design joining, never
 * moves another's selection, history or drafts onto it.
 */
export const screenId = (localKey: string, designerId: string): string => `${localKey}#${designerId}`;

export type DesignCardAnswer = { kind: 'approved'; detail?: string } | { kind: 'returned'; note: string };

/** One design of a review of several (one review per conversation, Matt 2026-12-21): who drew it, for the credit line. */
export interface DesignCardDesign {
  /** The designer's session. */
  id: string;
  title: string;
  designer: string;
  model: string;
  tokens: number;
  spend: string;
  /** Its own live preview (a browser address), with or without screenshots. */
  previewUrl?: string;
  /** The widget it drew in its conversation, when that is its live preview (opened in its designer's session). */
  widget?: string;
}

export interface DesignCardView {
  designerId: string;
  title: string;
  designer: string;
  model: string;
  tokens: number;
  /** The spend in words: this pass, and the total once there was more than one. */
  spend: string;
  /** Each screen's variants, by their index in `pictures`. */
  /** `name` as shown; `key`, the drawing's key: the screen's identity (two designs may share a screen's name). */
  /**
   * `name` as shown; `key`, the drawing's key on the card (what an answer names); `id`, the screen's identity in the window
   * (`screenId`: its own key and its designer, whatever the card's order), which selection, history and drafts are kept by.
   */
  screens: { name: string; key: string; id: string; owner: string; variants: { label: string; picture: number }[] }[];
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
  /**
   * Whether Looks right may be given now: never while a design of the review has nothing to show here (the server's one
   * rule, `reviewAnswerRefusal`). Only Looks right waits on it: each screen's decision and Send back stay open.
   */
  looksRight: boolean;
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
  /** On a review of several designs, each design, the first first; [] on a card of one design. */
  designs: DesignCardDesign[];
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
  /** Its identity in the window (`screenId`), never changing with the card's order. */
  id: string;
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
  /** On a review of several designs, the designer whose drawing it is. */
  design?: string;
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
  const multi = isMultiDesign(s.payload);
  const parts = multi ? partsOfPayload(s.payload) : [];
  // Each design's screens read on their own (a review of several), so a picture of one never pairs with another's.
  const groups = multi ? parts.map((part) => ({ id: part.designerId, shots: result.shots.filter((x) => ownerOf(x, s.payload) === part.designerId) })) : [{ id: result.designerId, shots: result.shots }];
  // Each screen as the drawing it is (`screenDrawing`), by that drawing's key and name: a pair stored in another order
  // than it was handed over reads with its other caption, and approving it by that name's key would be refused.
  const read = groups.flatMap((group) => {
    const own = multi ? stored.filter((d) => ownerOf(d, s.payload) === group.id) : stored;
    const local = own.map((d) => ({ ...d, key: localKey(d) }));
    return screensOf(group.shots).map((screen) => {
      const at = local.indexOf(screenDrawing(screen, local)!);
      const d = at >= 0 ? own[at] : undefined;
      const ownKey = d ? localKey(d) : drawingKey(screen.name);
      return { name: d?.name ?? screen.name, key: d?.key ?? drawingKey(screen.name), id: screenId(ownKey, group.id), design: group.id, variants: screen.variants.map((v) => ({ label: v.label, picture: result.shots.indexOf(v.shot) })) };
    });
  });
  // Two designs may both have a screen of one name: the card tells them apart by the design's title, and by its place
  // among designs of one title. Only what is shown: a screen is picked, kept and commented on by its key.
  const titleOf = (id: string) => parts.find((p) => p.designerId === id)?.title ?? '';
  const titled = read.map((screen) => (read.some((x) => x !== screen && x.name === screen.name) ? { ...screen, name: `${screen.name} (${titleOf(screen.design)})` } : screen));
  const screens = titled.map((screen, i) => {
    const same = titled.filter((x) => x.name === screen.name);
    return same.length > 1 ? { ...screen, name: `${screen.name.replace(/\)$/, '')}, ${same.indexOf(titled[i]!) + 1})` } : screen;
  });
  const decisions = decisionsOfPayload(s.payload.decisions);
  const pass = passOfPayload(s.payload);
  const whole = answer?.kind === 'returned' && typeof s.payload.whole === 'string' ? s.payload.whole : undefined;
  const passOf = (id: string) => parts.find((p) => p.designerId === id)?.pass ?? pass;
  const drawings: DesignCardDrawing[] = screens.flatMap((screen) => {
    const key = screen.key;
    const d = stored.find((x) => x.key === key);
    const state: DrawingState = d?.state ?? 'waiting';
    const detail = state === 'approved' ? (d?.approved && d.approved >= passOf(screen.design) ? 'Approved' : 'Approved on an earlier pass') : state === 'revised' ? 'Revised after your note' : screen.variants.map((v) => v.label).join(' and ');
    const decision = decisions[key] ?? (answer?.kind === 'approved' ? 'approved' : undefined);
    const sentNow = answer?.kind === 'returned' && decision && decision !== 'approved' ? decision.note : undefined;
    const versions = versionsOf(d?.versions, screen.variants, passOf(screen.design), pictures, sentNow, decision !== 'approved' ? whole : undefined);
    return [{ key, id: screen.id, name: screen.name, detail, state, ...(d?.note ? { note: d.note } : {}), pictures: screen.variants.map((v) => v.picture), ...(decision ? { decision } : {}), versions, ...(d?.approved ? { approved: d.approved } : {}), ...(d?.comments?.length ? { comments: d.comments } : {}), ...(multi ? { design: screen.design } : {}) }];
  });
  // Pictures that did not arrive are said while it can be answered: what is on show is not all that was drawn.
  const notice = s.state === 'open' ? [s.line, missingShotsText(s.payload)].filter(Boolean).join(' ') : '';
  return {
    designerId: result.designerId,
    title: multi ? reviewTitle(parts.filter((p) => !p.withdrawn)) : result.title,
    designer: result.designer || 'the designer',
    model: [result.model, result.machine ? `on ${result.machine}` : ''].filter(Boolean).join(' '),
    tokens: result.spend?.total ?? 0,
    spend: spendText(result.spend),
    screens: screens.map(({ design, ...screen }) => ({ ...screen, owner: design })),
    pictures,
    ...(result.live?.kind === 'browser' ? { previewUrl: result.live.url } : {}),
    ...(result.shots.length === 0 && (result.noScreen || result.shotsLeft || result.live) ? { unavailable: showingText(result) } : {}),
    ...(notice ? { notice } : {}),
    paused,
    ...(paused && typeof s.payload.passes === 'number' ? { passes: s.payload.passes } : {}),
    finalPass,
    canApprove: s.buttons.some((b) => b.id === DESIGN_ANSWER.approve),
    looksRight: s.buttons.some((b) => b.id === DESIGN_ANSWER.approve) && unseenParts(s.payload).length === 0,
    ...(answer ? { answer } : {}),
    ...(answer && s.answeredAt ? { answeredAt: s.answeredAt } : {}),
    drawings,
    legacy: stored.length === 0,
    pass,
    designs: parts.filter((p) => !p.withdrawn).map((p) => ({ id: p.designerId, title: p.title, designer: p.designer || 'the designer', model: [p.model, p.machine ? `on ${p.machine}` : ''].filter(Boolean).join(' '), tokens: p.spend?.total ?? 0, spend: spendText(p.spend), ...(p.live?.kind === 'browser' ? { previewUrl: p.live.url } : p.live?.kind === 'widget' ? { widget: p.live.title } : {}) })),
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
    // By the drawing's key (how screens are kept), else, for a comment kept before that, by the name it was shown with.
    const key = (view.drawings.find((d) => d.id === c.screen) ?? view.drawings.find((d) => d.key === c.screen) ?? view.drawings.find((d) => d.name === c.screen) ?? view.drawings.find((d) => d.key === drawingKey(c.screen!)))?.key;
    if (!key) return null;
    revise[key] = revise[key] ? `${revise[key]}\n\n${c.body.trim()}` : c.body.trim();
  }
  const wholeNote = whole.join('\n\n');
  if (Object.values(revise).some((note) => note.length > DESIGN_NOTE_MAX) || wholeNote.length > DESIGN_NOTE_MAX) return null;
  const approve = view.drawings.filter((d) => !revise[d.key] && d.state === 'approved').map((d) => d.key);
  return JSON.stringify({ revise, ...(wholeNote ? { whole: wholeNote } : {}), approve });
}
