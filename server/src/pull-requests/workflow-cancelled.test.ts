// A workflow the user cancelled stays cancelled (design/card-cancel/, 2026-12-18): offer_pr_workflow does not raise the
// card again for the same branch until the user has written since.
import { describe, expect, it } from 'vitest';
import { endedByUserAt, writtenSince } from './workflow-records.ts';
import type { PRWorkflowRecord } from './pr-runs.ts';
import { DEFAULT_PR_WORKFLOW } from '@kestrel/agent-contract/shared/pr-workflow';

const flow = (over: Partial<PRWorkflowRecord>): PRWorkflowRecord => ({ id: 'w', branch: 'feature', choices: DEFAULT_PR_WORKFLOW, index: 0, status: 'working', line: '', ...over });

describe('endedByUserAt', () => {
  it('is when the user cancelled or skipped the branch’s newest workflow', () => {
    expect(endedByUserAt([flow({ cancelled: true, endedByUserAt: 50 })], 'feature')).toBe(50);
    expect(endedByUserAt([flow({ skipped: true, endedByUserAt: 60 })], 'feature')).toBe(60);
  });

  it('is null when the newest workflow of the branch was not ended by the user, or is another branch’s', () => {
    expect(endedByUserAt([flow({ cancelled: true, endedByUserAt: 50 }), flow({ id: 'next' })], 'feature')).toBeNull();
    expect(endedByUserAt([flow({ cancelled: true, endedByUserAt: 50 })], 'other')).toBeNull();
    // Stopped by a failure, or cancelled before the stamp existed: no hold.
    expect(endedByUserAt([flow({ cancelled: true })], 'feature')).toBeNull();
    expect(endedByUserAt(undefined, 'feature')).toBeNull();
  });
});

describe('writtenSince', () => {
  it('counts only the user’s own messages sent after the moment', () => {
    expect(writtenSince([{ author: 'agent', sentAt: 90 }, { author: 'you', sentAt: 40 }], 50)).toBe(false);
    expect(writtenSince([{ author: 'you' }], 50)).toBe(false);
    expect(writtenSince([{ author: 'you', sentAt: 51 }], 50)).toBe(true);
  });
});
