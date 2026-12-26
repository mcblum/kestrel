// Settings → Workflow: load-based routing (server: load-routing/; worker-nodes.md section 19). One switch, off by
// default and the account's. What it agrees to (changes pushed with no question first) is always on the page under the
// switch, never only in the help.
import { useId } from 'react';
import { LOAD_ROUTING_LABEL, LOAD_ROUTING_PUSH_NOTICE } from '@kestrel/settings';
import { setLoadRouting, useLoadRouting } from './loadRouting.ts';
import { useSettingsComputers } from '../settingsComputer.ts';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { SettingSection } from '../components/SettingHelp.tsx';

function LoadRoutingControls() {
  const loaded = useLoadRouting();
  const alone = useSettingsComputers().list.length < 2;
  const noticeId = useId();
  if (loaded.state !== 'ready') return <p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason}</p>;
  return (
    <>
      <label className="tag-rule-switch">
        <input type="checkbox" checked={loaded.value.on} aria-describedby={noticeId} onChange={(e) => void setLoadRouting(e.target.checked)} />
        {LOAD_ROUTING_LABEL}
      </label>
      <p id={noticeId} className="settings-help">{LOAD_ROUTING_PUSH_NOTICE}</p>
      {alone && <p className="settings-help">It has an effect once your Kestrel Connect account has another computer.</p>}
    </>
  );
}

const HELP = (
  <>
    <p className="settings-help">
      When a session hands off a part of its work, Kestrel compares the CPU use and free memory of your computers that are online, have
      the project, take work and have what the part needs, such as Xcode for iOS tests. The part runs on the least busy
      one, which can be the computer you are on. One with less than 15% of its memory free comes after the others. The conversation says where it went and what was pushed.
    </p>
    <p className="settings-help">
      Scheduled jobs and workflows that list several computers are offered to the least busy of those first. A computer you or
      your project’s instructions name is always used. Work stays where it is when its branch cannot be pushed, for example
      on a base branch or in a project kept off Kestrel Connect. A session that asks before it starts others still asks.
    </p>
  </>
);

export function LoadRoutingSetting() {
  return (
    <SettingSection title="Load-based routing" help={HELP}>
      <LoadRoutingControls />
    </SettingSection>
  );
}
