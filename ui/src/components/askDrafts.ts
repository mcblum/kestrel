// A workflow card's draft held through the store's `drafts` (gateDraft.ts says what is kept and when it goes): read and
// written by the card wherever it is drawn, removed when it is answered, and swept when the runs change.
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { accountStorageKey } from '../account-storage.ts';
import { drafts, useApp } from '../store.ts';
import { ASK_DRAFT_PREFIX, LEGACY_GATE_PREFIX, readStoredAskDraft, staleAskDrafts, storedAskDraft, type Draft } from './gateDraft.ts';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';

const NO_RUNS: readonly Run[] = [];

/** The card's draft (`initial` until something is kept), whether one is kept, and how to change it. */
export function useAskDraft(id: string, initial: Draft): { values: Draft; kept: boolean; set: (values: Draft) => void } {
  const text = useSyncExternalStore(useCallback((listener: () => void) => drafts.subscribe(id, listener), [id]), () => drafts.get(id), () => drafts.get(id));
  const stored = readStoredAskDraft(text);
  const set = useCallback((values: Draft) => drafts.set(id, storedAskDraft(values, Date.now())), [id]);
  return { values: stored?.values ?? initial, kept: stored !== null, set };
}

/** The card was answered: its draft goes. */
export const clearAskDraft = (id: string): void => drafts.set(id, '');

/** Remove the factories' remembered gate drafts the plain card left behind. */
function sweepLegacy(): void {
  try {
    const prefix = accountStorageKey(LEGACY_GATE_PREFIX);
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Storage unavailable: nothing was kept.
  }
}

/** Sweep the drafts of cards no longer asked, whenever the runs change; and the plain card's, once. */
export function useAskDraftSweep(): void {
  const runs = useApp((s) => s.workflows?.runs ?? NO_RUNS);
  const loaded = useApp((s) => s.workflows !== null && s.workflows !== undefined);
  useEffect(() => sweepLegacy(), []);
  useEffect(() => {
    if (!loaded) return;
    const stale = staleAskDrafts(drafts.ids(ASK_DRAFT_PREFIX), runs, (id) => readStoredAskDraft(drafts.get(id)), Date.now());
    for (const id of stale) drafts.set(id, '');
  }, [runs, loaded]);
}
