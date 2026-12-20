import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import { callerPlan, ownBranchPlan, type CallerFacts } from '@kestrel/agent-contract/shared/delegate-elsewhere';
import { autoRemovalOf, type AutoFacts } from '@kestrel/agent-contract/shared/stale-worktrees';
import { isBranchName, ownReportLine, ownWorktreeRefusal, parseGitVersion, partState, partView, partViewElsewhere, sanitizeOwnWorktree, sanitizePartElsewhere, trialWay, withReportedBranch, type OwnFacts, type OwnWorktree } from '@kestrel/agent-contract/shared/own-worktree';
import { asElsewhereRecord, NO_ELSEWHERE, reportVerdict, withPartElsewhere, withPartsElsewhere, type ElsewhereRecord } from '@kestrel/agent-contract/shared/delegate-elsewhere';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const own: OwnWorktree = { intoId: 'lead', from: { branch: 'me/feature', sha: A } };

describe('partState: the one rule for where a part stands', () => {
  it('is working while its turn runs or waits on the user, whatever was merged', () => {
    expect(partState('running', { ...own, head: B, merge: { status: 'merged', head: B, into: C, at: 1 } })).toBe('working');
    expect(partState('attention', own)).toBe('working');
  });

  it('awaits merge until merge_part ran on the commit its last turn ended on', () => {
    expect(partState('done', own)).toBe('awaiting-merge');
    expect(partState('done', { ...own, head: B })).toBe('awaiting-merge');
    expect(partState('interrupted', { ...own, head: B })).toBe('awaiting-merge');
  });

  it('is merged, or in conflict, while that merge was of its current head; new work since awaits merge again', () => {
    expect(partState('done', { ...own, head: B, merge: { status: 'merged', head: B, into: C, at: 1 } })).toBe('merged');
    expect(partState('done', { ...own, head: B, merge: { status: 'conflict', head: B, into: C, files: ['x'], at: 1 } })).toBe('conflict');
    expect(partState('done', { ...own, head: C, merge: { status: 'merged', head: B, into: A, at: 1 } })).toBe('awaiting-merge');
  });

  it('gives the view its branch, where it came from and, in conflict, the files', () => {
    expect(partView({ state: 'done', branch: 'me/part', ownWorktree: { ...own, head: B, merge: { status: 'conflict', head: B, into: C, files: ['a.txt'], at: 1 } } })).toEqual({ state: 'conflict', branch: 'me/part', from: own.from, files: ['a.txt'] });
    expect(partView({ state: 'done', branch: null })).toBeUndefined();
  });
});

describe('sanitizeOwnWorktree', () => {
  it('keeps a whole record and drops what cannot be read', () => {
    const full = { ...own, head: B, merge: { status: 'conflict', head: B, into: C, files: ['x', 7], at: 3 } };
    expect(sanitizeOwnWorktree(full)).toEqual({ ...own, head: B, merge: { status: 'conflict', head: B, into: C, files: ['x'], at: 3 } });
    expect(sanitizeOwnWorktree({ ...own, head: 'nope', merge: { status: 'odd' } })).toEqual(own);
    expect(sanitizeOwnWorktree({ intoId: 'lead', from: { branch: 'x', sha: 'short' } })).toBeNull();
    expect(sanitizeOwnWorktree(null)).toBeNull();
  });
});

describe('ownWorktreeRefusal', () => {
  const ok: OwnFacts = { role: true, writes: true, sameProject: true, project: 'app', plainFolder: false, worktree: true };
  it('allows a writing role part in the caller’s own project with a worktree', () => expect(ownWorktreeRefusal(ok)).toBeNull());
  it.each([
    [{ role: false }, /task with a role/],
    [{ writes: false }, /review or verify part reads your work where it is/],
    [{ sameProject: false }, /already works in a worktree of its own/],
    [{ plainFolder: true }, /plain folder.*no worktrees/],
    [{ worktree: false }, /no worktree on disk now/],
  ])('refuses %o with the reason', (change, words) => expect(ownWorktreeRefusal({ ...ok, ...change })).toMatch(words));
});

describe('ownBranchPlan: callerPlan’s rule without the push', () => {
  const facts: Omit<CallerFacts, 'sameProject' | 'machine' | 'keptOff' | 'origin'> = { project: 'app', plainFolder: false, worktree: true, branch: 'me/feature', bases: ['main'], underWay: null, dirty: true };
  it('branches from the caller’s branch, committing first when files are changed', () => {
    expect(ownBranchPlan(facts)).toEqual({ kind: 'branch', branch: 'me/feature', commit: true });
    expect(ownBranchPlan({ ...facts, dirty: false })).toEqual({ kind: 'branch', branch: 'me/feature', commit: false });
  });
  it('refuses as the across-computers rule does, in its own words', () => {
    expect(ownBranchPlan({ ...facts, underWay: 'rebase' })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/rebase is under way/) });
    expect(ownBranchPlan({ ...facts, branch: null })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/no branch for the part to come back to/) });
    expect(ownBranchPlan({ ...facts, branch: 'main' })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/never commits your work onto a base branch/) });
    expect(ownBranchPlan({ ...facts, plainFolder: true })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/plain folder/) });
  });
  it('leaves the across-computers answer as it was', () => {
    const across: CallerFacts = { ...facts, sameProject: true, machine: 'Mac mini', keptOff: false, origin: true };
    expect(callerPlan(across)).toEqual({ kind: 'push', branch: 'me/feature', commit: true });
    expect(callerPlan({ ...across, origin: false })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/no `origin`/) });
    expect(callerPlan({ ...across, branch: 'main' })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/never pushes a base branch/) });
  });
});

describe('ownReportLine', () => {
  it('names the branch and commit to merge, or that there is nothing yet', () => {
    expect(ownReportLine('me/part', B, own.from, 'merge_part')).toBe('Its work is on `me/part` at bbbbbbb, branched from `me/feature` at aaaaaaa. Nothing is merged on its own: call merge_part with its id to bring it into your branch.');
    expect(ownReportLine('me/part', A, own.from, 'merge_part')).toMatch(/made no commits/);
    expect(ownReportLine(null, null, own.from, 'merge_part')).toMatch(/nothing to merge/);
  });
});

describe('clean-up keeps a part’s unmerged work', () => {
  const stale: AutoFacts = { sessionId: 'p', state: 'done', merged: false, complete: true, archived: false, lastActivityAt: 0, uncommitted: 0, unpushed: 0, guestWriting: false, reviewOpen: false, workflowRunning: false, foreman: false, mergeRemoves: false };
  it('keeps commits never merged back, even when pushed, and what git could not say', () => {
    expect(autoRemovalOf([{ ...stale, unmerged: 2 }], 7, 1e12).kept).toEqual([{ sessionId: 'p', reason: expect.any(String), why: 'Kept: 2 commits on its branch were never merged back.' }]);
    expect(autoRemovalOf([{ ...stale, unmerged: Number.NaN }], 7, 1e12).kept[0]!.why).toMatch(/could not tell whether its work was merged back/);
  });
  it('lets it go once merged, and leaves other sessions as they were', () => {
    expect(autoRemovalOf([{ ...stale, unmerged: 0 }], 7, 1e12).remove).toEqual(['p']);
    expect(autoRemovalOf([stale], 7, 1e12).remove).toEqual(['p']);
  });
});

describe('the record travels through the Persistence facade', () => {
  it.each([['memory', memoryPersistence], ['sqlite', () => sqlitePersistence()]] as const)('%s: kept on the row, changed in place, cleared', async (_name, make) => {
    const db = make();
    const row = { id: 'p', title: 'Part', agent: 'claude', state: 'done', note: '', startedIn: null, startedFolderId: null, landedIn: null, worktreePath: null, branch: null, worktreeDiscarded: false, groupId: null, createdAt: 1, updatedAt: 1, ownWorktree: own } as const;
    await db.insertSession(row);
    expect((await db.getSession('p'))!.ownWorktree).toEqual(own);
    const merged: OwnWorktree = { ...own, head: B, merge: { status: 'merged', head: B, into: C, at: 2 } };
    await db.updateSession('p', { ownWorktree: merged });
    expect((await db.getSession('p'))!.ownWorktree).toEqual(merged);
    await db.updateSession('p', { ownWorktree: null });
    expect((await db.getSession('p'))!.ownWorktree).toBeUndefined();
  });
});

describe('which way merge_part tries a merge, by git\'s version', () => {
  it('reads git\'s own words', () => {
    expect(parseGitVersion('git version 2.34.1')).toEqual([2, 34, 1]);
    expect(parseGitVersion('git version 2.39.5 (Apple Git-154)')).toEqual([2, 39, 5]);
    expect(parseGitVersion('git version 2.45.2.windows.1')).toEqual([2, 45, 2]);
    expect(parseGitVersion('git version 2.40')).toEqual([2, 40, 0]);
    expect(parseGitVersion('nonsense')).toBeNull();
  });

  it.each([
    [[2, 38, 0], 'merge-tree'],
    [[3, 0, 0], 'merge-tree'],
    [[2, 37, 9], 'worktree'],
    [[2, 34, 1], 'worktree'],
    [[2, 17, 0], 'worktree'],
    [[2, 16, 6], 'too-old'],
    [[1, 9, 0], 'too-old'],
    [null, 'merge-tree'],
  ] as const)('%o: %s', (version, way) => expect(trialWay(version)).toBe(way));
});

describe('a part on another computer: its record and its state', () => {
  const MINI = { id: 'mini', name: 'Mac mini' };
  const part = { intoId: 'lead', from: { branch: 'lead', sha: A } };
  const child = { childId: 'p1', parentId: 'lead', machine: MINI, title: 'Parser', project: 'app', startedAt: 1, part };
  const record: ElsewhereRecord = { ...NO_ELSEWHERE, children: [child] };

  it('keeps only safe branch names, and reads the record back', () => {
    for (const ok of ['kestrel/parser', 'matt/a-b_c.1']) expect(isBranchName(ok)).toBe(true);
    for (const bad of ['', '-x', '/x', 'x/', 'a..b', 'a b', 'x.lock', 'a//b', 'a~1']) expect(isBranchName(bad)).toBe(false);
    const full = { ...part, branch: 'kestrel/parser', head: B, pushed: true, merge: { status: 'merged', head: B, into: C, at: 2 } };
    expect(sanitizePartElsewhere(full)).toEqual(full);
    expect(sanitizePartElsewhere({ ...part, branch: '--evil', pushed: 'yes' })).toEqual(part);
    expect(asElsewhereRecord(JSON.parse(JSON.stringify({ ...record, children: [{ ...child, part: full }] }))).children[0]!.part).toEqual(full);
    expect(asElsewhereRecord({ ...record, children: [{ ...child, part: { intoId: 'lead' } }] }).children[0]).not.toHaveProperty('part');
  });

  it('a report to its parent names its branch and head, which are kept; a merge recorded before stays', () => {
    const merged = { ...record, children: [{ ...child, part: { ...part, head: C, merge: { status: 'merged' as const, head: C, into: A, at: 1 } } }] };
    const verdict = reportVerdict(merged, 'mini', { reportId: 'r1', fromId: 'p1', toId: 'lead', as: 'parent', text: 'Done.', branch: { name: 'kestrel/parser', sha: B, pushed: true } });
    expect(verdict.deliver && verdict.record.children[0]!.part).toEqual({ ...part, branch: 'kestrel/parser', head: B, pushed: true, merge: { status: 'merged', head: C, into: A, at: 1 } });
    // A child that is no part keeps none.
    const plain = { ...record, children: [{ ...child, part: undefined }] };
    const told = reportVerdict(plain, 'mini', { reportId: 'r2', fromId: 'p1', toId: 'lead', as: 'parent', text: 'Done.', branch: { name: 'x', sha: B, pushed: true } });
    expect(told.deliver && told.record.children[0]!.part).toBeUndefined();
    expect(withReportedBranch(part, { name: 'b', sha: B, pushed: false })).toEqual({ ...part, branch: 'b', head: B, pushed: false });
  });

  it('stands by the one rule, from its head and its record, with its computer\'s name', () => {
    const reported = { ...part, branch: 'kestrel/parser', head: B };
    expect(partViewElsewhere('running', reported, 'Mac mini')).toEqual({ state: 'working', on: 'Mac mini', branch: 'kestrel/parser', from: part.from });
    expect(partViewElsewhere('done', reported, 'Mac mini')?.state).toBe(partState('done', reported));
    expect(partViewElsewhere('done', { ...reported, merge: { status: 'conflict', head: B, into: A, files: ['x'], at: 1 } }, 'Mac mini')).toMatchObject({ state: 'conflict', files: ['x'] });
    const sessions = [{ id: 'p1', state: 'done' as const }, { id: 'other', state: 'done' as const }];
    const drawn = withPartsElsewhere(sessions, { ...record, children: [{ ...child, part: reported }] });
    expect(drawn[0]).toMatchObject({ part: { state: 'awaiting-merge', on: 'Mac mini' } });
    expect(drawn[1]).toBe(sessions[1]);
    expect(withPartsElsewhere(sessions, NO_ELSEWHERE)).toBe(sessions);
    expect(withPartElsewhere(record, 'nobody', part)).toBeNull();
    expect(withPartElsewhere(record, 'p1', reported)?.children[0]!.part).toEqual(reported);
  });
});
