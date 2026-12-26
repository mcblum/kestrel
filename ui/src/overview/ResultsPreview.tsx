// Unread and Recently done on the Overview dashboard: what a session finished with, in the agent's own words. A reply
// that cannot be read leaves the title and where it is from.
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { sessionDot, statusOf } from '@kestrel/agent-contract/core';
import { age, AGENT_LABEL, projectName, statusText } from '../labels.ts';
import { useApp } from '../store.ts';
import { useMachineName } from '../machines.ts';
import { sessionLink, useResultExcerpt } from './previewParts.ts';

/** How a session ended, where that is not simply finished. */
const ENDED_OTHERWISE = new Set(['interrupted', 'stopped']);

function Result({ session, workspace }: { session: SessionView; workspace: WorkspaceState }) {
  const excerpt = useResultExcerpt(session);
  const unread = useApp((s) => sessionDot(session, s.seen) === 'unread');
  const machine = useMachineName(session.runsOn);
  const source = [projectName(session, workspace.projects), AGENT_LABEL[session.agent], ...(ENDED_OTHERWISE.has(statusOf(session)) ? [statusText(session)] : [])].join(' · ');
  return (
    <button type="button" className="overview-result" data-session={session.id} title={machine ? `${session.title} · on ${machine}` : session.title} {...sessionLink(session.id)}>
      <span className="overview-source">
        {unread && <span className="status-dot green" role="img" aria-label="Unread" />}
        <span className="overview-source-name">{source}</span>
        <span>{age(session.updatedAt)}</span>
      </span>
      <strong>{session.title}</strong>
      {excerpt && <span className="overview-excerpt">{excerpt}</span>}
    </button>
  );
}

export function ResultsPreview({ sessions, workspace }: { sessions: readonly SessionView[]; workspace: WorkspaceState }) {
  return <div className="overview-results">{sessions.map((s) => <Result key={s.id} session={s} workspace={workspace} />)}</div>;
}
