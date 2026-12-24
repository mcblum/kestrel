// Settings that are typed and then saved (presets and roles, environment, scripts, saved actions,
// limits): each editor registers its draft here, and one Save bar per screen saves or discards
// them together (components/SaveBar.tsx). Leaving a screen with a changed draft asks first
// (`guardLeave`, used by every way a tab's page changes, tabsStore.ts). Not server data: only what
// the user has typed and not saved yet, held by the editor that owns it.
import type { WorkspaceSide } from '@kestrel/agent-contract/sidebar';
import { WorkspaceSideContext } from './workspaceSide.ts';
import { createContext, useContext, useEffect, useId, useRef, useSyncExternalStore, type RefObject } from 'react';

export interface SaveAction {
  label: string;
  busy: string;
}

export interface Draft {
  /** What it is, for the leave warning: "Models & roles". */
  what: string;
  changed: boolean;
  /** Why it cannot be saved as it is, or null. */
  problem: string | null;
  /** This draft can still be discarded, but its destination cannot take a save right now. */
  blocked?: boolean;
  /** What saving does besides storing it, as the button reads and while it runs; left out for a plain save. */
  action?: SaveAction;
  /** Why the last try did not save it. It can be tried again, so nothing is disabled. */
  failure?: string | null;
  /** The editor keeps this draft when its page closes. */
  persistent?: boolean;
  /** True when it was stored. */
  save: () => Promise<boolean>;
  /** Navigate after the successful save has been cleared. */
  saved?: () => void;
  /** Back to what is stored. */
  discard: () => void;
}

export const DraftTab = createContext<{ tab: string | null; parked: boolean }>({ tab: null, parked: false });
type DraftScope = WorkspaceSide | 'all' | { tab: string } | { pane: WorkspaceSide };

interface Entry extends Draft {
  side: WorkspaceSide;
  tab: string | null;
  parked: boolean;
  /** An element inside the editor: a draft in a section that is not shown does not count for the bar. */
  anchor: RefObject<HTMLElement | null>;
}

export interface DraftsView {
  drafts: readonly Entry[];
  scope: DraftScope;
  /** The way out that is waiting on the user's answer; null when nobody is leaving. */
  leaving: (() => void) | null;
}

let view: DraftsView = { drafts: [], scope: 'all', leaving: null };
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const emit = (next: Partial<DraftsView> = {}): void => {
  view = { scope: view.scope, drafts: [...entries.values()], leaving: view.leaving, ...next };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

export const useDrafts = (): DraftsView => useSyncExternalStore(subscribe, () => view);
// Only the transition into or out of needing a mounted editor matters to a tab body.
export function useKeepTabMounted(tab: string): boolean {
  return useSyncExternalStore(subscribe, () => view.drafts.some(d => d.tab === tab && d.changed && !d.persistent));
}

// A parked tab still owns its drafts. Only closing that tab, joining its pane or
// leaving the window should consult them.
export function inScope(d: Entry, scope: DraftScope): boolean {
  if (scope === 'all') return true;
  if (typeof scope === 'object') return 'tab' in scope ? d.tab === scope.tab : d.side === scope.pane;
  return d.side === scope && !d.parked;
}

const changedDrafts = (scope: DraftScope = 'all', leaving = false): Entry[] => [...entries.values()].filter(d => d.changed && (!leaving || !d.persistent) && inScope(d, scope));

/** Register an editor's draft while it is on the page. The returned ref goes on an element inside the editor. */
export function useDraft(draft: Draft): RefObject<HTMLSpanElement | null> {
  const side = useContext(WorkspaceSideContext);
  const { tab, parked } = useContext(DraftTab);
  const key = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const before = entries.get(key);
    entries.set(key, { ...draft, side, tab, parked, anchor });
    // The functions are new each render; only what the bar draws is news.
    if (!before || before.side !== side || before.parked !== parked || before.persistent !== draft.persistent || before.changed !== draft.changed || before.problem !== draft.problem || before.blocked !== draft.blocked || before.action?.label !== draft.action?.label || before.failure !== draft.failure || before.what !== draft.what) emit();
  });
  useEffect(() => () => {
    entries.delete(key);
    emit();
  }, [key]);
  return anchor;
}

/** The drafts a Save bar speaks for: those of its pane whose editor is in view. Another section's wait for their own bar. */
export const shownDrafts = (drafts: readonly Entry[], side: WorkspaceSide): Entry[] => drafts.filter(d => inScope(d, side) && d.anchor.current?.offsetParent != null);

/** A draft as its editor last left it: a list drawn earlier may hold what it was then. Undefined once its editor is gone. */
const live = (draft: Entry): Entry | undefined => [...entries.values()].find(d => d.anchor === draft.anchor);

/** Save the changed drafts, only the ones `shown` when given. False when one could not be saved (it has a problem, or the server refused). */
export async function saveDrafts(scope: DraftScope, leaving = false, shown?: readonly Entry[]): Promise<boolean> {
  for (const asked of changedDrafts(scope, leaving).filter(d => !shown || shown.some(s => s.anchor === d.anchor))) {
    // As it is when its turn comes: it may have been edited, discarded or taken off the page while the one before it was saving.
    const draft = live(asked);
    if (!draft?.changed) continue;
    if (draft.blocked || draft.problem !== null || !(await draft.save())) return false;
    if (draft.saved) {
      const current = [...entries.values()].find((entry) => entry.anchor === draft.anchor);
      if (current) current.changed = false;
      emit();
      draft.saved();
    }
  }
  return true;
}

export function discardDrafts(drafts: readonly Entry[]): void {
  for (const shown of drafts) {
    const draft = live(shown);
    if (draft?.changed) draft.discard();
  }
}

/** Do `go`, which takes the user off the page in front: at once when nothing is unsaved, else after they answer. */
export function guardLeave(go: () => void, scope: DraftScope): void {
  if (changedDrafts(scope, true).length === 0) return go();
  emit({ leaving: go, scope });
}

/** The user's answer to the leave warning. */
export const leave = {
  stay: (): void => emit({ leaving: null }),
  discard(): void {
    const go = view.leaving;
    for (const entry of changedDrafts(view.scope, true)) entry.discard();
    // The drafts are still registered until their editors re-render; they must not stop this way out.
    for (const entry of changedDrafts(view.scope, true)) entry.changed = false;
    emit({ leaving: null });
    go?.();
  },
  async save(): Promise<void> {
    const go = view.leaving;
    const saved = await saveDrafts(view.scope, true);
    if (saved) for (const entry of changedDrafts(view.scope, true)) entry.changed = false;
    emit({ leaving: null });
    if (saved) go?.();
  },
};

// Closing the window or reloading the page loses a draft too. A browser asks in its own words; the
// desktop app asks in a dialog of its own (app/main.mjs, `will-prevent-unload`).
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (event) => {
    if (changedDrafts('all', true).length === 0) return;
    event.preventDefault();
    event.returnValue = '';
  });
}
