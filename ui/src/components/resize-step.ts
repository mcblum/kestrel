/**
 * The width an arrow key asks for. A narrow window may show a column at less than the width kept for it: the step starts
 * from what is shown, so the first press moves it, and one that would widen it never lowers what is kept.
 */
export function steppedWidth(kept: number, shown: number, step: number): number {
  const from = shown > 0 ? Math.min(kept, Math.round(shown)) : kept;
  return step > 0 ? Math.max(kept, from + step) : from + step;
}
