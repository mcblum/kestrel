// What the user chose on the Factories pages (a tab, a filter, a fold, a lesson opened), remembered per account and
// page across navigation, reloads and restarts, as the app remembers a list's sort (CodeReviewsPage). Each choice
// keeps its default until the user makes one.
import { useCallback, useState } from 'react';
import { accountStorageKey } from '../account-storage.ts';

const PREFIX = 'kestrel.factories.';

function read(key: string, fallback: string, valid?: (value: string) => boolean): string {
  try {
    const saved = window.localStorage.getItem(accountStorageKey(PREFIX + key));
    return saved !== null && (!valid || valid(saved)) ? saved : fallback;
  } catch {
    return fallback;
  }
}

/** A remembered choice read once, outside a component. */
export const readChoice = (key: string, fallback = ''): string => read(key, fallback);

export function rememberChoice(key: string, value: string): void {
  try {
    window.localStorage.setItem(accountStorageKey(PREFIX + key), value);
  } catch { /* Storage is unavailable. */ }
}

/** A remembered choice under `key` (scoped to the account), with `fallback` until one is made. */
export function useRemembered(key: string, fallback: string, valid?: (value: string) => boolean): [string, (next: string) => void] {
  const [value, setValue] = useState(() => read(key, fallback, valid));
  const choose = useCallback((next: string) => {
    setValue(next);
    rememberChoice(key, next);
  }, [key]);
  return [value, choose];
}

/** The account-scoped key a listing's selection is kept under (useListingSelection). */
export const selectionKey = (page: string): string => accountStorageKey(`${PREFIX}${page}.selection`);
