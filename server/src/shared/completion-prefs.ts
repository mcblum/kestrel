// What happens beside marking a session complete (Settings → Workflow → Completing a session; Matt, 2026-12-06):
// whether it is unpinned, and whether the followup item it was started from is checked off too, asked each time or
// always. Pure and browser-safe: the server keeps it (completion-prefs/), the page shows and changes it.

import { DEFAULT_PR_WORKFLOW, readPRWorkflow, type PRWorkflowChoices } from './pr-workflow.ts';

export type FollowupItemOnComplete = 'ask' | 'always';

export interface CompletionPrefs {
  /** Take a session's pin off when it is marked complete. */
  unpinOnComplete: boolean;
  askBeforeFixing?: boolean;
  /** The pull request workflow used without asking ("Use these choices next time and skip asking"). */
  prWorkflow?: PRWorkflowChoices | null;
  /** The choices last started with: where the card's choices begin next time (Matt, 2026-12-06). */
  lastPRWorkflow?: PRWorkflowChoices | null;
  /** A session started from a followup item, marked complete: ask whether to check the item off, or always do. */
  followupItem: FollowupItemOnComplete;
}

export const DEFAULT_COMPLETION_PREFS: CompletionPrefs = { unpinOnComplete: true, followupItem: 'ask' };

/** Stored or sent prefs made safe: anything unreadable is its default. */
export function sanitizeCompletionPrefs(value: unknown): CompletionPrefs {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  return {
    ...(typeof v.askBeforeFixing === 'boolean' ? { askBeforeFixing: v.askBeforeFixing } : {}),
    ...(v.prWorkflow !== undefined ? { prWorkflow: readPRWorkflow(v.prWorkflow) } : {}),
    ...(v.lastPRWorkflow !== undefined ? { lastPRWorkflow: readPRWorkflow(v.lastPRWorkflow) } : {}),
    unpinOnComplete: v.unpinOnComplete !== false,
    followupItem: v.followupItem === 'always' ? 'always' : 'ask',
  };
}

/** A change sent by the page: only the fields it names, each checked; null when a field is not one Kestrel reads. */
export function completionPrefsChange(body: Record<string, unknown>): Partial<CompletionPrefs> | null {
  const change: Partial<CompletionPrefs> = {};
  if (body.prWorkflow !== undefined) {
    const workflow = readPRWorkflow(body.prWorkflow);
    if (!workflow && body.prWorkflow !== null) return null;
    change.prWorkflow = workflow;
  }
  if (body.unpinOnComplete !== undefined) {
    if (typeof body.unpinOnComplete !== 'boolean') return null;
    change.unpinOnComplete = body.unpinOnComplete;
  }
  if (body.followupItem !== undefined) {
    if (body.followupItem !== 'ask' && body.followupItem !== 'always') return null;
    change.followupItem = body.followupItem;
  }
  return Object.keys(change).length ? change : null;
}

/** Where the workflow's choices begin: the saved ones, else the last started with, else only Watch CI checked. */
export function workflowChoicesFrom(prefs: Pick<CompletionPrefs, 'prWorkflow' | 'lastPRWorkflow' | 'askBeforeFixing'> | null): PRWorkflowChoices {
  if (prefs?.prWorkflow) return prefs.prWorkflow;
  const choices = prefs?.lastPRWorkflow ?? DEFAULT_PR_WORKFLOW;
  return prefs?.askBeforeFixing === undefined ? choices : { ...choices, askBeforeFixing: prefs.askBeforeFixing };
}
