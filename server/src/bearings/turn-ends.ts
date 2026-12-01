// A session's turn ended on this computer: the one thing the runtime tells Bearings (one line in runtime.ts's
// `turnComplete`). Keyed by the runtime, so a test's runtimes never hear each other; nothing listens with Bearings off.
type Listener = (sessionId: string) => void;

const listeners = new WeakMap<object, Set<Listener>>();

export function noteTurnEnd(runtime: object, sessionId: string): void {
  for (const listener of listeners.get(runtime) ?? []) {
    try {
      listener(sessionId);
    } catch (error) {
      console.error('[kestrel] Bearings could not note a turn’s end', error instanceof Error ? error.message : 'unknown error');
    }
  }
}

export function onTurnEnd(runtime: object, listener: Listener): () => void {
  const set = listeners.get(runtime) ?? new Set<Listener>();
  listeners.set(runtime, set);
  set.add(listener);
  return () => set.delete(listener);
}
