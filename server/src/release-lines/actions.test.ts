// The workflow actions backport and cut-release (release-lines-plan.md, B.5): carried out through the same backport and
// cut as every other trigger, waiting until each request is open, then passing with the links. The engine stays generic:
// these are a module the runner is given.
import { describe, expect, it } from 'vitest';
import { tagNeedsPerson } from '@kestrel/agent-contract/projects';
import type { BackportStarted, ReleaseLineConfig, ReleaseLineView } from '@kestrel/agent-contract/projects';
import type { Run, RunEvent } from '@kestrel/agent-contract/workflows';
import { ReleaseActions } from './actions.ts';

const config: ReleaseLineConfig = { enabled: true, branchPattern: 'stable-{major}-{minor}', developBranch: 'trunk', version: { from: 'file', path: 'v.json', field: 'v' }, prerelease: 'rc', notes: null };
const view = (branch: string, version: string, over: Partial<ReleaseLineView> = {}): ReleaseLineView => ({ branch, major: Number(version.split('.')[0]), minor: Number(version.split('.')[1]), version, versionProblem: null, head: 'a'.repeat(40), unreleased: [], lacks: 0, develop: false, newest: false, ...over });
const VIEWS = [view('trunk', '2.2.0-rc.3', { develop: true }), view('stable-2-1', '2.1.4', { newest: true }), view('stable-2-0', '2.0.9')];

function run(does: Record<string, unknown>, data: Record<string, unknown> = { request: { number: 7, host: 'github' } }): Run {
  return { id: 'r1', state: 'running', at: 'ship', lead: 'lead', options: {}, data, history: [], startedAt: 1, stages: { ship: { tries: 1, runs: 1 } }, def: { name: 'W', start: 'ship', stages: { ship: { name: 'Ship', does, to: [{ stage: 'end' }] } } } } as unknown as Run;
}

function actions(over: { views?: ReleaseLineView[]; config?: ReleaseLineConfig; open?: boolean; closed?: boolean; ended?: string; refuse?: (line: string) => string | null } = {}) {
  const backports: { line: string; bump: string }[] = [];
  const cuts: { line: string; version: string }[] = [];
  const sent: RunEvent[] = [];
  const a = new ReleaseActions({
    projectOf: async () => 'p1',
    config: async () => over.config ?? config,
    views: async () => over.views ?? VIEWS,
    backport: async (req) => {
      const refused = over.refuse?.(req.line);
      if (refused) throw new Error(refused);
      backports.push({ line: req.line, bump: req.bump });
      return { key: `k-${req.line}`, sessionId: `s-${req.line}`, branch: `backport/7-to-${req.line}`, state: over.open ? 'open' : 'opening', request: over.open ? { url: `https://example.com/pull/${req.line}`, number: 9 } : null, existing: false } satisfies BackportStarted;
    },
    cut: async (req) => {
      cuts.push({ line: req.line, version: req.version });
      return { sessionId: 'cut-1', branch: `release-cut/${req.version}`, version: req.version, files: ['v.json'] };
    },
    requestOf: async () => (over.closed ? { url: 'https://example.com/pull/50', number: 50, open: false, state: 'closed' as const } : over.open ? { url: 'https://example.com/pull/50', number: 50, open: true, state: 'open' as const } : null),
    workflowEnded: async () => over.ended ?? null,
  });
  const send = async (_id: string, event: RunEvent) => (sent.push(event), null);
  return { a, backports, cuts, sent, send };
}

const result = (e: RunEvent | undefined) => (e && e.type === 'action' ? e.result : null);

describe('backport', () => {
  it('ships the run\'s merged request to the newest line, then passes once its request is open', async () => {
    const t = actions();
    const r = run({ action: 'backport', to: 'newest' });
    expect(t.a.handles(r)).toBe(true);
    await t.a.pass([r], t.send);
    expect(t.backports).toEqual([{ line: 'stable-2-1', bump: 'none' }]);
    expect(result(t.sent[0])).toMatchObject({ outcome: 'waiting' });
    // The next look, with what was kept: open now, so it passes with the link.
    const kept = { ...r, data: { ...r.data, ...(result(t.sent[0]) as { data: object }).data } } as Run;
    const later = actions({ open: true });
    await later.a.pass([kept], later.send);
    expect(result(later.sent[0])).toMatchObject({ outcome: 'done', summary: expect.stringContaining('https://example.com/pull/50 (stable-2-1)') });
  });

  it('ships to every release line with all-supported, passing over a line that has the change, with the bump asked', async () => {
    const t = actions({ open: true, refuse: (line) => (line === 'stable-2-0' ? 'PR #7 is already on stable-2-0, so there is nothing to backport.' : null) });
    await t.a.pass([run({ action: 'backport', to: 'all-supported', bump: 'patch' })], t.send);
    expect(t.backports).toEqual([{ line: 'stable-2-1', bump: 'patch' }]);
    expect(result(t.sent[0])).toMatchObject({ outcome: 'done' });
  });

  it('fails with the reason for a named line it cannot ship to, and when the run has no request', async () => {
    const t = actions({ refuse: () => 'stable-9-9 is not a release line.' });
    await t.a.pass([run({ action: 'backport', to: 'stable-9-9' })], t.send);
    expect(result(t.sent[0])).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/stable-9-9/) });
    const none = actions();
    await none.a.pass([run({ action: 'backport', to: 'newest' }, {})], none.send);
    expect(result(none.sent[0])).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/merged request/) });
  });
});

describe('cut-release', () => {
  it('cuts the newest line\'s next patch, then passes once its request is open', async () => {
    const t = actions();
    await t.a.pass([run({ action: 'cut-release', line: 'newest', bump: 'patch' })], t.send);
    expect(t.cuts).toEqual([{ line: 'stable-2-1', version: '2.1.5' }]);
    expect(result(t.sent[0])).toMatchObject({ outcome: 'waiting' });
  });

  it('cuts the develop line\'s next prerelease', async () => {
    const t = actions({ open: true });
    await t.a.pass([run({ action: 'cut-release', line: 'develop', bump: 'prerelease' })], t.send);
    expect(t.cuts).toEqual([{ line: 'trunk', version: '2.2.0-rc.4' }]);
    expect(result(t.sent[0])).toMatchObject({ outcome: 'done' });
  });

  it('takes a patch cut on a new line as its first release, x.y.0', async () => {
    const t = actions({ views: [view('trunk', '2.2.0-rc.3', { develop: true }), view('stable-3-0', '2.2.0-rc.3', { major: 3, minor: 0, newest: true })] });
    await t.a.pass([run({ action: 'cut-release', line: 'newest', bump: 'patch' })], t.send);
    expect(t.cuts).toEqual([{ line: 'stable-3-0', version: '3.0.0' }]);
  });

  it('takes a minor cut on develop as the next free stable minor when the project cuts no prereleases', async () => {
    const t = actions({ config: { ...config, prerelease: '' }, views: [view('trunk', '2.1.0', { develop: true }), view('stable-2-2', '2.1.0', { major: 2, minor: 2, newest: true })] });
    await t.a.pass([run({ action: 'cut-release', line: 'develop', bump: 'minor' })], t.send);
    expect(t.cuts).toEqual([{ line: 'trunk', version: '2.3.0' }]);
  });

  it('fails with a reason for a bump the line has no proposal for', async () => {
    const t = actions();
    await t.a.pass([run({ action: 'cut-release', line: 'newest', bump: 'prerelease' })], t.send);
    expect(result(t.sent[0])).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/prerelease/) });
    expect(t.cuts).toEqual([]);
  });
});

describe('a release stage whose child workflow does not open a request (review round 1, finding 10)', () => {
  const waitingRun = () => {
    const r = run({ action: 'cut-release', line: 'newest', bump: 'patch' });
    return { ...r, data: { ...r.data, release: { 'ship:1:1': { items: [{ line: 'stable-2-1', sessionId: 'cut-1', branch: 'release-cut/2.1.5', url: null }] } } } } as Run;
  };

  it('fails with the reason when the workflow ended before opening one', async () => {
    const t = actions({ ended: 'Its pull request workflow was cancelled before the request opened.' });
    await t.a.pass([waitingRun()], t.send);
    expect(result(t.sent[0])).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/cancelled before the request opened/) });
  });

  it('fails when the request was closed without merging, never counting it as open', async () => {
    const t = actions({ closed: true });
    await t.a.pass([waitingRun()], t.send);
    expect(result(t.sent[0])).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/closed without merging/) });
  });

  it('keeps waiting, sending nothing, while the workflow still runs', async () => {
    const t = actions();
    await t.a.pass([waitingRun()], t.send);
    expect(t.sent).toEqual([]);
  });
});

describe('a release stage with a link kept from an earlier look (review round 2, finding 10)', () => {
  it('fails when that request has been closed since, rather than passing on the kept link', async () => {
    const r = run({ action: 'backport', to: 'all-supported' });
    const kept = { ...r, data: { ...r.data, release: { 'ship:1:1': { items: [
      { line: 'stable-2-1', sessionId: 's-a', branch: 'backport/7-to-stable-2-1', url: 'https://example.com/pull/50' },
      { line: 'stable-2-0', sessionId: 's-b', branch: 'backport/7-to-stable-2-0', url: null },
    ] } } } } as Run;
    const t = actions({ closed: true });
    await t.a.pass([kept], t.send);
    expect(result(t.sent[0])).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/closed without merging/) });
  });

  it('fails with a backport\'s own reason when it stopped', async () => {
    const t = actions();
    (t.a as unknown as { deps: { backport: unknown } }).deps.backport = async () => ({ key: 'k', sessionId: 's', branch: 'b', state: 'failed', request: null, existing: true, reason: 'Its pull request workflow was cancelled before the request opened.' });
    await t.a.pass([run({ action: 'backport', to: 'newest' })], t.send);
    expect(result(t.sent[0])).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/stable-2-1: Its pull request workflow was cancelled/) });
  });
});

describe('a release stage whose request cannot be read now (review round 3, finding 10)', () => {
  it('keeps waiting on a kept link while the host does not answer, and never passes on it', async () => {
    const r = run({ action: 'backport', to: 'newest' });
    const kept = { ...r, data: { ...r.data, release: { 'ship:1:1': { items: [{ line: 'stable-2-1', sessionId: 's-a', branch: 'backport/7-to-stable-2-1', url: 'https://example.com/pull/50' }] } } } } as Run;
    const t = actions();
    await t.a.pass([kept], t.send);
    expect(t.sent.map(result).filter((x) => x?.outcome === 'done')).toEqual([]);
    expect(t.sent.map(result).every((x) => x === null || x.outcome === 'waiting')).toBe(true);
  });
});

describe('a release stage whose held answer is stale (review round 4, finding 10)', () => {
  it('asks the host fresh before passing, and fails when the request has closed since the held answer', async () => {
    const asked: boolean[] = [];
    const t = actions();
    const deps = (t.a as unknown as { deps: { requestOf: unknown } }).deps;
    deps.requestOf = async (_id: string, _branch: string, opts?: { fresh?: boolean }) => {
      asked.push(opts?.fresh === true);
      return opts?.fresh ? { url: 'https://example.com/pull/50', number: 50, open: false, state: 'closed' } : { url: 'https://example.com/pull/50', number: 50, open: true, state: 'open' };
    };
    const r = run({ action: 'cut-release', line: 'newest', bump: 'patch' });
    const kept = { ...r, data: { ...r.data, release: { 'ship:1:1': { items: [{ line: 'stable-2-1', sessionId: 'cut-1', branch: 'release-cut/2.1.5', url: 'https://example.com/pull/50' }] } } } } as Run;
    await t.a.pass([kept], t.send);
    expect(asked).toEqual([false, true]);
    expect(result(t.sent[0])).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/closed without merging/) });
  });
});

describe('cut-release where Kestrel must not choose (B.13)', () => {
  const cutOf = (bump = 'patch', line = 'newest') => run({ action: 'cut-release', line, bump });

  it('never pushes a tag, whatever the stage says', async () => {
    const t = actions({ config: { ...config, version: { from: 'tag', pattern: 'v{version}' } } });
    await t.a.pass([cutOf()], t.send);
    expect(t.cuts).toEqual([]);
    expect(result(t.sent[0])).toMatchObject({ outcome: 'failed', reason: tagNeedsPerson });
  });

  it('cuts the next of numbers it can count, and fails with why for a name', async () => {
    const fixed = (version: string) => actions({ config: { ...config, branchPattern: 'stable' }, views: [view('trunk', '1.0.0', { develop: true }), view('stable', version, { major: 0, minor: 0, fixed: true, newest: true })] });
    const counted = fixed('41');
    await counted.a.pass([cutOf()], counted.send);
    expect(counted.cuts).toEqual([{ line: 'stable', version: '42' }]);
    const named = fixed('autumn');
    await named.a.pass([cutOf()], named.send);
    expect(named.cuts).toEqual([]);
    expect(result(named.sent[0])).toMatchObject({ outcome: 'failed', reason: expect.stringContaining('autumn') });
  });

  it('waits for a command still reading the line\'s version, instead of failing the stage', async () => {
    const t = actions();
    const reading = view('stable-2-1', '2.1.4', { newest: true, version: null, versionProblem: 'Reading.', reading: true });
    let looks = 0;
    (t.a as unknown as { deps: { views: unknown } }).deps.views = async () => ((looks += 1) === 1 ? [VIEWS[0], reading] : VIEWS);
    await t.a.pass([cutOf()], t.send);
    expect(looks).toBe(2);
    expect(t.cuts).toEqual([{ line: 'stable-2-1', version: '2.1.5' }]);
  });

  it('never cuts from the version known before a read that has not ended', async () => {
    const t = actions();
    const old = view('stable-2-1', '2.1.4', { newest: true, reading: true });
    let looks = 0;
    const deps = (t.a as unknown as { deps: { views: unknown; readingWaitMs: number } }).deps;
    deps.views = async () => ((looks += 1) === 1 ? [VIEWS[0], old] : [VIEWS[0], view('stable-2-1', '2.1.5', { newest: true })]);
    await t.a.pass([cutOf()], t.send);
    expect(t.cuts).toEqual([{ line: 'stable-2-1', version: '2.1.6' }]);
    deps.views = async () => [VIEWS[0], old];
    deps.readingWaitMs = 1;
    const late = t.sent.length;
    await t.a.pass([cutOf()], t.send);
    expect(t.cuts).toHaveLength(1);
    expect(result(t.sent[late])).toMatchObject({ outcome: 'failed', reason: expect.stringContaining('is reading stable-2-1') });
  });
});
