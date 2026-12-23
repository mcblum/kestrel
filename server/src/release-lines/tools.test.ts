// Release lines' agent tools (release-lines-plan.md, B.7): release_lines reads; backport and cut_release raise a card,
// and only the user's press does the work, through the same operations every other trigger uses.
import { describe, expect, it } from 'vitest';
import type { BackportRequest, CutRequest, ReleaseLineConfig, TagPushRequest } from '@kestrel/agent-contract/projects';
import type { Suggestion } from '@kestrel/agent-contract/core';
import { BACKPORT_CARD, CUT_CARD, TAG_CARD, releaseCardKinds, releaseTools } from './tools.ts';

const views = [{ branch: 'trunk', major: 2, minor: 2, version: '2.2.0-rc.1', versionProblem: null, head: 'a'.repeat(40), unreleased: [{ sha: 'b'.repeat(40), subject: 'Fix (#7)', request: { host: 'github' as const, number: 7 } }], lacks: 0, develop: true, newest: false }];

const config = (version: ReleaseLineConfig['version']): ReleaseLineConfig => ({ enabled: true, branchPattern: 'stable-{major}-{minor}', developBranch: '', version, prerelease: '', notes: null });

function setup(version: ReleaseLineConfig['version'] = { from: 'file', path: 'v.json', field: 'version' }) {
  const raised: Record<string, unknown>[] = [];
  const backports: BackportRequest[] = [];
  const cuts: CutRequest[] = [];
  const tags: TagPushRequest[] = [];
  const ops = {
    views: async () => views,
    backport: async (req: BackportRequest) => (backports.push(req), { key: 'k', sessionId: 's-2', branch: 'backport/7-to-stable-2-1', state: 'opening' as const, request: null, existing: false }),
    cut: async (req: CutRequest) => (cuts.push(req), { sessionId: 's-3', branch: 'release-cut/2.1.5', version: req.version, files: ['v.json'] }),
    tag: async (req: TagPushRequest) => (tags.push(req), { tag: req.tag, sha: req.sha, version: req.version, existed: false }),
  };
  const tools = releaseTools('s-1', { projectOf: async () => 'p1', configOf: async () => config(version), hostOf: async () => 'github', ops, raise: async (args) => void raised.push(args) });
  const [backportKind, cutKind, tagKind] = releaseCardKinds(ops);
  return { tools, raised, backports, cuts, backportKind: backportKind!, cutKind: cutKind!, tags, tagKind: tagKind! };
}

const card = (payload: Record<string, unknown>): Suggestion => ({ payload } as unknown as Suggestion);
const ctx = { sessionId: 's-1' } as never;

describe('release_lines', () => {
  it('reads the session\'s project\'s lines', async () => {
    const { tools } = setup();
    const read = await tools.releaseLines({});
    expect(read.isError).toBeUndefined();
    expect(JSON.parse(read.text)).toMatchObject({ lines: [{ branch: 'trunk', version: '2.2.0-rc.1', unreleased: [{ request: { number: 7 } }] }] });
  });
});

describe('backport', () => {
  it('raises a card and does nothing else; the press ships it, as the session\'s child', async () => {
    const t = setup();
    const told = await t.tools.backport({ request: 'https://github.com/acme/shop/pull/7', to: 'stable-2-1' });
    expect(told.text).toMatch(/card/);
    expect(t.backports).toEqual([]);
    expect(t.raised).toEqual([{ kind: BACKPORT_CARD, projectId: 'p1', request: { host: 'github', number: 7 }, line: 'stable-2-1', bump: 'none', fromSession: 's-1' }]);
    const { kind: _kind, ...payload } = t.raised[0]!;
    const proposed = await t.backportKind.propose(ctx, payload);
    expect(proposed).toMatchObject({ type: 'show', draft: { title: 'Ship PR #7 to stable-2-1' } });
    expect(await t.backportKind.press(ctx, card(payload), 'ship')).toMatchObject({ state: 'answered', line: expect.stringMatching(/backport\/7-to-stable-2-1/) });
    expect(t.backports).toEqual([{ projectId: 'p1', request: { host: 'github', number: 7 }, line: 'stable-2-1', bump: 'none', fromSession: 's-1' }]);
    expect(await t.backportKind.press(ctx, card(payload), 'skip')).toMatchObject({ state: 'dismissed' });
  });

  it('refuses a request it cannot name, with a reason, and raises nothing', async () => {
    const t = setup();
    expect(await t.tools.backport({ request: 'the crash fix', to: 'stable-2-1' })).toMatchObject({ isError: true, text: expect.stringMatching(/number or its link/) });
    expect(await t.tools.backport({ request: '7', to: 'bad name' })).toMatchObject({ isError: true });
    expect(t.raised).toEqual([]);
  });
});

describe('cut_release', () => {
  it('raises a card; the press cuts', async () => {
    const t = setup();
    await t.tools.cutRelease({ line: 'stable-2-1', version: '2.1.5' });
    expect(t.cuts).toEqual([]);
    const { kind, ...payload } = t.raised[0]!;
    expect(kind).toBe(CUT_CARD);
    expect(await t.cutKind.propose(ctx, payload)).toMatchObject({ type: 'show', draft: { title: 'Cut 2.1.5 on stable-2-1' } });
    await t.cutKind.press(ctx, card(payload), 'cut');
    expect(t.cuts).toEqual([{ projectId: 'p1', line: 'stable-2-1', version: '2.1.5' }]);
  });

  it('refuses text that is no version before raising anything', async () => {
    const t = setup();
    expect(await t.tools.cutRelease({ line: 'stable-2-1', version: 'two words\n' })).toMatchObject({ isError: true });
    expect(t.raised).toEqual([]);
  });

  it('takes a version in any format', async () => {
    const t = setup();
    await t.tools.cutRelease({ line: 'stable-2-1', version: '2026.03.01' });
    expect(t.raised[0]).toMatchObject({ kind: CUT_CARD, version: '2026.03.01' });
  });
});

describe('cut_release for a project released by tags', () => {
  const head = 'a'.repeat(40);

  it('raises a card naming the tag and the whole commit id, which only a click can press', async () => {
    const t = setup({ from: 'tag', pattern: 'v{version}' });
    expect((await t.tools.cutRelease({ line: 'trunk', version: '2.2.0' })).text).toMatch(/Only the user's click pushes it/);
    const { kind, ...payload } = t.raised[0]!;
    expect(kind).toBe(TAG_CARD);
    expect(payload).toEqual({ projectId: 'p1', line: 'trunk', version: '2.2.0', tag: 'v2.2.0', sha: head });
    const proposed = await t.tagKind.propose(ctx, payload);
    expect(proposed).toMatchObject({ type: 'show', draft: { title: 'Push v2.2.0 from trunk', reason: expect.stringContaining(head), buttons: [{ label: 'Create and push tag' }] } });
    // `apply` is what a standing permission presses without the user.
    expect(proposed).not.toHaveProperty('apply');
    expect(t.tags).toEqual([]);
    expect(await t.tagKind.press(ctx, card(payload), 'skip')).toMatchObject({ state: 'dismissed' });
    expect(t.tags).toEqual([]);
    expect(await t.tagKind.press(ctx, card(payload), 'push')).toMatchObject({ state: 'answered' });
    expect(t.tags).toEqual([{ projectId: 'p1', line: 'trunk', version: '2.2.0', tag: 'v2.2.0', sha: head, confirmed: { tag: 'v2.2.0', sha: head } }]);
    expect(t.cuts).toEqual([]);
  });

  it('refuses a line that is not there and a version no tag can be named after', async () => {
    const t = setup({ from: 'tag', pattern: 'v{version}' });
    expect(await t.tools.cutRelease({ line: 'gone', version: '2.2.0' })).toMatchObject({ isError: true, text: expect.stringMatching(/no line gone/) });
    expect(await t.tools.cutRelease({ line: 'trunk', version: '2..2' })).toMatchObject({ isError: true });
    expect(t.raised).toEqual([]);
  });
});
