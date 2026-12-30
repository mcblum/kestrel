// How a run names a visit of a stage and one try of it: what everything kept per visit or per try is keyed by. Pure and
// browser-safe.
import type { Run } from './workflow-run.ts';

/**
 * One visit of a stage: the stage and how many times the run entered it. Every try of a visit, the user's Try again
 * included, shares it; coming round to the stage again is another visit.
 */
export const visitOf = (run: Pick<Run, 'stages'>, stage: string): string => `${stage}:${run.stages[stage]?.runs ?? 1}`;

/**
 * One try of a stage: the stage, its visit and its try. The user's Try again starts the tries over at 1, so the tries
 * alone would name the first try twice: the retries the stage's tally counts beyond its tries tell such a try apart
 * (`+2`), and a run with no tally is named as before. A pre-made step's record and its ticket card are keyed by it, and
 * an action's result that names a try the run has since left is not the run's to act on.
 */
export const attemptOf = (run: Run, stage: string): string => {
  const rec = run.stages[stage];
  const tries = rec?.tries ?? 1;
  const again = Math.max(0, (rec?.tally?.retries ?? tries - 1) - (tries - 1));
  return `${stage}:${rec?.runs ?? 1}:${tries}${again > 0 ? `+${again}` : ''}`;
};
