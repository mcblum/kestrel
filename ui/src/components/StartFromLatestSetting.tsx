// The opt-out is the inverse of the existing startFromLatest preference.
import { SettingHeading } from './SettingHelp.tsx';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { GIT_SETTINGS_PATH, saveStartFromLatest, type GitSettingsView } from '../gitSettingsApi.ts';
import { useResource } from '../data/resources.ts';
import { act, OLDER_SERVER, putResource, RESTART_REASON } from '../store.ts';

const asView = (raw: unknown): Sourced<GitSettingsView> => ready(raw as GitSettingsView);

const HELP = (
  <p className="settings-help">
    By default, Kestrel fetches the selected branch and starts from its latest remote commit. Your checkout stays unchanged.
    Check this box to use the local branch instead, or the last known remote commit if there’s no local branch.
  </p>
);

export function StartFromLatestSetting() {
  const loaded = useResource(GIT_SETTINGS_PATH, asView).value;
  const change = async (startFromLatest: boolean) => {
    const view = await act(() => saveStartFromLatest(startFromLatest));
    if (view) putResource(GIT_SETTINGS_PATH, ready(view));
  };
  return (
    <section className="settings-section">
      <SettingHeading title="New sessions" help={HELP} />
      {loaded.state !== 'ready' ? (
        <p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason}</p>
      ) : (
        <label className="tag-rule-switch">
          <input type="checkbox" checked={loaded.value.startFromLatest === false} onChange={(e) => void change(!e.target.checked)} />
          Do not pull latest changes when creating a worktree
        </label>
      )}
    </section>
  );
}
