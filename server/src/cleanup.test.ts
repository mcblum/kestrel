// Cleanup after a merged pull request (shared/cleanup-policy.ts, cleanup/*): the rule, and on a
// real repository a session whose request is seen merged.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { cleanupPolicyRoute } from './cleanup/api.ts';
import { landingRoute, worktreesRoute } from './landing-api.ts';
import { unpushedCommits } from './cleanup/on-merge.ts';
import { baseOf } from './git.ts';
import { CleanupPrefs } from './cleanup/prefs.ts';
import { memoryPersistence } from './persistence/memory.ts';
import { runScript } from './project-scripts/run.ts';
import { SessionRuntime } from './runtime.ts';
import { DEFAULT_AUTOPILOT_PREFS, newRecord } from '@kestrel/agent-contract/reviews';
import { cleanupPlan, GLOBAL_POLICY, mergedNotice, NO_CLEANUP, policyFor, policyProblem, sanitizePolicies, type CleanupPolicy } from '@kestrel/settings';
import { FakeAgents } from './test-agent.ts';
import { AUTO_REMOVED_NOTICE } from '@kestrel/agent-contract/delegation';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { cleanWhoDoesWhat } from '@kestrel/agent-contract';
import { parseWorkflow } from '@kestrel/agent-contract/workflows';
import { newRun, type Run } from '@kestrel/agent-contract/workflows';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const tempDir = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `kestrel-${name}-`)));
const ALL: CleanupPolicy = { archive: true, removeWorktree: true, deleteBranch: true };
const CLEAN = { working: false, hasWorktree: true, uncommitted: 0, unpushed: 0 };

/** A command-only run of another computer led by `lead`: this computer's runner leaves it alone, the clean-up sees it. */
function otherComputersRun(lead: string): Run {
  const parsed = parseWorkflow({ name: 'Check', start: 'check', stages: { check: { does: { command: 'true' }, prompt: 'Check it.', to: [{ stage: 'end', when: 'Done', on: 'pass' }] } } }, { roles: BUILT_IN_ROLES, agents: [], lenient: true });
  if (!parsed.ok) throw new Error(parsed.problem);
  return newRun({ id: 'run-1', workflow: { id: 'w1', version: 1, name: 'Check' }, def: parsed.workflow, machine: 'elsewhere', lead, project: null, input: { kind: 'session', text: '', session: lead } }, 0);
}

describe('the rule', () => {
  it('does what the policy asks when nothing would be lost', () => {
    expect(cleanupPlan(ALL, CLEAN)).toEqual({ archive: true, removeWorktree: true, deleteBranch: true, later: false, kept: [] });
    expect(cleanupPlan({ ...NO_CLEANUP, archive: true }, CLEAN)).toEqual({ archive: true, removeWorktree: false, deleteBranch: false, later: false, kept: [] });
    expect(cleanupPlan(NO_CLEANUP, CLEAN)).toEqual({ archive: false, removeWorktree: false, deleteBranch: false, later: false, kept: [] });
  });

  it('without archiving, leaves the worktree for the automatic removal a day after it was last used, and says so', () => {
    const plan = cleanupPlan({ archive: false, removeWorktree: true, deleteBranch: true }, { ...CLEAN, uncommitted: 3, unpushed: 2 });
    expect(plan).toEqual({ archive: false, removeWorktree: false, deleteBranch: false, later: true, kept: [] });
    expect(mergedNotice(plan)).toBe('Its pull request was merged. Kestrel removes its worktree a day after it was last used (sooner if this computer runs low on disk), if everything in it is committed and pushed by then.');
    expect(cleanupPlan({ archive: false, removeWorktree: true, deleteBranch: false }, { ...CLEAN, hasWorktree: false })).toEqual({ archive: false, removeWorktree: false, deleteBranch: false, later: false, kept: [] });
  });

  it('keeps a worktree with uncommitted files, and a branch with commits never pushed, and says so', () => {
    expect(cleanupPlan(ALL, { ...CLEAN, uncommitted: 2 })).toEqual({ archive: true, removeWorktree: false, deleteBranch: false, later: false, kept: ['Its worktree was kept: 2 files in it are not committed.'] });
    expect(cleanupPlan(ALL, { ...CLEAN, unpushed: 1 })).toEqual({ archive: true, removeWorktree: true, deleteBranch: false, later: false, kept: ['Its branch was kept: 1 commit on it was never pushed.'] });
  });

  it('leaves a session that is still working, and one with no worktree only archives', () => {
    expect(cleanupPlan(ALL, { ...CLEAN, working: true })).toEqual({ archive: false, removeWorktree: false, deleteBranch: false, later: false, kept: [] });
    expect(cleanupPlan(ALL, { ...CLEAN, hasWorktree: false })).toEqual({ archive: true, removeWorktree: false, deleteBranch: false, later: false, kept: [] });
  });

  it('tells the session what was done and what was kept', () => {
    expect(mergedNotice(cleanupPlan(ALL, CLEAN))).toBe('Its pull request was merged, so Kestrel archived this session, removed its worktree and deleted its local branch.');
    expect(mergedNotice(cleanupPlan(ALL, { ...CLEAN, uncommitted: 1 }))).toBe('Its pull request was merged, so Kestrel archived this session. Its worktree was kept: 1 file in it is not committed.');
    expect(mergedNotice(cleanupPlan(NO_CLEANUP, CLEAN))).toBeNull();
  });

  it('follows a project’s own policy over the app-wide one, and never deletes a branch without its worktree', () => {
    const all = sanitizePolicies({ [GLOBAL_POLICY]: { archive: true }, p: { archive: false, removeWorktree: false, deleteBranch: true } });
    expect(policyFor(all, 'other')).toEqual({ archive: true, removeWorktree: false, deleteBranch: false });
    expect(policyFor(all, 'p')).toEqual(NO_CLEANUP);
    expect(policyFor({}, 'p')).toEqual(NO_CLEANUP);
    expect(policyProblem({ archive: true, removeWorktree: false, deleteBranch: true })).toMatch(/only with its worktree removed/);
    expect(policyProblem({ archive: true })).toMatch(/Send archive, removeWorktree and deleteBranch/);
    expect(policyProblem(ALL)).toBeNull();
  });
});

describe('a session whose pull request is merged', () => {
  async function world() {
    const workspace = new Workspace(memoryPersistence());
    const agents = new FakeAgents();
    const shellEnv = { SHELL: '/bin/sh', PATH: process.env.PATH, HOME: tempDir('home') };
    const clock = { at: Date.now() };
    const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, tempDir('data'), { projectScripts: { run: (run) => runScript({ ...run, env: shellEnv }) }, now: () => clock.at });
    const repo = makeRepo();
    const bare = join(tempDir('remote'), 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    git(repo, 'remote', 'add', 'origin', bare);
    git(repo, 'push', '-q', '-u', 'origin', 'main');
    const project = await runtime.registerProject(repo, 'app');
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Fix it' });
    await runtime.idle(session.id);
    const row = async () => {
      const s = await workspace.state();
      return s.sessions.find((x) => x.id === session.id) ?? s.archived.sessions.find((x) => x.id === session.id)!;
    };
    const { worktreePath, branch } = await row();
    /** One commit on the session's branch, pushed or not. */
    const commit = (push: boolean) => {
      writeFileSync(join(worktreePath!, 'fix.txt'), 'fixed\n');
      git(worktreePath!, 'add', '.');
      git(worktreePath!, 'commit', '-q', '-m', 'fix');
      if (push) git(worktreePath!, 'push', '-q', '-u', 'origin', branch!);
    };
    /** The host now says the request is merged, as the pull request sync would record it. */
    const merge = async () => {
      await workspace.recordRequests(session.id, [{ host: 'github', number: 7, url: 'https://example.test/pr/7', state: 'open' } as never]);
      await workspace.recordRequests(session.id, [{ host: 'github', number: 7, url: 'https://example.test/pr/7', state: 'merged' } as never]);
      return runtime.mergeCleanup.merged(session.id);
    };
    const archived = async () => (await workspace.state()).archived.sessions.some((s) => s.id === session.id);
    const notices = () => runtime.overlay(session.id)?.messages.filter((m) => m.notice).map((m) => m.text) ?? [];
    /** The automatic removal's pass, as it runs by itself on this desktop, where its switch is off by default. */
    const clean = () => runtime.autoCleanup.now({ ignoreIdle: false, force: false, untilFree: false });
    return { runtime, workspace, repo, project, session, worktree: worktreePath!, branch: branch!, commit, merge, archived, row, notices, clock, clean };
  }

  it('without archiving, keeps the worktree for a day after it was last used, then the automatic removal takes it and its branch even where its switch is off', async () => {
    const { runtime, repo, commit, merge, archived, worktree, branch, notices, clock, clean } = await world();
    await runtime.cleanupPrefs.set(GLOBAL_POLICY, { archive: false, removeWorktree: true, deleteBranch: true });
    expect((await runtime.cleanupPrefs.auto()).desktop).toBe(false);
    commit(true);
    expect(await merge()).toMatchObject({ archive: false, removeWorktree: false, later: true });
    expect(await archived()).toBe(false);
    expect(existsSync(worktree)).toBe(true);
    expect(notices().at(-1)).toMatch(/removes its worktree a day after it was last used/);
    // Within the day the work may go on: nothing is removed.
    clock.at += 23 * 60 * 60 * 1000;
    expect((await clean()).removed).toEqual([]);
    expect(existsSync(worktree)).toBe(true);
    clock.at += 2 * 60 * 60 * 1000;
    const outcome = await clean();
    expect(outcome).toMatchObject({ off: true });
    expect(outcome.removed).toHaveLength(1);
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'branch', '--list', branch)).toBe('');
  });

  it('a merge whose archive script failed leaves nothing for later: the day passing takes neither worktree nor branch', async () => {
    const { runtime, repo, project, commit, merge, archived, worktree, branch, clock, clean } = await world();
    await runtime.cleanupPrefs.set(GLOBAL_POLICY, ALL);
    await runtime.projectScripts.scripts.set(project.id, { setup: '', archive: 'exit 4' });
    commit(true);
    expect(await merge()).toMatchObject({ archive: false, removeWorktree: false, later: false });
    expect(await archived()).toBe(false);
    clock.at += 25 * 60 * 60 * 1000;
    expect((await clean()).removed).toEqual([]);
    expect(existsSync(worktree)).toBe(true);
    expect(git(repo, 'branch', '--list', branch)).toContain(branch);
    // With the automatic removal switched on too: the unfinished merge is no reason; only idle days are.
    await runtime.cleanupPrefs.setAuto({ kind: 'app', on: true });
    expect((await clean()).removed).toEqual([]);
    expect(existsSync(worktree)).toBe(true);
    clock.at += 8 * 24 * 60 * 60 * 1000;
    expect((await clean()).removed).toHaveLength(1);
    expect(git(repo, 'branch', '--list', branch)).toContain(branch);
  });

  it('a low-disk pass inside the day may take a merged worktree, but never its branch', async () => {
    const { runtime, repo, commit, merge, worktree, branch, row } = await world();
    await runtime.cleanupPrefs.set(GLOBAL_POLICY, { archive: false, removeWorktree: true, deleteBranch: true });
    await runtime.cleanupPrefs.setAuto({ kind: 'app', on: true });
    commit(true);
    await merge();
    const outcome = await runtime.autoCleanup.now({ ignoreIdle: true, force: false, untilFree: false });
    expect(outcome.removed).toHaveLength(1);
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'branch', '--list', branch)).toContain(branch);
    expect((await row()).worktreeRemoved).toBe(worktree);
  });

  it('a merge that archives and git refuses to delete the branch says only what was done, and returns that', async () => {
    const { runtime, repo, commit, merge, archived, worktree, branch, notices } = await world();
    await runtime.cleanupPrefs.set(GLOBAL_POLICY, ALL);
    commit(true);
    const lock = join(repo, '.git', 'refs', 'heads', `${branch}.lock`);
    execFileSync('mkdir', ['-p', dirname(lock)]);
    writeFileSync(lock, '');
    expect(await merge()).toEqual({ archive: true, removeWorktree: true, deleteBranch: false, later: false, kept: [] });
    expect(await archived()).toBe(true);
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'branch', '--list', branch)).toContain(branch);
    expect(notices()).toContain('Its pull request was merged, so Kestrel archived this session and removed its worktree.');
    expect(notices().some((n) => /could not delete its local branch/.test(n))).toBe(true);
    expect(notices().some((n) => /deleted its local branch/.test(n))).toBe(false);
    unlinkSync(lock);
  });

  it('Discard asked to delete the branch says so when git refuses, after recording the removal', async () => {
    const { runtime, repo, session, commit, worktree, branch, row } = await world();
    commit(true);
    const lock = join(repo, '.git', 'refs', 'heads', `${branch}.lock`);
    execFileSync('mkdir', ['-p', dirname(lock)]);
    writeFileSync(lock, '');
    const answer = await landingRoute(['api', 'sessions', session.id, 'discard'], 'POST', async () => ({ deleteBranch: true }), runtime);
    expect(answer).toMatchObject({ status: 409, body: { error: expect.stringContaining('git would not delete its branch') } });
    expect(existsSync(worktree)).toBe(false);
    expect((await row()).worktreeDiscarded).toBe(true);
    expect(git(repo, 'branch', '--list', branch)).toContain(branch);
    unlinkSync(lock);
  });

  it('when git cannot delete the branch, the removal is still recorded so a reply brings the worktree back, and the session is told', async () => {
    const { runtime, repo, session, commit, merge, worktree, branch, clock, clean, row, notices } = await world();
    await runtime.cleanupPrefs.set(GLOBAL_POLICY, { archive: false, removeWorktree: true, deleteBranch: true });
    commit(true);
    await merge();
    clock.at += 25 * 60 * 60 * 1000;
    // A lock on the branch's ref: git removes the folder, then refuses to delete the branch.
    const lock = join(git(repo, 'rev-parse', '--git-common-dir').replace(/^(?!\/)/, `${repo}/`), 'refs', 'heads', `${branch}.lock`);
    execFileSync('mkdir', ['-p', dirname(lock)]);
    writeFileSync(lock, '');
    expect((await clean()).removed).toEqual([session.id]);
    expect(existsSync(worktree)).toBe(false);
    expect(await row()).toMatchObject({ worktreeDiscarded: true, worktreeRemoved: worktree });
    expect(git(repo, 'branch', '--list', branch)).toContain(branch);
    expect(notices().some((n) => /could not delete its local branch/.test(n))).toBe(true);
    unlinkSync(lock);
    expect(await runtime.restoreWorktree(session.id)).toBe('branch');
    expect(existsSync(join(worktree, 'fix.txt'))).toBe(true);
  });

  it('a restore still setting up is waited for by whoever asks next, and no removal takes it meanwhile', async () => {
    const { runtime, workspace, project, session, commit, worktree, row } = await world();
    commit(true);
    await workspace.setSessionComplete(session.id, true);
    await runtime.cleanupPrefs.setAuto({ kind: 'app', on: true });
    await runtime.autoCleanup.now({ ignoreIdle: false, force: true, untilFree: false });
    expect(existsSync(worktree)).toBe(false);
    await runtime.projectScripts.scripts.set(project.id, { setup: 'sleep 1', archive: '' });
    const order: string[] = [];
    const first = runtime.restoreWorktree(session.id).then((from) => (order.push('restored'), from));
    // The folder is attached (the session shows its path) while the setup script still runs.
    await vi.waitFor(async () => expect((await row()).worktreeRemoved).toBeUndefined());
    const during = await runtime.autoCleanup.now({ ignoreIdle: true, force: true, untilFree: false });
    expect(during.removed).toEqual([]);
    expect(during.failed).toEqual([{ sessionId: session.id, reason: 'Kept the worktree: it is being checked out again.' }]);
    const second = runtime.restoreWorktree(session.id).then(() => order.push('second'));
    await Promise.all([first, second]);
    expect(order).toEqual(['restored', 'second']);
    expect(existsSync(join(worktree, 'fix.txt'))).toBe(true);
  });

  it('a merged session whose policy keeps its worktree is not taken for the merge where the switch is off, only once it is idle', async () => {
    const { runtime, commit, merge, worktree, clock, clean } = await world();
    await runtime.cleanupPrefs.set(GLOBAL_POLICY, { archive: false, removeWorktree: false, deleteBranch: false });
    commit(true);
    await merge();
    clock.at += 3 * 24 * 60 * 60 * 1000;
    expect((await clean()).removed).toEqual([]);
    expect(existsSync(worktree)).toBe(true);
    clock.at += 5 * 24 * 60 * 60 * 1000;
    await runtime.cleanupPrefs.setAuto({ idle: false });
    expect((await clean()).removed).toEqual([]);
    await runtime.cleanupPrefs.setAuto({ idle: true });
    expect((await clean()).removed).toHaveLength(1);
    expect(existsSync(worktree)).toBe(false);
  });

  it('is left alone until a policy is set', async () => {
    const { merge, archived, worktree } = await world();
    expect(await merge()).toBeNull();
    expect(await archived()).toBe(false);
    expect(existsSync(worktree)).toBe(true);
  });

  it('is archived, its worktree removed and its pushed branch deleted, and is told so', async () => {
    const { runtime, repo, commit, merge, archived, worktree, branch, row, notices } = await world();
    await runtime.cleanupPrefs.set(GLOBAL_POLICY, ALL);
    commit(true);
    expect(await unpushedCommits(repo, branch)).toBe(0);
    expect(await merge()).toEqual({ archive: true, removeWorktree: true, deleteBranch: true, later: false, kept: [] });
    expect(await archived()).toBe(true);
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'branch', '--list', branch)).toBe('');
    expect((await row()).worktreeDiscarded).toBe(true);
    expect(notices()).toContain('Its pull request was merged, so Kestrel archived this session, removed its worktree and deleted its local branch.');
  });

  it('waits while Autopilot watches the target branch\'s pipeline, and goes ahead once that ends quietly', async () => {
    const { runtime, workspace, session, commit, archived, worktree } = await world();
    await runtime.cleanupPrefs.set(GLOBAL_POLICY, ALL);
    commit(true);
    await workspace.setAutopilot(session.id, { ...newRecord(7, { merge: false, watch: true }, DEFAULT_AUTOPILOT_PREFS) });
    const cleanups = vi.spyOn(runtime.mergeCleanup, 'merged');
    // The sync records the request merged: the clean-up the policy asks for is held, since a failure there needs the worktree.
    await workspace.recordRequests(session.id, [{ host: 'github', number: 7, url: 'https://example.test/pr/7', state: 'open' } as never]);
    await workspace.recordRequests(session.id, [{ host: 'github', number: 7, url: 'https://example.test/pr/7', state: 'merged' } as never]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(cleanups).not.toHaveBeenCalled();
    expect(await archived()).toBe(false);
    expect(existsSync(worktree)).toBe(true);
    // The pipeline passed (the watcher's `watchEnded`): the held clean-up runs.
    (runtime as unknown as { cleanUpHeld(id: string): void }).cleanUpHeld(session.id);
    expect(cleanups).toHaveBeenCalledWith(session.id);
    await vi.waitFor(async () => expect(await archived()).toBe(true));
    expect(existsSync(worktree)).toBe(false);
  });

  it('keeps a worktree with uncommitted files, and still archives', async () => {
    const { runtime, merge, archived, worktree, notices } = await world();
    await runtime.cleanupPrefs.set(GLOBAL_POLICY, ALL);
    writeFileSync(join(worktree, 'draft.txt'), 'not committed\n');
    expect(await merge()).toMatchObject({ archive: true, removeWorktree: false, deleteBranch: false });
    expect(existsSync(join(worktree, 'draft.txt'))).toBe(true);
    expect(await archived()).toBe(true);
    expect(notices().at(-1)).toMatch(/Its worktree was kept: 1 file in it is not committed\./);
  });

  it('keeps a branch with a commit that was never pushed, but removes the clean worktree', async () => {
    const { runtime, repo, commit, merge, worktree, branch } = await world();
    await runtime.cleanupPrefs.set(GLOBAL_POLICY, ALL);
    commit(false);
    expect(await merge()).toMatchObject({ removeWorktree: true, deleteBranch: false, kept: ['Its branch was kept: 1 commit on it was never pushed.'] });
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'branch', '--list', branch)).not.toBe('');
  });

  it('follows the project’s own policy, and stops when the archive script fails', async () => {
    const { runtime, project, merge, archived, worktree, notices } = await world();
    await runtime.cleanupPrefs.set(GLOBAL_POLICY, ALL);
    await runtime.cleanupPrefs.set(project.id, { archive: true, removeWorktree: true, deleteBranch: false });
    await runtime.projectScripts.scripts.set(project.id, { setup: '', archive: 'echo port busy; exit 4' });
    expect(await merge()).toMatchObject({ archive: false, removeWorktree: false });
    expect(await archived()).toBe(false);
    expect(existsSync(worktree)).toBe(true);
    expect(notices().at(-1)).toBe('Its pull request was merged. The project\'s archive script failed (exit 4). It was not archived, and its worktree was left as it is.');
  });

  it('serves and stores the policies over HTTP, a project’s own and the way back to the app-wide one', async () => {
    const { project } = await world();
    const workspace = { state: async () => ({ projects: [{ id: project.id }] }) } as never;
    const prefs = new CleanupPrefs();
    const route = (method: string, body: Record<string, unknown> = {}) => cleanupPolicyRoute(['api', 'cleanup-policy'], method, async () => body, workspace, prefs);
    expect(await route('GET')).toEqual({ status: 200, body: { policies: {}, auto: { node: true, desktop: false, idle: true, idleDays: 7, failedRuns: true, failedRunDays: 7 } } });
    expect(await route('PUT', { scope: 'nope', policy: ALL })).toEqual({ status: 400, body: { error: 'No such project.' } });
    expect(await route('PUT', { scope: GLOBAL_POLICY, policy: { archive: true, removeWorktree: false, deleteBranch: true } })).toMatchObject({ status: 400 });
    expect(await route('PUT', { scope: GLOBAL_POLICY, policy: ALL })).toEqual({ status: 200, body: { policies: { '*': ALL } } });
    expect(await route('PUT', { scope: project.id, policy: NO_CLEANUP })).toEqual({ status: 200, body: { policies: { '*': ALL, [project.id]: NO_CLEANUP } } });
    expect(await route('PUT', { scope: project.id, policy: null })).toEqual({ status: 200, body: { policies: { '*': ALL } } });
    expect(await route('PUT', { scope: GLOBAL_POLICY, policy: null })).toMatchObject({ status: 400 });
    // The automatic removal (worker-nodes.md 17.2): a kind's switch and the idle days.
    const auto = (body: Record<string, unknown>) => cleanupPolicyRoute(['api', 'cleanup-policy', 'auto'], 'PUT', async () => body, workspace, prefs);
    expect(await auto({ kind: 'desktop', on: true })).toEqual({ status: 200, body: { auto: { node: true, desktop: true, idle: true, idleDays: 7, failedRuns: true, failedRunDays: 7 } } });
    expect(await auto({ idleDays: 30 })).toEqual({ status: 200, body: { auto: { node: true, desktop: true, idle: true, idleDays: 30, failedRuns: true, failedRunDays: 7 } } });
    expect(await auto({ idleDays: 91 })).toMatchObject({ status: 400 });
    expect(await auto({ failedRunDays: 0 })).toEqual({ status: 200, body: { auto: { node: true, desktop: true, idle: true, idleDays: 30, failedRuns: true, failedRunDays: 0 } } });
    expect(await auto({ failedRunDays: -1 })).toMatchObject({ status: 400 });
    expect(await auto({ idle: false, failedRuns: false })).toMatchObject({ status: 200, body: { auto: { idle: false, idleDays: 30, failedRuns: false, failedRunDays: 0 } } });
    expect(await auto({ idle: 'no' })).toMatchObject({ status: 400 });
    expect(await auto({ kind: 'phone', on: true })).toMatchObject({ status: 400 });
    expect(await auto({})).toMatchObject({ status: 400 });
  });
});

describe('worktrees removed by themselves, and brought back by a reply (worker-nodes.md 17.2, 17.3)', () => {
  async function world(start: { foremanOf?: string } = {}) {
    const workspace = new Workspace(memoryPersistence());
    const agents = new FakeAgents();
    const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, tempDir('data'));
    const repo = makeRepo();
    const bare = join(tempDir('remote'), 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    git(repo, 'remote', 'add', 'origin', bare);
    git(repo, 'push', '-q', '-u', 'origin', 'main');
    const project = await runtime.registerProject(repo, 'app');
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Fix it', ...start });
    await runtime.idle(session.id);
    const row = async () => {
      const s = await workspace.state();
      return s.sessions.find((x) => x.id === session.id) ?? s.archived.sessions.find((x) => x.id === session.id)!;
    };
    const { worktreePath, branch } = await row();
    const commit = (push: boolean) => {
      writeFileSync(join(worktreePath!, 'fix.txt'), 'fixed\n');
      git(worktreePath!, 'add', '.');
      git(worktreePath!, 'commit', '-q', '-m', 'fix');
      if (push) git(worktreePath!, 'push', '-q', '-u', 'origin', branch!);
    };
    const clean = () => runtime.autoCleanup.now({ ignoreIdle: false, force: true, untilFree: false });
    const archive = () => workspace.setArchived('session', session.id, true, { only: [session.id] });
    const notices = () => runtime.overlay(session.id)?.messages.filter((m) => m.notice).map((m) => m.text) ?? [];
    return { runtime, workspace, repo, bare, session, worktree: worktreePath!, branch: branch!, commit, clean, archive, row, notices };
  }

  it('removes the worktree of a session marked complete whose work is pushed, keeping its branch, and a reply checks it out again at the same path', async () => {
    const { runtime, workspace, repo, session, worktree, branch, commit, clean, row, notices } = await world();
    commit(true);
    await workspace.setSessionComplete(session.id, true);
    expect((await clean()).removed).toEqual([session.id]);
    expect(existsSync(worktree)).toBe(false);
    expect(await row()).toMatchObject({ worktreeDiscarded: true, worktreeRemoved: worktree, worktreePath: null });
    expect(git(repo, 'branch', '--list', branch)).toContain(branch);
    expect(notices()).toContain(AUTO_REMOVED_NOTICE);
    expect(await runtime.reply(session.id, 'One more thing')).toBe('sent');
    await runtime.idle(session.id);
    expect(existsSync(join(worktree, 'fix.txt'))).toBe(true);
    const back = await row();
    expect(back.worktreePath).toBe(worktree);
    expect(back.worktreeDiscarded).toBe(false);
    expect(back.worktreeRemoved).toBeUndefined();
    expect(notices().at(-1) ?? '').toMatch(/checked this session's worktree out again from its branch on this computer/);
  });

  it('on a desktop with its switch off, Complete and Archive still remove the worktree; a session only left alone does not', async () => {
    const { runtime, workspace, session, worktree, commit, archive } = await world();
    commit(true);
    const pass = () => runtime.autoCleanup.now({ ignoreIdle: false, force: false, untilFree: false });
    expect((await runtime.cleanupPrefs.auto()).desktop).toBe(false);
    expect((await pass()).removed).toEqual([]);
    await workspace.setSessionComplete(session.id, true);
    expect((await pass()).removed).toEqual([session.id]);
    expect(existsSync(worktree)).toBe(false);
    // Archived after a reply brought it back: the archive takes it again.
    await runtime.restoreWorktree(session.id);
    await workspace.setSessionComplete(session.id, false);
    expect((await pass()).removed).toEqual([]);
    await archive();
    expect((await pass()).removed).toEqual([session.id]);
  });

  it('never takes a factory’s foreman’s worktree: it waits there between requests, idle and pushed, even on a low disk', async () => {
    const { runtime, session, worktree, commit, row } = await world({ foremanOf: 'factory-1' });
    expect((await row()).purpose).toBe('foreman');
    commit(true);
    const outcome = await runtime.autoCleanup.now({ ignoreIdle: true, force: true, untilFree: false });
    expect(outcome.removed).toEqual([]);
    expect(outcome.kept.map((k) => [k.sessionId, k.why])).toEqual([[session.id, 'Kept: it is a factory’s foreman, which waits in it for requests.']]);
    expect(existsSync(worktree)).toBe(true);
    // The last look before a removal says the same, so a removal asked for another way keeps it too.
    const inside = runtime as unknown as { stillSafeToRemove: (id: string) => Promise<string | null> };
    expect(await inside.stillSafeToRemove(session.id)).toBe('it is a factory’s foreman, which waits in it for requests.');
  });

  for (const [who, opts] of [['a factory request given to its foreman (from an agent)', { fromAgent: true }], ['a report from another session (a notice)', { notice: true }]] as const) {
    it(`${who} checks a removed worktree out again by itself, without waiting on the user`, async () => {
      const { runtime, workspace, session, worktree, commit, clean, row } = await world();
      commit(true);
      await workspace.setSessionComplete(session.id, true);
      expect((await clean()).removed).toEqual([session.id]);
      expect(existsSync(worktree)).toBe(false);
      expect(await runtime.reply(session.id, 'A request arrived: route it.', {}, opts)).toBe('sent');
      await runtime.idle(session.id);
      expect(existsSync(join(worktree, 'fix.txt'))).toBe(true);
      const back = await row();
      expect(back).toMatchObject({ worktreePath: worktree, worktreeDiscarded: false });
      expect(back.worktreeRemoved).toBeUndefined();
      expect(back.state).not.toBe('attention');
    });
  }

  it('ask_session to a session whose worktree was removed checks it out again and gives it the work, instead of refusing', async () => {
    const { runtime, workspace, session, worktree, commit, clean, row } = await world();
    commit(true);
    await workspace.setSessionComplete(session.id, true);
    expect((await clean()).removed).toEqual([session.id]);
    const caller = await runtime.start({ agent: 'claude', projectId: (await row()).startedIn!, prompt: 'Coordinate', permission: 'auto' });
    await runtime.idle(caller.id);
    const asked = await runtime.delegation.hostFor(caller.id).askSession({ session: session.id, message: 'One more fix, please.' });
    expect(asked.isError).toBeFalsy();
    await runtime.idle(session.id);
    expect(existsSync(join(worktree, 'fix.txt'))).toBe(true);
    expect((await row()).worktreeRemoved).toBeUndefined();
  });

  it('a review asked for a session whose worktree was removed checks it out again and starts in it', async () => {
    const { runtime, workspace, session, worktree, commit, clean, row } = await world();
    commit(true);
    await workspace.setSessionComplete(session.id, true);
    expect((await clean()).removed).toEqual([session.id]);
    const reviewer = { id: 'Reviewer', name: 'Reviewer', agent: 'claude' as const, model: 'x', effort: '', fast: false };
    await runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets: [reviewer], reviewers: [reviewer.id], instruction: '' }, () => 'x'));
    const review = await runtime.delegation.startReview(session.id);
    expect(review.status).toBe('reviewing');
    expect(existsSync(join(worktree, 'fix.txt'))).toBe(true);
    expect((await row()).worktreePath).toBe(worktree);
  });

  it('two turns asking for a removed worktree at once share one restore', async () => {
    const { runtime, workspace, session, worktree, commit, clean } = await world();
    commit(true);
    await workspace.setSessionComplete(session.id, true);
    await clean();
    const [a, b] = await Promise.all([runtime.restoreWorktree(session.id), runtime.restoreWorktree(session.id)]);
    expect([a, b]).toEqual(['branch', 'branch']);
    expect(existsSync(join(worktree, 'fix.txt'))).toBe(true);
    expect(await runtime.restoreWorktree(session.id)).toBeNull();
  });

  it('keeps the worktree of a session leading a workflow run that is under way, and lets it go once the run ends', async () => {
    const { workspace, session, worktree, commit, clean } = await world();
    commit(true);
    await workspace.setSessionComplete(session.id, true);
    const run = otherComputersRun(session.id);
    await workspace.runs.put(run);
    const outcome = await clean();
    expect(outcome.removed).toEqual([]);
    expect(outcome.kept.map((k) => k.why)).toEqual(['Kept: a workflow run is using it.']);
    expect(existsSync(worktree)).toBe(true);
    await workspace.runs.put({ ...run, state: 'ended' });
    expect((await clean()).removed).toEqual([session.id]);
  });

  it('keeps a host\'s worktree while a workflow led by its guest is under way', async () => {
    const { workspace, session, worktree, commit, clean, row } = await world();
    commit(true);
    await workspace.setSessionComplete(session.id, true);
    const guest = await workspace.addSession({ title: 'Build part', agent: 'claude', startedIn: (await row()).startedIn, state: 'done', hostId: session.id });
    await workspace.runs.put(otherComputersRun(guest.id));
    expect((await clean()).kept.map((k) => k.why)).toEqual(['Kept: a workflow run is using it.']);
    expect(existsSync(worktree)).toBe(true);
  });

  it('keeps the worktree while a workflow step holds it (a start before its run is stored, a result being delivered), and lets it go after', async () => {
    const { runtime, workspace, session, worktree, commit, clean } = await world();
    commit(true);
    await workspace.setSessionComplete(session.id, true);
    const release = await runtime.holdForWorkflow(session.id);
    expect((await clean()).kept.map((k) => k.why)).toEqual(['Kept: a workflow run is using it.']);
    expect(existsSync(worktree)).toBe(true);
    release();
    release();
    expect((await clean()).removed).toEqual([session.id]);
  });

  it('a workflow step that arrives during a removal waits for it, and is not let in halfway', async () => {
    const { runtime, workspace, session, worktree, commit, clean } = await world();
    commit(true);
    await workspace.setSessionComplete(session.id, true);
    const inside = runtime as unknown as { stillSafeToRemove: (id: string) => Promise<string | null> };
    const look = inside.stillSafeToRemove.bind(runtime);
    let held: Promise<() => void> | null = null;
    let settledDuringRemoval = false;
    inside.stillSafeToRemove = async (id) => {
      held = runtime.holdForWorkflow(session.id);
      void held.then(() => { settledDuringRemoval = existsSync(worktree); });
      return look(id);
    };
    expect((await clean()).removed).toEqual([session.id]);
    (await held!)();
    expect(settledDuringRemoval).toBe(false);
  });

  it('never removes work that lives nowhere else', async () => {
    const { session, worktree, commit, clean, archive } = await world();
    commit(false);
    await archive();
    const outcome = await clean();
    expect(outcome.removed).toEqual([]);
    expect(outcome.kept).toEqual([{ sessionId: session.id, reason: 'archived', why: 'Kept: 1 commit on its branch was never pushed.' }]);
    writeFileSync(join(worktree, 'loose.txt'), 'not committed\n');
    expect((await clean()).kept[0]!.why).toBe('Kept: 1 file in it is not committed.');
    expect(existsSync(worktree)).toBe(true);
  });

  it('does not count a file saved as an artifact against the worktree: the copy goes with it, the artifact stays (kestrel-artifacts.md, section 9)', async () => {
    const { runtime, session, worktree, commit, clean, archive } = await world();
    commit(true);
    await archive();
    writeFileSync(join(worktree, 'report.md'), '# Report\n');
    // Not saved yet: it is work that lives nowhere else.
    expect((await clean()).kept[0]!.why).toBe('Kept: 1 file in it is not committed.');
    const saved = await runtime.artifacts.save({ scope: { kind: 'account' }, name: 'report.md', bytes: Buffer.from('# Report\n'), by: { kind: 'session', session: session.id, agent: 'Claude', title: 'Fix it' } });
    expect((await runtime.worktrees(true)).rows.find((r) => r.sessionId === session.id)).toMatchObject({ uncommitted: 0, safe: true });
    expect((await clean()).removed).toEqual([session.id]);
    expect(existsSync(worktree)).toBe(false);
    expect((await runtime.artifacts.read(saved.record, saved.version)).toString('utf8')).toBe('# Report\n');
  });

  it('keeps a worktree written into after the clean-up looked: it asks again just before removing', async () => {
    const { runtime, worktree, commit, clean, archive } = await world();
    commit(true);
    await archive();
    // The pass looks while the worktree is clean; something writes into it before the removal.
    const host = runtime as unknown as { autoFacts: (opts: unknown) => Promise<unknown[]> };
    const look = host.autoFacts.bind(runtime);
    host.autoFacts = async (opts) => {
      const facts = await look(opts);
      writeFileSync(join(worktree, 'late.txt'), 'written after the look\n');
      return facts;
    };
    const outcome = await clean();
    expect(outcome.removed).toEqual([]);
    expect(existsSync(join(worktree, 'late.txt'))).toBe(true);
  });

  it('holds the worktree through the removal: a turn into it then is refused, and one being admitted keeps it', async () => {
    const { runtime, session, worktree, commit, clean, archive } = await world();
    commit(true);
    await archive();
    const inside = runtime as unknown as { stillSafeToRemove: (id: string) => Promise<string | null>; host: { admitTurn(id?: string): () => void } };
    // A turn admitted into the worktree and not yet working: the removal keeps it.
    const admitted = inside.host.admitTurn(session.id);
    expect((await clean()).removed).toEqual([]);
    expect(existsSync(worktree)).toBe(true);
    admitted();
    // During the removal's last look, a turn for it is refused until the removal is stored.
    const look = inside.stillSafeToRemove.bind(runtime);
    let refusal = '';
    inside.stillSafeToRemove = async (id) => {
      try {
        inside.host.admitTurn(session.id)();
      } catch (error) {
        refusal = (error as Error).message;
      }
      return look(id);
    };
    expect((await clean()).removed).toEqual([session.id]);
    expect(refusal).toMatch(/removing this worktree to free disk/);
    expect(() => inside.host.admitTurn(session.id)()).not.toThrow();
  });

  it('a guest asked for before a removal finished does not start in the removed worktree', async () => {
    const { runtime, workspace, session, worktree, branch, commit, clean, archive, row } = await world();
    commit(true);
    await archive();
    // The delegating side reads its host's checkout first; the removal then finishes before the guest is admitted.
    const read = await row();
    expect((await clean()).removed).toEqual([session.id]);
    const guest = await workspace.addSession({ title: 'Build part', agent: 'claude', startedIn: read.startedIn, state: 'running' });
    const project = (await workspace.state()).projects.find((p) => p.id === read.startedIn)!;
    const launched = await runtime.launchChild(guest, project, project.folders[0]!, 'Build it', 'delegate', '', 'auto', {}, { guest: { hostId: session.id, role: 'build', writes: true }, host: { worktreePath: read.worktreePath, branch } });
    expect(launched).toMatchObject({ ok: false, reason: expect.stringContaining('has no worktree now') });
    expect(existsSync(worktree)).toBe(false);
  });

  it('"Remove suggested" through the route still removes a suggested worktree with loose files; the safe removal does not', async () => {
    const { runtime, session, worktree, commit, archive } = await world();
    commit(true);
    await archive();
    writeFileSync(join(worktree, 'loose.txt'), 'not committed\n');
    const remove = (body: Record<string, unknown>) => worktreesRoute(['api', 'worktrees', 'remove'], 'POST', false, async () => body, runtime);
    expect(await remove({ which: 'safe' })).toMatchObject({ status: 200, body: { removed: 0 } });
    expect(await remove({ sessionIds: [session.id] })).toMatchObject({ status: 200, body: { removed: 0 } });
    expect(existsSync(worktree)).toBe(true);
    expect(await remove({ which: 'stale' })).toMatchObject({ status: 200, body: { removed: 1, failed: [] } });
    expect(existsSync(worktree)).toBe(false);
  });

  it('checks it out from origin when the local branch is gone, and refuses when it is nowhere', async () => {
    const { runtime, repo, bare, session, worktree, branch, commit, clean, archive } = await world();
    commit(true);
    await archive();
    await clean();
    git(repo, 'branch', '-D', branch);
    expect(await runtime.restoreWorktree(session.id)).toBe('origin');
    expect(existsSync(join(worktree, 'fix.txt'))).toBe(true);
    expect(await baseOf(worktree, branch)).toBe(git(repo, 'rev-parse', 'main').trim());
    await clean();
    git(repo, 'branch', '-D', branch);
    git(repo, 'update-ref', '-d', `refs/remotes/origin/${branch}`);
    execFileSync('git', ['branch', '-D', branch], { cwd: bare });
    await expect(runtime.restoreWorktree(session.id)).rejects.toThrow('is on neither this computer nor origin, so its worktree cannot be made again.');
  });

  it.each([['a worktree of another repository', true], ['a checkout of its own', false]])('leaves %s alone that took the place of the worktree, and writes nothing in it', async (_name, linked) => {
    const { runtime, workspace, repo, session, worktree, branch, commit, clean, archive, row } = await world();
    commit(true);
    git(repo, 'worktree', 'remove', '--force', worktree);
    const other = makeRepo();
    git(other, 'update-ref', 'refs/remotes/origin/main', 'main');
    // Clean, so that git itself would let either removal through.
    if (linked) git(other, 'worktree', 'add', '-q', '-b', 'replacement', worktree);
    else execFileSync('git', ['clone', '-q', other, worktree]);
    const home = linked ? other : worktree;
    const state = () => [readFileSync(join(home, '.git', 'config'), 'utf8'), existsSync(join(home, '.git', 'kestrel')), git(home, 'branch', '--list'), git(worktree, 'rev-parse', 'HEAD')];
    const before = state();
    const notIts = /is not the worktree of .* any more, so Kestrel leaves it alone/;
    await expect(runtime.checkoutOf(session.id)).rejects.toThrow(notIts);
    await expect(runtime.discardWorktree(session.id, true)).rejects.toThrow(notIts);
    await expect(runtime['checkouts'].deleteSession(session.id, true)).rejects.toThrow(notIts);
    await archive();
    expect((await clean()).removed).toEqual([]);
    expect(await row()).toMatchObject({ worktreePath: worktree, branch });
    // Deleting the session goes on without it.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await runtime.deleteSession(session.id);
    expect((await workspace.state()).archived.sessions).toEqual([]);
    vi.restoreAllMocks();
    expect(state()).toEqual(before);
    expect(git(repo, 'branch', '--list', branch)).toContain(branch);
  });

  /** As when the folder the session started in was taken off its project; `left`: what the project still has. */
  const forgetFolder = (workspace: Workspace, left: string[] = []) => vi.spyOn(workspace, 'state').mockImplementation(async () => {
    const state = await Workspace.prototype.state.call(workspace);
    return { ...state, projects: state.projects.map((p) => ({ ...p, folders: left.map((path, i) => ({ id: `left-${i}`, path, isGit: true })) })) };
  });

  it.each([['is not of the project', false], ['is a folder of the project', true]])('when the folder it started in is not known, leaves a worktree on another branch alone, though its repository has the session\'s branch and %s', async (_name, listed) => {
    const { runtime, workspace, repo, session, worktree, branch, commit } = await world();
    commit(true);
    git(repo, 'worktree', 'remove', '--force', worktree);
    const other = makeRepo();
    git(other, 'fetch', '-q', repo, `${branch}:${branch}`);
    git(other, 'worktree', 'add', '-q', '-b', 'replacement', worktree, branch);
    writeFileSync(join(worktree, 'theirs.txt'), 'theirs\n');
    const spy = forgetFolder(workspace, listed ? [other] : []);
    try {
      await expect(runtime.discardWorktree(session.id, false)).rejects.toThrow(/is not the worktree of/);
      // Read by Kestrel meanwhile, which keeps a record of the branch it is on.
      await baseOf(worktree, 'replacement');
      await expect(runtime.discardWorktree(session.id, false)).rejects.toThrow(/is not the worktree of/);
      git(worktree, 'checkout', '-q', '--detach');
      await expect(runtime.discardWorktree(session.id, false)).rejects.toThrow(/is not the worktree of/);
    } finally {
      spy.mockRestore();
    }
    expect(readFileSync(join(worktree, 'theirs.txt'), 'utf8')).toBe('theirs\n');
  });

  it.each([['on its branch', false], ['on its branch under a new name', true]])('when the folder it started in is not known, still discards its own worktree %s', async (_name, renamed) => {
    const { runtime, workspace, session, worktree, commit } = await world();
    commit(true);
    if (renamed) git(worktree, 'branch', '-m', 'theirs');
    const spy = forgetFolder(workspace);
    try {
      await runtime.discardWorktree(session.id, false);
    } finally {
      spy.mockRestore();
    }
    expect(existsSync(worktree)).toBe(false);
  });

  it('refuses, and starts nothing over, when a branch with a commit was deleted while the config was locked, which leaves its settings', async () => {
    const { runtime, repo, bare, session, worktree, branch, commit, clean, archive } = await world();
    commit(true);
    await archive();
    await clean();
    expect(existsSync(worktree)).toBe(false);
    // Nowhere else any more: the commit is on the local branch alone.
    execFileSync('git', ['branch', '-D', branch], { cwd: bare });
    git(repo, 'update-ref', '-d', `refs/remotes/origin/${branch}`);
    const lock = join(repo, '.git', 'config.lock');
    writeFileSync(lock, '', { flag: 'wx', mode: 0o444 });
    git(repo, 'branch', '-D', branch);
    expect(git(repo, 'config', '--get', `branch.${branch}.kestrelbase`).trim()).not.toBe('');
    await expect(runtime.restoreWorktree(session.id)).rejects.toThrow('is on neither this computer nor origin, so its worktree cannot be made again.');
    rmSync(lock, { force: true });
    await expect(runtime.restoreWorktree(session.id)).rejects.toThrow('is on neither this computer nor origin');
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'branch', '--list', branch).trim()).toBe('');
  });

  it('a session whose request was merged and whose branch was deleted everywhere carries on from the default branch', async () => {
    const { runtime, workspace, repo, bare, session, worktree, branch, commit, clean, archive } = await world();
    commit(true);
    // The host merges it into main and deletes the source branch; the merge clean-up removed the worktree and the branch.
    git(worktree, 'push', '-q', 'origin', `${branch}:main`);
    await workspace.recordRequests(session.id, [{ host: 'github', number: 9, url: 'https://example.test/pr/9', state: 'merged' } as never]);
    await archive();
    await clean();
    git(repo, 'branch', '-D', branch);
    git(repo, 'update-ref', '-d', `refs/remotes/origin/${branch}`);
    execFileSync('git', ['branch', '-D', branch], { cwd: bare });
    expect(await runtime.restoreWorktree(session.id)).toBe('merged');
    expect(existsSync(join(worktree, 'fix.txt'))).toBe(true);
    expect(git(worktree, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe(branch);
  });

  it('a merged session whose branch the host deleted carries on from the default branch, not a stale origin/<branch>', async () => {
    const { runtime, workspace, repo, bare, session, worktree, branch, commit, clean, archive } = await world();
    commit(true);
    // The merge lands on main with more after it (a follow-up commit); the host deletes the source branch, but this
    // checkout keeps its old tracking ref until it prunes.
    writeFileSync(join(worktree, 'after.txt'), 'landed after the merge\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-q', '-m', 'after');
    git(worktree, 'push', '-q', 'origin', 'HEAD:main');
    execFileSync('git', ['branch', '-D', branch], { cwd: bare });
    await workspace.recordRequests(session.id, [{ host: 'github', number: 9, url: 'https://example.test/pr/9', state: 'merged' } as never]);
    await archive();
    await clean();
    git(repo, 'branch', '-D', branch);
    expect(git(repo, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`).trim()).not.toBe('');
    expect(await runtime.restoreWorktree(session.id)).toBe('merged');
    expect(existsSync(join(worktree, 'after.txt'))).toBe(true);
  });

  it('a worktree the user discarded is not brought back', async () => {
    const { runtime, session, worktree, commit } = await world();
    commit(true);
    await runtime.discardWorktree(session.id, false);
    expect(await runtime.restoreWorktree(session.id)).toBeNull();
    expect(existsSync(worktree)).toBe(false);
  });
});
