// Add input and Edit input (design/factory-context, approved by Matt 2026-12-19): one page in the main canvas under
// Factories → factory → Context & inputs, so adding and editing happen in one place. Name (and, for a new input, its
// kind), "Where should it go?" (InputDestination), the kind's own fields (a schedule through JobScheduleFields with its
// Next runs, then "What should happen each time?"; a ticket's tracker and label; a webhook's options), then Remove input.
// What is typed is a draft under the page's one Save bar, kept per factory and input across navigation; saving goes
// through the factory's input routes (shared/factory-inputs.ts) and returns to the list.
import { useMachineName } from '../machines.ts';
import { useId, useMemo, useRef, useState } from 'react';
import type { FactoryInputSummary, FactorySummary } from '@kestrel/factories';
import { scheduleProblem } from '@kestrel/agent-contract/workflows';
import { HOOK_DROP_WORDS, INPUT_KIND_LABEL, SWITCHED_INPUT_KINDS, type SwitchedInputKind } from '@kestrel/agent-contract/workflows';
import { askDialog } from '../components/askDialog.ts';
import { JobScheduleFields, initialJobSchedule } from '../pages/JobScheduleFields.tsx';
import { openView } from '../route.ts';
import { act, call, drafts } from '../store.ts';
import { useDraft } from '../unsaved.ts';
import { useScopes } from './agentsData.ts';
import { same, useChangeDraft } from './changeDraft.ts';
import { projectNameOf } from './factoryData.ts';
import { CopyOnce } from './FactoryContext.tsx';
import { Section } from './Floor.tsx';
import { HookOptions } from './HookOptions.tsx';
import { InputDestination } from './InputDestination.tsx';
import { KIND_NAME } from './inputWords.ts';
import { inputProblem, routeOf, type InputForm } from './inputForm.ts';
import { makeHook, removeInput, rotateHook, setHookOptions, setInputSwitch, useFactoryInputList, useFactoryInputs, useInputSwitches } from './inputsData.ts';
import { noComputerWhy } from '@kestrel/agent-contract/computers';
import { useAccountComputers, useWorkflows } from './workflowsData.ts';
import '../styles/jobs.css';
import './factory-context.css';

const NEW = '__new';
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

const SOURCE_NAMES: Record<SwitchedInputKind, string> = {
  schedule: 'Schedules', ticket: 'Ticket inputs', 'pull-request': 'Pull request inputs', hook: 'Webhooks',
};

export const formOfInput = (i: FactoryInputSummary | undefined): InputForm => {
  const s = i?.spec;
  return {
    name: i?.name ?? '', kind: i?.kind ?? 'schedule',
    schedule: s?.kind === 'schedule' ? s.schedule : initialJobSchedule(), text: s?.kind === 'schedule' ? s.text : '',
    source: s?.kind === 'ticket' ? s.source ?? '' : '', assigned: s?.kind === 'ticket' ? s.assigned : true, label: s?.kind === 'ticket' ? s.label ?? '' : '',
    route: i?.collect ? 'collect' : i?.pin ? 'workflow' : 'foreman',
    workflow: i?.pin?.workflow ?? '', project: i?.pin?.project ?? '', collection: i?.collect ?? '',
  };
};

const specOf = (v: InputForm) => v.kind === 'schedule' ? { kind: v.kind, schedule: v.schedule, text: v.text.trim() }
  : v.kind === 'ticket' ? { kind: v.kind, source: v.source || null, assigned: v.assigned, label: v.label.trim() || null }
    : { kind: v.kind, on: 'review-request', label: null };

const backToInputs = (f: FactorySummary) => openView({ kind: 'factories', factory: f.id, section: 'context' });

export function InputPage({ f, id }: { f: FactorySummary; id: string | null }) {
  const list = useFactoryInputList(f.id);
  if (f.builtIn) return <p className="note">The Nest takes no inputs.</p>;
  const input = id ? list.find((i) => i.id === id) : undefined;
  if (id && !input) return <p className="note">This input is no longer in the factory.</p>;
  return <InputEditor key={input?.id ?? NEW} f={f} input={input} />;
}

function InputEditor({ f, input }: { f: FactorySummary; input: FactoryInputSummary | undefined }) {
  const switches = useInputSwitches();
  const kindId = useId();
  const scopes = useScopes();
  const workflows = useWorkflows().filter((w) => w.factory === f.id && !w.builtIn);
  const { state, refresh } = useFactoryInputs(f.id, f.inputs);
  const [made, setMade] = useState<{ name: string; address: string } | null>(null);
  const [inactive, setInactive] = useState<SwitchedInputKind | null>(null);
  const showReceipt = useRef(false);
  const stored = useMemo(() => formOfInput(input), [input]);
  // Inputs have a creation time, no revision number. Compare the editable fields.
  const base = input ? [input.name, input.spec, input.pin, input.collect, input.on] : NEW;
  const [form, setForm] = useChangeDraft(f.id, `input:${input?.id ?? NEW}`, stored, base);
  const [unread, setUnread] = useState<string | null>(null);
  const [reset, redraw] = useState(0);
  const set = (change: Partial<InputForm>) => setForm((current) => ({ ...current, ...change }));
  const modeKey = `factory.${f.id}.${input?.id ?? NEW}.schedule-mode`;
  const scheduled = form.kind === 'schedule';
  const projectName = (key: string) => projectNameOf(key, scopes);
  const nowhere = noComputerWhy(workflows.find((w) => w.id === form.workflow)?.def.on ?? [], useAccountComputers());
  const hook = input?.kind === 'hook' ? state?.hooks.find((h) => h.input === input.id) : undefined;
  // The computer that holds its secrets, when it is another one: named, and its options are changed there through the funnel.
  const heldOn = useMachineName(hook && !hook.address ? hook.heldOn : undefined);
  const status = state?.inputs.find((x) => x.id === input?.id);
  const dropped = Object.entries(status?.dropped ?? {}).filter(([, n]) => (n ?? 0) > 0);
  const problem = inputProblem(form, f.inputs.filter((i) => i.id !== input?.id), workflows) ?? (scheduled ? unread ?? scheduleProblem(form.schedule) : null);
  const save = async () => {
    const route = routeOf(form, input);
    if (form.kind === 'hook') {
      if (input) {
        if (!(await setHookOptions(f.id, input.id, route))) return false;
      } else {
        const answer = await makeHook(f.id, route);
        if (!answer) return false;
        setMade({ name: route.name, address: answer.address });
      }
    } else {
      const body = { ...route, on: input?.on ?? true, spec: specOf(form) };
      const path = `/api/factories/${encodeURIComponent(f.id)}/inputs${input ? `/${encodeURIComponent(input.id)}` : ''}`;
      if (!(await act(() => call(path, json(input ? 'PUT' : 'POST', body))))) return false;
    }
    // Creation is complete. Retry only the account switch if that second request fails.
    showReceipt.current = !input && form.kind === 'hook';
    if (!input && !switches[form.kind] && !(await setInputSwitch(form.kind, true))?.[form.kind]) {
      showReceipt.current = true;
      setInactive(form.kind);
    }
    return true;
  };
  const discard = () => {
    setForm(stored);
    drafts.set(modeKey, '');
    setUnread(null);
    redraw((n) => n + 1);
  };
  const anchor = useDraft({
    what: input ? input.name : 'New input', changed: !same(form, stored) || (scheduled && !!unread), persistent: true,
    problem: !same(form, stored) || unread ? problem : null, discard,
    save: async () => {
      if (!(await save())) return false;
      discard();
      return true;
    },
    saved: () => { if (!showReceipt.current) backToInputs(f); },
  });
  const remove = async () => {
    if (!input) return;
    const stops = input.kind === 'hook' ? ' Its webhook URL stops working at once.' : '';
    if (!(await askDialog(`${input.name} is removed: nothing more arrives through it.${stops} This cannot be undone.`, 'Remove input'))) return;
    discard();
    if (await removeInput(f.id, input.id)) backToInputs(f);
  };
  const rotate = async () => {
    if (!input || !(await askDialog(`A new webhook URL for ${input.name} replaces the one senders use now, which stops working at once.`, 'Replace webhook URL'))) return;
    const answer = await rotateHook(f.id, input.id);
    if (answer) setMade({ name: input.name, address: answer.address });
    await refresh();
  };
  if (inactive || (made && !input)) return <div className="input-screen">
    {inactive && <div className="input-off" role="alert">
      <div><span className="input-off-title">Input saved. {SOURCE_NAMES[inactive]} are still off.</span>
        <small>Try again or turn them on in Settings → Factories → Inputs.</small></div>
      <button type="button" className="secondary-button small" onClick={async () => {
        if ((await setInputSwitch(inactive, true))?.[inactive]) {
          setInactive(null);
          if (!made) backToInputs(f);
        }
      }}>Try again</button>
      {!made && <button type="button" className="secondary-button small" onClick={() => backToInputs(f)}>Done</button>}
    </div>}
    {made && <CopyOnce name={made.name} address={made.address} done={() => backToInputs(f)} />}
  </div>;
  return <div className="input-screen">
    <div className="editor">
      <span ref={anchor} className="draft-anchor" />
      {made && <CopyOnce name={made.name} address={made.address} done={() => setMade(null)} />}
      <div className="fields">
        <label>Name<input className="form-control" value={form.name} onChange={(e) => set({ name: e.target.value })} /></label>
        {!input && <label htmlFor={kindId}>Kind
          <select id={kindId} className="form-control" value={form.kind} onChange={(e) => set({ kind: e.target.value as SwitchedInputKind, project: '' })}>
            {SWITCHED_INPUT_KINDS.map((kind) => <option key={kind} value={kind}>{KIND_NAME[kind]}</option>)}
          </select>
        </label>}
      </div>
      {nowhere && <p className="note" role="status">{nowhere} Until one is back, or the workflow runs on another, this input can’t start a run.</p>}
      {!switches[form.kind] && <p className="note" role="status">
        {input ? `${SOURCE_NAMES[form.kind]} are off for all factories. This input won’t run until you turn on “${INPUT_KIND_LABEL[form.kind]}” in Settings → Factories → Inputs.`
          : `${SOURCE_NAMES[form.kind]} are off. Adding this input will turn them on for all factories.`}
      </p>}
      <InputDestination value={form} kind={form.kind} workflows={workflows} projects={f.projects} projectName={projectName} change={set} />
      {form.kind === 'schedule' && <>
        <Section title="Schedule">
          <div className="job-settings-body">
            <JobScheduleFields key={JSON.stringify([modeKey, base, reset])} modeKey={modeKey} descriptionBase={JSON.stringify(base)}
              value={form.schedule} change={(schedule) => set({ schedule })} pending={setUnread} />
          </div>
        </Section>
        <label>What should happen each time?<textarea className="form-control" rows={3} value={form.text} onChange={(e) => set({ text: e.target.value })} /></label>
      </>}
      {form.kind === 'ticket' && <>
        <div className="fields">
          <label>Tracker<select className="form-control" value={form.source} onChange={(e) => set({ source: e.target.value })}><option value="">Every tracker switched on</option><option value="jira">Jira</option><option value="linear">Linear</option></select></label>
          <label>With the label<input className="form-control" value={form.label} onChange={(e) => set({ label: e.target.value })} /></label>
        </div>
        <label className="inline"><input type="checkbox" checked={form.assigned} onChange={(e) => set({ assigned: e.target.checked })} />Only tickets assigned to you</label>
      </>}
      {form.kind === 'pull-request' && <small>Receive pull requests when someone asks you to review them.</small>}
      {form.kind === 'hook' && !input && <small>When you save, Kestrel creates a webhook URL for the sending service. Copy it when it appears. Kestrel shows it only once.</small>}
      {input?.kind === 'hook' && <>
        <small>{hook?.address ? 'The webhook URL is set on this computer.' : heldOn ? `The webhook URL is held on ${heldOn}. It was shown once, when it was made; Replace webhook URL makes a new one held here.` : 'The webhook URL is not set on this computer.'}{hook?.waiting ? ` ${hook.waiting} waiting.` : ''}
          {dropped.length > 0 && ` Dropped here: ${dropped.map(([why, n]) => `${n} ${HOOK_DROP_WORDS[why] ?? why}`).join(', ')}.`}</small>
        {(hook?.address || heldOn) && hook && <HookOptions factory={f.id} input={input.id} name={input.name} hook={hook} saved={refresh} collectField={false} />}
        <button type="button" className="secondary-button" onClick={() => void rotate()}>Replace webhook URL</button>
      </>}
      {input && <button type="button" className="secondary-button" onClick={() => void remove()}>Remove input</button>}
    </div>
  </div>;
}
