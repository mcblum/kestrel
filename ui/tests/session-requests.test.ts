import assert from 'node:assert/strict';
import { test } from 'node:test';
import { broughtInRequests } from '@kestrel/code-review';
import type { PullRequestLookup } from '@kestrel/agent-contract/core';
import type { Link } from '@kestrel/agent-contract/core';
import { ready } from '@kestrel/agent-contract/core';
import { finishedCount, openRequestTree, sessionRequestTree } from '../src/sessionRequests.ts';

const session = (id: string) => ({ id, title: id });
const link = (parentId: string, childId: string, kind: Link['kind'] = 'delegate'): Link => ({
  id: `${parentId}/${childId}`, parentId, childId, kind,
});
const lookup = (number: number, state: PullRequestLookup['pullRequests'][number]['state'] = 'open', fields: Partial<PullRequestLookup['pullRequests'][number]> = {}) =>
  ready<PullRequestLookup>({ host: 'github', pullRequests: [{ number, title: `Request ${number}`, state, url: `https://example.test/pull/${number}`, checks: 'none', review: 'none', ...fields }] });

const sessions = new Map(['root', 'child', 'leaf', 'sibling', 'fork'].map((id) => [id, session(id)]));
const links = [link('root', 'child'), link('child', 'leaf'), link('root', 'sibling'), link('child', 'fork', 'fork')];

test('a selected sub-session sees its own requests and delegated subtree', () => {
  const lookups = new Map([['root', lookup(1)], ['child', lookup(2)], ['leaf', lookup(3, 'merged')], ['sibling', lookup(4)], ['fork', lookup(5)]]);
  const selected = sessionRequestTree(session('child'), links, sessions, lookups);
  assert.deepEqual(selected.requests.map((pr) => pr.number), [2]);
  assert.deepEqual(selected.children.map((node) => node.sessionId), ['leaf']);
  assert.equal(selected.children[0]?.requests[0]?.state, 'merged');
  const root = sessionRequestTree(session('root'), links, sessions, lookups);
  assert.deepEqual(root.children.map((node) => node.sessionId), ['child', 'sibling']);
});

test('one descendant request retains its hierarchy through sessions without requests', () => {
  const lookups = new Map([['leaf', lookup(3)]]);
  const root = sessionRequestTree(session('root'), links, sessions, lookups);
  assert.deepEqual(root.requests, []);
  assert.equal(root.children.length, 1);
  assert.equal(root.children[0]?.sessionId, 'child');
  assert.equal(root.children[0]?.children[0]?.requests[0]?.number, 3);
  assert.deepEqual(sessionRequestTree(session('leaf'), links, sessions, lookups).children, []);
});

test('the selected guest and its descendant host share one request', () => {
  const selected = { ...session('root'), hostId: 'child' };
  const root = sessionRequestTree(selected, links, sessions, new Map([['child', lookup(2)]]));
  assert.equal(root.requests[0]?.number, 2);
  assert.deepEqual(root.children, []);
});

test('a lead includes independent workstream branches, orders sibling branches by attention, and counts each worktree once', () => {
  const members = new Map([
    ...sessions,
    ['other', session('other')],
    ['urgent', session('urgent')],
    ['guest', { ...session('guest'), hostId: 'leaf' }],
    ['own-guest', { ...session('own-guest'), hostId: 'root' }],
    ['outside-guest', { ...session('outside-guest'), hostId: 'outside' }],
  ]);
  const mixedLinks = [...links, link('root', 'guest'), link('other', 'urgent'), link('root', 'other', 'handoff')];
  const workstreams = [{ sessionIds: ['root', 'other', 'urgent', 'own-guest', 'outside-guest'] }];
  const lookups = new Map([
    ['root', lookup(1)],
    ['child', lookup(2, 'closed')],
    ['leaf', lookup(3, 'merged')],
    ['sibling', lookup(4)],
    ['fork', lookup(5)],
    ['other', lookup(6, 'merged')],
    ['urgent', lookup(7, 'open', { checks: 'failing', headSha: 'abc123' })],
    ['outside', lookup(8, 'closed')],
  ]);
  const selected = session('root');
  const root = sessionRequestTree(selected, mixedLinks, members, lookups, workstreams);
  const numbers = (node: typeof root): number[] => [...node.requests.map(({ number }) => number), ...node.children.flatMap(numbers)];
  assert.deepEqual(numbers(root), [1, 6, 7, 4, 2, 3, 8]);
  assert.deepEqual(root.children.map(({ sessionId }) => sessionId), ['other', 'sibling', 'child', 'outside-guest']);
  assert.equal(root.children[0]?.children[0]?.sessionId, 'urgent');
  assert.equal(root.children[2]?.children[0]?.sessionId, 'leaf');
  assert.deepEqual(numbers(sessionRequestTree(session('child'), mixedLinks, members, lookups, workstreams)), [2, 3]);

  const open = broughtInRequests('root', { sessions: [...members.values()], links: mixedLinks, workstreams }, (id) => lookups.get(id));
  assert.deepEqual(open?.requests.map(({ pr }) => pr.number), [7, 4]);
  assert.equal(open?.needsYou, 1);
});

test('the open requests alone: finished branches go, a session on the way to an open request stays', () => {
  const lookups = new Map([['root', lookup(1, 'merged')], ['child', lookup(2, 'closed')], ['leaf', lookup(3)], ['sibling', lookup(4, 'merged')]]);
  const root = sessionRequestTree(session('root'), links, sessions, lookups);
  assert.equal(finishedCount(root), 3);
  const open = openRequestTree(root);
  assert.equal(finishedCount(open), 0);
  assert.deepEqual(open.requests, []);
  assert.deepEqual(open.children.map((node) => node.sessionId), ['child']);
  assert.deepEqual(open.children[0]!.requests, []);
  assert.deepEqual(open.children[0]!.children.map((node) => node.requests[0]!.number), [3]);
  assert.equal(root.children.length, 2, 'the whole tree is left as it was');
});
