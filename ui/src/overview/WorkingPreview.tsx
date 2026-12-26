// Working on the Overview dashboard: a small map from each computer of the account to what runs on it now. Every branch
// ends at its session.
import { Laptop, Monitor, Server } from 'lucide-react';
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { statusOf } from '@kestrel/agent-contract/core';
import { byComputer } from '@kestrel/navigation';
import { AGENT_LABEL, projectName, statusText } from '../labels.ts';
import { useMachineName } from '../machines.ts';
import { updateLine } from '../pages/SessionTable.tsx';
import { useApp } from '../store.ts';
import '../connectStore.ts';
import { sessionLink } from './previewParts.ts';

/** The branches are drawn in pixels down the rows, and stretched across to the dots by the stylesheet. */
const ROW = 46;
const REACH = 60;
/** How far above the middle of its own box a computer's icon has its centre, over its name, and a session's dot, beside the title. */
const RISE = 8;

function Branches({ count }: { count: number }) {
  const height = count * ROW;
  const from = height / 2 - RISE;
  const to = (i: number) => i * ROW + ROW / 2 - RISE;
  return (
    <svg className="overview-branches" style={{ height }} viewBox={`0 0 ${REACH} ${height}`} preserveAspectRatio="none" aria-hidden>
      {Array.from({ length: count }, (_, i) => <path key={i} d={`M 0 ${from} C ${REACH / 2} ${from} ${REACH / 2} ${to(i)} ${REACH} ${to(i)}`} />)}
    </svg>
  );
}

function Task({ session, workspace }: { session: SessionView; workspace: WorkspaceState }) {
  // One that finished while the user is on the section keeps its place, and says so.
  const working = statusOf(session) === 'working';
  const said = working ? updateLine(session) || AGENT_LABEL[session.agent] : statusText(session);
  const line = `${projectName(session, workspace.projects)} · ${said}`;
  return (
    <button type="button" className="overview-task" data-session={session.id} title={`${session.title} · ${line}`} {...sessionLink(session.id)}>
      <span className={working ? 'working-pulse' : 'status-dot idle'} aria-hidden />
      <strong>{session.title}</strong>
      <span className="overview-meta">{line}</span>
    </button>
  );
}

function Computer({ id, sessions, workspace }: { id: string | undefined; sessions: readonly SessionView[]; workspace: WorkspaceState }) {
  const elsewhere = useMachineName(id);
  const here = useApp((s) => s.connect?.computerName);
  const node = useApp((s) => id !== undefined && (s.connect?.devices ?? s.connectLastSeen?.devices)?.find((d) => d.id === id)?.kind === 'node');
  const name = elsewhere ?? here ?? 'This computer';
  const Icon = id === undefined ? Laptop : node ? Server : Monitor;
  return (
    <div className="overview-computer" role="group" aria-label={name}>
      <span className="overview-device" title={name}>
        <span className="overview-device-icon"><Icon aria-hidden /></span>
        <span className="overview-device-name">{name}</span>
      </span>
      <Branches count={sessions.length} />
      <div className="overview-tasks">{sessions.map((s) => <Task key={s.id} session={s} workspace={workspace} />)}</div>
    </div>
  );
}

export function WorkingPreview({ sessions, workspace }: { sessions: readonly SessionView[]; workspace: WorkspaceState }) {
  return (
    <div className="overview-map">
      {byComputer(sessions).map(({ computer, sessions: rows }) => <Computer key={computer ?? ''} id={computer} sessions={rows} workspace={workspace} />)}
    </div>
  );
}
