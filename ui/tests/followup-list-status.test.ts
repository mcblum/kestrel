// Which followups are running, and what the list in the sidebar says of each.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FollowupPlan, PlanBox } from '@kestrel/agent-contract/core';
import type { FollowupRow, PlanSession } from '@kestrel/factories';
import { listStatus, runningFirst, statusSessions } from '../src/followups/plan/list-status.ts';

const at = (status: PlanSession['status'], asks: NonNullable<PlanSession['has']>['asks'] = [], archived = false): PlanSession => ({ status, archived, has: { asks, reply: null, project: 'p1', branch: null, requests: [] } });
const facts = (sessions: Record<string, PlanSession>) => ({ now: 10, project: 'p1', sessionOf: (id: string) => sessions[id] ?? null });
const row = (over: Partial<FollowupRow>): FollowupRow => ({ id: 'f', turn: 'f', at: 0, sessionId: null, sessionTitle: '', replyId: null, archived: false, projectId: 'p1', title: 'List', items: [{ key: 'a', text: 'Do a', checked: false }, { key: 'b', text: 'Do b', checked: false }], ...over });
const box = (id: string, n: number): PlanBox => ({ id, track: `t${n}`, at: 0, name: id, by: 'session', project: 'p1' });
const try_ = (id: string, item: string) => [{ id, kind: 'session' as const, items: [item], at: 1, state: 'started' as const }];
const plan: FollowupPlan = {
  state: 'ready', at: 0, tracks: { t1: 0, t2: 1 }, boxes: { one: box('one', 1), two: box('two', 2) }, places: { a: { box: 'one', at: 0 }, b: { box: 'two', at: 0 } },
  picks: { a: 'go', b: 'go' }, needs: {}, dates: {}, work: { one: try_('s1', 'a'), two: try_('s2', 'b') },
};
const run = (over: Partial<FollowupRow> = {}) => row({ runSessionId: 'lead', plan, ...over });
const ticked = (...keys: string[]) => row({}).items.map((i) => ({ ...i, checked: keys.includes(i.key!) }));

test('a run says what needs the user and how many steps work, both when both are so', () => {
  const lead = at('done');
  assert.deepEqual(listStatus(run(), facts({ lead, s1: at('working'), s2: at('working') })), { mark: 'working', words: '2 working' });
  assert.deepEqual(listStatus(run(), facts({ lead, s1: at('needs-you', [{ type: 'input', id: 'q' }]), s2: at('working') })), { mark: 'needs', words: '1 needs you · 1 working' });
});

test('a run with work left and none going on is still running; one that is over is not, unless it needs the user', () => {
  const lead = at('done');
  const waits = { ...plan, work: { one: plan.work.one! }, dates: { b: '2999-01-01' } };
  assert.deepEqual(listStatus(run({ plan: waits, items: ticked('a') }), facts({ lead, s1: at('done') })), { mark: 'waiting', words: 'Run in progress' });
  assert.equal(listStatus(run({ items: ticked('a', 'b') }), facts({ lead, s1: at('done'), s2: at('done') })), null);
  assert.deepEqual(listStatus(run({ items: ticked('a', 'b') }), facts({ lead, s1: at('needs-you', [{ type: 'input', id: 'q' }]), s2: at('done') })), { mark: 'needs', words: '1 needs you' });
});

test('a run whose items are all checked is running while its orchestrator, or a track\'s, still works', () => {
  const over = (orchestrators?: FollowupPlan['orchestrators']) => run({ items: ticked('a', 'b'), plan: { ...plan, ...(orchestrators ? { orchestrators } : {}) } });
  const done = { s1: at('done'), s2: at('done') };
  const going = { mark: 'working', words: 'Run in progress' };
  assert.deepEqual(listStatus(over(), facts({ ...done, lead: at('working') })), going);
  assert.equal(listStatus(over(), facts({ ...done, lead: at('done') })), null);
  const track = over({ t1: { id: 'track', at: 1, state: 'started' } });
  assert.deepEqual(listStatus(track, facts({ ...done, lead: at('done'), track: at('working') })), going);
  assert.equal(listStatus(track, facts({ ...done, lead: at('done'), track: at('done') })), null);
});

test('a list under review is running; a plan that was only saved, failed or cancelled is not', () => {
  const idle = { ...plan, picks: { a: 'on' as const }, work: {} };
  assert.deepEqual(listStatus(run({ plan: { ...idle, state: 'reviewing' } }), facts({ lead: at('working') })), { mark: 'working', words: 'Reviewing the list' });
  for (const state of ['ready', 'failed', 'cancelled'] as const) assert.equal(listStatus(run({ plan: { ...idle, state } }), facts({ lead: at('done') })), null);
});

test('a list with no plan is running while a session started for an open item, or its orchestrator, works or needs the user', () => {
  const items = [{ key: 'a', text: 'Do a', checked: false, launchedSessionId: 's1' }, { key: 'b', text: 'Do b', checked: true, launchedSessionId: 's2' }];
  const list = row({ items });
  assert.deepEqual(statusSessions(list), ['s1']);
  assert.deepEqual(listStatus(list, facts({ s1: at('working'), s2: at('working') })), { mark: 'working', words: '1 working' });
  assert.deepEqual(listStatus(list, facts({ s1: at('failed') })), { mark: 'needs', words: '1 needs you' });
  assert.equal(listStatus(list, facts({ s1: at('done'), s2: at('working') })), null, 'a checked item is done, whatever its session does');
  assert.equal(listStatus(list, facts({ s1: at('working', [], true) })), null, 'an archived session is over');
  assert.equal(listStatus(list, facts({})), null);
  assert.deepEqual(listStatus(row({ runSessionId: 'lead' }), facts({ lead: at('working') })), { mark: 'working', words: 'Run in progress' });
});

test('an archived followup is never running', () => {
  const archived = run({ followupArchived: true });
  assert.equal(listStatus(archived, facts({ s1: at('working') })), null);
  assert.deepEqual(statusSessions(archived), []);
});

test('the running ones come first, each part in the order it came', () => {
  const on = { mark: 'working', words: '1 working' } as const;
  const rows = [{ id: 1, status: null }, { id: 2, status: on }, { id: 3, status: null }, { id: 4, status: { ...on, mark: 'needs' as const } }];
  assert.deepEqual(runningFirst(rows).map((r) => r.id), [2, 4, 1, 3]);
});
