// The runs a run's workflow stages started (`data.chained`), and which of them a stage's visit is on. Pure and
// browser-safe; server/src/workflows/chain.ts carries the stage out.
import { attemptOf, visitOf } from './workflow-attempt.ts';
import type { Run } from './workflow-run.ts';

/** The runs started, by the stage's try that started each (`attemptOf`). */
export type Chained = Readonly<Record<string, string>>;

export function chainedOf(run: Pick<Run, 'data'>): Chained {
  const held = run.data.chained;
  return typeof held === 'object' && held !== null && !Array.isArray(held) ? (held as Chained) : {};
}

/**
 * The run this visit of the stage started last: `own` when this very try did, else an earlier try. Null in a visit that
 * started none. A run saved by an older Kestrel kept them by stage and try alone (`stage:1`): on the first visit such a
 * key can only be that visit's, and on a later one it may be any's, so it is not read.
 */
export function chainedInVisit(run: Run, stage: string): { id: string; own: boolean } | null {
  const chained = chainedOf(run);
  const own = chained[attemptOf(run, stage)];
  if (own) return { id: own, own: true };
  const visit = `${visitOf(run, stage)}:`;
  const first = (run.stages[stage]?.runs ?? 1) === 1;
  const older = (key: string): boolean => first && key.startsWith(`${stage}:`) && /^\d+$/.test(key.slice(stage.length + 1));
  const key = Object.keys(chained).filter((k) => k.startsWith(visit) || older(k)).at(-1);
  return key ? { id: chained[key]!, own: false } : null;
}
