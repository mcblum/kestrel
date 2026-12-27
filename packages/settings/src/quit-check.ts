// What quitting Kestrel would stop or lose, for the shell's quit check (app/quit-guard.mjs).
// Quitting the app stops the server and every agent it runs, so before it ends the shell asks the
// server this one question, `GET /api/quit-check`, and keeps no count of its own.
//
// Two things hold a quit up (Matt, 2026-11-24), said apart in the dialog:
//   - working: a turn under way. An agent running (`statusOf` 'working'), or a turn paused on the
//     agent's own card (an approval, a question, a plan), which a restart cuts off and whose card it
//     closes (runtime/start-options.ts).
//   - waiting: its turn is done, but one of Kestrel's own cards is still open (`InputCard.kestrel`)
//     that a restart would close. Such a card (handoff, delegate, spawn, ask_session,
//     move_to_project, start_review, add_project, a role's fallback preset) normally has its step
//     stored and survives a restart (shared/waiting-steps.ts), so it holds nothing up. Two cannot: a
//     card raised by an older Kestrel, which stored no step, and one whose answer is being carried
//     out right now, which a restart cuts off part way.
// Any other card a finished turn left survives a restart and holds nothing up: "If the turn is done
// and there's a card, it'll be there when I get back."
//
// Work Kestrel goes on with by itself counts as working too, though no turn is running at that instant (`GoingOn`): a
// turn's end being carried out (its report, its queued messages, the review it is a round of), a review in its rounds, a
// workflow's step. The row says "done" before that is over, so a reading of the rows alone takes the gap between two
// turns for rest, and an update restarted Kestrel in it. What waits for a person never counts: a session whose turn is
// done, a review whose findings are theirs to decide, a design to be signed off, a workflow at a gate.
//
// This is the one meaning of idle: the quit dialog, the desktop's restart when idle, a CLI's update and a worker node's
// updater all ask `quitCheck`, through server/src/quit-check-now.ts.
//
// Only a session this computer runs holds a quit up (Matt, 2026-11-27: "only sessions running on that
// machine count as 'working'"). Quitting stops this server's agents and no others, so a session on
// another computer of the account (`runsOn`, drawn here from the replica) never counts and is never
// named, whatever its state. `runsHere` says which; the window's update notice counts by `workingHere`.
import type { ChatMessage, SessionView } from '@kestrel/agent-contract/core';
import { statusOf } from '@kestrel/agent-contract/core';
import { turnUnderWay } from '@kestrel/agent-contract';
import { survives, type WaitingStep } from './waiting-steps.ts';

export interface QuitSession {
  id: string;
  title: string;
}

export interface QuitCheck {
  /** Sessions with a turn under way, or whose work Kestrel is going on with, and workflow steps under way: quitting cuts that off. */
  working: QuitSession[];
  /** Sessions whose turn is done with one of Kestrel's own cards open: quitting closes that card. */
  waiting: QuitSession[];
}

type Checked = Pick<SessionView, 'id' | 'title' | 'state' | 'note'> & Partial<Pick<SessionView, 'request' | 'stopped' | 'runsOn'>>;
type Hold = 'working' | 'waiting' | null;

const named = (s: Checked): QuitSession => ({ id: s.id, title: s.title.trim() || 'Untitled session' });

/** Whether this computer runs the session, so quitting here would stop it: never one on another computer of the account. */
export const runsHere = (session: Pick<Checked, 'runsOn'>): boolean => !session.runsOn;

/**
 * The sessions with an agent running on this computer: what the window can tell at a glance, without the
 * conversations (the update notice holds Restart while there are any). The quit check itself asks `quitCheck`.
 */
export const workingHere = <S extends Checked>(sessions: readonly S[]): S[] => sessions.filter((s) => runsHere(s) && statusOf(s) === 'working');

/** Whether one of Kestrel's own cards is open in the conversation that a restart would close: one with no stored step waiting on it. */
export const hasOpenKestrelCard = (messages: readonly ChatMessage[], steps: readonly WaitingStep[] = []): boolean => messages.some((m) => m.input?.kestrel === true && !m.input.resolved && !survives(steps, m.input.id));

/** What the quit check reads of a session waiting on the user. */
export interface Conversation {
  messages: readonly ChatMessage[];
  steps?: readonly WaitingStep[];
}

/**
 * What quitting now would do to this session: cut its turn off ('working'), close one of Kestrel's
 * own cards ('waiting'), or nothing. `messages`: its conversation, asked only for a session waiting on the user.
 */
export function quitHold(session: Checked, conversation: () => Conversation | undefined): Hold {
  if (statusOf(session) === 'working') return 'working';
  if (session.state !== 'attention') return null;
  const { messages = [], steps = [] } = conversation() ?? {};
  if (turnUnderWay(messages)) return 'working';
  return hasOpenKestrelCard(messages, steps) ? 'waiting' : null;
}

/** What Kestrel goes on with by itself between turns (server/src/runtime.ts `goingOn`): sessions by id, and workflow steps. */
export interface GoingOn {
  sessions: ReadonlySet<string>;
  runs: readonly QuitSession[];
}

export function quitCheck(sessions: readonly Checked[], messagesOf: (id: string) => Conversation | undefined, goingOn?: GoingOn): QuitCheck {
  const check: QuitCheck = { working: [], waiting: [] };
  for (const s of sessions) {
    if (!runsHere(s)) continue;
    const hold = goingOn?.sessions.has(s.id) ? 'working' : quitHold(s, () => messagesOf(s.id));
    if (hold) check[hold].push(named(s));
  }
  check.working.push(...(goingOn?.runs ?? []));
  return check;
}

/** How long an automatic restart holds new work back: enough for the shell to stop the server, and no more if it does not. */
export const RESTART_HOLD_MS = 60_000;

/** How long the restart's idle check waits for turns admitted before its hold to show as working; past it, no restart. */
export const ADMITTED_WAIT_MS = 10_000;

export const RESTART_HOLD_REFUSAL = 'Kestrel is restarting to install an update. Try again in a moment.';

/** Automatic restart requires an enabled switch and a successful check with no local blockers. */
export function restartWhenIdle(enabled: boolean | undefined, check: QuitCheck | null): boolean {
  return enabled === true && check !== null && check.working.length === 0 && check.waiting.length === 0;
}
