// Settings → Workflow → Completing a session (shared/completion-prefs.ts, completion-prefs/): defaults, what is read
// back, and what a change may say.
import { describe, expect, it } from 'vitest';
import { completionPrefsChange, sanitizeCompletionPrefs, workflowChoicesFrom } from './shared/completion-prefs.ts';
import { CompletionPrefsStore } from './completion-prefs/prefs.ts';
import { ASK_EVERY_TIME as ASK } from '@kestrel/agent-contract/shared/pr-workflow-parts';
import { completionPrefsRoute } from './completion-prefs/api.ts';

describe('completion prefs', () => {
  it('unpin on complete and ask about the followup item until changed', () => {
    expect(sanitizeCompletionPrefs(null)).toEqual({ unpinOnComplete: true, followupItem: 'ask', designFirst: 'light', prWorkflowSaved: ASK });
    expect(sanitizeCompletionPrefs({ unpinOnComplete: 'no', followupItem: 'sometimes' })).toEqual({ unpinOnComplete: true, followupItem: 'ask', designFirst: 'light', prWorkflowSaved: ASK });
  });

  it('take a change of only the fields it names, and refuse one Kestrel cannot read', () => {
    expect(completionPrefsChange({ followupItem: 'always' })).toEqual({ followupItem: 'always' });
    expect(completionPrefsChange({ unpinOnComplete: 'false' })).toBeNull();
    expect(completionPrefsChange({})).toBeNull();
  });

  it('show a design review light first until dark is chosen, and refuse any other appearance', async () => {
    expect(completionPrefsChange({ designFirst: 'dark' })).toEqual({ designFirst: 'dark' });
    expect(completionPrefsChange({ designFirst: 'sepia' })).toBeNull();
    expect(sanitizeCompletionPrefs({ designFirst: 'sepia' }).designFirst).toBe('light');
    const store = new CompletionPrefsStore();
    expect((await store.change({ designFirst: 'dark' })).designFirst).toBe('dark');
    expect((await store.change({ unpinOnComplete: false })).designFirst).toBe('dark');
  });

  it('are kept, one field changed at a time, and served by the route', async () => {
    const store = new CompletionPrefsStore();
    await store.change({ unpinOnComplete: false });
    expect(await store.change({ followupItem: 'always' })).toEqual({ unpinOnComplete: false, followupItem: 'always', designFirst: 'light', prWorkflowSaved: ASK });
    const read = await completionPrefsRoute(['api', 'completion-prefs'], 'GET', async () => ({}), store);
    expect(read).toEqual({ status: 200, body: { unpinOnComplete: false, followupItem: 'always', designFirst: 'light', prWorkflowSaved: ASK } });
    const bad = await completionPrefsRoute(['api', 'completion-prefs'], 'PATCH', async () => ({ followupItem: 7 }), store);
    expect(bad?.status).toBe(400);
  });

  it('begin the workflow with only Watch CI checked, then with the choices last started with, and saved parts win', () => {
    const last = { order: 'skip', ci: true, merge: true, pipeline: true, complete: false } as const;
    expect(workflowChoicesFrom(null)).toEqual({ order: 'draft', ci: true, merge: false, pipeline: false, complete: false });
    expect(workflowChoicesFrom(sanitizeCompletionPrefs({ lastPRWorkflow: last }))).toEqual(last);
    const after = { ci: false, merge: false, pipeline: false, complete: true };
    expect(workflowChoicesFrom(sanitizeCompletionPrefs({ lastPRWorkflow: last, prWorkflowSaved: { order: 'review', after } })))
      .toEqual({ order: 'review', ...after });
    for (const askBeforeFixing of [true, false]) {
      const prefs = sanitizeCompletionPrefs({ lastPRWorkflow: last, askBeforeFixing: !askBeforeFixing, prWorkflowSaved: { askBeforeFixing } });
      expect(workflowChoicesFrom(prefs).askBeforeFixing).toBe(askBeforeFixing);
      expect(workflowChoicesFrom({ ...prefs, prWorkflowSaved: ASK }).askBeforeFixing).toBe(!askBeforeFixing);
    }
    expect(sanitizeCompletionPrefs({ lastPRWorkflow: { order: 'skip', ci: false, merge: true } }).lastPRWorkflow).toBeNull();
  });

  it('read a workflow saved whole before the parts as its route saved, the rest asked and beginning from it', () => {
    const old = { order: 'review', askBeforeFixing: true, ci: true, merge: true, pipeline: false, complete: true } as const;
    const prefs = sanitizeCompletionPrefs({ prWorkflow: old, lastPRWorkflow: { ...old, order: 'skip', ci: false, merge: false }, askBeforeFixing: false });
    expect(prefs.prWorkflowSaved).toEqual({ order: 'review', askBeforeFixing: null, after: null });
    expect(prefs.lastPRWorkflow).toEqual(old);
    expect(prefs.askBeforeFixing).toBe(true);
    expect(workflowChoicesFrom(prefs)).toEqual(old);
    expect('prWorkflow' in prefs).toBe(false);
    // Turned off before (null), or unreadable: every part asked.
    expect(sanitizeCompletionPrefs({ prWorkflow: null }).prWorkflowSaved).toEqual(ASK);
    expect(sanitizeCompletionPrefs({ prWorkflow: { order: 'soon' } }).prWorkflowSaved).toEqual(ASK);
    // Once the parts are kept, an old field left beside them changes nothing.
    expect(sanitizeCompletionPrefs({ prWorkflow: old, prWorkflowSaved: { order: 'skip' } }).prWorkflowSaved).toEqual({ ...ASK, order: 'skip' });
    expect(sanitizeCompletionPrefs({ prWorkflowSaved: { order: 'later', askBeforeFixing: 'yes', after: { ci: false, merge: true, pipeline: false, complete: false } } }).prWorkflowSaved).toEqual(ASK);
  });

  it('take a change to the saved parts, part by part, and keep the others', async () => {
    expect(completionPrefsChange({ prWorkflowSaved: { order: 'draft' } })).toEqual({ prWorkflowSaved: { order: 'draft' } });
    expect(completionPrefsChange({ prWorkflowSaved: { order: null, askBeforeFixing: false } })).toEqual({ prWorkflowSaved: { order: null, askBeforeFixing: false } });
    expect(completionPrefsChange({ prWorkflowSaved: {} })).toBeNull();
    expect(completionPrefsChange({ prWorkflowSaved: { askBeforeFixing: 'no' } })).toBeNull();
    expect(completionPrefsChange({ prWorkflow: { order: 'skip', ci: true, merge: false, pipeline: false, complete: false } })).toBeNull();
    const store = new CompletionPrefsStore();
    await store.change({ prWorkflowSaved: { order: 'skip' } });
    expect((await store.change({ prWorkflowSaved: { askBeforeFixing: true } })).prWorkflowSaved).toEqual({ order: 'skip', askBeforeFixing: true, after: null });
  });
});
