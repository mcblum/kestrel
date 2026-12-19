import { describe, expect, test } from 'vitest';
import type { ModelPreset } from '@kestrel/agent-contract/shared/who-does-what';
import { claudeSideAsk } from '@kestrel/provider-claude/adapter/side-ask';
import { codexSideAsk } from '@kestrel/provider-codex/adapter/side-ask';
import { ASK_AGENT, ASK_ISOLATION, ASK_TITLE, opencodeSideAsk, type AskClient } from '@kestrel/provider-opencode/adapter/side-ask';
import type { LaunchOptions } from '@kestrel/provider-opencode/adapter/process';
import { chooseSideAsk, CODEX_LEFT_OUT, scriptedSideAsk, SideAskFailed } from '@kestrel/agent-host/agents/side-ask';

const REQUEST = { instruction: 'Read it.', input: '<conversation>…</conversation>', model: '', timeoutMs: 120_000 };
const never = () => new Promise<void>(() => undefined);
const preset = (id: string, agent: ModelPreset['agent'], model = 'm'): ModelPreset => ({ id, name: id, agent, model, effort: '', fast: false });

describe('who answers', () => {
  test('Automatic is Claude on its small model to read, then OpenCode on its own model; never Codex', () => {
    expect(chooseSideAsk(null, [], ['claude', 'codex', 'opencode'], 'read')).toEqual({ agent: 'claude', model: 'haiku', preset: null, note: null });
    expect(chooseSideAsk(null, [], ['claude'], 'decide')).toMatchObject({ agent: 'claude', model: 'sonnet' });
    expect(chooseSideAsk(null, [], ['codex', 'opencode'], 'read')).toEqual({ agent: 'opencode', model: '', preset: null, note: null });
  });

  test('a computer with only Codex reads nothing, and says why', () => {
    expect(chooseSideAsk(null, [], ['codex'], 'read')).toEqual({ agent: null, reason: `Bearings reads with Claude or OpenCode, and this computer has only Codex. ${CODEX_LEFT_OUT}` });
    expect(chooseSideAsk(null, [], [], 'read')).toEqual({ agent: null, reason: 'Bearings reads with Claude or OpenCode, and neither can run on this computer.' });
  });

  test('a preset is used when its agent can answer; on Codex, missing or gone, Automatic is used and the reason kept', () => {
    const presets = [preset('fast', 'opencode', 'groq/oss'), preset('gpt', 'codex'), preset('sonnet', 'claude', 'sonnet')];
    expect(chooseSideAsk('fast', presets, ['claude', 'opencode'], 'read')).toEqual({ agent: 'opencode', model: 'groq/oss', preset: 'fast', note: null });
    expect(chooseSideAsk('gpt', presets, ['claude', 'codex'], 'read')).toEqual({ agent: 'claude', model: 'haiku', preset: null, note: CODEX_LEFT_OUT });
    expect(chooseSideAsk('fast', presets, ['claude'], 'read')).toMatchObject({ agent: 'claude', note: 'OpenCode cannot run on this computer, so Automatic is used.' });
    expect(chooseSideAsk('deleted', presets, ['claude'], 'read')).toMatchObject({ agent: 'claude', note: 'The chosen preset is gone, so Automatic is used.' });
  });
});

describe("Codex's side ask", () => {
  test('refuses with the reason and asks nothing', async () => {
    const error = await codexSideAsk().ask(REQUEST).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SideAskFailed);
    expect((error as SideAskFailed).message).toBe(CODEX_LEFT_OUT);
    expect((error as SideAskFailed).refused).toBe(true);
  });
});

/** A fake `query`: yields `messages` (or never ends), records its call, and counts closes. */
function fakeQuery(messages: unknown[] | 'never') {
  const calls: any[] = [];
  let closed = 0;
  const runQuery = ((args: any) => {
    calls.push(args);
    const gen = (async function* () {
      if (messages === 'never') await new Promise(() => undefined);
      for (const m of messages as unknown[]) yield m;
    })();
    return Object.assign(gen, { close: () => void closed++ });
  }) as any;
  return { runQuery, calls, closes: () => closed };
}

describe("Claude's side ask", () => {
  test('is the titles’ one-shot query with no tools, and sums every model’s tokens in four numbers', async () => {
    const usage = { 'claude-haiku': { inputTokens: 1_200, outputTokens: 80, cacheReadInputTokens: 10, cacheCreationInputTokens: 11_400 }, 'claude-sonnet': { inputTokens: 5, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } };
    const q = fakeQuery([{ type: 'system', subtype: 'init' }, { type: 'result', subtype: 'success', is_error: false, result: '{"moments":[]}', modelUsage: usage }]);
    const answer = await claudeSideAsk(q.runQuery, never).ask({ ...REQUEST, model: 'sonnet', effort: 'high' });
    expect(answer).toEqual({ text: '{"moments":[]}', tokens: { input: 1_205, cacheRead: 10, cacheWrite: 11_400, output: 81 } });
    expect(q.calls[0].prompt).toBe(REQUEST.input);
    expect(q.calls[0].options).toMatchObject({ model: 'sonnet', effort: 'high', systemPrompt: 'Read it.', tools: [], maxTurns: 1, persistSession: false, mcpServers: {}, strictMcpConfig: true, settings: { disableAllHooks: true } });
    expect(q.closes()).toBe(1);
  });

  test('a model of "" leaves the choice to the SDK; no usage listed is tokens not reported', async () => {
    const q = fakeQuery([{ type: 'result', subtype: 'success', is_error: false, result: 'ok' }]);
    expect(await claudeSideAsk(q.runQuery, never).ask(REQUEST)).toEqual({ text: 'ok', tokens: null });
    expect(q.calls[0].options.model).toBeUndefined();
  });

  test('an error result and a time limit fail with the reason, and the query is closed', async () => {
    const bad = fakeQuery([{ type: 'result', subtype: 'error_during_execution', is_error: true, modelUsage: { m: { inputTokens: 3 } } }]);
    const error = (await claudeSideAsk(bad.runQuery, never).ask(REQUEST).catch((e: unknown) => e)) as SideAskFailed;
    expect(error.message).toMatch(/error_during_execution/);
    expect(error.tokens).toEqual({ input: 3, cacheRead: 0, cacheWrite: 0, output: 0 });
    const slow = fakeQuery('never');
    await expect(claudeSideAsk(slow.runQuery, async () => undefined).ask(REQUEST)).rejects.toThrow('Claude did not answer within 120 seconds.');
    expect(slow.closes()).toBe(1);
  });
});

/** A fake OpenCode: the launch and the client, recording what they were given. */
function fakeOpencode(prompt: (body: unknown) => Promise<{ data?: unknown; error?: unknown }>) {
  const log: { launches: LaunchOptions[]; calls: [string, unknown][]; killed: number; removed: string[] } = { launches: [], calls: [], killed: 0, removed: [] };
  const ok = (data: unknown) => Promise.resolve({ data });
  const client: AskClient = {
    session: {
      create: (body) => (log.calls.push(['create', body]), ok({ id: 'ses_1' })) as never,
      prompt: (body) => (log.calls.push(['prompt', body]), prompt(body)) as never,
      status: () => (log.calls.push(['status', null]), ok({ ses_1: { type: 'retry', message: 'Free usage exceeded' } })) as never,
      abort: (body) => (log.calls.push(['abort', body]), ok(true)) as never,
      delete: (body) => (log.calls.push(['delete', body]), ok(true)) as never,
    },
  };
  const deps = {
    launch: async (options: LaunchOptions) => (log.launches.push(options), { url: 'http://127.0.0.1:1', authorization: 'Basic x', major: 1 as const, kill: () => void log.killed++ }),
    env: { HOME: '/home/someone', PATH: '/bin' },
    servers: () => ['github', 'linear'],
    client: () => client,
    makeFolder: () => 'ASK-FOLDER',
    removeFolder: (f: string) => void log.removed.push(f),
  };
  return { deps, log };
}

describe("OpenCode's side ask", () => {
  test('is stage 0’s whole recipe: a custom agent with every permission denied, isolated, titled, cleaned up', async () => {
    const info = { tokens: { input: 256, output: 13, reasoning: 51, cache: { read: 4, write: 2 } } };
    const { deps, log } = fakeOpencode(async () => ({ data: { info, parts: [{ type: 'reasoning', text: 'hmm' }, { type: 'text', text: '{"moments":[]}' }, { type: 'text', text: 'x', synthetic: true }] } }));
    const answer = await opencodeSideAsk({ ...deps, wait: never }).ask({ ...REQUEST, model: 'groq/openai/gpt-oss-120b', effort: 'medium' });
    expect(answer).toEqual({ text: '{"moments":[]}', tokens: { input: 256, cacheRead: 4, cacheWrite: 2, output: 64 } });
    const launch = log.launches[0]!;
    expect(launch.pure).toBe(true);
    expect(launch.env).toMatchObject(ASK_ISOLATION);
    expect(launch.config).toEqual({ autoupdate: false, share: 'disabled', mcp: { github: { enabled: false }, linear: { enabled: false } }, agent: { [ASK_AGENT]: { mode: 'primary', prompt: 'Read it.', permission: 'deny', description: 'One answer, no tools' } } });
    expect(log.calls[0]).toEqual(['create', { title: ASK_TITLE }]);
    expect(log.calls[1]).toEqual(['prompt', { sessionID: 'ses_1', agent: ASK_AGENT, variant: 'medium', model: { providerID: 'groq', modelID: 'openai/gpt-oss-120b' }, parts: [{ type: 'text', text: REQUEST.input }] }]);
    expect(log.calls.at(-1)).toEqual(['delete', { sessionID: 'ses_1' }]);
    expect(log.killed).toBe(1);
    expect(log.removed).toEqual(['ASK-FOLDER']);
  });

  test('a model of "" uses the one OpenCode is set to', async () => {
    const { deps, log } = fakeOpencode(async () => ({ data: { info: {}, parts: [{ type: 'text', text: 'ok' }] } }));
    expect(await opencodeSideAsk({ ...deps, wait: never }).ask(REQUEST)).toEqual({ text: 'ok', tokens: null });
    expect(log.calls[1]![1]).not.toHaveProperty('model');
  });

  test('past its time limit it reads the provider’s reason, aborts, and still deletes everything', async () => {
    const { deps, log } = fakeOpencode(() => new Promise(() => undefined));
    await expect(opencodeSideAsk({ ...deps, wait: async () => undefined }).ask(REQUEST)).rejects.toThrow('OpenCode did not answer within 120 seconds (OpenCode: retry, Free usage exceeded).');
    expect(log.calls.map((c) => c[0])).toEqual(['create', 'prompt', 'status', 'abort', 'delete']);
    expect(log.killed).toBe(1);
    expect(log.removed).toEqual(['ASK-FOLDER']);
  });

  test('an answer with an error fails with its words; a start that fails still removes the folder', async () => {
    const { deps } = fakeOpencode(async () => ({ data: { info: { error: { name: 'ProviderAuthError', data: { message: 'not signed in' } } }, parts: [] } }));
    await expect(opencodeSideAsk({ ...deps, wait: never }).ask(REQUEST)).rejects.toThrow('OpenCode answered with an error: not signed in');
    const removed: string[] = [];
    const failing = opencodeSideAsk({ ...deps, launch: async () => { throw new Error('OpenCode is not installed'); }, removeFolder: (f) => void removed.push(f), wait: never });
    await expect(failing.ask(REQUEST)).rejects.toThrow('OpenCode is not installed');
    expect(removed).toEqual(['ASK-FOLDER']);
  });
});

describe('the scripted side ask', () => {
  test('answers in order and records each request', async () => {
    const fake = scriptedSideAsk('claude', [{ text: 'a', tokens: null }, new SideAskFailed('down')]);
    expect(await fake.ask(REQUEST)).toEqual({ text: 'a', tokens: null });
    await expect(fake.ask(REQUEST)).rejects.toThrow('down');
    expect(fake.requests).toHaveLength(2);
  });
});
