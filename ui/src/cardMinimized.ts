import { useSyncExternalStore } from 'react';
import { accountStorageKey } from './account-storage.ts';

const listeners = new Set<() => void>();
const fallback = new Map<string, string>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function saveCardSetting(id: string, value: string) {
  const key = accountStorageKey(id);
  try {
    localStorage.setItem(key, value);
    fallback.delete(key);
  } catch {
    fallback.set(key, value);
  }
  for (const listener of listeners) listener();
}

/** A card setting as it stands now, for an action taken outside the card that owns it. */
export function readCardSetting(id: string, initial: string): string {
  const key = accountStorageKey(id);
  const value = fallback.get(key);
  if (value !== undefined) return value;
  try {
    return localStorage.getItem(key) ?? initial;
  } catch { return initial; }
}

export function useCardSetting(id: string, initial: string) {
  const read = () => readCardSetting(id, initial);
  return useSyncExternalStore(subscribe, read, read);
}

export function saveCardMinimized(id: string, minimized: boolean) {
  saveCardSetting(id, minimized ? '1' : '0');
}

export function useCardMinimized(id: string, initial = false) {
  return [useCardSetting(id, initial ? '1' : '0') === '1', (small: boolean) => saveCardMinimized(id, small)] as const;
}

/** Keep a summary dismissed while it only contains items the user has already put away. */
export function useCardDismissal(id: string, items: readonly string[]) {
  const key = id + '.dismissed';
  const dismissed = new Set(useCardSetting(key, '').split('\n'));
  return [items.every(item => dismissed.has(item)), () => saveCardSetting(key, items.join('\n'))] as const;
}
