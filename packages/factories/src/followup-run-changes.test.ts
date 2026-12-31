// Changing a run while it is in progress: an item added, removed and put back, a track named; list and plan together.
import { describe, expect, it } from 'vitest';
import type { Followup } from '@kestrel/agent-contract/core';
import { asPlanAsk } from './followup-plan-asks.ts';
import { planFromProposal, reviewContext, type PlanProposal } from './followup-plan-proposal.ts';
import { boxesOf, boxesToStart, layoutOf, NEW_TRACK, planItems, trackName, type PlanFacts } from './followup-plan.ts';
import { boxPrompt, boxRequest } from './followup-plan-brief.ts';
import { NOTES_ARE_THE_USERS, type FollowupRow } from './followups.ts';
import { changeRun, removalOf, type RunChange, type RunState } from './followup-run-changes.ts';

const NOW = 1_800_000_000_000;
const facts: PlanFacts = { now: NOW, sessionOf: () => ({ status: 'working', archived: false }), project: 'p1' };
const step = (...items: string[]) => ({ name: `Work on ${items.join(' and ')}`, by: 'session', items });
const places = { projects: [{ id: 'p1', name: 'Shop' }], computers: [], factories: [], project: 'p1' };
const listed = (...keys: string[]): Followup => ({ title: 'Launch', runSessionId: 'run', items: keys.map((key) => ({ key, text: `Do ${key}`, checked: false, launchKey: `l-${key}` })) });
let n = 0;
const ctx = () => ({ ...facts, mint: () => `m${++n}` });
const run = (list: Followup, proposal: PlanProposal): RunState => ({ list, plan: planFromProposal(proposal, list, places, ctx()) });
const small = (): RunState => run(listed('a', 'b', 'c'), { tracks: [{ steps: [step('a'), step('b')] }, { steps: [step('c')] }], waits: [{ item: 'c', after: 'b', why: 'Reads it' }] });
const change = (s: RunState, asked: RunChange): RunState => changeRun(s.plan, s.list, asked, ctx());
const layout = (s: RunState) => layoutOf(s.plan, s.list, facts);
const shape = (s: RunState) => layout(s).tracks.map((t) => t.boxes.map((b) => b.items.map((i) => i.key).join('+')));
const trackOf = (s: RunState, key: string) => layout(s).tracks.find((t) => t.boxes.some((b) => b.items.some((i) => i.key === key)))!;
const pickOf = (s: RunState, key: string) => planItems(layout(s)).find((i) => i.key === key)!.pick;
const confirmed = (s: RunState): RunState => change(s, { do: 'start', items: planItems(layout(s)).filter((i) => i.pick === 'on').map((i) => i.key) });
const begun = (s: RunState, key: string): RunState => {
  const box = boxesOf(layout(s)).find((b) => b.items.some((i) => i.key === key))!;
  return { ...s, plan: { ...s.plan, work: { ...s.plan.work, [box.id]: [{ id: `s-${key}`, kind: 'session', items: box.items.map((i) => i.key), at: NOW, state: 'started' }] } } };
};
const checked = (s: RunState, key: string): RunState => ({ ...s, list: { ...s.list, items: s.list.items.map((i) => (i.key === key ? { ...i, checked: true } : i)) } });
const NEW = 'new-item-1';

describe('the user’s notes on an item of a run', () => {
  const noted = (): RunState => { const s = small(); return { ...s, list: { ...s.list, items: s.list.items.map((i) => (i.key === 'a' ? { ...i, context: 'Evidence', notes: 'Leave it', source: { id: 'a', state: 'open', at: 1 } } : i)) } }; };
  const row = (s: RunState) => ({ ...s.list, id: 'f', turn: 't', at: 0, sessionId: null, sessionTitle: '', projectId: 'p1', archived: false, replyId: null }) as FollowupRow;

  it('go to whoever does the work and to the review, apart from the evidence', () => {
    const s = noted();
    const items = planItems(layout(s)).filter((i) => i.key !== 'c');
    const box = { name: 'Part' };
    const one = boxPrompt(row(s), box, items.slice(0, 1), { earlier: [], before: null });
    expect(one).toContain('Evidence');
    expect(one).toMatch(/own notes on this item: "Leave it"/);
    const both = boxPrompt(row(s), box, items, { earlier: [], before: null });
    expect(both).toContain('"context":"Evidence","notes":"Leave it"');
    expect(both).toContain(NOTES_ARE_THE_USERS);
    expect(boxRequest(row(s), box, items)).toMatch(/Evidence\n {2}The user’s own notes on this item: Leave it/);
    expect(reviewContext(s.list, places, facts.sessionOf, '2026-12-31', { text: '', from: 'built-in' })).toContain('"notes":"Leave it"');
  });

  it('are there again when a deleted item is put back', () => {
    const s = noted();
    const undo = removalOf(s.plan, s.list, 'a', true);
    const ask = asPlanAsk(JSON.parse(JSON.stringify(undo))) as RunChange;
    const back = change(change(s, { do: 'remove', item: 'a', delete: true }), ask);
    expect(back.list.items.find((i) => i.key === 'a')).toMatchObject({ context: 'Evidence', notes: 'Leave it' });
  });
});

describe('adding an item during a run', () => {
  it('gives it a step of its own after what has started, which waits for the user', () => {
    const going = begun(confirmed(small()), 'a');
    const next = change(going, { do: 'add', key: NEW, text: ' Check the logs ', context: 'On the server', to: { track: trackOf(going, 'a').id } });
    expect(shape(next)).toEqual([['a', 'b', NEW], ['c']]);
    expect(next.list.items.at(-1)).toMatchObject({ key: NEW, text: 'Check the logs', context: 'On the server', checked: false, launchKey: expect.any(String) });
    expect(boxesOf(layout(next)).find((b) => b.items[0]!.key === NEW)).toMatchObject({ name: 'Check the logs', by: 'session', project: 'p1', work: [] });
    expect(pickOf(next, NEW)).toBe('on');
    const done = checked(checked(next, 'a'), 'b');
    expect(boxesToStart(layout(done), NOW).some((b) => b.items[0]!.key === NEW)).toBe(false);
    expect(boxesToStart(layout(confirmed(done)), NOW).some((b) => b.items[0]!.key === NEW)).toBe(true);
  });

  it('goes to a new track, to the track of items added elsewhere, or before a step that has not started', () => {
    expect(shape(change(small(), { do: 'add', key: NEW, text: 'X', to: { track: '+' } }))).toEqual([['a', 'b'], ['c'], [NEW]]);
    const s = small();
    const b = boxesOf(layout(s))[1]!.id;
    expect(shape(change(s, { do: 'add', key: NEW, text: 'X', to: { track: trackOf(s, 'a').id, before: b } }))[0]).toEqual(['a', NEW, 'b']);
    const loose = { ...s, list: { ...s.list, items: [...s.list.items, { key: 'z', text: 'Z', checked: false }] } };
    expect(shape(change(loose, { do: 'add', key: NEW, text: 'X', to: { track: NEW_TRACK } }))).toEqual([['a', 'b'], ['c'], ['z', NEW]]);
    const going = begun(confirmed(s), 'a');
    expect(() => change(going, { do: 'add', key: NEW, text: 'X', to: { track: trackOf(s, 'a').id, before: boxesOf(layout(s))[0]!.id } })).toThrow(/has started/);
  });

  it('is made once when it is asked twice, and refuses a key another item has, empty words and an unknown track', () => {
    const add = { do: 'add', key: NEW, text: 'X', to: { track: '+' } } as const;
    const once = change(small(), add);
    expect(change(once, add)).toEqual(once);
    expect(() => change(once, { ...add, text: 'Y' })).toThrow(/already/);
    expect(() => change(small(), { ...add, text: ' ' })).toThrow(/500 characters/);
    expect(() => change(small(), { ...add, to: { track: 'nowhere' } })).toThrow(/plan changed/);
  });
});

describe('taking an item out of a run', () => {
  const laterOf = (s: RunState) => layout(s).outside.filter((o) => o.why === 'later').map((o) => o.key);

  it('leaves it on the list for later, also once it was confirmed, and what waited for it waits no more', () => {
    const s = confirmed(small());
    const next = change(s, { do: 'remove', item: 'b' });
    expect(next.list).toBe(s.list);
    expect(shape(next)).toEqual([['a'], ['c']]);
    expect(laterOf(next)).toEqual(['b']);
    expect(next.plan.needs.c).toEqual([]);
    expect(boxesToStart(layout(next), NOW).map((b) => b.items[0]!.key)).toEqual(['a', 'c']);
    expect(change(next, { do: 'remove', item: 'b' })).toEqual(next);
    // One added to the list since is still a new one, not one the user put off.
    const more = { ...next, list: { ...next.list, items: [...next.list.items, { key: 'z', text: 'Z', checked: false }] } };
    expect([shape(more).at(-1), laterOf(more)]).toEqual([['z'], ['b']]);
    expect(laterOf(change(more, { do: 'remove', item: 'z' }))).toEqual(['b', 'z']);
  });

  it('says what it frees, and Undo puts back its place, its waits and its pick', () => {
    const s = confirmed(run(listed('a', 'b', 'c'), { tracks: [{ steps: [step('a', 'b')] }, { steps: [step('c')] }], waits: [{ item: 'c', after: 'a', why: 'Reads it' }, { item: 'b', after: 'a', why: 'Order' }], dates: [{ item: 'c', not_before: '2027-03-01' }] }));
    for (const key of ['a', 'b', 'c']) {
      const undo = removalOf(s.plan, s.list, key)!;
      if (key === 'a') expect(undo.waited.map((w) => w.item).sort()).toEqual(['b', 'c']);
      const back = change(change(s, { do: 'remove', item: key }), asPlanAsk(JSON.parse(JSON.stringify(undo))) as RunChange);
      expect(layout(back)).toEqual(layout(s));
      expect(change(back, undo)).toEqual(back);
    }
    const loose = { ...s, list: { ...s.list, items: [...s.list.items, { key: 'z', text: 'Z', checked: false }] } };
    expect(layout(change(change(loose, { do: 'remove', item: 'z' }), removalOf(loose.plan, loose.list, 'z')!))).toEqual(layout(loose));
  });

  it('puts it in again where the user moves it, with what it waits for, selected and not started', () => {
    const s = confirmed(run(listed('a', 'b', 'c'), { tracks: [{ steps: [step('a')] }, { steps: [step('b')] }, { steps: [step('c')] }], waits: [{ item: 'b', after: 'a', why: 'x' }] }));
    const out = change(s, { do: 'remove', item: 'b' });
    const back = change(out, { do: 'move', item: 'b', to: { track: trackOf(s, 'c').id } });
    expect(shape(back)).toEqual([['a'], ['c', 'b']]);
    expect(boxesOf(layout(back)).at(-1)!.name).toBe('Do b');
    expect([pickOf(back, 'b'), back.plan.needs.b]).toEqual(['on', [{ key: 'a', why: 'x' }]]);
    expect(shape(change(out, { do: 'move', item: 'b', to: { box: boxesOf(layout(s))[2]!.id } }))).toEqual([['a'], ['c+b']]);
  });

  it('refuses work that has started, is done, or is a session of its own', () => {
    const going = begun(confirmed(small()), 'a');
    expect(() => change(going, { do: 'remove', item: 'a' })).toThrow(/“Do a” has started/);
    expect(() => change(checked(small(), 'a'), { do: 'remove', item: 'a' })).toThrow(/is done/);
    const own = small();
    const held = { ...own, plan: { ...own.plan, byHand: { a: [{ id: 'x', at: NOW }] } } };
    expect(() => change(held, { do: 'remove', item: 'a' })).toThrow(/session of its own/);
    expect(() => change(small(), { do: 'remove', item: 'zz' })).toThrow(/plan changed/);
    expect(() => change(small(), { ...removalOf(small().plan, small().list, 'a')!, item: 'zz' })).toThrow(/plan changed/);
  });

  it('puts an item back in a step of its own when its step has started since, and selected only when its order no longer works', () => {
    const s = confirmed(run(listed('a', 'b', 'c'), { tracks: [{ steps: [step('a', 'b'), step('c')] }] }));
    const undo = removalOf(s.plan, s.list, 'b')!;
    const back = change(begun(change(s, { do: 'remove', item: 'b' }), 'a'), undo);
    expect(shape(back)).toEqual([['a', 'c', 'b']]);
    // Put back below what waits for it, it can never be done first.
    const two = confirmed(run(listed('a', 'b'), { tracks: [{ steps: [step('a'), step('b')] }], waits: [{ item: 'b', after: 'a', why: 'x' }] }));
    const lost = { ...removalOf(two.plan, two.list, 'a')!, place: { box: boxesOf(layout(two))[1]!.id, at: 9 } };
    expect(pickOf(change(change(two, { do: 'remove', item: 'a' }), lost), 'a')).toBe('on');
  });

  it('leaves alone what was done or given to a session before Undo', () => {
    const s = confirmed(small());
    const out = checked(change(s, { do: 'remove', item: 'b' }), 'b');
    expect(change(out, removalOf(s.plan, s.list, 'b')!)).toEqual(out);
  });
});

describe('deleting an item from a run and its list', () => {
  const gone = (s: RunState, item: string) => change(s, { do: 'remove', item, delete: true });
  const keyless = (l: Followup) => l.items.map(({ launchKey: _launch, ...i }) => i);

  it('takes it off both, frees what waited for it, and Undo puts everything back', () => {
    const s = confirmed(run(listed('a', 'b', 'c'), { tracks: [{ steps: [step('a', 'b')] }, { steps: [step('c')] }], waits: [{ item: 'c', after: 'a', why: 'Reads it' }, { item: 'b', after: 'a', why: 'Order' }], dates: [{ item: 'c', not_before: '2027-03-01' }] }));
    for (const key of ['a', 'b', 'c']) {
      const undo = removalOf(s.plan, s.list, key, true)!;
      const next = gone(s, key);
      expect(next.list.items.some((i) => i.key === key)).toBe(false);
      expect(JSON.stringify([next.plan.places, next.plan.picks, next.plan.needs, next.plan.dates])).not.toContain(`"${key}"`);
      expect(gone(next, key)).toEqual(next);
      const back = change(next, asPlanAsk(JSON.parse(JSON.stringify(undo))) as RunChange);
      expect(keyless(back.list)).toEqual(keyless(s.list));
      expect(layout(back)).toEqual(layout(s));
      expect(change(back, undo)).toEqual(back);
    }
  });

  it('deletes one left for later, which Undo leaves for later again', () => {
    const out = change(small(), { do: 'remove', item: 'b' });
    const back = change(gone(out, 'b'), asPlanAsk({ ...removalOf(out.plan, out.list, 'b', true)! }) as RunChange);
    expect(layout(back)).toEqual(layout(out));
    expect(removalOf(out.plan, out.list, 'b')).toBeNull();
  });

  it('refuses started and finished work, and the last item', () => {
    expect(() => gone(begun(confirmed(small()), 'a'), 'a')).toThrow(/has started/);
    expect(() => gone(checked(small(), 'a'), 'a')).toThrow(/is done/);
    expect(() => gone(run(listed('a'), { tracks: [{ steps: [step('a')] }] }), 'a')).toThrow(/at least one item/);
  });

  it('takes a heading with its last item, so the heading does not become work, and puts both back', () => {
    const list: Followup = { ...listed('h', 'a', 'b'), items: listed('h', 'a', 'b').items.map((i) => (i.key === 'a' ? { ...i, depth: 1 } : i)) };
    const s = run(list, { tracks: [{ steps: [step('a')] }, { steps: [step('b')] }] });
    const undo = removalOf(s.plan, s.list, 'a', true)!;
    expect(gone(s, 'a').list.items.map((i) => i.key)).toEqual(['b']);
    const back = change(gone(s, 'a'), undo);
    expect(shape(back)).toEqual(shape(s));
    expect(back.list.items.map((i) => [i.key, i.depth ?? 0])).toEqual([['h', 0], ['a', 1], ['b', 0]]);
  });

  it('remembers a deleted item of a list a workflow keeps, until it is put back', () => {
    const s = small();
    const kept: RunState = { ...s, list: { ...s.list, source: { title: 'Launch' }, items: s.list.items.map((i) => ({ ...i, source: { id: `r-${i.key}`, state: 'open', at: 1 } })) } };
    const next = gone(kept, 'b');
    expect(next.list.source!.removed).toEqual([{ id: 'r-b' }]);
    const back = change(next, asPlanAsk({ ...removalOf(kept.plan, kept.list, 'b', true)! }) as RunChange);
    expect(back.list.source!.removed ?? []).toEqual([]);
    expect(back.list.items[1]!.source).toEqual({ id: 'r-b', state: 'open', at: 1 });
  });
});

describe('adding a track with its items', () => {
  const asked = (more: object = {}) => ({ do: 'add-track' as const, name: ' Launch mail ', items: [{ key: 'new-item-1', text: 'Write it' }, { key: 'new-item-2', text: 'Send it', context: 'On Monday' }], ...more });

  it('puts them in one step in that order, in a named track, and starts none before the user confirms', () => {
    const next = change(begun(confirmed(small()), 'a'), asPlanAsk(asked()) as RunChange);
    expect(shape(next)).toEqual([['a', 'b'], ['c'], ['new-item-1+new-item-2']]);
    expect(boxesOf(layout(next)).at(-1)).toMatchObject({ name: 'Launch mail', project: 'p1', by: 'session' });
    expect(trackName(layout(next).tracks[2]!)).toBe('Launch mail');
    expect(next.list.items.slice(-2).map((i) => [i.text, i.context])).toEqual([['Write it', undefined], ['Send it', 'On Monday']]);
    expect(boxesToStart(layout(next), NOW).some((b) => b.items[0]!.key.startsWith('new'))).toBe(false);
    expect(change(next, asked())).toEqual(next);
  });

  it('names its step and its project, and gives every item a step only when asked to', () => {
    expect(boxesOf(layout(change(small(), asPlanAsk(asked({ project: 'p2', step: 'Mail it' })) as RunChange))).at(-1)).toMatchObject({ name: 'Mail it', project: 'p2' });
    expect(boxesOf(layout(change(small(), asked({ project: null })))).at(-1)!.project).toBeNull();
    const each = change(small(), asPlanAsk(asked({ each: true, project: 'p2' })) as RunChange);
    expect(shape(each).at(-1)).toEqual(['new-item-1', 'new-item-2']);
    expect(boxesOf(layout(each)).slice(-2).map((b) => [b.name, b.project])).toEqual([['Write it', 'p2'], ['Send it', 'p2']]);
    const one = change(small(), asPlanAsk({ do: 'add', key: NEW, text: 'X', project: 'p2', step: 'Extra', to: { track: '+' } }) as RunChange);
    expect(boxesOf(layout(one)).at(-1)).toMatchObject({ name: 'Extra', project: 'p2' });
  });

  it('confirms exactly its own items in the same change, and adds nothing when they cannot start', () => {
    const s = change(small(), { do: 'pick', items: ['c'], on: false });
    const next = change(s, asPlanAsk(asked({ start: true })) as RunChange);
    expect(['a', 'b', 'c', 'new-item-1', 'new-item-2'].map((key) => pickOf(next, key))).toEqual(['on', 'on', 'off', 'go', 'go']);
    expect(change(next, asked({ start: true }))).toEqual(next);
    expect(() => changeRun(s.plan, s.list, asked({ start: true }), { ...ctx(), canTake: () => false })).toThrow(/Nothing was added/);
    const skipped = change(small(), { do: 'pick', items: ['b'], on: false });
    expect(() => change(skipped, { do: 'add', key: NEW, text: 'X', start: true, to: { track: trackOf(skipped, 'a').id } })).toThrow(/Nothing was added/);
  });

  it('is saved whole or not at all', () => {
    const s = change(small(), { do: 'add', key: 'new-item-2', text: 'Send it', to: { track: '+' } });
    expect(() => change(s, asked())).toThrow(/already/);
    expect(() => change(small(), asked({ items: [{ key: 'new-item-1', text: 'Fine' }, { key: 'new-item-2', text: ' ' }] }))).toThrow(/500 characters/);
    expect(() => change(small(), asked({ items: [{ key: 'new-item-1', text: 'x' }, { key: 'new-item-1', text: 'y' }] }))).toThrow(/same key/);
    expect(() => change(small(), asked({ items: [] }))).toThrow(/1–100 items/);
    expect(() => change(small(), asked({ name: ' ' }))).toThrow(/Name the track/);
    expect(() => change(small(), asked({ name: 'x'.repeat(81) }))).toThrow(/80 characters/);
  });
});

describe('a track’s name', () => {
  it('is proposed by the review, changed and cleared by the user, and reads as its number without one', () => {
    const s = run(listed('a', 'b'), { tracks: [{ name: 'Payments', steps: [step('a')] }, { steps: [step('b')] }] });
    expect(layout(s).tracks.map(trackName)).toEqual(['Payments', 'Track 2']);
    const id = layout(s).tracks[1]!.id;
    const named = change(s, { do: 'track', track: id, name: ' Mail ' });
    expect(layout(named).tracks.map(trackName)).toEqual(['Payments', 'Mail']);
    expect(layout(change(named, { do: 'track', track: id, name: null })).tracks.map(trackName)).toEqual(['Payments', 'Track 2']);
    expect(() => change(s, { do: 'track', track: id, name: 'x'.repeat(81) })).toThrow(/80 characters/);
    expect(() => change(s, { do: 'track', track: 'gone', name: 'x' })).toThrow(/plan changed/);
  });

  it('is refused from a review when it says nothing, repeats or holds a secret', () => {
    const named = (...names: string[]) => () => run(listed('a', 'b'), { tracks: names.map((name, i) => ({ name, steps: [step(['a', 'b'][i]!)] })) });
    expect(named('Track 1', 'Mail')).toThrow(/Track 1 needs a name/);
    expect(named('Mail', 'mail')).toThrow(/Two tracks are named/);
    expect(named(`ghp_${'a1B2'.repeat(9)}`, 'Mail')).toThrow(/secret/);
  });
});

it('reads only the fields a change may have', () => {
  expect(asPlanAsk({ do: 'add', key: NEW, text: 'X', to: { track: '+', box: 'b' }, pick: 'go' })).toEqual({ do: 'add', key: NEW, text: 'X', to: { track: '+' } });
  expect(asPlanAsk({ do: 'remove', item: 'a', force: true })).toEqual({ do: 'remove', item: 'a' });
  expect(asPlanAsk({ do: 'remove', item: 'a', delete: 'yes' })).toEqual({ do: 'remove', item: 'a' });
  for (const wrong of [{ do: 'add', key: 'x', text: 'X', to: { track: '+' } }, { do: 'add', key: NEW, to: { track: '+' } }, { do: 'track', track: 't' }, { do: 'restore', pick: 'go', waited: [], skipped: [] }, { do: 'restore', item: 'a', pick: 'started', waited: [], skipped: [] }, { do: 'restore', item: 'a', pick: 'go', waited: [], skipped: [], deleted: { rows: [], needs: [] } }]) expect(() => asPlanAsk(wrong)).toThrow(/not a change to a plan/);
});
