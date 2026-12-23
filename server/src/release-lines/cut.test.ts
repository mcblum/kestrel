// Cut release (release-lines-plan.md, B.6) on real repositories: a session from the line whose one commit changes only
// the version (and the notes stub when due), opened against the line with no model; refused, linking it, while the line
// has an open cut; refused, saying why, for a project released by tags; and for a second project's own pattern and version file.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noSuchLine, tagLinesNoRequest, type ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { memorySettings } from '../suggestions/prefs.ts';
import type { BackportSessions } from './backport.ts';
import { CUT_LEDGER_KEY, Cuts, writePatchBump } from './cut.ts';
import { repoGit } from './git.ts';
import { fetchFails, testRepo, versionsFor, versionFile, type TestRepo } from './test-repo.ts';
import { readLineViews } from './views.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));

const config: ReleaseLineConfig = { enabled: true, branchPattern: 'release/{major}.{minor}', developBranch: '', version: { from: 'file', path: 'app/package.json', field: 'version' }, prerelease: 'beta', notes: null };

function project(): TestRepo {
  const r = testRepo();
  repos.push(r);
  r.commit('chore(release): 0.4.9', { 'app/package.json': versionFile('0.4.9'), 'app.txt': 'app\n' });
  r.git('branch', 'release/0.4');
  r.commit('chore(release): 0.5.0-beta.3', { 'app/package.json': versionFile('0.5.0-beta.3') });
  r.push('main', 'release/0.4');
  return r;
}

function sessions(r: TestRepo) {
  const made = new Map<string, { worktree: string; branch: string }>();
  const opened: { sessionId: string; form: { title: string; body: string; base: string }; branch: string; autoMerge?: boolean }[] = [];
  const ended = new Map<string, string>();
  let woken = 0;
  let n = 0;
  const port: Omit<BackportSessions, 'wake' | 'working'> & { wake(): Promise<void> } = {
    async start(given) {
      let args = given;
      n += 1;
      const sessionId = `cut-${n}`;
      const worktree = join(r.clone, '..', `cut-${n}-${Math.random().toString(36).slice(2, 8)}`);
      const taken = execFileSync('git', ['branch', '--list', args.branch], { cwd: r.clone, encoding: 'utf8' }).trim() !== '';
      if (taken) args = { ...args, branch: `${args.branch}-${n}` };
      execFileSync('git', ['worktree', 'add', '--quiet', '-b', args.branch, worktree, args.at], { cwd: r.clone });
      made.set(sessionId, { worktree, branch: args.branch });
      return { sessionId, worktree, branch: args.branch };
    },
    exists: async (id) => made.has(id),
    worktreeOf: async (id) => made.get(id)?.worktree ?? null,
    wake: async () => { woken += 1; },
    openRequest: async (sessionId, form, branch, opts) => { opened.push({ sessionId, form, branch, autoMerge: opts.autoMerge }); },
    workflowEnded: async (id) => ended.get(id) ?? null,
    requestOf: async (sessionId) => (opened.some((o) => o.sessionId === sessionId) ? { url: `https://example.com/pull/${sessionId}`, number: 5, open: true, state: 'open' as const } : null),
  };
  return { port, made, opened, ended, woken: () => woken };
}

const deps = (r: TestRepo, c: ReleaseLineConfig) => ({
  config: async () => c,
  checkout: async (projectId: string) => ({ projectId, path: r.clone }),
  baseBranch: async () => '',
  host: async () => 'github' as const,
  openCut: async () => null,
  prefix: async () => 'kestrel',
  versions: versionsFor(r),
});

function cuts(r: TestRepo, over: { config?: ReleaseLineConfig; openCut?: string | null; git?: typeof fetchFails } = {}) {
  const s = sessions(r);
  const c = new Cuts({
    config: async () => over.config ?? config,
    checkout: async (projectId) => ({ projectId, path: r.clone }),
    baseBranch: async () => '',
    host: async () => 'github',
    openCut: async () => over.openCut ?? null,
    prefix: async () => 'kestrel',
    versions: versionsFor(r),
    sessions: s.port,
    store: memorySettings(),
    ...(over.git ? { git: over.git } : {}),
  });
  return { c, s };
}

const changed = (worktree: string): string => execFileSync('git', ['show', '--format=%s', '--stat=200', 'HEAD'], { cwd: worktree, encoding: 'utf8' });
const commitsOn = (worktree: string, line: string): number => Number(execFileSync('git', ['rev-list', '--count', `origin/${line}..HEAD`], { cwd: worktree, encoding: 'utf8' }).trim());

describe('Cuts.start', () => {
  it('on release/0.4 at 0.4.9: one commit changing only the version field, opened against the line', async () => {
    const r = project();
    const { c, s } = cuts(r);
    const before = readFileSync(join(r.clone, 'app/package.json'), 'utf8');
    const started = await c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null);
    expect(started).toEqual({ sessionId: 'cut-1', branch: 'kestrel/release-cut/0.4.10', version: '0.4.10', files: ['app/package.json'] });
    const { worktree } = s.made.get('cut-1')!;
    expect(commitsOn(worktree, 'release/0.4')).toBe(1);
    expect(changed(worktree)).toMatch(/^chore\(release\): 0\.4\.10\n\n app\/package\.json \| 2 \+-\n 1 file changed/);
    const diff = execFileSync('git', ['diff', 'origin/release/0.4', 'HEAD'], { cwd: worktree, encoding: 'utf8' });
    expect(diff.split('\n').filter((l) => /^[-+][^-+]/.test(l))).toEqual(['-  "version": "0.4.9",', '+  "version": "0.4.10",']);
    expect(before).toBeDefined();
    expect(s.opened).toEqual([{ sessionId: 'cut-1', branch: 'kestrel/release-cut/0.4.10', autoMerge: false, form: expect.objectContaining({ base: 'release/0.4', title: 'chore(release): 0.4.10', draft: false }) }]);
    expect(s.woken()).toBe(0);
  });

  it('opens nothing when the commit does not hold the version that was written', async () => {
    const r = project();
    r.git('config', 'filter.keep.clean', "sed 's/0\\.4\\.10/0.4.9/'");
    writeFileSync(join(r.clone, '.git', 'info', 'attributes'), 'app/package.json filter=keep\n');
    const { c, s } = cuts(r, { config: { ...config, notes: { path: 'whats-new/{major}.{minor}.{version}.md', newFileFor: 'every' } } });
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null)).rejects.toThrow('Read back 0.4.9 instead of 0.4.10. No request opened.');
    expect(s.opened).toEqual([]);
  });

  it('writes the notes stub when it is due, with its title line only', async () => {
    const r = project();
    const { c, s } = cuts(r, { config: { ...config, notes: { path: 'whats-new/{major}.{minor}.{version}.md', newFileFor: 'every' } } });
    const started = await c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null);
    expect(started.files).toEqual(['app/package.json', 'whats-new/0.4.0.4.10.md']);
    expect(readFileSync(join(s.made.get(started.sessionId)!.worktree, 'whats-new/0.4.0.4.10.md'), 'utf8')).toBe('# 0.4.10\n');
    expect(commitsOn(s.made.get(started.sessionId)!.worktree, 'release/0.4')).toBe(1);
  });

  it('keeps the lock file in step: in the commit, the request, what a list says ahead, and a backport\'s patch bump', async () => {
    const lock = (v: string) => `{"name":"app","version":"${v}","lockfileVersion":3,"packages":{"":{"version":"${v}"}}}\n`;
    const r = testRepo();
    repos.push(r);
    r.commit('0.4.9', { 'app/package.json': versionFile('0.4.9'), 'app/package-lock.json': lock('0.4.9') });
    r.git('branch', 'release/0.4');
    r.push('main', 'release/0.4');
    const { c, s } = cuts(r);
    const views = await readLineViews(repoGit(r.clone), config, 'main', null, async () => null);
    expect(views.map((v) => v.files)).toEqual([['app/package.json', 'app/package-lock.json'], ['app/package.json', 'app/package-lock.json']]);
    const started = await c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null);
    expect(started.files).toEqual(['app/package-lock.json', 'app/package.json']);
    expect(readFileSync(join(s.made.get(started.sessionId)!.worktree, 'app/package-lock.json'), 'utf8')).toBe(lock('0.4.10'));
    expect(s.opened[0]!.form.body).toContain('`app/package-lock.json`, `app/package.json`');
    r.git('checkout', '--quiet', '-b', 'backport', 'release/0.4');
    expect(await writePatchBump(repoGit(r.clone), r.clone, config, 'release/0.4', versionsFor(r))).toBe('0.4.10');
    expect(r.git('show', 'HEAD:app/package-lock.json')).toBe(lock('0.4.10').trim());
  });

  it('makes no session when the lock file has no entry for the project', async () => {
    const r = project();
    r.git('checkout', '--quiet', 'release/0.4');
    r.commit('a lock file', { 'app/package-lock.json': '{"version":"0.4.9","packages":{}}' });
    r.push('release/0.4');
    const { c, s } = cuts(r);
    const ask = { projectId: 'p1', line: 'release/0.4', version: '0.4.10' };
    // Not the version's fault, and not said to be.
    await expect(c.start(ask, null)).rejects.toMatchObject({ message: expect.stringMatching(/app\/package-lock\.json has no entry.*No request opened\./), field: undefined });
    expect(s.made.size).toBe(0);
    // The lock file fixed on the host, the same version goes through.
    r.commit('the lock file fixed', { 'app/package-lock.json': '{"version":"0.4.9","packages":{"":{"version":"0.4.9"}}}' });
    r.push('release/0.4');
    expect((await c.start(ask, null)).files).toEqual(['app/package-lock.json', 'app/package.json']);
  });

  it('writes no stub for a patch when stubs are for each minor', async () => {
    const r = project();
    const { c } = cuts(r, { config: { ...config, notes: { path: 'whats-new/{major}.{minor}.0.md', newFileFor: 'minor' } } });
    expect((await c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null)).files).toEqual(['app/package.json']);
  });

  it('cuts the develop line\'s next prerelease against the develop branch', async () => {
    const r = project();
    const { c, s } = cuts(r);
    await c.start({ projectId: 'p1', line: 'main', version: '0.5.0-beta.4' }, null);
    expect(s.opened[0]!.form.base).toBe('main');
  });

  it('refuses while the line has an open cut, linking to it', async () => {
    const r = project();
    const { c } = cuts(r, { openCut: 'https://example.com/pull/41' });
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null)).rejects.toThrow('release/0.4 already has an open release cut: https://example.com/pull/41');
  });

  it('refuses a second cut of the line while the first is still opening, and allows one once it is gone', async () => {
    const r = project();
    const { c, s } = cuts(r);
    await c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null);
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.11' }, null)).rejects.toThrow(/already has an open release cut: https:\/\/example.com\/pull\/cut-1/);
    s.made.delete('cut-1');
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.11' }, null)).resolves.toMatchObject({ version: '0.4.11' });
  });

  it('refuses for a project released by tags, saying why', async () => {
    const r = project();
    const { c, s } = cuts(r, { config: { ...config, version: { from: 'tag', pattern: 'v{version}' } } });
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null)).rejects.toThrow(tagLinesNoRequest);
    expect(s.made.size).toBe(0);
  });

  it('refuses a version that is not newer, or not of the line', async () => {
    const r = project();
    const { c } = cuts(r);
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.9' }, null)).rejects.toMatchObject({ message: expect.stringMatching(/newer than 0\.4\.9/), field: 'version' });
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.5.0' }, null)).rejects.toMatchObject({ message: '0.5.0 is not a version of release/0.4: choose a 0.4.x version.', field: 'version' });
  });

  it('cuts the first release of a line that still says the older version it was started from, at any version of the line', async () => {
    for (const [current, line, version] of [['0.5.0-beta.5', 'release/1.0', '1.0.0'], ['0.0.0', 'release/0.1', '0.1.0'], ['0.0.0', 'release/1.0', '1.0.0'], ['0.5.0-beta.5', 'release/1.0', '1.0.1']] as const) {
      const r = testRepo();
      repos.push(r);
      r.commit(current, { 'app/package.json': versionFile(current) });
      r.git('branch', line);
      r.push('main', line);
      const { c, s } = cuts(r, { config: { ...config, notes: { path: 'changes/{major}.{minor}.md', newFileFor: 'minor' } } });
      const started = await c.start({ projectId: 'p1', line, version }, null);
      expect(started.files).toEqual(['app/package.json', ...(version.endsWith('.0') ? [`changes/${version.slice(0, 3)}.md`] : [])]);
      expect(JSON.parse(readFileSync(join(s.made.get(started.sessionId)!.worktree, 'app/package.json'), 'utf8')).version).toBe(version);
    }
  });

  it('refuses a line that says a newer version of another line, as a mistake on the branch', async () => {
    const r = testRepo();
    repos.push(r);
    r.commit('1.2.0', { 'app/package.json': versionFile('1.2.0') });
    r.git('branch', 'release/1.0');
    r.push('main', 'release/1.0');
    const { c, s } = cuts(r);
    await expect(c.start({ projectId: 'p1', line: 'release/1.0', version: '1.0.1' }, null)).rejects.toThrow(/release\/1\.0 says 1\.2\.0.*Fix its version/);
    expect(s.made.size).toBe(0);
  });

  it('cuts only prereleases on develop with a label, and any newer version without one', async () => {
    const r = project();
    const labelled = cuts(r);
    await expect(labelled.c.start({ projectId: 'p1', line: 'main', version: '0.5.0' }, null)).rejects.toThrow(/Only prereleases are cut on the development branch/);
    expect(labelled.s.made.size).toBe(0);
    const plain = cuts(r, { config: { ...config, prerelease: '' } });
    await expect(plain.c.start({ projectId: 'p1', line: 'main', version: '0.5.0' }, null)).resolves.toMatchObject({ version: '0.5.0' });
    expect(plain.s.opened[0]!.form.body).toContain('Merging it is the release');
  });

  it('works for another project\'s pattern, develop branch and version file', async () => {
    const r = testRepo('trunk');
    repos.push(r);
    r.commit('2.3.1', { 'meta/version.json': versionFile('2.3.1', 'meta.version') });
    r.git('branch', 'stable-2-3');
    r.push('trunk', 'stable-2-3');
    const other: ReleaseLineConfig = { ...config, branchPattern: 'stable-{major}-{minor}', developBranch: 'trunk', version: { from: 'file', path: 'meta/version.json', field: 'meta.version' }, prerelease: '' };
    const { c, s } = cuts(r, { config: other });
    const started = await c.start({ projectId: 'p2', line: 'stable-2-3', version: '2.3.2' }, null);
    expect(started.files).toEqual(['meta/version.json']);
    expect(JSON.parse(readFileSync(join(s.made.get(started.sessionId)!.worktree, 'meta/version.json'), 'utf8')).meta.version).toBe('2.3.2');
    expect(s.opened[0]!.form.base).toBe('stable-2-3');
  });
});

describe('review round 2, finding 3', () => {
  it('refuses a line the host deleted when the checkout fetches only some branches (review round 3, finding 4)', async () => {
    const r = project();
    r.git('config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
    r.git('--git-dir', r.origin, 'update-ref', '-d', 'refs/heads/release/0.4');
    const { c, s } = cuts(r);
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null)).rejects.toThrow(noSuchLine('release/0.4'));
    expect(s.made.size).toBe(0);
    expect(r.git('config', '--get-all', 'remote.origin.fetch')).toBe('+refs/heads/main:refs/remotes/origin/main');
  });

  it('refuses, starting nothing, when the fetch fails and the cached line is stale', async () => {
    const r = project();
    // The host has since deleted the line; Kestrel's copy of release/0.4 still names it at 0.4.9.
    r.git('--git-dir', r.origin, 'update-ref', '-d', 'refs/heads/release/0.4');
    const { c, s } = cuts(r, { git: fetchFails });
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null)).rejects.toThrow(/could not fetch the project's origin, so it does not cut a release/);
    expect(s.made.size).toBe(0);
    expect(s.opened).toEqual([]);
  });
});

describe('review round 1', () => {
  it('lets the line be cut again after a cut that failed before its request opened (finding 7)', async () => {
    const r = project();
    // The notes stub's path is a folder in the line: the first cut fails after its session was made.
    r.git('checkout', '--quiet', 'release/0.4');
    r.commit('a folder where the stub goes', { 'notes/0.4.10.md/keep': 'x\n' });
    r.git('checkout', '--quiet', 'main');
    r.push('release/0.4');
    const store = memorySettings();
    const failing = new Cuts({ ...deps(r, { ...config, notes: { path: 'notes/{version}.md', newFileFor: 'every' } }), sessions: sessions(r).port, store });
    await expect(failing.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null)).rejects.toThrow(/not a plain file/);
    const s = sessions(r);
    const again = new Cuts({ ...deps(r, config), sessions: s.port, store });
    await expect(again.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null)).resolves.toMatchObject({ version: '0.4.10' });
  });

  it('lets the line be cut again when the first cut\'s workflow was cancelled before its request opened (finding 7)', async () => {
    const r = project();
    const s = sessions(r);
    s.port.requestOf = async () => null;
    const c = new Cuts({ ...deps(r, config), sessions: s.port, store: memorySettings() });
    const first = await c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null);
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.11' }, null)).rejects.toThrow(/still opening/);
    s.ended.set(first.sessionId, 'Its pull request workflow was cancelled before the request opened.');
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.11' }, null)).resolves.toMatchObject({ version: '0.4.11' });
  });

  it('keeps both lines\' records when two lines are cut at once (finding 8)', async () => {
    const r = project();
    const s = sessions(r);
    s.port.requestOf = async () => null;
    const store = memorySettings();
    const c = new Cuts({ ...deps(r, config), sessions: s.port, store });
    await Promise.all([c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null), c.start({ projectId: 'p1', line: 'main', version: '0.5.0-beta.4' }, null)]);
    expect(Object.keys(JSON.parse((await store.getSetting(CUT_LEDGER_KEY))!)).sort()).toEqual(['p1|main', 'p1|release/0.4']);
  });

  it('starts the cut from the line\'s commit on the host, not a divergent local branch (finding 4)', async () => {
    const r = project();
    r.git('checkout', '--quiet', 'release/0.4');
    r.commit('local only', { 'local.txt': 'x\n' });
    r.git('checkout', '--quiet', 'main');
    const { c, s } = cuts(r);
    const started = await c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null);
    expect(commitsOn(s.made.get(started.sessionId)!.worktree, 'release/0.4')).toBe(1);
  });
});

describe('a cut stopped between starting its workflow and recording it (review round 2, finding 15)', () => {
  it('blocks a second cut while that workflow still runs, and frees the line once it ends without a request', async () => {
    const r = project();
    const s = sessions(r);
    s.port.requestOf = async () => null;
    const store = memorySettings();
    const c = new Cuts({ ...deps(r, config), sessions: s.port, store });
    const first = await c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.10' }, null);
    // As a restart would leave it: the claim still says committing, its workflow already started.
    const kept = JSON.parse((await store.getSetting(CUT_LEDGER_KEY))!) as Record<string, { state: string }>;
    await store.putSetting(CUT_LEDGER_KEY, JSON.stringify({ ...kept, 'p1|release/0.4': { ...kept['p1|release/0.4'], state: 'committing' } }));
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.11' }, null)).rejects.toThrow(/still opening/);
    s.ended.set(first.sessionId, 'Its pull request workflow was cancelled before the request opened.');
    await expect(c.start({ projectId: 'p1', line: 'release/0.4', version: '0.4.11' }, null)).resolves.toMatchObject({ version: '0.4.11' });
  });
});
