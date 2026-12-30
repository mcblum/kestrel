// One visit of a run, below its Stage flow (design/stage-split): the page's lower pane, sized by the shared DragDivider
// (dragged, or the arrow keys on it, its height remembered, a double-click puts it back), with the visit's place and
// title, Previous and Next stage and Close; then its full report (or its command's report beside its output, each
// scrolling in its own box) on the left and its facts, its session and what it offers on the right: Retry and Skip on the visit the run is at now, a
// waiting gate's answers and Skip, the stage's own request with its card's choices. In a narrow column the facts sit,
// compact, above the report. A run held on another computer is controlled here alike: each control is carried to it.
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { retryClosed, type Run } from '@kestrel/agent-contract/workflows';
import { isBuiltInWorkflow } from '@kestrel/agent-contract/reviews';
import { DragDivider } from '../components/DragDivider.tsx';
import { SessionAccess, useSessionReach } from '../components/RunReport.tsx';
import { openView } from '../route.ts';
import { ToneMark } from './RunMarks.tsx';
import type { TraceEvent } from './runTrace.ts';
import { clockOf } from './runWords.ts';
import { useFailedRunDays } from './FailedRunKeep.tsx';
import { useRemembered } from './remembered.ts';
import { controlRun, useMachineName } from './workflowPageData.ts';
import { badgeOf, flowEvents, kindOf, kindWords, type StageSelection } from './StageFlow.tsx';
import { useStageAgent } from './stageAgent.ts';
import { AGENT_LABEL } from '@kestrel/agent-contract/core';
import { modelLabel } from '@kestrel/agent-contract';
import { modelWords, spendWords, type StageRan, type StageSpend } from '@kestrel/agent-contract/workflows';
import { useModelsOf } from '../components/controls/useModelChoice.ts';
import { useOtherComputers } from '../startComputers.ts';
import { AskHere, GateAnswers, StageRequest } from './RunAsk.tsx';
import { RunSteps } from './RunSteps.tsx';
import { simpleGateOf } from './RunStatusCard.tsx';
import { atGate, durationWords, factsWidth, FACTS_MAX, FACTS_MIN, isCurrentVisit, isFailedEndVisit, SPLIT_STEP, splitHeight, splitMax, SPLIT_MIN, REPORT_MIN, STAGE_SPLIT_ID, visitActions, visitDuration } from './stageSplitModel.ts';
import '../styles/inbox-list.css';
import './stage-split.css';

/** The split's height, remembered for every run page of this account's Factories. */
const HEIGHT_KEY = 'run-stage-split.height';
const FACTS_KEY = 'run-stage-split.facts-width';

/** A command's output: its first lines, and all of it on Show all (remembered per visit), in a box that scrolls itself. */
export function CommandOutput({ output, storage }: { output: string; storage: string }) {
  const [expanded, show] = useRemembered(storage, '');
  const preview = output.split('\n', 6).join('\n').slice(0, 480);
  const long = preview.length < output.length;
  if (!output) return <p>No command output was recorded.</p>;
  return <>
    <pre className="trace-detail" tabIndex={0}>{long && !expanded ? preview + '…' : output}</pre>
    {long && <div><button type="button" className="secondary-button small" aria-expanded={!!expanded}
      onClick={() => show(expanded ? '' : 'all')}>{expanded ? 'Show less' : 'Show all output'}</button></div>}
  </>;
}

/** Follows the height of the element the split sits in (the page's main area). */
function useParentHeight(): [React.RefObject<HTMLDivElement | null>, number] {
  const marker = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = marker.current?.parentElement;
    if (!el) return;
    const read = () => setHeight(el.getBoundingClientRect().height);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [marker, height];
}

interface Place { run: Run; events: readonly TraceEvent[]; at: number; machine: string }

function Report({ run, events, at, machine }: Place) {
  const e = events[at]!;
  const current = isCurrentVisit(run, events, at);
  const onCard = isBuiltInWorkflow(run.workflow.id);
  if (current && !onCard && atGate(run)) {
    return simpleGateOf(run) ? <GateAnswers run={run} />
      : <AskHere run={run} />;
  }
  if (current && !onCard && run.state === 'waiting' && run.ask?.kind === 'question' && run.ask.session) return <StageRequest run={run} session={run.ask.session} />;
  if (e.live) return <p className="stage-split-text">{e.headline || `This stage is under way on ${machine}. Its report will appear here when it finishes.`}</p>;
  if (e.command) {
    const output = <CommandOutput output={e.command.output} storage={`output.${run.id}.${e.key}`} />;
    if (!e.report) return output;
    // The command's own report and its output are two records: side by side, each scrolling on its own, so a long
    // report never pushes the output out of the pane.
    return <div className="stage-split-command">
      <div className="stage-split-words" tabIndex={0} aria-label="Report"><p className="stage-split-text">{e.report}</p></div>
      <div className="stage-split-output" aria-label="Command output">{output}</div>
    </div>;
  }
  return <p className="stage-split-text">{e.report || 'No report was recorded for this visit.'}</p>;
}

function Fact({ label, children, compact = false }: { label: string; children: ReactNode; compact?: boolean }) {
  return <div className={compact ? 'stage-split-fact labelled' : 'stage-split-fact'}><dt>{label}</dt><dd>{children}</dd></div>;
}

/**
 * What a visit's session ran on and spent, as the run recorded it: Coding agent, Model (with its effort) and Usage. None
 * for a gate, a command, an action or a run from before this was recorded; Usage only where the agent reported it.
 */
function RanFacts({ ran, usage, on }: { ran: StageRan; usage: StageSpend | null; /** The other computer it ran on. */ on: string | undefined }) {
  const { models, fromSdk } = useModelsOf(ran.agent, on);
  return <>
    <Fact label="Coding agent" compact>{AGENT_LABEL[ran.agent]}</Fact>
    <Fact label="Model">{modelWords(ran, ran.model ? modelLabel(models, ran.model, fromSdk) : 'Default')}</Fact>
    {usage && <Fact label="Usage">{spendWords(usage)}</Fact>}
  </>;
}

function Facts({ run, events, at, machine }: Place) {
  const e = events[at]!;
  const agent = useStageAgent(run, e.stage);
  const badge = badgeOf(run, e);
  const others = useOtherComputers();
  const on = others?.some((m) => m.id === run.machine) ? run.machine : undefined;
  const reach = useSessionReach(e.session, { name: machine, here: true }, 'This stage had no session.');
  const current = isCurrentVisit(run, events, at);
  const closed = retryClosed(run, Date.now(), useFailedRunDays());
  const actions = visitActions(run, current || isFailedEndVisit(run, events, at), !isBuiltInWorkflow(run.workflow.id));
  const took = visitDuration(run, events, at, Date.now());
  const when = `${new Date(e.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · ${clockOf(e.at)}`;
  return <div className="stage-split-facts">
    <dl>
      <Fact label="Outcome"><ToneMark tone={e.tone} label={badge} size={14} />{badge}</Fact>
      <Fact label={agent ? 'Stage agent' : 'Stage'} compact>{agent ?? kindWords(kindOf(run, e.stage))}</Fact>
      {e.ran && <RanFacts ran={e.ran} usage={e.usage} on={on} />}
      <Fact label="Computer" compact>{machine}</Fact>
      <Fact label={e.live ? 'Updated' : 'Finished'}>{when}</Fact>
      {took !== null && <Fact label={e.live ? 'Elapsed' : 'Duration'}>{durationWords(took)}</Fact>}
      <Fact label="Attempt" compact>{e.attempt}</Fact>
      {e.next && <Fact label="Next" compact>{e.next}</Fact>}
    </dl>
    {e.session && <p className="stage-split-where"><SessionAccess reach={reach}
          readChat={(newTab) => openView({ kind: 'factories', workflow: run.workflow.id, run: run.id, chat: true }, newTab)} /></p>}
    {actions.retry && closed && <p className="note">This run’s worktree was not kept, so the stage cannot be retried. Start the run again.</p>}
    {((actions.retry && !closed) || actions.skip) && <div className="stage-split-actions">
      {actions.retry && !closed && <button type="button" className={actions.primaryRetry ? 'primary-button small' : 'secondary-button small'} onClick={() => void controlRun(run.id, 'retry')}>Retry stage</button>}
      {actions.skip && <button type="button" className="secondary-button small" onClick={() => void controlRun(run.id, 'skip')}>Skip stage</button>}
    </div>}
  </div>;
}

function Heading({ events, at, selection }: { events: readonly TraceEvent[]; at: number; selection: StageSelection }) {
  const e = events[at]!;
  return <header className="stage-split-heading">
    <h2><span className="muted">Stage {at + 1} of {events.length}</span><strong>{e.title}</strong></h2>
    <nav aria-label="Stage navigation">
      {/* Previous and Next read as one control; Close stands apart from them. */}
      <div className="stage-split-steps" role="group" aria-label="Move between stages">
        <button type="button" className="secondary-button small" aria-label="Previous stage" title="Previous stage" disabled={at === 0} onClick={() => selection.show(events[at - 1]!.key)}>
          <ChevronLeft aria-hidden /><span>Previous</span></button>
        <button type="button" className="secondary-button small" aria-label="Next stage" title="Next stage" disabled={at === events.length - 1} onClick={() => selection.show(events[at + 1]!.key)}>
          <span>Next</span><ChevronRight aria-hidden /></button>
      </div>
      <button type="button" className="secondary-button small" title="Close stage details (Esc)" onClick={selection.close}>Close</button>
    </nav>
  </header>;
}

export function StageSplit({ run, selection }: { run: Run; selection: StageSelection }) {
  const events = flowEvents(run);
  const at = events.findIndex((e) => e.key === selection.open);
  const machine = useMachineName(run.machine);
  const [stored, store] = useRemembered(HEIGHT_KEY, '');
  const [storedFacts, storeFacts] = useRemembered(FACTS_KEY, '');
  const facts = factsWidth(storedFacts);
  const setFacts = (px: number) => storeFacts(String(factsWidth(String(px))));
  const [marker, page] = useParentHeight();
  const height = splitHeight(stored, page);
  const set = (px: number) => store(String(splitHeight(String(px), page)));
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    selection.close();
  };
  if (at < 0) return <div ref={marker} hidden />;
  const e = events[at]!;
  const place = { run, events, at, machine };
  return <>
    <DragDivider ref={marker} orientation="horizontal" label="Resize stage details" value={height} min={SPLIT_MIN} max={splitMax(page)} nudge={SPLIT_STEP}
      onDragStart={() => { const start = height; return (moved) => set(start - moved); }} onNudge={(by) => set(height - by)} onReset={() => store('')} />
    <section id={STAGE_SPLIT_ID} className="stage-split" aria-label="Stage details" style={{ height }} onKeyDown={onKeyDown}>
      <div className="stage-split-frame column">
        <Heading events={events} at={at} selection={selection} />
        <div className={`stage-split-body${e.command && !e.live ? ' output' : ''}${e.steps.length ? ' stepped' : ''}`} key={e.key} style={{ '--facts-width': `${facts}px`, '--report-min': `${REPORT_MIN}px` } as CSSProperties}>
          <div className="stage-split-report" tabIndex={0}><Report {...place} />{e.steps.length > 0 && <section className="stage-split-after"><h3>After</h3><RunSteps steps={e.steps} /></section>}</div>
          {/* The line between the report and the facts: dragged left, the facts widen. */}
          <DragDivider orientation="vertical" label="Resize stage facts" value={facts} min={FACTS_MIN} max={FACTS_MAX} nudge={SPLIT_STEP}
            onDragStart={() => { const start = facts; return (moved) => setFacts(start - moved); }} onNudge={(by) => setFacts(facts - by)} onReset={() => storeFacts('')} />
          <Facts {...place} />
        </div>
      </div>
    </section>
  </>;
}
