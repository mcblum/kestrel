import { Fragment, memo, useCallback, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, CornerUpLeft, Pencil, Plus } from 'lucide-react';
import type { WorkflowSummary } from '@kestrel/server/workflows';
import type { Run } from '@kestrel/server/workflow-run';
import { END, STAGE_KINDS, WORKFLOW_ACTIONS, type StageKind, type Workflow, type WorkflowStage } from '@kestrel/server/workflow';
import { Fields, Pick, type Choice } from './WorkflowFields.tsx';
import { WorkflowStageEditor } from './WorkflowStageEditor.tsx';
import { useRemembered } from './remembered.ts';
import { doesLabel, stageIcon, useFactoryWork } from './workflowPageData.ts';
import { StageKindIcon } from './FlowAtoms.tsx';
import { useRoles, useAgents } from './agentsData.ts';
import { useFactories } from './factoryData.ts';
import { useWorkflows } from './workflowsData.ts';
import { useRunTitle } from './runTitles.ts';
import { flowStatus } from '@kestrel/server/run-live';
import { To } from './Floor.tsx';
import { insertStage, removeStage } from './workflowEdits.ts';

export const runsOn = (on: readonly string[]): string => on.length ? on.join(', ') : 'Any computer';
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
 * One stage as a row of the Stage flow (design/run-trace, "Stage flow"): its number, name and how many ways lead on,
 * folded; opened, what it does, each way's condition and destination in two columns (a destination opens and focuses
 * its stage), the runs at it, and on an editable workflow its editor.
 */
const StageCard = memo(function StageCard({ id, stage, index, mark, start, expanded, open, locked, name, routes, target, problem, here, workflow, expand, follow, toggle, children }: {
  id: string; stage: WorkflowStage; index: number; mark: string; start: boolean; expanded: boolean; open: boolean; locked: boolean;
  name: string; routes: string; target?: string; problem?: string; here: readonly Run[]; workflow: string;
  expand: (id: string) => void; follow: (id: string) => void; toggle: (id: string) => void; children?: React.ReactNode;
}) {
  const roles = useRoles();
  const runTitle = useRunTitle();
  const view = target && ('workflow' in stage.does ? { kind: 'factories' as const, workflow: target }
    : { kind: 'factories' as const, factory: target });
  const ways = JSON.parse(routes) as [string, number][];
  const shown = expanded || open;
  return <article className={`wf-stage wf-row${shown ? ' expanded' : ''}`} id={`workflow-stage-${id}`}>
    <button type="button" className="wf-row-toggle" aria-expanded={shown} onClick={() => expand(id)}>
      <span className="wf-num">{index + 1}</span>
      <b>{stage.name}</b>
      <span className="wf-row-meta">{start && 'Start · '}{mark && <span className="wf-mark">{mark}</span>}{ways.length} {ways.length === 1 ? 'route' : 'routes'}</span>
      <ChevronRight className="wf-chevron" size={14} aria-hidden />
    </button>
    {shown && <div className="wf-row-body">
      <div className="wf-section">
        <small className="wf-kind"><StageKindIcon icon={stageIcon(stage, roles)} size={14} />{view ? <To view={view}>{name}</To> : name}</small>
        <div className="wf-tools">
          {here.map(run => <To key={run.id} className={`wf-run ${flowStatus(run)}`} view={{ kind: 'factories', workflow, run: run.id }}>{runTitle(run)} · v{run.workflow.version}</To>)}
          {!locked && <button type="button" className="secondary-button small" aria-label={open ? undefined : `Edit ${stage.name}`} onClick={() => toggle(id)}>{open ? 'Close editor' : <><Pencil aria-hidden />Edit</>}</button>}
        </div>
      </div>
      {open ? children : <>
        {(stage.prompt || 'command' in stage.does) && <p className="wf-summary">{'command' in stage.does ? <code>{stage.does.command}</code> : stage.prompt}</p>}
        {ways.length > 0 && <div className="wf-routes">{ways.map(([target, number], i) => {
          const way = stage.to[i]!;
          const Arrow = number && number <= index + 1 ? CornerUpLeft : ArrowRight;
          return <div className="wf-route" key={i}>
            <span>{way.when || way.on || 'Continue'}</span>
            <Arrow size={14} aria-hidden />
            {way.stage === END ? <span>Finish</span> : number
              ? <a href={`#workflow-stage-${way.stage}`} onClick={event => { event.preventDefault(); follow(way.stage); }}>{number}. {target}</a>
              : <span>{target}</span>}
          </div>;
        })}</div>}
      </>}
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
  const work = useFactoryWork(workflow.id);
  const runTitle = useRunTitle();
  const [setup, setSetup] = useRemembered(`workflow.${workflow.id}.setup`, '');
  const [gap, setGap] = useState('');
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
  const chooser = (id: string, stage?: WorkflowStage) => <>
    <div className="wf-gap"><button type="button" className="secondary-button small" aria-label={stage && `Add stage after ${stage.name}`} onClick={() => { setGap(gap === id ? '' : id); setEdge(0); }}><Plus aria-hidden />Add stage</button></div>
    {gap === id && <div className="wf-setup">
      <strong>{stage ? `Add a stage after ${stage.name}` : 'Add a stage'}</strong>
      {stage && stage.to.length > 1 && <Pick label="Insert on this way" value={String(edge)} choices={stage.to.map((way, index) => [String(index), `${way.when} → ${name(way.stage)}`])} set={value => setEdge(Number(value))} />}
      <div className="wf-tools">{STAGE_KINDS.filter(kind => kind !== 'agent').map(kind => <button key={kind} type="button" className="secondary-button small" onClick={() => add(id, kind)}>{KIND_LABEL[kind]}</button>)}</div>
    </div>}
  </>;
  return <>
    {!locked && <div className="wf-setup">
      <div className="wf-section"><div><strong>Run setup</strong><small>Starts at {name(def.start)} · {def.options?.length ?? 0} start options</small></div>
        <button type="button" className="secondary-button small" onClick={() => { setSetup(setup ? '' : 'open'); }}>{setup ? 'Close setup' : 'Edit setup'}</button></div>
      {setup && <div className="wf-form"><Pick label="Start stage" value={def.start} choices={choices} set={start => set({ ...def, start })} />
        <strong>Options asked at start</strong><Fields fields={def.options ?? []} set={options => set({ ...def, options: options.length ? options : undefined })} /></div>}
    </div>}
    <div className="wf-section"><h2>Stages <em>{entries.length}</em></h2><div className="wf-tools">
      {work.open.length > 0 && <button type="button" className="secondary-button small" aria-expanded={!!showRuns} onClick={() => setShowRuns(showRuns ? '' : 'open')}>{work.open.length} active runs</button>}
      <select aria-label="Jump to stage" value="" onChange={e => follow(e.target.value)}><option value="">Jump to stage…</option>{choices.map(([id, label], i) => <option key={id} value={id}>{i + 1}. {label}</option>)}</select>
    </div></div>
    {showRuns && <ul>{work.open.map(run => <li key={run.id}><To view={{ kind: 'factories', workflow: workflow.id, run: run.id }}>{runTitle(run)} · v{run.workflow.version}</To></li>)}</ul>}
    <div className={locked ? 'wf-sequence locked' : 'wf-sequence'}>
      {entries.map(([id, stage], index) => <Fragment key={id}>
        <StageCard id={id} stage={stage} index={index} start={id === def.start} open={!locked && id === opened} expanded={expanded.has(id)} expand={expand} follow={follow} locked={locked}
          mark={!display.has(id) ? 'Added' : display.get(id) !== JSON.stringify(stage) ? 'Modified' : ''}
          name={doesLabel(stage, roles, agents, workflows, factories)} routes={JSON.stringify(stage.to.map(way => [name(way.stage), ids.indexOf(way.stage) + 1]))}
          target={targetOf(stage)} problem={stageProblem === id ? problem : undefined} here={work.byStage[id] ?? NONE} workflow={workflow.id} toggle={toggle}>
          {!locked && id === opened && <WorkflowStageEditor workflow={workflow} def={def} id={id}
            update={next => set({ ...def, stages: { ...def.stages, [id]: next } })}
            remove={() => { set(removeStage(def, id)); toggle(id); }} />}
        </StageCard>
        {!locked && chooser(id, stage)}
      </Fragment>)}
      {!locked && !entries.length && chooser('new')}
      {removed.map(([id, stage]) => <article className="wf-stage" key={id} id={`workflow-stage-${id}`}><strong>{stage.name}</strong> <span className="wf-mark">Removed</span>
        {(work.byStage[id] ?? NONE).map(run => <To key={run.id} className={`wf-run ${flowStatus(run)}`} view={{ kind: 'factories', workflow: workflow.id, run: run.id }}>{runTitle(run)} · v{run.workflow.version}</To>)}</article>)}
    </div>
  </>;
}
