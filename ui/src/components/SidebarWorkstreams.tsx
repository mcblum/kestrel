import { rollupLabel } from './useRowDot.ts';
// The sidebar's WORKSTREAMS section: each piece of work that reaches across projects. A workstream
// is drawn as its lead: the session the work was asked in, which brought the others in and answers
// for the whole (shared/workstreams.ts, `workstreamShape`). There is no separate container row and
// no third conversation.
//   - The top row IS the lead session, and behaves as a session row does (Matt, 2026-11-20): its
//     first line is the session's title, it carries the session's pull request and changed-files
//     marks, hovering shows the session's card, a click opens its conversation, a right-click
//     opens the session's menu and a double-click renames the session. Its second line is what
//     makes it a workstream: the workstream's name and how many sessions it delegated to. The
//     chevron folds the sessions under it; folded, the row carries one dot for each kind of state
//     among its sessions (working, then waiting on you, then new), and unfolded the lead's own.
//     The workstream's own things are the two buttons at the row's end: ↗ its page, … its menu
//     (Rename there renames the workstream, on the second line). Where the lead runs a followup, the second line is the
//     way to the run and how it stands instead (followups/plan/RunLine.tsx), and ↗ opens the run's page.
//     After the lead's marks, the count of the open requests of the sessions under it
//     (shared/brought-in-requests.ts), so a folded workstream cannot hide one that needs you.
//   - Under it, joined by the parent-to-child line, are the sessions the lead started (each with
//     its own), then any other member, most recent activity first at each level. Each is two
//     lines: its title, then its project and status.
//   - Workstream rows are most recent first where the session order is recent (`byWorkstreamRecency`), and reorder by drag; a dragged one keeps its place. The rows under one are references: each session stays in
//     its own home too. They take no drops and cannot be reordered; dragging one out to a group, a
//     project or PINNED moves the session itself, not the reference.
//   - A workstream marked complete leaves the list (Matt, 2026-11-28), so finished work can be put out of the
//     way without archiving it. While there is one, the heading's far right says how many ("2 completed"); a click
//     lists them after the open ones, most recent activity first always, and "Hide completed" leaves them out again (the sidebar's `showCompleted`).
//     They come a page at a time (Matt, 2026-11-29; shared/completed-workstreams.ts): the first page, then a Show more
//     row that brings in the next in place, as CODE REVIEWS' row looks. One holding the session in front, or whose
//     page is open, is listed wherever it falls. The heading's count stays the total.
//   - A workstream whose lead is pinned is drawn under PINNED instead (shared/workstream-homes.ts; Matt, 2026-11-29):
//     the same block, dragged as its lead's pin. While a workstream is listed here or there, its lead is not drawn
//     under its project: this row is where it is.
//   - Folded, the section still shows the workstream whose lead is the session in front (`kept`), as a folded
//     project shows the session in front.
// Not drawn at all while there is no workstream.
import { useWorkstreamTint } from '../colours.ts';
import { useMemo, type ReactNode } from 'react';
import { Waypoints } from 'lucide-react';
import type { TreeNode, WorkspaceState, Workstream } from '@kestrel/agent-contract/core';
import { arrange } from '@kestrel/agent-contract/sidebar';
import { counted } from '@kestrel/navigation';
import { orderTree } from '@kestrel/agent-contract/sidebar';
import { rowWaits, workstreamDots } from '@kestrel/agent-contract/core';
import { COMPLETED_PAGE, completedListed } from '@kestrel/navigation';
import { byWorkstreamRecency, delegatedText, isComplete, workstreamShape, workstreamSummary } from '@kestrel/agent-contract/delegation';
import { WORKSTREAM_MIME } from '../labels.ts';
import { cardTrigger } from '../hoverCardState.ts';
import { activeRoute, openSession, openView, type Route } from '../route.ts';
import { actions, useApp } from '../store.ts';
import { tabActions, useSessionOrder, useTabs } from '../tabsStore.ts';
import { CompletedSwitch, Heading, useSectionOpen } from './SidebarHeading.tsx';
import { RenameInput } from './SidebarRename.tsx';
import { FoldToggle, RollupDots, RowMore, RowOpen, rowOpener, useFold } from './SidebarRowParts.tsx';
import { RowIcons } from './RowIcons.tsx';
import { RowMachine } from './RowMachine.tsx';
import { useMachineName } from '../machines.ts';
import { InTag, InWorkstream, startDrag, useReorderTarget } from './sidebarDrag.ts';
import { listedWorkstreams, type WorkstreamHomes } from '@kestrel/navigation';
import { SESSION_MIME } from '../labels.ts';
import { openPath, pathStep } from './sidebarPath.ts';
import { rowDotClass, waitsClass } from './useRowDot.ts';
import { RunLine, useRunLedBy } from '../followups/plan/RunLine.tsx';
import { useBroughtIn } from '../broughtIn.ts';
import { BroughtInMark } from './BroughtInRequests.tsx';
import { workstreamRequestsDescription } from '@kestrel/code-review';

const NO_ORDER: readonly string[] = [];
/** A workstream is open until folded: its fold key is in `collapsed` while it is shut, as a group's is. */
const foldKey = (id: string) => `workstream:${id}`;
/** What `renaming` holds while the lead session is renamed in the workstream's row; its own row elsewhere uses the session's id. */
const leadRename = (sessionId: string) => `workstream-lead:${sessionId}`;

interface BlockProps {
  workstream: Workstream;
  present: readonly string[];
  /** Drawn under PINNED by its lead's pin: dragged as that session, and reordered by PINNED. */
  pinned?: boolean;
  /** Drawn alone because its section is folded and its lead is the session in front: what is under it stays hidden, and the chevron opens the whole way to it (`path`, sidebarPath.ts). */
  kept?: boolean;
  /** The containers above it, as sidebarPath steps, for a chevron that opens the way to it. */
  path?: string;
  /** It can be dragged into place and takes drops: an open one. A complete one is listed by recency and does neither. */
  reorders: boolean;
  /** The workstream's page is the open page. */
  onPage: boolean;
  activeId: string | null;
  workspace: WorkspaceState;
  renderNode: (node: TreeNode) => ReactNode;
}

export function WorkstreamBlock({ workstream, present, pinned = false, kept = false, path = '', reorders, onPage, activeId, workspace, renderNode }: BlockProps) {
  const { id, name, sessionIds } = workstream;
  const fold = useFold(foldKey(id));
  // Kept below a folded section: drawn folded, and its chevron opens the section too.
  const open = fold.open && !kept;
  const toggle = kept ? () => openPath({ kind: 'workstream', id }, [path, pathStep('workstream', id)]) : fold.toggle;
  const seen = useApp((s) => s.seen);
  const renaming = useApp((s) => s.renaming === id);
  const byId = useApp((s) => s.sessionsById);
  // The lead, and under it the sessions it brought in, most recent activity first at each level.
  const shape = useMemo(() => workstreamShape(workstream, workspace.links), [workstream, workspace.links]);
  const renamingLead = useApp((s) => shape.leadId !== null && s.renaming === leadRename(shape.leadId));
  const under = useMemo(() => (open ? orderTree(shape.under, (sessionId) => byId.get(sessionId), 'recent', NO_ORDER) : []), [open, shape, byId]);
  const lead = shape.leadId ? byId.get(shape.leadId) : undefined;
  const machine = useMachineName(lead?.runsOn) ?? (!lead ? workstream.heldOn?.name : undefined);
  // The open requests of the sessions it brought in, so a folded workstream cannot hide them.
  const broughtIn = useBroughtIn(shape.leadId);
  const viaReference = useApp((s) => lead !== undefined && s.openedFromReference === lead.id);
  // Folded, one dot per kind of state among its sessions; unfolded, the lead's alone (status.ts, `workstreamDots`).
  const rawDots = useMemo(() => workstreamDots(workspace.sessions, sessionIds, shape.leadId, !open, seen), [workspace.sessions, sessionIds, shape.leadId, open, seen]);
  const dots = useMemo(() => rawDots.map(rowDotClass), [rawDots]);
  const summary = useMemo(() => workstreamSummary(sessionIds.flatMap((sessionId) => byId.get(sessionId) ?? [])), [sessionIds, byId]);
  const delegated = delegatedText(lead ? sessionIds.length - 1 : sessionIds.length);
  const reorder = useReorderTarget(WORKSTREAM_MIME, (moving, after) => reorders && moving !== id && present.includes(moving) && tabActions.placeWorkstream(present, moving, id, after));
  // The row stands for the lead's conversation: it is the highlighted row when that was opened from
  // here (or the workstream's page is open), and only marks it as open when it was opened elsewhere.
  const leadOpen = lead !== undefined && activeId === lead.id;
  const run = useRunLedBy(shape.leadId);
  const onRun = useTabs((v) => { const view = activeRoute(v)?.view; return run !== undefined && view?.kind === 'followup' && view.id === run.id; });
  const state = onPage || onRun || (leadOpen && viaReference) ? ' active' : leadOpen ? ' open-elsewhere' : '';
  // The workstream's own colour, if it has one: its icon and the connectors to its immediate children (colours.ts).
  const tint = useWorkstreamTint(id);
  const openLead = (newTab: boolean) => {
    if (!lead) return openView({ kind: 'workstream', id }, newTab);
    actions.openedFrom(lead.id, true);
    openSession(lead.id, newTab);
  };
  return (
    <div className={`tag-block workstream-block${reorders && reorder.edge ? ` drop-${reorder.edge}` : ''}${tint.className}`} style={tint.style} {...(reorders ? reorder.props : {})}>
      <div className="fold-row">
        <div
          className={`side-link tag-link workstream-link${state}`}
          // One menu for the workstream wherever it is asked for: a right-click here, its …, its tab (Matt, 2026-11-22).
          data-menu-kind="workstream"
          data-menu-id={id}
          {...rowOpener(openLead)}
          // Under PINNED it is its lead's pin: dragged as that session, so PINNED reorders it and a drop elsewhere unpins it.
          draggable={(pinned ? !!lead : reorders) && !renaming && !renamingLead}
          onDragStart={pinned && lead ? startDrag(SESSION_MIME, lead.id) : reorders ? startDrag(WORKSTREAM_MIME, id) : undefined}
          // The lead's title renames as a session's does; with no lead the second line names the workstream, on any computer (Matt, 2026-12-20).
          onDoubleClick={() => actions.startRename(lead ? leadRename(lead.id) : id)}
          {...(lead && !renaming && !renamingLead ? cardTrigger({ kind: 'session', id: lead.id, lineage: { text: `Leads the workstream ${name} · ${summary}` } }) : {})}
        >
          <button type="button" className="sidebar-row-target" aria-label={lead?.title ?? name}
            aria-description={`Leads the workstream ${name}: ${summary}${machine ? ` · ${lead ? 'Runs' : 'Held'} on ${machine}` : ''}`} />
          <Waypoints aria-hidden />
          <span className="fold-label workstream-label">
            <span className="workstream-first">
              <span className={`tree-main${lead && renamingLead ? '' : waitsClass(rowWaits(rawDots))}`}>
                {lead && renamingLead ? <RenameInput label="Session name" value={lead.title} onDone={(next) => next !== lead.title && void actions.renameSession(lead.id, next)} /> : <>{machine && <RowMachine machine={machine} held={!lead} />}{lead ? lead.title : name}</>}
              </span>
              {/* After the title, as a project's chevron follows its name (Matt, 2026-11-22). */}
              <FoldToggle open={open} toggle={toggle} label={`the sessions of ${name}`} />
            </span>
            {run && !renaming ? <RunLine row={run} isComplete={isComplete(workstream)} /> : <span className="tree-where">
              {renaming ? (
                <RenameInput label="Workstream name" value={name} onDone={(next) => next !== name && void actions.renameWorkstream(id, next)} />
              ) : (
                <>
                  {/* First, so a narrow sidebar that cuts the line still says it. */}
                  {isComplete(workstream) && 'Complete · '}
                  {lead ? `${name} · ${delegated}` : delegated}
                </>
              )}
            </span>}
          </span>
          {/* The row's end marks, in one box at least as wide as the ↗ and … that take their place on hover or
              focus (organize.css), so the title does not move between the two. */}
          <span className="workstream-marks">
            <RollupDots dots={dots} folded={!open} />
            {/* The lead's own pull request and changed files, as on its row anywhere else. */}
            {lead && <RowIcons session={lead} hasDot={dots.length > 0} />}
            {/* After them, on the first line: how many open requests the sessions under it have, as the icon and a number, red with a cross when one needs you. */}
            {broughtIn && <BroughtInMark rollup={broughtIn} description={workstreamRequestsDescription(broughtIn)} />}
          </span>
        </div>
        {run ? <RowOpen view={{ kind: 'followup', id: run.id }} name={run.title} what="run" /> : <RowOpen view={{ kind: 'workstream', id }} name={name} what="workstream" />}
        <RowMore kind="workstream" id={id} name={name} />
      </div>
      {open && under.length > 0 && (
        <InTag.Provider value>
          <InWorkstream.Provider value>
            <ul className="tree tree-children">{under.map(renderNode)}</ul>
          </InWorkstream.Provider>
        </InTag.Provider>
      )}
    </div>
  );
}

export function SidebarWorkstreams({ workspace, homes, route, activeId, renderNode }: { workspace: WorkspaceState; /** Which are drawn under PINNED instead (shared/workstream-homes.ts). */ homes: WorkstreamHomes; route: Route | null; activeId: string | null; renderNode: (node: TreeNode) => ReactNode }) {
  const order = useTabs((v) => v.sidebar.workstreamOrder ?? NO_ORDER);
  const recent = useSessionOrder() === 'recent';
  const byId = useApp((s) => s.sessionsById);
  // Those drawn under PINNED (their lead is pinned) are not listed here too.
  const here = useMemo(() => listedWorkstreams(workspace.workstreams, homes), [workspace.workstreams, homes]);
  // Most recent first (its most recent session's, working now first: `byWorkstreamRecency`) where the order is recent;
  // a workstream the user dragged into place keeps that place either way.
  const workstreams = useMemo(() => arrange(recent ? byWorkstreamRecency(here, (id) => byId.get(id)) : here, (w) => w.id, order), [here, order, recent, byId]);
  const open = useSectionOpen('workstreams');
  const showCompleted = useTabs((v) => v.sidebar.showCompleted === true);
  const pages = useApp((s) => s.completedPages);
  // The complete ones are always most recent first, whatever the session order and wherever one was once dragged.
  const done = useMemo(() => byWorkstreamRecency(here.filter(isComplete), (id) => byId.get(id)), [here, byId]);
  // Every hook is above this: the section stays mounted while the first workstream appears and the last one goes.
  if (workstreams.length === 0) return null;
  const shown = route?.view.kind === 'workstream' ? route.view.id : null;
  const completed = done.length;
  // Those still open first, in their order (a drag reorders among them); then, while they are shown, the complete ones.
  const stillOpen = workstreams.filter((w) => !isComplete(w));
  // A page at a time; the one holding the session in front, or whose page is open, wherever it falls.
  const page = completedListed(done, pages, (w) => w.id === shown || (activeId !== null && w.sessionIds.includes(activeId)));
  const listed = showCompleted ? [...stillOpen, ...page.shown] : stillOpen;
  const present = stillOpen.map((w) => w.id);
  // Folded, the workstream drawn in place of the session in front (its lead) stays in sight.
  const keptId = !open && activeId ? homes.drawnBy.get(activeId) : undefined;
  const kept = keptId && !homes.pinnedWorkstreams.has(keptId) ? workstreams.find((w) => w.id === keptId) : undefined;
  return (
    <>
      <Heading
        title="WORKSTREAMS"
        id="workstreams"
        end={<CompletedSwitch count={completed} shown={!!showCompleted} noun="workstream" toggle={tabActions.toggleShowCompleted} />}
      />
      {kept && <WorkstreamBlock workstream={kept} present={present} kept path={pathStep('section', 'workstreams')} reorders={false} onPage={shown === kept.id} activeId={activeId} workspace={workspace} renderNode={renderNode} />}
      {open && listed.map((w) => <WorkstreamBlock key={w.id} workstream={w} present={present} reorders={!isComplete(w)} onPage={shown === w.id} activeId={activeId} workspace={workspace} renderNode={renderNode} />)}
      {open && showCompleted && page.left > 0 && (
        <button type="button" className="side-link review-more" title={`List the next ${counted(Math.min(page.left, COMPLETED_PAGE), 'completed workstream')}`} onClick={() => actions.showMoreCompleted(true)}>
          <span className="link-label">Show more</span>
          <span className="link-count">{page.left} more</span>
        </button>
      )}
    </>
  );
}
