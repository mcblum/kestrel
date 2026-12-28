// One design review per conversation (Matt, 2026-12-21: "It should just be one design review. If new things are added,
// they just go into the existing review as pending reviewable items."). A conversation shows at most one open design
// card. A pass of any designer whose card would be raised there joins it: its screens are added, and every other
// designer's screens are carried as they stood. The card stays ONE stored suggestion, so the desk, another computer and a
// phone all see one review.
//
// The payload of a review of several designs keeps the fields a card of one design has, read as the FIRST designer's
// (so whatever reads a single card still reads it), and adds:
// - `designers`: one part per designer (`DesignPart`): who drew it, its model and spend, its pass and `through`, the
//   computer it ran on, and whether it is on its final pass;
// - `designer` on each drawing and screenshot: whose it is;
// - drawing keys of every designer but the first scoped by its id (`key#designerId`), so two designs may both have a
//   screen of one name.
// A card of one design has none of these and is read and answered exactly as before. Pure and browser-safe.
import type { Suggestion } from '../core/suggestions.ts';
import { DESIGN_REVIEW_SHOTS_BUDGET, decisionsOfPayload, designAnswerRefusal, drawingsOfPayload, passOfPayload, sanitizeDesignResult, withinShots, type DesignDrawing, type DesignResult, type DesignShot, type DrawingDecision } from './design-review.ts';

/** As many designs as one review holds. */

/** One designer's part of a review: its facts as a card of its own carried them. */
export interface DesignPart extends Omit<DesignResult, 'shots'> {
  /** Which pass of this designer's work the card shows. */
  pass: number;
  /** Its redraws are used up: its screens can only be approved or talked through. */
  finalPass?: true;
  /** Its starter already heard the approval (a Looks right that reached only some starters, the card open again). */
  signed?: true;
  /** Its designer's session is gone: it holds nothing back. */
  withdrawn?: true;
  /**
   * When this design's pass was raised (ms): carried unchanged when another design joins, so what the user did since
   * (a message typed in its starter) is weighed against its own pass, not the card it now stands on. Absent on a card of
   * one design, whose own time is the card's.
   */
  raisedAt?: number;
}

/** One designer's work on a review, as a card of its own would hold it: keys its own, nothing tagged. */
export interface DesignSlice {
  part: DesignPart;
  drawings: DesignDrawing[];
  shots: DesignShot[];
  /** The decisions the review was sent back with on this designer's drawings, by its own keys. */
  decisions: Record<string, DrawingDecision>;
}

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});

function partOf(raw: unknown): DesignPart | null {
  const v = obj(raw);
  const result = sanitizeDesignResult({ ...v, shots: [] });
  if (!result) return null;
  const { shots: _shots, ...rest } = result;
  const raisedAt = typeof v.raisedAt === 'number' && Number.isFinite(v.raisedAt) && v.raisedAt > 0 ? Math.floor(v.raisedAt) : 0;
  return { ...rest, pass: passOfPayload(v), ...(v.finalPass === true ? { finalPass: true as const } : {}), ...(v.signed === true ? { signed: true as const } : {}), ...(v.withdrawn === true ? { withdrawn: true as const } : {}), ...(raisedAt ? { raisedAt } : {}) };
}

/** Whether a card is a review of several designs. */
export const isMultiDesign = (payload: Record<string, unknown>): boolean => Array.isArray(payload.designers) && payload.designers.length > 1;

/**
 * The designers of a review, the first first: its `designers`, or for a card of one design, that design (its pass and
 * final pass read from the card). [] when it names no designer.
 */
export function partsOfPayload(payload: Record<string, unknown>): DesignPart[] {
  if (Array.isArray(payload.designers) && payload.designers.length > 0) {
    const seen = new Set<string>();
    return payload.designers.map(partOf).filter((p): p is DesignPart => {
      if (!p || seen.has(p.designerId)) return false;
      seen.add(p.designerId);
      return true;
    });
  }
  const one = partOf(payload);
  if (!one) return [];
  // Its approval already delivered (`signed`) stays with it when a review comes down to this one design.
  const { withdrawn: _withdrawn, ...part } = one;
  return [{ ...part, pass: passOfPayload(payload), ...(payload.finalPass === true ? { finalPass: true as const } : {}) }];
}

/** The designers a card is about, the first first. */
export const designerIdsOf = (payload: Record<string, unknown>): string[] => partsOfPayload(payload).map((p) => p.designerId);

/** Whether a card shows this designer's work. */
export const hasDesigner = (payload: Record<string, unknown>, designerId: string): boolean => designerIdsOf(payload).includes(designerId);

const primaryOf = (payload: Record<string, unknown>): string => (typeof payload.designerId === 'string' ? payload.designerId : '');

/** Whose a drawing or screenshot of a card is: its own tag, else the card's (first) designer. */
export const ownerOf = (item: { designer?: string }, payload: Record<string, unknown>): string => item.designer ?? primaryOf(payload);

/** A drawing's key on the card of its design alone: a scoped one (`key#designerId`) without its scope. */
export function localKey(d: Pick<DesignDrawing, 'key' | 'designer'>): string {
  const scope = d.designer ? `#${d.designer}` : '';
  return scope && d.key.endsWith(scope) ? d.key.slice(0, -scope.length) : d.key;
}

/** A drawing's key on a review: the first designer's as they are, every other designer's scoped by its id. */
export const scopedKey = (key: string, designerId: string, first: boolean): string => (first ? key : `${key}#${designerId}`);

const untagged = <T extends { designer?: string }>({ designer: _designer, ...rest }: T): Omit<T, 'designer'> => rest;

/** One designer's work on a card, as a card of its own would hold it; null when the card does not show that designer. */
export function sliceOf(payload: Record<string, unknown>, designerId: string): DesignSlice | null {
  const part = partsOfPayload(payload).find((p) => p.designerId === designerId);
  if (!part) return null;
  const mine = drawingsOfPayload(payload.drawings).filter((d) => ownerOf(d, payload) === designerId);
  const decided = decisionsOfPayload(payload.decisions);
  const decisions: Record<string, DrawingDecision> = {};
  for (const d of mine) if (decided[d.key]) decisions[localKey(d)] = decided[d.key]!;
  const shots = (sanitizeDesignResult(payload)?.shots ?? []).filter((s) => ownerOf(s, payload) === designerId).map(untagged);
  return { part, drawings: mine.map((d) => ({ ...untagged(d), key: localKey(d) })), shots, decisions };
}

/** Every designer's work on a card, the first first. */
export const slicesOf = (payload: Record<string, unknown>): DesignSlice[] => partsOfPayload(payload).flatMap((p) => sliceOf(payload, p.designerId) ?? []);

/** A part as the fields a card of its design alone carries. */
function resultOf(part: DesignPart, shots: DesignShot[]): DesignResult {
  const { pass: _pass, finalPass: _finalPass, signed: _signed, withdrawn: _withdrawn, raisedAt: _raisedAt, ...result } = part;
  return { ...result, shots };
}

/**
 * Each design within `DESIGN_SHOTS_MAX` screenshots of its own (`withinShots`: its approved drawings go first, never a
 * drawing without its pictures). A design's pictures never push out another's.
 */
const withinCap = (slices: readonly DesignSlice[]): DesignSlice[] => slices.map((slice) => ({ ...slice, ...withinShots(slice.drawings, slice.shots) }));

/**
 * The review within `DESIGN_REVIEW_SHOTS_BUDGET` screenshots, by the designs whose approval was already delivered
 * (`signed`) only: the oldest first gives up its pictures, then its drawings, its part kept as it is. A design still to
 * decide is never touched, so a large review of pending work stays whole.
 */
function withinBudget(slices: readonly DesignSlice[]): DesignSlice[] {
  let total = slices.reduce((n, s) => n + s.shots.length, 0);
  const out = [...slices];
  for (let i = 0; i < out.length && total > DESIGN_REVIEW_SHOTS_BUDGET; i++) {
    const slice = out[i]!;
    if (!slice.part.signed || (slice.shots.length === 0 && slice.drawings.length === 0)) continue;
    total -= slice.shots.length;
    out[i] = { ...slice, shots: [], drawings: [] };
  }
  return out;
}

/** Whether a design has something to see on the card: a screenshot or a live preview. The one rule for the server and the window. */
export const shows = (slice: Pick<DesignSlice, 'shots'> & { part: Pick<DesignPart, 'live'> }): boolean => slice.shots.length > 0 || !!slice.part.live;

/**
 * The card's payload (without `kind` and `draft`) for these designers' work, the first first, those withdrawn left out.
 * One design: the card of that design alone, as cards always were. Several: the first's fields, every part in
 * `designers`, each drawing and screenshot tagged with its designer, and every key but the first designer's scoped.
 * Null when no design is left.
 */
export function mergedPayload(slices: readonly DesignSlice[]): Record<string, unknown> | null {
  const live = withinBudget(withinCap(slices.filter((s) => !s.part.withdrawn)));
  const first = live[0];
  if (!first) return null;
  if (live.length === 1) {
    return { ...resultOf(first.part, first.shots), pass: first.part.pass, ...(first.drawings.length ? { drawings: first.drawings } : {}), ...(first.part.finalPass ? { finalPass: true } : {}), ...(first.part.raisedAt ? { raisedAt: first.part.raisedAt } : {}), ...(first.part.signed ? { signed: true } : {}) };
  }
  const drawings = live.flatMap((s, i) => s.drawings.map((d) => ({ ...d, key: scopedKey(d.key, s.part.designerId, i === 0), designer: s.part.designerId })));
  const shots = live.flatMap((s) => s.shots.map((shot) => ({ ...shot, designer: s.part.designerId })));
  return {
    ...resultOf(first.part, shots),
    pass: first.part.pass,
    designers: live.map((s) => s.part),
    ...(drawings.length ? { drawings } : {}),
    ...(live.every((s) => s.part.finalPass) ? { finalPass: true } : {}),
  };
}

/** A card with one designer's work taken off it (its session gone), the rest as they stood; null when none is left. */
export function withoutDesigner(payload: Record<string, unknown>, designerId: string): Record<string, unknown> | null {
  const left = slicesOf(payload).filter((s) => s.part.designerId !== designerId);
  const merged = mergedPayload(left);
  if (!merged) return null;
  // Everything a design's work sets is worked out again from what is left, never kept from the card it was on: the
  // screens, the decisions (under the keys the rest now has), and the first design's own facts on a card of one.
  const { designers: _designers, drawings: _drawings, finalPass: _finalPass, decisions: _decisions, signed: _signed, raisedAt: _raisedAt, ...kept } = payload;
  const alive = left.filter((s) => !s.part.withdrawn);
  const decisions = Object.fromEntries(alive.flatMap((s, i) => Object.entries(s.decisions).map(([key, d]) => [alive.length > 1 ? scopedKey(key, s.part.designerId, i === 0) : key, d])));
  return { ...kept, ...merged, ...(Object.keys(decisions).length ? { decisions } : {}) };
}

/**
 * A card a newer review supersedes (renewed, or put away and carried on), as it is kept: its facts as they were (the
 * designers and each part, the draft id, `raisedAt`, `signed` and every answer field the gate and the next pass read),
 * without its screenshots and drawings, which the newer card carries. A review written whole on every renewal would
 * otherwise grow its conversation by a whole review each time (Matt, 2026-12-21).
 */
export function supersededPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const { drawings: _drawings, decisions: _decisions, ...kept } = payload;
  return { ...kept, shots: [], ...(Array.isArray(payload.designers) ? { designers: partsOfPayload(payload) } : {}) };
}

/** The card with these parts changed (signed, withdrawn), everything else as it was. */
export function withParts(payload: Record<string, unknown>, change: (part: DesignPart) => DesignPart): Record<string, unknown> {
  return { ...payload, designers: partsOfPayload(payload).map(change) };
}

/**
 * How many screenshots of a card's designs could not be brought to this computer, beside those it shows; '' when none
 * are missing. A card with no screenshot at all says that itself (`noShotReason`), so its own design is not said twice.
 */
export function missingShotsText(payload: Record<string, unknown>): string {
  const shown = Array.isArray(payload.shots) && payload.shots.length > 0;
  const parts = partsOfPayload(payload).filter((p) => !p.withdrawn);
  return parts.filter((p, i) => p.shotsLeft && (shown || i > 0)).map((p) => (parts.length === 1 ? `${p.shotsLeft} more could not be brought here.` : `${p.shotsLeft} more of “${p.title}” could not be brought here.`)).join(' ');
}

/** The title of a review: its design's, or for several, the first's "and n more". */
export function reviewTitle(parts: readonly Pick<DesignPart, 'title'>[]): string {
  const first = parts[0]?.title ?? 'Design';
  return parts.length > 1 ? `${first} and ${parts.length - 1} more` : first;
}

/** The ids a card's payload lists (`unheard`, `undelivered`), made safe. */
export function idsOfPayload(raw: unknown): string[] {
  return (Array.isArray(raw) ? raw : []).filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200);
}

/** The notes a review of several designs was sent back with, by designer, made safe. */
export function notesOfPayload(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, note] of Object.entries(obj(raw))) if (typeof note === 'string' && note.trim()) out[id.slice(0, 200)] = note.slice(0, 16_000);
  return out;
}

/**
 * The designers of a review whose work it has nothing to show of (no screenshot, no live preview): none of them can be
 * signed off from the card, as a card of its own could not be.
 */
export function unseenParts(payload: Record<string, unknown>): DesignPart[] {
  if (!isMultiDesign(payload)) return [];
  return slicesOf(payload).filter((s) => !s.part.withdrawn && !s.part.signed && !shows(s)).map((s) => s.part);
}

/**
 * Why an answer cannot be given on a design card, or null: `designAnswerRefusal`, and on a review of several designs,
 * "Looks right" waits while one of them has nothing to show here.
 */
export function reviewAnswerRefusal(card: Pick<Suggestion, 'payload' | 'buttons'>, answer: string, note?: string, from: { phone?: boolean } = {}): string | null {
  const refused = designAnswerRefusal(card, answer, note, from);
  if (refused || answer !== 'approve') return refused;
  const unseen = unseenParts(card.payload);
  return unseen.length ? `Nothing of ${unseen.map((p) => `“${p.title}”`).join(', ')} could be shown here, so it cannot be signed off from this card: open its designer’s session to see it, or send the review back.` : null;
}
