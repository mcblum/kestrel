import { useId, useState } from 'react';
import type { Project, SessionView } from '@kestrel/agent-contract/model';
import { tildePath } from '@kestrel/server/project-search';
import { ImportClaudeProjects } from './ImportClaudeProjects.tsx';
import { PageHeader } from './PageHeader.tsx';

import { destinationRows, repositoriesToAsk, type DestinationRow, type ImportDestination, type ImportSelection, type RepositoryChoice } from '../importPlan.ts';

export type { ImportDestination, ImportSelection };
/** The repositories of the selection that are no project, each with its "Add as a project" switch (on unless turned off). */
function RepositoryChoices({ repositories, adding, onChange }: { repositories: readonly RepositoryChoice[]; adding: ReadonlySet<string>; onChange: (path: string, add: boolean) => void }) {
  const id = useId();
  return (
    <section className="page-section" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>Repositories that are no project yet</h2>
      <ul className="import-destinations">
        {repositories.map((repository) => (
          <li key={repository.path}>
            <div className="import-destination-head">
              <h3>{repository.name}</h3>
              <span className="section-count">{repository.count} {repository.count === 1 ? 'session' : 'sessions'}</span>
            </div>
            <p className="settings-help">{tildePath(repository.path)}</p>
            <label className="tag-rule-switch">
              <input type="checkbox" checked={adding.has(repository.path)} aria-label={`Add ${repository.name} as a project`} onChange={(e) => onChange(repository.path, e.target.checked)} />
              Add as a project
            </label>
          </li>
        ))}
      </ul>
      <p className="settings-help import-connect-note">Each one switched on is added as a project before the import, and its sessions go into it. The others are imported with no project.</p>
    </section>
  );
}

/**
 * The step that says where the selection is going, before Import: whether each repository that is no project is
 * added as one, where each Claude Project goes, and, only when Kestrel Connect is on and signed in (`keptOff` not
 * null), what stays off it.
 */
export function ImportConnectStep({ selection, projects, sessions, keptOff, starting = false, onBack, onImport }: {
  selection: ImportSelection;
  projects: readonly Project[];
  sessions: readonly SessionView[];
  /** The kept-off list, or null with no Kestrel Connect account: then the switches are not shown. */
  keptOff: readonly string[] | null;
  /** The import is being started: Import waits, and the step stays until it is accepted. */
  starting?: boolean;
  onBack: () => void;
  onImport?: (selection: ImportSelection, destinations: readonly ImportDestination[]) => Promise<void>;
}) {
  const id = useId();
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [into, setInto] = useState<Readonly<Record<string, string | null>>>({});
  const [declined, setDeclined] = useState<ReadonlySet<string>>(() => new Set());
  const claudeProjects = selection.claude?.projects ?? [];
  const repositories = repositoriesToAsk(selection);
  const adding = new Set(repositories.flatMap((r) => (declined.has(r.path) ? [] : [r.path])));
  const rows = keptOff ? destinationRows(selection, projects, sessions, adding) : [];
  const chosen: ImportSelection = { ...selection, ...(repositories.length > 0 ? { addRepositories: [...adding] } : {}), ...(selection.claude ? { claude: { ...selection.claude, into } } : {}) };
  const isKeptOff = (key: string) => keptOff?.includes(key) === true;
  const checked = (row: DestinationRow) => choices.get(row.key) ?? (row.place.kind !== 'repository' && isKeptOff(row.key));
  return (
    <div className="page column inbox-page import-page import-connect">
      <PageHeader title="Import" actions={
        <>
          <button type="button" className="secondary-button small" disabled={starting} onClick={onBack}>Back</button>
          <button type="button" className="primary-button small" disabled={!onImport || starting} onClick={() => void onImport?.(chosen, rows.map((row) => ({ ...row.place, keepOff: checked(row) })))}>{starting ? <span role="status">Starting the import…</span> : 'Import'}</button>
        </>
      } />
      {repositories.length > 0 && <RepositoryChoices repositories={repositories} adding={adding} onChange={(path, add) => setDeclined((previous) => {
        const next = new Set(previous);
        if (add) next.delete(path);
        else next.add(path);
        return next;
      })} />}
      {claudeProjects.length > 0 && <ImportClaudeProjects sources={claudeProjects} projects={projects} into={into} onChange={(projectId, to) => setInto((previous) => ({ ...previous, [projectId]: to }))} />}
      {rows.length > 0 && <section className="page-section" aria-labelledby={`${id}-heading`}>
        <h2 id={`${id}-heading`}>What stays off Kestrel Connect</h2>
        <ul className="import-destinations">
          {rows.map((row, index) => {
            const detailId = `${id}-${index}`;
            const removing = row.other > 0 && checked(row) && !isKeptOff(row.key);
            const subject = row.place.kind === 'none' ? 'With no project,' : `${row.title}’s`;
            return (
              <li key={row.key}>
                <div className="import-destination-head">
                  <h3>{row.title}</h3>
                  <span className="section-count">{row.count} {row.count === 1 ? 'session' : 'sessions'}</span>
                  {row.place.kind === 'repository' && <span className="section-count">New project</span>}
                </div>
                <label className="tag-rule-switch">
                  <input type="checkbox" checked={checked(row)} aria-label={`Keep off Kestrel Connect for ${row.title}`} aria-describedby={removing ? detailId : undefined} onChange={(e) => {
                    const off = e.target.checked;
                    setChoices((previous) => new Map(previous).set(row.key, off));
                  }} />
                  Keep off Kestrel Connect
                </label>
                {removing && <p className="settings-help" id={detailId}>{subject} {row.other} other {row.other === 1 ? 'session will' : 'sessions will'} be removed from Kestrel Connect too.</p>}
              </li>
            );
          })}
        </ul>
        <p className="settings-help import-connect-note">Sent conversations are sealed, readable only by your account’s devices, and listed on your other computers and phone.</p>
      </section>}
    </div>
  );
}
