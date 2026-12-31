// Where a new session starts when the project's checkout is not on its default branch
// (shared/start-base.ts, start-base/*, base-refresh.ts `startFromDefault`), on real repositories with
// a local bare repository as the remote.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { sampleUsername } from './git-settings/github-login.ts';
import { BaseRefresh, defaultStartNotice } from './base-refresh.ts';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { describeBaseQuestion, effectiveBase, sanitizeStartBasePrefs, type BaseQuestion } from '@kestrel/settings';
import { baseQuestion, startBaseRoute } from './start-base/api.ts';
import { checkoutState, defaultBranchOf } from './start-base/check.ts';
import { LocalWorkRequired, resolveLocalWork, stashLocalWork } from './start-base/local-work.ts';
import { StartBase } from './start-base/prefs.ts';
import { FakeAgents } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const tempDir = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `kestrel-${name}-`)));

function commit(cwd: string, file: string, text: string): string {
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
}

/**
 * A checkout whose default branch is `production` on a bare remote (origin/HEAD points at it), now
 * on a feature branch with one commit of its own; another clone pushes newer commits to production.
 */
function onFeatureBranch() {
  const bare = join(tempDir('remote'), 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'production', bare]);
  const repo = makeRepo();
  git(repo, 'branch', '-m', 'production');
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', '-u', 'origin', 'production');
  git(repo, 'remote', 'set-head', 'origin', 'production');
  git(repo, 'switch', '-q', '-c', 'feat/old');
  const feature = commit(repo, 'feature.txt', 'mine\n');
  const other = join(tempDir('other'), 'clone');
  execFileSync('git', ['clone', '-q', bare, other], { stdio: 'ignore' });
  let sequence = 0;
  const pushNewer = (count: number) => {
    for (let i = 0; i < count; i++) commit(other, 'b.txt', `newer ${sequence++}\n`);
    git(other, 'push', '-q', 'origin', 'production');
    return git(other, 'rev-parse', 'HEAD');
  };
  return { repo, feature, pushNewer };
}

describe('the checkout compared with its default branch', () => {
  it('finds the default branch from origin/HEAD, else main or master', async () => {
    const { repo } = onFeatureBranch();
    expect(await defaultBranchOf(repo)).toEqual({ name: 'production', ref: 'refs/remotes/origin/production' });
    expect(await defaultBranchOf(makeRepo())).toEqual({ name: 'main', ref: 'refs/heads/main' });
  });

  it('says nothing on the default branch, and what differs on another', async () => {
    const { repo, pushNewer } = onFeatureBranch();
    git(repo, 'switch', '-q', 'production');
    expect(await checkoutState(repo)).toBeNull();
    git(repo, 'switch', '-q', 'feat/old');
    pushNewer(2);
    git(repo, 'fetch', '-q', 'origin');
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    expect(await checkoutState(repo)).toEqual({ branch: 'feat/old', defaultBranch: 'production', ahead: 1, behind: 2, contained: false, uncommitted: 1 });
  });

  it('names a detached HEAD, and a branch with nothing of its own as contained', async () => {
    const repo = makeRepo();
    git(repo, 'switch', '-q', '-c', 'merged-already');
    expect(await checkoutState(repo)).toMatchObject({ branch: 'merged-already', ahead: 0, behind: 0, contained: true });
    git(repo, 'switch', '-q', '--detach', 'main');
    expect(await checkoutState(repo)).toMatchObject({ branch: null, defaultBranch: 'main' });
  });
});

describe('the question in words', () => {
  const q: BaseQuestion = { projectId: 'p', projectName: 'configuration-management', branch: 'ha/litter', defaultBranch: 'production_2026', ahead: 1, behind: 12, contained: false, uncommitted: 2 };

  it('says where the checkout is and what each choice leaves out', () => {
    expect(describeBaseQuestion(q)).toEqual({
      summary: 'configuration-management is on ha/litter, not production_2026.',
      notes: ['It is 12 commits behind production_2026.', 'It has 1 commit that production_2026 does not. Starting from production_2026 leaves them out.', '2 files changed in the checkout and not committed. You can copy edits if you choose this branch.'],
    });
    expect(describeBaseQuestion({ ...q, ahead: 0, contained: true, uncommitted: 0, behind: 1 }).notes).toEqual(['Everything on it is already in production_2026, which has 1 commit more.']);
  });

  it('keeps only readable remembered answers, and the asked one wins', () => {
    expect(sanitizeStartBasePrefs({ a: 'default', b: 'current', c: 'nope', '': 'default' })).toEqual({ a: 'default', b: 'current' });
    expect(sanitizeStartBasePrefs(['default'])).toEqual({});
    expect(effectiveBase('current', 'default', 'default')).toBe('current');
    expect(effectiveBase(undefined, 'current', 'default')).toBe('current');
    expect(effectiveBase(undefined, undefined, 'default')).toBe('default');
  });
});

describe('starting from the latest default branch', () => {
  it('cuts from the remote default branch’s newest tip, whatever the checkout is on, and leaves the checkout alone', async () => {
    const { repo, feature, pushNewer } = onFeatureBranch();
    const newest = pushNewer(3);
    const refresh = new BaseRefresh({ enabled: async () => true });
    expect(await refresh.startFromDefault(repo)).toEqual({ fetched: true, start: { head: newest, base: newest, baseRef: 'production' }, notice: { text: defaultStartNotice('production'), level: 'info' } });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(feature);
    expect(git(repo, 'branch', '--show-current')).toBe('feat/old');
  });

  it('starts work that must be from the base on what the remote has, never on unpushed commits, and refuses where there is no base', async () => {
    const { repo } = onFeatureBranch();
    const known = git(repo, 'rev-parse', 'refs/remotes/origin/production');
    git(repo, 'switch', '-q', 'production');
    const local = commit(repo, 'local.txt', 'mine\n');
    const [offline, online] = [false, true].map((on) => new BaseRefresh({ enabled: async () => on })) as [BaseRefresh, BaseRefresh];
    expect((await offline.startFromDefault(repo)).start?.head).toBe(local);
    expect(await offline.startOnBase(repo)).toMatchObject({ start: { head: known, base: known }, notice: { level: 'warning' } });
    expect((await online.startOnBase(repo)).start.head).toBe(known);
    await expect(online.startOnBase(repo, { baseBranch: 'gone', remote: 'origin' })).rejects.toThrow(/gone could not be found/);
    // The remote is there and could be pushed to, but what it has on the base is not known here.
    git(repo, 'update-ref', '-d', 'refs/remotes/origin/HEAD');
    git(repo, 'update-ref', '-d', 'refs/remotes/origin/production');
    await expect(offline.startOnBase(repo, { baseBranch: 'production', remote: 'origin' })).rejects.toThrow(/Run git fetch origin production:.*never pushed/);
    expect((await online.startOnBase(repo, { baseBranch: 'production', remote: 'origin' })).start.head).toBe(known);
    // No remote: its own base branch is all there is.
    git(repo, 'remote', 'remove', 'origin');
    expect((await online.startOnBase(repo, { baseBranch: 'production', remote: 'origin' })).start.head).toBe(local);
  });

  it('uses the local default branch only when opted out, even with a newer tracking ref', async () => {
    const { repo, pushNewer } = onFeatureBranch();
    const known = git(repo, 'rev-parse', 'refs/remotes/origin/production');
    const remote = pushNewer(1);
    const offline = new BaseRefresh({ enabled: async () => false });
    expect((await offline.startFromDefault(repo)).start?.head).toBe(known);
    expect(git(repo, 'rev-parse', 'origin/production')).toBe(known);
    git(repo, 'fetch', '-q', 'origin');
    expect((await offline.startFromDefault(repo)).start?.head).toBe(known);
    git(repo, 'switch', '-q', 'production');
    const local = commit(repo, 'local.txt', 'mine\n');
    git(repo, 'switch', '-q', 'feat/old');
    expect((await new BaseRefresh({ enabled: async () => true }).startFromDefault(repo)).start?.head).toBe(remote);
    expect((await offline.startFromDefault(repo)).start?.head).toBe(local);
  });
});

describe('a new session in a checkout off its default branch', () => {
  async function world() {
    const workspace = new Workspace(memoryPersistence());
    const agents = new FakeAgents();
    const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, tempDir('data'), { git: { username: sampleUsername } });
    const checkout = onFeatureBranch();
    const project = await runtime.registerProject(checkout.repo, 'cm');
    const headOf = async (id: string) => {
      await runtime.idle(id);
      const session = (await workspace.state()).sessions.find((s) => s.id === id)!;
      return git(session.worktreePath!, 'rev-parse', 'HEAD');
    };
    return { workspace, runtime, project, headOf, ...checkout };
  }

  it('cuts a new worktree from a named remote branch without changing the checkout or defaults', async () => {
    const { runtime, project, headOf, workspace, repo, feature, pushNewer } = await world();
    const tip = pushNewer(1);
    git(repo, 'push', '-q', 'origin', 'production:feat/0.4.0');
    const wanted = git(repo, 'rev-parse', 'production');
    git(repo, 'update-ref', '-d', 'refs/remotes/origin/feat/0.4.0');
    await runtime.startBase.remember(project.id, 'current');
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Fix it', startBranch: 'feat/0.4.0' });
    expect(await headOf(session.id)).toBe(wanted);
    const row = (await workspace.state()).sessions.find(s => s.id === session.id)!;
    expect(git(row.worktreePath!, 'config', '--get', `branch.${row.branch}.kestrelbaseref`)).toBe('feat/0.4.0');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(feature);
    expect(await runtime.startBase.remembered(project.id)).toBe('current');
    expect(await runtime.gitDefaults.of(project.id)).toEqual({ baseBranch: '', remote: '' });
    expect(wanted).not.toBe(tip);
  });

  it('starts consecutive preset sessions at the latest remote tip despite a diverged local branch', async () => {
    const { runtime, project, headOf, repo, feature, pushNewer } = await world();
    git(repo, 'branch', '-f', 'production', feature);
    const start = async () => headOf((await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Fix it', startBranch: 'production' })).id);
    const first = pushNewer(1);
    expect(await start()).toBe(first);
    const second = pushNewer(2);
    expect(await start()).toBe(second);
    expect(git(repo, 'rev-parse', 'production')).toBe(feature);
    await runtime.gitPrefs.setStartFromLatest(false);
    expect(await start()).toBe(feature);
  });

  it('includes local commits and edits together for Local branch and neither for Remote branch', async () => {
    const { runtime, workspace, project, repo, feature, headOf, pushNewer } = await world();
    git(repo, 'branch', '-f', 'production', feature);
    git(repo, 'switch', '-q', 'production');
    const tip = pushNewer(1);
    writeFileSync(join(repo, 'a.txt'), 'staged\n');
    git(repo, 'add', 'a.txt');
    writeFileSync(join(repo, 'a.txt'), 'working\n');
    writeFileSync(join(repo, 'new.bin'), Buffer.from([0, 13, 255]));
    const request = { agent: 'claude' as const, projectId: project.id, prompt: 'Fix it', startBranch: 'production' };
    const ask = async () => runtime.start({ ...request, localWork: 'ask' }).then(() => { throw new Error('Expected a question'); }, (error) => {
      if (!(error instanceof LocalWorkRequired)) throw error;
      return error.question;
    });
    const question = await ask();
    expect(question).toMatchObject({ branch: 'production', ahead: 1, behind: 1, edits: 2 });
    expect((await workspace.state()).sessions).toHaveLength(0);
    for (const local of [true, false]) {
      const session = await runtime.start({ ...request, localWork: { revision: question.revision, local } });
      expect(await headOf(session.id)).toBe(local ? feature : tip);
      const path = (await workspace.state()).sessions.find(s => s.id === session.id)!.worktreePath!;
      if (!local) {
        expect(git(path, 'status', '--porcelain')).toBe('');
        continue;
      }
      expect(readFileSync(join(path, 'new.bin'))).toEqual(Buffer.from([0, 13, 255]));
      expect(readFileSync(join(path, 'a.txt'), 'utf8')).toBe('working\n');
      expect(git(path, 'diff', '--cached', '--name-only')).toBe('');
    }
    expect(git(repo, 'show', ':a.txt')).toBe('staged');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(feature);
    git(repo, 'switch', '-q', 'feat/old');
    await expect(runtime.start({ ...request, localWork: { revision: question.revision, local: false } })).rejects.toMatchObject({ question: { edits: 0 } });
  });

  it('offers edits on top of the latest commit when there are no local commits', async () => {
    const { runtime, workspace, project, repo, headOf, pushNewer } = await world();
    git(repo, 'switch', '-q', 'production');
    const tip = pushNewer(1);
    writeFileSync(join(repo, 'new.txt'), 'local only');
    const request = { agent: 'claude' as const, projectId: project.id, prompt: 'Fix it' };
    const error = await runtime.start({ ...request, localWork: 'ask' }).catch((e: unknown) => e);
    if (!(error instanceof LocalWorkRequired)) throw new Error('Expected a question');
    expect(error.question).toMatchObject({ ahead: 0, edits: 1 });
    const session = await runtime.start({ ...request, localWork: { revision: error.question.revision, local: false } });
    expect(await headOf(session.id)).toBe(tip);
    const path = (await workspace.state()).sessions[0]!.worktreePath!;
    expect(git(path, 'status', '--porcelain')).toBe('');
    const included = await runtime.start({ ...request, localWork: { revision: error.question.revision, local: true } });
    expect(await headOf(included.id)).toBe(tip);
    const copy = (await workspace.state()).sessions.find(s => s.id === included.id)!.worktreePath!;
    expect(readFileSync(join(copy, 'new.txt'), 'utf8')).toBe('local only');
  });

  it('stashes tracked and new files only on Run, then starts from a fresh remote tip and can restore the edits', async () => {
    const { runtime, workspace, project, repo, headOf, pushNewer } = await world();
    git(repo, 'switch', '-q', 'production');
    const original = git(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'a.txt'), 'working\n');
    writeFileSync(join(repo, 'new.txt'), 'untracked\n');
    const request = { agent: 'claude' as const, projectId: project.id, prompt: 'Fix it', startBranch: 'production' };
    const error = await runtime.start({ ...request, localWork: 'ask' }).catch((e: unknown) => e);
    if (!(error instanceof LocalWorkRequired)) throw new Error('Expected a question');
    const { question } = error;
    expect(question).toMatchObject({ fetchState: 'latest', edits: 2, projectId: project.id });
    const stash = () => startBaseRoute(['api', 'start-base', 'stash'], 'POST', async () => ({ ...question }), workspace, runtime.startBase, undefined, runtime);
    git(repo, 'switch', '-q', 'feat/old');
    await expect(stash()).rejects.toThrow(/no longer match/);
    expect(git(repo, 'stash', 'list')).toBe('');
    git(repo, 'switch', '-q', 'production');
    const result = await stash();
    expect(result?.status).toBe(200);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(git(repo, 'stash', 'list')).toContain('Kestrel session');
    await expect(stash()).rejects.toThrow(/no longer match/);
    const tip = pushNewer(1);
    const session = await runtime.start({ ...request, localWork: { revision: (result!.body as { revision: string }).revision, local: false } });
    expect(await headOf(session.id)).toBe(tip);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(original);
    git(repo, 'stash', 'pop');
    expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('untracked\n');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('working\n');
  });

  it('starts from the local commits when the only change listed is a staged edit the working file undid', async () => {
    const { runtime, workspace, project, repo, headOf, feature } = await world();
    writeFileSync(join(repo, 'feature.txt'), 'staged\n');
    git(repo, 'add', 'feature.txt');
    writeFileSync(join(repo, 'feature.txt'), 'mine\n');
    const request = { agent: 'claude' as const, projectId: project.id, prompt: 'Fix it', base: 'current' as const };
    const error = await runtime.start({ ...request, localWork: 'ask' }).catch((e: unknown) => e);
    if (!(error instanceof LocalWorkRequired)) throw new Error('Expected a question');
    expect(error.question.edits).toBe(1);
    const session = await runtime.start({ ...request, localWork: { revision: error.question.revision, local: true } });
    expect(await headOf(session.id)).toBe(feature);
    const path = (await workspace.state()).sessions.find(s => s.id === session.id)!.worktreePath!;
    expect(git(path, 'status', '--porcelain')).toBe('');
  });

  it('rejects conflicting edits before creating a row and keeps the original checkout', async () => {
    const { runtime, workspace, project, repo, pushNewer } = await world();
    git(repo, 'switch', 'production');
    pushNewer(1);
    writeFileSync(join(repo, 'b.txt'), 'also added locally');
    const request = { agent: 'claude' as const, projectId: project.id, prompt: 'Fix it' };
    const error = await runtime.start({ ...request, localWork: 'ask' }).catch((e: unknown) => e);
    if (!(error instanceof LocalWorkRequired)) throw new Error('Expected a question');
    await expect(runtime.start({ ...request, localWork: { revision: error.question.revision, local: true } })).rejects.toThrow(/applied cleanly/);
    expect((await workspace.state()).sessions).toHaveLength(0);
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('also added locally');
  });

  it('recognizes a symlinked subfolder and explains a disabled fetch separately', async () => {
    const repo = makeRepo();
    const path = join(tempDir('link'), 'checkout');
    mkdirSync(join(repo, 'sub'));
    symlinkSync(join(repo, 'sub'), path, 'dir');
    writeFileSync(join(repo, 'sub', 'file'), 'local');
    const error = await resolveLocalWork(path, { notice: null }, 'ask', 'p', 'f', false).catch((e: unknown) => e);
    if (!(error instanceof LocalWorkRequired)) throw new Error('Expected a question');
    expect(error.question.fetchState).toBe('disabled');
    await stashLocalWork(path, error.question.revision);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('returns the session before the fetch finishes for clean current and preset starts', async () => {
    const workspace = new Workspace(memoryPersistence());
    const agents = new FakeAgents();
    const { repo } = onFeatureBranch();
    git(repo, 'switch', 'production');
    let resume!: () => void;
    const blocked = new Promise<void>((resolve) => { resume = resolve; });
    const fetch = vi.fn(() => blocked);
    const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, tempDir('data'), { baseFetch: fetch });
    const project = await runtime.registerProject(repo, 'clean');
    const pending = [undefined, 'production'].map(startBranch => runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Fix it', startBranch, localWork: 'ask' }));
    try {
      const sessions = await Promise.all(pending);
      expect(sessions).toHaveLength(2);
      expect(fetch.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      resume();
    }
    for (const session of await Promise.all(pending)) await runtime.idle(session.id);
    expect(fetch).toHaveBeenCalled();
  });

  it('refuses invalid or missing branches before the session exists', async () => {
    const { runtime, project, workspace } = await world();
    for (const startBranch of ['missing', 'HEAD', 'main~1', 'x:y', '']) {
      await expect(runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Fix it', startBranch })).rejects.toThrow(/branch/);
    }
    expect((await workspace.state()).sessions).toHaveLength(0);
  });

  it('starts from the default branch or the checkout, as answered', async () => {
    const { runtime, project, headOf, feature, pushNewer } = await world();
    const newest = pushNewer(1);
    const fromDefault = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Fix it', base: 'default' });
    expect(await headOf(fromDefault.id)).toBe(newest);
    const asItIs = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Fix it', base: 'current' });
    expect(await headOf(asItIs.id)).toBe(feature);
  });

  it('asks until an answer is remembered, then uses it without asking', async () => {
    const { workspace, runtime, project, headOf, pushNewer } = await world();
    expect(await baseQuestion(workspace, runtime.startBase, project.id, null)).toMatchObject({ projectName: 'cm', branch: 'feat/old', defaultBranch: 'production', ahead: 1 });
    await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Fix it', base: 'default', rememberBase: true });
    expect(await runtime.startBase.prefs()).toEqual({ [project.id]: 'default' });
    expect(await baseQuestion(workspace, runtime.startBase, project.id, null)).toBeNull();
    const newest = pushNewer(1);
    const unasked = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Fix it' });
    expect(await headOf(unasked.id)).toBe(newest);
  });

  it('starts an agent’s child from the default branch when nothing is remembered', async () => {
    const { workspace, runtime, project, headOf, pushNewer } = await world();
    const newest = pushNewer(1);
    const child = await workspace.addSession({ title: 'Child', agent: 'claude', startedIn: project.id, state: 'running' });
    expect(await runtime.launchChild(child, project, project.folders[0]!, 'Do the part', 'spawn', '', 'ask')).toEqual({ ok: true });
    expect(await headOf(child.id)).toBe(newest);
  });

  it('serves the check and the remembered answers over HTTP, and refuses a bad choice with the reason', async () => {
    const { workspace, runtime, project } = await world();
    const route = (parts: string[], method: string, body: Record<string, unknown> = {}) => startBaseRoute(parts, method, async () => body, workspace, runtime.startBase);
    expect(await route(['api', 'start-base', 'check'], 'POST', { projectId: project.id })).toMatchObject({ status: 200, body: { question: { branch: 'feat/old' } } });
    expect(await route(['api', 'start-base'], 'PUT', { projectId: project.id, choice: 'sideways' })).toEqual({ status: 400, body: { error: 'choice must be "default", "current" or null.' } });
    expect(await route(['api', 'start-base'], 'PUT', { projectId: project.id, choice: 'current' })).toEqual({ status: 200, body: { prefs: { [project.id]: 'current' } } });
    expect(await route(['api', 'start-base'], 'PUT', { projectId: project.id, choice: null })).toEqual({ status: 200, body: { prefs: {} } });
    expect(await route(['api', 'other'], 'GET')).toBeNull();
  });

  it('forgets a remembered answer when asked to', async () => {
    const prefs = new StartBase();
    await prefs.remember('p', 'current');
    expect(await prefs.remember('p', null)).toEqual({});
  });
});
