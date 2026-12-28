// Settings → Storage's clean-up (design/storage): this computer's reminder threshold, a draft under the one Save bar,
// and the account's automatic removal stated as it stands, read from the resource Settings → Git edits it through
// (AutoRemovalSetting.tsx), with the way there.
import type { StorageReminderPrefs } from '@kestrel/agent-contract/delegation';
import { StorageReminderThere } from './StorageReminder.tsx';
import type { AutoRemoval } from '@kestrel/settings';
import { useResource } from '../data/resources.ts';
import { opener, openView } from '../route.ts';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { asCleanup, CLEANUP_PATH } from './CleanupPolicySetting.tsx';
import { ScopeHeading } from './ScopeMark.tsx';
import { StorageThreshold } from './StorageReminder.tsx';

const onOff = (on: boolean): string => (on ? 'on' : 'off');

/** The policy in one line and one sentence, as the Automatic removal row says it. */
export function autoRemovalText(auto: AutoRemoval): { line: string; detail: string } {
  const days = auto.idleDays === 1 ? '1 idle day' : `${auto.idleDays} idle days`;
  return {
    line: auto.idle ? `Clean worktrees are removed after ${days}` : 'Idle worktrees are kept',
    detail: `Always after completion or archive. After a merge or when the disk is low: desktops ${onOff(auto.desktop)}, worker nodes ${onOff(auto.node)}.`,
  };
}

function Policy() {
  const loaded = useResource(CLEANUP_PATH, asCleanup).value;
  if (loaded.state !== 'ready') {
    const why = loaded.state === 'loading' ? 'Loading…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason;
    return <p className="settings-help">{why}</p>;
  }
  const { line, detail } = autoRemovalText(loaded.value.auto);
  return (
    <>
      <strong>{line}</strong>
      <p className="settings-help">{detail}</p>
    </>
  );
}

/** Another computer's clean-up reminder, as it published it, changed there through Settings' computer funnel. */
export interface ReminderThere {
  name: string;
  reminder: StorageReminderPrefs | null;
  set: (next: StorageReminderPrefs) => Promise<unknown>;
  readOnly: string | null;
}

export function StorageCleanup({ here, there }: { here: boolean; there?: ReminderThere }) {
  return (
    <>
      {here ? (
        <section className="settings-section storage-section">
          <div className="scope-heading"><h2>Worktree clean-up</h2></div>
          <StorageThreshold />
        </section>
      ) : there?.reminder && (
        <section className="settings-section storage-section">
          <div className="scope-heading"><h2>Worktree clean-up</h2></div>
          <StorageReminderThere {...there} reminder={there.reminder} />
        </section>
      )}
      <section className="settings-section storage-section">
        <ScopeHeading title="Automatic removal" computer={null} />
        <div className="storage-policy">
          <div><Policy /></div>
          <button type="button" className="secondary-button" {...opener((newTab) => openView({ kind: 'settings', section: 'git' }, newTab))}>Edit policy in Git</button>
        </div>
      </section>
    </>
  );
}
