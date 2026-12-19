// Settings → Model presets, a section of its own (Matt, 2026-11-20) (server: shared/who-does-what.ts): a few named combinations
// of agent, model, effort and fast mode, picked later from the controls under the message box and
// from the "Who does what" table. Rows are edited here and saved together.
import { useDraft } from '../unsaved.ts';
import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { AGENT_LABEL, type Agent } from '@kestrel/agent-contract/model';
import { MAX_PRESETS, missingStarters, ROW_LABEL, rowList, STARTER_PRESETS, hasStarterModel, starterModel, staysSuggested, waitsForModels, whoDoesWhatProblem, withoutPreset, withRowList, type ModelPreset, type RoleRow, type WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { modelNotListed } from '@kestrel/agent-contract/shared/model-choice';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { startingControls, useTabs } from '../tabsStore.ts';
import { saveWhoDoesWhat, useWhoDoesWhatResource } from '../whoDoesWhat.ts';
import { ModelControl } from './controls/ModelControl.tsx';
import { ProviderControl } from './controls/ProviderControl.tsx';
import { readCapabilities, useCapabilities } from './controls/useCapabilities.ts';
import { WhoDoesWhatSetting } from './WhoDoesWhatSetting.tsx';
import { SettingHeading } from './SettingHelp.tsx';

/** Draft presets get stable IDs so roles can reference them before saving. */
type Row = ModelPreset & { key: string; /** A common preset offered by name and not touched yet: its model is the one suggested for its name and agent (`starterModel`). */ suggested?: boolean };

const rowOf = (preset: ModelPreset): Row => ({ ...preset, key: preset.id });
/** What is saved: every row as a preset. */
const sent = (rows: readonly Row[]) => rows.map(({ key: _key, suggested: _suggested, ...preset }) => preset);

/** Whether this screen's question to an agent for its models is answered: a suggestion is taken only from an answer. */
type Catalogue = 'read' | 'reading' | 'failed';

function PresetRow({ row, index, catalogue, onChange, onRemove }: { row: Row; index: number; /** Its agent's models, as this screen asked for them. */ catalogue: Catalogue; onChange: (patch: Partial<Row>) => void; onRemove: () => void }) {
  // A suggestion with no list to come from yet shows no model as chosen; any pick then is the user's own.
  const waiting = waitsForModels(row, catalogue === 'read') ? (catalogue === 'failed' ? 'Choose a model' : 'Reading models…') : undefined;
  const caps = useCapabilities(row.agent);
  const id = `preset-name-${row.key}`;
  return (
    <li className="preset-row" aria-label={row.name || `Preset ${index + 1}`}>
      <label htmlFor={id} className="saved-action-field">
        <span className="preset-mobile-label">Name</span>
        <input id={id} className="form-control" spellCheck={false} placeholder="Deep review" value={row.name} onChange={(e) => onChange({ name: e.target.value })} />
      </label>
      <div className="preset-agent-field" role="group" aria-label={`Agent for ${row.name || `preset ${index + 1}`}`}>
        <span className="preset-mobile-label" aria-hidden="true">Agent</span>
        {/* Another agent's model means nothing here: the new agent starts at what is suggested for the preset's name (followed until its list is read, so never frozen on a list still on its way), else its default. */}
        <ProviderControl value={row.agent} fixed={false} onChange={(agent) => onChange({ agent, model: '', effort: '', fast: false, suggested: hasStarterModel(row.name, agent) })} />
      </div>
      <div className="preset-model-field" role="group" aria-label={`Model and effort for ${row.name || `preset ${index + 1}`}`}>
        <span className="preset-mobile-label" aria-hidden="true">Model / effort</span>
        <ModelControl models={caps.models} value={{ model: row.model, effort: row.effort, fast: row.fast }} running={false} placeholder={waiting} onChange={(s) => onChange({ model: s.model, effort: s.effort ?? '', fast: s.fast ?? false })} />
        {/* A name saved under another sign-in (a cloud provider's `openai.…`): said here, before a session fails on it. */}
        {modelNotListed(caps.models, caps.fromSdk, row.model) && (
          <p className="preset-model-problem" role="status">
            {AGENT_LABEL[row.agent]} does not list <code>{row.model}</code> with the way it is signed in now, so a session on this preset is likely to fail to start. Choose one of the models it lists.
          </p>
        )}
      </div>
      <button type="button" className="icon-button saved-action-remove" aria-label={`Remove ${row.name || `preset ${index + 1}`}`} title="Remove" onClick={onRemove}>
        <Trash2 aria-hidden />
      </button>
    </li>
  );
}

function Editor({ stored }: { stored: WhoDoesWhat }) {
  const defaults = useTabs(startingControls);
  const starter = (name: string): Row => ({ id: crypto.randomUUID(), key: crypto.randomUUID(), name, agent: defaults.agent, model: '', effort: '', fast: false, suggested: true });
  // With nothing saved yet the common presets are there to start from, each on the model suggested for it.
  const initial = (): Row[] => (stored.presets.length === 0 ? STARTER_PRESETS.map(starter) : stored.presets.map(rowOf));
  const [rows, setRows] = useState<Row[]>(initial);
  useEffect(() => setRows(initial()), [stored.presets]); // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState(stored);
  useEffect(() => setDraft(stored), [stored]);
  // Opening this screen asks each preset's agent for its models again: a sign-in or provider changed
  // since the list was read must not leave only the old choices here.
  const agents = [...new Set(rows.map((r) => r.agent))].sort().join(',');
  // What became of the question this screen asked each agent for its models. The list held before it (an agent's
  // stand-in list, Default alone, while the real one is fetched) is not one to save a suggestion from, and neither is a
  // question that failed.
  const [asked, setAsked] = useState<Partial<Record<Agent, Catalogue>>>({});
  useEffect(() => {
    let live = true;
    for (const agent of agents.split(',').filter(Boolean) as Agent[]) {
      void readCapabilities(agent).then((ok) => live && setAsked((before) => ({ ...before, [agent]: ok ? 'read' : 'failed' })));
    }
    return () => void (live = false);
  }, [agents]);
  const catalogue = (agent: Agent): Catalogue => asked[agent] ?? 'reading';
  // Whether anything was changed here since the presets were last read or discarded.
  const [touched, setTouched] = useState(false);
  useEffect(() => setTouched(false), [stored]);
  const change = (next: Row[]) => {
    setTouched(true);
    setRows(next);
  };
  const missing = missingStarters(rows.map((r) => r.name));
  // A suggestion's model is read from what its agent lists now, so it is right once the list arrives; a row touched keeps what it shows.
  const models: Record<Agent, readonly { id: string }[]> = { claude: useCapabilities('claude').models, codex: useCapabilities('codex').models, opencode: useCapabilities('opencode').models };
  const suggest = (name: string, agent: Agent) => starterModel(name, agent, models[agent]);
  const shown = rows.map((r) => (r.suggested ? { ...r, model: suggest(r.name, r.agent) } : r));
  const next = { ...draft, presets: sent(shown) };
  // A suggestion is saved only from its agent's answer: while that is on its way, or when it failed, the row would be
  // saved on the default and stay there. The user's own pick, another agent or removing the row ends the wait.
  const waiting = rows.find((r) => waitsForModels(r, catalogue(r.agent) === 'read'));
  const waitingWhy = !waiting ? null : catalogue(waiting.agent) === 'failed'
    ? `Kestrel could not read ${AGENT_LABEL[waiting.agent]}'s models. Choose a model for "${waiting.name}", give it another agent, or remove it.`
    : `Still reading ${AGENT_LABEL[waiting.agent]}'s models, which the suggested presets start on. Save in a moment.`;
  const problem = whoDoesWhatProblem(next) ?? waitingWhy;
  // The common presets as first offered are not a change to save or to ask about on leaving: they are saved with the first real one.
  const offered = stored.presets.length === 0 && draft === stored && !touched;
  const changed = !offered && JSON.stringify(next) !== JSON.stringify(stored);
  const anchor = useDraft({ what: 'Models & roles', changed, problem, save: () => saveWhoDoesWhat(next), discard: () => { setRows(initial()); setDraft(stored); setTouched(false); } });
  const add = (row?: RoleRow, index?: number) => {
    const id = crypto.randomUUID();
    const base = row ? `${ROW_LABEL[row]} preset` : '';
    let name = base;
    for (let n = 2; name && rows.some((r) => r.name.trim().toLowerCase() === name.toLowerCase()); n++) name = `${base} ${n}`;
    change([...rows, { id, key: id, name, agent: defaults.agent, model: defaults.model, effort: defaults.effort ?? '', fast: defaults.fast ?? false }]);
    // Made from a row's box: it goes into that box.
    if (row) {
      const list = [...rowList(draft, row)];
      list.splice(index ?? list.length, 1, id);
      setDraft(withRowList(draft, row, list));
    }
    requestAnimationFrame(() => {
      const input = document.getElementById(`preset-name-${id}`) as HTMLInputElement | null;
      input?.focus();
      input?.select();
    });
  };
  const remove = (row: Row) => {
    change(rows.filter((r) => r.id !== row.id));
    if (row.id) setDraft(withoutPreset(draft, row.id));
  };
  return (
    <>
      <h2>Model presets</h2>
      <p className="settings-help">Save an agent, model and effort under a name. Use it in a session or assign it to a role below.</p>
      {rows.length === 0 && <p className="settings-help">No presets yet.</p>}
      {offered && rows.length > 0 && <p className="settings-help">These common presets are suggestions. Change, remove or assign one below and they are saved together.</p>}
      <div className="preset-column-headings" aria-hidden="true">
        <span>Preset name</span><span>Agent</span><span>Model / effort</span><span />
      </div>
      <ul className="preset-list">
        {shown.map((row, i) => (
          <PresetRow key={row.key} row={row} index={i} catalogue={catalogue(row.agent)} onChange={(patch) => change(shown.map((r) => (r.key === row.key ? { ...r, ...patch, suggested: staysSuggested(r, patch, catalogue(patch.agent ?? r.agent) === 'read') } : r)))} onRemove={() => remove(row)} />
        ))}
      </ul>
      <div className="delegation-limits-actions preset-actions">
        <button type="button" disabled={rows.length >= MAX_PRESETS} onClick={() => add()}>
          <Plus aria-hidden /> Add preset
        </button>
        {missing.length > 0 && rows.length + missing.length <= MAX_PRESETS && (
          <button type="button" onClick={() => change([...rows, ...missing.map(starter)])}>Add common presets</button>
        )}
        <span className="preset-save-status">{`${rows.length} ${rows.length === 1 ? 'preset' : 'presets'}`}</span>

      </div>
      <WhoDoesWhatSetting value={next} onChange={setDraft} onCreate={add} canCreate={rows.length < MAX_PRESETS} />
      {changed && problem && <span className="delegation-limit-problem" role="alert">{problem}</span>}
      <span ref={anchor} className="draft-anchor" />
    </>
  );
}

const HELP = (
  <p className="settings-help">
    A preset is an alias: an agent, model, effort and fast mode under one name, for combinations you switch between: everyday work, a deeper model for hard problems, a different provider for review. Pick one from Preset in the controls under the message box; a new preset
    starts from what new sessions start with. Presets are also what the roles in Who does what below point at. Removing a preset a role uses leaves that role to the session's own agent.
  </p>
);

export function PresetsSetting() {
  const loaded = useWhoDoesWhatResource();
  return (
    <>
      {/* The page's own heading: this is a section of Settings by itself. */}
      <SettingHeading level={1} title="Models & roles" help={HELP} />
      <section className="settings-section preset-editor">
        {loaded.state === 'ready' ? <Editor stored={loaded.value} /> : <p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason}</p>}
      </section>
    </>
  );
}
