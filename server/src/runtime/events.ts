// What a session's agent reports, applied to its live record and transcript: the live patch goes out
// at once on the session's own channel, and the slower work (the row's state, storing, filing, the
// news for whoever waits) is chained after the session's earlier side effects. A turn's end is here
// too (`turnEnded`): its order is what delegation and the queue rely on. Moved out of runtime.ts as
// it was (0.0.18).
import { clearTurnWatch, watchTurn } from './turn-watch.ts';
import { TIMEOUT_NOTE } from '@kestrel/agent-contract/core';
import { lastingTrouble } from './agent-trouble.ts';
import type { AgentEvent } from '@kestrel/agent-contract';
import { AGENT_LABEL, type Agent } from '@kestrel/agent-contract/core';
import type { ContextUsage } from '@kestrel/agent-contract';
import { addTurnCost } from '@kestrel/agent-contract/core';
import { UPDATED_REVIEW, VERDICT_LABEL } from '@kestrel/agent-contract/reviews';
import type { PermissionLevel } from '@kestrel/agent-contract/core';
import { afterTurn, lastReplyOf, shouldFlush } from '@kestrel/agent-contract/sessions';
import { appendSubagentOutput, isSubagentTool } from '@kestrel/agent-contract';
import { moreOwed } from '../shared/wake-owed.ts';
import { appendOutput, liveStatus } from '../transcript.ts';
import { ACTIVITY, type RuntimeHost } from './host.ts';
import { imageCard } from './images.ts';
import { pickedUp, runEnded, unread } from './mid-turn.ts';
import { changedFiles, noteFromText, trackSubagent, type Live } from './record.ts';

/** The events `onAgentEvent` deals with before the turn's own (`applyTurnEvent`). */
type TurnEvent = Exclude<AgentEvent, { type: 'prompt-accepted' | 'context' | 'limits' | 'picked-up' | 'unread' | 'outside-allowed' | 'slash-commands' | 'tool-output' | 'background-ended' | 'background-tasks' | 'image' | 'mode' | 'subagent-output' }>;

export type EventHost = Pick<RuntimeHost, 'onEvent' | 'endRunning' | 'notice' | 'workspace' | 'agents' | 'upkeep' | 'background' | 'commands' | 'delegation' | 'display' | 'midTurn' | 'emitLive' | 'apply' | 'queue' | 'setQueue' | 'flushQueue' | 'approveReview' | 'turnComplete' | 'turnOver' | 'agentTurns' | 'planUsage'>;

/** How full the context window is, as last measured: kept on the record and sent to watchers. */
export function noteContext(host: Pick<RuntimeHost, 'emitLive'>, id: string, rec: Live, usage: ContextUsage): void {
  rec.context = usage;
  host.emitLive(id, { context: usage });
}

function agentOf(host: Pick<RuntimeHost, 'agents'>, sessionId: string): Agent {
  return host.agents.get(sessionId) ?? 'claude';
}

/** Said of an agent, not by its conversation: no sign that it took the message. `started` is only its process being up. */
const SAYS_NOTHING_OF_THE_TURN: ReadonlySet<AgentEvent['type']> = new Set(['started', 'limits', 'status', 'context', 'slash-commands', 'mode', 'background-tasks']);

/**
 * News given with a turn's message is the agent's once it took that message (`prompt-accepted`, or anything it says or
 * does in the turn), and only then leaves what is stored. A turn that ends before puts it back: it goes with the next one.
 */
function settleUnheard(host: EventHost, id: string, rec: Live, event: AgentEvent): void {
  if (!rec.unheard || SAYS_NOTHING_OF_THE_TURN.has(event.type)) return;
  const { inbox, recorded, wakeOwed } = rec.unheard;
  rec.unheard = null;
  if (event.type !== 'failed' && !(event.type === 'done' && event.reason === 'stopped')) return host.queue(rec, () => host.upkeep.persist(id, rec));
  rec.inbox = [...inbox, ...rec.inbox];
  rec.recordedReports = [...recorded, ...rec.recordedReports];
  rec.wakeOwed = moreOwed(rec.wakeOwed, wakeOwed);
}

/** What the agent reported, applied: live at once, and the slower work chained (`sideEffects`). */
export function onAgentEvent(host: EventHost, id: string, rec: Live, event: AgentEvent): void {
  settleUnheard(host, id, rec, event);
  if (event.type === 'prompt-accepted') return;
  if (event.type === 'done' || event.type === 'failed' || event.type === 'needs-input' || (event.type === 'phase' && event.phase === 'background')) clearTurnWatch(rec);
  else if (event.type === 'phase' && event.phase === 'working') watchTurn(host, id, rec);
  else if (event.type !== 'limits' && event.type !== 'slash-commands') rec.turnWatch?.refresh();
  if (event.type === 'started') {
    rec.unstarted = null;
    rec.agentSessionId = event.agentSessionId;
    rec.kestrelTools = event.kestrelTools;
    rec.kestrelMissing = event.missing ?? [];
    rec.mcpServers = event.mcpServers ?? [];
    host.emitLive(id, { kestrelTools: rec.kestrelTools, kestrelMissing: rec.kestrelMissing, mcpServers: rec.mcpServers });
  }
  if (event.type === 'context') return noteContext(host, id, rec, event.usage);
  // The account's, not the session's: one copy per agent, pushed only when it changed (plan-usage.ts).
  if (event.type === 'limits') return void host.planUsage.note(agentOf(host, id), event.usage);
  if (event.type === 'picked-up') return pickedUp(host.midTurn, id, rec, event.ids);
  if (event.type === 'unread') return unread(host.midTurn, id, rec, event.ids);
  if (event.type === 'outside-allowed') {
    rec.outsideAllowed = true;
    return host.upkeep.schedulePersist(id, rec);
  }
  if (event.type === 'slash-commands') {
    // Kept with the session and sent to whoever watches it; the same list is not sent twice.
    if (JSON.stringify(rec.slashCommands) === JSON.stringify(event.commands)) return;
    rec.slashCommands = event.commands;
    host.emitLive(id, { slashCommands: event.commands });
    return host.upkeep.schedulePersist(id, rec);
  }
  // How the turn ended counts for what a worker node says about the agent (runtime/agent-trouble.ts); on a node a
  // lasting failure is said in its words.
  if (event.type === 'failed') event = host.agentTurns.failed(agentOf(host, id), event);
  if (event.type === 'done' && event.reason === 'complete') host.agentTurns.succeeded(agentOf(host, id));
  host.commands.apply(id, AGENT_LABEL[agentOf(host, id)], event, rec.handle);
  if (event.type === 'tool-output' || event.type === 'background-ended') return;
  if (event.type === 'background-tasks') return host.background.replace(id, event.tasks);
  // The agent's process (re)started or its turn ended: its background list starts over.
  if (event.type === 'started' || event.type === 'done' || event.type === 'failed') host.background.clear(id);
  if (event.type === 'image') return showImage(host, id, rec, event);
  if (event.type === 'mode') return leavePlan(host, id, rec, event.permission);
  if (event.type === 'subagent-output') {
    // Beside the conversation, never in it, and never stored.
    rec.subagents = appendSubagentOutput(rec.subagents, event.id, event.text);
    return host.emitLive(id, { subagents: rec.subagents });
  }
  applyTurnEvent(host, id, rec, event);
}

/** The rest of `onAgentEvent`: an event that belongs to the turn and its transcript. */
function applyTurnEvent(host: EventHost, id: string, rec: Live, event: TurnEvent): void {
  // The user already saw this turn end when the agent went quiet on background work: its run's own
  // end, when that work is over, only settles the accounts (see sideEffects).
  const quiet = event.type === 'done' && rec.endedForUser;
  if (event.type === 'phase') rec.endedForUser = event.phase === 'background';
  if (event.type === 'done' || event.type === 'failed') {
    rec.autopilotTurn = undefined;
    rec.endedForUser = false;
    runEnded(rec);
  }
  const status = liveStatus(event);
  if (status !== undefined) {
    rec.status = status;
    host.emitLive(id, { status });
  }
  if (event.type === 'status') return; // live only: nothing to store
  if (event.type === 'needs-input') rec.pendingInput.add(event.request.id);
  // Who wrote the work in a worktree is read from this when it is reviewed (shared/who-does-what.ts `reviewAuthors`); stored with the transcript below.
  if (changedFiles(event)) rec.wroteAt = Date.now();
  host.apply(id, rec, event);
  if (event.type === 'tool' && isSubagentTool(event.name)) host.emitLive(id, trackSubagent(rec, event));
  if (event.type === 'files-changed') return host.upkeep.scheduleRefresh(id, rec);
  if (event.type === 'tool' && event.status === 'started') host.upkeep.noteLatest(id, rec, event.summary);
  else if (event.type === 'message' && event.done && event.text.trim()) host.upkeep.noteLatest(id, rec, noteFromText(event.text));
  host.queue(rec, () => sideEffects(host, id, rec, event, quiet));
}

async function sideEffects(host: EventHost, id: string, rec: Live, event: AgentEvent, quiet = false): Promise<void> {
  switch (event.type) {
    case 'started':
      await host.workspace.setState(id, 'running', 'Working…');
      return host.upkeep.persist(id, rec);
    case 'needs-input':
      await host.workspace.setState(id, 'attention', `Needs you · ${event.request.title}`, ACTIVITY);
      await host.upkeep.persist(id, rec);
      return host.delegation.onChildState(id, 'attention', event.request.title);
    case 'done':
      rec.usage = addTurnCost(rec.usage, event.costUsd, event.tokens);
      // The scorecard's facts for a part an agent of the book ran (agent-book/parts.ts); nothing for any other session.
      await host.workspace.agentParts.tokens(id, (event.tokens?.input ?? 0) + (event.tokens?.output ?? 0));
      if (event.reason === 'complete') await host.workspace.agentParts.finished(id);
      if (!quiet) return turnEnded(host, id, rec, event.reason, event.timeout);
      await host.upkeep.refreshFiles(id, rec);
      return host.upkeep.flush(id, rec);
    case 'phase':
      // Quiet on background work, the turn is over for the user: the session reads as finished
      // and takes messages, which go into the live run (agents/types.ts).
      if (event.phase === 'background') return turnEnded(host, id, rec, 'complete');
      // It woke by itself (something it left running finished): working again.
      await host.workspace.setState(id, 'running', 'Working…', ACTIVITY);
      return host.delegation.onSessionRunning(id);
    case 'failed':
      return turnFailed(host, id, rec, event);
    default:
  }
}

/**
 * A turn is over. Cards the agent raised cannot be answered any more; Kestrel's own (delegate, move,
 * a review) can: the tool call behind each still waits, and its answer still does something. Those
 * stay pending.
 */
function keepOwnCards(rec: Live): void {
  rec.pendingInput = new Set([...rec.pendingInput].filter((requestId) => rec.kestrelRequests.has(requestId)));
}

/** One of Kestrel's own cards still open after the turn (it stays answerable), or null: what keeps the session needing the user. */
export function openOwnCard(rec: Pick<Live, 'messages' | 'kestrelRequests' | 'keptSteps'>): { title: string } | null {
  return rec.messages.find((m) => m.input && !m.input.resolved && (rec.kestrelRequests.has(m.input.id) || rec.keptSteps.has(m.input.id)))?.input ?? null;
}

/** With one of Kestrel's own cards still open after its turn, the session still needs the user: said on its row. */
async function awaitOwnCards(host: EventHost, id: string, rec: Live): Promise<void> {
  const open = openOwnCard(rec);
  if (open) await host.workspace.setState(id, 'attention', `Needs you · ${open.title}`, ACTIVITY);
}

async function turnFailed(host: EventHost, id: string, rec: Live, event: Extract<AgentEvent, { type: 'failed' }>): Promise<void> {
  host.upkeep.cancelRefresh(rec);
  host.upkeep.cancelNote(rec);
  keepOwnCards(rec);
  host.workspace.setLastReply(id, lastReplyOf(rec.messages));
  host.setQueue(id, rec, afterTurn(rec.queue, 'failed'));
  await host.upkeep.refreshFiles(id, rec);
  const target = rec.reviewTarget;
  if (target) {
    rec.reviewTarget = undefined;
    rec.rebuild = true;
  }
  if (target && !lastingTrouble(event)) {
    await host.workspace.setState(id, 'done', 'Review Autopilot will retry · ' + event.reason.slice(0, 120), ACTIVITY);
  } else await host.workspace.setState(id, 'attention', event.kind === 'auth' ? `${AGENT_LABEL[(await host.workspace.state()).sessions.find((s) => s.id === id)?.agent ?? 'claude']} is not signed in` : `Failed · ${event.reason.slice(0, 120)}`, ACTIVITY);
  await host.upkeep.flush(id, rec);
  releaseWaiters(rec);
  return host.delegation.onChildState(id, 'attention', `failed: ${event.reason.slice(0, 160)}`);
}

/**
 * A turn ended for the user: the session is done (or stopped), its files are refreshed, whoever
 * waited on it hears, and what was queued meanwhile goes as the next turn.
 */
async function turnEnded(host: EventHost, id: string, rec: Live, reason: 'complete' | 'stopped', timeout?: string): Promise<void> {
  host.upkeep.cancelRefresh(rec);
  host.upkeep.cancelNote(rec);
  keepOwnCards(rec);
  // Before its state says the turn is over, so nothing sees the end of a turn without what it ended with.
  host.workspace.setLastReply(id, lastReplyOf(rec.messages));
  rec.userWords = [];
  const end = reason === 'stopped' || rec.stopped ? 'stopped' : 'complete';
  const flush = shouldFlush(rec.queue, end);
  host.setQueue(id, rec, afterTurn(rec.queue, end));
  await host.upkeep.refreshFiles(id, rec);
  const target = rec.reviewTarget;
  rec.reviewTarget = undefined;
  let approved = false;
  if (target) {
    rec.rebuild = true;
    if (end === 'complete' && !timeout && !rec.stopped && (!target.approval || target.verdict)) {
      // Save the checked snapshot before posting. An interrupted or ambiguous host response
      // must not cause the same automatic approval to be sent twice after a restart.
      const saved = await host.workspace.updateReviewWatch(id, target.watchId, mark => ({
        ...mark, watch: { ...mark.watch!, cursor: target.cursor },
      }));
      if (saved && target.approvalCard && !rec.stopped) {
        approved = await host.approveReview?.(id, target) ?? false;
        if (approved) await host.workspace.updateReviewWatch(id, target.watchId, mark => {
          const { approval: _approval, ...watch } = mark.watch!;
          const { lastRequestedChanges: _resolved, ...review } = mark;
          return { ...review, watch: { ...watch, approveNextReview: true } };
        });
      }
    }
  }
  const note = timeout ? TIMEOUT_NOTE + timeout : approved ? 'Review Autopilot approved the verified commit.' : target && end === 'complete'
    ? target.verdict ? UPDATED_REVIEW + VERDICT_LABEL[target.verdict] : 'Review Autopilot finished without a recommendation.'
    : await host.delegation.doneNote(id, end === 'stopped');
  await host.workspace.setState(id, 'done', note, { ...ACTIVITY, completed: end === 'complete', stopped: end === 'stopped' });
  await host.upkeep.flush(id, rec);
  releaseWaiters(rec);
  if (reason !== 'stopped') await host.delegation.onChildState(id, 'done', '');
  // Stopped by another session (`stop_session`): whoever the turn was news for hears it was stopped, and why.
  else await host.delegation.onStopped(id, timeout);
  if (end === 'complete') host.turnComplete(id);
  host.turnOver(id);
  await awaitOwnCards(host, id, rec);
  // The user's queued messages are the next turn; news from other sessions goes along with them.
  if (flush && rec.queue.items.length > 0 && !rec.handle?.busy()) return host.flushQueue(id);
  await host.delegation.drainInbox(id);
}

/** A picture a tool returned: stored under the session's media folder, shown under that tool's result (runtime/images.ts). */
export function showImage(host: Pick<RuntimeHost, 'display' | 'apply' | 'emitLive'>, id: string, rec: Live, event: Extract<AgentEvent, { type: 'image' }>): void {
  const shown = imageCard(host.display, id, rec.messages, event);
  if ('card' in shown) return host.apply(id, rec, shown.card);
  rec.agentOutput = appendOutput(rec.agentOutput, shown.output);
  host.emitLive(id, { agentOutput: rec.agentOutput });
}

/**
 * The user approved a plan and picked a level. The handle already runs at it, so unlike a
 * settings change between turns it is kept: this turn goes on.
 */
function leavePlan(host: Pick<RuntimeHost, 'emitLive' | 'upkeep'>, id: string, rec: Live, permission: PermissionLevel): void {
  if (rec.settings.permission === permission) return;
  rec.settings = { ...rec.settings, permission };
  host.emitLive(id, { settings: rec.settings });
  host.upkeep.schedulePersist(id, rec);
}

function releaseWaiters(rec: Live): void {
  for (const resolve of rec.turnWaiters.splice(0)) resolve();
}
