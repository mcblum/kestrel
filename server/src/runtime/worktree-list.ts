// Settings → Worktrees, the runtime's side: every session worktree on disk with its size and whether
// it is suggested for cleanup (worktree-cleanup.ts), gathered at most once a minute (it measures
// folders), and removing several in one go (shared/stale-worktrees.ts). Moved out of runtime.ts as it
// was (0.0.18); the runtime keeps the methods callers use and hands them here.
import type { Session, WorkspaceState } from '@kestrel/agent-contract/core';
import { chosenToRemove, rowsToRemove, type BulkRemoval } from '@kestrel/agent-contract/delegation';
import { folderBytes, worktreeList, type WorktreeList } from '../worktree-cleanup.ts';
import { deleteBranchIfMerged, previewDiscard } from '../worktree-landing.ts';
import { unpushedCommits } from '../cleanup/on-merge.ts';

/** For how long the list of worktrees (it measures every folder) is reused. */
const WORKTREE_LIST_TTL_MS = 60_000;

/** For how long a worktree's size is, unless the list is asked for afresh: the list itself is gathered again far more often. */
const SIZE_TTL_MS = 10 * 60_000;

interface Size {
  at: number;
  bytes: Promise<number | null>;
}

export interface WorktreeListHost {
  state(): Promise<WorkspaceState>;
  now(): number;
  /** The main checkout a session's worktree was cut from, or null when it cannot be found on disk. */
  mainCheckoutOf(session: Pick<Session, 'worktreePath' | 'startedIn' | 'startedFolderId'>, state: WorkspaceState): string | null;
  /** A session's worktree's checkout and branch; refused, saying why, when it has none. */
  checkoutOf(sessionId: string): Promise<{ checkout: string; branch: string }>;
  /**
   * Remove one session's worktree (its branch stays), ending its agent; a reply makes it again (worker-nodes.md 17.3).
   * `safe`: it must lose nothing, so it is looked at again under the runtime's hold and git's remove is not forced (the
   * safe removal and the worktrees chosen); "Remove suggested" (`stale`) removes what it was asked to, as before.
   */
  discard(sessionId: string, safe: boolean): Promise<void>;
  /** How a folder is measured; `folderBytes` when absent. */
  measure?(path: string): Promise<number | null>;
  /** The account's idle days (shared/account-cleanup.ts). */
  idleDays(): Promise<number>;
  /** Files not committed in a worktree, copies of saved artifacts set apart (artifacts/copies.ts); null when git cannot say. */
  uncommittedApart?(worktree: string): Promise<number | null>;
}

export class WorktreeLists {
  private cache: { at: number; list: Promise<WorktreeList> } | null = null;
  private sizes = new Map<string, Size>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly host: WorktreeListHost) {}

  /** Every session worktree on disk, with its size and whether it is suggested for cleanup. */
  list(refresh = false): Promise<WorktreeList> {
    if (!refresh && this.cache && this.host.now() - this.cache.at < WORKTREE_LIST_TTL_MS) return this.cache.list;
    const measured = new Map<string, Size>();
    const list = worktreeList({ state: () => this.host.state(), now: () => this.host.now(), checkoutOf: (session, state) => this.host.mainCheckoutOf(session, state), preview: previewDiscard, measure: (path) => this.sizeOf(path, refresh, measured), unpushed: unpushedCommits, idleDays: () => this.host.idleDays(), ...(this.host.uncommittedApart ? { uncommittedApart: (path: string) => this.host.uncommittedApart!(path) } : {}) });
    this.cache = { at: this.host.now(), list };
    // Only those still there are remembered.
    void list.then(() => (this.sizes = measured), () => undefined);
    // A failed gathering is not kept: the next ask tries again.
    list.catch(() => this.cache?.list === list && (this.cache = null));
    return list;
  }

  /** A folder's size, measured again after `SIZE_TTL_MS` or when asked afresh: it reads every file's entry. */
  private sizeOf(path: string, refresh: boolean, measured: Map<string, Size>): Promise<number | null> {
    const known = this.sizes.get(path);
    const size = !refresh && known && this.host.now() - known.at < SIZE_TTL_MS ? known : { at: this.host.now(), bytes: (this.host.measure ?? folderBytes)(path) };
    measured.set(path, size);
    void size.bytes.then((bytes) => bytes === null && measured.delete(path), () => measured.delete(path));
    return size.bytes;
  }

  /** A worktree came or went: the next list is gathered afresh, and whoever publishes it is told. */
  forget(): void {
    this.cache = null;
    for (const listener of this.listeners) listener();
  }

  /** Told when a worktree came or went (the offers record is written again). Returns the undo. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Remove several worktrees in one go: `safe` takes only the ones that lose nothing (suggested, and
   * no uncommitted file); `stale` takes every one that is suggested, which loses any uncommitted files
   * in them (the UI says which first). The list is gathered again now, so each is judged as it
   * stands. A branch is deleted only when git agrees nothing is lost with it; one with unmerged
   * commits is kept. One still in use is never touched. Says how many went, and why any did not.
   * A list of session ids (Settings → Storage's Remove, worker-nodes.md 18.3) takes only those of them that lose nothing.
   */
  async remove(which: BulkRemoval | readonly string[]): Promise<{ removed: number; failed: { title: string; reason: string }[] }> {
    const { rows } = await this.list(true);
    let removed = 0;
    const chosen = typeof which === 'string' ? { take: rowsToRemove(rows, which), kept: [] } : chosenToRemove(rows, which);
    const failed: { title: string; reason: string }[] = [...chosen.kept];
    for (const row of chosen.take) {
      try {
        const { checkout, branch } = await this.host.checkoutOf(row.sessionId);
        await this.host.discard(row.sessionId, which !== 'stale');
        await deleteBranchIfMerged(checkout, branch);
        removed++;
      } catch (error) {
        failed.push({ title: row.title, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    this.forget();
    return { removed, failed };
  }
}
