// A factory editor's draft, kept in the store's drafts by factory and field (Change factory, Edit input): like a
// workflow definition, a change belongs to its editor even while another page or workspace tab is open. Untouched
// editors follow incoming versions: a draft made against another `base` is dropped.
import { useCallback, useSyncExternalStore } from 'react';
import { drafts } from '../store.ts';

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function useChangeDraft<T>(factory: string, field: string, stored: T, base: unknown): [T, (next: T | ((current: T) => T)) => void] {
  const key = `change-factory:${factory}:${field}`;
  const subscribe = useCallback((notify: () => void) => drafts.subscribe(key, notify), [key]);
  const raw = useSyncExternalStore(subscribe, () => drafts.get(key));
  const read = (text: string): T => {
    if (!text) return stored;
    try {
      const draft = JSON.parse(text);
      return same(draft.base, base) ? draft.value as T : stored;
    } catch { return stored; }
  };
  const value = read(raw);
  return [value, update => {
    // Reading a schedule can finish after another field has changed.
    const next = typeof update === 'function' ? (update as (current: T) => T)(read(drafts.get(key))) : update;
    drafts.set(key, same(next, stored) ? '' : JSON.stringify({ base, value: next }));
  }];
}
