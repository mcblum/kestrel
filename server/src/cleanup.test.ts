// Cleanup after a merged pull request (shared/cleanup-policy.ts, cleanup/*): the rule, and on a
// real repository a session whose request is seen merged.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { cleanupPolicyRoute } from './cleanup/api.ts';
import { worktreesRoute } from './landing-api.ts';
import { unpushedCommits } from './cleanup/on-merge.ts';
import { CleanupPrefs } from './cleanup/prefs.ts';
import { memoryPersistence } from './persistence/memory.ts';
import { runScript } from './project-scripts/run.ts';
import { SessionRuntime } from './runtime.ts';
import { DEFAULT_AUTOPILOT_PREFS, newRecord } from '@kestrel/agent-contract/shared/autopilot';
import { cleanupPlan, GLOBAL_POLICY, mergedNotice, NO_CLEANUP, policyFor, policyProblem, sanitizePolicies, type CleanupPolicy } from './shared/cleanup-policy.ts';
import { FakeAgents } from './test-agent.ts';
import { AUTO_REMOVED_NOTICE } from '@kestrel/agent-contract/shared/stale-worktrees';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow } from '@kestrel/agent-contract/shared/workflow';
import { newRun, type Run } from '@kestrel/agent-contract/shared/workflow-run';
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
    expect(cleanupPlan(ALL, CLEAN)).toEqual({ archive: true, removeWorktree: true, deleteBranch: true, kept: [] });
    expect(cleanupPlan({ ...NO_CLEANUP, archive: true }, CLEAN)).toEqual({ archive: true, removeWorktree: false, deleteBranch: false, kept: [] });
    expect(cleanupPlan(NO_CLEANUP, CLEAN)).toEqual({ archive: false, removeWorktree: false, deleteBranch: false, kept: [] });
  });

  it('keeps a worktree with uncommitted files, and a branch with commits never pushed, and says so', () => {
    expect(cleanupPlan(ALL, { ...CLEAN, uncommitted: 2 })).toEqual({ archive: true, removeWorktree: false, deleteBranch: false, kept: ['Its worktree was kept: 2 files in it are not committed.'] });
    expect(cleanupPlan(ALL, { ...CLEAN, unpushed: 1 })).toEqual({ archive: true, removeWorktree: true, deleteBranch: false, kept: ['Its branch was kept: 1 commit on it was never pushed.'] });
  });

  it('leaves a session that is still working, and one with no worktree only archives', () => {
    expect(cleanupPlan(ALL, { ...CLEAN, working: true })).toEqual({ archive: false, removeWorktree: false, deleteBranch: false, kept: [] });
    expect(cleanupPlan(ALL, { ...CLEAN, hasWorktree: false })).toEqual({ archive: true, removeWorktree: false, deleteBranch: false, kept: [] });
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
    const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, tempDir('data'), { projectScripts: { run: (run) => runScript({ ...run, env: shellEnv }) } });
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
    return { runtime, workspace, repo, project, session, worktree: worktreePath!, branch: branch!, commit, merge, archived, row, notices };
  }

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
    expect(await merge()).toEqual({ archive: true, removeWorktree: true, deleteBranch: true, kept: [] });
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
    expect(await route('GET')).toEqual({ status: 200, body: { policies: {}, auto: { node: true, desktop: false, idleDays: 7 } } });
    expect(await route('PUT', { scope: 'nope', policy: ALL })).toEqual({ status: 400, body: { error: 'No such project.' } });
    expect(await route('PUT', { scope: GLOBAL_POLICY, policy: { archive: true, removeWorktree: false, deleteBranch: true } })).toMatchObject({ status: 400 });
    expect(await route('PUT', { scope: GLOBAL_POLICY, policy: ALL })).toEqual({ status: 200, body: { policies: { '*': ALL } } });
    expect(await route('PUT', { scope: project.id, policy: NO_CLEANUP })).toEqual({ status: 200, body: { policies: { '*': ALL, [project.id]: NO_CLEANUP } } });
    expect(await route('PUT', { scope: project.id, policy: null })).toEqual({ status: 200, body: { policies: { '*': ALL } } });
    expect(await route('PUT', { scope: GLOBAL_POLICY, policy: null })).toMatchObject({ status: 400 });
    // The automatic removal (worker-nodes.md 17.2): a kind's switch and the idle days.
    const auto = (body: Record<string, unknown>) => cleanupPolicyRoute(['api', 'cleanup-policy', 'auto'], 'PUT', async () => body, workspace, prefs);
    expect(await auto({ kind: 'desktop', on: true })).toEqual({ status: 200, body: { auto: { node: true, desktop: true, idleDays: 7 } } });
    expect(await auto({ idleDays: 30 })).toEqual({ status: 200, body: { auto: { node: true, desktop: true, idleDays: 30 } } });
    expect(await auto({ idleDays: 91 })).toMatchObject({ status: 400 });
    expect(await auto({ kind: 'phone', on: true })).toMatchObject({ status: 400 });
    expect(await auto({})).toMatchObject({ status: 400 });
  });
});

describe('worktrees removed by themselves, and brought back by a reply (worker-nodes.md 17.2, 17.3)', () => {
  async function world() {
    const workspace = new Workspace(memoryPersistence());
    const agents = new FakeAgents();
    const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, tempDir('data'));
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
    await clean();
    git(repo, 'branch', '-D', branch);
    git(repo, 'update-ref', '-d', `refs/remotes/origin/${branch}`);
    execFileSync('git', ['branch', '-D', branch], { cwd: bare });
    await expect(runtime.restoreWorktree(session.id)).rejects.toThrow('is on neither this computer nor origin, so its worktree cannot be made again.');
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
