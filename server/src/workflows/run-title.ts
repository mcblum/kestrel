// A run's generated title (Matt, 2026-12-20: "When a run is created, it should get an easy-to-read title just like a
// Kestrel session does"): what the run was asked to do, put in a few words by the title providers, kept as the run's
// `input.title`, which names it in every list and on its page (ui floorModel.ts `runTitle`). Pure.
import { PR_WORKFLOW_ID } from '@kestrel/agent-contract/shared/pr-workflow-definition';
import { cleanRequestTitle } from '@kestrel/agent-contract/shared/request-title';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';

/**
 * Whether a run is to be given a generated title: not when it has one (a request's), nor for the pull request workflow
 * (named by its request) or a scheduled run that no workflow stage started (named by its schedule), nor with nothing to
 * title.
 */
export function wantsTitle(run: Pick<Run, 'input' | 'workflow'>): boolean {
  if (run.workflow.id === PR_WORKFLOW_ID || run.input.title) return false;
  if (run.input.kind === 'schedule' && !run.input.chain) return false;
  return run.input.text.trim().length > 0;
}

/** A provider's title as the run keeps it: one clean line, or null when nothing is left or it has a key shape in it. */
export function runTitleOf(raw: string | null): string | null {
  const title = cleanRequestTitle(raw);
  return title && !holdsKey(title) ? title : null;
}

/**
 * The stored run with its generated title, or null to leave it: gone, held by another computer (whose runner writes
 * it), or titled meanwhile (a title given wins).
 */
export function titledRun(stored: Run | null, title: string, me: string, now: number, isMine: (run: Run, me: string) => boolean): Run | null {
  if (!stored || !isMine(stored, me) || stored.input.title) return null;
  return { ...stored, input: { ...stored.input, title }, updatedAt: Math.max(stored.updatedAt, now) };
}

/** What a run is called in its sessions' titles: its title once it has one, else its workflow's name. */
export const runNameOf = (run: Pick<Run, 'def' | 'input'>): string => run.input.title || run.def.name;

/**
 * What the workspace lead a run prepares for itself is called (kestrel-host `prepareLead`): the run's name as it is
 * then. A run titled later renames it from this (the runner's `titleLater`).
 */
export const leadTitleOf = (run: Pick<Run, 'def' | 'input'>): string => runNameOf(run).slice(0, 60);
