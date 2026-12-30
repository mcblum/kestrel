// A run's Stage flow as Design drew it (design/run-cards): one card per visit in reading order, in wrapping rows of one
// to four, an arrow between cards, an elbow from the end of a row to the start of the next and a dashed arrow where a
// stage came round again. The cards are the Overview canvas's (pages/session-canvas.css: canvas-card and its parts, the
// shared working-trace on the card the run is on now). A card opens its visit in the split below the flow (StageSplit,
// design/stage-split); which one is open is remembered per run, and closing puts the focus back on its card.
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { STAGE_SPLIT_ID } from './stageSplitModel.ts';
import { ChevronDown, ChevronRight, ChevronUp, CircleX } from 'lucide-react';
import type { Run } from '@kestrel/agent-contract/workflows';
import { stageKind } from '@kestrel/agent-contract/workflows';
import { PageSection } from '../components/PageSection.tsx';
import { receiptOf } from '../components/WorkflowAskCard.tsx';
import { StageKindIcon } from './FlowAtoms.tsx';
import { ToneMark } from './RunMarks.tsx';
import { traceOf, type TraceEvent } from './runTrace.ts';
import { clockOf, dayOf, sameDay } from './runWords.ts';
import { needsYou, runStatus } from './floorModel.ts';
import { useRemembered } from './remembered.ts';
import type { StageIcon } from './workflowPageData.ts';
import '../pages/session-canvas.css';
import './stage-flow.css';

/** A card's narrowest width and the gap between cards: the row holds as many as fit, one to four. */
const CARD_MIN = 232;
const CARD_GAP = 24;
const COLUMNS_MAX = 4;

/** An ask and its answer belong to the visit they were made in: they are no cards of their own. */
const PART_OF_VISIT = new Set(['asked', 'replied']);

/** The visits the flow draws, oldest first, the step the run is on now last. */
export function flowEvents(run: Run): TraceEvent[] {
  return traceOf(run, receiptOf).filter((e) => !e.step || !PART_OF_VISIT.has(e.step));
}

const KIND_WORDS: Record<StageIcon, string> = { agent: 'Agent', review: 'Agent', command: 'Command', action: 'Action', workflow: 'Workflow', request: 'Request', gate: 'Gate' };

/** What a stage does, as its card's icon and word say it. */
export function kindOf(run: Run, stage: string): StageIcon {
  const s = run.def.stages[stage];
  if (!s) return 'agent';
  const kind = stageKind(s.does);
  return kind === 'role' || kind === 'agent' ? 'agent' : kind;
}

export const kindWords = (icon: StageIcon): string => KIND_WORDS[icon];

/** The badge of a visit: its recorded outcome, or for the step the run is on now, Running or Needs you. */
export function badgeOf(run: Run, e: TraceEvent): string {
  if (!e.live) return e.outcome;
  const status = runStatus(run);
  return needsYou(status) ? 'Needs you' : status;
}

/** Whether the steps after this visit's work are under way. */
const isFinishing = (run: Run, e: TraceEvent): boolean => !!run.closing && run.state === 'running' && e.steps.some((s) => s.state === 'running' || s.state === 'waiting');

/** Whether a visit is the same stage come round again straight after the one before it. */
const isRepeat = (events: readonly TraceEvent[], i: number): boolean => i > 0 && events[i]!.attempt > 1 && events[i - 1]!.stage === events[i]!.stage;

function useColumns(): [React.RefObject<HTMLOListElement | null>, number] {
  const list = useRef<HTMLOListElement>(null);
  const [columns, setColumns] = useState(1);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const measure = () => setColumns(Math.max(1, Math.min(COLUMNS_MAX, Math.floor((el.clientWidth + CARD_GAP) / (CARD_MIN + CARD_GAP)))));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [list, columns];
}

function StageCard({ run, e, n, previous, selected, onOpen }: { run: Run; e: TraceEvent; n: number; previous: number; selected: boolean; onOpen: () => void }) {
  const icon = kindOf(run, e.stage);
  const badge = badgeOf(run, e);
  const waiting = e.live && e.tone === 'waiting';
  const running = e.live && e.tone === 'live';
  const finishing = !!e.stepsLine && isFinishing(run, e);
  const day = sameDay(e.at, previous) ? null : dayOf(e.at);
  return <button type="button" id={stageCardId(e.key)} className="canvas-card stage-card" data-tone={e.tone} data-state={waiting ? 'attention' : undefined}
    data-selected={selected || undefined} aria-expanded={selected} aria-controls={selected ? STAGE_SPLIT_ID : undefined}
    aria-label={`Stage ${n}, ${e.title}: ${badge}${e.stepsLine ? `, ${e.stepsLine.words.toLowerCase()}` : ''}. ${selected ? 'Its details are open below' : 'Open its details'}`} onClick={onOpen}>
    <span className="canvas-meta">
      <span className={`stage-number${icon === 'gate' ? ' gate' : ''}`}><span>{n}</span></span>
      <StageKindIcon icon={icon} size={13} />
      <span className="canvas-project">{kindWords(icon)}{e.attempt > 1 ? ` · Attempt ${e.attempt}` : ''}</span>
      <time dateTime={new Date(e.at).toISOString()}>{day ? `${day} · ` : ''}{clockOf(e.at)}</time>
    </span>
    <strong title={e.title}>{e.title}</strong>
    <span className="canvas-note" title={e.headline}>{e.headline}</span>
    <span className="canvas-foot">
      <span className="canvas-state">{running ? <span className="working-pulse" aria-hidden /> : <ToneMark tone={e.tone} label={badge} size={13} />}{badge}</span>
      {e.stepsLine && <span className="stage-card-steps" data-failed={e.stepsLine.failed || undefined}>{e.stepsLine.failed && <CircleX size={13} aria-hidden />}{e.stepsLine.words}</span>}
      {selected ? <ChevronUp className="stage-card-open" size={14} aria-hidden /> : <ChevronDown className="stage-card-open" size={14} aria-hidden />}
    </span>
    {(running || waiting || finishing) && <span className="working-trace" aria-hidden />}
  </button>;
}

/** A visit's card on the page, by its key: the split brings it into view and gives the focus back to it. */
export const stageCardId = (key: string): string => `stage-card-${key.replace(/[^\w-]/g, '_')}`;

const cardOf = (key: string): HTMLElement | null => document.getElementById(stageCardId(key));

/** Which visit is open in the split below the flow (remembered per run), and how any control opens, moves or closes it. */
export interface StageSelection {
  open: string;
  show: (key: string) => void;
  close: () => void;
}

export function useStageSelection(run: Run): StageSelection {
  const [open, setOpen] = useRemembered(`run-stage-open.${run.id}`, '');
  return {
    open,
    show: (key) => {
      setOpen(key);
      // The card it opens stays in sight, with the least scrolling it needs, once the split has taken its room.
      requestAnimationFrame(() => cardOf(key)?.scrollIntoView({ block: 'nearest' }));
    },
    close: () => {
      const was = open;
      setOpen('');
      // The focus goes back to the card that was open, and the flow stays where it was scrolled.
      requestAnimationFrame(() => cardOf(was)?.focus({ preventScroll: true }));
    },
  };
}

export function StageFlow({ run, selection }: { run: Run; selection: StageSelection }) {
  const events = flowEvents(run);
  const [list, columns] = useColumns();
  if (!events.length) return null;
  const repeats = events.filter((e) => e.attempt > 1).length;
  return <PageSection title="Stage flow" className="stage-flow"
    headingAction={<span className="stage-flow-count">{events.length} {events.length === 1 ? 'visit' : 'visits'}{repeats ? ` · ${repeats} ${repeats === 1 ? 'repeat' : 'repeats'}` : ''}</span>}>
    <ol className="stage-flow-grid" ref={list} data-columns={columns} style={{ '--columns': columns, '--card-gap': `${CARD_GAP}px` } as CSSProperties}>
      {events.map((e, i) => {
        const rowStart = i % columns === 0;
        const repeat = isRepeat(events, i);
        return <li key={e.key}>
          {i > 0 && (rowStart
            ? <span className={`stage-elbow${repeat ? ' repeat' : ''}`} aria-hidden><ChevronDown size={12} /></span>
            : <span className={`stage-arrow${repeat ? ' repeat' : ''}`} aria-hidden><ChevronRight size={12} /></span>)}
          <StageCard run={run} e={e} n={i + 1} previous={i === 0 ? run.startedAt : events[i - 1]!.at} selected={e.key === selection.open}
            onOpen={() => (e.key === selection.open ? selection.close() : selection.show(e.key))} />
        </li>;
      })}
    </ol>
  </PageSection>;
}
