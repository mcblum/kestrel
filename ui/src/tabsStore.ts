import { parseViewPath, viewPath } from '@kestrel/navigation';
import { askDialog } from './components/askDialog.ts';
// Open tabs and the composer's last choices. The server keeps them (not localStorage), so the
// Electron window and a browser tab agree. Everything pure lives in @kestrel/agent-contract/sidebar.
import { WorkspaceViews } from './workspaceViews.ts';
import { guardLeave as guardDrafts } from './unsaved.ts';
import { joinWorkspace, showDraftInPane, paneTabs, sideOf, splitWorkspace, type WorkspaceSide, DEFAULT_CONTROLS, withScope, activate, backToNew, openBeside, placement, activateNth, becomeSession, closeTab, isLastOverview, moveTab, openTarget, prune, replaceSession, retargetActive, sanitize, setControls, type Controls, type OpenTarget, type Preselect, type Tab, type TabsState } from '@kestrel/agent-contract/sidebar';
import { presetToOpenFor, rememberPick, rememberPreset, rememberSmart, rememberSent, rememberStartedPin, rememberStartedPreset, startControls, startFromOf, storedRemembered, withFixed, withPresetsHidden, withStartFrom, type Remembered, type StartFrom, type StickyPick } from '@kestrel/agent-contract';
import { clampChangesListHeight } from '@kestrel/agent-contract/sessions';
import { tagKey } from '@kestrel/session-tags';
import { clampContextWidth, clampFollowupWidth, clampWorkflowHeight, clampPaneWidth, clampSettingsWidth, clampSimWidth, clampWidth, place, placeMenuItem, placeProject, placeTag, placeWorkstream, sanitizeSidebar, toggleCollapsed, toggleHidden, toggleShowCompleted, unfoldPath, type SidebarPrefs, type MenuItem } from '@kestrel/agent-contract/sidebar';
import { parseSessionOrder, type SessionOrder } from '@kestrel/agent-contract/sidebar';
import type { StackWeights } from '@kestrel/agent-contract/sidebar';
import type { ScopeKind } from '@kestrel/agent-contract/core';
import { OpenLooks } from '@kestrel/conversation';
import { actions, appStore, call, drafts, setApp, sidebarOrdersSocket, takeSessionReplacements, useApp } from './store.ts';

export interface TabsView {
  /** False until the saved tabs have been read from the server. */
  loaded: boolean;
  state: TabsState;
  /** What new sessions start with: the agent last used, and each agent's last picks (sticky-controls.ts). */
  remembered: Remembered;
  /** The sidebar's order and what is collapsed. */
  sidebar: SidebarPrefs;
}

/** The tabs as they are now, for code outside React. They live in the app store's `tabs` slice. */
export const tabsView = (): TabsView => appStore.get().tabs;
export const workspaceViews = new WorkspaceViews();
const setView = (next: TabsView) => {
  const before = tabsView().state;
  if (before.split && !next.state.split && sideOf(before, next.state.activeId) === 'right') {
    // The surviving workspace keeps first claim on its parked draft. Keep the other one recoverable too.
    for (const suffix of ['', ':controls']) {
      const left = 'new-session' + suffix;
      const right = 'new-session:right' + suffix;
      const previous = drafts.get(left);
      drafts.set(left, drafts.get(right));
      drafts.set(right, previous);
    }
  }
  workspaceViews.update(before, next.state);
  setApp({ tabs: next });
};

export function useTabs<T>(select: (v: TabsView) => T): T {
  return useApp((s) => select(s.tabs));
}

// ---- persistence ---------------------------------------------------------------------------

let saveTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * The sidebar's orders were changed in this window since it last saved. The orders are the account's
 * (server: arrangement-store.ts): the server keeps its own unless this window says it changed them, so a save of a
 * width does not put back orders older than the account's.
 */
let ordersChanged = false;
const ORDER_KEYS = ['order', 'projectOrder', 'tagOrder', 'workstreamOrder', 'menuOrder', 'sessionOrder'] as const;
const ordersDiffer = (a: SidebarPrefs, b: SidebarPrefs) => ORDER_KEYS.some((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));

function save() {
  if (!tabsView().loaded) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const changed = ordersChanged;
    ordersChanged = false;
    void call('/api/ui-state', { method: 'PUT', body: JSON.stringify({ tabs: tabsView().state, remembered: tabsView().remembered, sidebar: tabsView().sidebar, ordersChanged: changed }) }).catch(() => undefined);
  }, 300);
}

function update(patch: Partial<TabsView>) {
  if (patch.sidebar && ordersDiffer(patch.sidebar, tabsView().sidebar)) ordersChanged = true;
  setView({ ...tabsView(), ...patch });
  save();
}

// The account's orders, taken from another computer: held as they are, unless this window has a drag of its own on the way.
sidebarOrdersSocket.register({
  message(message) {
    if (!tabsView().loaded) return;
    const orders = sanitizeSidebar({ ...tabsView().sidebar, ...(typeof message.orders === 'object' && message.orders !== null ? message.orders : {}) });
    const sidebar = ordersChanged ? sanitizeSidebar({ ...tabsView().sidebar, menuHidden: orders.menuHidden }) : orders;
    if (ordersDiffer(sidebar, tabsView().sidebar) || JSON.stringify(sidebar.menuHidden) !== JSON.stringify(tabsView().sidebar.menuHidden)) setView({ ...tabsView(), sidebar });
  },
  opened() {},
});

/**
 * What the New session box starts with, read again: another computer of the account changed it here (Settings for this
 * computer, `computer.settings.set`; worker-nodes.md 18). Only `remembered`: the tabs and the sidebar are this window's.
 */
export async function reloadRemembered(): Promise<void> {
  if (!tabsView().loaded) return;
  const stored = await call<{ remembered?: unknown; lastControls?: unknown }>('/api/ui-state');
  const next = storedRemembered(stored);
  if (JSON.stringify(next) !== JSON.stringify(tabsView().remembered)) setView({ ...tabsView(), remembered: next });
}

let loading = false;
async function load() {
  if (loading || tabsView().loaded) return;
  loading = true;
  try {
    const stored = await call<{ tabs?: unknown; remembered?: unknown; lastControls?: unknown; sidebar?: unknown }>('/api/ui-state');
    // A store from before 0.0.17 holds one `lastControls`; it is read once into `remembered`.
    setView({ loaded: true, state: sanitize(stored.tabs), remembered: storedRemembered(stored), sidebar: sanitizeSidebar(stored.sidebar) });
    const path = window.location.hash;
    if (/^#\/jobs(?:\/[^/]+(?:\/edit)?)?$/.test(path)) {
      const route = parseViewPath(path);
      // Once loaded, workspace tabs own the current page and remember it on reload.
      if (viewPath(route) === path) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        show({ kind: 'page', path }, false);
      }
    }
    pruneMissing();
  } catch {
    loading = false;
  }
}

/**
 * Sessions this page has just created (a draft's first message), until the workspace's pushed list
 * includes them. Their tabs are not "for a session that no longer exists" in that moment.
 */
const awaited = new Set<string>();
/**
 * Sessions being started on another computer whose start is not answered yet (startThere.ts). Their row is listed at
 * Enter and may be taken back before the answer reaches this page (a refusal, or a computer from before answering
 * with an id of its own), so being listed does not end this: only the answer does, which turns the tab back into the
 * New session tab or points it at the session that was made.
 */
const starting = new Set<string>();

/** Tabs for sessions that no longer exist are dropped once the workspace is known. */
function pruneMissing() {
  const ws = appStore.get().workspace;
  if (!tabsView().loaded || !ws) return;
  const listed = new Set(ws.sessions.map((s) => s.id));
  // Once the workspace lists a session we created, it is an ordinary session again.
  for (const id of awaited) if (listed.has(id)) awaited.delete(id);
  const next = prune(tabsView().state, listed, starting.size > 0 ? new Set([...awaited, ...starting]) : awaited);
  if (next !== tabsView().state) setView({ ...tabsView(), state: next });
}

/** Follow a review conversion or handoff before pruning the source tab. */
function followReplaced() {
  let state = tabsView().state;
  for (const [from, to] of takeSessionReplacements()) {
    const next = replaceSession(state, from, to);
    if (next !== state) awaited.add(to);
    state = next;
  }
  if (state !== tabsView().state) setView({ ...tabsView(), state });
}

function sync() {
  const s = appStore.get();
  if (s.connection === 'live' && !tabsView().loaded) void load();
  if (tabsView().loaded) {
    const before = tabsView().state;
    followReplaced();
    pruneMissing();
    if (tabsView().state !== before) save();
    trackSeen();
  }
}

/**
 * The session in the tab in front is looked at whenever it changes, as long as the window has focus, and so is
 * everything under it (Matt, 2026-12-23: "the lead is supposed to report"): what its row's Mark as read takes along
 * (read-along.ts), folded or not, so a lead that was read never keeps a green dot for a session under it.
 * The record is the server's (server/src/seen.ts), so this asks it to mark them, and every
 * window, and a paired phone, hears the new record. What is asked for, once per session and activity, and what stays
 * unread because it was marked so on purpose (here or from another device) while its tab stayed in front, is
 * `OpenLooks`' to say (open-looks.ts).
 */
const looks = new OpenLooks();
const frontSession = (): string | null => {
  const tab = tabsView().state.tabs.find((t) => t.id === tabsView().state.activeId);
  return tab?.kind === 'session' ? tab.sessionId : null;
};
function trackSeen() {
  const { workspace: ws, seen } = appStore.get();
  if (!tabsView().loaded || !ws || !seen) return;
  const front = frontSession();
  // Focus matters only for a session in front; a page that is not one never asks the document.
  const { ids, keys } = looks.next(front, front !== null && document.hasFocus(), ws, seen);
  if (ids.length > 0) void postSeen({ sessionIds: ids }, keys);
}
/** `keys`: the looks this asks for, forgotten when it fails so they are asked for again. */
const postSeen = (body: { sessionIds: string[]; unread?: true }, keys: readonly string[] = []) => call('/api/seen', { method: 'POST', body: JSON.stringify(body) }).catch(() => looks.failed(keys));
if (typeof window !== 'undefined') window.addEventListener('focus', trackSeen);
appStore.subscribe(sync);
// The app may already be connected when this module starts (a hot reload in development):
// waiting for the next store change would leave the page on "Connecting…".
sync();

// ---- actions ------------------------------------------------------------------------------

const newId = () => crypto.randomUUID();
/** What the next new session starts with: no folder, and the model, effort, fast mode and mode the user last chose by hand on its agent. */
// The directory is not remembered: a new session starts on its project's last-used directory, read from the sessions (lastUsedFolder).
// Those four are set only by `chooseControls`, so a draft sent with older choices does not undo a later pick.
const remembered = (controls: Controls): Remembered => rememberSent(controls, tabsView().remembered);
/** The controls a new session starts with now. */
export const startingControls = (v: TabsView): Controls => startControls(v.remembered);
export const startingFrom = (v: TabsView): StartFrom => startFromOf(v.remembered);
/** The preset last picked by hand (its id): which of two otherwise identical presets shows as chosen. */
export const pickedPreset = (v: TabsView): string | undefined => v.remembered.preset;
const apply = (next: TabsState) => {
  if (next === tabsView().state) return;
  update({ state: next });
  trackSeen(); // the tab now in front has been looked at
};

// ---- the parked draft: one remembered unsent message --------------------------------------
// A plain navigation may replace an unsent New session screen. Its text and choices are parked
// here (on this machine, like every draft) and come back the next time New session is shown in
// place. Tabs opened with the tab-strip `+` keep their own drafts, keyed by tab.

const parkedKey = () => sideOf(tabsView().state) === 'left' ? 'new-session' : 'new-session:right';

function parked(): { key: string; text: string; controls: Controls } | null {
  const preferred = parkedKey();
  const key = !tabsView().state.split && !drafts.get(preferred).trim() ? 'new-session:right' : preferred;
  const text = drafts.get(key);
  if (!text.trim()) return null;
  try {
    return { key, text, controls: { ...DEFAULT_CONTROLS, ...(JSON.parse(drafts.get(key + ':controls') || '{}') as Partial<Controls>) } };
  } catch {
    return { key, text, controls: startingControls(tabsView()) };
  }
}

function setParked(text: string, controls: Controls | null, key = parkedKey()): void {
  drafts.set(key, text);
  drafts.set(key + ':controls', controls ? JSON.stringify(controls) : '');
}

/** An unsent tab that is no longer in the strip: park its text if it had any, then forget it. */
function parkIfReplaced(before: Tab | undefined, next: TabsState): void {
  if (before?.kind !== 'new' || next.tabs.some((t) => t.id === before.id)) return;
  const text = drafts.get(`tab:${before.id}`);
  if (text.trim()) setParked(text, before.controls);
  drafts.set(`tab:${before.id}`, '');
}

/** Open a target where `placement` says; the one path by which anything is shown or a tab is added. */
function show(target: OpenTarget, newTab: boolean, id = newId()): void {
  const before = tabsView().state.tabs.find((t) => t.id === tabsView().state.activeId);
  const next = openTarget(tabsView().state, target, id, { newTab });
  parkIfReplaced(before, next);
  apply(next);
}

function openNewNow(prefill: Partial<Controls>, choice: Preselect, newTab: boolean): void {
  const restore = newTab ? null : parked();
  const scoped = restore?.controls ?? withScope(startingControls(tabsView()), prefill);
  const { purpose: _purpose, teaches: _teaches, ...plain } = scoped;
  const pinned = prefill.pinned ?? scoped.pinned ?? startingControls(tabsView()).pinned;
  // A fresh draft looks for the session preset the last session was started with; a parked one keeps its own choices.
  const toOpen = restore ? undefined : presetToOpenFor(tabsView().remembered, prefill);
  const controls: Controls = { ...plain, ...(prefill.pinned !== undefined ? { pinEdited: false } : {}), ...(pinned !== undefined ? { pinned } : {}), ...(toOpen ? { presetToOpen: toOpen } : {}) };
  const id = newId();
  // The parked text moves to the screen made for it before it renders (it reads its draft once).
  // An unsent screen that is focused instead leaves the parked draft where it is.
  if (restore && placement(tabsView().state, { kind: 'new', controls }, { newTab }).how !== 'focus') {
    drafts.set(`tab:${id}`, restore.text);
    setParked('', null, restore.key);
  }
  show({ kind: 'new', controls, preselect: choice }, newTab, id);
}

/** Ask the agent (onboarding.md 18.12): a New session screen of its own, with no project, its message filled in and not sent. */
function openSetupAskNow(text: string): void {
  const { purpose: _purpose, teaches: _teaches, ...plain } = withScope(startingControls(tabsView()), { projectId: null, groupId: null });
  const id = newId();
  // The screen reads its draft once, as it renders: the text is put there first.
  drafts.set(`tab:${id}`, text);
  show({ kind: 'new', controls: { ...plain, purpose: 'setup' }, preselect: { projectId: null } }, true, id);
}

/**
 * Teach (Factories): a New session screen of its own, its first message filled in and not sent. In the agent's project,
 * or with the project the user last chose for an agent of every project; `teaches` marks it as teaching that agent.
 */
function openTeachNow(text: string, projectId: string | null, teaches: string | null, allowBypass = true): void {
  const { purpose: _purpose, teaches: _teaches, ...plain } = withScope(startingControls(tabsView()), projectId ? { projectId, groupId: null } : {});
  const id = newId();
  drafts.set(`tab:${id}`, text);
  show({ kind: 'new', controls: { ...plain, ...(!allowBypass && plain.permission === 'bypass' ? { permission: 'ask' as const } : {}), ...(teaches ? { teaches } : {}) }, preselect: projectId ? { projectId } : {} }, true, id);
}

const guardLeave = (go: () => void, scope: WorkspaceSide | 'all' = sideOf(tabsView().state)) => guardDrafts(go, scope);

export const tabActions = {
  openInSplit(open: (newTab: boolean) => void) {
    const state = tabsView().state;
    if (state.split) {
      const other = sideOf(state) === 'left' ? 'right' : 'left';
      guardLeave(() => {
        tabActions.focusPane(other);
        open(false);
      }, other);
    } else {
      const next = splitWorkspace(state, newId());
      if (next === state) return;
      apply(next);
      open(false);
    }
  },
  showDraftHere: (id: string) => apply(showDraftInPane(tabsView().state, id)),
  splitWorkspace: () => apply(splitWorkspace(tabsView().state, newId())),
  joinWorkspace: () => {
    const state = tabsView().state;
    if (state.split) guardDrafts(() => apply(joinWorkspace(tabsView().state)), { pane: sideOf(state) === 'left' ? 'right' : 'left' });
  },
  focusPane(side: WorkspaceSide) {
    const state = tabsView().state;
    if (state.split && sideOf(state) !== side) apply(activate(state, state.split.otherId));
  },
  /** Ask the agent about a Set up this computer step: nothing is sent until the person presses send. */
  openSetupAsk: (text: string): void => openSetupAskNow(text),
  openRepositoryNotes: (text: string, projectId: string): void => openTeachNow(text, projectId, null, false),
  openTeach: (text: string, projectId: string | null, teaches: string | null): void => openTeachNow(text, projectId, teaches),
  /** Show a session or page: in the tab in front, in the tab already showing it, or in a new tab. */
  open(target: Extract<OpenTarget, { kind: 'session' | 'page' }>, newTab = false): void {
    if (placement(tabsView().state, target, { newTab }).how === 'replace') guardLeave(() => show(target, newTab));
    else show(target, newTab);
  },
  /** A page in a new tab just after the one in front, which keeps its place; brought to the front only when `focus` (What's new after an update). */
  openBeside: (path: string, focus: boolean) => apply(openBeside(tabsView().state, path, newId(), { focus })),
  /** Another local tab of the page in front (a project's Sessions or Settings): same workspace tab. */
  showInPlace: (path: string) => guardLeave(() => apply(retargetActive(tabsView().state, path))),
  /**
   * Show the New session screen: in place of the tab in front, or the unsent screen already open
   * (with `preselect` applied), or (`newTab`) in a tab of its own. Shown in place, it brings back
   * the parked draft if there is one. Nothing is created on the server until the first message.
   */
  openNew: (prefill: Partial<Controls>, choice: Preselect, newTab: boolean): void => {
    const go = () => openNewNow(prefill, choice, newTab);
    if (placement(tabsView().state, { kind: 'new', controls: startingControls(tabsView()) }, { newTab }).how === 'replace') guardLeave(go);
    else go();
  },
  activate: (id: string) => (id === tabsView().state.activeId ? undefined : apply(activate(tabsView().state, id))),
  activateNth: (n: number) => apply(activateNth(tabsView().state, n)),
  /** Step to the next or previous tab, wrapping. */
  step(delta: 1 | -1) {
    const { tabs, activeId } = paneTabs(tabsView().state);
    const i = tabs.findIndex((t) => t.id === activeId);
    apply(activate(tabsView().state, tabs[(i + delta + tabs.length) % tabs.length]!.id));
  },
  async close(id: string, confirmDiscard = true): Promise<void> {
    const tab = tabsView().state.tabs.find((t) => t.id === id);
    if (!tab || isLastOverview(tabsView().state)) return;
    // An unsent tab is discarded silently unless it has text.
    if (tab.kind === 'new' && confirmDiscard && drafts.get(`tab:${id}`).trim() && !(await askDialog('Discard the message you have not sent?', 'Discard message'))) return;
    const shut = () => {
      if (tab.kind === 'new') drafts.set(`tab:${id}`, '');
      apply(closeTab(tabsView().state, id));
    };
    return guardDrafts(shut, { tab: id });
  },
  closeActive: () => tabActions.close(tabsView().state.activeId),
  move: (id: string, toIndex: number) => apply(moveTab(tabsView().state, id, toIndex)),
  /** Fold or show New session's Session presets list: one choice for every New session draft, kept across restarts. */
  setPresetsHidden(hidden: boolean) {
    update({ remembered: withPresetsHidden(tabsView().remembered, hidden) });
  },
  setControls: (id: string, controls: Controls) => apply(setControls(tabsView().state, id, controls)),
  /**
   * A session this page just made another way (a fork) is about to be opened: keep its tab until
   * the workspace's pushed list includes it, as for a draft's first message.
   */
  expect(sessionId: string) {
    awaited.add(sessionId);
  },
  /**
   * The first message was sent: this tab is now that session, in place. Remember the choices, unless they were
   * another computer's (`controls` null: a session started there, issue 52), which are not this computer's to keep.
   */
  becomeSession(id: string, sessionId: string, controls: Controls | null, sessionPreset?: string) {
    drafts.set(`tab:${id}`, '');
    awaited.add(sessionId);
    const state = becomeSession(tabsView().state, id, sessionId);
    if (!controls) return update({ state });
    const kept = controls.pinEdited ? rememberStartedPin(remembered(controls), Boolean(controls.pinned)) : remembered(controls);
    update({ state, remembered: rememberStartedPreset(kept, sessionPreset) });
  },
  /** A remote start succeeded. Only the window's pin choice carries over. */
  rememberStartedPin(pinned: boolean) {
    update({ remembered: rememberStartedPin(tabsView().remembered, pinned) });
  },
  /** A session was started (here or on another computer) with this session preset, or none: the next fresh draft opens with it. */
  rememberStartedPreset(presetId: string | undefined) {
    const next = rememberStartedPreset(tabsView().remembered, presetId);
    if (next !== tabsView().remembered) update({ remembered: next });
  },
  /** A start on another computer was sent under this id: its tab is kept until `startAnswered`, `backToNew` or `followStart`. */
  startSent(sessionId: string) {
    starting.add(sessionId);
  },
  reviewRefused(sessionId: string, path: string) {
    starting.delete(sessionId);
    awaited.delete(sessionId);
    const state = tabsView().state;
    if (state.tabs.some(tab => tab.kind === 'session' && tab.sessionId === sessionId)) {
      apply({ ...state, tabs: state.tabs.map(tab => tab.kind === 'session' && tab.sessionId === sessionId ? { kind: 'page', id: tab.id, path } : tab) });
    }
  },
  /** That computer made the session under the id sent: an ordinary session from here on (awaited until the list has it). */
  startAnswered(sessionId: string) {
    starting.delete(sessionId);
    awaited.add(sessionId);
  },
  /**
   * A start on another computer whose tab became the session at Enter was refused or not answered: the tab that shows
   * it is the New session tab again, with the choices it was sent with. Answers that tab's id, or null when it was closed.
   */
  backToNew(sessionId: string, controls: Controls): string | null {
    awaited.delete(sessionId);
    starting.delete(sessionId);
    const back = backToNew(tabsView().state, sessionId, controls);
    if (back.tabId) update({ state: back.state });
    return back.tabId;
  },
  /** A computer from before answered a start with an id of its own: the tab showing the id made here shows that one. */
  followStart(madeHere: string, answered: string): void {
    awaited.delete(madeHere);
    starting.delete(madeHere);
    awaited.add(answered);
    const state = replaceSession(tabsView().state, madeHere, answered);
    if (state !== tabsView().state) update({ state });
  },
  /**
   * The user picked a model, effort, fast mode or mode by hand (a session's controls, a new-session
   * draft, Settings): new sessions start with it from now on (Bypass excepted, see stickyPermission).
   * Modes a session inherits or a plan approval switches to never come through here.
   */
  chooseControls: (pick: StickyPick) => Object.keys(pick).length > 0 && update({ remembered: rememberPick(tabsView().remembered, pick) }),
  /** Smart routing was picked in the agent menu (on), or an agent by hand in its place (off): where the next new session starts. */
  chooseSmart: (on: boolean) => Boolean(tabsView().remembered.smart) !== on && update({ remembered: rememberSmart(tabsView().remembered, on) }),
  /** A preset was picked from the preset menu: remembered, so it shows as chosen even when another preset is the same. */
  choosePreset: (presetId: string) => tabsView().remembered.preset !== presetId && update({ remembered: rememberPreset(tabsView().remembered, presetId) }),
  /** The choices a new session starts with (Settings). */
  setDefaults: (controls: Controls) => update({ remembered: startFromOf(tabsView().remembered) === 'fixed' ? withFixed(remembered(controls), controls) : remembered(controls) }),
  /** Whether new sessions start with what was used last or always the same (Settings → General). */
  setStartFrom: (startFrom: StartFrom) => update({ remembered: withStartFrom(tabsView().remembered, startFrom) }),
  /** The sidebar was dragged to a new width. */
  setSidebarWidth: (px: number) => tabsView().sidebar.width !== clampWidth(px) && update({ sidebar: { ...tabsView().sidebar, width: clampWidth(px) } }),
  /** The tools column (files, browser, terminal) was dragged to a new width. */
  setPaneWidth: (px: number) => tabsView().sidebar.paneWidth !== clampPaneWidth(px) && update({ sidebar: { ...tabsView().sidebar, paneWidth: clampPaneWidth(px) } }),
  /** The session's changes column was dragged to a new width. */
  setChangesWidth: (px: number) => tabsView().sidebar.changesWidth !== clampPaneWidth(px) && update({ sidebar: { ...tabsView().sidebar, changesWidth: clampPaneWidth(px) } }),
  /** The Details pane was dragged to a new width. */
  setContextWidth: (px: number) => tabsView().sidebar.contextWidth !== clampContextWidth(px) && update({ sidebar: { ...tabsView().sidebar, contextWidth: clampContextWidth(px) } }),
  /** The bar between the Changes pane's file list and its diff was dragged; null goes back to the default (changes-split.ts). */
  setChangesListHeight(px: number | null): void {
    const { changesListHeight: old, ...rest } = tabsView().sidebar;
    const next = px === null ? undefined : clampChangesListHeight(px);
    if (old !== next) update({ sidebar: next === undefined ? rest : { ...rest, changesListHeight: next } });
  },
  /** The simulator column was dragged to a new width. */
  /** The bar between the followup and the workflows under it was dragged; null goes back to half. */
  setWorkflowHeight(px: number | null): void {
    const { workflowHeight: old, ...rest } = tabsView().sidebar;
    const next = px === null ? undefined : clampWorkflowHeight(px);
    if (old !== next) update({ sidebar: next === undefined ? rest : { ...rest, workflowHeight: next } });
  },
  setFollowupWidth: (px: number) => tabsView().sidebar.followupWidth !== clampFollowupWidth(px) && update({ sidebar: { ...tabsView().sidebar, followupWidth: clampFollowupWidth(px) } }),
  /** Settings' list of sections was dragged to a new width. */
  setSettingsWidth: (px: number) => tabsView().sidebar.settingsWidth !== clampSettingsWidth(px) && update({ sidebar: { ...tabsView().sidebar, settingsWidth: clampSettingsWidth(px) } }),
  setSimWidth: (px: number) => tabsView().sidebar.simWidth !== clampSimWidth(px) && update({ sidebar: { ...tabsView().sidebar, simWidth: clampSimWidth(px) } }),
  /** A divider between stacked panes was dragged (or reset, with no weights), for one kind of page. */
  setStack(kind: ScopeKind, weights: StackWeights): void {
    const { [kind]: _old, ...rest } = tabsView().sidebar.stack ?? {};
    const stack = Object.keys(weights).length ? { ...rest, [kind]: weights } : rest;
    update({ sidebar: { ...tabsView().sidebar, stack } });
  },
  /** Mark a session as not looked at, or as looked at, by hand. */
  setUnread(sessionId: string, unread: boolean): void {
    looks.markedByHand(sessionId, unread);
    void postSeen(unread ? { sessionIds: [sessionId], unread: true } : { sessionIds: [sessionId] });
  },
  /** Hide the sidebar, or show it again (⌘B). Remembered across restarts like its width. */
  toggleSidebar: () => update({ sidebar: toggleHidden(tabsView().sidebar) }),
  /** List the completed workstreams in the sidebar, or leave them out. */
  toggleShowCompleted: () => {
    // Shown again, they start from the first page.
    actions.showMoreCompleted(false);
    update({ sidebar: toggleShowCompleted(tabsView().sidebar) });
  },
  toggleCompletedSessions: () => {
    const { showCompletedSessions, ...sidebar } = tabsView().sidebar;
    update({ sidebar: showCompletedSessions ? sidebar : { ...sidebar, showCompletedSessions: true, collapsed: sidebar.collapsed.filter(id => id !== 'sessions') } });
  },
  async setMenuHidden(id: MenuItem, hidden: boolean) {
    const orders = await call<{ menuHidden?: SidebarPrefs['menuHidden'] }>('/api/sidebar-menu', { method: 'PUT', body: JSON.stringify({ id, hidden }) });
    setView({ ...tabsView(), sidebar: sanitizeSidebar({ ...tabsView().sidebar, menuHidden: orders.menuHidden }) });
  },
  /** Collapse or expand a sidebar section or group. */
  toggleCollapsed: (key: string) => update({ sidebar: toggleCollapsed(tabsView().sidebar, key) }),
  /** A tag renamed (store.ts `renameTagEverywhere`): the tabs on its page and this window's fold of its list follow it. */
  tagRenamed: (from: string, to: string) => {
    const [old, path] = [viewPath({ kind: 'tag', id: from }), viewPath({ kind: 'tag', id: to })];
    const { state } = tabsView();
    if (state.tabs.some((t) => t.kind === 'page' && t.path === old)) update({ state: { ...state, tabs: state.tabs.map((t) => (t.kind === 'page' && t.path === old ? { ...t, path } : t)) } });
    const [before, after] = [`open:tag:${tagKey(from)}`, `open:tag:${tagKey(to)}`];
    const sidebar = tabsView().sidebar;
    if (before === after || !sidebar.collapsed.includes(before)) return;
    update({ sidebar: { ...sidebar, collapsed: [...new Set(sidebar.collapsed.map((k) => (k === before ? after : k)))] } });
  },
  /** Open every row on the way to one (sections, projects, groups, sessions, workstreams: `unfoldPath`). */
  unfoldPath: (path: readonly string[]) => {
    const next = unfoldPath(tabsView().sidebar, path);
    if (next !== tabsView().sidebar) update({ sidebar: next });
  },
  /** Put a sidebar item beside another (or at the end); `present` is every item shown. */
  placeInSidebar: (present: readonly string[], moving: string, target: string | null, after = false) => update({ sidebar: { ...tabsView().sidebar, order: place(tabsView().sidebar.order, present, moving, target, after) } }),
  /** Put a project beside another (or at the end); `present` is every project shown. */
  placeProject: (present: readonly string[], moving: string, target: string | null, after = false) => update({ sidebar: placeProject(tabsView().sidebar, present, moving, target, after) }),
  /** Put a tag beside another (or at the end); `present` is every tag shown, as `tagKey` gives them. */
  placeTag: (present: readonly string[], moving: string, target: string | null, after = false) => update({ sidebar: placeTag(tabsView().sidebar, present, moving, target, after) }),
  /** Put a row of the sidebar's top menu beside another. */
  placeMenuItem: (moving: string, target: string, after = false) => update({ sidebar: placeMenuItem(tabsView().sidebar, moving, target, after) }),
  /** Put a workstream beside another (or at the end); `present` is every workstream shown. */
  placeWorkstream: (present: readonly string[], moving: string, target: string | null, after = false) => update({ sidebar: placeWorkstream(tabsView().sidebar, present, moving, target, after) }),
  /** Sort sessions in each sidebar list by most recent, or keep the dragged order (Settings → General). */
  setSessionOrder: (sessionOrder: SessionOrder) => update({ sidebar: { ...tabsView().sidebar, sessionOrder } }),
};

/** How sessions are ordered in the sidebar's lists: most recent unless the user chose custom. */
export const sessionOrderOf = (v: TabsView): SessionOrder => parseSessionOrder(v.sidebar.sessionOrder);
export const useSessionOrder = (): SessionOrder => useTabs(sessionOrderOf);

export const activeTab = (v: TabsView) => v.state.tabs.find((t) => t.id === v.state.activeId)!;
