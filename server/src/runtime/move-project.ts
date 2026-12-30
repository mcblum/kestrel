// A session with no project moves into one, keeping its conversation (Matt, 2026-11-20): it asked
// about something, found the project the work belongs in, and the user agreed (`move_to_project`,
// delegation.ts). Done between turns, as a fork is: the project's folder is made ready for the session
// (runtime/carry-over.ts, which an imported session's first message uses too), the agent's own SDK
// copies the conversation to work there (`fork`, agents/types.ts), and only once both worked is the
// session's row changed, in one write. A failed move leaves the session as it was.
import { existsSync } from 'node:fs';
import { AGENT_LABEL, Refused, type Project, type ProjectFolder, type Session } from '@kestrel/agent-contract/core';
import { kindWrites, partKind } from '@kestrel/agent-contract/core';
import type { SessionRuntime } from '../runtime.ts';
import { DEFAULT_PERMISSION } from '@kestrel/agent-contract/core';
import type { BringUpHost } from './bring-up.ts';
import { carryInto } from './carry-over.ts';
import type { Live } from './record.ts';

/** Why this session's conversation cannot be carried into a project, or null when it can. One wording, for the tool and the move. */
export function moveRefusal(host: Pick<BringUpHost, 'adapters'>, session: Pick<Session, 'agent' | 'startedIn'>, rec: Pick<Live, 'agentSessionId' | 'guest'> | undefined): string | null {
  if (session.startedIn) return 'This session is already in a project. A session in a project stays there: when the task belongs in another project, call handoff (with archive_self when this session has nothing left to do).';
  if (rec?.guest) return 'This session works in another session’s worktree and cannot move.';
  if (!host.adapters[session.agent]?.fork) return `${AGENT_LABEL[session.agent]} in Kestrel cannot carry a conversation into another folder. Call handoff instead: a new session starts in the project with your summary.`;
  return null;
}

/**
 * Move `session` into `source`, a folder of `project`. `from`: the folder its conversation is held
 * in now. Returns the folder it works in from here on. Throws `Refused` with the reason, with the
 * session unchanged.
 */
export async function moveToProject(host: BringUpHost, session: Session, rec: Live, project: Project, source: ProjectFolder, from: string, assignment: Awaited<ReturnType<SessionRuntime['assignmentForMove']>>): Promise<{ directory: string; branch: string | null }> {
  const refusal = moveRefusal(host, session, rec);
  if (refusal) throw new Refused(refusal);
  const fork = host.adapters[session.agent]!.fork!;
  if (!rec.agentSessionId) throw new Refused('This session never got far enough to have a conversation to move.');
  const agentSessionIdNow = rec.agentSessionId;
  if (!existsSync(source.path)) throw new Refused(`${source.path} no longer exists. Remove it from ${project.name} and add it again.`);
  if (!source.isGit) host.checkPlainFolderFree(project, source, (await host.workspace.state()).sessions);
  const { start } = source.isGit ? await host.baseRefresh.startFromDefault(source.path, await host.gitDefaults.of(project.id)) : { start: undefined };
  return carryInto(host, session, rec, { project, source, ...(start ? { start } : {}) }, async ({ directory, made }) => {
    const agentSessionId = await fork(agentSessionIdNow, { from, to: directory }).catch((error: unknown) => {
      throw new Refused(`The agent could not carry the conversation over: ${error instanceof Error ? error.message : String(error)}`);
    });
    // With no project it could only read; in one it works as a new session there would.
    // A model or effort the user asked for stays: only the role comes from the project, with no other preset to fall back on.
    const isChosen = rec.modelChosen && !rec.roleRun;
    const runner = isChosen ? undefined : assignment?.runner;
    const roleRun = assignment && isChosen ? { ...assignment.roleRun, tried: [] } : assignment?.roleRun;
    const permission = assignment && !kindWrites(partKind(assignment.roleRun)) ? 'readonly'
      : rec.settings.permission === 'readonly' ? DEFAULT_PERMISSION : rec.settings.permission;
    const settings = { ...rec.settings, permission, ...(runner ? { model: runner.model, effort: runner.effort, fast: runner.fast } : {}) };
    // One write: the project, its worktree, and the conversation as copied there. Stopped before it, the session has
    // not moved; after it, it has moved whole, and its next turn resumes the copy in the new folder.
    await host.workspace.moveToProject(session.id, { projectId: project.id, folderId: source.id, ...(assignment ? { ranBy: assignment.ranBy ?? null } : {}), worktree: made ? { path: made.path, branch: made.branch } : null }, { agentSessionId, settings, ...(assignment ? { roleRun, modelChosen: true } : {}) });
    // The agent is started again from the copy, in the new folder, with its next turn.
    void rec.handle?.close?.().catch(() => undefined);
    rec.handle = null;
    rec.agentSessionId = agentSessionId;
    rec.base = made?.base ?? null;
    rec.settings = settings;
    if (assignment) {
      rec.roleRun = roleRun!;
      rec.modelChosen = true;
    }
    host.endRunning(session.id);
    await host.upkeep.persist(session.id, rec);
    return { directory, branch: made?.branch ?? null };
  });
}
