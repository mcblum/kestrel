import { describe, expect, it } from 'vitest';
import type { FollowupPlan } from '@kestrel/agent-contract/core';
import { mergeFields, type Fields } from '@kestrel/agent-contract/sidebar';
import { arriving, bookKept, bookWithNew, bookWithout, followupOf, followupOfField, travelling, withdrawnField, type FollowupNames } from './account-followups.ts';
import { bookWithByHand, bookWithPlan, byHandsOf, planOf } from './followup-plan-fields.ts';

const ID = '["s1","t1"]';
const names = (off: string[] = []): FollowupNames => ({ sessionStays: () => false, project: (id) => (off.includes(id) ? null : `account:${id}`), projectIn: (name) => name.replace('account:', 'mine:'), noProjectStays: false, me: 'mac' });
const plan: FollowupPlan = {
  state: 'ready', at: 5, tracks: { t1: 0, t2: 1 }, names: { t2: 'Mail | and: more' },
  boxes: {
    b1: { id: 'b1', track: 't1', at: 0, name: 'Fix mail', by: 'session', project: 'p1', machines: ['m1', 'm2'], agent: 'codex', model: 'x', skip: ['k2'] },
    b2: { id: 'b2', track: 't2', at: 0.5, name: 'Ask them', by: 'factory', project: null, factory: 'f1' },
  },
  places: { k1: { box: 'b1', at: 0 }, 'wf~a|b/ü': { box: 'b2', at: 1 } }, picks: { k1: 'go', 'wf~a|b/ü': 'off' },
  needs: { k1: [{ key: 'wf~a|b/ü', why: 'Needs it', waived: true }] }, dates: { k1: '2027-01-12' },
  work: { b1: [{ id: 's9', kind: 'session', items: ['k1'], at: 7, machine: 'm1', state: 'refused', why: 'No room', over: true, troubleshoot: true }, { id: 'a1', kind: 'request', items: ['k1'], at: 8, state: 'started', asked: 'Which?', arrival: 'r9' }] },
  computers: ['m2', 'm3'], holds: { b1: 'It is asleep.' },
  orchestrators: { t1: { id: 'o1', at: 3, state: 'started' }, t2: { id: 'o2', at: 4, state: 'refused', why: 'No room.' } },
  checks: { s9: { n: 2, left: 1, state: 'asked' } },
  instructions: { text: 'Merge when green.', from: 'default' },
  policy: { orchestrators: 'track', combine: 'track', review: false, open: true, autopilot: true, merge: true, because: { merge: 'authority to merge' }, notes: ['Unclear.'], granted: 9 },
  combines: {
    c1: { id: 'c1', project: 'p1', track: 't1', by: 'user', at: 11, state: 'offered', machine: 'm1', parts: [{ session: 's9', items: ['k1'], branch: 'x/y', sha: 'abc', did: ['Fix mail'] }], left: [{ session: 's8', items: [], why: 'unchanged', settled: true }], why: 'It said so.', opened: true },
    c2: { id: 'c2', project: 'p1', track: null, by: 'kestrel', at: 12, state: 'blocked', parts: [], left: [], blocked: [{ session: 's7', items: ['k1'], why: 'It is asleep.' }] },
  },
};
const checklist = { title: 'Launch', items: [{ key: 'k1', text: 'One', checked: false }, { key: 'wf~a|b/ü', text: 'Two', checked: false }] };
const book = (p: FollowupPlan | null = plan): Fields => bookWithPlan(bookWithNew({}, ID, { session: null, turn: 't1', project: null, replyId: null, at: 1 }, checklist, 10), ID, null, p, 20);

describe('the plan in the followups book', () => {
  it('comes back whole through JSON, whatever is in a key', () => {
    expect(planOf(JSON.parse(JSON.stringify(book())), ID)).toEqual(plan);
  });

  it('never reads more authority than a stored policy says whole', () => {
    const field = Object.keys(book()).find((k) => k.endsWith('p:r:policy'))!;
    const read = (value: unknown) => planOf({ ...book(), [field]: [20, value] } as Fields, ID)!.policy;
    expect(read({ merge: true, autopilot: true })).toMatchObject({ open: false, autopilot: false, merge: false });
    expect(read({ open: 'yes', merge: 1 })).toMatchObject({ open: false, merge: false });
    expect(read('all of it')).toBeUndefined();
  });

  it('keeps the user’s own start of an item through any write of the plan, and before there is one', () => {
    const hold = { id: 'try', at: 15, session: 's7' };
    const other = { id: 'other:1', at: 16 };
    const early = bookWithByHand(bookWithByHand(book(null), ID, 'wf~a|b/ü', 'try', hold, 15), ID, 'wf~a|b/ü', 'other:1', other, 16);
    expect(byHandsOf(early, ID, 'wf~a|b/ü')).toEqual([hold, other]);
    expect(byHandsOf(early, ID, 'wf~a')).toEqual([]);
    const again = bookWithPlan(bookWithPlan(early, ID, null, plan, 20), ID, plan, { ...plan, state: 'reviewing', boxes: {}, places: {}, picks: {} }, 30);
    expect(planOf(again, ID)!.byHand).toEqual({ 'wf~a|b/ü': [hold, other] });
    for (const key of Object.keys(early).filter((k) => k.startsWith('f|'))) expect(followupOfField(key)).toBe(ID);
    const left = bookWithByHand(again, ID, 'wf~a|b/ü', 'try', null, 40);
    expect(planOf(left, ID)!.byHand).toEqual({ 'wf~a|b/ü': [other] });
    expect(planOf(bookWithByHand(left, ID, 'wf~a|b/ü', 'other:1', null, 50), ID)).not.toHaveProperty('byHand');
  });

  it('is filed under its followup by a Kestrel that does not know plans, and goes with it', () => {
    for (const key of Object.keys(book()).filter((k) => k.startsWith('f|'))) expect(followupOfField(key)).toBe(ID);
    expect(Object.keys(bookWithout(book(), new Set([ID])))).toEqual([]);
    expect(followupOf(book(), ID)!.followup.items).toHaveLength(2);
  });

  it('keeps both of two computers’ changes to different parts, and one place for an item both moved', () => {
    const base = book();
    const here = bookWithPlan(base, ID, plan, { ...plan, places: { ...plan.places, k1: { box: 'b2', at: 0 } }, picks: { ...plan.picks, 'wf~a|b/ü': 'on' } }, 30);
    const there = bookWithPlan(base, ID, plan, { ...plan, boxes: { ...plan.boxes, b1: { ...plan.boxes.b1!, name: 'Mail' } }, places: { ...plan.places, k1: { box: 'b1', at: 4 } } }, 31);
    for (const merged of [mergeFields([here, there]), mergeFields([there, here])]) {
      const read = planOf(merged, ID)!;
      expect(read.places.k1).toEqual({ box: 'b1', at: 4 });
      expect(read.boxes.b1!.name).toBe('Mail');
      expect(read.picks['wf~a|b/ü']).toBe('on');
      expect(read.needs).toEqual(plan.needs);
    }
  });

  it('keeps the plan’s computers from one computer and a box’s own from another, and lets either go back', () => {
    const base = book();
    const { machines: _own, ...following } = plan.boxes.b1!;
    const here = bookWithPlan(base, ID, plan, { ...plan, computers: ['m4'] }, 30);
    const there = bookWithPlan(base, ID, plan, { ...plan, boxes: { ...plan.boxes, b1: following, b2: { ...plan.boxes.b2!, by: 'session', machines: ['m9'] } }, holds: {} }, 31);
    for (const merged of [mergeFields([here, there]), mergeFields([there, here])]) {
      const read = planOf(merged, ID)!;
      expect(read.computers).toEqual(['m4']);
      expect(read.boxes.b1).not.toHaveProperty('machines');
      expect(read.boxes.b2!.machines).toEqual(['m9']);
      expect(read.holds ?? {}).toEqual({});
      expect(read.work.b1![0]!.machine).toBe('m1');
    }
    const { computers: _set, ...only } = plan;
    expect(planOf(bookWithPlan(base, ID, plan, only, 32), ID)).not.toHaveProperty('computers');
  });

  it('writes nothing when nothing changed, and clears what is gone', () => {
    const base = book();
    expect(bookWithPlan(base, ID, plan, structuredClone(plan), 40)).toBe(base);
    expect(planOf(bookWithPlan(base, ID, plan, { ...plan, dates: {} }, 40), ID)!.dates).toEqual({});
    expect(planOf(bookWithPlan(base, ID, plan, null, 40), ID)).toBeNull();
  });

  it('names a box’s project as the account does on the way out, and as this computer does on the way in', () => {
    const out = travelling(book(), names());
    expect(planOf(out, ID)!.boxes.b1!.project).toBe('account:p1');
    expect(planOf(arriving(out, names()), ID)!.boxes.b1!.project).toBe('mine:p1');
  });

  it('stays here with its followup when a box works in a project kept off, and is withdrawn from the account', () => {
    const out = travelling(book(), names(['p1']));
    expect(JSON.stringify(out)).not.toContain('Fix mail');
    expect(followupOf(out, ID)).toBeNull();
    expect(bookKept(book(), null, names(['p1']), 50)[withdrawnField(ID)]![1]).toBe('mac');
    // What was brought together in that project keeps it here too.
    const { combines: _combines, ...rest } = { ...plan, boxes: { b2: plan.boxes.b2! } };
    expect(followupOf(travelling(book({ ...plan, boxes: rest.boxes }), names(['p1'])), ID)).toBeNull();
    expect(followupOf(travelling(book(rest), names(['p1'])), ID)).not.toBeNull();
  });

  it('drops a part that is not what it should be, and keeps the rest', () => {
    const base = { ...book(), [`f|${ID}|p:b:bad`]: [99, { track: 1 }] as const, [`f|${ID}|p:s:k9`]: [99, 'maybe'] as const, [`f|${ID}|p:w:b2`]: [99, [{ id: 1 }]] as const };
    expect(planOf(base as Fields, ID)).toEqual({ ...plan, work: { ...plan.work, b2: [] } });
  });
});
