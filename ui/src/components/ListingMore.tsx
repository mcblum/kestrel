import type { CSSProperties } from 'react';
import { flushSync } from 'react-dom';

interface ListingMoreProps {
  shown: number;
  total: number;
  /** How many the next page adds; 0 when there is none. */
  next: number;
  /** What the list leaves out for another reason than its pages. */
  note?: string;
  /** What more is shown of, for a screen reader where a page has several. */
  of?: string;
  onMore: () => void;
}

const FOCUSABLE = ':is(button, input, select, a[href]):not(:disabled, [tabindex="-1"])';

const ROW = ':is([role="row"], .inbox-row, .feed-post, .tree-record, .listing-table > tbody > tr)';

/**
 * Draws the next page, then puts the focus on the first row it brought: on that row's first control, or on the row
 * where it has none. The new rows come before the button (which goes with the last page), so Tab from there would pass
 * them by.
 */
function showAndFocus(onMore: () => void) {
  const before = new Set(document.querySelectorAll(ROW));
  flushSync(onMore);
  const row = [...document.querySelectorAll<HTMLElement>(ROW)].find(each => !before.has(each));
  if (!row) return;
  const control = row.querySelector<HTMLElement>(FOCUSABLE);
  if (!control) row.tabIndex = -1;
  (control ?? row).focus();
}

/** The end of a long listing: the next page's button, then how much is drawn. Nothing when all of it is. */
export function ListingMore({ shown, total, next, note, of, onMore }: ListingMoreProps) {
  const words = [shown < total && `${shown} of ${total} shown`, note].filter(Boolean).join(' · ');
  if (!next && !words) return null;
  const label = `Show ${next} more`;
  return <div className="listing-more">
    {next > 0 && <button type="button" className="link-button" aria-label={of && `${label} ${of}`} onClick={() => showAndFocus(onMore)}>{label}</button>}
    <span role="status">{words}</span>
  </div>;
}

/** The same under a branch of a table, on the branch's connector; it ends that branch. */
export function NestedListingMore(props: ListingMoreProps) {
  if (!props.next && !props.note && props.shown >= props.total) return null;
  return <div className="listing-more-row" role="row" aria-level={2}>
    <span className="table-guides" aria-hidden><span className="table-branch last" style={{ '--depth': 1 } as CSSProperties} /></span>
    <div role="cell"><ListingMore {...props} /></div>
  </div>;
}
