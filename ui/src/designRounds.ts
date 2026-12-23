// What a design review across rounds decides (design/design-review-rounds, Matt's "Looks right", 2026-12-16; its
// comments as signed off in design/review-comments/revision, 2026-12-20), apart from how it is drawn: each screen's
// status, the open and approved groups, the screen Next open screen goes to, and the footer's buttons. Commenting decides
// nothing by itself: a screen is approved (with its comments, for the session that builds on the design) or asked to be
// revised (its comments the designer's note when the review is sent back). The docked card and the full-screen review
// both read these, so they never disagree. Pure, so the rules are tested apart from the card.
import { DESIGN_NOTE_MAX } from '@kestrel/agent-contract/reviews';
import type { DesignCardDrawing } from './designCard.ts';

/** What a screen row says: decided, asked to be revised, redrawn after a note, or still to be looked at. */
export type ScreenStatus = 'Approved' | 'Revision requested' | 'Revised' | 'Waiting';

type Drawing = Pick<DesignCardDrawing, 'key' | 'name' | 'state'>;

export function screenStatus(drawing: Drawing, marked: readonly string[]): ScreenStatus {
  if (drawing.state === 'approved') return 'Approved';
  if (marked.includes(drawing.key)) return 'Revision requested';
  return drawing.state === 'revised' ? 'Revised' : 'Waiting';
}

/** The screens still open first, then those approved, each in the card's order. */
export function screenGroups<D extends Pick<Drawing, 'state'>>(drawings: readonly D[]): { open: D[]; approved: D[] } {
  return { open: drawings.filter((d) => d.state !== 'approved'), approved: drawings.filter((d) => d.state === 'approved') };
}

/** The revision requests that still count: on an open screen of the card (approving one, anywhere, ends its request). */
export const liveMarks = (drawings: readonly Drawing[], marked: readonly string[]): string[] =>
  drawings.filter((d) => d.state !== 'approved' && marked.includes(d.key)).map((d) => d.key);

/**
 * The screen Next open screen shows: the next open one after `current` not asked to be revised, else any open one but
 * it, else the open one itself (an earlier version of it on show); undefined once none is open.
 */
export function nextOpen<D extends Drawing>(drawings: readonly D[], current: string, marked: readonly string[]): D | undefined {
  const at = drawings.findIndex((d) => d.key === current);
  const after = [...drawings.slice(at + 1), ...drawings.slice(0, Math.max(at, 0))].filter((d) => d.state !== 'approved');
  return after.find((d) => !marked.includes(d.key)) ?? after[0] ?? drawings.find((d) => d.key === current && d.state !== 'approved');
}

/** The footer's one primary decision for the screen on show. */
export type PrimaryAction = 'view-latest' | 'approve-screen' | 'ask-revision' | 'next-open' | 'send-back' | 'looks-right';

export interface FooterInput {
  drawings: readonly Drawing[];
  /** The screen on show. */
  current: Drawing | undefined;
  /** An earlier version of it is on show. */
  earlier: boolean;
  /** It has comments posted on it (on the card, or the person's own not yet sent). */
  commented: boolean;
  /** The screens asked to be revised, by drawing key. */
  marked: readonly string[];
}

export interface FooterPlan {
  primary: PrimaryAction;
  /** "Approve with comments" beside Ask for revision, on an open screen with comments. */
  approveWithComments: boolean;
  /** Undo the decision on show: Reopen screen, or Undo revision request. */
  undo: 'reopen' | 'undo-revision' | null;
  /** The secondary Next open screen, while a screen is open; disabled when the one open is the version on show. */
  next: { key: string; disabled: boolean } | null;
  /** How many screens a send-back would ask to be revised. */
  revisions: number;
}

/**
 * An earlier version on show: back to the latest. An open screen with comments: Ask for revision, Approve with comments
 * beside it; without, Approve screen (on a card of one screen, Looks right itself). A decided screen: its undo, then the
 * next open screen while one is undecided, else Send back while any is asked to be revised, else Looks right. Next open
 * screen stays beside them while any screen is open.
 */
export function footerPlan(p: FooterInput): FooterPlan {
  const marked = liveMarks(p.drawings, p.marked);
  const undecided = p.drawings.filter((d) => d.state !== 'approved' && !marked.includes(d.key));
  const current = p.current;
  const decided = !!current && (current.state === 'approved' || marked.includes(current.key));
  const single = p.drawings.length <= 1;
  const following = current && !single ? nextOpen(p.drawings, current.key, marked) : undefined;
  const nextPrimary = !p.earlier && decided && undecided.length > 0;
  const next = following && !nextPrimary ? { key: following.key, disabled: following.key === current?.key && !p.earlier } : null;
  const base = { next, revisions: marked.length, approveWithComments: false, undo: null } as const;
  if (p.earlier || !current) return { ...base, primary: 'view-latest' };
  if (decided) return { ...base, undo: current.state === 'approved' ? 'reopen' : 'undo-revision', primary: nextPrimary ? 'next-open' : marked.length ? 'send-back' : 'looks-right' };
  if (p.commented) return { ...base, approveWithComments: true, primary: 'ask-revision' };
  return { ...base, primary: single ? 'looks-right' : 'approve-screen' };
}

/** A design's screens in the list: the design's stable id (titles can repeat), its title, and its screens in arrival order. */
export interface DesignGroup<D> {
  id: string | undefined;
  design: string | undefined;
  drawings: D[];
}

/**
 * The screens by design, in the order the designs first appear (a review of several designs, Matt 2026-12-21), keyed by
 * the design's id (`designId`, else its title) so two designs of one title stay apart: one group, unnamed, when every
 * screen is of one design. Approved screens keep their place in their group (design/review-screens, 2026-12-21).
 */
export function byDesign<D extends { design?: string; designId?: string }>(drawings: readonly D[]): DesignGroup<D>[] {
  const groups: DesignGroup<D>[] = [];
  for (const d of drawings) {
    const id = d.designId ?? d.design;
    const group = groups.find((g) => g.id === id);
    if (group) group.drawings.push(d);
    else groups.push({ id, design: d.design, drawings: [d] });
  }
  return groups;
}

/** What a screen's row says of it, short enough for one line beside its name whatever is decided on it. */
const STATUS_LABEL: Record<ScreenStatus, string> = { Waiting: 'Open', Approved: 'Approved', Revised: 'Revised', 'Revision requested': 'To revise' };
export const statusLabel = (status: ScreenStatus): string => STATUS_LABEL[status];

/** The list's heading: "5 screens", "1 screen". */
export const screenCount = (n: number): string => `${n} ${n === 1 ? 'screen' : 'screens'}`;

/** A card of one screen has no list: the credit line says it, "1 screen · Open" (design/review-screens). */
export function soloProgress(drawing: Pick<Drawing, 'key' | 'name' | 'state'> | undefined, marked: readonly string[]): string | undefined {
  return drawing ? `${screenCount(1)} · ${statusLabel(screenStatus(drawing, marked))}` : undefined;
}

/** How many of a group's screens are still open (Revised counts as open). */
export const openIn = (drawings: readonly Pick<Drawing, 'state'>[]): number => drawings.filter((d) => d.state !== 'approved').length;

/** "3 open · 9 approved". */
export function progressText(drawings: readonly Pick<Drawing, 'state'>[]): string {
  const { open, approved } = screenGroups(drawings);
  return `${open.length} open · ${approved.length} approved`;
}

/** The version on show: the one kept when it is still in the history, else the latest. */
export function versionShown(passes: readonly number[], kept: number | null): number | undefined {
  return kept !== null && passes.includes(kept) ? kept : passes.at(-1);
}

/**
 * A choice kept for a review (the screen, the version on show), stamped with the review it was made in (an open card's
 * draft id): it holds across renewals while the person works (Matt, 2026-12-20: "keep my place"), and a pass raised
 * after an answer, a new draft, opens on what changed.
 */
export const stampKept = (card: string | undefined, value: string): string => (value && card ? `${card}|${value}` : value);

/** A kept choice, if it was made on this card ('' otherwise); as kept when the card has no identity (the preview page). */
export function keptOnCard(stored: string, card: string | undefined): string {
  if (!card) return stored;
  const at = stored.indexOf('|');
  return at > 0 && stored.slice(0, at) === card ? stored.slice(at + 1) : '';
}

/** The screen a card opens on when none was picked on it: the first revised (what changed after a note), else the first open, else the first. */
export function openingScreen<D extends Pick<Drawing, 'state'>>(drawings: readonly D[]): D | undefined {
  return drawings.find((d) => d.state === 'revised') ?? drawings.find((d) => d.state !== 'approved') ?? drawings[0];
}

export interface ShownInput {
  /** The card's screens, by name, in its order. */
  names: readonly string[];
  drawings: readonly (Pick<Drawing, 'name' | 'state'> & { versions: readonly { pass: number }[] })[];
  /** What is kept for the design (`${stateKey}.screen` and `.version`), stamped with the review it was picked in. */
  keptScreen: string;
  keptVersion: string;
  /** The review on show (an open card's draft id): choices made in another review do not carry over. */
  card?: string;
}

/**
 * What the docked card and full screen show, by one rule: the screen and version picked in this review (kept across
 * renewals); else the newest version of the first screen that changed (`openingScreen`).
 */
export function cardShown(p: ShownInput): { index: number; pass: number | undefined } {
  const screen = keptOnCard(p.keptScreen, p.card);
  const picked = screen ? p.names.indexOf(screen) : -1;
  const opening = openingScreen(p.drawings.filter((d) => p.names.includes(d.name)));
  const index = picked >= 0 ? picked : Math.max(0, opening ? p.names.indexOf(opening.name) : 0);
  const name = p.names[index];
  const drawing = p.drawings.find((d) => d.name === name);
  // A version is kept with its screen (`versionKept`): one picked on another screen is not this one's.
  const version = keptOnCard(p.keptVersion, p.card);
  const at = version.lastIndexOf('@');
  const pass = at > 0 && version.slice(0, at) === name && /^\d+$/.test(version.slice(at + 1)) ? Number(version.slice(at + 1)) : null;
  return { index, pass: versionShown(drawing?.versions.map((v) => v.pass) ?? [], pass) };
}

/** The version picked on a screen of a card, as `cardShown` reads it back; '' to go back to the newest. */
export const versionKept = (card: string | undefined, screen: string, pass: number | null): string => (pass === null ? '' : stampKept(card, `${screen}@${pass}`));

/** What the card says while a screen's comments are too long to go as one note (approved or sent back), or null. */
export function screenCommentsTooLong(name: string, bodies: readonly string[]): string | null {
  const over = bodies.join('\n\n').length - DESIGN_NOTE_MAX;
  return over > 0 ? `Your comments on “${name}” are ${over.toLocaleString('en-US')} ${over === 1 ? 'character' : 'characters'} over the ${DESIGN_NOTE_MAX.toLocaleString('en-US')} one screen can carry. Shorten or remove one.` : null;
}

/** The receipt's line: "3 screens · 1 comment". */
export function receiptText(screens: number, comments: number): string {
  return `${screens} ${screens === 1 ? 'screen' : 'screens'} · ${comments} ${comments === 1 ? 'comment' : 'comments'}`;
}
