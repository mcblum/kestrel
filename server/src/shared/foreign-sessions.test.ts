import { describe, expect, it } from 'vitest';
import { isInside, isKestrelOwn, newestFirst, type ForeignSession, type KestrelOwn } from '@kestrel/agent-contract/shared/foreign-sessions';

const own: KestrelOwn = { agentSessionIds: new Set(['known-1']), dataDirs: ['/data/kestrel', '/data/kestrel-dev/'] };

describe('isKestrelOwn', () => {
  it('is Kestrel’s when its id is some session’s agentSessionId', () => {
    expect(isKestrelOwn({ id: 'known-1', folder: '/work/bakery' }, own)).toBe(true);
  });

  it('is Kestrel’s when its folder is one of Kestrel’s data folders or inside one', () => {
    expect(isKestrelOwn({ id: 'a', folder: '/data/kestrel/worktrees/bakery-1' }, own)).toBe(true);
    expect(isKestrelOwn({ id: 'b', folder: '/data/kestrel-dev/scratch' }, own)).toBe(true);
    expect(isKestrelOwn({ id: 'c', folder: '/data/kestrel' }, own)).toBe(true);
  });

  it('is Kestrel’s when Codex recorded Kestrel as its originator', () => {
    expect(isKestrelOwn({ id: 'd', folder: '/work/bakery', originator: 'kestrel' }, own)).toBe(true);
    expect(isKestrelOwn({ id: 'e', folder: '/work/bakery', originator: 'Codex Desktop' }, own)).toBe(false);
  });

  it('is not Kestrel’s otherwise, a folder that only starts with the same letters included', () => {
    expect(isKestrelOwn({ id: 'f', folder: '/work/bakery' }, own)).toBe(false);
    expect(isKestrelOwn({ id: 'g', folder: '/data/kestrel-old/bakery' }, own)).toBe(false);
    expect(isKestrelOwn({ id: 'h', folder: null }, own)).toBe(false);
  });
});

describe('isInside', () => {
  it('compares whole segments, and Windows separators alike', () => {
    expect(isInside('C:\\Users\\sample\\.kestrel\\worktrees\\x', 'C:\\Users\\sample\\.kestrel')).toBe(true);
    expect(isInside('/a/bc', '/a/b')).toBe(false);
    expect(isInside('/a/b/', '/a/b')).toBe(true);
    expect(isInside('/a/b', '')).toBe(false);
  });
});

describe('newestFirst', () => {
  it('orders by when each was last active', () => {
    const at = (id: string, updatedAt: number): ForeignSession => ({ id, title: id, folder: null, createdAt: 0, updatedAt, origin: 'Codex' });
    expect([at('old', 1), at('new', 3), at('mid', 2)].sort(newestFirst).map((s) => s.id)).toEqual(['new', 'mid', 'old']);
  });
});
