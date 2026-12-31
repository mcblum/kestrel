// Which question's sidebar the Followups tab has open beside its lists (docs/designs/followup-decisions.md, "The
// sidebar"), remembered per account, and how one is asked for. The sidebar itself is the one every conversation has
// (asides.ts); here it has no conversation to stand beside, so the tab is its host.
import { createContext, useCallback, useContext, useMemo } from 'react';
import type { Session } from '@kestrel/agent-contract/core';
import { decisionAsideKey, decisionRev, privateAsideKey, type FollowupItem, type FollowupRow } from '@kestrel/factories';
import { act, call } from '../store.ts';
import { useRemembered } from '../factories/remembered.ts';
import { startingControls, tabsView } from '../tabsStore.ts';

export interface Discussion {
  asideId: string;
  /** The question's own key, which a sidebar made again with another agent keeps. */
  asideKey: string;
}

export interface DiscussionHost {
  open: Discussion | null;
  show(asideId: string, asideKey: string): void;
}

export const DiscussionContext = createContext<DiscussionHost | null>(null);
export const useDiscussionHost = (): DiscussionHost | null => useContext(DiscussionContext);

function parsed(saved: string): Discussion | null {
  const [asideId, asideKey] = saved.split('\n');
  return asideId && asideKey ? { asideId, asideKey } : null;
}

export function useDiscussion(): { host: DiscussionHost; close: () => void } {
  const [saved, save] = useRemembered('followups.discussion', '');
  const show = useCallback((asideId: string, asideKey: string) => save(`${asideId}\n${asideKey}`), [save]);
  const close = useCallback(() => save(''), [save]);
  const host = useMemo(() => ({ open: parsed(saved), show }), [saved, show]);
  return { host, close };
}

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
