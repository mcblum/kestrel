// The sidebar's narrow-window state: whether it is drawn as the icon rail (derived from the
// window's width, shared/sidebar-mode.ts) and whether the full sidebar is floating open over the
// content from the rail. Nothing here is saved; the remembered width and hidden flag stay in
// tabsStore. The toggle button, ⌘B and the menu all go through `toggleSidebarOrFloat`.
import { useSyncExternalStore } from 'react';
import { SIDEBAR_WIDTH } from '@kestrel/agent-contract/sidebar';
import { MAIN_AREA_MIN, panesMinWidth, rightColumnWidth, sidebarMode, type SidebarMode } from '@kestrel/navigation';
import type { OpenPanes } from '@kestrel/agent-contract/sidebar';
import { tabActions, tabsView, useTabs } from './tabsStore.ts';

interface RailState {
  windowWidth: number;
  /** The least room each mounted page's open side panes take, by scope. */
  panes: ReadonlyMap<string, number>;
  /** The right column's width, as the user made it, while a pane of the whole workspace stands beside it: the pane needs room of its own there. */
  column: number;
  /** The full sidebar is open over the content (rail mode only). */
  floating: boolean;
}

let state: RailState = { windowWidth: typeof window === 'undefined' ? Infinity : window.innerWidth, panes: new Map(), column: 0, floating: false };
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));

/** The panes beside the whole workspace (a followup question's sidebar): they add to a page's own. */
export const WINDOW_PANES = 'followup-questions';
const panesWidth = (s: RailState) => Math.max(0, ...[...s.panes].flatMap(([scope, width]) => (scope === WINDOW_PANES ? [] : [width])));
const windowPanesWidth = (s: RailState) => (s.panes.get(WINDOW_PANES) ?? 0) + s.column;

// The two equal workspaces must each fit the wider set of open panels.
const requiredWidth = (panels: number, split: boolean) => split ? MAIN_AREA_MIN + 2 * panels + 1 : panels;

/** The mode for the state given and the sidebar prefs as they are now. */
function modeOf(s: RailState): SidebarMode {
  const { width, hidden } = tabsView().sidebar;
  return sidebarMode({ windowWidth: s.windowWidth, sidebarWidth: width ?? SIDEBAR_WIDTH.initial, hidden: hidden === true, panesWidth: requiredWidth(panesWidth(s), !!tabsView().state.split) + windowPanesWidth(s) });
}

function set(patch: Partial<RailState>) {
  const next = { ...state, ...patch };
  // The floating sidebar belongs to the rail: once the full one fits again (or it is hidden), it is gone.
  state = next.floating && modeOf(next) !== 'rail' ? { ...next, floating: false } : next;
  listeners.forEach((l) => l());
}

if (typeof window !== 'undefined') window.addEventListener('resize', () => window.innerWidth !== state.windowWidth && set({ windowWidth: window.innerWidth }));

/** A page reports the side panes it has open; `null` when it goes away. */
export function reportPanes(scopeKey: string, open: OpenPanes | null): void {
  const width = open ? panesMinWidth(open) : null;
  if (state.panes.get(scopeKey) === (width ?? undefined)) return;
  const panes = new Map(state.panes);
  if (width === null) panes.delete(scopeKey);
  else panes.set(scopeKey, width);
  set({ panes });
}

/** The right column beside an open pane of the whole workspace; 0 when there is none. */
export function reportColumn(width: number): void {
  if (state.column !== width) set({ column: width });
}

/** Full, rail or hidden, for the window as it is now. */
export function useSidebarMode(): SidebarMode {
  const width = useTabs((v) => v.sidebar.width ?? SIDEBAR_WIDTH.initial);
  const split = useTabs(v => !!v.state.split);
  const hidden = useTabs((v) => v.sidebar.hidden === true);
  const windowWidth = useSyncExternalStore(subscribe, () => state.windowWidth);
  const panes = useSyncExternalStore(subscribe, () => panesWidth(state));
  const beside = useSyncExternalStore(subscribe, () => windowPanesWidth(state));
  return sidebarMode({ windowWidth, sidebarWidth: width, hidden, panesWidth: requiredWidth(panes, split) + beside });
}

/** The width to draw the right column at, given the one the user made it and what is drawn of the sidebar. */
export const useRightColumnWidth = (kept: number, sidebarWidth: number): number =>
  useSyncExternalStore(subscribe, () => rightColumnWidth({ kept, windowWidth: state.windowWidth, sidebarWidth, panesWidth: state.panes.get(WINDOW_PANES) ?? 0 }));

/** Whether the full sidebar is floating open over the content. */
export const useSidebarFloating = (): boolean => useSyncExternalStore(subscribe, () => state.floating);

export const setSidebarFloating = (floating: boolean): void => {
  if (state.floating !== floating) set({ floating });
};

/** The toggle button and ⌘B: on the rail, open or close the floating sidebar; otherwise hide or show it. */
export function toggleSidebarOrFloat(): void {
  if (modeOf(state) === 'rail') setSidebarFloating(!state.floating);
  else tabActions.toggleSidebar();
}

/** Make the full sidebar visible (to rename a row in it): show it if hidden, float it if on the rail. */
export function revealSidebar(): void {
  if (tabsView().sidebar.hidden) tabActions.toggleSidebar();
  if (modeOf(state) === 'rail') setSidebarFloating(true);
}
