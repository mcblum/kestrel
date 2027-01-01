// What a followup's run says of itself, how a change of its list is shown before it is answered, and what adding work asks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FollowupPlan, PlanBox, SessionView } from '@kestrel/agent-contract/core';
import { changeRun, layoutOf, needsOf, removalOf, type FollowupRow, type PlanSession } from '@kestrel/factories';
import { addStep, addTrack, workOf } from '../src/followups/plan/run-changes.ts';
import { answeredStep, hasArrived, isSettled, withPending, type PendingChange, type Row, type Step } from '../src/followups/plan/run-pending.ts';
import { needPlace, needWords, placeOfSession, repliesTo, runLedBy, runLine, runNow, runOfSession, stepStands, withReply, type RunReply } from '../src/followups/plan/run-words.ts';

const box = (id: string, track: string, at: number): PlanBox => ({ id, track, at, name: `Box ${id}`, by: 'session', project: 'p1' });
const session = (status: PlanSession['status'], asks: NonNullable<PlanSession['has']>['asks'] = []): PlanSession => ({ status, archived: false, has: { asks, reply: null, project: 'p1', requests: [] } });
const sessions: Record<string, PlanSession> = { lead: session('done'), s1: session('needs-you', [{ type: 'input', id: 'q1' }]), s3: session('working') };
const facts = { now: 10, project: 'p1', sessionOf: (id: string) => sessions[id] ?? null };
const plan: FollowupPlan = {
  state: 'ready', at: 0, tracks: { t1: 0, t2: 1 }, names: { t2: 'Mail' }, boxes: { one: box('one', 't1', 0), two: box('two', 't1', 1), three: box('three', 't2', 0) },
  places: { a: { box: 'one', at: 0 }, b: { box: 'two', at: 0 }, c: { box: 'three', at: 0 } }, picks: { a: 'go', b: 'go', c: 'go' }, needs: {}, dates: {},
  work: { one: [{ id: 's1', kind: 'session', items: ['a'], at: 1, state: 'started' }], three: [{ id: 's3', kind: 'session', items: ['c'], at: 1, state: 'started' }] },
};
const row = { id: 'f1', turn: 'f1', title: 'Checkout', runSessionId: 'lead', projectId: 'p1', plan, items: ['a', 'b', 'c'].map((key) => ({ key, text: `Do ${key}`, checked: key === 'a' })) } as unknown as Row;
const drawn = (r: Row) => layoutOf(r.plan, r, facts).tracks.map((t) => t.boxes.map((b) => b.items.map((i) => i.key).join('')).join(' ')).join(' | ');

test('a step whose items are all checked still needs the user while its worker asks, and the page counts it once', () => {
  const layout = layoutOf(plan, row, facts);
  const needs = needsOf(plan, row, facts);
  const stands = stepStands(layout, needs, facts);
  assert.deepEqual([...stands.values()], ['needs', 'room', 'working']);
  assert.equal(runLine(layout, stands), '1 of 3 items checked · 2 tracks · 1 working');
  assert.deepEqual(needPlace(layout, needs.needs[0]!, 'lead'), { track: 'Track 1', items: '#1 Do a' });
  assert.deepEqual(needPlace(layout, { track: null, items: [], session: 'lead' }, 'lead'), { track: 'Orchestrator', items: '' });
  assert.equal(needWords(3), '3 need you');
});

test('the panel says only what is known: who works, what waits, and that nothing needs the user', () => {
  const layout = layoutOf(plan, row, facts);
  const says = (stands: [string, Parameters<typeof runNow>[1] extends ReadonlyMap<string, infer S> ? S : never][], needs = 0) => runNow(layout, new Map(stands), needs);
  assert.deepEqual(says([['one', 'done'], ['two', 'waiting'], ['three', 'working']]), { title: '“Box three” is working.', line: 'Nothing needs you right now. 1 step starts when the work before it is done.' });
  assert.equal(says([['one', 'working'], ['two', 'working'], ['three', 'working']]).title, '“Box one”, “Box two” and “Box three” are working.');
  assert.equal(says([['one', 'done'], ['two', 'room'], ['three', 'room']]).title, '2 steps wait for a free session.');
  assert.deepEqual(says([['one', 'needs'], ['two', 'stopped'], ['three', 'done']], 2), { title: '2 things need you.', line: 'Nothing is working right now.' });
  assert.deepEqual(says([['one', 'needs'], ['two', 'waiting'], ['three', 'working']], 1), { title: '1 thing needs you.', line: '“Box three” is working. 1 step starts when the work before it is done.' });
  const all = { ...row, items: row.items.map((i) => ({ ...i, checked: true })) };
  assert.equal(runNow(layoutOf(plan, all, facts), new Map(), 0).title, 'Every item is checked.');
});

test('only words with no card of their own are written back to, and not in a session that is archived or gone', () => {
  const at = { track: 't1', step: 'one', items: ['a'], session: 's1', reply: null };
  const known = (archived: boolean) => ({ ...facts, sessionOf: () => ({ ...session('done'), archived }) });
  assert.equal(repliesTo({ ...at, kind: 'open' }, known(false)), 's1');
  assert.equal(repliesTo({ ...at, kind: 'asks', ask: { type: 'waiting' }, done: false }, known(false)), 's1');
  assert.equal(repliesTo({ ...at, kind: 'asks', ask: { type: 'input', id: 'q1' }, done: false }, known(false)), null);
  assert.equal(repliesTo({ ...at, kind: 'open' }, known(true)), null);
  assert.equal(repliesTo({ ...at, kind: 'open' }, { ...facts, sessionOf: () => null }), null);
  assert.equal(repliesTo({ ...at, session: null, kind: 'open' }, known(false)), null);
});

test('a session written back to counts as working until it is heard of again, and then stands as it says', () => {
  const view = { id: 's9', state: 'done', updatedAt: 9, lastActivityAt: 5 } as unknown as SessionView;
  const reply: RunReply = { text: 'Yes', stage: 'sent', from: 'panel', since: 5 };
  const idle = session('done');
  assert.equal(withReply(idle, view, undefined), idle);
  assert.equal(withReply(idle, view, reply).status, 'working');
  // Renamed meanwhile: it has still not answered.
  assert.equal(withReply(idle, { ...view, updatedAt: 20 }, reply).status, 'working');
  assert.equal(withReply(idle, { ...view, lastActivityAt: 6 }, reply), idle);
});

test('a session finds its run, its track and its items; one of no run finds none', () => {
  const rows = [row as FollowupRow];
  assert.equal(runLedBy(rows, 'lead'), row);
  assert.equal(runLedBy(rows, 's1'), undefined);
  assert.equal(runOfSession(rows, 's3'), row);
  assert.equal(runOfSession(rows, 'other'), undefined);
  const at = placeOfSession(layoutOf(plan, row, facts), 's3')!;
  assert.deepEqual([at.track.name, at.box.id, at.numbers], ['Mail', 'three', [3]]);
});

/** Runs the steps against a server that answers with its own ids, as the page does, and gives what was asked. */
function served(steps: readonly Step[], from: Row): { asked: string[]; row: Row } {
  let now = from;
  const asked: string[] = [];
  let minted = 0;
  for (const step of steps) {
    const change = step(now, facts);
    if (!change) continue;
    asked.push(change.do);
    const next = changeRun(now.plan, now, change, { ...facts, mint: () => `server-${++minted}` });
    now = { ...now, items: next.list.items, plan: next.plan };
  }
  return { asked, row: now };
}

test('a step is added where it was put, by whom it was put, and started; what else is selected is not started with it', () => {
  const step = { key: 'new-item-1', text: 'Check refunds\nOn both cards', track: 't1', before: 'two', by: 'session' as const, project: 'p1' };
  const added = served(addStep(step), row);
  assert.deepEqual(added.asked, ['add']);
  assert.equal(drawn(added.row), 'a new-item-1 b | c');
  assert.equal(added.row.items.at(-1)!.context, 'On both cards');
  assert.equal(added.row.plan.picks['new-item-1'], 'go');
  const yours = served(addStep({ ...step, by: 'you' }), row);
  // The user's own step is no session's, so it is put in, given to them and then confirmed.
  assert.deepEqual(yours.asked, ['add', 'box', 'start']);
  const other = served(addStep(step), { ...row, plan: { ...plan, picks: { ...plan.picks, b: 'on' } } });
  assert.deepEqual(other.asked, ['add']);
  assert.deepEqual([other.row.plan.picks['new-item-1'], other.row.plan.picks.b], ['go', 'on']);
});

test('a track is added and started in one write, with its name and project, as one step for one session', () => {
  const { row: after, asked } = served(addTrack({ name: 'Refunds', project: 'p2', items: [{ key: 'new-item-1', text: 'Retry' }, { key: 'new-item-2', text: 'Test' }] }), row);
  assert.deepEqual(asked, ['add-track']);
  const track = layoutOf(after.plan, after, facts).tracks.at(-1)!;
  assert.deepEqual([track.name, track.boxes.map((b) => [b.project, b.items.map((i) => i.pick)])], ['Refunds', [['p2', ['go', 'go']]]]);
});

test('long words name the item in short and are kept whole as its context', () => {
  const { text, context } = workOf('x'.repeat(700));
  assert.equal(text.length, 500);
  assert.equal(context!.length, 700);
  assert.deepEqual(workOf('  One line  '), { text: 'One line' });
});

test('added work shows before the answer, between the answer and the list, and once when the list has it', () => {
  let pending: PendingChange = { id: 'mine', steps: addStep({ key: 'new-item-1', text: 'Check refunds', track: 't1', by: 'session', project: 'p1' }) };
  assert.equal(drawn(withPending(row, [pending], facts)), 'a b new-item-1 | c');
  const change = pending.steps[0]!(row, facts)!;
  const server = changeRun(plan, row, change, { ...facts, mint: () => 'server' });
  // The answer: the plan has the item, the list held here does not.
  const between = { ...row, plan: server.plan };
  pending = { ...answeredStep(pending, change, between, facts), steps: [] };
  assert.equal(isSettled(pending, between), false);
  // A checkbox pressed meanwhile makes a new list of the same items.
  assert.equal(hasArrived(pending, { items: between.items.map((i) => ({ ...i, checked: true })) }), false);
  assert.equal(drawn(withPending(between, [pending], facts)), 'a b new-item-1 | c');
  const arrived = { ...between, items: server.list.items };
  assert.equal(isSettled(pending, arrived), true);
  assert.equal(hasArrived(pending, arrived), true);
  assert.equal(drawn(withPending(arrived, [pending], facts)), 'a b new-item-1 | c');
});

test('a deleted item stays gone until the list lacks it, and its Undo puts it back where it was', () => {
  const back = removalOf(plan, row, 'b', true)!;
  const remove = { do: 'remove', item: 'b', delete: true } as const;
  const server = changeRun(plan, row, remove, { ...facts, mint: () => 'server' });
  const between = { ...row, plan: server.plan };
  const pending = answeredStep({ id: 'mine', steps: [() => remove] }, remove, between, facts);
  assert.equal(drawn(between), 'a | c | b');
  assert.equal(drawn(withPending(between, [pending], facts)), 'a | c');
  const gone = { ...between, items: server.list.items };
  assert.equal(drawn(withPending(gone, [{ id: 'undo', steps: [() => back] }], facts)), 'a b | c');
});

test('a change the server will refuse shows nothing and throws nothing', () => {
  assert.equal(drawn(withPending(row, [{ id: 'mine', steps: [() => ({ do: 'remove', item: 'c' })] }], facts)), drawn(row));
});
