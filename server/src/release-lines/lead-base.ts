// Which branch a workflow run's request opens against when its open stage names a base (release-lines-plan.md, B.5;
// review round 2, finding 14): the branch its lead was cut from, kept with the run that chose it, and only for that run.
// A later run led by the same session resolves its own base.

/** What a lead keeps: the run that cut it and the branch. Anything else (a value from before it was keyed) is ignored. */
export type KeptBase = { run: string; branch: string };

/** The kept branch when `run` is the run that cut the lead; undefined otherwise. */
export function keptBaseFor(kept: unknown, run: string): string | undefined {
  if (typeof kept !== 'object' || kept === null) return undefined;
  const k = kept as Partial<KeptBase>;
  return k.run === run && typeof k.branch === 'string' && k.branch ? k.branch : undefined;
}
