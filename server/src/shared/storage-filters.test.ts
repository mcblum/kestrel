import { describe, expect, test } from 'vitest';
import { asStorageFilters, isFilteringStorage, NO_STORAGE_FILTERS, storageRowsShown } from './storage-filters.ts';
import { worktreeSessionStatus, worktreeStateOf } from '@kestrel/agent-contract/shared/stale-worktrees';

const row = (id: string, over: Partial<Parameters<typeof storageRowsShown>[0][number]> = {}) => ({
  id,
  title: `Session ${id}`,
  branch: `matt/${id}`,
  project: 'Kestrel' as string | null,
  uncommitted: 0,
  unpushed: 0,
  safe: false,
  session: 'idle' as const,
  ...over,
});

const rows = [
  row('safe', { safe: true, session: 'archived' }),
  row('busy', { session: 'working' }),
  row('dirty', { uncommitted: 3, session: 'complete' }),
  row('ahead', { unpushed: 2, project: 'Wren' }),
  row('old', { safe: true, session: null as never }),
];

describe('Settings → Storage filters', () => {
  test('no filter shows every row', () => {
    expect(storageRowsShown(rows, NO_STORAGE_FILTERS).map((r) => r.id)).toEqual(['safe', 'busy', 'dirty', 'ahead', 'old']);
  });

  test('the state filter picks by the state the row says', () => {
    const ids = (state: string) => storageRowsShown(rows, asStorageFilters({ state })).map((r) => r.id);
    expect(ids('safe')).toEqual(['safe', 'old']);
    expect(ids('in-use')).toEqual(['busy']);
    expect(ids('uncommitted')).toEqual(['dirty']);
    expect(ids('unpushed')).toEqual(['ahead']);
  });

  test('the session filter picks by session status, and an unknown status passes only "any"', () => {
    expect(storageRowsShown(rows, asStorageFilters({ session: 'archived' })).map((r) => r.id)).toEqual(['safe']);
    expect(storageRowsShown(rows, asStorageFilters({ session: 'complete' })).map((r) => r.id)).toEqual(['dirty']);
    expect(storageRowsShown(rows, asStorageFilters({ session: 'idle' })).map((r) => r.id)).toEqual(['ahead']);
  });

  test('filters combine, and the search matches title, branch and project word by word', () => {
    expect(storageRowsShown(rows, asStorageFilters({ state: 'safe', session: 'archived' })).map((r) => r.id)).toEqual(['safe']);
    expect(storageRowsShown(rows, asStorageFilters({ text: 'wren' })).map((r) => r.id)).toEqual(['ahead']);
    expect(storageRowsShown(rows, asStorageFilters({ text: 'matt/ dirty' })).map((r) => r.id)).toEqual(['dirty']);
  });

  test('saved choices that are not known read as no filter', () => {
    expect(asStorageFilters({ state: 'gone', session: 'sleeping', text: 4 })).toEqual(NO_STORAGE_FILTERS);
    expect(asStorageFilters(null)).toEqual(NO_STORAGE_FILTERS);
    expect(isFilteringStorage(NO_STORAGE_FILTERS)).toBe(false);
    expect(isFilteringStorage(asStorageFilters({ text: '  ' }))).toBe(false);
    expect(isFilteringStorage(asStorageFilters({ session: 'working' }))).toBe(true);
  });
});

describe('a worktree’s session status', () => {
  test('archived wins over complete, complete over what it is doing', () => {
    expect(worktreeSessionStatus({ state: 'running', complete: true, archived: true })).toBe('archived');
    expect(worktreeSessionStatus({ state: 'running', complete: true, archived: false })).toBe('complete');
    expect(worktreeSessionStatus({ state: 'running', archived: false })).toBe('working');
    expect(worktreeSessionStatus({ state: 'attention', archived: false })).toBe('waiting');
    expect(worktreeSessionStatus({ state: 'done', archived: false })).toBe('idle');
    expect(worktreeSessionStatus({ state: 'interrupted', archived: false })).toBe('idle');
  });

  test('the state key matches what the row says', () => {
    expect(worktreeStateOf({ safe: true, uncommitted: 0, unpushed: 0 })).toBe('safe');
    expect(worktreeStateOf({ safe: false, uncommitted: -1, unpushed: 0 })).toBe('unknown');
    expect(worktreeStateOf({ safe: false, uncommitted: 2, unpushed: 1 })).toBe('uncommitted');
    expect(worktreeStateOf({ safe: false, uncommitted: 0, unpushed: 1 })).toBe('unpushed');
    expect(worktreeStateOf({ safe: false, uncommitted: 0, unpushed: 0 })).toBe('in-use');
  });
});
