// Backport targets chosen on a pull request workflow before it merges (design/release-lines/README.md, "During PR
// planning"): none by default; kept on the workflow until the host says the request merged into the develop branch;
// cancelled when it closes unmerged or the workflow is cancelled; at merge each line is checked again and the normal
// backport starts once per line. A workflow with no targets is untouched.
import { describe, expect, it } from 'vitest';
import type { PullRequest } from '@kestrel/agent-contract/core';
import type { BackportRequest, BackportStarted } from '@kestrel/agent-contract/projects';
import type { PRWorkflowRecord } from '../pull-requests/pr-runs.ts';
import { MergeTargets } from './targets.ts';

const LINES = ['stable-2-1', 'stable-2-0'];

function world(request: Partial<PullRequest> | null = { state: 'open' }) {
  let records: Record<string, PRWorkflowRecord[]> = { s1: [{ id: 'w1', number: 7, host: 'github', branch: 'fix', choices: { order: 'skip', ci: true, merge: false, pipeline: false, complete: false }, index: 1, status: 'working', line: '' } as PRWorkflowRecord] };
  const shipped: BackportRequest[] = [];
  let pr = request;
  let during: (() => void) | undefined;
  /** Something else changes the workflow while a call waits on the host or Git (the workflow advancing, a cancel). */
  const meanwhile = (change: Partial<PRWorkflowRecord>) => { during = () => { records = { s1: [{ ...records.s1![0]!, ...change }] }; during = undefined; }; };
  const t = new MergeTargets({
    lists: async () => records,
    // As the workspace's conditional write: only over the record as the caller read it.
    save: async (sessionId, record, expected) => {
      const now = records[sessionId]!.find((r) => r.id === record.id);
      if (JSON.stringify(now) !== JSON.stringify(expected)) return false;
      records = { ...records, [sessionId]: records[sessionId]!.map((r) => (r.id === record.id ? record : r)) };
      return true;
    },
    projectOf: async () => 'p1',
    linesOf: async () => (during?.(), { develop: 'trunk', lines: LINES }),
    request: async () => (during?.(), pr ? ({ number: 7, title: 'Fix', url: 'https://example.com/pull/7', checks: 'none', review: 'none', baseBranch: 'trunk', ...pr } as PullRequest) : null),
    backport: async (req) => {
      if (req.line === 'stable-2-0') throw new Error('PR #7 is already on stable-2-0, so there is nothing to backport.');
      shipped.push(req);
      return { key: 'k', sessionId: 'b1', branch: `backport/7-to-${req.line}`, state: 'opening', request: null, existing: false } satisfies BackportStarted;
    },
  });
  return { t, shipped, meanwhile, record: () => records.s1![0]!, merge: (over: Partial<PullRequest> = {}) => { pr = { state: 'merged', ...over }; }, close: () => { pr = { state: 'closed' }; } };
}

describe('MergeTargets', () => {
  it('keeps the chosen lines on the workflow, ships each once at merge, rechecking each line', async () => {
    const w = world();
    expect(w.record().backportTargets).toBeUndefined();
    await w.t.set('s1', 'w1', ['stable-2-1', 'stable-2-0']);
    expect(w.record().backportTargets).toEqual({ lines: ['stable-2-1', 'stable-2-0'], state: 'pending' });
    await w.t.pass();
    expect(w.shipped).toEqual([]);
    w.merge();
    await w.t.pass();
    await w.t.pass();
    expect(w.shipped).toEqual([{ projectId: 'p1', request: { host: 'github', number: 7 }, line: 'stable-2-1', bump: 'none', fromSession: 's1' }]);
    expect(w.record().backportTargets).toMatchObject({ state: 'done', results: { 'stable-2-1': { state: 'started', sessionId: 'b1' }, 'stable-2-0': { state: 'skipped', text: expect.stringMatching(/already on stable-2-0/) } } });
  });

  it('cancels the targets when the request closes unmerged, or merges somewhere other than the develop branch', async () => {
    const w = world();
    await w.t.set('s1', 'w1', ['stable-2-1']);
    w.close();
    await w.t.pass();
    expect(w.record().backportTargets).toMatchObject({ state: 'cancelled', reason: expect.stringMatching(/closed without merging/) });
    const other = world();
    await other.t.set('s1', 'w1', ['stable-2-1']);
    other.merge({ baseBranch: 'feature' });
    await other.t.pass();
    expect(other.shipped).toEqual([]);
    expect(other.record().backportTargets).toMatchObject({ state: 'cancelled', reason: expect.stringMatching(/not into trunk/) });
  });

  it('cancels them with the workflow', async () => {
    const w = world();
    await w.t.set('s1', 'w1', ['stable-2-1']);
    const { t } = w;
    w.record().cancelled = true;
    await t.pass();
    expect(w.record().backportTargets).toMatchObject({ state: 'cancelled' });
  });

  it('refuses a branch that is not a release line, and a change once the targets are no longer pending', async () => {
    const w = world();
    await expect(w.t.set('s1', 'w1', ['feature/x'])).rejects.toThrow(/feature\/x is not a release line/);
    await w.t.set('s1', 'w1', ['stable-2-1']);
    w.merge();
    await w.t.pass();
    await expect(w.t.set('s1', 'w1', ['stable-2-0'])).rejects.toThrow(/already/);
  });

  it('clears the targets when none are chosen, and leaves a workflow without targets as it was', async () => {
    const w = world();
    await w.t.set('s1', 'w1', ['stable-2-1']);
    await w.t.set('s1', 'w1', []);
    expect(w.record().backportTargets).toBeUndefined();
    const before = JSON.stringify(w.record());
    w.merge();
    await w.t.pass();
    expect(JSON.stringify(w.record())).toBe(before);
    expect(w.shipped).toEqual([]);
  });
});

describe('a workflow that changes while targets are saved (review round 1, finding 5)', () => {
  it('keeps a step the workflow took while the targets were being set', async () => {
    const w = world();
    w.meanwhile({ index: 2, line: 'Watching CI' });
    await w.t.set('s1', 'w1', ['stable-2-1']);
    expect(w.record()).toMatchObject({ index: 2, line: 'Watching CI', backportTargets: { state: 'pending' } });
  });

  it('lets a cancellation that came while the merge was being read win, and ships nothing', async () => {
    const w = world();
    await w.t.set('s1', 'w1', ['stable-2-1']);
    w.merge();
    w.meanwhile({ cancelled: true });
    await w.t.pass();
    expect(w.record().cancelled).toBe(true);
    expect(w.shipped).toEqual([]);
    expect(w.record().backportTargets?.state).not.toBe('done');
  });

  it('keeps a step taken while shipping when it writes the results', async () => {
    const w = world();
    await w.t.set('s1', 'w1', ['stable-2-1']);
    w.merge();
    await w.t.pass();
    expect(w.record().backportTargets).toMatchObject({ state: 'done' });
    expect(w.record().index).toBe(1);
  });
});

describe('targets edited while the merge is read (review round 2, finding 13)', () => {
  it('ships the lines the record holds when it starts shipping, and records results for those lines', async () => {
    const w = world();
    await w.t.set('s1', 'w1', ['stable-2-1']);
    w.merge();
    // While the host is asked about the merge, the person changes the list to the other line.
    w.meanwhile({ backportTargets: { lines: ['stable-2-0'], state: 'pending' } });
    await w.t.pass();
    expect(w.shipped).toEqual([]);
    expect(w.record().backportTargets).toMatchObject({ lines: ['stable-2-0'], state: 'done', results: { 'stable-2-0': { state: 'skipped' } } });
    expect(Object.keys(w.record().backportTargets!.results!)).toEqual(['stable-2-0']);
  });
});
