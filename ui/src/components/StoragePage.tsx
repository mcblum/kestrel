// Settings → Storage for the computer picked (worker-nodes.md 18.3; design/computer-settings): its disk, its
// worktrees, and Remove for those chosen that lose nothing, with the shared multiselect (checkbox, Shift-range, select
// all). This computer's rows come from GET /api/worktrees and its disk from GET /api/computer; another computer's from
// its offers record, read-only when it cannot be reached. The clean-up policy is the account's and lives in Git.
import { useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { asComputerPublished, COMPUTER_PATH, type PublishedDisk } from '@kestrel/server/computer-settings';
import { keptChoiceReason, sizeText, worktreeStateText, type WorktreeRow } from '@kestrel/server/stale-worktrees';
import { ready, unavailable, type Sourced } from '@kestrel/server/sourced';
import { useResource } from '../data/resources.ts';
import { opener, openSession, openView } from '../route.ts';
import { useApp } from '../store.ts';
import { SettingHeading } from './SettingHelp.tsx';
import { ListingCheckbox, rowClick, useListingSelection } from './ListingSelection.tsx';
import { SelectAll } from './SelectAll.tsx';
import { StorageThreshold } from './StorageReminder.tsx';
import { removeWorktrees, useWorktrees } from './worktrees.ts';
import { ScopeHeading } from './ScopeMark.tsx';
import type { SettingsComputer } from '../settingsComputer.ts';
import '../styles/computer-settings.css';

/** One worktree as the table shows it: the fields this computer's rows and a published row share. */
export type StorageRow = Pick<WorktreeRow, 'sessionId' | 'title' | 'branch' | 'project' | 'bytes' | 'reason' | 'uncommitted' | 'unpushed' | 'safe'>;

export interface StorageViewProps {
  computer: Pick<SettingsComputer, 'name' | 'kind' | 'here'>;
  rows: readonly StorageRow[] | null;
  /** How many worktrees it has in all (more than `rows` past what a computer publishes). */
  total: number;
  disk: PublishedDisk | null;
  /** Why nothing can be changed now (offline, an older Kestrel there), or null. */
  readOnly: string | null;
  /** Shown in place of the table while the rows are not known. */
  loading?: string | null;
  onRemove: (sessionIds: readonly string[]) => Promise<void>;
}

const HELP = (
  <p className="settings-help">
    Each session works in its own copy of its repository, a worktree. Only a worktree with nothing uncommitted and every commit pushed is safe to remove, and only those can be chosen here. A
    reply to a session whose worktree was removed checks it out again. When and whether Kestrel removes worktrees by itself is the account's clean-up policy, in Settings → Git.
  </p>
);

function DiskNotice({ name, disk, stale }: { name: string; disk: PublishedDisk; stale: boolean }) {
  if (disk.level === 'ok') return null;
  const free = sizeText(disk.free);
  return (
    <div className={`computer-notice ${disk.level}`} role="status">
      <AlertTriangle aria-hidden />
      <div>
        <strong>{disk.level === 'urgent' ? 'Critically low disk space' : 'Low disk space'}</strong>
        <p>{name} {stale ? 'last reported' : 'has'} {free} free. Review worktrees to free up space.</p>
      </div>
    </div>
  );
}

function DiskUsage({ disk, worktreeBytes }: { disk: PublishedDisk; worktreeBytes: number }) {
  const total = Math.max(disk.total, 1);
  const worktrees = Math.min(worktreeBytes, Math.max(disk.total - disk.free, 0));
  const other = Math.max(disk.total - disk.free - worktrees, 0);
  const pct = (n: number) => `${(n / total) * 100}%`;
  return (
    <>
      <div className="disk-usage-figures">
        <span><strong>{sizeText(disk.free)}</strong> <small>free</small></span>
        <small>{sizeText(disk.total)} total</small>
      </div>
      <div className="disk-bar" role="img" aria-label={`${sizeText(disk.free)} free of ${sizeText(disk.total)}`}>
        <span className="worktrees" style={{ width: pct(worktrees) }} />
        <span className="other" style={{ width: pct(other) }} />
      </div>
      <div className="disk-legend">
        <span className="worktrees">Worktrees · {sizeText(worktrees)}</span>
        <span className="other">Other files · {sizeText(other)}</span>
        <span>Free · {sizeText(disk.free)}</span>
      </div>
    </>
  );
}

function WorktreeTable({ rows, readOnly, here, onRemove }: { rows: readonly StorageRow[]; readOnly: string | null; here: boolean; onRemove: StorageViewProps['onRemove'] }) {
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
      <table className="storage-table">
        <thead>
          <tr>
            <th scope="col">{!readOnly && <SelectAll label="Select every worktree that is safe to remove" selection={{ keys: safe, state: !selected.length ? 'none' : selected.length === safe.length ? 'all' : 'some' }} onChange={selection.selectShown} />}</th>
            <th scope="col">Session / branch</th>
            <th scope="col">Project</th>
            <th scope="col">Worktree state</th>
            <th scope="col" className="size">Size</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const checked = selection.picked.has(row.sessionId) && row.safe;
            const why = keptChoiceReason(row);
            return (
              <tr key={row.sessionId} className={checked ? 'selected' : undefined} onClick={(event) => row.safe && !readOnly && rowClick(event, row.sessionId, { checked, toggle: selection.toggle })}>
                <td>
                  {!readOnly && (row.safe
                    ? <ListingCheckbox id={row.sessionId} label={row.title} checked={checked} toggle={selection.toggle} />
                    : <input className="listing-check" type="checkbox" disabled aria-label={`${row.title}: ${why ?? ''}`} title={why ?? undefined} />)}
                </td>
                <td>
                  {here && known.has(row.sessionId)
                    ? <button type="button" className="link-button worktree-title" title="Open the session" {...opener((newTab) => openSession(row.sessionId, newTab))}>{row.title}</button>
                    : <span className="worktree-title">{row.title}</span>}
                  <span className="worktree-branch">{row.branch}</span>
                </td>
                <td>{row.project ?? 'No project'}</td>
                <td title={why ?? undefined}>{worktreeStateText(row)}</td>
                <td className="size">{row.bytes === null || row.bytes < 0 ? '—' : sizeText(row.bytes)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="storage-footer">
        <span className="storage-count">{rows.length === 1 ? '1 worktree' : `${rows.length} worktrees`}</span>
        <span>{rows.filter((r) => r.safe).length} safe to remove</span>
        {!readOnly && (
          <button type="button" className="secondary-button small" disabled={busy || selected.length === 0} onClick={() => void remove()}>
            {busy ? 'Removing…' : selected.length > 0 ? `Remove ${selected.length}` : 'Remove'}
          </button>
        )}
      </div>
    </>
  );
}

/** The page, from whatever computer's figures it is given. */
export function StorageView({ computer, rows, total, disk, readOnly, loading, onRemove }: StorageViewProps) {
  const worktreeBytes = (rows ?? []).reduce((sum, r) => sum + (r.bytes !== null && r.bytes > 0 ? r.bytes : 0), 0);
  return (
    <>
      <SettingHeading level={1} title="Storage" help={HELP} />
      <section className="settings-section wide">
        {disk && <DiskNotice name={computer.name} disk={disk} stale={readOnly !== null && !computer.here} />}
        {disk && (
          <>
            <ScopeHeading title="Disk usage" computer={computer} />
            <DiskUsage disk={disk} worktreeBytes={worktreeBytes} />
          </>
        )}
        <ScopeHeading title="Worktrees" computer={computer} />
        {rows === null ? <p className="settings-help">{loading ?? 'Measuring the worktrees…'}</p>
          : rows.length === 0 ? <p className="settings-help">No session has a worktree on {computer.name}.</p>
          : <WorktreeTable rows={rows} readOnly={readOnly} here={computer.here} onRemove={onRemove} />}
        {rows !== null && total > rows.length && <p className="settings-help">{computer.name} has {total} worktrees; the {rows.length} listed are the ones most worth a look.</p>}
        <ScopeHeading title="Worktree clean-up" computer={null} />
        <div className="fixed-row">
          <div>
            <strong>Automatic removal</strong>
            <p className="settings-help">The same policy applies across your account.</p>
          </div>
          <button type="button" className="secondary-button small" {...opener((newTab) => openView({ kind: 'settings', section: 'git' }, newTab))}>View policy in Git</button>
        </div>
        {computer.here && <StorageThreshold />}
      </section>
    </>
  );
}

const asComputer = (raw: unknown) => {
  const published = asComputerPublished(raw);
  return published ? ready(published) : unavailable('This Kestrel does not report its disk yet.');
};

/** This computer's Storage: its own rows, and its disk as it publishes it. */
export function LocalStorage({ computer }: { computer: Pick<SettingsComputer, 'name' | 'kind' | 'here'> }) {
  const loaded = useWorktrees();
  const revision = useApp((s) => s.computerSettingsRevision);
  const published: Sourced<ReturnType<typeof asComputerPublished>> = useResource(COMPUTER_PATH, asComputer, String(revision)).value;
  const rows = loaded.state === 'ready' ? loaded.value.rows : null;
  return (
    <StorageView
      computer={computer}
      rows={rows}
      total={rows?.length ?? 0}
      disk={published.state === 'ready' ? published.value?.disk ?? null : null}
      readOnly={null}
      loading={loaded.state === 'unavailable' ? loaded.reason : null}
      onRemove={(ids) => removeWorktrees(ids)}
    />
  );
}
