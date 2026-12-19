// A request whose connection broke (no answer at all, not a refusal from OpenCode), and how long such a request waits to
// hear whether the event stream or the process went with it, so the turn gives that reason rather than "fetch failed".
import { setTimeout as delay } from 'node:timers/promises';

/** Past it the request's own failure is the reason: the stream stayed up. */
export const TRANSPORT_GRACE_MS = 1_000;

/** undici's failure for a request whose connection broke. */
export function isTransportFailure(error: unknown): boolean {
  return error instanceof TypeError && /fetch failed/i.test(error.message);
}

/** The first of `verdicts` to settle, or `fallback` once the grace has passed. */
export async function withinGrace<T>(verdicts: readonly Promise<T>[], fallback: () => T): Promise<T> {
  const grace = new AbortController();
  try {
    return await Promise.race([...verdicts, delay(TRANSPORT_GRACE_MS, undefined, { signal: grace.signal }).then(fallback, fallback)]);
  } finally {
    grace.abort();
  }
}
