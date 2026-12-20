// Settings → Storage for the computer picked (worker-nodes.md 18.3; design/storage, approved 2026-12-19): its disk, its
// worktrees with Remove for those chosen that lose nothing, this computer's reminder threshold and the account's
// automatic removal. This computer's rows come from GET /api/worktrees and its disk from GET /api/computer; another
// computer's from its offers record, read-only when it cannot be reached.
import type { StorageReminderPrefs } from '@kestrel/agent-contract/shared/stale-worktrees';
import { AlertTriangle } from 'lucide-react';
import { asComputerPublished, COMPUTER_PATH, type PublishedDisk } from '@kestrel/agent-contract/shared/computer-settings';
import { sizeText } from '@kestrel/agent-contract/shared/stale-worktrees';
import { ready, unavailable, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { useApp } from '../store.ts';
import { SettingHeading } from './SettingHelp.tsx';
import { StorageCleanup } from './StorageCleanup.tsx';
import { useShownCount, WorktreeListing, type StorageRow } from './StorageWorktrees.tsx';
import { removeWorktrees, useWorktrees } from './worktrees.ts';
import { ScopeHeading } from './ScopeMark.tsx';
import type { SettingsComputer } from '../settingsComputer.ts';
import { ARTIFACTS_STORAGE_PATH, artifactsStorageRows, asArtifactsStorage } from '@kestrel/server/artifact-manifest';
import '../styles/computer-settings.css';
import '../styles/inbox-list.css';
import '../styles/storage.css';

export type { StorageRow } from './StorageWorktrees.tsx';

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
  /** Another computer's: its artifacts storage as it published it (GET /api/artifacts/storage's answer), and its clean-up reminder, set there. */
  there?: { artifacts: unknown; reminder: StorageReminderPrefs | null; setReminder: (next: StorageReminderPrefs) => Promise<unknown> };
}

const HELP = (
  <p className="settings-help">
    You can remove a worktree when all changes are committed and pushed and the worktree is no longer in use. Replying to its session checks it out again.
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

function WorktreesSection({ computer, rows, total, readOnly, loading, onRemove }: Omit<StorageViewProps, 'disk'>) {
  const computerKey = computer.here ? 'here' : computer.name;
  return (
    <section className="settings-section storage-section">
      <div className="scope-heading">
        <h2>Worktrees</h2>
        {rows && rows.length > 0 && <ShownCount rows={rows} computerKey={computerKey} />}
      </div>
      {rows === null ? <p className="settings-help">{loading ?? 'Measuring the worktrees…'}</p>
        : rows.length === 0 ? <p className="settings-help">No session has a worktree on {computer.name}.</p>
        : <WorktreeListing rows={rows} readOnly={readOnly} here={computer.here} computerKey={computerKey} onRemove={onRemove} />}
      {rows !== null && total > rows.length && <p className="settings-help">{computer.name} has {total} worktrees; the {rows.length} listed are the ones most worth a look.</p>}
    </section>
  );
}

function ShownCount({ rows, computerKey }: { rows: readonly StorageRow[]; computerKey: string }) {
  return <small className="storage-count">{useShownCount(rows, computerKey)}</small>;
}

/** The page, from whatever computer's figures it is given. */
export function StorageView(props: StorageViewProps) {
  const { computer, rows, disk, readOnly } = props;
  const worktreeBytes = (rows ?? []).reduce((sum, r) => sum + (r.bytes !== null && r.bytes > 0 ? r.bytes : 0), 0);
  return (
    <div className="storage-page">
      <SettingHeading level={1} title="Storage" help={HELP} />
      {disk && (
        <section className="settings-section storage-section">
          <DiskNotice name={computer.name} disk={disk} stale={readOnly !== null && !computer.here} />
          <ScopeHeading title="Disk usage" computer={computer} />
          <DiskUsage disk={disk} worktreeBytes={worktreeBytes} />
        </section>
      )}
      <WorktreesSection {...props} />
      {computer.here ? <ArtifactsStorage /> : props.there && <ArtifactsRows raw={props.there.artifacts} />}
      <StorageCleanup here={computer.here} {...(props.there ? { there: { name: computer.name, reminder: props.there.reminder, set: props.there.setReminder, readOnly } } : {})} />
    </div>
  );
}

const asArtifacts = (raw: unknown) => {
  const storage = asArtifactsStorage(raw);
  return storage ? ready(storage) : unavailable('This Kestrel does not report its artifacts yet.');
};

/** What artifacts take on this computer and on Kestrel Connect (kestrel-artifacts.md section 9; design/storage). */
function ArtifactsStorage() {
  const loaded = useResource(ARTIFACTS_STORAGE_PATH, asArtifacts).value;
  if (loaded.state !== 'ready') return null;
  return <ArtifactsRows raw={loaded.value} />;
}

/** The Artifacts section from a storage answer: this computer's, or another's as it published it. */
function ArtifactsRows({ raw }: { raw: unknown }) {
  const storage = asArtifactsStorage(raw);
  if (!storage) return null;
  const { rows, notes } = artifactsStorageRows(storage);
  return (
    <section className="settings-section storage-section">
      <div className="scope-heading"><h2>Artifacts</h2></div>
      {rows.map((row) => (
        <div key={row.label} className="storage-fact">
          <span className="storage-fact-label">{row.label}</span>
          <span className="storage-fact-detail">{row.detail}</span>
          <span className="storage-fact-size">{row.size}</span>
        </div>
      ))}
      {notes.map((line) => <p key={line} className="settings-help">{line}</p>)}
    </section>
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
