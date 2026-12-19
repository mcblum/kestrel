// A Scope of Work card in the orchestrator's conversation (design/scope-of-work/updates.md): one change of the plan,
// made by one operation (a `delegate` call, the `scope_of_work` tool, a window's route, a phone's `scope.*`), shown as
// one card whose rows say what that operation changed (`scopeChanges`, the one rule, applied to each of its writes as it
// is made: scope-of-work/recorded.ts). The card is a message of the session's own conversation, so it travels and
// reloads as the rest of it does; its id is fixed when it is made, so a card sent again replaces itself. The plan's
// `changedAt` is stamped in the book with it, which the header button's green dot reads.
import { randomUUID } from 'node:crypto';
import { orderedScopeChanges, type ScopeReceipt } from '@kestrel/agent-contract/shared/scope-of-work';
import type { ScopeBook } from './book.ts';
import { whileRecording } from './recorded.ts';

export interface ScopeReceiptDeps {
  scopes: ScopeBook;
  /**
   * Puts the card into the session's conversation, loading it from storage when it was not opened this run; false when
   * there is no conversation to hold it, and then the plan's `changedAt` is not stamped either.
   */
  show(sessionId: string, cardId: string, receipt: ScopeReceipt): Promise<boolean>;
  now(): number;
}

/**
 * Runs one operation on a scope and shows what it changed of the plan as one card. A card is never what fails the
 * operation: a failure to show is logged, and the operation's own answer or refusal stands.
 */
export async function withScopeReceipt<T>(deps: ScopeReceiptDeps, sessionId: string, work: () => Promise<T>): Promise<T> {
  const recorded = await whileRecording(sessionId, work);
  const { answer } = recorded;
  if (recorded.changes.length === 0) return answer;
  const changes = orderedScopeChanges(recorded.changes);
  try {
    const at = deps.now();
    if (!(await deps.show(sessionId, `scope-${at}-${randomUUID().slice(0, 8)}`, { sessionId, at, changes }))) {
      console.error('[kestrel] could not show the Scope of Work change: the session has no conversation here');
      return answer;
    }
    await deps.scopes.changed(sessionId, at);
  } catch (error) {
    console.error('[kestrel] could not show the Scope of Work change', error instanceof Error ? error.message : 'unknown error');
  }
  return answer;
}
