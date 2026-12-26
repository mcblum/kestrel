// How the sidebar is arranged: the order the user dragged things into, and what is collapsed.
// Pure. The order is one list of ids (groups and top-level sessions together); projects have
// their own list. Anything not in an order yet is new and goes first.

import { clampColumnWidth, PANE_WIDTH, sanitizeStackSizes, type StackSizes } from './pane-layout.ts';
import type { SessionOrder } from './session-order.ts';
import { clampChangesListHeight } from '../sessions/changes-split.ts';

export { PANE_WIDTH };

export interface SidebarPrefs {
  /** Group ids and root session ids, in the order the user left them. */
  order: string[];
  /** Project ids, in the order the user dragged them. Absent in prefs stored before it existed. */
  projectOrder?: string[];
  /** Tags (lowercased, as `tagKey` gives them), in the order the user dragged them. Absent in prefs stored before it existed. */
  tagOrder?: string[];
  /** Workstream ids, in the order the user dragged them. Absent in prefs stored before workstreams existed. */
  workstreamOrder?: string[];
  /** The top menu's rows (`MENU_ITEMS`), in the order the user dragged them. Absent until one is dragged. */
  menuOrder?: string[];
  /** Per-destination visibility in the account arrangement. */
  menuHidden?: MenuHidden;
  /** Collapsed things: `sessions`, `projects`, or a group id. */
  collapsed: string[];
  /** Sidebar width in pixels, when the user has dragged it. */
  width?: number;
  /** Width of the session's files-and-terminal column, when dragged. */
  paneWidth?: number;
  /** Width of the session's changes column, when dragged. */
  changesWidth?: number;
  /** The Details pane's width, once dragged. */
  contextWidth?: number;
  /** Height of the changed-files list above the diff in the Changes pane, when dragged (changes-split.ts). */
  changesListHeight?: number;
  /** Width of the simulator column, when dragged. Absent in prefs stored before it existed. */
  simWidth?: number;
  /** Width of the pinned followup's column, when dragged (design/bearings-followups/). */
  followupWidth?: number;
  /** Settings' list of sections. */
  settingsWidth?: number;
  /** Height of the pull request workflows under the followup in the same column, when dragged (WorkflowSplit.tsx). */
  workflowHeight?: number;
  /** Heights of the panes stacked in the tools column, per page kind, when dragged. */
  stack?: StackSizes;
  /** The sidebar is hidden (⌘B); the main area takes the full width. Absent means shown. */
  hidden?: boolean;
  /** WORKSTREAMS also lists the workstreams marked complete. Absent means they are left out. */
  showCompleted?: boolean;
  showCompletedSessions?: boolean;
  /**
   * How sessions are ordered inside each list (shared/session-order.ts). Absent means most recent.
   * `order` is kept either way, so choosing custom again brings back the order last dragged.
   */
  sessionOrder?: SessionOrder;
}

/** The rows of the sidebar's top menu, in the order Kestrel ships them (Matt, 2026-11-22: they can be dragged into another). */
export const MENU_ITEMS = ['overview', 'feed', 'bearings', 'new-session', 'artifacts', 'pull-requests', 'jobs', 'code-reviews', 'factories', 'tickets', 'updates'] as const;
export type MenuItem = (typeof MENU_ITEMS)[number];
export type MenuHidden = Partial<Record<MenuItem, boolean>>;
export const isMenuItem = (id: string): id is MenuItem => (MENU_ITEMS as readonly string[]).includes(id);

export const EMPTY_SIDEBAR: SidebarPrefs = { order: [], collapsed: [] };
export const SIDEBAR_WIDTH = { min: 200, max: 520, initial: 252 } as const;

/** A dragged width held inside the limits. */
export const clampWidth = (px: number): number => Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, px)));

export const clampPaneWidth = (px: number): number => clampColumnWidth('tools', px);
/** The Details pane's width, inside its limits. */
export const clampContextWidth = (px: number): number => clampColumnWidth('context', px);
export const clampSimWidth = (px: number): number => clampColumnWidth('simulator', px);
/** The pinned followup's column: its limits and its width inside them. */
export const FOLLOWUP_WIDTH = { min: 228, max: 520, initial: 300 } as const;
export const clampFollowupWidth = (px: number): number => Math.round(Math.min(FOLLOWUP_WIDTH.max, Math.max(FOLLOWUP_WIDTH.min, px)));
/** Settings' list of sections: its limits and its width inside them. */
export const SETTINGS_WIDTH = { min: 170, max: 400, initial: 210 } as const;
export const clampSettingsWidth = (px: number): number => Math.round(Math.min(SETTINGS_WIDTH.max, Math.max(SETTINGS_WIDTH.min, px)));
/** The workflows' share of the right column under a followup: never less than a header and a row, nor less than this above. */
export const WORKFLOW_HEIGHT = { min: 120, max: 4000, above: 160 } as const;
export const clampWorkflowHeight = (px: number): number => Math.round(Math.min(WORKFLOW_HEIGHT.max, Math.max(WORKFLOW_HEIGHT.min, px)));
/** The height drawn in a column `column` pixels tall: what was dragged, else half, kept inside the limits. */
export function workflowHeightIn(stored: number | undefined, column: number): number {
  const wanted = stored ?? Math.round(column / 2);
  const most = column > 0 ? Math.max(WORKFLOW_HEIGHT.min, column - WORKFLOW_HEIGHT.above) : WORKFLOW_HEIGHT.max;
  return Math.min(most, Math.max(WORKFLOW_HEIGHT.min, wanted));
}
const MAX_IDS = 5000;

const strings = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 200))].slice(0, MAX_IDS) : []);

export function sanitizeSidebar(value: unknown): SidebarPrefs {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const width = typeof v.width === 'number' && Number.isFinite(v.width) ? { width: clampWidth(v.width) } : {};
  const paneWidth = typeof v.paneWidth === 'number' && Number.isFinite(v.paneWidth) ? { paneWidth: clampPaneWidth(v.paneWidth) } : {};
  const changesWidth = typeof v.changesWidth === 'number' && Number.isFinite(v.changesWidth) ? { changesWidth: clampPaneWidth(v.changesWidth) } : {};
  const contextWidth = typeof v.contextWidth === 'number' && Number.isFinite(v.contextWidth) ? { contextWidth: clampColumnWidth('context', v.contextWidth) } : {};
  const changesListHeight = typeof v.changesListHeight === 'number' && Number.isFinite(v.changesListHeight) ? { changesListHeight: clampChangesListHeight(v.changesListHeight) } : {};
  const simWidth = typeof v.simWidth === 'number' && Number.isFinite(v.simWidth) ? { simWidth: clampSimWidth(v.simWidth) } : {};
  const followupWidth = typeof v.followupWidth === 'number' && Number.isFinite(v.followupWidth) ? { followupWidth: clampFollowupWidth(v.followupWidth) } : {};
  const settingsWidth: Pick<SidebarPrefs, 'settingsWidth'> = typeof v.settingsWidth === 'number' && Number.isFinite(v.settingsWidth) ? { settingsWidth: clampSettingsWidth(v.settingsWidth) } : {};
  const workflowHeight = typeof v.workflowHeight === 'number' && Number.isFinite(v.workflowHeight) ? { workflowHeight: clampWorkflowHeight(v.workflowHeight) } : {};
  const stackSizes = sanitizeStackSizes(v.stack);
  const stack = stackSizes ? { stack: stackSizes } : {};
  const projectOrder = Array.isArray(v.projectOrder) ? { projectOrder: strings(v.projectOrder) } : {};
  const tagOrder = Array.isArray(v.tagOrder) ? { tagOrder: strings(v.tagOrder) } : {};
  const workstreamOrder = Array.isArray(v.workstreamOrder) ? { workstreamOrder: strings(v.workstreamOrder) } : {};
  const menuOrder = Array.isArray(v.menuOrder) ? { menuOrder: strings(v.menuOrder).filter(isMenuItem) } : {};
  const collapsed = strings(v.collapsed);
  const oldPrefix = 'menu-unpinned:';
  const savedMenu = v.menuHidden && typeof v.menuHidden === 'object' ? v.menuHidden as Record<string, unknown> : {};
  const menuHidden: MenuHidden = {};
  for (const id of MENU_ITEMS) {
    const saved = savedMenu[id];
    if (typeof saved === 'boolean') menuHidden[id] = saved;
    else if (collapsed.includes(oldPrefix + id)) menuHidden[id] = true;
  }
  const hidden = v.hidden === true ? { hidden: true } : {};
  const showCompleted = v.showCompleted === true ? { showCompleted: true } : {};
  // Checked here rather than with session-order.ts's list, which imports this file.
  const sessionOrder = v.sessionOrder === 'recent' || v.sessionOrder === 'custom' ? { sessionOrder: v.sessionOrder as SessionOrder } : {};
  return { order: strings(v.order), ...projectOrder, ...tagOrder, ...workstreamOrder, ...menuOrder, ...(Object.keys(menuHidden).length ? { menuHidden } : {}), collapsed: collapsed.filter((key) => !key.startsWith(oldPrefix)), ...width, ...paneWidth, ...changesWidth, ...contextWidth, ...changesListHeight, ...simWidth, ...followupWidth, ...settingsWidth, ...workflowHeight, ...stack, ...hidden, ...showCompleted, ...(v.showCompletedSessions === true ? { showCompletedSessions: true } : {}), ...sessionOrder };
}

/** Items in the user's order. Items the order does not know are new: they come first, as given. */
export function arrange<T>(items: readonly T[], idOf: (item: T) => string, order: readonly string[]): T[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  const fresh = items.filter((x) => !rank.has(idOf(x)));
  const known = items.filter((x) => rank.has(idOf(x))).sort((a, b) => rank.get(idOf(a))! - rank.get(idOf(b))!);
  return [...fresh, ...known];
}

/**
 * The order after `moving` is dropped beside `target` (before it, or after it), or at the end
 * when there is no target. `present` is every id shown now, so the result is a complete order.
 */
export function place(order: readonly string[], present: readonly string[], moving: string, target: string | null, after = false): string[] {
  const rest = arrange(present, (id) => id, order).filter((id) => id !== moving);
  const at = target === null || target === moving ? -1 : rest.indexOf(target);
  const index = at === -1 ? rest.length : at + (after ? 1 : 0);
  return [...rest.slice(0, index), moving, ...rest.slice(index)];
}

/**
 * Every top menu row, in the user's order. A row the saved order does not know (one added to Kestrel
 * since it was dragged) goes after the ones it does, in the shipped order, so it never jumps to the top. The Feed is a
 * second way to read the Overview's work, so until it is dragged it stays right after the Overview.
 */
export function menuOrder(prefs: SidebarPrefs): MenuItem[] {
  const saved = (prefs.menuOrder ?? []).filter(isMenuItem);
  const order = [...saved, ...MENU_ITEMS.filter((id) => !saved.includes(id))];
  if (saved.includes('feed')) return order;
  const rest = order.filter((id) => id !== 'feed');
  const after = rest.indexOf('overview') + 1;
  return [...rest.slice(0, after), 'feed', ...rest.slice(after)];
}

/** The prefs after top menu row `moving` is dropped beside row `target`. */
export function placeMenuItem(prefs: SidebarPrefs, moving: string, target: string, after = false): SidebarPrefs {
  if (!isMenuItem(moving) || !isMenuItem(target) || moving === target) return prefs;
  const rest = menuOrder(prefs).filter((id) => id !== moving);
  const index = rest.indexOf(target) + (after ? 1 : 0);
  return { ...prefs, menuOrder: [...rest.slice(0, index), moving, ...rest.slice(index)] };
}

/** The prefs after project `moving` is dropped beside project `target`; `present` is every project shown. */
export function placeProject(prefs: SidebarPrefs, present: readonly string[], moving: string, target: string | null, after = false): SidebarPrefs {
  return { ...prefs, projectOrder: place(prefs.projectOrder ?? [], present, moving, target, after) };
}

/** The prefs after tag `moving` is dropped beside tag `target`; `present` is every tag shown. Tags are given as `tagKey` gives them. */
export function placeTag(prefs: SidebarPrefs, present: readonly string[], moving: string, target: string | null, after = false): SidebarPrefs {
  return { ...prefs, tagOrder: place(prefs.tagOrder ?? [], present, moving, target, after) };
}

/** The prefs after workstream `moving` is dropped beside workstream `target`; `present` is every workstream shown. */
export function placeWorkstream(prefs: SidebarPrefs, present: readonly string[], moving: string, target: string | null, after = false): SidebarPrefs {
  return { ...prefs, workstreamOrder: place(prefs.workstreamOrder ?? [], present, moving, target, after) };
}

export function toggleCollapsed(prefs: SidebarPrefs, key: string): SidebarPrefs {
  return { ...prefs, collapsed: prefs.collapsed.includes(key) ? prefs.collapsed.filter((k) => k !== key) : [...prefs.collapsed, key] };
}

/**
 * One step of the way to a row of the sidebar, for `unfoldPath`: a section, a project, a group, a session with sessions
 * under it, or a workstream, as `kind:id`. Several steps may be joined with `|` into one path string.
 */
export type PathKind = 'section' | 'project' | 'group' | 'session' | 'workstream';
export const pathStep = (kind: PathKind, id: string): string => `${kind}:${id}`;

/**
 * The prefs with every row on the way open (Matt, 2026-11-29: a chevron in the path that keeps the session in front in
 * sight opens that row and everything above it). Each fold is stored as the sidebar stores it: a section, a group, a
 * session's or workstream's rows are open while their key is NOT in `collapsed`; a project is open while `open:<id>`
 * IS. The same prefs when everything was open already.
 */
export function unfoldPath(prefs: SidebarPrefs, path: readonly string[]): SidebarPrefs {
  const remove = new Set<string>();
  const add: string[] = [];
  for (const step of path.flatMap((p) => p.split('|')).filter(Boolean)) {
    const at = step.indexOf(':');
    const kind = step.slice(0, at) as PathKind;
    const id = step.slice(at + 1);
    if (kind === 'project') add.push(`open:${id}`);
    else if (kind === 'section' || kind === 'group') remove.add(id);
    else if (kind === 'session' || kind === 'workstream') remove.add(`${kind}:${id}`);
  }
  const kept = prefs.collapsed.filter((k) => !remove.has(k));
  const added = add.filter((k) => !kept.includes(k));
  if (kept.length === prefs.collapsed.length && added.length === 0) return prefs;
  return { ...prefs, collapsed: [...kept, ...new Set(added)] };
}

/** The prefs with completed workstreams listed if they were left out, left out if they were listed. Left out is stored as no flag. */
export function toggleShowCompleted(prefs: SidebarPrefs): SidebarPrefs {
  const { showCompleted, ...rest } = prefs;
  return showCompleted ? rest : { ...rest, showCompleted: true };
}

/** The prefs with the sidebar shown if it was hidden, hidden if it was shown. Shown is stored as no flag. */
export function toggleHidden(prefs: SidebarPrefs): SidebarPrefs {
  const { hidden, ...rest } = prefs;
  return hidden ? rest : { ...rest, hidden: true };
}
