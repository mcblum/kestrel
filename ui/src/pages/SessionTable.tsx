import { Listing } from '../components/Listing.tsx';
import { isOpenWork } from '@kestrel/agent-contract/delegation';
import { fitsGroup } from '@kestrel/agent-contract/projects';
import { ListingCheckbox, ListingControls, useListingSelection, type ListingSearch, type RowSelection } from '../components/ListingSelection.tsx';
import { ListingMore, NestedListingMore } from '../components/ListingMore.tsx';
import { LISTING_PAGE, useListingPages } from '../components/listingPages.ts';
import { families, flatFamilies, rowKey, selectionActions, sessionPage, tableBranches, type SessionAction, type TableRow } from './sessionRows.ts';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { actions, useApp } from '../store.ts';
import { destinationOf } from '../splitNavigation.ts';
import { importedMark } from '@kestrel/imported-sessions';
import { contextMenu } from '../menuState.ts';
// The one table every session list uses: Session, Status, Updated (Project on lists that span
// projects; Group when any session in the list is in a group, `showGroup`; Status left out where a section's heading already says it, `showStatus`). Rows are memoized; a push that changes one session re-renders one row.
import { useMachineName } from '../machines.ts';
import { memo, useMemo, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { LinkKind, Project, SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { sessionDot, statusOf, type Sort, type SortKey } from '@kestrel/agent-contract/core';
import { age, AGENT_LABEL, dotClass, filingMark, projectName, SESSION_MIME, statusText } from '../labels.ts';
import { FilingTag } from '../components/FilingTag.tsx';
import { useRowDot, waitsClass } from '../components/useRowDot.ts';
import { RowMachine } from '../components/RowMachine.tsx';
import { PullRequestSummary } from '../components/PullRequestView.tsx';
import { usePullRequests } from '../components/details/sources.ts';
import { CONVERSATION_ID } from '@kestrel/code-review';
import { selectSessionDocument, openPullRequest } from '../sessionView.ts';
import { opener, openSession, openTag } from '../route.ts';
// Right-click: the session's own menu, the one its sidebar row and tab open (menu.ts).
import { openRowMenu } from '../components/sidebarMenuTarget.ts';
import { isTypedText } from '../typed-text.ts';

/** Who started a session, for the line under its title: the handoff trail in one phrase. */
export function originOf(session: SessionView, ws: Pick<WorkspaceState, 'links' | 'sessions'>): string | null {
  const link = ws.links.find((l) => l.childId === session.id);
  const parent = link && ws.sessions.find((s) => s.id === link.parentId);
  if (!link || !parent) return null;
  return `${ORIGIN_TEXT[link.kind]} ${parent.title}`;
}

const ORIGIN_TEXT: Record<LinkKind, string> = { handoff: 'handed off from', delegate: 'delegated by', fork: 'forked from' };

/** The update worth showing under a title: what a running session just did, or why it waits. */
export function updateLine(session: SessionView): string {
  const status = statusOf(session);
  return status === 'working' || status === 'needs-you' || status === 'failed' || status === 'interrupted' ? withoutStatus(session.note, statusText(session)) : '';
}

/** A note without the status word it opens with ("Working…", "Failed · no network"): the Status column says it. */
function withoutStatus(note: string, status: string): string {
  if (!note.toLowerCase().startsWith(status.toLowerCase())) return note;
  const rest = /^(?:…|\.{3})?\s*(?:$|[·:–-]\s+)/.exec(note.slice(status.length));
  return rest ? note.slice(status.length + rest[0].length) : note;
}

/** The dot after a title, only while the session works or waits on the user. Its words are the sidebar dot's. */
function TitleDot({ session, label }: { session: SessionView; label: string }) {
  const dot = dotClass(session);
  return dot === 'idle' ? null : <span className={`status-dot ${dot}`} role="img" aria-label={label || statusText(session)} title={label || statusText(session)} />;
}

function SessionPullRequest({ session }: { session: SessionView }) {
  const source = usePullRequests(session.id);
  if (source.value.state !== 'ready' || source.value.value.pullRequests.length === 0) return null;
  return <span className="trow-pr"><PullRequestSummary sessionId={session.id} onRefresh={source.refresh} value={source.value} onOpen={(pr) => { openPullRequest(session.id, pr); openSession(session.id); }} /></span>;
}

function RowTags({ tags }: { tags: readonly string[] }) {
  if (!tags.length) return null;
  return <span className="trow-tags" aria-label="Tags">
    {tags.slice(0, 2).map(tag => <button type="button" className="trow-tag" key={tag} title={`Every session tagged ${tag}`} onClick={e => { e.stopPropagation(); opener(newTab => openTag(tag, newTab)).onClick(e); }} onAuxClick={e => { e.stopPropagation(); opener(newTab => openTag(tag, newTab)).onAuxClick(e); }}>{tag}</button>)}
    {tags.length > 2 && <button type="button" className="trow-tag trow-tag-more" aria-haspopup="menu" aria-label={`Show ${tags.length - 2} more tags`} onClick={e => {
      e.stopPropagation();
      contextMenu.openFrom(e.currentTarget, tags.slice(2).map(tag => ({ id: tag, label: tag })), { returnFocus: e.currentTarget, onPick: item => openTag(item.id) });
    }}>+{tags.length - 2}</button>}
  </span>;
}

const Row = memo(function Row({ selectable, checked, toggle, session, projects, origin, showProject, showStatus, compact, openConversation, group, depth = 0, last, rails }: RowSelection & { selectable: boolean; /** How far the row is indented in a tree (a workstream's page); 0 in a flat list. */ depth?: number; /** Its connectors, for a nested row (`tableBranches`). */ last?: boolean; rails?: string; session: SessionView; projects: readonly Project[]; origin: string | null; showProject: boolean; showStatus: boolean; compact: boolean; openConversation?: boolean; /** Its group's name, '' for none; undefined when there is no Group column. */ group?: string }) {
  const open = (newTab: boolean) => {
    if (openConversation) selectSessionDocument(session.id, CONVERSATION_ID);
    openSession(session.id, newTab);
  };
  const mark = filingMark(session.filing.status, session.filing.discarded);
  const project = projectName(session, projects);
  const update = updateLine(session);
  // Where it runs when that is another computer of the account (a workstream's page lists them beside this computer's own).
  const dot = useRowDot(session);
  const machine = useMachineName(session.runsOn);
  // The dot after the title is for work and waiting; anything else it would say (new output) is on the title for a
  // pointer or a screen reader. A section whose heading says the status draws no dot either.
  const dotted = showStatus && dotClass(session) !== 'idle';
  const quiet = dotted ? '' : dot.label;
  const onDragStart = (event: DragEvent) => {
    event.dataTransfer.setData(SESSION_MIME, session.id);
    event.dataTransfer.effectAllowed = 'move';
  };
  const imported = importedMark(session);
  return (
    <div className={`trow${checked ? ' checked' : ''}${compact ? ' inbox-row' : ''}${depth > 0 ? ' nested' : ''}`} role="row" aria-level={depth > 0 ? depth + 1 : undefined} draggable onDragStart={onDragStart} onContextMenu={(event) => { if (isTypedText(event.target)) return; event.preventDefault(); openRowMenu('session', session.id, { x: event.clientX, y: event.clientY, open: destinationOf(event) }); }} {...opener(open)}>
      {rails !== undefined && <span className="table-guides" aria-hidden>
        {rails.split(' ').filter(Boolean).map(level => <span className="table-rail" key={level} style={{ '--depth': level } as CSSProperties} />)}
        <span className={`table-branch${last ? ' last' : ''}`} style={{ '--depth': depth } as CSSProperties} />
      </span>}
      <span className="tcell tcell-main" style={depth > 0 ? ({ '--depth': depth } as CSSProperties) : undefined}>
        {selectable && <ListingCheckbox id={session.id} label={session.title} checked={checked} toggle={toggle} />}
        <span className="trow-title-line">
          <button type="button" className={`trow-title trow-title-button${compact ? ' inbox-title' : ''}${waitsClass(dot.waits)}`} title={quiet ? `${session.title} · ${quiet}` : session.title} onClick={e => { e.stopPropagation(); opener(open).onClick(e); }}>
            <span className="trow-title-text">{session.title}</span>
            {dotted && <TitleDot session={session} label={dot.label} />}
          </button>
          {quiet && <span className="visually-hidden">{quiet}</span>}
          {machine && <RowMachine machine={machine} />}
          <RowTags tags={session.tags} />
        </span>
        <span className="trow-sub">
          <span>{AGENT_LABEL[session.agent]}</span>
          {/* Imported and not carried on yet: marked here as in its hover card in the sidebar. */}
          {imported && <span title={imported}>Imported</span>}
          {compact && showProject && <span className="trow-inline-project">{project}<FilingTag mark={mark} /></span>}
          {update && <span className="trow-update">{update}</span>}
          {/* In a tree the indent already says who started it. */}
          {origin && depth === 0 && <span>{origin}</span>}
          {!showProject && <FilingTag mark={mark} />}
        </span>
      </span>
      {showStatus && (
        <span className="tcell tcell-status">
          {statusText(session)}
        </span>
      )}
      {showProject && !compact && (
        <span className="tcell tcell-project">
          {project}
          <FilingTag mark={mark} />
        </span>
      )}
      {group !== undefined && <span className="tcell tcell-group">{group}</span>}
      <span className="tcell tcell-pr"><SessionPullRequest session={session} /></span>
      <span className="tcell tcell-age">{age(session.updatedAt)}</span>
    </div>
  );
});

interface Props {
  selectable?: boolean;
  /** What the selection bar's button does at once; the other is in its menu. Archive, or Mark as read where the list is of unread sessions. */
  action?: SessionAction;
  openConversation?: boolean;
  sessions: readonly SessionView[];
  workspace: WorkspaceState;
  showProject: boolean;
  /** When given, the column titles sort. */
  sort?: Sort;
  onSort?: (key: SortKey) => void;
  /** No column titles: for the compact sections on Overview. */
  bare?: boolean;
  /** The Status column; off where the section's heading already says every row's status. */
  showStatus?: boolean;
  /** The Group column: on where some session in the list is in a group (not on a group's own page). */
  showGroup?: boolean;
  /** Draw the list as a tree: how far each session is indented, by id (a workstream's page). Sessions are drawn in the order given. */
  depths?: ReadonlyMap<string, number>;
  /** Draw the list a page at a time, with Show more under it. It names the filters, search and sort in force: changing them starts again at the first page. */
  pageKey?: string;
  /** How many rows a page holds, where that is fewer than a listing's usual (an Overview section). */
  pageSize?: number;
  /** Draw children under their lead (a project's page). For a paged list; `depths` is for one whose order is already a tree's. */
  nested?: boolean;
  /** Search, held in the selection bar (needs `selectable`); it stays when nothing matches. */
  search?: ListingSearch;
  /** Drawn in place of the table when no session is listed, under the bar so its search can bring them back. */
  empty?: ReactNode;
}

/** The rows to draw: every session given, or with `pageKey` the pages asked for so far. */
function useTableRows({ matching, links, depths, pageKey, pageSize, nested }: { matching: readonly SessionView[]; links: WorkspaceState['links']; nested: boolean } & Pick<Props, 'depths' | 'pageKey' | 'pageSize'>) {
  const { pages, more, showMore } = useListingPages(pageKey);
  const page = useMemo(() => pageKey === undefined ? null
    : sessionPage(nested ? families(matching, links) : flatFamilies(matching), pages, id => more[id] ?? 0, pageSize), [matching, links, nested, pageKey, pageSize, pages, more]);
  const rows = useMemo<readonly TableRow[]>(() => page?.rows ?? matching.map(session => ({ kind: 'session', session, depth: depths?.get(session.id) ?? 0 })), [page, matching, depths]);
  const sessions = useMemo(() => rows.flatMap(row => row.kind === 'session' ? [row.session] : []), [rows]);
  return { rows, sessions, page, showMore };
}

export function SessionTable({ selectable = false, action = 'archive', sessions: matching, workspace, showProject, sort, onSort, bare, openConversation, showStatus = true, showGroup = false, depths, pageKey, pageSize, nested = false, search, empty }: Props) {
  const { rows, sessions, page, showMore } = useTableRows({ matching, links: workspace.links, depths, pageKey, pageSize, nested });
  const selection = useListingSelection(useMemo(() => sessions.map(s => s.id), [sessions]));
  const selectedSessions = sessions.filter(session => selection.picked.has(session.id));
  const groups = workspace.groups.filter(group => selectedSessions.every(session => fitsGroup(group, session)) && selectedSessions.some(session => session.groupId !== group.id));
  const destinations = [
    ...(selectedSessions.some(session => session.groupId) ? [{ id: 'no-group', label: 'No group' }] : []),
    ...groups.map(group => ({ id: `group:${group.id}`, label: group.name })),
  ];
  async function moveSelected(destination: string | null) {
    for (const session of selectedSessions) {
      if (session.groupId !== destination) await actions.moveSession(session.id, destination);
    }
  }
  // Read state is asked only where there is a bar to act on it, so a read-only table does not redraw on every look.
  const seen = useApp(s => selectable ? s.seen : null);
  const selectedUnread = selectedSessions.filter(session => sessionDot(session, seen) === 'unread').map(session => session.id);
  const bar = selectionActions(action, { archive: selectedSessions.length > 0 && !selectedSessions.some(isOpenWork), read: selectedUnread.length > 0 }, destinations);
  function act(id: string) {
    if (id === 'archive') void actions.archiveSelectedSessions(selection.selected);
    else if (id === 'read') void actions.markSessionsSeen(selectedUnread, true, true);
    else void moveSelected(id === 'no-group' ? null : id.slice('group:'.length));
  }
  const branches = useMemo(() => tableBranches(rows), [rows]);
  const withGroup = showGroup && !bare;
  const groupName = (s: SessionView) => workspace.groups.find((g) => g.id === s.groupId)?.name ?? '';
  const head = (key: SortKey, label: string, className: string) => {
    const active = sort?.key === key;
    const content = (
      <>
        {label}
        {active && (sort.dir === 'asc' ? <ArrowUp aria-hidden /> : <ArrowDown aria-hidden />)}
      </>
    );
    return onSort ? (
      <button className={`thead-cell ${className}${active ? ' sorted' : ''}`} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} onClick={() => onSort(key)}>
        {content}
      </button>
    ) : (
      <span className={`thead-cell ${className}`}>{content}</span>
    );
  };
  return (
    <>
    {selectable && <ListingControls selection={selection} search={search} scoped label={`Select all ${sessions.length} shown`}>
      <ListingActionButton label={bar.primary.label} disabled={bar.primary.disabled} onClick={() => act(bar.primary.id)} menu={{
        label: 'More actions for selected sessions',
        disabled: selectedSessions.length === 0,
        items: bar.items,
        onPick: item => act(item.id),
      }} />
    </ListingControls>}
    {sessions.length === 0 && empty ? empty : <Listing layout="grid" className={`${showProject ? ' with-project' : ''}${withGroup ? ' with-group' : ''}${showStatus ? '' : ' no-status'}${bare ? ' compact' : ''}`.trim()}>
      {!bare && (
        <div className="thead" role="row">
          {head('session', 'Session', 'tcell-main')}
          {showStatus && head('status', 'Status', 'tcell-status')}
          {showProject && head('project', 'Project', 'tcell-project')}
          {withGroup && <span className="thead-cell tcell-group">Group</span>}
          <span className="thead-cell tcell-pr">PR / MR</span>
          {head('updated', 'Updated', 'tcell-age')}
        </div>
      )}
      {rows.map(row => {
        if (row.kind === 'more') return <NestedListingMore key={rowKey(row)} shown={row.shown} total={row.total} next={Math.min(LISTING_PAGE, row.total - row.shown)} of={`under ${row.lead.title}`} onMore={() => showMore(row.lead.id)} />;
        const s = row.session;
        return <Row selectable={selectable} checked={selection.picked.has(s.id)} toggle={selection.toggle} key={s.id} session={s} openConversation={openConversation} projects={workspace.projects} origin={originOf(s, workspace)} showProject={showProject} showStatus={showStatus} compact={!!bare} depth={row.depth} {...branches.get(s.id)} {...(withGroup ? { group: groupName(s) } : {})} />;
      })}
    </Listing>}
    {page && sessions.length > 0 && <ListingMore shown={page.shown} total={page.total} next={page.next} onMore={() => showMore()} />}
    </>
  );
}
