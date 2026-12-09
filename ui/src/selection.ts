export function updateSelection(picked: ReadonlySet<string>, keys: readonly string[], checked: boolean): ReadonlySet<string> {
  const next = new Set(picked);
  for (const key of keys) checked ? next.add(key) : next.delete(key);
  return next;
}

/** Inclusive range in the displayed order. A missing or filtered-out anchor starts a new range. */
export function selectionRange(keys: readonly string[], anchor: string | null, key: string): string[] {
  const from = anchor === null ? -1 : keys.indexOf(anchor);
  const to = keys.indexOf(key);
  if (from < 0 || to < 0) return [key];
  return keys.slice(Math.min(from, to), Math.max(from, to) + 1);
}

export interface ListingSelectionState {
  picked: ReadonlySet<string>;
  anchor: string | null;
}

type SelectionChange =
  | { type: 'visible'; keys: readonly string[] }
  | { type: 'all'; keys: readonly string[]; checked: boolean }
  | { type: 'row'; keys: readonly string[]; key: string; checked: boolean; range: boolean };

export function changeListingSelection(state: ListingSelectionState, change: SelectionChange): ListingSelectionState {
  if (change.type === 'visible') {
    const shown = new Set(change.keys);
    const anchor = state.anchor && shown.has(state.anchor) ? state.anchor : null;
    if (anchor === state.anchor && [...state.picked].every(key => shown.has(key))) return state;
    return { anchor, picked: new Set([...state.picked].filter(key => shown.has(key))) };
  }
  if (change.type === 'all') return { anchor: null, picked: updateSelection(state.picked, change.keys, change.checked) };
  const keys = change.range ? selectionRange(change.keys, state.anchor, change.key) : [change.key];
  return { anchor: change.key, picked: updateSelection(state.picked, keys, change.range || change.checked) };
}

/** Buttons, links and checkboxes in a selectable row handle their own clicks. */
export function isSelectionSurface(target: Pick<Element, 'closest'>): boolean {
  return !target.closest('button, input, a, label, [role="button"]');
}
