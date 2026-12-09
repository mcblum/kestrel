import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, type ReactNode, type MouseEvent as ReactMouseEvent } from 'react';
import { SelectAll } from './SelectAll.tsx';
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

export function ListingControls({ selection, children }: { selection: Selection; children: ReactNode }) {
  const { visible, selected, selectShown } = selection;
  return <div className="inbox-selection review-queue-selection">
    <SelectAll label="Select all shown" selection={{ keys: visible, state: !selected.length ? 'none' : selected.length === visible.length ? 'all' : 'some' }} onChange={selectShown} />
    <span role="status">{selected.length} selected</span>
    {children}
  </div>;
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
