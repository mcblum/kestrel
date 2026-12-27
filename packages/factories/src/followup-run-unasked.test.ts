import { describe, expect, it } from 'vitest';
import { EMPTY_PLAN, type Followup, type FollowupPlan, type PlanBox, type PlanCombine, type PlanWork } from '@kestrel/agent-contract/core';
import type { PlanFacts, PlanSession } from './followup-plan.ts';
import { DEFAULT_POLICY } from './followup-run-policy.ts';
import { hasStepsToStart, unaskedWork } from './followup-run-unasked.ts';

const NOW = 1_800_000_000_000;
const list = (...checked: string[]): Followup => ({ title: 'Launch', items: ['a', 'b'].map((key) => ({ key, text: `Do ${key}`, checked: checked.includes(key) })) });
const box = (id: string, track: string): PlanBox => ({ id, track, at: 0, name: `Work ${id}`, by: 'session', project: 'p1' });
const work = (id: string, item: string): PlanWork => ({ id, kind: 'session', items: [item], at: NOW - 600_000, state: 'started' });
const session = (status: PlanSession['status'] = 'done'): PlanSession => ({ status, archived: false, has: { asks: [], reply: null, project: 'p1', branch: 'x', requests: [] } });
const facts = (rows: Record<string, PlanSession> = {}): PlanFacts => ({ now: NOW, sessionOf: (id) => ({ s1: session(), s2: session(), ...rows })[id] ?? null });
const plan = (more: Partial<FollowupPlan> = {}): FollowupPlan => ({
  ...EMPTY_PLAN, state: 'ready', tracks: { t1: 0, t2: 1 }, boxes: { A: box('A', 't1'), B: box('B', 't2') }, places: { a: { box: 'A', at: 0 }, b: { box: 'B', at: 0 } },
  picks: { a: 'go', b: 'go' }, work: { A: [work('s1', 'a')], B: [work('s2', 'b')] }, policy: { ...DEFAULT_POLICY, granted: 1 }, ...more,
});
const part = (s: string, item: string) => ({ session: s, items: [item], branch: 'x', sha: 'abc' });
const combine = (more: Partial<PlanCombine>): FollowupPlan => plan({ combines: { c1: { id: 'c1', project: 'p1', track: null, by: 'kestrel', at: NOW - 600_000, state: 'offered', parts: [part('s1', 'a')], left: [], ...more } } });

describe('finished work nobody brought together', () => {
  it('is a scope of the granted policy, once all of it is done and nothing works on it', () => {
    expect(unaskedWork(plan(), list('a', 'b'), facts())).toEqual([{ event: 'complete:p1:', scope: { project: 'p1', track: null }, sessions: [{ session: 's1', items: ['a'] }, { session: 's2', items: ['b'] }] }]);
    expect(unaskedWork(plan(), list('a'), facts())).toEqual([]);
    expect(unaskedWork(plan(), list('a', 'b'), facts({ s2: session('working') }))).toEqual([]);
    expect(unaskedWork(plan({ policy: { ...DEFAULT_POLICY, combine: 'track', granted: 1 } }), list('a'), facts()).map((w) => w.scope)).toEqual([{ project: 'p1', track: 't1' }]);
  });

  it('is none without a granted policy', () => {
    expect(unaskedWork(plan({ policy: DEFAULT_POLICY }), list('a', 'b'), facts())).toEqual([]);
    expect(unaskedWork(plan({ policy: undefined }), list('a', 'b'), facts())).toEqual([]);
  });

  it.each<[string, Partial<PlanCombine>]>([
    ['under way', { state: 'combining' }], ['its session put away', { state: 'combining' }], ['given up', { state: 'blocked', why: 'No database.' }], ['offered', {}],
  ])('takes only later work beside a combination %s', (name, more) => {
    const rows: Record<string, PlanSession> = name === 'under way' ? { c1: session('working') } : {};
    expect(unaskedWork(combine(more), list('a', 'b'), facts(rows)).map((w) => w.scope.items)).toEqual(name === 'under way' ? [] : [['b']]);
    expect(unaskedWork(combine({ ...more, parts: [part('s1', 'a'), part('s2', 'b')] }), list('a', 'b'), facts(rows))).toEqual([]);
  });

  it('takes nothing beside one that was blocked before it began, or that came to nothing', () => {
    const aside = { session: 's1', items: ['a'], why: 'x' };
    expect(unaskedWork(combine({ state: 'blocked', parts: [], blocked: [aside] }), list('a', 'b'), facts())).toEqual([]);
    expect(unaskedWork(combine({ state: 'nothing', parts: [], left: [{ ...aside, settled: true }, { ...aside, session: 's2', settled: true }] }), list('a', 'b'), facts())).toEqual([]);
  });

  it('knows whether confirmed steps are still to start', () => {
    expect(hasStepsToStart(plan(), list('a'), facts())).toBe(false);
    expect(hasStepsToStart(plan({ work: { A: [work('s1', 'a')] } }), list('a'), facts())).toBe(true);
    // Taken up again under its id by whatever starts steps.
    expect(hasStepsToStart(plan({ work: { A: [work('s1', 'a')], B: [{ ...work('s2', 'b'), state: 'starting' }] } }), list('a'), facts())).toBe(true);
    expect(hasStepsToStart(plan({ work: { A: [work('s1', 'a')] }, picks: { a: 'go' } }), list('a'), facts())).toBe(false);
  });
});
