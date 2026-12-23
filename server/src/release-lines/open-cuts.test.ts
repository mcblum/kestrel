// Finding an open release cut on the host (release-lines-plan.md, B.6), from gh's and glab's own answers.
import { describe, expect, it } from 'vitest';
import { openCutArgs, openCutIn, openCutOnHost } from './open-cuts.ts';

describe('openCutIn', () => {
  it('finds an open request from a cut branch, under any prefix, and ignores the rest', () => {
    const gh = JSON.stringify([{ url: 'https://github.com/o/r/pull/3', headRefName: 'feat/x' }, { url: 'https://github.com/o/r/pull/4', headRefName: 'kestrel/release-cut/1.2.4' }]);
    expect(openCutIn('github', gh)).toBe('https://github.com/o/r/pull/4');
    const glab = JSON.stringify([{ web_url: 'https://gitlab.example.com/o/r/-/merge_requests/9', source_branch: 'release-cut/1.2.4' }]);
    expect(openCutIn('gitlab', glab)).toBe('https://gitlab.example.com/o/r/-/merge_requests/9');
    expect(openCutIn('github', JSON.stringify([{ url: 'https://github.com/o/r/pull/5', headRefName: 'release-cut-notes' }]))).toBeNull();
    expect(openCutIn('github', '{}')).toBeNull();
  });

  it('asks each host for open requests into the line', async () => {
    expect(openCutArgs('github', 'stable-1-2')).toEqual(['gh', ['pr', 'list', '--base=stable-1-2', '--state=open', '--limit', '1000', '--json', 'url,headRefName']]);
    expect(openCutArgs('gitlab', 'release/1.2')).toEqual(['glab', ['api', '--paginate', 'projects/:id/merge_requests?state=opened&target_branch=release%2F1.2&per_page=100']]);
    const asked: string[][] = [];
    expect(await openCutOnHost('/repo', 'github', 'stable-1-2', async (bin, args) => { asked.push([bin, ...args]); return { stdout: '[]' }; })).toBeNull();
    expect(asked).toHaveLength(1);
  });
});

describe('an open cut past the first page (review round 1, finding 11)', () => {
  it('is found among every open request gh returns, not only its first 30', async () => {
    const many = [...Array.from({ length: 40 }, (_, i) => ({ url: `https://github.com/o/r/pull/${i}`, headRefName: `feat/${i}` })), { url: 'https://github.com/o/r/pull/99', headRefName: 'release-cut/1.2.4' }];
    expect(await openCutOnHost('/repo', 'github', 'stable-1-2', async () => ({ stdout: JSON.stringify(many) }))).toBe('https://github.com/o/r/pull/99');
  });

  it('refuses rather than guesses when the host cannot be asked, or the list reaches gh\'s ceiling', async () => {
    await expect(openCutOnHost('/repo', 'github', 'stable-1-2', async () => { throw new Error('offline'); })).rejects.toThrow(/could not ask the host/);
    const full = Array.from({ length: 1000 }, (_, i) => ({ url: `https://github.com/o/r/pull/${i}`, headRefName: `feat/${i}` }));
    await expect(openCutOnHost('/repo', 'github', 'stable-1-2', async () => ({ stdout: JSON.stringify(full) }))).rejects.toThrow(/1000 or more/);
  });
});
