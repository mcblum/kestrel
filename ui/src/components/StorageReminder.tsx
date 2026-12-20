import { HardDrive } from 'lucide-react';
import { InteractionCard } from './InteractionCard.tsx';
import { SettingRow } from './SettingRow.tsx';
import { useEffect, useId, useState } from 'react';
import { ready } from '@kestrel/agent-contract/shared/sourced';
import { sizeText, validStorageThreshold, worktreeBytes, type StorageReminderPrefs } from '@kestrel/agent-contract/shared/stale-worktrees';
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

/** Settings → Storage's reminder threshold: a draft under the page's one Save bar (design/storage). */
export function StorageThreshold() {
  const prefs = usePrefs();
  const id = useId();
  if (prefs.state !== 'ready') return null;
  return (
    <>
      <SettingRow label="Reminder threshold (GB)" htmlFor={id}>
        <ThresholdField id={id} stored={prefs.value.thresholdGB} />
      </SettingRow>
      <p className="settings-help">Remind me when worktrees on this computer exceed this size.</p>
    </>
  );
}

/** Another computer's reminder: its switch and threshold, set there (`computer.settings.set`, key storageReminder). */
export function StorageReminderThere({ name, reminder, set, readOnly }: { name: string; reminder: StorageReminderPrefs; set: (next: StorageReminderPrefs) => Promise<unknown>; readOnly: string | null }) {
  const id = useId();
  return (
    <>
      <label className="tag-rule-switch">
        <input type="checkbox" checked={reminder.enabled} disabled={readOnly !== null} onChange={(e) => void set({ ...reminder, enabled: e.target.checked })} />
        Show a cleanup reminder when worktrees on {name} exceed the threshold
      </label>
      <SettingRow label="Reminder threshold (GB)" htmlFor={id}>
        <ThresholdField id={id} stored={reminder.thresholdGB} disabled={readOnly !== null} save={async (thresholdGB) => Boolean(await set({ ...reminder, thresholdGB }))} />
      </SettingRow>
      <p className="settings-help">Remind about worktrees on {name} past this size.</p>
    </>
  );
}

function ThresholdField({ id, stored, disabled = false, save: saveThere }: { id: string; stored: number; disabled?: boolean; save?: (thresholdGB: number) => Promise<boolean> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(stored);
  const thresholdGB = Number(text);
  const problem = validStorageThreshold(thresholdGB) ? null : 'Enter a threshold greater than zero in GB.';
  const anchor = useDraft({
    what: 'Cleanup reminder threshold',
    changed: draft !== null && thresholdGB !== stored,
    problem,
    save: async () => {
      if (problem || !(saveThere ? await saveThere(thresholdGB) : await save({ thresholdGB }))) return false;
      setDraft(null);
      return true;
    },
    discard: () => setDraft(null),
  });
  return (
    <>
      <input id={id} type="number" className="form-control storage-threshold" min="0" step="any" required disabled={disabled} value={text} aria-invalid={problem !== null} onChange={(e) => setDraft(e.target.value)} />
      <span ref={anchor} className="draft-anchor" />
    </>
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
