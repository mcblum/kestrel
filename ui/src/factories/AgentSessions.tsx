// An agent's Sessions tab: the sessions it really ran (Session.ranBy) and those that teach it (Session.teaches), newest first by the one recency rule, each with
// where it stands, the version of the instructions it was given, and when it last did something. A row opens the session.
import { memo } from 'react';
import { ChevronRight, MessageSquare } from 'lucide-react';
import type { SessionView } from '@kestrel/agent-contract/core';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import { dotClass, statusText } from '../labels.ts';
import { openSession, opener } from '../route.ts';
import { isRunningForAgent, useAgentSessions } from './agentSessions.ts';

const when = (at: number): string => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

const SessionRow = memo(function SessionRow({ session }: { session: SessionView }) {
  return <button type="button" className="agent-run-columns agent-run-link" {...opener((newTab) => openSession(session.id, newTab))}>
    <span className="agent-run-title"><MessageSquare size={16} aria-hidden />{session.title}</span>
    <span className="agent-run-status"><span className={`status-dot ${dotClass(session)}`} aria-hidden />{statusText(session)}</span><span>{session.ranBy ? `v${session.ranBy.version}` : session.teaches ? 'Teaching' : '—'}</span><span>{when(activityAt(session))}</span><ChevronRight size={14} aria-hidden />
  </button>;
});

export function AgentSessions({ agentId }: { agentId: string }) {
  const sessions = useAgentSessions(agentId);
  const running = sessions.filter((session) => isRunningForAgent(session, agentId));
  const history = sessions.filter((session) => !isRunningForAgent(session, agentId));
  return <section aria-label="Recent sessions">
    <div className="agent-section"><h2>Recent sessions</h2></div>
    {sessions.length ? <div className="agent-run-list">
      <div className="agent-run-columns agent-run-labels" aria-hidden="true"><span>Session</span><span>Outcome</span><span>Version</span><span>When</span></div>
      {[...running, ...history].map((s) => <SessionRow key={s.id} session={s} />)}
    </div> : <p className="muted">This agent’s sessions will appear here after its first part.</p>}
  </section>;
}
