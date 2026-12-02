// Sidebar rows refresh their Git counts together at startup and on window focus.
// Keep connections to the local server available for opening a conversation during that burst.
const waitingCounts: Array<() => void> = [];
let activeCounts = 0;

export async function readChangeCounts(url: string, read: (url: string, init: RequestInit) => Promise<unknown>): Promise<unknown> {
  if (activeCounts < 2) activeCounts++;
  else await new Promise<void>(resolve => waitingCounts.push(resolve));
  try {
    return await read(url, { priority: 'low', signal: AbortSignal.timeout(30_000) });
  } finally {
    const next = waitingCounts.shift();
    if (next) next();
    else activeCounts--;
  }
}
