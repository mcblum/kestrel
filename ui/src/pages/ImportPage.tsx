import terminalArt from '../assets/import/terminal.svg';
import archiveArt from '../assets/import/archive.svg';
import { localOpener, openSession, opener, openView } from '../route.ts';
import { Fragment, memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, Monitor, Star } from 'lucide-react';
import { importDone, type FoundSession, type ImportRun } from '@kestrel/server/import-runs';
import type { Project, SessionView } from '@kestrel/server/model';
import { folderName } from '@kestrel/server/project-folders';
import { tildePath } from '@kestrel/server/project-search';
import { REVIEW_WITHIN, REVIEW_WITHIN_LABEL, type ReviewWithin } from '@kestrel/server/review-filter';
import { agoText } from '@kestrel/server/when';
import { InboxPick, InboxProjectFilter, InboxRowMenu, InboxSearch } from '../components/InboxList.tsx';
import { openRowMenu } from '../components/sidebarMenuTarget.ts';
import { useResource } from '../data/resources.ts';
import { asClaudeExport, asFoundAnswer, asksWhatStaysOff, claudeExportPath, IMPORT_FOUND_PATH, pickExport } from '../importRuns.ts';
import { asksFirst, hasAny, importHeldBack, importLabel } from '../importPlan.ts';
import { AGENT_LABEL } from '../labels.ts';
import { useApp } from '../store.ts';
import { useMinuteNow } from '../useNow.ts';
import { PageHeader } from './PageHeader.tsx';
import { ImportConnectStep, type ImportDestination, type ImportSelection } from './ImportConnectStep.tsx';
import { ImportClaudeAiHelp } from './ImportClaudeAiHelp.tsx';
import { canPick, chatRow, claudeProjectRow, filterImportRows, foundListing, foundRow, groupFound, importedListRows, importGroupPresentation, importSelectionFrom, importSelectionOf, NO_FILTERS, updateImportSelection, WITHOUT_PROJECT, type ImportFilters, type ImportGroup, type ImportGroupView, type ImportListRow, type ImportTab, type ProjectNames } from './importRows.ts';

const NO_SESSIONS: readonly SessionView[] = [];
const NO_PROJECTS: readonly Project[] = [];
const NO_FOUND: readonly FoundSession[] = [];
const NO_PATHS: readonly string[] = [];
const NONE_SELECTED: ReadonlySet<string> = new Set();

const WITHIN_CHOICES = REVIEW_WITHIN.slice(1).map((value) => ({ value, label: REVIEW_WITHIN_LABEL[value] }));
const STAR_CHOICES = [{ value: 'starred', label: 'Starred' }, { value: 'unstarred', label: 'Unstarred' }];
const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const IMPORTED_VIEW = { kind: 'import', tab: 'imported' } as const;
const goToImported = localOpener(IMPORTED_VIEW);

const ImportFiltersBar = memo(function ImportFiltersBar({ rows, names, filters, onChange }: {
  rows: readonly ImportListRow[];
  names: ProjectNames;
  filters: ImportFilters;
  onChange: (filters: ImportFilters) => void;
}) {
  const providers = [...new Set(rows.map((r) => r.agent))].sort().map((value) => ({ value, label: AGENT_LABEL[value] }));
  const origins = [...new Set(rows.map((r) => r.origin))].sort();
  const projects = [...new Set(rows.map((r) => r.projectId ?? WITHOUT_PROJECT))].map((value) => ({
    value, label: names.get(value) ?? 'No project',
  })).sort((a, b) => a.label.localeCompare(b.label));
  return (
    <div className="inbox-toolbar" role="group" aria-label="Filter sessions">
      <InboxSearch label="Search sessions" value={filters.text} onChange={(text) => onChange({ ...filters, text })} />
      <InboxPick label="Provider" any="Any provider" value={filters.agent} choices={providers} onChange={(agent) => onChange({ ...filters, agent })} />
      <InboxPick label="Origin" any="Any origin" value={filters.origin} choices={origins} onChange={(origin) => onChange({ ...filters, origin })} />
      <InboxProjectFilter value={filters.project} choices={projects} onChange={(project) => onChange({ ...filters, project })} />
      <InboxPick label="Last activity" any={REVIEW_WITHIN_LABEL.any} value={filters.within === 'any' ? '' : filters.within} choices={WITHIN_CHOICES} onChange={(within) => onChange({ ...filters, within: (within || 'any') as ReviewWithin })} />
      <InboxPick label="Starred" any="Any stars" value={filters.starred} choices={STAR_CHOICES} onChange={(starred) => onChange({ ...filters, starred })} />
    </div>
  );
});

type ImportRowProps = Pick<ImportListRow, 'title' | 'origin' | 'folder' | 'branch' | 'starred'> & {
  rowKey: string;
  /** What a row of a claude.ai export says besides: its messages, or a Project's files. */
  detail?: string;
  sessionId?: string;
  archived: boolean;
  projectName?: string;
  age: string;
  checked: boolean;
  disabled: boolean;
  toggle: (key: string, checked: boolean) => void;
};

const ImportRow = memo(function ImportRow({ rowKey, sessionId, archived, title, origin, folder, branch, starred, detail, projectName, age, checked, disabled, toggle }: ImportRowProps) {
  const label = title || 'Untitled session';
  const content = (
    <>
      <span className="import-row-title">
        <span className="inbox-title">{label}</span>
        {starred && <span className="import-star" role="img" aria-label="Starred" title="Starred in the source"><Star aria-hidden /></span>}
      </span>
      <span className="inbox-meta">
        <span>{origin}</span>
        {folder && <span title={folder}>{tildePath(folder)}</span>}
        {projectName && <span title={projectName}>{projectName}</span>}
        {branch && <span title={branch}>{branch}</span>}
        {detail && <span>{detail}</span>}
        {archived && <span>Archived</span>}
        <span>{age}</span>
      </span>
    </>
  );
  return (
    <li className="inbox-row import-row">
      <input type="checkbox" aria-label={`Select ${label}`} checked={checked} disabled={disabled} onChange={(e) => toggle(rowKey, e.target.checked)} />
      {sessionId
        ? <button type="button" className="inbox-open" title={label} {...opener((newTab) => archived ? openView({ kind: 'settings', section: 'archived' }, newTab) : openSession(sessionId, newTab))}>{content}</button>
        : <div className="inbox-open import-found-label" title={label}>{content}</div>}
      {sessionId && !archived && <InboxRowMenu label={`Actions for ${label}`} onClick={(event) => {
        openRowMenu('session', sessionId, { from: event.currentTarget, gap: 4, returnFocus: event.currentTarget });
      }} />}
    </li>
  );
});

type ImportSelectionState = ReturnType<typeof importSelectionOf>;

function ImportSelectAll({ selection, disabled, label, onChange }: {
  selection: ImportSelectionState;
  disabled: boolean;
  label?: string;
  onChange: (keys: readonly string[], checked: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { keys, state } = selection;
  useLayoutEffect(() => {
    if (input.current) input.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <input ref={input} type="checkbox" aria-label={label} disabled={disabled || keys.length === 0} checked={state === 'all'} onChange={(e) => onChange(keys, e.target.checked)} />
  );
}

function FoundGroup({ group, preference, searching, picked, running, importBlocked, heldBack, changePicked, changeView, begin, renderRow }: {
  group: ImportGroup;
  preference?: ImportGroupView;
  searching: boolean;
  picked: ReadonlySet<string>;
  running: boolean;
  importBlocked: boolean;
  heldBack: string | null;
  changePicked: (keys: readonly string[], checked: boolean) => void;
  changeView: (key: string, field: keyof ImportGroupView) => void;
  begin: (rows: readonly ImportListRow[], repositoryPath?: string) => void;
  renderRow: (row: ImportListRow) => ReactNode;
}) {
  const listId = useId();
  const selection = importSelectionOf(group.rows, picked);
  const view = importGroupPresentation(group.rows, preference, searching);
  const folder = group.tier === 1;
  const Heading = group.tier < 2 ? 'h3' : 'h2';
  const path = folder ? tildePath(group.title) : undefined;
  const title = folder ? folderName({ path: group.title }) : group.title;
  return (
    <section className="import-group">
      <div className="import-group-head">
        <ImportSelectAll selection={selection} disabled={running} label={`Select all in ${path ?? title}`} onChange={changePicked} />
        <Heading title={folder ? group.title : undefined}>
          <button type="button" className="heading-toggle" aria-expanded={view.open} aria-controls={listId} aria-disabled={searching || undefined} onClick={searching ? undefined : () => changeView(group.key, 'folded')}>
            {view.open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
            <span className="import-group-summary">
              {title} <span className="section-count">· {group.rows.length}</span>
              {selection.chosen.length > 0 && <> <span className="section-count">· {selection.chosen.length} selected</span></>}
              {path && <span className="import-group-path">{path}</span>}
            </span>
          </button>
        </Heading>
        {group.repository && <div className="import-group-action">
          <button type="button" className="secondary-button small" disabled={importBlocked || selection.keys.length === 0} title={heldBack ?? undefined} onClick={() => begin(group.rows, group.repository)}>
            Add project and import
          </button>
        </div>}
      </div>
      <ul id={listId} className="inbox-list" hidden={!view.open}>
        {view.rows.map(renderRow)}
        {view.moreLabel && <li className="import-group-more">
          <button type="button" className="link-button" aria-expanded={view.expanded} aria-controls={listId} onClick={() => changeView(group.key, 'expanded')}>{view.moreLabel}</button>
        </li>}
      </ul>
    </section>
  );
}

export interface ImportPageProps {
  tab: ImportTab;
  initialProject?: string;
  /** Change this after starting, finishing or undoing an import to ask for a fresh list. */
  refreshKey?: string;
  run?: ImportRun;
  /** An import is being started from this window: Import waits until it is accepted or refused. */
  starting?: boolean;
  /** Save these choices before starting the import. repositoryPath requests project creation first. True once the import is accepted. */
  onImport?: (selection: ImportSelection, destinations: readonly ImportDestination[]) => Promise<boolean>;
  onStop?: (runId: string) => void;
  /** Move the selected imported sessions to a project: `from` is the button, which the choice of project opens under. */
  onMove?: (sessionIds: readonly string[], from: HTMLElement) => void;
}

export function ImportPage({ tab, initialProject, refreshKey, run, starting = false, onImport, onStop, onMove }: ImportPageProps) {
  const { value: found } = useResource(tab === 'found' ? IMPORT_FOUND_PATH : null, asFoundAnswer, refreshKey);
  const sessions = useApp((s) => s.workspace?.sessions ?? NO_SESSIONS);
  const archived = useApp((s) => s.workspace?.archived.sessions ?? NO_SESSIONS);
  const projects = useApp((s) => s.workspace?.projects ?? NO_PROJECTS);
  const connect = useApp((s) => s.connect);
  const now = useMinuteNow();
  // A project in the route filters the tab it opens on: the sidebar's IMPORTED opens Imported on "No project".
  const [filters, setFilters] = useState<Record<ImportTab, ImportFilters>>(() => {
    const opened = { ...NO_FILTERS, project: initialProject ?? '' };
    return tab === 'imported' ? { found: NO_FILTERS, imported: opened } : { found: opened, imported: NO_FILTERS };
  });
  const [selected, setSelected] = useState<Record<ImportTab, ReadonlySet<string>>>({ found: NONE_SELECTED, imported: NONE_SELECTED });
  const [groupViews, setGroupViews] = useState<Record<string, ImportGroupView>>({});
  const [confirm, setConfirm] = useState<ImportSelection | null>(null);
  // The zips of a claude.ai export picked on this page, read in place by the server; listed by route.
  const [exportPaths, setExportPaths] = useState<readonly string[]>(NO_PATHS);
  // The steps for getting the export, opened by "Import Claude chats and Projects…" before anything is picked.
  const [exportHelp, setExportHelp] = useState(false);
  const [sourcesPreference, setSourcesPreference] = useState<boolean | null>(null);
  const sourcesId = useId();
  const { value: claudeExport } = useResource(tab === 'found' ? claudeExportPath(exportPaths) : null, asClaudeExport, refreshKey);
  const canPickExport = Boolean(window.kestrelShell?.pickExport);
  const foundSessions = found.state === 'ready' ? found.value.sessions : NO_FOUND;
  const names = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const allFound = useMemo(() => {
    const fromExport = claudeExport.state === 'ready' ? [...claudeExport.value.chats.map(chatRow), ...claudeExport.value.projects.map(claudeProjectRow)] : [];
    const listing = foundListing([...foundSessions.map(foundRow), ...fromExport]);
    listing.rows.sort((a, b) => b.at - a.at);
    return listing;
  }, [foundSessions, claudeExport]);
  const sourcesOpen = sourcesPreference ?? (allFound.rows.length === 0 && found.state !== 'loading');
  const localStatus = found.state === 'loading' ? 'Looking for sessions…' : found.state === 'unavailable' ? 'Couldn’t list sessions'
    : foundSessions.length ? counted(foundSessions.length, 'local session found', 'local sessions found') : 'No local sessions found';
  const allImported = useMemo(() => importedListRows(sessions, archived), [sessions, archived]);
  const activeFilters = filters[tab];
  const all = tab === 'found' ? allFound.rows : allImported;
  const alreadyImported = tab === 'found' ? allFound.alreadyImported : 0;
  const rows = useMemo(() => filterImportRows(all, activeFilters, names, now), [all, activeFilters, names, now]);
  const groups = useMemo(() => tab === 'found' ? groupFound(rows, names) : [], [tab, rows, names]);
  const picked = selected[tab];
  const selection = useMemo(() => importSelectionOf(rows, picked), [rows, picked]);
  const { chosen } = selection;
  const running = run?.state === 'running';
  const needsConnect = asksWhatStaysOff(connect);
  // Until Kestrel Connect's state is known it is not known whether to ask what stays off it: Import waits.
  const heldBack = importHeldBack({ connectKnown: connect !== null, starting });
  const importBlocked = running || heldBack !== null || (!onImport && !needsConnect);
  const filtering = Object.entries(activeFilters).some(([key, value]) => value !== NO_FILTERS[key as keyof ImportFilters]);
  const searching = activeFilters.text.trim() !== '';
  const emptyTitle = filtering ? 'No sessions match these filters'
    : tab === 'imported' ? 'No imported sessions waiting'
    : exportPaths.length > 0 && claudeExport.state === 'ready' ? 'No sessions or Projects found in this export'
    : null;
  const changeFilters = useCallback((next: ImportFilters) => setFilters((previous) => ({ ...previous, [tab]: next })), [tab]);
  const changePicked = useCallback((keys: readonly string[], checked: boolean) => {
    setSelected((previous) => ({ ...previous, [tab]: updateImportSelection(previous[tab], keys, checked) }));
  }, [tab]);
  const toggle = useCallback((key: string, checked: boolean) => changePicked([key], checked), [changePicked]);
  const changeGroupView = (key: string, field: keyof ImportGroupView) => {
    setGroupViews((previous) => ({ ...previous, [key]: { ...previous[key], [field]: !previous[key]?.[field] } }));
  };

  const chosenProjects = chosen.filter((row) => row.kind === 'claude-project').length;
  const begin = (rows: readonly ImportListRow[], repositoryPath?: string) => {
    const selection = importSelectionFrom(rows, exportPaths, repositoryPath);
    if (!hasAny(selection) || heldBack) return;
    // A Claude Project is asked where it goes, and a repository that is no project whether to add it, with or without an account; the Connect switches only when signed in.
    if (asksFirst(selection, needsConnect)) setConfirm(selection);
    else void onImport?.(selection, []);
  };
  const chooseExport = async () => {
    const paths = await pickExport();
    if (paths.length === 0) return;
    setExportPaths(paths);
    setExportHelp(false);
  };

  if (tab === 'found' && confirm && !running && asksFirst(confirm, needsConnect)) {
    // The step stays until the import is accepted: refused (saving what stays off, say), it stays with the choices as they were, and the reason shows in the toast stack.
    return <ImportConnectStep selection={confirm} projects={projects} sessions={[...sessions, ...archived]} keptOff={needsConnect ? connect.held.keptOff : null} starting={starting} onBack={() => setConfirm(null)} onImport={onImport && (async (selection, destinations) => {
      if (await onImport(selection, destinations)) setConfirm(null);
    })} />;
  }

  const renderRow = (row: ImportListRow) => {
    const selectable = canPick(row);
    return (
      <ImportRow
        key={row.key}
        rowKey={row.key}
        sessionId={row.kind === 'imported' ? row.sessionId : undefined}
        archived={row.kind === 'imported' && row.archived}
        title={row.title}
        origin={row.origin}
        folder={row.folder}
        branch={row.branch}
        starred={row.starred}
        detail={row.kind === 'chat' ? counted(row.chat.messages, 'message', 'messages') : row.kind === 'claude-project' ? counted(row.project.docs.length, 'file', 'files') : undefined}
        projectName={row.kind === 'imported' ? names.get(row.projectId ?? '') : undefined}
        age={agoText(row.at, now)}
        checked={selectable && picked.has(row.key)}
        disabled={!selectable || (tab === 'found' && running)}
        toggle={toggle}
      />
    );
  };

  return (
    <div className="page column inbox-page import-page">
      <PageHeader title="Import" actions={
        <>
          {running && <button type="button" className="secondary-button small" disabled={!onStop} onClick={() => onStop?.(run.id)}>Stop</button>}
          {(tab === 'found' && all.length > 0) || running
            ? <button type="button" className="primary-button small" disabled={importBlocked || chosen.length === 0} title={heldBack ?? undefined} onClick={() => begin(chosen)}>
                {running ? <span role="status">Importing {importDone(run)} of {run.total}</span> : importLabel(chosen.length - chosenProjects, chosenProjects)}
              </button>
            : tab === 'imported' && <button type="button" className="primary-button small" disabled={chosen.length === 0 || !onMove} onClick={(event) => onMove?.(chosen.flatMap((row) => row.kind === 'imported' ? [row.sessionId] : []), event.currentTarget)}>Move to project</button>}
        </>
      } />
      <div className="chips inbox-tabs" role="group" aria-label="Import view">
        <button type="button" className={`chip${tab === 'found' ? ' selected' : ''}`} aria-pressed={tab === 'found'} {...localOpener({ kind: 'import' })}>Found</button>
        <button type="button" className={`chip${tab === 'imported' ? ' selected' : ''}`} aria-pressed={tab === 'imported'} {...localOpener(IMPORTED_VIEW)}>Imported</button>
      </div>

      {tab === 'found' && (
        <section className="import-source-section" aria-label="Import sources">
          <button type="button" className="import-source-toggle" aria-expanded={sourcesOpen} aria-controls={sourcesId} onClick={() => setSourcesPreference(!sourcesOpen)}>
            {sourcesOpen ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
            Import sources
            {!sourcesOpen && <span>{localStatus}</span>}
          </button>
          <div id={sourcesId} hidden={!sourcesOpen}>
            <div className="import-sources">
              <article className="import-source">
                <div className="import-source-art"><img src={terminalArt} alt="" /></div>
                <div className="import-source-body">
                  <h2>Coding sessions</h2>
                  <p>Found lists the Claude Code, Codex, and OpenCode sessions Kestrel can read on this computer.</p>
                  {foundSessions.length > 0 && <p>{[...new Set(foundSessions.map((session) => session.origin))].sort().join(', ')}</p>}
                  <div className="import-source-status" role="status"><Monitor aria-hidden />
                    {localStatus}
                  </div>
                  {found.state === 'unavailable' && <p>{found.reason}</p>}
                </div>
              </article>
              <article className="import-source">
                <div className="import-source-art"><img src={archiveArt} alt="" /></div>
                <div className="import-source-body">
                  <h2>Claude chats and Projects</h2>
                  <p>Bring over chats and Projects from Claude Desktop or claude.ai with a Claude account export.</p>
                  <button type="button" className="secondary-button small" aria-expanded={exportHelp} onClick={() => setExportHelp((shown) => !shown)}>Import Claude chats and Projects… <ArrowRight aria-hidden /></button>
                </div>
              </article>
            </div>
          </div>
        </section>
      )}

      {tab === 'found' && sourcesOpen && exportHelp && <ImportClaudeAiHelp canPick={canPickExport} disabled={running} onChoose={() => void chooseExport()} onClose={() => setExportHelp(false)} />}
      {tab === 'found' && exportPaths.length > 0 && claudeExport.state !== 'ready' && (
        <ul className="prs-unasked" aria-label="The claude.ai export">
          <li role="status">{claudeExport.state === 'loading' ? 'Reading the claude.ai export…' : claudeExport.reason}</li>
        </ul>
      )}
      {tab === 'found' && claudeExport.state === 'ready' && claudeExport.value.refused.length > 0 && (
        <ul className="prs-unasked" aria-label="What could not be read from the claude.ai export">
          {claudeExport.value.refused.map(({ file, reason }, index) => <li key={`${file}-${index}`}>{reason}</li>)}
        </ul>
      )}

      {alreadyImported > 0 && all.length > 0 && (
        <p className="import-found-note"><button type="button" className="link-button" {...goToImported}>{alreadyImported} already imported</button></p>
      )}

      {(all.length > 0 || filtering) && (
        <div className="inbox-controls">
          <ImportFiltersBar rows={all} names={names} filters={activeFilters} onChange={changeFilters} />
          {filtering && (
            <div className="inbox-filter-summary">
              <span role="status">{rows.length} of {all.length} sessions</span>
              <button type="button" className="link-button" onClick={() => changeFilters(NO_FILTERS)}>Clear filters</button>
            </div>
          )}
        </div>
      )}

      {alreadyImported > 0 && all.length === 0 ? (
        <div className="empty">
          <h2>Everything found here is already imported.</h2>
          <p><button type="button" className="link-button" {...goToImported}>Open Imported</button></p>
        </div>
      ) : rows.length === 0 ? emptyTitle && (
        <div className="empty">
          <h2>{emptyTitle}</h2>
          {!filtering && tab === 'imported' && <p>Imported sessions appear here, in a project or not, until you continue them.</p>}
        </div>
      ) : (
        <>
          <div className="import-selection">
            <label className="tag-rule-switch">
              <ImportSelectAll selection={selection} disabled={tab === 'found' && running} onChange={changePicked} />
              Select all shown
            </label>
            <span role="status">{chosen.length} selected</span>
          </div>
          {tab === 'imported' && <ul className="inbox-list">{rows.map(renderRow)}</ul>}
          {groups.length > 0 && (
            <div className="import-groups">
              {groups.map((group, index) => (
                <Fragment key={group.key}>
                  {group.tier < 2 && groups[index - 1]?.tier !== group.tier && (
                    <h2 className="import-group-category">{group.tier === 0 ? 'Projects' : 'Not in a project yet'}</h2>
                  )}
                  <FoundGroup
                    group={group}
                    preference={groupViews[group.key]}
                    searching={searching}
                    picked={picked}
                    running={running}
                    importBlocked={importBlocked}
                    heldBack={heldBack}
                    changePicked={changePicked}
                    changeView={changeGroupView}
                    begin={begin}
                    renderRow={renderRow}
                  />
                </Fragment>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
