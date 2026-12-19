import { Listing } from '../components/Listing.tsx';
import { isOpenWork } from '@kestrel/agent-contract/shared/workstreams';
import { fitsGroup } from '@kestrel/agent-contract/shared/project-groups';
import { subtreeIds } from '@kestrel/agent-contract/tree';
import { ListingCheckbox, ListingControls, useListingSelection, type ListingSearch, type RowSelection } from '../components/ListingSelection.tsx';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { actions } from '../store.ts';
import { destinationOf } from '../splitNavigation.ts';
import { importedMark } from '@kestrel/server/imported-sessions';
import { contextMenu } from '../menuState.ts';
// The one table every session list uses: Session, Status, Updated (Project on lists that span
// projects; Group when any session in the list is in a group, `showGroup`; Status left out where a section's heading already says it, `showStatus`). Rows are memoized; a push that changes one session re-renders one row.
import { useMachineName } from '../machines.ts';
import { memo, useMemo, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { LinkKind, Project, SessionView, WorkspaceState } from '@kestrel/agent-contract/model';
import { statusOf, type Sort, type SortKey } from '@kestrel/agent-contract/shared/status';
import { age, AGENT_LABEL, dotClass, filingMark, projectName, SESSION_MIME, statusText } from '../labels.ts';
import { FilingTag } from '../components/FilingTag.tsx';
import { useRowDot, waitsClass } from '../components/useRowDot.ts';
import { RowMachine } from '../components/RowMachine.tsx';
import { PullRequestSummary } from '../components/PullRequestView.tsx';
import { usePullRequests } from '../components/details/sources.ts';
import { CONVERSATION_ID } from '@kestrel/server/session-documents';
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
  return status === 'working' || status === 'needs-you' || status === 'failed' || status === 'interrupted' ? session.note : '';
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

/** A flat table draws the trunks of ancestor siblings through the rows between them. */
function tableBranches(sessions: readonly SessionView[], depths?: ReadonlyMap<string, number>) {
  const branches = new Map<string, { last: boolean; rails: number[] }>();
  if (!depths) return branches;
  const upcoming = new Set<number>();
  for (const session of [...sessions].reverse()) {
    const depth = depths.get(session.id) ?? 0;
    for (const level of upcoming) if (level > depth) upcoming.delete(level);
    if (depth) {
      branches.set(session.id, { last: !upcoming.has(depth), rails: [...upcoming].filter(level => level < depth) });
      upcoming.add(depth);
    }
  }
  return branches;
}

const Row = memo(function Row({ selectable, checked, toggle, session, projects, origin, showProject, showStatus, compact, openConversation, group, depth = 0, branch }: RowSelection & { selectable: boolean; /** How far the row is indented in a tree (a workstream's page); 0 in a flat list. */ depth?: number; branch?: { last: boolean; rails: number[] }; session: SessionView; projects: readonly Project[]; origin: string | null; showProject: boolean; showStatus: boolean; compact: boolean; openConversation?: boolean; /** Its group's name, '' for none; undefined when there is no Group column. */ group?: string }) {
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
  const onDragStart = (event: DragEvent) => {
    event.dataTransfer.setData(SESSION_MIME, session.id);
    event.dataTransfer.effectAllowed = 'move';
  };
  const imported = importedMark(session);
  return (
    <div className={`trow${checked ? ' checked' : ''}${compact ? ' inbox-row' : ''}${depth > 0 ? ' nested' : ''}`} role="row" aria-level={depth > 0 ? depth + 1 : undefined} draggable onDragStart={onDragStart} onContextMenu={(event) => { if (isTypedText(event.target)) return; event.preventDefault(); openRowMenu('session', session.id, { x: event.clientX, y: event.clientY, open: destinationOf(event) }); }} {...opener(open)}>
      {branch && <span className="table-guides" aria-hidden>
        {branch.rails.map(level => <span className="table-rail" key={level} style={{ '--depth': level } as CSSProperties} />)}
        <span className={`table-branch${branch.last ? ' last' : ''}`} style={{ '--depth': depth } as CSSProperties} />
      </span>}
      <span className="tcell tcell-main" style={depth > 0 ? ({ '--depth': depth } as CSSProperties) : undefined}>
        {selectable && <ListingCheckbox id={session.id} label={session.title} checked={checked} toggle={toggle} />}
        <span className="trow-title-line">
          <button type="button" className={`trow-title trow-title-button${compact ? ' inbox-title' : ''}${waitsClass(dot.waits)}`} title={compact ? session.title : undefined} onClick={e => { e.stopPropagation(); opener(open).onClick(e); }}>{session.title}</button>
          {machine && <RowMachine machine={machine} />}
          {machine && dot.className !== 'none' && <span className={`status-dot ${dot.className}`} role="img" aria-label={dot.label} title={dot.label} />}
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
          {!machine && <span className={`status-dot ${dotClass(session)}`} />}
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
  /** Search, held in the selection bar (needs `selectable`); it stays when nothing matches. */
  search?: ListingSearch;
  /** Drawn in place of the table when no session is listed, under the bar so its search can bring them back. */
  empty?: ReactNode;
}

export function SessionTable({ selectable = false, sessions, workspace, showProject, sort, onSort, bare, openConversation, showStatus = true, showGroup = false, depths, search, empty }: Props) {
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
  async function archiveSelected() {
    const descendants = new Set(selection.selected.flatMap(id => subtreeIds(id, workspace.links).slice(1)));
    await actions.archiveSelectedSessions(selection.selected.filter(id => !descendants.has(id)));
  }
  const branches = useMemo(() => tableBranches(sessions, depths), [sessions, depths]);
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
    {selectable && <ListingControls selection={selection} search={search}>
      <ListingActionButton label="Archive" disabled={!selectedSessions.length || selectedSessions.some(isOpenWork)} onClick={() => void archiveSelected()} menu={{
        label: 'More actions for selected sessions',
        disabled: destinations.length === 0,
        items: [{ id: 'move', label: 'Move to group', children: destinations }],
        onPick: item => void moveSelected(item.id === 'no-group' ? null : item.id.slice('group:'.length)),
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
      {sessions.map((s) => (
        <Row selectable={selectable} checked={selection.picked.has(s.id)} toggle={selection.toggle} key={s.id} session={s} openConversation={openConversation} projects={workspace.projects} origin={originOf(s, workspace)} showProject={showProject} showStatus={showStatus} compact={!!bare} branch={branches.get(s.id)} depth={depths?.get(s.id) ?? 0} {...(withGroup ? { group: groupName(s) } : {})} />
      ))}
    </Listing>}
    </>
  );
}
