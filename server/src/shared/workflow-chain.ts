// One workflow starting another (Matt, 2026-12-12: "One workflow should also be able to route to another"; Factories
// design, section 15, "A workflow stage"). A stage `{ "workflow": <id> }` starts a run of another workflow of the same
// factory, led by the same lead, with this run's what-came-in and its last stage's summary as what comes in, and either
// waits for its outcome or hands over. This module holds its bounds and its words. Pure and browser-safe.
import type { Run, RunChain } from './workflow-run.ts';

/** How deep a chain of runs started by stages may go: a run started by a stage may start one more, and so on, this many. */
export const CHAIN_DEPTH_MAX = 3;
/** Runs of one factory under way at once, past which a stage starts no more (each run a stage starts counts). */
export const CHAIN_LIVE_MAX = 20;

const SUMMARY_KEPT = 2_000;

/** The run a stage starts is this deep. */
export const chainDepthOf = (parent: Pick<Run, 'input'>): number => (parent.input.chain?.depth ?? 0) + 1;

/** The chain a run started by `stage` of `parent` carries. */
export const chainOf = (parent: Pick<Run, 'id' | 'input' | 'def'>, stage: string): RunChain => ({ run: parent.id, stage, workflowName: parent.def.name, depth: chainDepthOf(parent) });

/** The last summary a stage of the run gave, for what it hands over. */
function lastSummary(run: Pick<Run, 'history'>): string {
  for (let i = run.history.length - 1; i >= 0; i--) {
    const summary = run.history[i]!.summary?.trim();
    if (summary) return summary.slice(0, SUMMARY_KEPT);
  }
  return '';
}

/**
 * What comes into the run a stage starts: the stage's own words (its prompt, written by whoever wrote the workflow),
 * what came into this run, and what its stages came to. It reaches the new run's first stage through `whatCameInText`,
 * as data, like anything that comes in.
 */
export function chainText(parent: Pick<Run, 'id' | 'def' | 'input' | 'history'>, prompt: string): string {
  const summary = lastSummary(parent);
  return [
    prompt.trim(),
    `Started by the run "${parent.def.name}" (${parent.id}). What came into it:`,
    parent.input.text.trim() || '(nothing was given)',
    ...(summary ? ['', `Where it got to: ${summary}`] : []),
  ].filter((line, i) => i > 0 || line).join('\n');
}

/** Where what came in came from, for the new run: the first run's outside source kept, so it is still read as data from outside. */
export const chainFrom = (parent: Pick<Run, 'def' | 'input'>): string => (parent.input.from ? `${parent.input.from}, through the run "${parent.def.name}"` : `the run "${parent.def.name}"`);

/** Why a stage starts no run past the depth bound. */
export const chainTooDeep = (stage: string): string =>
  `"${stage}" would start a run ${CHAIN_DEPTH_MAX + 1} runs deep: runs started by stages go at most ${CHAIN_DEPTH_MAX} deep. Change the workflows so the work is done in fewer hand-overs.`;

/** Why a stage starts no run while its factory has too many under way. */
export const chainTooMany = (stage: string): string =>
  `"${stage}" starts no run now: its factory already has ${CHAIN_LIVE_MAX} runs under way. Retry the stage when some have finished.`;

/** What the run waits on meanwhile, for its page. */
export const chainWaitLine = (target: string, run: string): string => `Waiting for the run "${target}" (${run}).`;

/** Why a workflow may not be deleted, or changed so, while others start it: those workflows, named. */
export const startedByRefusal = (name: string, by: readonly string[], what: 'deleted' | 'changed'): string =>
  `"${name}" is started by ${by.map((n) => `"${n}"`).join(', ')}, so it cannot be ${what} ${what === 'deleted' ? 'while they name it' : 'this way'}. Change ${by.length === 1 ? 'that workflow' : 'those workflows'} first.`;
