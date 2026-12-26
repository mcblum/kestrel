import { describe, expect, it } from 'vitest';
import { boxPrompt, layoutOf, planFromProposal, reviewContext, type FollowupRow } from '@kestrel/factories';
import { scriptedBox, scriptedPlan } from './scripted-plan.ts';

const row = { id: '["s","t"]', turn: 't', at: 1, sessionId: 's', sessionTitle: '', projectId: null, archived: false, replyId: null, title: 'Release',
  items: ['Write the notes', 'Build it', 'Approve the build', 'Leave open: ask them', 'Tidy the folder'].map((text, i) => ({ text, key: `k${i}`, checked: false })) } as FollowupRow;
const places = { projects: [], computers: [], factories: [], project: null };
const facts = { sessionOf: () => null, now: 1 };

describe('the scripted agent on a followup’s run', () => {
  it('proposes a plan the real rules take, and checks off what the real prompt gave it', () => {
    const plan = planFromProposal(scriptedPlan(`Review it.\n\n${reviewContext(row, places, () => null, '2027-01-01')}`), row, places, { ...facts, mint: (() => { let n = 0; return () => `id${++n}`; })() });
    const [first, , last] = layoutOf(plan, row, facts).tracks.flatMap((t) => t.boxes);
    expect(first!.items.map((i) => i.index)).toEqual([0, 1]);
    const prompt = (box: typeof first) => boxPrompt(row, box!, box!.items, { earlier: [], before: null });
    expect(scriptedBox(prompt(first))).toEqual({ followup: row.id, items: [0, 1] });
    expect(scriptedBox(prompt(last))).toEqual({ followup: row.id, items: [] });
    expect(scriptedBox(boxPrompt(row, last!, last!.items.slice(1), { earlier: [], before: null }))).toEqual({ followup: row.id, items: [4] });
    expect([scriptedPlan('hello'), scriptedBox('hello')]).toEqual([null, null]);
  });
});
