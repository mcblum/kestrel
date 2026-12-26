// Ready to review on the Overview dashboard: each finished session with its open request, and how that request stands.
import { CircleAlert, CircleCheck, CircleDashed, GitPullRequest } from 'lucide-react';
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { primaryPullRequest, pullRequestStatus, type PullRequest } from '@kestrel/agent-contract/core';
import { Listing } from '../components/Listing.tsx';
import { usePullRequests } from '../components/details/sources.ts';
import { age, projectName } from '../labels.ts';
import { PreviewRow } from './PreviewRow.tsx';

/** The request's status in the words used everywhere; with nothing in its way, that its checks passed. */
function standing(pr: PullRequest): ReturnType<typeof pullRequestStatus> {
  const status = pullRequestStatus(pr);
  return pr.checks === 'passing' && (status.label === 'Open' || status.label === 'Ready to merge') ? { label: 'Checks passed', tone: 'green' } : status;
}

const MARK = { green: CircleCheck, red: CircleAlert, amber: CircleDashed, muted: null, purple: null } as const;

function Review({ session, workspace }: { session: SessionView; workspace: WorkspaceState }) {
  const lookup = usePullRequests(session.id).value;
  const pr = lookup.state === 'ready' ? primaryPullRequest(lookup.value.pullRequests) : undefined;
  const status = pr && standing(pr);
  const Mark = status && MARK[status.tone];
  const project = projectName(session, workspace.projects);
  return (
    <PreviewRow id={session.id} mark={<GitPullRequest aria-hidden />} title={session.title} line={`${pr ? `${project} #${pr.number}` : project} · ${age(session.updatedAt)}`}
      end={status && <span className="overview-standing">{Mark && <Mark className={`pr-tone-${status.tone}`} aria-hidden />}{status.label}</span>} />
  );
}

export function ReviewPreview({ sessions, workspace }: { sessions: readonly SessionView[]; workspace: WorkspaceState }) {
  return (
    <div className="overview-panel">
      <Listing layout="list" className="overview-reviews">{sessions.map((s) => <Review key={s.id} session={s} workspace={workspace} />)}</Listing>
    </div>
  );
}
