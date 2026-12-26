// The sessions of one destination (a project, group, tag, Sessions or All sessions): its status tabs, then the table with
// its search in the bar. Filters, search and sort go over every session; the table draws the result a page at a time.
import { useMemo, useState } from 'react';
import type { Project, SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { DEFAULT_SORT, NO_FILTERS, applyFilters, countByFilter, emptyState, sortSessions, type Filters, type Sort, type SortKey, type ViewKind } from '@kestrel/agent-contract/core';
import { AGENT_LABEL, projectName } from '../labels.ts';
import { openCreateProject } from '../projectNav.ts';
import { EmptyState } from './EmptyState.tsx';
import { FilterBar } from './FilterBar.tsx';
import { ProjectElsewhereEmpty } from './ProjectElsewhere.tsx';
import { SessionTable } from './SessionTable.tsx';

export const sessionCount = (n: number) => `${n} session${n === 1 ? '' : 's'}`;

/** What a session list's search looks through. */
export const searchText = (s: SessionView, workspace: WorkspaceState): string =>
  `${s.title} ${projectName(s, workspace.projects)} ${workspace.groups.find((g) => g.id === s.groupId)?.name ?? ''} ${AGENT_LABEL[s.agent]} ${s.note} ${s.tags.join(' ')}`;

interface Props {
  view: { kind: ViewKind; id?: string; filter?: Filters['status'] };
  workspace: WorkspaceState;
  /** Every session of the destination. */
  sessions: readonly SessionView[];
  title: string;
  /** The project, when only another computer has it. */
  elsewhere: Project | null;
  onNewSession: (newTab: boolean) => void;
}

export function SessionList({ view, workspace, sessions, title, elsewhere, onNewSession }: Props) {
  const [filters, setFilters] = useState<Filters>(() => view.kind === 'all' && view.filter ? { ...NO_FILTERS, status: view.filter } : NO_FILTERS);
  const [sort, setSort] = useState<Sort>(DEFAULT_SORT);
  const counts = useMemo(() => countByFilter(sessions), [sessions]);
  const rows = useMemo(() => {
    return sortSessions(applyFilters(sessions, filters, (s) => searchText(s, workspace)), sort, (s) => projectName(s, workspace.projects));
  }, [sessions, filters, sort, workspace]);
  const empty = emptyState({ view: view.kind, shown: rows.length, unfiltered: sessions.length, projects: workspace.projects.length, sessions: workspace.sessions.length });
  const clear = () => setFilters(NO_FILTERS);
  const onSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'updated' ? 'desc' : 'asc' }));
  const sorts = view.kind === 'all' ? { sort, onSort } : {};
  return (
    <>
      {sessions.length > 0 && <FilterBar showCompleted={view.kind === 'project'} counts={counts} filters={filters} onChange={setFilters} />}
      {view.kind === 'tag' && sessions.length === 0 ? (
        <div className="empty">
          <h2>No session is tagged “{title}” now</h2>
        </div>
      ) : elsewhere && sessions.length === 0 ? (
        <ProjectElsewhereEmpty project={elsewhere} />
      ) : empty && empty !== 'filtered' ? (
        <EmptyState kind={empty} name={title} onNewSession={onNewSession} onAddProject={() => openCreateProject()} onClearFilters={clear} />
      ) : (
        // Nothing matching keeps the bar and its search, so typing or clearing the query brings the list back.
        <SessionTable selectable openConversation={filters.status === 'completed'} sessions={rows} workspace={workspace} showProject={view.kind !== 'project'} showGroup={view.kind !== 'group' && sessions.some((s) => s.groupId !== null)} {...sorts}
          pageKey={JSON.stringify([filters, sort])} nested={view.kind === 'project'}
          search={{ label: `Search ${sessionCount(counts[filters.status])}`, value: filters.query, onChange: (query) => setFilters({ ...filters, query }) }}
          empty={<EmptyState kind="filtered" onNewSession={onNewSession} onAddProject={() => undefined} onClearFilters={clear} />} />
      )}
    </>
  );
}
