// The content of the workspace tab. The sidebar chooses the destination; this renders it.
import { UpdatesPage } from './UpdatesPage.tsx';
import { JobsPage } from './JobsPage.tsx';
import { FactoriesRoute } from '../factories/FactoriesRoute.tsx';
import { FactoriesOff } from '../factories/FactoriesOff.tsx';
import { useFactoriesOn } from '../factoriesSwitch.ts';
import type { View } from '../route.ts';
import { useApp } from '../store.ts';
import { ListPage } from './ListPage.tsx';
import { WorkstreamPage } from './WorkstreamPage.tsx';
import { ReviewRequestPage } from './ReviewRequestPage.tsx';
import { ImportRoute } from './ImportRoute.tsx';
import { FeedPage } from '../feed/FeedPage.tsx';
import { BearingsPage } from './BearingsPage.tsx';
import { PlanPage } from '../followups/plan/PlanPage.tsx';
import { ArtifactAddPage, ArtifactRenamePage, ArtifactsPage } from '../artifacts/ArtifactsPage.tsx';
import { ArtifactTabPage } from '../artifacts/ArtifactTabPage.tsx';
import { CodeReviewsPage } from './CodeReviewsPage.tsx';
import { TicketsPage } from './TicketsPage.tsx';
import { TicketPage } from './TicketPage.tsx';
import { NeedsYouPage } from './NeedsYouPage.tsx';
import { PullRequestsPage } from './PullRequestsPage.tsx';
import { DEFAULT_REQUEST_FILTER } from '@kestrel/navigation';
import { OverviewPage } from './OverviewPage.tsx';
import { OnboardingGate } from '../onboarding/OnboardingGate.tsx';
import { MovePage } from './MovePage.tsx';
import { CreateProjectPage } from './CreateProjectPage.tsx';
import { CodePage } from './CodePage.tsx';
import { SettingsPage } from './SettingsPage.tsx';
import { WhatsNewPage } from './WhatsNewPage.tsx';
import { viewTitle } from './viewTitle.ts';

export function WorkspacePage({ view }: { view: View }) {
  const workspace = useApp((s) => s.workspace);
  if (!workspace) return null;
  if (view.kind === 'updates') return <UpdatesPage />;
  if (view.kind === 'jobs') return <JobsPage key={`${view.id ?? ''}:${!!view.edit}`} view={view} />;
  if (view.kind === 'factories') return <FactoriesGate view={view} />;
  if (view.kind === 'feed') return <FeedPage workspace={workspace} />;
  if (view.kind === 'bearings') return <BearingsPage threadId={view.threadId} tab={view.tab} />;
  if (view.kind === 'followup') return <PlanPage key={view.id} id={view.id} />;
  if (view.kind === 'artifacts') return view.add ? <ArtifactAddPage key={`${view.owner?.kind ?? ''}:${view.owner?.id ?? ''}`} owner={view.owner} /> : <ArtifactsPage filter={view.filter} />;
  if (view.kind === 'artifact') return view.rename ? <ArtifactRenamePage key={view.id} id={view.id} /> : <ArtifactTabPage key={view.id} id={view.id} />;
  if (view.kind === 'overview') return <OnboardingGate><OverviewPage workspace={workspace} section={view.section} /></OnboardingGate>;
  if (view.kind === 'attention') return <NeedsYouPage workspace={workspace} />;
  if (view.kind === 'pull-requests') return <PullRequestsPage workspace={workspace} filter={view.filter ?? DEFAULT_REQUEST_FILTER} />;
  if (view.kind === 'settings') return <SettingsPage section={view.section} />;
  if (view.kind === 'move') return <MovePage key={`${view.sessionId}:${view.projectId}:${view.groupId ?? ''}`} sessionId={view.sessionId} projectId={view.projectId} groupId={view.groupId} />;
  if (view.kind === 'new-project') return <CreateProjectPage from={view.from} />;
  if (view.kind === 'whats-new') return <WhatsNewPage key={view.release ?? ''} release={view.release} />;
  if (view.kind === 'code') return <CodePage key={`${view.sessionId}:${view.messageId}:${view.at}`} view={view} />;
  if (view.kind === 'import') return <ImportRoute key={view.project ?? ''} tab={view.tab ?? 'found'} project={view.project} />;
  if (view.kind === 'code-reviews') return <CodeReviewsPage filter={view.filter} />;
  if (view.kind === 'review-request') return <ReviewRequestPage key={view.id} id={view.id} />;
  if (view.kind === 'tickets') return <TicketsPage list={view.filter ?? 'waiting'} />;
  if (view.kind === 'ticket') return <TicketPage key={view.id} id={view.id} />;
  if (view.kind === 'workstream') return <WorkstreamPage key={view.id} id={view.id} workspace={workspace} />;
  // Filters and sort belong to one destination: another destination starts fresh. A project's local
  // tabs are one destination, so its Sessions list keeps its filters and search across Settings.
  return <ListPage key={`${view.kind}:${'id' in view ? view.id : ''}:${view.kind === 'all' ? view.filter ?? '' : ''}`} view={view} workspace={workspace} />;
}

export { viewTitle };

/** Factories' pages while it is on; a plain page saying where to turn it on while it is off (shared/factories-switch.ts). */
function FactoriesGate({ view }: { view: Parameters<typeof FactoriesRoute>[0]['view'] }) {
  return useFactoriesOn() ? <FactoriesRoute view={view} /> : <FactoriesOff />;
}
