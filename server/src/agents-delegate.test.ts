// Who does a part (Factories, design sections 3 and 16; delegation.ts `runnerFor` with `whoDoes`): an agent of the
// project's default factory that fills a role takes the part, the one for the project before the one for the whole
// factory, on its own runner through the same routing; with no factory the role's preset does; a role the user added is
// taken by name and decides by its kind; an unknown one is refused naming the roles there are.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { FakeAgents, until } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';
import { turnFactoriesOn } from './test-factories.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const REPO = 'example.org/team/app';
const who: WhoDoesWhat = {
  presets: [
    { id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false },
    { id: 'quick', name: 'Quick', agent: 'claude', model: 'haiku', effort: '', fast: true },
  ],
  roles: { design: 'astra', build: 'quick', review: null },
  instruction: '',
};
const def = (over: Record<string, unknown> = {}) => ({ name: 'Kestrel Design', role: 'design', scope: 'all', runner: { agent: 'claude', model: 'opus', effort: 'high' }, fallbacks: [], servers: [], done: 'Screenshots in light and dark.', run: null, ...over });

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-agents-'))));
  await turnFactoriesOn(runtime);
  const repo = makeRepo();
  execFileSync('git', ['remote', 'add', 'origin', `git@example.org:team/app.git`], { cwd: repo, stdio: 'ignore' });
  const project = await runtime.registerProject(repo, 'app');
  await runtime.whoDoesWhat.set(who);
  const factory = (await runtime.factories.create({ name: 'App', projects: [REPO] })).id;
  const results: { text: string; isError?: boolean }[] = [];
  const delegate = async (task: { brief: string; role?: string }) => {
    claude.script = async (turn) => {
      if (turn.text === 'go') results.push(await turn.options.tools.delegate({ tasks: [{ project: 'app', ...task }] }));
    };
    const before = results.length;
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'go', permission: 'auto' });
    await until(() => results.length > before, 'the delegate call');
    return session;
  };
  const childOf = async (parentId: string) => (await workspace.state()).links.find((l) => l.parentId === parentId)?.childId;
  return { workspace, claude, codex, runtime, results, delegate, childOf, factory };
}

describe('an agent fills a role', () => {
  it('takes the part on its own runner, and the session records which agent and version ran it', async () => {
    const { workspace, runtime, claude, codex, results, delegate, childOf, factory } = await world();
    const { id } = await runtime.agentBook.create({ def: def(), text: 'Draw first.' });
    await runtime.agentBook.changeInstructions(id, 'Draw first, then write it up.');
    const parent = await delegate({ brief: 'Restyle the inputs', role: 'design' });
    await until(() => claude.starts.length === 2, 'the design session');
    expect(results[0]!.isError).toBeFalsy();
    expect(codex.starts).toHaveLength(0); // not the role's preset
    expect(claude.starts[1]!.options).toMatchObject({ model: 'opus', effort: 'high' });
    const child = (await childOf(parent.id))!;
    expect(runtime.recordOf(child)!.roleRun).toMatchObject({ role: 'design', agent: { id, version: 2 } });
    // Its row says so too, which is what the agent's page lists its sessions by.
    expect((await workspace.state()).sessions.find((s) => s.id === child)!.ranBy).toEqual({ id, version: 2, factory });
    // Its standing instruction carries the agent's block, at the version that runs it.
    const instruction = claude.starts[1]!.options.instruction;
    expect(instruction).toContain('You are run as the agent "Kestrel Design", which fills the Design role (version 2 of its instructions).');
    expect(instruction).toContain('Draw first, then write it up.');
    expect(instruction).toContain('What done means for this agent\'s work: Screenshots in light and dark.');
    // And which factory its project is in, the default.
    expect(instruction).toContain('Factories: this project is in this factory');
    expect(instruction).toContain(`- App (id ${factory}), this project's default`);
  });

  it('counts the part it ran: its turns’ tokens, that it finished, and a design sent back, for its scorecard', async () => {
    const { workspace, runtime, claude, delegate, childOf } = await world();
    const { id } = await runtime.agentBook.create({ def: def(), text: 'Draw first.' });
    const parent = await delegate({ brief: 'Restyle the inputs', role: 'design' });
    await until(() => claude.starts.length === 2, 'the design session');
    const child = (await childOf(parent.id))!;
    await until(async () => (await workspace.agentParts.list()).some((p) => p.session === child && p.done), 'the part counted');
    claude.script = async (turn) => turn.emit({ type: 'done', reason: 'complete', tokens: { input: 900, output: 100 } });
    await runtime.relayDesignNote(child, 'Make the labels quieter.');
    await until(async () => (await workspace.agentParts.list()).some((p) => p.session === child && p.sentBack === 1 && p.tokens === 1000), 'the send-back and its turn counted');
    // The parent ran no agent of the book: nothing of it is counted.
    const parts = await workspace.agentParts.list();
    expect(parts.map((p) => p.session)).toEqual([child]);
    expect(parts[0]).toMatchObject({ agent: id, version: 1, done: true, sentBack: 1 });
    const card = (await runtime.agentBook.view()).scorecards[id]!;
    expect(card).toMatchObject({ started: true, versions: [{ version: 1, parts: 1, sentBack: 1 }] });
  });

  it('prefers the agent for the project over the one for every project, and names a preset by its name', async () => {
    const { runtime, codex, claude, delegate, childOf } = await world();
    await runtime.agentBook.create({ def: def({ name: 'Any Design' }), text: '' });
    const { id } = await runtime.agentBook.create({ def: def({ name: 'App Design', scope: REPO, runner: { preset: 'astra' } }), text: '' });
    const parent = await delegate({ brief: 'Restyle the inputs', role: 'Design' });
    await until(() => codex.starts.length === 1, 'the design session');
    expect(claude.starts).toHaveLength(1);
    expect(codex.starts[0]!.options).toMatchObject({ model: 'gpt-6.2-astra', effort: 'high' });
    expect(runtime.recordOf((await childOf(parent.id))!)!.roleRun).toMatchObject({ agent: { id, version: 1 } });
  });

  it('refuses, with what to do, when every preset the agent names is gone', async () => {
    const { runtime, results, delegate } = await world();
    await runtime.agentBook.create({ def: def({ runner: { preset: 'Gone' } }), text: '' });
    await delegate({ brief: 'Restyle the inputs', role: 'design' });
    expect(results[0]!.text).toContain('Design work goes to the agent "Kestrel Design", and none of the presets it names exists here.');
  });
});

describe('the factory a part is looked for in', () => {
  it('is the project\'s default factory: of two that cover it, the marked one; with none, the role\'s preset', async () => {
    const { runtime, claude, codex, delegate, childOf, factory } = await world();
    const ops = (await runtime.factories.create({ name: 'Ops', projects: [REPO] })).id;
    await runtime.agentBook.create({ def: def({ name: 'App Design', factory }), text: '' });
    const { id } = await runtime.agentBook.create({ def: def({ name: 'Ops Design', factory: ops, scope: REPO, runner: { preset: 'astra' } }), text: '' });
    // Two factories cover the project and neither is marked: no default, so Design's preset (Astra, on Codex).
    const first = await delegate({ brief: 'Restyle the inputs', role: 'design' });
    await until(() => codex.starts.length === 1, 'the design session on the preset');
    expect(runtime.recordOf((await childOf(first.id))!)!.roleRun?.agent).toBeUndefined();
    // Marked: Ops's agent for the project.
    await runtime.factories.setDefault(REPO, ops);
    const second = await delegate({ brief: 'Restyle the buttons', role: 'design' });
    await until(() => codex.starts.length === 2, 'the design session of Ops');
    expect(runtime.recordOf((await childOf(second.id))!)!.roleRun).toMatchObject({ agent: { id, version: 1 }, factory: ops });
    // The other factory's agent for the whole factory never ran.
    expect(claude.starts.filter((s) => s.options.model === 'opus')).toHaveLength(0);
  });
});

describe('a role the user added', () => {
  it('is taken by name and runs as its kind: a verify part is a guest that never writes, on its kind’s presets when no agent fills it', async () => {
    const { runtime, claude, results, delegate, childOf } = await world();
    const qa = await runtime.agentBook.addRole({ name: 'QA', kind: 'verify', about: 'Runs it and says what it saw' });
    const parent = await delegate({ brief: 'Try the sign-in form', role: 'qa' });
    await until(() => claude.starts.length === 2, 'the QA session');
    expect(results[0]!.isError).toBeFalsy();
    const rec = runtime.recordOf((await childOf(parent.id))!)!;
    expect(rec.guest).toEqual({ hostId: parent.id, role: qa.id, kind: 'verify', name: 'QA', writes: false });
    expect(claude.starts[1]!.prompt).toMatch(/^You are doing the QA part for the session/);

    const docs = await runtime.agentBook.addRole({ name: 'Docs', kind: 'build', about: '' });
    const second = await delegate({ brief: 'Write the guide', role: 'Docs' });
    await until(() => claude.starts.length === 4, 'the Docs session');
    const docsRec = runtime.recordOf((await childOf(second.id))!)!;
    expect(docsRec.guest).toMatchObject({ role: docs.id, kind: 'build', writes: true });
    expect(claude.starts[3]!.options).toMatchObject({ model: 'haiku', fast: true }); // Build's preset
  });

  it('is named in the refusal of a role there is not', async () => {
    const { runtime, results, delegate } = await world();
    await runtime.agentBook.addRole({ name: 'QA', kind: 'verify', about: '' });
    await delegate({ brief: 'x', role: 'marketing' });
    expect(results[0]!.text).toContain('Unknown role "marketing". The roles here are: Design (design), Build (build), Review (review), Orchestrator (build), QA (verify); or leave role out.');
  });
});
