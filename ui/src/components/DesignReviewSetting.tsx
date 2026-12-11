// Settings → Workflow → Design review (server: shared/completion-prefs.ts, `designFirst`): which appearance a design
// card shows first. A pick on a card is that card's own and is kept; this is only where each card begins.
import { SettingSection } from './SettingHelp.tsx';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { changeCompletionPrefs, useCompletionPrefs } from '../completionPrefs.ts';

function DesignReviewControls() {
  const loaded = useCompletionPrefs();
  if (loaded.state !== 'ready') return <p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason}</p>;
  return (
    <label className="tag-rule-switch">
      <input type="checkbox" checked={loaded.value.designFirst === 'dark'} onChange={(e) => void changeCompletionPrefs({ designFirst: e.target.checked ? 'dark' : 'light' })} />
      Show the dark screenshots first
    </label>
  );
}

const HELP = (
  <p className="settings-help">
    A design review shows each screen in light and dark. It begins with light, or with dark when this is on. The
    appearance you pick on a card stays as you move between its screens, open one full screen or come back later, and
    Live preview opens with it where the preview can follow.
  </p>
);

export function DesignReviewSetting() {
  return (
    <SettingSection title="Design review" help={HELP}>
      <DesignReviewControls />
    </SettingSection>
  );
}
