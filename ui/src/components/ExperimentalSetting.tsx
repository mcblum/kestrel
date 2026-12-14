// Settings → Experimental (Matt, 2026-12-12): what is still being tried, each off until switched on. Its first and only
// item is "Enable factories", the account's switch (shared/factories-switch.ts), which saves as it is changed; switching
// it off is refused with the runs named while any is under way, and the reason shows in the toasts.
import { FACTORIES_SWITCH_ABOUT, FACTORIES_SWITCH_LABEL } from '@kestrel/server/factories-switch';
import { setFactoriesOn, useFactoriesKnown, useFactoriesOn } from '../factoriesSwitch.ts';
import { SettingSection } from './SettingHelp.tsx';

export function ExperimentalSetting() {
  const on = useFactoriesOn();
  const known = useFactoriesKnown();
  return (
    <>
      <h1>Experimental</h1>
      <div className="settings-meta">Account settings · All computers</div>
      <SettingSection title="Factories" help={<p className="settings-help">{FACTORIES_SWITCH_ABOUT}</p>}>
        <label className="tag-rule-switch">
          <input type="checkbox" checked={on} disabled={!known} onChange={(e) => void setFactoriesOn(e.target.checked)} />
          {FACTORIES_SWITCH_LABEL}
        </label>
      </SettingSection>
    </>
  );
}
