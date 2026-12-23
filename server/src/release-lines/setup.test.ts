// The agent that proposes a version source (release-lines-plan.md, B.13): Kestrel tests what it proposes, commands wait
// for the person, a bad proposal is sent back once, and a cancelled or failed one leaves nothing.
import { describe, expect, it } from 'vitest';
import type { ReleaseLineConfig, SourceCheck, SourceCheckRequest } from '@kestrel/agent-contract/projects';
import { proposalIn, SourceSetups, type SetupTurn } from './setup.ts';

const draft: ReleaseLineConfig = { enabled: true, branchPattern: 'stable', developBranch: 'trunk', version: { from: 'file', path: 'package.json', field: 'version' }, prerelease: 'rc', notes: null };
const passed: SourceCheck = { state: 'passed', branch: 'trunk', commit: 'a'.repeat(40), current: '1.0.0', test: '1.0.1', files: ['Cargo.toml'] };
const CARGO = '```json\n{"version": {"from": "file", "path": "Cargo.toml", "field": "package.version", "format": "toml"}}\n```';

function setups(turns: SetupTurn[], check: (req: SourceCheckRequest) => Promise<SourceCheck> = async () => passed) {
  const seen = { prompts: [] as string[], checks: [] as SourceCheckRequest[], ended: [] as string[] };
  let listener = (): void => undefined;
  const queue = [...turns];
  const s = new SourceSetups({
    limits: { turnMs: 400, lookMs: 5 },
    check: (req) => (seen.checks.push(req), check(req)),
    sessions: {
      start: async (_p, branch, _t, prompt) => { seen.prompts.push(`${branch}: ${prompt}`); return 'agent-1'; },
      reply: async (_id, text) => { seen.prompts.push(text); },
      look: async () => (queue.length > 1 ? queue.shift()! : queue[0]!),
      end: async (id) => { seen.ended.push(id); },
      onChange: (l) => { listener = l; return () => undefined; },
    },
  });
  return { s, seen, changed: () => listener() };
}

describe('SourceSetups', () => {
  it('tests a proposed file itself and answers it as a draft with the person\'s other choices', async () => {
    const { s, seen } = setups([{ state: 'working' }, { state: 'done', said: `I looked at it.\n\n${CARGO}` }]);
    const started = await s.start({ projectId: 'p1', config: draft });
    expect(started).toMatchObject({ state: 'inspecting', sessionId: 'agent-1' });
    await s.settled();
    const config = { ...draft, version: { from: 'file', path: 'Cargo.toml', field: 'package.version', format: 'toml' } };
    expect(s.read('p1', started.id)).toEqual({ id: started.id, state: 'proposed', sessionId: 'agent-1', config, check: passed });
    expect(seen.checks).toEqual([{ projectId: 'p1', config }]);
    expect(seen.prompts[0]).toMatch(/^trunk: /);
    expect(seen.ended).toEqual(['agent-1']);
  });

  it('never runs commands an agent wrote: the person sees them first', async () => {
    const { s, seen } = setups([{ state: 'done', said: '{"version": {"from": "commands", "read": "make -s v", "set": "make set-v", "files": ["v.mk"]}}' }]);
    const { id } = await s.start({ projectId: 'p1', config: draft });
    await s.settled();
    expect(s.read('p1', id)).toMatchObject({ state: 'proposed', untested: true, config: { version: { from: 'commands', read: 'make -s v' } } });
    expect(s.read('p1', id)).not.toHaveProperty('check');
    expect(seen.checks).toEqual([]);
  });

  it('sends a proposal that fails its test back once with the reason, then fails', async () => {
    const { s, seen } = setups([{ state: 'done', said: CARGO }], async () => { throw new Error('The version is inherited\nfrom the workspace.'); });
    const { id } = await s.start({ projectId: 'p1', config: draft });
    await s.settled();
    expect(seen.prompts).toHaveLength(2);
    expect(seen.prompts[1]).toContain('inherited');
    expect(s.read('p1', id)).toEqual({ id, state: 'failed', sessionId: 'agent-1', reason: 'The version is inherited from the workspace.' });
    expect(seen.ended).toEqual(['agent-1']);
  });

  it('can be cancelled while it inspects and while it is tested, and stays cancelled', async () => {
    const inspecting = setups([{ state: 'working' }]);
    const one = await inspecting.s.start({ projectId: 'p1', config: draft });
    expect(await inspecting.s.cancel('p1', one.id)).toMatchObject({ state: 'cancelled' });
    await inspecting.s.settled();
    expect(inspecting.seen.ended).toEqual(['agent-1']);

    let finish!: (c: SourceCheck) => void;
    const testing = setups([{ state: 'done', said: CARGO }], () => new Promise((resolve) => { finish = resolve; }));
    const two = await testing.s.start({ projectId: 'p1', config: draft });
    await expect.poll(() => testing.s.read('p1', two.id).state).toBe('testing');
    await testing.s.cancel('p1', two.id);
    finish(passed);
    await testing.s.settled();
    expect(testing.s.read('p1', two.id)).toMatchObject({ state: 'cancelled' });
    expect(testing.s.read('p1', two.id)).not.toHaveProperty('config');
  });

  it('fails with the reason when the turn fails, nothing fits, or the agent takes too long', async () => {
    const end = async (turn: SetupTurn) => { const { s } = setups([turn]); const { id } = await s.start({ projectId: 'p1', config: draft }); await s.settled(); return s.read('p1', id); };
    expect(await end({ state: 'ended', reason: 'Failed · not signed in' })).toMatchObject({ state: 'failed', reason: 'Failed · not signed in' });
    expect(await end({ state: 'done', said: '{"version": null, "reason": "This repository has no releases."}' })).toMatchObject({ state: 'failed', reason: 'This repository has no releases.' });
    expect(await end({ state: 'working' })).toMatchObject({ state: 'failed', reason: expect.stringMatching(/did not finish/) });
  });

  it('answers a setup only for its own project, and one it no longer has with why', async () => {
    const { s } = setups([{ state: 'done', said: CARGO }]);
    const { id } = await s.start({ projectId: 'p1', config: draft });
    expect(() => s.read('p2', id)).toThrow(/Ask the agent again/);
    await s.settled();
  });
});

describe('proposalIn', () => {
  it('takes only the version source from the reply, never another setting', () => {
    expect(proposalIn('{"version": {"from": "tag", "pattern": "v{version}"}, "branchPattern": "main", "enabled": false}', draft)).toEqual({ config: { ...draft, version: { from: 'tag', pattern: 'v{version}' } } });
  });

  it('says why a reply holds no proposal', () => {
    expect(proposalIn('It is in package.json.', draft)).toMatchObject({ problem: expect.stringMatching(/no proposal/) });
    expect(proposalIn('{"version": {"from": "file", "path": "../x", "field": "version"}}', draft)).toHaveProperty('problem');
  });
});
