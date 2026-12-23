import { Listing } from '../components/Listing.tsx';
// Settings → Bearings, stage 1 (docs/designs/bearings.md, sections 6 and 9), in the designer's layout: the switch, the
// Reading choice, the limits, Read earlier sessions, and what it spent (what is about threads, placing and summaries
// waits for the stage that builds it: liveView.ts, "What stage 1 has"). The switch and
// the selects save as they are changed; the limits are drafts under the page's one Save bar. Everything shown is the
// store's one `bearings` slice. The Lead row is stage 5. In a development build only, Demo shows the designer's sample
// settings below (SampleSettings.tsx, loaded lazily).
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { BearingsStatus, BearingsView } from '@kestrel/bearings';
import { BACKFILL_CHOICES, CODEX_LEFT_OUT, type BackfillChoice, type BearingsModel } from '@kestrel/bearings';
import { BEARINGS_LIMIT_TABLE, type BearingsLimitKey, type BearingsLimits } from '@kestrel/bearings';
import { AGENT_LABEL } from '@kestrel/agent-contract/core';
import { useCapabilities } from '../components/controls/useCapabilities.ts';
import { effortLabel, knownName, modelLabel, notOfferedText, offeredModels, optionFor, rowIdFor } from '@kestrel/agent-contract';
import { useModelNames } from '../components/controls/useModelChoice.ts';
import { SettingRow } from '../components/SettingRow.tsx';
import { SettingSection } from '../components/SettingHelp.tsx';
import { useDraft } from '../unsaved.ts';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';
import { bearingsActions, useBackfillCount, useBearings } from './actions.ts';
import { BACKFILL_LABELS, backfillConfirmText, bearingsPresets, limitsToSave, momentTime, passedOverText, SHOWN_LIMITS, shownLimitProblem, SPEND_PERIODS, spendRows, statusLineOf, waitingText } from './liveView.ts';
import { takeAskedPart } from './settingsLink.ts';
import './bearings.css';

const SampleSettings = import.meta.env.DEV ? lazy(() => import('./SampleSettings.tsx')) : null;

function Switch({ on }: { on: boolean }) {
  return (
    <label className="tag-rule-switch">
      <input type="checkbox" role="switch" checked={on} onChange={(e) => void bearingsActions.setOn(e.target.checked)} />
      Turn on Bearings
    </label>
  );
}

function CustomModelFields({ value, disabled, save }: { value: BearingsModel; disabled: boolean; save: (value: BearingsModel) => void }) {
  const { models, fromSdk } = useCapabilities(value.agent);
  const row = rowIdFor(models, value.model);
  const listed = offeredModels(models);
  // The default is a choice of its own here, so it is never folded into the row it stands for.
  const chosen = value.model === '' || listed.some(m => m.id === value.model) ? value.model : row ?? value.model;
  const notice = notOfferedText(models, fromSdk, value.model, AGENT_LABEL[value.agent]);
  const efforts = optionFor(models, value.model)?.efforts ?? [];
  return <>
    <SettingRow label="Model" htmlFor="br-model">
      <select id="br-model" className="form-control" disabled={disabled} value={chosen} title={notice ? `${notice} Saved as “${value.model}”` : undefined} onChange={e => save({ ...value, model: e.target.value, effort: '' })}>
        {!listed.some(m => m.id === chosen) && <option value={chosen}>{modelLabel(models, chosen, fromSdk)}{notice && knownName(models, chosen) ? ' (no longer offered)' : ''}</option>}
        {listed.map(m => <option key={m.id} value={m.id}>{modelLabel(models, m.id)}</option>)}
      </select>
    </SettingRow>
    <SettingRow label="Effort" htmlFor="br-effort">
      <select id="br-effort" className="form-control" disabled={disabled || (!efforts.length && !value.effort)} value={value.effort} onChange={e => save({ ...value, effort: e.target.value })}>
        <option value="">Model default</option>
        {value.effort && !efforts.includes(value.effort) && <option value={value.effort}>{effortLabel(value.effort)}</option>}
        {efforts.map(e => <option key={e} value={e}>{effortLabel(e)}</option>)}
      </select>
    </SettingRow>
  </>;
}

function SummaryModel({ status }: { status: BearingsStatus }) {
  const presets = bearingsPresets(useWhoDoesWhat().presets);
  const nameOf = useModelNames();
  const [saving, setSaving] = useState(false);
  const custom = status.settings.customModel;
  const preset = presets.find(p => p.id === status.settings.reading);
  const value = custom?.agent ?? (preset ? 'preset:' + preset.id : '');
  async function save(change: { customModel: BearingsModel } | { reading: string | null }) {
    setSaving(true);
    try { await bearingsActions.setSummaryModel(change); }
    finally { setSaving(false); }
  }
  return <>
    <SettingRow label="Provider" htmlFor="br-provider">
      <select id="br-provider" className="form-control" disabled={saving} value={value} onChange={e => {
        const id = e.target.value;
        if (id === 'claude' || id === 'opencode') void save({ customModel: { agent: id, model: '', effort: '' } });
        else void save({ reading: id ? id.slice(7) : null });
      }}>
        <option value="">Automatic</option>
        <option value="claude">{AGENT_LABEL.claude}</option><option value="opencode">{AGENT_LABEL.opencode}</option>
        {!!presets.length && <optgroup label="Saved presets">{presets.map(p => <option key={p.id} value={'preset:' + p.id}>{p.name}</option>)}</optgroup>}
      </select>
    </SettingRow>
    {custom && <CustomModelFields value={custom} disabled={saving} save={customModel => void save({ customModel })}/>}
    {preset && <p className="br-line">{[AGENT_LABEL[preset.agent], preset.model ? nameOf(preset.agent, preset.model) : 'Default model', preset.effort && effortLabel(preset.effort)].filter(Boolean).join(' · ')}</p>}
    {(status.reader.agent ? status.reader.note : status.reader.reason) && <p className="br-line">{status.reader.agent ? status.reader.note : status.reader.reason}</p>}
  </>;
}

/** Which computer creates the bearings: a select under the switch, always; with one computer, that one. */
function ComputerChoice({ status }: { status: BearingsStatus }) {
  const computers = status.computers ?? [];
  const [saving, setSaving] = useState(false);
  const value = status.lead?.id ?? computers.find(c => c.here)?.id ?? '';
  return (
    <>
      <SettingRow label="Processing computer" htmlFor="br-lead" help={<p className="settings-help">Only one computer processes Bearings for all your computers, so if you can, choose one that is always on.</p>}>
        <select id="br-lead" className="form-control" disabled={saving || computers.length < 2} value={value} onChange={e => {
          setSaving(true);
          void bearingsActions.setLead(e.target.value).finally(() => setSaving(false));
        }}>
          {computers.map(c => <option key={c.id} value={c.id} disabled={Boolean(c.cannot)}>{c.cannot ? `${c.name}: ${c.cannot}` : c.name}</option>)}
        </select>
      </SettingRow>
    </>
  );
}

type LimitDraft = Partial<Record<BearingsLimitKey, string>>;
const typed = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text));

function Limits({ limits }: { limits: BearingsLimits }) {
  const [draft, setDraft] = useState<LimitDraft>({});
  const textOf = (key: BearingsLimitKey): string => draft[key] ?? String(limits[key]);
  const changed = SHOWN_LIMITS.some(({ key }) => draft[key] !== undefined && typed(draft[key]!) !== limits[key]);
  const problem = SHOWN_LIMITS.map(({ key }) => shownLimitProblem(key, typed(textOf(key)))).find((p) => p !== null) ?? null;
  const anchor = useDraft({
    what: 'Bearings limits',
    changed,
    problem,
    save: async () => {
      const next = Object.fromEntries(SHOWN_LIMITS.filter(({ key }) => draft[key] !== undefined).map(({ key }) => [key, typed(draft[key]!)])) as Partial<BearingsLimits>;
      const saved = await bearingsActions.setLimits(limitsToSave(limits, next));
      if (saved) setDraft({});
      return saved;
    },
    discard: () => setDraft({}),
  });
  const inputs = SHOWN_LIMITS.map(({ key, label }) => {
    const { min, max } = BEARINGS_LIMIT_TABLE[key];
    const id = `br-limit-${key}`;
    return (
      <SettingRow key={key} label={label} htmlFor={id}>
        <div className="delegation-limit-field">
          <input id={id} type="number" min={min} max={max} step="1" value={textOf(key)} aria-invalid={shownLimitProblem(key, typed(textOf(key))) !== null} onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))} />
        </div>
      </SettingRow>
    );
  });
  const plain = SHOWN_LIMITS.map(({ plain }, i) => (plain ? inputs[i] : null));
  const more = SHOWN_LIMITS.map(({ plain }, i) => (plain ? null : inputs[i]));
  return (
    <SettingSection title="Limits" help={<p className="settings-help">Bearings makes one ask at a time, and never while a session's turn is running.</p>}>
      {plain}
      <details>
        <summary>More limits</summary>
        {more}
      </details>
      {problem && <p>{problem}</p>}
      <span className="draft-anchor" ref={anchor} />
    </SettingSection>
  );
}

function EarlierSessions({ status }: { status: BearingsStatus }) {
  const [period, setPeriod] = useState<BackfillChoice>('7');
  const [imports, setImports] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const count = useBackfillCount(confirming ? period : null, imports);
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (takeAskedPart('earlier')) place.current?.scrollIntoView({ block: 'start' });
  }, []);
  const start = () => {
    setConfirming(false);
    const ask = { days: period, includeImported: imports };
    void (status.on ? bearingsActions.backfill(ask) : bearingsActions.setOn(true, ask));
  };
  return (
    <div ref={place}>
      <SettingSection title="Read earlier sessions" help={<p className="settings-help">Read conversations from before Bearings was turned on, newest first, within the day's limit.</p>}>
        <SettingRow label="Look back" htmlFor="br-period">
          <select className="form-control" id="br-period" value={period} disabled={status.backfilling} onChange={(e) => setPeriod(e.target.value as BackfillChoice)}>
            {BACKFILL_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {BACKFILL_LABELS[choice]}
              </option>
            ))}
          </select>
        </SettingRow>
        {confirming && (
          <>
            <label className="tag-rule-switch">
              <input type="checkbox" checked={imports} onChange={(e) => setImports(e.target.checked)} />
              Include imported sessions{count ? ` (${count.imported.toLocaleString()})` : ''}
            </label>
            <p>{count ? backfillConfirmText(count) : 'Counting…'}</p>
          </>
        )}
        {status.backfilling && <p>{statusLineOf(status) ?? 'Reading earlier sessions.'}</p>}
        {status.backfilling ? (
          <button className="secondary-button" onClick={() => void bearingsActions.stop()}>
            Stop
          </button>
        ) : confirming ? (
          <>
            <button className="secondary-button" disabled={count === null || count.sessions === 0} onClick={start}>
              Start reading
            </button>
            <button className="link-button" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button className="secondary-button" onClick={() => setConfirming(true)}>
            Read earlier sessions
          </button>
        )}
      </SettingSection>
    </div>
  );
}

const SPEND_HEADINGS = ['Period', 'Work', 'Asks', 'Input', 'Read from cache', 'Written to cache', 'Output', 'What it bought'];

function Spending({ view }: { view: BearingsView }) {
  const { status } = view;
  const failure = status.lastFailure;
  const passedOver = passedOverText(view.spend);
  return (
    <SettingSection title="What it spent" help={<p className="settings-help">Tokens as the agent that answered each ask reported them, in four numbers kept apart: each agent counts them differently. No cost is shown.</p>}>
      <div className="br-table">
      <Listing>
        <thead>
          <tr>
            {SPEND_HEADINGS.map((s) => (
              <th key={s}>{s}</th>
            ))}
          </tr>
        </thead>
        {SPEND_PERIODS.map(({ key, label }) => {
          const rows = spendRows(view.spend[key]);
          return (
          <tbody key={key}>
            {rows.map((row, i) => (
              <tr key={row.kind}>
                {i === 0 && (
                  <th scope="rowgroup" rowSpan={rows.length}>
                    {label}
                  </th>
                )}
                <th scope="row">{row.label}</th>
                <td>{row.asks}</td>
                <td>{row.input}</td>
                <td>{row.cacheRead}</td>
                <td>{row.cacheWrite}</td>
                <td>{row.output}</td>
                <td>{row.bought}</td>
              </tr>
            ))}
          </tbody>
          );
        })}
      </Listing>
      </div>
      <p>{waitingText(status)}</p>
      {passedOver && <p className="br-line">{passedOver}</p>}
      {failure && (
        <p>
          Last failed ask · {momentTime(failure.at)} · {failure.title} · {AGENT_LABEL[failure.agent]} reported “{failure.reason}”
        </p>
      )}
    </SettingSection>
  );
}

function Demo() {
  const [shown, setShown] = useState(false);
  if (!SampleSettings) return null;
  return (
    <details>
      <summary>Preview settings examples</summary>
      <label className="tag-rule-switch">
        <input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} />
        Show example settings for one or two computers
      </label>
      {shown && (
        <Suspense fallback={null}>
          <SampleSettings />
        </Suspense>
      )}
    </details>
  );
}

export function BearingsSettings() {
  const view = useBearings();
  return (
    <div className="br-settings">
      <h1>Bearings</h1>
      {!view ? (
        <p className="settings-help">Loading…</p>
      ) : (
        <>
          <SettingSection title="Reading conversations" help={<p className="settings-help">Bearings uses asks and tokens from your own plan.</p>}>
            <div className="br-processing">
              <Switch on={view.status.on} />
              <p className="br-line">Model usage is minimal but Bearing generation does count toward your quota.</p>
            </div>
            <ComputerChoice status={view.status} />
          </SettingSection>
          <SettingSection title="Summary model" help={<p className="settings-help">Used for the daily brief, activity cards, and regenerating saved Bearings.</p>}>
            <SummaryModel status={view.status} />
            <p className="br-line">{CODEX_LEFT_OUT}</p>
          </SettingSection>
          <Limits limits={view.status.settings.limits} />
          <EarlierSessions status={view.status} />
          <Spending view={view} />
          {view.status.keptOffNote && <p className="settings-help">{view.status.keptOffNote}</p>}
        </>
      )}
      <Demo />
    </div>
  );
}
