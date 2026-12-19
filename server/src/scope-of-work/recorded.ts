// What one change of a Scope of Work did to the plan (scope-of-work/receipts.ts). The operation runs inside `recording`,
// and every write it makes records its own rows: a write of the book what it changed, measured inside the book's
// serialized change on the book as it was and as it left it (`bookScopeChanges`), and a part started directly its start
// (`addedChange`). Its card is those rows and nothing else, so another change of the same scope, even of the same line or
// part, landing while it runs (a phone's move while a delegate waits on its card, a queued part starting) is never
// reported as this one's. Outside an operation nothing is recorded.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ScopeChange } from '@kestrel/agent-contract/shared/scope-of-work';

interface Recorded {
  readonly sessionId: string;
  readonly change: ScopeChange;
}

const recording = new AsyncLocalStorage<Recorded[]>();

/** Runs `work` as one operation and answers, with its own answer, the rows it recorded for `sessionId`'s scope, in order. */
export async function whileRecording<T>(sessionId: string, work: () => Promise<T>): Promise<{ answer: T; changes: ScopeChange[] }> {
  const rows: Recorded[] = [];
  const answer = await recording.run(rows, work);
  return { answer, changes: rows.filter((r) => r.sessionId === sessionId).map((r) => r.change) };
}

/** Rows the running operation made of `sessionId`'s plan. */
export function recordScopeChanges(sessionId: string, changes: readonly ScopeChange[]): void {
  const rows = recording.getStore();
  if (rows) for (const change of changes) rows.push({ sessionId, change });
}
