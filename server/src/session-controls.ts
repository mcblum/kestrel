// rename_session, restore_session, compact_session, session_commands and take_back_messages (Matt, 2026-11-29: "The
// orchestrator is the boss and should be able to rename things / compact / tweak"). Each is the user's own action, by
// the function the window's button calls, done to one of the caller's own sessions (`archiveScope`, as for
// `archive_session` and `stop_session`); any other is refused with the reason and no card. A session on another
// computer of the account is reached as the window reaches it: its title and its archive through the account's
// arrangement (nothing asked of that computer), the rest by the same desk-only operation the window sends, carrying who asked (`by`), so
// that computer does it with the same function and leaves the line saying who did it. The rules and the words are in
// shared/session-controls.ts.
import type { Session, SessionView } from '@kestrel/agent-contract/model';
import { Refused } from '@kestrel/agent-contract/refused';
import type { SessionRuntime } from './runtime.ts';
import type { Workspace } from './workspace.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import type { ElsewhereDelegation } from './delegate-elsewhere/delegate.ts';
import { checkAgentTitle } from '@kestrel/agent-host/shared/agent-title';
import { sessionField } from './shared/account-arrangement.ts';
import { idsOf, notReached, unknownSession } from '@kestrel/agent-contract/shared/delegate-elsewhere';
import { archiveScope, restoredLine as backInTheSidebar } from '@kestrel/agent-host/shared/session-archive';
import { archiveElsewhere, archivesOnAccount } from './arrange-elsewhere.ts';
import { NotAnswered } from '@kestrel/held';
import type { ConnectOpArgs } from '@kestrel/agent-contract/shared/connect-ops';
import { restoredOnAccountTold } from './shared/archive-refusal.ts';
import type { Machine } from '@kestrel/agent-contract/shared/machines';
import {
  backgroundStoppedLine,
  commandName,
  commandRefusal,
  commandRetriedLine,
  commandRows,
  commandStoppedLine,
  compactedLine,
  nothingQueued,
  NOTHING_IN_BACKGROUND,
  notItself,
  notYours,
  queuedFrom,
  reasonRefusal,
  renamedLine,
  restoredLine,
  takenBackLine,
  takenBackTold,
  type CommandAction,
} from '@kestrel/agent-contract/shared/session-controls';

/** The session that asked, as the line in the other session names it. */
export interface By {
  sessionId: string;
  title: string;
}

/** The session a tool names, once it is known to be the caller's to act on. */
interface Target {
  id: string;
  title: string;
  /** The computer it runs on, when not this one. */
  machine: Machine | null;
}

type ToolName = 'restore_session' | 'compact_session' | 'session_commands' | 'take_back_messages';

export class SessionControls {
  constructor(
    private readonly rt: SessionRuntime,
    private readonly ws: Workspace,
    private readonly away: ElsewhereDelegation,
  ) {}

  // ---- the caller's side: the tools ---------------------------------------------------------------

  async rename(caller: Session, a: { session?: string; title?: string }): Promise<ToolResult> {
    const target = await this.target(caller.id, a.session, 'rename', { archived: true });
    const checked = checkAgentTitle(a.title ?? '');
    if ('refusal' in checked) throw new Refused(checked.refusal);
    if (!checked.title) throw new Refused('Give the new title: a few words the user will read in the sidebar.');
    const title = checked.title;
    if (target.machine) {
      // The title is the account's arrangement: set here, taken by that computer when it next reads the account.
      await this.ws.arrangement.setElsewhere({ [sessionField(target.id, 'title')]: title });
      return { text: `Renamed "${target.title}" (${target.id}) on ${target.machine.name} to "${title}".` };
    }
    await this.ws.renameSession(target.id, title);
    await this.line(target.id, renamedLine(caller.title, target.title));
    return { text: `Renamed "${target.title}" (${target.id}) to "${title}".` };
  }

  async restore(caller: Session, a: { session?: string; reason?: string }): Promise<ToolResult> {
    const reason = this.reasonOf(a.reason);
    const target = await this.target(caller.id, a.session, 'restore', { archived: true });
    // Another computer's session: its archive is the account's field (session.archive is not held), set back here.
    if (target.machine && (await archivesOnAccount(this.ws, target.id))) return this.restoreOnAccount(caller, { ...target, machine: target.machine });
    // One with no head on the account: its own restore, asked of the computer that holds it through the funnel.
    if (target.machine) await this.there('restore_session', target, 'session.restoreBy', { sessionId: target.id, by: by(caller), ...(reason ? { reason } : {}) });
    else await this.restoreFor(target.id, by(caller), reason);
    return { text: `Restored "${target.title}" (${target.id})${target.machine ? ` on ${target.machine.name}` : ''}, with the sessions its archive took along. It is back in the user's sidebar; nothing was started.` };
  }

  /**
   * restore_session for a session another computer runs whose archive is the account's (issue 123): the account's archive
   * field set back to not archived, here, as the window's Restore does it; that computer carries it out when it next reads
   * the account. The line is left in the caller's conversation, as nothing can be written into that session from here. Not
   * refused when this computer draws it in sight: what it holds of that computer may be behind, and "not archived" is
   * always a value the account may say.
   */
  private async restoreOnAccount(caller: Session, target: Target & { machine: Machine }): Promise<ToolResult> {
    await archiveElsewhere(this.ws, target.id, false);
    this.rt.notice(caller.id, backInTheSidebar(target.title, false), 'info');
    return { text: restoredOnAccountTold(target.title, target.id, target.machine.name) };
  }

  async compact(caller: Session, a: { session?: string }): Promise<ToolResult> {
    const target = await this.target(caller.id, a.session, 'compact');
    if (target.machine) await this.there('compact_session', target, 'session.compact', { sessionId: target.id, by: by(caller) });
    else await this.compactFor(target.id, by(caller));
    return { text: `Compacting "${target.title}" (${target.id})${target.machine ? ` on ${target.machine.name}` : ''}: its agent does it as a turn of its own. You are not told when it ends; check with session_status.` };
  }

  async commands(caller: Session, a: { session?: string; action?: string; command?: string; reason?: string }): Promise<ToolResult> {
    const action = (a.action ?? '').trim();
    const command = a.command?.trim() || undefined;
    const refusal = commandRefusal(action, command);
    if (refusal) throw new Refused(refusal);
    const reason = this.reasonOf(a.reason);
    const target = await this.target(caller.id, a.session, action === 'list' ? 'look at the commands of' : 'stop or retry the commands of');
    const asked = { action: action as CommandAction, ...(command ? { commandId: command } : {}), ...(reason ? { reason } : {}) };
    const result = target.machine ? await this.there('session_commands', target, 'session.commands', { sessionId: target.id, by: by(caller), ...asked }) : await this.commandsFor(target.id, by(caller), asked);
    const where = `"${target.title}" (${target.id})${target.machine ? ` on ${target.machine.name}` : ''}`;
    if (action === 'list') return { text: JSON.stringify((result as { commands?: unknown }).commands ?? []) };
    if (action === 'retry') return { text: `Asked ${where} to run that command again, as the Commands pane's Retry does. You are not told when it ends.` };
    if (action === 'stop_background') return { text: `Stopped the work ${where} left running in the background (${(result as { stopped?: number }).stopped ?? 0}).` };
    return { text: `Stopped that command in ${where}.` };
  }

  /** Set by the delegation: requests taken back on another computer, by id; undefined from a computer that names none. */
  takenBackThere?: (callerId: string, targetId: string, asks: readonly string[] | undefined) => void;

  async takeBack(caller: Session, a: { session?: string }): Promise<ToolResult> {
    const id = (a.session ?? '').trim();
    if (!id) throw new Refused('Name the session: session is the id you sent the message to.');
    if (id === caller.id) throw new Refused('That is this session: it has nothing of yours queued.');
    // Its own messages: any session it queued one to, not only its own sessions.
    const away = await this.away.whereRuns(id);
    if (away) {
      const result = (await this.there('take_back_messages', away, 'session.unqueue', { fromId: caller.id, fromTitle: caller.title, toId: id })) as { taken?: number; work?: boolean; asks?: unknown };
      // The requests taken back, by id (from a computer that names none: all of them): none of them will report. One
      // of this session's still under way there is still expected, and reported on.
      const asks = Array.isArray(result.asks) ? idsOf(result.asks) : undefined;
      if (result.work) await this.away.forgetAsk(caller.id, id, asks);
      if (result.work) this.takenBackThere?.(caller.id, id, asks);
      return { text: takenBackTold(away.title, id, result.taken ?? 0, away.machine.name, result.work === true) };
    }
    const target = (await this.ws.state()).sessions.find((s) => s.id === id);
    if (!target) throw new Refused(`No such session: ${id}.`);
    const { taken, work } = await this.takeBackFor(id, by(caller));
    return { text: takenBackTold(target.title, id, taken, null, work) };
  }

  // ---- the side the session runs on: the user's own action, and the line ----------------------------

  /** Restore an archived session as the user's Restore does (with what its archive took along), and say who did it. */
  async restoreFor(sessionId: string, asked: By, reason?: string): Promise<void> {
    const state = await this.ws.state();
    if (state.sessions.some((s) => s.id === sessionId)) throw new Refused('That session is not archived, so there is nothing to restore.');
    if (!state.archived.sessions.some((s) => s.id === sessionId)) throw new Refused(`No such session: ${sessionId}.`);
    await this.ws.setArchived('session', sessionId, false);
    await this.line(sessionId, restoredLine(asked.title, reason));
  }

  /** Compact as the context popup's Compact does: refused with its reason while it cannot be. */
  async compactFor(sessionId: string, asked: By): Promise<void> {
    await this.rt.compact(sessionId);
    await this.line(sessionId, compactedLine(asked.title));
  }

  /** The Commands pane's list, Stop and Retry, and the background strip's Stop for every piece of work. */
  async commandsFor(sessionId: string, asked: By, a: { action: CommandAction; commandId?: string; reason?: string }): Promise<{ commands?: unknown; stopped?: number; outcome?: string }> {
    const session = await this.live(sessionId);
    const listed = this.rt.commands.list(session.id);
    if (a.action === 'list') return { commands: commandRows(listed) };
    if (a.action === 'stop_background') {
      const running = this.rt.background.list(sessionId);
      if (running.length === 0) throw new Refused(NOTHING_IN_BACKGROUND);
      for (const task of running) await this.rt.stopBackgroundTask(sessionId, task.id);
      await this.line(sessionId, backgroundStoppedLine(asked.title, running.length, a.reason));
      return { stopped: running.length };
    }
    const command = listed.find((c) => c.id === a.commandId);
    if (!command) throw new Refused('That command is not listed for this session any more. List them again with action "list".');
    if (a.action === 'retry') {
      const outcome = await this.rt.retryCommand(sessionId, command.id);
      await this.line(sessionId, commandRetriedLine(asked.title, commandName(command), a.reason));
      return { outcome };
    }
    await this.rt.stopCommand(sessionId, command.id);
    await this.line(sessionId, commandStoppedLine(asked.title, commandName(command), a.reason));
    return {};
  }

  /** Take back what `asked` queued in this session, as the queue's remove does, one message at a time. */
  async takeBackFor(sessionId: string, asked: By): Promise<{ taken: number; work: boolean; asks: string[] }> {
    const session = await this.live(sessionId);
    const rec = await this.rt.recordFor(session);
    const mine = queuedFrom(rec?.queue.items ?? [], asked.sessionId);
    if (mine.length === 0) throw new Refused(nothingQueued(session.title));
    for (const m of mine) await this.rt.removeQueued(sessionId, m.id, true);
    const work = mine.some((m) => m.from?.kind === 'work');
    // A turn it no longer asked for is not its news.
    if (work && !rec?.askers.includes(asked.sessionId)) {
      await this.away.unlisten({ targetId: sessionId, whoId: asked.sessionId, as: 'asker' });
    }
    await this.line(sessionId, takenBackLine(asked.title, mine.length));
    return { taken: mine.length, work, asks: mine.flatMap((m) => (m.from?.kind === 'work' && m.from.askId ? [m.from.askId] : [])) };
  }

  // ---- shared ---------------------------------------------------------------------------------------

  /**
   * The session `raw` names, when it is the caller's own (`archiveScope`: one it started by a link, or one of a
   * workstream it leads), here or on another computer; else refused with the reason. `archived`: an archived one counts.
   */
  private async target(callerId: string, raw: string | undefined, verb: string, opts: { archived?: boolean } = {}): Promise<Target> {
    const id = (raw ?? '').trim();
    if (!id) throw new Refused('Name the session: session is its id (session_status lists the sessions you started).');
    const away = await this.away.whereRuns(id);
    const state = await this.ws.state();
    const here: Pick<SessionView, 'id' | 'title'> | undefined = state.sessions.find((s) => s.id === id) ?? (opts.archived ? state.archived.sessions.find((s) => s.id === id) : undefined);
    const found = away ?? here;
    if (!found) throw new Refused(unknownSession(id));
    const { links, workstreams } = await this.away.relations();
    // An archived session's links are out of the state: the stored ones say who started it.
    const stored = !away && opts.archived && !state.sessions.some((s) => s.id === id) ? (await this.ws.archivePlan(id, { refuse: false })).links : [];
    const scope = archiveScope(callerId, id, [...links, ...stored], workstreams);
    if (scope === 'self') throw new Refused(notItself(verb));
    if (scope === 'ask') throw new Refused(notYours(found.title, verb));
    return { id, title: found.title, machine: away?.machine ?? null };
  }

  /**
   * One operation on a session another computer runs, through the funnel (@kestrel/held), which finds that computer
   * and runs the same handler there; refused with its reason, or, with no answer, `notReached`'s (unknown, not done).
   */
  private async there<K extends 'session.compact' | 'session.commands' | 'session.unqueue' | 'session.restoreBy'>(tool: ToolName, target: { title: string; machine: Machine | null }, op: K, args: ConnectOpArgs[K]): Promise<unknown> {
    const name = target.machine?.name ?? 'The computer that runs it';
    if (!this.rt.elsewhere) throw new Refused(notConnectedTold(target.title, name));
    try {
      return await this.rt.held.perform(op, args);
    } catch (error) {
      if (error instanceof NotAnswered) throw new Refused(notReached(tool, target.title, name, error.message));
      if (error instanceof Refused) throw new Refused(`${name} refused it: ${error.message}`);
      throw error;
    }
  }

  private reasonOf(raw: string | undefined): string | undefined {
    const reason = (raw ?? '').trim();
    const refusal = reasonRefusal(reason);
    if (refusal) throw new Refused(refusal);
    return reason || undefined;
  }

  private async live(sessionId: string): Promise<Session> {
    const session = (await this.ws.state()).sessions.find((s) => s.id === sessionId);
    if (!session) throw new Refused(`No such session: ${sessionId}.`);
    await this.rt.recordFor(session);
    return session;
  }

  /** The line in the session it was done to: who did it, and why when a reason was given. */
  private async line(sessionId: string, text: string): Promise<void> {
    const state = await this.ws.state();
    const session = state.sessions.find((s) => s.id === sessionId) ?? state.archived.sessions.find((s) => s.id === sessionId);
    if (session) await this.rt.recordFor(session as Session);
    this.rt.notice(sessionId, text, 'info');
  }
}

const by = (caller: Pick<Session, 'id' | 'title'>): By => ({ sessionId: caller.id, title: caller.title });
const notConnectedTold = (title: string, machineName: string) => `"${title}" runs on ${machineName}, and Kestrel Connect is not connected on this computer, so it cannot be asked. Nothing was done.`;
