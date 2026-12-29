// Which context menu a sidebar row gets. One place for the right-click on a row and the row's …
// button, so the two always open the same menu (menu.ts holds the items themselves).
import { isFoldLink, subtreeIds } from '@kestrel/agent-contract/core';
import { isArchived, isComplete, isOpenWork, leadOf } from '@kestrel/agent-contract/delegation';
import type { PinKind, WorkspaceState } from '@kestrel/agent-contract/core';
import { sidebarMenu, type MenuTarget } from '@kestrel/agent-contract/core';
import { isPinned } from '@kestrel/agent-contract/sidebar';
import { hostTerms } from '@kestrel/agent-contract/core';
import { fitsGroup } from '@kestrel/agent-contract/projects';
import { projectOn } from '@kestrel/agent-contract/delegation';
import { awaitsContinuing } from '@kestrel/imported-sessions';
import { removeBlockedShort, workstreamOf } from '@kestrel/agent-contract/delegation';
import type { Seen } from '@kestrel/agent-contract/core';
import { readAlongMany, unreadAlong, unreadOf } from '@kestrel/conversation';
import type { FolderApp } from '@kestrel/agent-contract/core';
import { openSession, openView } from '../route.ts';
import { splitItem, type OpenDestination } from '../splitNavigation.ts';
import { tabActions } from '../tabsStore.ts';
import { contextMenu } from '../menuState.ts';
import { heldFolderApps, loadFolderApps } from './folderApps.ts';
import { appStore } from '../store.ts';
import { projectPathOf } from './projectLabels.ts';
import { isUnread } from '@kestrel/agent-contract/core';

/** What a row says about itself in `data-menu-kind`. */
export type RowKind = 'overview' | 'session' | 'folder' | 'project' | 'tag' | 'workstream';

const busy = isOpenWork;
/** The apps a session's or project's folder can be opened in, once the server has said (folderApps.ts). */
const openIn = (): { openIn?: { apps: readonly FolderApp[]; defaultId: string | null } } => {
  const held = heldFolderApps();
  return held ? { openIn: { apps: held.apps, defaultId: held.defaultApp } } : {};
};

/** Only the Mac app can show a folder in Finder; the browser build offers Copy path alone. */
const canReveal = () => Boolean(window.kestrelShell?.reveal);

function sessionTarget(ws: WorkspaceState, id: string, seen: Seen | null, pinned: boolean): MenuTarget {
  const s = ws.sessions.find((x) => x.id === id);
  if (!s) return { kind: 'empty' };
  // The projects it may move to: this computer's, or for one another computer runs, that computer's (`projectOn`).
  const elsewhere = ws.projects.filter((p) => (s.runsOn ? projectOn(p, s.runsOn) !== undefined : !p.away) && p.id !== (s.landedIn ?? s.startedIn));
  // Archived ones too: a session can be taken out of a workstream that is put away.
  const workstream = workstreamOf([...ws.workstreams, ...ws.archivedWorkstreams], id);
  const subtree = new Set(subtreeIds(id, ws.links));
  const busyChild = ws.sessions.some((child) => child.id !== id && subtree.has(child.id) && busy(child));
  return {
    kind: 'session',
    busyChild,
    sessionId: id,
    foldLinkId: ws.links.find((link) => link.childId === id && isFoldLink(link))?.id,
    agent: s.agent,
    markedComplete: s.markedComplete,
    running: busy(s),
    groupId: s.groupId,
    branch: s.branch,
    path: s.worktreePath,
    unread: seen ? isUnread(s, seen) : undefined,
    // Mark as read takes along what is drawn under the row; another computer's sessions too, the record being the account's.
    ...(seen ? { unreadAlong: unreadAlong(id, { sessions: ws.sessions, links: ws.links, workstreams: ws.workstreams }, seen) } : {}),
    // Only groups it may join: a project's group takes only that project's sessions.
    groups: ws.groups.filter((g) => fitsGroup(g, s)).map((g) => ({ id: g.id, name: g.name })),
    projects: elsewhere.map((p) => ({ id: p.id, name: p.name })),
    pinned,
    canReveal: canReveal(),
    ...openIn(),
    ...(workstream ? { workstream: { id: workstream.id, name: workstream.name, refusal: removeBlockedShort(workstream, s.id) } } : {}),
    // Not yet continued, in a project or not: filed in any project of this computer, its own included, or in none.
    ...(awaitsContinuing(s) ? { imported: { projects: ws.projects.filter((p) => !p.away).map((p) => ({ id: p.id, name: p.name })) } } : {}),
    ...(awaitsContinuing(s) ? { notContinued: true as const } : {}),
  };
}

function projectTarget(ws: WorkspaceState, id: string, pinned: boolean, seen: Seen | null): MenuTarget {
  const inProject = (x: { startedIn: string | null; landedIn: string | null }) => x.startedIn === id || x.landedIn === id;
  const live = ws.sessions.filter(inProject);
  const sessionCount = live.length + ws.archived.sessions.filter(inProject).length;
  const project = ws.projects.find((p) => p.id === id);
  const unread = seen ? unreadOf(readAlongMany(live.map(s => s.id), ws), ws.sessions, seen) : [];
  return { kind: 'project', projectId: id, unreadAlong: unread, name: project?.name ?? 'this project', sessionCount, path: projectPathOf(project), running: live.some(busy), pinned, canReveal: canReveal(), ...openIn(), ...(project?.away ? { away: true, ...(project.elsewhere?.machines[0] ? { awayOn: project.elsewhere.machines[0].name } : {}) } : {}) };
}

/** Opened from the item's own page header, the menu has no way to that page. */
function withPlace(target: MenuTarget, onPage: boolean): MenuTarget {
  if (onPage && target.kind === 'ticket') return { ...target, details: false };
  return onPage && (target.kind === 'project' || target.kind === 'folder' || target.kind === 'workstream') ? { ...target, onPage } : target;
}

/** The menu target for the row of `kind` and `id`; anything else is the sidebar's empty space. */
export function menuTargetFor(ws: WorkspaceState, kind: string | undefined, id: string, seen: Seen | null): MenuTarget {
  const pinned = (pinKind: PinKind) => isPinned(ws.pins, pinKind, id);
  if (kind === 'overview') return { kind: 'overview' };
  if (kind === 'pinned') return { kind: 'pinned' };
  if (kind === 'session') return sessionTarget(ws, id, seen, pinned('session'));
  if (kind === 'project') return projectTarget(ws, id, pinned('project'), seen);
  if (kind === 'tag') return { kind: 'tag', tag: id };
  if (kind === 'review') {
    const held = appStore.get().reviewRequests;
    const waiting = held.requests.find((r) => r.key === id) ?? held.approved.find((r) => r.key === id);
    const request = waiting ?? held.dismissed.find((r) => r.key === id);
    const sessionId = ws.sessions.find((s) => s.review?.key === id)?.id;
    return {
      kind: 'review',
      key: id,
      pinned: pinned('review'),
      unread: held.unread.includes(id),
      ...(request && !waiting ? { dismissed: true } : {}),
      ...(request?.url ? { url: request.url, service: hostTerms(request.host).service } : {}),
      ...(sessionId ? { sessionId } : {}),
    };
  }
  if (kind === 'ticket') {
    const held = appStore.get().tickets;
    const closed = held.closed.some((t) => t.key === id);
    const dismissed = held.dismissed.some((t) => t.key === id);
    const ticket = held.tickets.find((t) => t.key === id) ?? held.dismissed.find((t) => t.key === id) ?? held.closed.find((t) => t.key === id);
    if (!ticket) return { kind: 'empty' };
    return {
      kind: 'ticket',
      key: id,
      // A closed ticket has no read state and is not dismissed or restored.
      ...(closed ? { canDismiss: false } : { unread: held.unread.includes(id) }),
      ...(dismissed ? { dismissed: true } : {}),
      ...(ticket.url ? { url: ticket.url, tracker: ticket.tracker } : {}),
    };
  }
  if (kind === 'workstream') {
    const workstream = ws.workstreams.find((w) => w.id === id) ?? ws.archivedWorkstreams.find((w) => w.id === id);
    if (!workstream) return { kind: 'empty' };
    const members = new Set(workstream.sessionIds);
    const inSight = ws.sessions.filter((s) => members.has(s.id));
    // Pinned by its lead's pin, while it is listed (an archived one is not drawn in the sidebar).
    const lead = leadOf(workstream);
    const pinsLead = lead !== null && !isArchived(workstream) && ws.sessions.some((s) => s.id === lead);
    return { kind: 'workstream', workstreamId: id, name: workstream.name, running: inSight.some(busy), members: inSight, ...(seen ? { unreadAlong: unreadOf(readAlongMany(workstream.sessionIds, { links: ws.links, workstreams: [] }), ws.sessions, seen) } : {}), complete: isComplete(workstream), archived: isArchived(workstream), ...(pinsLead ? { lead: { sessionId: lead, pinned: isPinned(ws.pins, 'session', lead) } } : {}) };
  }
  if (kind === 'folder') {
    const inFolder = ws.sessions.filter((x) => x.groupId === id);
    const group = ws.groups.find((g) => g.id === id);
    const projectId = group?.projectId ?? null;
    // A project's group stays in its project; a Sessions-list group may move into any project.
    const where = projectId ? { projectId } : { projects: ws.projects.filter((p) => !p.away).map((p) => ({ id: p.id, name: p.name })) };
    return { kind: 'folder', groupId: id, name: group?.name ?? 'this group', sessionCount: inFolder.length, hasPinnedMembers: inFolder.some(s => isPinned(ws.pins, 'session', s.id)), running: inFolder.some(busy), pinned: pinned('group'), ...where };
  }
  return { kind: 'empty' };
}

/** Where a row's menu opens: at a right-click's point, or from its … button. */
export type RowMenuAt = ({ x: number; y: number } | { from: Element; gap: number; returnFocus?: HTMLElement }) & { open?: OpenDestination; /** Renames it where the menu was opened, not in its sidebar row. */ rename?: () => void };

/** Open the menu of a row; `onPage` when opened from that item's own page. */
export function openRowMenu(kind: string | undefined, id: string, at: RowMenuAt, onPage = false, nestedPin = false): void {
  const show = () => {
    const ws = appStore.get().workspace;
    if (!ws) return;
    const target = withPlace(menuTargetFor(ws, kind, id, appStore.get().seen), onPage);
    const items = sidebarMenu(target.kind === 'session' && nestedPin ? { ...target, nestedInPinned: true } : target);
    const tabItem = items.find(item => item.action?.type === 'open-new-tab')?.action;
    let open = at.open;
    if (!open && tabItem?.type === 'open-new-tab') {
      const dest = tabItem.item;
      open = newTab => dest.kind === 'session' ? openSession(dest.id, newTab) : openView(dest, newTab);
    }
    if (!open && target.kind === 'review') open = newTab => target.sessionId ? openSession(target.sessionId, newTab) : openView({ kind: 'review-request', id }, newTab);
    if (!open && target.kind === 'ticket') open = newTab => openView({ kind: 'ticket', id }, newTab);
    if (open) {
      const index = items.findIndex(item => item.action === tabItem && tabItem !== undefined);
      items.splice(index + 1, 0, splitItem());
    }
    const onSplit = open && (() => tabActions.openInSplit(open));
    if ('from' in at) contextMenu.openFrom(at.from, items, { gap: at.gap, returnFocus: at.returnFocus, onSplit, onRename: at.rename });
    else contextMenu.open(at.x, at.y, items, { onSplit, onRename: at.rename });
  };
  // The first menu asks which apps can open a folder (a local answer, held from then on) so it
  // can offer Open in; if that cannot be had, the menu opens without it.
  if (kind === 'review' || kind === 'ticket' || heldFolderApps()) show();
  else void loadFolderApps().then(show, show);
}
