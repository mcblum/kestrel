// Overview: decide where to intervene next. Its three views share the heading: the dashboard
// (overview/OverviewDashboard.tsx), whose section headings open that section's whole list here, the visualizer and the
// cluster. @kestrel/navigation decides the section of each session.
import { showLocal } from '../route.ts';
import { useApp } from '../store.ts';
import { openCreateProject } from '../projectNav.ts';
import { SessionCanvas } from './SessionCanvas.tsx';
import { type ReactNode, useMemo, useState } from 'react';
import type { WorkspaceState } from '@kestrel/agent-contract/core';
import { emptyState, inView, overviewLine } from '@kestrel/agent-contract/core';
import { overviewSections, type OverviewSection } from '@kestrel/navigation';
import { attentionBySession } from '@kestrel/agent-contract/sessions';
import { useAttentionPrefs } from '../attentionPrefs.ts';
import { runMenuAction } from '../commands.ts';
import { item } from '@kestrel/agent-contract/core';
import { OverviewDashboard } from '../overview/OverviewDashboard.tsx';
import { SectionList } from '../overview/SectionList.tsx';
import { PageHeader, PageHeaderTab } from './PageHeader.tsx';
import { ProjectTiles } from './ProjectTiles.tsx';
import { ProjectsOnboarding } from './ProjectsOnboarding.tsx';
import { ImportOnboarding } from './ImportOnboarding.tsx';
import { showsImportOnboarding } from './overviewOnboarding.ts';
import { StarterSurface } from './StarterSurface.tsx';
import { initialOverviewMode, OVERVIEW_MODE_KEY, OVERVIEW_MODE_LABEL, OVERVIEW_MODES, type OverviewMode } from './overviewMode.ts';
import { ClusterView } from '../cluster/ClusterView.tsx';
import './overview.css';

export function OverviewPage({ workspace, section }: { workspace: WorkspaceState; /** The section whose whole list is open, in place of the dashboard. */ section?: OverviewSection }) {
  const [chosen, setMode] = useState<OverviewMode>(() => initialOverviewMode(location.search, sessionStorage.getItem(OVERVIEW_MODE_KEY)));
  // A section's list belongs to the dashboard, whichever view was chosen last.
  const mode = section ? 'dashboard' : chosen;
  const switcher = <div className="local-tabs" role="group" aria-label="Overview layout">
    {OVERVIEW_MODES.map((m) => <PageHeaderTab key={m} label={OVERVIEW_MODE_LABEL[m]} selected={mode === m} aria-pressed={mode === m} onClick={() => {
      setMode(m);
      sessionStorage.setItem(OVERVIEW_MODE_KEY, m);
      if (section) showLocal({ kind: 'overview' });
    }} />)}
  </div>;
  const seen = useApp((s) => s.seen);
  const pullRequests = useApp((s) => s.pullRequests);
  const showImport = useApp((s) => s.workspace !== null && showsImportOnboarding(s.workspace));
  // Samples belong to their project, but do not count as finished work or hide first-run setup.
  const work = useMemo(() => workspace.sessions.filter(s => s.purpose !== 'onboarding'), [workspace.sessions]);
  const listed = useMemo(() => work.filter(s => inView(s, { kind: 'overview' })), [work]);
  // Idle sessions whose pull request needs the user (its checks failed): listed under Needs you.
  const attentionPrefs = useAttentionPrefs();
  const attention = useMemo(() => attentionBySession(listed, (id) => pullRequests.get(id), attentionPrefs), [listed, pullRequests, attentionPrefs]);
  const sections = useMemo(() => overviewSections(listed, seen, attention, workspace.links), [listed, seen, attention, workspace.links]);

  const empty = emptyState({ view: 'overview', shown: listed.length, unfiltered: listed.length, projects: workspace.projects.length, sessions: work.length });
  const newSession = (newTab: boolean) => void runMenuAction(item.newSession().action!, newTab);
  const addProject = () => openCreateProject();
  let content: ReactNode;
  if (mode === 'cluster') {
    content = <ClusterView />;
  } else if (mode === 'visualizer') {
    content = <SessionCanvas sessions={listed} workspace={workspace} needs={sections.rows['needs-you']} />;
  } else if (empty === 'first-session') {
    const guide = workspace.sessions.find(s => s.purpose === 'onboarding')?.startedIn;
    const showProjects = !workspace.projects.some(p => p.id !== guide);
    content = (
      <div className="page column">
        <section className="page-section">
          <h2>What will you build today?</h2>
          <div className="page-head-line">Start in a project, or explore an idea without one.</div>
        </section>
        {(showProjects || showImport) && (
          <div className="overview-onboarding">
            {showProjects && <ProjectsOnboarding />}
            {showImport && <ImportOnboarding />}
          </div>
        )}
        <StarterSurface />
        <ProjectTiles projects={workspace.projects} onAddProject={addProject} onAddFromFolder={() => openCreateProject(false, true)} />
      </div>
    );
  } else if (section) {
    content = <div className="column inbox-page overview-list"><SectionList key={section} section={section} sessions={sections.rows[section]} workspace={workspace} /></div>;
  } else {
    content = <OverviewDashboard workspace={workspace} sections={sections} attention={attention} />;
  }

  return (
    <div className="overview-page">
      <div className="overview-header">
        <div className="column">
          <PageHeader title="Overview" onNewSession={newSession}
            line={empty !== 'first-session' && overviewLine(sections.counts)} views={switcher} />
        </div>
      </div>
      <div className="overview-body">{content}</div>
    </div>
  );
}
