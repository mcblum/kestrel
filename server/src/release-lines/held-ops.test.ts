// Release lines on a project another computer holds (release-lines-plan.md, B.2 and B.4 acceptance): the same backport
// asked on a computer without the project runs on the one that holds it, through the real funnel and its `receive`, and
// answers there; asked again on the holder by its own id, it is the same backport. A project kept off Kestrel Connect is
// refused to the other computer, and reads come back rebuilt field by field.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Refused } from '@kestrel/agent-contract/core';
import { HeldFailed, HeldFunnel, NotAnswered, refusalOf, type HeldPort } from '@kestrel/held';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { memoryPersistence } from '../persistence/memory.ts';
import { fakeMergedRequests } from '../pull-requests/fake.ts';
import { registerProjectOps } from '../projects/held-ops.ts';
import { ProjectScriptsPrefs } from '../project-scripts/prefs.ts';
import { memorySettings } from '../suggestions/prefs.ts';
import { Workspace } from '../workspace.ts';
import type { BackportSessions } from './backport.ts';
import type { SetupSessions } from './setup.ts';
import { releaseLinesRoute } from './api.ts';
import { registerReleaseOps, releaseOps } from './held-ops.ts';
import { RELEASE_SOURCES_KEY, setUpByNewer } from './config-store.ts';
import { cutSessionGone, ReleaseLines } from './service.ts';
import { until } from '../test-agent.ts';
import { CUT_LEDGER_KEY } from './cut.ts';
import { LINES_MAX } from '@kestrel/agent-contract/projects';
import { scratchOf, testRepo, versionFile, type TestRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));

const SCOPE = 'account|example.com/acme/shop';
const config: ReleaseLineConfig = { enabled: true, branchPattern: 'release/{major}.{minor}', developBranch: '', version: { from: 'file', path: 'app/package.json', field: 'version' }, prerelease: '', notes: null };

async function holder(keptOff: string[] = []) {
  const r = testRepo();
  repos.push(r);
  r.commit('1.0.0', { 'app/package.json': versionFile('1.0.0') });
  r.git('branch', 'release/1.0');
  const fix = r.commit('Fix the crash (#7)', { 'b.txt': 'b\n' });
  r.push('main', 'release/1.0');

  const workspace = new Workspace(memoryPersistence());
  await workspace.addProject({ id: 'p1', name: 'Shop', path: r.clone, isGit: true });
  const made: string[] = [];
  /** The host's answer per session, as the PR store holds it. */
  const requests = new Map<string, { url: string; number: number; open: boolean; state: 'draft' | 'open' | 'merged' | 'closed' }>();
  const ended = new Map<string, string>();
  /** Holds a workflow's start, so a read can come while a cut is still being made. */
  const gate: { at: Promise<void> } = { at: Promise.resolve() };
  const sessions: BackportSessions = {
    async start(args) {
      const sessionId = `s-${made.length + 1}`;
      const worktree = join(r.clone, '..', sessionId);
      execFileSync('git', ['worktree', 'add', '--quiet', '-b', args.branch, worktree, args.at], { cwd: r.clone });
      made.push(sessionId);
      return { sessionId, worktree, branch: args.branch };
    },
    exists: async (id) => made.includes(id),
    worktreeOf: async (id) => join(r.clone, '..', id),
    wake: async () => { throw new Error('a clean backport wakes no agent'); },
    working: () => false,
    openRequest: async () => { await gate.at; },
    requestOf: async (id: string) => requests.get(id) ?? null,
    workflowEnded: async (id: string) => ended.get(id) ?? null,
  };
  /** The agent's session, answering at once with `agent.said`. */
  const agent = { said: '{"version": {"from": "file", "path": "app/package.json", "field": "version"}}', ended: 0 };
  const setupSessions: SetupSessions = {
    start: async () => 'agent-1',
    reply: async () => undefined,
    look: async () => ({ state: 'done', said: agent.said }),
    end: async () => { agent.ended += 1; },
    onChange: () => () => undefined,
  };
  const settings = memorySettings();
  /** A new server run over the same stored records (a restart). */
  const launch = () => new ReleaseLines({
    accountSettings: settings,
    localSettings: settings,
    names: async () => ({ scopeOf: (id) => (id === 'p1' ? SCOPE : null), idsOf: (s) => (s === SCOPE ? ['p1'] : []) }),
    checkout: async (projectId) => ({ projectId, path: r.clone }),
    baseBranch: async () => '',
    host: async () => 'github',
    merged: (cwd, _host, number) => fakeMergedRequests([{ host: 'github', number: 7, title: 'Fix the crash', url: 'https://github.com/acme/shop/pull/7', state: 'merged', baseBranch: 'main', mergeSha: fix, method: null, commits: [] }]).mergedRequest(cwd, number),
    openCut: async () => null,
    prefix: async () => '',
    sessions,
    scratchDir: scratchOf(r),
    setupSessions,
    onChange: () => () => undefined,
    background: null,
  });
  const lines = launch();
  await lines.settings.set('p1', config);

  const funnel = new HeldFunnel({ port: () => null });
  const deps = { workspace, me: () => 'mini', computers: () => [], keptOff: () => keptOff };
  registerProjectOps(funnel, { ...deps, scripts: new ProjectScriptsPrefs(), setupView: async () => ({}), files: {} as never });
  registerReleaseOps(funnel, { ...deps, lines: () => lines });
  return { funnel, made, lines, requests, ended, launch, settings, gate, agent, r };
}

/** The computer without the project: its funnel finds the holder by name and asks it, as Connect would, with its own id as `from`. */
function asker(mini: HeldFunnel): HeldFunnel {
  const port: HeldPort = {
    async ask(machine, op, args) {
      expect(machine).toBe('mini');
      try {
        // Through JSON, as a frame carries it.
        return { ok: true, result: JSON.parse(JSON.stringify(await mini.receive(op, JSON.parse(JSON.stringify(args)), 'laptop'))) };
      } catch (error) {
        // As the dispatcher answers it.
        return { ...JSON.parse(JSON.stringify(refusalOf(error as Refused))), reached: true };
      }
    },
  };
  const laptop = new HeldFunnel({ port: () => port });
  laptop.holdersOf('project', async (id) => (id.startsWith('machine|mini|') ? { here: false, machine: 'mini' } : null));
  registerReleaseOps(laptop, { workspace: new Workspace(memoryPersistence()), me: () => 'laptop', keptOff: () => [], lines: () => null });
  return laptop;
}

describe('release operations through the funnel', () => {
  it('says from any computer what a refusal is about, and that an outcome nobody knows is no refusal', async () => {
    const mini = await holder();
    const laptop = asker(mini.funnel);
    for (const [held, projectId] of [[mini.funnel, 'p1'], [laptop, 'machine|mini|p1']] as const) {
      const cut = { projectId, line: 'release/1.0', version: '1.0.0' };
      await expect(releaseOps(held).cut(cut)).rejects.toMatchObject({ field: 'version', message: expect.stringMatching(/newer than/) });
      const other = await releaseOps(held).cut({ ...cut, line: 'release/9.9', version: '9.9.1' }).catch((e: unknown) => e);
      expect(other).toMatchObject({ field: undefined, message: expect.stringMatching(/no branch release\/9\.9/) });
      expect(other).not.toBeInstanceOf(HeldFailed);
      const lost = vi.spyOn(mini.lines, 'pushTag').mockRejectedValueOnce(new NotAnswered('Kestrel cannot tell whether v1.0.1 was pushed.', true));
      const sha = 'c'.repeat(40);
      await expect(releaseOps(held).tag({ projectId, line: 'release/1.0', version: '1.0.1', tag: 'v1.0.1', sha, confirmed: { tag: 'v1.0.1', sha } })).rejects.toBeInstanceOf(HeldFailed);
      lost.mockRestore();
    }
  });

  it('takes an answer it cannot read, after the work was asked for, as unknown all the way to HTTP: never as a refusal', async () => {
    const laptop = new HeldFunnel({ port: () => ({ ask: async () => ({ ok: true, result: { odd: true } }) }) });
    laptop.holdersOf('project', async () => ({ here: false, machine: 'mini' }));
    registerReleaseOps(laptop, { workspace: new Workspace(memoryPersistence()), me: () => 'laptop', keptOff: () => [], lines: () => null });
    const post = (what: string, body: Record<string, unknown>) => releaseLinesRoute(['api', 'release-lines', what], 'POST', new URLSearchParams(), async () => ({ projectId: 'machine|mini|p1', line: 'release/1.0', ...body }), { settings: {} as never, ops: releaseOps(laptop) });
    const sha = 'c'.repeat(40);
    for (const [what, body] of [
      ['cut', { version: '1.0.1' }], ['tag', { version: '1.0.1', tag: 'v1.0.1', sha, confirmed: { tag: 'v1.0.1', sha } }],
      ['backport', { request: { host: 'github', number: 7 } }], ['start-line', { sha, confirmed: { line: 'release/1.0', sha } }],
    ] as const) expect(await post(what, body), what).toMatchObject({ status: 504, body: { unknown: true } });
    expect(await releaseLinesRoute(['api', 'release-lines', 'views'], 'GET', new URLSearchParams('project=machine|mini|p1'), async () => ({}), { settings: {} as never, ops: releaseOps(laptop) })).toMatchObject({ status: 400 });
  });

  it('a backport asked on another computer runs on the holder, and the holder\'s own ask answers the same one', async () => {
    const mini = await holder();
    const laptop = asker(mini.funnel);
    const ask = { request: { host: 'github' as const, number: 7 }, line: 'release/1.0', bump: 'none' as const };
    const there = await releaseOps(laptop).backport({ projectId: 'machine|mini|p1', ...ask });
    expect(there).toMatchObject({ key: 'backport|p1|github#7|release/1.0', sessionId: 's-1', branch: 'backport/7-to-release-1.0', state: 'opening', existing: false });
    const here = await releaseOps(mini.funnel).backport({ projectId: 'p1', ...ask });
    expect(here).toMatchObject({ sessionId: 's-1', existing: true });
    expect(mini.made).toEqual(['s-1']);
  });

  it('reads the lines on the holder, rebuilt field by field', async () => {
    const mini = await holder();
    const views = await releaseOps(asker(mini.funnel)).views('machine|mini|p1');
    expect(views.map((v) => [v.branch, v.version, v.develop])).toEqual([['main', '1.0.0', true], ['release/1.0', '1.0.0', false]]);
  });

  it('refuses a project kept off Kestrel Connect to the other computer, by any of its names', async () => {
    const mini = await holder(['p1']);
    await expect(releaseOps(asker(mini.funnel)).views('machine|mini|p1')).rejects.toThrow(/kept off Kestrel Connect/);
    // On the holder itself it is read as ever.
    await expect(releaseOps(mini.funnel).views('p1')).resolves.toHaveLength(2);
  });

  it('starts a line and cuts its first release from another computer, by the version rules the holder checks', async () => {
    const mini = await holder();
    const laptop = releaseOps(asker(mini.funnel));
    const projectId = 'machine|mini|p1';
    const sha = repos.at(-1)!.git('rev-parse', 'main');
    const start = (line: string) => laptop.startLine({ projectId, line, sha, confirmed: { line, sha } });
    await expect(start('release/0.9')).rejects.toThrow(/newer than 1\.0\.0, the version on the development branch/);
    expect(await start('release/2.0')).toMatchObject({ line: 'release/2.0', existed: false });
    await expect(laptop.cut({ projectId, line: 'release/2.0', version: '1.0.1' })).rejects.toThrow(/choose a 2\.0\.x version/);
    expect(await laptop.cut({ projectId, line: 'release/2.0', version: '2.0.0' })).toMatchObject({ version: '2.0.0' });
  });

  it('refuses a new line without the confirmation before anything reaches the holder', async () => {
    const mini = await holder();
    const sha = 'a'.repeat(40);
    await expect(releaseOps(asker(mini.funnel)).startLine({ projectId: 'machine|mini|p1', line: 'release/1.1', sha, confirmed: { line: 'release/1.1', sha: 'b'.repeat(40) } })).rejects.toThrow(/Confirm the branch and commit/);
  });
});

describe('a lead pinned to a base when origin cannot be fetched (review round 4, finding 17)', () => {
  it('refuses rather than pinning the cached tip, and pins once the fetch works', async () => {
    const mini = await holder();
    const r = repos.at(-1)!;
    r.git('remote', 'set-url', 'origin', join(r.origin, '..', 'gone.git'));
    await expect(mini.lines.requestBaseAt('p1', 'line:newest', {})).rejects.toThrow(/could not fetch the project's origin/);
    r.git('remote', 'set-url', 'origin', r.origin);
    expect(await mini.lines.requestBaseAt('p1', 'line:newest', {})).toEqual({ branch: 'release/1.0', sha: r.git('rev-parse', 'origin/release/1.0') });
  });
});

describe('a workflow stage\'s base, resolved on the holder', () => {
  it('names the develop branch, the newest line, or a line from the run\'s answers, and refuses any other branch', async () => {
    const mini = await holder();
    expect(await mini.lines.requestBase('p1', 'develop', {})).toBe('main');
    expect(await mini.lines.requestBase('p1', 'line:newest', {})).toBe('release/1.0');
    expect(await mini.lines.requestBase('p1', 'line:{{options.line}}', { line: 'release/1.0' })).toBe('release/1.0');
    await expect(mini.lines.requestBase('p1', 'line:{{options.line}}', { line: 'release/9.9' })).rejects.toThrow(/no line release\/9\.9/);
    await expect(mini.lines.requestBase('p1', 'feature/x', {})).rejects.toThrow(/not a release line/);
  });
});

describe('a project\'s earlier backports and cuts, read after the fact (release.activity.read)', () => {
  it('answers them from the durable records, on the holder, to another computer, with the host\'s word on each request', async () => {
    const mini = await holder();
    const laptop = releaseOps(asker(mini.funnel));
    expect(await laptop.activity('machine|mini|p1')).toEqual({ backports: [], cuts: [] });
    const ask = { projectId: 'machine|mini|p1', request: { host: 'github' as const, number: 7 }, line: 'release/1.0', bump: 'none' as const };
    const started = await laptop.backport(ask);
    const cut = await laptop.cut({ projectId: 'machine|mini|p1', line: 'release/1.0', version: '1.0.1' });

    const opening = await laptop.activity('machine|mini|p1');
    expect(opening.backports).toEqual([{ source: { host: 'github', number: 7 }, line: 'release/1.0', state: 'opening', sessionId: started.sessionId, request: null, at: expect.any(Number) }]);
    expect(opening.cuts).toEqual([{ line: 'release/1.0', version: '1.0.1', state: 'opening', sessionId: cut.sessionId, request: null }]);

    mini.requests.set(started.sessionId, { url: 'https://github.com/acme/shop/pull/12', number: 12, open: false, state: 'merged' });
    mini.requests.set(cut.sessionId, { url: 'https://github.com/acme/shop/pull/13', number: 13, open: false, state: 'closed' });
    const later = await laptop.activity('machine|mini|p1');
    expect(later.backports[0]).toMatchObject({ state: 'merged', request: { url: 'https://github.com/acme/shop/pull/12', number: 12 } });
    expect(later.cuts[0]).toMatchObject({ state: 'closed', request: { url: 'https://github.com/acme/shop/pull/13', number: 13 } });
  });

  it('says a cut that was let go has ended, as a new cut of the line would judge it, and keeps one still opening (review round 1, finding 4)', async () => {
    const mini = await holder();
    const laptop = releaseOps(asker(mini.funnel));
    const first = await laptop.cut({ projectId: 'machine|mini|p1', line: 'release/1.0', version: '1.0.1' });
    expect((await laptop.activity('machine|mini|p1')).cuts).toMatchObject([{ state: 'opening', sessionId: first.sessionId }]);
    // Its PR workflow ended before opening anything: no longer opening, and a new cut of the line is taken.
    mini.ended.set(first.sessionId, 'The workflow was cancelled.');
    expect((await laptop.activity('machine|mini|p1')).cuts).toMatchObject([{ state: 'failed', reason: 'The workflow was cancelled.' }]);
    const second = await laptop.cut({ projectId: 'machine|mini|p1', line: 'release/1.0', version: '1.0.2' });
    expect((await laptop.activity('machine|mini|p1')).cuts).toMatchObject([{ state: 'opening', sessionId: second.sessionId }]);
    // Its session deleted before the request opened: ended too, with why.
    mini.made[mini.made.indexOf(second.sessionId)] = 'deleted';
    expect((await laptop.activity('machine|mini|p1')).cuts).toMatchObject([{ state: 'failed', reason: cutSessionGone('release/1.0') }]);
    expect(await laptop.cut({ projectId: 'machine|mini|p1', line: 'release/1.0', version: '1.0.3' })).toMatchObject({ version: '1.0.3' });
  });

  it('refuses a project kept off Kestrel Connect to the other computer', async () => {
    const mini = await holder(['p1']);
    await expect(releaseOps(asker(mini.funnel)).activity('machine|mini|p1')).rejects.toThrow(/kept off Kestrel Connect/);
  });
});

describe('release activity, after a restart and at its bounds (review round 1)', () => {
  it('keeps the host\'s last word on each request when a new server run has nothing in its PR store (finding 2)', async () => {
    const mini = await holder();
    const ask = { projectId: 'p1', request: { host: 'github' as const, number: 7 }, line: 'release/1.0', bump: 'none' as const };
    const started = await mini.lines.backport(ask, null);
    const cut = await mini.lines.cut({ projectId: 'p1', line: 'release/1.0', version: '1.0.1' }, null);
    mini.requests.set(started.sessionId, { url: 'https://github.com/acme/shop/pull/12', number: 12, open: false, state: 'merged' });
    mini.requests.set(cut.sessionId, { url: 'https://github.com/acme/shop/pull/13', number: 13, open: false, state: 'closed' });
    await mini.lines.activity('p1');
    // A restart: a new service over the same records, its PR store empty.
    mini.requests.clear();
    const again = await mini.launch().activity('p1');
    expect(again.backports[0]).toMatchObject({ state: 'merged', request: { url: 'https://github.com/acme/shop/pull/12', number: 12 } });
    expect(again.cuts[0]).toMatchObject({ state: 'closed', request: { url: 'https://github.com/acme/shop/pull/13', number: 13 } });
  });

  it('says a cut whose workflow ended before opening a request failed, with the reason (finding 3)', async () => {
    const mini = await holder();
    const cut = await mini.lines.cut({ projectId: 'p1', line: 'release/1.0', version: '1.0.1' }, null);
    expect((await mini.lines.activity('p1')).cuts[0]).toMatchObject({ state: 'opening' });
    mini.ended.set(cut.sessionId, 'Its pull request workflow was cancelled before the request opened.');
    expect((await mini.lines.activity('p1')).cuts[0]).toMatchObject({ state: 'failed', reason: 'Its pull request workflow was cancelled before the request opened.' });
  });

  it('answers at most the bound of cut records, newest versions first, and the reply still reads (finding 4)', async () => {
    const mini = await holder();
    const many = Object.fromEntries(Array.from({ length: LINES_MAX + 1 }, (_, i) => [`p1|stable/${i}.0`, { sessionId: `s-${i}`, branch: `release-cut/${i}.0.1`, version: `${i}.0.1`, state: 'opening' }]));
    await mini.settings.putSetting(CUT_LEDGER_KEY, JSON.stringify(many));
    const read = await releaseOps(mini.funnel).activity('p1');
    expect(read.cuts).toHaveLength(LINES_MAX);
    expect(read.cuts[0]).toMatchObject({ line: `stable/${LINES_MAX}.0`, version: `${LINES_MAX}.0.1` });
    expect(read.cuts.some((c) => c.line === 'stable/0.0')).toBe(false);
  });
});

describe('a cut read while it is still being made (review round 2, finding 7)', () => {
  it('is opening, not failed, though its workflow is not there yet', async () => {
    const mini = await holder();
    let open!: () => void;
    mini.gate.at = new Promise((resolve) => { open = resolve; });
    const cutting = mini.lines.cut({ projectId: 'p1', line: 'release/1.0', version: '1.0.1' }, null);
    // Its record is written and its commit made; its workflow has not started: the real adapter says it is gone.
    await until(async () => mini.made.length === 1);
    mini.ended.set(mini.made[0]!, 'Its pull request workflow is gone, so no request was opened.');
    await until(async () => (await mini.lines.activity('p1')).cuts.length === 1);
    expect((await mini.lines.activity('p1')).cuts[0]).toMatchObject({ state: 'opening', request: null });
    open();
    await cutting;
  });
});

describe('version sources from another computer (B.13)', () => {
  const projectId = 'machine|mini|p1';
  const tags: ReleaseLineConfig = { ...config, version: { from: 'tag', pattern: 'v{version}' } };

  it('checks an unsaved source in a scratch copy on the holder, saving nothing', async () => {
    const mini = await holder();
    const laptop = releaseOps(asker(mini.funnel));
    const sha = mini.r.git('rev-parse', 'origin/main');
    expect(await laptop.check({ projectId, config })).toEqual({ state: 'passed', branch: 'main', commit: sha, current: '1.0.0', test: '1.0.1', files: ['app/package.json'] });
    await expect(laptop.check({ projectId, config: { ...config, version: { from: 'file', path: 'gone.json', field: 'version' } } })).rejects.toThrow(/gone\.json/);
    expect(await laptop.check({ projectId, config: tags })).toMatchObject({ state: 'passed', branch: 'release/1.0', current: null, test: '1.0.0', files: [], tag: 'v1.0.0' });
    expect(mini.r.git('--git-dir', mini.r.origin, 'tag', '--list')).toBe('');
    expect(await mini.lines.configOf('p1')).toEqual(config);
  });

  it('pushes a confirmed tag from the holder, and refuses one that was not confirmed before anything is asked', async () => {
    const mini = await holder();
    await mini.lines.settings.set('p1', tags);
    const laptop = releaseOps(asker(mini.funnel));
    const sha = mini.r.git('rev-parse', 'origin/release/1.0');
    const ask = { projectId, line: 'release/1.0', version: '1.0.1', tag: 'v1.0.1', sha, confirmed: { tag: 'v1.0.1', sha } };
    await expect(laptop.tag({ ...ask, confirmed: { tag: 'v1.0.1', sha: 'b'.repeat(40) } })).rejects.toThrow(/Confirm the tag/);
    await expect(laptop.cut({ projectId, line: 'release/1.0', version: '1.0.1' })).rejects.toThrow();
    expect(mini.r.git('--git-dir', mini.r.origin, 'tag', '--list')).toBe('');
    expect(await laptop.tag(ask)).toEqual({ tag: 'v1.0.1', sha, version: '1.0.1', existed: false });
    expect(mini.r.git('--git-dir', mini.r.origin, 'rev-parse', 'v1.0.1')).toBe(sha);
    expect(mini.made).toEqual([]);
  });

  it('asks an agent on the holder, and answers its tested proposal, saving nothing', async () => {
    const mini = await holder();
    const laptop = releaseOps(asker(mini.funnel));
    const { id } = await laptop.setupStart({ projectId, config: tags });
    await expect.poll(async () => (await laptop.setupRead({ projectId, id })).state, { timeout: 10_000 }).toBe('proposed');
    expect(await laptop.setupRead({ projectId, id })).toMatchObject({ config: { version: config.version }, check: { state: 'passed', current: '1.0.0' } });
    expect(await laptop.setupCancel({ projectId, id })).toMatchObject({ state: 'proposed' });
    expect(mini.agent.ended).toBe(1);
    expect(await mini.lines.configOf('p1')).toEqual(config);
  });

  it('refuses each of them for a project kept off Kestrel Connect', async () => {
    const mini = await holder(['p1']);
    const laptop = releaseOps(asker(mini.funnel));
    const sha = 'a'.repeat(40);
    const asks = [
      () => laptop.check({ projectId, config }), () => laptop.setupStart({ projectId, config }), () => laptop.setupRead({ projectId, id: 'x' }), () => laptop.setupCancel({ projectId, id: 'x' }),
      () => laptop.tag({ projectId, line: 'main', version: '1.0.1', tag: 'v1.0.1', sha, confirmed: { tag: 'v1.0.1', sha } }),
    ];
    for (const ask of asks) await expect(ask()).rejects.toThrow(/kept off Kestrel Connect/);
  });

  it('lists lines without waiting for the project\'s command, then with the version it read', async () => {
    const mini = await holder();
    mini.r.commit('own command', { 'read.cjs': "setTimeout(()=>console.log('build-7'),400)" });
    mini.r.push('main');
    await mini.lines.settings.set('p1', { ...config, branchPattern: 'release/1.0', version: { from: 'commands', read: 'node read.cjs', set: 'node set.cjs', files: ['v.txt'] } });
    const laptop = releaseOps(asker(mini.funnel));
    const first = (await laptop.views(projectId)).find((v) => v.develop)!;
    expect(first).toMatchObject({ version: null, reading: true });
    await mini.lines.versions.settled();
    const [develop, line] = await laptop.views(projectId);
    expect(develop).toMatchObject({ version: 'build-7' });
    expect(develop).not.toHaveProperty('reading');
    // The release branch has no such script: its line says so, and the list still answers.
    expect(line).toMatchObject({ branch: 'release/1.0', fixed: true, version: null, versionProblem: expect.stringMatching(/read command failed/) });
  });

  it('says a project\'s settings are a newer Kestrel\'s, rather than that it has none', async () => {
    const mini = await holder();
    await mini.settings.putSetting(RELEASE_SOURCES_KEY, JSON.stringify({ [SCOPE]: { project: SCOPE, format: 9, config: {} } }));
    await expect(releaseOps(asker(mini.funnel)).views(projectId)).rejects.toThrow(setUpByNewer);
  });
});
