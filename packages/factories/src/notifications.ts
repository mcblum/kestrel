import type { ScopeProblemNotice } from '@kestrel/agent-contract/delegation';
import type { ForemanNotice } from './foreman.ts';
import type { JobsView } from './job-views.ts';
// Desktop notifications and sounds (0.0.20, matt/kestrel#17): when a session finishes, fails or
// needs an answer, (0.0.23) the user is asked to review a pull request, or (tickets) a ticket is
// newly assigned to them, or (2026-11-24) an idle session's pull request needs them
// (shared/request-attention.ts), they are told even
// with Kestrel in the background. Which of those, a
// banner or not, and which sound are settings. Pure and browser-safe: what to say and when, from
// two pushes of the workspace; showing the banner and playing the sound is the UI's
// (ui/src/notifier.ts). Status words come from shared/status.ts, as everywhere.
import type { Link, SessionView } from '@kestrel/agent-contract/core';
import type { PullRequestLookup } from '@kestrel/agent-contract/core';
import { attentionBySession, attentionLine, DEFAULT_ATTENTION_PREFS, occurrenceKey, type AttentionPrefs } from '@kestrel/agent-contract/sessions';
import type { Sourced } from '@kestrel/agent-contract/core';
import { UPDATED_REVIEW } from '@kestrel/agent-contract/reviews';
import { VERIFY_FAILED_NOTE } from '@kestrel/agent-contract/reviews';
import { isOn, sessionWorkflows } from '@kestrel/agent-contract/reviews';
import { PLATFORM_NAME, type Platform } from '@kestrel/agent-contract/core';
import type { ReviewRequestsView } from '@kestrel/agent-contract/reviews';
import { TIMEOUT_NOTE, statusOf, type StatusKey } from '@kestrel/agent-contract/core';
import { ticketsOn, type TicketsView } from '@kestrel/agent-contract/tickets';
import type { ValueRequestView } from '@kestrel/agent-contract/connect';
import { joinRequestTitle, type ConnectJoinRequest } from '@kestrel/agent-contract/connect';
import { runNotice, runTold, type RunNotice } from '@kestrel/agent-contract/workflows';
import type { MissedArrival } from './factory-computers.ts';
import { archiveRefusedBody, archiveRefusedTitle, refusalKey } from '@kestrel/agent-contract/sidebar';
import { diskNoticeLines, type DiskNotice } from '@kestrel/agent-contract/computers';
import type { ChannelTestNotice } from '@kestrel/agent-contract/factories';

export type NotifyKind = 'done' | 'failed' | 'needs-you' | 'review-request' | 'ticket' | 'pull-request' | 'job' | 'disk' | 'workflow';
export const NOTIFY_KINDS: readonly NotifyKind[] = ['needs-you', 'failed', 'done', 'pull-request', 'review-request', 'ticket', 'job', 'disk', 'workflow'];
/** Kinds added after the first release of the setting: a client that does not know one leaves it as it was (absent reads as on). */
const LATER_KINDS: readonly NotifyKind[] = ['ticket', 'pull-request', 'job', 'disk', 'workflow'];
/** Each reads on from the list's heading, "Tell me when", so they say "my", never "your" (Matt, 2026-11-21). */
export const NOTIFY_KIND_LABEL: Record<NotifyKind, string> = { 'needs-you': 'A session needs my input', failed: 'A session fails', done: 'A session finishes', 'pull-request': 'A session’s pull request needs me', 'review-request': 'I’m asked to review a pull request', ticket: 'A ticket is assigned to me', job: 'A scheduled job fails or is missed', disk: 'A computer is low on disk', workflow: 'A workflow’s notify stage tells me something' };

export const SOUNDS = ['none', 'chime', 'ping', 'pop'] as const;
export type SoundId = (typeof SOUNDS)[number];
export const SOUND_LABEL: Record<SoundId, string> = { none: 'No sound', chime: 'Chime', ping: 'Ping', pop: 'Pop' };

export interface NotifyPrefs {
  /** The top-level choice (0.0.23): false is "never tell me", whatever the rest says; the rest is kept for when it is turned back on. */
  enabled: boolean;
  /** Show a desktop banner. */
  banner: boolean;
  /** Played with each notification, banner or not. */
  sound: SoundId;
  /** Which events tell the user anything at all. */
  events: Record<NotifyKind, boolean>;
}

/** On for all of them, with no sound: silence is the least surprising default, a missed approval the most costly. */
export const DEFAULT_NOTIFY: NotifyPrefs = { enabled: true, banner: true, sound: 'none', events: { 'needs-you': true, failed: true, done: true, 'review-request': true, ticket: true, 'pull-request': true, job: true, disk: true, workflow: true } };

const isSound = (value: unknown): value is SoundId => (SOUNDS as readonly unknown[]).includes(value);

/** Why these cannot be the notification settings, or null when they can. `value` is what a client sent. */
export function notifyProblem(value: unknown): string | null {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const events = (typeof v.events === 'object' && v.events !== null ? v.events : null) as Record<string, unknown> | null;
  // Absent means on: settings saved before 0.0.23 have no word about it.
  if (v.enabled !== undefined && typeof v.enabled !== 'boolean') return 'enabled must be true or false.';
  if (typeof v.banner !== 'boolean') return 'banner must be true or false.';
  if (!isSound(v.sound)) return `sound must be one of: ${SOUNDS.join(', ')}.`;
  // Later kinds: a client that does not know one yet leaves it as it was (absent reads as on).
  if (!events || NOTIFY_KINDS.some((kind) => typeof events[kind] !== 'boolean' && !(LATER_KINDS.includes(kind) && events[kind] === undefined))) return `events must say true or false for each of: ${NOTIFY_KINDS.join(', ')}.`;
  return null;
}

/** Stored settings as read back: anything unreadable is the default for that part. */
export function sanitizeNotify(value: unknown): NotifyPrefs {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const events = (typeof v.events === 'object' && v.events !== null ? v.events : {}) as Record<string, unknown>;
  const event = (kind: NotifyKind): boolean => (typeof events[kind] === 'boolean' ? (events[kind] as boolean) : DEFAULT_NOTIFY.events[kind]);
  return { enabled: v.enabled !== false, banner: typeof v.banner === 'boolean' ? v.banner : DEFAULT_NOTIFY.banner, sound: isSound(v.sound) ? v.sound : DEFAULT_NOTIFY.sound, events: Object.fromEntries(NOTIFY_KINDS.map((kind) => [kind, event(kind)])) as Record<NotifyKind, boolean> };
}

/**
 * Kinds told at the desk only, whatever the settings say (onboarding.md 19.7 and 19.13): another computer
 * asking this one's person for set-up values, and (issue 72) a device asking to join the account, neither of
 * which can wait: someone at the other device is waiting, and the request runs out. No setting turns one off,
 * and the desk never pushes one to a phone (`deskOnlyEvent`; push.ts drops one, and is never handed what makes
 * one): set-up values are the desk's alone, and a request to join already reaches every phone of the account as
 * the service's own push, which the phone answers itself (kestrel-connect.md, "Joining: what the service
 * carries"), so a second one from each desk would only repeat it.
 */
export type DeskKind = 'setup-values' | 'join-request';

export interface NotifyEvent {
  kind: NotifyKind | DeskKind;
  /** The session it is about; '' for a review request, which has `requestKey` instead. */
  sessionId: string;
  /** The review request it is about (its key in the store): a click opens that request's page. */
  requestKey?: string;
  /** The ticket it is about (its key): a click opens the ticket's page. */
  ticketKey?: string;
  /** Another computer's request for set-up values (its id): a click opens the request's page. */
  setupRequestId?: string;
  /** A device's request to join the account (its id): a click brings the window forward with the request's card. */
  joinRequestId?: string;
  /**
   * A queued part of the Scope of Work of `sessionId` (the orchestrator) that cannot start, by the part's id: a click
   * opens that session with its Scope of Work column, without reading the words.
   */
  scopePartId?: string;
  /** The run a workflow's news is about (shared/workflow-run.ts), and its workflow: a click opens the run when there is no lead. */
  runId?: string;
  workflowId?: string;
  /** The banner's first line: the session's title. */
  title: string;
  /** Its second line: what happened, in the status vocabulary, with the session's own note where it says more. */
  body: string;
}

/** What the user is looking at, so they are not told about what is in front of them. */
export interface Looking {
  /** The window has the focus. */
  focused: boolean;
  /** The session in the tab in front; null when it is a page. */
  openSessionId: string | null;
}

type Notified = Pick<SessionView, 'id' | 'title' | 'state' | 'note'> & Partial<Pick<SessionView, 'request' | 'stopped' | 'aside' | 'review' | 'lastActivityAt' | 'jobRun' | 'turnByUser' | 'purpose'>>;

/** The event a change of status is, if it is one worth telling: only a session that was working can finish or fail. */
type SessionKind = Extract<NotifyKind, 'done' | 'failed' | 'needs-you'>;

function kindOf(before: StatusKey, after: StatusKey): SessionKind | null {
  if (before === after) return null;
  if (after === 'needs-you') return 'needs-you';
  if (before !== 'working') return null;
  if (after === 'failed') return 'failed';
  return after === 'done' || after === 'review' ? 'done' : null; // stopped by the user, or interrupted: they know
}

const NOTE_MAX = 140;
const clip = (text: string): string => (text.length > NOTE_MAX ? `${text.slice(0, NOTE_MAX - 1)}…` : text);

function bodyOf(kind: SessionKind, session: Notified): string {
  if (kind === 'done') return statusOf(session) === 'review' ? 'Finished. Its pull request is ready to review.' : 'Finished.';
  // The note already reads "Needs you · …" or "Failed · …" (runtime/events.ts).
  return clip(session.note || (kind === 'failed' ? 'Failed.' : 'Needs your answer.'));
}

/**
 * What to tell the user about, from one push of the workspace to the next. Nothing on the first
 * push (`before` null), for a session that is new in `after`, for the session in front of a
 * focused window, or for an event switched off. A session a delegate started that finishes is its
 * orchestrator's news, not the user's; one that fails or needs an answer still is the user's.
 */
export function notifyEvents(before: readonly Notified[] | null, after: readonly Notified[], links: readonly Pick<Link, 'childId' | 'kind'>[], prefs: NotifyPrefs, looking: Looking): NotifyEvent[] {
  if (!before || before === after || !prefs.enabled) return [];
  const was = new Map(before.map((s) => [s.id, s]));
  const delegated = new Set(links.filter((l) => l.kind === 'delegate').map((l) => l.childId));
  const events: NotifyEvent[] = [];
  for (const session of after) {
    const old = was.get(session.id);
    if (!old || old === session) continue;
    // A sidebar is drawn only in its pane, beside the conversation it is about: it is never news (shared/asides.ts).
    // A factory's foreman: what it asks and declines is told by what arrived (`foremanEvents`), once, never by its session's turns.
    if (session.purpose === 'onboarding' || session.aside || (session.jobRun && !session.turnByUser) || session.purpose === 'foreman' || session.purpose === 'drafting') continue;
    if (session.review && session.state === 'done' && session.note?.startsWith(UPDATED_REVIEW) &&
      (old.state !== 'done' || old.note !== session.note || old.lastActivityAt !== session.lastActivityAt)) {
      if (prefs.events['review-request'] && !(looking.focused && looking.openSessionId === session.id)) {
        events.push({ kind: 'review-request', sessionId: session.id, title: session.title, body: session.note });
      }
      continue;
    }
    // A verify part's report with a failure (shared/verify-report.ts) waits on the user's answer on its card: news even
    // for a delegated part, whose finishing otherwise is its starter's to hear.
    if (session.state === 'done' && session.note?.startsWith(VERIFY_FAILED_NOTE) && (old.state !== 'done' || old.note !== session.note || old.lastActivityAt !== session.lastActivityAt)) {
      if (prefs.events['needs-you'] && !(looking.focused && looking.openSessionId === session.id)) events.push({ kind: 'needs-you', sessionId: session.id, title: session.title, body: session.note });
      continue;
    }
    const timedOut = (session.stopped || session.state === 'interrupted') && session.note.startsWith(TIMEOUT_NOTE);
    const kind = timedOut && !old.note.startsWith(TIMEOUT_NOTE) ? 'failed' : kindOf(statusOf(old), statusOf(session));
    if (!kind || !prefs.events[kind]) continue;
    if (kind === 'done' && delegated.has(session.id)) continue;
    if (looking.focused && looking.openSessionId === session.id) continue;
    events.push({ kind, sessionId: session.id, title: session.title, body: bodyOf(kind, session) });
  }
  return events;
}

/** Where a request is, as the sidebar says it: the repository's own name and the number. */
const requestPlace = (request: { repository: string; number: number }): string => `${request.repository.split('/').at(-1) ?? request.repository} #${request.number}`;

/**
 * The review requests to tell the user about, from one push of them to the next: each request
 * that was not waiting before, is waiting now, and is still unread. Nothing on the first push
 * (`before` null: what was already waiting when Kestrel opened is not news), for one the user
 * dismissed (it is not in `requests`), or with the event switched off. `before` is the keys that
 * were waiting. The banner names who asked when the host says, and where the request is.
 */
export function reviewNotifyEvents(before: readonly string[] | null, after: Pick<ReviewRequestsView, 'requests' | 'unread' | 'alreadyWaiting'>, prefs: NotifyPrefs): NotifyEvent[] {
  if (!before || !prefs.enabled || !prefs.events['review-request']) return [];
  const was = new Set([...before, ...(after.alreadyWaiting ?? [])]);
  const unread = new Set(after.unread);
  return after.requests
    .filter((request) => !was.has(request.key) && unread.has(request.key))
    .map((request) => ({
      kind: 'review-request' as const,
      sessionId: '',
      requestKey: request.key,
      title: request.title || requestPlace(request),
      body: `${request.requestedBy ? `${request.requestedBy} asked you to review` : 'You were asked to review'} ${requestPlace(request)}.`,
    }));
}

/** What the ticket notifier remembers from one push of tickets to the next. */
export interface TicketsSeenBefore {
  /** The keys listed. */
  keys: readonly string[];
  /** The sources asked: a source new since then is being filled for the first time, and that is not news. */
  sources: readonly string[];
}

/** The keys and sources of a tickets view, to compare the next push with. Pure. */
export const ticketsBefore = (view: Pick<TicketsView, 'tickets' | 'sources'>): TicketsSeenBefore => ({ keys: view.tickets.map((t) => t.key), sources: view.sources });

/**
 * The tickets to tell the user about, from one push of them to the next: each listed now that was
 * not before, is unread, and came from a source that was already being asked. So nothing on the
 * first push (`before` null), nothing for the tickets already there when tickets or a source are first
 * turned on (the source was not in `before.sources`), nothing while tickets or the source are off
 * (they list nothing), nothing for a dismissed ticket (it is not listed), and nothing with the event
 * switched off. Each ticket once: once listed, it is in `before`.
 */
export function ticketNotifyEvents(before: TicketsSeenBefore | null, after: Pick<TicketsView, 'tickets' | 'unread' | 'sources' | 'settings'>, prefs: NotifyPrefs): NotifyEvent[] {
  if (!before || !prefs.enabled || !prefs.events.ticket || !ticketsOn(after)) return [];
  const was = new Set(before.keys);
  const asked = new Set(before.sources);
  const unread = new Set(after.unread);
  return after.tickets
    .filter((t) => !was.has(t.key) && unread.has(t.key) && asked.has(t.source))
    .map((t) => ({ kind: 'ticket' as const, sessionId: '', ticketKey: t.key, title: `${t.ref}: ${t.title}`, body: `Assigned to you in ${t.tracker}${t.sprint?.current ? `, in ${t.sprint.name}` : ''}.` }));
}

/** The told-key of an Autopilot stop worth telling, or null. */
const autopilotStopKey = (session: RequestSession): string | null => {
  const stopped = session.autopilot?.stopped;
  return stopped?.notify ? `autopilot\n${stopped.at}` : null;
};

/** What the pull-request notifier remembers from one look to the next. */
export interface RequestsSeenBefore {
  /** The sessions whose pull requests the store had an answer for. */
  answered: ReadonlySet<string>;
  /** Per session, the newest occurrences already told about (or seen when telling was not due): never told twice. */
  told: ReadonlyMap<string, readonly string[]>;
}

/** How many occurrences per session are remembered as told. */
export const TOLD_KEPT = 20;

type RequestSession = Notified & Partial<Pick<SessionView, 'hostId' | 'autopilot' | 'archiveRefused' | 'prWorkflow' | 'prWorkflows'>>;

/**
 * The sessions to tell about because their pull request needs the user (shared/request-attention.ts):
 * its checks failed, it has conflicts, or a reviewer asked for changes, and that reason is watched in
 * Settings → Git. Once per occurrence (the failing commit, the commit that conflicts, the review), so
 * not per job, not again when the same commit fails again, and nothing when it clears; when several
 * hold at once, one event names them all. Nothing on the first look (`before` null), nor the first
 * time the store answers for a session (what needed the user when Kestrel opened is not news), nor
 * while the session works (the fact is held, and told when the turn ends), nor for a guest (its host
 * is told), nor for the session in front of a focused window (it is remembered as told), nor while
 * Autopilot looks after the request (it acts instead; remembered as told). Autopilot stopping with a
 * reason the user should hear (shared/autopilot.ts `stopped.notify`) is told once, as the same kind. Pure.
 */
export function requestNotifyEvents(before: RequestsSeenBefore | null, sessions: readonly RequestSession[], pullRequests: ReadonlyMap<string, Sourced<PullRequestLookup>>, attention: AttentionPrefs, prefs: NotifyPrefs, looking: Looking): { events: NotifyEvent[]; seen: RequestsSeenBefore } {
  const facts = attentionBySession(sessions, (id) => pullRequests.get(id), attention);
  const present = new Set(sessions.map((s) => s.id));
  const told = new Map([...(before?.told ?? [])].filter(([id]) => present.has(id)));
  const events: NotifyEvent[] = [];
  const tells = (session: RequestSession): boolean => prefs.enabled && prefs.events['pull-request'] && !session.aside && !(looking.focused && looking.openSessionId === session.id);
  for (const session of sessions) {
    const stop = autopilotStopKey(session);
    if (stop && !(told.get(session.id) ?? []).includes(stop)) {
      told.set(session.id, [...(told.get(session.id) ?? []), stop].slice(-TOLD_KEPT));
      if (before && tells(session)) events.push({ kind: 'pull-request', sessionId: session.id, title: session.title, body: session.autopilot!.stopped!.why });
    }
    // A workflow that could not repair itself asks once; not when the user took the session over themselves.
    for (const flow of sessionWorkflows(session)) {
      const question = flow.repair?.question;
      const key = question && !question.takenOver ? `repair\n${flow.id ?? ''}\n${question.at}` : null;
      if (!key || (told.get(session.id) ?? []).includes(key)) continue;
      told.set(session.id, [...(told.get(session.id) ?? []), key].slice(-TOLD_KEPT));
      if (before && tells(session)) events.push({ kind: 'pull-request', sessionId: session.id, title: session.title, body: flow.line });
    }
    const fact = facts.get(session.id);
    if (!fact) continue;
    const already = told.get(session.id) ?? [];
    const fresh = fact.reasons.map((d) => `${fact.number}\n${occurrenceKey(d)}`).filter((k) => !already.includes(k));
    if (fresh.length === 0) continue;
    told.set(session.id, [...already, ...fresh].slice(-TOLD_KEPT));
    if (!before?.answered.has(session.id) || isOn(session.autopilot) || !tells(session)) continue;
    events.push({ kind: 'pull-request', sessionId: session.id, title: session.title, body: attentionLine(fact) });
  }
  const answered = new Set(sessions.filter((s) => pullRequests.get(s.id)?.state === 'ready').map((s) => s.id));
  return { events, seen: { answered, told } };
}

/** What one look saw, to compare the next with: each part null until it was first seen. */
export interface NotifySeen {
  jobs?: readonly string[] | null;
  sessions: readonly Notified[] | null;
  /** The keys of the review requests waiting. */
  requests: readonly string[] | null;
  tickets: TicketsSeenBefore | null;
  checks: RequestsSeenBefore | null;
  /** The ids of other computers' requests for set-up values; absent where none are shown (a phone's push). */
  setupRequests?: readonly string[] | null;
  /** The ids of the requests to join the account seen waiting; absent where none are shown (a phone's push). */
  joinRequests?: readonly string[] | null;
  /** The keys of a worker node's refused pushes already told (worker-nodes.md 9.3); absent where none are handed in (the window). */
  pushFailures?: readonly string[] | null;
  /** The set-backs of archives already seen (shared/archive-refusal.ts, `refusalKey`); absent before the first look at them. */
  archiveRefusals?: readonly string[] | null;
  /** The runs' moments already told (`runNotice`); absent before the first look at them. */
  runs?: readonly string[] | null;
  /** What arrived and nobody took, already told (`MissedArrival.key`); absent before the first look at them. */
  missedArrivals?: readonly string[] | null;
  /** The foremen's questions and declines already told (`ForemanNotice.key`); absent before the first look at them. */
  foremen?: readonly string[] | null;
  /** The keys of low-disk notices already told (shared/disk-space.ts); absent before the first. */
  disk?: readonly string[] | null;
  /** The queued parts that cannot start already told (`ScopeProblemNotice.key`); absent before the first look at them. */
  scopeProblems?: readonly string[] | null;
  /** The Send tests of Kestrel's own channel already told (shared/notify-channels.ts); absent before the first. */
  channelTests?: readonly string[] | null;
}

export const NOTHING_SEEN: NotifySeen = { sessions: null, requests: null, tickets: null, checks: null };

/** Whether an event is one only the desk is told of. */
export const deskOnlyEvent = (event: Pick<NotifyEvent, 'kind'>): event is NotifyEvent & { kind: DeskKind } => event.kind === 'setup-values' || event.kind === 'join-request';

/** One request another computer made for set-up values, as the rule needs it: names, never values. */
export type SetupRequestNotice = Pick<ValueRequestView, 'id' | 'from' | 'step' | 'names'>;

/**
 * A request for set-up values is news when it first shows, even on the first look (it lasts two minutes
 * and someone at the other computer is waiting), and whatever the settings say. Pure.
 */
function setupValueEvents(before: readonly string[] | null | undefined, now: readonly SetupRequestNotice[] | undefined): { events: NotifyEvent[]; seen: readonly string[] | null } {
  if (!now) return { events: [], seen: before ?? null };
  const had = new Set(before ?? []);
  const events = now
    .filter((r) => !had.has(r.id))
    .map((r): NotifyEvent => ({ kind: 'setup-values', sessionId: '', setupRequestId: r.id, title: `${r.from.name} asks for values from this computer`, body: `${r.names.length === 1 ? '1 value' : `${r.names.length} values`} for ${r.step}. Allow or Deny within 2 minutes.` }));
  return { events, seen: now.map((r) => r.id) };
}

/** One device asking to join the account, as the rule needs it (the window's `connect.requests`). */
export type JoinRequestNotice = Pick<ConnectJoinRequest, 'id' | 'name' | 'kind' | 'state'>;

/**
 * A device asking to join is news when it is first seen waiting (issue 72), even on the first look (it runs out,
 * and someone at that device is waiting), and whatever the settings say. Only while the window is not in front: in
 * front, the request's own card is drawn over the page. What is seen moves on either way, so the same request is
 * never told twice. Pure.
 */
function joinRequestEvents(before: readonly string[] | null | undefined, now: readonly JoinRequestNotice[] | undefined, looking: Looking): { events: NotifyEvent[]; seen: readonly string[] | null } {
  if (!now) return { events: [], seen: before ?? null };
  const had = new Set(before ?? []);
  const waiting = now.filter((r) => r.state === 'waiting');
  const events = looking.focused
    ? []
    : waiting.filter((r) => !had.has(r.id)).map((r): NotifyEvent => ({ kind: 'join-request', sessionId: '', joinRequestId: r.id, title: joinRequestTitle(r), body: 'Let it in only if you are setting it up now. Open Kestrel to type the code it shows.' }));
  return { events, seen: waiting.map((r) => r.id) };
}

/** A push a worker node's host refused (runtime/node-push.ts): one per session and attempt (`key`), worded by `pushFailedText`. */
export interface PushFailureNotice {
  sessionId: string;
  title: string;
  key: string;
  text: string;
}

/**
 * A refused push is news as a session that failed, once per attempt, even on the first look: a node holds them in
 * memory only, so any it has happened since it started. It follows the setting for a failed session. Pure.
 */
function pushFailureEvents(before: readonly string[] | null | undefined, now: readonly PushFailureNotice[] | undefined, prefs: NotifyPrefs): { events: NotifyEvent[]; seen: readonly string[] | null } {
  if (!now) return { events: [], seen: before ?? null };
  const had = new Set(before ?? []);
  const tells = prefs.enabled && prefs.events.failed;
  const events = tells ? now.filter((f) => !had.has(f.key)).map((f): NotifyEvent => ({ kind: 'failed', sessionId: f.sessionId, title: f.title, body: f.text })) : [];
  return { events, seen: now.map((f) => f.key) };
}

/**
 * An archive the account asked for and the session's computer set back (issue 123) is news once, as a session that
 * failed: the user's own action did not happen there, and the setting for a failed session says whether they hear it.
 * Each set-back once by its key (the session and the set-back's stamp), on every device that has it: the computer that
 * set it back and every other one when it arrives through the account. Nothing on the first look (what a device already
 * held when it started is not news twice), for one the user overrode since (the session no longer carries it), for a
 * sidebar, or for the session in front of a focused window. What is seen moves on whatever the settings say. Pure.
 */
function archiveRefusalEvents(before: readonly string[] | null | undefined, sessions: readonly RequestSession[], prefs: NotifyPrefs, looking: Looking): { events: NotifyEvent[]; seen: readonly string[] } {
  const now = sessions.filter((s) => s.archiveRefused);
  const seen = now.map((s) => refusalKey(s.id, s.archiveRefused!.at));
  if (!before || !prefs.enabled || !prefs.events.failed) return { events: [], seen };
  const had = new Set(before);
  const events = now
    .filter((s) => !had.has(refusalKey(s.id, s.archiveRefused!.at)) && !s.aside && !(looking.focused && looking.openSessionId === s.id))
    .map((s): NotifyEvent => ({ kind: 'failed', sessionId: s.id, title: archiveRefusedTitle(s.title), body: archiveRefusedBody(s.archiveRefused!.reason, s.archiveRefused!.by) }));
  return { events, seen };
}

/**
 * A run (shared/workflow-run.ts) is news when it comes to wait at a gate (as a session that needs the user), stops
 * (as one that failed) or reaches its end (as one that finished), each moment once by its key, under that kind's
 * setting. Nothing on the first look; what is seen moves on whatever the settings say. Not while its lead is the
 * session in front of a focused window, where the card is in view. Pure.
 */
function runEvents(before: readonly string[] | null | undefined, now: readonly RunNotice[] | undefined, prefs: NotifyPrefs, looking: Looking): { events: NotifyEvent[]; seen: readonly string[] | null } {
  if (!now) return { events: [], seen: before ?? null };
  const told = now.flatMap((w) => runNotice(w) ?? []);
  // What a notify stage told the user through Kestrel (shared/workflow-steps.ts) is its own kind, told even in front:
  // it is a message, not a state the window already shows.
  const said = now.flatMap((w) => runTold(w)).map((t) => ({ ...t, kind: 'workflow' as const }));
  const seen = [...told.map((t) => t.key), ...said.map((t) => t.key)];
  if (!before || !prefs.enabled) return { events: [], seen };
  const had = new Set(before);
  const events = [
    ...told.filter((t) => !had.has(t.key) && prefs.events[t.kind] && !(looking.focused && looking.openSessionId === t.sessionId)),
    ...said.filter((t) => !had.has(t.key) && prefs.events.workflow),
  ].map(({ kind, sessionId, title, body, runId, workflowId }): NotifyEvent => ({ kind, sessionId, title, body, runId, ...(workflowId ? { workflowId } : {}) }));
  return { events, seen };
}

/**
 * Something that arrived for a workflow and no computer of its list took in time (workflows/inputs/missed.ts) is news
 * once, by its key, as a session that failed: with the workflow's name and why. Nothing on the first look; what is seen
 * moves on whatever the settings say. Pure.
 */
/**
 * A factory's foreman asked the user (each asking once) or declined what arrived: news once, by its key, as a session
 * that needs the user or one that finished. Nothing on the first look; what is seen moves on whatever the settings say. Pure.
 */
function foremanEvents(before: readonly string[] | null | undefined, now: readonly ForemanNotice[] | undefined, prefs: NotifyPrefs, looking: Looking): { events: NotifyEvent[]; seen: readonly string[] | null } {
  if (!now) return { events: [], seen: before ?? null };
  const seen = now.map((n) => n.key);
  if (!before || !prefs.enabled) return { events: [], seen };
  const had = new Set(before);
  const events = now
    .map((n) => ({ n, kind: n.kind === 'asked' ? 'needs-you' as const : 'done' as const }))
    .filter(({ n, kind }) => !had.has(n.key) && prefs.events[kind] && !(looking.focused && n.sessionId && looking.openSessionId === n.sessionId))
    .map(({ n, kind }): NotifyEvent => ({ kind, sessionId: n.sessionId ?? '', title: n.title, body: n.body }));
  return { events, seen };
}

function missedArrivalEvents(before: readonly string[] | null | undefined, now: readonly MissedArrival[] | undefined, prefs: NotifyPrefs): { events: NotifyEvent[]; seen: readonly string[] | null } {
  if (!now) return { events: [], seen: before ?? null };
  const seen = now.map((m) => m.key);
  if (!before || !prefs.enabled || !prefs.events.failed) return { events: [], seen };
  const had = new Set(before);
  const events = now.filter((m) => !had.has(m.key)).map((m): NotifyEvent => ({ kind: 'failed', sessionId: '', title: m.factoryName, body: `Nothing was taken for ${m.label}. ${m.why}` }));
  return { events, seen };
}

/** What is there now: the workspace's sessions and links, their pull requests (the PR store's, by session), the review requests and the tickets. */
export interface NotifyNow {
  jobs?: Pick<JobsView[number], 'id' | 'def' | 'runs' | 'localFailures' | 'jobEvents'>[] | null;
  sessions: readonly RequestSession[];
  pullRequests: ReadonlyMap<string, Sourced<PullRequestLookup>>;
  /** Settings → Git → Pull requests that need you; the defaults when absent. */
  attention?: AttentionPrefs;
  links: readonly Pick<Link, 'childId' | 'kind'>[];
  reviewRequests: Pick<ReviewRequestsView, 'requests' | 'unread' | 'alreadyWaiting'>;
  tickets: Pick<TicketsView, 'tickets' | 'unread' | 'sources' | 'settings'>;
  /** Other computers' requests for set-up values waiting here: the window passes them, a phone's push never does. */
  setupRequests?: readonly SetupRequestNotice[];
  /** Devices asking to join the account, as this computer shows them: the window passes them, a phone's push never does. */
  joinRequests?: readonly JoinRequestNotice[];
  /** A worker node's refused pushes, held until the session's next push: its push sender passes them, the window never does. */
  pushFailures?: readonly PushFailureNotice[];
  /** The runs: the window passes those it holds, the desk's push sender only this computer's own. */
  runs?: readonly RunNotice[];
  /** What arrived for a workflow and nobody took: the window passes them; the desk's push sender never does (the service tells the phones). */
  missedArrivals?: readonly MissedArrival[];
  /** The foremen's questions and declines (shared/foreman.ts `foremanNotices`): the window from the factories' view, the desk's push sender this computer's own. */
  foremen?: readonly ForemanNotice[];
  /** This computer's low disk (worker-nodes.md 17.4), from the workspace's state: the window and the push sender alike. */
  disk?: readonly DiskNotice[];
  /** The queued parts of the Scopes of Work that cannot start (shared/scope-of-work.ts `scopeProblemNotices`): the window and the push sender alike. */
  scopeProblems?: readonly ScopeProblemNotice[];
  /** Send tests of Kestrel's own channel (notify-channels/service.ts), held in memory: the window and the push sender alike. */
  channelTests?: readonly ChannelTestNotice[];
}

/** What a Send test of Kestrel's own channel says: it arrives as a workflow's notify stage to Kestrel would. */
export const CHANNEL_TEST_TITLE = 'Kestrel test message';
export const CHANNEL_TEST_BODY = 'Sent from Settings → Notifications. A workflow that notifies Kestrel tells you like this.';

/**
 * A Send test of Kestrel's own channel is news once, by its key, even on the first look (the computer holds the notice
 * in memory only, so one it has was sent since it started), as the kind a workflow's notify stage is, so it follows the
 * same setting. Pure.
 */
function channelTestEvents(before: readonly string[] | null | undefined, now: readonly ChannelTestNotice[] | undefined, prefs: NotifyPrefs): { events: NotifyEvent[]; seen: readonly string[] | null } {
  if (!now) return { events: [], seen: before ?? null };
  const had = new Set(before ?? []);
  const tells = prefs.enabled && prefs.events.workflow;
  const events = tells ? now.filter((n) => !had.has(n.key)).map((): NotifyEvent => ({ kind: 'workflow', sessionId: '', title: CHANNEL_TEST_TITLE, body: CHANNEL_TEST_BODY })) : [];
  return { events, seen: [...had, ...now.map((n) => n.key)].slice(-TOLD_KEPT) };
}

/**
 * A queued part of a Scope of Work that cannot start is news once, by its key, as a session that failed, about its
 * orchestrator. A part starting is never news (the orchestrator is told and its column shows it). Nothing on the first
 * look; what is seen moves on whatever the settings say; not while the orchestrator is in front of a focused window. Pure.
 */
function scopeProblemEvents(before: readonly string[] | null | undefined, now: readonly ScopeProblemNotice[] | undefined, prefs: NotifyPrefs, looking: Looking): { events: NotifyEvent[]; seen: readonly string[] | null } {
  if (!now) return { events: [], seen: before ?? null };
  const seen = now.map((n) => n.key);
  if (!before || !prefs.enabled || !prefs.events.failed) return { events: [], seen };
  const had = new Set(before);
  const events = now
    .filter((n) => !had.has(n.key) && !(looking.focused && looking.openSessionId === n.sessionId))
    .map((n): NotifyEvent => ({ kind: 'failed', sessionId: n.sessionId, scopePartId: n.partId, title: n.title, body: n.body }));
  return { events, seen };
}

/**
 * A low disk is news once per rise of its level (each rise has its own key), even on the first look: the computer holds
 * the notice in memory only, so one it has was raised since it started. It follows the `disk` setting. Pure.
 */
function diskEvents(before: readonly string[] | null | undefined, now: readonly DiskNotice[] | undefined, prefs: NotifyPrefs): { events: NotifyEvent[]; seen: readonly string[] | null } {
  if (!now) return { events: [], seen: before ?? null };
  const had = new Set(before ?? []);
  const tells = prefs.enabled && prefs.events.disk;
  const events = tells ? now.filter((n) => !had.has(n.key)).map((n): NotifyEvent => ({ kind: 'disk', sessionId: '', ...diskNoticeLines(n) })) : [];
  return { events, seen: [...had, ...now.map((n) => n.key)].slice(-TOLD_KEPT) };
}

/**
 * The one rule for what is news (Kestrel Connect, design doc section 9): the window's notifier and the
 * desk's push sender both call this, so the two never disagree. Pure. Gives the events to tell, in
 * order (sessions, pull requests that need the user, review requests, tickets), and what is now seen, which the caller keeps for the
 * next look. Nothing is news on the first look at each part; what is seen moves on whatever `prefs`
 * say, so turning an event on later brings no backlog.
 */
export function notificationsOf(seen: NotifySeen, now: NotifyNow, prefs: NotifyPrefs, looking: Looking): { events: NotifyEvent[]; seen: NotifySeen } {
  const checks = requestNotifyEvents(seen.checks, now.sessions, now.pullRequests, now.attention ?? DEFAULT_ATTENTION_PREFS, prefs, looking);
  const events = [
    ...notifyEvents(seen.sessions, now.sessions, now.links, prefs, looking),
    ...checks.events,
    ...reviewNotifyEvents(seen.requests, now.reviewRequests, prefs),
    ...ticketNotifyEvents(seen.tickets, now.tickets, prefs),
  ];
  const setup = setupValueEvents(seen.setupRequests, now.setupRequests);
  const joins = joinRequestEvents(seen.joinRequests, now.joinRequests, looking);
  const pushes = pushFailureEvents(seen.pushFailures, now.pushFailures, prefs);
  const refusals = archiveRefusalEvents(seen.archiveRefusals, now.sessions, prefs, looking);
  const runs = runEvents(seen.runs, now.runs, prefs, looking);
  const missed = missedArrivalEvents(seen.missedArrivals, now.missedArrivals, prefs);
  const foremen = foremanEvents(seen.foremen, now.foremen, prefs, looking);
  const disk = diskEvents(seen.disk, now.disk, prefs);
  const scopes = scopeProblemEvents(seen.scopeProblems, now.scopeProblems, prefs, looking);
  const tests = channelTestEvents(seen.channelTests, now.channelTests, prefs);
  const jobs = now.jobs?.flatMap((job) => [
    ...(job.jobEvents ?? []).map((event) => ({ ...event, title: job.def.name, kind: 'job' as const })),
    ...job.runs.flatMap((run) => run.end && job.localFailures.includes(run.occurrence)
      ? [{ key: `${job.id}|${run.occurrence}|${run.end.at}`, sessionId: run.claim?.session ?? '',
          title: job.def.name, body: run.end.summary, kind: 'job' as const }]
      : []),
  ]);
  const hadJobs = new Set(seen.jobs);
  const jobEvents = seen.jobs && prefs.enabled && prefs.events.job ? jobs?.filter((job) => !hadJobs.has(job.key)) ?? [] : [];
  return {
    events: [...jobEvents, ...joins.events, ...setup.events, ...events, ...pushes.events, ...refusals.events, ...runs.events, ...missed.events, ...foremen.events, ...disk.events, ...scopes.events, ...tests.events],
    seen: { ...(jobs ? { jobs: jobs.map((job) => job.key) } : {}), sessions: now.sessions, requests: now.reviewRequests.requests.map((r) => r.key), tickets: ticketsBefore(now.tickets), checks: checks.seen, setupRequests: setup.seen, joinRequests: joins.seen, pushFailures: pushes.seen, archiveRefusals: refusals.seen, runs: runs.seen, missedArrivals: missed.seen, foremen: foremen.seen, disk: disk.seen, scopeProblems: scopes.seen, channelTests: tests.seen },
  };
}

/** A banner's click target as the desktop shell carries it back: a session's id, or a review request's key behind this mark. */
export const REVIEW_TARGET = 'review:';
export const TICKET_TARGET = 'ticket:';
export const SETUP_REQUEST_TARGET = 'setup-request:';
export const JOIN_REQUEST_TARGET = 'join-request:';
/** `scope:<orchestrator id>|<part id>`: the session's Scope of Work. */
export const SCOPE_TARGET = 'scope:';
/** `run:<workflow id>|<run id>`: a run's page, for workflow news with no lead. */
export const RUN_TARGET = 'run:';
export const targetOf = (event: Pick<NotifyEvent, 'sessionId' | 'requestKey' | 'ticketKey' | 'setupRequestId' | 'joinRequestId' | 'scopePartId' | 'runId' | 'workflowId'>): string =>
  event.joinRequestId ? `${JOIN_REQUEST_TARGET}${event.joinRequestId}` : event.setupRequestId ? `${SETUP_REQUEST_TARGET}${event.setupRequestId}` : event.requestKey ? `${REVIEW_TARGET}${event.requestKey}` : event.ticketKey ? `${TICKET_TARGET}${event.ticketKey}`
    : event.scopePartId && event.sessionId ? `${SCOPE_TARGET}${event.sessionId}|${event.scopePartId}`
    : !event.sessionId && event.runId ? `${RUN_TARGET}${event.workflowId ?? ''}|${event.runId}` : event.sessionId;
export type NotifyTarget = { joinRequestId: string } | { setupRequestId: string } | { requestKey: string } | { ticketKey: string } | { scopeOf: string; partId: string } | { runId: string; workflowId: string | null } | { sessionId: string };
/** What a target names: `{ joinRequestId }`, `{ setupRequestId }`, `{ requestKey }`, `{ ticketKey }`, `{ scopeOf, partId }`, `{ runId, workflowId }`, `{ sessionId }`, or null for none (a test banner). */
export function parseTarget(target: string): NotifyTarget | null {
  if (!target) return null;
  const pair = (rest: string): [string, string] => { const at = rest.indexOf('|'); return at < 0 ? [rest, ''] : [rest.slice(0, at), rest.slice(at + 1)]; };
  if (target.startsWith(SCOPE_TARGET)) { const [scopeOf, partId] = pair(target.slice(SCOPE_TARGET.length)); return { scopeOf, partId }; }
  if (target.startsWith(RUN_TARGET)) { const [workflowId, runId] = pair(target.slice(RUN_TARGET.length)); return { runId, workflowId: workflowId || null }; }
  if (target.startsWith(JOIN_REQUEST_TARGET)) return { joinRequestId: target.slice(JOIN_REQUEST_TARGET.length) };
  if (target.startsWith(SETUP_REQUEST_TARGET)) return { setupRequestId: target.slice(SETUP_REQUEST_TARGET.length) };
  if (target.startsWith(REVIEW_TARGET)) return { requestKey: target.slice(REVIEW_TARGET.length) };
  if (target.startsWith(TICKET_TARGET)) return { ticketKey: target.slice(TICKET_TARGET.length) };
  return { sessionId: target };
}

/**
 * Why the desktop app could not show a banner, in words the user can act on. `reason` is what the
 * system said (macOS: "UNErrorDomain error 1" when the app is not allowed to notify). `packaged`:
 * an installed copy; a copy run from a checkout is not signed, and macOS shows notifications only
 * from a signed app, so there is nothing to allow.
 */
export function bannerProblem(reason: string, packaged: boolean, platform: Platform = 'mac'): string {
  if (reason === 'unsupported') return 'This computer cannot show notifications; a sound still plays.';
  // Windows and Linux have no signing rule and no one settings page to point at.
  if (platform !== 'mac') return `${PLATFORM_NAME[platform]} did not show the notification (${reason.slice(0, 120)}). Check that notifications are allowed for Kestrel in the system's settings. A sound still plays.`;
  if (!packaged) return 'macOS shows notifications only from a signed app, and this copy of Kestrel is run from a checkout, which is not signed. The installed app can show them. A sound still plays.';
  if (/UNErrorDomain error 1\b|not allowed/i.test(reason)) return 'macOS is not letting Kestrel show notifications. Allow them in System Settings → Notifications → Kestrel, then send a test.';
  return `macOS did not show the notification (${reason.slice(0, 120)}). Check System Settings → Notifications → Kestrel.`;
}

/** Whether anything at all is on: with no banner and no sound there is nothing to do. */
export const notifies = (prefs: NotifyPrefs): boolean => prefs.enabled && tellsSomehow(prefs) && NOTIFY_KINDS.some((kind) => prefs.events[kind]);

/** Whether there is any way left to tell the user: a banner or a sound. With neither, the events chosen do nothing, and the settings page says so. */
export const tellsSomehow = (prefs: Pick<NotifyPrefs, 'banner' | 'sound'>): boolean => prefs.banner || prefs.sound !== 'none';

/** What the settings page says when the user will be told nothing though notifications are on; null when something will tell them. */
export function silentReason(prefs: NotifyPrefs): string | null {
  if (!prefs.enabled) return null;
  if (!tellsSomehow(prefs)) return 'Turn on desktop notifications or pick a sound to hear about the selected events.';
  return NOTIFY_KINDS.some((kind) => prefs.events[kind]) ? null : 'Choose an event to receive desktop notifications or sounds.';
}
