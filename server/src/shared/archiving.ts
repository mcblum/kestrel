// A window's own archive of a session shows at once (Matt, 2026-11-30: "I'd like to remove it from the sidebar right
// away"): the sessions it asked to archive leave the sidebar the moment it is clicked, while the request goes, and come
// back only if it is refused. Pure and browser-safe: the window keeps the ids in one store slice (ui/src/store.ts,
// `archiving`) and draws the sidebar from `withArchiving`; once the server's state has them archived they leave the
// slice (`stillArchiving`).
import type { TreeNode, WorkspaceState } from '../model.ts';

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

/** The ids still being archived once `next` arrived: those it shows archived, or no longer has at all, are done. The same set when none is. */
export function stillArchiving(ids: ReadonlySet<string>, next: Pick<WorkspaceState, 'sessions'>): ReadonlySet<string> {
  if (ids.size === 0) return ids;
  const inSight = new Set(next.sessions.map((s) => s.id));
  const kept = [...ids].filter((id) => inSight.has(id));
  return kept.length === ids.size ? ids : new Set(kept);
}
