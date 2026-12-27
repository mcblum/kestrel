import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, type ReactNode, type MouseEvent as ReactMouseEvent } from 'react';
import { SelectAll } from './SelectAll.tsx';
import { InboxSearch } from './InboxList.tsx';
import { changeListingSelection, isSelectionSurface } from '../selection.ts';

export function useListingSelection(visible: readonly string[], storageKey?: string) {
  const [{ picked }, dispatch] = useReducer(changeListingSelection, storageKey, key => {
    let saved: unknown;
    try {
      if (key) saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    } catch { /* Storage may be unavailable. */ }
    return { picked: new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []), anchor: null };
  });
  useEffect(() => {
    try {
      if (storageKey) localStorage.setItem(storageKey, JSON.stringify([...picked]));
    } catch { /* Selection still works in memory. */ }
  }, [storageKey, picked]);
  const keys = useRef(visible);
  useLayoutEffect(() => {
    keys.current = visible;
    if (!storageKey) dispatch({ type: 'visible', keys: visible });
  }, [visible, storageKey]);
  const selected = visible.filter(key => picked.has(key));
  const toggle = useCallback((key: string, checked: boolean, range: boolean) => {
    dispatch({ type: 'row', keys: keys.current, key, checked, range });
  }, []);
  function selectShown(keys: readonly string[], checked: boolean) {
    dispatch({ type: 'all', keys, checked });
  }
  return { visible, picked, selected, toggle, selectShown };
}

type Selection = ReturnType<typeof useListingSelection>;
export type RowSelection = { checked: boolean; toggle: Selection['toggle'] };

/** Search as the bar holds it: wide, between the count and the action; narrow, on its own row above the bar. */
export type ListingSearch = { label: string; value: string; onChange: (value: string) => void };

/**
 * The one bulk selection bar of a listing (Code reviews is the precedent): Select all aligned over the row
 * checkboxes, the quiet count, then whatever the page puts after it, its ListingActionButton last. A listing
 * with no filter toolbar of its own passes its search here (the Sessions search drawing,
 * design/session-search): it stays in the same element whatever the width, so typing, focus and the query
 * survive the change, and it stays when nothing matches.
 *
 * A listing that can draw less than it holds says what Select all covers (`scoped`): its label beside the unticked box,
 * then how many are picked of how many are shown. One whose selection reaches past the rows drawn gives `picked`, how
 * many are selected in all.
 */
export function ListingControls({ selection, search, label = 'Select all shown', scoped = false, picked, children }: { selection: Selection; search?: ListingSearch; label?: string; scoped?: boolean; picked?: number; children: ReactNode }) {
  const { visible, selected, selectShown } = selection;
  const chosen = picked ?? selected.length;
  const count = !scoped ? `${chosen} selected`
    : chosen ? `${chosen.toLocaleString()} selected · ${visible.length} shown`
    : visible.length ? label : '0 selected';
  const bar = <div className={`inbox-selection review-queue-selection listing-bar${search ? ' with-search' : ''}`}>
    <SelectAll label={label} selection={{ keys: visible, state: !selected.length ? 'none' : selected.length === visible.length ? 'all' : 'some' }} onChange={selectShown} />
    <span role="status" className="listing-count">{count}</span>
    {search && <span className="inbox-toolbar listing-search" role="group" aria-label={search.label}><InboxSearch {...search} /></span>}
    {children}
  </div>;
  return search ? <div className="listing-controls">{bar}</div> : bar;
}

export function rowClick(event: ReactMouseEvent, key: string, { checked, toggle }: RowSelection) {
  if (event.target instanceof Element && isSelectionSurface(event.target)) {
    toggle(key, !checked, event.shiftKey);
  }
}

export function ListingCheckbox({ id, label, checked, toggle }: RowSelection & { id: string; label: string }) {
  return <input className="listing-check" type="checkbox" aria-label={`Select ${label}`} checked={checked} onClick={event => event.stopPropagation()} onChange={event => toggle(id, event.target.checked, event.nativeEvent instanceof MouseEvent && event.nativeEvent.shiftKey)} />;
}

export function rangeClick(event: ReactMouseEvent, key: string, toggle: RowSelection['toggle']) {
  if (event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    toggle(key, true, true);
  }
}
