// How wide a collection's list is, and its place on the page, kept by the row it is at and not by the pixels above it:
// a page of another width draws its rows higher or lower, more fields or fewer.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** Narrower than this, a record's JSON and whether it synced go under its id rather than beside it. */
export const STACKED_PX = 480;
/** One record of the list, in the table or in the tree. */
const RECORD = 'tbody tr, .tree-record';
/** The page's width is followed in steps this wide, so dragging its edge does not draw the list at every pixel. */
const STEP_PX = 20;

const stepped = (node: HTMLElement) => Math.floor(node.clientWidth / STEP_PX) * STEP_PX;
const pageOf = (node: HTMLElement | null) => node?.closest<HTMLElement>('.page') ?? null;

/** Where the list stands: how far the page is scrolled, and the row at its top edge with how far below the edge it is. */
export interface Place { top: number; row?: { id: string; below: number } }

function placeOf(frame: HTMLElement): Place {
  const page = pageOf(frame);
  if (!page) return { top: 0 };
  const edge = page.getBoundingClientRect().top;
  const rows = frame.querySelectorAll<HTMLElement>(RECORD);
  const below = (at: number) => rows[at]!.getBoundingClientRect().top - edge;
  // Above its rows the page stays where it is.
  if (!rows.length || below(0) >= 0) return { top: page.scrollTop };
  let first = 0;
  let last = rows.length;
  while (last - first > 1) {
    const middle = (first + last) >> 1;
    if (below(middle) < 0) first = middle; else last = middle;
  }
  // The first whole row, or the one filling the page.
  const at = last < rows.length && below(last) < page.clientHeight ? last : first;
  const id = rows[at]!.querySelector<HTMLElement>('[data-record]')?.dataset.record;
  return { top: page.scrollTop, ...(id === undefined ? {} : { row: { id, below: below(at) } }) };
}

function goTo(frame: HTMLElement, { row }: Place) {
  const page = pageOf(frame);
  const link = row && frame.querySelector(`[data-record="${CSS.escape(row.id)}"]`);
  if (!page || !row || !link) return;
  const off = link.closest(RECORD)!.getBoundingClientRect().top - page.getBoundingClientRect().top - row.below;
  if (Math.abs(off) >= 1) page.scrollTop += off;
}

/** The list's width, as a page of ordinary width until it is measured; `place` and `restore` are for coming back to it. */
export function useListPlace(frame: RefObject<HTMLElement | null>): { width: number; place: () => Place; restore: (place: Place) => void } {
  const [width, setWidth] = useState(STACKED_PX);
  const drawn = useRef(width);
  const kept = useRef<Place>({ top: 0 });
  useEffect(() => {
    const node = frame.current;
    const page = pageOf(node);
    if (!node || !page || typeof ResizeObserver === 'undefined') return;
    // Until the rows are drawn for the width the page now has, a scroll is the browser's doing and no new place.
    const scrolled = () => { if (stepped(node) === drawn.current) kept.current = placeOf(node); };
    const observer = new ResizeObserver(() => {
      if (stepped(node) !== drawn.current) goTo(node, kept.current);
      setWidth(stepped(node));
    });
    observer.observe(node);
    page.addEventListener('scroll', scrolled, { passive: true });
    return () => { observer.disconnect(); page.removeEventListener('scroll', scrolled); };
  }, [frame]);
  useLayoutEffect(() => {
    drawn.current = width;
    if (frame.current) goTo(frame.current, kept.current);
  }, [frame, width]);
  return {
    width,
    place: useCallback(() => (frame.current ? placeOf(frame.current) : { top: 0 }), [frame]),
    restore: useCallback((place) => {
      const page = pageOf(frame.current);
      if (!page) return;
      page.scrollTop = place.top;
      goTo(frame.current!, place);
      kept.current = place;
    }, [frame]),
  };
}
