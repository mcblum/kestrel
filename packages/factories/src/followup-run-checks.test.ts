import { describe, expect, it } from 'vitest';
import { EMPTY_PLAN, type Followup, type FollowupPlan, type PlanCheck, type PlanCombine, type StatusKey } from '@kestrel/agent-contract/core';
import type { SessionAsk } from '@kestrel/agent-contract/sessions';
import { needsOf } from './followup-plan-needs.ts';
import { boxStand, layoutOf, type PlanFacts } from './followup-plan.ts';
import { CHECK_INS_MAX, nextCheck } from './followup-run-checks.ts';
import { runEvents, watchedOf } from './followup-run-events.ts';
import { DEFAULT_POLICY } from './followup-run-policy.ts';

const NOW = 1_800_000_000_000;
const list: Followup = { title: 'Launch', runSessionId: 'lead', items: [{ key: 'a', text: 'Do a', checked: false }] };
const combine: PlanCombine = { id: 'c1', project: 'p1', track: null, by: 'orchestrator', at: NOW - 600_000, state: 'combining', parts: [{ session: 's1', items: ['a'], branch: 'x', sha: 'y' }], left: [] };
const plan = (checks: Record<string, PlanCheck> | undefined, more: Partial<FollowupPlan> = {}): FollowupPlan => ({
  ...EMPTY_PLAN, state: 'ready', policy: { ...DEFAULT_POLICY, granted: 1 }, tracks: { t1: 0 }, boxes: { A: { id: 'A', track: 't1', at: 0, name: 'Work A', by: 'session', project: 'p1' } },
  places: { a: { box: 'A', at: 0 } }, picks: { a: 'go' }, work: { A: [{ id: 's1', kind: 'session', items: ['a'], at: NOW - 600_000, state: 'started' }] }, ...(checks ? { checks } : {}), ...more,
});
type Row = { status: StatusKey; asks?: SessionAsk[]; archived?: true };
const facts = (rows: Record<string, Row>): PlanFacts => ({ now: NOW, sessionOf: (id) => (rows[id] ? { status: rows[id].status, archived: rows[id].archived === true, has: { asks: rows[id].asks ?? [], reply: null, project: 'p1', branch: null, requests: [] } } : null) });
const asked: PlanCheck = { n: 1, left: 1, state: 'asked' };
const lead: Row = { status: 'working' };
const read = (p: FollowupPlan, rows: Record<string, Row>) => {
  const f = facts(rows);
  const layout = layoutOf(p, list, f);
  return { stand: boxStand(layout, layout.tracks[0]!.boxes[0]!, f).stand, needs: needsOf(p, list, f).needs.map((n) => n.kind) };
};

describe('a turn that ended with work open', () => {
  it.each<[string, FollowupPlan, Record<string, Row>, string, string[]]>([
    ['is the orchestrator’s first', plan({ s1: asked }), { s1: { status: 'done' }, lead }, 'checking', []],
    ['also before it was told', plan({ s1: { ...asked, state: 'watched' } }), { s1: { status: 'done' }, lead }, 'checking', []],
    ['needs the user once that came to nothing', plan({ s1: { ...asked, state: 'over' } }), { s1: { status: 'done' }, lead }, 'needs', ['open']],
    ['needs the user when nothing checks in: an older Kestrel runs the list', plan(undefined), { s1: { status: 'done' }, lead }, 'needs', ['open']],
    ['needs the user when the orchestrator was stopped', plan({ s1: asked }), { s1: { status: 'done' }, lead: { status: 'stopped' } }, 'needs', ['open']],
    ['needs the user when the orchestrator was archived', plan({ s1: asked }), { s1: { status: 'done' }, lead: { status: 'done', archived: true } }, 'needs', ['open']],
    ['keeps back a question it only left at the end', plan({ s1: asked }), { s1: { status: 'done', asks: [{ type: 'next', messageId: 'm' }] }, lead }, 'checking', []],
    ['keeps back no request that waits for an answer', plan({ s1: asked }), { s1: { status: 'needs-you', asks: [{ type: 'input', id: 'i' }] }, lead }, 'needs', ['asks']],
    ['keeps back no session that failed', plan({ s1: asked }), { s1: { status: 'failed' }, lead }, 'stopped', ['stopped']],
    ['is its own track’s orchestrator’s', plan({ s1: asked }, { orchestrators: { t1: { id: 'own', at: 1, state: 'started' } } }), { s1: { status: 'done' }, lead, own: { status: 'failed' } }, 'needs', ['open']],
  ])('%s', (_name, p, rows, stand, needs) => {
    expect(read(p, rows)).toEqual({ stand, needs });
  });

  it('is checked on too when it was bringing finished work together', () => {
    const at = (state: PlanCheck['state']) => needsOf(plan({ c1: { ...asked, state } }, { combines: { c1: combine } }), list, facts({ s1: { status: 'working' }, c1: { status: 'done' }, lead }));
    expect(at('asked')).toMatchObject({ needs: [], work: [{ stage: 'combining' }] });
    expect(at('over')).toMatchObject({ needs: [{ kind: 'combine', stand: 'stopped' }], work: [{ stage: 'stopped' }] });
  });

  it('watches the steps and combinations that are under way', () => {
    const p = plan(undefined, { combines: { c1: combine, c2: { ...combine, id: 'c2', state: 'offered' } } });
    expect(watchedOf(p, list, facts({ s1: { status: 'done' }, c1: { status: 'working' }, lead }))).toMatchObject([{ id: 's1', event: 'open:s1', left: 1, idle: true }, { id: 'c1', event: 'combine-stopped:c1', idle: false }]);
  });
});

describe('the record of a check-in', () => {
  const at = (idle: boolean, left = 1) => ({ id: 's1', track: 't1', event: 'open:s1', left, idle });
  /** Ends its turn and is sent on, so many times. */
  const sentOn = (times: number): PlanCheck => {
    let check = nextCheck(undefined, at(false), false);
    for (let i = 0; i < times; i++) check = nextCheck(nextCheck(check, at(true), false), at(false), false);
    return check;
  };

  it('is over only when the orchestrator had its turn', () => {
    const now = nextCheck(sentOn(0), at(true), false);
    expect(now).toEqual({ n: 1, left: 1, state: 'asked' });
    expect(nextCheck(now, at(true), false)).toEqual(now);
    expect(nextCheck(now, at(true), true).state).toBe('over');
  });

  it('asks the user after so many without progress, and tells the orchestrator so', () => {
    const last = nextCheck(sentOn(CHECK_INS_MAX), at(true), false);
    expect(last).toEqual({ n: CHECK_INS_MAX, left: 1, state: 'over' });
    const told = (check: PlanCheck) => runEvents(plan({ s1: check }), list, facts({ s1: { status: 'done' }, lead }))[0]!.facts;
    expect(told(last)).toMatchObject({ askedOn: CHECK_INS_MAX, limit: true });
    expect(told(asked)).not.toHaveProperty('limit');
  });

  it('starts over with an item done, or once somebody got it going after the user was asked', () => {
    expect(nextCheck({ n: 3, left: 2, state: 'watched' }, at(true, 1), false)).toEqual({ n: 1, left: 1, state: 'asked' });
    expect(nextCheck({ n: 3, left: 1, state: 'over' }, at(false), false)).toEqual({ n: 0, left: 1, state: 'watched' });
  });
});
