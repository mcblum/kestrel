// Settings → Workflow → Completing a session (server: shared/completion-prefs.ts, completion-prefs/api.ts): whether a
// session marked complete is unpinned, and whether the followup item it was started from is checked off too, asked
// each time or always. Switches save as they are changed; the value is held once, as a resource.
import { SettingSection } from './SettingHelp.tsx';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { changeCompletionPrefs, useCompletionPrefs } from '../completionPrefs.ts';

function CompletionSettingControls() {
  const loaded = useCompletionPrefs();
  if (loaded.state !== 'ready') return <p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason}</p>;
  const prefs = loaded.value;
  return (
    <>
      <label className="tag-rule-switch">
        <input type="checkbox" checked={prefs.unpinOnComplete} onChange={(e) => void changeCompletionPrefs({ unpinOnComplete: e.target.checked })} />
        Unpin a session when it is marked complete
      </label>
      <label className="tag-rule-switch">
        <input type="checkbox" checked={prefs.followupItem === 'always'} onChange={(e) => void changeCompletionPrefs({ followupItem: e.target.checked ? 'always' : 'ask' })} />
        Always check off the followup item a completed session was started from
      </label>
    </>
  );
}

const HELP = (
  <p className="settings-help">
    What happens when you mark a session complete. A pinned session leaves Pinned, unless you turn that off; Undo pins it
    again. A session started from a followup item can check that item off too: Kestrel asks each time, or, with the
    second switch on, checks it off without asking.
  </p>
);

export function CompletionSetting() {
  return (
    <SettingSection title="Completing a session" help={HELP}>
      <CompletionSettingControls />
    </SettingSection>
  );
}
