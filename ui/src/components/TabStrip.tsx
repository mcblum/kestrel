import { CalendarClock, Factory, FileText, Files } from 'lucide-react';
import type { Sourced } from '@kestrel/agent-contract/core';
import type { ArtifactLibrary } from '@kestrel/artifacts';
import { LIBRARY_PATH } from '../artifacts/library.ts';
import { memo, useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { Columns2, Code, Eye, GitPullRequest, Import, LayoutDashboard, Plus, Rows3, Sparkles, Tag, Ticket, Waypoints, X } from 'lucide-react';
import { MAX_TABS, type TabsState, type Tab } from '@kestrel/agent-contract/sidebar';
import { openNewSession } from '../commands.ts';
import { useRowDot } from './useRowDot.ts';
import { actions, drafts, useApp } from '../store.ts';
import { tabActions } from '../tabsStore.ts';
import { destinationOf, splitItem } from '../splitNavigation.ts';
import { opener, tabRoute, wantsNewTab } from '../route.ts';
import { viewTitle } from '../pages/viewTitle.ts';
import { tabMenuRow } from '@kestrel/navigation';
import { contextMenu } from '../menuState.ts';
import { openRowMenu } from './sidebarMenuTarget.ts';
import { RenameInput } from './SidebarRename.tsx';
import { tabName, tabRenameKey } from './tabRename.ts';
import { isTypedText } from '../typed-text.ts';

const tabMime = (side: string) => 'application/x-kestrel-tab-' + side;

const TabButton = memo(function TabButton({ tab, index, active, pinned, side }: { side: string; tab: Tab; index: number; active: boolean; /** The only tab left: it has no close button. */ pinned: boolean }) {
  const session = useApp((s) => (tab.kind === 'session' ? s.sessionsById.get(tab.sessionId) : undefined));
  const [over, setOver] = useState(false);
  const route = tabRoute(tab);
  const workspace = useApp((s) => (route ? s.workspace : null));
  const jobId = route?.view.kind === 'jobs' ? route.view.id : undefined;
  const jobName = useApp(s => jobId ? s.jobs?.find(job => job.id === jobId)?.def.name : undefined);
  // An artifact's tab is named by the artifact, as the library holds it (artifacts/library.ts).
  const artifactId = route?.view.kind === 'artifact' ? route.view.id : undefined;
  const artifactName = useApp((s) => {
    if (!artifactId) return undefined;
    const held = s.resources.get(LIBRARY_PATH) as Sourced<ArtifactLibrary> | undefined;
    return held?.state === 'ready' ? held.value.artifacts.find((r) => r.id === artifactId)?.name : undefined;
  });
  const title = jobName ? (route?.view.kind === 'jobs' && route.view.edit ? `Edit ${jobName}` : jobName) : artifactName && route?.view.kind === 'artifact' ? (route.view.rename ? `Rename ${artifactName}` : artifactName) : route ? viewTitle(route.view, workspace) : tab.kind === 'new' ? 'New session' : (session?.title ?? 'Session');
  const name = tabName(tab, route?.view ?? null, workspace, { session, artifact: artifactId && artifactName ? { id: artifactId, name: artifactName } : undefined });
  const renaming = useApp((s) => s.renaming === tabRenameKey(tab.id)) && name !== null;
  const rename = name ? () => actions.startRename(tabRenameKey(tab.id)) : undefined;
  const row = useRowDot(session);
  // Nothing new to read: a faint ring holds the dot's place, so the title never shifts.
  const dot = row.className === 'none' ? { className: 'read', label: 'Nothing new' } : row;
  const unsent = tab.kind === 'new' && drafts.get(`tab:${tab.id}`).trim() !== '';
  // The tab in front is always reachable: brought into view when it becomes active.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  const openCopy = () => {
    if (tab.kind === 'new') tabActions.showDraftHere(tab.id);
    else tabActions.open(tab.kind === 'page' ? { kind: 'page', path: tab.path } : { kind: 'session', sessionId: tab.sessionId });
  };
  const handlers = opener(() => tabActions.activate(tab.id), openCopy);

  const onDragStart = (e: DragEvent) => {
    e.dataTransfer.setData(tabMime(side), tab.id);
    e.dataTransfer.effectAllowed = 'move';
  };
  const accepts = (e: DragEvent) => !pinned && e.dataTransfer.types.includes(tabMime(side));

  const Main = renaming ? 'div' : 'button';

  return (
    <div
      ref={ref}
      className={`tab${active ? ' active' : ''}${over ? ' drop-over' : ''}${pinned ? ' pinned' : ''}`}
      role="tab"
      aria-selected={active}
      onContextMenuCapture={handlers.onContextMenuCapture}
      draggable={!pinned && !renaming}
      onDragStart={onDragStart}
      onDragOver={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const id = e.dataTransfer.getData(tabMime(side));
        if (id && accepts(e)) (e.preventDefault(), tabActions.move(id, index));
      }}
      onMouseDown={(e) => e.button === 1 && !pinned && (e.preventDefault(), tabActions.close(tab.id))}
      // A right-click opens the menu of what the tab holds, the same as its sidebar row's (shared/tab-menu.ts).
      onContextMenu={(e) => {
        const row = tabMenuRow(tab, route?.view ?? null);
        if ((!row && !rename) || isTypedText(e.target)) return;
        e.preventDefault();
        const open = destinationOf(e);
        // An artifact has no sidebar row: its tab's menu is its own.
        if (!row) return contextMenu.open(e.clientX, e.clientY, [...(open ? [splitItem()] : []), { id: 'rename', label: 'Rename' }], { ...(open ? { onSplit: () => tabActions.openInSplit(open) } : {}), onPick: rename });
        openRowMenu(row.kind, row.id, { x: e.clientX, y: e.clientY, open, rename });
      }}
    >
      {/* A double-click renames, as on a sidebar row. While it is renamed the tab is no button: the box has the keys. */}
      <Main className="tab-main" {...(renaming ? {} : { tabIndex: active ? 0 : -1, onClick: handlers.onClick, onDoubleClick: (e: MouseEvent) => !wantsNewTab(e) && rename?.(), title })}>
        {route ? route.view.kind === 'jobs' ? <CalendarClock aria-hidden /> : route.view.kind === 'artifacts' ? <Files aria-hidden /> : route.view.kind === 'artifact' ? <FileText aria-hidden /> : route.view.kind === 'factories' ? <Factory aria-hidden /> : route.view.kind === 'tag' ? <Tag aria-hidden /> : route.view.kind === 'workstream' ? <Waypoints aria-hidden /> : route.view.kind === 'pull-requests' ? <GitPullRequest aria-hidden /> : route.view.kind === 'code-reviews' || route.view.kind === 'review-request' ? <Eye aria-hidden /> : route.view.kind === 'tickets' || route.view.kind === 'ticket' ? <Ticket aria-hidden /> : route.view.kind === 'code' ? <Code aria-hidden /> : route.view.kind === 'whats-new' ? <Sparkles aria-hidden /> : route.view.kind === 'import' ? <Import aria-hidden /> : route.view.kind === 'feed' ? <Rows3 aria-hidden /> : <LayoutDashboard aria-hidden /> : tab.kind === 'new' ? <Plus aria-hidden /> : <span className={`status-dot ${dot.className}`} aria-label={dot.label || undefined} />}
        <span className="tab-title">{renaming ? <RenameInput label={name.label} value={name.value} stem={name.stem} onDone={(next) => next !== name.value && void name.save(next)} /> : title}</span>
        {unsent && <span className="tab-unsent" title="Unsent message" />}
      </Main>
      {!pinned && (
        <button className="tab-close" aria-label={`Close ${title}`} onClick={() => tabActions.close(tab.id)}>
          <X aria-hidden />
        </button>
      )}
    </div>
  );
});

export function TabStrip({ group, side, split, total }: { group: TabsState; side: string; split: boolean; total: number }) {
  const { tabs, activeId } = group;
  const label = split ? 'Join workspaces' : 'Split workspace';
  return (
    <div className="tab-strip">
      <div className="tab-scroll" role="tablist" aria-label={split ? `${side} workspace tabs` : "Open tabs"}>
        {tabs.map((tab, i) => (
          <TabButton key={tab.id} tab={tab} index={i} active={tab.id === activeId} side={side} pinned={total === 1} />
        ))}
      </div>
      <button className="tab-new" aria-label="New session" title="New session in a new tab (⌘ T)" onClick={() => openNewSession({}, true)}>
        <Plus aria-hidden />
      </button>
      {(!split || side === 'right') && <button className="tab-new" aria-label={label} title={label}
        disabled={!split && total >= MAX_TABS} onClick={split ? tabActions.joinWorkspace : tabActions.splitWorkspace}>
        <Columns2 aria-hidden />
      </button>}
    </div>
  );
}
