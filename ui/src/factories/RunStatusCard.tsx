// The card at the top of a run's page (design/run-cards, design/stage-split): how the run stands and at which stage, the
// stage's agent and its one line, one action that opens that stage in the split below the flow (View stage, View gate at a
// waiting gate, View request when the stage's session asks), then the original request folded. A gate's answers are in
// its split. Every control is a shipped one: secondary-button, a disclosure.
import type { ReactNode } from 'react';
import { Bot, ChevronDown, FileText } from 'lucide-react';
import type { Run } from '@kestrel/agent-contract/workflows';
import { endedFailed, stageKind } from '@kestrel/agent-contract/workflows';
import { asGatePayload, gatePayloadOf } from '@kestrel/factories';
import { failedAtStage, failedOnTheWay, needsYou, runStage, runStatus } from './floorModel.ts';
import { RunMark } from './RunMarks.tsx';
import { endedInFailure, type TraceEvent } from './runTrace.ts';
import { runResult } from './runReview.tsx';
import { useRemembered } from './remembered.ts';
import { STAGE_SPLIT_ID } from './stageSplitModel.ts';
import { StageKindIcon } from './FlowAtoms.tsx';
import { kindOf, kindWords, type StageSelection } from './StageFlow.tsx';
import { useStageAgent } from './stageAgent.ts';

/** "Failed", "Running", "Needs you", "Paused": the card's first words. */
export function standingWords(run: Run): string {
  const status = runStatus(run);
  if (run.state === 'ended' || run.state === 'stopped') return runResult(run).words;
  return needsYou(status) ? 'Needs you' : status;
}

/**
 * A plain gate: one with only its ways to choose (no form, no card, no options), waiting. Its split answers it with its
 * own buttons; any other gate keeps its own card (WorkflowAskCard) there.
 */
export function simpleGateOf(run: Run) {
  const at = run.at && run.def.stages[run.at];
  if (!at || stageKind(at.does) !== 'gate' || at.card?.from || run.state !== 'waiting' || run.ask || run.wait || run.startWait) return null;
  const gate = asGatePayload(gatePayloadOf(run, run.at!));
  return gate && !gate.form?.length && !gate.options ? gate : null;
}

/** The visit the card is about: the last one of the stage the run failed at (`runStage` names the same), else its last. */
export function standingVisit(run: Run, events: readonly TraceEvent[]): TraceEvent | undefined {
  const failed = failedAtStage(run);
  return (failed ? events.findLast((e) => e.stage === failed) : undefined) ?? events.at(-1);
}

/** The run's one line: why a run stopped when no stage said so, else what the visit it stands at reported. */
function lineOf(run: Run, last: TraceEvent | undefined): string {
  // An explicit failure keeps its reason, which names the way that ended it; one read from the history has none.
  if (last && !endedFailed(run) && last.stage === failedAtStage(run)) return last.headline;
  const over = run.state === 'ended' || run.state === 'stopped';
  if (over && run.reason?.trim() && !endedInFailure(run)) return run.reason.trim().split('\n')[0]!;
  return last?.headline ?? '';
}

function RequestRow({ run }: { run: Run }) {
  const [open, setOpen] = useRemembered(`run-request.${run.id}`, '');
  const text = run.input.text.trim();
  if (!text) return null;
  return <details className="run-status-row run-status-request" open={!!open} onToggle={(e) => setOpen(e.currentTarget.open ? '1' : '')}>
    <summary><FileText size={15} aria-hidden /><span>Original request</span><ChevronDown className="run-status-chevron" size={15} aria-hidden /></summary>
    <div className="run-status-request-text">{text}</div>
  </details>;
}

/** The status card's one action: what the stage the run stands at waits on, else its details. */
export function statusAction(run: Run, gate: boolean): string {
  const waiting = run.state === 'waiting' || (run.state === 'paused' && run.paused?.from === 'waiting');
  if (waiting && gate) return 'View gate';
  if (waiting && run.ask?.kind === 'question') return 'View request';
  return 'View stage';
}

export function RunStatusCard({ run, last, selection, children }: {
  run: Run; last: TraceEvent | undefined; selection: StageSelection; children?: ReactNode;
}) {
  const status = runStatus(run);
  const stage = last?.stage ?? run.at ?? run.history.at(-1)?.stage ?? null;
  const agent = useStageAgent(run, stage);
  const icon = stage ? kindOf(run, stage) : null;
  const line = lineOf(run, last);
  const warned = failedOnTheWay(run);
  const action = statusAction(run, icon === 'gate');
  return <section className="run-status" aria-label="Run status">
    <div className="run-status-row run-status-head">
      <RunMark status={status} failed={endedInFailure(run)} warned={warned} />
      <div className="run-status-what">
        <strong role="status">{standingWords(run)} · {warned ?? runStage(run)}</strong>
        <div className="run-status-meta">
          {agent ? <span><Bot size={14} aria-hidden /><span className="muted">Stage agent</span> <b>{agent}</b></span>
            : icon && <span><StageKindIcon icon={icon} size={14} /><span className="muted">{icon === 'gate' ? 'Approval gate' : kindWords(icon)}</span></span>}
          {line && <span className="run-status-line" title={line}>{line}</span>}
        </div>
      </div>
      {last && <button type="button" className="secondary-button small" aria-expanded={selection.open === last.key}
        aria-controls={selection.open === last.key ? STAGE_SPLIT_ID : undefined} onClick={() => selection.show(last.key)}>{action}</button>}
    </div>
    {children}
    <RequestRow run={run} />
  </section>;
}
