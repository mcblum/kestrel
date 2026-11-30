// A review of one of the caller's own sessions' work, asked for by naming it (issue 140; Matt, 2026-11-30: "If it's
// going to directly start it, too, it doesn't need to pop the card up, it can be a direct command (perhaps because a
// user asked)."). `delegate` with role "review" and a task's `session`: the review starts at once in that session's
// worktree, in rounds with it as the author, exactly as one the user started there (delegation.ts `startReview`).
// A session naming itself, or its own host, is asking for a review of its own work: that is still the user's card.
// Pure and browser-safe: who is named, and the words.
import { ROLE_LABEL, type Role } from './who-does-what.ts';

/** What a `delegate` task names, as far as this rule reads it. */
export interface NamedReviewTask {
  session?: string;
  role?: string;
  machine?: string;
}

/** The session a task names for a review of its work, trimmed; null when it names none. */
export const namedSession = (task: NamedReviewTask): string | null => task.session?.trim() || null;

/**
 * Why a call naming a session cannot be read as a review of that session's work, or null when it can: such a task
 * is the call's only one, has role "review", and names no computer (the review runs where that worktree is).
 */
export function namedTaskProblem(tasks: readonly NamedReviewTask[], task: NamedReviewTask): string | null {
  if (task.role !== 'review') return 'session names the session whose work is reviewed, and is given only with role "review". Leave it out to start new work.';
  if (tasks.length > 1) return 'A review of a session\'s work is asked for on its own: call delegate again with only that task, after the others.';
  if (task.machine?.trim()) return 'A review of a session\'s work runs where that session\'s worktree is: leave machine out.';
  return null;
}

/** The named session is not one of the caller's own (`archiveScope`): no card, the user decides. */
export const notYourSessionToReview = (title: string): string =>
  `"${title}" is not one of your sessions (you did not start it, and it is not in a workstream you lead), so you cannot start a review of its work. Tell the user; they can start one from that session.`;

/** `project` was given, and it is not the project of the session named. */
export const notThatSessionsProject = (title: string, project: string): string =>
  `"${title}" works in ${project}, not in the project you named. Leave project out: the review runs in that session's worktree.`;

/** A review of that session's work is already under way, or agreed and about to start. */
export const reviewAlreadyUnderWay = (title: string, id: string): string =>
  `A review of the work of "${title}" (${id}) is already under way. Do not ask for another: its findings go to that session.`;

/** The worktree has nothing against its base, committed or not. */
export const nothingToReview = (title: string, id: string): string =>
  `"${title}" (${id}) has changed nothing against its base (no changed files, committed or not), so there is nothing to review. Ask for the review once it has made its change.`;

/** Kestrel could not list what the worktree changes. */
export const changesUnknown = (title: string, problem: string): string => `Kestrel cannot tell what "${title}" changed, so no review was started: ${problem}`;

/** A writing guest is at work in that worktree: a review reads finished work. */
export const writerAtWork = (title: string, writer: { title: string; id: string; role: Role }): string =>
  `"${writer.title}" (${writer.id}) is doing the ${ROLE_LABEL[writer.role]} part in the worktree of "${title}" now, and a review reads finished work. Ask for the review after that part hands back.`;

/**
 * On the computer the named session runs on (issue 141): the session on another computer that asked is not its starter
 * nor the lead of a workstream it is in, as this computer knows them. Said there as the reason.
 */
export const notTheirSessionToReview = (title: string, by: string): string =>
  `"${title}" is not one of the sessions of "${by}" as this computer knows them (it did not start it, and it is not in a workstream "${by}" leads), so no review was started. Tell the user; they can start one from that session.`;

/** What the caller is told when the review started; `machine`: the computer it runs on, when not this one (issue 141). */
export const reviewStartedTold = (a: { title: string; id: string; reviewer: string; rounds: number; machine?: string }): string =>
  `Started a review of the work of "${a.title}" (${a.id})${a.machine ? ` on ${a.machine}` : ''}: ${a.reviewer} reviews it in that session's worktree${a.machine ? ' there' : ''}, without changing it, in up to ${a.rounds === 1 ? '1 round' : `${a.rounds} rounds`} passed between it and that session as the author. Its findings warn and never block, and the user sees them in that session. You will receive one message when the review is over, saying how it ended. Do not review or fix that work yourself meanwhile; end your turn if you have nothing else to do.`;

/** The one report the session that asked for the review gets: `outcome` is `reviewOutcome`'s words. */
export const reviewAskedReport = (name: string, outcome: string, last: string): string => `[Kestrel] You asked for a review of the work of the session ${name}, and ${outcome}${last}`;
