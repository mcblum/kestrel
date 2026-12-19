// Settings → Storage's worktree filters (Matt, 2026-12-18: "filter (and then select) all that are safe to remove or in
// use or uncommitted files ... Add the session status as a filter, too"): a search, the worktree's state and where the
// session that made it stands. One rule says which rows show; the page keeps the choices per account and computer.
import { WORKTREE_SESSION_STATUSES, WORKTREE_STATES, worktreeStateOf, type WorktreeRow, type WorktreeSessionStatus, type WorktreeState } from '@kestrel/agent-contract/shared/stale-worktrees';

export interface StorageFilters {
  text: string;
  /** A `WorktreeState`, or '' for any. */
  state: WorktreeState | '';
  /** A `WorktreeSessionStatus`, or '' for any. */
  session: WorktreeSessionStatus | '';
}

export const NO_STORAGE_FILTERS: StorageFilters = { text: '', state: '', session: '' };

const TEXT_MAX = 200;

/** Saved choices read back; anything unknown is no filter. */
export function asStorageFilters(raw: unknown): StorageFilters {
  if (typeof raw !== 'object' || raw === null) return NO_STORAGE_FILTERS;
  const o = raw as Record<string, unknown>;
  return {
    text: typeof o.text === 'string' ? o.text.slice(0, TEXT_MAX) : '',
    state: WORKTREE_STATES.includes(o.state as WorktreeState) ? (o.state as WorktreeState) : '',
    session: WORKTREE_SESSION_STATUSES.includes(o.session as WorktreeSessionStatus) ? (o.session as WorktreeSessionStatus) : '',
  };
}

export const isFilteringStorage = (f: StorageFilters): boolean => f.text.trim() !== '' || f.state !== '' || f.session !== '';

type FilteredRow = Pick<WorktreeRow, 'title' | 'branch' | 'project' | 'uncommitted' | 'unpushed' | 'safe'> & { session: WorktreeSessionStatus | null };

/** The rows the filters let through, in the order given. A row whose session status is not known passes only "any". */
export function storageRowsShown<T extends FilteredRow>(rows: readonly T[], filters: StorageFilters): T[] {
  const words = filters.text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    if (filters.state && worktreeStateOf(row) !== filters.state) return false;
    if (filters.session && row.session !== filters.session) return false;
    if (words.length === 0) return true;
    const hay = `${row.title} ${row.branch} ${row.project ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
