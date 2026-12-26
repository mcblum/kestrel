// Every session of one Overview section, with search and multiselect: what a section's heading opens
// (#/overview/<section>). Back is the browser's, the app's or the link here, all to the dashboard as it was left.
import { useMemo, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import type { OverviewSection } from '@kestrel/navigation';
import { EmptyState } from '../pages/EmptyState.tsx';
import { searchText, sessionCount } from '../pages/SessionList.tsx';
import { SessionTable } from '../pages/SessionTable.tsx';
import { localOpener } from '../route.ts';
import { SECTION_TITLE } from './previewParts.ts';

export function SectionList({ section, sessions, workspace }: { section: OverviewSection; sessions: readonly SessionView[]; workspace: WorkspaceState }) {
  const [query, setQuery] = useState('');
  const wanted = query.trim().toLowerCase();
  const matching = useMemo(() => (wanted ? sessions.filter((s) => searchText(s, workspace).toLowerCase().includes(wanted)) : sessions), [sessions, wanted, workspace]);
  return (
    <section className="page-section" aria-label={SECTION_TITLE[section]}>
      <div className="overview-section-head overview-list-head">
        <h2>{SECTION_TITLE[section]} <span className="section-count">· {sessions.length.toLocaleString()}</span></h2>
        <button type="button" className="link-button overview-link" {...localOpener({ kind: 'overview' })}><ArrowLeft aria-hidden /> Back to dashboard</button>
      </div>
      <SessionTable selectable showProject sessions={matching} workspace={workspace} action={section === 'unread' ? 'read' : 'archive'} pageKey={`${section}:${wanted}`}
        search={{ label: `Search ${sessionCount(sessions.length)}`, value: query, onChange: setQuery }}
        empty={wanted ? <EmptyState kind="filtered" onNewSession={() => undefined} onAddProject={() => undefined} onClearFilters={() => setQuery('')} /> : <p className="empty-quiet">No sessions here.</p>} />
    </section>
  );
}
