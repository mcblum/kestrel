import { describe, expect, it } from 'vitest';
import { NOTHING_ARCHIVED, archiveSessions, isArchiveKind, pruneArchived, restoreSession, sanitizeArchived, sessionHidden, setArchived } from './archive.ts';

describe('archiving', () => {
  it('archives and restores one thing, and changes nothing when already so', () => {
    const one = setArchived(NOTHING_ARCHIVED, 'session', 's1', true);
    expect(one.sessions).toEqual(['s1']);
    expect(setArchived(one, 'session', 's1', true)).toBe(one);
    expect(setArchived(one, 'session', 's1', false).sessions).toEqual([]);
    expect(setArchived(one, 'project', 'p1', true)).toEqual({ sessions: ['s1'], projects: ['p1'], groups: [] });
  });
  it('hides a session that is archived, in an archived group, or in an archived project', () => {
    const archived = { sessions: ['a'], projects: ['p'], groups: ['g'] };
    expect(sessionHidden({ id: 'a', groupId: null, projectId: null }, archived)).toBe(true);
    expect(sessionHidden({ id: 'b', groupId: 'g', projectId: null }, archived)).toBe(true);
    expect(sessionHidden({ id: 'c', groupId: null, projectId: 'p' }, archived)).toBe(true);
    expect(sessionHidden({ id: 'd', groupId: 'other', projectId: 'q' }, archived)).toBe(false);
  });
  it('forgets ids that no longer exist', () => {
    const archived = { sessions: ['a', 'gone'], projects: ['p'], groups: [] };
    expect(pruneArchived(archived, { sessions: new Set(['a']), projects: new Set(['p']), groups: new Set() })).toEqual({ sessions: ['a'], projects: ['p'], groups: [] });
    const same = { sessions: ['a'], projects: [], groups: [] };
    expect(pruneArchived(same, { sessions: new Set(['a']), projects: new Set(), groups: new Set() })).toBe(same);
  });
  it('archives a session with those under it, and restoring it brings back only what that archive put away', () => {
    const childFirst = setArchived(NOTHING_ARCHIVED, 'session', 'child', true);
    const both = archiveSessions(childFirst, 'top', ['top', 'child', 'other']);
    // `child` was archived by itself before: it is not the parent archive's to bring back.
    expect(both).toEqual({ sessions: ['child', 'top', 'other'], projects: [], groups: [], along: { top: ['other'] } });
    expect(archiveSessions(both, 'top', ['top', 'child', 'other'])).toBe(both);
    expect(setArchived(both, 'session', 'top', false)).toEqual({ sessions: ['child'], projects: [], groups: [] });
    expect(restoreSession(both, 'nope')).toBe(both);
  });
  it('a session restored by itself is no longer brought back with the one above it', () => {
    const both = archiveSessions(NOTHING_ARCHIVED, 'top', ['top', 'a', 'b']);
    const withoutA = restoreSession(both, 'a');
    expect(withoutA).toEqual({ sessions: ['top', 'b'], projects: [], groups: [], along: { top: ['b'] } });
    const again = setArchived(withoutA, 'session', 'a', true);
    expect(restoreSession(again, 'top')).toEqual({ sessions: ['a'], projects: [], groups: [] });
  });
  it('archiving the top one again, after one under it was restored, keeps what the first archive took', () => {
    const both = archiveSessions(NOTHING_ARCHIVED, 'top', ['top', 'a', 'b']);
    const again = archiveSessions(restoreSession(both, 'a'), 'top', ['top', 'a', 'b']);
    expect(again.along).toEqual({ top: ['b', 'a'] });
    expect(restoreSession(again, 'top')).toEqual(NOTHING_ARCHIVED);
  });
  it('keeps what went along only between sessions still archived, through storage and pruning', () => {
    expect(sanitizeArchived({ sessions: ['top', 'a'], along: { top: ['a', 'gone', 'top'], other: ['a'], bad: 3 } })).toEqual({ sessions: ['top', 'a'], projects: [], groups: [], along: { top: ['a'] } });
    const both = archiveSessions(NOTHING_ARCHIVED, 'top', ['top', 'a']);
    expect(pruneArchived(both, { sessions: new Set(['top']), projects: new Set(), groups: new Set() })).toEqual({ sessions: ['top'], projects: [], groups: [] });
  });
  it('keeps only well-formed stored data', () => {
    expect(sanitizeArchived({ sessions: ['a', 1, 'a'], projects: 'x' })).toEqual({ sessions: ['a'], projects: [], groups: [] });
    expect(sanitizeArchived(null)).toEqual(NOTHING_ARCHIVED);
    expect(isArchiveKind('group')).toBe(true);
    expect(isArchiveKind('tab')).toBe(false);
  });
});
