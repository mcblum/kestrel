// Settings → Environment: whether sessions load the agents' own settings and instruction files, on the computer picked.
import { AGENT_SETTINGS_LABEL } from '@kestrel/agent-contract/computers';
import type { ProjectSetup } from '@kestrel/agent-contract/connect';
import { ready, type Sourced } from '@kestrel/agent-contract/core';
import { useResource } from '../data/resources.ts';
import { act, call, OLDER_SERVER, putResource, RESTART_REASON } from '../store.ts';
import { SettingSection } from './SettingHelp.tsx';

const SETUP_PATH = '/api/setup';
type Defaults = { setup: ProjectSetup };
const asDefaults = (raw: unknown): Sourced<Defaults> => ready(raw as Defaults);

export function AgentSettingsSwitch({ loaded, disabled = false, onChange }: { loaded: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <SettingSection className="settings-section" title="Agents’ own settings" help={<p className="settings-help">Claude Code’s user, project and local settings, Codex’s instruction files such as AGENTS.md, and a project’s OpenCode configuration. A project can choose for itself on its Settings tab, under Agent setup. Changes apply to sessions started from now on.</p>}>
      <label className="tag-rule-switch">
        <input type="checkbox" role="switch" checked={loaded} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
        {AGENT_SETTINGS_LABEL}
      </label>
    </SettingSection>
  );
}

/** This computer's own. */
export function AgentSettingsSetting() {
  const { value: held } = useResource(SETUP_PATH, asDefaults);
  if (held.state === 'loading') return null;
  if (held.state !== 'ready') return <p className="settings-help">{held.reason === RESTART_REASON ? OLDER_SERVER : held.reason}</p>;
  const before = held.value;
  // Shown at once; what the server stored comes back and is what stays.
  const change = (loadSettings: boolean) => {
    putResource(SETUP_PATH, ready({ ...before, setup: { ...before.setup, loadSettings } }));
    void act(() => call<Defaults>(SETUP_PATH, { method: 'PATCH', body: JSON.stringify({ loadSettings }) })).then((saved) => putResource(SETUP_PATH, ready(saved ?? before)));
  };
  return <AgentSettingsSwitch loaded={before.setup.loadSettings} onChange={change} />;
}
