// One deadline on the computer that owns the process. A stream of events extends the
// same timer, so a busy turn can run indefinitely without allocating timers per token.
import type { AgentEvent } from '@kestrel/agent-contract';
import type { RuntimeHost } from './host.ts';
import type { Live } from './record.ts';

import { DEFAULT_TIMEOUT_MINUTES, minuteLabel } from '@kestrel/agent-contract/shared/session-timeout';
const STOP_GRACE_MS = 10_000;
type Host = Pick<RuntimeHost, 'onEvent' | 'endRunning' | 'notice'>;

export function clearTurnWatch(rec: Live): void {
  clearTimeout(rec.turnWatch);
  rec.turnWatch = undefined;
}

export function watchTurn(host: Host, id: string, rec: Live): void {
  clearTurnWatch(rec);
  rec.turnWatch = setTimeout(() => expireTurn(host, id, rec, false), (rec.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES) * 60_000).unref();
}

function expireTurn(host: Host, id: string, rec: Live, stopping: boolean): void {
  clearTurnWatch(rec);
  const duration = minuteLabel(rec.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES);
  const handle = rec.handle;
  if (!handle) {
    rec.launchAbort?.abort(new DOMException(`Kestrel stopped startup after ${duration} without progress.`, 'TimeoutError'));
    return;
  }
  // Retire this event listener first. An exit or a late RPC answer belongs to
  // the old process even if the user has already resumed the conversation.
  rec.agentGeneration++;
  rec.handle = null;
  rec.stopped = true;
  if (handle.terminate) handle.terminate();
  else void handle.stop().catch(() => undefined);
  host.endRunning(id);
  const reason = stopping ? 'The agent did not respond to Stop within 10 seconds.' : `No agent activity for ${duration}.`;
  host.notice(id, `Kestrel stopped the turn. ${reason} Reply to resume.`, 'warning');
  host.onEvent(id, rec, { type: 'done', reason: 'stopped', timeout: reason });
}

export function agentListener(host: Host, id: string, rec: Live): (event: AgentEvent) => void {
  const generation = ++rec.agentGeneration;
  return event => {
    if (generation === rec.agentGeneration) host.onEvent(id, rec, event);
  };
}

/** Stop cannot wait forever for an interrupt acknowledgment. The timer is specific
 * to this call so a delayed acknowledgment cannot terminate a subsequent turn. */
export async function stopWithGrace(host: Host, id: string, rec: Live): Promise<void> {
  const handle = rec.handle;
  if (!handle) return;
  const watched = rec.turnWatch;
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>(resolve => {
    timer = setTimeout(() => {
      if (rec.handle === handle && rec.turnWatch === watched && handle.busy()) expireTurn(host, id, rec, true);
      resolve();
    }, STOP_GRACE_MS).unref();
  });
  try {
    await Promise.race([handle.stop(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
