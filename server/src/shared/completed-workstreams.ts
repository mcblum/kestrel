// The completed workstreams the sidebar's WORKSTREAMS section lists while they are shown (Matt, 2026-11-29: "we should
// page on the phone and desktop both"). They come a page at a time, most recent first as they are given; a "Show
// more" row at the end brings in the next page in place. A completed workstream that holds the session in the tab in
// front (or whose page is open) is listed wherever it falls, as CODE REVIEWS keeps the open request (`withinLimit`).
// Open workstreams are never paged. Pure, shared with the UI.
import { withinLimit } from '@kestrel/agent-contract/shared/review-requests';

/**
 * How many completed workstreams one page lists. Ten, as the phone's sidebar pages them (Matt, 2026-11-29): five, what
 * CODE REVIEWS and TICKETS list before Show more, took forty clicks to get through two hundred.
 */
export const COMPLETED_PAGE = 10;

export interface CompletedListed<T> {
  /** The ones listed, in the order given. */
  shown: T[];
  /** How many are not listed yet: the count on the Show more row, none when every one is. */
  left: number;
}

/**
 * The completed workstreams listed when `pages` pages of them are shown: the first `pages × COMPLETED_PAGE` of `done`
 * (most recent first, as given), and any that `keep` says must be in sight, in their place, without taking a slot.
 */
export function completedListed<T>(done: readonly T[], pages: number, keep: (workstream: T) => boolean): CompletedListed<T> {
  const capped = withinLimit(done, Math.max(1, Math.floor(pages)) * COMPLETED_PAGE, keep);
  return { shown: capped.shown, left: capped.hidden };
}
