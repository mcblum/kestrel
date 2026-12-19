// "Enable factories" (Settings → Experimental; shared/factories-switch.ts): the rule, how it travels, the refusal of
// switching it off while runs are under way, and each gate with it off and on, through a real runtime.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suggestionsIn } from '@kestrel/agent-contract/shared/suggestions';
import { describe, expect, it, vi } from 'vitest';
import { AgentsBook } from './agent-book/book.ts';
import { agentsRoute } from './agent-book/routes.ts';
import { AgentsService } from './agent-book/service.ts';
import { expectedTools } from '@kestrel/provider-opencode/adapter/started';
import { kestrelToolsCheck, kestrelToolName } from '@kestrel/provider-claude/adapter/map';
import { standingInstruction } from '@kestrel/agent-host/agents/instruction';
import { KESTREL_TOOLS } from '@kestrel/agent-contract';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { bookWithFactories, factoriesOn, kept, travelling } from '@kestrel/agent-contract/shared/account-agents';
import { mergeFields } from '@kestrel/agent-contract/shared/arrangement';
import { FACTORIES_OFF, FACTORY_TOOLS, runsKeepingItOn, switchOffRefusal, toolsOffWhen } from '@kestrel/agent-host/shared/factories-switch';
import { INPUTS_OFF } from '@kestrel/agent-contract/shared/workflow-input';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { FakeAgents, until } from './test-agent.ts';
import { turnFactoriesOn } from './test-factories.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

describe('the rule', () => {
  it('is off for a book that never had the field, and says what was set', () => {
    expect(factoriesOn({})).toBe(false);
    const on = bookWithFactories({}, true, 5);
    expect(factoriesOn(on)).toBe(true);
    expect(factoriesOn(bookWithFactories(on, false, 6))).toBe(false);
    // Setting it to what it is changes nothing.
    expect(bookWithFactories(on, true, 7)).toBe(on);
  });

  it('travels with the agents\' book and is merged per field, the later winning', () => {
    const here = bookWithFactories({}, true, 10);
    expect(factoriesOn(travelling(kept(here), { keptOff: [], me: 'm1' }))).toBe(true);
    const there = bookWithFactories({}, false, 20);
    expect(factoriesOn(mergeFields([here, there]))).toBe(false);
    expect(factoriesOn(mergeFields([bookWithFactories({}, true, 30), there]))).toBe(true);
  });

  it('words the refusal of switching off, naming the runs, and counts only the account\'s workflows under way', () => {
    expect(switchOffRefusal([])).toBeNull();
    expect(switchOffRefusal([{ workflowName: 'Bug report' }])).toBe('Factories cannot be switched off while a run is under way: "Bug report". Stop it or let it finish first; nothing is deleted when it is off.');
    expect(switchOffRefusal([1, 2, 3, 4].map((n) => ({ workflowName: `W${n}` })))).toContain('"W1", "W2", "W3" and 1 more');
    const runs = [
      { state: 'running', workflow: { id: 'a' } }, { state: 'waiting', workflow: { id: 'b' } }, { state: 'paused', workflow: { id: 'c' } },
      { state: 'ended', workflow: { id: 'd' } }, { state: 'stopped', workflow: { id: 'e' } }, { state: 'running', workflow: { id: 'pull-request' } },
    ];
    expect(runsKeepingItOn(runs, (id) => id === 'pull-request').map((r) => r.workflow.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('the switch on the agents\' book', () => {
  it('saves on and off, refuses off while runs are under way, and keeps project roles writable while off', async () => {
    const service = new AgentsService(new AgentsBook(memoryPersistence()));
    const call = (path: string, method: string, body: Record<string, unknown> = {}, running?: () => Promise<string | null>) => agentsRoute(path.split('/'), method, async () => body, service, async () => [], running);
    expect(service.switch.on).toBe(false);
    expect((await call('api/agent-book', 'GET'))?.body).toMatchObject({ factories: false });
    await expect(call('api/agent-book', 'POST', { def: {}, text: '' })).rejects.toThrow(FACTORIES_OFF);
    expect(await call('api/agent-roles', 'POST', { name: 'QA', kind: 'verify' })).toMatchObject({ status: 201 });
    expect((await call('api/agent-book/factories', 'PUT', { on: true }))?.body).toEqual({ factories: true });
    expect(service.switch.on).toBe(true);
    expect((await call('api/agent-book', 'GET'))?.body).toMatchObject({ factories: true });
    await expect(call('api/agent-book/factories', 'PUT', { on: false }, async () => 'Factories cannot be switched off while a run is under way: "x".')).rejects.toThrow('a run is under way');
    expect(service.switch.on).toBe(true);
    await expect(call('api/agent-book/factories', 'PUT', { on: 'yes' })).rejects.toThrow('Say on (true) or off (false).');
    expect((await call('api/agent-book/factories', 'PUT', { on: false }))?.body).toEqual({ factories: false });
    expect(service.switch.on).toBe(false);
  });
});

describe('what an agent is told and given', () => {
  it('leaves Factories\' tools out of the instruction and the list, and does not count them missing', () => {
    const base = { toolName: kestrelToolName, projects: [], workspace: { kind: 'worktree' as const, branch: 'b' } };
    const on = standingInstruction(base);
    const off = standingInstruction({ ...base, factoriesOff: true });
    for (const entry of ['factory_list', 'workflow_start', 'store_list']) expect(on).toContain(kestrelToolName(entry));
    for (const tool of FACTORY_TOOLS) {
      expect(off).not.toContain(`\`${kestrelToolName(tool)}\``);
    }
    expect(off).toContain(`\`${kestrelToolName('delegate')}\``);
    const omitted = toolsOffWhen(false);
    const served = KESTREL_TOOLS.filter((t) => !omitted.includes(t)).map(kestrelToolName);
    expect(kestrelToolsCheck({ type: 'system', mcp_servers: [{ name: 'kestrel', status: 'connected' }], tools: served }, omitted)).toEqual({ status: 'connected', missing: [] });
    expect(kestrelToolsCheck({ type: 'system', mcp_servers: [{ name: 'kestrel', status: 'connected' }], tools: served }).status).toBe('missing');
    expect(expectedTools({ permission: 'auto', omitTools: omitted })).not.toContain('workflow_start');
    expect(toolsOffWhen(true)).toEqual([]);
  });
});

const REPO = 'example.org/team/app';
const who: WhoDoesWhat = {
  presets: [
    { id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false },
    { id: 'quick', name: 'Quick', agent: 'claude', model: 'haiku', effort: '', fast: true },
  ],
  roles: { design: 'astra', build: 'quick', review: null },
  instruction: '',
};

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-switch-'))));
  const repo = makeRepo();
  execFileSync('git', ['remote', 'add', 'origin', 'git@example.org:team/app.git'], { cwd: repo, stdio: 'ignore' });
  const project = await runtime.registerProject(repo, 'app');
  await runtime.whoDoesWhat.set(who);
  const results: { text: string; isError?: boolean }[] = [];
  const delegate = async (task: { brief: string; role?: string }, provider: 'claude' | 'codex' | 'opencode' = 'claude', target = 'app') => {
    const fake = { claude, codex, opencode }[provider];
    const previous = fake.script;
    fake.script = async (turn) => {
      if (turn.text === 'go') results.push(await turn.options.tools.delegate({ tasks: [{ project: target, ...task }] }));
      else await previous?.(turn);
    };
    const before = results.length;
    const session = await runtime.start({ agent: provider, projectId: project.id, prompt: 'go', permission: 'auto' });
    await until(() => results.length > before, 'the delegate call');
    return session;
  };
  return { workspace, claude, codex, opencode, runtime, project, results, delegate };
}

describe('with Factories off, through the runtime', () => {
  it.each(['claude', 'codex', 'opencode'] as const)('proposes and runs a project agent from %s', async (provider) => {
    const world0 = await world();
    const { runtime, project, delegate, workspace, codex } = world0;
    const fake = world0[provider];
    let result: { text: string; isError?: boolean } | undefined;
    fake.script = async (turn) => {
      if (turn.text === 'propose') result = await turn.options.tools.agentPropose({
        name: 'Project Design', role: 'design', notes: 'a.txt', instructions: 'Read docs/patterns.md first.',
      });
    };
    const lead = await runtime.start({ agent: provider, projectId: project.id, prompt: 'propose', permission: 'auto' });
    await until(() => result !== undefined, 'a project agent proposal');
    expect(result?.isError).toBeFalsy();
    const card = suggestionsIn(runtime.recordOf(lead.id)?.messages ?? []).find((item) => item.kind === 'agent-proposal');
    expect(card?.payload.proposal).toMatchObject({ factory: null, scope: REPO, notes: 'a.txt', notesPath: 'a.txt', notesExists: true });
    await runtime.suggestions.answer(lead.id, card!.id, 'save');
    expect((await runtime.agentBook.inUse()).agents[0]?.def).toMatchObject({ factory: null, scope: REPO, notes: 'a.txt' });
    let lesson: { text: string; isError?: boolean } | undefined;
    let list: string | undefined;
    let read: string | undefined;
    codex.script = async (turn) => {
      if (turn.text.includes('Draw a button') && turn.options.instruction.includes('You are run as the agent "Project Design"')) {
        list = (await turn.options.tools.agentList()).text;
        read = (await turn.options.tools.agentRead({ agent: 'Project Design' })).text;
        lesson = await turn.options.tools.agentLearn({ lesson: 'Use the shared button.', taught_by: 'finding', what: 'Review found an unshared button.' });
      }
    };
    await delegate({ brief: 'Draw a button', role: 'design' }, provider);
    await until(() => world0.codex.starts.some((start) => start.options.instruction.includes('You are run as the agent "Project Design"')), 'the project design handoff');
    const id = (await runtime.agentBook.inUse()).agents[0]!.id;
    await until(async () => (await workspace.agentParts.list()).some((part) => part.agent === id && part.done), 'the project agent part counted');
    expect((await runtime.agentBook.view()).scorecards[id]).toMatchObject({ started: true, versions: [{ version: 1, parts: 1 }] });
    expect(JSON.parse(list!)).toMatchObject({ agents: [{ id, owner: REPO }] });
    expect(JSON.parse(read!)).toMatchObject({ id, owner: REPO, instructions: 'Read docs/patterns.md first.' });
    await runtime.agentNotes.run();
    expect((await runtime.agentBook.view()).notes[id]).toEqual([expect.objectContaining({ path: 'a.txt', state: 'yes' })]);
    expect(lesson?.isError, lesson?.text).toBeFalsy();
    expect((await runtime.agentBook.agent(id)).lessons).toEqual(expect.arrayContaining([expect.objectContaining({ text: 'Use the shared button.' })]));
  });

  it('hands off work to a computer-local agent for a folder without a remote', async () => {
    const { runtime, claude, delegate } = await world();
    const folder = await runtime.registerProject(mkdtempSync(join(tmpdir(), 'kestrel-local-agent-')), 'Folder');
    const { id } = await runtime.agentBook.create({
      def: { name: 'Local Design', role: 'design', factory: null, scope: `local:${folder.id}`, runner: { agent: 'claude', model: 'opus', effort: '' }, fallbacks: [], servers: [], done: '', run: null },
      text: 'Use the local templates.',
    });
    await delegate({ brief: 'Draw in the folder', role: 'design' }, 'claude', 'Folder');
    await until(() => claude.starts.some((start) => start.options.instruction.includes('You are run as the agent "Local Design"')), 'the local design handoff');
    expect((await runtime.agentBook.inUse()).agents[0]?.id).toBe(id);
  });

  it('gives a session none of its tools or lines, keeps added roles but leaves out factory agents, starts no run and takes no input; on, all of it comes back', async () => {
    const { runtime, claude, codex, results, delegate } = await world();
    // Made while it was on: an agent filling Design for the project, and a role of the user's own.
    await turnFactoriesOn(runtime);
    await runtime.factories.create({ name: 'App', projects: [REPO] });
    await runtime.agentBook.create({ def: { name: 'App Design', role: 'design', scope: 'all', runner: { agent: 'claude', model: 'opus', effort: 'high' }, fallbacks: [], servers: [], done: '', run: null }, text: 'Draw first.' });
    await runtime.agentBook.addRole({ name: 'Docs', kind: 'build', about: '' });
    await runtime.agentBook.setFactories(false);
    expect(runtime.agentBook.switch.on).toBe(false);

    // A session started now: none of Factories' tools, none of its lines.
    await delegate({ brief: 'Restyle the inputs', role: 'design' });
    const lead = claude.starts[0]!.options;
    expect(lead.omitTools).toEqual(FACTORY_TOOLS);
    expect(lead.instruction).not.toContain('workflow_start');
    expect(lead.instruction).not.toContain('Factories: this project is in');
    expect(lead.instruction).toContain('Docs');
    // Design goes to Who does what's preset, as before factories, not the agent.
    await until(() => codex.starts.length === 1, 'the design session on its preset');
    expect(results[0]!.isError).toBeFalsy();
    expect(codex.starts[0]!.options).toMatchObject({ model: 'gpt-6.2-astra' });
    // A role the user added uses its kind's preset.
    await delegate({ brief: 'Write it up', role: 'Docs' });
    expect(results[1]!.isError).toBeFalsy();
    // No run starts, nothing is taken, and the tools refuse.
    await expect(runtime.workflowRunner.start('anything', 'x', '')).rejects.toThrow(FACTORIES_OFF);
    expect(await runtime.workflows.switches()).toEqual(INPUTS_OFF);
    expect(runtime.omittedTools('auto')).toEqual(FACTORY_TOOLS);
    expect(await runtime.factoriesSwitchOffRefusal()).toBeNull();

    // On again: everything made is still there and applies.
    await turnFactoriesOn(runtime);
    await delegate({ brief: 'Restyle the inputs again', role: 'design' });
    const later = claude.starts.find((s, i) => i > 0 && s.prompt.includes('Restyle the inputs again'));
    expect(later?.options.instruction ?? '').toContain('You are run as the agent "App Design"');
    expect(claude.starts.at(-2)!.options.omitTools ?? []).toEqual([]);
    expect(runtime.omittedTools('auto')).toEqual([]);
  });
});
