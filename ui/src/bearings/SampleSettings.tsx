import { Listing } from '../components/Listing.tsx';
// The designer's Settings → Bearings with sample data (the Lead row, two computers), kept so stage 5's design can
// still be judged. Shown only from the Demo choice of a development build (BearingsSettings.tsx loads it lazily behind
// `import.meta.env.DEV`); the built app never includes it.
import { SettingRow } from '../components/SettingRow.tsx';
import { useState } from 'react';
import { useDraft } from '../unsaved.ts';
import { SettingSection } from '../components/SettingHelp.tsx';
import { computers, history, limits, presets, recentRun, usage } from './sample.ts';
import './bearings.css';

function Limits() {
  const [saved, setSaved] = useState(limits.map((l) => String(l[1])));
  const [draft, setDraft] = useState(saved);
  const invalid = limits.find(([, , min, max], i) => !Number.isInteger(Number(draft[i])) || Number(draft[i]) < min || Number(draft[i]) > max);
  const anchor = useDraft({
    what: 'Bearings limits',
    changed: draft.some((s, i) => s !== saved[i]),
    problem: invalid ? `${invalid[0]} must be a whole number from ${invalid[2]} to ${invalid[3]}.` : null,
    save: async () => {
      setSaved(draft);
      return true;
    },
    discard: () => setDraft(saved),
  });
  const inputs = limits.map(([label, , min, max], i) => (
    <SettingRow key={label} label={label} htmlFor={label}>
      <div className="delegation-limit-field">
        <input
          id={label}
          type="number"
          min={min}
          max={max}
          step="1"
          value={draft[i]}
          onChange={(e) => setDraft(draft.map((v, j) => (i === j ? e.target.value : v)))}
        />
      </div>
    </SettingRow>
  ));
  return (
    <SettingSection title="Limits" help={<p className="settings-help">The lead reads one session at a time.</p>}>
      {inputs.slice(0, 3)}
      <details>
        <summary>More limits</summary>
        {inputs.slice(3)}
      </details>
      {invalid && (
        <p>
          {invalid[0]} accepts {invalid[2]} to {invalid[3]}.
        </p>
      )}
      <span className="draft-anchor" ref={anchor} />
    </SettingSection>
  );
}
function EarlierSessions() {
  const [period, setPeriod] = useState(0),
    [imports, setImports] = useState(false),
    [stage, setStage] = useState('idle');
  const [, sessions, asks, imported] = history[period]!;
  return (
    <SettingSection title="Read earlier sessions" help={<p className="settings-help">Read conversations from before Bearings was turned on.</p>}>
      <SettingRow label="Look back" htmlFor="br-period">
        <select className="form-control" id="br-period" value={period} disabled={stage === 'running'} onChange={(e) => setPeriod(+e.target.value)}>
          {history.map(([days], i) => (
            <option key={i} value={i}>
              {days ? days + ' days' : 'Everything'}
            </option>
          ))}
        </select>
      </SettingRow>
      {stage === 'confirm' && (
        <>
          <label className="tag-rule-switch">
            <input type="checkbox" checked={imports} onChange={(e) => setImports(e.target.checked)} />
            Include imported sessions ({imported})
          </label>
          <p>
            {sessions + (imports ? imported : 0)} sessions, about {asks + (imports ? imported * 2 : 0)} asks.
          </p>
        </>
      )}
      {stage === 'running' && <p>Reading earlier sessions…</p>}
      <button className="secondary-button" onClick={() => setStage(stage === 'idle' ? 'confirm' : stage === 'confirm' ? 'running' : 'idle')}>
        {stage === 'idle' ? 'Read earlier sessions' : stage === 'confirm' ? 'Start reading' : 'Stop'}
      </button>
      {stage === 'confirm' && (
        <button className="link-button" onClick={() => setStage('idle')}>
          Cancel
        </button>
      )}
    </SettingSection>
  );
}
function Spending() {
  return (
    <SettingSection title="What it spent" help={<p className="settings-help">Counts are reported by the agent that answered each ask.</p>}>
      <Listing>
        <thead>
          <tr>
            {['Period', 'Work', 'Asks', 'Tokens in', 'Tokens out', 'What it bought'].map((s) => (
              <th key={s}>{s}</th>
            ))}
          </tr>
        </thead>
        {usage.map((u) => (
          <tbody key={u.period}>
            {['Reading', 'Placing', 'Summarising'].map((s, i) => (
              <tr key={s}>
                {i === 0 && (
                  <th scope="rowgroup" rowSpan={3}>
                    {u.period}
                  </th>
                )}
                <th scope="row">{s}</th>
                <td>{u.asks[i]}</td>
                <td>{u.input[i]?.toLocaleString() ?? 'not reported'}</td>
                <td>{u.output[i]?.toLocaleString() ?? 'not reported'}</td>
                <td>
                  {u.bought[i]} {['sessions read', 'moments kept', 'threads'][i]}
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </Listing>
      <p>
        {recentRun.waiting} sessions waiting · Last run {recentRun.last}
      </p>
      <p>
        Last failed ask · {recentRun.agent} reported “{recentRun.reason}”
      </p>
    </SettingSection>
  );
}
function ModelChoice({ title, lead }: { title: string; lead: string }) {
  const [model, setModel] = useState('Automatic');
  return (
    <>
      <SettingRow label={title} htmlFor={title}>
        <select className="form-control" id={title} value={model} onChange={(e) => setModel(e.target.value)}>
          {presets.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </SettingRow>
      {model === 'Design' && lead === computers[1] && <p className="settings-help">Codex is unavailable on {lead}. Automatic is used.</p>}
    </>
  );
}
export default function SampleSettings() {
  const [lead, setLead] = useState(computers[1]!),
    [multiple, setMultiple] = useState(true),
    [enabled, setEnabled] = useState(true);
  return (
    <div className="br-settings">
      <details open>
        <summary>Example settings</summary>
        <SettingRow label="Example workspace" htmlFor="br-workspace">
          <select className="form-control" id="br-workspace" value={multiple ? 'many' : 'one'} onChange={(e) => setMultiple(e.target.value === 'many')}>
            <option value="many">Two computers</option>
            <option value="one">One computer</option>
          </select>
        </SettingRow>
      </details>
      <SettingSection title="Reading conversations" help={<p className="settings-help">Bearings uses asks and tokens from your own plan.</p>}>
        <label className="tag-rule-switch">
          <input type="checkbox" role="switch" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Turn on Bearings
        </label>
        {multiple && (
          <>
            <SettingRow label="Computer" htmlFor="br-lead">
              <select className="form-control" id="br-lead" value={lead} onChange={(e) => setLead(e.target.value)}>
                {computers.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </SettingRow>
            <p className="br-line">Choose which computer creates the bearings.</p>
          </>
        )}
        <ModelChoice title="Reading" lead={multiple ? lead : computers[0]!} />
        <ModelChoice title="Placing and summarising" lead={multiple ? lead : computers[0]!} />
      </SettingSection>
      <Limits />
      <EarlierSessions />
      <Spending />
      <p className="settings-help">Projects kept off Kestrel Connect are not considered.</p>
    </div>
  );
}
