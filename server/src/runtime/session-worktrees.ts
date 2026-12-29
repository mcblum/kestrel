// A session's worktree and what becomes of it: deleting a session (and what it leaves in its
// repository), discarding a worktree, finding the main checkout one was cut from, Settings →
// Worktrees (runtime/worktree-list.ts), and the startup pass over worktrees removed outside Kestrel.
// Moved out of runtime.ts as it was (0.0.18); the runtime keeps the methods callers use.
import { existsSync, realpathSync } from 'node:fs';
import { hasCheckedOut, isWorktreeOf, recordBase, recordedBase } from '../repository/branch-bases.ts';
import { addNewBranchWorktree, addWorktreeOn } from '../repository/git-branches.ts';
import { git } from '../repository/git-run.ts';
import { keepStart, oneAtATime, removeWorktree } from '../git.ts';
import type { AgentEvent } from '@kestrel/agent-contract';
import { copyIntoWorktree, resolveEnv } from '../project-env/resolve.ts';
import { runSetup, SetupFailed } from './project-scripts.ts';
import type { Project, ProjectFolder, Session, WorkspaceState } from '@kestrel/agent-contract/core';
import { resolveStartedFolder } from '@kestrel/agent-contract/projects';
import type { BulkRemoval } from '@kestrel/agent-contract/delegation';
import { IDLE_DAYS_DEFAULT } from '@kestrel/settings';
import type { WorktreeList } from '../worktree-cleanup.ts';
import { deleteBranchIfMerged, deleteLocalBranch, discardWorktreeFolder, pruneWorktrees } from '../worktree-landing.ts';
import { worktreeRepo } from '@kestrel/agent-host/worktree-repo';
import { Refused } from '@kestrel/agent-contract/core';
import type { RuntimeHost } from './host.ts';
import { WorktreeLists } from './worktree-list.ts';

/** The row note of a session whose worktree folder was removed outside Kestrel. */
const LOST_WORKTREE_NOTE = 'Its worktree folder is gone';

export type WorktreesHost = Pick<RuntimeHost, 'workspace' | 'records' | 'agents' | 'upkeep' | 'background' | 'commands' | 'display' | 'attachments' | 'now' | 'endRunning'> & Partial<Pick<RuntimeHost, 'projectScripts' | 'projectEnv' | 'onEvent' | 'notice'>>;

/** Where a worktree made again came from (worker-nodes.md 17.3). */
export type RestoredFrom = 'branch' | 'origin' | 'merged';

const RESTORED_FROM: Readonly<Record<RestoredFrom, string>> = {
  branch: 'its branch on this computer',
  origin: 'its branch on origin',
  merged: "the latest of its project's default branch: its pull request was merged and its branch deleted, so it carries on from where its work landed",
};

/** Whether a ref names a commit in this repository. */
const hasRef = async (repo: string, ref: string): Promise<boolean> => (await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true })).trim() !== '';
/**
 * Whether origin says it no longer has `branch`. Origin's HEAD is asked for beside it, so an origin that did not answer
 * (offline, no access: no lines at all) is "not known" and never taken for "gone".
 */
const branchGoneFromOrigin = async (repo: string, branch: string): Promise<boolean> => {
  const lines = (await git(repo, ['ls-remote', 'origin', 'HEAD', `refs/heads/${branch}`], { allowFail: true })).split('\n').filter((line) => line.trim() !== '');
  return lines.length > 0 && !lines.some((line) => line.endsWith(`\trefs/heads/${branch}`));
};

export class SessionWorktrees {
  /** Settings → Worktrees: the list, cached a minute, and removing several (runtime/worktree-list.ts). */
  private readonly lists: WorktreeLists;

  /**
   * `idleDays`: the account's idle days (shared/account-cleanup.ts), which Settings → Storage's rule reads. `safely`:
   * runs a safe removal (the automatic one, Storage's) while the runtime holds the worktree against new turns, after it
   * looked again; it throws, with the reason, to keep it.
   */
  constructor(
    private readonly host: WorktreesHost,
    idleDays: () => Promise<number> = async () => IDLE_DAYS_DEFAULT,
    private readonly safely: (sessionId: string, remove: () => Promise<void>) => Promise<void> = (_id, remove) => remove(),
    uncommittedApart?: (worktree: string) => Promise<number | null>,
  ) {
    this.lists = new WorktreeLists({
      state: () => host.workspace.state(),
      now: () => host.now(),
      mainCheckoutOf: (session, state) => this.mainCheckoutOf(session, state),
      checkoutOf: (id) => this.checkoutOf(id),
      discard: async (id, safe) => void (await this.discardWorktree(id, false, true, safe)),
      idleDays,
      ...(uncommittedApart ? { uncommittedApart } : {}),
    });
  }

  /**
   * Delete a session for good: its record, its conversation and its links. Its worktree folder is
   * removed too, with anything in it that was never committed; its branch is left in the
   * repository, so committed work can still be found there. A session that is working must be
   * stopped first.
   */
  async deleteSession(sessionId: string, cleanOnly = false): Promise<void> {
    const { workspace, records, upkeep } = this.host;
    // An archived session can be deleted too, so look in both lists.
    const state = await workspace.state();
    const session = [...state.sessions, ...state.archived.sessions].find((s) => s.id === sessionId);
    if (!session) throw new Refused(`No such session: ${sessionId}`);
    if (session.state === 'running' || session.state === 'attention') throw new Refused(`"${session.title}" is still working. Stop it before deleting it.`);
    const project = [...state.projects, ...state.archived.projects].find(p => p.id === session.startedIn) ?? null;
    // Git itself refuses changed or untracked files. Leave the record intact on refusal.
    if (cleanOnly) await this.removeCheckout(session, project, false);
    const rec = records.get(sessionId);
    if (rec) {
      // A pending detail write after deletion would recreate the record or violate its foreign key.
      upkeep.cancelTimers(rec);
      if (cleanOnly) {
        await rec.chain;
        upkeep.cancelTimers(rec);
      }
      await rec.handle?.close?.().catch(() => undefined);
      rec.handle = null;
      records.delete(sessionId);
    }
    if (!cleanOnly) await this.removeCheckout(session, project, true);
    this.host.background.forget(sessionId);
    this.host.commands.forget(sessionId);
    this.host.agents.delete(sessionId);
    await workspace.deleteSession(sessionId);
    this.host.display.removeMedia(sessionId);
    this.host.attachments.removeSession(sessionId);
  }

  /**
   * What a deleted session leaves in its repository: the worktree folder goes, and its branch goes
   * too when nothing is lost with it (`deleteBranchIfMerged`); a branch with commits of its own is
   * kept, so committed work can still be found. A failure is logged and the delete carries on.
   */
  private async removeCheckout(session: Session, project: Project | null, force: boolean): Promise<void> {
    const hadWorktree = session.worktreePath !== null || session.worktreeDiscarded === true;
    if (!hadWorktree) return;
    const repo = (session.worktreePath ? worktreeRepo(session.worktreePath) : null) ?? resolveStartedFolder(project, session)?.path;
    if (!repo || !existsSync(repo)) return;
    try {
      if (session.worktreePath && existsSync(session.worktreePath)) await this.assertOwn(session, project);
      if (session.worktreePath && existsSync(session.worktreePath)) await removeWorktree(repo, session.worktreePath, force);
      if (session.branch) await deleteBranchIfMerged(repo, session.branch);
    } catch (error) {
      if (!force) throw error;
      console.error('[kestrel] could not clean up after', session.id, error);
    }
  }

  /**
   * A reply to a session whose worktree Kestrel removed (`worktreeRemoved`, worker-nodes.md 17.3) makes it again at the
   * same path, so every agent resumes its own conversation there (Claude Code keys it by the folder; Codex and OpenCode by
   * their own ids): from the local branch, else `origin/<branch>`. The project's
   * untracked files are copied in and its setup script runs, as for a new worktree. One function for every provider:
   * it runs before the agent is brought up. Resolves with where it came from; null for a session that needs nothing.
   * Refused, saying why, when the branch is found nowhere or the worktree cannot be made.
   */
  async restoreWorktree(sessionId: string): Promise<RestoredFrom | null> {
    const state = await this.host.workspace.state();
    const session = state.sessions.find((s) => s.id === sessionId) ?? state.archived.sessions.find((s) => s.id === sessionId);
    if (!session || !session.worktreeDiscarded || !session.worktreeRemoved || !session.branch) return null;
    const path = session.worktreeRemoved;
    const branch = session.branch;
    const project = [...state.projects, ...state.archived.projects].find((p) => p.id === session.startedIn) ?? null;
    const source = resolveStartedFolder(project, session);
    const checkout = source?.path;
    if (!project || !source || !checkout || !existsSync(checkout)) throw new Refused(`Kestrel cannot find the checkout "${session.title}"’s worktree was made from, so it cannot be made again.`);
    if (existsSync(path)) throw new Refused(`Something is already at ${path}, where "${session.title}"’s worktree was: move it away, then reply again.`);
    // git forgets the removed worktree first (its own queue), so the path can be used again.
    await pruneWorktrees(checkout).catch(() => undefined);
    const from = await oneAtATime(checkout, async (): Promise<RestoredFrom> => {
      // A branch made again is a new one to git, and the session's all the same: its base goes with it.
      const start = await recordedBase(checkout, branch);
      const keepBase = async () => { if (start) await recordBase(path, branch, start); };
      if (await hasRef(checkout, `refs/heads/${branch}`)) {
        await addWorktreeOn(checkout, path, branch);
        return 'branch';
      }
      // A merged session's `origin/<branch>` may be a stale tracking ref of a branch the host deleted on merge: origin is
      // asked, and when it says the branch is gone the session carries on from the default branch, where its work landed.
      const goneFromOrigin = session.request === 'merged' && (await branchGoneFromOrigin(checkout, branch));
      if (!goneFromOrigin && !(await hasRef(checkout, `refs/remotes/origin/${branch}`))) await git(checkout, ['fetch', '--quiet', 'origin', `refs/heads/${branch}:refs/remotes/origin/${branch}`], { allowFail: true });
      if (!goneFromOrigin && (await hasRef(checkout, `refs/remotes/origin/${branch}`))) {
        await addNewBranchWorktree(checkout, { path, branch, start: `origin/${branch}`, track: true }, keepBase);
        return 'origin';
      }
      // Never from the commit the branch was cut from: where both are gone, what is still recorded of it (git keeps a deleted
      // branch's settings when the config is locked) cannot say whether it had commits, and they would be passed over in silence.
      // Merged and its branch deleted (the host's "delete source branch", or the merge policy's): its work is in the
      // default branch, so it carries on from there, on a branch of the same name (Matt, 2026-12-12).
      if (session.request === 'merged') {
        await git(checkout, ['fetch', '--quiet', 'origin'], { allowFail: true });
        const originHead = async () => (await git(checkout, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { allowFail: true })).trim();
        // A checkout made with `git init` and a remote added later has no origin/HEAD until git asks origin for it.
        const head = (await originHead()) || ((await git(checkout, ['remote', 'set-head', 'origin', '--auto'], { allowFail: true })), await originHead());
        if (head.startsWith('origin/') && (await hasRef(checkout, `refs/remotes/${head}`))) {
          await addNewBranchWorktree(checkout, { path, branch, start: head }, keepBase);
          return 'merged';
        }
      }
      throw new Refused(`The branch of "${session.title}" is on neither this computer nor origin, so its worktree cannot be made again.`);
    });
    await keepStart(path, branch);
    await this.host.workspace.attachWorktree(sessionId, { path: realpathSync(path), branch });
    this.lists.forget();
    await this.setUp(sessionId, project, source, path, branch);
    this.host.notice?.(sessionId, `Kestrel checked this session's worktree out again from ${RESTORED_FROM[from]}.`, 'info');
    return from;
  }

  /** What a new worktree gets before its agent starts: the project's untracked files and its setup script. */
  private async setUp(sessionId: string, project: Project, source: ProjectFolder, directory: string, branch: string): Promise<void> {
    const { projectEnv, projectScripts } = this.host;
    if (!projectEnv || !projectScripts) return;
    const settings = await projectEnv.all();
    const files = await copyIntoWorktree(settings, project.id, source.path, directory);
    files.problems.forEach((problem) => this.host.notice?.(sessionId, problem, 'warning'));
    const environment = await resolveEnv(settings, project.id, source.path);
    const rec = this.host.records.get(sessionId);
    const emit = (event: AgentEvent) => (rec && this.host.onEvent ? this.host.onEvent(sessionId, rec, event) : undefined);
    const outcome = await runSetup(projectScripts, { sessionId, project, source, where: { directory, branch, base: null }, env: environment.env, emit });
    if (outcome && outcome.status !== 'ok') throw new SetupFailed(outcome);
  }

  /** End a session's agent process, for a session whose worktree is going or gone: it has nowhere to work. */
  private async endAgent(sessionId: string): Promise<void> {
    const rec = this.host.records.get(sessionId);
    if (rec) {
      this.host.upkeep.cancelRefresh(rec);
      await rec.handle?.close?.().catch(() => undefined);
      rec.handle = null;
    }
    this.host.endRunning(sessionId);
  }

  /**
   * At startup: a session whose worktree folder no longer exists is marked as one whose worktree
   * was removed, with a note that says so, instead of looking usable until a reply is refused.
   * Says how many. Runs before `pruneWorktrees`.
   */
  async markLostWorktrees(): Promise<number> {
    const { workspace } = this.host;
    const state = await workspace.state();
    const missing = [...state.sessions, ...state.archived.sessions].filter((s) => s.worktreePath !== null && !existsSync(s.worktreePath));
    // Sample data names worktrees that never existed; only a session an agent really ran can lose one.
    const lost: Session[] = [];
    for (const s of missing) if ((await workspace.storedDetail(s.id))?.agentSessionId !== undefined) lost.push(s);
    for (const s of lost) {
      await this.endAgent(s.id);
      await workspace.discardWorktree(s.id);
      await workspace.setState(s.id, s.state, LOST_WORKTREE_NOTE);
    }
    return lost.length;
  }

  /** At startup: every project's repository forgets worktrees whose folders are gone. */
  async pruneWorktrees(): Promise<void> {
    const state = await this.host.workspace.state();
    const repos = [...state.projects, ...state.archived.projects].flatMap((p) => p.folders.filter((f) => f.isGit && existsSync(f.path)).map((f) => f.path));
    await Promise.all([...new Set(repos)].map((repo) => pruneWorktrees(repo).catch((error) => console.error('[kestrel] could not prune worktrees in', repo, error))));
  }

  /**
   * A session's worktree and the main checkout it was cut from, for merging it locally or discarding
   * it (worktree-landing.ts). Refused, saying why, when it has none, or something else is where it was.
   */
  async checkoutOf(sessionId: string): Promise<{ session: Session; checkout: string; worktree: string; branch: string }> {
    const state = await this.host.workspace.state();
    // An archived session still has its worktree, and Settings → Worktrees can remove it.
    const session = state.sessions.find((s) => s.id === sessionId) ?? state.archived.sessions.find((s) => s.id === sessionId);
    if (!session) throw new Refused(`No such session: ${sessionId}`);
    if (session.worktreeDiscarded) throw new Refused(`The worktree of "${session.title}" was already discarded.`);
    if (!session.worktreePath || !session.branch) throw new Refused(`"${session.title}" works in the main checkout, so it has no worktree of its own.`);
    if (!existsSync(session.worktreePath)) throw new Refused(`The worktree ${session.worktreePath} is gone.`);
    await this.assertOwn(session, [...state.projects, ...state.archived.projects].find((p) => p.id === session.startedIn) ?? null);
    const checkout = this.mainCheckoutOf(session, state);
    if (!checkout) throw new Refused(`Kestrel cannot find the main checkout that "${session.title}"’s worktree belongs to.`);
    return { session, checkout, worktree: session.worktreePath, branch: session.branch };
  }

  /**
   * Refuses when what is at a session's worktree path is not a worktree of the repository the session started in: another
   * checkout may have been put there, and what it says of itself is no proof. The folder the session started in says
   * which repository it is. When that is not known any more (an older session, a folder taken off the project), the
   * worktree itself has to be on the session's branch: that a repository has the branch says nothing about this worktree.
   */
  private async assertOwn(session: Pick<Session, 'title' | 'worktreePath' | 'branch' | 'startedFolderId'>, project: Project | null): Promise<void> {
    const path = session.worktreePath!;
    const started = project?.folders.find((f) => f.id === session.startedFolderId && f.isGit && existsSync(f.path));
    const repo = started?.path ?? worktreeRepo(path);
    if (repo && (await isWorktreeOf(repo, path)) && (started || (session.branch && (await hasCheckedOut(path, session.branch))))) return;
    throw new Refused(`What is at ${path} is not the worktree of "${session.title}" any more, so Kestrel leaves it alone. Move it away if you want the session's worktree cleaned up.`);
  }

  /** The main checkout a session's worktree was cut from, or null when it cannot be found on disk. */
  private mainCheckoutOf(session: Pick<Session, 'worktreePath' | 'startedIn' | 'startedFolderId'>, state: WorkspaceState): string | null {
    const project = [...state.projects, ...state.archived.projects].find((p) => p.id === session.startedIn) ?? null;
    const checkout = (session.worktreePath ? worktreeRepo(session.worktreePath) : null) ?? resolveStartedFolder(project, session)?.path;
    return checkout && existsSync(checkout) ? checkout : null;
  }

  /** Told when a worktree came or went. Returns the undo. */
  onWorktreesChange(listener: () => void): () => void {
    return this.lists.onChange(listener);
  }

  /** Every session worktree on disk, with its size and whether it is suggested for cleanup (worktree-cleanup.ts). */
  worktrees(refresh = false): Promise<WorktreeList> {
    return this.lists.list(refresh);
  }

  /** Remove several worktrees in one go (shared/stale-worktrees.ts; runtime/worktree-list.ts says which and how). */
  removeWorktrees(which: BulkRemoval | readonly string[]): Promise<{ removed: number; failed: { title: string; reason: string }[] }> {
    return this.lists.remove(which);
  }

  /**
   * Remove a session's worktree (and its branch when asked), ending its agent: the session stays in
   * the list, filed where it landed and marked discarded. `restorable`: Kestrel removed it because its
   * work is safe elsewhere (the merge clean-up, Settings → Storage, the automatic removal), so a reply
   * makes it again at the same path (`restoreWorktree`); without it, the user threw it away and the
   * session can no longer take a reply. `safe`: a removal that must lose nothing (the automatic one, Storage's): what
   * made it safe is asked again now, not taken from an earlier look, and git's own remove (not forced) refuses a
   * worktree something was written into since.
   */
  /** Resolves with whether the branch was deleted: false when that was not asked for or git refused (the session is told). */
  async discardWorktree(sessionId: string, deleteBranch: boolean, restorable = false, safe = false): Promise<boolean> {
    const { session, checkout, worktree, branch } = await this.checkoutOf(sessionId);
    if (session.state === 'running' || session.state === 'attention') throw new Refused(`"${session.title}" is still working. Stop it before discarding its worktree.`);
    const remove = async () => {
      await this.endAgent(sessionId);
      await discardWorktreeFolder(checkout, worktree, branch, false, !safe);
      // Stored as soon as the folder is gone, so a failure deleting the branch never leaves the session pointing at a
      // worktree that is not there (a reply restores from this record).
      await this.host.workspace.discardWorktree(sessionId, restorable ? worktree : undefined);
    };
    await (safe ? this.safely(sessionId, remove) : remove());
    this.lists.forget();
    return deleteBranch && branch ? this.deleteBranchAfter(sessionId, checkout, branch) : false;
  }

  /** The branch goes after its worktree is removed and recorded; when git refuses, it stays and the session is told why. */
  private async deleteBranchAfter(sessionId: string, checkout: string, branch: string): Promise<boolean> {
    try {
      await deleteLocalBranch(checkout, branch);
      return true;
    } catch (error) {
      const reason = error instanceof Error ? error.message.split('\n')[0] : String(error);
      console.error('[kestrel] could not delete the branch', branch, 'after removing its worktree:', reason);
      this.host.notice?.(sessionId, `Kestrel removed this session's worktree but could not delete its local branch ${branch}, so the branch is still there: ${reason}`, 'warning');
      return false;
    }
  }
}
