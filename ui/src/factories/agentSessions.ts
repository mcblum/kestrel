// The sessions an agent of the book ran, from each session's own record of it (Session.ranBy), and the sessions that
// teach it (Session.teaches), newest first by the one recency rule (shared/session-order.ts). Here and on other computers of the account alike: the workspace lists both.
import type { SessionView } from '@kestrel/agent-contract/model';
import { moreRecent, recencyOf } from '@kestrel/agent-contract/shared/session-order';
import { useMemo } from 'react';
import { useApp } from '../store.ts';

const NO_SESSIONS: readonly SessionView[] = [];

export const isRunningForAgent = (session: SessionView, agentId: string): boolean =>
  session.state === 'running' && session.ranBy?.id === agentId;

/** An agent's sessions, most recent first. */
export function useAgentSessions(agentId: string): readonly SessionView[] {
  const sessions = useApp((s) => s.workspace?.sessions ?? NO_SESSIONS);
  return useMemo(() => sessions.filter((s) => s.ranBy?.id === agentId || s.teaches === agentId).sort((a, b) => moreRecent(recencyOf(a), recencyOf(b))), [sessions, agentId]);
}
