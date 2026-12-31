import type { ScopesView } from '@kestrel/agent-contract/delegation';
import { readScopeColumn, saveScopeColumn, type ScopeColumnState } from './scope/column.ts';
import type { JobComputer, JobsView } from '@kestrel/factories';
import type { AgentsView } from '@kestrel/factories';
import type { WorkflowsView } from '@kestrel/factories';
import type { FactoriesView } from '@kestrel/factories';
import { accountStorageKey } from './account-storage.ts';
import { askDialog } from './components/askDialog.ts';
import { archiveOverRunsQuestion, runsLedBy } from './runLinks.ts';
import { buildTree, foldIdOf } from '@kestrel/agent-contract/core';
// Client state. One store (Zustand), read through selectors so a component re-renders only when the
// slice it uses changes. The server is the source of truth: it pushes the whole derived
// workspace on change, and unchanged objects keep their identity here (structural sharing),
// so memoized rows do not re-render when something unrelated moves.
import { mergeMessages, seenBatches } from '@kestrel/conversation';
import { awaitsContinuing, isClaudeChat } from '@kestrel/imported-sessions';
import { asPlanUsageView, type PlanUsageView } from '@kestrel/agent-contract';
import type { SetupRuns } from '@kestrel/setup';
import type { ImportRun } from '@kestrel/imported-sessions';
import { sessionWorkflows, workflowRef, type CheckedFollowup } from '@kestrel/agent-contract/reviews';
import type { ValueRequestView } from '@kestrel/agent-contract/connect';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { CommandOutput } from '@kestrel/agent-contract';
import type { SignInProgress } from '@kestrel/agent-contract/connect';
import type { ConnectView } from '@kestrel/agent-contract/connect';
import type { Agent, ChatMessage, Group, LivePatch, PinKind, Project, SessionDetail, SessionQueue, SessionSettings, SessionView, Suggestion, WorkspaceState } from '@kestrel/agent-contract/core';
import type { PermissionLevel } from '@kestrel/agent-contract/core';
import type { AskLocalWork, BaseChoice, LocalWorkQuestion, LocalWorkAnswer } from '@kestrel/settings';
import { isPinned, pinKey, placePin, type PinRef } from '@kestrel/agent-contract/sidebar';
import { normalizeProject } from '@kestrel/agent-contract/projects';
import { isPullRequestLookup, type PullRequestLookup } from '@kestrel/agent-contract/core';
import { asSourced, type Sourced } from '@kestrel/agent-contract/core';
import { sanitizeSeen, type Seen } from '@kestrel/agent-contract/core';
import { asMachineOffersView, type MachineOffersView } from '@kestrel/agent-contract/computers';
import type { WhatsNewView } from '@kestrel/whats-new';
import { asReviewRequestsView, NO_REVIEW_REQUESTS, type ReviewRequestsView } from '@kestrel/agent-contract/reviews';
import { asTicketsView, NO_TICKETS, type TicketsView } from '@kestrel/agent-contract/tickets';
import { counted, sanitizeHidden, type HiddenPosts } from '@kestrel/navigation';
import { underCount, withUnder } from '@kestrel/navigation';
import { subtreeIds } from '@kestrel/agent-contract/core';
import { archivePush, withArchiving, completionVisibility, createCompletionProjection } from '@kestrel/navigation';
import { toasts } from './toasts.ts';
import { whereIsMachine } from '@kestrel/agent-contract/computers';
import type { BearingsView } from '@kestrel/bearings';
import type { FollowupsView } from '@kestrel/factories';
import { asBearingsView, shareBearingsView } from './bearings/liveView.ts';
import { initialTabs } from '@kestrel/agent-contract/sidebar';
import { DEFAULT_REMEMBERED } from '@kestrel/agent-contract';
import { EMPTY_SIDEBAR } from '@kestrel/agent-contract/sidebar';
import type { TabsView } from './tabsStore.ts';
import type { TagRemoval } from '@kestrel/session-tags';
import type { SimulatorState } from './simulatorStore.ts';
/** The reason given when the server predates a route. */
export const RESTART_REASON = 'restart Kestrel to load this';

declare global {
  interface Window {
    __KESTREL__?: { port: number; token: string } | null;
    /** Set by the Electron preload script; absent in a plain browser. */
    kestrelShell?: {
      launch: { port: number; token: string; accountStore?: string };
      accounts?(): Promise<DesktopAccounts>;
      cancelAccount?(): Promise<void>;
      selectAccount?(id: string): Promise<void>;
      addAccount?(email?: string): Promise<void>;
      /** The operating system, e.g. `darwin`. */
      platform?: string;
      initialTheme?: 'light' | 'dark';
      pickFolder(): Promise<string | null>;
      /** The claude.ai export's zips, or their folder, by path ([] when cancelled). Absent in older shells. */
      pickExport?(): Promise<string[]>;
      /** Where a dropped or chosen file is on disk (Electron's webUtils). Absent in older shells. */
      pathForFile?(file: File): string;
      reveal(path: string): Promise<void>;
      onMessageDialog?(show: (id: string, options: import('./components/MessageDialog.tsx').MessageDialog, reply: (answer: number | 'shown') => void) => void, close: (id: string) => void): () => void;
      onCommand(listener: (command: string) => void): () => void;
      /** The keys the app menu gives Kestrel's commands, by command id, as menu accelerators ('' for none). Absent in older shells. */
      setShortcuts?(accelerators: Record<string, string>): void;
      /** Show a system notification; the system's refusal comes back as a reason. Absent in older shells. */
      notify?(notification: { title: string; body: string; sessionId: string }): Promise<{ ok: boolean; reason?: string }>;
      /** A system notification was clicked: the session it was for. Absent in older shells. */
      onNotificationClick?(listener: (sessionId: string) => void): () => void;
      /** Folders opened with Kestrel (dropped on its Dock icon), including any from before the page asked. Absent in older shells. */
      onOpenFolders?(listener: (paths: string[]) => void): () => void;
      /** A kestrel:// address opened with Kestrel, including one from before the page asked. Absent in older shells. */
      onOpenLink?(listener: (link: string) => void): () => void;
      /** A PNG (base64) of the visible page in a browser-pane webview, by its webContents id. */
      captureBrowser?(webContentsId: number): Promise<{ mediaType: string; data: string; width: number; height: number } | null>;
      /** A part of a browser-pane page that failed to load (a 404 script, a refused request). */
      onBrowserLoadFailed?(listener: (failure: { webContentsId: number; url: string; text: string }) => void): () => void;
      /** Whether the window is full screen (the Mac hides its traffic lights then), now and on every change. */
      onFullScreen?(listener: (fullScreen: boolean) => void): () => void;
      /** The app's name and version, and its update channel (absent in shells older than the beta channel). Absent in older shells. */
      app?: { name: string; version: string; packaged: boolean; updateChannel?: UpdateChannel | null };
      /** Settings → General → Get beta versions (app/update-channel.mjs): the channel now, or the reason it was not saved. Absent in older shells. */
      setBetaUpdates?(beta: boolean): Promise<UpdateChannel | { error: string }>;
      /** The updater (packaged app only does anything): its state now, its changes, and restarting into a downloaded update. */
      updateState?(): Promise<UpdateState | null>;
      onUpdate?(listener: (state: UpdateState) => void): () => void;
      checkAppUpdate?(): Promise<void>;
      relaunchForCli?(): Promise<boolean>;
      restartToUpdate?(requireIdle?: boolean): Promise<boolean>;
    };
  }
}

/** The Electron shell's update channel (app/update-channel.mjs): whether it takes betas, and whether this build is one. */
export type UpdateChannel = { beta: boolean; build: 'stable' | 'beta' };

/** The Electron shell's updater (app/updater.mjs). */
export type UpdateState = { status: 'idle' | 'checking' | 'downloading' | 'ready' | 'error'; version?: string; percent?: number };

/** The files a message carries: the composer's draft, and the uploaded ids in order (components/attachments/draftStore.ts). */
export type AttachmentRefs = { draftId: string; attachments: string[] };

/** An answer to a card: an option, typed text, or each question's chosen label(s). */
export type CardAnswer = { cancelled?: true; optionId?: string; text?: string; answers?: Record<string, string>; /** The person confirmed a choice that asks first (CardOptions.tsx). */ confirmed?: true };

export type Connection = 'connecting' | 'live' | 'offline' | 'no-server';

/** Streaming state of one session, built from the live channel. Separate from the workspace. */
/** What is held for a watched session: every field of a patch, except the one-off removals already applied. */
/** What the live channel said of a session. Settings stay absent until its computer says them, so another computer's session never shows a placeholder model or mode as its own. */
export type LiveState = Required<Omit<LivePatch, 'removedMessages' | 'replacedBy' | 'settings' | 'unreached' | 'activeReview'>> & Pick<LivePatch, 'settings' | 'unreached' | 'activeReview'>;

interface DesktopAccounts {
  choices: NonNullable<ConnectView['accounts']>;
  signIn?: ConnectView['accountSignIn'];
  error?: string;
}

/** What Overview → Cluster keeps of the last connected view (`AppState.connectLastSeen`). */
export interface ConnectLastSeen {
  account: string;
  devices: readonly import('@kestrel/agent-contract/connect').ConnectDevice[];
  statusMs: number;
}

export interface AppState {
  connection: Connection;
  live: ReadonlyMap<string, LiveState>;
  /** Folder whose name is being edited in its sidebar row. */
  renaming: string | null;
  /**
   * How many pages of completed workstreams WORKSTREAMS lists while they are shown (shared/completed-workstreams.ts).
   * View state of the sidebar, not saved: a restart, or Hide completed, starts again from one page.
   */
  completedPages: number;
  /** Session whose tag box is open in its top line. */
  tagging: string | null;
  /**
   * The session that was opened from a reference row (under a workstream or a tag), while it is the
   * open one: that row is the highlighted one, and its home row only marks that it is open. Null
   * when the open session was reached any other way.
   */
  openedFromReference: string | null;
  workspace: WorkspaceState | null;
  workflowSidebar: boolean;
  /** The account's Scopes of Work (packages/agent-contract/src/delegation/scope-of-work.ts), as the `scopes` push carries them. */
  scopes: ScopesView | null;
  /** The Scope of Work column as the user left it, per session: open or closed, and which of its rows are open (scope/column.ts). */
  scopeColumn: ScopeColumnState;
  /** The session whose pull request workflow the column keeps in view whatever is in front (its pin); null follows the front. */
  workflowPinned: string | null;
  /** The workflow chosen in the column (its finder, or a card's Show in sidebar), while `front` is the session in front. */
  workflowChosen: { id: string; front: string | null } | null;
  /** Which of a session's pull request workflows the column shows, by session; its newest until one is chosen. */
  workflowFlows: ReadonlyMap<string, string>;
  sessionsById: ReadonlyMap<string, SessionView>;
  details: ReadonlyMap<string, SessionDetail>;
  /** Why a session's conversation could not be loaded, by session, until a later load of it succeeds or is tried again. */
  detailFailures: ReadonlyMap<string, string>;
  /** Every session's pull requests, as the server's PR store pushes them (server/src/pull-requests/store.ts). */
  pullRequests: ReadonlyMap<string, Sourced<PullRequestLookup>>;
  /** Moves on every change to `pullRequests`: what is built from all of them (the Pull requests page) is asked for again then. */
  pullRequestsVersion: number;
  /** The requests the user was asked to review, as the server pushes them (server/src/review-requests/store.ts). */
  reviewRequests: ReviewRequestsView;
  /** The user's tickets and the links to the work on them, as the server pushes them (server/src/tickets/store.ts). */
  tickets: TicketsView;
  /** Other server data, one entry per route path (data/resources.ts). */
  resources: ReadonlyMap<string, Sourced<unknown>>;
  /** When each session was last looked at, as the server pushes it (server/src/seen.ts); null until the first push. */
  seen: Seen | null;
  /** The posts hidden from Kestrel Feed, by mark (feed/hiddenPosts.ts). */
  feedHidden: HiddenPosts;
  /** Each agent account's plan usage as the server holds it (server/src/plan-usage.ts); empty until a report. */
  planUsage: PlanUsageView;
  /** What each of the account's other computers offers for a new session, by machine id, as read from its record on Kestrel Connect (server/src/account-offers.ts); empty until the first push. */
  machineOffers: MachineOffersView;
  computerSettingsRevision: number;
  /** Bearings' view (its status, recent moments and what it spent), as the server pushes it on its own channel (server/src/bearings/routes.ts); null until the first push or answer. */
  bearings: BearingsView | null;
  jobs: JobsView | null;
  /** The account's agents and every role (server agent-book/), pushed whole as `{ type: 'agents', view }`; null until the first push. */
  agents: AgentsView | null;
  /** The account's workflows and the runs held here (server workflows/service.ts), pushed whole by the server. */
  workflows: WorkflowsView | null;
  /** The account's factories, The Nest last, and the projects' default marks (server factories/service.ts), pushed whole as `{ type: 'factories', view }`; null until the first push. */
  factories: FactoriesView | null;
  /** Per factory whose store changed since the server started, a mark that never repeats (server factories/store-routes.ts): a Data page asks again when its factory's differs. */
  factoryStores: Readonly<Record<string, string>>;
  jobComputers: JobComputer[];
  jobComputerHere: string;
  /** Every session's followups and the pin, as the server pushes them on their own channel (server/src/followups/routes.ts); null until the first push. */
  followups: FollowupsView | null;
  /** The row visible in this window. Following a tab never writes the account's sidebar selection. */
  followupShown: string | null;
  followupLocked: boolean;
  editingFollowup: string | null;
  /** The item its editor opens at, by key. */
  editingItem: string | null;
  /** What's new, as the server pushes it (server/src/whats-new/store.ts): the releases with notes, the switch, notes due to open; null until the first push. */
  whatsNew: WhatsNewView | null;
  /** Open tabs, the composer's last choices and the sidebar's layout, kept on the server (tabsStore.ts owns the writes). */
  tabs: TabsView;
  /** The simulators, each one's screen and state, each session's chosen device and each device's latest problem (simulatorStore.ts owns the writes). */
  simulator: SimulatorState;
  /** Each agent's sign-in started from Kestrel, while it is under way and how it ended (signIn.ts owns the writes). */
  signIn: Readonly<Partial<Record<Agent, SignInProgress>>>;
  /** Kestrel Connect's sign-in, switch and link, as the server pushes it (connectStore.ts owns the writes); null until the first push. */
  connect: ConnectView | null;
  /**
   * The account's devices and beat as last pushed while the link was connected (connectStore.ts owns the writes), kept
   * through a lost connection so Overview → Cluster ages them rather than drawing an empty account, whichever tab was open
   * when they arrived. Scoped to the active account; null when signed out or before any.
   */
  connectLastSeen: ConnectLastSeen | null;
  desktopAccounts?: DesktopAccounts;
  /** Set up this computer's runs, as the server pushes them (setupSteps.ts owns the writes). */
  setupRuns: SetupRuns;
  activeSetupSections: readonly string[];
  runningSetupSection: string | null;
  /** The imports kept by the server, newest first, as it pushes them (`import-runs`; importRuns.ts owns the writes). */
  importRuns: readonly ImportRun[];
  /** An import is being started from this window (importRuns.ts `start`): Import waits until the server accepts or refuses it. */
  importStarting: boolean;
  /** Other computers' requests for set-up values waiting on this computer's person, names only, as the server pushes them (setupValues.ts owns the writes). */
  setupValueRequests: readonly ValueRequestView[];
  /** The shell's update channel (Settings → General → Get beta versions; UpdateChannelSetting.tsx owns the writes); null in a browser or an older shell. */
  updateChannel: UpdateChannel | null;
  appUpdate: UpdateState | null;
  /**
   * The cards at the foot of a conversation put away in this window, by id: a suggestion card's x (by suggestion id;
   * Matt, 2026-11-28: "x should always work on any card"), and a review-end card's Carry on or its last finding
   * decided (by message id), until it is shown again or the server refused. Not drawn, whatever a push or a stale
   * copy of another computer's conversation says. Not server data: what the user did here, at once, before the
   * server answers.
   */
  putAway: ReadonlySet<string>;
  /** Answers sent from this window, held until delivery fails or the card settles. */
  cardSubmissions: ReadonlyMap<string, CardSubmission>;
  /**
   * Sessions this window asked to archive and the server does not show archived yet (Matt, 2026-11-30: "remove it
   * from the sidebar right away"): the sidebar is drawn without them from the click on (`sidebarWorkspace`), and they
   * come back only if the archive is refused. Not server data: what the user did here, before the server answers.
   */
  archiving: ReadonlySet<string>;
  /**
   * The finding of a review card just scrolled to by Show in thread (issue 138): by the card's message id and the
   * finding's id, for `FINDING_ARRIVAL_MS`, while it wears its arrival mark. Not server data: where this window went.
   */
  findingArrival: { card: string; finding: string } | null;
  /**
   * A start on another computer, by `tab:<tab id>` and then by `session:<session id>`. Drawn as the message and
   * "Connecting to …" until the answer, and a start that was refused or not answered keeps its reason here.
   */
  sentThere: ReadonlyMap<string, SentThere>;
  /** This window's replies until the transcript or the queue takes their place. */
  pendingReplies: ReadonlyMap<string, readonly PendingReply[]>;
  error: string | null;
}

/** A start on its way to another computer (`AppState.sentThere`). */
export interface SentThere {
  text: string;
  /** The computer's name, as the pill shows it. */
  machine: string;
  /** A start's id, kept across a second Enter after it failed, so that computer starts it once (item 81). */
  startId?: string;
  /** What that start was sent with (`startKeyOf`): its id is used again only for the same submission. */
  startKey?: string;
  /** Why the start did not go: shown on its page, the text back in the box. */
  error?: string;
  /** How many messages the conversation had when it was sent, so it is drawn only until it arrives. */
  after?: number;
}

type Launch = { port: number; token: string };
let launch: Launch | null = window.kestrelShell?.launch ?? window.__KESTREL__ ?? null;
/** The port Kestrel's server listens on, so the browser pane can refuse to open it. */
export const serverPort = (): number | undefined => launch?.port;

/**
 * The server makes a new token every time it starts. When a request is refused or the socket
 * drops, ask the shell (the Vite dev server today, Electron later) for the current one.
 */
async function refreshLaunch(): Promise<boolean> {
  // The Electron shell hands over the token once; there is no dev-server file to ask.
  if (window.kestrelShell) return false;
  try {
    const res = await fetch('/__kestrel/launch', { cache: 'no-store' });
    const next = res.ok ? ((await res.json()) as Launch | null) : null;
    if (!next) return false;
    const changed = next.token !== launch?.token || next.port !== launch?.port;
    launch = next;
    return changed;
  } catch {
    return false;
  }
}

const workflowSidebarKey = accountStorageKey('kestrel.workflow-sidebar');
function readWorkflowSidebar(): Pick<AppState, 'workflowSidebar' | 'workflowPinned' | 'workflowChosen' | 'workflowFlows'> {
  const defaults = { workflowSidebar: false, workflowPinned: null, workflowChosen: null, workflowFlows: new Map<string, string>() };
  try {
    const saved = JSON.parse(window.localStorage.getItem(workflowSidebarKey) ?? 'null');
    if (!saved) return defaults;
    const chosen = saved.chosen;
    return {
      workflowSidebar: saved.open === true,
      workflowPinned: typeof saved.pinned === 'string' ? saved.pinned : null,
      workflowChosen: typeof chosen?.id === 'string' && (chosen.front === null || typeof chosen.front === 'string')
        ? { id: chosen.id, front: chosen.front } : null,
      workflowFlows: new Map(Array.isArray(saved.flows)
        ? saved.flows.filter((entry: unknown) => Array.isArray(entry) && entry.length === 2 && entry.every(value => typeof value === 'string'))
        : []),
    };
  } catch { return defaults; }
}

const initialState: AppState = { connection: launch ? 'connecting' : 'no-server', live: new Map(), renaming: null, completedPages: 1, tagging: null, openedFromReference: null, workspace: null, ...readWorkflowSidebar(), scopes: null, scopeColumn: readScopeColumn(), sessionsById: new Map(), details: new Map(), detailFailures: new Map(), pullRequests: new Map(), reviewRequests: NO_REVIEW_REQUESTS, tickets: NO_TICKETS, seen: null, feedHidden: {}, planUsage: {}, machineOffers: {}, computerSettingsRevision: 0, bearings: null, jobs: null, agents: null, workflows: null, factories: null, factoryStores: {}, jobComputers: [], jobComputerHere: 'local', followups: null, followupShown: null, followupLocked: false, editingFollowup: null, editingItem: null, whatsNew: null, pullRequestsVersion: 0, resources: new Map(), tabs: { loaded: false, state: initialTabs(), remembered: DEFAULT_REMEMBERED, sidebar: EMPTY_SIDEBAR }, simulator: { devices: { loaded: false, devices: [], unavailable: null }, infos: new Map(), chosen: new Map(), errors: new Map() }, signIn: {}, connect: null, connectLastSeen: null, setupRuns: {}, activeSetupSections: [], runningSetupSection: null, importRuns: [], importStarting: false, setupValueRequests: [], appUpdate: null, updateChannel: window.kestrelShell?.app?.updateChannel ?? null, putAway: new Set(), cardSubmissions: new Map(), archiving: new Set(), findingArrival: null, sentThere: new Map(), pendingReplies: new Map(), error: null };

/** The one store (Zustand). Everything the app knows about the server lives here, once. */
const appStoreApi = createStore<AppState>()(() => initialState);
/** The store as it is now. */
const current = (): AppState => appStoreApi.getState();

function set(patch: Partial<AppState>) {
  appStoreApi.setState(patch);
}

/** For the modules that own a slice's writes: the tabs (tabsStore.ts), the simulator (simulatorStore.ts) and agent sign-ins (signIn.ts). */
export function setApp(patch: Pick<Partial<AppState>, 'tabs' | 'simulator' | 'signIn' | 'connect' | 'connectLastSeen' | 'desktopAccounts' | 'setupRuns' | 'activeSetupSections' | 'runningSetupSection' | 'importRuns' | 'importStarting' | 'setupValueRequests' | 'updateChannel' | 'appUpdate' | 'workflowSidebar' | 'workflowPinned' | 'workflowChosen' | 'workflowFlows' | 'scopeColumn'>) {
  const before = current();
  const shown = patch.tabs && before.followups?.pinned && !before.followupLocked &&
    frontSession(patch.tabs) !== frontSession(before.tabs) && sessionFollowup(before.followups, patch.tabs);
  set(shown ? { ...patch, followupShown: shown } : patch);
  if (patch.scopeColumn) saveScopeColumn(patch.scopeColumn);
  if ('workflowSidebar' in patch || 'workflowPinned' in patch || 'workflowChosen' in patch || 'workflowFlows' in patch) {
    const { workflowSidebar, workflowPinned, workflowChosen, workflowFlows } = current();
    try {
      window.localStorage.setItem(workflowSidebarKey, JSON.stringify({
        open: workflowSidebar, pinned: workflowPinned, chosen: workflowChosen, flows: [...workflowFlows],
      }));
    } catch { /* The selection remains available for this window. */ }
  }
}

/** A card put away at the foot of a conversation: it goes at once in this window, before the server answers. */
export function putAwayCard(id: string): void {
  if (current().putAway.has(id)) return;
  set({ putAway: new Set([...current().putAway, id]) });
}

/** A card put away here is drawn again: shown again on purpose, or the server refused what put it away. */
export function bringBackCard(id: string): void {
  if (!current().putAway.has(id)) return;
  set({ putAway: new Set([...current().putAway].filter((x) => x !== id)) });
}

/** Only a delivered reply spends a Next step. Queued replies are accepted by the composer too. */
export type ReplyResult = boolean | 'queued';

interface PendingReply {
  key: number;
  text: string;
  files: number;
  /** Older copies of the same words and echoes already used by another send. */
  known: ReadonlySet<string>;
}

let replyKey = 0;
function pendingFor(id: string, replies: readonly PendingReply[]) {
  const pendingReplies = new Map(current().pendingReplies);
  if (replies.length) pendingReplies.set(id, replies);
  else pendingReplies.delete(id);
  return { pendingReplies };
}

function beginReply(id: string, text: string, files: number): number {
  const known = new Set<string>();
  for (const source of [current().live.get(id), current().details.get(id)]) {
    for (const m of source?.messages ?? []) if (m.id && m.author === 'you' && m.text === text) known.add(m.id);
    for (const m of source?.queue?.items ?? []) if (m.text === text) known.add(m.id);
  }
  const key = ++replyKey;
  set(pendingFor(id, [...current().pendingReplies.get(id) ?? [], { key, text, files, known }]));
  return key;
}

// A live update can beat the HTTP answer, and the same message can arrive again
// in a snapshot. Consume each new user message once, even for two identical sends.
function settledReplies(id: string, messages: readonly ChatMessage[], queue?: SessionQueue) {
  const pending = current().pendingReplies.get(id);
  if (!pending) return {};
  let remaining = pending;
  const take = (item: { id?: string; text: string; attachments?: readonly unknown[] }) => {
    const key = item.id;
    if (!key) return;
    const match = remaining.find(r => !r.known.has(key) && r.text === item.text && r.files === (item.attachments?.length ?? 0));
    if (!match) return;
    remaining = remaining.filter(r => r !== match).map(r => ({ ...r, known: new Set(r.known).add(key) }));
  };
  for (const m of messages) if (m.author === 'you' && !m.byAgent && !m.composed) take(m);
  for (const m of queue?.items ?? []) if (!m.fromAgent && !m.byKestrel) take(m);
  return remaining === pending ? {} : pendingFor(id, remaining);
}

type CardKind = 'input' | 'suggestion' | 'next';
/** `reopened`: which opening of a suggestion was answered, when it had opened again before (`Suggestion.reopened`). */
type CardSubmission = { optionId: string | undefined; sent: boolean; reopened?: number };

/** A suggestion as this window holds it now, its live copy first. */
export function suggestionHeld(sessionId: string, id: string): Suggestion | undefined {
  for (const source of [current().live.get(sessionId), current().details.get(sessionId)]) {
    const found = source?.messages?.find((m) => m.suggestion?.id === id)?.suggestion;
    if (found) return found;
  }
  return undefined;
}
const cardKey = (sessionId: string, kind: CardKind, id: string) => JSON.stringify([sessionId, kind, id]);

/** The same, read once, for work that follows a press past the view it was made in. */
export const cardSubmission = (sessionId: string, kind: CardKind, id: string): CardSubmission | undefined => current().cardSubmissions.get(cardKey(sessionId, kind, id));

export function useCardSubmission(sessionId: string, kind: CardKind, id: string): CardSubmission | undefined {
  return useApp((s) => s.cardSubmissions.get(cardKey(sessionId, kind, id)));
}

/** Share the lock across card views, including when a conversation is reopened during the request. */
export async function submitCard<T>(sessionId: string, kind: CardKind, id: string, optionId: string | undefined, work: () => Promise<T>, waitForCard: (result: T) => boolean = () => true): Promise<T | undefined> {
  const key = cardKey(sessionId, kind, id);
  if (current().cardSubmissions.has(key)) return;
  const reopened = kind === 'suggestion' ? suggestionHeld(sessionId, id)?.reopened : undefined;
  const opening = reopened === undefined ? {} : { reopened };
  set({ cardSubmissions: new Map(current().cardSubmissions).set(key, { optionId, sent: false, ...opening }) });
  try {
    const result = await work();
    const state = current();
    const submissions = new Map(state.cardSubmissions);
    if (waitForCard(result)) {
      submissions.set(key, { optionId, sent: true, ...opening });
      settleCardSubmissions(submissions, sessionId, state.live.get(sessionId)?.messages ?? []);
      settleCardSubmissions(submissions, sessionId, state.details.get(sessionId)?.messages ?? []);
    } else {
      submissions.delete(key);
    }
    set({ cardSubmissions: submissions });
    return result;
  } catch (error) {
    const submissions = new Map(current().cardSubmissions);
    submissions.delete(key);
    set({ cardSubmissions: submissions });
    throw error;
  }
}

/** An accepted answer stays locked while the live conversation still shows the old card. */
function settleCardSubmissions(submissions: Map<string, CardSubmission>, sessionId: string, messages: readonly ChatMessage[]): void {
  for (const { id, next, input, suggestion } of messages) {
    const key = input?.resolved ? cardKey(sessionId, 'input', input.id)
      : suggestion && suggestion.state !== 'open' ? cardKey(sessionId, 'suggestion', suggestion.id)
      : id && next?.done ? cardKey(sessionId, 'next', id) : undefined;
    if (key && submissions.get(key)?.sent) submissions.delete(key);
    // Its work failed and it is open again: a copy that never showed it answered must not keep it locked.
    if (suggestion?.state === 'open' && suggestion.reopened !== undefined) {
      const again = cardKey(sessionId, 'suggestion', suggestion.id);
      const sent = submissions.get(again);
      if (sent?.sent && suggestion.reopened > (sent.reopened ?? 0)) submissions.delete(again);
    }
  }
}

function settledCards(sessionId: string, messages: readonly ChatMessage[]): Pick<Partial<AppState>, 'cardSubmissions'> {
  if (!messages.length || !current().cardSubmissions.size) return {};
  const submissions = new Map(current().cardSubmissions);
  settleCardSubmissions(submissions, sessionId, messages);
  return submissions.size === current().cardSubmissions.size ? {} : { cardSubmissions: submissions };
}

/** How long a finding scrolled to by Show in thread wears its arrival mark. */
export const FINDING_ARRIVAL_MS = 2000;
let arrivalTimer: ReturnType<typeof setTimeout> | undefined;

/** Mark the finding `finding` of the review card `card` as just arrived at, for `FINDING_ARRIVAL_MS`. */
export function markFindingArrival(card: string, finding: string): void {
  clearTimeout(arrivalTimer);
  set({ findingArrival: { card, finding } });
  arrivalTimer = setTimeout(() => set({ findingArrival: null }), FINDING_ARRIVAL_MS);
}

/** This window's archive requests of sessions still on their way, by session: an Undo's restore waits for its archive. */
const archivesGoing = new Map<string, Promise<void>>();

/** Sessions leaving the sidebar at once, by this window's archive; or (`false`) back in it, refused or undone. */
function setArchiving(ids: readonly string[], on: boolean): void {
  const was = current().archiving;
  const next = new Set(was);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  if (next.size !== was.size) set({ archiving: next });
}

const withoutCompletedSessions = createCompletionProjection();
let sidebarCache: { workspace: WorkspaceState | null; archiving: ReadonlySet<string>; shown: WorkspaceState | null } | null = null;

/**
 * The workspace as the sidebar draws it: the server's, less pending archives and completed, unpinned sessions.
 * A selector: the same object for the same two inputs, and the server's own when nothing is hidden.
 */
export function sidebarWorkspace(s: Pick<AppState, 'workspace' | 'archiving'>): WorkspaceState | null {
  if (!s.workspace) return null;
  if (sidebarCache && sidebarCache.workspace === s.workspace && sidebarCache.archiving === s.archiving) return sidebarCache.shown;
  const projected = withoutCompletedSessions(withArchiving(s.workspace, s.archiving));
  const shown = sidebarCache?.shown && sameShallow(sidebarCache.shown, projected) ? sidebarCache.shown : projected;
  sidebarCache = { workspace: s.workspace, archiving: s.archiving, shown };
  return shown;
}

/** Marks a start or reply as on its way to another computer, or (null) no longer. */
export function setSentThere(key: string, sent: SentThere | null): void {
  const was = current().sentThere;
  if (sent === null && !was.has(key)) return;
  const next = new Map(was);
  if (sent) next.set(key, sent);
  else next.delete(key);
  set({ sentThere: next });
}

/** For other stores (tabs) that follow this one. */
/** Sessions to open scrolled to their pending card (set by the Needs you queue). */
export const focusRequests = new Set<string>();
/** Sessions to open scrolled to one message, by its id (a link to the review that made some findings). */
export const messageFocus = new Map<string, string>();

export const appStore = { subscribe: (listener: () => void) => appStoreApi.subscribe(() => listener()), get: current };

/** Select a slice of the store. The selector must return a stable reference for unchanged data. */
export function useApp<T>(selector: (s: AppState) => T): T {
  return useStore(appStoreApi, selector);
}

// ---- structural sharing ---------------------------------------------------------

function sameShallow(a: object, b: object): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if ((a as any)[k] !== (b as any)[k]) return false;
  return true;
}

/** Workspace rows arrive as JSON. Compare primitive fields directly and descend only into nested values. */
function sameSessionValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameSessionValue(v, b[i]));
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((k) => sameSessionValue(left[k], right[k]));
}

/** The agents' view with what did not change kept as it was, so rows reading one agent or role do not re-render for another's change. */
function shareAgents(prev: AgentsView | null, next: AgentsView): AgentsView {
  const agents = shareList(prev?.agents, next.agents, sameSessionValue);
  const roles = shareList(prev?.roles, next.roles, sameSessionValue);
  // Each agent's scorecard keeps its identity while it counts the same, so an unchanged agent's row and page do not draw again.
  const scorecards = Object.fromEntries(Object.entries(next.scorecards ?? {}).map(([id, card]) => [id, prev?.scorecards?.[id] && sameSessionValue(prev.scorecards[id], card) ? prev.scorecards[id]! : card]));
  const sameCards = prev?.scorecards && Object.keys(prev.scorecards).length === Object.keys(scorecards).length && Object.entries(scorecards).every(([id, card]) => prev.scorecards[id] === card);
  // Each agent's notes rows (which projects have its notes file) keep their identity while they say the same.
  const notes = Object.fromEntries(Object.entries(next.notes ?? {}).map(([id, rows]) => [id, prev?.notes?.[id] && sameSessionValue(prev.notes[id], rows) ? prev.notes[id]! : rows]));
  const sameNotes = !!prev?.notes && Object.keys(prev.notes).length === Object.keys(notes).length && Object.entries(notes).every(([id, rows]) => prev.notes[id] === rows);
  return prev && agents === prev.agents && roles === prev.roles && prev.learning === next.learning && prev.tryFirst === next.tryFirst && prev.factories === next.factories && sameCards && sameNotes ? prev : { ...next, agents, roles, scorecards: sameCards ? prev!.scorecards : scorecards, notes: sameNotes ? prev!.notes : notes };
}

/** The workflows' view with each unchanged workflow and run kept as it was, so a row draws again only for its own change. */
function shareWorkflows(prev: WorkflowsView | null, next: WorkflowsView): WorkflowsView {
  const workflows = shareList(prev?.workflows, next.workflows, sameSessionValue);
  const runs = shareList(prev?.runs, next.runs, sameSessionValue);
  const inputs = prev && JSON.stringify(prev.inputs) === JSON.stringify(next.inputs) ? prev.inputs : next.inputs;
  const incoming = next.missed ?? [];
  const missed = prev && prev.missed.length === incoming.length && prev.missed.every((m, n) => m.key === incoming[n]!.key) ? prev.missed : incoming;
  const noRoom = prev && JSON.stringify(prev.noRoom) === JSON.stringify(next.noRoom) ? prev.noRoom : next.noRoom;
  const computers = prev && JSON.stringify(prev.computers) === JSON.stringify(next.computers) ? prev.computers : next.computers;
  return prev && workflows === prev.workflows && runs === prev.runs && inputs === prev.inputs && missed === prev.missed && noRoom === prev.noRoom && computers === prev.computers ? prev : { workflows, runs, inputs, missed, ...(noRoom ? { noRoom } : {}), ...(computers ? { computers } : {}) };
}

/** The factories' view with each unchanged factory kept as it was, so a row draws again only for its own change. */
function shareFactories(prev: FactoriesView | null, next: FactoriesView): FactoriesView {
  const factories = shareList(prev?.factories, next.factories, sameSessionValue);
  const defaults = prev && sameSessionValue(prev.defaults, next.defaults) ? prev.defaults : next.defaults;
  const arrivals = shareList(prev?.arrivals, next.arrivals ?? [], sameSessionValue);
  const drafts = shareJson(prev?.drafts, next.drafts ?? []);
  return prev && factories === prev.factories && defaults === prev.defaults && arrivals === prev.arrivals && drafts === prev.drafts ? prev : { factories, defaults, arrivals, drafts };
}

/** Keep the previous array (and items) wherever the incoming data is identical. */
function shareList<T extends { id: string }>(prev: readonly T[] | undefined, next: T[], same: (a: T, b: T) => boolean): T[] {
  if (!prev) return next;
  const byId = new Map(prev.map((p) => [p.id, p]));
  let identical = prev.length === next.length;
  const out = next.map((item, i) => {
    const old = byId.get(item.id);
    const kept = old && same(old, item) ? old : item;
    if (kept !== prev[i]) identical = false;
    return kept;
  });
  return identical ? (prev as T[]) : out;
}

function shareJson<T>(prev: T | undefined, next: T): T {
  return prev !== undefined && JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

/** Whole: which other computers have it changes while its name and folders do not. */
const sameProject = (a: Project, b: Project) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The "Archived …" toast with Undo on screen for a session, by session: a set-back of that archive takes it away, as a
 * refusal of the window's own archive does. View state, not server data; a stale id dismisses nothing.
 */
const archiveToasts = new Map<string, number>();

/**
 * What a push says about archives (shared/archiving.ts, `archivePush`). A session archived by something other than this
 * window (an agent, Kestrel's own rule, another device) says so, with Undo; one this window is archiving (`archiving`)
 * has the click's own toast, and leaves that slice once the server shows it archived. An archive its computer set back
 * (issue 123) takes that toast away, says why in a toast that stays until dismissed, and brings the session back.
 */
function announceArchives(prev: WorkspaceState | null, next: WorkspaceState): void {
  const archiving = current().archiving;
  const news = archivePush(prev, next, archiving);
  for (const session of news.archived) archiveToasts.set(session.id, toasts.show(`Archived ${withUnder(session.title, prev ? underCount(session.id, prev) : 0)}`, () => actions.archive('session', session.id, false, false)));
  for (const notice of news.refused) {
    const shown = archiveToasts.get(notice.sessionId);
    if (shown !== undefined) toasts.dismiss(shown);
    archiveToasts.delete(notice.sessionId);
    toasts.showArchiveRefusal(notice);
  }
  if (news.archiving !== archiving) set({ archiving: news.archiving });
}

function applyWorkspace(next: WorkspaceState) {
  const prev = current().workspace;
  const sessions = shareList(prev?.sessions, next.sessions, sameSessionValue);
  // A server from before project directories sends `path` and `isGit`: each becomes one directory here, once.
  const archived = next.archived ?? { sessions: [], projects: [], groups: [] };
  const trees = Object.fromEntries(Object.entries(next.trees).map(([key, tree]) => [key, shareJson(prev?.trees[key], tree)]));
  const workspace: WorkspaceState = {
    reviewAutoApprove: next.reviewAutoApprove,
    projects: shareList(prev?.projects, next.projects.map(normalizeProject), sameProject),
    groups: shareList(prev?.groups, next.groups, sameShallow),
    sessions,
    links: shareList(prev?.links, next.links, sameShallow),
    trees: prev && sameShallow(prev.trees, trees) ? prev.trees : trees,
    archived: shareJson(prev?.archived, { ...archived, projects: archived.projects.map(normalizeProject) }),
    pins: shareJson(prev?.pins, next.pins ?? []),
    // A server from before workstreams sends none.
    workstreams: shareJson(prev?.workstreams, next.workstreams ?? []),
    // A server from before archiving sends none.
    archivedWorkstreams: shareJson(prev?.archivedWorkstreams, next.archivedWorkstreams ?? []),
    // A server from before waits between sessions sends none.
    waits: shareJson(prev?.waits, next.waits ?? []),
    // The account's other computers whose sessions are listed; none without Kestrel Connect.
    ...(next.machines ? { machines: shareJson(prev?.machines, next.machines) } : {}),
  };
  const sessionsById = sessions === prev?.sessions ? current().sessionsById : new Map(sessions.map((s) => [s.id, s]));
  // A cached detail whose session changed is stale (`detailIsCurrent`), not gone: a view opening it draws that copy at
  // once and `loadDetail` reads it again behind. Only a session that left the workspace takes its copy with it.
  const kept = new Set([...sessionsById.keys(), ...workspace.archived.sessions.map((s) => s.id)]);
  const details = [...current().details.keys()].every((id) => kept.has(id)) ? current().details
    : new Map([...current().details].filter(([id]) => kept.has(id)));
  set({ workspace, sessionsById, details, connection: 'live', error: null });
  tidyReads();
  if (prev) {
    // Each workflow reports its own completion once, whichever of a session's several it is (by its ref).
    const previous = new Set(prev.sessions.flatMap(session => sessionWorkflows(session).filter(flow => flow.completion).map(flow => workflowRef(session.id, flow))));
    for (const session of sessions) {
      for (const flow of sessionWorkflows(session)) {
        const completion = flow.completion;
        if (completion?.changed.length && !previous.has(workflowRef(session.id, flow))) reportCompletion(session.id, completion, completion.askFollowup, completion.checkedFollowups);
      }
    }
  }
  announceArchives(prev, workspace);
}

/**
 * The server's PR store, pushed: `all` on connecting (replaces what was held), `changes` after
 * (a session's new answer, or null when it is gone). An answer identical to the one held keeps its
 * identity, so nothing that shows it re-renders.
 */
export function applyPullRequests(message: { all?: unknown; changes?: unknown }) {
  const prev = current().pullRequests;
  const incoming = (message.all ?? message.changes) as Record<string, unknown> | undefined;
  if (!incoming || typeof incoming !== 'object') return;
  const next = new Map(message.all ? [] : prev);
  let changed = message.all !== undefined && Object.keys(incoming).length !== prev.size;
  for (const [id, raw] of Object.entries(incoming)) {
    if (raw === null) {
      changed = next.delete(id) || changed;
      continue;
    }
    const value = asSourced(raw, isPullRequestLookup, RESTART_REASON);
    const kept = shareJson(prev.get(id), value);
    if (kept !== prev.get(id)) changed = true;
    next.set(id, kept);
  }
  if (changed) set({ pullRequests: next, pullRequestsVersion: current().pullRequestsVersion + 1 });
}

/**
 * The server's review requests, pushed whole. A request that did not change keeps its identity, and
 * so does the list when nothing in it did, so the rows that show them do not re-render.
 */
export function applyReviewRequests(raw: unknown) {
  const prev = current().reviewRequests;
  const view = asReviewRequestsView(raw);
  const byKey = new Map([...prev.requests, ...prev.approved, ...prev.dismissed].map((r) => [r.key, r]));
  const shared = (list: ReviewRequestsView['requests'], held: ReviewRequestsView['requests']) => {
    const next = list.map((r) => shareJson(byKey.get(r.key), r));
    return next.length === held.length && next.every((r, i) => r === held[i]) ? held : next;
  };
  const next: ReviewRequestsView = { alreadyWaiting: shareJson(prev.alreadyWaiting, view.alreadyWaiting), requests: shared(view.requests, prev.requests), approved: shared(view.approved, prev.approved), unread: shareJson(prev.unread, view.unread), dismissed: shared(view.dismissed, prev.dismissed), problems: shareJson(prev.problems, view.problems), order: shareJson(prev.order, view.order) };
  if (next.alreadyWaiting !== prev.alreadyWaiting || next.requests !== prev.requests || next.approved !== prev.approved || next.unread !== prev.unread || next.dismissed !== prev.dismissed || next.problems !== prev.problems || next.order !== prev.order) set({ reviewRequests: next });
}

/**
 * The server's tickets, pushed whole. A ticket, a detail or a list that did not change keeps its
 * identity, so the rows and pages that show them do not re-render.
 */
export function applyTickets(raw: unknown) {
  const prev = current().tickets;
  const view = asTicketsView(raw);
  const byKey = new Map([...prev.tickets, ...prev.dismissed, ...prev.attached].map((t) => [t.key, t]));
  const shared = <T extends { key: string }>(list: T[], held: T[], from: Map<string, T>) => {
    const next = list.map((t) => shareJson(from.get(t.key), t));
    return next.length === held.length && next.every((t, i) => t === held[i]) ? held : next;
  };
  const details = Object.fromEntries(Object.entries(view.details).map(([key, d]) => [key, shareJson(prev.details[key], d)]));
  const next: TicketsView = {
    tickets: shared(view.tickets, prev.tickets, byKey),
    dismissed: shared(view.dismissed, prev.dismissed, byKey),
    attached: shared(view.attached, prev.attached, byKey),
    closed: shared(view.closed, prev.closed, new Map(prev.closed.map((t) => [t.key, t]))),
    unread: shareJson(prev.unread, view.unread),
    links: shareJson(prev.links, view.links),
    details: Object.keys(details).length === Object.keys(prev.details).length && Object.entries(details).every(([k, d]) => prev.details[k] === d) ? prev.details : details,
    problems: shareJson(prev.problems, view.problems),
    sources: shareJson(prev.sources, view.sources),
    settings: shareJson(prev.settings, view.settings),
  };
  if ((Object.keys(next) as (keyof TicketsView)[]).some((k) => next[k] !== prev[k])) set({ tickets: next });
}

/** Write one route's answer into `resources`; an answer identical to the one held keeps its identity. At most MAX_RESOURCES are kept, the least recently written dropped first. */
export function putResource(path: string, value: Sourced<unknown>) {
  const prev = current().resources;
  const kept = shareJson(prev.get(path), value);
  if (kept === prev.get(path)) return;
  const next = new Map(prev);
  next.delete(path);
  next.set(path, kept);
  while (next.size > MAX_RESOURCES) next.delete(next.keys().next().value!);
  set({ resources: next });
}
const MAX_RESOURCES = 300;

// ---- transport ------------------------------------------------------------------

/** A path on another computer's disk, copied here with why no app of this computer can use it (`what` it cannot be). */
async function copiedFromElsewhere(path: string, runsOn: string, what: string): Promise<void> {
  const machine = whereIsMachine(runsOn, current().workspace?.machines ?? []).name;
  await navigator.clipboard.writeText(path).catch(() => undefined);
  toasts.show(`Copied the path. It is on ${machine}, so it cannot be ${what} on this computer.`);
}

export async function call<T>(path: string, init?: RequestInit, retried = false): Promise<T> {
  if (!launch) throw new Error('Kestrel server is not running');
  const res = await fetch(`http://127.0.0.1:${launch.port}${path}`, { ...init, headers: { Authorization: `Bearer ${launch.token}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) } });
  if (res.status === 401 && !retried && (await refreshLaunch())) return call<T>(path, init, true);
  if (res.status === 204) return undefined as T;
  const body = await res.json();
  // A refusal always has words: an empty or blank reason is never shown as an empty toast (item 81).
  if (!res.ok) throw Object.assign(new Error((typeof body?.error === 'string' && body.error.trim()) || `Request failed (${res.status})`), { status: res.status, field: typeof body?.field === 'string' ? body.field : undefined, archiveScript: body?.archiveScript as { output: string } | undefined });
  return body as T;
}

/** Bytes from the server (a picture), sent with the token in a header, never in the URL. */
export async function fetchBlob(path: string, retried = false): Promise<Blob> {
  if (!launch) throw new Error('Kestrel server is not running');
  const res = await fetch(`http://127.0.0.1:${launch.port}${path}`, { headers: { Authorization: `Bearer ${launch.token}` } });
  if (res.status === 401 && !retried && (await refreshLaunch())) return fetchBlob(path, true);
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return res.blob();
}

/** A file's bytes where the server says in words why it cannot give them (the session's file tab): that reason is the error's message. With a `body` it is asked for by a POST of it. */
export async function fetchFile(path: string, body?: unknown, retried = false): Promise<Blob> {
  if (!launch) throw new Error('Kestrel server is not running');
  const res = await fetch(`http://127.0.0.1:${launch.port}${path}`, {
    headers: { Authorization: `Bearer ${launch.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  });
  if (res.status === 401 && !retried && (await refreshLaunch())) return fetchFile(path, body, true);
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `Request failed (${res.status})`);
  return res.blob();
}

/** Send a file's bytes (an attachment upload); the parsed answer, or an error in words (`messageFor`). */
export async function sendBytes<T>(path: string, body: Blob, headers: Record<string, string>, retried = false): Promise<T> {
  if (!launch) throw new Error('Kestrel server is not running');
  const res = await fetch(`http://127.0.0.1:${launch.port}${path}`, { method: 'POST', body, headers: { Authorization: `Bearer ${launch.token}`, ...headers } });
  if (res.status === 401 && !retried && (await refreshLaunch())) return sendBytes(path, body, headers, true);
  const answer = await res.json().catch(() => null);
  if (!res.ok) throw new Error(messageFor(Object.assign(new Error(answer?.error ?? `Upload failed (${res.status})`), { status: res.status })));
  return answer as T;
}

/** What the server answers for a route it does not have: it is older than this window. */
const UNKNOWN_ROUTE = 'Not found';
export const OLDER_SERVER = 'This needs a newer Kestrel server than the one running. Quit and reopen Kestrel, then try again.';

/** An action's failure in words. A route the running server does not have says to restart, not "Not found". */
/** What a failure with no words of its own says: never an empty toast (item 81). */
const SOMETHING_WENT_WRONG = 'That did not work, and Kestrel was not told why. Try again.';

export function messageFor(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error)).trim() || SOMETHING_WENT_WRONG;
  const status = (error as { status?: number }).status;
  return status === 404 && message === UNKNOWN_ROUTE ? OLDER_SERVER : message;
}

/** Runs an action and surfaces a refusal in the UI instead of dropping it. */
export async function act<T>(work: () => Promise<T>, onError = reportRefusal): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    onError(messageFor(error));
    return undefined;
  }
}

/** The Scopes of Work from the push or an action's answer: held once, and kept as they were when nothing changed. */
export function applyScopes(view: ScopesView): void {
  const before = current().scopes;
  if (before && JSON.stringify(before) === JSON.stringify(view)) return;
  set({ scopes: view });
}

/** A refusal that came back to no screen still open (its tab was closed): said in the same stack, until dismissed. */
export function reportRefusal(reason: string): void {
  set({ error: reason });
}

/**
 * `act`, and when the work was done, a toast saying so with Undo (toasts.ts). `quiet`: it is itself
 * an undo, or there is nothing to say (nothing changed), so nothing is announced.
 */
async function announced<T>(work: () => Promise<T>, quiet: boolean, message: () => string, undo: () => unknown): Promise<T | undefined> {
  let done = false;
  const result = await act(async () => {
    const value = await work();
    done = true;
    return value;
  });
  if (done && !quiet) toasts.show(message(), () => void undo());
  return result;
}

/** A name in a toast: “name”, or the plain word when it is not known. */
const quoted = (name: string | undefined, fallback: string): string => (name ? `“${name}”` : fallback);

/** Without the messages the server took back out (sent into a turn that ended before the agent read them). */
function withoutRemoved(messages: ChatMessage[], removed: readonly string[] | undefined): ChatMessage[] {
  if (!removed?.length) return messages;
  const gone = new Set(removed);
  return messages.filter((m) => m.id === undefined || !gone.has(m.id));
}

const NO_QUEUE: SessionQueue = { items: [], held: false };
const NO_SERVERS: NonNullable<LivePatch['mcpServers']> = [];

// Navigation events wait for the saved tabs to load and are consumed once, so a
// restored handoff source can be opened again after Undo.
const sessionReplacements = new Map<string, string>();
export function takeSessionReplacements() {
  const pending = [...sessionReplacements];
  sessionReplacements.clear();
  return pending;
}

function applyLive(id: string, patch: LivePatch) {
  if (patch.replacedBy) sessionReplacements.set(id, patch.replacedBy);
  const prev = current().live.get(id) ?? { messages: [], files: [], filesProblem: null, commands: [], slashCommands: [], agentOutput: '', kestrelTools: 'unknown' as const, kestrelMissing: [] as string[], projectMissing: [] as string[], mcpServers: NO_SERVERS, status: '', subagents: [], subagentsAfter: null, queue: NO_QUEUE, context: null, backgroundTasks: [] };
  const next: LiveState = {
    // Removed first, then merged: a message the server both removes and sends again has moved to the end.
    messages: patch.messages ? mergeMessages(withoutRemoved(prev.messages, patch.removedMessages), patch.messages) : withoutRemoved(prev.messages, patch.removedMessages),
    files: patch.files ?? prev.files,
    filesProblem: patch.filesProblem === undefined ? prev.filesProblem : patch.filesProblem,
    agentOutput: patch.agentOutput ?? prev.agentOutput,
    kestrelTools: patch.kestrelTools ?? prev.kestrelTools,
    kestrelMissing: patch.kestrelMissing ?? prev.kestrelMissing,
    projectMissing: patch.projectMissing ?? prev.projectMissing,
    mcpServers: patch.mcpServers ?? prev.mcpServers,
    status: patch.status ?? prev.status,
    subagents: patch.subagents ?? prev.subagents,
    subagentsAfter: patch.subagentsAfter === undefined ? prev.subagentsAfter : patch.subagentsAfter,
    activeReview: patch.activeReview === undefined ? prev.activeReview : patch.activeReview,
    queue: patch.queue ?? prev.queue,
    context: patch.context ?? prev.context,
    backgroundTasks: patch.backgroundTasks ?? prev.backgroundTasks,
    commands: patch.commands ?? prev.commands,
    slashCommands: patch.slashCommands ?? prev.slashCommands,
    ...(patch.settings ?? prev.settings ? { settings: patch.settings ?? prev.settings } : {}),
    ...((patch.unreached === undefined ? prev.unreached : patch.unreached) ? { unreached: (patch.unreached === undefined ? prev.unreached : patch.unreached)! } : {}),
  };
  set({ live: new Map(current().live).set(id, next), ...settledCards(id, patch.messages ?? []), ...settledReplies(id, patch.messages ?? [], patch.queue) });
}

const watched = new Map<string, number>();
let socketRef: WebSocket | null = null;

/**
 * The socket as feature stores use it. Each feature owns the messages whose type starts with its
 * prefix (`term-` for `terminalStore.ts`, `browser-` for `browserStore.ts`, `sim-` for `simulatorStore.ts`) and is handed them, so
 * this file does not need to know about terminals or the browser and they do not import each other.
 */
export type SocketMessage = { type: string; sessionId: string } & Record<string, unknown>;
export interface SocketHandler {
  /** A message whose type starts with the feature's prefix. */
  message(message: SocketMessage): void;
  /** A binary message (only the simulator's pictures are binary). */
  binary?(data: ArrayBuffer): void;
  /** The socket (re)connected: say again what the server needs to know. */
  opened(): void;
  closed?(): void;
}
const socketHandlers = new Map<string, SocketHandler>();

function featureSocket(prefix: string) {
  return {
    send(payload: { type: string } & Record<string, unknown>): boolean {
      if (socketRef?.readyState !== WebSocket.OPEN) return false;
      socketRef.send(JSON.stringify(payload));
      return true;
    },
    register(handler: SocketHandler): void {
      socketHandlers.set(prefix, handler);
      if (socketRef?.readyState === WebSocket.OPEN) handler.opened();
    },
  };
}
export const terminalSocket = featureSocket('term-');
export const browserSocket = featureSocket('browser-');
export const connectSocket = featureSocket('connect-');
/** Set up this computer's run states (`setup-runs`). Its own prefix: a prefix holds one handler, and a second registration replaces the first. */
export const setupSocket = featureSocket('setup-');
export const simulatorSocket = featureSocket('sim-');
/** The imports' runs (`import-runs`; importRuns.ts). */
export const importSocket = featureSocket('import-');
/** A project's instructions or files changed (`project-material`; data/projectMaterial.ts reads its tabs again). */
export const projectMaterialSocket = featureSocket('project-material');
/** The account's sidebar orders, taken from another computer (`sidebar-orders`; tabsStore.ts holds them). */
export const cliUpdatesSocket = featureSocket('cli-updates-changed');
export const sidebarOrdersSocket = featureSocket('sidebar-orders');
/** Settings → Colours, changed here or taken from the account (`colours`; colours.ts holds them). */
export const coloursSocket = featureSocket('colours');
const handlerFor = (type: unknown) => (typeof type === 'string' ? [...socketHandlers].find(([prefix]) => type.startsWith(prefix))?.[1] : undefined);
function sendWatch(type: 'watch' | 'unwatch', sessionId: string) {
  if (socketRef?.readyState === WebSocket.OPEN) socketRef.send(JSON.stringify({ type, sessionId }));
}

let retry = 500;
/** The record of what was looked at, whole, as pushed: kept as it was when nothing in it changed. */
/** The posts hidden from the feed, whole, from the push or a change's answer. */
export function applyFeedHidden(next: HiddenPosts): void {
  const prev = current().feedHidden;
  if (Object.keys(prev).length === Object.keys(next).length && Object.entries(next).every(([id, rev]) => prev[id] === rev)) return;
  set({ feedHidden: next });
}

function applySeen(raw: unknown) {
  const next = sanitizeSeen(raw);
  const prev = current().seen;
  if (prev && Object.keys(prev).length === Object.keys(next).length && Object.entries(next).every(([id, at]) => prev[id] === at)) return;
  set({ seen: next });
}

/**
 * Bearings' view, pushed whole or answered by one of its routes: what did not change keeps its identity
 * (`shareBearingsView`), so a moment row that draws the same is not drawn again.
 */
export function applyBearings(raw: unknown): void {
  const view = asBearingsView(raw);
  if (!view) return;
  const prev = current().bearings;
  const next = shareBearingsView(prev, view);
  if (next !== prev) set({ bearings: next });
}

const followupLockKey = accountStorageKey('kestrel.followup-lock');

function savedFollowupLock(): string | null {
  try { return window.localStorage.getItem(followupLockKey); } catch { return null; }
}

function rememberFollowupLock(id: string | null) {
  try {
    if (id) window.localStorage.setItem(followupLockKey, id);
    else window.localStorage.removeItem(followupLockKey);
  } catch { /* The pin still works in this window. */ }
}

function frontSession(tabs: TabsView) {
  const tab = tabs.state.tabs.find(t => t.id === tabs.state.activeId);
  return tab?.kind === 'session' ? tab.sessionId : null;
}

/** Followups arrive newest first. A page or a session without one leaves the column alone. */
export function sessionFollowup(view: FollowupsView, tabs = current().tabs): string | undefined {
  const id = frontSession(tabs);
  if (id) return view.rows.find(r => !r.followupArchived && r.sessionId === id)?.id;
}

export function toggleFollowupLock() {
  const { followups, followupShown, followupLocked } = current();
  if (!followups || !followupShown) return;
  rememberFollowupLock(followupLocked ? null : followupShown);
  const shown = followupLocked ? sessionFollowup(followups) ?? followupShown : followupShown;
  set({ followupLocked: !followupLocked, followupShown: shown });
}

/**
 * The followups, pushed whole, answered by a route or changed at a click before the server answers (followups/actions.ts):
 * a row that did not change keeps its identity, so a card that draws the same is not drawn again.
 */
export function applyFollowups(view: FollowupsView, announce = false, selection?: 'manual'): void {
  const prev = current().followups;
  const byId = new Map(prev?.rows.map((row) => [row.id, row]));
  const rows = view.rows.map((row) => {
    const old = byId.get(row.id);
    return old && JSON.stringify(old) === JSON.stringify(row) ? old : row;
  });
  const same = prev && prev.pinned === view.pinned && prev.rows.length === rows.length && rows.every((row, i) => row === prev.rows[i]);
  if (!same || selection) {
    const { editingFollowup: editing, followupShown, followupLocked } = current();
    const valid = (id: string | null) => rows.some(r => r.id === id && !r.followupArchived);
    const saved = prev ? null : savedFollowupLock();
    let shown = view.pinned;
    let locked = followupLocked;
    // Archiving the pinned followup passes the pin on (server followups/service.ts): nobody chose the next one here.
    const passedOn = !!prev?.pinned && prev.pinned !== view.pinned && rows.some(r => r.id === prev.pinned && r.followupArchived);
    if (!shown) locked = false;
    else if (!prev) {
      locked = valid(saved);
      shown = locked ? saved : sessionFollowup(view) ?? shown;
    } else if (!selection && (view.pinned === prev.pinned || passedOn)) {
      // Keep a manual selection through ordinary checklist updates. Follow a newly created list.
      const latest = sessionFollowup(view);
      if (!valid(followupShown)) {
        locked = false;
        shown = passedOn ? shown : latest ?? shown;
      } else {
        shown = !locked && latest && latest !== sessionFollowup(prev) ? latest : followupShown;
      }
    }
    const previousLock = followupLocked ? followupShown : saved;
    const nextLock = locked ? shown : null;
    if (nextLock !== previousLock) rememberFollowupLock(nextLock);
    const keepEditor = editing === NEW_FOLLOWUP || rows.some(row => row.id === editing && !row.followupArchived);
    set({ followups: { rows, pinned: view.pinned }, followupShown: shown, followupLocked: locked, editingFollowup: keepEditor ? editing : null });
    if (announce && prev) {
      for (const row of rows) {
        const old = byId.get(row.id);
        if (old && row !== old) announceFollowupCompletion(row, old);
      }
    }
  }
}

function announceFollowupCompletion(row: FollowupsView['rows'][number], old: FollowupsView['rows'][number]): void {
  const tokens = new Set(old.items.map(item => item.agentCompletion?.token));
  for (const item of row.items) {
    const completed = item.agentCompletion;
    if (!item.checked || !completed || completed.undone || tokens.has(completed.token)) continue;
    toasts.show(`${completed.title} checked off “${item.text}”.`, async () => {
      try {
        await call('/api/followups/undo-completion', { method: 'POST', body: JSON.stringify({ id: row.id, token: completed.token }) });
      } catch (error) {
        reportRefusal(messageFor(error));
      }
    });
  }
}


export const NEW_FOLLOWUP = 'new-followup';

export function openNewFollowup(): void {
  if (current().editingFollowup && current().editingFollowup !== NEW_FOLLOWUP) {
    reportRefusal('Save or close the current followup editor first.');
    return;
  }
  setEditingFollowup(NEW_FOLLOWUP);
}

/** `item`: the key of the item to open the editor at. */
export function setEditingFollowup(id: string | null, item: string | null = null): void {
  if (id && current().editingFollowup === NEW_FOLLOWUP && id !== NEW_FOLLOWUP) {
    reportRefusal('Save or close the new followup first.');
    return;
  }
  set({ editingFollowup: id, editingItem: item });
}

/** Each agent's plan usage, as pushed: an agent whose report did not change keeps its identity. */
function applyPlanUsage(raw: unknown) {
  const next = asPlanUsageView(raw);
  const prev = current().planUsage;
  const kept: PlanUsageView = {};
  let changed = Object.keys(prev).length !== Object.keys(next).length;
  for (const [agent, usage] of Object.entries(next) as [keyof PlanUsageView, PlanUsageView[keyof PlanUsageView]][]) {
    const before = prev[agent];
    const same = before !== undefined && JSON.stringify(before) === JSON.stringify(usage);
    kept[agent] = same ? before : usage;
    if (!same) changed = true;
  }
  if (changed) set({ planUsage: kept });
}

function connect() {
  if (!launch) return;
  const socket = new WebSocket(`ws://127.0.0.1:${launch.port}/ws?token=${launch.token}`);
  socketRef = socket;
  socket.binaryType = 'arraybuffer';
  socket.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) return socketHandlers.get('sim-')?.binary?.(event.data);
    const message = JSON.parse(event.data);
    if (message.type === 'state') applyWorkspace(message.state);
    else if (message.type === 'live') applyLive(message.sessionId, message.patch);
    else if (message.type === 'pull-requests') applyPullRequests(message);
    else if (message.type === 'review-requests') applyReviewRequests(message.view);
    else if (message.type === 'tickets') applyTickets(message.view);
    else if (message.type === 'seen') applySeen(message.seen);
    else if (message.type === 'feed-hidden') applyFeedHidden(sanitizeHidden(message.hidden));
    else if (message.type === 'plan-usage') applyPlanUsage(message.usage);
    else if (message.type === 'account-settings-changed') void import('./data/resources.ts').then(({ askHeldAgain, ACCOUNT_SETTINGS_ROUTES }) => askHeldAgain((path) => ACCOUNT_SETTINGS_ROUTES.some((route) => path === route || path.startsWith(`${route}?`))));
    else if (message.type === 'artifacts-changed') void import('./artifacts/library.ts').then(({ artifactsChanged }) => artifactsChanged());
    else if (message.type === 'computer-settings-changed') {
      set({ computerSettingsRevision: current().computerSettingsRevision + 1 });
      void import('./tabsStore.ts').then(({ reloadRemembered }) => reloadRemembered()).catch(() => undefined);
    }
    else if (message.type === 'machine-offers') set({ machineOffers: asMachineOffersView(message.offers) });
    else if (message.type === 'bearings') applyBearings(message.view);
    else if (message.type === 'jobs') set({ jobs: shareList(current().jobs ?? undefined, message.view as JobsView, sameSessionValue), jobComputers: shareList(current().jobComputers, message.computers as JobComputer[], sameSessionValue), jobComputerHere: message.here as string });
    else if (message.type === 'agents') set({ agents: shareAgents(current().agents, message.view as AgentsView) });
    else if (message.type === 'workflows') set({ workflows: shareWorkflows(current().workflows, message.view as WorkflowsView) });
    else if (message.type === 'factories') set({ factories: shareFactories(current().factories, message.view as FactoriesView) });
    else if (message.type === 'factory-stores') set({ factoryStores: message.view as Readonly<Record<string, string>> });
    else if (message.type === 'followups') applyFollowups(message.view as FollowupsView, true);
    else if (message.type === 'scopes') applyScopes(message.view as ScopesView);
    else if (message.type === 'whats-new') set({ whatsNew: message.view as WhatsNewView });
    else handlerFor(message.type)?.message(message);
  };
  socket.onopen = () => {
    retry = 500;
    for (const id of watched.keys()) sendWatch('watch', id); // a restarted server sends a fresh snapshot
    for (const handler of socketHandlers.values()) handler.opened();
  };
  socket.onclose = () => {
    for (const handler of socketHandlers.values()) handler.closed?.();
    set({ connection: 'offline' });
    const delay = retry;
    retry = Math.min(retry * 2, 8000);
    // A dropped socket usually means the server restarted, which also means a new token.
    setTimeout(() => void refreshLaunch().then(connect), delay);
  };
}
if (launch) connect();
else void refreshLaunch().then((found) => found && (set({ connection: 'connecting' }), connect()));

/** The details being read, each with the row it is read for. */
const inFlight = new Map<string, SessionView | undefined>();
/** Details being read ahead of a click (`prefetchDetail`): a failure is nobody's error unless a view asked meanwhile. */
const readingAhead = new Set<string>();
/** At most this many reads ahead at once: the pointer wandering down the sidebar must not queue work behind a real open. */
const READS_AHEAD = 2;
/** Sessions whose detail a view asked for. Any other held detail was only read ahead, and only the newest `KEPT_AHEAD` of those are kept. */
const opened = new Set<string>();
const KEPT_AHEAD = 8;
/** Sessions asked for again after their row changed under the read on its way: read once more when it lands. */
const readAgain = new Set<string>();
/** Reads on their way that ask the computer running the session afresh, and the sessions to ask so once the read on its way lands. */
const askingAfresh = new Set<string>();
const thenAfresh = new Set<string>();
let reads = 0;
/** Which read each held detail came from, so a page can tell one begun after it opened (`readSince`). */
const readOf = new Map<string, number>();
export const lastRead = () => reads;
/** The held detail was asked of the server after `mark` (`lastRead`), so it has everything that was there then. */
export const readSince = (id: string, mark: number) => (readOf.get(id) ?? 0) > mark;

/** The session's row as the workspace holds it now, listed or archived. */
const heldRow = (s: AppState, id: string) => s.sessionsById.get(id) ?? s.workspace?.archived.sessions.find((x) => x.id === id);
/** The other computer that runs a session, in sight or archived (a workflow run's often is); undefined for one here. */
export const runsElsewhere = (id: string): string | undefined => heldRow(current(), id)?.runsOn;

/** The cached detail was read for the session as it is now. A stale one is still shown while it is read again. */
export function detailIsCurrent(s: AppState, id: string): boolean {
  const detail = s.details.get(id);
  return detail !== undefined && detail.session === (heldRow(s, id) ?? detail.session);
}

/** What is noted of a read lasts as long as the detail it gave, or the read itself: nothing outlives an eviction or a removed session. */
function tidyReads(): void {
  const { details } = current();
  for (const id of readOf.keys()) if (!details.has(id)) readOf.delete(id);
  for (const id of opened) if (!details.has(id) && !inFlight.has(id)) opened.delete(id);
}

/** A read is on its way that will not do for one past the copy held here: ask again when it lands, once. */
function askAfreshNext(id: string): void {
  if (!askingAfresh.has(id) || inFlight.get(id) !== heldRow(current(), id)) thenAfresh.add(id);
}

/** Ask the server for a session's detail and hold it, marked with the row it was asked for: one that changed meanwhile leaves it stale. */
function readDetail(id: string, tryAgain = false): void {
  if (current().detailFailures.has(id)) set({ detailFailures: withoutKey(current().detailFailures, id) });
  const row = heldRow(current(), id);
  const read = ++reads;
  inFlight.set(id, row);
  if (tryAgain) askingAfresh.add(id);
  // `tryAgain`: the person pressed Try again on a session another computer runs, so that computer is asked afresh.
  void call<SessionDetail>(`/api/sessions/${encodeURIComponent(id)}${tryAgain ? '?again=1' : ''}`)
    .then((detail) => {
      // The session left the workspace meanwhile: its copy went with it.
      if (row && !heldRow(current(), id)) return;
      readOf.set(id, read);
      // Reuse the store's session object so `detailIsCurrent` is by identity.
      const details = new Map(current().details);
      details.delete(id); // set again below, so the map runs from the oldest read to the newest
      details.set(id, { ...detail, session: row ?? detail.session });
      for (const old of [...details.keys()].filter((x) => !opened.has(x)).slice(0, -KEPT_AHEAD)) details.delete(old);
      set({ details, ...settledCards(id, detail.messages), ...settledReplies(id, detail.messages, detail.queue) });
    })
    // Kept against the session too, so a page waiting on this conversation says why instead of loading for ever.
    .catch((error) => {
      if (readingAhead.has(id)) return;
      const reason = error instanceof Error ? error.message : String(error);
      set({ error: reason, detailFailures: new Map(current().detailFailures).set(id, reason) });
    })
    .finally(() => {
      inFlight.delete(id);
      readingAhead.delete(id);
      askingAfresh.delete(id);
      tidyReads();
      const again = readAgain.delete(id);
      const afresh = thenAfresh.delete(id);
      if (!heldRow(current(), id)) return;
      if (again) actions.loadDetail(id, afresh, afresh);
      else if (afresh) actions.readPreview(id, true);
    });
}
/**
 * Before archiving `ids` (and the sessions under each): when one leads a workflow run still under way, ask, since
 * archiving it stops that run at its next stage. True when nothing does, or the person said Archive anyway.
 */
async function confirmArchiveOverRuns(ids: Iterable<string>): Promise<boolean> {
  const s = current();
  const links = s.workspace?.links ?? [];
  const going = new Set([...ids].flatMap((id) => subtreeIds(id, links)));
  const question = archiveOverRunsQuestion(runsLedBy(going, s.workflows?.runs ?? []), (id) => s.sessionsById.get(id)?.title);
  return question === null || (await askDialog(question, 'Archive anyway'));
}

/** The sessions of a project or a group in sight, which archiving it takes along. */
function sessionsWithin(kind: 'project' | 'group', id: string): string[] {
  return (current().workspace?.sessions ?? []).filter((x) => (kind === 'group' ? x.groupId === id : x.startedIn === id || x.landedIn === id)).map((x) => x.id);
}

/** A copy of `map` without `key`. */
function withoutKey<V>(map: ReadonlyMap<string, V>, key: string): Map<string, V> {
  const next = new Map(map);
  next.delete(key);
  return next;
}
const drafting = new Map<string, Promise<string | null>>();
function answerCard(id: string, requestId: string, answer: CardAnswer) {
  return submitCard(id, 'input', requestId, answer.optionId, () => call(`/api/sessions/${encodeURIComponent(id)}/answer`, { method: 'POST', body: JSON.stringify({ requestId, ...answer }) }));
}

function reportCompletion(id: string, result: { changed: string[]; unpinned?: string[] }, askFollowup = true, checkedFollowups: CheckedFollowup[] = []): void {
  const name = quoted(current().sessionsById.get(id)?.title, 'the session');
  const { changed } = result;
  // Unpinned by completing (Settings → Workflow → Completing a session): Undo pins them again.
  const unpinned = new Set(result.unpinned ?? []);
  // Started from a followup item: checked off too, asked or always (followups/completion.ts).
  if (askFollowup) void import('./followups/completion.ts').then((m) => m.offerFollowupItems(changed));
  const descendants = changed.length - Number(changed.includes(id));
  const count = counted(descendants, 'sub-session');
  const message = changed.includes(id) ? (descendants ? `${name} and ${count}` : name) : `${count} under ${name}`;
  const { workspace, sessionsById } = current();
  if (!workspace) return;
  const undo = async () => {
    await actions.setSessionComplete(id, false, changed);
    for (const sid of unpinned) await actions.setPinned('session', sid, true);
    if (checkedFollowups.length) {
      const { undoWorkflowFollowups } = await import('./followups/completion.ts');
      await undoWorkflowFollowups(checkedFollowups);
    }
  };
  const visibility = (sid: string) => {
    const session = sessionsById.get(sid);
    return session && completionVisibility({ ...session, markedComplete: true }, !unpinned.has(sid) && isPinned(workspace.pins, 'session', sid), current().tabs.sidebar.showCompletedSessions);
  };
  const pinned = changed.find(sid => visibility(sid) === 'pinned');
  if (pinned) {
    toasts.show(`${quoted(sessionsById.get(pinned)?.title, 'The session')} is complete and stays in Pinned until you unpin it.`, undo);
  } else if (checkedFollowups.length || changed.some(sid => visibility(sid) === 'hidden')) {
    toasts.show(`Marked ${message} complete`, undo);
  }
}

async function submitStart(input: { projectId: string | null }, askLocalWork?: AskLocalWork): Promise<{ id: string } | undefined> {
  let localWork: 'ask' | LocalWorkAnswer | undefined = askLocalWork && input.projectId ? 'ask' : undefined;
  for (;;) {
    const result: { id: string } | { localWork: LocalWorkQuestion } = await call('/api/sessions', { method: 'POST', body: JSON.stringify({ ...input, localWork }) });
    if ('id' in result) return result;
    const answer: LocalWorkAnswer | null | undefined = await askLocalWork?.(result.localWork);
    if (!answer) return undefined;
    localWork = answer;
  }
}

/** Mark sessions read or unread, as many as one request takes at a time. When one fails the rest are not sent: `done` is falsy, and `marked` has those that were marked before it. */
export async function markSeen(sessionIds: readonly string[], seen: boolean): Promise<{ done: unknown; marked: string[] }> {
  const marked: string[] = [];
  for (const batch of seenBatches(sessionIds)) {
    const done = await act(() => call('/api/seen', { method: 'POST', body: JSON.stringify(seen ? { sessionIds: batch } : { sessionIds: batch, unread: true }) }));
    if (!done) return { done, marked };
    marked.push(...batch);
  }
  return { done: true, marked };
}

export const actions = {
  async resumePRWorkflow(sessionId: string, index: number, number?: number, workflowId?: string): Promise<void> {
    await act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/pr-workflow`, {
      method: 'POST', body: JSON.stringify({ action: 'resume', index, number, workflowId }),
    }));
  },
  /** The user's one-time choice on a workflow's card: this commit may pass the check that refused it. */
  async skipPRCheck(sessionId: string, workflowId: string, check: string, commit: string): Promise<void> {
    await act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/pr-workflow`, {
      method: 'POST', body: JSON.stringify({ action: 'skipCheck', workflowId, check, commit }),
    }));
  },
  setSessionComplete: async (id: string, complete: boolean, only?: string[]): Promise<void> => {
    const body = JSON.stringify({ complete, only, requestId: crypto.randomUUID() });
    const send = () => call<{ changed: string[]; unpinned?: string[] }>(`/api/sessions/${encodeURIComponent(id)}/completion`, { method: 'POST', body });
    const result = await act(() => send().catch(error => {
      if (error instanceof TypeError) return send();
      throw error;
    }));
    if (only || !complete || !result?.changed.length) return;
    reportCompletion(id, result);
  },
  clearError: () => set({ error: null }),
  /** Say why something the user asked for could not happen, where other failures are said. */
  showError: (message: string) => set({ error: message }),

  /**
   * Fetch a session's detail unless a current copy is cached or already on its way. `again` fetches
   * even over a cached copy, for a change the session row does not show (one of two cards answered, or a
   * remote conversation whose copy was behind).
   */
  loadDetail(id: string, again = false, tryAgain = false): void {
    readingAhead.delete(id);
    opened.add(id);
    if (inFlight.has(id)) {
      if (tryAgain) askAfreshNext(id);
      if (thenAfresh.has(id) || inFlight.get(id) !== heldRow(current(), id)) readAgain.add(id);
      return;
    }
    if (detailIsCurrent(current(), id) && !again) return;
    readDetail(id, tryAgain);
  },

  /** Read a session's detail before it is opened (the pointer rests on its row), so opening it has something to draw. */
  prefetchDetail(id: string): void {
    if (inFlight.has(id) || readingAhead.size >= READS_AHEAD || !current().sessionsById.has(id) || detailIsCurrent(current(), id)) return;
    readingAhead.add(id);
    readDetail(id);
  },

  /**
   * Read a session's detail for a preview of it, unless it is held or on its way. A failure is quiet: the preview does
   * without. `again` as for `loadDetail`, asking the computer that runs the session afresh.
   */
  readPreview(id: string, again = false): void {
    if (inFlight.has(id)) {
      if (again) askAfreshNext(id);
      return;
    }
    if (!current().sessionsById.has(id) || (detailIsCurrent(current(), id) && !again)) return;
    readingAhead.add(id);
    readDetail(id, again);
  },

  /** Start receiving a session's streaming output; the server answers with a snapshot. */
  watch(id: string): () => void {
    const count = watched.get(id) ?? 0;
    watched.set(id, count + 1);
    if (!count) sendWatch('watch', id);
    return () => {
      const remaining = (watched.get(id) ?? 1) - 1;
      if (remaining) { watched.set(id, remaining); return; }
      watched.delete(id);
      sendWatch('unwatch', id);
    };
  },

  /** The project at a path: the existing one if it is registered, a new one otherwise. */
  ensureProject: (path: string) => act(() => call<{ project: Project; created: boolean }>('/api/projects/ensure', { method: 'POST', body: JSON.stringify({ path }) })),
  registerProject: (path: string, name?: string) => act(() => call<Project>('/api/projects', { method: 'POST', body: JSON.stringify({ path, name }) })),
  /** Show the reply immediately until delivery, queueing, handoff or refusal. */
  reply: async (id: string, text: string, change: Partial<SessionSettings> & { agent?: Agent; confirmUsage?: boolean } = {}, files: AttachmentRefs | null = null): Promise<ReplyResult> => {
    // A claude.ai chat continues in a new session. Capture this before the
    // workspace can report the handoff, since the original chat never echoes it.
    const session = current().sessionsById.get(id);
    const handoff = session && isClaudeChat(session) && awaitsContinuing(session);
    const key = beginReply(id, text, files?.attachments.length ?? 0);
    const result = await act(() => call<{ outcome: 'sent' | 'delivered' | 'queued' }>(`/api/sessions/${encodeURIComponent(id)}/reply`, { method: 'POST', body: JSON.stringify({ text, ...change, ...files }) }));
    if (!result || handoff) {
      const pending = current().pendingReplies.get(id);
      if (pending) set(pendingFor(id, pending.filter(r => r.key !== key)));
    }
    if (!result) return false;
    return result.outcome === 'queued' ? 'queued' : true;
  },
  /** Send what is held now (after a stop, a failure or a restart). */
  sendQueued: (id: string) => act(() => call(`/api/sessions/${encodeURIComponent(id)}/queue/send`, { method: 'POST', body: '{}' })),
  /** Drop one held message. True when it was still held and is gone now. */
  removeQueued: async (id: string, messageId: string) => (await act(async () => (await call(`/api/sessions/${encodeURIComponent(id)}/queue/${encodeURIComponent(messageId)}`, { method: 'DELETE' }), true))) === true,
  /** True when it was closed; undefined when it was refused, with the reason in the error line. */
  cancelNextStep: (id: string, requestId: string) => act(() => submitCard(id, 'next', requestId, undefined,
    async () => (await call(`/api/sessions/${encodeURIComponent(id)}/answer`, { method: 'POST', body: JSON.stringify({ requestId, cancelled: true }) }), true as const))),
  /** Answer a card, reporting refusal in the conversation's error stack. */
  answer: (id: string, requestId: string, answer: CardAnswer) => act(() => answerCard(id, requestId, answer)),
  /** The same, for a caller that shows the refusal itself (a Needs you row). */
  answerHere: (id: string, requestId: string, answer: CardAnswer): Promise<string | null> =>
    answerCard(id, requestId, answer).then(() => null, messageFor),
  /** True when it was asked to stop; undefined when it was refused, with the reason in the error line. */
  stop: (id: string) => act(async () => (await call(`/api/sessions/${encodeURIComponent(id)}/stop`, { method: 'POST', body: '{}' }), true as const)),
  /** Compact the conversation (the context popup's button; a phone's `session.compact` calls the same). A refusal shows as any error. */
  compact: (id: string) => act(() => call(`/api/sessions/${encodeURIComponent(id)}/compact`, { method: 'POST', body: '{}' })),
  /** Stop one piece of background work; the row shows the refusal itself: the reason, or null when it was asked. */
  stopBackgroundTask: (id: string, taskId: string): Promise<string | null> =>
    call(`/api/sessions/${encodeURIComponent(id)}/background-tasks/${encodeURIComponent(taskId)}/stop`, { method: 'POST', body: '{}' }).then(
      () => null,
      (error: unknown) => messageFor(error),
    ),

  /** What one command printed (the Commands pane). */
  commandOutput: (id: string, commandId: string): Promise<CommandOutput> => call<CommandOutput>(`/api/sessions/${encodeURIComponent(id)}/commands/${encodeURIComponent(commandId)}/output`),
  /** "Retry command": the session's agent is told which command to run again; a refusal shows in the error line. */
  retryCommand: (id: string, commandId: string) => act(() => call<{ outcome: 'sent' | 'delivered' | 'queued' }>(`/api/sessions/${encodeURIComponent(id)}/commands/${encodeURIComponent(commandId)}/retry`, { method: 'POST', body: '{}' })),
  /** Stop one command; the reason it was refused, or null when it was asked. */
  stopCommand: (id: string, commandId: string): Promise<string | null> =>
    call(`/api/sessions/${encodeURIComponent(id)}/commands/${encodeURIComponent(commandId)}/stop`, { method: 'POST', body: '{}' }).then(
      () => null,
      (error: unknown) => messageFor(error),
    ),

  /** Open the folder a pane shows (a session's worktree, a project's folder) in an app on this Mac; a refusal shows in the error line. */
  /**
   * Open a folder in an app of this computer. A session another computer runs has its folder on that computer's disk,
   * which no app here can open (Matt, 2026-12-20): its path is copied, and a toast says why, as Show in Finder does.
   */
  openFolder: async (scope: string, app: string): Promise<unknown> => {
    const away = current().sessionsById.get(scope);
    if (away?.runsOn && away.worktreePath) return copiedFromElsewhere(away.worktreePath, away.runsOn, 'opened in an app');
    return act(() => call('/api/open-folder', { method: 'POST', body: JSON.stringify({ scope, app }) }));
  },
  /** "Stop command" from a command's menu: a refusal shows in the error line. */
  stopCommandFromMenu: (id: string, commandId: string) => act(() => call(`/api/sessions/${encodeURIComponent(id)}/commands/${encodeURIComponent(commandId)}/stop`, { method: 'POST', body: '{}' })),

  /** Move a session into a group, or out of one. */
  moveSession: (id: string, groupId: string | null): Promise<unknown> => act(() => call(`/api/sessions/${encodeURIComponent(id)}/move`, { method: 'POST', body: JSON.stringify({ groupId }) })),
  createGroup: (name: string, projectId?: string) => act(() => call<{ id: string }>('/api/groups', { method: 'POST', body: JSON.stringify({ name, ...(projectId ? { projectId } : {}) }) })),
  /** A Sessions-list group, with its sessions, into a project; refused with the reason when something in it belongs elsewhere. */
  moveGroupToProject: async (groupId: string, projectId: string): Promise<boolean> => (await act(() => call(`/api/groups/${encodeURIComponent(groupId)}/project`, { method: 'POST', body: JSON.stringify({ projectId }) }).then(() => true))) ?? false,
  renameGroup: (id: string, name: string): Promise<unknown> => act(() => call(`/api/groups/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) })),
  deleteGroup: (id: string, unpinSessions = false) => act(() => call(`/api/groups/${encodeURIComponent(id)}${unpinSessions ? '?unpinSessions=1' : ''}`, { method: 'DELETE' })),
  createSession: (input: { projectAgent?: string | null; projectRole?: string; prompt: string; agent: Agent; projectId: string | null; groupId: string | null; folderId?: string | null; model?: string; effort?: string; fast?: boolean; modelChosen?: boolean; permission?: PermissionLevel; startBranch?: string; base?: BaseChoice; rememberBase?: boolean; purpose?: 'setup'; teaches?: string; machine?: string | null; startId?: string } & Partial<AttachmentRefs>, onError?: (reason: string) => void, askLocalWork?: AskLocalWork) => act(() => submitStart(input, askLocalWork), onError),
  /** A start on another computer: its reason comes back to be shown on the page that waited for it, not in the error line. */
  startThere: async (input: { machine: string; prompt: string; agent: Agent; projectId: string | null; model?: string; permission: PermissionLevel; startId: string; folderId?: string; presetId?: string; startBranch?: string; groupId?: string } & Partial<AttachmentRefs>, ask: AskLocalWork): Promise<{ id: string } | { error: string } | undefined> => {
    try {
      const body = { groupId: null, ...input };
      return await submitStart(body, ask);
    } catch (error) {
      return { error: messageFor(error) };
    }
  },
  stopFolder: (id: string) => act(() => call<{ stopped: number }>(`/api/groups/${encodeURIComponent(id)}/stop`, { method: 'POST', body: '{}' })),
  /** Ask the agent for the summary of a manual move; null when it cannot be asked. */
  draftSummary(sessionId: string, projectId: string): Promise<string | null> {
    // One ask at a time per move: a re-render (or React's dev double-mount) must not ask the agent twice.
    const key = `${sessionId}:${projectId}`;
    let ask = drafting.get(key);
    if (!ask) {
      ask = act(() => call<{ summary: string | null }>(`/api/sessions/${encodeURIComponent(sessionId)}/draft-summary`, { method: 'POST', body: JSON.stringify({ projectId }) }))
        .then((r) => r?.summary ?? null)
        .finally(() => drafting.delete(key));
      drafting.set(key, ask);
    }
    return ask;
  },
  /** Fork a session: a new one carrying on from a copy of its conversation (server/src/fork.ts). The new session, or undefined with the reason shown. */
  /** `turn`: the message that started the turn to fork from; absent, the end of the conversation. */
  forkSession: (sessionId: string, turn?: string) => act(() => call<{ id: string }>(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, { method: 'POST', body: JSON.stringify(turn ? { turn } : {}) })),
  moveToProject: (sessionId: string, projectId: string, summary: string, groupId?: string) => act(() => call<{ id: string }>(`/api/sessions/${encodeURIComponent(sessionId)}/move-to-project`, { method: 'POST', body: JSON.stringify({ projectId, summary, ...(groupId ? { groupId } : {}) }) })),
  removeProject: (id: string) => act(() => call(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' })),
  startRename: (id: string | null) => set({ renaming: id }),
  /** One more page of completed workstreams in WORKSTREAMS, or (`false`) back to the first. */
  showMoreCompleted: (more: boolean) => set({ completedPages: more ? current().completedPages + 1 : 1 }),
  /** A session row was used to open its session: remember whether it was a reference row (under a workstream or tag). */
  openedFrom: (sessionId: string, reference: boolean) => set({ openedFromReference: reference ? sessionId : null }),
  /** Pin to, or unpin from, the top of the sidebar. */
  /** The CODE REVIEWS rows in a new order (request keys). Shown at once; the server's push confirms it. */
  orderReviews: (order: string[]) => {
    const held = current().reviewRequests;
    set({ reviewRequests: { ...held, order } });
    return act(() => call('/api/review-requests/order', { method: 'PUT', body: JSON.stringify({ order }) }));
  },
  /** Dismiss requests the user was asked to review, or restore dismissed ones. The server's push moves them between the lists. */
  /** `announce`: say so in a toast with Undo (not when it is itself an undo). */
  dismissReviews: async (keys: string[], dismissed: boolean, announce = true) => {
    const done = await act(() => call('/api/review-requests/dismissed', { method: 'PUT', body: JSON.stringify({ keys, dismissed }) }));
    if (done && announce && keys.length > 0) toasts.show(`${dismissed ? 'Dismissed' : 'Restored'} ${counted(keys.length, 'review request')}`, () => actions.dismissReviews(keys, !dismissed, false));
    return done;
  },
  /**
   * Mark sessions read, or unread again, in the one seen record. `announce`: marking several at once says so in a
   * toast whose Undo marks exactly those unread again (a session row's Mark as read, which takes along what is under it).
   */
  markSessionsSeen: async (sessionIds: readonly string[], seen: boolean, announce = false) => {
    const { done, marked } = await markSeen(sessionIds, seen);
    // The toast and its Undo are for those that were marked.
    if (announce && marked.length > 1) toasts.show(`Marked ${counted(marked.length, 'session')} as ${seen ? 'read' : 'unread'}`, () => actions.markSessionsSeen(marked, !seen));
    return done;
  },
  /** Mark review requests read, or unread again. The server's push says which are new. */
  /** `announce`: say so in a toast with Undo, for a deliberate marking of several at once (not one, and not for opening a request, which reads it). */
  markReviewsSeen: async (keys: string[], seen: boolean, announce = false) => {
    const done = await act(() => call('/api/review-requests/seen', { method: 'PUT', body: JSON.stringify({ keys, seen }) }));
    if (done && announce && keys.length > 1) toasts.show(`Marked ${counted(keys.length, 'review request')} as ${seen ? 'read' : 'unread'}`, () => actions.markReviewsSeen(keys, !seen));
    return done;
  },
  /** Dismiss tickets, or restore dismissed ones; says so with Undo unless it is itself an undo. Posts nothing to the tracker. */
  dismissTickets: async (keys: string[], dismissed: boolean, announce = true) => {
    const done = await act(() => call('/api/tickets/dismissed', { method: 'PUT', body: JSON.stringify({ keys, dismissed }) }));
    if (done && announce && keys.length > 0) toasts.show(`${dismissed ? 'Dismissed' : 'Restored'} ${counted(keys.length, 'ticket')}`, () => actions.dismissTickets(keys, !dismissed, false));
    return done;
  },
  /** Mark tickets read, or unread again; `announce` for a deliberate marking of several at once. */
  markTicketsSeen: async (keys: string[], seen: boolean, announce = false) => {
    const done = await act(() => call('/api/tickets/seen', { method: 'PUT', body: JSON.stringify({ keys, seen }) }));
    if (done && announce && keys.length > 1) toasts.show(`Marked ${counted(keys.length, 'ticket')} as ${seen ? 'read' : 'unread'}`, () => actions.markTicketsSeen(keys, !seen));
    return done;
  },
  /** Ask the ticket's tracker for its description and comments; the answer arrives in the push. */
  readTicket: (key: string) => act(() => call('/api/tickets/read', { method: 'POST', body: JSON.stringify({ key }) })),
  /** Ask every tracker again now. */
  /**
   * Move a ticket to another status in its tracker (server tickets/move.ts, the one function every move
   * goes through). A toast says what was done; Undo moves it back the same way, and is not announced.
   * A refusal carries the tracker's own reason.
   */
  moveTicket: async (key: string, to: string, quiet = false): Promise<boolean> => {
    const moved = await act(() => call<{ key: string; ref: string; from: { name: string }; to: { name: string } }>('/api/tickets/move', { method: 'POST', body: JSON.stringify({ key, to }) }));
    if (moved && !quiet) toasts.show(`Moved ${moved.ref} to ${moved.to.name}`, () => void actions.moveTicket(key, moved.from.name, true));
    return Boolean(moved);
  },
  /** Add a comment to a ticket in its tracker, as the user (server tickets/comment.ts). True when it was posted; a refusal carries the tracker's own reason. */
  commentOnTicket: async (key: string, body: string): Promise<boolean> => {
    const posted = await act(() => call<{ ref: string }>('/api/tickets/comment', { method: 'POST', body: JSON.stringify({ key, body }) }));
    if (posted) toasts.show(`Commented on ${posted.ref}`);
    return Boolean(posted);
  },
  /** Settings → Tickets: on or off, or the sources switched off. Saved as it is changed; the server pushes the view back. */
  setTicketSettings: (change: { on?: boolean; off?: string[]; show?: string; matches?: Record<string, string[]> }) => act(() => call('/api/tickets/settings', { method: 'PUT', body: JSON.stringify(change) })),
  refreshTickets: () => act(() => call('/api/tickets/refresh', { method: 'POST', body: '{}' })),
  /** Work this ticket: its lead session, started now or already at work (server tickets/work.ts). `projectId` null starts it with no project; absent, in the matched one. */
  workTicket: (input: { key: string; agent: Agent; model?: string; effort?: string; fast?: boolean; permission?: PermissionLevel; projectId?: string | null }) => act(() => call<{ id: string }>('/api/tickets/work', { method: 'POST', body: JSON.stringify(input) })),
  /** Pin to, or unpin from, the top of the sidebar. */
  setPinned: (kind: PinKind, id: string, pinned: boolean): Promise<unknown> => act(() => call('/api/pins', { method: 'POST', body: JSON.stringify({ kind, id, pinned }) })),
  /**
   * A row dropped on the PINNED section, beside `target` (or at the end). One already pinned moves;
   * one that is not is pinned there. Shown at once; the server's next state confirms or puts it back.
   */
  placePin: async (moving: PinRef, target: PinRef | null, after: boolean) => {
    const ws = current().workspace;
    if (!ws) return;
    const existing = ws.pins.find((p) => pinKey(p) === pinKey(moving));
    const next = placePin(ws.pins, existing ?? { kind: moving.kind, id: moving.id, pinnedAt: Date.now() }, target, after);
    set({ workspace: { ...ws, pins: next } });
    const saved = await act(async () => {
      await call('/api/pins/place', { method: 'POST', body: JSON.stringify({ kind: moving.kind, id: moving.id, target, after }) });
      return true;
    });
    // Refused: no new state will arrive to put the order back, so put it back here.
    if (!saved && current().workspace?.pins === next) set({ workspace: { ...current().workspace!, pins: ws.pins } });
  },
  /** Open (or, with null, close) the tag box in a session's top line. */
  startTagging: (id: string | null) => set({ tagging: id }),
  /** Adding a tag or taking one off shows on the session and needs no toast. */
  addTag: (id: string, tag: string) => act(() => call(`/api/sessions/${encodeURIComponent(id)}/tags`, { method: 'POST', body: JSON.stringify({ tag }) })),
  removeTag: (id: string, tag: string) => act(() => call(`/api/sessions/${encodeURIComponent(id)}/tags/${encodeURIComponent(tag)}`, { method: 'DELETE' })),
  /**
   * Rename a tag on every session that has it, in one action (tag-actions.ts); onto another tag's name, the two merge.
   * A rename shows where it was done and gets no toast. True when it was done.
   */
  renameTagEverywhere: async (tag: string, name: string): Promise<boolean> => {
    if (name === tag) return false;
    return (await act(() => call(`/api/tags/${encodeURIComponent(tag)}`, { method: 'PATCH', body: JSON.stringify({ name }) }))) !== undefined;
  },
  /** Take a tag off every session that has it, with a toast whose Undo puts it back on exactly those (`putTagBack`). */
  removeTagEverywhere: async (tag: string) => {
    const removed = await act(() => call<TagRemoval>(`/api/tags/${encodeURIComponent(tag)}`, { method: 'DELETE' }));
    if (removed) toasts.show(`Removed the tag “${removed.tag}” from ${counted(removed.sessionIds.length, 'session')}`, () => actions.putTagBack(removed));
  },
  /** Undo of Remove tag: the same action the other way, on exactly the sessions it was taken from, with its colour and place. Not announced. */
  putTagBack: (removed: TagRemoval) => act(() => call(`/api/tags/${encodeURIComponent(removed.tag)}`, { method: 'POST', body: JSON.stringify({ sessionIds: removed.sessionIds, colour: removed.colour, place: removed.place }) })),
  /** Renaming is seen where it was typed and says nothing more (Matt, 2026-11-28). */
  renameSession: (id: string, title: string): Promise<unknown> => act(() => call(`/api/sessions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title }) })),
  renameProject: (id: string, name: string): Promise<unknown> => act(() => call(`/api/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) })),
  /**
   * Archive or restore a session, a project or a group. Archiving says so in a toast with Undo, which restores it;
   * `announce: false` when it is itself an undo. A session and the sessions under it leave the sidebar at the click
   * and the toast shows at once (Matt, 2026-11-30); a refusal brings them back, takes the toast away and says why in
   * the same stack, where it stays until dismissed.
   */
  archive: async (kind: 'session' | 'project' | 'group', id: string, archived = true, announce = true) => {
    const ws = current().workspace;
    const name = kind === 'session' ? ws?.sessions.find((s) => s.id === id)?.title : (kind === 'project' ? ws?.projects : ws?.groups)?.find((x) => x.id === id)?.name;
    if (archived && !(await confirmArchiveOverRuns(kind === 'session' ? [id] : sessionsWithin(kind, id)))) return false;
    if (kind !== 'session') {
      const done = await actions.sendArchive(kind, id, archived);
      if (done && archived && announce) toasts.show(`Archived ${name ? `“${name}”` : `the ${kind}`}`, () => actions.archive(kind, id, false, false));
      return done;
    }
    // Undo or Restore: the rows are back at once, and the restore goes after this window's archive of it has gone.
    if (!archived) {
      setArchiving(subtreeIds(id, ws?.links ?? []), false);
      await archivesGoing.get(id);
      return actions.sendArchive(kind, id, false);
    }
    // A session takes the sessions under it along, and its toast says so; Undo brings them all back.
    const going = actions.sendArchive(kind, id, true);
    const under = ws ? underCount(id, ws) : 0;
    const toast = announce ? toasts.show(`Archived ${name ? withUnder(name, under) : 'the session'}`, () => actions.archive(kind, id, false, false)) : null;
    if (toast !== null) archiveToasts.set(id, toast);
    archivesGoing.set(id, going.then(() => undefined));
    const done = await going.finally(() => archivesGoing.delete(id));
    if (!done && toast !== null) toasts.dismiss(toast);
    return done;
  },
  /**
   * The archive request itself: true when it was stored. A session's archive takes it and the sessions under it out of
   * the sidebar before it is sent (`archiving`), and brings them back when it is refused.
   */
  sendArchive: (kind: 'session' | 'project' | 'group', id: string, archived: boolean, receipt?: (result: { changed: string[]; accountRoot?: string }) => void, exactRestore = false, agreed?: readonly string[]): Promise<boolean> => {
    const ws = current().workspace;
    const mine = kind === 'session' && archived ? (agreed ?? subtreeIds(id, ws?.links ?? [])).filter((each) => each === id || !ws || ws.sessions.some((s) => s.id === each)) : [];
    const told = agreed && archived ? { agreed } : {};
    setArchiving(mine, true);
    return act(async () => {
      const send = async (skipScript: boolean) => {
        const result = await call<{ changed: string[]; accountRoot?: string }>('/api/archive', { method: 'POST', body: JSON.stringify({ kind, id, archived, ...(receipt ? { receipt: true } : {}), ...(exactRestore ? { exactRestore } : {}), ...told, ...(skipScript ? { skipScript } : {}) }) });
        if (receipt && result) {
          receipt(result);
          setArchiving(mine.filter(sid => !result.changed.includes(sid)), false);
        }
      };
      try {
        await send(false);
      } catch (error) {
        // The project's archive script failed (shared/project-scripts.ts): show why, and offer to archive without it.
        const failed = (error as { archiveScript?: { output: string } }).archiveScript;
        if (!failed) throw error;
        const output = failed.output ? `\n\nIts output ended:\n${failed.output}` : '';
        if (!(await askDialog(`${messageFor(error)}${output}\n\nArchive the session anyway, without running the script?`, 'Archive anyway'))) return false;
        await send(true);
      }
      return true;
    }).then((done) => {
      if (done !== true) setArchiving(mine, false);
      return done === true;
    });
  },
  /** Delete a session for good, after asking. Its worktree folder goes too, and its branch when nothing is lost with it. */
  async deleteSession(session: { id: string; title: string; worktreePath: string | null }): Promise<void> {
    const worktree = session.worktreePath ? `\n\nIts worktree folder is removed too, with anything in it that was never committed. Its branch is deleted only if its commits are already in the main checkout's branch; otherwise it stays in the repository.` : '';
    if (await askDialog(`Delete “${session.title}” for good? Its conversation cannot be brought back.${worktree}`, 'Delete session')) void act(() => call(`/api/sessions/${encodeURIComponent(session.id)}`, { method: 'DELETE' }));
  },
  /**
   * Show a folder in Finder; in a browser, where there is none, copy its path. A path of a session another computer runs
   * (`sessionId`) is on that computer, and this computer's Finder cannot show it (Matt, 2026-12-20): its path is copied,
   * and a toast says why, rather than revealing whatever this computer has at that path.
   */
  async reveal(path: string, sessionId?: string): Promise<void> {
    const runsOn = sessionId ? runsElsewhere(sessionId) : undefined;
    if (runsOn) return copiedFromElsewhere(path, runsOn, 'shown in a folder');
    if (window.kestrelShell) await window.kestrelShell.reveal(path);
    else await navigator.clipboard.writeText(path).catch(() => undefined);
  },
  /** Show one file of a session in the file manager: a read-only copy, brought here, when another computer runs the session. */
  async revealFile(path: string, sessionId: string): Promise<void> {
    if (runsElsewhere(sessionId)) await actions.openInApp(sessionId, 'reveal-file', { path });
    else await actions.reveal(path, sessionId);
  },
  /**
   * "Open in <editor>" or "Show in Finder" for a file of a session. When another computer runs the session, the server
   * brings a read-only copy here and opens or shows that (sessions/open-elsewhere.ts), and a toast says it is a copy.
   */
  async openInApp(sessionId: string, action: 'open-file' | 'reveal-file', body: { path: string; editor?: string }): Promise<void> {
    const runsOn = runsElsewhere(sessionId);
    const done = await act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/${action}`, { method: 'POST', body: JSON.stringify(body) }).then(() => true));
    if (done && runsOn) toasts.show(`This is a read-only copy. The file itself is on ${whereIsMachine(runsOn, current().workspace?.machines ?? []).name}.`);
  },
  renameWorkstream: (id: string, name: string): Promise<unknown> => act(() => call(`/api/workstreams/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) })),
  /** Say what a workstream is for; an empty objective clears it. */
  setWorkstreamObjective: (id: string, objective: string) => act(() => call(`/api/workstreams/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ objective }) })),
  detachFold: (sessionId: string, linkId: string) => act(async () => {
    const ws = current().workspace;
    const link = ws?.links.find((l) => l.id === linkId && l.childId === sessionId);
    if (!ws || !link) return;
    const path = `/api/folds/${encodeURIComponent(sessionId)}`;
    const detached = call<{ parentId: string; parentMachine?: string }>(`${path}/${encodeURIComponent(linkId)}`, { method: 'DELETE' });
    const child = current().sessionsById.get(sessionId);
    const parent = current().sessionsById.get(link.parentId);
    const toast = toasts.show(`Detached ${quoted(child?.title, 'the session')} from ${quoted(parent?.title, 'its parent')}`, () => act(async () => {
      const receipt = await detached;
      await call(path, { method: 'POST', body: JSON.stringify({ ...receipt, foldId: foldIdOf(link) }) });
    }));
    const links = ws.links.filter((l) => l !== link);
    const group = child?.groupId ?? null;
    const trees = { ...ws.trees, [group ?? 'ungrouped']: buildTree(ws.sessions.filter((s) => !s.aside && s.groupId === group).map((s) => s.id), links) };
    set({ workspace: { ...ws, links, trees } });
    try {
      await detached;
    } catch (error) {
      toasts.dismiss(toast);
      if (current().workspace?.links === links) set({ workspace: { ...current().workspace!, links: ws.links, trees: ws.trees } });
      throw error;
    }
  }),
  /** Take a session out of a workstream, with Undo in the toast. */
  removeFromWorkstream: (id: string, sessionId: string): Promise<unknown> => {
    const title = current().sessionsById.get(sessionId)?.title;
    const name = current().workspace?.workstreams.find((w) => w.id === id)?.name;
    let index = 1;
    return announced(
      async () => {
        const removed = await call<{ index: number }>(`/api/workstreams/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
        index = removed?.index ?? index;
        return removed;
      },
      false,
      () => `Removed ${quoted(title, 'the session')} from ${quoted(name, 'the workstream')}`,
      () => actions.addBackToWorkstream(id, sessionId, index),
    );
  },
  /** Undo of `removeFromWorkstream`; itself not announced. */
  addBackToWorkstream: (id: string, sessionId: string, index: number) => act(() => call(`/api/workstreams/${encodeURIComponent(id)}/sessions`, { method: 'POST', body: JSON.stringify({ sessionId, index }) })),
  setWorkstreamStatus: (id: string, status: 'active' | 'complete', quiet = false): Promise<unknown> => {
    const workspace = current().workspace;
    const workstream = workspace?.workstreams.find(w => w.id === id);
    return act(async () => {
      const result = await call<{ changed?: boolean; unpinned?: boolean }>(`/api/workstreams/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status, receipt: true }) });
      if (quiet || status !== 'complete' || result?.changed === false || !workstream || (!result?.unpinned && current().tabs.sidebar.showCompleted)) return;
      const name = quoted(workstream.name, 'The workstream');
      toasts.show(`Marked ${name} complete${result?.unpinned ? ' and removed it from Pinned' : ''}`, () => actions.setWorkstreamStatus(id, 'active', true));
    });
  },
  /** Archive a workstream (out of the sidebar, still searchable) or restore it. Its sessions are not touched. */
  /** `withSessions`: a restore that also brings back the sessions archived with it. */
  /** Archiving says so in a toast with Undo, which restores it; `announce: false` when it is itself an undo. */
  archiveWorkstream: async (id: string, archived: boolean, withSessions = false, announce = true) => {
    const name = current().workspace?.workstreams.find((w) => w.id === id)?.name;
    // Repeating an archive after another window completed it creates no Undo.
    const done = await act(() => call<{ changed?: boolean }>(`/api/workstreams/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(archived ? { archived, receipt: true } : { archived, ...(withSessions ? { sessions: true } : {}) }) }).then(result => result?.changed !== false));
    if (done && archived && announce) toasts.show(`Archived the workstream ${name ? `“${name}”` : ''}`.trim(), () => actions.archiveWorkstream(id, false, false, false));
    return done;
  },
  stopWorkstream: (id: string) => act(() => call<{ stopped: number }>(`/api/workstreams/${encodeURIComponent(id)}/stop`, { method: 'POST', body: '{}' })),
  /**
   * The full clean-up when the work is done (Matt, 2026-11-22): the workstream and every session in
   * it archived, each through the same archive as alone (its project's archive script included). One
   * toast; its Undo restores the workstream with the sessions archived with it.
   */
  archiveWorkstreamAndSessions: async (id: string) => {
    const workstream = current().workspace?.workstreams.find((w) => w.id === id);
    if (!workstream) return;
    if (!(await confirmArchiveOverRuns(workstream.sessionIds))) return;
    const archived = await actions.archiveWorkstream(id, true, false, false);
    if (!archived) return;
    const batch = await actions.archiveSessionBatch(workstream.sessionIds);
    toasts.show(`Archived the workstream “${workstream.name}” and ${counted(batch.count, 'session')}`, async () => {
      await actions.archiveWorkstream(id, false, false, false);
      await batch.undo();
    });
  },
  /** `agreed`: what each archive takes, as the person was told; the server refuses one that would take another. */
  archiveSessionBatch: async (ids: readonly string[], agreed?: Readonly<Record<string, string[]>>) => {
    const changed = new Set<string>();
    const restores = new Map<string, boolean>();
    for (const id of ids) {
      if (changed.has(id) || !current().workspace?.sessions.some(s => s.id === id)) continue;
      await actions.sendArchive('session', id, true, receipt => {
        for (const sid of receipt.changed) changed.add(sid);
        if (receipt.accountRoot) restores.set(receipt.accountRoot, false);
        else for (const sid of receipt.changed) restores.set(sid, true);
      }, false, agreed?.[id]);
    }
    return { count: changed.size, undo: async () => {
      for (const [sid, exact] of restores) await actions.sendArchive('session', sid, false, undefined, exact);
    } };
  },
  /**
   * Archive the picked sessions of a list. A session takes the ones under it along, so any of those not picked (behind
   * a Show more, or filtered out) are said and asked about first: what is archived is never more than what was agreed to.
   */
  archiveSelectedSessions: async (picked: readonly string[]) => {
    // The server says what each archive takes: the window is not sent the links that touch a session out of sight.
    const read = () => act(async () => (await call<{ plans: Record<string, string[]> }>('/api/archive/plan', { method: 'POST', body: JSON.stringify({ ids: picked }) })).plans);
    const agreed = new Set(picked);
    const extraIn = (plans: Record<string, string[]>) => [...new Set(Object.values(plans).flat())].filter((id) => !picked.includes(id));
    const unsaid = (plans: Record<string, string[]>) => extraIn(plans).some((id) => !agreed.has(id));
    let plans = await read();
    if (!plans) return;
    // Each question is about the sessions there when it was asked, so either one is asked again when more joined meanwhile.
    do {
      while (unsaid(plans)) {
        const extra = extraIn(plans);
        const one = picked.length === 1;
        if (!(await askDialog(`Archiving ${one ? 'this session' : 'these sessions'} also archives ${counted(extra.length, 'session')} under ${one ? 'it' : 'them'} that you did not select.`, `Archive all ${picked.length + extra.length}`))) return;
        for (const id of extra) agreed.add(id);
        plans = await read();
        if (!plans) return;
      }
      if (!(await confirmArchiveOverRuns(Object.values(plans).flat()))) return;
      plans = await read();
      if (!plans) return;
    } while (unsaid(plans));
    const taken = plans;
    const roots = picked.filter((id) => !picked.some((other) => other !== id && taken[other]?.includes(id)));
    const batch = await actions.archiveSessionBatch(roots, taken);
    if (batch.count) toasts.show(`Archived ${counted(batch.count, 'session')}`, batch.undo);
  },
  /** Delete a workstream and its sessions for good, after asking: nothing of it can be brought back. */
  async deleteWorkstreamAndSessions(workstream: { id: string; name: string; sessionIds: readonly string[] }): Promise<void> {
    const n = workstream.sessionIds.length;
    if (!(await askDialog(`Delete the workstream “${workstream.name}” and its ${counted(n, 'session')} for good? Their conversations cannot be brought back. Each session's worktree folder is removed too, with anything in it that was never committed; a branch is deleted only if its commits are already in the main checkout's branch.`, 'Delete workstream and sessions'))) return;
    // The grouping first, so it is not left half-emptied when a session cannot be deleted.
    if (!(await act(() => call(`/api/workstreams/${encodeURIComponent(workstream.id)}`, { method: 'DELETE' }).then(() => true)))) return;
    for (const sessionId of workstream.sessionIds) await act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }));
  },
  /** Delete a workstream, after asking. Its sessions stay where they are: only the grouping goes. */
  async deleteWorkstream(workstream: { id: string; name: string; sessionIds: readonly string[] }): Promise<void> {
    const n = workstream.sessionIds.length;
    if (await askDialog(`Delete the workstream “${workstream.name}”? Its ${n} session${n === 1 ? '' : 's'} stay where they are; only the grouping goes.`, 'Delete workstream')) void act(() => call(`/api/workstreams/${encodeURIComponent(workstream.id)}`, { method: 'DELETE' }));
  },
  /** Delete a folder; its sessions stay, ungrouped. Asks first when it holds sessions. */
  async deleteFolder(group: Group, sessionCount: number, unpinSessions = false): Promise<void> {
    if (unpinSessions) {
      if (await askDialog(`Remove “${group.name}” and unpin its sessions? All conversations stay available.`, 'Remove group and unpin sessions')) await actions.deleteGroup(group.id, true);
      return;
    }
    if (await askDialog(sessionCount === 0 ? `Delete the group “${group.name}”?` : `Delete the group “${group.name}”? Its ${sessionCount} session${sessionCount === 1 ? '' : 's'} stay in the list, ungrouped.`, 'Delete group')) void actions.deleteGroup(group.id);
  },
};

// ---- drafts: kept per session, on this machine ------------------------------------

const DRAFT_PREFIX = accountStorageKey('kestrel.draft.');
const draftListeners = new Map<string, Set<(text: string) => void>>();
export const drafts = {
  subscribe(id: string, listener: (text: string) => void): () => void {
    const listeners = draftListeners.get(id) ?? new Set();
    listeners.add(listener);
    draftListeners.set(id, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) draftListeners.delete(id);
    };
  },
  get(id: string): string {
    try {
      return localStorage.getItem(DRAFT_PREFIX + id) ?? '';
    } catch {
      return '';
    }
  },
  /** The ids of the drafts kept on this machine whose id starts with `prefix`. */
  ids(prefix: string): string[] {
    try {
      const out: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(DRAFT_PREFIX + prefix)) out.push(key.slice(DRAFT_PREFIX.length));
      }
      return out;
    } catch {
      return [];
    }
  },
  set(id: string, text: string): void {
    try {
      if (text) localStorage.setItem(DRAFT_PREFIX + id, text);
      else localStorage.removeItem(DRAFT_PREFIX + id);
    } catch {
      // Storage unavailable: the draft lives only in the mounted composers.
    }
    draftListeners.get(id)?.forEach(listener => listener(text));
  },
};
