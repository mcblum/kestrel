// The small pieces a workflow's page draws again and again (design/factory-flow): a stage's icon by what it does, a
// run's status as a dot and its words, the version tag, and the back link above a stage or a run.
import { ArrowLeft, Bot, Cog, Factory, GitPullRequest, Hand, Terminal, Workflow } from 'lucide-react';
import { FLOW_STATUS_WORDS, type FlowStatus } from '@kestrel/server/run-live';
import type { StageIcon } from './workflowPageData.ts';

export function StageKindIcon({ icon, size = 14 }: { icon: StageIcon; size?: number }) {
  const Icon = icon === 'command' ? Terminal : icon === 'gate' ? Hand : icon === 'action' ? Cog : icon === 'workflow' ? Workflow : icon === 'request' ? Factory : icon === 'review' ? GitPullRequest : Bot;
  return <Icon size={size} aria-hidden />;
}

/** A status dot: amber waiting on you, red stopped, a ring for the rest. */
export function FlowStatusMark({ status }: { status: FlowStatus }) {
  return <span className="ff-status"><i className={status === 'waiting' ? 'ff-wait' : status === 'stopped' || status === 'failed' ? 'ff-error' : undefined} />{FLOW_STATUS_WORDS[status]}</span>;
}

export function BackLink({ label, open }: { label: string; open: () => void }) {
  return <button type="button" className="ff-back" onClick={open}><ArrowLeft aria-hidden /> {label}</button>;
}
