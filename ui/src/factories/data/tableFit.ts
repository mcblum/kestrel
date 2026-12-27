// How the table of records spends a wide page: how many fields it shows and how much of the width each and the ids get.
// It goes by what the whole collection holds (StorePageView's facts), never by the rows drawn, so paging and searching
// leave the columns where they are. A narrower page is the stylesheet's (factory-data.css).
import type { StorePageView } from '@kestrel/factories';

/** From here on the width is shared out here. */
export const WIDE_PX = 900;
/** Fields shown at any width; the stylesheet hides them one by one as the page narrows. */
const ALWAYS = 4;
/** The checkbox, when it changed, and whether it synced. */
const CHECK_PX = 34;
const CHANGED_PX = 88;
const SYNC_PX = 104;
/** The least width of a field with short values, and of one with long texts. */
const FIELD_PX = 125;
const LONG_FIELD_PX = 250;
/** An id's letter, and the padding and chevron beside it. */
const LETTER_PX = 7.6;
const ID_ROOM_PX = 40;

export interface TableFit { columns: readonly string[]; /** Widths in pixels; none on a narrower page. */ id?: number; fields?: readonly number[] }

export function tableFit(width: number, { columns, long, unsynced, idChars }: Pick<StorePageView, 'columns' | 'long' | 'unsynced' | 'idChars'>): TableFit {
  if (width < WIDE_PX) return { columns: columns.slice(0, ALWAYS) };
  const oneLine = Math.max(130, Math.ceil(idChars * LETTER_PX) + ID_ROOM_PX);
  // On one line when that leaves the most of the page to what the records hold; else it wraps.
  const id = oneLine <= width * 0.4 ? oneLine : Math.max(230, Math.round(width * 0.25));
  const room = width - CHECK_PX - CHANGED_PX - (unsynced ? SYNC_PX : 0) - id;
  const least = (path: string) => (long.includes(path) ? LONG_FIELD_PX : FIELD_PX);
  let used = 0;
  // In their order, up to the first that does not fit: a later, narrower field never jumps ahead of it.
  const cut = columns.findIndex((path) => (used += least(path)) > room);
  const shown = columns.slice(0, Math.max(ALWAYS, cut < 0 ? columns.length : cut));
  const all = shown.reduce((sum, path) => sum + least(path), 0);
  return { columns: shown, id, fields: shown.map((path) => Math.floor((room * least(path)) / all)) };
}
