// Settings → Factories → Checks (docs/designs/factories.md section 5), as Design drew it: "Check a design before it is
// built on" (the Who does what record's switch, shared with Settings → Models & roles) and "Try it before it is called
// done" (the agents' book, so the same on every computer). Each saves as it is changed.
import { checksDesigns, NOBODY } from '@kestrel/agent-contract/shared/who-does-what';
import { SettingSection } from '../components/SettingHelp.tsx';
import { saveWhoDoesWhat, useWhoDoesWhatResource } from '../whoDoesWhat.ts';
import { setTryFirst, useTryFirst } from './agentsData.ts';

const HELP = (
  <p className="settings-help">
    A Build part waits for “Looks right” on the design it builds on. With Try it before it is called done, a Build part
    that changed files is tried by the project’s QA agent, in the same worktree and without changing it, before its
    report goes up as done; the report says what was tried and how it ended. It needs an agent whose role is of kind
    verify; without one, nothing is tried.
  </p>
);

export function ChecksSetting() {
  const who = useWhoDoesWhatResource();
  const stored = who.state === 'ready' ? who.value : NOBODY;
  const tryFirst = useTryFirst();
  return (
    <SettingSection title="Checks" help={HELP}>
      <label className="tag-rule-switch">
        <input type="checkbox" checked={checksDesigns(stored)} disabled={who.state !== 'ready'}
          onChange={(e) => void saveWhoDoesWhat(e.target.checked ? (({ checkDesigns: _, ...rest }) => rest)(stored) : { ...stored, checkDesigns: false })} />
        Check a design before it is built on
      </label>
      <label className="tag-rule-switch">
        <input type="checkbox" checked={tryFirst} onChange={(e) => void setTryFirst(e.target.checked)} />
        Try it before it is called done
      </label>
    </SettingSection>
  );
}
