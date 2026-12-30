import { WorkflowScripts } from './RunArtifacts.tsx';
import { Fragment, memo, useCallback, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, CornerUpLeft, Pencil, Plus } from 'lucide-react';
import type { WorkflowSummary } from '@kestrel/factories';
import type { Run } from '@kestrel/agent-contract/workflows';
import { scheduleWords } from '@kestrel/agent-contract/workflows';
import { END, fieldScopeOf, STAGE_KINDS, WORKFLOW_ACTIONS, type StageKind, type Workflow, type WorkflowStage } from '@kestrel/agent-contract/workflows';
import { Fields, Pick, type Choice } from './WorkflowFields.tsx';
import { FailedRunKeep } from './FailedRunKeep.tsx';
import { WorkflowStageEditor } from './WorkflowStageEditor.tsx';
import { useRemembered } from './remembered.ts';
import { doesLabel, stageIcon, useFactoryWork } from './workflowPageData.ts';
import { StageKindIcon } from './FlowAtoms.tsx';
import { useRoles, useAgents } from './agentsData.ts';
import { useInputSwitches } from './inputsData.ts';
import { useFactories } from './factoryData.ts';
import { computerWords, type AccountComputers } from '@kestrel/agent-contract/computers';
import { useAccountComputers, useWorkflows } from './workflowsData.ts';
import { useRunTitle } from './runTitles.ts';
import { flowStatus, openRunsLabel, stageFacts, type StageFacts } from '@kestrel/factories';
import { To } from './Floor.tsx';
import { StageSteps } from './StageSteps.tsx';
import { insertStage, removeStage } from './workflowEdits.ts';
import { refusedStep } from './AfterEditor.tsx';
import { isSecretsPath, SECRETS_CHECK, secretRowsOf } from './stageSecrets.ts';

export const runsOn = (on: readonly string[], account: AccountComputers): string => on.length ? computerWords(on, account) : 'Any computer';
const routeLabel = (way: WorkflowStage['to'][number]) =>
  way.when || (way.on === 'fail' ? 'On failure' : way.on === 'pass' ? 'On success' : '');
const NONE: readonly Run[] = [];
const KIND_LABEL: Record<StageKind, string> = {
  role: 'Session', agent: 'Named agent', command: 'Shell command', gate: 'Gate',
  action: 'Built-in action', workflow: 'Start a workflow', request: 'Request a factory',
};

export const jumpToStage = (id: string) => document.getElementById(`workflow-stage-${id}`)?.scrollIntoView({ block: 'start' });

/** Open a stage's row, bring it into view and put the focus on it (a destination followed, Jump to stage). */
export const revealStage = (id: string) => requestAnimationFrame(() => {
  const row = document.getElementById(`workflow-stage-${id}`);
  row?.scrollIntoView({ block: 'nearest' });
  row?.querySelector<HTMLButtonElement>('.wf-row-toggle')?.focus({ preventScroll: true });
});

/**
 * One stage as a row of the Stage flow (design/run-trace, "Stage flow"): its number, name, task and destinations,
 * folded; opened, what it does, each way's condition and destination in two columns (a destination opens and focuses
 * its stage), the runs at it, and on an editable workflow its editor.
 */
const StageCard = memo(function StageCard({ id, stage, index, mark, start, expanded, open, locked, name, routes, facts: factsText, target, problem, here, workflow, expand, follow, toggle, children }: {
  id: string; stage: WorkflowStage; index: number; mark: string; start: boolean; expanded: boolean; open: boolean; locked: boolean;
  name: string; routes: string; facts: string; target?: string; problem?: string; here: readonly Run[]; workflow: string;
  expand: (id: string) => void; follow: (id: string) => void; toggle: (id: string) => void; children?: React.ReactNode;
}) {
  const roles = useRoles();
  const runTitle = useRunTitle();
  const view = target && ('workflow' in stage.does ? { kind: 'factories' as const, workflow: target }
    : { kind: 'factories' as const, factory: target });
  const ways = JSON.parse(routes) as [string, number][];
  const facts = JSON.parse(factsText) as StageFacts;
  const next = ways.map(([target], i) => {
    const when = routeLabel(stage.to[i]!);
    return when ? `${when} → ${target}` : `→ ${target}`;
  }).join(' · ');
  const shown = expanded || open;
  return <article className={`wf-stage wf-row${shown ? ' expanded' : ''}`} id={`workflow-stage-${id}`}>
    <button type="button" className="wf-row-toggle" aria-expanded={shown} onClick={() => expand(id)}>
      <span className="wf-num">{index + 1}</span>
      <span><b>{stage.name}</b>{!shown && <span className="wf-next">{name}{next && ` · ${next}`}</span>}{!shown && <StageSteps label="After" steps={facts.after} />}</span>
      <span className="wf-row-meta">{start && 'First'}{mark && <span className="wf-mark">{mark}</span>}</span>
      <ChevronRight className="wf-chevron" size={14} aria-hidden />
    </button>
    {shown && <div className="wf-row-body">
      <div className="wf-section">
        <small className="wf-kind"><StageKindIcon icon={stageIcon(stage, roles)} size={14} />{view ? <To view={view}>{name}</To> : name}</small>
        {!locked && <button type="button" className="secondary-button small" aria-label={open ? undefined : `Edit ${stage.name}`} onClick={() => toggle(id)}>{open ? 'Close editor' : <><Pencil aria-hidden />Edit</>}</button>}
      </div>
      {open ? children : <>
        {(stage.prompt || 'command' in stage.does) && <p className="wf-summary">{'command' in stage.does ? <code>{stage.does.command}</code> : stage.prompt}</p>}
        {(ways.length > 0 || !!stage.endSuccessfullyOn?.length) && <div className="wf-routes"><strong>Routing</strong>{ways.map(([target, number], i) => {
          const way = stage.to[i]!;
          const Arrow = number && number <= index + 1 ? CornerUpLeft : ArrowRight;
          return <div className="wf-route" key={i}>
            <span>{routeLabel(way) || 'Continue'}{facts.ways[i] && <small> {facts.ways[i]}</small>}</span>
            <Arrow size={14} aria-hidden />
            {way.stage === END ? <span>Finish</span> : number
              ? <a href={`#workflow-stage-${way.stage}`} onClick={event => { event.preventDefault(); follow(way.stage); }}>{number}. {target}</a>
              : <span>{target}</span>}
          </div>;
        })}
          {'command' in stage.does && !!stage.endSuccessfullyOn?.length && <div className="wf-route">
            <span>Exit {stage.endSuccessfullyOn.join(', ')}</span>
            <ArrowRight size={14} aria-hidden />
            <span>Finish</span>
          </div>}
        </div>}
        {facts.outputs.length > 0 && <div className="wf-routes"><strong>Hands over</strong>
          {facts.outputs.map((output) => <div className="wf-route" key={output.ref}><code>{output.ref}</code><span>{output.takes}</span></div>)}</div>}
        {facts.env.length > 0 && <div className="wf-routes"><strong>Environment</strong>
          {facts.env.map((entry) => <div className="wf-route" key={entry.name}><code>{entry.name}</code><span>{entry.text}</span></div>)}</div>}
        {facts.after.length > 0 && <div className="wf-routes"><strong>After</strong><StageSteps steps={facts.after} says /></div>}
        {'command' in stage.does && secretRowsOf(stage).length > 0 && <div className="wf-routes"><strong>Vault secrets</strong>
          {secretRowsOf(stage).map(([env, key], i) => <div className="wf-route" key={i}><code>{env}</code><span>from {key || 'no key chosen'}</span></div>)}</div>}
        {'command' in stage.does && (stage.artifacts?.length ?? 0) > 0 && <div className="wf-routes"><strong>Artifacts</strong>
          {stage.artifacts!.map((name) => <div className="wf-route" key={name}><code>{name}</code><span>in $KESTREL_ARTIFACTS_DIR</span></div>)}</div>}
      </>}
      {here.length > 0 && <div className="wf-tools">
        {here.map(run => <To key={run.id} className={`wf-run ${flowStatus(run)}`} view={{ kind: 'factories', workflow, run: run.id }}>{runTitle(run)} · v{run.workflow.version}</To>)}
      </div>}
    </div>}
    {problem && <p className="wf-error" role="alert" tabIndex={-1}>{problem}</p>}
  </article>;
});

export function FlowTab({ workflow, def, set, problem, field, opened, toggle, locked }: {
  workflow: WorkflowSummary; def: Workflow; set: (def: Workflow) => void;
  problem?: string; field?: string; opened: string; toggle: (id: string) => void;
  locked: boolean;
}) {
  const roles = useRoles();
  const agents = useAgents();
  const factories = useFactories();
  const workflows = useWorkflows();
  const computers = useAccountComputers();
  const work = useFactoryWork(workflow.id);
  const runTitle = useRunTitle();
  const [setup, setSetup] = useRemembered(`workflow.${workflow.id}.setup`, '');
  const [gap, setGap] = useRemembered(`workflow.${workflow.id}.gap`, '');
  const switches = useInputSwitches();
  const inputs = factories.find(f => f.id === workflow.factory)?.inputs.filter(i => i.on && i.pin?.workflow === workflow.id) ?? [];
  const [edge, setEdge] = useState(0);
  const [showRuns, setShowRuns] = useRemembered(`workflow.${workflow.id}.runs`, '');
  const [expandedRaw, setExpanded] = useRemembered(`workflow.${workflow.id}.expanded`, '[]');
  const expanded = useMemo(() => { try { return new Set(JSON.parse(expandedRaw) as string[]); } catch { return new Set<string>(); } }, [expandedRaw]);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const setOne = useCallback((id: string, on: boolean) => {
    const next = new Set(expandedRef.current);
    if (on) next.add(id); else next.delete(id);
    setExpanded(JSON.stringify([...next]));
  }, [setExpanded]);
  const expand = useCallback((id: string) => setOne(id, !expandedRef.current.has(id)), [setOne]);
  const follow = useCallback((id: string) => { setOne(id, true); revealStage(id); }, [setOne]);
  const entries = Object.entries(def.stages);
  const scope = useMemo(() => fieldScopeOf(def), [def]);
  const ids = entries.map(([id]) => id);
  const choices: Choice[] = entries.map(([id, stage]) => [id, stage.name]);
  const removed = Object.entries(workflow.def.stages).filter(([id]) => !Object.hasOwn(def.stages, id));
  const name = (id: string) => id === END ? 'Finish' : def.stages[id]?.name ?? `Missing stage (${id})`;
  const targetOf = (stage: WorkflowStage) => {
    const does = stage.does;
    if ('workflow' in does) return workflows.find(target => target.id === does.workflow)?.id;
    if ('factory' in does) return factories.find(target => target.id === does.factory)?.id;
  };
  const stageProblem = field?.match(/^stages\.([\w-]+)/)?.[1];
  // The path from the stage (`secrets.PATH`): the stage editor shows a refusal about its Vault secrets beside the field.
  const stageField = field?.match(/^stages\.[\w-]+\.(.*)$/)?.[1];
  const secretsProblem = isSecretsPath(stageField);
  // One about a step after the stage is said in that step, where it is opened.
  const inStep = !!opened && refusedStep(stageField) !== undefined;
  const display = useMemo(() => new Map(Object.entries(workflow.def.stages).map(([id, stage]) => [id, JSON.stringify(stage)])), [workflow.def.stages]);
  const add = (after: string, kind: StageKind) => {
    const id = `stage-${crypto.randomUUID().slice(0, 8)}`;
    const role = roles[0]?.id ?? '';
    const stage: WorkflowStage = {
      name: `New ${KIND_LABEL[kind].toLowerCase()}`, same: null, retries: 0, timeoutMinutes: 10, prompt: '',
      to: [],
      does: {
        role: { role }, agent: { agent: agents.find(agent => agent.def.factory === workflow.factory)?.id ?? '' },
        command: { command: '' }, gate: { gate: true }, action: { action: WORKFLOW_ACTIONS[0] },
        workflow: { workflow: '', waits: true }, request: { factory: '', waits: true },
      }[kind] as WorkflowStage['does'],
    };
    set(insertStage(def, after, edge, id, stage));
    setGap('');
    toggle(id);
    follow(id);
  };
  const addButton = useRef<HTMLButtonElement>(null);
  const insertPanel = useRef<HTMLDivElement>(null);
  const picking = gap === ':position' && entries.length > 0;
  const choosePosition = (id: string) => {
    setGap(id);
    setEdge(0);
    if (id) requestAnimationFrame(() => {
      const panel = insertPanel.current;
      panel?.scrollIntoView({ block: 'nearest' });
      panel?.querySelector<HTMLElement>('select, button')?.focus({ preventScroll: true });
    });
    else addButton.current?.focus();
  };
  const chooser = (id: string, stage?: WorkflowStage) => gap === id && (
    <div className="wf-setup" ref={insertPanel}>
      <div className="wf-section">
        <strong>{stage ? `Add a stage after ${stage.name}` : 'Add a stage'}</strong>
        <button type="button" className="secondary-button small" onClick={() => choosePosition('')}>Cancel</button>
      </div>
      {stage && stage.to.length > 1 && <Pick label="Which path should include the new stage?" value={String(edge)} choices={stage.to.map((way, index) => [String(index), `${routeLabel(way) || 'Continue'} → ${name(way.stage)}`])} set={value => setEdge(Number(value))} />}
      <div className="wf-tools">{STAGE_KINDS.filter(kind => kind !== 'agent').map(kind => <button key={kind} type="button" className="secondary-button small" onClick={() => add(id, kind)}>{KIND_LABEL[kind]}</button>)}</div>
    </div>
  );
  return <>
    <div className="wf-setup">
      <div className="wf-section"><strong>How this workflow starts</strong>
        {!locked && <button type="button" className="secondary-button small" aria-expanded={!!setup}
          onClick={() => setSetup(setup ? '' : 'open')}>{setup ? 'Close editor' : 'Edit first stage & questions'}</button>}
      </div>
      <dl className="wf-start">
        <dt>Started by</dt><dd>{workflow.builtIn ? 'A session' : 'You or a session'}
          {inputs.map(input => <div key={input.id}>{input.spec?.kind === 'schedule'
            ? `${scheduleWords(input.spec.schedule)} · ${input.spec.schedule.zone}` : input.name}{!switches[input.kind] && ' · off in Settings'}</div>)}</dd>
        <dt>Runs on</dt><dd>{runsOn(def.on, computers)}</dd>
        {(!setup || locked) && <>
          <dt>First stage</dt><dd>{name(def.start)}</dd>
          <dt>Questions</dt><dd>{def.options?.length ? def.options.map(field => <div key={field.id}>{field.label}</div>) : 'None before the first stage'}</dd>
        </>}
      </dl>
      {!locked && setup && <div className="wf-form">
        <Pick label="First stage" value={def.start} choices={choices} set={start => set({ ...def, start })} />
        <strong>Questions before the first stage</strong>
        <small>Ask for details the workflow needs, like which version to check. A run waits for any required answers.</small>
        <Fields fields={def.options ?? []} set={options => set({ ...def, options: options.length ? options : undefined })} />
      </div>}
    </div>
    {!workflow.builtIn && <FailedRunKeep def={def} set={set} locked={locked} />}
    <WorkflowScripts workflowId={workflow.id} stagesWithArtifacts={Object.values(workflow.def.stages).some((s) => (s.artifacts?.length ?? 0) > 0)} />
    <div className="wf-section"><h2>Stages <em>{entries.length}</em></h2><div className="wf-tools">
      {work.open.length > 0 && <button type="button" className="secondary-button small" aria-expanded={!!showRuns} onClick={() => setShowRuns(showRuns ? '' : 'open')}>{openRunsLabel(work.counts)}</button>}
      <select aria-label="Jump to stage" value="" onChange={e => follow(e.target.value)}><option value="">Jump to stage…</option>{choices.map(([id, label], i) => <option key={id} value={id}>{i + 1}. {label}</option>)}</select>
      {!locked && <button ref={addButton} type="button" className="secondary-button small" aria-expanded={picking || (entries.length === 0 && gap === 'new')}
        onClick={() => choosePosition(picking ? '' : entries.length ? ':position' : 'new')}>
        {picking ? 'Cancel' : <><Plus aria-hidden />Add stage</>}
      </button>}
    </div></div>
    {!locked && picking && <div className="wf-setup" ref={insertPanel}>
      <Pick label="Where should the new stage go?" value="" choices={[['', 'Choose a position…'], ...choices.map(([id, label], i): Choice => [id, `After ${i + 1}. ${label}`])]} set={choosePosition} />
    </div>}
    {showRuns && <ul>{work.open.map(run => <li key={run.id}><To view={{ kind: 'factories', workflow: workflow.id, run: run.id }}>{runTitle(run)} · v{run.workflow.version}</To></li>)}</ul>}
    <div className={locked ? 'wf-sequence locked' : 'wf-sequence'}>
      {entries.map(([id, stage], index) => <Fragment key={id}>
        <StageCard id={id} stage={stage} index={index} start={id === def.start} open={!locked && id === opened} expanded={expanded.has(id)} expand={expand} follow={follow} locked={locked}
          mark={!display.has(id) ? 'Added' : display.get(id) !== JSON.stringify(stage) ? 'Modified' : ''}
          name={doesLabel(stage, roles, agents, workflows, factories)} routes={JSON.stringify(stage.to.map(way => [name(way.stage), ids.indexOf(way.stage) + 1]))} facts={JSON.stringify(stageFacts(def, id, scope))}
          target={targetOf(stage)} problem={stageProblem !== id || (inStep && id === opened && !locked) ? undefined : !secretsProblem ? problem : id === opened ? undefined : SECRETS_CHECK} here={work.byStage[id] ?? NONE} workflow={workflow.id} toggle={toggle}>
          {!locked && id === opened && <WorkflowStageEditor workflow={workflow} def={def} id={id}
            update={next => set({ ...def, stages: { ...def.stages, [id]: next } })}
            remove={() => { set(removeStage(def, id)); toggle(id); }}
            problem={stageProblem === id ? problem : undefined} field={stageProblem === id ? stageField : undefined} />}
        </StageCard>
        {!locked && chooser(id, stage)}
      </Fragment>)}
      {!locked && !entries.length && chooser('new')}
      {removed.map(([id, stage]) => <article className="wf-stage" key={id} id={`workflow-stage-${id}`}><strong>{stage.name}</strong> <span className="wf-mark">Removed</span>
        {(work.byStage[id] ?? NONE).map(run => <To key={run.id} className={`wf-run ${flowStatus(run)}`} view={{ kind: 'factories', workflow: workflow.id, run: run.id }}>{runTitle(run)} · v{run.workflow.version}</To>)}</article>)}
    </div>
  </>;
}
