// Change <factory> (design/new-factory, "change-projects" to "change-foreman"; Matt, 2026-12-12: "The same thing should
// apply to adding a project / changing stuff"): each section (projects, agents, workflows, inputs, foreman) has its
// editor by hand beside asking an agent, which opens Describe the change (DescribeFactory.tsx). What is typed is a draft
// under the page's one Save bar (unsaved.ts), saved through the routes the factory's own pages use (changeFactory, the
// agents' book, the workflows' book, the inputs), after which the page returns to the updated factory. Removing an item
// asks first. The section open is the page's address, remembered per factory.
import { useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowRight, Clock3, FilePenLine, GitPullRequest, MessagesSquare } from 'lucide-react';
import type { FactorySummary, FactoryInputSummary } from '@kestrel/server/factories';
import type { AgentDraft } from '@kestrel/server/account-agents';
import { draftPhase } from '@kestrel/server/factory-draft';
import type { WorkflowSummary } from '@kestrel/server/workflows';
import { askDialog } from '../components/askDialog.ts';
import { SaveBar } from '../components/SaveBar.tsx';
import { JobScheduleFields, initialJobSchedule } from '../pages/JobScheduleFields.tsx';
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
import { removeInput } from './inputsData.ts';
import { ProjectChecklist } from './ProjectChecklist.tsx';
import { ASKS_WORDS } from './FactoryContext.tsx';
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
function useEditor(f: FactorySummary, what: string, changed: boolean, problem: string | null, save: () => Promise<boolean>, discard: () => void) {
  return useSaveDraft({
    what, changed, persistent: true, problem: changed ? problem : null, discard,
    save: async () => {
      if (!(await save())) return false;
      discard();
      return true;
    },
    saved: () => back(f),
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

type InputKind = 'schedule' | 'ticket' | 'pull-request';
interface InputForm { name: string; kind: InputKind; schedule: JobSchedule; text: string; source: string; assigned: boolean; label: string; pin: string; project: string; collection: string }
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

function InputsEditor({ f }: { f: FactorySummary }) {
  const editable = f.inputs.filter((i) => i.kind !== 'hook');
  const hooks = f.inputs.filter((i) => i.kind === 'hook');
  const workflows = useWorkflows().filter((w) => w.factory === f.id && !w.builtIn);
  const scopes = useScopes();
  const [chosen, choose] = useRemembered(`change.${f.id}.input`, editable[0]?.id ?? NEW);
  const input = editable.find((i) => i.id === chosen);
  const stored = useMemo(() => formOfInput(input), [input]);
  // Inputs have a creation time, no revision number. Compare the editable fields.
  const base = input ? [input.name, input.spec, input.pin, input.collect, input.on] : NEW;
  const [form, setForm] = useChangeDraft(f, `input:${input?.id ?? NEW}`, stored, base);
  const [unread, setUnread] = useState<string | null>(null);
  const [reset, redraw] = useState(0);
  const set = (change: Partial<InputForm>) => setForm(current => ({ ...current, ...change }));
  const modeKey = `factory.${f.id}.${input?.id ?? NEW}.schedule-mode`;
  const scheduled = form.kind === 'schedule';
  const problem = !form.name.trim() ? 'Name the input.' : scheduled
    ? unread ?? scheduleProblem(form.schedule) : null;
  const save = async () => {
    const body = { name: form.name.trim(), on: input?.on ?? true, pin: form.pin && form.pin !== 'collect' ? { workflow: form.pin, project: form.project || null } : null, collect: form.pin === 'collect' ? form.collection.trim() : null, spec: specOf(form) };
    return !!(await act(() => call(`/api/factories/${encodeURIComponent(f.id)}/inputs${input ? `/${encodeURIComponent(input.id)}` : ''}`, json(input ? 'PUT' : 'POST', body))));
  };
  const anchor = useEditor(f, input ? input.name : 'New input', !same(form, stored) || (scheduled && !!unread), problem, save, () => {
    setForm(stored);
    drafts.set(modeKey, '');
    setUnread(null);
    redraw(n => n + 1);
  });
  const remove = async () => {
    if (!input || !(await askDialog(`${input.name} is removed: nothing more arrives through it.`, 'Remove input'))) return;
    if (await removeInput(f.id, input.id)) choose(NEW);
  };
  return <Pane title={input ? 'Edit input' : 'Add an input'} foot={<>{input && <button type="button" className="secondary-button" onClick={() => void remove()}>Remove input</button>}<span ref={anchor} /></>}>
    <div className="nf-fields">
      {editable.length > 0 && <label>Input to edit<select value={input ? input.id : NEW} onChange={(e) => choose(e.target.value)}>{editable.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}<option value={NEW}>New input</option></select></label>}
      <div className="nf-pair">
        <label>Input name<input value={form.name} onChange={(e) => set({ name: e.target.value })} /></label>
        <label>Kind<select value={form.kind} disabled={!!input} onChange={(e) => set({ kind: e.target.value as InputKind })}><option value="schedule">On a schedule</option><option value="ticket">Tickets</option><option value="pull-request">Reviews you are asked for</option></select></label>
      </div>
      {form.kind === 'schedule' && <>
        <div className="job-settings-body">
          <JobScheduleFields key={JSON.stringify([modeKey, base, reset])} modeKey={modeKey} descriptionBase={JSON.stringify(base)}
            value={form.schedule} change={schedule => set({ schedule })} pending={setUnread} />
        </div>
        <label>Each run works on<textarea rows={2} value={form.text} onChange={(e) => set({ text: e.target.value })} /></label>
      </>}
      {form.kind === 'ticket' && <div className="nf-pair">
        <label>Tracker<select value={form.source} onChange={(e) => set({ source: e.target.value })}><option value="">Every tracker switched on</option><option value="jira">Jira</option><option value="linear">Linear</option></select></label>
        <label>With the label<input value={form.label} onChange={(e) => set({ label: e.target.value })} /></label>
      </div>}
      {form.kind === 'ticket' && <label className="nf-check"><input type="checkbox" checked={form.assigned} onChange={(e) => set({ assigned: e.target.checked })} />Only tickets assigned to you</label>}
      <div className="nf-pair">
        <label>Goes to<select value={form.pin} onChange={(e) => set({ pin: e.target.value })}><option value="">The foreman routes it</option><option value="collect">Collect into a collection</option>{workflows.map((w) => <option key={w.id} value={w.id}>{w.def.name}</option>)}</select></label>
        {form.pin === 'collect' && <label>Collection<input value={form.collection} onChange={(e) => set({ collection: e.target.value })} /></label>}
        {form.pin && form.pin !== 'collect' && <label>In project<select value={form.project} onChange={(e) => set({ project: e.target.value })}><option value="">The workflow’s own</option>{f.projects.map((k) => <option key={k} value={k}>{projectNameOf(k, scopes)}</option>)}</select></label>}
      </div>
      {hooks.length > 0 && <p className="note">Incoming addresses ({hooks.map((h) => h.name).join(', ')}) are changed on <To view={{ kind: 'factories', factory: f.id, section: 'context' }}>Context &amp; inputs</To>.</p>}
      <To className="nf-more" view={{ kind: 'factories', factory: f.id, section: 'address' }}>Add an incoming address ↗</To>
    </div>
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
