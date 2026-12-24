// Release lines through the real runtime (release-lines-plan.md, B.4 acceptance; decision A-6): a clean backport's
// session is cut from the line on its backport branch and opens its request through the PR workflow against the line
// with the pipeline watch off, and no agent starts; a conflict starts Build's first turn. Offline: a fake `gh` on PATH
// answers `pr view` only, and ssh fails at once, so no network is reached.
import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { memoryPersistence } from '../persistence/memory.ts';
import { PullRequestStore } from '../pull-requests/store.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, until, whenQuiet } from '../test-agent.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
import { releaseOps } from './held-ops.ts';
import { kestrelWorkflowHost } from '../workflows/kestrel-host.ts';
import { execFileSync } from 'node:child_process';
import type { Run } from '@kestrel/agent-contract/workflows';
import { testRepo, versionFile, type TestRepo } from './test-repo.ts';
import { sessionRoutes } from '../session-routes.ts';
import { releaseLinesRoute } from './api.ts';
import { detailsSources } from '../details-api.ts';
import { ready } from '@kestrel/agent-contract/core';
import type { Agent, PullRequest } from '@kestrel/agent-contract/core';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const bin = realpathSync(mkdtempSync(join(tmpdir(), 'release-lines-bin-')));
const saved = { PATH: process.env.PATH, GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND, FAKE_GH_VIEW: process.env.FAKE_GH_VIEW, FAKE_ORIGIN: process.env.FAKE_ORIGIN };
beforeAll(() => {
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nif [ "$1" = "pr" ] && [ "$2" = "view" ]; then cat "$FAKE_GH_VIEW"; exit 0; fi\nif [ "$1" = "pr" ] && [ "$2" = "list" ]; then echo "[]"; exit 0; fi\necho "error connecting to api.github.com" >&2\nexit 1\n');
  chmodSync(join(bin, 'gh'), 0o755);
  process.env.PATH = `${bin}:${saved.PATH}`;
  // The host's ssh: serves git's fetches and pushes from the world's bare repository (FAKE_ORIGIN), so the remote keeps
  // its GitHub address while every fetch Kestrel makes before acting really happens (review round 2, finding 3).
  writeFileSync(join(bin, 'ssh'), '#!/bin/sh\nfor last; do :; done\ncase "$last" in git-upload-pack\\ *|git-receive-pack\\ *) exec "${last%% *}" "$FAKE_ORIGIN" ;; esac\necho "no such host" >&2\nexit 1\n');
  chmodSync(join(bin, 'ssh'), 0o755);
  process.env.GIT_SSH_COMMAND = join(bin, 'ssh');
});
afterAll(() => Object.assign(process.env, saved));

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));

const config: ReleaseLineConfig = { enabled: true, branchPattern: 'release/{major}.{minor}', developBranch: '', version: { from: 'file', path: 'app/package.json', field: 'version' }, prerelease: '', notes: null };

async function world(conflict: boolean, agent: Agent = 'claude') {
  const r = testRepo();
  repos.push(r);
  r.commit('1.0.0', { 'app/package.json': versionFile('1.0.0'), 'app.txt': 'one\ntwo\n' });
  r.git('branch', 'release/1.0');
  if (conflict) {
    r.git('checkout', '--quiet', 'release/1.0');
    r.commit('line change', { 'app.txt': 'one\nline\n' });
    r.git('checkout', '--quiet', 'main');
  }
  const fix = r.commit('Fix the crash (#7)', { 'app.txt': 'one\nmain\n' });
  r.push('main', 'release/1.0');
  // The host as GitHub names it, reached through the fake ssh above.
  r.git('remote', 'set-url', 'origin', 'git@github.com:example/shop.git');
  process.env.FAKE_ORIGIN = r.origin;
  const view = join(bin, `view-${repos.length}.json`);
  writeFileSync(view, JSON.stringify({ number: 7, title: 'Fix the crash', state: 'MERGED', isDraft: false, url: 'https://github.com/example/shop/pull/7', baseRefName: 'main', headRefName: 'fix', mergeCommit: { oid: fix }, commits: [{ oid: fix, messageHeadline: 'Fix the crash (#7)' }] }));
  process.env.FAKE_GH_VIEW = view;

  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const runtime = new SessionRuntime(workspace, { [agent]: { ...claude.adapter(), agent } }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-release-'))));
  runtime.watchRequestAttention(new PullRequestStore(() => 0));
  await runtime.completionPrefs.change({ lastPRWorkflow: { order: 'skip', ci: true, merge: false, pipeline: true, complete: false } });
  const project = await runtime.registerProject(r.clone, 'shop');
  await runtime.releaseLines.settings.set(project.id, config);
  return { r, workspace, claude, runtime, project, fix };
}

describe('a backport through the runtime', () => {
  it('clean: a dormant session from the line, its request opening against the line without the pipeline watch, no agent started', async () => {
    const { workspace, claude, runtime, project, fix } = await world(false);
    try {
      const started = await releaseOps(runtime.held).backport({ projectId: project.id, request: { host: 'github', number: 7 }, line: 'release/1.0', bump: 'none' });
      expect(started).toMatchObject({ state: 'opening', branch: 'kestrel/backport/7-to-release-1.0' });
      const session = (await workspace.state()).sessions.find((s) => s.id === started.sessionId)!;
      expect(session.branch).toBe('kestrel/backport/7-to-release-1.0');
      const flow = (await workspace.prWorkflowRecords())[started.sessionId];
      expect(flow).toMatchObject({ base: 'release/1.0', branch: 'kestrel/backport/7-to-release-1.0', form: { base: 'release/1.0', title: 'Backport #7 to release/1.0: Fix the crash' } });
      expect(flow!.choices.pipeline).toBe(false);
      expect(flow!.form!.body).toContain(fix);
      await whenQuiet(() => true, 'the backport settles', workspace, claude);
      expect(claude.starts).toHaveLength(0);
    } finally {
      await runtime.shutdown();
    }
  });

  it('conflict: Build\'s first turn starts with the brief naming the commits and the line', async () => {
    const { workspace, claude, runtime, project, fix } = await world(true);
    try {
      const started = await releaseOps(runtime.held).backport({ projectId: project.id, request: { host: 'github', number: 7 }, line: 'release/1.0', bump: 'none' });
      expect(started.state).toBe('resolving');
      await whenQuiet(() => claude.starts.length === 1, 'Build\'s first turn', workspace, claude);
      expect(claude.starts[0]!.prompt).toContain(fix);
      expect(claude.starts[0]!.prompt).toContain('release/1.0');
      // The fake turn ends at once: the same workflow then opens the request against the line.
      await whenQuiet(async () => (await workspace.prWorkflowRecords())[started.sessionId] !== undefined, 'the workflow after Build\'s turn', workspace, claude);
      expect((await workspace.prWorkflowRecords())[started.sessionId]).toMatchObject({ base: 'release/1.0', form: { base: 'release/1.0' } });
    } finally {
      await runtime.shutdown();
    }
  });
});

describe('offer_pr_workflow (decision A-6)', () => {
  it('starts a request against a release line without the pipeline watch, and one against main as the user left it', async () => {
    const { workspace, claude, runtime, project } = await world(false);
    const offered: string[] = [];
    claude.script = async (turn) => {
      const result = await Promise.resolve(turn.options.tools.offerPRWorkflow({ title: 'Fix', body: 'Body', base: offered.length === 0 ? 'release/1.0' : 'main' }));
      offered.push(result.text);
    };
    try {
      const line = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Open a request against the line' });
      await whenQuiet(() => offered.length === 1, 'the first offer', workspace, claude);
      expect((await workspace.prWorkflowRecords())[line.id]).toMatchObject({ base: 'release/1.0', choices: { pipeline: false } });
      const main = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Open a request against main' });
      await whenQuiet(() => offered.length === 2, 'the second offer', workspace, claude);
      expect((await workspace.prWorkflowRecords())[main.id]).toMatchObject({ base: 'main', choices: { pipeline: true } });
    } finally {
      await runtime.shutdown();
    }
  });
});

describe('a workflow run whose open stage names a base (B.5)', () => {
  const runOf = (project: string, open: Record<string, unknown>) => ({
    id: 'run-1', project, lead: null, options: {}, input: { kind: 'you', text: 'Ship it' },
    def: { name: 'Ship', start: 'build', stages: { build: { name: 'Build', does: { role: 'build' }, to: [{ stage: 'open' }] }, open: { name: 'Open', does: open, to: [{ stage: 'end' }] } } },
  }) as unknown as Run;

  it('starts a new lead from that base, so its branch holds none of the develop branch\'s later commits', async () => {
    const { r, workspace, runtime, project } = await world(false);
    try {
      // The lead is pinned only after a fetch that works: origin is the local bare repository again here.
      r.git('remote', 'set-url', 'origin', r.origin);
      const host = kestrelWorkflowHost(runtime, workspace, () => 'here', realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-lead-'))));
      const made = await host.prepareLead!(runOf(project.id, { action: 'open-request', base: 'line:newest' }));
      made.release?.();
      const lead = (await workspace.state()).sessions.find((s) => s.id === made.lead)!;
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: lead.worktreePath!, encoding: 'utf8' }).trim();
      expect(head).toBe(r.git('rev-parse', 'origin/release/1.0'));
      // The concrete branch is kept with the lead, so its request opens against it even if a newer line appears (finding 6).
      expect((await workspace.storedDetail(made.lead))?.requestBase).toEqual({ run: 'run-1', branch: 'release/1.0' });
      // A stage with no base starts the lead as before, from the develop branch.
      const plain = await host.prepareLead!(runOf(project.id, { action: 'open-request' }));
      plain.release?.();
      const plainLead = (await workspace.state()).sessions.find((s) => s.id === plain.lead)!;
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: plainLead.worktreePath!, encoding: 'utf8' }).trim()).toBe(r.git('rev-parse', 'main'));
    } finally {
      await runtime.shutdown();
    }
  });

  it('cuts the lead from the host\'s commit of that line, not a divergent local branch (round 3, finding 16)', async () => {
    const { r, workspace, runtime, project } = await world(false);
    try {
      await runtime.gitPrefs.setStartFromLatest(false);
      r.git('checkout', '--quiet', 'release/1.0');
      r.commit('local only', { 'local.txt': 'x\n' });
      r.git('checkout', '--quiet', 'main');
      // The lead is pinned only after a fetch that works: origin is the local bare repository again here.
      r.git('remote', 'set-url', 'origin', r.origin);
      const host = kestrelWorkflowHost(runtime, workspace, () => 'here', realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-lead-'))));
      const made = await host.prepareLead!(runOf(project.id, { action: 'open-request', base: 'line:newest' }));
      made.release?.();
      const lead = (await workspace.state()).sessions.find((s) => s.id === made.lead)!;
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: lead.worktreePath!, encoding: 'utf8' }).trim()).toBe(r.git('rev-parse', 'origin/release/1.0'));
    } finally {
      await runtime.shutdown();
    }
  });

  it('refuses a base that is not a line of the project, before any lead is made', async () => {
    const { r, workspace, runtime, project } = await world(false);
    try {
      // The lead is pinned only after a fetch that works: origin is the local bare repository again here.
      r.git('remote', 'set-url', 'origin', r.origin);
      const host = kestrelWorkflowHost(runtime, workspace, () => 'here', realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-lead-'))));
      const before = (await workspace.state()).sessions.length;
      await expect(host.prepareLead!(runOf(project.id, { action: 'open-request', base: 'feature/x' }))).rejects.toThrow(/not a release line/);
      expect((await workspace.state()).sessions.length).toBe(before);
    } finally {
      await runtime.shutdown();
    }
  });
});

describe('review round 1, through the runtime', () => {
  it('a cut never lets Autopilot merge, even with Merge when green saved (finding 2)', async () => {
    const { workspace, runtime, project } = await world(false);
    try {
      await runtime.completionPrefs.change({ lastPRWorkflow: { order: 'skip', ci: true, merge: true, pipeline: false, complete: false } });
      const cut = await releaseOps(runtime.held).cut({ projectId: project.id, line: 'release/1.0', version: '1.0.1' });
      expect((await workspace.prWorkflowRecords())[cut.sessionId]).toMatchObject({ base: 'release/1.0', choices: { merge: false } });
    } finally {
      await runtime.shutdown();
    }
  });

  it('cuts a backport\'s worktree from the host\'s commit, not a divergent local line (finding 4)', async () => {
    const { r, workspace, runtime, project } = await world(false);
    try {
      r.git('checkout', '--quiet', 'release/1.0');
      r.commit('local only', { 'local.txt': 'x\n' });
      r.git('checkout', '--quiet', 'main');
      const started = await releaseOps(runtime.held).backport({ projectId: project.id, request: { host: 'github', number: 7 }, line: 'release/1.0', bump: 'none' });
      const lead = (await workspace.state()).sessions.find((s) => s.id === started.sessionId)!;
      expect(execFileSync('git', ['rev-parse', 'HEAD~1'], { cwd: lead.worktreePath!, encoding: 'utf8' }).trim()).toBe(r.git('rev-parse', 'origin/release/1.0'));
    } finally {
      await runtime.shutdown();
    }
  });

  it('refuses a project whose Git remote is not origin, saying why (finding 4)', async () => {
    const { runtime, project } = await world(false);
    try {
      await runtime.gitDefaults.set(project.id, { baseBranch: '', remote: 'upstream' });
      await expect(releaseOps(runtime.held).views(project.id)).rejects.toThrow(/remote upstream; release lines read the origin remote/);
    } finally {
      await runtime.shutdown();
    }
  });
});

describe('backport targets ticked on the pull request workflow card', () => {
  async function waitingWorkflow() {
    const w = await world(false);
    // A second line on the host, so two can be ticked.
    w.r.git('push', '--quiet', w.r.origin, 'refs/remotes/origin/release/1.0:refs/heads/release/1.1');
    w.r.git('fetch', '--quiet', w.r.origin, '+refs/heads/*:refs/remotes/origin/*');
    const session = await w.workspace.addSession({ agent: 'claude', title: 'Fix', state: 'done', note: '', worktreePath: null, branch: 'fix', startedIn: w.project.id, landedIn: null, groupId: null });
    await w.workspace.setPRWorkflow(session.id, { choices: { order: 'skip', ci: false, merge: false, pipeline: false, complete: false }, awaitingStart: true, existing: 'open', number: 7, host: 'github', canReview: false, index: 1, status: 'working', line: 'Choose how to go on.' }, null);
    const workflowId = (await w.workspace.prWorkflowLists())[session.id]![0]!.id!;
    // The card's two calls, through the real routes: the ticks, then Start.
    const tick = (lines: unknown) => releaseLinesRoute(['api', 'release-lines', 'targets'], 'POST', new URLSearchParams(), async () => ({ sessionId: session.id, workflowId, lines }), { settings: w.runtime.releaseLines.settings, ops: releaseOps(w.runtime.held) });
    const { route } = sessionRoutes({ workspace: w.workspace, runtime: w.runtime, details: { sources: detailsSources(false), sample: false } });
    const start = () => route(['api', 'sessions', session.id, 'pr-workflow'], 'POST', new URL('http://localhost/'), async () => ({ number: 7, workflowId, workflow: { order: 'skip', ci: false, merge: false, pipeline: false, complete: false }, remember: {} }));
    // The host's answer about request #7, as the PR store holds it.
    let pr: Partial<PullRequest> = { state: 'open' };
    (w.runtime as unknown as { requestStore: unknown }).requestStore = {
      current: async () => ready({ host: 'github', pullRequests: [{ number: 7, title: 'Fix', url: 'https://github.com/example/shop/pull/7', checks: 'none', review: 'none', baseBranch: 'main', headBranch: 'fix', ...pr } as PullRequest] }),
      peek: () => undefined, due: () => undefined,
    };
    const shipped = vi.spyOn(w.runtime.releaseLines, 'backport').mockImplementation(async (req) => ({ key: `k-${req.line}`, sessionId: `b-${req.line.replace('/', '-')}`, branch: `backport/7-to-${req.line}`, state: 'opening', request: null, existing: false }));
    // What the window is told of the workflow (`PRWorkflowProgress`), as the UI reads it.
    const shown = async () => (await w.workspace.state()).sessions.find((x) => x.id === session.id)!.prWorkflow!;
    return { ...w, tick, start, shipped, shown, merge: () => { pr = { state: 'merged', mergeSha: w.fix }; }, close: () => { pr = { state: 'closed' }; } };
  }

  it('shows the two ticked lines on the workflow, then starts one backport each, once, when the host says it merged', async () => {
    const w = await waitingWorkflow();
    try {
      expect(await w.tick(['release/1.0', 'release/1.1'])).toEqual({ status: 200, body: { targets: { lines: ['release/1.0', 'release/1.1'], state: 'pending' } } });
      expect((await w.shown()).backportTargets).toEqual({ lines: ['release/1.0', 'release/1.1'], state: 'pending' });
      expect(await w.start()).toEqual({ status: 204 });
      await w.runtime.mergeTargets.pass();
      expect(w.shipped).not.toHaveBeenCalled();
      w.merge();
      await w.runtime.mergeTargets.pass();
      await w.runtime.mergeTargets.pass();
      expect(w.shipped.mock.calls.map(([req]) => req.line).sort()).toEqual(['release/1.0', 'release/1.1']);
      expect(w.shipped.mock.calls.map(([req]) => req.request)).toEqual([{ host: 'github', number: 7 }, { host: 'github', number: 7 }]);
      expect((await w.shown()).backportTargets).toMatchObject({ state: 'done', results: { 'release/1.0': { state: 'started', sessionId: 'b-release-1.0' }, 'release/1.1': { state: 'started' } } });
    } finally {
      await w.runtime.shutdown();
    }
  });

  it('starts none when the request closes unmerged, and shows why', async () => {
    const w = await waitingWorkflow();
    try {
      await w.tick(['release/1.0', 'release/1.1']);
      await w.start();
      w.close();
      await w.runtime.mergeTargets.pass();
      await w.runtime.mergeTargets.pass();
      expect(w.shipped).not.toHaveBeenCalled();
      expect((await w.shown()).backportTargets).toMatchObject({ state: 'cancelled', reason: expect.stringMatching(/closed without merging/) });
    } finally {
      await w.runtime.shutdown();
    }
  });

  it('refuses a line that is not one of the project\'s, with the reason, keeping none', async () => {
    const w = await waitingWorkflow();
    try {
      expect(await w.tick(['release/1.0', 'feature/x'])).toEqual({ status: 400, body: { error: expect.stringMatching(/feature\/x is not a release line of this project/) } });
      expect(await w.tick('release/1.0')).toMatchObject({ status: 400 });
      expect((await w.shown()).backportTargets).toBeUndefined();
    } finally {
      await w.runtime.shutdown();
    }
  });
});

describe('Ask agent to set up, through the runtime (B.13)', () => {
  it.each(['claude', 'codex', 'opencode'] as const)('%s: a read-only session proposes, Kestrel tests, nothing is saved, and the session is archived', async (agent) => {
    const { r, workspace, claude, runtime, project } = await world(false, agent);
    try {
      claude.script = (turn) => {
        turn.emit({ type: 'message', id: 'm1', text: 'It is in the app.\n\n```json\n{"version": {"from": "file", "path": "app/package.json", "field": "version"}}\n```', delta: '', done: true });
        turn.done();
      };
      const ops = releaseOps(runtime.held);
      const draft: ReleaseLineConfig = { ...config, version: { from: 'tag', pattern: 'v{version}' } };
      const { id } = await ops.setupStart({ projectId: project.id, config: draft });
      await until(async () => !['inspecting', 'testing'].includes((await ops.setupRead({ projectId: project.id, id })).state));
      const done = await ops.setupRead({ projectId: project.id, id });
      expect(done).toMatchObject({ state: 'proposed', config: { ...draft, version: config.version }, check: { state: 'passed', current: '1.0.0', test: '1.0.1' } });
      expect(claude.starts).toHaveLength(1);
      expect(claude.starts[0]!.options.permission).toBe('readonly');
      await until(async () => !(await workspace.state()).sessions.some((s) => s.id === done.sessionId));
      expect(await runtime.releaseLines.configOf(project.id)).toEqual(config);
      expect(r.git('status', '--porcelain')).toBe('');
    } finally {
      await runtime.shutdown();
    }
  });

  it('cancelled mid-turn: the agent is stopped, its session archived, and nothing proposed', async () => {
    const { workspace, claude, runtime, project } = await world(false);
    try {
      claude.hold = true;
      const ops = releaseOps(runtime.held);
      const { id } = await ops.setupStart({ projectId: project.id, config });
      await until(() => claude.starts.length === 1);
      const cancelled = await ops.setupCancel({ projectId: project.id, id });
      expect(cancelled).toMatchObject({ state: 'cancelled' });
      expect(claude.starts[0]!.handle.busy()).toBe(false);
      expect((await workspace.state()).sessions.some((s) => s.id === cancelled.sessionId)).toBe(false);
    } finally {
      await runtime.shutdown();
    }
  });
});
