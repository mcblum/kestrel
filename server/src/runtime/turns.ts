import { nextStepAtEnd } from '@kestrel/agent-contract/sessions';
import { REPAIR_ROUND } from '../pull-requests/repair.ts';
import type { PRWorkflowRecord } from '../pull-requests/pr-runs.ts';
import type { Run } from '@kestrel/agent-contract/workflows';
import { isWanted } from '@kestrel/agent-contract/reviews';
import { ROLE_REQUEST } from '@kestrel/setup';
import { guideHistory, roleInstructions } from '../onboarding/sessions.ts';
// The turn loop, the user's side: a message for the agent (`reply`), what is queued and sent as the
// next turn, a settings change between turns, an answered card, and Stop. A turn's end, the agent's
// side, is in `events.ts`. The order of side effects when a turn starts is what delegation and the
// queue tests rely on. Moved out of runtime.ts as it was (0.0.18).
import { agentListener, stopWithGrace, watchTurn } from './turn-watch.ts';
import { awaitsContinuing, chatWentOnRefusal, isClaudeChat, sessionSource } from '@kestrel/agent-contract/sessions';
import { randomUUID } from 'node:crypto';
import type { InputAnswer } from '@kestrel/agent-contract';
import type { DraftRefs } from '../attachments/store.ts';
import { AGENT_LABEL, type Agent, type Session, type SessionSettings } from '@kestrel/agent-contract/core';
import { inboxText } from '@kestrel/agent-contract/delegation';
import { isReadOnlyPurpose, remoteStartPermission } from '@kestrel/agent-contract/core';
import { afterTurn, enqueue, queuedChanges, removeQueued, takeAll, type OutgoingPart } from '@kestrel/agent-contract/sessions';
import { anyRunning } from '@kestrel/agent-contract';
import { RESTORED_NOTICE } from '@kestrel/agent-contract/delegation';
import { Refused } from '../workspace.ts';
import { ALREADY_TAKING, type WaitingStep } from '@kestrel/settings';
import { reattach, restartUnstarted, type BringUpHost } from './bring-up.ts';
import { continueChat, wentOnIn } from './continue-chat.ts';
import { continueImported, continuing } from './continue-import.ts';
import { ACTIVITY, type RuntimeHost } from './host.ts';
import { deliverHeld, deliverNote, sendDuringTurn } from './mid-turn.ts';
import type { MessageFrom, NoteOutcome } from '@kestrel/agent-contract/sessions';
import { answersLabel, claimTurn, definedChange, isWorking, sameSettings, type Live } from './record.ts';

export type TurnHost = BringUpHost & Pick<RuntimeHost, 'onboardingModels' | 'background' | 'sandboxAllow' | 'midTurn' | 'emitLive' | 'setQueue' | 'sessionOrThrow' | 'recordFor' | 'steps'>;

/** What `reply` takes besides the text. */
export interface ReplyOptions {
  notice?: boolean;
  /** A wake-up for the inbox, whose reports may already be visible. */
  inbox?: boolean;
  draft?: DraftRefs | null;
  /** Sent by another session (`ask_session`), not typed by the user. */
  fromAgent?: boolean;
  /** Which session sent it, and its own words (shared/notes.ts), kept with it while it is held. */
  from?: MessageFrom;
  /**
   * Not the user taking the session back, so Autopilot stays on: a round Autopilot sent (pull-requests/autopilot.ts),
   * or the fix asked for from the card that ends a review of the session's work (review-end.ts).
   */
  autopilot?: boolean;
  autopilotRun?: string;
  reviewRun?: string;
  reviewTarget?: Live['reviewTarget'];
  /** A user-initiated reply written by Kestrel, such as the fix message from a pull request card. */
  composed?: boolean;
  /**
   * The user's own words, which Kestrel carries to a session they did not type in (a design card's note, sent back to
   * the designer; design-reviews.ts): the message is theirs, but its turn is a pass of the work it was relayed for, so
   * the session's parent hears when it ends, as for any delegated turn.
   */
  relay?: boolean;
  /**
   * Held by Kestrel Connect for this computer and delivered later (connect/link/held.ts): the user sent it before now,
   * with no word of which pull request workflow card they saw, so it never starts one by words (shared/typed-start.ts).
   */
  held?: boolean;
  /** The agent chosen in the box of an imported claude.ai chat, which its first message starts a new session with (runtime/continue-chat.ts). Ignored otherwise. */
  agent?: Agent;
  /** Explicit first-send consent from the onboarding usage dialog. */
  confirmUsage?: boolean;
}

/** A reply written by the user, including a note sent back from a design card. */
export function isUserReply(opts: ReplyOptions): boolean {
  return !opts.notice && !opts.fromAgent && !opts.autopilot;
}

/**
 * An imported claude.ai chat takes no turn of its own (design section 8): the user's first message starts a
 * new session carrying it on, and anything sent after it went on is refused, naming where it went on.
 */
async function chatReply(host: TurnHost, sessionId: string, text: string, asked: Partial<SessionSettings>, opts: ReplyOptions, typedByUser: boolean): Promise<'sent' | null> {
  const session = await host.sessionOrThrow(sessionId);
  if (!isClaudeChat(session)) return null;
  if (!awaitsContinuing(session)) throw new Refused(chatWentOnRefusal(session.title, (await wentOnIn(host, session.id))?.title ?? null));
  if (!typedByUser) throw new Refused(`“${session.title}” is a chat imported from claude.ai: only the user carries it on, with a message of their own.`);
  await continueChat(host, session, text, { ...(opts.agent ? { agent: opts.agent } : {}), asked, draft: opts.draft ?? null });
  return 'sent';
}

/** Why a session with no live record cannot take this, by what stands behind it (shared/imported-sessions.ts). */
function noAgentReason(session: Session, agentSessionId: string | null | undefined): string {
  if (sessionSource(session, agentSessionId) === 'imported') return `"${session.title}" was imported and has not been carried on in Kestrel yet: the first message the user sends in it carries it on. Its conversation is kept as it was.`;
  return `"${session.title}" has no agent behind it (it is sample data, or it never started), so it cannot take a reply.`;
}

/**
 * The session and its live record, refused with the reason when it has no agent behind it. `carryOn`: a
 * message the user sent (here, from a phone or another desktop alike), which carries an imported session
 * on in Kestrel (runtime/continue-import.ts); anything else waits for one that is under way.
 */
async function liveSession(host: TurnHost, sessionId: string, carryOn = false): Promise<{ session: Session; rec: Live; carried?: true }> {
  const under = continuing(host, sessionId);
  if (under) {
    // It waited on the continue, so it is taken by the continue's rule too (`carriedChange`).
    const rec = await under;
    return { session: await host.sessionOrThrow(sessionId), rec, carried: true };
  }
  const session = await host.sessionOrThrow(sessionId);
  const rec = await host.recordFor(session);
  if (rec) return { session, rec };
  const agentSessionId = (await host.workspace.storedDetail(session.id))?.agentSessionId;
  if (!carryOn || sessionSource(session, agentSessionId) !== 'imported') throw new Refused(noAgentReason(session, agentSessionId));
  const carried = await continueImported(host, session);
  return { session: await host.sessionOrThrow(sessionId), rec: carried, carried: true };
}

/**
 * The settings sent with the message that carries an imported session on (runtime/continue-import.ts): it starts as
 * a new session would, so never in Bypass, and with no project it stays read-only.
 */
function carriedChange(asked: Partial<SessionSettings>, session: Pick<Session, 'startedIn'>): Partial<SessionSettings> {
  const { permission, ...rest } = asked;
  if (permission === undefined || !session.startedIn) return rest;
  return { ...rest, permission: remoteStartPermission(permission) };
}

/** Whether `runId` is the repair round a workflow of the session has under way (pull-requests/repair.ts). */
const repairStands = (flows: readonly PRWorkflowRecord[], runs: readonly Run[], sessionId: string, runId: string): boolean =>
  flows.some(flow => !flow.cancelled && !flow.terminal && flow.repair?.round?.id === runId)
  || runs.some(run => run.lead === sessionId && (run.state === 'running' || run.state === 'waiting') && (run.data.request as { repair?: PRWorkflowRecord['repair'] } | undefined)?.repair?.round?.id === runId);
const isRepairRound = (runId: string): boolean => runId.startsWith(REPAIR_ROUND);

/** Queued repair messages are scoped to their activation, including after a restart. */
async function discardCancelledRepairs(host: TurnHost, sessionId: string, rec: Live): Promise<void> {
  if (!rec.queue.items.some(item => item.autopilotRun || item.reviewRun)) return;
  const [pilot, lists] = await Promise.all([host.workspace.autopilot(sessionId), host.workspace.prWorkflowLists()]);
  const cancelled = (lists[sessionId] ?? []).filter(flow => flow.cancelled);
  const runs = rec.queue.items.some(item => item.autopilotRun && isRepairRound(item.autopilotRun)) ? await host.workspace.runs.list() : [];
  const items = rec.queue.items.filter(item => {
    if (item.autopilotRun && isRepairRound(item.autopilotRun)) return repairStands(lists[sessionId] ?? [], runs, sessionId, item.autopilotRun);
    if (item.autopilotRun) return isWanted(pilot) && pilot.runId === item.autopilotRun &&
      !cancelled.some(flow => (flow.id && flow.id === pilot.workflowId) || (flow.autopilotRun && (flow.autopilotRun === item.autopilotRun || flow.autopilotRun === pilot.repairOf)));
    if (item.reviewRun) return rec.review?.reviewerId === item.reviewRun && rec.review.status === 'answering' &&
      !cancelled.some(flow => flow.reviewerId === item.reviewRun);
    return true;
  });
  if (items.length !== rec.queue.items.length) host.setQueue(sessionId, rec, { ...rec.queue, items });
}

/**
 * A message for the agent. One the user typed while a turn runs goes into that turn at once and is
 * 'delivered', or is held with why and 'queued' (runtime/mid-turn.ts); another session's waits for
 * the turn to end (shared/mid-turn.ts says why). Anything held goes along with the next turn sent.
 * A notice (news from another session, a summary ask) is never held: it is refused while busy.
 */
export async function reply(host: TurnHost, sessionId: string, text: string, asked: Partial<SessionSettings>, opts: ReplyOptions): Promise<'sent' | 'delivered' | 'queued'> {
  const typedByUser = !opts.notice && !opts.fromAgent;
  // Asked again where the turn begins (`sendTurn`); here first, so nothing is claimed or resumed for a refused message.
  const initial = await host.sessionOrThrow(sessionId);
  const firstGuide = initial.purpose === 'onboarding';
  const agent = firstGuide && opts.agent ? opts.agent : initial.agent;
  if (!opts.notice) host.admitTurn(undefined, agent)();
  if (typedByUser) host.delegation.onUserMessage(sessionId);
  const message = typedByUser && text.trim() ? text : text.trim();
  if (!message && !opts.draft?.ids.length) throw new Refused('Write a message first.');
  if (firstGuide) {
    if (!opts.confirmUsage || !typedByUser || opts.autopilot || opts.composed || opts.held)
      throw new Refused('Confirm provider usage in the onboarding session before sending a message.');
    const adapter = host.adapters[agent];
    if (!adapter) throw new Refused(`${AGENT_LABEL[agent]} is unavailable. Check Settings → Connections.`);
    const status = await adapter.availability?.();
    if (status && !status.available) throw new Refused(status.reason ?? 'Connect an agent in Settings → Connections.');
    host.scratch();
    await host.workspace.activateGuide(sessionId, agent);
  }
  if (!host.records.has(sessionId) && (await chatReply(host, sessionId, message, asked, opts, typedByUser))) return 'sent';
  const live = await liveSession(host, sessionId, typedByUser);
  const send = () => replyTo(host, live, message, asked, opts, typedByUser);
  // A wake for the inbox is the one thing that does not wait for a wake (delegation.ts `wake`).
  return opts.inbox ? send() : claimTurn(host, sessionId, live.rec, send);
}

/** `reply`, once the session's record is there and no wake is starting a turn in it. */
async function replyTo(host: TurnHost, { rec, session, carried }: Awaited<ReturnType<typeof liveSession>>, message: string, asked: Partial<SessionSettings>, opts: ReplyOptions, typedByUser: boolean): Promise<'sent' | 'delivered' | 'queued'> {
  const sessionId = session.id;
  const change = carried ? carriedChange(asked, session) : asked;
  // The card these words may start is the one waiting when the user sent them, whenever they reach the agent.
  const startable = typedByUser && !opts.composed && !opts.autopilot && !opts.held ? rec.startableByWords : undefined;
  // A model, effort or fast mode the user changes here is theirs: Kestrel does not move the session off it.
  if (typedByUser && !sameSettings({ ...rec.settings, ...definedChange({ model: change.model, effort: change.effort, fast: change.fast }) }, rec.settings)) rec.modelChosen = true;
  // Continuing the conversation resumes the effort: a message the user typed brings an archived
  // workstream back to the sidebar, and makes a complete one active (shared/workstreams.ts).
  if (isUserReply(opts) && (await host.workspace.resumeWorkstreamOf(sessionId))) host.apply(sessionId, rec, { type: 'notice', id: `notice-${randomUUID()}`, text: RESTORED_NOTICE, level: 'info' });
  if (opts.reviewTarget) {
    if (isWorking(rec) || rec.queue.items.length || session.state !== 'done' || session.review?.watch?.id !== opts.reviewTarget.watchId) throw new Refused('The review session is busy or its watch ended.');
    const target = opts.reviewTarget;
    if (!await host.workspace.updateReviewWatch(sessionId, target.watchId, mark => ({ ...mark, sha: target.sha, base: target.base }))) throw new Refused('The review watch ended.');
    await sendTurn(host, session, rec, [{ text: message, composed: true }], {}, false, false, target);
    return 'sent';
  }
  if (opts.autopilotRun && isRepairRound(opts.autopilotRun)) {
    const [lists, runs] = await Promise.all([host.workspace.prWorkflowLists(), host.workspace.runs.list()]);
    if (!repairStands(lists[sessionId] ?? [], runs, sessionId, opts.autopilotRun)) return 'sent';
  } else if (opts.autopilotRun) {
    const [pilot, lists] = await Promise.all([host.workspace.autopilot(sessionId), host.workspace.prWorkflowLists()]);
    if ((lists[sessionId] ?? []).some(flow => flow.cancelled && ((flow.id && flow.id === pilot?.workflowId) || (flow.autopilotRun && (flow.autopilotRun === opts.autopilotRun || flow.autopilotRun === pilot?.repairOf))))) return 'sent';
    if (!isWanted(pilot) || pilot.runId !== opts.autopilotRun) return 'sent';
  }
  if (opts.reviewRun && (rec.review?.reviewerId !== opts.reviewRun || rec.review.status !== 'answering')) {
    throw new Refused('This review has ended.');
  }
  if (isWorking(rec)) {
    if (opts.notice) throw new Refused('The agent is still working. Wait for it to finish, or stop it first.');
    const attachments = host.attachments.claim(sessionId, opts.draft);
    // The user's own words go into the running turn; another session's wait for it to end.
    if (opts.autopilotRun || opts.reviewRun) {
      host.setQueue(sessionId, rec, enqueue(rec.queue, {
        id: `queued-${randomUUID()}`, text: message, change, attachments, fromAgent: true,
        ...(opts.autopilotRun ? { autopilotRun: opts.autopilotRun } : {}),
        ...(opts.reviewRun ? { reviewRun: opts.reviewRun } : {}),
      }));
      return 'queued';
    }
    if (typedByUser) {
      const nextSettings = { ...rec.settings, ...queuedChanges(rec.queue.items) };
      const requested = definedChange(change);
      const changesSettings = !sameSettings({ ...rec.settings, ...requested }, rec.settings)
        || !sameSettings({ ...nextSettings, ...requested }, nextSettings);
      const outcome = await sendDuringTurn(host.midTurn, sessionId, rec, { text: message, change, changesSettings, attachments, byKestrel: opts.autopilot || opts.composed, startable });
      if (outcome === 'delivered' && !opts.autopilot) rec.autopilotTurn = undefined;
      return outcome;
    }
    host.setQueue(sessionId, rec, enqueue(rec.queue, { id: `queued-${randomUUID()}`, text: message, change, attachments, fromAgent: true, ...(opts.from ? { from: opts.from } : {}) }));
    return 'queued';
  }
  if (opts.notice) {
    if (opts.inbox && rec.inbox.length === 0) return 'sent';
    await sendTurn(host, session, rec, [{ text: message }], {}, opts.inbox ? 'inbox' : true);
    return 'sent';
  }
  await discardCancelledRepairs(host, sessionId, rec);
  // A time limit that comes with the message (a scheduled job going on in its last session, whose limit was changed)
  // is the limit of the turn it starts. Kept here, before the turn reads its limit: the queue carries only what the
  // user can choose, and a time limit is no reason to restart the agent.
  if (change.dispatchedTimeoutMinutes !== undefined && change.dispatchedTimeoutMinutes !== rec.settings.dispatchedTimeoutMinutes) {
    rec.settings = { ...rec.settings, dispatchedTimeoutMinutes: change.dispatchedTimeoutMinutes };
    host.emitLive(sessionId, { settings: rec.settings });
    host.upkeep.schedulePersist(sessionId, rec);
  }
  const all = takeAll(rec.queue, { text: message, change, attachments: host.attachments.claim(sessionId, opts.draft), fromAgent: opts.fromAgent, from: opts.from, byKestrel: opts.autopilot || opts.composed, startable });
  const owner = rec.queue.items.every(item => item.autopilotRun === opts.autopilotRun) ? opts.autopilotRun : undefined;
  await sendTurn(host, session, rec, all.parts, all.change, false, all.byUser && !opts.relay, undefined, owner);
  host.setQueue(sessionId, rec, all.queue);
  return 'sent';
}

/**
 * A note from another session (shared/notes.ts; `text` is what the model gets). Into the running turn
 * when the agent can take it ('delivered'); held for that turn's end when it cannot ('turn-end'); held
 * for the next turn, whenever it comes, when the session is not working ('next-turn'). Never starts a turn.
 */
export async function note(host: TurnHost, sessionId: string, text: string, from: MessageFrom): Promise<NoteOutcome> {
  const { rec } = await liveSession(host, sessionId);
  const item = { id: `note-${randomUUID()}`, text, fromAgent: true as const, from };
  if (isWorking(rec)) {
    if (await deliverNote(host.midTurn, sessionId, rec, item)) return 'delivered';
    host.setQueue(sessionId, rec, enqueue(rec.queue, item));
    return 'turn-end';
  }
  // Waiting is all it does: a queue held after a stop stays held.
  host.setQueue(sessionId, rec, { ...enqueue(rec.queue, item), held: rec.queue.held });
  return 'next-turn';
}

/** Send what is queued now, as one turn: "Send now" after a stop, a failure or a restart. */
export async function sendQueued(host: TurnHost, sessionId: string): Promise<void> {
  const { session, rec } = await liveSession(host, sessionId);
  await claimTurn(host, sessionId, rec, () => sendQueuedTo(host, session, rec));
}

async function sendQueuedTo(host: TurnHost, session: Session, rec: Live): Promise<void> {
  const sessionId = session.id;
  await discardCancelledRepairs(host, sessionId, rec);
  if (rec.queue.items.length === 0) throw new Refused('Nothing is queued.');
  if (isWorking(rec)) throw new Refused('The agent is still working. Queued messages go when this turn ends.');
  const all = takeAll(rec.queue);
  const firstRun = rec.queue.items[0]?.autopilotRun;
  const owner = firstRun && rec.queue.items.every(item => item.autopilotRun === firstRun) ? firstRun : undefined;
  await sendTurn(host, session, rec, all.parts, all.change, false, all.byUser, undefined, owner);
  host.setQueue(sessionId, rec, all.queue);
}

/** Drop one queued message before it is sent. */
export async function dropQueued(host: TurnHost, sessionId: string, messageId: string, byAsker = false): Promise<void> {
  const { session, rec } = await liveSession(host, sessionId);
  const dropped = rec.queue.items.find((m) => m.id === messageId);
  const next = removeQueued(rec.queue, messageId);
  if (next === rec.queue) throw new Refused('That message is no longer queued: it was sent or removed already.');
  host.setQueue(sessionId, rec, next);
  // Work another session asked for will never run: whoever waits on it is released, and told when the user removed it.
  if (dropped?.from?.kind === 'work') await host.delegation.workRemoved(session, dropped.from, byAsker);
}

/** The turn ended normally with messages queued: they are the next turn. A failure leaves them held and says why. */
export async function flushQueue(host: TurnHost, id: string): Promise<void> {
  try {
    await sendQueued(host, id);
  } catch (error) {
    const rec = host.records.get(id);
    if (rec) host.setQueue(id, rec, afterTurn(rec.queue, 'failed'));
    host.notice(id, `Your queued messages were not sent: ${error instanceof Error ? error.message : String(error)} They are still queued.`, 'error');
  }
}

/** Start a turn on an idle session: the user's message(s), or a notice from Kestrel. `byUser`: the user wrote any of it. */
/** The one place a turn begins: refused, before anything is changed, while a restart holds the computer (`admitTurn`). */
async function sendTurn(host: TurnHost, session: Session, rec: Live, parts: OutgoingPart[], change: Partial<SessionSettings>, notice: boolean | 'inbox', byUser = false, reviewTarget?: Live['reviewTarget'], autopilotRun?: string): Promise<void> {
  const admitted = host.admitTurn(session.id, session.agent);
  try {
    await sendAdmitted(host, session, rec, parts, change, notice, byUser, reviewTarget, autopilotRun);
  } finally {
    admitted();
  }
}

async function sendAdmitted(host: TurnHost, session: Session, rec: Live, parts: OutgoingPart[], change: Partial<SessionSettings>, notice: boolean | 'inbox', byUser: boolean, reviewTarget: Live['reviewTarget'], autopilotRun?: string): Promise<void> {
  const sessionId = session.id;
  rec.timeoutMinutes = rec.settings.dispatchedTimeoutMinutes ?? await host.workspace.sessionTimeoutMinutes();
  rec.reviewTarget = reviewTarget;
  rec.autopilotTurn = undefined;
  rec.turnByUser = !notice && byUser;
  rec.userWords = rec.turnByUser ? parts.filter((p) => !p.from && !p.byAgent && !p.composed && p.text.trim()).map((p) => ({ text: p.text, startable: p.startable })) : [];
  const outgoing = parts.map((p) => p.text).filter(Boolean).join('\n\n');
  applySettings(host, session, rec, change);
  // Settings Kestrel changed while the last turn ran (`moveSettings`) take effect now.
  if (reviewTarget || rec.rebuild) rebuild(host, session, rec);
  const restarting = !notice && !rec.handle && rec.unstarted;
  const freshThread = (session.aside || session.purpose === 'onboarding-live') && !rec.handle && !rec.agentSessionId;
  const roleSetup = session.purpose === 'onboarding-live' && rec.turnByUser && outgoing === ROLE_REQUEST
    ? roleInstructions(await host.onboardingModels()) : '';
  const freshGuide = freshThread && session.purpose === 'onboarding-live';
  const adapter = host.adapters[session.agent];
  if (freshThread && !adapter) throw new Refused(`${AGENT_LABEL[session.agent]} is unavailable.`);
  const startOptions = freshThread ? await host.optionsFor(session, rec) : null;
  if (!freshThread && !restarting && !rec.handle) rec.handle = await reattach(host, session, rec);
  // Register only work that starts in this turn. Queued work is reported when its own turn ends.
  let asked = false;
  for (const { from } of parts) {
    if (from?.kind !== 'work') continue;
    asked = true;
    host.delegation.onWorkStarted(sessionId, from);
    if (from.askId) rec.asks = [...(rec.asks ?? []), { who: from.sessionId, id: from.askId }];
    if (!rec.askers.includes(from.sessionId)) {
      rec.askers.push(from.sessionId);
      if (from.completion === 'record') rec.recordAskers.push(from.sessionId);
    } else if (from.completion !== 'record') {
      rec.recordAskers = rec.recordAskers.filter((id) => id !== from.sessionId);
    }
  }
  // Who asked for this turn and which of their requests it does are written out now, not on the record's timer: a
  // crash from here on must still be able to tell them the turn was cut off (`interruptAfterRestart`), and whoever
  // sent a request is answered only after this (delegation.ts `workFor`).
  if (asked) await host.workspace.setDetail(sessionId, { askers: rec.askers, recordAskers: rec.recordAskers, asks: rec.asks ?? [] });
  if (restarting) return restartUnstarted(host, session, rec, parts);
  await host.delegation.beforePrompt(sessionId);
  await host.workspace.setState(sessionId, 'running', 'Working…', { ...ACTIVITY, byUser: rec.turnByUser });
  // Recorded completions ride along with a turn that would happen anyway.
  const recordedReports = rec.recordedReports.splice(0);
  const recorded = recordedReports.join('\n');
  const wakingForInbox = notice === 'inbox';
  const pendingNews = freshThread ? [...rec.inbox] : rec.inbox.splice(0);
  // Until the agent takes the message, the news is not known to have reached it (runtime/events.ts `settleUnheard`).
  rec.unheard = !freshThread && (pendingNews.length > 0 || recordedReports.length > 0) ? { inbox: pendingNews, recorded: recordedReports, wakeOwed: rec.wakeOwed } : null;
  if (!freshThread) rec.wakeOwed = false;
  const inbox = pendingNews.map(inboxText).join('\n');
  const news = notice ? '' : inbox;
  const text = wakingForInbox ? inbox.trim() : outgoing;
  const visibleNotice = wakingForInbox
    ? pendingNews.filter((item): item is string => typeof item === 'string').join('\n').trim() || 'Continuing from session reports…'
    : text;
  if (!notice) rec.stopped = false;
  // Whose news this turn carries: a decision it leaves the user links back to them (display.ts `nextStep`).
  rec.turnNewsFrom = [...new Set(rec.newsFrom.splice(0))];
  rec.endedForUser = false;
  host.delegation.onSessionRunning(sessionId);
  if (notice) host.apply(sessionId, rec, { type: 'notice', id: `notice-${randomUUID()}`, text: visibleNotice, level: 'info', startsTurn: true });
  else showUserParts(host, sessionId, rec, parts);
  const prompt = [freshGuide ? guideHistory(rec.messages) : '', recorded, news, roleSetup, text].filter(Boolean).join('\n\n');
  const attachments = host.attachments.forAgent(sessionId, parts.flatMap((p) => p.attachments ?? []));
  rec.autopilotTurn = !recorded && !news ? autopilotRun : undefined;
  watchTurn(host, sessionId, rec);
  if (startOptions && adapter) {
    const emit = agentListener(host, sessionId, rec);
    host.agents.set(sessionId, session.agent);
    rec.handle = adapter.start(startOptions, prompt, (event) => {
      // Keep the context available for retry until the adapter has a conversation to resume.
      if (event.type === 'started' && !rec.agentSessionId) rec.inbox.splice(0, pendingNews.length);
      emit(event);
    }, attachments);
  } else {
    rec.handle!.send(prompt, attachments);
  }
}

/** The words a compaction starts with: the line in the conversation and the session's status. */
export const COMPACTING = 'Compacting the conversation';

/**
 * Compact the conversation by the agent's own means, as a turn of its own (kestrel-connect.md, "The
 * context window, and Compact"): the window's Compact button and a phone's `session.compact` both come
 * here. Refused while the agent works, while a card waits on the user, before the conversation has
 * started, and for an agent that cannot.
 */
export async function compactTurn(host: TurnHost, sessionId: string): Promise<void> {
  const admitted = host.admitTurn(sessionId, (await host.sessionOrThrow(sessionId)).agent);
  try {
    await compactAdmitted(host, sessionId);
  } finally {
    admitted();
  }
}

async function compactAdmitted(host: TurnHost, sessionId: string): Promise<void> {
  const { session, rec } = await liveSession(host, sessionId);
  await claimTurn(host, sessionId, rec, () => compactNow(host, session, rec));
}

async function compactNow(host: TurnHost, session: Session, rec: Live): Promise<void> {
  const sessionId = session.id;
  // A card first: a turn waiting on one is also working, and the card is what the user can act on.
  if (rec.pendingInput.size > 0) throw new Refused('This session is waiting on your answer to a card. Answer it first, then compact.');
  if (isWorking(rec)) throw new Refused('The agent is working. Compact once this turn ends, or stop it first.');
  if (!rec.agentSessionId) throw new Refused('This conversation has not started yet, so there is nothing to compact.');
  rec.timeoutMinutes = rec.settings.dispatchedTimeoutMinutes ?? await host.workspace.sessionTimeoutMinutes();
  // Settings Kestrel changed while the last turn ran take effect now, as for any turn.
  if (rec.rebuild) rebuild(host, session, rec);
  if (!rec.handle) rec.handle = await reattach(host, session, rec);
  const handle = rec.handle;
  if (!handle.compact) throw new Refused(`${AGENT_LABEL[session.agent]} cannot compact a conversation from Kestrel.`);
  await host.workspace.setState(sessionId, 'running', `${COMPACTING}…`, ACTIVITY);
  rec.stopped = false;
  rec.turnByUser = true;
  rec.endedForUser = false;
  host.delegation.onSessionRunning(sessionId);
  host.apply(sessionId, rec, { type: 'notice', id: `notice-${randomUUID()}`, text: COMPACTING, level: 'info', startsTurn: true });
  watchTurn(host, sessionId, rec);
  handle.compact();
}

/** Messages that waited in the queue show as written, one bubble each; the agent gets one turn. */
function showUserParts(host: TurnHost, sessionId: string, rec: Live, parts: OutgoingPart[]): void {
  const ids = parts.map(() => `user-${randomUUID()}`);
  parts.forEach((part, i) => {
    const { from, ...shown } = part;
    if (from?.kind === 'note') host.apply(sessionId, rec, { type: 'note', id: ids[i]!, from });
    else host.apply(sessionId, rec, { type: 'user', id: ids[i]!, ...shown });
  });
  // Helpers still working move down under the user's new message; a finished list stays where it was.
  if (anyRunning(rec.subagents)) {
    rec.subagentsAfter = ids[0]!;
    host.emitLive(sessionId, { subagentsAfter: ids[0]! });
  } else rec.subagentsStale = true; // a finished card stays where it is; the next helper starts a new one
}

/** Model, effort, fast mode and permission can change between messages; the next turn is built with them. */
function applySettings(host: TurnHost, session: Session, rec: Live, change: Partial<SessionSettings>): void {
  const next: SessionSettings = { ...rec.settings, ...definedChange(change), ...(isReadOnlyPurpose(session.purpose) ? { permission: 'readonly' as const } : {}) };
  if (sameSettings(next, rec.settings)) return;
  rec.settings = next;
  rebuild(host, session, rec);
  host.emitLive(session.id, { settings: next });
  host.upkeep.schedulePersist(session.id, rec);
}

/**
 * Kestrel changes a session's model, effort or fast mode while its turn runs (a lead moving to the
 * Orchestrate preset): shown at once, and the agent is rebuilt with them before its next turn.
 */
export function moveSettings(host: TurnHost, sessionId: string, rec: Live, change: Partial<SessionSettings>): void {
  const next: SessionSettings = { ...rec.settings, ...definedChange(change) };
  if (sameSettings(next, rec.settings)) return;
  rec.settings = next;
  rec.rebuild = true;
  host.emitLive(sessionId, { settings: next });
  host.upkeep.schedulePersist(sessionId, rec);
}

/** The agent is started again from its own session id with the settings the record now holds. */
function rebuild(host: TurnHost, session: Session, rec: Live): void {
  rec.rebuild = false;
  // An agent that keeps a process ends it, and with it whatever that process still ran in the background.
  const ended = host.background.list(session.id).length;
  void rec.handle?.close?.().catch(() => undefined);
  rec.handle = null;
  rec.endedForUser = false;
  host.endRunning(session.id);
  if (ended > 0) host.notice(session.id, `The new settings restarted the agent, which stopped the ${ended === 1 ? 'work' : `${ended} pieces of work`} it had running in the background.`, 'warning');
}

/**
 * The answer to one of Kestrel's own cards once its turn is over. The session is put at rest first,
 * then the waiting tool call gets the choice: what it does next (a move, a review, the sessions it
 * starts) sets the session's state from there.
 */
async function answerAfterTurn(host: TurnHost, sessionId: string, rec: Live, requestId: string, label: string, own: (choice: string | null) => void, choice: string | null): Promise<void> {
  // Written first: a restart while this is carried out finds it `taking`, and never does it again.
  await host.steps.take(sessionId, requestId);
  rec.kestrelRequests.delete(requestId);
  rec.pendingInput.delete(requestId);
  host.apply(sessionId, rec, { type: 'resolved', requestId, label });
  if (rec.pendingInput.size === 0) await host.workspace.setState(sessionId, 'done', await host.delegation.doneNote(sessionId, rec.stopped === true), ACTIVITY);
  own(choice);
}

/**
 * One of Kestrel's own cards, raised before a restart and answered after it: nothing waits on it in
 * memory, so its stored step is taken up (`Delegation.resumeStep`), which makes the call again with
 * today's checks. The card closes with the choice, or with why nothing was done.
 */
async function answerStoredStep(host: TurnHost, sessionId: string, rec: Live, step: WaitingStep, label: string, choice: string | null): Promise<void> {
  const { requestId } = step;
  await host.steps.take(sessionId, requestId);
  try {
    const othersOpen = rec.messages.some((m) => m.input && !m.input.resolved && m.input.id !== requestId);
    if (!othersOpen) await host.workspace.setState(sessionId, 'done', await host.delegation.doneNote(sessionId, rec.stopped === true), ACTIVITY);
    let refusal: string | null;
    try {
      refusal = await host.delegation.resumeStep(sessionId, step, choice);
    } catch (error) {
      // It failed part way: the card says so rather than staying open with nothing behind it.
      refusal = error instanceof Error ? error.message : String(error);
      host.notice(sessionId, `Kestrel could not do what you approved: ${refusal}`, 'error');
    }
    rec.pendingInput.delete(requestId);
    rec.keptSteps.delete(requestId);
    host.apply(sessionId, rec, { type: 'resolved', requestId, label: refusal ? notDone(refusal) : label });
  } finally {
    await host.steps.remove(sessionId, requestId);
  }
  // A report that came while the card was open waited for this answer.
  await host.delegation.wakeIfIdle(sessionId);
}

/** The card's closing words when the answer could not be carried out after a restart. */
const notDone = (refusal: string): string => `Not done: ${refusal}`;

/** The user answered a card: the agent (or Kestrel's own waiting tool call) gets the choice. */
export async function answerCard(host: TurnHost, sessionId: string, requestId: string, answer: InputAnswer): Promise<void> {
  // After a restart the session may not be loaded yet: its record is brought up from the store.
  const rec = host.records.get(sessionId) ?? (await host.recordFor(await host.sessionOrThrow(sessionId))) ?? undefined;
  const waiting = rec?.kestrelRequests.get(requestId);
  const openCard = rec?.messages.find((m) => m.input?.id === requestId && !m.input.resolved)?.input;
  if (answer.cancelled) {
    // A next step is a suggestion at the end of a turn, with no waiting agent call.
    // Close only the current question and publish the same change to every watcher.
    if (rec && !openCard && !waiting && !rec.pendingInput.has(requestId)) {
      const at = nextStepAtEnd(rec.messages, false);
      const step = at === null ? undefined : rec.messages[at];
      if (step?.id === requestId && step.next) {
        host.apply(sessionId, rec, { type: 'card', id: requestId, next: { ...step.next, done: true, cancelled: true } });
        await host.upkeep.flush(sessionId, rec);
        return;
      }
    }
    const decline = openCard?.options.find(option => option.role === 'deny');
    // A cancellation never carries the choices or text of a concurrent affirmative submission.
    answer = { optionId: decline?.id, text: 'Cancelled', cancelled: true };
  }
  const stored = rec && !waiting && openCard?.kestrel ? await host.steps.find(sessionId, requestId) : null;
  const choice = openCard?.options.find((option) => option.id === answer.optionId)?.id ?? null;
  if (rec && stored?.status === 'waiting') {
    const label = openCard?.options.find((o) => o.id === answer.optionId)?.label ?? answer.text ?? 'Answered';
    return answerStoredStep(host, sessionId, rec, stored, label, choice);
  }
  if (stored?.status === 'taking') throw new Refused(ALREADY_TAKING);
  if (!rec || !rec.pendingInput.has(requestId) || (!rec.handle && !waiting)) throw new Refused('Nothing is waiting for an answer there any more.');
  const card = rec.messages.find((m) => m.input?.id === requestId)?.input;
  const label = answer.answers ? answersLabel(answer.answers) : (card?.options.find((o) => o.id === answer.optionId)?.label ?? answer.text ?? 'Answered');
  const own = waiting;
  // One of Kestrel's own cards, answered after the turn it was raised in ended (events.ts keeps it
  // open): no turn is running, so the session is at rest until what was approved starts something.
  if (own && !rec.handle?.busy() && !rec.launching) return answerAfterTurn(host, sessionId, rec, requestId, label, own, choice);
  // An "Always allow" choice on a sandbox card puts the card's own offer on the list first.
  // `confirmed` is Kestrel's (a choice that asks first), never the agent's.
  const { confirmed: _confirmed, ...forwarded } = own ? answer : await host.sandboxAllow.answerCard(card, answer);
  if (own) {
    // Kestrel's own card (delegate, spawn): the waiting tool call gets the choice, once the step is written as being carried out.
    await host.steps.take(sessionId, requestId);
    rec.kestrelRequests.delete(requestId);
    own(choice);
  } else rec.handle!.answer(requestId, forwarded); // not one of Kestrel's own, so there is a handle (checked above)
  rec.pendingInput.delete(requestId);
  // A question card keeps what was answered to each question, so its receipt pairs them after a reload.
  const answers = card?.questions?.length && answer.answers ? { answers: { ...answer.answers } } : {};
  host.apply(sessionId, rec, { type: 'resolved', requestId, label, ...answers });
  if (rec.pendingInput.size > 0) return;
  await host.workspace.setState(sessionId, 'running', 'Working…', ACTIVITY);
  // Answered: running again, so its next state change is news (and a workflow's stage waiting on it runs again).
  host.delegation.onSessionRunning(sessionId);
  if (rec.handle?.busy()) watchTurn(host, sessionId, rec);
  // What the user wrote while the card waited goes into the turn now.
  await deliverHeld(host.midTurn, sessionId, rec);
}

/**
 * Stop asked of a session with nothing running. One that still reads as at work (it failed, or its
 * agent went away while it waited) is settled as stopped: the menu offers Stop for it and holds
 * Archive and Delete back, so refusing left no way to put it away (Matt, 2026-11-23). Any other
 * session is refused, as before.
 */
async function settleIdle(host: TurnHost, sessionId: string, rec: Live | undefined): Promise<void> {
  const session = (await host.workspace.state()).sessions.find((s) => s.id === sessionId);
  if (session?.state !== 'running' && session?.state !== 'attention') throw new Refused('This session is not running.');
  // Kestrel's own cards kept over a restart are declined too: their steps end, and the record is brought up to close them.
  await host.steps.clear(sessionId);
  rec ??= (await host.recordFor(session)) ?? undefined;
  if (rec) {
    rec.stopped = true;
    rec.keptSteps.clear();
    // Kestrel's own cards left open by the turn that ended: declined, and closed.
    for (const [requestId, resolve] of rec.kestrelRequests) {
      rec.kestrelRequests.delete(requestId);
      resolve(null);
    }
    host.apply(sessionId, rec, { type: 'settled' });
    rec.pendingInput.clear();
    host.setQueue(sessionId, rec, afterTurn(rec.queue, 'stopped'));
  }
  await host.workspace.setState(sessionId, 'done', await host.delegation.doneNote(sessionId, true), { ...ACTIVITY, stopped: true });
}

/** Stop a running turn, or abandon a start still deciding its title or making its worktree. */
export async function stopTurn(host: TurnHost, sessionId: string): Promise<void> {
  const rec = host.records.get(sessionId);
  const starting = !!rec?.launching && !rec.handle;
  if (!rec || (!starting && !rec.handle?.busy())) return settleIdle(host, sessionId, rec);
  rec.stopped = true;
  // Whatever was queued waits for the user instead of going by itself.
  host.setQueue(sessionId, rec, afterTurn(rec.queue, 'stopped'));
  if (starting) {
    // Still deciding its title or making its worktree: abandon the start (bringUp ends it as stopped).
    rec.launchAbort?.abort();
    await rec.launching;
    return void (await rec.chain);
  }
  if (!rec.handle) return;
  for (const [requestId, resolve] of rec.kestrelRequests) {
    rec.kestrelRequests.delete(requestId);
    resolve(null);
  }
  const stoppedHandle = rec.handle;
  await stopWithGrace(host, sessionId, rec);
  if (rec.handle === stoppedHandle && !stoppedHandle.busy()) host.endRunning(sessionId);
}
