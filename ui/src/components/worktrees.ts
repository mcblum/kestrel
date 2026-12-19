// The session worktrees on disk, with their sizes and which look stale (GET /api/worktrees), held
// once in the app store by route. Settings → Worktrees lists them and the Overview shows one line
// when some can be cleaned up. The server measures folders, so it reuses its answer for a minute;
// after a removal the list is asked for again past that.
import { useMemo } from 'react';
import { summarize, type BulkRemoval, type WorktreeRow, type WorktreeSummary } from '@kestrel/agent-contract/shared/stale-worktrees';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { fetchResource, useResource } from '../data/resources.ts';
import { act, call, useApp } from '../store.ts';

export const WORKTREES_PATH = '/api/worktrees';

export interface WorktreeList {
  rows: WorktreeRow[];
  summary: WorktreeSummary;
}

const NO_SUMMARY: WorktreeSummary = { stale: { count: 0, bytes: 0 }, safe: { count: 0, bytes: 0 } };

const asList = (raw: unknown): Sourced<WorktreeList> => {
  const r = (raw ?? {}) as Partial<WorktreeList>;
  return ready({ rows: Array.isArray(r.rows) ? r.rows : [], summary: r.summary ?? NO_SUMMARY });
};

/** `refreshKey`: something that changes when a worktree may have come or gone (how many sessions have one). */
export function useWorktrees(refreshKey = ''): Sourced<WorktreeList> {
  const loaded = useResource(WORKTREES_PATH, asList, refreshKey).value;
  const sessions = useApp((s) => s.workspace?.sessions);
  const archived = useApp((s) => s.workspace?.archived.sessions);
  // Discards arrive in workspace pushes while a bulk removal or an earlier measurement is still running.
  return useMemo(() => {
    if (loaded.state !== 'ready' || !sessions || !archived) return loaded;
    const discarded = new Set([...sessions, ...archived].filter((s) => s.worktreeDiscarded).map((s) => s.id));
    const rows = loaded.value.rows.filter((row) => !discarded.has(row.sessionId));
    return rows.length === loaded.value.rows.length ? loaded : ready({ rows, summary: summarize(rows) });
  }, [loaded, sessions, archived]);
}

/** Ask again, past the server's minute: after something was removed. */
export const refreshWorktrees = (): Promise<void> => fetchResource(WORKTREES_PATH, asList, true);

/**
 * Remove several at once: the ones that lose nothing (`safe`), every suggested one (`stale`), or those chosen on Storage
 * (session ids; only the ones that lose nothing go). What could not be removed shows in the error line.
 */
export async function removeWorktrees(which: BulkRemoval | readonly string[]): Promise<void> {
  const body = typeof which === 'string' ? { which } : { sessionIds: which };
  const result = await act(() => call<{ removed: number; failed: { title: string; reason: string }[] }>(`${WORKTREES_PATH}/remove`, { method: 'POST', body: JSON.stringify(body) }));
  await refreshWorktrees();
  const first = result?.failed[0];
  if (first) await act(() => Promise.reject(new Error(`${result.failed.length === 1 ? `“${first.title}” was` : `${result.failed.length} worktrees were`} not removed: ${first.reason}`)));
}
