// Reads of a session another computer runs, through the funnel (@kestrel/held), in the answer shapes the page's readers
// already take (remote-conversation.ts, watch-elsewhere.ts): its answer, its holder's refusal (`reached`), or no answer
// (`late` when it went and none came in time: unknown, never a refusal).
import type { PageAsk } from '@kestrel/agent-contract/shared/transcript-page';
import { asRemotePage } from '@kestrel/agent-contract/shared/machines';
import { Refused } from '@kestrel/agent-contract/refused';
import { NotAnswered, type HeldFunnel } from '@kestrel/held';
import type { RemoteAnswer, RemoteRead } from '../connect/link/remote-sessions.ts';

/** One operation through the funnel, as an answer rather than a throw. */
export async function heldAnswer(run: () => Promise<unknown>): Promise<RemoteAnswer> {
  try {
    return { ok: true, result: await run() };
  } catch (error) {
    if (error instanceof NotAnswered) return { ok: false, reached: false, reason: error.message, ...(error.late ? { late: true as const } : {}) };
    if (error instanceof Refused) return { ok: false, reached: true, reason: error.message };
    throw error;
  }
}

/** One page of a session's conversation, from the computer that holds it. `fresh`: the person asked again. */
export async function readHeld(held: Pick<HeldFunnel, 'perform'>, sessionId: string, page: PageAsk, opts: { fresh?: boolean; timeoutMs?: number } = {}): Promise<RemoteRead> {
  const answer = await heldAnswer(() => held.perform('session.read', { sessionId, page }, { ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}), ...(opts.fresh ? { fresh: true } : {}) }));
  if (!answer.ok) return answer;
  const found = asRemotePage(answer.result);
  return found ? { ok: true, page: found } : { ok: false, reached: true, reason: 'That computer answered with something that is not a conversation.' };
}

/** What a window showing the session starts from beside its conversation (`session.snapshot`), from its holder. */
export function snapshotHeld(held: Pick<HeldFunnel, 'perform'>, sessionId: string): Promise<RemoteAnswer> {
  return heldAnswer(() => held.perform('session.snapshot', { sessionId }));
}

/** A computer's pull requests (`pullRequests.read`, asked of it by name), as a transport answer (watch-elsewhere.ts). */
export function pullRequestsHeld(held: Pick<HeldFunnel, 'perform'>, machine: string): Promise<RemoteAnswer> {
  return heldAnswer(() => held.perform('pullRequests.read', {}, { at: machine }));
}
