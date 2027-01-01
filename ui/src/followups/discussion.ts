// Which question's sidebar is open beside the page (docs/designs/followup-decisions.md, "The sidebar"), remembered per
// account, and how one is asked for. The sidebar itself is the one every conversation has (asides.ts); here it has no
// conversation to stand beside, so the window is its host: for the Followups tab and for the pinned followup alike.
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import type { Session } from '@kestrel/agent-contract/core';
import { decisionAsideKey, decisionRev, privateAsideKey, type FollowupItem, type FollowupRow } from '@kestrel/factories';
import { act, call } from '../store.ts';
import { useRemembered } from '../factories/remembered.ts';
import { startingControls, tabsView } from '../tabsStore.ts';
import { DraftTab } from '../unsaved.ts';

export interface Discussion {
  asideId: string;
  /** The question's own key, which a sidebar made again with another agent keeps. */
  asideKey: string;
  /** The followup the question is in; null where an earlier Kestrel remembered it. */
  list: string | null;
}

export interface DiscussionHost {
  /** The one on show. */
  open: Discussion | null;
  /** `from`: the control it was opened with, which gets the focus back. */
  show(discussion: Discussion, from: HTMLElement): void;
}

export const DiscussionContext = createContext<DiscussionHost | null>(null);
export const useDiscussionHost = (): DiscussionHost | null => useContext(DiscussionContext);

export function parseDiscussion(saved: string): Discussion | null {
  const [asideId, asideKey, list] = saved.split('\n');
  return asideId && asideKey ? { asideId, asideKey, list: list || null } : null;
}

/** The one opened last, whether or not its question is on show now. */
export function useDiscussion(): { kept: Discussion | null; keep: (discussion: Discussion) => void; close: () => void } {
  const [saved, save] = useRemembered('followups.discussion', '');
  const kept = useMemo(() => parseDiscussion(saved), [saved]);
  const keep = useCallback(({ asideId, asideKey, list }: Discussion) => save([asideId, asideKey, list ?? ''].join('\n')), [save]);
  const close = useCallback(() => save(''), [save]);
  return { kept, keep, close };
}

let tabs = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
const count = (by: 1 | -1) => {
  tabs += by;
  listeners.forEach((listener) => listener());
};

/** Says that every list is on show here (the Followups tab), while this is drawn in a tab in front. */
export function useShowsLists(): void {
  const { parked } = useContext(DraftTab);
  useLayoutEffect(() => {
    if (parked) return;
    count(1);
    return () => count(-1);
  }, [parked]);
}
export const useListsShown = (): boolean => useSyncExternalStore(subscribe, () => tabs > 0);

/** The newest sidebar about this question, on whichever computer it is. */
export function asideOfQuestion(sessions: readonly Session[], followup: string, item: FollowupItem): Session | null {
  const key = decisionAsideKey(followup, item);
  return sessions.filter((s) => s.aside?.key === key || s.aside?.key === privateAsideKey(key)).reduce<Session | null>((newest, s) => (!newest || s.createdAt > newest.createdAt ? s : newest), null);
}

/** The sidebar about this question: the one there is, or a new one. Null when refused (the reason is shown by `act`). */
export async function discussQuestion(row: Pick<FollowupRow, 'id'>, item: FollowupItem): Promise<Session | null> {
  const { agent } = startingControls(tabsView());
  const made = await act(() => call<{ session: Session }>('/api/followups/discuss', { method: 'POST', body: JSON.stringify({ id: row.id, key: item.key, rev: decisionRev(item), agent }) }));
  return made && typeof made === 'object' && 'session' in made ? made.session : null;
}
