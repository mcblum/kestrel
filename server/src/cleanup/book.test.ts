import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { GLOBAL_POLICY, NO_CLEANUP, type CleanupPolicy } from '@kestrel/settings';
import { CLEANUP_BOOK_KEY, CLEANUP_KEY } from './book.ts';
import { CleanupPrefs } from './prefs.ts';

const ALL: CleanupPolicy = { archive: true, removeWorktree: true, deleteBranch: true };
const REPO = 'github.com/acme/app';

describe('the clean-up prefs over the account book', () => {
  it('takes in a local setting that turns something on, by the project’s repository, and keeps the old key', async () => {
    const db = memoryPersistence();
    await db.putSetting(CLEANUP_KEY, JSON.stringify({ [GLOBAL_POLICY]: ALL, p1: NO_CLEANUP }));
    const prefs = new CleanupPrefs({ settings: db, projects: async () => [{ id: 'p1', repos: [REPO] }] });
    expect(await prefs.all()).toEqual({ [GLOBAL_POLICY]: ALL, p1: NO_CLEANUP });
    expect(await db.getSetting(CLEANUP_BOOK_KEY)).toContain(`account|${REPO}`);
    expect(await db.getSetting(CLEANUP_KEY)).not.toBeNull();
  });

  it('writes nothing from a local setting that is all off', async () => {
    const db = memoryPersistence();
    await db.putSetting(CLEANUP_KEY, JSON.stringify({ [GLOBAL_POLICY]: NO_CLEANUP }));
    const prefs = new CleanupPrefs({ settings: db });
    expect(await prefs.all()).toEqual({});
    expect(JSON.parse((await db.getSetting(CLEANUP_BOOK_KEY))!)).toEqual({});
  });

  it('sets and clears a project’s own policy, and the automatic removal’s switches and idle days', async () => {
    const prefs = new CleanupPrefs({ projects: async () => [{ id: 'p1', repos: [REPO] }, { id: 'plain', repos: [] }] });
    await prefs.set(GLOBAL_POLICY, ALL);
    expect(await prefs.set('p1', NO_CLEANUP)).toEqual({ [GLOBAL_POLICY]: ALL, p1: NO_CLEANUP });
    expect(await prefs.set('plain', NO_CLEANUP)).toEqual({ [GLOBAL_POLICY]: ALL, p1: NO_CLEANUP, plain: NO_CLEANUP });
    expect(await prefs.set('p1', null)).toEqual({ [GLOBAL_POLICY]: ALL, plain: NO_CLEANUP });
    expect(await prefs.auto()).toEqual({ node: true, desktop: false, idle: true, idleDays: 7, failedRuns: true, failedRunDays: 7 });
    expect(await prefs.setAuto({ kind: 'app', on: true, idleDays: 14 })).toEqual({ node: true, desktop: true, idle: true, idleDays: 14, failedRuns: true, failedRunDays: 7 });
  });
});
