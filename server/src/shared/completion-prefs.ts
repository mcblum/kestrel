// What happens beside marking a session complete (Settings → Workflow → Completing a session; Matt, 2026-12-06):
// whether it is unpinned, and whether the followup item it was started from is checked off too, asked each time or
// always. And the pull request workflow's saved parts (Settings → Workflow → Pull request workflow; pr-workflow-parts.ts).
// Pure and browser-safe: the server keeps it (completion-prefs/), the page shows and changes it.

import { readPRWorkflow, type PRWorkflowChoices } from '@kestrel/agent-contract/shared/pr-workflow';
import { ASK_EVERY_TIME, migratedPRWorkflow, readSavedPRWorkflow, readSavedPRWorkflowChange, type SavedPRWorkflow } from '@kestrel/agent-contract/shared/pr-workflow-parts';

export { workflowChoicesFrom } from '@kestrel/agent-contract/shared/pr-workflow-parts';

export type FollowupItemOnComplete = 'ask' | 'always';
export type DesignFirst = 'light' | 'dark';

export interface CompletionPrefs {
  /** Take a session's pin off when it is marked complete. */
  unpinOnComplete: boolean;
  /** The last answer about findings: where an asked Review findings begins, and the review card's tick. */
  askBeforeFixing?: boolean;
  /** Each part of the pull request workflow saved, or null to ask every time (design/pr-workflow-remember/). */
  prWorkflowSaved: SavedPRWorkflow;
  /** The choices last started with: where an asked part's choices begin next time (Matt, 2026-12-06). */
  lastPRWorkflow?: PRWorkflowChoices | null;
  /** A session started from a followup item, marked complete: ask whether to check the item off, or always do. */
  followupItem: FollowupItemOnComplete;
  /** Which appearance a design review shows first, until the user picks one on the card (Settings → Workflow → Design review). */
  designFirst: DesignFirst;
}

/** A change: the saved parts it names, merged into those kept (`CompletionPrefsStore.change`). */
export type CompletionPrefsChange = Partial<Omit<CompletionPrefs, 'prWorkflowSaved'>> & { prWorkflowSaved?: Partial<SavedPRWorkflow> };

export const DEFAULT_COMPLETION_PREFS: CompletionPrefs = { unpinOnComplete: true, followupItem: 'ask', designFirst: 'light', prWorkflowSaved: ASK_EVERY_TIME };

/**
 * Stored or sent prefs made safe: anything unreadable is its default. A workflow saved whole before the parts
 * (`prWorkflow`) keeps its route saved; its other parts are asked, beginning from what it saved.
 */
export function sanitizeCompletionPrefs(value: unknown): CompletionPrefs {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const old = v.prWorkflowSaved === undefined ? readPRWorkflow(v.prWorkflow) : null;
  const askBeforeFixing = old ? !!old.askBeforeFixing : typeof v.askBeforeFixing === 'boolean' ? v.askBeforeFixing : undefined;
  const last = old ?? (v.lastPRWorkflow !== undefined ? readPRWorkflow(v.lastPRWorkflow) : undefined);
  return {
    ...(askBeforeFixing !== undefined ? { askBeforeFixing } : {}),
    prWorkflowSaved: old ? migratedPRWorkflow(old) : readSavedPRWorkflow(v.prWorkflowSaved),
    ...(last !== undefined ? { lastPRWorkflow: last } : {}),
    unpinOnComplete: v.unpinOnComplete !== false,
    followupItem: v.followupItem === 'always' ? 'always' : 'ask',
    designFirst: v.designFirst === 'dark' ? 'dark' : 'light',
  };
}

/** A change sent by the page: only the fields it names, each checked; null when a field is not one Kestrel reads. */
export function completionPrefsChange(body: Record<string, unknown>): CompletionPrefsChange | null {
  const change: CompletionPrefsChange = {};
  if (body.prWorkflowSaved !== undefined) {
    const parts = readSavedPRWorkflowChange(body.prWorkflowSaved);
    if (!parts) return null;
    change.prWorkflowSaved = parts;
  }
  if (body.unpinOnComplete !== undefined) {
    if (typeof body.unpinOnComplete !== 'boolean') return null;
    change.unpinOnComplete = body.unpinOnComplete;
  }
  if (body.followupItem !== undefined) {
    if (body.followupItem !== 'ask' && body.followupItem !== 'always') return null;
    change.followupItem = body.followupItem;
  }
  if (body.designFirst !== undefined) {
    if (body.designFirst !== 'light' && body.designFirst !== 'dark') return null;
    change.designFirst = body.designFirst;
  }
  return Object.keys(change).length ? change : null;
}

/** `change` applied to `prefs`, a new value: the saved parts it names replace only those parts. */
export function withCompletionChange(prefs: CompletionPrefs, change: CompletionPrefsChange): CompletionPrefs {
  return sanitizeCompletionPrefs({ ...prefs, ...change, prWorkflowSaved: { ...prefs.prWorkflowSaved, ...change.prWorkflowSaved } });
}
