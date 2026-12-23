// Releasing by pushing a tag (release-lines-plan.md, B.13) on real repositories: exactly the confirmed tag at exactly the
// confirmed commit, looked at again right before the push, never moved, and nothing left in the checkout on a failure.
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotAnswered } from '@kestrel/held';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { publishTo, remoteRef, repoGit, type RepoGit } from './git.ts';
import { versionOfLine } from './versions.ts';
import { TagCuts } from './tag-cut.ts';
import { testRepo, type TestRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));
const config: ReleaseLineConfig = { enabled: true, branchPattern: 'release/{major}.{minor}', developBranch: '', version: { from: 'tag', pattern: 'v{version}' }, prerelease: '', notes: null };

function project() {
  const r = testRepo();
  repos.push(r);
  const first = r.commit('one', { 'a.txt': '1\n' });
  r.git('tag', 'v1.4.0');
  r.git('push', '--quiet', 'origin', 'v1.4.0');
  const head = r.commit('two', { 'a.txt': '2\n' });
  r.push('main');
  return { r, first, head };
}
const cuts = (r: TestRepo, over: { git?: (cwd: string) => RepoGit; config?: ReleaseLineConfig; configOf?: (projectId: string) => ReleaseLineConfig; path?: (projectId: string) => string; turnWaitMs?: number } = {}) => new TagCuts({ config: async (projectId) => over.configOf?.(projectId) ?? over.config ?? config, checkout: async (projectId) => ({ projectId, path: over.path?.(projectId) ?? r.clone }), ...(over.turnWaitMs ? { turnWaitMs: over.turnWaitMs } : {}), baseBranch: async () => '', ...(over.git ? { git: over.git } : {}) });
const ask = (sha: string, version = '1.4.1', line = 'main') => ({ projectId: 'p1', line, version, tag: `v${version}`, sha, confirmed: { tag: `v${version}`, sha } });
const hostTags = (r: TestRepo): string => r.git('--git-dir', r.origin, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/tags');
/** Runs `before` right before the push itself, after every check. */
const atPush = (before: () => void) => (cwd: string): RepoGit => {
  const git = repoGit(cwd);
  return (args, opts) => { if (args[0] === 'push') before(); return git(args, opts); };
};

describe('TagCuts.push', () => {
  it('pushes only the tag, at the commit confirmed, though the line has moved on; no branch, no commit', async () => {
    const { r, head } = project();
    const later = r.commit('three', { 'a.txt': '3\n' });
    r.push('main');
    r.git('tag', 'private-note');
    expect(await cuts(r).push(ask(head))).toEqual({ tag: 'v1.4.1', sha: head, version: '1.4.1', existed: false });
    expect(hostTags(r).split('\n')).toEqual([expect.stringMatching(/^v1\.4\.0 /), `v1.4.1 ${head}`]);
    expect(r.git('--git-dir', r.origin, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads')).toBe(`main ${later}`);
    // Asked again (an answer that was lost): the same tag, nothing pushed.
    expect(await cuts(r, { git: atPush(() => { throw new Error('pushed twice'); }) }).push(ask(head))).toMatchObject({ existed: true });
  });

  it('refuses a tag that is on the host at another commit, and never moves it', async () => {
    const { r, first, head } = project();
    r.git('--git-dir', r.origin, 'update-ref', 'refs/tags/v1.4.1', first);
    await expect(cuts(r).push(ask(head))).rejects.toMatchObject({ message: expect.stringMatching(/already on the host.*never moves or replaces/), field: 'version' });
    expect(hostTags(r)).toContain(`v1.4.1 ${first}`);
  });

  it('refuses one made between the last look and the push', async () => {
    const { r, first, head } = project();
    const git = atPush(() => r.git('--git-dir', r.origin, 'update-ref', 'refs/tags/v1.4.1', first));
    await expect(cuts(r, { git }).push(ask(head))).rejects.toMatchObject({ message: expect.stringMatching(/already on the host/), field: 'version' });
    expect(hostTags(r)).toContain(`v1.4.1 ${first}`);
    expect(r.git('for-each-ref', 'refs/tags/v1.4.1', '--format=%(objectname)')).not.toBe(head);
  });

  it('judges overlapping releases one after the other, whichever project, address and tag, so an older one never follows a newer one', async () => {
    const { r, head } = project();
    // Another project's checkout of the same repository, by another address of it.
    const second = join(r.clone, '..', 'second');
    r.git('clone', '--quiet', pathToFileURL(r.origin).href, second);
    expect(await publishTo(repoGit(second))).not.toBe(await publishTo(repoGit(r.clone)));
    let reached = (): void => undefined;
    let go = (): void => undefined;
    const atItsPush = new Promise<void>((done) => { reached = done; });
    const held = new Promise<void>((done) => { go = done; });
    const git = (cwd: string): RepoGit => {
      const real = repoGit(cwd);
      return async (args, opts) => { if (args[0] === 'push' && args.at(-1)!.endsWith('v1.5.0')) { reached(); await held; } return real(args, opts); };
    };
    const c = cuts(r, { git, path: (projectId) => (projectId === 'p2' ? second : r.clone) });
    const newer = c.push(ask(head, '1.5.0'));
    await atItsPush;
    // Asked while the newer one is judged but not on the host yet.
    let settled = false;
    const older = c.push({ ...ask(head, '1.4.1'), projectId: 'p2' }).finally(() => { settled = true; });
    const refused = expect(older).rejects.toMatchObject({ field: 'version', message: expect.stringMatching(/newer than 1\.5\.0/) });
    await new Promise((next) => setTimeout(next, 500));
    expect(settled).toBe(false);
    go();
    expect(await newer).toMatchObject({ existed: false });
    await refused;
    expect(hostTags(r)).not.toContain('v1.4.1');
    // The refused one holds up nobody.
    expect(await c.push(ask(head, '1.5.1'))).toMatchObject({ existed: false });
  });

  it('refuses one that waits too long for another push, and never pushes it later', async () => {
    const { r, head } = project();
    let go = (): void => undefined;
    const held = new Promise<void>((done) => { go = done; });
    const git = (cwd: string): RepoGit => { const real = repoGit(cwd); return async (args, opts) => { if (args[0] === 'push') await held; return real(args, opts); }; };
    const c = cuts(r, { git, turnWaitMs: 100 });
    const first = c.push(ask(head, '1.4.1'));
    await expect(c.push(ask(head, '1.5.0'))).rejects.toMatchObject({ message: expect.stringMatching(/This tag was not pushed/), field: undefined });
    go();
    await first;
    // The next one has its turn after both.
    expect(await c.push(ask(head, '1.4.2'))).toMatchObject({ existed: false });
    expect(hostTags(r)).not.toContain('v1.5.0');
  });

  it.each([
    ['release lines are turned off', { ...config, enabled: false }, /release lines/i],
    ['the tag pattern is changed', { ...config, version: { from: 'tag' as const, pattern: 'release-{version}' } }, /tag for 1\.5\.0 is release-1\.5\.0/],
  ])('pushes nothing once %s while it waits its turn', async (_what, changed, why) => {
    const { r, head } = project();
    let reached = (): void => undefined;
    let go = (): void => undefined;
    const atItsPush = new Promise<void>((done) => { reached = done; });
    const held = new Promise<void>((done) => { go = done; });
    const pushed: string[] = [];
    const git = (cwd: string): RepoGit => { const real = repoGit(cwd); return async (args, opts) => { if (args[0] === 'push') { pushed.push(args.at(-1)!); reached(); await held; } return real(args, opts); }; };
    let second = config;
    const c = cuts(r, { git, configOf: (projectId) => (projectId === 'p2' ? second : config) });
    const first = c.push(ask(head, '1.4.1'));
    await atItsPush;
    const waiting = expect(c.push({ ...ask(head, '1.5.0'), projectId: 'p2' })).rejects.toThrow(why);
    await new Promise((next) => setTimeout(next, 50));
    second = changed;
    go();
    await Promise.all([first, waiting]);
    expect(pushed).toEqual([`${head}:refs/tags/v1.4.1`]);
  });

  it('pushes nothing when the settings change while the tag is judged', async () => {
    const { r, head } = project();
    let now = config;
    const git = (cwd: string): RepoGit => {
      const real = repoGit(cwd);
      return async (args, opts) => { const out = await real(args, opts); if (args[0] === 'ls-remote' && args[1] !== '--get-url') now = { ...config, branchPattern: 'stable' }; return out; };
    };
    await expect(cuts(r, { git, configOf: () => now }).push(ask(head))).rejects.toThrow(/settings changed while v1\.4\.1/);
    expect(hostTags(r)).not.toContain('v1.4.1');
  });

  it('refuses a release somebody else overtook since it was first judged', async () => {
    const { r, head } = project();
    let looks = 0;
    const git = (cwd: string): RepoGit => {
      const real = repoGit(cwd);
      // Another computer tags 1.5.0 after the first look at the host.
      return async (args, opts) => { const out = await real(args, opts); if (args[0] === 'ls-remote' && args[1] !== '--get-url' && (looks += 1) === 1) r.git('--git-dir', r.origin, 'update-ref', 'refs/tags/v1.5.0', head); return out; };
    };
    await expect(cuts(r, { git }).push(ask(head))).rejects.toThrow(/newer than 1\.5\.0/);
    expect(hostTags(r)).not.toContain('v1.4.1');
  });

  it('refuses a commit that left the line, seen on the host at push time', async () => {
    const { r, first, head } = project();
    let looks = 0;
    const git = (cwd: string): RepoGit => {
      const real = repoGit(cwd);
      // The branch is rewound after the first look at the host and before the second.
      return (args, opts) => { if (args[0] === 'ls-remote' && args[1] !== '--get-url' && (looks += 1) === 2) r.git('--git-dir', r.origin, 'update-ref', 'refs/heads/main', first); return real(args, opts); };
    };
    await expect(cuts(r, { git }).push(ask(head))).rejects.toMatchObject({ message: expect.stringMatching(/is not on main any more/), field: undefined });
    expect(hostTags(r)).not.toContain('v1.4.1');
  });

  it('leaves no tag in the checkout when the host refuses the push, and says so', async () => {
    const { r, head } = project();
    const hook = join(r.origin, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho "tags are protected" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    await expect(cuts(r).push(ask(head))).rejects.toThrow(/The tag was not pushed, and v1\.4\.1 is not on the host.*tags are protected/s);
    expect(r.git('tag', '--list')).toBe('v1.4.0');
    expect(hostTags(r)).not.toContain('v1.4.1');
  });

  it('says it cannot tell when the push fails and the host does not answer, and never calls that a failure', async () => {
    const { r, head } = project();
    const git = atPush(() => renameSync(r.origin, join(r.origin, '..', 'gone.git')));
    await expect(cuts(r, { git }).push(ask(head))).rejects.toSatisfy((e) => e instanceof NotAnswered && /cannot tell whether v1\.4\.1 was pushed/.test(e.message));
  });

  it('counts a push whose answer was lost as done when the host has the tag', async () => {
    const { r, head } = project();
    const git = (cwd: string): RepoGit => { const real = repoGit(cwd); return async (args, opts) => { const out = await real(args, opts); if (args[0] === 'push') throw new Error('connection reset'); return out; }; };
    expect(await cuts(r, { git }).push(ask(head))).toMatchObject({ tag: 'v1.4.1', existed: false });
  });

  it('refuses a tag the project\'s pattern does not make, one the checkout alone has, and a project not released by tags', async () => {
    const { r, head } = project();
    await expect(cuts(r).push({ ...ask(head), tag: 'release-1.4.1', confirmed: { tag: 'release-1.4.1', sha: head } })).rejects.toThrow(/tag for 1\.4\.1 is v1\.4\.1/);
    await expect(cuts(r).push(ask(head, '1.3.9'))).rejects.toThrow(/newer than 1\.4\.0/);
    r.git('tag', 'v1.4.1');
    await expect(cuts(r).push(ask(head))).rejects.toThrow(/of its own/);
    expect(hostTags(r)).not.toContain('v1.4.1');
    await expect(cuts(r, { config: { ...config, version: { from: 'file', path: 'v.json', field: 'version' } } }).push(ask(head))).rejects.toThrow();
  });

  it('goes by the one address a push goes to: refuses several, or another repository, and publishes nothing', async () => {
    const { r, head } = project();
    const other = join(r.origin, '..', 'other.git');
    r.git('clone', '--quiet', '--bare', r.origin, other);
    r.git('remote', 'set-url', '--push', 'origin', other);
    await expect(cuts(r).push(ask(head))).rejects.toThrow(/pushes to another repository/);
    r.git('remote', 'set-url', '--push', 'origin', r.origin);
    r.git('remote', 'set-url', '--add', '--push', 'origin', other);
    await expect(cuts(r).push(ask(head))).rejects.toThrow(/pushes to 2 addresses/);
    expect(hostTags(r)).not.toContain('v1.4.1');
    expect(r.git('--git-dir', other, 'tag')).toBe('v1.4.0');
    r.git('config', '--unset-all', 'remote.origin.pushurl');
    r.git('config', `url.${other}.pushInsteadOf`, r.origin);
    await expect(cuts(r).push(ask(head))).rejects.toThrow(/another repository/);
  });

  it('refuses an address that is also the name of another remote, and publishes to neither', async () => {
    const { r, head } = project();
    const other = join(r.origin, '..', 'other.git');
    r.git('clone', '--quiet', '--bare', r.origin, other);
    for (const address of ['../origin.git', r.origin]) {
      r.git('remote', 'set-url', 'origin', address);
      r.git('config', `remote.${address}.url`, other);
      await expect(cuts(r).push(ask(head)), address).rejects.toThrow(/name of another remote/);
      r.git('config', '--remove-section', `remote.${address}`);
      r.git('config', `remote.${address}.pushurl`, other);
      await expect(cuts(r).push(ask(head)), `${address} for pushes alone`).rejects.toThrow(/name of another remote/);
      r.git('config', '--remove-section', `remote.${address}`);
    }
    // The old way to keep a remote: a file with its name.
    r.git('remote', 'set-url', 'origin', 'host.git');
    symlinkSync(r.origin, join(r.clone, 'host.git'), 'junction');
    mkdirSync(join(r.clone, '.git', 'remotes'), { recursive: true });
    writeFileSync(join(r.clone, '.git', 'remotes', 'host.git'), `URL: ${other}\n`);
    await expect(cuts(r).push(ask(head))).rejects.toThrow(/name of another remote/);
    for (const host of [r.origin, other]) expect(r.git('--git-dir', host, 'tag')).toBe('v1.4.0');
    // A relative address no remote is named after, or only one whose name starts like it, is fine.
    rmSync(join(r.clone, '.git', 'remotes', 'host.git'));
    r.git('config', 'remote.host.git.more.url', other);
    await cuts(r).push(ask(head));
    expect(hostTags(r)).toContain(`v1.4.1 ${head}`);
  });

  it('refuses an address a push would rewrite once more', async () => {
    const { r, head } = project();
    r.git('remote', 'set-url', '--push', 'origin', r.origin);
    r.git('config', 'url./elsewhere/.pushInsteadOf', r.origin);
    await expect(cuts(r).push(ask(head))).rejects.toThrow(/rewrite this project's push address/);
  });

  it('keeps to the address it looked at, though origin is pointed elsewhere before the push', async () => {
    const { r, head } = project();
    const other = join(r.origin, '..', 'other.git');
    r.git('clone', '--quiet', '--bare', r.origin, other);
    await cuts(r, { git: atPush(() => r.git('remote', 'set-url', '--push', 'origin', other)) }).push(ask(head));
    expect(hostTags(r)).toContain(`v1.4.1 ${head}`);
    expect(r.git('--git-dir', other, 'tag')).toBe('v1.4.0');
  });

  it('refuses a tag the line would not be read by, and a line says every version that was cut', async () => {
    const says = async (r: TestRepo) => (await versionOfLine(repoGit(r.clone), remoteRef('main'), 'main', { from: 'tag', pattern: 'v{version}' }, null, async () => null)).version;
    const { r } = project();
    r.git('--git-dir', r.origin, 'tag', '-d', 'v1.4.0');
    r.git('tag', '-d', 'v1.4.0');
    for (const [version, before] of [['autumn', null], ['winter', 'autumn'], ['57', 'winter'], ['58', '57']] as const) {
      expect(await says(r)).toBe(before);
      const sha = r.commit(version, { 'a.txt': version });
      r.push('main');
      await cuts(r).push(ask(sha, version));
      expect(await says(r)).toBe(version);
    }
    const sha = r.commit('more', { 'a.txt': 'more' });
    r.push('main');
    for (const version of ['Juniper', '1.4']) await expect(cuts(r).push(ask(sha, version)), version).rejects.toThrow(/does not follow from 58/);
    await cuts(r).push(ask(sha, '1.0.0'));
    expect(await says(r)).toBe('1.0.0');
  });

  it('refuses a name on a commit whose own tag would still be the one read', async () => {
    const { r, head } = project();
    const named = { ...config, version: { from: 'tag' as const, pattern: 'release-{version}' } };
    const cut = (version: string) => cuts(r, { config: named }).push({ projectId: 'p1', line: 'main', version, tag: `release-${version}`, sha: head, confirmed: { tag: `release-${version}`, sha: head } });
    await cut('winter');
    await expect(cut('autumn')).rejects.toThrow(/would still say winter.*newer commit/);
    expect(hostTags(r)).not.toContain('autumn');
  });

  it('goes by the host\'s tags alone, and leaves the checkout\'s own as they are', async () => {
    const { r, first, head } = project();
    // One never published, one the host has since deleted, and one the host has at another commit.
    r.git('tag', 'v9.0.0');
    r.git('tag', 'v3.0.0');
    r.git('push', '--quiet', 'origin', 'v3.0.0');
    r.git('--git-dir', r.origin, 'tag', '-d', 'v3.0.0');
    r.git('tag', '--force', 'v1.4.0', head);
    const mine = r.git('for-each-ref', 'refs/tags');
    expect(await cuts(r).push(ask(head))).toMatchObject({ tag: 'v1.4.1', existed: false });
    expect(hostTags(r).split('\n')).toEqual([`v1.4.0 ${first}`, `v1.4.1 ${head}`]);
    expect(r.git('for-each-ref', 'refs/tags')).toBe(mine);
  });

  it('counts a release of the host until the host deletes it', async () => {
    const { r, head } = project();
    r.git('--git-dir', r.origin, 'tag', 'v1.5.0', head);
    await expect(cuts(r).push(ask(head))).rejects.toMatchObject({ field: 'version' });
    r.git('--git-dir', r.origin, 'tag', '-d', 'v1.5.0');
    expect(await cuts(r).push(ask(head))).toMatchObject({ tag: 'v1.4.1', existed: false });
  });

  it('takes a name as a version, with no claim of an order', async () => {
    const { r, head } = project();
    const named = { ...config, version: { from: 'tag' as const, pattern: 'release-{version}' } };
    expect(await cuts(r, { config: named }).push({ projectId: 'p1', line: 'main', version: 'autumn', tag: 'release-autumn', sha: head, confirmed: { tag: 'release-autumn', sha: head } })).toMatchObject({ tag: 'release-autumn' });
  });
});
