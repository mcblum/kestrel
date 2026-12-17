// Change <factory> (design/new-factory, "change-projects" to "change-foreman"; Matt, 2026-12-12: "The same thing should
// apply to adding a project / changing stuff"): each section (projects, agents, workflows, inputs, foreman) has its
// editor by hand beside asking an agent, which opens Describe the change (DescribeFactory.tsx). What is typed is a draft
// under the page's one Save bar (unsaved.ts), saved through the routes the factory's own pages use (changeFactory, the
// agents' book, the workflows' book, the inputs), after which the page returns to the updated factory. Removing an item
// asks first. The section open is the page's address, remembered per factory.
import { useCallback, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowRight, Clock3, FilePenLine, GitPullRequest, MessagesSquare } from 'lucide-react';
import type { FactorySummary, FactoryInputSummary } from '@kestrel/server/factories';
import type { AgentDraft } from '@kestrel/server/account-agents';
import { draftPhase } from '@kestrel/server/factory-draft';
import type { WorkflowSummary } from '@kestrel/server/workflows';
import { askDialog } from '../components/askDialog.ts';
import { SaveBar } from '../components/SaveBar.tsx';
import { JobScheduleFields, initialJobSchedule } from '../pages/JobScheduleFields.tsx';
import { INPUT_KIND_LABEL, SWITCHED_INPUT_KINDS, type SwitchedInputKind } from '@kestrel/server/workflow-input';
import { scheduleProblem, type JobSchedule } from '@kestrel/server/job-schedule';
import { act, call, drafts } from '../store.ts';
import { openView } from '../route.ts';
import { useDraft as useSaveDraft } from '../unsaved.ts';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';
import { changeDefinition, changeInstructions, createAgent, deleteAgent, useAgents, useRoles, useScopes } from './agentsData.ts';
import { changeFactory, projectNameOf } from './factoryData.ts';
import { useOpenDraft } from './draftsData.ts';
import { DescribeFactory } from './DescribeFactory.tsx';
import { To } from './Floor.tsx';
import { makeHook, removeInput, setInputSwitch, useInputSwitches } from './inputsData.ts';
import { ProjectChecklist } from './ProjectChecklist.tsx';
import { ASKS_WORDS, CopyOnce } from './FactoryContext.tsx';
import { useRemembered } from './remembered.ts';
import type { ChangeSection } from './changeSections.ts';
import { startingRunner } from './runners.ts';
import { useWorkflowDraft } from './useWorkflowDraft.ts';
import { useWorkflows } from './workflowsData.ts';
import './new-factory.css';


const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const NEW = '__new';
const back = (f: FactorySummary) => openView({ kind: 'factories', factory: f.id });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Like a workflow definition, a change belongs to its editor even while another
// section or workspace tab is open. Untouched editors follow incoming versions.
function useChangeDraft<T>(f: FactorySummary, field: string, stored: T, base: unknown): [T, (next: T | ((current: T) => T)) => void] {
  const key = `change-factory:${f.id}:${field}`;
  const subscribe = useCallback((notify: () => void) => drafts.subscribe(key, notify), [key]);
  const raw = useSyncExternalStore(subscribe, () => drafts.get(key));
  const read = (text: string): T => {
    if (!text) return stored;
    try {
      const draft = JSON.parse(text);
      return same(draft.base, base) ? draft.value as T : stored;
    } catch { return stored; }
  };
  const value = read(raw);
  return [value, update => {
    // Reading a schedule can finish after another field has changed.
    const next = typeof update === 'function' ? (update as (current: T) => T)(read(drafts.get(key))) : update;
    drafts.set(key, same(next, stored) ? '' : JSON.stringify({ base, value: next }));
  }];
}

/** One editor's draft under the page's Save bar; a successful save returns to the factory. */
function useEditor(f: FactorySummary, what: string, changed: boolean, problem: string | null, save: () => Promise<boolean>, discard: () => void, navigation: { saved?: () => void } = { saved: () => back(f) }) {
  return useSaveDraft({
    what, changed, persistent: true, problem: changed ? problem : null, discard,
    save: async () => {
      if (!(await save())) return false;
      discard();
      return true;
    },
    ...navigation,
  });
}

function Pane({ title, children, foot }: { title: string; children: ReactNode; foot?: ReactNode }) {
  return <section className="nf-edit">
    <div className="nf-method"><FilePenLine aria-hidden /> By hand</div>
    <h2>{title}</h2>
    {children}
    {foot && <div className="nf-edit-foot">{foot}</div>}
  </section>;
}

// ---- projects ---------------------------------------------------------------------------------------------------------

function ProjectsEditor({ f }: { f: FactorySummary }) {
  const [picked, pick] = useChangeDraft(f, 'projects', f.projects, f.version);
  const changed = !same([...picked].sort(), [...f.projects].sort());
  const anchor = useEditor(f, `${f.name}'s projects`, changed, null, async () => !!(await changeFactory(f.id, { projects: picked })), () => pick(f.projects));
  return <Pane title="Select projects" foot={<small><span ref={anchor} />{picked.length} selected</small>}>
    <p>Choose the projects this factory serves. A project can belong to several factories.</p>
    <ProjectChecklist factory={f.id} picked={picked} pick={pick} kept={f.projects} />
  </Pane>;
}

// ---- agents -----------------------------------------------------------------------------------------------------------

function AgentsEditor({ f }: { f: FactorySummary }) {
  const agents = useAgents().filter((a) => a.def.factory === f.id);
  const roles = useRoles();
  const who = useWhoDoesWhat();
  const scopes = useScopes();
  const [chosen, choose] = useRemembered(`change.${f.id}.agent`, agents[0]?.id ?? NEW);
  const agent = agents.find((a) => a.id === chosen);
  const blank = { name: '', role: roles[0]?.id ?? 'build', scope: 'all', text: '' };
  const stored = agent ? { name: agent.def.name, role: agent.def.role, scope: agent.def.scope, text: agent.text.text } : blank;
  const [form, setForm] = useChangeDraft(f, `agent:${agent?.id ?? NEW}`, stored, agent ? [agent.text.version, stored] : NEW);
  const role = roles.find((r) => r.id === form.role);
  const runner = agent?.def.runner ?? startingRunner(who, role);
  const problem = !form.name.trim() ? 'Name the agent.' : !runner ? 'Add a model preset in Settings → Model presets first: a new agent runs on one.' : null;
  const changed = !same(form, stored);
  const save = async () => {
    if (!runner) return false;
    if (!agent) {
      const def: AgentDraft = { name: form.name.trim(), role: form.role, scope: form.scope, factory: f.id, runner, fallbacks: [], servers: [], done: '', run: role?.kind === 'verify' ? { command: '', ready: '', url: '' } : null };
      return !!(await createAgent(def, form.text));
    }
    const def: AgentDraft = { ...agent.def, name: form.name.trim(), role: form.role, scope: form.scope, run: role?.kind === 'verify' ? agent.def.run ?? { command: '', ready: '', url: '' } : null };
    if (!same([def.name, def.role, def.scope], [agent.def.name, agent.def.role, agent.def.scope]) && !(await changeDefinition(agent.id, def))) return false;
    return form.text === agent.text.text || !!(await changeInstructions(agent.id, form.text));
  };
  const anchor = useEditor(f, agent ? agent.def.name : 'New agent', changed, problem, save, () => setForm(stored));
  const remove = async () => {
    if (!agent || !(await askDialog(`${agent.def.name} is deleted with its instructions and lessons. This cannot be undone.`, 'Delete agent'))) return;
    if (await deleteAgent(agent.id)) choose(NEW);
  };
  return <Pane title={agent ? 'Edit role agent' : 'Add a role agent'} foot={<>{agent && <button type="button" className="secondary-button" onClick={() => void remove()}>Remove agent</button>}<span ref={anchor} /></>}>
    <div className="nf-fields">
      <label>Agents<select value={agent ? agent.id : NEW} onChange={(e) => choose(e.target.value)}>{agents.map((a) => <option key={a.id} value={a.id}>{a.def.name}</option>)}<option value={NEW}>Add an agent…</option></select></label>
      <label>Agent name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
      <div className="nf-pair">
        <label>Role<select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label>Serves<select value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}><option value="all">Every project</option>{f.projects.map((k) => <option key={k} value={k}>{projectNameOf(k, scopes)}</option>)}</select></label>
      </div>
      <label>Role instructions<textarea rows={4} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} /></label>
      {agent && <To className="nf-more" view={{ kind: 'factories', agent: agent.id }}>Its runner, servers and lessons on its page ↗</To>}
    </div>
  </Pane>;
}

// ---- workflows --------------------------------------------------------------------------------------------------------

const NEW_WORKFLOW = JSON.stringify({ name: '', start: 'build', stages: { build: { name: 'Build', does: { role: 'build' }, prompt: '', to: [{ stage: 'end' }] } } }, null, 2);

function WorkflowsEditor({ f }: { f: FactorySummary }) {
  const workflows = useWorkflows().filter((w) => w.factory === f.id && !w.builtIn);
  const [chosen, choose] = useRemembered(`change.${f.id}.workflow`, workflows[0]?.id ?? NEW);
  const workflow = workflows.find((w) => w.id === chosen);
  const remove = async () => {
    if (!workflow || !(await askDialog(`${workflow.def.name} is deleted. Runs under way keep their version. This cannot be undone.`, 'Delete workflow'))) return;
    if (await act(() => call(`/api/workflows/${encodeURIComponent(workflow.id)}`, { method: 'DELETE' }))) choose(NEW);
  };
  const picker = <label>Workflows<select value={workflow ? workflow.id : NEW} onChange={(e) => choose(e.target.value)}>{workflows.map((w) => <option key={w.id} value={w.id}>{w.def.name}</option>)}<option value={NEW}>Add a workflow…</option></select></label>;
  return workflow
    ? <ExistingWorkflow key={`${workflow.id}:${workflow.version}`} f={f} workflow={workflow} remove={remove}>{picker}</ExistingWorkflow>
    : <NewWorkflow f={f}>{picker}</NewWorkflow>;
}

function ExistingWorkflow({ f, workflow, remove, children }: { f: FactorySummary; workflow: WorkflowSummary; remove: () => void; children: ReactNode }) {
  const draft = useWorkflowDraft(workflow, () => {}, () => back(f));
  return <Pane title="Edit workflow" foot={<><button type="button" className="secondary-button" disabled={draft.saving} onClick={remove}>Remove workflow</button><span ref={draft.anchor} /></>}>
    <div className="nf-fields" inert={draft.saving}>
      {children}
      <label>Definition<textarea className="nf-code" rows={14} spellCheck={false} value={draft.raw} onChange={e => draft.setRaw(e.target.value)} /></label>
      {draft.error && <p role="alert">{draft.error.problem}</p>}
      <p className="note">Saving creates a new version. Runs under way keep their version.</p>
      <To className="nf-more" view={{ kind: 'factories', workflow: workflow.id, tab: 'definition' }}>Its versions on its page ↗</To>
    </div>
  </Pane>;
}

function NewWorkflow({ f, children }: { f: FactorySummary; children: ReactNode }) {
  const [text, setText] = useChangeDraft(f, 'workflow:new', NEW_WORKFLOW, NEW);
  const save = async () => !!(await act(() => call('/api/workflows', json('POST', { def: text, factory: f.id }))));
  const anchor = useEditor(f, 'New workflow', text !== NEW_WORKFLOW, text.trim() ? null : 'Write the workflow.', save, () => setText(NEW_WORKFLOW));
  return <Pane title="Add a workflow" foot={<span ref={anchor} />}>
    <div className="nf-fields">
      {children}
      <label>Definition<textarea className="nf-code" rows={14} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} /></label>
    </div>
  </Pane>;
}

// ---- inputs -----------------------------------------------------------------------------------------------------------

const SOURCE_NAMES: Record<SwitchedInputKind, string> = {
  schedule: 'Schedules', ticket: 'Ticket inputs', 'pull-request': 'Pull request inputs', hook: 'Webhooks',
};
const SOURCES: Record<SwitchedInputKind, string> = {
  schedule: 'On a schedule', ticket: 'From tickets', 'pull-request': 'From pull requests', hook: 'From a webhook',
};
interface InputForm { name: string; kind: SwitchedInputKind; schedule: JobSchedule; text: string; source: string; assigned: boolean; label: string; pin: string; project: string; collection: string }
const formOfInput = (i: FactoryInputSummary | undefined): InputForm => {
  const s = i?.spec;
  return {
    name: i?.name ?? '', kind: s?.kind ?? 'schedule',
    schedule: s?.kind === 'schedule' ? s.schedule : initialJobSchedule(), text: s?.kind === 'schedule' ? s.text : '',
    source: s?.kind === 'ticket' ? s.source ?? '' : '', assigned: s?.kind === 'ticket' ? s.assigned : true, label: s?.kind === 'ticket' ? s.label ?? '' : '',
    pin: i?.collect ? 'collect' : i?.pin?.workflow ?? '', collection: i?.collect ?? '', project: i?.pin?.project ?? '',
  };
};
const specOf = (v: InputForm) => v.kind === 'schedule' ? { kind: v.kind, schedule: v.schedule, text: v.text.trim() }
  : v.kind === 'ticket' ? { kind: v.kind, source: v.source || null, assigned: v.assigned, label: v.label.trim() || null }
    : { kind: v.kind, on: 'review-request', label: null };

export function AddInputPage({ f }: { f: FactorySummary }) {
  if (f.builtIn) return <p className="note">The Nest takes no inputs.</p>;
  return <div className="nf nf-add-input">
    <To className="nf-back" view={{ kind: 'factories', factory: f.id, section: 'context' }}>‹ Context &amp; inputs</To>
    <InputsEditor f={f} adding />
  </div>;
}

function InputsEditor({ f, adding = false }: { f: FactorySummary; adding?: boolean }) {
  const switches = useInputSwitches();
  const sourceGroup = useId();
  const [made, setMade] = useState<{ name: string; address: string } | null>(null);
  const [inactive, setInactive] = useState<SwitchedInputKind | null>(null);
  const showReceipt = useRef(false);
  const backToInputs = () => openView({ kind: 'factories', factory: f.id, section: 'context' });
  const editable = f.inputs.filter((i) => i.kind !== 'hook');
  const hooks = f.inputs.filter((i) => i.kind === 'hook');
  const workflows = useWorkflows().filter((w) => w.factory === f.id && !w.builtIn);
  const scopes = useScopes();
  const [chosen, choose] = useRemembered(`change.${f.id}.input`, editable[0]?.id ?? NEW);
  // Creating is the Add input page's alone: here an input that exists is edited.
  const input = adding ? undefined : editable.find((i) => i.id === chosen) ?? editable[0];
  const stored = useMemo(() => formOfInput(input), [input]);
  // Inputs have a creation time, no revision number. Compare the editable fields.
  const base = input ? [input.name, input.spec, input.pin, input.collect, input.on] : NEW;
  const [form, setForm] = useChangeDraft(f, `input:${input?.id ?? NEW}`, stored, base);
  const [unread, setUnread] = useState<string | null>(null);
  const [reset, redraw] = useState(0);
  const set = (change: Partial<InputForm>) => setForm(current => ({ ...current, ...change }));
  const modeKey = `factory.${f.id}.${input?.id ?? NEW}.schedule-mode`;
  const scheduled = form.kind === 'schedule';
  const workflow = workflows.find(w => w.id === form.pin);
  const needsProject = workflow?.def.project === 'all';
  // Only pull requests bring their own repository. Other inputs need a destination project.
  const needsChoice = needsProject && form.kind !== 'pull-request';
  const problem = !form.name.trim() ? 'Name the input.'
    : f.inputs.some(i => i.id !== input?.id && i.name.toLowerCase() === form.name.trim().toLowerCase()) ? 'This input name is already in use.'
    : needsChoice && !form.project ? 'Choose a project for this workflow.'
    : scheduled ? unread ?? scheduleProblem(form.schedule) : null;
  const save = async () => {
    const route = {
      name: form.name.trim(),
      pin: form.pin && form.pin !== 'collect' ? {
        workflow: form.pin, project: form.project || null,
        ...(input?.pin?.workflow === form.pin && input.pin.options ? { options: input.pin.options } : {}),
      } : null,
      collect: form.pin === 'collect' ? form.collection.trim() : null,
    };
    if (form.kind === 'hook') {
      const answer = await makeHook(f.id, route);
      if (!answer) return false;
      setMade({ name: route.name, address: answer.address });
    } else {
      const body = { ...route, on: input?.on ?? true, spec: specOf(form) };
      const path = `/api/factories/${encodeURIComponent(f.id)}/inputs${input ? `/${encodeURIComponent(input.id)}` : ''}`;
      if (!(await act(() => call(path, json(input ? 'PUT' : 'POST', body))))) return false;
    }
    // Creation is complete. Retry only the account switch if that second request fails.
    showReceipt.current = form.kind === 'hook';
    if (!input && !switches[form.kind] && !(await setInputSwitch(form.kind, true))?.[form.kind]) {
      showReceipt.current = true;
      setInactive(form.kind);
    }
    return true;
  };
  const finish = adding ? backToInputs : () => back(f);
  const anchor = useEditor(f, input ? input.name : 'New input', !same(form, stored) || (scheduled && !!unread), problem, save, () => {
    setForm(stored);
    drafts.set(modeKey, '');
    setUnread(null);
    redraw(n => n + 1);
  }, { saved: () => { if (!showReceipt.current) finish(); } });
  const remove = async () => {
    if (!input || !(await askDialog(`${input.name} is removed: nothing more arrives through it.`, 'Remove input'))) return;
    if (await removeInput(f.id, input.id)) choose(NEW);
  };
  if (made || inactive) return <>
    {inactive && <div className="input-off" role="alert">
      <div><b>Input saved. {SOURCE_NAMES[inactive]} are still off.</b>
        <small>Try again or turn them on in Settings → Factories → Inputs.</small></div>
      <button type="button" className="secondary-button small" onClick={async () => {
        if ((await setInputSwitch(inactive, true))?.[inactive]) {
          setInactive(null);
          if (!made) finish();
        }
      }}>Try again</button>
      {!made && <button type="button" className="secondary-button small" onClick={finish}>Done</button>}
    </div>}
    {made && <CopyOnce name={made.name} address={made.address} done={backToInputs} />}
  </>;
  const fields = <div className="nf-fields nf-input-fields">
      {!adding && editable.length > 0 && <label>Input to edit<select value={input ? input.id : NEW} onChange={(e) => choose(e.target.value)}>{editable.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>}
      {input ? <strong>{SOURCES[form.kind]}</strong> : <fieldset className="input-sources">
        <legend>What starts the work?</legend>
        {SWITCHED_INPUT_KINDS.map(kind => <label key={kind} className="nf-check">
          <input type="radio" name={sourceGroup} checked={form.kind === kind} onChange={() => set({ kind })} />
          {SOURCES[kind]}
        </label>)}
      </fieldset>}
      {!switches[form.kind] && !input && <p className="note" role="status">
        {SOURCE_NAMES[form.kind]} are off. Adding this input will turn them on for all factories.
      </p>}
      {!switches[form.kind] && input && <div className="input-off" role="status">
        <div><b>This source is off for all factories.</b>
          <small>You can save this input now. It won’t run until you turn on “{INPUT_KIND_LABEL[form.kind]}” in Settings → Factories → Inputs.</small></div>
        <button type="button" className="secondary-button small" onClick={() => openView({ kind: 'settings', section: 'factories' }, true)}>Open settings ↗</button>
      </div>}
      {form.kind === 'hook' && <p className="note">When you save, Kestrel creates a webhook URL for the sending service. Copy it when it appears. Kestrel shows it only once.</p>}
      {form.kind === 'pull-request' && <p className="note">Receive pull requests when someone asks you to review them.</p>}
      <label>Input name<input value={form.name} onChange={(e) => set({ name: e.target.value })} /></label>
      <div className="nf-pair">
        <label>Where should it go?<select value={form.pin} onChange={(e) => set({ pin: e.target.value, project: '' })}>
          <option value="">Let the foreman decide</option>
          <optgroup label="Start a workflow directly">{workflows.map(w => <option key={w.id} value={w.id}>{w.def.name}</option>)}</optgroup>
          <option value="collect">Collect without starting a workflow</option>
        </select></label>
        {form.pin === 'collect' && <label>Collection<input value={form.collection} onChange={(e) => set({ collection: e.target.value })} /></label>}
        {needsProject && <label>Project<select value={form.project} onChange={(e) => set({ project: e.target.value })}><option value="">{needsChoice ? 'Choose a project…' : 'Use the incoming project'}</option>{f.projects.map(k => <option key={k} value={k}>{projectNameOf(k, scopes)}</option>)}</select></label>}
      </div>
      {workflow && <small>Starts {workflow.def.name} directly{!needsProject && ` in ${projectNameOf(workflow.def.project, scopes)}`}. No foreman needed.</small>}
      {!form.pin && workflows.length > 0 && <small>Choose a workflow above to start it directly, without the foreman.</small>}
      {!workflows.length && <p className="note">Add a workflow under Workflows to send inputs directly to it.</p>}
      {form.kind === 'schedule' && <>
        <div className="job-settings-body">
          <JobScheduleFields key={JSON.stringify([modeKey, base, reset])} modeKey={modeKey} descriptionBase={JSON.stringify(base)}
            value={form.schedule} change={schedule => set({ schedule })} pending={setUnread} />
        </div>
        <label>What should happen each time?<textarea rows={2} value={form.text} onChange={(e) => set({ text: e.target.value })} /></label>
      </>}
      {form.kind === 'ticket' && <div className="nf-pair">
        <label>Tracker<select value={form.source} onChange={(e) => set({ source: e.target.value })}><option value="">Every tracker switched on</option><option value="jira">Jira</option><option value="linear">Linear</option></select></label>
        <label>With the label<input value={form.label} onChange={(e) => set({ label: e.target.value })} /></label>
      </div>}
      {form.kind === 'ticket' && <label className="nf-check"><input type="checkbox" checked={form.assigned} onChange={(e) => set({ assigned: e.target.checked })} />Only tickets assigned to you</label>}
      {!adding && hooks.length > 0 && <p className="note">Manage webhooks in <To view={{ kind: 'factories', factory: f.id, section: 'context' }}>Context &amp; inputs ↗</To>.</p>}
    </div>;
  if (adding) return <>{fields}<span ref={anchor} /></>;
  const addInput = <To className="secondary-button small" view={{ kind: 'factories', factory: f.id, section: 'address' }}>Add input</To>;
  if (!input) return <Pane title="Inputs" foot={<span ref={anchor} />}>
    <p className="note">{hooks.length > 0 ? 'This factory has only webhooks, which are managed in Context & inputs.' : 'This factory has no inputs yet.'}</p>
    {addInput}
  </Pane>;
  return <Pane title="Edit input" foot={<>{addInput}{input && <button type="button" className="secondary-button" onClick={() => void remove()}>Remove input</button>}<span ref={anchor} /></>}>
    {fields}
  </Pane>;
}

// ---- foreman ----------------------------------------------------------------------------------------------------------

function ForemanEditor({ f }: { f: FactorySummary }) {
  const stored = { instructions: f.foreman.instructions, asks: f.settings.foremanAsks };
  const [form, setForm] = useChangeDraft(f, 'foreman', stored, f.version);
  const save = async () => !!(await changeFactory(f.id, { foreman: { ...f.foreman, instructions: form.instructions }, settings: { ...f.settings, foremanAsks: form.asks } }));
  const anchor = useEditor(f, `${f.name}'s foreman`, !same(form, stored), null, save, () => setForm(stored));
  return <Pane title="Edit instructions" foot={<span ref={anchor} />}>
    <div className="nf-fields">
      <label>Routing instructions<textarea rows={5} value={form.instructions} placeholder="How the foreman routes what comes in, and when it asks you." onChange={(e) => setForm({ ...form, instructions: e.target.value })} /></label>
      <label>Before it starts work<select value={form.asks} onChange={(e) => setForm({ ...form, asks: e.target.value as typeof form.asks })}>{Object.entries(ASKS_WORDS).map(([k, words]) => <option key={k} value={k}>{words}</option>)}</select></label>
    </div>
  </Pane>;
}

// ---- the page ---------------------------------------------------------------------------------------------------------

/** The overview's and the change pages' link back to a draft of this factory under way or ready. */
export function DraftLink({ factory }: { factory: string | null }) {
  const open = useOpenDraft(factory);
  if (!open) return null;
  const ready = draftPhase(open) === 'ready';
  const what = factory ? 'factory changes' : 'a factory';
  return <To className="nf-draft-link" view={{ kind: 'factories', draft: open.session, ...(ready ? { review: true as const } : {}) }}>
    {ready ? <GitPullRequest aria-hidden /> : <Clock3 aria-hidden />}
    <div><b>{ready ? `${what[0]!.toUpperCase()}${what.slice(1)} ready for review` : `Agent drafting ${what}`}</b><small>{open.request}</small></div>
    <ArrowRight aria-hidden />
  </To>;
}

export function ChangeFactory({ f, section }: { f: FactorySummary; section: ChangeSection | 'describe' }) {
  const open = useOpenDraft(f.id);
  if (f.builtIn) return <p className="note">The Nest is built in and never changed.</p>;
  if (section === 'describe') return <div className="nf"><DescribeFactory f={f} /></div>;
  const Editor = { projects: ProjectsEditor, agents: AgentsEditor, workflows: WorkflowsEditor, inputs: InputsEditor, foreman: ForemanEditor }[section];
  return <div className="nf">
    <DraftLink factory={f.id} />
    <div className="nf-edit-layout">
      <Editor key={section} f={f} />
      <aside className="nf-ask">
        <div className="nf-method"><MessagesSquare aria-hidden /> With an agent</div>
        <h2>Describe the change</h2>
        <p>Ask for changes across projects, agents, workflows, inputs or routing. Review the agent’s proposal before it takes effect.</p>
        {open ? <To className="secondary-button" view={{ kind: 'factories', draft: open.session }}>Return to the draft</To>
          : <To className="secondary-button" view={{ kind: 'factories', factory: f.id, section: 'change', item: 'describe' }}>Ask an agent</To>}
      </aside>
    </div>
    <SaveBar watch={section} />
  </div>;
}
