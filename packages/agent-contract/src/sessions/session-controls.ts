// What an orchestrating agent may do to its own sessions beside stopping them (Matt, 2026-11-29: "The orchestrator is
// the boss and should be able to rename things / compact / tweak"): rename one, restore one archived, compact its
// conversation, stop or retry its commands, and take back what it queued there. Whose sessions these are is
// `archiveScope`'s rule, as for `archive_session` and `stop_session`; taking back a queued message is the caller's own
// message, so any session it queued to. Pure: the rules and every word an agent or the user reads.
import type { SessionCommand } from '../agents/commands.ts';
import type { QueuedMessage } from './queue.ts';

/** What `session_commands` does: list them, stop or retry one, or stop all the work left running in the background. */
export const COMMAND_ACTIONS = ['list', 'stop', 'retry', 'stop_background'] as const;
export type CommandAction = (typeof COMMAND_ACTIONS)[number];

/** Longest reason these tools carry: one line the user reads. */
export const CONTROL_REASON_MAX = 200;
/** The most commands `list` returns, newest first. */
export const COMMANDS_LISTED_MAX = 30;

/** Who did it, as the line in the session it was done to says. */
const bySession = (byTitle: string): string => `the session "${byTitle}"`;
const because = (reason: string | undefined): string => (reason ? `: ${reason}` : '.');

/** Why a session that is not the caller's own is refused: no card, the user can do it. */
export const notYours = (title: string, verb: string): string =>
  `"${title}" is not one of your sessions (you did not start it, and it is not in a workstream you lead), so you cannot ${verb} it. Tell the user; they can do it themselves.`;

/** Why the caller cannot do it to itself. */
export const notItself = (verb: string): string => `That is this session. You ${verb} the sessions you started or lead, not yourself.`;

/** A reason too long for one line, or null. */
export const reasonRefusal = (reason: string): string | null => (reason.length > CONTROL_REASON_MAX ? `The reason is ${reason.length} characters; keep it to ${CONTROL_REASON_MAX}.` : null);

// ---- the lines in the session it was done to ----------------------------------------------------

export const renamedLine = (byTitle: string, was: string): string => `Renamed by ${bySession(byTitle)} (it was "${was}").`;
export const restoredLine = (byTitle: string, reason?: string): string => `Restored by ${bySession(byTitle)}${because(reason)}`;
export const compactedByLine = (byTitle: string): string => `Compacted at the request of ${bySession(byTitle)}.`;
export const commandStoppedLine = (byTitle: string, what: string, reason?: string): string => `${capital(bySession(byTitle))} stopped the command "${what}"${because(reason)}`;
export const commandRetriedLine = (byTitle: string, what: string, reason?: string): string => `${capital(bySession(byTitle))} asked for the command "${what}" to run again${because(reason)}`;
export const backgroundStoppedLine = (byTitle: string, count: number, reason?: string): string => `${capital(bySession(byTitle))} stopped ${count === 1 ? 'the work' : `all ${count} pieces of work`} left running in the background${because(reason)}`;
export const takenBackLine = (byTitle: string, count: number): string => `${capital(bySession(byTitle))} took back ${count === 1 ? 'the message it had queued' : `the ${count} messages it had queued`}.`;

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// ---- commands ---------------------------------------------------------------------------------------

/** A command as `list` gives it: what an agent needs to stop or retry one. */
export interface CommandRow {
  id: string;
  what: string;
  status: SessionCommand['status'];
  background: boolean;
}

/** What a command is called in a line: its label, else its description, short. */
export const commandName = (c: Pick<SessionCommand, 'label' | 'description'>): string => (c.label ?? c.description).replace(/\s+/g, ' ').trim().slice(0, 80) || 'a command';

/** The session's commands for `list`, newest first, bounded. */
export function commandRows(commands: readonly SessionCommand[]): CommandRow[] {
  return [...commands]
    .sort((a, b) => b.since - a.since)
    .slice(0, COMMANDS_LISTED_MAX)
    .map((c) => ({ id: c.id, what: commandName(c), status: c.status, background: c.taskId !== undefined }));
}

/** Why `session_commands` cannot do `action` as asked, before it is tried; null when it may go. */
export function commandRefusal(action: string, command: string | undefined): string | null {
  if (!(COMMAND_ACTIONS as readonly string[]).includes(action)) return `Unknown action "${action}". Use one of: ${COMMAND_ACTIONS.join(', ')}.`;
  if ((action === 'stop' || action === 'retry') && !command) return `Name the command to ${action}: command is its id, as action "list" gives it.`;
  return null;
}

export const NOTHING_IN_BACKGROUND = 'Nothing is running in the background there, so there is nothing to stop.';

// ---- taking back a queued message -----------------------------------------------------------------

/** The messages `fromId` queued in a session (`ask_session`, `send_note`), not yet sent. */
export const queuedFrom = (items: readonly QueuedMessage[], fromId: string): QueuedMessage[] => items.filter((m) => m.from?.sessionId === fromId);

export const nothingQueued = (title: string): string => `Nothing you sent "${title}" is waiting there: it was delivered already, or you sent nothing. Send a note with send_note if it should know something changed.`;

export const takenBackTold = (title: string, id: string, count: number, machine: string | null, work: boolean): string =>
  `Took back ${count === 1 ? 'the message' : `${count} messages`} you had queued for "${title}" (${id})${machine ? ` on ${machine}` : ''}; it will not get ${count === 1 ? 'it' : 'them'}.${work ? ' You will not be told about a turn you no longer asked for.' : ''}`;
