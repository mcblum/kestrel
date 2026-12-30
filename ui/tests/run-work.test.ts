// What a run's page says of its finished work, of what its orchestrator may do, and of a change it proposes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hostTerms, type RunPolicy, type SessionView } from '@kestrel/agent-contract/core';
import { FIELD_TEXT_MAX } from '@kestrel/agent-contract/workflows';
import { settingsOf, type ItemWork, type LaidItem, type RunNeed, type RunWork } from '@kestrel/factories';
import { draftOfChange, editProblem, editsOf, proposalWords, runChangeOf } from '../src/followups/plan/run-change-card.ts';
import { differsWords, grantWords, policyLines, startLabel } from '../src/followups/plan/run-policy.ts';
import { groupFacts, groupHead, isWorkNeed, requestOfItem, workGroups, workLine } from '../src/followups/plan/run-work.ts';
import { withoutPutAway } from '../src/followups/plan/run-words.ts';

const terms = hostTerms(null);
const asks: RunPolicy = { orchestrators: 'run', combine: 'repository', review: true, open: false, autopilot: false, merge: false };
const merges: RunPolicy = { ...asks, open: true, autopilot: true, merge: true, because: { open: 'open it', autopilot: 'use Autopilot', merge: 'merge when green' } };

test('Start says what else it allows, and only opening, Autopilot and merging are marked as authority', () => {
  assert.equal(startLabel(undefined, terms, false), 'Start selected');
  assert.equal(startLabel(asks, terms, false), 'Start selected');
  assert.equal(startLabel({ ...asks, open: true }, terms, false), 'Start and allow opening PRs');
  assert.equal(startLabel(merges, terms, false), 'Start and allow automatic merges');
  assert.equal(startLabel(merges, terms, true), 'Add selected');
  assert.equal(grantWords(asks, terms, false), null);
  assert.match(grantWords({ ...merges, merge: false }, terms, false)!, /open pull requests and push fixes to them without asking/);
  assert.match(grantWords(merges, terms, false)!, /merge them when checks pass without asking you again/);
  assert.deepEqual(policyLines(merges, terms, 2).filter((l) => l.isAuthority).map((l) => [l.part, l.because]), [['open', 'open it'], ['autopilot', 'use Autopilot'], ['merge', 'merge when green']]);
  // Words of an authority that is not given are not shown beside "Off".
  assert.deepEqual(policyLines({ ...merges, open: false, autopilot: false, merge: false }, terms, 2).map((l) => l.because), [null, null, null, null, null, null]);
});

test('a setting that is not what the instructions were read as says so, and a plan that does not know says nothing', () => {
  const read = settingsOf(asks);
  const words = (policy: RunPolicy) => differsWords(policy, policyLines(policy, terms, 1));
  assert.equal(words(asks), null);
  assert.equal(words({ ...asks, read }), 'Matches the instructions');
  const changed = { ...asks, combine: 'track' as const, open: true, read };
  assert.equal(words(changed), '2 settings differ from the instructions');
  assert.deepEqual(policyLines(changed, terms, 1).filter((l) => l.read).map((l) => [l.part, l.read]), [['combine', 'One branch per repository across all tracks'], ['open', 'Ask before opening a PR']]);
});

test('Autopilot and merging can only be chosen on top of what they need', () => {
  const off = (policy: RunPolicy) => Object.fromEntries(policyLines(policy, terms, 1).map((l) => [l.part, l.off !== null]));
  assert.deepEqual([off(asks).autopilot, off(asks).merge], [true, true]);
  assert.deepEqual([off({ ...asks, open: true }).autopilot, off({ ...asks, open: true }).merge], [false, true]);
  assert.equal(off(merges).merge, false);
});

const work = (over: Partial<RunWork>): RunWork => ({ project: 'p1', track: null, stage: 'loose', items: ['a'], sessions: ['s1'], combine: null, request: null, by: null, opened: false, at: null, complete: false, ...over });
const blocked = work({ stage: 'blocked', combine: 'c1', sessions: ['s2'], items: ['b'], blocked: [{ session: 's2', items: ['b'], why: 'It has files that are not committed.' }] });
const need = { track: null, step: null, items: ['b'], session: null, kind: 'combine', combine: 'c1', stand: 'blocked', why: null, blocked: [], reply: null } as unknown as RunNeed;

test('work that is blocked and the finished work beside it are one group, with the need it stands for', () => {
  const loose = work({ sessions: ['s1', 's2'], items: ['a', 'b'] });
  const [group, ...others] = workGroups({ work: [blocked, loose], needs: [need] });
  assert.deepEqual(others, []);
  assert.equal(group!.loose, loose);
  assert.equal(isWorkNeed(need, [group!]), true);
  assert.equal(groupHead(group!, terms), '1 session is in the way');
  // Another project's is its own.
  assert.equal(workGroups({ work: [blocked, work({ project: 'p2' })], needs: [] }).length, 2);
});

test('finished work says what it waits for, and that it is combined without being asked for only when that was allowed', () => {
  const [group] = workGroups({ work: [work({})], needs: [] });
  const waits = [{ box: { name: 'Keyboard access' } }];
  assert.equal(groupFacts(group!, waits, false, terms), 'Waiting for “Keyboard access”.');
  assert.match(groupFacts(group!, waits, true, terms), /The changes are combined when all of it is done/);
  assert.equal(groupFacts(group!, [], true, terms), 'All of its work is done. It is combined next.');
  assert.equal(workLine([group!], () => 'Storefront', () => terms), 'Storefront: 1 session ready to combine.');
  assert.equal(workLine(workGroups({ work: [blocked], needs: [need] }), () => 'Storefront', () => terms), null);
});

test('each finished item says its request, that it needs none, or where it is on the way', () => {
  const item = { key: 'a', checked: true } as LaidItem;
  const at = (over: Partial<ItemWork>): ItemWork => ({ result: null, session: 's1', branch: null, combine: null, request: null, ...over });
  const plan = (left: { why: string; settled?: true }[]) => ({ combines: { c1: { left: left.map((l) => ({ session: 's1', items: ['a'], ...l })) } } }) as never;
  const box = { by: 'session', project: 'p1' } as const;
  const request = { stage: 'open', number: 7, workflow: null, title: null, url: null, line: null } as const;
  assert.deepEqual(requestOfItem(plan([]), box, item, at({ combine: 'c1', request }), { work: [] }, terms), { request, session: 'c1' });
  assert.deepEqual(requestOfItem(plan([{ why: 'it changed no files', settled: true }]), box, item, at({}), { work: [] }, terms), { note: 'No PR needed' });
  assert.deepEqual(requestOfItem(plan([]), { by: 'you', project: null }, item, at({}), { work: [] }, terms), { note: 'No PR needed' });
  assert.deepEqual(requestOfItem(plan([]), box, item, at({}), { work: [] }, terms), { note: 'No PR yet' });
  assert.deepEqual(requestOfItem(plan([]), box, item, at({ session: 's2' }), { work: [{ ...blocked, items: ['a'] }] }, terms), { note: 'Combining is blocked' });
  assert.equal(requestOfItem(plan([]), box, { ...item, checked: false }, at({}), { work: [] }, terms), null);
});

test('a proposed track sends only what was changed, and says why it cannot be sent', () => {
  const change = runChangeOf({ followup: 'f1', change: { do: 'add-track', name: 'Refunds', items: [{ text: 'Retry\n failed refunds', context: 'Four mails.' }, { text: 'Test' }] } });
  assert.ok(change?.kind === 'track');
  const proposed = draftOfChange(change, 'p1');
  assert.deepEqual(proposed, { name: 'Refunds', project: 'p1', items: 'Retry failed refunds\nTest' });
  assert.deepEqual(editsOf(proposed, proposed), {});
  assert.deepEqual(editsOf(proposed, { ...proposed, items: ' Retry failed refunds \n\nTest\n' }), {});
  assert.deepEqual(editsOf(proposed, { ...proposed, project: '', items: 'Retry failed refunds' }), { project: '', items: 'Retry failed refunds' });
  const says = (over: Partial<typeof proposed>, kind: 'track' | 'item' = 'track') => { const now = { ...proposed, ...over }; return editProblem(kind, now, editsOf(proposed, now)); };
  assert.equal(says({}), null);
  assert.match(says({ name: ' ' })!, /name/);
  assert.match(says({ items: '\n' })!, /at least one/);
  assert.match(says({ items: `${'x'.repeat(FIELD_TEXT_MAX)}y` })!, /2,000 characters/);
  assert.match(says({}, 'item')!, /one item/);
  // One that long as it was proposed is accepted: nothing of it is sent.
  const long = { ...proposed, items: 'x'.repeat(FIELD_TEXT_MAX + 1) };
  assert.equal(editProblem('track', long, editsOf(long, long)), null);
  assert.equal(runChangeOf({ followup: 'f1', change: { do: 'something-new' } }), null);
});

test('a proposed change says what it is, and an unknown one that there is one', () => {
  const says = (change: object) => proposalWords(runChangeOf({ followup: 'f1', change }), (key) => (key === 'a' ? 'Fix the\n export' : undefined));
  assert.equal(says({ do: 'add-track', name: 'Refunds', items: [{ text: 'Retry' }] }), 'The orchestrator proposes a track: Refunds');
  assert.equal(says({ do: 'add', text: 'Retry\n refunds', to: { track: 't1' } }), 'The orchestrator proposes an item: Retry refunds');
  assert.equal(says({ do: 'remove', item: 'a' }), 'The orchestrator proposes to remove an item: Fix the export');
  assert.equal(says({ do: 'remove', item: 'gone', delete: true }), 'The orchestrator proposes to delete an item');
  assert.equal(says({ do: 'something-new' }), 'The orchestrator proposes a change to this run');
});

test('a card put away here leaves its session at once, and the others stay', () => {
  const session = { id: 's1', openCards: { next: 'n1', suggestions: [{ id: 'c1' }, { id: 'c2' }] } } as unknown as SessionView;
  assert.deepEqual(withoutPutAway(session, new Set(['c1'])).openCards, { next: 'n1', suggestions: [{ id: 'c2' }] });
  assert.equal(withoutPutAway(session, new Set(['other'])), session);
});
