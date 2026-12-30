// What a workflow's page says about the work in it (Factories design, sections 9 and 15): each run's status in the
// words the page uses, which runs are at which stage, the header's counts, and the trouble spots (where runs
// waited most, and where attempts failed most, over the last 30 days). Each is one rule here; the server works the
// trouble spots out with the view it pushes (workflows/service.ts), once per change, and the page reads them. Pure and
// browser-safe.
import { endedFailed, isStopping, runGroup, type Run, type RunStep } from '@kestrel/agent-contract/workflows';

/** A run's status as the workflow's page words it. */
export type FlowStatus = 'waiting' | 'stopped' | 'paused' | 'stopping' | 'retrying' | 'running' | 'failed' | 'finished';
export const FLOW_STATUS_WORDS: Record<FlowStatus, string> = { waiting: 'Waiting on you', stopped: 'Stopped', paused: 'Paused', stopping: 'Stopping', retrying: 'Retrying', running: 'Running', failed: 'Failed', finished: 'Finished' };

export function flowStatus(w: Pick<Run, 'state' | 'at' | 'stages'> & Partial<Pick<Run, 'wait' | 'endedAs' | 'closing'>>): FlowStatus {
  // An action waiting on the outside world is drawn by its group: only one that asks for the user waits on them.
  if (w.state === 'waiting' && w.wait) return runGroup(w) === 'waiting' ? 'waiting' : runGroup(w) === 'stopped' ? 'stopped' : 'running';
  if (w.state === 'waiting') return 'waiting';
  if (w.state === 'stopped') return 'stopped';
  if (w.state === 'paused') return 'paused';
  if (endedFailed(w)) return 'failed';
  if (w.state === 'ended') return 'finished';
  if (isStopping(w)) return 'stopping';
  // Its work is over, however many tries that took.
  if (w.closing) return 'running';
  return w.at && (w.stages[w.at]?.tries ?? 0) > 1 ? 'retrying' : 'running';
}

/** The window the trouble spots are counted over. */
export const LATELY_DAYS = 30;
const DAY = 24 * 60 * 60_000;
/** What counts as a failed attempt at a stage. */
const FAILED: ReadonlySet<RunStep['outcome']> = new Set(['failed', 'blocked', 'timed out', 'no report', 'exited']);

/** Per stage of one workflow, over the last LATELY_DAYS: times work waited there for a person, and attempts that failed. */
export interface WorkflowLately {
  waits: Record<string, number>;
  failures: Record<string, number>;
}

const bump = (counts: Record<string, number>, stage: string): void => {
  counts[stage] = (counts[stage] ?? 0) + 1;
};

/**
 * Counted from each run's history: a gate answered is a wait that ended, a run waiting now is one under way;
 * a failed, blocked, timed out or unreported attempt, or a command that exited non-zero, is a failed attempt.
 */
export function workflowLately(runs: readonly Run[], workflowId: string, now: number): WorkflowLately {
  const since = now - LATELY_DAYS * DAY;
  const waits: Record<string, number> = {};
  const failures: Record<string, number> = {};
  for (const w of runs) {
    if (w.workflow.id !== workflowId) continue;
    for (const line of w.history) {
      if (line.at < since) continue;
      // A gate answered, or a stage's question answered, is a wait that ended.
      if (line.outcome === 'answered' || line.outcome === 'replied') bump(waits, line.stage);
      else if (FAILED.has(line.outcome)) bump(failures, line.stage);
    }
    if (w.state === 'waiting' && w.at && w.updatedAt >= since) bump(waits, w.at);
  }
  return { waits, failures };
}

export interface TroubleSpot {
  stage: string;
  count: number;
}

/** The stage with the most, the earliest in the definition winning a tie; null when nothing was counted there. */
function most(counts: Record<string, number>, order: readonly string[]): TroubleSpot | null {
  let best: TroubleSpot | null = null;
  for (const stage of order) {
    const count = counts[stage] ?? 0;
    if (count > 0 && (!best || count > best.count)) best = { stage, count };
  }
  return best;
}

/** The trouble-spots line: where work waited most, and where attempts failed most, among the workflow's stages now. */
export function troubleSpots(lately: WorkflowLately, stageOrder: readonly string[]): { waits: TroubleSpot | null; failures: TroubleSpot | null } {
  return { waits: most(lately.waits, stageOrder), failures: most(lately.failures, stageOrder) };
}

/** The work in one workflow as its page shows it: what is open, the header's counts, and who is at which stage. */
export interface FactoryWork {
  /** Runs not finished, the most recently changed first. */
  open: Run[];
  counts: { open: number; waiting: number; stopped: number };
  /** Open runs at each stage, by stage id, the most recently changed first. */
  byStage: Record<string, Run[]>;
}

export function factoryWork(runs: readonly Run[], workflowId: string): FactoryWork {
  const open = runs.filter((w) => w.workflow.id === workflowId && w.state !== 'ended').sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  const byStage: Record<string, Run[]> = {};
  for (const w of open) if (w.at) (byStage[w.at] ??= []).push(w);
  return {
    open,
    counts: { open: open.length, waiting: open.filter((w) => flowStatus(w) === 'waiting').length, stopped: open.filter((w) => flowStatus(w) === 'stopped').length },
    byStage,
  };
}

/** What the open-runs control says: runs under way and stopped runs are counted apart, a stopped run is never called active. */
export function openRunsLabel(counts: Pick<FactoryWork['counts'], 'open' | 'stopped'>): string {
  const active = counts.open - counts.stopped;
  return [active > 0 && `${active} active`, counts.stopped > 0 && `${counts.stopped} stopped`].filter(Boolean).join(' · ');
}
