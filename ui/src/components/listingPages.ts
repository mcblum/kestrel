// How a long listing is drawn a page at a time (docs/designs/listings.md): the one page size and the one hook.
import { useState } from 'react';

/** How many rows a long listing draws at first, and each Show more adds. */
export const LISTING_PAGE = 20;

/** The list itself; other names are parts of it with a Show more of their own (a lead's family). */
const WHOLE = '';

/**
 * How many times each Show more of a listing was used. `view` names what the listing shows (its filters, search and
 * sort): changing it starts again at the first page, and coming back to it does too.
 */
export function useListingPages(view = '') {
  const [state, setState] = useState<{ view: string; more: Readonly<Record<string, number>> }>({ view, more: {} });
  const current = state.view === view ? state : { view, more: {} };
  if (current !== state) setState(current);
  const opened = (part = WHOLE): number => current.more[part] ?? 0;
  return {
    /** Changes only when a Show more is used or the view changes. */
    more: current.more,
    opened,
    pages: opened() + 1,
    limit: (opened() + 1) * LISTING_PAGE,
    showMore: (part = WHOLE) => setState(s => ({ view, more: { ...s.more, [part]: (s.more[part] ?? 0) + 1 } })),
  };
}
