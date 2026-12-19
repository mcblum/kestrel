// Marking a session complete, or open again: the one function the window's route (`POST /api/sessions/:id/completion`,
// http.ts) and a phone's `session.complete` (connect/dispatcher.ts) both call, so the checks, the refusals and the
// unpinning are the same wherever it is asked.
import type { Session } from '@kestrel/agent-contract/model';
import type { Workspace } from '../workspace.ts';
import type { CompletionPrefsStore } from './prefs.ts';

export interface CompletionAnswer {
  changed: string[];
  unpinned: string[];
}

export interface CompletionAsk {
  /** Exactly these sessions, as Undo sends the `changed` of a completion back; nothing is unpinned. */
  only?: readonly string[];
  /** Makes a retry of the same request answer the same `changed`. */
  requestId?: string;
  /** What the asker may not change, checked for every session it would touch (a phone: one kept off Kestrel Connect). */
  refusal?: (session: Session) => string | null;
}

/**
 * The session and the sessions under it (or only `only`), through `Workspace.completeSessions` and its refusals.
 * Completing unpins in the same transaction, unless Settings → Workflow says not (shared/completion-prefs.ts); Undo pins
 * them again. A retry of a `requestId` answers what the first answered, `unpinned` included.
 */
export async function completeSession(workspace: Pick<Workspace, 'completeSessions'>, prefs: Pick<CompletionPrefsStore, 'prefs'> | null, id: string, complete: boolean, ask: CompletionAsk = {}): Promise<CompletionAnswer> {
  const unpin = complete && !ask.only && !!prefs && (await prefs.prefs()).unpinOnComplete;
  return workspace.completeSessions(id, complete, { ...ask, unpin });
}
