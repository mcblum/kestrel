// A project's folder made ready for a session whose conversation the agent carries on there: a session
// with no project moving into one (`move_to_project`, runtime/move-project.ts) and an imported session's
// first message (runtime/continue-import.ts). As a new session's bring-up does: in a repository a
// worktree of its own (cut from `start`), the project's untracked files and its setup script; in a plain
// folder the folder itself. Then `carry` (the agent's fork and the one write). Anything made is removed
// again when any of it fails, so a failure leaves the session as it was, and the error goes on.
import { join } from 'node:path';
import { deleteBranch } from '../repository/git-branches.ts';
import { createWorktree, oneAtATime, removeWorktree, type Worktree, type WorktreeStart } from '../git.ts';
import type { Project, ProjectFolder, Session } from '@kestrel/agent-contract/core';
import { copiedNotice, copyIntoWorktree, resolveEnv } from '../project-env/resolve.ts';
import { scriptFailure } from '@kestrel/setup';
import { Refused } from '@kestrel/agent-contract/core';
import type { BringUpHost } from './bring-up.ts';
import { runSetup } from './project-scripts.ts';
import type { Live } from './record.ts';

export type CarryHost = Pick<BringUpHost, 'dataDir' | 'gitPrefs' | 'projectEnv' | 'projectScripts' | 'notice' | 'onEvent'>;

/** Where the conversation is carried on: its folder, and the worktree made for it there (null in a plain folder). */
export interface CarriedTo {
  directory: string;
  made: Worktree | null;
}

/**
 * `source`, a folder of `project` that exists, made ready for `session`, then `carry(where)`. `start`: where a
 * new worktree starts (the checkout's HEAD when absent). The caller has checked a plain folder is free.
 */
export async function carryInto<T>(host: CarryHost, session: Pick<Session, 'id' | 'title'>, rec: Live, target: { project: Project; source: ProjectFolder; start?: WorktreeStart }, carry: (where: CarriedTo) => Promise<T>): Promise<T> {
  const { project, source, start } = target;
  const made = source.isGit ? await createWorktree(source.path, join(host.dataDir, 'worktrees'), session.id, session.title, await host.gitPrefs.prefixForNewBranch(), start) : null;
  const directory = made?.path ?? source.path;
  try {
    // As for a new session there: the project's untracked files, then its setup script.
    const envSettings = await host.projectEnv.all();
    if (made) {
      const files = await copyIntoWorktree(envSettings, project.id, source.path, directory);
      const copied = copiedNotice(files.copied);
      if (copied) host.notice(session.id, copied, 'info');
      files.problems.forEach((problem) => host.notice(session.id, problem, 'warning'));
    }
    const environment = await resolveEnv(envSettings, project.id, source.path);
    environment.problems.forEach((problem) => host.notice(session.id, problem, 'warning'));
    const setup = await runSetup(host.projectScripts, { sessionId: session.id, project, source, where: { directory, branch: made?.branch ?? null, base: made?.base ?? null }, env: environment.env, emit: (event) => host.onEvent(session.id, rec, event) });
    const failure = setup && scriptFailure('setup', setup);
    if (failure) throw new Refused(failure);
    return await carry({ directory, made });
  } catch (error) {
    if (made) {
      await removeWorktree(source.path, made.path).catch(() => undefined);
      await oneAtATime(source.path, () => deleteBranch(source.path, made.branch)).catch(() => undefined);
    }
    throw error;
  }
}
