// The pull request workflow card steps aside for the findings of its review (Matt, 2026-12-10: "since the adversarial
// review + pr workflow cards are so related, please minimize the pr workflow card when the 'Findings summary' card
// comes up, and when the user submits the findings, please restore the pr workflow card, as long as when the findings
// card launched the PR workflow card was maximized."). One record per message box says which findings card was last
// answered this way and whether submitting it brings the workflow card back. Resizing the workflow card by hand while
// the findings are up is the user's choice and stands: nothing is restored over it. Putting the findings away without
// submitting restores nothing. Several findings cards may take turns above one message box (the picker): the restore
// stays with the card that folded the workflow, whichever is in front. Kept with the card's other display choices
// (cardMinimized.ts).
import { readCardSetting, saveCardMinimized, saveCardSetting } from './cardMinimized.ts';

export interface FindingsLink {
  /** The findings cards already met here, newest last: each steps the workflow card aside once. */
  seen: readonly string[];
  /** The findings card that folded the workflow card, while submitting it still restores it; else null. */
  restore: string | null;
}

/** How many findings cards a message box remembers having met. */
export const FINDINGS_SEEN_MAX = 20;

/** A findings card came up: what to record, and whether the workflow card is minimized now. Null when this card was met before. */
export function findingsAppeared(link: FindingsLink | null, card: string, workflowMinimized: boolean): { link: FindingsLink; minimize: boolean } | null {
  if (link?.seen.includes(card)) return null;
  const seen = [...(link?.seen ?? []), card].slice(-FINDINGS_SEEN_MAX);
  // Found already folded, it folds nothing: the card that did fold the workflow keeps its restore.
  return { link: { seen, restore: workflowMinimized ? link?.restore ?? null : card }, minimize: !workflowMinimized };
}

/** The user resized the workflow card themselves: their choice stands when the findings are submitted. */
export function workflowResizedByHand(link: FindingsLink | null): FindingsLink | null {
  return link?.restore ? { ...link, restore: null } : link;
}

/** Whether submitting this findings card brings the workflow card back. */
export function restoresOnSubmit(link: FindingsLink | null, card: string): boolean {
  return !!link && link.restore === card;
}

/** The workflow card's minimized choice, by the session whose message box it sits above. */
export const workflowMinimizedKey = (sessionId: string) => `pr-workflows.${sessionId}.minimized`;
const linkKey = (sessionId: string) => `pr-workflows.${sessionId}.findings`;

function readLink(sessionId: string): FindingsLink | null {
  try {
    const saved = JSON.parse(readCardSetting(linkKey(sessionId), 'null'));
    return saved && Array.isArray(saved.seen) && saved.seen.every((card: unknown) => typeof card === 'string') && (saved.restore === null || typeof saved.restore === 'string')
      ? { seen: saved.seen, restore: saved.restore } : null;
  } catch { return null; }
}

const saveLink = (sessionId: string, link: FindingsLink) => saveCardSetting(linkKey(sessionId), JSON.stringify(link));

/** The findings card `card` is open above `sessionId`'s message box, beside its workflow card. */
export function findingsShown(sessionId: string, card: string): void {
  const next = findingsAppeared(readLink(sessionId), card, readCardSetting(workflowMinimizedKey(sessionId), '0') === '1');
  if (!next) return;
  saveLink(sessionId, next.link);
  if (next.minimize) saveCardMinimized(workflowMinimizedKey(sessionId), true);
}

/** The user minimized or restored the workflow card above `sessionId`'s message box. */
export function workflowResized(sessionId: string): void {
  const link = readLink(sessionId);
  const next = workflowResizedByHand(link);
  if (next && next !== link) saveLink(sessionId, next);
}

/** The findings of `card` were submitted from `sessionId`'s message box. */
export function findingsSubmitted(sessionId: string, card: string): void {
  const link = readLink(sessionId);
  if (!link || !restoresOnSubmit(link, card)) return;
  saveLink(sessionId, { ...link, restore: null });
  saveCardMinimized(workflowMinimizedKey(sessionId), false);
}
