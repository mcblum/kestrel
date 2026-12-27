import { describe, expect, it } from 'vitest';
import { EMPTY_PLAN, type Followup, type FollowupPlan, type PlanBox, type PlanWork, type StatusKey } from '@kestrel/agent-contract/core';
import { runEvents } from './followup-run-events.ts';
import { changeRun } from './followup-run-changes.ts';
import { DEFAULT_POLICY, policyInForce } from './followup-run-policy.ts';
import type { PlanFacts } from './followup-plan.ts';

const NOW = 1_800_000_000_000;
const list = (...checked: string[]): Followup => ({ title: 'Launch', items: ['a', 'b', 'c'].map((key) => ({ key, text: `Do ${key}`, checked: checked.includes(key) })) });
const box = (id: string, track: string, at: number, project = 'p1'): PlanBox => ({ id, track, at, name: `Work ${id}`, by: 'session', project });
const work = (id: string, item: string): PlanWork => ({ id, kind: 'session', items: [item], at: NOW - 600_000, state: 'started' });
/** Step A (a) then B (b) in one track, C (c) beside them in another repository. */
const plan: FollowupPlan = {
  ...EMPTY_PLAN, state: 'ready', policy: { ...DEFAULT_POLICY, granted: 1 }, tracks: { t1: 0, t2: 1 }, boxes: { A: box('A', 't1', 0), B: box('B', 't1', 1), C: box('C', 't2', 0, 'p2') },
  places: { a: { box: 'A', at: 0 }, b: { box: 'B', at: 0 }, c: { box: 'C', at: 0 } }, picks: { a: 'go', b: 'go', c: 'go' }, work: { A: [work('s1', 'a')], C: [work('s3', 'c')] },
};
const facts = (rows: Record<string, StatusKey>): PlanFacts => ({ now: NOW, sessionOf: (id) => (rows[id] ? { status: rows[id]!, archived: false } : null) });
const ids = (p: FollowupPlan, l: Followup, rows: Record<string, StatusKey>): string[] => runEvents(p, l, facts(rows)).map((e) => e.id);

describe('what the orchestrator is woken for', () => {
  it('says nothing of progress, and a step is done only once its session is quiet', () => {
    expect(ids(plan, list(), { s1: 'working', s3: 'working' })).toEqual([]);
    expect(ids(plan, list('a'), { s1: 'working', s3: 'working' })).toEqual([]);
    expect(ids(plan, list('a'), { s1: 'done', s3: 'working' })).toEqual(['done:A']);
  });

  it('says a turn that ended with items open, and a step that stopped', () => {
    expect(ids(plan, list(), { s1: 'done', s3: 'failed' })).toEqual(['open:s1', 'stopped:s3']);
  });

  it('says a repository is complete by its own confirmed work, and the run when all of it is', () => {
    expect(ids(plan, list('c'), { s1: 'working', s3: 'done' })).toEqual(['done:C', 'complete:p2:']);
    expect(ids(plan, list('a', 'b', 'c'), { s1: 'done', s3: 'done' })).toEqual(['done:A', 'done:B', 'done:C', 'complete:p1:', 'complete:p2:', 'run']);
    // What was never confirmed holds nothing up.
    const some = { ...plan, picks: { ...plan.picks, b: 'on' as const } };
    expect(ids(some, list('a'), { s1: 'done', s3: 'working' })).toContain('complete:p1:');
  });

  it('goes by the track where the policy combines by track', () => {
    const byTrack = { ...plan, policy: { ...plan.policy!, combine: 'track' as const }, boxes: { ...plan.boxes, C: box('C', 't2', 0) } };
    expect(ids(byTrack, list('c'), { s1: 'working', s3: 'done' })).toEqual(['done:C', 'complete:p1:t2']);
  });
});

describe('what Start grants', () => {
  const wide = { ...DEFAULT_POLICY, open: true, autopilot: true, merge: true };
  const ready = { ...plan, work: {}, picks: { a: 'on' as const, b: 'on' as const, c: 'on' as const }, policy: wide };
  const ctx = { ...facts({}), mint: () => 'x' };
  const items = ['a', 'b', 'c'];

  it('grants the record the user was shown, and nothing before Start', () => {
    expect(policyInForce(ready)).toMatchObject({ open: false, autopilot: false, merge: false });
    expect(changeRun(ready, list(), { do: 'start', items, policy: wide }, ctx).plan.policy).toEqual({ ...wide, granted: NOW });
  });

  it('refuses a record that is no longer the plan’s', () => {
    expect(() => changeRun(ready, list(), { do: 'start', items, policy: { ...wide, review: false } }, ctx)).toThrow(/changed/);
  });

  it('grants no authority to a start from a window that showed none', () => {
    const { policy } = changeRun(ready, list(), { do: 'start', items }, ctx).plan;
    expect(policy).toMatchObject({ open: false, autopilot: false, merge: false, granted: NOW });
    expect(policy!.notes).toHaveLength(1);
  });
});
