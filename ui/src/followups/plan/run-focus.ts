// The step a run's page opens at, when it was reached from the session that does it: said once, and taken by the page
// whether it was open already or not.
const wanted = new Map<string, string>();
const listeners = new Set<() => void>();

export function focusStep(followup: string, box: string): void {
  wanted.set(followup, box);
  listeners.forEach((l) => l());
}

export function takeStep(followup: string): string | null {
  const box = wanted.get(followup) ?? null;
  wanted.delete(followup);
  return box;
}

export function onStepWanted(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
