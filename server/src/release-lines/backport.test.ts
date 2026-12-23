// startBackport (release-lines-plan.md, B.4), on real repositories with the fake host: each merge method opens one
// request against the line with exactly the change's commits and their -x trailers, with no model; a conflict goes to
// Build and the request opens after its turn; a repeat answers the same backport, including after a restart; every
// refusal says why, and lets the key go so it may be asked again.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { alreadyOnLine, lineIsDevelop, noSuchLine, notALine, notTheRequestsCommit, releaseLinesOff, type ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { fakeMergedRequests } from '../pull-requests/fake.ts';
import type { PRForm } from '../pull-requests/create.ts';
import type { MergedRequest } from '../pull-requests/merged.ts';
import { memorySettings } from '../suggestions/prefs.ts';
import { Backports, type BackportSessions } from './backport.ts';
import { writePatchBump } from './cut.ts';
import { repoGit } from './git.ts';
import { BackportLedger } from './ledger.ts';
import { fetchFails, testRepo, versionsFor, versionFile, type TestRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));

const config: ReleaseLineConfig = { enabled: true, branchPattern: 'release/{major}.{minor}', developBranch: '', version: { from: 'file', path: 'app/package.json', field: 'version' }, prerelease: 'beta', notes: null };

/** A project with release/1.0 cut from main at 1.0.0. */
function project(): TestRepo {
  const r = testRepo();
  repos.push(r);
  r.commit('chore(release): 1.0.0', { 'app/package.json': versionFile('1.0.0'), 'app.txt': 'one\ntwo\nthree\n' });
  r.git('branch', 'release/1.0');
  return r;
}

/** Sessions as the runtime makes them, without an agent: a real worktree cut from the line on the branch asked for. */
function sessions(r: TestRepo) {
  const made = new Map<string, { worktree: string; branch: string; parent: string | null; prompt: string }>();
  const opened: { sessionId: string; form: PRForm; branch: string; autoMerge: boolean }[] = [];
  const ended = new Map<string, string>();
  const woken: { sessionId: string; brief: string }[] = [];
  const working = new Set<string>();
  const known = new Set<string>(['source-session']);
  let n = 0;
  const port: BackportSessions = {
    async start(given) {
      let args = given;
      n += 1;
      const sessionId = `backport-${n}`;
      const worktree = join(r.clone, '..', `wt-${n}-${Math.random().toString(36).slice(2, 8)}`);
      const taken = execFileSync('git', ['branch', '--list', args.branch], { cwd: r.clone, encoding: 'utf8' }).trim() !== '';
      if (taken) args = { ...args, branch: `${args.branch}-${n}` };
      execFileSync('git', ['worktree', 'add', '--quiet', '-b', args.branch, worktree, args.at], { cwd: r.clone });
      made.set(sessionId, { worktree, branch: args.branch, parent: args.parent, prompt: args.prompt });
      known.add(sessionId);
      return { sessionId, worktree, branch: args.branch };
    },
    exists: async (id) => known.has(id),
    worktreeOf: async (id) => made.get(id)?.worktree ?? null,
    async wake(sessionId, brief) {
      woken.push({ sessionId, brief });
      working.add(sessionId);
    },
    working: (id) => working.has(id),
    async openRequest(sessionId, form, branch, opts) {
      opened.push({ sessionId, form, branch, autoMerge: opts.autoMerge });
    },
    workflowEnded: async (id) => ended.get(id) ?? null,
    requestOf: async (sessionId) => (opened.some((o) => o.sessionId === sessionId) ? { url: 'https://example.com/pull/90', number: 90, open: true, state: 'open' as const } : null),
  };
  return { port, made, opened, woken, working, known, ended };
}

function backports(r: TestRepo, records: MergedRequest[], over: { config?: ReleaseLineConfig | null; store?: ReturnType<typeof memorySettings>; s?: ReturnType<typeof sessions>; bump?: boolean; git?: typeof fetchFails } = {}) {
  const used = over.config === undefined ? config : over.config;
  const s = over.s ?? sessions(r);
  const store = over.store ?? memorySettings();
  const b = new Backports({
    ledger: new BackportLedger(store),
    config: async () => (over.config === undefined ? config : over.config),
    checkout: async (projectId) => ({ projectId, path: r.clone }),
    baseBranch: async () => '',
    host: async () => records[0]?.host ?? 'github',
    merged: async (cwd, _host, number) => fakeMergedRequests(records).mergedRequest(cwd, number),
    prefix: async () => 'kestrel',
    versions: versionsFor(r),
    sessions: s.port,
    ...(over.git ? { git: over.git } : {}),
    ...(over.bump ? { patchBump: async (worktree: string, _p: string, line: string) => void (await writePatchBump(repoGit(worktree), worktree, used!, line, versionsFor(r))) } : {}),
  });
  return { b, s, store };
}

const log = (worktree: string): string[] => execFileSync('git', ['log', '--format=%s%n%b%x00', 'origin/release/1.0..HEAD'], { cwd: worktree, encoding: 'utf8' }).split('\0').map((x) => x.trim()).filter(Boolean);
const record = (over: Partial<MergedRequest>): MergedRequest => ({ host: 'github', number: 7, title: 'Fix the crash', url: 'https://github.com/acme/shop/pull/7', state: 'merged', baseBranch: 'main', mergeSha: null, method: null, commits: [], ...over });
const ask = { projectId: 'p1', request: { host: 'github' as const, number: 7 }, line: 'release/1.0', bump: 'none' as const };

describe('a clean backport, for each merge method', () => {
  it('a merge commit: picked with -m 1, one request against the line, no model', async () => {
    const r = project();
    r.git('checkout', '--quiet', '-b', 'fix');
    const one = r.commit('Fix one', { 'b.txt': 'b\n' });
    r.git('checkout', '--quiet', 'main');
    r.git('merge', '--quiet', '--no-ff', '-m', 'Merge pull request #7 from acme/fix', 'fix');
    const merge = r.git('rev-parse', 'HEAD');
    r.push('main', 'release/1.0');
    const { b, s } = backports(r, [record({ mergeSha: merge, commits: [{ sha: one, subject: 'Fix one', parents: null }] })]);

    const started = await b.start(ask, null);

    expect(started).toMatchObject({ key: 'backport|p1|github#7|release/1.0', state: 'opening', branch: 'kestrel/backport/7-to-release-1.0', existing: false });
    expect(s.woken).toEqual([]);
    expect(s.opened).toHaveLength(1);
    const { form, branch } = s.opened[0]!;
    expect(branch).toBe('kestrel/backport/7-to-release-1.0');
    expect(form).toMatchObject({ base: 'release/1.0', title: 'Backport #7 to release/1.0: Fix the crash', draft: false });
    expect(form.body).toContain('https://github.com/acme/shop/pull/7');
    expect(form.body).toContain(merge);
    const commits = log(s.made.get(started.sessionId)!.worktree);
    expect(commits).toEqual([`Merge pull request #7 from acme/fix\n(cherry picked from commit ${merge})`]);
  });

  it('a squash: the one commit, also when started from that commit\'s row', async () => {
    const r = project();
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n', 'c.txt': 'c\n' });
    r.push('main', 'release/1.0');
    const { b, s } = backports(r, [record({ mergeSha: squash, commits: [{ sha: 'e'.repeat(40), subject: 'a', parents: null }, { sha: 'f'.repeat(40), subject: 'b', parents: null }] })]);
    const started = await b.start({ ...ask, fromCommit: squash }, null);
    expect(log(s.made.get(started.sessionId)!.worktree)).toEqual([`Fix the crash (#7)\n(cherry picked from commit ${squash})`]);
    expect(s.opened).toHaveLength(1);
    expect(s.woken).toEqual([]);
  });

  it('a GitHub rebase: the rebased commits, oldest first', async () => {
    const r = project();
    r.git('checkout', '--quiet', '-b', 'fix', 'main');
    const a = r.commit('one', { 'b.txt': 'b\n' });
    const c = r.commit('two', { 'c.txt': 'c\n' });
    r.git('checkout', '--quiet', 'main');
    r.commit('before', { 'z.txt': 'z\n' });
    r.git('cherry-pick', a, c);
    const two = r.git('rev-parse', 'HEAD');
    const one = r.git('rev-parse', 'HEAD~1');
    r.push('main', 'release/1.0');
    const { b, s } = backports(r, [record({ mergeSha: two, commits: [{ sha: a, subject: 'one', parents: null }, { sha: c, subject: 'two', parents: null }] })]);
    const started = await b.start(ask, null);
    expect(log(s.made.get(started.sessionId)!.worktree)).toEqual([`two\n(cherry picked from commit ${two})`, `one\n(cherry picked from commit ${one})`]);
    expect(s.woken).toEqual([]);
  });

  it('a GitLab fast-forward: the request\'s own commits', async () => {
    const r = project();
    const one = r.commit('one', { 'b.txt': 'b\n' });
    const two = r.commit('two', { 'c.txt': 'c\n' });
    r.push('main', 'release/1.0');
    const { b, s } = backports(r, [record({ host: 'gitlab', method: 'fast-forward', url: 'https://gitlab.example.com/acme/shop/-/merge_requests/7', mergeSha: two, commits: [{ sha: one, subject: 'one', parents: 1 }, { sha: two, subject: 'two', parents: 1 }] })]);
    const started = await b.start({ ...ask, request: { host: 'gitlab', number: 7 } }, null);
    expect(started.key).toBe('backport|p1|gitlab#7|release/1.0');
    expect(s.opened[0]!.form.title).toBe('Backport !7 to release/1.0: Fix the crash');
    expect(log(s.made.get(started.sessionId)!.worktree)).toEqual([`two\n(cherry picked from commit ${two})`, `one\n(cherry picked from commit ${one})`]);
  });
});

describe('a backport that conflicts', () => {
  function conflicting() {
    const r = project();
    const fix = r.commit('Fix the crash (#7)', { 'app.txt': 'one\nTWO on main\nthree\n' });
    r.git('checkout', '--quiet', 'release/1.0');
    r.commit('Line-only change', { 'app.txt': 'one\ntwo on the line\nthree\n' });
    r.git('checkout', '--quiet', 'main');
    r.push('main', 'release/1.0');
    return { r, records: [record({ mergeSha: fix })], fix };
  }

  it('aborts the pick, gives Build the first turn with the commits and the line, and opens the request after it', async () => {
    const { r, records, fix } = conflicting();
    const { b, s } = backports(r, records);
    const started = await b.start({ ...ask, fromSession: 'source-session' }, null);
    expect(started.state).toBe('resolving');
    expect(s.made.get(started.sessionId)!.parent).toBe('source-session');
    expect(s.woken).toHaveLength(1);
    expect(s.woken[0]!.brief).toContain(fix);
    expect(s.woken[0]!.brief).toContain('release/1.0');
    expect(s.woken[0]!.brief).toMatch(/cherry-pick -x/);
    // The pick was aborted: the worktree is clean, on the line.
    const worktree = s.made.get(started.sessionId)!.worktree;
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: worktree, encoding: 'utf8' })).toBe('');
    expect(s.opened).toEqual([]);

    // Still working: nothing opens.
    await b.advance();
    expect(s.opened).toEqual([]);
    // Its turn ends: the same workflow opens the request against the line.
    s.working.delete(started.sessionId);
    await b.advance();
    expect(s.opened).toHaveLength(1);
    expect(s.opened[0]!.form.base).toBe('release/1.0');
    // A second pass with nothing new opens nothing more.
    await b.advance();
    expect(s.opened).toHaveLength(1);
  });

  it('carries on after a restart, from what was written', async () => {
    const { r, records } = conflicting();
    const store = memorySettings();
    const first = backports(r, records, { store });
    const started = await first.b.start(ask, null);
    first.s.working.delete(started.sessionId);
    // A new server run: the same store and sessions, a new Backports.
    const again = backports(r, records, { store, s: first.s });
    await again.b.advance();
    expect(first.s.opened).toHaveLength(1);
    expect((await again.b.start(ask, null))).toMatchObject({ sessionId: started.sessionId, existing: true, state: 'open', request: { number: 90 } });
  });
});

describe('repeating a backport', () => {
  it('answers the same session, then its request once open, and starts nothing more', async () => {
    const r = project();
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
    r.push('main', 'release/1.0');
    const { b, s } = backports(r, [record({ mergeSha: squash })]);
    const [one, two] = await Promise.all([b.start(ask, null), b.start(ask, null)]);
    expect(two.sessionId).toBe(one.sessionId);
    expect(s.made.size).toBe(1);
    const three = await b.start(ask, 'phone-or-desk');
    expect(three).toMatchObject({ sessionId: one.sessionId, existing: true, state: 'open', request: { url: 'https://example.com/pull/90', number: 90 } });
    expect(s.opened).toHaveLength(1);
  });

  it('starts again when the backport\'s session was deleted', async () => {
    const r = project();
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
    r.push('main', 'release/1.0');
    const { b, s } = backports(r, [record({ mergeSha: squash })]);
    const first = await b.start(ask, null);
    s.known.delete(first.sessionId);
    execFileSync('git', ['worktree', 'remove', '--force', s.made.get(first.sessionId)!.worktree], { cwd: r.clone });
    execFileSync('git', ['branch', '-D', s.made.get(first.sessionId)!.branch], { cwd: r.clone });
    const second = await b.start(ask, null);
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.existing).toBe(false);
  });
});

describe('refusals, each with its reason, leaving nothing behind', () => {
  async function refused(setup: (r: TestRepo) => { records: MergedRequest[]; config?: ReleaseLineConfig | null; line?: string }, extra: { fromCommit?: () => string } = {}) {
    const r = project();
    const { records, config: c, line } = setup(r);
    const { b, s, store } = backports(r, records, { config: c });
    const from = extra.fromCommit ? { fromCommit: extra.fromCommit() } : {};
    const error = await b.start({ ...ask, line: line ?? ask.line, ...from }, null).then(() => null, (e: Error) => e.message);
    expect(s.made.size).toBe(0);
    expect(await new BackportLedger(store).all()).toEqual({});
    return error;
  }

  it('a project without release lines', async () => {
    expect(await refused((r) => { r.push('main', 'release/1.0'); return { records: [], config: { ...config, enabled: false } }; })).toBe(releaseLinesOff);
    expect(await refused((r) => { r.push('main', 'release/1.0'); return { records: [], config: null }; })).toBe(releaseLinesOff);
  });

  it('the develop branch, or a branch that is not a line', async () => {
    expect(await refused((r) => { r.push('main', 'release/1.0'); return { records: [], line: 'main' }; })).toBe(lineIsDevelop('main'));
    expect(await refused((r) => { r.push('main', 'release/1.0'); return { records: [], line: 'hotfix/1.0' }; })).toBe(notALine('hotfix/1.0'));
  });

  it('a request not merged into the develop branch', async () => {
    const error = await refused((r) => {
      r.git('checkout', '--quiet', '-b', 'other');
      const sha = r.commit('elsewhere', { 'x.txt': 'x\n' });
      r.git('checkout', '--quiet', 'main');
      r.push('main', 'release/1.0', 'other');
      return { records: [record({ mergeSha: sha, baseBranch: 'other' })] };
    });
    expect(error).toMatch(/not merged into main/);
    expect(await refused((r) => { r.push('main', 'release/1.0'); return { records: [record({ state: 'open' })] }; })).toMatch(/not merged into main/);
  });

  it('a change already on the line, by patch-id', async () => {
    const error = await refused((r) => {
      const fix = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
      r.git('checkout', '--quiet', 'release/1.0');
      r.git('cherry-pick', '-x', fix);
      r.git('checkout', '--quiet', 'main');
      r.push('main', 'release/1.0');
      return { records: [record({ mergeSha: fix })] };
    });
    expect(error).toBe(alreadyOnLine({ host: 'github', number: 7 }, 'release/1.0'));
  });

  it('a commit row whose message names a request that merged as other commits (review round 1, finding 3)', async () => {
    let direct = '';
    const error = await refused((r) => {
      const fix = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
      direct = r.commit('Restore behaviour from fix (#7)', { 'c.txt': 'c\n' });
      r.push('main', 'release/1.0');
      return { records: [record({ mergeSha: fix })] };
    }, { fromCommit: () => direct });
    expect(error).toBe(notTheRequestsCommit({ host: 'github', number: 7 }, direct));
  });

  it('a request the host does not have', async () => {
    expect(await refused((r) => { r.push('main', 'release/1.0'); return { records: [] }; })).toMatch(/no PR #7/);
  });
});

describe('review round 2, finding 3', () => {
  it('refuses a line the host deleted when the checkout fetches only some branches (review round 3, finding 4)', async () => {
    const r = project();
    r.git('checkout', '--quiet', '-b', 'fix');
    const one = r.commit('Fix one', { 'b.txt': 'b\n' });
    r.git('checkout', '--quiet', 'main');
    r.git('merge', '--quiet', '--no-ff', '-m', 'Merge pull request #7 from acme/fix', 'fix');
    const merge = r.git('rev-parse', 'HEAD');
    r.push('main', 'release/1.0');
    r.git('config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
    r.git('--git-dir', r.origin, 'update-ref', '-d', 'refs/heads/release/1.0');
    const { b, s, store } = backports(r, [record({ mergeSha: merge, commits: [{ sha: one, subject: 'Fix one', parents: null }] })]);
    await expect(b.start(ask, null)).rejects.toThrow(noSuchLine('release/1.0'));
    expect(s.made.size).toBe(0);
    expect(s.opened).toEqual([]);
    expect(await new BackportLedger(store).all()).toEqual({});
  });

  it('refuses, making nothing, when the fetch fails and the cached line is stale', async () => {
    const r = project();
    r.git('checkout', '--quiet', '-b', 'fix');
    const one = r.commit('Fix one', { 'b.txt': 'b\n' });
    r.git('checkout', '--quiet', 'main');
    r.git('merge', '--quiet', '--no-ff', '-m', 'Merge pull request #7 from acme/fix', 'fix');
    const merge = r.git('rev-parse', 'HEAD');
    r.push('main', 'release/1.0');
    // The host has since deleted the line; Kestrel's copy of release/1.0 still names it.
    r.git('--git-dir', r.origin, 'update-ref', '-d', 'refs/heads/release/1.0');
    const { b, s, store } = backports(r, [record({ mergeSha: merge, commits: [{ sha: one, subject: 'Fix one', parents: null }] })], { git: fetchFails });
    await expect(b.start(ask, null)).rejects.toThrow(/could not fetch the project's origin, so it does not backport a request/);
    expect(s.made.size).toBe(0);
    expect(s.opened).toEqual([]);
    expect(await new BackportLedger(store).all()).toEqual({});
  });
});

describe('a backport with a patch bump (decision B-6)', () => {
  it('adds the line\'s next patch version as a second commit, before the request opens', async () => {
    const r = project();
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
    r.push('main', 'release/1.0');
    const { b, s } = backports(r, [record({ mergeSha: squash })], { bump: true });
    const started = await b.start({ ...ask, bump: 'patch' }, null);
    expect(log(s.made.get(started.sessionId)!.worktree).map((c) => c.split('\n')[0])).toEqual(['chore(release): 1.0.1', 'Fix the crash (#7)']);
    expect(s.opened).toHaveLength(1);
  });

  it('is refused on a line that still says the older version it was started from, before anything is made; a plain backport goes', async () => {
    const r = testRepo();
    repos.push(r);
    r.commit('chore(release): 0.5.0-beta.5', { 'app/package.json': versionFile('0.5.0-beta.5'), 'app.txt': 'one\n' });
    r.git('branch', 'release/1.0');
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
    r.push('main', 'release/1.0');
    const { b, s } = backports(r, [record({ mergeSha: squash })], { bump: true });
    await expect(b.start({ ...ask, bump: 'patch' }, null)).rejects.toThrow(/still says 0\.5\.0-beta\.5.*cut 1\.0\.0 on it first/);
    expect(s.made.size).toBe(0);
    await expect(b.start(ask, null)).resolves.toMatchObject({ existing: false });
  });

  it('is refused on a line still at its own prerelease, whose stable release a person cuts', async () => {
    const r = testRepo();
    repos.push(r);
    r.commit('chore(release): 1.0.0-beta.5', { 'app/package.json': versionFile('1.0.0-beta.5'), 'app.txt': 'one\n' });
    r.git('branch', 'release/1.0');
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
    r.push('main', 'release/1.0');
    const { b, s } = backports(r, [record({ mergeSha: squash })], { bump: true });
    await expect(b.start({ ...ask, bump: 'patch' }, null)).rejects.toThrow(/still says 1\.0\.0-beta\.5.*cut 1\.0\.0 on it first/);
    expect(s.made.size).toBe(0);
    await expect(b.start(ask, null)).resolves.toMatchObject({ existing: false });
  });

  it('is refused before anything is made when the bump could not be written, though the version can be read', async () => {
    const r = project();
    r.git('checkout', '--quiet', 'release/1.0');
    r.commit('a broken lock file', { 'app/package-lock.json': '{ broken' });
    r.git('checkout', '--quiet', 'main');
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
    r.push('main', 'release/1.0');
    const { b, s } = backports(r, [record({ mergeSha: squash })], { bump: true });
    await expect(b.start({ ...ask, bump: 'patch' }, null)).rejects.toThrow(/cannot read app\/package-lock\.json.*No request opened/);
    expect(s.made.size).toBe(0);
    await expect(b.start(ask, null)).resolves.toMatchObject({ state: 'opening' });
  });

  it('is checked again on what was picked, and opens nothing when the change broke it', async () => {
    for (const [files, reason] of [[{ 'app/package.json': versionFile('1.1.0') }, /says 1\.1\.0, which is not a 1\.0 version/], [{ 'app/package-lock.json': '{ broken' }, /cannot read app\/package-lock\.json/]] as const) {
      const r = project();
      const squash = r.commit('Fix the crash (#7)', { ...files, 'b.txt': 'b\n' });
      r.push('main', 'release/1.0');
      const { b, s } = backports(r, [record({ mergeSha: squash })], { bump: true });
      expect(await b.start({ ...ask, bump: 'patch' }, null)).toMatchObject({ state: 'failed', reason: expect.stringMatching(reason) });
      expect(s.opened).toEqual([]);
    }
  });

  it('is refused where no bump can be written, before anything is made', async () => {
    const r = project();
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
    r.push('main', 'release/1.0');
    const { b, s } = backports(r, [record({ mergeSha: squash })]);
    await expect(b.start({ ...ask, bump: 'patch' }, null)).rejects.toThrow(/patch bump/);
    expect(s.made.size).toBe(0);
  });
});

describe('review round 1', () => {
  it('cuts the session from the line\'s commit on the host, not a divergent local branch, and still picks (finding 4)', async () => {
    const r = project();
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
    r.push('main', 'release/1.0');
    // A local release/1.0 with a commit the host never had.
    r.git('checkout', '--quiet', 'release/1.0');
    r.commit('local only', { 'local.txt': 'x\n' });
    r.git('checkout', '--quiet', 'main');
    const { b, s } = backports(r, [record({ mergeSha: squash })]);
    const started = await b.start(ask, null);
    const commits = log(s.made.get(started.sessionId)!.worktree);
    expect(commits).toEqual([`Fix the crash (#7)\n(cherry picked from commit ${squash})`]);
  });

  it('opens a request that sets a version without Autopilot merging it, and one that does not as the defaults say (finding 2)', async () => {
    const r = project();
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
    r.push('main', 'release/1.0');
    const bumped = backports(r, [record({ mergeSha: squash })], { bump: true });
    await bumped.b.start({ ...ask, bump: 'patch' }, null);
    expect(bumped.s.opened[0]!.autoMerge).toBe(false);
    const plain = backports(r, [record({ mergeSha: squash })]);
    await plain.b.start({ ...ask, line: 'release/1.0' }, null);
    expect(plain.s.opened[0]!.autoMerge).toBe(true);
  });

  it('refuses a patch bump on a tag-versioned project before anything is made (finding 9)', async () => {
    const r = project();
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
    r.push('main', 'release/1.0');
    const { b, s } = backports(r, [record({ mergeSha: squash })], { bump: true, config: { ...config, version: { from: 'tag', pattern: 'v{version}' } } });
    await expect(b.start({ ...ask, bump: 'patch' }, null)).rejects.toThrow(/Git tag/);
    expect(s.made.size).toBe(0);
  });

  it('records a workflow that ended without a request as failed, with the reason, and starts over when asked again (finding 10)', async () => {
    const r = project();
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
    r.push('main', 'release/1.0');
    const s = sessions(r);
    s.port.requestOf = async () => null;
    const { b } = backports(r, [record({ mergeSha: squash })], { s });
    const first = await b.start(ask, null);
    s.ended.set(first.sessionId, 'Its pull request workflow was cancelled before the request opened.');
    await b.advance();
    s.known.delete(first.sessionId);
    execFileSync('git', ['worktree', 'remove', '--force', s.made.get(first.sessionId)!.worktree], { cwd: r.clone });
    execFileSync('git', ['branch', '-D', s.made.get(first.sessionId)!.branch], { cwd: r.clone });
    const again = await b.start(ask, null);
    expect(again.sessionId).not.toBe(first.sessionId);
  });
});

describe('an open backport whose request closed since (review round 2, finding 10)', () => {
  it('answers failed with the reason when asked again, not the kept link as open', async () => {
    const r = project();
    const squash = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
    r.push('main', 'release/1.0');
    const s = sessions(r);
    const { b } = backports(r, [record({ mergeSha: squash })], { s });
    await b.start(ask, null);
    expect((await b.start(ask, null)).state).toBe('open');
    s.port.requestOf = async () => ({ url: 'https://example.com/pull/90', number: 90, open: false, state: 'closed' });
    expect(await b.start(ask, null)).toMatchObject({ state: 'failed', reason: expect.stringMatching(/closed without merging/) });
  });
});
