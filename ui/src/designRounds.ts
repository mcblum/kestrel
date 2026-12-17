// What a design review across rounds decides (design/design-review-rounds, Matt's "Looks right", 2026-12-16), apart
// from how it is drawn: each screen's status, the open and approved groups, the next screen to look at, which decision
// is the primary one, and whether the batch can be sent. The docked card and the full-screen review both read these, so
// they never disagree. Pure, so the rules are tested apart from the card.
import { commentScope, type DesignComment } from './designComments.ts';
import type { DesignCardDrawing } from './designCard.ts';

/** What a screen row says: decided, a note waiting to go, redrawn after a note, or still to be looked at. */
export type ScreenStatus = 'Approved' | 'Draft' | 'Revised' | 'Waiting';

type Drawing = Pick<DesignCardDrawing, 'name' | 'state'>;

/**
 * Whether a screen has an unsent comment of its own. On a card of one screen (`lone`) a comment on the whole design is
 * that screen's note too, as the server reads it (`readDecisions`): there is nothing else for it to be about.
 */
export const drafted = (drawing: Pick<Drawing, 'name'>, comments: readonly DesignComment[], lone = false): boolean => comments.some((c) => c.screen === drawing.name || (lone && c.screen === null));

export function screenStatus(drawing: Drawing, comments: readonly DesignComment[], lone = false): ScreenStatus {
  if (drawing.state === 'approved') return 'Approved';
  if (drafted(drawing, comments, lone)) return 'Draft';
  return drawing.state === 'revised' ? 'Revised' : 'Waiting';
}

/** The screens still open first, then those approved, each in the card's order. */
export function screenGroups<D extends Drawing>(drawings: readonly D[]): { open: D[]; approved: D[] } {
  return { open: drawings.filter((d) => d.state !== 'approved'), approved: drawings.filter((d) => d.state === 'approved') };
}

/** Open screens with neither an approval nor a note of their own: what holds a send-back. */
export function undecided<D extends Drawing>(drawings: readonly D[], comments: readonly DesignComment[]): D[] {
  return drawings.filter((d) => d.state !== 'approved' && !drafted(d, comments, drawings.length === 1));
}

/** The screen to show after `current` is decided: the next undecided one after it, else any undecided, else any open one but it. */
export function nextOpen<D extends Drawing>(drawings: readonly D[], current: string, comments: readonly DesignComment[]): D | undefined {
  const at = drawings.findIndex((d) => d.name === current);
  const after = [...drawings.slice(at + 1), ...drawings.slice(0, Math.max(at, 0))];
  const lone = drawings.length === 1;
  return after.find((d) => d.state !== 'approved' && !drafted(d, comments, lone)) ?? after.find((d) => d.state !== 'approved');
}

/** The one primary decision the footer offers for the screen on show. */
export type PrimaryAction = 'view-latest' | 'approve-screen' | 'next-open' | 'send-back' | 'looks-right';

export interface PrimaryInput {
  drawings: readonly Drawing[];
  /** The screen on show. */
  current: Drawing | undefined;
  /** An earlier version of it is on show. */
  earlier: boolean;
  comments: readonly DesignComment[];
}

/**
 * Showing an earlier version: back to the latest. Else an open screen not yet decided: approve it (on a card of one
 * screen that is "Looks right" itself). Else another screen still undecided: go to it. Else unsent comments: send them
 * back. Else every screen approved: Looks right.
 */
export function primaryAction(p: PrimaryInput): PrimaryAction {
  if (p.earlier) return 'view-latest';
  const single = p.drawings.length <= 1;
  if (p.current && p.current.state !== 'approved' && !drafted(p.current, p.comments, p.drawings.length === 1)) return single ? 'looks-right' : 'approve-screen';
  if (undecided(p.drawings, p.comments).length) return 'next-open';
  if (p.comments.length) return 'send-back';
  return 'looks-right';
}

/** The scopes with unsent comments, each once, in the order first written: a screen's name, or the whole design. */
export const unsentScopes = (comments: readonly DesignComment[]): string[] => [...new Set(comments.map(commentScope))];

/** "3 open · 9 approved". */
export function progressText(drawings: readonly Drawing[]): string {
  const { open, approved } = screenGroups(drawings);
  return `${open.length} open · ${approved.length} approved`;
}

/** The version on show: the one kept when it is still in the history, else the latest. */
export function versionShown(passes: readonly number[], kept: number | null): number | undefined {
  return kept !== null && passes.includes(kept) ? kept : passes.at(-1);
}
