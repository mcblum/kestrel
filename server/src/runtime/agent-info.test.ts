// The models an agent offers (runtime/agent-info.ts): an answer that lists nothing is not kept.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { modelLabel, modelNotListed, offeredModels, rowIdFor, type ModelList, type ModelOption } from '@kestrel/agent-contract';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { AVAILABILITY_TTL_MS, MODELS_TTL_MS } from './agent-info.ts';
import { FakeAgents, quiesce } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';

const DEFAULT_ONLY: ModelOption[] = [{ id: '', label: 'Default' }];
const LISTED: ModelOption[] = [...DEFAULT_ONLY, { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }];

function world(answers: ModelOption[][]) {
  let asked = 0;
  const codex = { ...new FakeAgents().adapter(), availability: async () => ({ available: true as const }), models: async () => ({ models: answers[Math.min(asked++, answers.length - 1)]!, fromSdk: true }) };
  const clock = { at: 1_000_000 };
  const runtime = new SessionRuntime(new Workspace(memoryPersistence()), { codex }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-agent-info-'))), { now: () => clock.at });
  return { runtime, asked: () => asked, clock };
}

describe('the models an agent offers', () => {
  it('keeps availability and model discovery usable while turns are held for restart', async () => {
    const { runtime } = world([LISTED]);
    const availability = await runtime.agentAvailability();
    const release = runtime.holdForRestart();
    try {
      expect(await runtime.agentAvailability()).toEqual(availability);
      expect((await runtime.models('codex')).models).toEqual(LISTED);
      expect((await runtime.start({ agent: 'codex', projectId: null, prompt: 'Start' })).state).toBe('running');
      expect(runtime.heldTurns.starting().size).toBe(1);
    } finally {
      release();
    }
  });

  it('keeps the last availability while the CLI is being replaced and defers its model probe', async () => {
    const { runtime, asked } = world([LISTED]);
    const availability = await runtime.agentAvailability();
    const release = runtime.holdForCliInstall('codex');
    expect(release).toBeTypeOf('function');
    try {
      expect(await runtime.agentAvailability()).toEqual(availability);
      await expect(runtime.models('codex')).rejects.toThrow(/installing/i);
      expect(asked()).toBe(0);
    } finally {
      release?.();
    }
  });

  it('asks again after an answer with only the Default entry, and says the agent has not listed its models', async () => {
    const { runtime, asked } = world([DEFAULT_ONLY, LISTED]);
    // The listing failed or came back empty: one option, and not an answer to hold on to.
    expect(await runtime.models('codex')).toEqual({ models: DEFAULT_ONLY, fromSdk: false });
    expect(await runtime.models('codex')).toEqual({ models: LISTED, fromSdk: true });
    expect(asked()).toBe(2);
  });

  it('keeps a real list for a while without asking the agent again, then asks: a changed sign-in shows without a restart', async () => {
    const CHANGED: ModelOption[] = [...DEFAULT_ONLY, { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' }];
    const { runtime, asked, clock } = world([LISTED, CHANGED]);
    expect((await runtime.models('codex')).models).toEqual(LISTED);
    expect((await runtime.models('codex')).models).toEqual(LISTED);
    expect(asked()).toBe(1);
    clock.at += MODELS_TTL_MS;
    expect((await runtime.models('codex')).models).toEqual(CHANGED);
    expect(asked()).toBe(2);
  });

  it('keeps the last real list when the agent later cannot list its models', async () => {
    const { runtime, clock } = world([LISTED, DEFAULT_ONLY]);
    await runtime.models('codex');
    clock.at += MODELS_TTL_MS;
    expect(await runtime.models('codex')).toEqual({ models: LISTED, fromSdk: true });
  });

  it('tells when an agent answers differently, and only then (what a computer offers is written again)', async () => {
    const CHANGED: ModelOption[] = [...DEFAULT_ONLY, { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' }];
    const { runtime, clock } = world([LISTED, LISTED, CHANGED]);
    let told = 0;
    runtime.onAgentsChange(() => told++);
    await runtime.models('codex');
    await runtime.agentAvailability();
    await runtime.agentAvailability();
    clock.at += MODELS_TTL_MS;
    await runtime.models('codex');
    expect(told).toBe(0);
    clock.at += MODELS_TTL_MS;
    await runtime.models('codex');
    expect(told).toBe(1);
  });
});

describe('a model the agent no longer lists', () => {
  const at = (id: string, label: string, resolves: string): ModelOption => ({ id, label, resolves, efforts: ['low', 'high'] });
  // The reported case: Claude Code listed `fable`, then only the full id.
  const BEFORE: ModelOption[] = [...DEFAULT_ONLY, at('opus', 'Opus 5.5', 'claude-opus-5-5'), at('fable', 'Fable 5.2', 'claude-fable-5-2')];
  const AFTER: ModelOption[] = [...DEFAULT_ONLY, at('opus', 'Opus 5.6', 'claude-opus-5-6'), at('claude-fable-5-2', 'Fable 5.2', 'claude-fable-5-2')];

  function start(db: ReturnType<typeof memoryPersistence>, answers: Partial<ModelList>[]) {
    let asked = 0;
    const agents = new FakeAgents();
    const claude = { ...agents.adapter(), availability: async () => ({ available: true as const }), models: async (): Promise<ModelList> => ({ models: DEFAULT_ONLY, fromSdk: true, ...answers[Math.min(asked++, answers.length - 1)] }) };
    const clock = { at: 1_000_000 };
    const workspace = new Workspace(db);
    const runtime = new SessionRuntime(workspace, { claude }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-former-'))), { now: () => clock.at });
    return { runtime, agents, clock, workspace };
  }

  it('keeps its name and its row across a restart with an updated agent, and the agent\'s own list stays its own', async () => {
    const db = memoryPersistence();
    await start(db, [{ models: BEFORE }]).runtime.capabilities('claude');
    const { runtime } = start(db, [{ models: AFTER }]);
    const { models, fromSdk } = await runtime.capabilities('claude');
    expect(modelLabel(models, 'fable', fromSdk)).toBe('Fable 5.2');
    expect(rowIdFor(models, 'fable')).toBe('claude-fable-5-2');
    expect(runtime.modelName('claude', 'fable')).toBe('Fable 5.2');
    expect(runtime.presetWords({ agent: 'claude', model: 'fable', effort: 'high', fast: false })).toBe('Claude · Fable 5.2 · High');
    // What watches the catalog for added and removed models must not see it as still listed.
    expect((await runtime.models('claude')).models).toEqual(AFTER);
  });

  it('is placed by the adapter where nothing was remembered, and stays that model from then on', async () => {
    const db = memoryPersistence();
    await start(db, [{ models: AFTER, former: [at('fable', 'Fable 5.2', 'claude-fable-5-2')] }]).runtime.capabilities('claude');
    const newer = [...AFTER, at('claude-fable-5-3', 'Fable 5.3', 'claude-fable-5-3')];
    const { runtime } = start(db, [{ models: newer, former: [at('fable', 'Fable 5.3', 'claude-fable-5-3')] }]);
    expect(rowIdFor((await runtime.capabilities('claude')).models, 'fable')).toBe('claude-fable-5-2');
  });

  it('runs on the row it is ticked as, while the session keeps the choice as saved', async () => {
    const { runtime, agents, workspace } = start(memoryPersistence(), [{ models: BEFORE }, { models: AFTER }]);
    await runtime.capabilities('claude');
    await runtime.maintenanceModels('claude');
    const session = await runtime.start({ agent: 'claude', projectId: null, prompt: 'Go', model: 'fable' });
    await quiesce(workspace, agents);
    expect(agents.starts[0]!.options.model).toBe('claude-fable-5-2');
    expect(runtime.recordOf(session.id)?.settings.model).toBe('fable');
  });

  it('goes to the agent as saved when no listed model is the same one, and before any list', async () => {
    const { runtime } = start(memoryPersistence(), [{ models: BEFORE }, { models: [...DEFAULT_ONLY, at('opus', 'Opus 5.6', 'claude-opus-5-6')] }]);
    expect(runtime.modelToSend('claude', 'fable')).toBe('fable');
    await runtime.capabilities('claude');
    await runtime.maintenanceModels('claude');
    expect(runtime.modelToSend('claude', 'fable')).toBe('fable');
    expect(runtime.modelName('claude', 'fable')).toBe('Fable 5.2');
  });

  it('is said to be gone when the last model offered is withdrawn, with or without an earlier list; a failed listing is not', async () => {
    const withdrawn = { models: DEFAULT_ONLY, noneOffered: true as const, former: [at('fable', 'Fable 5.2', 'claude-fable-5-2')] };
    for (const answers of [[{ models: BEFORE }, withdrawn], [withdrawn]]) {
      const { runtime, clock } = start(memoryPersistence(), answers);
      for (const _ of answers) {
        await runtime.capabilities('claude');
        clock.at += MODELS_TTL_MS;
      }
      const { models, fromSdk } = await runtime.capabilities('claude');
      expect(offeredModels(models)).toEqual(DEFAULT_ONLY);
      expect([modelLabel(models, 'fable', fromSdk), modelNotListed(models, fromSdk, 'fable')]).toEqual(['Fable 5.2', true]);
    }
    const failed = start(memoryPersistence(), [{ models: BEFORE }, { models: DEFAULT_ONLY }]);
    await failed.runtime.capabilities('claude');
    failed.clock.at += MODELS_TTL_MS;
    expect(offeredModels((await failed.runtime.capabilities('claude')).models)).toEqual(BEFORE);
  });

  it('is named from what is remembered while the agent cannot be asked, and a failed write is tried again', async () => {
    const db = memoryPersistence();
    const first = start(db, [{ models: BEFORE }]);
    const write = first.workspace.writeSetting.bind(first.workspace);
    first.workspace.writeSetting = async () => { throw new Error('disk full'); };
    expect(modelLabel((await first.runtime.capabilities('claude')).models, 'fable', true)).toBe('Fable 5.2');
    first.workspace.writeSetting = write;
    first.clock.at += MODELS_TTL_MS;
    await first.runtime.capabilities('claude');
    const { models, fromSdk } = await start(db, [{ models: DEFAULT_ONLY, fromSdk: false }]).runtime.capabilities('claude');
    expect(fromSdk).toBe(false);
    expect(modelLabel(models, 'fable', fromSdk)).toBe('Fable 5.2');
  });
});

describe('an availability asked for on every change', () => {
  it('asks each agent once a minute, and follows a newer answer at once', async () => {
    let asked = 0;
    let signedIn = false;
    const codex = { ...new FakeAgents().adapter(), availability: async () => (asked++, signedIn ? { available: true as const } : { available: false as const, reason: 'Not signed in.' }) };
    const clock = { at: 1_000_000 };
    const runtime = new SessionRuntime(new Workspace(memoryPersistence()), { codex }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-agent-info-'))), { now: () => clock.at });
    const [one, two] = await Promise.all([runtime.recentAgentAvailability(), runtime.recentAgentAvailability()]);
    expect([one.available, two.available, asked]).toEqual([[], [], 1]);
    // Signed in, and the sign-in page asked: the kept answer is that one from now on.
    signedIn = true;
    await runtime.agentAvailability();
    expect((await runtime.recentAgentAvailability()).available).toEqual(['codex']);
    expect(asked).toBe(2);
    clock.at += AVAILABILITY_TTL_MS;
    await runtime.recentAgentAvailability();
    expect(asked).toBe(3);
  });
});
