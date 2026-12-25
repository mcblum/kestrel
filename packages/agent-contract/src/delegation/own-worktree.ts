// A delegated part in a worktree of its own (Matt, 2026-12-17: "we should allow an orchestrator to request a new
// worktree from the current commit ... That way we can branch off of a current commit, do some other work, and bring
// it back."). A `delegate` task for a role in the caller's own project is a guest in the caller's worktree by default
// (shared/worktree-guests.ts), one writer at a time. With `worktree: "own"` Kestrel commits the caller's changed files
// on its branch (the rule `callerPlan` already says for another computer, without the push), and the part starts from
// that exact commit on a branch of its own, alongside any guest. It comes back only when the orchestrator calls
// `merge_part`: a clean merge is committed in the caller's worktree, a conflict leaves that worktree untouched.
//
// Pure and browser-safe: the record kept on the part's row, the one state function, and every line and refusal.
import type { SessionState } from '../core/model.ts';
import { shortSha } from './delegate-elsewhere.ts';

/** Where a `delegate` task with a role works: as a guest in the caller's worktree (the default), or in one of its own. */
export const WORKTREE_CHOICES = ['guest', 'own'] as const;
export type WorktreeChoice = (typeof WORKTREE_CHOICES)[number];

/** How many conflicting files a record keeps and a report names. */
export const CONFLICT_FILES_MAX = 50;

/** The last `merge_part` and how it ended: merged, or in conflict (nothing changed). */
export interface PartMerge {
  status: 'merged' | 'conflict';
  /** The part's commit that was merged, or tried. */
  head: string;
  /** The caller's commit it was merged into (the merge commit when merged), or tried against. */
  into: string;
  /** With a conflict: the files both sides changed, at most `CONFLICT_FILES_MAX`. */
  files?: string[];
  at: number;
}

/** Kept on the part's session row (Session.ownWorktree), through the Persistence facade. */
export interface OwnWorktree {
  /** The session whose worktree it branched from and merges back into (the caller, or the caller's host when the caller is a guest). */
  intoId: string;
  /** The caller's branch and the exact commit the part started from. */
  from: { branch: string; sha: string };
  /** The part's own commit when its last turn ended; absent until one has. */
  head?: string;
  merge?: PartMerge;
}

const isSha = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{40,64}$/.test(v);

/** A branch name another computer reported, safe to name in a refspec: no option, no `..`, no space, no lock suffix. */
export const isBranchName = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 250 && /^[A-Za-z0-9._/-]+$/.test(v) && !v.startsWith('-') && !v.startsWith('/') && !v.endsWith('/') && !v.endsWith('.lock') && !v.includes('..') && !v.includes('//');

/**
 * A part on another computer (Matt, 2026-12-17: "Why can't it send it to another computer? What does it matter if we're
 * using source control?"): a Design or Build part delegated to another computer for the caller's own project, which
 * starts from the caller's pushed commit in a worktree of its own there. Kept on the caller's computer, in the record
 * of its children elsewhere (`ChildElsewhere.part`, shared/delegate-elsewhere.ts), never on a session row: what an
 * own-worktree part keeps, plus the branch its report named and whether that report said it is on `origin`.
 */
export interface PartElsewhere extends OwnWorktree {
  /** The part's own branch there, from its last report; absent until one named it. */
  branch?: string;
  /** Its last report said `head` is on `origin` (pushed, or nothing to push). */
  pushed?: boolean;
}

export function sanitizePartElsewhere(value: unknown): PartElsewhere | null {
  const own = sanitizeOwnWorktree(value);
  if (!own) return null;
  const v = value as Record<string, unknown>;
  return { ...own, ...(isBranchName(v.branch) ? { branch: v.branch } : {}), ...(typeof v.pushed === 'boolean' ? { pushed: v.pushed } : {}) };
}

/** What a report from the part's computer says of its branch when its turn ended (`session.report`'s `branch`). */
export interface ReportedBranch {
  name: string;
  sha: string;
  /** On `origin` now: pushed, or it made no commits to push. */
  pushed: boolean;
}

export function sanitizeReportedBranch(value: unknown): ReportedBranch | null {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  return isBranchName(v.name) && isSha(v.sha) && typeof v.pushed === 'boolean' ? { name: v.name, sha: v.sha, pushed: v.pushed } : null;
}

/** The part's record once a report named its branch: its head and branch kept, a merge recorded before left as it was. */
export const withReportedBranch = (part: PartElsewhere, b: ReportedBranch): PartElsewhere => ({ ...part, branch: b.name, head: b.sha, pushed: b.pushed });

export function sanitizeOwnWorktree(value: unknown): OwnWorktree | null {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const from = (typeof v.from === 'object' && v.from !== null ? v.from : {}) as Record<string, unknown>;
  if (typeof v.intoId !== 'string' || !v.intoId || typeof from.branch !== 'string' || !from.branch || !isSha(from.sha)) return null;
  const m = (typeof v.merge === 'object' && v.merge !== null ? v.merge : {}) as Record<string, unknown>;
  const merge: PartMerge | null = (m.status === 'merged' || m.status === 'conflict') && isSha(m.head) && isSha(m.into) && typeof m.at === 'number'
    ? { status: m.status, head: m.head, into: m.into, at: m.at, ...(m.status === 'conflict' && Array.isArray(m.files) ? { files: m.files.filter((f): f is string => typeof f === 'string').slice(0, CONFLICT_FILES_MAX) } : {}) }
    : null;
  return { intoId: v.intoId, from: { branch: from.branch, sha: from.sha }, ...(isSha(v.head) ? { head: v.head } : {}), ...(merge ? { merge } : {}) };
}

// ---- the state -------------------------------------------------------------------------------

/** Where an own-worktree part stands, for its row and the Scope of Work view (design/scope-of-work/). */
export type PartState = 'working' | 'awaiting-merge' | 'merged' | 'conflict';

/** What the window and a phone get of it on the session's view (SessionView.part): bounded. */
export interface PartView {
  state: PartState;
  /** A part on another computer: that computer's name. Absent for a part on this computer. */
  on?: string;
  /** The part's own branch, when it has one yet. */
  branch: string | null;
  from: { branch: string; sha: string };
  /** With a conflict: the files, at most `CONFLICT_FILES_MAX`. */
  files?: readonly string[];
}

/**
 * The one rule for where a part stands. Working while its turn runs or waits on the user; then merged, or in conflict,
 * while the last `merge_part` was of the commit its last turn ended on; otherwise (no merge yet, or new work since)
 * awaiting merge. Read from stored facts only, never from git.
 */
export function partState(state: SessionState, own: Pick<OwnWorktree, 'head' | 'merge'>): PartState {
  if (state === 'running' || state === 'attention') return 'working';
  if (own.merge && own.head && own.merge.head === own.head) return own.merge.status === 'merged' ? 'merged' : 'conflict';
  return 'awaiting-merge';
}

export function partView(s: { state: SessionState; branch: string | null; ownWorktree?: OwnWorktree }, on?: string): PartView | undefined {
  const own = s.ownWorktree;
  if (!own) return undefined;
  const state = partState(s.state, own);
  return { state, ...(on ? { on } : {}), branch: s.branch, from: own.from, ...(state === 'conflict' && own.merge?.files?.length ? { files: own.merge.files } : {}) };
}

/**
 * A part on another computer, by the same rule (`partState`): its state from its head here, its branch and head from
 * its last report, and that computer's name.
 */
export const partViewElsewhere = (state: SessionState, part: PartElsewhere, on: string): PartView | undefined =>
  partView({ state, branch: part.branch ?? null, ownWorktree: part }, on);

// ---- starting one ----------------------------------------------------------------------------

/** What decides whether a task may have a worktree of its own here. */
export interface OwnFacts {
  /** The task has a role. */
  role: boolean;
  /** Its role's kind writes (design, build); review and verify read the caller's work where it is. */
  writes: boolean;
  /** The task is for the caller's own project and directory. */
  sameProject: boolean;
  project: string;
  /** That project's directory is a plain folder, not a git repository. */
  plainFolder: boolean;
  /** The caller (or its host) has a worktree on disk. */
  worktree: boolean;
}

/**
 * Why `worktree: "own"` cannot be given to this task, or null when it can. The commit step's own refusals are
 * `callerPlan`'s. A task that also names another computer is asked the same (with `worktree` true: the push step says
 * the rest): it is accepted, as redundant, because a Design or Build part there for the caller's own project always
 * works in a worktree of its own and comes back by `merge_part` the same way.
 */
export function ownWorktreeRefusal(f: OwnFacts): string | null {
  if (!f.role) return 'worktree "own" is for a task with a role (design or build): give it a role, or leave worktree out.';
  if (!f.writes) return 'A review or verify part reads your work where it is, in your worktree: leave worktree out.';
  if (!f.sameProject) return `worktree "own" is for a part in your own project and directory; a part in ${f.project} already works in a worktree of its own. Leave worktree out.`;
  if (f.plainFolder) return `${f.project} is a plain folder, not a git repository, so it has no worktrees: leave worktree out, or do this part here.`;
  if (!f.worktree) return 'This session has no worktree on disk now, so there is no commit to branch from. A reply in it checks it out again; then delegate again.';
  return null;
}

export const worktreeValueRefusal = (given: string): string => `worktree is "own" or left out (a guest in your worktree); "${given}" is neither.`;

/** The commit Kestrel makes of the caller's changed files before a part branches from them. */
export function ownCommitMessage(title: string): string {
  return `chore: work so far, before "${title.replace(/\s+/g, ' ').trim().slice(0, 60)}" branches from it`;
}

/** The `[Kestrel]` line before the part's brief. */
export function ownStartLine(callerTitle: string, from: OwnWorktree['from']): string {
  return `[Kestrel] You work in a worktree of your own, on a branch cut from \`${from.branch}\` at ${shortSha(from.sha)} (the work of "${callerTitle}" when it started you). Other parts may work alongside you. Commit your work on your branch before you finish: "${callerTitle}" brings it back by merging your branch, and uncommitted files are not merged.`;
}

/** What the delegate answer and the approval card say of such a part. */
export const OWN_LOCATION = 'Its own worktree';

/** What the report to the caller adds: the branch and commit to merge, and how. */
export function ownReportLine(branch: string | null, head: string | null, from: OwnWorktree['from'], mergeTool: string): string {
  if (!branch || !head) return 'It has no branch of its own now, so there is nothing to merge.';
  if (head === from.sha) return `It made no commits on \`${branch}\` (still at ${shortSha(from.sha)}), so there is nothing to merge yet.`;
  return `Its work is on \`${branch}\` at ${shortSha(head)}, branched from \`${from.branch}\` at ${shortSha(from.sha)}. Nothing is merged on its own: call ${mergeTool} with its id to bring it into your branch.`;
}

/** The one sentence agents are told about when to use it, in the standing instruction and the `delegate` tool. */
export const OWN_WORKTREE_USE = 'For independent parts in your own project that would otherwise queue behind each other (one writer per worktree), give a task `worktree: "own"`: Kestrel commits your changed files, the part branches from that commit in a worktree of its own and works alongside the others, and you bring it back with `merge_part` when it is done. A Design or Build task for your own project that names another computer (`machine`) is such a part too, with or without `worktree`: Kestrel pushes your branch, it works there, its branch comes back through `origin`, and `merge_part` fetches and merges it the same way.';

// ---- bringing it back ------------------------------------------------------------------------

export const notAPart = (title: string, id: string): string => `"${title}" (${id}) was not started with a worktree of its own, so there is nothing to merge: its changes are already where it worked.`;
export const notYourPart = (title: string): string => `"${title}" is not a part you started, so you cannot merge it. Ask the session that started it, or tell the user.`;
export const partWorking = (title: string): string => `"${title}" is still working. Merge it after it finishes; you are told when it does.`;
export const partDirty = (title: string, files: readonly string[]): string =>
  `"${title}" has files it has not committed: ${listFiles(files)}. Nothing was merged. Ask it with ask_session to commit them (or to discard them), then merge again.`;
export const partNoBranch = (title: string): string => `"${title}" has no worktree or branch now, so there is nothing to merge. A reply in it checks it out again.`;
export const intoNoWorktree = (title: string): string => `"${title}" has no worktree on disk now, so there is nowhere to merge into. A reply in it checks it out again; then merge.`;
export const intoNoBranch = 'Your worktree is on no branch, so there is no branch to merge into. Check out your branch, then merge again.';
/** Only the session whose worktree the part branched from (or the guest writing there for it) merges it back. */
/** A part of another session (on any computer): it merges into that session's worktree, by that session. */
export const partOfAnother = (title: string, machine: string, starter: string, starterId: string): string =>
  `"${title}" (on ${machine}) was started by "${starter}" (${starterId}), and it merges back into that session's worktree, by that session. Ask it with ask_session to call merge_part, or tell the user.`;
export const notYourWorktree = (title: string, into: string): string => `"${title}" branched from the worktree of "${into}", and it is merged back there, by that session. Ask it with ask_session, or tell the user.`;
export const writerBusy = (guest: string): string => `"${guest}" is writing in this worktree now, and Kestrel will not commit its work in progress to branch a part from it. Delegate this part after it hands back, or leave worktree out.`;
/** The same rule for a part on another computer, whose branch would be committed and pushed first. */
export const writerBusyAway = (guest: string): string => `"${guest}" is writing in this worktree now, and Kestrel will not commit its work in progress to send it to another computer. Delegate this part after it hands back.`;
export const intoUnderWay = (what: string): string => `A ${what} is under way in your worktree. Finish it or abort it, then merge again.`;
export const intoGuestWriting = (guest: string): string => `"${guest}" is writing in your worktree now, and one session writes there at a time. Merge after it hands back.`;
export const intoDirtyOverlap = (files: readonly string[]): string =>
  `Your worktree has local files the merge would change (uncommitted, untracked or ignored): ${listFiles(files)}. Nothing was merged. Commit them or set them aside, then merge again.`;
export const unchangedSinceConflict = (title: string, files: readonly string[]): string =>
  `Nothing changed on either side since the last merge of "${title}" conflicted (${listFiles(files)}), so it would conflict again. Change one side first: ask the part with ask_session to merge your branch into its own and resolve the conflicts, or resolve them in your branch, then merge again.`;
export const mergeNeedsGit = (said: string): string =>
  `Kestrel could not test the merge without touching your worktree: ${said.trim() || 'git did not say why.'} Nothing was merged.`;
/** git is older than the throwaway worktree the fallback tries the merge in (`TRIAL_WORKTREE_MIN`). */
export const gitTooOld = (version: string): string =>
  `This computer's git is ${version}, and Kestrel needs git ${TRIAL_WORKTREE_MIN.join('.')} or later to test a merge without touching your worktree (2.38 or later does it fastest). Nothing was merged. Update git on this computer, or merge the part's branch yourself.`;

// ---- a part on another computer: its branch fetched from origin -----------------------------------

/** A part on another computer whose report named no branch yet (it has not finished a turn, or that computer is older). */
export const partNotReported = (title: string, machine: string): string =>
  `"${title}" on ${machine} has not reported a branch yet, so there is nothing to merge. Merge it after its turn ends; you are told when it does.`;
/** Its branch could not be fetched from `origin`. */
export const partFetchFailed = (title: string, branch: string, said: string): string =>
  `Kestrel could not fetch \`${branch}\` of "${title}" from \`origin\`: ${said.trim() || 'git did not say why.'} Nothing was merged.`;
/** The commit its report named is not on its branch on `origin` (yet). */
export const partNotOnOrigin = (title: string, branch: string, head: string, machine: string): string =>
  `${shortSha(head)} of "${title}" is not on \`${branch}\` on \`origin\`: ${machine} has not pushed it (when a push failed, its report said why). Nothing was merged. Ask it with ask_session to commit its work and push its branch, then merge again.`;

/** What the report of a part on another computer adds, here: how it comes back. */
export const partElsewhereReportLine = (mergeTool: string): string => `It is a part in a worktree of its own: nothing is merged on its own. Call ${mergeTool} with its id to fetch its branch from \`origin\` and merge it into your branch.`;

// ---- which way a merge is tried, by git's version ---------------------------------------------------

/** git with `merge-tree --write-tree`: the merge tried in the object store alone (git 2.38, October 2022). */
export const MERGE_TREE_MIN = [2, 38, 0] as const;
/** git with `worktree add --detach` and `worktree remove`: the merge tried in a throwaway worktree (git 2.17). */
export const TRIAL_WORKTREE_MIN = [2, 17, 0] as const;

export type TrialWay = 'merge-tree' | 'worktree' | 'too-old';

/** `git version 2.34.1` (and `… (Apple Git-154)`, `….windows.1`) as numbers; null when it cannot be read. */
export function parseGitVersion(said: string): [number, number, number] | null {
  const m = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(said);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

const atLeast = (v: readonly number[], min: readonly number[]): boolean => {
  for (let i = 0; i < min.length; i++) if ((v[i] ?? 0) !== min[i]) return (v[i] ?? 0) > min[i]!;
  return true;
};

/**
 * The one rule for how `merge_part` tries a merge before making it: in git's object store where git has
 * `merge-tree --write-tree`, else in a throwaway worktree of the caller's commit, else not at all. A version that
 * cannot be read tries the fast way, which says what git answered when it cannot.
 */
export function trialWay(version: readonly number[] | null): TrialWay {
  if (!version || atLeast(version, MERGE_TREE_MIN)) return 'merge-tree';
  return atLeast(version, TRIAL_WORKTREE_MIN) ? 'worktree' : 'too-old';
}
export const mergeFailed = (said: string): string => `git refused the merge: ${said.trim() || 'git did not say why.'} Your worktree was put back as it was; nothing was merged.`;

/** What `merge_part` answers when it merged. */
export function mergedTold(title: string, branch: string, head: string, into: string, commit: string, already: boolean): string {
  if (already) return `"${title}" is already in \`${into}\`: \`${branch}\` at ${shortSha(head)} has nothing your branch lacks. Nothing new was merged.`;
  return `Merged "${title}" (\`${branch}\` at ${shortSha(head)}) into \`${into}\` as ${shortSha(commit)}. Its changes are now in your worktree.`;
}

/** What `merge_part` answers when the merge would conflict: nothing was changed. */
export function conflictTold(title: string, branch: string, into: string, files: readonly string[]): string {
  return `Merging "${title}" (\`${branch}\`) into \`${into}\` conflicts in ${listFiles(files)}. Nothing was changed: your worktree is exactly as it was, and the part is marked as in conflict. To resolve it, ask the part with ask_session to merge \`${into}\` into its branch and resolve the conflicts, or change your branch; then call merge_part again.`;
}

function listFiles(files: readonly string[]): string {
  const shown = files.slice(0, 10).map((f) => `\`${f}\``).join(', ');
  return files.length > 10 ? `${shown} and ${files.length - 10} more` : shown || 'files git did not name';
}
