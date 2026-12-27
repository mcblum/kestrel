import { describe, expect, it } from 'vitest';
import { boxPrompt, layoutOf, planFromProposal, policyFromReview, reviewContext, runInstructions, type FollowupRow } from '@kestrel/factories';
import { scriptedBox, scriptedPlan, scriptedTrack } from './scripted-plan.ts';

const row = { id: '["s","t"]', turn: 't', at: 1, sessionId: 's', sessionTitle: '', projectId: null, archived: false, replyId: null, title: 'Release',
  items: ['Write the notes', 'Build it', 'Approve the build', 'Leave open: ask them', 'Tidy the folder'].map((text, i) => ({ text, key: `k${i}`, checked: false })) } as FollowupRow;
const places = { projects: [], computers: [], factories: [], project: null };
const facts = { sessionOf: () => null, now: 1 };

describe('the scripted agent on a followup’s run', () => {
  it('proposes a plan the real rules take, and checks off what the real prompt gave it', () => {
    const plan = planFromProposal(scriptedPlan(`Review it.\n\n${reviewContext(row, places, () => null, '2027-01-01', runInstructions(null, null))}`), row, places, { ...facts, mint: (() => { let n = 0; return () => `id${++n}`; })() });
    const [first, , last] = layoutOf(plan, row, facts).tracks.flatMap((t) => t.boxes);
    expect(first!.items.map((i) => i.index)).toEqual([0, 1]);
    const prompt = (box: typeof first) => boxPrompt(row, box!, box!.items, { earlier: [], before: null });
    expect(scriptedBox(prompt(first))).toEqual({ followup: row.id, items: ['k0', 'k1'] });
    expect(scriptedBox(prompt(last))).toEqual({ followup: row.id, items: [] });
    expect(scriptedBox(boxPrompt(row, last!, last!.items.slice(1), { earlier: [], before: null }))).toEqual({ followup: row.id, items: ['k4'] });
    expect([scriptedPlan('hello'), scriptedBox('hello')]).toEqual([null, null]);
  });

  it('quotes what the instructions allow, so the real rules grant it, and takes a refusal for one', () => {
    const policyOf = (words: string) => {
      const said = runInstructions(words, null);
      return policyFromReview(scriptedPlan(`Review it.\n\n${reviewContext(row, places, () => null, '2027-01-01', said)}`)!.policy, said);
    };
    const all = policyOf('One orchestrator for each track. Open the pull request yourself. Turn on Autopilot. When it is green, merge it.');
    expect([all.orchestrators, all.open, all.autopilot, all.merge, all.because?.merge]).toEqual(['track', true, true, true, 'When it is green, merge it']);
    const none = policyOf('Do not open the pull request. Maybe Autopilot later, ask me.');
    expect([none.orchestrators, none.open, none.autopilot, none.merge, none.notes]).toEqual(['run', false, false, false, ['“Maybe” was taken as no.']]);
  });

  it('reads the track it is asked for', () => {
    expect(scriptedTrack('Add a track called “Refunds”:\n- Retry them\n- Test one')).toEqual({ name: 'Refunds', items: [{ text: 'Retry them' }, { text: 'Test one' }] });
    expect(scriptedTrack('Please add a track.')).toBeNull();
  });
});
