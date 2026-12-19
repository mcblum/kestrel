// The worktrees Kestrel made for sessions, with what each takes on disk and whether it looks stale
// (shared/stale-worktrees.ts), for Settings → Worktrees and the Overview's line. Gathering is
// read-only: git says what is uncommitted and unmerged, `du` says the size (on Windows, which has
// no `du`, the files are added up one by one). Removing one goes
// through the session runtime's own discard; this file never deletes anything.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/model';
import type { DiscardPreview } from './shared/landing.ts';
import { activityAt } from '@kestrel/agent-contract/shared/session-order';
import { orderRows, removableInBulk, staleReason, summarize, worktreeSessionStatus, type WorktreeRow, type WorktreeSummary } from '@kestrel/agent-contract/shared/stale-worktrees';

const DU = '/usr/bin/du';
const DU_TIMEOUT_MS = 30_000;
/** How many worktrees are measured and asked about at once. */
const CONCURRENCY = 4;

export interface WorktreeList {
  rows: WorktreeRow[];
  summary: WorktreeSummary;
}

export interface CleanupDeps {
  state(): Promise<WorkspaceState>;
  now(): number;
  /** The main checkout a session's worktree belongs to, or null when it cannot be found. */
  checkoutOf(session: SessionView, state: WorkspaceState): string | null;
  /** What removing the worktree would lose (worktree-landing.ts). */
  preview(checkout: string, worktree: string, branch: string): Promise<DiscardPreview>;
  /** The folder's size in bytes, or null when it could not be measured. */
  measure(path: string): Promise<number | null>;
  /** Commits on a branch that are on no remote (cleanup/on-merge.ts `unpushedCommits`); an error counts as some. */
  unpushed(checkout: string, branch: string): Promise<number>;
  /** The account's idle days (shared/account-cleanup.ts). */
  idleDays(): Promise<number>;
  /**
   * Files not committed in a worktree with the copies of saved artifacts set apart (artifacts/copies.ts: once kept, the
   * worktree's copy loses nothing), or null when it cannot be said. Absent: git's count as the preview has it.
   */
  uncommittedApart?(path: string): Promise<number | null>;
}

/**
 * A folder's size in bytes by adding up its files, for a computer with no `du` (Windows). Links are
 * not followed. Null when the folder cannot be read or the time runs out. Never throws.
 */
export async function walkBytes(path: string, timeoutMs = DU_TIMEOUT_MS, now: () => number = Date.now): Promise<number | null> {
  const deadline = now() + timeoutMs;
  let total = 0;
  const pending = [path];
  try {
    while (pending.length > 0) {
      if (now() > deadline) return null;
      const dir = pending.pop()!;
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) pending.push(full);
        else if (entry.isFile()) total += (await lstat(full)).size;
      }
    }
  } catch {
    return null;
  }
  return total;
}

/** A folder's size on disk in bytes (`du -sk`; added up file by file on Windows), or null when it could not be measured. Never throws. */
export function folderBytes(path: string): Promise<number | null> {
  if (process.platform === 'win32') return walkBytes(path);
  return new Promise((resolve) =>
    execFile(DU, ['-sk', path], { timeout: DU_TIMEOUT_MS }, (_error, out) => {
      const kilobytes = Number(/^(\d+)/.exec(out ?? '')?.[1]);
      // `du` exits non-zero when it could not read one file and still prints the total: keep the total.
      resolve(Number.isFinite(kilobytes) && (out ?? '').trim() ? kilobytes * 1024 : null);
    }),
  );
}

async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await run(items[i]!);
      }
    }),
  );
  return out;
}

/** Every session worktree that is still on disk, as a row; archived sessions' worktrees included. */
export async function worktreeList(deps: CleanupDeps): Promise<WorktreeList> {
  const state = await deps.state();
  const now = deps.now();
  const idleDays = await deps.idleDays();
  const archived = new Set(state.archived.sessions.map((s) => s.id));
  const projects = [...state.projects, ...state.archived.projects];
  const held = [...state.sessions, ...state.archived.sessions].filter((s) => s.worktreePath && s.branch && !s.worktreeDiscarded && existsSync(s.worktreePath));
  const rows = await mapLimited(held, CONCURRENCY, async (session): Promise<WorktreeRow> => {
    const path = session.worktreePath!;
    const checkout = deps.checkoutOf(session, state);
    const [bytes, preview, unpushed] = await Promise.all([deps.measure(path), checkout ? deps.preview(checkout, path, session.branch!).catch(() => null) : null, checkout ? deps.unpushed(checkout, session.branch!) : Promise.resolve(Number.NaN)]);
    const lastActivityAt = activityAt(session);
    const facts = { state: session.state, merged: session.request === 'merged', complete: Boolean(session.markedComplete), archived: archived.has(session.id), lastActivityAt };
    const reason = staleReason(facts, now, idleDays);
    // What git could not be asked about is not known to be clean: never offered with the others. A copy of a saved artifact does not count.
    const apart = preview && preview.uncommitted.length && deps.uncommittedApart ? await deps.uncommittedApart(path) : null;
    const uncommitted = preview ? (apart ?? preview.uncommitted.length) : Number.NaN;
    return {
      sessionId: session.id,
      title: session.title,
      project: projects.find((p) => p.id === (session.landedIn ?? session.startedIn))?.name ?? null,
      path,
      branch: session.branch!,
      bytes,
      reason,
      uncommitted: Number.isFinite(uncommitted) ? uncommitted : 0,
      unmerged: preview ? preview.totalUnmerged : 0,
      unpushed: Number.isFinite(unpushed) ? unpushed : 0,
      safe: removableInBulk({ reason, uncommitted, unpushed }),
      lastActivityAt,
      session: worktreeSessionStatus(facts),
    };
  });
  const ordered = orderRows(rows);
  return { rows: ordered, summary: summarize(ordered) };
}
