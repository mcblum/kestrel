// A window's own archive of a session shows at once (Matt, 2026-11-30: "I'd like to remove it from the sidebar right
// away"): the sessions it asked to archive leave the sidebar the moment it is clicked, while the request goes, and come
// back only if it is refused. Pure and browser-safe: the window keeps the ids in one store slice (ui/src/store.ts,
// `archiving`) and draws the sidebar from `withArchiving`; once the server's state has them archived they leave the
// slice (`stillArchiving`). What one push of the workspace says about archives to the window that takes it is one step,
// `archivePush`.
import type { TreeNode, WorkspaceState } from '@kestrel/agent-contract/model';
import { isOpenWork } from '@kestrel/agent-contract/shared/workstreams';
import { liftOut } from './pinned-homes.ts';
import { subtreeIds } from '@kestrel/agent-contract/tree';
import { archiveRefusalsSince, type ArchiveRefusalNotice } from './archive-refusal.ts';
import { archivedElsewhere } from '@kestrel/agent-host/shared/session-archive';

/** `nodes` without the rows of `ids` (and what hangs under them); the same array, and the same rows, where nothing went. */
function pruned(nodes: TreeNode[], ids: ReadonlySet<string>): TreeNode[] {
  let changed = false;
  const out = nodes.flatMap((node): TreeNode[] => {
    if (ids.has(node.sessionId)) {
      changed = true;
      return [];
    }
    const children = pruned(node.children, ids);
    if (children === node.children) return [node];
    changed = true;
    return [{ ...node, children }];
  });
  return changed ? out : nodes;
}

/**
 * `state` as the sidebar draws it while the sessions of `ids` are being archived: out of every list, their rows out of
 * the trees and their pins out of PINNED, and listed under Archived. `state` itself when none of them is in sight, and
 * every list nothing left keeps its identity, so rows that did not change are not drawn again.
 */
export function withArchiving(state: WorkspaceState, ids: ReadonlySet<string>): WorkspaceState {
  if (ids.size === 0 || !state.sessions.some((s) => ids.has(s.id))) return state;
  const going = state.sessions.filter((s) => ids.has(s.id));
  const trees: Record<string, TreeNode[]> = {};
  for (const [key, nodes] of Object.entries(state.trees)) trees[key] = pruned(nodes, ids);
  const pins = state.pins.filter((p) => !(p.kind === 'session' && ids.has(p.id)));
  return {
    ...state,
    sessions: state.sessions.filter((s) => !ids.has(s.id)),
    links: state.links.filter((l) => !ids.has(l.childId) && !ids.has(l.parentId)),
    trees,
    pins: pins.length === state.pins.length ? state.pins : pins,
    archived: { ...state.archived, sessions: [...state.archived.sessions, ...going] },
  };
}

export function inCompletedSessions(session: WorkspaceState['sessions'][number]) {
  return session.markedComplete && !isOpenWork(session) && !session.filing.projectId && session.filing.status !== 'hidden';
}

/** Where a marked session appears once the sidebar applies completion. */
export function completionVisibility(session: WorkspaceState['sessions'][number], pinned: boolean, showCompletedSessions = false) {
  if (!session.markedComplete || isOpenWork(session)) return 'visible';
  if (showCompletedSessions && inCompletedSessions(session)) return 'visible';
  return pinned ? 'pinned' : 'hidden';
}

/** A sidebar selector per window. Keep the filtered lists across pushes that only change hidden sessions. */
export function createCompletionProjection() {
  let previous: { source: WorkspaceState; shown: WorkspaceState; hidden: Set<string> } | undefined;
  return (state: WorkspaceState): WorkspaceState => {
    if (previous?.source === state) return previous.shown;
    const prior = previous;
    if (prior && prior.source.sessions === state.sessions && prior.source.pins === state.pins &&
        prior.source.trees === state.trees && prior.source.workstreams === state.workstreams) {
      const { sessions, trees, workstreams } = prior.shown;
      const shown = { ...state, sessions, trees, workstreams };
      previous = { ...prior, source: state, shown };
      return shown;
    }
    const pinned = new Set(state.pins.filter((p) => p.kind === 'session').map((p) => p.id));
    const hidden = new Set(state.sessions.filter((s) => completionVisibility(s, pinned.has(s.id)) === 'hidden').map((s) => s.id));
    if (!hidden.size) {
      previous = undefined;
      return state;
    }
    const sameHidden = prior && prior.hidden.size === hidden.size && [...hidden].every((id) => prior.hidden.has(id));
    const visible = state.sessions.filter((s) => !hidden.has(s.id));
    const sessions = prior && visible.length === prior.shown.sessions.length && visible.every((s, i) => prior.shown.sessions[i] === s)
      ? prior.shown.sessions : visible;
    const trees = sameHidden && prior.source.trees === state.trees ? prior.shown.trees :
      Object.fromEntries(Object.entries(state.trees).map(([key, nodes]) => [key, liftOut(nodes, hidden)]));
    const workstreams = sameHidden && prior.source.workstreams === state.workstreams ? prior.shown.workstreams :
      state.workstreams.flatMap((w) => {
        if (!w.sessionIds.some((id) => hidden.has(id))) return [w];
        if (w.sessionIds.every((id) => hidden.has(id))) return [];
        // The row represents the true lead, even when only a member keeps the workstream visible.
        const sessionIds = w.sessionIds.filter((id, i) => i === 0 || !hidden.has(id));
        return [sessionIds.length === w.sessionIds.length ? w : { ...w, sessionIds }];
      });
    const shown = { ...state, sessions, trees, workstreams };
    previous = { source: state, shown, hidden };
    return shown;
  };
}

/** The ids still being archived once `next` arrived: those it shows archived, or no longer has at all, are done. The same set when none is. */
export function stillArchiving(ids: ReadonlySet<string>, next: Pick<WorkspaceState, 'sessions'>): ReadonlySet<string> {
  if (ids.size === 0) return ids;
  const inSight = new Set(next.sessions.map((s) => s.id));
  const kept = [...ids].filter((id) => inSight.has(id));
  return kept.length === ids.size ? ids : new Set(kept);
}

/** What one push of the workspace says about archives to the window that takes it. */
export interface ArchivePush {
  /** Archived since the last push by something other than this window (`archivedElsewhere`): a toast with Undo each. */
  archived: WorkspaceState['sessions'];
  /** Archives set back since the last push (`archiveRefusalsSince`): a toast each, until dismissed. */
  refused: ArchiveRefusalNotice[];
  /** The ids still being archived here: the same set when none is done. */
  archiving: ReadonlySet<string>;
}

/**
 * One push's step for the window's archives (issue 123). `prev` is the window's held copy of the workspace (null before
 * the first push, so nothing that was already there is news; a reconnect keeps the copy, so a replay of the same state
 * is not news either), `archiving` the ids this window is archiving. A session this window is archiving is never
 * announced again by `archivedElsewhere` (its click had the toast), and leaves the slice once the push shows it archived
 * or, when its computer set the archive back, once the set-back arrives: then it and the sessions under it are back in
 * the sidebar at once, whether or not a push showed them archived in between.
 */
export function archivePush(prev: WorkspaceState | null, next: WorkspaceState, archiving: ReadonlySet<string>): ArchivePush {
  const archived = archivedElsewhere(prev, next, archiving);
  const refused = archiveRefusalsSince(prev, next);
  const still = stillArchiving(archiving, next);
  if (refused.length === 0 || still.size === 0) return { archived, refused, archiving: still };
  const back = new Set(refused.flatMap((r) => subtreeIds(r.sessionId, next.links)));
  const kept = [...still].filter((id) => !back.has(id));
  return { archived, refused, archiving: kept.length === still.size ? still : new Set(kept) };
}
