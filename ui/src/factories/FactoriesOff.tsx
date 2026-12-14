// What a Factories page or setting shows while Factories is switched off (shared/factories-switch.ts): a plain page that
// says so and where to turn it on, never an error. A deep link, an open tab or a bookmark lands here.
import { FACTORIES_OFF } from '@kestrel/server/factories-switch';
import { openView } from '../route.ts';
import { useFactoriesKnown } from '../factoriesSwitch.ts';

export function FactoriesOff() {
  const known = useFactoriesKnown();
  if (!known) return null;
  return (
    <div className="settings-body">
      <h1>Factories is off</h1>
      <p className="settings-help">{FACTORIES_OFF}</p>
      <p>
        <button type="button" className="secondary-button" onClick={() => openView({ kind: 'settings', section: 'experimental' })}>Open Settings → Experimental</button>
      </p>
    </div>
  );
}
