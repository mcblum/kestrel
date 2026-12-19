// Tells the user when a session finishes, fails or needs an answer (server:
// shared/notifications.ts, which decides what and in what words): a desktop banner and a sound.
// In the desktop app the banner is shown by the shell (app/main.mjs), which says when the system
// refused it: macOS shows notifications only from a signed app the user has allowed, and the
// page's own Notification fails there without a word. In a browser it is the browser's own.
// It watches the one copy of the workspace in the app store and holds nothing of its own but the
// previous list to compare with. A click on a banner brings the window forward and opens the session.
import { scopeProblemNotices } from '@kestrel/agent-contract/shared/scope-of-work';
import { platform } from './platform.ts';
import { useSyncExternalStore } from 'react';
import { bannerProblem, DEFAULT_NOTIFY, deskOnlyEvent, NOTHING_SEEN, sanitizeNotify, notifies, notificationsOf, parseTarget, targetOf, type NotifyEvent, type NotifyPrefs, type NotifySeen } from '@kestrel/server/notifications';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { openSession, openView } from './route.ts';
import { playSound } from './sounds.ts';
import { heldAttentionPrefs } from './attentionPrefs.ts';
import { appStore, call, putResource, setApp } from './store.ts';
import { withScopeColumnOpen } from './scope/column.ts';
import { activeTab, tabsView } from './tabsStore.ts';
import { foremanNotices } from '@kestrel/server/foreman';
import type { ChannelsView } from '@kestrel/agent-contract/shared/notify-channels';
import type { FactoriesView } from '@kestrel/server/factories';
import { isBuiltInWorkflow } from '@kestrel/agent-contract/shared/pr-workflow-definition';
import { joinOverlay } from './joinOverlay.ts';
// Registers the `setup-` socket handler, which fills the set-up value requests this watches, from the start.
import './setupSteps.ts';

export const NOTIFICATIONS_PATH = '/api/notifications';
export type NotifyAnswer = { prefs: NotifyPrefs };
/** Read through `sanitizeNotify`, so a part an older server does not send yet is its default (a missing `enabled` is on), never "off". */
export const asNotifyPrefs = (raw: unknown): Sourced<NotifyPrefs> => ready(sanitizeNotify((raw as NotifyAnswer | null)?.prefs ?? DEFAULT_NOTIFY));

/** Whether this window may show banners: 'unsupported' where the browser has no notifications at all. */
export type BannerPermission = NotificationPermission | 'unsupported';
export const bannerPermission = (): BannerPermission => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);

/** Ask the browser to allow banners (the desktop app never needs to). Must follow a click. */
export const askForBanners = async (): Promise<BannerPermission> => (typeof Notification === 'undefined' ? 'unsupported' : Notification.requestPermission());

/** The settings as held in the store; the defaults until the server's have arrived. */
function heldPrefs(): NotifyPrefs {
  const held = appStore.get().resources.get(NOTIFICATIONS_PATH) as Sourced<NotifyPrefs> | undefined;
  return held?.state === 'ready' ? held.value : DEFAULT_NOTIFY;
}

// ---- whether the last banner was shown -------------------------------------------------------
// Why the system refused the last banner the desktop app tried to show, in words; null when it
// showed (or none was tried). What Settings → Notifications says under the banner switch.
let problem: string | null = null;
const problemListeners = new Set<() => void>();
function setProblem(next: string | null): void {
  if (next === problem) return;
  problem = next;
  for (const listener of problemListeners) listener();
}
export const useBannerProblem = (): string | null => useSyncExternalStore((listener) => (problemListeners.add(listener), () => void problemListeners.delete(listener)), () => problem);

/** The desktop app shows banners itself; a browser needs the page's own Notification and its permission. */
export const shellShowsBanners = (): boolean => typeof window.kestrelShell?.notify === 'function';

/** Show one banner through the desktop app. True when the system showed it; a refusal is kept as the problem to say. */
async function shellBanner(notification: { title: string; body: string; sessionId: string }): Promise<boolean> {
  const answer = await window.kestrelShell!.notify!(notification).catch((error: unknown) => ({ ok: false, reason: String(error) }));
  setProblem(answer.ok ? null : bannerProblem(answer.reason ?? '', window.kestrelShell?.app?.packaged === true, platform()));
  return answer.ok;
}

/** Settings → Notifications → Send a test: a banner now, so the user sees it work, or reads why it does not. */
export async function sendTestBanner(): Promise<'shown' | 'refused' | 'blocked'> {
  const text = { title: 'Kestrel', body: 'This is what a notification from Kestrel looks like.', sessionId: '' };
  if (shellShowsBanners()) return (await shellBanner(text)) ? 'shown' : 'refused';
  if (bannerPermission() !== 'granted') return 'blocked';
  new Notification(text.title, { body: text.body, tag: 'kestrel-test', silent: true });
  return 'shown';
}

/** Open what a banner was about: the session, or the review request's page. */
function openTarget(target: string): void {
  const named = parseTarget(target);
  if (!named) return;
  // The window is in front now and the request's card is drawn over the page, even if it was put aside.
  if ('joinRequestId' in named) joinOverlay.bringBack(named.joinRequestId);
  else if ('setupRequestId' in named) openView({ kind: 'settings', section: 'connections/setup' });
  else if ('requestKey' in named) openView({ kind: 'review-request', id: named.requestKey });
  else if ('ticketKey' in named) openView({ kind: 'ticket', id: named.ticketKey });
  else if ('scopeOf' in named) {
    openSession(named.scopeOf);
    setApp({ scopeColumn: withScopeColumnOpen(appStore.get().scopeColumn, named.scopeOf, true) });
  } else if ('runId' in named) openView({ kind: 'factories', run: named.runId, ...(named.workflowId ? { workflow: named.workflowId } : {}) });
  else openSession(named.sessionId);
}

function show(event: NotifyEvent, prefs: NotifyPrefs): void {
  // A desk-only kind (another computer asking for set-up values, a device asking to join) shows whatever the settings say (onboarding.md 19.13; issue 72).
  if (!prefs.banner && !deskOnlyEvent(event)) return;
  // The shell hands back what it was given as `sessionId` when the banner is clicked: the target.
  if (shellShowsBanners()) return void shellBanner({ title: event.title, body: event.body, sessionId: targetOf(event) });
  if (bannerPermission() === 'granted') {
    // `tag`: a second window, or a second event for the session, replaces the banner instead of stacking. Silent: the sound is Kestrel's own.
    const banner = new Notification(event.title, { body: event.body, tag: `kestrel-${targetOf(event)}`, silent: true });
    banner.onclick = () => {
      window.focus();
      openTarget(targetOf(event));
      banner.close();
    };
  }
}

/** What the last look saw (shared/notifications.ts); nothing until the server's first push, so what was already there is never news. */
let seen: { rule: NotifySeen; workflows: unknown; factories: unknown; jobs: unknown; sessions: unknown; reviewRequests: unknown; tickets: unknown; pullRequests: unknown; setupRequests: unknown; joinRequests: unknown; disk: unknown; scopes: unknown; channels: unknown } = { rule: NOTHING_SEEN, workflows: null, factories: null, jobs: null, sessions: null, reviewRequests: null, tickets: null, pullRequests: null, setupRequests: null, joinRequests: null, disk: null, scopes: null, channels: null };
/** The account channels' route (components/AccountChannels.tsx), whose answer carries this computer's Kestrel test notices. */
const CHANNELS_ROUTE = '/api/notify-channels';
/** A Kestrel test older than this, held from before this window looked, is not told again. */
const CHANNEL_TEST_FRESH_MS = 60_000;
let asked = false;

/** The foremen's questions and declines in the factories' view, each with its factory's foreman session to open. */
function foremenOf(view: FactoriesView, sessions: readonly { id: string; purpose?: string; foremanOf?: string; createdAt: number }[]) {
  const foremen = new Map<string, string>();
  for (const s of [...sessions].sort((a, b) => a.createdAt - b.createdAt)) if (s.purpose === 'foreman' && s.foremanOf) foremen.set(s.foremanOf, s.id);
  const names = new Map(view.factories.map((f) => [f.id, f.name]));
  return foremanNotices(view.arrivals, (id) => names.get(id) ?? 'A factory', (f) => foremen.get(f) ?? null);
}

function check(): void {
  const state = appStore.get();
  const ws = state.workspace;
  if (!ws) return;
  // Devices asking to join, as Settings → Connections lists them (the `connect` slice the server pushes); a desktop only.
  const joinRequests = state.connect?.requests;
  // Send tests of Kestrel's own channel (Settings → Notifications), as the channels' route last answered.
  const channels = state.resources.get(CHANNELS_ROUTE) as Sourced<ChannelsView> | undefined;
  // The settings are asked for once, when the server is first there; the page that edits them writes the same entry.
  if (!asked) {
    asked = true;
    void call<NotifyAnswer>(NOTIFICATIONS_PATH).then((answer) => putResource(NOTIFICATIONS_PATH, asNotifyPrefs(answer)), () => void (asked = false));
  }
  if (seen.workflows === state.workflows && seen.factories === state.factories && seen.jobs === state.jobs && seen.sessions === ws.sessions && seen.reviewRequests === state.reviewRequests && seen.tickets === state.tickets && seen.pullRequests === state.pullRequests && seen.setupRequests === state.setupValueRequests && seen.joinRequests === joinRequests && seen.disk === ws.disk && seen.scopes === state.scopes && seen.channels === channels) return;
  const prefs = heldPrefs();
  // Nothing of Factories is news while it is switched off (shared/factories-switch.ts); the pull request workflow's runs still go in.
  const factoriesOn = state.agents?.factories ?? false;
  const tab = tabsView().loaded ? activeTab(tabsView()) : undefined;
  // The one rule, which the desk's push sender also runs (server/src/connect/link/push.ts).
  const next = notificationsOf(seen.rule, { jobs: state.jobs, sessions: ws.sessions, links: ws.links, pullRequests: state.pullRequests, attention: heldAttentionPrefs(), reviewRequests: state.reviewRequests, tickets: state.tickets, setupRequests: state.setupValueRequests, joinRequests: joinRequests ?? [], ...(ws.disk ? { disk: [ws.disk] } : {}), ...(state.workflows ? { runs: factoriesOn ? state.workflows.runs : state.workflows.runs.filter((r) => isBuiltInWorkflow(r.workflow.id)), ...(factoriesOn ? { missedArrivals: state.workflows.missed } : {}) } : {}), ...(state.factories && factoriesOn ? { foremen: foremenOf(state.factories, ws.sessions) } : {}), ...(state.scopes ? { scopeProblems: scopeProblemNotices(state.scopes, (id) => ws.sessions.find((s) => s.id === id)?.title ?? null) } : {}), ...(channels?.state === 'ready' ? { channelTests: channels.value.tests.filter((t) => t.at > Date.now() - CHANNEL_TEST_FRESH_MS) } : {}) }, prefs, { focused: document.hasFocus(), openSessionId: tab?.kind === 'session' ? tab.sessionId : null });
  seen = { rule: next.seen, workflows: state.workflows, factories: state.factories, jobs: state.jobs, sessions: ws.sessions, reviewRequests: state.reviewRequests, tickets: state.tickets, pullRequests: state.pullRequests, setupRequests: state.setupValueRequests, joinRequests, disk: ws.disk, scopes: state.scopes, channels };
  const told = notifies(prefs) ? next.events : next.events.filter(deskOnlyEvent);
  if (told.length === 0) return;
  told.forEach((event) => show(event, prefs));
  playSound(prefs.sound); // once, however many things changed in this push
}

/** Start watching. Called once, as the app starts. */
export function installNotifier(): void {
  // A click on a banner the desktop app showed: the shell has brought the window forward.
  window.kestrelShell?.onNotificationClick?.((target) => openTarget(target));
  appStore.subscribe(check);
  check();
}
