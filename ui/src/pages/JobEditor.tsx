import { useEffect, useState } from 'react';
import { GripVertical, Monitor } from 'lucide-react';
import { jobFieldsOf, jobModeWords, jobProblem, type JobFields } from '@kestrel/server/account-jobs';
import type { JobsView } from '@kestrel/server/jobs';
import { accountStorageKey } from '../account-storage.ts';
import { SaveBar } from '../components/SaveBar.tsx';
import { openView } from '../route.ts';
import { act, call, useApp } from '../store.ts';
import { useDraft } from '../unsaved.ts';
import { DEFAULT_CONTROLS } from '@kestrel/server/tabs';
import { applyPreset } from '@kestrel/server/who-does-what';
import { ProviderControl } from '../components/controls/ProviderControl.tsx';
import { PresetControl } from '../components/controls/PresetControl.tsx';
import { ModelControl } from '../components/controls/ModelControl.tsx';
import { useCapabilities } from '../components/controls/useCapabilities.ts';
import { startDrag, useReorderTarget } from '../components/sidebarDrag.ts';
import { PageHeader, PageHeaderTab } from './PageHeader.tsx';
import { JobTryButton, useJobTrial } from './JobTrial.tsx';
import { JobRecentRuns } from './JobRecentRuns.tsx';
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
  const { def, on } = fields;
  const preset = presets.find(item => item.id === def.preset);
  const controls = { ...DEFAULT_CONTROLS, agent: def.agent ?? 'codex', model: def.model ?? '' };
  const model = preset ? applyPreset(controls, preset) : controls;
  const caps = useCapabilities(model.agent);
  const edit = (next: Partial<JobFields>) => setFields({ ...fields, ...next });
  const define = (next: Partial<JobFields['def']>) => edit({ def: { ...def, ...next } });
  const draft = { ...fields, def: { ...def, needs: required.split(/[\s,]+/).filter(Boolean) } };
  const changed = added === null && JSON.stringify(draft) !== JSON.stringify(initial);
  const problem = changed ? jobProblem(draft) : null;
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
  const choices = [...on, ...computers.map(computer => computer.id).filter(id => !on.includes(id))];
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
        {tab === 'Definition' && <>
          <label>Name<input className="form-control" value={def.name} onChange={e => define({ name: e.target.value })} /></label>
          <label>Project<select className="form-control" aria-label="Project" value={def.project} onChange={e => define({ project: e.target.value })}>
            <option value="">Choose a project</option>
            {def.project && !selectedProject && <option value={def.project}>{job?.projectName ?? def.project}</option>}
            {projects?.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select></label>
          <label>Prompt<textarea className="form-control" rows={6} value={def.prompt} onChange={e => define({ prompt: e.target.value })} /></label>
          <div className="ctl-set">
            <ProviderControl value={model.agent} fixed={false} autoFallback={false} onChange={agent => define({ preset: undefined, agent, model: '' })} />
            <span className="ctl-right">
              <PresetControl value={model} running={false} presetId={def.preset ?? null}
                onChange={(_next, id) => define({ preset: id, agent: undefined, model: undefined })} />
              <ModelControl models={caps.models} value={model} running={false} modelOnly
                onChange={next => define({ preset: undefined, agent: model.agent, model: next.model })} />
              <small>{jobModeWords(def)}</small>
            </span>
          </div>
        </>}
        {tab === 'Schedule' && <JobScheduleFields modeKey={`${tabKey}.schedule-mode`} value={fields.schedule} change={schedule => edit({ schedule })} />}
        {tab === 'Execution' && <>
          <h2>Eligible computers</h2>
          <p className="settings-help">Kestrel Connect offers the run in this order. Only one computer can hold it.</p>
          {choices.length ? <ul className="dir-list">{choices.map((id, index) =>
            <JobComputerRow key={id} id={id} name={name(id)} index={index} eligible={on.length}
              toggle={checked => edit({ on: checked ? [...on, id] : on.filter(other => other !== id) })}
              move={(moving, after) => {
                if (!on.includes(moving) || moving === id) return;
                const order = on.filter(other => other !== moving);
                order.splice(order.indexOf(id) + Number(after), 0, moving);
                edit({ on: order });
              }}
              moveBy={step => {
                const target = on[index + step];
                if (!target) return;
                const order = [...on];
                order[index] = target;
                order[index + step] = id;
                edit({ on: order });
              }} />)}</ul> : <div className="empty job-empty">No computers in this account.</div>}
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
      {job && <JobRecentRuns zone={job.zone} runs={trial.rows(job.runRows)} name={name} />}
      <SaveBar sticky />
  </>;
}

const COMPUTER_ORDER = 'application/x-kestrel-job-computer';

function JobComputerRow({ id, name, index, eligible, toggle, move, moveBy }: {
  id: string; name: string; index: number; eligible: number;
  toggle: (checked: boolean) => void;
  move: (moving: string, after: boolean) => void;
  moveBy: (step: number) => void;
}) {
  const included = index < eligible;
  const reorder = useReorderTarget(COMPUTER_ORDER, (moving, after) => included && move(moving, after));
  return <li className={`dir-row${included && reorder.edge ? ` drop-${reorder.edge}` : ''}`} {...(included ? reorder.props : {})}>
    <div className="dir-line job-computer" draggable={included && eligible > 1} onDragStart={startDrag(COMPUTER_ORDER, id)} title={included && eligible > 1 ? 'Drag to reorder' : undefined}>
      <input aria-label={`Allow ${name}`} type="checkbox" checked={included} onChange={e => toggle(e.target.checked)} />
      <Monitor aria-hidden />
      <span className="dir-text"><b>{name}</b>{/macbook|laptop/i.test(name) && <small>Runs only while this computer is awake.</small>}</span>
      <small>{index === 0 && included ? 'First choice' : included ? 'Fallback' : 'Excluded'}</small>
      {included && eligible > 1 && <button type="button" className="quiet-button"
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
