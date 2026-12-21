// A role or agent stage's "Runs on" preset through the real runtime (the user's decision, 2026-12-20; Factories design,
// section 15, "A stage's Runs on preset"): the stage's session runs on that preset when it can, with the agent's or
// role's instructions as they are, and the run's stage record says the model it ran on; when the preset cannot run (gone,
// its agent not connected) the stage runs as it does without one; with none, nothing changes.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent } from '@kestrel/agent-contract/model';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from '../test-agent.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import { Workspace } from '../workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

const who: WhoDoesWhat = {
  presets: [
    { id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false },
    { id: 'sonnet', name: 'Sonnet', agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium', fast: false },
    { id: 'oc', name: 'OpenCode one', agent: 'opencode', model: 'oc-1', effort: '', fast: false },
  ],
  roles: { design: null, build: 'astra', review: null },
  instruction: '',
};

/** A world with the agents given connected (all three when left out). */
async function world(connected: readonly Agent[] = ['claude', 'codex', 'opencode']) {
  const workspace = new Workspace(memoryPersistence());
  const fakes = { claude: new FakeAgents(), codex: new FakeAgents(), opencode: new FakeAgents() };
  quiets.push(workspace, fakes.claude, fakes.codex, fakes.opencode);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-stage-preset-')));
  const adapters = Object.fromEntries(connected.map((agent) => [agent, fakes[agent].adapter()]));
  const runtime = new SessionRuntime(workspace, adapters, dataDir, {});
  await turnFactoriesOn(runtime);
  const project = await runtime.registerProject(makeRepoWithOrigin('app'), 'app');
  await runtime.factories.create({ name: 'App', projects: ['example.org/team/app'] });
  await runtime.whoDoesWhat.set(who);
  // An agent of the book whose own runner is OpenCode, with Codex as its fallback.
  // A role of its own, so the Build role stays with its preset for the role stages.
  const coastal = await runtime.agentBook.addRole({ name: 'Coastal', kind: 'build', about: 'Builds on the coast' });
  await runtime.agentBook.create({ def: { name: 'Coastal builder', role: coastal.id, scope: 'all', runner: { agent: 'opencode', model: 'oc-1', effort: '' }, fallbacks: [{ agent: 'codex', model: 'gpt-6.2-astra', effort: 'high' }], servers: [], done: '', run: null }, text: 'Build carefully.' });
  const reports = async (turn: Turn) => {
    if (turn.text.includes('Do the part.')) await turn.options.tools.stageReport({ outcome: 'done', to: 'end', headline: 'Done', summary: 'Done.' });
  };
  for (const agent of connected) fakes[agent].script = reports;
  const lead = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Lead the work', permission: 'auto', byUser: true });
  await fakes.claude.settled();
  await runtime.idle(lead.id);
  const runOnce = async (stage: Record<string, unknown>, beforeStart?: () => Promise<unknown>) => {
    await runtime.workflows.save(null, { name: 'One stage', start: 'part', stages: { part: { prompt: 'Do the part.', to: [{ stage: 'end' }], ...stage } } });
    await beforeStart?.();
    await runtime.workflowRunner.start('One stage', lead.id, 'Do the part.');
    await quiet(async () => ['ended', 'stopped'].includes((await runtime.workflows.view()).runs[0]!.state), 'the run finished');
    const run = (await runtime.workflows.view()).runs[0]!;
    const session = run.stages.part!.session!;
    return { run, agent: (await workspace.state()).sessions.find((s) => s.id === session)!.agent, ran: run.stages.part!.ran };
  };
  return { runtime, runOnce };
}

describe('a stage\'s Runs on preset', () => {
  it('runs a role stage on the preset rather than the role\'s, and its record says the model it ran on', async () => {
    const w = await world();
    const { run, agent, ran } = await w.runOnce({ does: { role: 'build' }, preset: 'sonnet' });
    expect(run.state).toBe('ended');
    expect(agent).toBe('claude');
    expect(ran).toMatchObject({ agent: 'claude', model: 'claude-sonnet-5-5' });
  });

  it('runs an agent stage on the preset, keeping the agent as the one that runs it', async () => {
    const w = await world();
    const { run, agent, ran } = await w.runOnce({ does: { agent: 'Coastal builder' }, preset: 'astra' });
    expect(run.state).toBe('ended');
    expect(agent).toBe('codex');
    expect(ran).toMatchObject({ agent: 'codex', model: 'gpt-6.2-astra' });
    const session = (await w.runtime.workflows.view()).runs[0]!.stages.part!.session!;
    expect(w.runtime.recordOf(session)?.roleRun?.agent?.id).toBe((await w.runtime.agentBook.view()).agents.find((a) => a.def.name === 'Coastal builder')!.id);
  });

  it('runs as it would without the preset when its agent is not connected', async () => {
    const w = await world(['claude', 'codex']);
    const { run, agent, ran } = await w.runOnce({ does: { role: 'build' }, preset: 'oc' });
    expect(run.state).toBe('ended');
    expect(agent).toBe('codex');
    expect(ran).toMatchObject({ agent: 'codex', model: 'gpt-6.2-astra' });
  });

  it('runs on the agent\'s own fallbacks when the preset is gone from Who does what', async () => {
    const w = await world(['claude', 'codex']);
    // Taken out after the definition was saved naming it: the run looks for it and runs without it.
    const { run, agent } = await w.runOnce({ does: { agent: 'Coastal builder' }, preset: 'sonnet' }, () => w.runtime.whoDoesWhat.set({ ...who, presets: who.presets.filter((p) => p.id !== 'sonnet') }));
    expect(run.state).toBe('ended');
    expect(agent).toBe('codex');
  });

  it('with no preset, a role stage runs on the role\'s preset as before', async () => {
    const w = await world();
    const { agent, ran } = await w.runOnce({ does: { role: 'build' } });
    expect(agent).toBe('codex');
    expect(ran).toMatchObject({ agent: 'codex', model: 'gpt-6.2-astra' });
  });
});
