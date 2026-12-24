// Which rows a long session list draws (design/long-lists): sessions a page at a time, a project's children under their
// lead, and a lead with many of them cut short with a Show more of its own. Pure; SessionTable draws what this returns.
import { buildTree, type Link, type MenuItem, type SessionView, type TreeNode } from '@kestrel/agent-contract/core';
import { LISTING_PAGE } from '../components/listingPages.ts';

/** How many sessions under one lead are drawn before that lead's own Show more. */
export const FAMILY_ROWS = 5;

export interface SessionRow { kind: 'session'; session: SessionView; depth: number }
/** The end of a lead's cut-short family: how many of its `total` descendants are drawn. */
export interface FamilyMoreRow { kind: 'more'; lead: SessionView; depth: 1; shown: number; total: number }
export type TableRow = SessionRow | FamilyMoreRow;

/** A lead and everything under it, in drawn order; a session with nothing under it is a family of one. */
export type Family = readonly SessionRow[];

/** Every session on its own, in the order given (group, tag and All sessions). */
export const flatFamilies = (sessions: readonly SessionView[]): Family[] => sessions.map(session => [{ kind: 'session', session, depth: 0 }]);

/**
 * The sessions as families. A family stands where its lead does in the order given and siblings keep that order, so
 * the list's sort and filters decide both. A session whose lead is not listed (filtered out, or filed elsewhere) stands
 * on its own, where its row says who started it.
 */
export function families(sessions: readonly SessionView[], links: readonly Link[]): Family[] {
  const byId = new Map(sessions.map(s => [s.id, s]));
  const rowsOf = (node: TreeNode, depth: number): SessionRow[] => {
    const session = byId.get(node.sessionId);
    return [...(session ? [{ kind: 'session' as const, session, depth }] : []), ...node.children.flatMap(child => rowsOf(child, depth + 1))];
  };
  return buildTree(sessions.map(s => s.id), links).map(node => rowsOf(node, 0));
}

/** How many of a family's rows are drawn when its lead's Show more was used `opened` times. */
const drawnOf = (family: Family, opened: number): number => Math.min(family.length, 1 + FAMILY_ROWS + opened * LISTING_PAGE);

export interface SessionPage {
  rows: TableRow[];
  /** Sessions drawn, of all that match. */
  shown: number;
  total: number;
  /** How many sessions the next page adds; 0 on the last. */
  next: number;
}

/**
 * The first `pages` pages. A page is whole families until it holds `size` rows (LISTING_PAGE unless the list is a short
 * one, an Overview section), so none is split by its end. Pages are measured with every family cut short, whatever was
 * opened: opening one never pushes another off the page.
 */
export function sessionPage(all: readonly Family[], pages: number, openedOf: (leadId: string) => number, size = LISTING_PAGE): SessionPage {
  const pageEnd = (from: number): number => {
    let end = from;
    for (let rows = 0; end < all.length && rows < size; end++) rows += drawnOf(all[end]!, 0);
    return end;
  };
  let end = 0;
  for (let page = 0; page < pages && end < all.length; page++) end = pageEnd(end);
  const rows = all.slice(0, end).flatMap((family): TableRow[] => {
    const lead = family[0]!.session;
    const drawn = drawnOf(family, openedOf(lead.id));
    const cut = family.slice(0, drawn);
    return drawn < family.length ? [...cut, { kind: 'more', lead, depth: 1, shown: drawn - 1, total: family.length - 1 }] : cut;
  });
  const count = (list: readonly Family[]) => list.reduce((sum, family) => sum + family.length, 0);
  return {
    rows,
    shown: rows.filter(row => row.kind === 'session').length,
    total: count(all),
    next: all.slice(end, pageEnd(end)).reduce((sum, family) => sum + drawnOf(family, openedOf(family[0]!.session.id)), 0),
  };
}

export const rowKey = (row: TableRow): string => (row.kind === 'session' ? row.session.id : `more:${row.lead.id}`);

/** The connectors before a nested row: whether it ends its branch, and the ancestors' trunks that pass through it. */
export interface Branch { last: boolean; rails: string }

/** A flat table draws the trunks of ancestor siblings through the rows between them. */
export function tableBranches(rows: readonly TableRow[]): ReadonlyMap<string, Branch> {
  const branches = new Map<string, Branch>();
  const upcoming = new Set<number>();
  for (const row of [...rows].reverse()) {
    for (const level of upcoming) if (level > row.depth) upcoming.delete(level);
    if (row.depth) {
      branches.set(rowKey(row), { last: !upcoming.has(row.depth), rails: [...upcoming].filter(level => level < row.depth).join(' ') });
      upcoming.add(row.depth);
    }
  }
  return branches;
}

/** What a session list's selection bar can do at once: the other one is in its menu. */
export type SessionAction = 'archive' | 'read';

const ACTION_LABEL: Readonly<Record<SessionAction, string>> = { archive: 'Archive', read: 'Mark as read' };

/**
 * The selection bar's button and its menu. `lead` is done by the button itself (Archive on a list of sessions, Mark as
 * read on a list of unread ones); the other follows in the menu, then Move to group. `can`: whether the picked sessions
 * allow each.
 */
export function selectionActions(lead: SessionAction, can: Readonly<Record<SessionAction, boolean>>, destinations: MenuItem[]): { primary: { id: SessionAction; label: string; disabled: boolean }; items: MenuItem[] } {
  const other: SessionAction = lead === 'archive' ? 'read' : 'archive';
  return {
    primary: { id: lead, label: ACTION_LABEL[lead], disabled: !can[lead] },
    items: [
      { id: other, label: ACTION_LABEL[other], disabled: !can[other] },
      { id: 'move', label: 'Move to group', disabled: destinations.length === 0, children: destinations },
    ],
  };
}
