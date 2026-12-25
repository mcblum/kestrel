import { useEffect, useState } from 'react';
import { GripVertical, Monitor } from 'lucide-react';
import { jobFieldsOf, jobModeWords, jobProblem, type JobFields } from '@kestrel/factories';
import type { JobsView } from '@kestrel/factories';
import { accountStorageKey } from '../account-storage.ts';
import { SaveBar } from '../components/SaveBar.tsx';
import { openSession, openView } from '../route.ts';
import { act, call, useApp } from '../store.ts';
import { useDraft } from '../unsaved.ts';
import { DEFAULT_CONTROLS } from '@kestrel/agent-contract/sidebar';
import { applyPreset } from '@kestrel/agent-contract';
import { ProviderControl } from '../components/controls/ProviderControl.tsx';
import { PresetControl } from '../components/controls/PresetControl.tsx';
import { ModelControl } from '../components/controls/ModelControl.tsx';
import { useLoadRouting } from '../load-routing/loadRouting.ts';
import { LOAD_ROUTING_ORDER_NOTE } from '@kestrel/settings';
import { useCapabilities } from '../components/controls/useCapabilities.ts';
import { startDrag, useReorderTarget } from '../components/sidebarDrag.ts';
import { PageHeader, PageHeaderTab } from './PageHeader.tsx';
import { JobTryButton, useJobTrial } from './JobTrial.tsx';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';
import { JobScheduleFields, initialJobSchedule } from './JobScheduleFields.tsx';
import { JobPreflightResults } from './JobPreflightResults.tsx';
import { jobPath, jsonBody, preflightJob, type PreflightResults } from './jobActions.ts';

const tabs = ['Definition', 'Schedule', 'Execution', 'Pre-flight'] as const;
type Tab = typeof tabs[number];
type Job = JobsView[number];

export function JobEditor({ job }: { job?: Job }) {
  const projects = useApp(s => s.workspace?.projects);
  const computers = useApp(s => s.jobComputers);
  const here = useApp(s => s.jobComputerHere);
  const trial = useJobTrial();
  const routing = useLoadRouting();
  const { presets } = useWhoDoesWhat();
  const tabKey = accountStorageKey(`kestrel.jobs.editor.${job?.id ?? 'new'}`);
  // A new job always starts at its first tab; an existing one reopens where it was left.
  const [tab, setTab] = useState<Tab>(() => (job && tabs.find(value => value === localStorage.getItem(tabKey))) || 'Definition');
  const [initial, setInitial] = useState<JobFields>(() => job ? jobFieldsOf(job) : {
    def: { name: '', project: '', prompt: '', agent: 'codex', model: '', timeoutMinutes: 30, needs: [], check: null },
    on: computers.length ? [here] : [], paused: false, schedule: initialJobSchedule(),
  });
  const [fields, setFields] = useState(initial);
  const [required, setRequired] = useState(initial.def.needs.join(', '));
  const [added, setAdded] = useState<string | null>(null);
  const [results, setResults] = useState<PreflightResults | null>(null);
  const [checking, setChecking] = useState(false);
  const [unread, setUnread] = useState<string | null>(null);
  // The prompt opens compact; Expand grows the same field in place, so the cursor and scroll stay where they were.
  // Kept per account and job, like the tab.
  const expandKey = `${tabKey}.prompt-expanded`;
  const [expanded, setExpandedState] = useState(() => localStorage.getItem(expandKey) === '1');
  const setExpanded = (next: boolean) => { localStorage.setItem(expandKey, next ? '1' : '0'); setExpandedState(next); };
  const { def, on } = fields;
  const preset = presets.find(item => item.id === def.preset);
  const controls = { ...DEFAULT_CONTROLS, agent: def.agent ?? 'codex', model: def.model ?? '' };
  const model = preset ? applyPreset(controls, preset) : controls;
  const caps = useCapabilities(model.agent);
  const edit = (next: Partial<JobFields>) => setFields({ ...fields, ...next });
  const define = (next: Partial<JobFields['def']>) => edit({ def: { ...def, ...next } });
  const draft = { ...fields, def: { ...def, needs: required.split(/[\s,]+/).filter(Boolean) } };
  // A schedule description typed and not read yet is a change too: leaving asks first, and Save says what is missing.
  const changed = added === null && (unread !== null || JSON.stringify(draft) !== JSON.stringify(initial));
  const problem = !changed ? null : unread ?? jobProblem(draft);
  const save = async (navigate = true): Promise<string | null> => {
    // Patch only the fields this editor changed. Pause and concurrent changes to other fields have their own owners.
    const body = { def: draft.def, schedule: draft.schedule, on: draft.on };
    if (job) {
      const patch = Object.fromEntries((['def', 'schedule', 'on'] as const)
        .filter(key => JSON.stringify(draft[key]) !== JSON.stringify(initial[key]))
        .map(key => [key, draft[key]]));
      const saved = await act(() => call<JobsView>(jobPath(job.id), jsonBody('PATCH', patch)));
      const updated = saved?.find(row => row.id === job.id);
      if (!updated) return null;
      const baseline = jobFieldsOf(updated);
      setInitial(baseline);
      setFields(baseline);
      setRequired(baseline.def.needs.join(', '));
      setResults(null);
      if (navigate) setAdded(updated.id);
      return updated.id;
    } else {
      const saved = await act(() => call<{ id: string }>('/api/jobs', jsonBody('POST', body)));
      if (!saved) return null;
      if (navigate) setAdded(saved.id);
      return saved.id;
    }
  };
  const anchor = useDraft({
    what: job?.def.name ?? 'New scheduled job', changed, problem, blocked: trial.pending,
    // Saving or discarding is how an edit is left: back to the job's page, or to the list from a new job.
    discard: () => { setFields(initial); setRequired(initial.def.needs.join(', ')); setAdded(job?.id ?? ''); },
    save: async () => Boolean(await save()),
  });
  useEffect(() => {
    if (added !== null) openView({ kind: 'jobs', id: added || undefined });
  }, [added]);
  // Rows keep their place when one is ticked or unticked; only a drag or the arrow keys move one.
  const [placed, setPlaced] = useState<string[]>(() => [...initial.on]);
  const choices = [...new Set([...placed, ...on, ...computers.map(computer => computer.id)])];
  const arrange = (order: string[], chosen: (id: string) => boolean = id => on.includes(id)) => {
    setPlaced(order);
    edit({ on: order.filter(chosen) });
  };
  const name = (id: string) => computers.find(computer => computer.id === (id === 'local' ? here : id))?.name ?? id;
  const selectedProject = projects?.some(project => project.id === def.project);
  const preflightComputers = job?.effectiveComputers ?? on;

  const check = <button type="button" className="secondary-button small" disabled={!job || checking || changed} onClick={async () => {
    if (!job) return;
    setChecking(true);
    const answer = await act(() => preflightJob(job.id));
    if (answer) setResults(answer);
    setChecking(false);
  }}>Run pre-flight</button>;
  // The run Try job started from here: said under the header, with its session once it has one (history is the job page's).
  const tried = trial.rows([])[0];
  const run = async (machine: string) => {
    const id = await trial.run(machine, async () => changed ? save(false) : job?.id ?? null);
    if (!job && id) setAdded(id);
  };

  return <>
    <PageHeader title={job ? 'Edit job' : 'New job'} line={job && `${job.def.name} · ${job.projectName}`}
      actions={<>
        <JobTryButton computers={job?.staysHere || (!changed && job) ? job.effectiveComputers : on} name={name}
          disabled={!!problem || trial.pending || (!job && !changed)} changed={changed || !job} run={run} />
      </>}
      views={<div className="local-tabs" role="group" aria-label="Job settings">{tabs.map(value =>
        <PageHeaderTab key={value} label={value} selected={tab === value} aria-pressed={tab === value} onClick={() => {
          setTab(value);
          if (job) localStorage.setItem(tabKey, value);
        }} />)}</div>} />
      <div className="job-settings-body">
        <span className="draft-anchor" ref={anchor} />
        {tried && <div className="job-trial-status" role="status">
          <span>{tried.sessionId ? `Test run started on ${name(tried.computer ?? '')}.` : `Starting a test run on ${name(tried.computer ?? '')}…`}</span>
          {tried.sessionId && <button type="button" className="secondary-button small" onClick={() => openSession(tried.sessionId!)}>Open session</button>}
        </div>}
        {tab === 'Definition' && <>
          <div className="job-identity">
            <label>Name<input className="form-control" value={def.name} onChange={e => define({ name: e.target.value })} /></label>
            <label>Project<select className="form-control" aria-label="Project" value={def.project} onChange={e => define({ project: e.target.value })}>
              <option value="">Choose a project</option>
              {def.project && !selectedProject && <option value={def.project}>{job?.projectName ?? def.project}</option>}
              {projects?.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select></label>
          </div>
          <div className="job-prompt-head">
            <label htmlFor="job-prompt">Prompt</label>
            <button type="button" className="secondary-button small" aria-expanded={expanded} aria-controls="job-prompt" onClick={() => setExpanded(!expanded)}>{expanded ? 'Collapse' : 'Expand'}</button>
          </div>
          <textarea id="job-prompt" className={`form-control job-prompt${expanded ? ' expanded' : ''}`} rows={8} value={def.prompt} onChange={e => define({ prompt: e.target.value })} />
          <div className="ctl-set">
            <ProviderControl value={model.agent} fixed={false} autoFallback={false} onChange={agent => define({ preset: undefined, agent, model: '' })} />
            <span className="ctl-right">
              <PresetControl value={model} running={false} presetId={def.preset ?? null}
                onChange={(_next, id) => define({ preset: id, agent: undefined, model: undefined })} />
              <ModelControl agent={model.agent} list={caps} value={model} running={false} modelOnly
                onChange={next => define({ preset: undefined, agent: model.agent, model: next.model })} />
              <small>{jobModeWords(def)}</small>
            </span>
          </div>
        </>}
        {/* Kept on the page under every tab, so a description typed and not read yet is not lost by looking at another tab. */}
        <div hidden={tab !== 'Schedule'}>
          <JobScheduleFields modeKey={`${tabKey}.schedule-mode`} value={fields.schedule} pending={setUnread}
            change={schedule => setFields(current => ({ ...current, schedule }))} />
        </div>
        {tab === 'Execution' && <>
          <h2>Eligible computers</h2>
          <p className="settings-help">{routing.state === 'ready' && routing.value.on ? LOAD_ROUTING_ORDER_NOTE : 'Kestrel Connect offers the run in this order.'} Only one computer can hold it.</p>
          {choices.length ? <ul className="dir-list">{choices.map((id, index) =>
            <JobComputerRow key={id} id={id} name={name(id)} place={on.indexOf(id)} movable={choices.length > 1}
              toggle={checked => arrange(choices, other => other === id ? checked : on.includes(other))}
              move={(moving, after) => {
                if (moving === id) return;
                const order = choices.filter(other => other !== moving);
                order.splice(order.indexOf(id) + Number(after), 0, moving);
                arrange(order);
              }}
              moveBy={step => {
                const target = choices[index + step];
                if (!target) return;
                const order = [...choices];
                order[index] = target;
                order[index + step] = id;
                arrange(order);
              }} />)}</ul> : <div className="empty job-empty">No computers in this account.</div>}
          {choices.length > 0 && on.length === 0 && <p className="settings-help" role="status">Tick at least one computer for the job to run on.</p>}
          <label className="tick"><input type="checkbox" checked={def.retryElsewhere ?? false} onChange={e => define({ retryElsewhere: e.target.checked })} />Try the next computer when a run fails</label>
          <h2>Run settings</h2>
          <label className="tick"><input type="checkbox" checked={def.reuseSession ?? false} onChange={e => define({ reuseSession: e.target.checked })} />Continue in the last run’s session</label>
          <p className="settings-help">Each scheduled run goes on in the conversation the last one left on that computer, so the agent remembers what it found before. Off, every run starts fresh.</p>
          <label className="tick"><input type="checkbox" checked={def.readOnly ?? false} onChange={e => define({ readOnly: e.target.checked })} />Read only</label>
          <p className="settings-help">The agent can read the project and report, and cannot edit files or run commands. Off, the run is in Auto.</p>
          <label>Time limit (minutes)<input className="form-control" type="number" min="1" max="1440" value={def.timeoutMinutes || ''} onChange={e => define({ timeoutMinutes: +e.target.value })} /></label>
          <label className="tick"><input type="checkbox" checked={def.tellWhenDone ?? false} onChange={e => define({ tellWhenDone: e.target.checked })} />Also notify me on success</label>
        </>}
        {tab === 'Pre-flight' && <>
          <h2>Before each run</h2>
          <p className="settings-help">Each eligible computer checks project availability, agent access and disk space.</p>
          <label>Required commands<input className="form-control" placeholder="nmap, jq" value={required} onChange={e => setRequired(e.target.value)} /></label>
          <label>Run only if<input className="form-control" placeholder="test -n &quot;$(git log --since=2.days --oneline)&quot;" value={def.skipUnless ?? ''} onChange={e => define({ skipUnless: e.target.value || null })} /></label>
          <p className="settings-help">Runs in the project folder before each scheduled run. Any exit code but 0 skips that run quietly: nothing is started and nobody is told. Try job ignores it.</p>
          <label>Additional check command<input className="form-control" value={def.check ?? ''} onChange={e => define({ check: e.target.value || null })} /></label>
          <p className="settings-help">Runs in the project folder. Exit code 0 passes.</p>
          <h2>Latest results</h2>
          {(!job || changed) && <p className="settings-help">Save the job to check this configuration.</p>}
          <JobPreflightResults results={results} computers={preflightComputers} name={name} action={check} />
        </>}
      </div>
      <SaveBar sticky />
  </>;
}

const COMPUTER_ORDER = 'application/x-kestrel-job-computer';

interface JobComputerRowProps {
  id: string;
  name: string;
  /** Where it stands among the ticked computers, from 0; -1 when it is not ticked. */
  place: number;
  movable: boolean;
  toggle: (checked: boolean) => void;
  move: (moving: string, after: boolean) => void;
  moveBy: (step: number) => void;
}

function JobComputerRow({ id, name, place, movable, toggle, move, moveBy }: JobComputerRowProps) {
  const included = place >= 0;
  const reorder = useReorderTarget(COMPUTER_ORDER, move);
  return <li className={`dir-row${movable && reorder.edge ? ` drop-${reorder.edge}` : ''}`} {...(movable ? reorder.props : {})}>
    <div className="dir-line job-computer" draggable={movable} onDragStart={startDrag(COMPUTER_ORDER, id)} title={movable ? 'Drag to reorder' : undefined}>
      <input aria-label={`Allow ${name}`} type="checkbox" checked={included} onChange={e => toggle(e.target.checked)} />
      <Monitor aria-hidden />
      <span className="dir-text"><b>{name}</b>{/macbook|laptop/i.test(name) && <small>Runs only while this computer is awake.</small>}</span>
      <small>{place === 0 ? 'First choice' : included ? 'Fallback' : 'Not used'}</small>
      {movable && <button type="button" className="quiet-button"
        aria-label={`Reorder ${name} with the up and down arrow keys`}
        onKeyDown={event => {
          const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
          if (!step) return;
          event.preventDefault();
          moveBy(step);
        }}><GripVertical aria-hidden /></button>}
    </div>
  </li>;
}
