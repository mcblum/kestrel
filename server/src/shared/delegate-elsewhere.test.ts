import { describe, expect, it } from 'vitest';
import { depthOf } from '@kestrel/agent-contract/core';
import {
  asElsewhereRecord,
  branchLine,
  callerPlan,
  commitMessage,
  childLinks,
  isElsewhereLink,
  limitsOver,
  matchComputer,
  NO_ELSEWHERE,
  NOT_CONNECTED_HERE,
  NOBODY_TO_TELL,
  notReached,
  parentLinks,
  reportVerdict,
  withPartElsewhere,
  startLine,
  stoppedLine,
  stoppedPhrase,
  stopRefusal,
  STOP_REASON_MAX,
  waitsElsewhere,
  withChild,
  withChildrenElsewhere,
  withExpect,
  withHeld,
  withListener,
  withoutExpect,
  withoutHeld,
  withoutListener,
  withParent,
  type CallerFacts,
  type ExpectElsewhere,
  type HeldReport,
  type ListenerElsewhere,
  type ChildElsewhere,
  type ParentElsewhere,
} from '@kestrel/agent-contract/delegation';

const MINI = { id: 'd-mini', name: 'Mac mini' };
const NODE = { id: 'd-node', name: 'Worker node 1' };
const NODE2 = { id: 'd-node2', name: 'Worker node 2' };

describe('matchComputer: which computer a name means', () => {
  it('matches a name forgivingly: case, spaces and punctuation do not matter', () => {
    for (const given of ['Mac mini', 'mac-mini', 'MACMINI', ' mac  mini ']) expect(matchComputer(given, 'MacBook Pro', [MINI, NODE])).toEqual({ machine: MINI });
  });

  it('takes the one computer whose name contains what was given', () => {
    expect(matchComputer('mini', 'MacBook Pro', [MINI, NODE])).toEqual({ machine: MINI });
  });

  it('says this computer for its own name', () => {
    expect(matchComputer('macbook pro', 'MacBook Pro', [MINI])).toEqual({ here: true });
  });

  it('refuses a name that could be several, naming them', () => {
    expect(matchComputer('worker node', 'MacBook Pro', [MINI, NODE, NODE2])).toEqual({ refusal: '"worker node" could be Worker node 1 or Worker node 2. Name one of them exactly.' });
  });

  it('refuses a name that matches none, listing the computers', () => {
    expect(matchComputer('Linux box', 'MacBook Pro', [MINI, NODE])).toEqual({ refusal: 'No computer of your account is called "Linux box". Its other computers: Mac mini, Worker node 1.' });
  });

  it('refuses when there is no account here, or no other computer', () => {
    expect(matchComputer('Mac mini', null, [])).toEqual({ refusal: NOT_CONNECTED_HERE });
    expect('refusal' in matchComputer('Mac mini', 'MacBook Pro', [])).toBe(true);
    expect('refusal' in matchComputer('  ', 'MacBook Pro', [MINI])).toBe(true);
  });
});

const FACTS: CallerFacts = { sameProject: true, project: 'Shop', machine: 'Mac mini', keptOff: false, plainFolder: false, worktree: true, branch: 'kestrel/tests', bases: ['main'], origin: true, underWay: null, dirty: false };

describe('callerPlan: what the caller\'s worktree needs before the start', () => {
  it('pushes the caller\'s branch, committing first when files are changed', () => {
    expect(callerPlan(FACTS)).toEqual({ kind: 'push', branch: 'kestrel/tests', commit: false });
    expect(callerPlan({ ...FACTS, dirty: true })).toEqual({ kind: 'push', branch: 'kestrel/tests', commit: true });
  });

  it('carries nothing for another project: it starts from its base there', () => {
    expect(callerPlan({ ...FACTS, sameProject: false, keptOff: true, origin: false, branch: null })).toEqual({ kind: 'base' });
  });

  it.each([
    [{ keptOff: true }, /kept off Kestrel Connect/],
    [{ plainFolder: true }, /plain folder/],
    [{ worktree: false }, /no worktree of its own/],
    [{ origin: false }, /no `origin`/],
    [{ underWay: 'rebase' as const }, /A rebase is under way/],
    [{ branch: null }, /on no branch/],
    [{ branch: 'main' }, /a base branch of Shop/],
  ])('refuses %j with what to do', (change, reason) => {
    const plan = callerPlan({ ...FACTS, ...change });
    expect(plan.kind).toBe('refused');
    if (plan.kind === 'refused') expect(plan.reason).toMatch(reason);
  });

  it('never pushes the branch the worktree was cut from either', () => {
    expect(callerPlan({ ...FACTS, branch: 'develop', bases: ['main', 'develop'] }).kind).toBe('refused');
  });

  it('commits with a conventional message naming the task and the computer', () => {
    expect(commitMessage('Run the  full suite', 'Mac mini')).toBe('chore: work so far, before "Run the full suite" runs on Mac mini');
    expect(commitMessage('x'.repeat(100), 'Mac mini').length).toBeLessThan(120);
  });
});

describe('the lines the agents read', () => {
  const link = { parentTitle: 'Checkout flow', computer: 'MacBook Pro' };

  it('tells the child where it starts and who asked', () => {
    expect(startLine(link, { branch: 'kestrel/checkout', sha: 'abcdef1234567890abcdef1234567890abcdef12' })).toMatch(/^\[Kestrel\] You start from `kestrel\/checkout` at abcdef1, which "Checkout flow" on MacBook Pro pushed/);
    expect(startLine(link, null)).toMatch(/^\[Kestrel\] "Checkout flow" on MacBook Pro started you from this project's base/);
  });

  it('names the branch and commit of the child\'s work, or why it is not on origin', () => {
    const sha = 'abcdef1234567890abcdef1234567890abcdef12';
    expect(branchLine('kestrel/run', sha, true, null)).toBe('Its commits are on `kestrel/run` at abcdef1 on `origin`: fetch that branch and merge it to take them.');
    expect(branchLine('kestrel/run', sha, false, null)).toBe('It made no commits.');
    expect(branchLine('kestrel/run', sha, false, 'rejected')).toMatch(/not on `origin`: rejected$/);
  });

  it('says a computer that could not be asked took nothing, and nothing is kept', () => {
    expect(notReached('send_note', 'Tests', 'Mac mini', 'Mac mini did not answer.')).toBe('"Tests" runs on Mac mini, which did not take send_note: Mac mini did not answer. Nothing was sent or kept to send later. Try again later, or tell the user.');
  });
});

const CHILD: ChildElsewhere = { childId: 'c1', parentId: 'p1', machine: MINI, title: 'Tests', project: 'Shop', startedAt: 1 };
const PARENT: ParentElsewhere = { childId: 'c1', parentId: 'p1', parentTitle: 'Checkout', machine: { id: 'd-laptop', name: 'MacBook Pro' }, depth: 1 };
const LISTENER: ListenerElsewhere = { targetId: 't1', whoId: 'w1', whoTitle: 'Lead', machine: MINI, as: 'waiter', reason: 'the endpoint', at: 3 };
const EXPECT: ExpectElsewhere = { whoId: 'w1', targetId: 't1', targetTitle: 'API', machine: MINI, as: 'waiter', reason: 'the endpoint', workstreamId: 'ws1', at: 3 };
const HELD: HeldReport = { id: 'r1', fromId: 'c1', toId: 'p1', machine: MINI, as: 'parent', text: 'done', at: 5 };

describe('the records each computer keeps', () => {
  it('reads back what it wrote, and leaves out what it cannot read', () => {
    const record = withHeld(withExpect(withListener(withParent(withChild(NO_ELSEWHERE, { ...CHILD, workstreamId: 'ws1' }), PARENT), LISTENER), EXPECT), HELD);
    expect(asElsewhereRecord(JSON.parse(JSON.stringify({ ...record, delivered: ['r0'] })))).toEqual({ ...record, delivered: ['r0'] });
    expect(asElsewhereRecord({ children: [{ childId: 'x' }, 7], parents: 'no', listeners: [{ targetId: 't', whoId: 'w', machine: MINI, as: 'boss' }], outbox: [{ id: 'r', fromId: 'a', toId: 'b', machine: MINI, as: 'parent' }] })).toEqual(NO_ELSEWHERE);
    expect(asElsewhereRecord(null)).toEqual(NO_ELSEWHERE);
  });

  it('holds a report until it is taken off, and replaces an entry of the same relation', () => {
    const held = withHeld(NO_ELSEWHERE, HELD);
    expect(held.outbox).toEqual([HELD]);
    expect(withHeld(held, { ...HELD, text: 'again' }).outbox).toEqual([{ ...HELD, text: 'again' }]);
    expect(withoutHeld(held, 'r1').outbox).toEqual([]);
    expect(withChild(withChild(NO_ELSEWHERE, CHILD), { ...CHILD, title: 'Again' }).children).toEqual([{ ...CHILD, title: 'Again' }]);
    expect(withListener(withListener(NO_ELSEWHERE, LISTENER), { ...LISTENER, reason: 'new' }).listeners).toEqual([{ ...LISTENER, reason: 'new' }]);
    expect(withListener(withListener(NO_ELSEWHERE, LISTENER), { ...LISTENER, as: 'asker' }).listeners).toHaveLength(2);
    expect(withoutListener(withListener(NO_ELSEWHERE, LISTENER), LISTENER).listeners).toEqual([]);
    expect(withoutExpect(withExpect(NO_ELSEWHERE, EXPECT), EXPECT).expects).toEqual([]);
  });

  it('drops the oldest ordinary reports over the limit, never what the user said, also when read back', () => {
    const many = (as: HeldReport['as'], name: string) => Array.from({ length: 250 }, (_, i): HeldReport => ({ ...HELD, id: `${name}${i}`, as }));
    const said = many('feedback', 'said').reduce(withHeld, NO_ELSEWHERE);
    expect(said.outbox).toHaveLength(250);
    // A backlog of feedback takes no ordinary report's place.
    expect(withHeld(said, HELD).outbox.at(-1)).toEqual(HELD);
    const full = many('parent', 'r').reduce(withHeld, said);
    expect(full.outbox.filter((r) => r.as === 'feedback')).toEqual(said.outbox);
    expect(full.outbox.filter((r) => r.as === 'parent').map((r) => r.id)).toEqual(many('parent', 'r').slice(50).map((r) => r.id));
    expect(asElsewhereRecord(JSON.parse(JSON.stringify(full)))).toEqual(full);
  });

  it('delivers a report once, only for a relation this computer made with that computer', () => {
    const report = { reportId: 'r1', fromId: 'c1', toId: 'p1', as: 'parent' as const, text: 'finished' };
    const record = withChild(NO_ELSEWHERE, CHILD);
    const once = reportVerdict(record, MINI.id, report);
    expect(once).toMatchObject({ deliver: true });
    const after = (once as { record: typeof record }).record;
    expect(after.children[0]).toMatchObject({ lastReport: 'finished' });
    expect(after.delivered).toEqual(['r1']);
    expect(reportVerdict(after, MINI.id, report)).toEqual({ deliver: false, already: true });
    expect(reportVerdict(record, NODE.id, report)).toEqual({ deliver: false, refusal: NOBODY_TO_TELL });
    expect(reportVerdict(record, MINI.id, { ...report, toId: 'someone' })).toEqual({ deliver: false, refusal: NOBODY_TO_TELL });
  });

  it('keeps the branch any report names with the part it is of, and only from the computer that has it', () => {
    const part = { intoId: 'p1', from: { branch: 'lead', sha: 'a'.repeat(40) }, branch: 'part', head: 'a'.repeat(40), pushed: true };
    const branch = { name: 'part', sha: 'b'.repeat(40), pushed: false };
    const child = { ...CHILD, childId: 'c1', parentId: 'p1', machine: MINI, part };
    const told = (toId: string, as: 'asker' | 'waiter', machine = MINI) => reportVerdict(withExpect(withChild(NO_ELSEWHERE, child), { ...EXPECT, targetId: 'c1', whoId: toId, as, machine }), machine.id, { reportId: 'r1', fromId: 'c1', toId, as, text: 'done', branch });
    for (const verdict of [told('p1', 'asker'), told('p1', 'waiter'), told('someone', 'asker')]) {
      expect(verdict).toMatchObject({ deliver: true, record: { children: [{ parentId: 'p1', part: { ...part, head: branch.sha, pushed: false } }] } });
    }
    expect(told('p1', 'asker', NODE)).toMatchObject({ deliver: true, record: { children: [{ part }] } });
  });

  it('keeps a head reported while an earlier one was being merged', () => {
    const [old, newer] = ['a'.repeat(40), 'b'.repeat(40)];
    const part = { intoId: 'p1', from: { branch: 'lead', sha: old }, branch: 'part', head: old, pushed: true };
    const record = withChild(NO_ELSEWHERE, { ...CHILD, part: { ...part, head: newer } });
    const merge = { status: 'merged' as const, head: old, into: old, at: 1 };
    expect(withPartElsewhere(record, CHILD.childId, { ...part, merge })?.children[0]?.part).toEqual({ ...part, head: newer, merge });
  });

  it('accepts an asker\'s or waiter\'s report once, and the expectation goes with it', () => {
    const record = withExpect(NO_ELSEWHERE, EXPECT);
    const report = { reportId: 'r2', fromId: 't1', toId: 'w1', as: 'waiter' as const, text: 'finished' };
    const v = reportVerdict(record, MINI.id, report);
    expect(v.deliver).toBe(true);
    expect((v as { record: typeof record }).record.expects).toEqual([]);
    expect(reportVerdict(record, MINI.id, { ...report, as: 'asker' })).toEqual({ deliver: false, refusal: NOBODY_TO_TELL });
    expect(reportVerdict(record, NODE.id, report)).toEqual({ deliver: false, refusal: NOBODY_TO_TELL });
  });

  it('takes a report for the wait it names only, and settles that wait whichever role it is told in', () => {
    const now: ExpectElsewhere = { ...EXPECT, waitId: 'new' };
    const record = withExpect(withChild(NO_ELSEWHERE, { ...CHILD, childId: 't1', parentId: 'w1' }), now);
    const report = { reportId: 'r4', fromId: 't1', toId: 'w1', as: 'waiter' as const, text: 'done' };
    for (const waitId of ['old', undefined]) expect(reportVerdict(record, MINI.id, { ...report, ...(waitId ? { waitId } : {}) })).toEqual({ deliver: false, refusal: NOBODY_TO_TELL });
    const expects = (v: ReturnType<typeof reportVerdict>) => (v as { record: typeof record }).record.expects;
    expect(expects(reportVerdict(record, MINI.id, { ...report, waitId: 'new' }))).toEqual([]);
    expect(expects(reportVerdict(record, MINI.id, { ...report, as: 'parent', waitId: 'new' }))).toEqual([]);
    expect(expects(reportVerdict(record, MINI.id, { ...report, as: 'parent', waitId: 'old' }))).toEqual([now]);
    // From a computer that knows no wait ids, for a wait kept without one.
    expect(expects(reportVerdict(withExpect(NO_ELSEWHERE, EXPECT), MINI.id, report))).toEqual([]);
    const held = withHeld(NO_ELSEWHERE, { ...HELD, waitId: 'new' });
    expect(asElsewhereRecord(JSON.parse(JSON.stringify(held))).outbox).toEqual(held.outbox);
  });

  it('accepts the one report of how a review it asked for there ended, read back from storage, and only as that (issue 141)', () => {
    const asked: ExpectElsewhere = { ...EXPECT, as: 'review' };
    const record = asElsewhereRecord(JSON.parse(JSON.stringify(withExpect(NO_ELSEWHERE, asked))));
    expect(record.expects).toEqual([asked]);
    const report = { reportId: 'r3', fromId: 't1', toId: 'w1', as: 'review' as const, text: 'the review is over' };
    const v = reportVerdict(record, MINI.id, report);
    expect(v.deliver).toBe(true);
    expect((v as { record: typeof record }).record.expects).toEqual([]);
    expect(reportVerdict((v as { record: typeof record }).record, MINI.id, report)).toEqual({ deliver: false, already: true });
    expect(reportVerdict(record, MINI.id, { ...report, as: 'asker' })).toEqual({ deliver: false, refusal: NOBODY_TO_TELL });
    expect(reportVerdict(withExpect(NO_ELSEWHERE, { ...EXPECT, as: 'asker' }), MINI.id, report)).toEqual({ deliver: false, refusal: NOBODY_TO_TELL });
    expect(waitsElsewhere(record)).toEqual([]);
  });

  it('links a child here to its parent elsewhere, by an id no stored link has', () => {
    const links = parentLinks(withParent(NO_ELSEWHERE, PARENT), new Set(['c1']));
    expect(links).toEqual([{ id: 'elsewhere|c1', parentId: 'p1', childId: 'c1', kind: 'delegate' }]);
    expect(isElsewhereLink(links[0]!)).toBe(true);
    expect(parentLinks(withParent(NO_ELSEWHERE, PARENT), new Set())).toEqual([]);
    expect(childLinks(withChild(NO_ELSEWHERE, CHILD))).toEqual([{ id: 'elsewhere|child|c1', parentId: 'p1', childId: 'c1', kind: 'delegate' }]);
  });

  it('draws a child elsewhere in the workstream it joined, and a wait on a session elsewhere', () => {
    const record = withExpect(withChild(NO_ELSEWHERE, { ...CHILD, workstreamId: 'ws1' }), EXPECT);
    const ws = [{ id: 'ws1', sessionIds: ['p1'] }, { id: 'ws2', sessionIds: ['x'] }];
    expect(withChildrenElsewhere(ws, record)).toEqual([{ id: 'ws1', sessionIds: ['p1', 'c1'] }, { id: 'ws2', sessionIds: ['x'] }]);
    expect(withChildrenElsewhere(ws, withChild(NO_ELSEWHERE, CHILD))).toEqual(ws);
    expect(waitsElsewhere(record)).toEqual([{ workstreamId: 'ws1', waiterId: 'w1', targetId: 't1', reason: 'the endpoint', createdAt: 3 }]);
    expect(waitsElsewhere(withExpect(NO_ELSEWHERE, { ...EXPECT, as: 'asker' }))).toEqual([]);
  });
});

describe('stop_session: its rule and words', () => {
  const ok = { reason: 'wrong branch', scope: 'started' as const, title: 'Screenshots', running: true };
  it('stops only its own sessions, with a reason, while a turn runs', () => {
    expect(stopRefusal(ok)).toBeNull();
    expect(stopRefusal({ ...ok, scope: 'workstream' })).toBeNull();
    expect(stopRefusal({ ...ok, scope: 'self' })).toBe('That is this session. To stop, end your turn.');
    expect(stopRefusal({ ...ok, scope: 'ask' })).toMatch(/"Screenshots" is not one of your sessions.*Tell the user/);
    expect(stopRefusal({ ...ok, reason: '' })).toMatch(/why/);
    expect(stopRefusal({ ...ok, reason: 'x'.repeat(STOP_REASON_MAX + 1) })).toMatch(/keep it to/);
    expect(stopRefusal({ ...ok, running: false })).toBe('"Screenshots" is not running a turn, so there is nothing to stop.');
  });

  it('says in the stopped session who stopped it and why', () => {
    expect(stoppedLine('Release lead', 'wrong branch')).toBe('Stopped by the session "Release lead": wrong branch');
    expect(stoppedPhrase('Release lead', 'wrong branch')).toBe('was stopped by the session "Release lead" (wrong branch)');
  });
});

describe('limitsOver: the delegation limits count across computers', () => {
  it('counts a child on another computer, live while its head says so', () => {
    const over = limitsOver([{ id: 'p1', state: 'running' as const }], [], withChild(NO_ELSEWHERE, CHILD), (id) => (id === 'c1' ? 'running' : null));
    expect(over.sessions).toContainEqual({ id: 'c1', state: 'running' });
    expect(over.links.some((l) => l.parentId === 'p1' && l.childId === 'c1')).toBe(true);
    const unknown = limitsOver([{ id: 'p1', state: 'running' as const }], [], withChild(NO_ELSEWHERE, CHILD), () => null);
    expect(unknown.sessions).toContainEqual({ id: 'c1', state: 'done' });
  });

  it('puts a child here as deep as its parent was there', () => {
    const over = limitsOver([{ id: 'c1', state: 'running' as const }], [], withParent(NO_ELSEWHERE, { ...PARENT, depth: 2 }), () => null);
    // The parent, then the two levels above it on its computer.
    expect(depthOf('c1', over.links)).toBe(3);
  });
});
