// Which Factories page a path names: Factory overview and its tabs, New factory and its two ways, a factory draft's
// session and proposal, one factory's pages, an agent's page,
// New agent, Add a role, or a workflow's own page (its stages and runs).
import type { View } from '../route.ts';
import { AddRolePage } from './AddRolePage.tsx';
import { AgentPage } from './AgentPage.tsx';
import { FactoryHome } from './FactoryHome.tsx';
import { FactoryPage } from './FactoryPages.tsx';
import { NewFactory } from './NewFactory.tsx';
import { WorkflowPage } from './WorkflowPage.tsx';
import { NewAgentPage } from './NewAgentPage.tsx';
import { DraftPage } from './DraftPages.tsx';
import { useMarkFailuresSeen } from '../components/FactoriesLink.tsx';

export function FactoriesRoute({ view }: { view: Extract<View, { kind: 'factories' }> }) {
  // Looking at Factories is looking at its failures: the row's red count clears (components/FactoriesLink.tsx).
  useMarkFailuresSeen();
  if (view.agent === 'new') return <NewAgentPage />;
  if (view.agent) return <AgentPage key={view.agent} id={view.agent} />;
  if (view.add === 'role') return <AddRolePage />;
  if (view.workflow) return <WorkflowPage key={view.workflow} id={view.workflow} tab={view.tab} stage={view.stage} run={view.run} chat={view.chat} />;
  if (view.factory) return <FactoryPage key={view.factory} view={{ ...view, factory: view.factory }} />;
  if (view.draft) return <DraftPage key={view.draft} session={view.draft} review={view.review === true} />;
  if (view.page === 'new') return <NewFactory way={view.way} />;
  return <FactoryHome page={view.page} />;
}
