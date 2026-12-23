import { SettingHeading } from '../components/SettingHelp.tsx';
import { useState } from 'react';
import { reasonOf } from '@kestrel/agent-contract/core';
import { openView } from '../route.ts';
import { useApp } from '../store.ts';
import { guideName, guideProject, openGuide } from './guide.ts';
import { saveSetup } from './data.ts';

export function SetupSetting() {
  const workspace = useApp(s => s.workspace);
  const guide = guideProject(workspace);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setBusy(true); setError(null);
    try { await saveSetup('welcome'); openView({ kind: 'overview' }); }
    catch (e) { setError(reasonOf(e)); }
    finally { setBusy(false); }
  };
  return <section className="settings-section">
    <SettingHeading title="Welcome to Kestrel" label="Setup guide" help={<p className="settings-help">Run setup to check agents and add projects.{guide && ' Explore the onboarding sessions at your own pace.'}</p>} />
    <div>
      <button className="secondary-button" disabled={busy} onClick={() => void start()}>{busy ? 'Opening…' : 'Run setup'}</button>{' '}
      {guide && <button className="secondary-button" onClick={() => void openGuide()}>{guideName}</button>}
    </div>
    {error && <p className="field-error" role="alert">{error}</p>}
  </section>;
}
