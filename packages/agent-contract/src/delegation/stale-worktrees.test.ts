import { describe, expect, test } from 'vitest';
import { autoRemovalOf, KEPT_FOR_RETRY, bulkLoss, chosenToRemove, worktreeStateText, cleanupLine, isBulkRemoval, orderRows, rowsToRemove, reasonText, RECENTLY_USED_MS, removableInBulk, sizeText, staleReason, summarize, type AutoFacts, type WorktreeRow } from './stale-worktrees.ts';

const STALE_AFTER_DAYS = 14;

const DAY = 24 * 60 * 60 * 1000;
const now = 100 * DAY;
const facts = (over = {}) => ({ state: 'done' as const, merged: false, archived: false, lastActivityAt: now - 2 * DAY, ...over });
const row = (over: Partial<WorktreeRow> = {}): WorktreeRow => ({ sessionId: 's', title: 'A', project: 'P', path: '/w', branch: 'b', bytes: 1024 ** 2, reason: null, uncommitted: 0, unmerged: 0, unpushed: 0, safe: false, lastActivityAt: now, session: 'idle', ...over });

describe('which worktrees are suggested for cleanup', () => {
  test('a merged pull request, an archived session, or two weeks without activity', () => {
    expect(staleReason(facts({ merged: true }), now, STALE_AFTER_DAYS)).toBe('merged');
    expect(staleReason(facts({ archived: true }), now, STALE_AFTER_DAYS)).toBe('archived');
    expect(staleReason(facts({ lastActivityAt: now - STALE_AFTER_DAYS * DAY }), now, STALE_AFTER_DAYS)).toBe('idle');
    expect(staleReason(facts({ lastActivityAt: now - STALE_AFTER_DAYS * DAY + 1 }), now, STALE_AFTER_DAYS)).toBeNull();
    expect(staleReason(facts(), now, STALE_AFTER_DAYS)).toBeNull();
  });
  test('the strongest reason wins', () => {
    expect(staleReason(facts({ merged: true, archived: true, lastActivityAt: 0 }), now, STALE_AFTER_DAYS)).toBe('merged');
    expect(staleReason(facts({ archived: true, lastActivityAt: 0 }), now, STALE_AFTER_DAYS)).toBe('archived');
  });
  test('not a session used in the last day, even with a merged pull request, unless it is archived', () => {
    const recent = now - RECENTLY_USED_MS + 1;
    expect(staleReason(facts({ merged: true, lastActivityAt: recent }), now, STALE_AFTER_DAYS)).toBeNull();
    expect(staleReason(facts({ merged: true, lastActivityAt: now - RECENTLY_USED_MS }), now, STALE_AFTER_DAYS)).toBe('merged');
    expect(staleReason(facts({ archived: true, lastActivityAt: recent }), now, STALE_AFTER_DAYS)).toBe('archived');
    // Archived and merged, but just used: suggested as archived, so it is not removed with the merged ones.
    expect(staleReason(facts({ archived: true, merged: true, lastActivityAt: recent }), now, STALE_AFTER_DAYS)).toBe('archived');
  });
  test('a session marked complete, however recently it was used, after merged', () => {
    expect(staleReason(facts({ complete: true, lastActivityAt: now - 1 }), now, STALE_AFTER_DAYS)).toBe('complete');
    expect(staleReason(facts({ complete: true, archived: true }), now, STALE_AFTER_DAYS)).toBe('complete');
    expect(staleReason(facts({ complete: true, merged: true }), now, STALE_AFTER_DAYS)).toBe('merged');
  });
  test('idle after the days it is given', () => {
    expect(staleReason(facts({ lastActivityAt: now - 7 * DAY }), now, 7)).toBe('idle');
    expect(staleReason(facts({ lastActivityAt: now - 7 * DAY + 1 }), now, 7)).toBeNull();
  });
  test('never a session that is working or waiting on the user', () => {
    for (const state of ['running', 'attention'] as const) expect(staleReason(facts({ state, merged: true, archived: true, lastActivityAt: 0 }), now, STALE_AFTER_DAYS)).toBeNull();
    expect(staleReason(facts({ state: 'interrupted', merged: true }), now, STALE_AFTER_DAYS)).toBe('merged');
  });
});

describe('what loses nothing by going', () => {
  test('any suggested worktree with no uncommitted file, whatever the reason', () => {
    for (const reason of ['merged', 'complete', 'archived', 'idle'] as const) expect(removableInBulk({ reason, uncommitted: 0, unpushed: 0 })).toBe(true);
  });
  test('not one with uncommitted files, one that is not suggested, or one git could not be asked about', () => {
    expect(removableInBulk({ reason: 'merged', uncommitted: 2, unpushed: 0 })).toBe(false);
    expect(removableInBulk({ reason: 'archived', uncommitted: 1, unpushed: 0 })).toBe(false);
    expect(removableInBulk({ reason: null, uncommitted: 0, unpushed: 0 })).toBe(false);
    expect(removableInBulk({ reason: 'merged', uncommitted: Number.NaN, unpushed: 0 })).toBe(false);
    expect(removableInBulk({ reason: 'merged', uncommitted: 0, unpushed: 1 })).toBe(false);
  });
});

describe('how the list reads', () => {
  test('says why each is suggested', () => {
    expect(reasonText('merged', now, now)).toBe('Its pull request is merged');
    expect(reasonText('archived', now, now)).toBe('Its session is archived');
    expect(reasonText('complete', now, now)).toBe('Its session is marked complete');
    expect(reasonText('idle', now, now - 20 * DAY)).toBe('No activity for 20 days');
    expect(reasonText('idle', now, now - DAY)).toBe('No activity for 1 day');
  });
  test('sizes in the unit that fits', () => {
    expect([sizeText(3.6 * 1024 ** 3), sizeText(412 * 1024 ** 2), sizeText(8 * 1024), sizeText(10)]).toEqual(['3.6 GB', '412 MB', '8 KB', '1 KB']);
  });
  test('counts what is suggested and what can go at once, and words the Overview line', () => {
    const rows = [row({ reason: 'merged', safe: true, bytes: 1024 ** 3 }), row({ reason: 'idle', bytes: 1024 ** 3 }), row({ reason: null, bytes: 5 * 1024 ** 3 }), row({ reason: 'archived', bytes: null })];
    const summary = summarize(rows);
    expect(summary).toEqual({ stale: { count: 3, bytes: 2 * 1024 ** 3 }, safe: { count: 1, bytes: 1024 ** 3 } });
    expect(cleanupLine(summary)).toBe('3 worktrees can be cleaned up (2.0 GB)');
    expect(cleanupLine(summarize([row({ reason: 'idle', bytes: null })]))).toBe('1 worktree can be cleaned up');
    expect(cleanupLine(summarize([row()]))).toBeNull();
  });
  test('lists the suggested ones first, strongest reason first, then the largest', () => {
    const rows = [row({ title: 'fresh', bytes: 9 }), row({ title: 'idle', reason: 'idle' }), row({ title: 'small', reason: 'merged', bytes: 1 }), row({ title: 'big', reason: 'merged', bytes: 5 }), row({ title: 'arch', reason: 'archived' })];
    expect(orderRows(rows).map((r) => r.title)).toEqual(['big', 'small', 'arch', 'idle', 'fresh']);
  });
});

describe('removing several at once', () => {
  const rows = [
    row({ title: 'merged', reason: 'merged', safe: true }),
    row({ title: 'dirty', reason: 'archived', uncommitted: 2 }),
    row({ title: 'old', reason: 'idle', unmerged: 4 }),
    row({ title: 'also dirty', reason: 'idle', uncommitted: 1 }),
    row({ title: 'in use', reason: null, uncommitted: 9 }),
  ];
  test('"safe" takes only what loses nothing; "stale" takes every suggested one and never one in use', () => {
    expect(rowsToRemove(rows, 'safe').map((r) => r.title)).toEqual(['merged']);
    expect(rowsToRemove(rows, 'stale').map((r) => r.title)).toEqual(['merged', 'dirty', 'old', 'also dirty']);
  });
  test('says what removing every suggested one loses: the uncommitted files, by session; never the one in use', () => {
    expect(bulkLoss(rows)).toEqual({ files: 3, sessions: ['dirty', 'also dirty'] });
    expect(bulkLoss([rows[0]!, rows[2]!])).toEqual({ files: 0, sessions: [] });
  });
  test('only the two kinds are accepted', () => {
    expect([isBulkRemoval('safe'), isBulkRemoval('stale'), isBulkRemoval('all'), isBulkRemoval(undefined)]).toEqual([true, true, false, false]);
  });
});

describe('removing by itself (worker-nodes.md 17.2)', () => {
  const auto = (over: Partial<AutoFacts> = {}): AutoFacts => ({ ...facts(), sessionId: 's', uncommitted: 0, unpushed: 0, guestWriting: false, reviewOpen: false, workflowRunning: false, foreman: false, mergeRemoves: false, ...over });

  test('removes what is stale and safe, oldest activity first', () => {
    const plan = autoRemovalOf([auto({ sessionId: 'new', archived: true, lastActivityAt: now - DAY }), auto({ sessionId: 'old', lastActivityAt: now - 30 * DAY }), auto({ sessionId: 'fresh' })], 7, now);
    expect(plan).toEqual({ remove: ['old', 'new'], kept: [] });
  });

  test('keeps work that lives nowhere else, and says why in the user’s words', () => {
    const plan = autoRemovalOf([
      auto({ sessionId: 'dirty', archived: true, uncommitted: 2 }),
      auto({ sessionId: 'local', archived: true, unpushed: 3 }),
      auto({ sessionId: 'one', archived: true, unpushed: 1 }),
      auto({ sessionId: 'unknown', archived: true, uncommitted: Number.NaN }),
      auto({ sessionId: 'guest', archived: true, guestWriting: true }),
      auto({ sessionId: 'review', archived: true, reviewOpen: true }),
      auto({ sessionId: 'run', merged: true, workflowRunning: true }),
      auto({ sessionId: 'foreman', lastActivityAt: now - 30 * DAY, foreman: true }),
      auto({ sessionId: 'busy', archived: true, state: 'running' }),
    ], 7, now);
    expect(plan.remove).toEqual([]);
    expect(plan.kept.map((k) => [k.sessionId, k.why])).toEqual([
      ['dirty', 'Kept: 2 files in it are not committed.'],
      ['local', 'Kept: 3 commits on its branch were never pushed.'],
      ['one', 'Kept: 1 commit on its branch was never pushed.'],
      ['unknown', 'Kept: Kestrel could not tell whether everything in it is committed.'],
      ['guest', 'Kept: a session is working in it.'],
      ['review', 'Kept: a review of its work is under way.'],
      ['run', 'Kept: a workflow run is using it.'],
      ['foreman', 'Kept: it is a factory’s foreman, which waits in it for requests.'],
    ]);
  });

  test('with the idle age ignored, takes every safe worktree of a session that is not working', () => {
    const plan = autoRemovalOf([auto({ sessionId: 'fresh', lastActivityAt: now - 1 }), auto({ sessionId: 'busy', state: 'attention' }), auto({ sessionId: 'foreman', lastActivityAt: now - 1, foreman: true })], 7, now, { ignoreIdle: true });
    expect(plan.remove).toEqual(['fresh']);
    // A low disk does not take a factory's foreman's worktree either: it would leave the next request with nowhere to run.
    expect(plan.kept.map((k) => k.sessionId)).toEqual(['foreman']);
  });

  test('a worktree kept for Retry stage goes only when the user asked, not for idle days, a merge or a low disk', () => {
    const kept = { keptForRetry: true, lastActivityAt: now - 30 * DAY };
    const rows = [auto({ sessionId: 'idle', ...kept }), auto({ sessionId: 'merged', ...kept, merged: true })];
    for (const opts of [{}, { ignoreIdle: true }]) {
      const plan = autoRemovalOf(rows, 7, now, opts);
      expect(plan.remove).toEqual([]);
      expect(plan.kept.map((k) => k.why)).toEqual([KEPT_FOR_RETRY, KEPT_FOR_RETRY]);
    }
    expect(autoRemovalOf([auto({ sessionId: 'complete', ...kept, complete: true }), auto({ sessionId: 'archived', ...kept, archived: true })], 7, now, { ignoreIdle: true }).remove).toEqual(['complete', 'archived']);
  });
});

describe('removing the worktrees chosen on Settings → Storage (worker-nodes.md 18.3)', () => {
  test('takes only the chosen ones that lose nothing, and says why each other one stays', () => {
    const rows = [
      row({ sessionId: 'a', title: 'Safe', reason: 'merged', safe: true }),
      row({ sessionId: 'b', title: 'Dirty', reason: 'merged', uncommitted: 2 }),
      row({ sessionId: 'c', title: 'Ahead', reason: 'idle', unpushed: 1 }),
      row({ sessionId: 'd', title: 'Fresh' }),
      row({ sessionId: 'e', title: 'Unknown', reason: 'idle', uncommitted: Number.NaN }),
      row({ sessionId: 'f', title: 'Not chosen', reason: 'merged', safe: true }),
    ];
    const { take, kept } = chosenToRemove(rows, ['a', 'b', 'c', 'd', 'e', 'gone', 'a']);
    expect(take.map((r) => r.sessionId)).toEqual(['a']);
    expect(kept).toEqual([
      { title: 'Dirty', reason: 'It has 2 uncommitted files, so it is kept.' },
      { title: 'Ahead', reason: 'It has 1 commit not pushed, so it is kept.' },
      { title: 'Fresh', reason: 'It is not suggested for cleanup, so it is kept.' },
      { title: 'Unknown', reason: 'Git could not say whether it has uncommitted files, so it is kept.' },
      { title: 'gone', reason: 'Its worktree is no longer on disk.' },
    ]);
  });
});

test("a row's state on Storage says what keeps it, or that it is safe", () => {
  expect(worktreeStateText(row({ reason: 'merged', safe: true }))).toBe('Safe to remove');
  expect(worktreeStateText(row({ reason: 'merged', uncommitted: 3 }))).toBe('Uncommitted files');
  expect(worktreeStateText(row({ reason: 'idle', unpushed: 2 }))).toBe('Unpushed commits');
  expect(worktreeStateText(row({ uncommitted: -1 }))).toBe('Not known');
  expect(worktreeStateText(row({}))).toBe('In use');
});
