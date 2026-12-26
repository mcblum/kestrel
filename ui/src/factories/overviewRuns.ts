// Which runs the overviews list, Factories' for every factory and a factory's own, and under which view: failed, running
// now and recently completed in one list. Pure: OverviewRuns.tsx draws it.
import { endedAtOf, recentFailures, recentlyCompleted, unseenFailures } from '@kestrel/factories';
import { isRunningNow, type Run } from '@kestrel/agent-contract/workflows';
import type { Seen } from '@kestrel/agent-contract/core';

export const OVERVIEW_VIEWS = ['All', 'Failed', 'Running', 'Completed'] as const;
export type OverviewView = (typeof OVERVIEW_VIEWS)[number];
export const isOverviewView = (value: string): value is OverviewView => (OVERVIEW_VIEWS as readonly string[]).includes(value);

export interface OverviewRun {
  run: Run;
  kind: Exclude<OverviewView, 'All'>;
  /** A failure nobody has acknowledged yet. */
  isNew: boolean;
  /** When it ended, or last moved while it runs. */
  at: number;
}

/** The order of the kinds under All. Acknowledging a failure never moves its row, so no other slides under the pointer. */
const RANK: Record<OverviewRun['kind'], number> = { Failed: 0, Running: 1, Completed: 2 };

/**
 * The rows of an overview. `builtIn`: The Nest's own page, whose runs are the pull request workflow's, which every other
 * list of failed and completed runs leaves out.
 */
export function overviewRuns(runs: readonly Run[], now: number, seen: Seen | null, builtIn = false): OverviewRun[] {
  const pending = new Set(seen === null ? [] : unseenFailures(runs, seen).map((run) => run.id));
  const rows: OverviewRun[] = [
    ...recentFailures(runs, now, pending, seen, builtIn).map((run): OverviewRun => ({ run, kind: 'Failed', isNew: pending.has(run.id), at: endedAtOf(run) })),
    ...runs.filter(isRunningNow).map((run): OverviewRun => ({ run, kind: 'Running', isNew: false, at: run.updatedAt })),
    ...recentlyCompleted(runs, undefined, builtIn).map((run): OverviewRun => ({ run, kind: 'Completed', isNew: false, at: endedAtOf(run) })),
  ];
  return rows.sort((a, b) => RANK[a.kind] - RANK[b.kind] || b.at - a.at || a.run.id.localeCompare(b.run.id));
}

export const inOverviewView = (row: OverviewRun, view: OverviewView): boolean => view === 'All' || row.kind === view;
