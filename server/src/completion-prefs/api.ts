// HTTP route for Settings → Workflow → Completing a session. Shaped like project-edits/api.ts.
//
//   GET   /api/completion-prefs                                                  200 CompletionPrefs
//   PATCH /api/completion-prefs  { unpinOnComplete?, followupItem?, designFirst?, prWorkflowSaved?: parts }  200 CompletionPrefs | 400 { error }
import { completionPrefsChange } from '../shared/completion-prefs.ts';
import type { CompletionPrefsStore } from './prefs.ts';

export type CompletionPrefsAnswer = { status: number; body: unknown };

export async function completionPrefsRoute(parts: readonly string[], method: string, readBody: () => Promise<Record<string, unknown>>, prefs: CompletionPrefsStore): Promise<CompletionPrefsAnswer | null> {
  if (parts[1] !== 'completion-prefs' || parts.length !== 2) return null;
  if (method === 'GET') return { status: 200, body: await prefs.prefs() };
  if (method !== 'PATCH') return null;
  const change = completionPrefsChange(await readBody());
  if (!change) return { status: 400, body: { error: 'Send a valid unpin, followup, design review, or pull request workflow preference.' } };
  return { status: 200, body: await prefs.change(change) };
}
