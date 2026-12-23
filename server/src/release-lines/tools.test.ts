// Release lines' agent tools (release-lines-plan.md, B.7): release_lines reads; backport and cut_release raise a card,
// and only the user's press does the work, through the same operations every other trigger uses.
import { describe, expect, it } from 'vitest';
import type { BackportRequest, CutRequest } from '@kestrel/agent-contract/projects';
import type { Suggestion } from '@kestrel/agent-contract/core';
import { BACKPORT_CARD, CUT_CARD, releaseCardKinds, releaseTools } from './tools.ts';

const views = [{ branch: 'trunk', major: 2, minor: 2, version: '2.2.0-rc.1', versionProblem: null, head: 'a'.repeat(40), unreleased: [{ sha: 'b'.repeat(40), subject: 'Fix (#7)', request: { host: 'github' as const, number: 7 } }], lacks: 0, develop: true, newest: false }];

function setup() {
  const raised: Record<string, unknown>[] = [];
  const backports: BackportRequest[] = [];
  const cuts: CutRequest[] = [];
  const ops = {
    views: async () => views,
    backport: async (req: BackportRequest) => (backports.push(req), { key: 'k', sessionId: 's-2', branch: 'backport/7-to-stable-2-1', state: 'opening' as const, request: null, existing: false }),
    cut: async (req: CutRequest) => (cuts.push(req), { sessionId: 's-3', branch: 'release-cut/2.1.5', version: req.version, files: ['v.json'] }),
  };
  const tools = releaseTools('s-1', { projectOf: async () => 'p1', hostOf: async () => 'github', ops, raise: async (args) => void raised.push(args) });
  const [backportKind, cutKind] = releaseCardKinds(ops);
  return { tools, raised, backports, cuts, backportKind: backportKind!, cutKind: cutKind! };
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

  it('refuses a version that is not semver before raising anything', async () => {
    const t = setup();
    expect(await t.tools.cutRelease({ line: 'stable-2-1', version: 'v2' })).toMatchObject({ isError: true });
    expect(t.raised).toEqual([]);
  });
});
