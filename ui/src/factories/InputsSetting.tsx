// Settings → Factories → Inputs (docs/designs/factories.md section 7): one switch per kind of input, off until switched on,
// the account's (the workflows' book), saved as it is changed; then each factory with what comes into it, in words.
// Inputs belong to a factory (shared/factory-inputs.ts); an address is made, rotated and removed on a page of its own.
import { useShallow } from 'zustand/react/shallow';
import { INPUT_KIND_LABEL, SWITCHED_INPUT_KINDS } from '@kestrel/agent-contract/shared/workflow-input';
import { SettingSection } from '../components/SettingHelp.tsx';
import { useApp } from '../store.ts';
import { setInputSwitch, useInputSwitches } from './inputsData.ts';

const HELP = (
  <p className="settings-help">
    What may come into a factory without anyone starting it from a session. A kind that is off is never asked for
    anything. One computer takes each thing that arrives; nothing is taken twice for the same ticket, request,
    occurrence or delivery to an address.
  </p>
);

export function InputsSetting() {
  const switches = useInputSwitches();
  const using = useApp(useShallow((s) => (s.factories?.factories ?? []).filter((f) => f.inputs.length > 0)));
  return (
    <SettingSection title="Inputs" help={HELP}>
      {SWITCHED_INPUT_KINDS.map((kind) => (
        <label key={kind} className="tag-rule-switch">
          <input type="checkbox" checked={switches[kind]} onChange={(e) => void setInputSwitch(kind, e.target.checked)} />
          {INPUT_KIND_LABEL[kind]}
        </label>
      ))}
      {using.length > 0 && (
        <ul className="factory-inputs-list">
          {using.map((f) => (
            <li key={f.id}>
              {f.name}
              <ul>
                {f.inputs.map((i) => (
                  <li key={i.id}>{i.name}: {i.words}{i.kind !== 'hook' && !switches[i.kind] ? <span className="settings-help"> · {INPUT_KIND_LABEL[i.kind]} is off</span> : !i.on ? <span className="settings-help"> · switched off</span> : null}</li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </SettingSection>
  );
}
