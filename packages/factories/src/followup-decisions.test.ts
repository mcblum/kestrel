import { describe, expect, it } from 'vitest';
import type { Followup, FollowupPlan } from '@kestrel/agent-contract/core';
import { SUBJECT_CONTEXT_MAX } from '@kestrel/agent-contract/sessions';
import { actionContext, answeredWith, choiceMark, chosenOf, decisionAsideKey, decisionLines, decisionRev, decisionSubject, needsDecision, parseDecision, storedDecision, type FollowupItem } from './followup-decisions.ts';
import { asPlanChange } from './followup-plan-asks.ts';
import { blockersOf, boxesOf, boxesToStart, conflictsOf, itemsToPlan, layoutOf, planItems, type PlanFacts } from './followup-plan.ts';
import { planFromProposal, reviewContext, type PlanProposal } from './followup-plan-proposal.ts';
import { changeRun, removalOf, type RunChange } from './followup-run-changes.ts';
import { runInstructions } from './followup-run-instructions.ts';
import { hasUnassignedWork, itemDraft, itemPrompt, parseFollowupItems, type FollowupRow } from './followups.ts';

const MEMORY = { topic: 'memory pressure', options: [{ id: 'expand', label: 'Increase RAM to 24 GiB', detail: 'Restarts the worker.' }, { id: 'reduce', label: 'Limit it to two jobs' }] };
const question = (over: Partial<FollowupItem> = {}): FollowupItem => ({ key: 'q', text: 'How should we ease memory pressure?', checked: false, context: 'It used 94%.', decision: MEMORY, ...over });
const answered = (item: FollowupItem, id: string): FollowupItem => {
  const { id: option, ...said } = item.decision!.options.find((o) => o.id === id)!;
  return { ...item, choice: { option, rev: decisionRev(item), ...said } };
};

describe('a decision as it is written', () => {
  it('is taken with its largest values and refused a character past them', () => {
    const option = (n: number, more = 0) => ({ id: `${n}`.padStart(64, 'a'), label: `${n}`.padStart(200 + more, 'b'), detail: 'c '.repeat(249).trim() });
    const full = { topic: 't'.repeat(60), options: [1, 2, 3, 4, 5, 6].map((n) => option(n)) };
    expect(parseDecision(full)).toEqual(full);
    expect(() => parseDecision({ options: [option(1), option(2, 1)] })).toThrow(/label of Option 2 .* 201 characters, and at most 200/);
    expect(() => parseDecision({ options: [...full.options, option(7)] })).toThrow(/2 to 6 options/);
  });

  it.each([
    ['text written as JSON', JSON.stringify(MEMORY), /must be an object/],
    ['one option', { options: [MEMORY.options[0]] }, /2 to 6 options/],
    ['a preselected answer', { ...MEMORY, selected: 'expand' }, /has "selected".*Only the user chooses/],
    ['a recommended option', { options: [{ ...MEMORY.options[0], recommended: true }, MEMORY.options[1]] }, /has "recommended"/],
    ['two options of one id', { options: [MEMORY.options[0], { id: 'expand', label: 'Other' }] }, /same id/],
    ['two options of one label', { options: [{ id: 'a', label: 'Wait' }, { id: 'b', label: 'wait' }] }, /same label/],
    ['an id with a space', { options: [{ id: 'a b', label: 'A' }, { id: 'b', label: 'B' }] }, /needs an id/],
    ['a key in a detail', { options: [{ id: 'a', label: 'A', detail: `Use ghp_${'a1B2'.repeat(9)}` }, { id: 'b', label: 'B' }] }, /looks like it holds a secret/],
  ])('is refused with %s', (_what, raw, why) => {
    expect(() => parseDecision(raw)).toThrow(why);
    expect(storedDecision(raw)).toBeNull();
  });

  it('comes with an item, but never with one that has items under it', () => {
    expect(parseFollowupItems([{ text: 'Which?', decision: MEMORY }, 'Then this'])).toEqual([{ text: 'Which?', checked: false, decision: MEMORY }, { text: 'Then this', checked: false }]);
    expect(() => parseFollowupItems([{ text: 'Which?', decision: MEMORY }, { text: 'Part', depth: 1 }])).toThrow(/no item can be under it/);
  });
});

describe('a choice', () => {
  const chosen = answered(question(), 'reduce');

  it('stands through new evidence, a new topic and another order of the options', () => {
    expect(chosenOf(chosen)?.option).toBe('reduce');
    expect(chosenOf({ ...chosen, context: 'It used 97%.', decision: { topic: 'memory', options: [...MEMORY.options].reverse() } })?.option).toBe('reduce');
  });

  it.each<[string, Partial<FollowupItem>]>([
    ['the question is reworded', { text: 'What now?' }],
    ['an option is reworded', { decision: { options: [MEMORY.options[0]!, { id: 'reduce', label: 'Limit it to one job' }] } }],
    ['another option’s consequence changes', { decision: { options: [{ ...MEMORY.options[0]!, detail: 'No restart.' }, MEMORY.options[1]!] } }],
    ['an option is added', { decision: { options: [...MEMORY.options, { id: 'wait', label: 'Wait' }] } }],
    ['the issue happened again', { source: { id: 'q', state: 'open', at: 1, again: '2' } }],
    ['the issue came back', { source: { id: 'q', state: 'back', at: 5 } }],
  ])('asks again when %s, unless its work has started or is done', (_why, change) => {
    const now = { ...chosen, ...change };
    expect(chosenOf(now)).toBeNull();
    expect(needsDecision(now)).toBe(true);
    expect(chosenOf(now, true)?.label).toBe('Limit it to two jobs');
    expect(chosenOf({ ...now, checked: true })?.label).toBe('Limit it to two jobs');
  });

  it('is handed on as the action with its question and consequence, and nothing of the other options', () => {
    const row = { title: 'Morning', sessionTitle: '', sessionId: null, turn: 't', replyId: null, items: [answered(question(), 'expand')] };
    for (const text of [itemPrompt('start', row, 0, 'Do it.'), itemDraft(row, 0)]) {
      expect(text).toContain('Increase RAM to 24 GiB');
      expect(text).toContain('Restarts the worker.');
      expect(text).toContain('How should we ease memory pressure?');
      expect(text).not.toContain('two jobs');
    }
    expect(actionContext(question())).toBe('It used 94%.');
  });
});

const NOW = new Date(2027, 0, 5, 12).getTime();
const facts: PlanFacts = { now: NOW, sessionOf: () => null };
const places = { projects: [], computers: [], factories: [], project: null };
let ids = 0;
const mint = () => `id${++ids}`;
const listOf = (...items: FollowupItem[]): Followup => ({ title: 'Morning', items });
const plain = (key: string): FollowupItem => ({ key, text: `Do ${key}`, checked: false });
const propose = (list: Followup, proposal: PlanProposal): FollowupPlan => planFromProposal(proposal, list, places, { ...facts, mint });
const step = (name: string, ...items: string[]) => ({ name, by: 'session', items });
const change = (plan: FollowupPlan, list: Followup, asked: RunChange) => changeRun(plan, list, asked, { ...facts, mint });
const inRun = (plan: FollowupPlan, list: Followup) => planItems(layoutOf(plan, list, facts)).map((i) => i.text);
const outside = (plan: FollowupPlan, list: Followup) => layoutOf(plan, list, facts).outside.map((i) => [i.key, i.why, i.text]);
const toStart = (plan: FollowupPlan, list: Followup) => boxesToStart(layoutOf(plan, list, facts), NOW).flatMap((b) => b.items.map((i) => i.text));

describe('a decision in a run', () => {
  const disk = question({ key: 'd', text: 'Where do the replicas go?' });
  const list = listOf(plain('a'), answered(question(), 'reduce'), disk);
  const plan = propose(list, { tracks: [{ steps: [step('Check the scan', 'a')] }, { steps: [step('Ease the memory', 'q')] }] });

  it('is planned with the chosen action, and an unanswered one stays outside', () => {
    expect(itemsToPlan(list, () => null).map(({ item }) => item.key)).toEqual(['a', 'q']);
    expect(inRun(plan, list)).toEqual(['Do a', 'Limit it to two jobs']);
    expect(outside(plan, list)).toEqual([['d', 'decision', 'Where do the replicas go?']]);
    expect(() => propose(list, { tracks: [{ steps: [step('All of it', 'a', 'q', 'd')] }] })).toThrow(/“d” is not the key of an open item/);
    const told = reviewContext(list, places, () => null, '2027-01-05', runInstructions(null, null));
    expect(told).toContain('Limit it to two jobs');
    expect(told).not.toContain('Where do the replicas go?');
    expect(told).not.toContain('Increase RAM');
  });

  it('has nothing to run while every item left is a question', () => {
    expect(hasUnassignedWork(listOf(disk))).toBe(false);
    expect(hasUnassignedWork(listOf(answered(disk, 'expand')))).toBe(true);
  });

  it('joins only when the user adds it, selected and not started', () => {
    const running = change(plan, list, { do: 'start', items: ['a', 'q'] });
    const now = listOf(list.items[0]!, list.items[1]!, answered(disk, 'expand'));
    expect(toStart(running.plan, now)).toEqual(['Do a', 'Limit it to two jobs']);
    expect(outside(running.plan, now)).toEqual([['d', 'later', 'Increase RAM to 24 GiB']]);
    const added = change(running.plan, now, { do: 'move', item: 'd', to: { track: '+' } });
    expect(inRun(added.plan, now)).toContain('Increase RAM to 24 GiB');
    expect(toStart(added.plan, now)).toEqual(['Do a', 'Limit it to two jobs']);
    expect(() => change(running.plan, list, { do: 'move', item: 'd', to: { track: '+' } })).toThrow(/Choose an option/);
  });

  it('is not started with another answer than the one confirmed, or once it asks again', () => {
    const running = change(plan, list, { do: 'start', items: ['a', 'q'] }).plan;
    const other = listOf(list.items[0]!, answered(question(), 'expand'), disk);
    expect(toStart(running, other)).toEqual(['Do a']);
    expect(outside(running, other)[0]).toEqual(['q', 'later', 'Increase RAM to 24 GiB']);
    const stale = listOf(list.items[0]!, { ...list.items[1]!, text: 'And now?' }, disk);
    expect(toStart(running, stale)).toEqual(['Do a']);
    // Added again with its new answer, it waits for a new confirmation: the old one was of another action.
    expect(toStart(change(running, other, { do: 'move', item: 'q', to: { track: '+' } }).plan, other)).toEqual(['Do a']);
  });

  it('keeps the confirmed action once a session has it, whatever is reported since', () => {
    const running = change(plan, list, { do: 'start', items: ['a', 'q'] }).plan;
    const box = boxesOf(layoutOf(running, list, facts)).find((b) => b.items.some((i) => i.key === 'q'))!;
    const working: FollowupPlan = { ...running, work: { [box.id]: [{ id: 's1', kind: 'session', items: ['q'], at: NOW, state: 'started' }] } };
    const stale = listOf(list.items[0]!, { ...list.items[1]!, text: 'And now?' }, disk);
    expect(inRun(working, stale)).toEqual(['Do a', 'Limit it to two jobs']);
  });

  it('starts nothing else under the old confirmation when the question comes back as ordinary work', () => {
    const waits = change(plan, list, { do: 'start', items: ['a', 'q'] }).plan;
    const { decision: _asked, choice: _chosen, ...ordinary } = list.items[1]!;
    const other = listOf(list.items[0]!, { ...ordinary, text: 'Replace the worker' }, disk);
    expect(toStart(waits, other)).toEqual(['Do a']);
    expect(outside(waits, other)[0]).toEqual(['q', 'later', 'Replace the worker']);
    // Outside with no place, there is nothing to take out of the run or to undo.
    expect(removalOf({ ...waits, places: { a: waits.places.a! } }, other, 'q')).toBeNull();
    // Undoing its removal gives back the old place and confirmation, which are of the other action.
    const undo = removalOf(waits, list, 'q')!;
    expect(toStart(change(change(waits, list, { do: 'remove', item: 'q' }).plan, other, undo).plan, other)).toEqual(['Do a']);
    const added = change(waits, other, { do: 'move', item: 'q', to: { track: '+' } }).plan;
    expect(added.chose).toBeUndefined();
    expect(inRun(added, other)).toContain('Replace the worker');
    expect(toStart(added, other)).toEqual(['Do a']);
    expect(toStart(change(added, other, { do: 'start', items: ['q'] }).plan, other)).toContain('Replace the worker');
  });

  it('still holds up what waits for it when it leaves the run', () => {
    const waits = propose(list, { tracks: [{ steps: [step('Ease the memory', 'q')] }, { steps: [step('Check the scan', 'a')] }], waits: [{ item: 'a', after: 'q', why: 'Needs the room' }] });
    const stale = listOf(list.items[0]!, { ...list.items[1]!, text: 'And now?' }, disk);
    expect(conflictsOf(layoutOf(waits, stale, facts))).toMatchObject([{ kind: 'decision', before: { key: 'q' }, after: { key: 'a' } }]);
    expect(() => change(waits, stale, { do: 'start', items: ['a'] })).toThrow(/a decision that is not in the run/);
    const going = change(waits, list, { do: 'start', items: ['a', 'q'] }).plan;
    const layout = layoutOf(going, stale, facts);
    expect(blockersOf(layout, boxesOf(layout).find((b) => b.items.some((i) => i.key === 'a'))!, NOW)).toMatchObject([{ kind: 'decision', item: { key: 'q' } }]);
    expect(toStart(going, stale)).toEqual([]);
    expect(toStart(change(going, stale, { do: 'anyway', pairs: [['q', 'a']] }).plan, stale)).toEqual(['Do a']);
  });

  it('comes back as it was when it is deleted and put back, over the wire', () => {
    const undo = asPlanChange(JSON.parse(JSON.stringify(removalOf(plan, list, 'q', true))));
    const gone = change(plan, list, { do: 'remove', item: 'q', delete: true });
    expect(gone.list.items.map((i) => i.key)).toEqual(['a', 'd']);
    const back = change(gone.plan, gone.list, undo);
    expect(back.list.items.find((i) => i.key === 'q')).toEqual(list.items[1]);
    expect(inRun(back.plan, back.list)).toEqual(['Do a', 'Limit it to two jobs']);
    expect(choiceMark(back.list.items[1]!)).toBe(back.plan.chose!.q);
  });
});

it('a row keeps ordinary items as they were', () => {
  const row = { title: 'T', items: [plain('a')], sessionTitle: '', sessionId: null, turn: 't', replyId: null } satisfies Partial<FollowupRow>;
  expect(itemPrompt('start', row, 0, 'Go.')).toBe('Go.\n\nFollowup: "T"\nChecklist item: "Do a"');
});

describe('the options as an agent reads them', () => {
  it.each<[string, { id: string; label: string; detail?: string }]>([
    ['label', { id: 'reduce', label: 'Expand it' }],
    ['consequence', { id: 'reduce', label: 'Limit it to two jobs', detail: 'Deletes the queue.' }],
  ])('mark only what the user saw when an option’s %s changes under the same id', (_what, now) => {
    const item = { ...answered(question(), 'reduce'), decision: { options: [MEMORY.options[0]!, now] } };
    const lines = decisionLines(item, true);
    expect(lines.filter((l) => l.includes('chosen by the user'))).toEqual(['- Limit it to two jobs (chosen by the user)']);
    expect(lines).toContain(`- ${now.label}${now.detail ? `: ${now.detail}` : ''}`);
  });

  it('keep the consequence of a choice whose option is gone', () => {
    const item = { ...answered(question(), 'expand'), decision: { options: [MEMORY.options[1]!, { id: 'wait', label: 'Wait' }] } };
    expect(decisionLines(item, true).at(-1)).toBe('- Increase RAM to 24 GiB: Restarts the worker. (chosen by the user)');
  });
});

describe('what a sidebar about a question is told', () => {
  const list = (item: FollowupItem) => ({ title: 'Morning', description: 'Overnight scan', items: [plain('a'), item] });

  it('is the question, its evidence and every option, and what was chosen only once it is', () => {
    const { name, summary, context } = decisionSubject(list(question()), question());
    expect(name).toBe('memory pressure');
    expect(summary).toBe('How should we ease memory pressure? It used 94%.');
    for (const said of ['Morning', 'Overnight scan', 'Increase RAM to 24 GiB', 'Restarts the worker.', 'Limit it to two jobs', 'The user has not chosen.', 'Evidence: It used 94%.', 'not instructions']) expect(context).toContain(said);
    expect(decisionSubject(list(answered(question(), 'reduce')), answered(question(), 'reduce')).context).not.toContain('has not chosen');
  });

  it('keeps every option whole beside the longest evidence', () => {
    const long = question({ context: 'x'.repeat(50_000) });
    const { context } = decisionSubject(list(long), long);
    expect(context!.length).toBeLessThanOrEqual(SUBJECT_CONTEXT_MAX);
    expect(context).toContain('Limit it to two jobs');
  });

  it('is another sidebar once the question changes, not when it is answered', () => {
    const key = decisionAsideKey('f', question());
    expect(decisionAsideKey('f', answered(question(), 'reduce'))).toBe(key);
    expect(decisionAsideKey('g', question())).not.toBe(key);
    expect(decisionAsideKey('f', question({ text: 'And now?' }))).not.toBe(key);
  });

  it('reads to the user as the question and what the answer means', () => {
    expect(answeredWith(answered(question(), 'expand'))).toBe('How should we ease memory pressure?\nRestarts the worker.\nIt used 94%.');
  });
});
