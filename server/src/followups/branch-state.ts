// Where a session's own branch is, on the computer that has it (`session.branch`): what bringing a run's finished work
// together needs to know of each part, and the push that takes it to another computer. The branch is read by its name, so
// one whose worktree was cleaned up is still found in the project's checkout. Nothing is ever committed or forced.
import { existsSync } from 'node:fs';
import { Refused, type Session } from '@kestrel/agent-contract/core';
import type { GitDefaults } from '@kestrel/git-defaults';
import { DEFAULT_REMOTE } from '@kestrel/git-defaults';
import { defaultFolder } from '@kestrel/agent-contract/projects';
import { BASE_FETCH_TIMEOUT_MS, baseNotFetched, hasRemotes, fetchArgs, fetchFailure, runGitFetch } from '../base-refresh.ts';
import { git } from '../repository/git-run.ts';
import { baseOf, isAncestor } from '../git.ts';
import { dirtyPaths } from '../own-worktree/merge.ts';
import { recordedBase } from '../repository/branch-bases.ts';
import { realPushGit } from '../runtime/node-push.ts';
import { defaultBranchOf, type DefaultBranch } from '../start-base/check.ts';
import type { Workspace } from '../workspace.ts';

const FILES_NAMED = 5;
const SUBJECTS_MAX = 5;
const SUBJECT_CHARS = 200;

export interface BranchState {
  branch: string;
  sha: string;
  /** Files changed and not committed, a few of them by name. */
  uncommitted: { count: number; files: string[] };
  /** Whether the session committed anything of its own. */
  changed: boolean;
  /** Everything it committed is on the project's base branch already. */
  merged: boolean;
  /** The first lines of its own commits, newest first. */
  subjects: string[];
  /** The project's folder with git it worked in, by its id on that computer; absent when that is gone or has none now. */
  folder?: string;
}

/** The session worked in a folder without git: there is no branch, and nothing to bring together. */
export interface PlainWork {
  plain: true;
}

type Defaults = { of(projectId: string | null | undefined): Promise<GitDefaults> };

/** The project's base branch as its remote has it now, or why that could not be read. */
export async function freshBase(repo: string, defaults: GitDefaults): Promise<{ base: DefaultBranch; tip: string; problem: string | null }> {
  const base = await defaultBranchOf(repo, defaults);
  if (!base) throw new Refused('The project has no base branch Kestrel can find. Choose one in the project’s settings.');
  const remote = defaults.remote || DEFAULT_REMOTE;
  const tracking = `refs/remotes/${remote}/${base.name}`;
  const isTracked = base.ref === tracking;
  // A local branch is the base only of a repository with no remote: it may hold commits that were never pushed.
  if (!isTracked && !(await hasRemotes(repo))) return { base, tip: await tipOf(repo, base.ref), problem: null };
  const problem = await runGitFetch(repo, fetchArgs({ remote, merge: `refs/heads/${base.name}`, tracking }), BASE_FETCH_TIMEOUT_MS * 4)
    .then(() => null, (error: unknown) => fetchFailure(error, BASE_FETCH_TIMEOUT_MS * 4));
  if (problem && !isTracked) throw new Refused(baseNotFetched(base.name, remote));
  return { base: { ...base, ref: tracking }, tip: await tipOf(repo, tracking), problem };
}

const tipOf = async (repo: string, ref: string): Promise<string> => (await git(repo, ['rev-parse', '--verify', `${ref}^{commit}`])).trim();

/** What git's reflog says of a commit made in a worktree, a merge's own commit included. A fast-forward or a reset makes none. */
const MADE_HERE = /^(commit|revert)\b|: Merge made by /;

/**
 * The commits of a worktree's branch that are in none of `known` and were not made there, whenever they were made: git's
 * own record of that branch (its reflog) says which it made. One brought in by a merge or a fast-forward is not.
 */
export async function foreignCommits(worktree: string, branch: string, known: readonly string[]): Promise<string[]> {
  const lines = async (args: string[], allowFail = false): Promise<string[]> => (await git(worktree, args, { allowFail })).split('\n').filter(Boolean);
  const logs = await Promise.all(['HEAD', `refs/heads/${branch}`].map((ref) => lines(['log', '-g', '--format=%H %gs', ref, '--'], true)));
  const made = new Set(logs.flat().filter((l) => MADE_HERE.test(l.slice(l.indexOf(' ') + 1))).map((l) => l.slice(0, l.indexOf(' '))));
  const inside = await lines(['log', '--format=%H %h %s', 'HEAD', ...known.map((sha) => `^${sha}`), '--']);
  return inside.filter((l) => !made.has(l.slice(0, l.indexOf(' ')))).map((l) => l.slice(l.indexOf(' ') + 1));
}

/** Where a session's git work can be read: its worktree, or once that is gone the checkout its branch is in. */
async function placeOf(workspace: Pick<Workspace, 'state'>, sessionId: string): Promise<{ session: Session; at: string; worktree: boolean; isOwn: boolean; folder: string | null }> {
  const state = await workspace.state();
  const session = [...state.sessions, ...state.archived.sessions].find((s) => s.id === sessionId);
  if (!session) throw new Refused('That session is no longer in Kestrel.');
  if (!session.branch || session.hostId || session.review || session.aside) throw new Refused(`“${session.title}” has no branch of its own, so its work cannot be brought together with the rest.`);
  // A branch is a session's own when a worktree was made for it, and no other session has a worktree on it.
  const hadWorktree = session.worktreePath !== null || session.worktreeDiscarded;
  const isOwn = hadWorktree && !state.sessions.some((s) => s.id !== session.id && s.startedIn === session.startedIn && s.branch === session.branch && s.worktreePath !== null && !s.hostId);
  const project = state.projects.find((p) => p.id === session.startedIn);
  const own = project && (session.folderId ? project.folders.find((f) => f.id === session.folderId) : defaultFolder(project));
  const known = own?.isGit ? own.id : null;
  if (session.worktreePath && existsSync(session.worktreePath)) return { session, at: session.worktreePath, worktree: true, isOwn, folder: known };
  const folder = project && (own ?? defaultFolder(project));
  if (!folder || !existsSync(folder.path)) throw new Refused(`The work of “${session.title}” is no longer on its computer.`);
  return { session, at: folder.path, worktree: false, isOwn, folder: known };
}

/** By the folder the session itself works in: its project may have others, with git. */
async function isPlainWork(workspace: Pick<Workspace, 'state'>, sessionId: string): Promise<boolean> {
  const state = await workspace.state();
  const session = [...state.sessions, ...state.archived.sessions].find((s) => s.id === sessionId);
  if (!session || session.branch || session.worktreePath || session.worktreeDiscarded || session.hostId || session.review || session.aside) return false;
  const project = state.projects.find((p) => p.id === session.startedIn);
  const folder = project && (session.folderId ? project.folders.find((f) => f.id === session.folderId) : defaultFolder(project));
  return folder?.isGit === false;
}

/**
 * The commits a branch had from its start that are not on the base: its worktree was cut from a checkout that was ahead,
 * or on another branch. Read from the start as it was recorded, whatever is checked out where the branch is read; one that
 * was rebased away from them holds none.
 */
async function inheritedCommits(at: string, branch: string, sha: string, tip: string): Promise<string[]> {
  const start = (await recordedBase(at, branch))?.base;
  if (!start) return [];
  const shared = (await git(at, ['merge-base', '--all', start, sha], { allowFail: true })).split('\n').filter(Boolean);
  return shared.length ? (await git(at, ['log', '--format=%h %s', ...shared, `^${tip}`, '--'])).split('\n').filter(Boolean) : [];
}

export async function branchStateHere(workspace: Pick<Workspace, 'state'>, defaults: Defaults, sessionId: string, push: boolean): Promise<BranchState | PlainWork> {
  if (await isPlainWork(workspace, sessionId)) return { plain: true };
  const { session, at, worktree, isOwn, folder } = await placeOf(workspace, sessionId);
  const branch = session.branch!;
  const sha = (await git(at, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], { allowFail: true })).trim();
  if (!sha) throw new Refused(`The branch ${branch} of “${session.title}” is no longer on its computer.`);
  const files = worktree ? await dirtyPaths(at) : [];
  const [start, base] = await Promise.all([baseOf(at, branch), freshBase(at, await defaults.of(session.startedIn))]);
  const own = (await git(at, ['log', '--no-merges', '--format=%s', `${start ?? base.tip}..${sha}`, '--'], { allowFail: true })).split('\n').filter(Boolean);
  const merged = await isAncestor(at, sha, base.tip);
  const changed = start ? start !== sha : !merged;
  if (changed && !merged && !isOwn) throw new Refused(`“${session.title}” worked on ${branch}, which is not a branch of its own, so its work cannot be told from the rest there.`);
  const inherited = changed && !merged ? await inheritedCommits(at, branch, sha, base.tip) : [];
  if (inherited.length) {
    const named = inherited.slice(0, SUBJECTS_MAX).map((c) => c.slice(0, SUBJECT_CHARS)).join('; ');
    throw new Refused(`“${session.title}” started from work that is not on ${base.base.name}: ${named}${inherited.length > SUBJECTS_MAX ? ` and ${inherited.length - SUBJECTS_MAX} more` : ''}. Rebase ${branch} onto ${base.base.name} without it, or bring it to ${base.base.name} first.`);
  }
  if (push && changed && !merged) {
    if (branch === base.base.name) throw new Refused(`“${session.title}” worked on ${branch} itself, which Kestrel does not push.`);
    if (!(await realPushGit.hasOrigin(at))) throw new Refused(`The project of “${session.title}” has no remote, so its branch cannot be taken to another computer.`);
    const pushed = await realPushGit.push(at, `${sha}:refs/heads/${branch}`);
    if (!pushed.ok) throw new Refused(`The branch ${branch} of “${session.title}” could not be pushed: ${pushed.said}`);
  }
  return { branch, sha, uncommitted: { count: files.length, files: files.slice(0, FILES_NAMED) }, changed, merged: changed && merged, subjects: own.slice(0, SUBJECTS_MAX).map((s) => s.slice(0, SUBJECT_CHARS)), ...(folder ? { folder } : {}) };
}

/** What another computer answered, read strictly: anything else is a Kestrel that says it differently. */
export function asBranchState(raw: unknown): BranchState | PlainWork {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<BranchState & PlainWork>;
  if (o.plain === true) return { plain: true };
  if (typeof o.branch !== 'string' || typeof o.sha !== 'string' || !/^[0-9a-f]{40,64}$/.test(o.sha) || typeof o.uncommitted?.count !== 'number') throw new Refused('Its computer did not say where its branch is.');
  const words = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
  return { branch: o.branch, sha: o.sha, uncommitted: { count: o.uncommitted.count, files: words(o.uncommitted.files).slice(0, FILES_NAMED) }, changed: o.changed === true, merged: o.merged === true, subjects: words(o.subjects).slice(0, SUBJECTS_MAX).map((s) => s.slice(0, SUBJECT_CHARS)), ...(typeof o.folder === 'string' && o.folder ? { folder: o.folder } : {}) };
}
