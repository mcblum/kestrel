// Settings → Storage's worktree listing (design/storage, approved 2026-12-19; docs/designs/listings.md): one filter
// toolbar (search, worktree state, session status, Clear filters), the shared selection bar with Remove, and one line
// per worktree (its session's title over its branch). Select all and Shift-range act on the rows shown that are safe
// to remove; the filters are kept per account and computer.
import { useMemo, useState } from 'react';
import { keptChoiceReason, SESSION_STATUS_TEXT, sizeText, WORKTREE_SESSION_STATUSES, WORKTREE_STATE_TEXT, WORKTREE_STATES, worktreeStateText, type WorktreeRow, type WorktreeSessionStatus } from '@kestrel/agent-contract/shared/stale-worktrees';
import { asStorageFilters, isFilteringStorage, NO_STORAGE_FILTERS, storageRowsShown, type StorageFilters } from '@kestrel/server/storage-filters';
import { opener, openSession } from '../route.ts';
import { useApp } from '../store.ts';
import { saveCardSetting, useCardSetting } from '../cardMinimized.ts';
import { Listing } from './Listing.tsx';
import { ListingCheckbox, ListingControls, rowClick, useListingSelection } from './ListingSelection.tsx';
import { ListingActionButton } from './ListingActionButton.tsx';
import { InboxPick, InboxSearch } from './InboxList.tsx';

/** One worktree as the table shows it: the fields this computer's rows and a published row share. */
export type StorageRow = Pick<WorktreeRow, 'sessionId' | 'title' | 'branch' | 'project' | 'bytes' | 'reason' | 'uncommitted' | 'unpushed' | 'safe'> & {
  /** Where the session that made it stands; null when that computer's Kestrel does not say. */
  session: WorktreeSessionStatus | null;
};

export interface WorktreeListingProps {
  rows: readonly StorageRow[];
  /** Why nothing can be changed now (offline, an older Kestrel there), or null. */
  readOnly: string | null;
  /** The rows are this computer's, so a known session opens from its title. */
  here: boolean;
  /** Whose filters these are: the computer's name. */
  computerKey: string;
  onRemove: (sessionIds: readonly string[]) => Promise<void>;
}

const STATE_CHOICES = WORKTREE_STATES.map((value) => ({ value, label: WORKTREE_STATE_TEXT[value] }));
const SESSION_CHOICES = WORKTREE_SESSION_STATUSES.map((value) => ({ value, label: SESSION_STATUS_TEXT[value] }));

export const storageFiltersKey = (computerKey: string): string => `storage-filters:${computerKey}`;

/** The filters, kept per account and computer. */
function useStorageFilters(computerKey: string): [StorageFilters, (next: StorageFilters) => void] {
  const key = storageFiltersKey(computerKey);
  const text = useCardSetting(key, '');
  const filters = useMemo(() => {
    try {
      return text ? asStorageFilters(JSON.parse(text)) : NO_STORAGE_FILTERS;
    } catch {
      return NO_STORAGE_FILTERS;
    }
  }, [text]);
  return [filters, (next) => saveCardSetting(key, isFilteringStorage(next) ? JSON.stringify(next) : '')];
}

const sizeOf = (row: StorageRow): string => (row.bytes === null || row.bytes < 0 ? '—' : sizeText(row.bytes));

function Title({ row, opens }: { row: StorageRow; opens: boolean }) {
  const full = `${row.title} — ${row.branch}`;
  return opens
    ? <button type="button" className="worktree-title" title={full} {...opener((newTab) => openSession(row.sessionId, newTab))}>{row.title}</button>
    : <span className="worktree-title" title={full}>{row.title}</span>;
}

function Row({ row, checked, readOnly, opens, toggle }: { row: StorageRow; checked: boolean; readOnly: boolean; opens: boolean; toggle: (key: string, on: boolean, range: boolean) => void }) {
  const why = keptChoiceReason(row);
  const project = row.project ?? 'No project';
  const status = row.session ? SESSION_STATUS_TEXT[row.session] : null;
  const state = worktreeStateText(row);
  const where = [project, status].filter(Boolean).join(' · ');
  return (
    <tr className={checked ? 'selected' : undefined} onClick={(event) => row.safe && !readOnly && rowClick(event, row.sessionId, { checked, toggle })}>
      <td className="check">
        {!readOnly && (row.safe
          ? <ListingCheckbox id={row.sessionId} label={row.title} checked={checked} toggle={toggle} />
          : <input className="listing-check" type="checkbox" disabled aria-label={`${row.title}: ${why ?? state}`} title={why ?? undefined} />)}
      </td>
      <td className="session">
        <Title row={row} opens={opens} />
        <span className="worktree-meta" title={`${where} · ${row.branch}`}>
          <span className="worktree-where">{where}<span className="worktree-dot" aria-hidden> · </span></span>
          <span className="worktree-branch">{row.branch}</span>
        </span>
        <span className="worktree-state-inline" title={why ?? undefined}>{state}</span>
        <span className="worktree-size-inline">{sizeOf(row)}</span>
      </td>
      <td className="project" title={project}>{project}</td>
      <td className="status">{status ?? '—'}</td>
      <td className="state" title={why ?? undefined}>{state}</td>
      <td className="size">{sizeOf(row)}</td>
    </tr>
  );
}

export function WorktreeListing({ rows: all, readOnly, here, computerKey, onRemove }: WorktreeListingProps) {
  const [filters, setFilters] = useStorageFilters(computerKey);
  const rows = useMemo(() => storageRowsShown(all, filters), [all, filters]);
  const filtering = isFilteringStorage(filters);
  const safe = useMemo(() => (readOnly ? [] : rows.filter((r) => r.safe).map((r) => r.sessionId)), [rows, readOnly]);
  const selection = useListingSelection(safe);
  const [busy, setBusy] = useState(false);
  const known = useApp((s) => s.sessionsById);
  const { selected } = selection;
  const remove = async () => {
    setBusy(true);
    try {
      await onRemove(selected);
      selection.selectShown(selected, false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="inbox-toolbar storage-filters" role="group" aria-label="Filter worktrees">
        <InboxSearch label="Search worktrees" value={filters.text} onChange={(text) => setFilters({ ...filters, text })} />
        <InboxPick label="Worktree state" any="All states" value={filters.state} choices={STATE_CHOICES} onChange={(state) => setFilters(asStorageFilters({ ...filters, state }))} />
        <InboxPick label="Session status" any="Any status" value={filters.session} choices={SESSION_CHOICES} onChange={(session) => setFilters(asStorageFilters({ ...filters, session }))} />
        <button type="button" className="secondary-button" disabled={!filtering} onClick={() => setFilters(NO_STORAGE_FILTERS)}>Clear filters</button>
      </div>
      {!readOnly && (
        <ListingControls selection={selection} label="Select all visible worktrees that are safe to remove">
          <ListingActionButton label={busy ? 'Removing…' : selected.length > 0 ? `Remove ${selected.length}` : 'Remove'} disabled={busy || selected.length === 0} onClick={() => void remove()} />
        </ListingControls>
      )}
      {rows.length === 0 ? <p className="settings-help">No worktrees match these filters.</p> : (
        <Listing className="storage-table">
          <thead>
            <tr>
              <th scope="col" className="check">{!readOnly && <span className="visually-hidden">Select</span>}</th>
              <th scope="col" className="session">Session</th>
              <th scope="col" className="project">Project</th>
              <th scope="col" className="status">Status</th>
              <th scope="col" className="state">State</th>
              <th scope="col" className="size">Size</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <Row key={row.sessionId} row={row} readOnly={readOnly !== null} opens={here && known.has(row.sessionId)}
                checked={selection.picked.has(row.sessionId) && row.safe} toggle={selection.toggle} />
            ))}
          </tbody>
        </Listing>
      )}
    </>
  );
}

/** "3 of 6" at the Worktrees heading's end: what the filters show of what there is. */
export function useShownCount(rows: readonly StorageRow[], computerKey: string): string {
  const [filters] = useStorageFilters(computerKey);
  return `${storageRowsShown(rows, filters).length} of ${rows.length}`;
}
