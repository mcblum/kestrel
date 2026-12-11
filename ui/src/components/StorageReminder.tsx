import { HardDrive } from 'lucide-react';
import { InteractionCard } from './InteractionCard.tsx';
import { useEffect, useState } from 'react';
import { ready } from '@kestrel/server/sourced';
import { sizeText, validStorageThreshold, worktreeBytes, type StorageReminderPrefs } from '@kestrel/server/stale-worktrees';
import { useResource } from '../data/resources.ts';
import { openView } from '../route.ts';
import { act, call, putResource } from '../store.ts';
import { toasts } from '../toasts.ts';
import { useDraft } from '../unsaved.ts';
import { refreshWorktrees, useWorktrees } from './worktrees.ts';

const PATH = '/api/notifications/storage';
const DAY = 24 * 60 * 60 * 1000;
const parse = (raw: unknown) => ready(raw as StorageReminderPrefs);
const usePrefs = () => useResource(PATH, parse).value;

async function save(change: Partial<StorageReminderPrefs>) {
  const prefs = await act(() => call<StorageReminderPrefs>(PATH, { method: 'PUT', body: JSON.stringify(change) }));
  if (prefs) putResource(PATH, ready(prefs));
  return prefs;
}

export function StorageReminderSwitch() {
  const prefs = usePrefs();
  if (prefs.state !== 'ready') return null;
  return (
    <label className="tag-rule-switch">
      <input type="checkbox" checked={prefs.value.enabled} onChange={(e) => void save({ enabled: e.target.checked })} />
      Show a cleanup reminder in Kestrel when worktrees exceed the Storage threshold
    </label>
  );
}

export function StorageThreshold() {
  const prefs = usePrefs();
  if (prefs.state !== 'ready') return null;
  return <ThresholdField stored={prefs.value.thresholdGB} />;
}

function ThresholdField({ stored }: { stored: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(stored);
  const thresholdGB = Number(text);
  const problem = validStorageThreshold(thresholdGB) ? null : 'Enter a threshold greater than zero in GB.';
  const anchor = useDraft({
    what: 'Cleanup reminder threshold',
    changed: draft !== null && thresholdGB !== stored,
    problem,
    save: async () => {
      if (problem || !await save({ thresholdGB })) return false;
      setDraft(null);
      return true;
    },
    discard: () => setDraft(null),
  });
  return (
    <div className="worktree-bulk">
      <label>Cleanup reminder threshold (GB){' '}
        <input type="number" className="form-control" min="0" step="any" required value={text} aria-invalid={problem !== null} onChange={(e) => setDraft(e.target.value)} />
      </label>
      <span ref={anchor} className="draft-anchor" />
    </div>
  );
}

export function StorageReminder({ onStorage }: { onStorage: boolean }) {
  const prefs = usePrefs();
  if (prefs.state !== 'ready' || !prefs.value.enabled) return null;
  return <EnabledReminder onStorage={onStorage} thresholdGB={prefs.value.thresholdGB} />;
}

async function turnOffReminder() {
  if (await save({ enabled: false })) {
    toasts.show('Storage reminders turned off in Settings → Notifications', async () => { await save({ enabled: true }); });
  }
}

function EnabledReminder({ onStorage, thresholdGB }: { onStorage: boolean; thresholdGB: number }) {
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    const timer = window.setInterval(async () => {
      await refreshWorktrees();
      setDismissed(false);
    }, DAY);
    return () => window.clearInterval(timer);
  }, []);
  const measured = useWorktrees();
  if (onStorage || dismissed || measured.state !== 'ready') return null;
  const bytes = worktreeBytes(measured.value.rows);
  if (bytes <= thresholdGB * 1024 ** 3) return null;
  return (
    <div className="join-request-float">
      <InteractionCard compact="wrap" icon={<HardDrive />} title="Worktree storage reminder" heading={`Worktrees are using ${sizeText(bytes)}`} onExit={() => setDismissed(true)}><section className="connect-join-request" aria-label="Worktree storage reminder">
        <div className="connect-join-body"><p>Review your worktrees in Storage and remove any you no longer need.</p></div>
        <div className="connect-join-footer interaction-card-actions">
          <button className="link-button" onClick={() => void turnOffReminder()}>Don’t notify again</button>
          <button className="secondary-button small" onClick={() => setDismissed(true)}>Later</button>
          <button className="primary-button small" onClick={() => {
            setDismissed(true);
            openView({ kind: 'settings', section: 'worktrees' });
          }}>Review storage</button>
        </div>
      </section></InteractionCard>
    </div>
  );
}
