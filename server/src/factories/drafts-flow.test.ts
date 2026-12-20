// A factory drafted by an agent, end to end through the real runtime and the scripted test agents (factories/drafts.ts):
// the drafting session starts with no project, read-only and on the Orchestrate presets, for Claude, Codex and OpenCode
// alike, and is told the one block; `factory_draft` is refused in any other session and for each part that does not
// check, and a new hand-over replaces the last; the turn's end makes it ready; approving applies the whole draft in one
// transaction (the factory, its role, agent, workflow and input together), and a factory changed meanwhile so the draft
// no longer applies is said plainly; Request changes goes to the same session; a turn without a draft says so; Discard
// archives the session; and a drafting session's mode never leaves read-only.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { DRAFT_EXAMPLE_WORKFLOW, DRAFTING_PURPOSE, draftKey, NO_DRAFT_NOTE, type DraftRecord } from '@kestrel/agent-contract/shared/factory-draft';
import { stampSet, type FieldValue } from '@kestrel/agent-contract/shared/arrangement';
import type { Agent } from '@kestrel/agent-contract/model';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from '../test-agent.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
import { FactoryHooks } from '../workflows/inputs/hooks-service.ts';
import { memoryHookSecrets } from '../workflows/inputs/hook-secrets.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import { linkComputers } from './test-link.ts';

/** A key-shaped value, put together so no key shape sits in the source (the public tree's check). */
const KEY = ['sk-ant-api03', 'abcdefghijklmnopqrstuvwxyz0123456789abcdefghijkl'].join('-');

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

const DESKTOP = 'example.org/team/desktop';
const IOS = 'example.org/team/ios';

const presets: WhoDoesWhat['presets'] = [
  { id: 'boss', name: 'Boss', agent: 'claude', model: 'claude-opus-5-5', effort: 'high', fast: false },
  { id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false },
  { id: 'open', name: 'Open', agent: 'opencode', model: 'm-1', effort: '', fast: false },
];
const PRESET_OF: Record<Agent, string> = { claude: 'boss', codex: 'astra', opencode: 'open' };
const whoFor = (agent: Agent): WhoDoesWhat => ({ presets, roles: { design: null, build: 'astra', review: null }, orchestrate: PRESET_OF[agent], orchestrators: [PRESET_OF[agent]], instruction: '' });

type Script = (turn: Turn) => Promise<unknown> | unknown;
type ToolText = { text: string; isError?: boolean };

const shopDraft = (over: Record<string, unknown> = {}) => ({
  title: 'Shop',
  name: 'Shop',
  purpose: 'The desktop app and its phone app.',
  projects: [DESKTOP, IOS],
  context: 'Keep changes small.',
  foreman_instructions: 'Phone things go to iOS.',
  roles: [{ name: 'QA', kind: 'verify', about: 'Tries the built app.' }],
  agents: [{ name: 'Shop Build', role: 'Build', scope: 'all', instructions: 'Write tests first.' }],
  workflows: [DRAFT_EXAMPLE_WORKFLOW],
  inputs: [{ name: 'Nightly', kind: 'schedule', schedule: { rule: 'FREQ=DAILY;BYHOUR=2;BYMINUTE=0', zone: 'UTC', from: '2026-12-13T02:00' }, text: 'Look over the day.', pin_workflow: 'Bug fix', pin_project: DESKTOP }],
  left_out: 'A milestone\'s tickets: no input reads a milestone.',
  ...over,
});

async function world(agent: Agent = 'claude') {
  const workspace = new Workspace(memoryPersistence());
  const fakes: Record<Agent, FakeAgents> = { claude: new FakeAgents(), codex: new FakeAgents(), opencode: new FakeAgents() };
  quiets.push(workspace, fakes.claude, fakes.codex, fakes.opencode);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-drafts-')));
  const runtime = new SessionRuntime(workspace, { claude: fakes.claude.adapter(), codex: fakes.codex.adapter(), opencode: fakes.opencode.adapter() }, dataDir, { titleWait: () => Promise.resolve() });
  await turnFactoriesOn(runtime);
  await runtime.registerProject(makeRepoWithOrigin('desktop'), 'Desktop');
  await runtime.registerProject(makeRepoWithOrigin('ios'), 'iOS');
  await runtime.whoDoesWhat.set(whoFor(agent));
  const said: ToolText[] = [];
  /** The drafting agent's turns: each does what `script` does, its tool's answers kept. */
  const drafter = (script: Script) => {
    fakes[agent].script = async (turn) => {
      const answer = await script(turn);
      if (answer) said.push(answer as ToolText);
    };
  };
  const record = async (session: string): Promise<DraftRecord> => (await runtime.factoryDrafts.list()).find((r) => r.session === session)!;
  const settled = (session: string) => quiet(async () => {
    const r = await record(session);
    return Boolean(r) && !r.working;
  }, 'the drafting turn ended');
  return { workspace, runtime, fakes, drafter, said, record, settled };
}

const handOver = (turn: Turn, args: Record<string, unknown>) => turn.options.tools.factoryDraft(args as never);

describe('a factory drafted by an agent', () => {
  for (const agent of ['claude', 'codex', 'opencode'] as const) {
    it(`starts its session with no project, read-only, on the Orchestrate preset, and tells it the block (${agent})`, async () => {
      const w = await world(agent);
      w.drafter((turn) => handOver(turn, shopDraft()));
      const { session } = await w.runtime.factoryDrafts.start('A factory for the shop and its phone app.', null);
      await w.settled(session);
      const s = (await w.workspace.state()).sessions.find((x) => x.id === session)!;
      expect(s).toMatchObject({ purpose: DRAFTING_PURPOSE, startedIn: null });
      const started = w.fakes[agent].starts[0]!.options;
      expect(started.permission).toBe('readonly');
      expect(started.instruction).toContain('You are drafting a factory for the person in Kestrel.');
      expect(started.instruction).toContain(`- Desktop: ${DESKTOP}`);
      expect(w.fakes[agent].starts[0]!.prompt).toContain('A factory for the shop and its phone app.');
      expect(await w.record(session)).toMatchObject({ state: 'ready', note: null, draft: { title: 'Shop' } });
      expect(w.said.every((t) => !t.isError)).toBe(true);
    });
  }

  it('makes a drafted incoming address through the by-hand service and discloses it only in the approval answer', async () => {
    const w = await world();
    const register = vi.fn(async () => {});
    w.runtime.factoryHooks = new FactoryHooks({
      factories: w.runtime.factories,
      link: { putHook: register, deleteHook: async () => {}, hooks: async () => [] },
      secrets: memoryHookSecrets(),
      address: async (hook, secret) => `https://connect.example.test/h/${hook}/${secret}`,
      limit: async () => null,
      keptOff: async () => null,
      workflowProject: async () => null,
    });
    w.drafter((turn) => handOver(turn, shopDraft({
      inputs: [{ name: 'Error tracker', kind: 'hook', dedupe: '/id', pin_workflow: 'Bug fix', pin_project: DESKTOP }],
    })));
    const { session } = await w.runtime.factoryDrafts.start('Give the shop an incoming error tracker address.', null);
    await w.settled(session);
    const applied = await w.runtime.factoryDrafts.approve(session);
    expect(applied.notes).toEqual([]);
    expect(applied.addresses).toEqual([{ name: 'Error tracker', address: expect.stringMatching(/^https:\/\/connect\.example\.test\/h\//) }]);
    expect(register).toHaveBeenCalledOnce();
    expect(await w.runtime.factories.inputs(applied.factory)).toMatchObject([{ name: 'Error tracker', spec: { kind: 'hook', dedupe: '/id' }, pin: { project: DESKTOP } }]);
    expect(JSON.stringify(await w.record(session))).not.toContain(applied.addresses[0]!.address);
    await expect(w.runtime.factoryDrafts.approve(session)).rejects.toThrow();
    expect(register).toHaveBeenCalledOnce();
  });

  it('refuses factory_draft in any other session', async () => {
    const w = await world();
    const agentSays: ToolText[] = [];
    w.fakes.claude.script = async (turn) => {
      agentSays.push(await handOver(turn, shopDraft()) as ToolText);
    };
    const project = (await w.workspace.state()).projects[0]!;
    await w.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Hello' });
    await quiet(() => agentSays.length === 1, 'the tool answered');
    expect(agentSays[0]).toMatchObject({ isError: true });
    expect(agentSays[0]!.text).toMatch(/only for a session drafting a factory/);
  });

  it('refuses each part that does not check, naming it, and a new hand-over replaces the last', async () => {
    const w = await world();
    const bad = [
      [{ name: 'The Nest' }, /The factory: /],
      [{ projects: ['example.org/team/elsewhere'] }, /The factory: .*no project of the account/],
      [{ roles: [{ name: 'Build', kind: 'build', about: '' }] }, /Role "Build": /],
      [{ agents: [{ name: 'X', role: 'Nobody', scope: 'all' }] }, /Agent "X": there is no role "Nobody"/],
      [{ agents: [{ name: 'X', role: 'Build', scope: 'example.org/team/elsewhere' }] }, /Agent "X": .* is not a project of the factory/],
      [{ workflows: [JSON.stringify({ name: 'Broken', start: 'nowhere', stages: {} })] }, /Workflow "Broken": /],
      [{ inputs: [{ name: 'Nightly', kind: 'schedule', schedule: { rule: 'nonsense', zone: 'UTC', from: '2026-12-13T02:00' }, text: 'x' }] }, /Input "Nightly": /],
      [{ context: `The key is ${KEY}` }, /secret|key/i],
    ] as const;
    let i = 0;
    w.drafter((turn) => (i < bad.length ? handOver(turn, shopDraft(bad[i++]![0] as Record<string, unknown>)) : handOver(turn, shopDraft({ title: 'Shop, second' }))));
    const { session } = await w.runtime.factoryDrafts.start('A shop factory.', null);
    await w.settled(session);
    expect((await w.record(session)).note).toBe(NO_DRAFT_NOTE);
    expect(w.said[0]!.isError).toBe(true);
    expect(w.said[0]!.text).toMatch(bad[0][1]);
    for (let n = 1; n < bad.length; n++) {
      await w.runtime.factoryDrafts.again(session);
      await w.settled(session);
      expect(w.said[n]).toMatchObject({ isError: true });
      expect(w.said[n]!.text).toMatch(bad[n]![1]);
    }
    await w.runtime.factoryDrafts.again(session);
    await w.settled(session);
    expect(w.said.at(-1)!.isError).toBeFalsy();
    w.drafter((turn) => handOver(turn, shopDraft({ title: 'Shop, third', name: 'Shop three' })));
    await w.runtime.factoryDrafts.revise(session, 'Call it Shop three.');
    expect((await w.record(session)).state).toBe('revising');
    await w.settled(session);
    expect(await w.record(session)).toMatchObject({ state: 'ready', draft: { title: 'Shop, third', factory: { name: 'Shop three' } } });
    expect(w.fakes.claude.starts).toHaveLength(1);
  });

  it('applies the whole draft in one transaction on approval', async () => {
    const w = await world();
    w.drafter((turn) => handOver(turn, shopDraft()));
    const { session } = await w.runtime.factoryDrafts.start('A shop factory.', null);
    await w.settled(session);
    const applied = await w.runtime.factoryDrafts.approve(session);
    const whole = await w.runtime.factories.factory(applied.factory);
    expect(whole).toMatchObject({ name: 'Shop', purpose: 'The desktop app and its phone app.', projects: [DESKTOP, IOS], context: 'Keep changes small.' });
    expect(whole.foreman.instructions).toBe('Phone things go to iOS.');
    const roles = (await w.runtime.agentBook.view()).roles;
    expect(roles.some((r) => r.name === 'QA' && r.kind === 'verify')).toBe(true);
    const agents = (await w.runtime.agentBook.view()).agents.filter((a) => a.def.factory === applied.factory);
    expect(agents.map((a) => a.def.name)).toEqual(['Shop Build']);
    const workflows = (await w.runtime.workflows.view()).workflows.filter((x) => x.factory === applied.factory);
    expect(workflows.map((x) => x.def.name)).toEqual(['Bug fix']);
    const inputs = await w.runtime.factories.inputs(applied.factory);
    expect(inputs).toMatchObject([{ name: 'Nightly', pin: { workflow: workflows[0]!.id, project: DESKTOP } }]);
    expect(await w.record(session)).toMatchObject({ state: 'applied', applied: applied.factory });
    await expect(w.runtime.factoryDrafts.approve(session)).rejects.toThrow('approved already');
  });

  it('writes nothing when one part fails as it is applied', async () => {
    const w = await world();
    w.drafter((turn) => handOver(turn, shopDraft()));
    const { session } = await w.runtime.factoryDrafts.start('A shop factory.', null);
    await w.settled(session);
    // The name is taken between the draft and the approval: refused, and no role, agent or workflow is left behind.
    await w.runtime.factories.create({ name: 'Shop', projects: [DESKTOP] });
    await expect(w.runtime.factoryDrafts.approve(session)).rejects.toThrow(/The draft no longer applies: The factory: there is already a factory called "Shop"/);
    expect((await w.runtime.agentBook.view()).roles.some((r) => r.name === 'QA')).toBe(false);
    expect((await w.runtime.agentBook.view()).agents).toEqual([]);
    expect((await w.runtime.workflows.view()).workflows.filter((x) => !x.builtIn)).toEqual([]);
    expect((await w.record(session)).state).toBe('ready');
  });

  it('says plainly when the factory changed meanwhile and the change no longer applies', async () => {
    const w = await world();
    const { id } = await w.runtime.factories.create({ name: 'Shop', projects: [DESKTOP, IOS] });
    await w.runtime.workflows.save(null, JSON.stringify({ name: 'Ship', start: 'build', stages: { build: { does: { role: 'build' }, prompt: 'Build it.', to: [{ stage: 'end' }] } } }), id);
    w.drafter((turn) => handOver(turn, { title: 'Drop Ship', remove_workflows: ['Ship'] }));
    const { session } = await w.runtime.factoryDrafts.start('Remove the Ship workflow.', id);
    await w.settled(session);
    expect(w.fakes.claude.starts[0]!.options.instruction).toContain('You are changing the factory Shop.');
    const ship = (await w.runtime.workflows.view()).workflows.find((x) => x.def.name === 'Ship')!;
    await w.runtime.workflows.delete(ship.id);
    await w.runtime.factories.change(id, { purpose: 'Changed by hand.' });
    await expect(w.runtime.factoryDrafts.approve(session)).rejects.toThrow(/Shop changed since the draft was made, and the draft no longer applies: Remove workflow "Ship": it is not workflow of Shop/);
  });

  it('applies a change to a factory: only what it adds, changes and removes', async () => {
    const w = await world();
    const { id } = await w.runtime.factories.create({ name: 'Shop', purpose: 'Before.', projects: [DESKTOP] });
    w.drafter((turn) => handOver(turn, { title: 'Add iOS', projects: [DESKTOP, IOS], agents: [{ name: 'iOS Build', role: 'Build', scope: IOS, instructions: 'Use the simulator.' }] }));
    const { session } = await w.runtime.factoryDrafts.start('Add the iOS project with its own builder.', id);
    await w.settled(session);
    await w.runtime.factoryDrafts.approve(session);
    const whole = await w.runtime.factories.factory(id);
    expect(whole).toMatchObject({ name: 'Shop', purpose: 'Before.', projects: [DESKTOP, IOS] });
    expect((await w.runtime.agentBook.view()).agents.map((a) => [a.def.name, a.def.scope])).toEqual([['iOS Build', IOS]]);
  });

  it('says when a turn ends without a draft, and Discard archives the session', async () => {
    const w = await world();
    w.drafter(() => undefined);
    const { session } = await w.runtime.factoryDrafts.start('A shop factory.', null);
    await w.settled(session);
    expect(await w.record(session)).toMatchObject({ state: 'drafting', note: NO_DRAFT_NOTE, draft: null });
    await expect(w.runtime.factoryDrafts.approve(session)).rejects.toThrow('There is no draft to approve yet.');
    await w.runtime.factoryDrafts.discard(session);
    expect((await w.record(session)).state).toBe('discarded');
    await quiet(async () => (await w.workspace.state()).archived.sessions.some((s) => s.id === session), 'archived');
    await expect(w.runtime.factoryDrafts.revise(session, 'More')).rejects.toThrow('This draft was discarded.');
  });

  // Matt, 2026-12-20: no operation is only for the computer that holds the item. Another computer of the account shows
  // the draft (its record travels) and approves, revises, asks again and discards it as here, through the funnel
  // (`factory.draft`) to the computer the draft's session runs on, which refuses a draft that is not its own.
  describe('from another computer of the account', () => {
    async function pair() {
      const desk = await world();
      const other = await world();
      const link = linkComputers({ runtime: desk.runtime, id: 'desk-a', name: 'Desk A' }, { runtime: other.runtime, id: 'desk-b', name: 'Desk B' });
      /** The record as it reaches the other computer: the same fields, kept in its own book. */
      const travel = async (session: string) => {
        const r = await desk.record(session);
        await other.workspace.factoryDrafts.change((book, now) => ({ book: stampSet(book, { [draftKey(session)]: JSON.stringify(r) as FieldValue }, now), answer: undefined }));
      };
      desk.drafter((turn) => handOver(turn, shopDraft()));
      const { session } = await desk.runtime.factoryDrafts.start('A shop factory.', null);
      await desk.settled(session);
      await travel(session);
      return { desk, other, link, session };
    }

    it('revises and approves a draft whose session runs there, done there', async () => {
      const { desk, other, link, session } = await pair();
      await other.runtime.held.perform('factory.draft', { session, action: 'revise', note: 'Call it Store.' });
      expect(link.asked).toEqual([{ from: 'desk-b', to: 'desk-a', op: 'factory.draft', args: { session, action: 'revise', note: 'Call it Store.' } }]);
      expect(desk.fakes.claude.turns.at(-1)?.text).toContain('Call it Store.');
      await desk.settled(session);
      const applied = await other.runtime.held.perform('factory.draft', { session, action: 'approve' }) as { factory: string };
      expect((await desk.runtime.factories.factory(applied.factory)).name).toBe('Shop');
      expect((await desk.record(session)).state).toBe('applied');
    });

    it('discards it there, and the computer asked refuses a draft that is not its own', async () => {
      const { desk, other, session } = await pair();
      await other.runtime.held.perform('factory.draft', { session, action: 'discard' });
      expect((await desk.record(session)).state).toBe('discarded');
      await expect(other.runtime.held.receive('factory.draft', { session, action: 'discard' }, 'desk-a')).rejects.toThrow('not on this computer');
    });

    it('says so when the computer that holds it cannot be reached, and nothing changes', async () => {
      const { desk, other, link, session } = await pair();
      link.offline.add('desk-a');
      await expect(other.runtime.held.perform('factory.draft', { session, action: 'discard' })).rejects.toThrow('Desk A is offline.');
      other.runtime.elsewhere = null;
      await expect(other.runtime.held.perform('factory.draft', { session, action: 'discard' })).rejects.toThrow(/not connected to the account/);
      expect((await desk.record(session)).state).toBe('ready');
    });
  });

  it('refuses The Nest, an empty request and one with a secret, and says why no agent can draft', async () => {
    const w = await world();
    await expect(w.runtime.factoryDrafts.start('  ', null)).rejects.toThrow('Say what the factory should do.');
    await expect(w.runtime.factoryDrafts.start(`Use ${KEY}`, null)).rejects.toThrow(/secret/);
    await expect(w.runtime.factoryDrafts.start('Change it', 'nest')).rejects.toThrow(/The Nest/);
    await w.runtime.whoDoesWhat.set({ ...whoFor('claude'), orchestrate: null, orchestrators: [] });
    await expect(w.runtime.factoryDrafts.start('A shop factory.', null)).rejects.toThrow(/No agent is set to draft/);
  });

  it("keeps a drafting session read-only whatever a message's settings ask", async () => {
    const w = await world();
    w.drafter((turn) => handOver(turn, shopDraft()));
    const { session } = await w.runtime.factoryDrafts.start('A shop factory.', null);
    await w.settled(session);
    w.drafter(() => undefined);
    await w.runtime.reply(session, 'One more thing.', { permission: 'bypass' });
    await quiet(() => w.fakes.claude.turns.length >= 2, 'the next turn');
    expect(await w.runtime.permissionOf(session)).toBe('readonly');
  });
});
