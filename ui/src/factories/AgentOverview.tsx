import { Listing } from '../components/Listing.tsx';
// An agent's Overview (design/factories-studio 29): its factory, role and how many projects it serves; each project it
// serves with whether that repository has its notes file (as a computer that has the project answered, shared/
// agent-notes.ts); and its newest lessons with where each went: its own lessons, a project's notes file, or the
// knowledge base.
import { Bot, Factory, Folders } from 'lucide-react';
import type { AccountAgent } from '@kestrel/agent-contract/shared/account-agents';
import { lessonDestination } from './floorModel.ts';
import type { AgentNotesRow } from '@kestrel/agent-contract/shared/agent-notes';
import type { AgentScope } from '@kestrel/server/agent-book-routes';
import { useAgentNotes } from './agentsData.ts';
import { Section, To } from './Floor.tsx';
import { ProjectByKey } from './Marks.tsx';
import { useMachineName } from './workflowPageData.ts';

/** Lessons the Overview lists, newest first; the rest are on Knowledge. */
export const RECENT_LESSONS = 5;

function NotesCell({ row }: { row: AgentNotesRow }) {
  const there = useMachineName(row.machine ?? '');
  const on = row.machine ? ` (on ${there})` : '';
  if (row.state === 'unknown') return <span title={`No computer that answered has this project, so whether it has ${row.path} is not known.`}>Not known</span>;
  return row.state === 'yes' ? <span><code>{row.path}</code>{on}</span> : <span title={`No ${row.path} on its default branch`}>No notes file{on}</span>;
}

export function AgentOverview({ agent, factory, roleName, scopes }: { agent: AccountAgent; factory: { id: string; name: string }; roleName: string; scopes: readonly AgentScope[] }) {
  const rows = useAgentNotes(agent.id);
  const lessons = agent.lessons.slice(0, RECENT_LESSONS);
  const assignment = agent.def.scope === 'all' ? 'Factory agent' : 'Project agent';
  return <>
    <div className="strip">
      <To view={{ kind: 'factories', factory: factory.id }}><Factory aria-hidden />{factory.name} factory</To>
      <span><Bot aria-hidden />{roleName}</span>
      <span><Folders aria-hidden />{rows.length} {rows.length === 1 ? 'project' : 'projects'} served</span>
    </div>
    <Section title="Projects served" count={rows.length}>
      {rows.length > 0 ? <Listing>
        <thead><tr><th>Project</th><th>Assignment</th><th>Repository notes</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.repo}>
          <td><To view={{ kind: 'factories', factory: factory.id, section: 'teams', item: r.repo }}><ProjectByKey repo={r.repo} scopes={scopes} /></To></td>
          <td>{assignment}</td>
          <td><NotesCell row={r} /></td>
        </tr>)}</tbody>
      </Listing> : <p className="note">{factory.name} has no projects yet, so this agent serves none.</p>}
    </Section>
    <Section title="Recent lessons">
      {lessons.length > 0 ? <Listing>
        <thead><tr><th>Correction</th><th>Destination</th></tr></thead>
        <tbody>{lessons.map((l) => <tr key={l.key}><td>{l.text}</td><td>{lessonDestination(l)}</td></tr>)}</tbody>
      </Listing> : <p className="note">Nothing learned yet. What a correction teaches it, and where that went, is listed here.</p>}
    </Section>
  </>;
}
