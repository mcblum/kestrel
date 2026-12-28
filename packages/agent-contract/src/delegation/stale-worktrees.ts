// Which session worktrees Kestrel suggests cleaning up, and which of those can go without losing
// anything (Matt, 2026-11-18). Settings → Storage lists what looks stale and says why; the
// automatic removal (worker-nodes.md 17.2, `autoRemovalOf`) reads the same rule and removes only
// what loses nothing. Pure; the server gathers the facts (worktree-cleanup.ts, cleanup/auto.ts).
import type { SessionState } from '../core/model.ts';

export interface StorageReminderPrefs {
  enabled: boolean;
  thresholdGB: number;
}

export const DEFAULT_STORAGE_REMINDER: StorageReminderPrefs = { enabled: true, thresholdGB: 20 };
export const validStorageThreshold = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * A session used this recently is not suggested, even when its pull request is merged: work often
 * carries on in the same session after a merge (a follow-up fix, a second request), and its
 * worktree must not be offered for removal in the middle of it.
 */
export const RECENTLY_USED_MS = DAY_MS;

/**
 * Why a worktree is suggested:
 * - `merged`: the session's pull request is merged, so its work is on the host, and the session
 *   has not been used for a day.
 * - `complete`: the user marked the session complete.
 * - `archived`: the session was archived.
 * - `idle`: nothing has happened in the session for the account's idle days (shared/account-cleanup.ts).
 */
export type StaleReason = 'merged' | 'complete' | 'archived' | 'idle';

export interface WorktreeFacts {
  state: SessionState;
  /** The session's pull request is merged. */
  merged: boolean;
  /** The user marked it complete. */
  complete?: boolean;
  archived: boolean;
  /** When the session last did anything, ms since 1970. */
  lastActivityAt: number;
}

/**
 * Why this worktree is suggested for cleanup, or null when it is not. A session that is working or
 * waiting on the user is never suggested, and neither is one used in the last day unless it is
 * marked complete or archived. The strongest reason wins: merged, then complete, then archived, then
 * idle (after `idleDays` days with nothing done in it).
 */
export function staleReason(facts: WorktreeFacts, now: number, idleDays: number): StaleReason | null {
  if (facts.state === 'running' || facts.state === 'attention') return null;
  const recent = now - facts.lastActivityAt < RECENTLY_USED_MS;
  if (facts.merged && !recent) return 'merged';
  // Marking it complete or archiving it is the user saying they are done with it, however recently it was used.
  if (facts.complete) return 'complete';
  if (facts.archived) return 'archived';
  if (recent) return null;
  return now - facts.lastActivityAt >= idleDays * DAY_MS ? 'idle' : null;
}

/**
 * Whether removing it loses nothing: it is suggested for cleanup, has no uncommitted file, and every
 * commit on its branch is on a remote (Matt, 2026-12-11: "we only want to do this if we don't have
 * local work that doesn't live on remote"). Matt, 2026-11-18: an archived session's clean worktree
 * loses nothing just as a merged one does, and the button must count it. A worktree git could not be
 * asked about has an unknown count (NaN) and is never one of these.
 */
export const removableInBulk = (row: { reason: StaleReason | null; uncommitted: number; unpushed: number }): boolean => row.reason !== null && row.uncommitted === 0 && row.unpushed === 0;

/** One worktree as the list shows it. */
export interface WorktreeRow {
  sessionId: string;
  title: string;
  /** The project's name, or null when the session has none. */
  project: string | null;
  path: string;
  branch: string;
  /** On disk, in bytes; null when it could not be measured. */
  bytes: number | null;
  reason: StaleReason | null;
  /** Uncommitted files: lost if it is removed. */
  uncommitted: number;
  /** Commits its branch has that the main checkout's branch lacks. */
  unmerged: number;
  /** Commits on its branch that are on no remote (an error counts as some). */
  unpushed: number;
  /** Removing it loses nothing (`removableInBulk`): suggested, no uncommitted file, nothing unpushed. */
  safe: boolean;
  lastActivityAt: number;
  /** Where the session that made it stands (`worktreeSessionStatus`). */
  session: WorktreeSessionStatus;
}

/** Where the session that made a worktree stands, as Settings → Storage shows and filters it. */
export type WorktreeSessionStatus = 'working' | 'waiting' | 'idle' | 'complete' | 'archived';

export const WORKTREE_SESSION_STATUSES: readonly WorktreeSessionStatus[] = ['working', 'waiting', 'idle', 'complete', 'archived'];

export const SESSION_STATUS_TEXT: Readonly<Record<WorktreeSessionStatus, string>> = {
  working: 'Working',
  waiting: 'Waiting on you',
  idle: 'Idle',
  complete: 'Complete',
  archived: 'Archived',
};

/** Archived wins, then marked complete; otherwise what it is doing now. */
export function worktreeSessionStatus(facts: Pick<WorktreeFacts, 'state' | 'complete' | 'archived'>): WorktreeSessionStatus {
  if (facts.archived) return 'archived';
  if (facts.complete) return 'complete';
  if (facts.state === 'running') return 'working';
  if (facts.state === 'attention') return 'waiting';
  return 'idle';
}

export function reasonText(reason: StaleReason, now: number, lastActivityAt: number): string {
  if (reason === 'merged') return 'Its pull request is merged';
  if (reason === 'complete') return 'Its session is marked complete';
  if (reason === 'archived') return 'Its session is archived';
  const days = Math.floor((now - lastActivityAt) / DAY_MS);
  return `No activity for ${days} day${days === 1 ? '' : 's'}`;
}

/** "3.6 GB", "412 MB", "8 KB": one decimal from a gigabyte up. */
export function sizeText(bytes: number): string {
  const GB = 1024 ** 3;
  const MB = 1024 ** 2;
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  if (bytes >= MB) return `${Math.round(bytes / MB)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const worktreeBytes = (rows: readonly Pick<WorktreeRow, 'bytes'>[]): number => rows.reduce((sum, r) => sum + (r.bytes ?? 0), 0);

export interface WorktreeSummary {
  /** Worktrees suggested for cleanup, and what they take on disk. */
  stale: { count: number; bytes: number };
  /** The ones that lose nothing by going. */
  safe: { count: number; bytes: number };
}

export function summarize(rows: readonly WorktreeRow[]): WorktreeSummary {
  const stale = rows.filter((r) => r.reason !== null);
  const safe = rows.filter((r) => r.safe);
  return { stale: { count: stale.length, bytes: worktreeBytes(stale) }, safe: { count: safe.length, bytes: worktreeBytes(safe) } };
}

/** The Overview's line, or null when there is nothing to suggest: "5 worktrees can be cleaned up (2.1 GB)". */
export function cleanupLine(summary: WorktreeSummary): string | null {
  const { count, bytes } = summary.stale;
  if (count === 0) return null;
  return `${count} worktree${count === 1 ? '' : 's'} can be cleaned up${bytes > 0 ? ` (${sizeText(bytes)})` : ''}`;
}

const RANK: Readonly<Record<StaleReason, number>> = { merged: 0, complete: 1, archived: 2, idle: 3 };

/** Stale first (merged, complete, archived, idle), then the rest; the largest first within each. */
export function orderRows(rows: readonly WorktreeRow[]): WorktreeRow[] {
  const rank = (r: WorktreeRow) => (r.reason ? RANK[r.reason] : 4);
  return [...rows].sort((a, b) => rank(a) - rank(b) || (b.bytes ?? 0) - (a.bytes ?? 0) || a.title.localeCompare(b.title));
}

// ---- removing several at once -------------------------------------------------------------------

/** Which worktrees one press removes: only the ones that lose nothing, or every one that is suggested. */
export type BulkRemoval = 'safe' | 'stale';

export const isBulkRemoval = (value: unknown): value is BulkRemoval => value === 'safe' || value === 'stale';

/** The rows a bulk removal takes. */
export const rowsToRemove = (rows: readonly WorktreeRow[], which: BulkRemoval): WorktreeRow[] => rows.filter((r) => (which === 'safe' ? r.safe : r.reason !== null));

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Why a worktree chosen on Settings → Storage is kept: null when removing it loses nothing (worker-nodes.md 18.3). */
export function keptChoiceReason(row: Pick<WorktreeRow, 'reason' | 'uncommitted' | 'unpushed' | 'safe'>): string | null {
  if (row.safe) return null;
  if (!(row.uncommitted >= 0)) return 'Git could not say whether it has uncommitted files, so it is kept.';
  if (row.uncommitted > 0) return `It has ${plural(row.uncommitted, 'uncommitted file', 'uncommitted files')}, so it is kept.`;
  if (row.unpushed !== 0) return row.unpushed > 0 ? `It has ${plural(row.unpushed, 'commit', 'commits')} not pushed, so it is kept.` : 'Git could not say whether its commits are pushed, so it is kept.';
  return 'It is not suggested for cleanup, so it is kept.';
}

/** A worktree's state in Settings → Storage's table (worker-nodes.md 18.3): what its row says, in a word or two. */
export function worktreeStateText(row: Pick<WorktreeRow, 'reason' | 'uncommitted' | 'unpushed' | 'safe'>): string {
  return WORKTREE_STATE_TEXT[worktreeStateOf(row)];
}

/** A worktree's state as a key, which the table's filter chooses by. */
export type WorktreeState = 'safe' | 'in-use' | 'uncommitted' | 'unpushed' | 'unknown';

export const WORKTREE_STATES: readonly WorktreeState[] = ['safe', 'in-use', 'uncommitted', 'unpushed', 'unknown'];

export const WORKTREE_STATE_TEXT: Readonly<Record<WorktreeState, string>> = {
  safe: 'Safe to remove',
  'in-use': 'In use',
  uncommitted: 'Uncommitted files',
  unpushed: 'Unpushed commits',
  unknown: 'Not known',
};

export function worktreeStateOf(row: Pick<WorktreeRow, 'uncommitted' | 'unpushed' | 'safe'>): WorktreeState {
  if (row.safe) return 'safe';
  if (!(row.uncommitted >= 0)) return 'unknown';
  if (row.uncommitted > 0) return 'uncommitted';
  if (row.unpushed !== 0) return 'unpushed';
  return 'in-use';
}

/**
 * The worktrees a removal of chosen sessions takes, as they stand now: only the ones that lose nothing; for every other
 * one chosen, why it stays (one no longer on disk is named by its id).
 */
export function chosenToRemove(rows: readonly WorktreeRow[], sessionIds: readonly string[]): { take: WorktreeRow[]; kept: { title: string; reason: string }[] } {
  const byId = new Map(rows.map((r) => [r.sessionId, r]));
  const take: WorktreeRow[] = [];
  const kept: { title: string; reason: string }[] = [];
  for (const id of new Set(sessionIds)) {
    const row = byId.get(id);
    if (!row) {
      kept.push({ title: id, reason: 'Its worktree is no longer on disk.' });
      continue;
    }
    const why = keptChoiceReason(row);
    if (why) kept.push({ title: row.title, reason: why });
    else take.push(row);
  }
  return { take, kept };
}

/**
 * What removing every suggested worktree loses for good, to say before it is done: the
 * uncommitted files, and which sessions they are in. Commits are not lost: a branch is deleted
 * only when git agrees everything on it is merged, so a branch with unmerged commits stays.
 */
export function bulkLoss(rows: readonly WorktreeRow[]): { files: number; sessions: string[] } {
  const dirty = rowsToRemove(rows, 'stale').filter((r) => r.uncommitted > 0);
  return { files: dirty.reduce((sum, r) => sum + r.uncommitted, 0), sessions: dirty.map((r) => r.title) };
}

// ---- removing by itself (worker-nodes.md 17.2) ---------------------------------------------------

/** One worktree as the automatic removal sees it. */
export interface AutoFacts extends WorktreeFacts {
  sessionId: string;
  /** Uncommitted files (ignored files do not count); NaN when git could not say. */
  uncommitted: number;
  /** Commits on its branch on no remote; an error counts as some. */
  unpushed: number;
  /** A guest is writing in it. */
  guestWriting: boolean;
  /** A review of its work is open. */
  reviewOpen: boolean;
  /** A workflow run works in it: one led by it or by a guest of it that has not ended or stopped, or a step of one under way. */
  workflowRunning: boolean;
  /**
   * It is a factory's foreman (Factories design, section 16): it sits idle between requests by design, and each request
   * arrives as a turn of its own, so being idle and pushed never means its work is done.
   */
  foreman: boolean;
  /**
   * Its project's merge clean-up removes its worktree (Settings → Git, "After a merge", `removeWorktree`). A merge that
   * does not also archive the session leaves the worktree for a day after it was last used, and this pass removes it
   * then, on any computer, whether or not the switch for its kind is on (Matt, 2026-12-20).
   */
  mergeRemoves: boolean;
  /**
   * Its project's merge clean-up archives the session, yet the merged session is not archived: that clean-up did not
   * finish (its archive script failed, which keeps the worktree on purpose) or the user brought the session back. The
   * merge is then no reason to remove it; idle days still are (Matt, 2026-12-20).
   */
  mergeUnfinished?: boolean;
  /**
   * A part in a worktree of its own (shared/own-worktree.ts): its commits not yet in the branch it merges back into; NaN
   * when git could not say. Absent on every other session. Unmerged work is kept even when its branch was pushed.
   */
  unmerged?: number;
  /**
   * A scheduled run keeps it for Retry stage: a stopped one until somebody acts on it, a failed one for its keep time
   * (workflows/failed-run-keep.ts). Only what the user asked for takes it; not idle days, a merge or a low disk.
   */
  keptForRetry?: boolean;
}

export interface AutoRemovalOptions {
  /** Every worktree that is safe goes, however recently it was used (low disk, `kestrel node cleanup --all-safe`). */
  ignoreIdle?: boolean;
  /**
   * The switch for this computer's kind is off: only what the user asked for goes (Matt, 2026-12-20). That is a session
   * they marked complete or archived, and a merged one whose project's merge clean-up removes its worktree, a day after
   * it was last used. A low disk takes nothing; idle days have their own switch (`idle`).
   */
  askedOnly?: boolean;
  /** Clean worktrees nobody used for the idle days go (the account's `idle`, whatever the switch for the kind says); unset: yes. */
  idle?: boolean;
}

/** The user asked for this worktree to go: they marked its session complete or archived it, or its merge clean-up removes it. */
const userAsked = (f: AutoFacts, reason: StaleReason): boolean => f.complete || f.archived || (reason === 'merged' && f.mergeRemoves);

/** What the automatic removal does: the sessions whose worktrees go, oldest activity first, and what it keeps and why. */
export interface AutoRemovalPlan {
  remove: string[];
  kept: { sessionId: string; reason: StaleReason; why: string }[];
}

const filesText = (n: number): string => (n === 1 ? '1 file in it is' : `${n} files in it are`);
const commitsText = (n: number): string => (n === 1 ? '1 commit on its branch was' : `${n} commits on its branch were`);

/** Why the automatic removal leaves a worktree a scheduled run can still be retried in. */
export const KEPT_FOR_RETRY = 'Kept: a scheduled run that failed or stopped can still be retried in it.';

/** Why a candidate is kept, in the user's words; null when it may go. */
function keptWhy(f: AutoFacts): string | null {
  if (f.guestWriting) return 'Kept: a session is working in it.';
  if (f.reviewOpen) return 'Kept: a review of its work is under way.';
  if (f.workflowRunning) return 'Kept: a workflow run is using it.';
  if (f.foreman) return 'Kept: it is a factory’s foreman, which waits in it for requests.';
  if (!Number.isFinite(f.uncommitted)) return 'Kept: Kestrel could not tell whether everything in it is committed.';
  if (f.uncommitted > 0) return `Kept: ${filesText(f.uncommitted)} not committed.`;
  if (f.unpushed > 0) return `Kept: ${commitsText(f.unpushed)} never pushed.`;
  if (f.unmerged !== undefined && !(f.unmerged === 0)) return Number.isFinite(f.unmerged) ? `Kept: ${commitsText(f.unmerged)} never merged back.` : 'Kept: Kestrel could not tell whether its work was merged back.';
  return null;
}

/**
 * The automatic removal's one step: which worktrees go and which are kept, and why. A worktree goes only when it is
 * stale (`staleReason` with the account's idle days, or any reason at all with `ignoreIdle`), nothing in it is
 * uncommitted, every commit on its branch is on a remote, no guest writes in it and no review of it is open. Where this
 * computer's switch (`autoRemovalOn`) is off, the caller passes `askedOnly`.
 */
export function autoRemovalOf(facts: readonly AutoFacts[], idleDays: number, now: number, opts: AutoRemovalOptions = {}): AutoRemovalPlan {
  const remove: { id: string; at: number }[] = [];
  const kept: AutoRemovalPlan['kept'] = [];
  for (const f of facts) {
    const working = f.state === 'running' || f.state === 'attention';
    const reason = staleReason(f.mergeUnfinished ? { ...f, merged: false } : f, now, idleDays) ?? (opts.ignoreIdle && !working ? 'idle' : null);
    if (!reason) continue;
    const idled = opts.idle !== false && now - f.lastActivityAt >= idleDays * DAY_MS;
    const byItself = !opts.askedOnly && (reason !== 'idle' || opts.ignoreIdle === true);
    const asked = userAsked(f, reason);
    if (!asked && !idled && !byItself) continue;
    const why = keptWhy(f) ?? (f.keptForRetry && !asked ? KEPT_FOR_RETRY : null);
    if (why) kept.push({ sessionId: f.sessionId, reason, why });
    else remove.push({ id: f.sessionId, at: f.lastActivityAt });
  }
  return { remove: remove.sort((a, b) => a.at - b.at).map((r) => r.id), kept };
}

/** The line a session gets when the automatic removal took its worktree. */
export const AUTO_REMOVED_NOTICE = "Kestrel removed this session's worktree to free disk: its work is on origin. A reply checks it out again.";
