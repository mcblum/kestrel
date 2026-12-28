import { describe, expect, it } from 'vitest';
import { stampSet, type Fields } from '@kestrel/agent-contract/sidebar';
import { arriving, autoOfBook, autoRemovalOn, bookScopeOf, DEFAULT_AUTO_REMOVAL, failedRunKeepDays, fieldsOfPolicy, idleDaysProblem, localPolicies, migrationOf, policiesOfBook, travelling } from './account-cleanup.ts';
import { GLOBAL_POLICY, NO_CLEANUP, type CleanupPolicy } from './cleanup-policy.ts';

const ALL: CleanupPolicy = { archive: true, removeWorktree: true, deleteBranch: true };
const REPO = 'github.com/acme/app';
const book = (values: Record<string, unknown>, at = 10): Fields => stampSet({}, values as never, at);

describe('the clean-up book', () => {
  it('reads a policy per scope, and a cleared project policy is none', () => {
    const b = book({ ...fieldsOfPolicy(GLOBAL_POLICY, ALL), ...fieldsOfPolicy(`account|${REPO}`, NO_CLEANUP), ...fieldsOfPolicy('folder-1', null) });
    expect(policiesOfBook(b)).toEqual({ [GLOBAL_POLICY]: ALL, [`account|${REPO}`]: NO_CLEANUP });
  });

  it('names a project by its repository, and a plain folder by its id', () => {
    expect(bookScopeOf({ id: 'p1', repos: [REPO] })).toBe(`account|${REPO}`);
    expect(bookScopeOf({ id: 'p2', repos: [] })).toBe('p2');
    const b = book({ ...fieldsOfPolicy(`account|${REPO}`, ALL), ...fieldsOfPolicy('p2', NO_CLEANUP), ...fieldsOfPolicy('account|elsewhere/x', ALL) });
    expect(localPolicies(b, [{ id: 'p1', repos: [REPO] }, { id: 'p2', repos: [] }])).toEqual({ p1: ALL, p2: NO_CLEANUP });
  });

  it('fills the automatic removal’s defaults: on for nodes, off for desktops, 7 days', () => {
    expect(autoOfBook({})).toEqual(DEFAULT_AUTO_REMOVAL);
    expect(autoRemovalOn(autoOfBook({}), 'node')).toBe(true);
    expect(autoRemovalOn(autoOfBook({}), 'app')).toBe(false);
    expect(autoOfBook(book({ 'auto|node': false, 'auto|desktop': true, idleDays: 30 }))).toEqual({ node: false, desktop: true, idle: false, idleDays: 30, failedRuns: true, failedRunDays: 7 });
    expect(autoOfBook(book({ idleDays: 500 })).idleDays).toBe(7);
    expect(autoOfBook(book({ failedRunDays: 0 })).failedRunDays).toBe(0);
    expect(autoOfBook(book({ failedRunDays: 91 })).failedRunDays).toBe(7);
    expect(travelling(book({ failedRunDays: 0 }), new Set()).failedRunDays?.[1]).toBe(0);
    // Idle removal is on for every computer, unless the removal was turned off by hand before it had a switch of its own.
    expect(autoOfBook({}).idle).toBe(true);
    expect(autoOfBook(book({ 'auto|desktop': false })).idle).toBe(false);
    expect(autoOfBook(book({ 'auto|node': false, idle: true })).idle).toBe(true);
    expect(failedRunKeepDays(autoOfBook({}))).toBe(7);
    expect(failedRunKeepDays(autoOfBook(book({ failedRuns: false, failedRunDays: 3 })))).toBe(Infinity);
    expect(Object.keys(travelling(book({ idle: false, failedRuns: false }), new Set())).sort()).toEqual(['failedRuns', 'idle']);
    expect(idleDaysProblem(0)).toMatch(/1 to 90/);
    expect(idleDaysProblem(1.5)).toMatch(/whole number/);
    expect(idleDaysProblem(90)).toBeNull();
  });

  it('sends neither a plain folder’s policy nor one of a project kept off, and takes in only its own fields', () => {
    const b = book({ ...fieldsOfPolicy(GLOBAL_POLICY, ALL), ...fieldsOfPolicy(`account|${REPO}`, ALL), ...fieldsOfPolicy('account|kept/off', ALL), ...fieldsOfPolicy('p2', ALL), 'auto|node': false, idleDays: 3, other: 1 });
    const out = travelling(b, new Set(['account|kept/off']));
    expect(Object.keys(policiesOfBook(out)).sort()).toEqual([GLOBAL_POLICY, `account|${REPO}`]);
    expect(out['auto|node']?.[1]).toBe(false);
    expect(out.idleDays?.[1]).toBe(3);
    expect(out.other).toBeUndefined();
    expect(Object.keys(policiesOfBook(arriving(b))).sort()).toEqual([GLOBAL_POLICY, `account|${REPO}`, 'account|kept/off']);
  });

  it('migrates a local setting only when it turns something on', () => {
    expect(migrationOf({ [GLOBAL_POLICY]: NO_CLEANUP }, () => null)).toEqual({});
    expect(migrationOf({}, () => null)).toEqual({});
    const fields = migrationOf({ [GLOBAL_POLICY]: { ...NO_CLEANUP, archive: true }, p1: ALL, gone: ALL }, (id) => (id === 'p1' ? `account|${REPO}` : null));
    expect(policiesOfBook(book(fields))).toEqual({ [GLOBAL_POLICY]: { ...NO_CLEANUP, archive: true }, [`account|${REPO}`]: ALL });
  });
});
