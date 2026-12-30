// Settings → Workflow → Followup runs: the user's default instructions for a run, one setting of the account. The same
// editor as Edit defaults on a run's page (followups/plan/RunInstructions.tsx).
import { DefaultsForm } from '../followups/plan/RunInstructions.tsx';
import { useRunDefaults } from '../followups/plan/run-instructions.ts';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { SettingSection } from './SettingHelp.tsx';
import '../followups/plan/run.css';

const HELP = (
  <p className="settings-help">
    How a followup's run is to go when you press Run list: how the finished work is combined and reviewed, and whether
    agents may open pull requests, watch them with Autopilot and merge. Instructions are free text. Run settings, saved
    from a plan, are set apart from them and apply whatever the instructions say. Both are shown on the plan before
    anything starts. Existing plans keep theirs, and a run can have its own.
  </p>
);

export function RunInstructionsSetting() {
  const defaults = useRunDefaults();
  return (
    <SettingSection title="Followup runs" help={HELP}>
      {defaults.state === 'ready' ? <div className="run-text run-text-setting"><DefaultsForm defaults={defaults.value} /></div>
        : <p className="settings-help">{defaults.state === 'loading' ? 'Loading…' : defaults.reason === RESTART_REASON ? OLDER_SERVER : defaults.reason}</p>}
    </SettingSection>
  );
}
