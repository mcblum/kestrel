// Settings → Workflow → Completing a session (shared/completion-prefs.ts, completion-prefs/): defaults, what is read
// back, and what a change may say.
import { describe, expect, it } from 'vitest';
import { completionPrefsChange, sanitizeCompletionPrefs, workflowChoicesFrom } from './shared/completion-prefs.ts';
import { CompletionPrefsStore } from './completion-prefs/prefs.ts';
import { completionPrefsRoute } from './completion-prefs/api.ts';

describe('completion prefs', () => {
  it('unpin on complete and ask about the followup item until changed', () => {
    expect(sanitizeCompletionPrefs(null)).toEqual({ unpinOnComplete: true, followupItem: 'ask' });
    expect(sanitizeCompletionPrefs({ unpinOnComplete: 'no', followupItem: 'sometimes' })).toEqual({ unpinOnComplete: true, followupItem: 'ask' });
  });

  it('take a change of only the fields it names, and refuse one Kestrel cannot read', () => {
    expect(completionPrefsChange({ followupItem: 'always' })).toEqual({ followupItem: 'always' });
    expect(completionPrefsChange({ unpinOnComplete: 'false' })).toBeNull();
    expect(completionPrefsChange({})).toBeNull();
  });

  it('are kept, one field changed at a time, and served by the route', async () => {
    const store = new CompletionPrefsStore();
    await store.change({ unpinOnComplete: false });
    expect(await store.change({ followupItem: 'always' })).toEqual({ unpinOnComplete: false, followupItem: 'always' });
    const read = await completionPrefsRoute(['api', 'completion-prefs'], 'GET', async () => ({}), store);
    expect(read).toEqual({ status: 200, body: { unpinOnComplete: false, followupItem: 'always' } });
    const bad = await completionPrefsRoute(['api', 'completion-prefs'], 'PATCH', async () => ({ followupItem: 7 }), store);
    expect(bad?.status).toBe(400);
  });

  it('begin the workflow with only Watch CI checked, then with the choices last started with, and the saved ones win', () => {
    const last = { order: 'skip', ci: true, merge: true, pipeline: true, complete: false } as const;
    const saved = { order: 'review', ci: false, merge: false, pipeline: false, complete: true } as const;
    expect(workflowChoicesFrom(null)).toEqual({ order: 'draft', ci: true, merge: false, pipeline: false, complete: false });
    expect(workflowChoicesFrom(sanitizeCompletionPrefs({ lastPRWorkflow: last }))).toEqual(last);
    expect(workflowChoicesFrom(sanitizeCompletionPrefs({ lastPRWorkflow: last, prWorkflow: saved }))).toEqual(saved);
    for (const askBeforeFixing of [true, false]) {
      const prefs = sanitizeCompletionPrefs({ prWorkflow: { ...saved, askBeforeFixing }, askBeforeFixing: !askBeforeFixing });
      expect(!!workflowChoicesFrom(prefs).askBeforeFixing).toBe(askBeforeFixing);
      expect(workflowChoicesFrom({ ...prefs, prWorkflow: null }).askBeforeFixing).toBe(!askBeforeFixing);
    }
    expect(sanitizeCompletionPrefs({ lastPRWorkflow: { order: 'skip', ci: false, merge: true } }).lastPRWorkflow).toBeNull();
  });
});
