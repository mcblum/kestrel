// Where work in a plan can go from the page, by drag, by arrow key or by name, and the words between the boxes. Pure:
// a move is the change the server is asked for (@kestrel/factories `PlanChange`), and null is a place it cannot go.
import { ANOTHER_TRACK, boxesOf, trackName, type LaidBox, type LaidItem, type LaidTrack, type PlanChange, type PlanLayout } from '@kestrel/factories';

/** What is being moved. */
export type Moving = { box: string } | { item: string };
export type Move = Extract<PlanChange, { do: 'move' }>;
export type MoveKey = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';
export const isMoveKey = (key: string): key is MoveKey => key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight';

interface Spot {
  track: LaidTrack;
  trackAt: number;
  box: LaidBox;
  boxAt: number;
  item: LaidItem | null;
  itemAt: number;
}

export function spotOf(layout: PlanLayout, moving: Moving): Spot | null {
  for (const [trackAt, track] of layout.tracks.entries()) for (const [boxAt, box] of track.boxes.entries()) {
    const itemAt = 'item' in moving ? box.items.findIndex((i) => i.key === moving.item) : -1;
    if ('item' in moving ? itemAt >= 0 : box.id === moving.box) return { track, trackAt, box, boxAt, item: box.items[itemAt] ?? null, itemAt };
  }
  return null;
}

/** Its only item stands for the whole step: the page draws the two as one row. */
export const isAlone = (box: Pick<LaidBox, 'items'>): boolean => box.items.length === 1;
/** A step in a sentence, as the page shows it: its name, or its only item's number. */
const stepWords = (box: LaidBox): string => (isAlone(box) ? `#${box.items[0]!.number}` : `“${box.name}”`);
const LABEL_MAX = 60;
const short = (text: string): string => (text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1).trimEnd()}…` : text);

const change = (moving: Moving, to: Move['to']): Move => ({ do: 'move', ...moving, to });
const toTrack = (track: string, before?: LaidBox): Move['to'] => ({ track, ...(before ? { before: before.id } : {}) });

/** Whether it may move at all: started work stays where it is. */
export const canMove = (spot: Spot): boolean => (spot.item ? !spot.item.locked : !spot.box.started);

/** The change that puts it into a box, or null when it cannot go there or is there already. */
export function moveInto(layout: PlanLayout, moving: Moving, box: string, before?: string): Move | null {
  const from = spotOf(layout, moving);
  const into = boxesOf(layout).find((b) => b.id === box);
  if (!('item' in moving) || !from || !canMove(from) || !into || into.started || before === moving.item) return null;
  if (into.id === from.box.id) {
    const next = from.box.items[from.itemAt + 1];
    if (before === next?.key) return null;
  }
  return change(moving, { box, ...(before === undefined ? {} : { before }) });
}

/** The change that puts it into a track, before one of its boxes or last; null when it cannot go there or is there already. */
export function moveToTrack(layout: PlanLayout, moving: Moving, track: string, before?: string): Move | null {
  const from = spotOf(layout, moving);
  if (!from || !canMove(from)) return null;
  // An item alone in its box moves with the box.
  const whole = !from.item || isAlone(from.box);
  if (track === ANOTHER_TRACK) return whole && from.track.boxes.length === 1 ? null : change(moving, { track });
  const target = layout.tracks.find((t) => t.id === track);
  if (!target) return null;
  const next = before === undefined ? undefined : target.boxes.find((b) => b.id === before);
  if (before !== undefined && (!next || next.started)) return null;
  if (whole && target === from.track && (next === from.box || next === from.track.boxes[from.boxAt + 1])) return null;
  return change(moving, toTrack(track, next));
}

/** What an arrow key on its grip does. Up and down keep it in its track, left and right take it to the one beside. */
export function keyMove(layout: PlanLayout, moving: Moving, key: MoveKey): Move | null {
  const from = spotOf(layout, moving);
  if (!from || !canMove(from)) return null;
  const { track, trackAt, box, boxAt, item, itemAt } = from;
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const beside = layout.tracks[trackAt + (key === 'ArrowLeft' ? -1 : 1)];
    if (!beside) return key === 'ArrowRight' ? moveToTrack(layout, moving, ANOTHER_TRACK) : null;
    return change(moving, toTrack(beside.id, beside.boxes.slice(boxAt).find((b) => !b.started)));
  }
  const up = key === 'ArrowUp';
  if (!item) {
    const other = track.boxes[boxAt + (up ? -1 : 1)];
    if (!other || other.started) return null;
    return change(moving, toTrack(track.id, up ? other : track.boxes[boxAt + 2]));
  }
  const other = box.items[itemAt + (up ? -1 : 1)];
  if (other && !box.started) return change(moving, { box: box.id, ...(up ? { before: other.key } : box.items[itemAt + 2] ? { before: box.items[itemAt + 2]!.key } : {}) });
  const next = track.boxes[boxAt + (up ? -1 : 1)];
  // Two steps of one item each change places; an item joins a step of several.
  if (next && !next.started && isAlone(box) && isAlone(next)) return change(moving, toTrack(track.id, up ? next : track.boxes[boxAt + 2]));
  if (next && !next.started) return change(moving, { box: next.id, ...(up || !next.items[0] ? {} : { before: next.items[0].key }) });
  // Past the last box of the track: a box of its own after it.
  return !up && !next && box.items.length > 1 ? change(moving, toTrack(track.id)) : null;
}

export interface PlaceChoice {
  value: string;
  label: string;
  /** Null: where it is now. */
  move: Move | null;
}

/** Every place a box can go, the one it is in among them. */
export function boxPlaces(layout: PlanLayout, box: LaidBox): PlaceChoice[] {
  const out = layout.tracks.flatMap((track) => {
    const others = track.boxes.filter((b) => b.id !== box.id);
    const own = track.boxes.findIndex((b) => b.id === box.id);
    return Array.from({ length: others.length + 1 }, (_, at): PlaceChoice | null => {
      const next = others[at];
      const here = own === at;
      const move = here ? null : moveToTrack(layout, { box: box.id }, track.id, next?.id);
      return here || move ? { value: `${track.id}/${at}`, label: `${trackName(track)} · Step ${at + 1}`, move } : null;
    }).flatMap((c) => c ?? []);
  });
  const alone = moveToTrack(layout, { box: box.id }, ANOTHER_TRACK);
  return alone ? [...out, { value: ANOTHER_TRACK, label: 'A new track', move: alone }] : out;
}

/** The boxes an item can join, and where it can stand on its own. */
export function itemPlaces(layout: PlanLayout, item: string): PlaceChoice[] {
  const from = spotOf(layout, { item });
  if (!from) return [];
  const into = boxesOf(layout).filter((b) => b.id !== from.box.id).map((b): PlaceChoice => ({ value: `box/${b.id}`, label: `With ${stepWords(b)}${isAlone(b) ? ` ${short(b.items[0]!.text)}` : ''}`, move: moveInto(layout, { item }, b.id) }));
  const own = layout.tracks.map((t): PlaceChoice => ({ value: `track/${t.id}`, label: `On its own, last in ${trackName(t)}`, move: moveToTrack(layout, { item }, t.id) }));
  return [...into, ...own, { value: ANOTHER_TRACK, label: 'On its own, in a new track', move: moveToTrack(layout, { item }, ANOTHER_TRACK) }].filter((c) => c.move);
}

/** Where a moved box or item is now, for a screen reader. */
export function placeWords(layout: PlanLayout, moving: Moving): string {
  const at = spotOf(layout, moving);
  if (!at) return '';
  if (!at.item) return `${at.box.name}, ${trackName(at.track)}, step ${at.boxAt + 1} of ${at.track.boxes.length}`;
  if (isAlone(at.box)) return `${at.item.text}, ${trackName(at.track)}, step ${at.boxAt + 1} of ${at.track.boxes.length}`;
  return `${at.item.text}, in ${at.box.name}, ${trackName(at.track)}, item ${at.itemAt + 1} of ${at.box.items.length}`;
}

export interface Wait {
  item: LaidItem;
  on: LaidItem;
  why: string;
  /** Where the other one is; null in the same box. */
  at: { box: LaidBox; track: LaidTrack } | null;
}

/** What a box's items wait for, by the reason the review gave, without what the user waived. */
export function waitsOf(layout: PlanLayout, box: LaidBox): Wait[] {
  return box.items.flatMap((item) => item.needs.flatMap((need): Wait[] => {
    if (need.waived) return [];
    const at = spotOf(layout, { item: need.key });
    return at?.item ? [{ item, on: at.item, why: need.why, at: at.box === box ? null : { box: at.box, track: at.track } }] : [];
  }));
}

export interface Bridge {
  text: string;
  /** The whole of it, for a tooltip, when the text is short for more. */
  more?: string;
}

const waitWords = (w: Wait): string => `#${w.item.number} waits for #${w.on.number} ${w.on.text}: ${w.why}`;

/** The lines over a box: why it follows the one above, then what it waits for in other tracks. */
export function bridgesOf(layout: PlanLayout, track: LaidTrack, box: LaidBox): Bridge[] {
  const above = track.boxes[track.boxes.indexOf(box) - 1];
  const waits = waitsOf(layout, box).filter((w) => w.at);
  const out: Bridge[] = [];
  if (above) {
    const own = waits.filter((w) => w.at!.box === above);
    const free = above.items.some((i) => !i.checked) && above.items.every((i) => i.checked || box.skip?.includes(i.key));
    const more = isAlone(above) ? { more: above.items[0]!.text } : {};
    out.push(free ? { text: `Does not wait for ${stepWords(above)}`, ...more } : own.length ? { text: own[0]!.why, more: own.map(waitWords).join('\n') } : { text: `After ${stepWords(above)}`, ...more });
  }
  for (const w of waits) if (w.at!.track !== track && !w.on.checked) out.push({ text: `Waits for #${w.on.number} in ${trackName(w.at!.track)}`, more: waitWords(w) });
  return out;
}

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const list = (parts: readonly string[]): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/** What confirming would do: how many sessions and requests, what is the user's, what stays for later. */
export function startWords(layout: PlanLayout): string {
  const chosen = boxesOf(layout).flatMap((b) => (b.items.some((i) => !i.locked && i.pick === 'on') ? [b] : []));
  const by = (doer: LaidBox['by']) => chosen.filter((b) => b.by === doer);
  const starts = [...(by('session').length ? [count(by('session').length, 'session')] : []), ...(by('factory').length ? [count(by('factory').length, 'factory request')] : [])];
  const yours = by('you').flatMap((b) => b.items.filter((i) => !i.locked && i.pick === 'on')).length;
  const later = laterItems(layout).length;
  return [
    chosen.length ? (starts.length ? `On confirmation, Kestrel starts ${list(starts)}, each in its turn.` : 'On confirmation, Kestrel starts no session.') : 'Select the work to start.',
    ...(yours ? [`${count(yours, 'item')} for you.`] : []), ...(later ? [`${later} saved for later.`] : []),
  ].join(' ');
}

/** Items the user left for later. */
export const laterItems = (layout: PlanLayout): LaidItem[] => boxesOf(layout).flatMap((b) => b.items.filter((i) => !i.locked && i.pick === 'off'));
/** Items chosen and not confirmed yet: what Start confirms. */
export const chosenItems = (layout: PlanLayout): LaidItem[] => boxesOf(layout).flatMap((b) => b.items.filter((i) => !i.locked && i.pick === 'on'));

/** What the page finds a box's or an item's grip by, to keep the focus on it over a move. */
export const gripId = (moving: Moving): string => ('item' in moving ? `item:${moving.item}` : `box:${moving.box}`);
