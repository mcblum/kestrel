import { useSyncExternalStore } from 'react';
import { accountStorageKey } from './account-storage.ts';

const listeners = new Set<() => void>();
const fallback = new Map<string, boolean>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function saveCardMinimized(id: string, minimized: boolean) {
  const key = accountStorageKey(id);
  try {
    localStorage.setItem(key, minimized ? '1' : '0');
    fallback.delete(key);
  } catch {
    fallback.set(key, minimized);
  }
  for (const listener of listeners) listener();
}

export function useCardMinimized(id: string, initial = false) {
  const key = accountStorageKey(id);
  const minimized = useSyncExternalStore(subscribe, () => {
    if (fallback.has(key)) return fallback.get(key)!;
    try {
      const value = localStorage.getItem(key);
      return value === null ? initial : value === '1';
    } catch { return initial; }
  });
  return [minimized, (small: boolean) => saveCardMinimized(id, small)] as const;
}
