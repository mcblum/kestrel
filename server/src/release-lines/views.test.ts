// The Releases view's lines (release-lines-plan.md, B.2): read from Git on the computer that holds the checkout, never
// stored. Real repositories: a project shaped like Kestrel's own, and a second project with another branch pattern,
// develop branch and version file, and a third whose version is a tag, so nothing assumes one project's names.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UNRELEASED_MAX, type ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { remoteRef, repoGit } from './git.ts';
import { GIT_LINES_AT_ONCE, readLineViews, VIEW_DEFAULTS } from './views.ts';
import { testRepo, versionFile, type TestRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));
const made = (branch?: string): TestRepo => {
  const r = testRepo(branch);
  repos.push(r);
  return r;
};

const fileConfig = (over: Partial<ReleaseLineConfig> = {}): ReleaseLineConfig => ({ enabled: true, branchPattern: 'release/{major}.{minor}', developBranch: '', version: { from: 'file', path: 'app/package.json', field: 'version' }, prerelease: 'beta', notes: null, ...over });

/** These projects keep their version in a file or tags, so no command is ever asked. */
const noCommand = async () => null;

describe('readLineViews, version in a file', () => {
  it('lists the develop line first, then lines newest first, with versions, unreleased changes and what each lacks', async () => {
    const r = made();
    r.commit('chore(release): 0.4.0', { 'app/package.json': versionFile('0.4.0') });
    r.git('branch', 'release/0.3');
    r.commit('Speed up search (#11)', { 'search.txt': 'fast\n' });
    r.git('branch', 'release/0.4');
    r.git('checkout', '--quiet', 'release/0.4');
    r.commit('chore(release): 0.4.8', { 'app/package.json': versionFile('0.4.8') });
    r.git('checkout', '--quiet', 'main');
    r.commit('chore(release): 0.5.0-beta.3', { 'app/package.json': versionFile('0.5.0-beta.3') });
    const fix = r.commit('Fix the crash on open (#12)', { 'crash.txt': 'fixed\n' });
    r.commit('Add dark mode (#13)', { 'theme.txt': 'dark\n' });
    r.commit('Merge branch \'feat/x\' into \'main\'', { 'x.txt': 'x\n' }, 'Polish\n\nSee merge request acme/shop!14');
    r.git('checkout', '--quiet', 'release/0.4');
    r.git('cherry-pick', '-x', fix);
    r.commit('Tidy the release notes', { 'notes.txt': 'notes\n' });
    r.git('checkout', '--quiet', 'main');
    r.push('main', 'release/0.4', 'release/0.3');

    const views = await readLineViews(repoGit(r.clone), fileConfig(), 'main', 'gitlab', noCommand);

    expect(views.map((v) => [v.branch, v.version, v.develop, v.newest])).toEqual([
      ['main', '0.5.0-beta.3', true, false],
      ['release/0.4', '0.4.8', false, true],
      ['release/0.3', '0.4.0', false, false],
    ]);
    const develop = views[0]!;
    expect(develop.unreleased.map((c) => c.subject)).toEqual(['Merge branch \'feat/x\' into \'main\'', 'Add dark mode (#13)', 'Fix the crash on open (#12)']);
    expect(develop.unreleased.map((c) => c.request)).toEqual([{ host: 'gitlab', number: 14 }, { host: 'gitlab', number: 13 }, { host: 'gitlab', number: 12 }]);
    expect(develop.lacks).toBe(0);
    expect([develop.major, develop.minor]).toEqual([0, 5]);
    const line = views[1]!;
    expect(line.unreleased.map((c) => c.subject)).toEqual(['Tidy the release notes', 'Fix the crash on open (#12)']);
    expect(line.head).toBe(r.git('rev-parse', 'origin/release/0.4'));
    // By patch-id: the cherry-picked fix counts as present; dark mode, the merge's change and the beta bump do not.
    expect(line.lacks).toBe(3);
  });

  it('says why a line has no readable version, and still lists it', async () => {
    const r = made();
    r.commit('start', { 'app/package.json': versionFile('1.0.0') });
    r.git('checkout', '--quiet', '-b', 'release/1.0');
    r.commit('drop the file', { 'app/package.json': '{ not json' });
    r.git('checkout', '--quiet', 'main');
    r.push('main', 'release/1.0');
    const [, line] = await readLineViews(repoGit(r.clone), fileConfig(), 'main', 'github', noCommand);
    expect(line).toMatchObject({ branch: 'release/1.0', version: null, versionProblem: expect.stringMatching(/not valid JSON/) });
  });

  it('keeps each line\'s unreleased changes within the bound', async () => {
    expect(VIEW_DEFAULTS.unreleasedMax).toBe(UNRELEASED_MAX);
    const r = made();
    r.commit('chore(release): 1.0.0', { 'app/package.json': versionFile('1.0.0') });
    for (let i = 0; i < 5; i += 1) r.commit(`change ${i}`, { [`f${i}.txt`]: `${i}\n` });
    r.push('main');
    const [develop] = await readLineViews(repoGit(r.clone), fileConfig(), 'main', 'github', noCommand, { ...VIEW_DEFAULTS, unreleasedMax: 3 });
    expect(develop!.unreleased.map((c) => c.subject)).toEqual(['change 4', 'change 3', 'change 2']);
  });

  it('refuses when the develop branch is not on the host, saying which', async () => {
    const r = made();
    r.commit('start', { 'app/package.json': versionFile('1.0.0') });
    r.push('main');
    await expect(readLineViews(repoGit(r.clone), fileConfig(), 'develop', 'github', noCommand)).rejects.toThrow(/develop/);
  });
});

describe('readLineViews, another project\'s names', () => {
  it('reads a dotted field of another file, under another pattern and develop branch', async () => {
    const r = made('trunk');
    r.commit('1.2.0', { 'meta/version.json': versionFile('1.2.0', 'meta.version') });
    r.git('branch', 'stable-1-2');
    r.commit('Add export (#40)', { 'export.txt': 'csv\n' });
    // A branch that looks like a line under another pattern is not one here.
    r.git('branch', 'release/1.2');
    r.push('trunk', 'stable-1-2', 'release/1.2');
    const config = fileConfig({ branchPattern: 'stable-{major}-{minor}', developBranch: 'trunk', version: { from: 'file', path: 'meta/version.json', field: 'meta.version' }, prerelease: '' });
    const views = await readLineViews(repoGit(r.clone), config, 'trunk', 'github', noCommand);
    expect(views.map((v) => [v.branch, v.version, v.lacks])).toEqual([['trunk', '1.2.0', 0], ['stable-1-2', '1.2.0', 1]]);
    expect(views[0]!.unreleased).toEqual([{ sha: expect.any(String), subject: 'Add export (#40)', request: { host: 'github', number: 40 }, onLines: [] }]);
  });

  it('reads a version from the newest matching tag, and the changes since it', async () => {
    const r = made();
    r.commit('one', { 'a.txt': '1\n' });
    r.git('tag', 'v2.0.0');
    r.pushTags('v2.0.0');
    r.git('branch', 'maint/2.0');
    r.commit('two', { 'b.txt': '2\n' });
    r.git('tag', 'v2.1.0-rc.1');
    r.pushTags('v2.1.0-rc.1');
    r.commit('three', { 'c.txt': '3\n' });
    r.git('push', '--quiet', 'origin', '--tags');
    r.push('main', 'maint/2.0');
    const config = fileConfig({ branchPattern: 'maint/{major}.{minor}', version: { from: 'tag', pattern: 'v{version}' } });
    const views = await readLineViews(repoGit(r.clone), config, 'main', 'github', noCommand);
    expect(views.map((v) => [v.branch, v.version, v.unreleased.map((c) => c.subject)])).toEqual([
      ['main', '2.1.0-rc.1', ['three']],
      ['maint/2.0', '2.0.0', []],
    ]);
  });
});

describe('which lines a develop change is on (by patch-id)', () => {
  it('names each line a change is on, a cherry-pick counting, a merge by the commits it brings', async () => {
    const r = made();
    r.commit('chore(release): 1.0.0', { 'app/package.json': versionFile('1.0.0') });
    r.git('branch', 'release/1.0');
    r.git('branch', 'release/1.1');
    const fix = r.commit('Fix (#1)', { 'fix.txt': 'fix\n' });
    r.commit('Other (#2)', { 'other.txt': 'other\n' });
    r.git('checkout', '--quiet', '-b', 'feature');
    const feat = r.commit('Feature part', { 'feat.txt': 'feat\n' });
    r.git('checkout', '--quiet', 'main');
    r.git('merge', '--quiet', '--no-ff', '-m', 'Merge pull request #3 from acme/feature', 'feature');
    for (const line of ['release/1.0', 'release/1.1']) {
      r.git('checkout', '--quiet', line);
      r.git('cherry-pick', '-x', fix);
    }
    r.git('cherry-pick', '-x', feat);
    r.git('checkout', '--quiet', 'main');
    r.push('main', 'release/1.0', 'release/1.1');
    const [develop] = await readLineViews(repoGit(r.clone), fileConfig(), 'main', 'github', noCommand);
    const on = Object.fromEntries(develop!.unreleased.map((c) => [c.subject, c.onLines]));
    expect(on).toEqual({
      'Merge pull request #3 from acme/feature': ['release/1.1'],
      'Other (#2)': [],
      'Fix (#1)': ['release/1.1', 'release/1.0'],
    });
  });

  it('does not say a line has a merge whose own changes it lacks, though it has every commit the merge brought', async () => {
    const r = made();
    r.commit('chore(release): 1.0.0', { 'app/package.json': versionFile('1.0.0') });
    r.git('branch', 'release/1.0');
    r.git('branch', 'release/1.1');
    r.git('checkout', '--quiet', '-b', 'feature');
    const feat = r.commit('Feature part', { 'feat.txt': 'feat\n' });
    r.git('checkout', '--quiet', 'main');
    // The merge itself also changes a file: the edit a conflict's resolution makes.
    r.git('merge', '--quiet', '--no-ff', '--no-commit', 'feature');
    r.commit('Merge pull request #5 from acme/feature', { 'resolved.txt': 'made in the merge\n' });
    const merge = r.git('rev-parse', 'HEAD');
    // release/1.0 has the feature's commit only; release/1.1 got the merge's whole first-parent patch, as a backport picks it.
    r.git('checkout', '--quiet', 'release/1.0');
    r.git('cherry-pick', '-x', feat);
    r.git('checkout', '--quiet', 'release/1.1');
    r.git('cherry-pick', '-x', '-m', '1', merge);
    r.git('checkout', '--quiet', 'main');
    r.push('main', 'release/1.0', 'release/1.1');
    const [develop] = await readLineViews(repoGit(r.clone), fileConfig(), 'main', 'github', noCommand);
    expect(develop!.unreleased.find((c) => c.sha === merge)?.onLines).toEqual(['release/1.1']);
  });
});

describe('a merge that changed more than its side (review round 1, finding 1)', () => {
  it('is on a line only when the merge\'s own change is, not when its side commits alone are', async () => {
    const r = made();
    r.commit('chore(release): 1.0.0', { 'app/package.json': versionFile('1.0.0'), 'shared.txt': 'one\n' });
    r.git('branch', 'release/1.0');
    r.git('branch', 'release/1.1');
    r.git('checkout', '--quiet', '-b', 'feature');
    const side = r.commit('Feature part', { 'feat.txt': 'feat\n' });
    r.git('checkout', '--quiet', 'main');
    // The merge carries a change of its own beside the side's (as a resolved conflict would).
    r.git('merge', '--quiet', '--no-ff', '--no-commit', 'feature');
    r.commit('Merge pull request #3 from acme/feature', { 'shared.txt': 'one, as the merge resolved it\n' });
    const merge = r.git('rev-parse', 'HEAD');
    r.git('checkout', '--quiet', 'release/1.0');
    r.git('cherry-pick', '-x', side);
    r.git('checkout', '--quiet', 'release/1.1');
    r.git('cherry-pick', '-x', '-m', '1', merge);
    r.git('checkout', '--quiet', 'main');
    // A line cut from develop after the merge holds the whole merge (round 2, finding 5).
    r.git('branch', 'release/1.2');
    r.push('main', 'release/1.0', 'release/1.1', 'release/1.2');
    const [develop] = await readLineViews(repoGit(r.clone), fileConfig(), 'main', 'github', noCommand);
    expect(develop!.unreleased.find((c) => c.sha === merge)!.onLines).toEqual(['release/1.2', 'release/1.1']);
  });
});

describe('the Git work of one view (review round 3, finding 8)', () => {
  it('walks each line\'s history once for every shown change, and reads at most a few lines at once', async () => {
    const r = made();
    r.commit('chore(release): 1.0.0', { 'app/package.json': versionFile('1.0.0') });
    const lines = Array.from({ length: 10 }, (_, i) => `release/1.${i}`);
    for (const line of lines) r.git('branch', line);
    for (let i = 0; i < 5; i += 1) r.commit(`change ${i}`, { [`c${i}.txt`]: `${i}\n` });
    r.push('main', ...lines);
    const real = repoGit(r.clone);
    const calls: string[][] = [];
    let running = 0;
    let most = 0;
    const counted: typeof real = async (args, opts) => {
      calls.push([...args]);
      running += 1;
      most = Math.max(most, running);
      try {
        return await real(args, opts);
      } finally {
        running -= 1;
      }
    };
    const views = await readLineViews(counted, fileConfig(), 'main', 'github', noCommand);
    expect(views[0]!.unreleased).toHaveLength(5);
    expect(calls.filter((a) => a[0] === 'merge-base' && a[1] === '--is-ancestor')).toHaveLength(0);
    expect(calls.filter((a) => a[0] === 'rev-list' && a.includes('--first-parent') && a.includes('--not'))).toHaveLength(lines.length);
    expect(most).toBeLessThanOrEqual(GIT_LINES_AT_ONCE * 2);
  });
});

describe('a fetch during the view (review round 4, finding 10)', () => {
  it('never marks a change as on a line because develop moved between the reads', async () => {
    const r = made();
    r.commit('chore(release): 1.0.0', { 'app/package.json': versionFile('1.0.0') });
    r.git('branch', 'release/1.0');
    for (let i = 0; i < 5; i += 1) r.commit(`change ${i}`, { [`c${i}.txt`]: `${i}\n` });
    r.push('main', 'release/1.0');
    // A commit develop gets by a fetch while the view is being read.
    r.git('checkout', '--quiet', '-b', 'later');
    const later = r.commit('fetched meanwhile', { 'late.txt': 'late\n' });
    r.git('checkout', '--quiet', 'main');
    const real = repoGit(r.clone);
    let moved = false;
    const moving: typeof real = async (args, opts) => {
      const out = await real(args, opts);
      // Once develop's own changes were read, the fetch lands.
      if (!moved && args[0] === 'log' && out.includes('change 4')) {
        moved = true;
        await real(['update-ref', remoteRef('main'), later]);
      }
      return out;
    };
    const [develop] = await readLineViews(moving, fileConfig(), 'main', 'github', noCommand);
    expect(moved).toBe(true);
    expect(develop!.unreleased.map((c) => [c.subject, c.onLines])).toEqual([4, 3, 2, 1, 0].map((i) => [`change ${i}`, []]));
  });
});
