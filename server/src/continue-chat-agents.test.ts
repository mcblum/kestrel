// Continuing an imported claude.ai chat with each real adapter (runtime/continue-chat.ts; design section 8,
// "Continuing one"; issue 94): the chat imported from the made-up export through the Import page's own
// path, then the first message, which starts a NEW session with the agent chosen in the box. Claude runs
// with the SDK's calls scripted; Codex and OpenCode against their fake servers (agents/*/fixtures). Each
// gets the earlier conversation as one attached Markdown file and is told what it is; the two sessions are
// linked as a handoff; the chat is finished, says where it went on, and leaves IMPORTED.
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeAdapter } from '@kestrel/provider-claude';
import { codexAdapter, nodeLauncher as codexLauncher } from '@kestrel/provider-codex';
import { nodeLauncher as opencodeLauncher, opencodeAdapter } from '@kestrel/provider-opencode';
import type { Launch as OpencodeLaunch } from '@kestrel/provider-opencode/adapter/process';
import type { AgentAdapter } from '@kestrel/agent-contract';
import { exportZips } from './import/zip-fixture.ts';
import type { Agent } from '@kestrel/agent-contract/model';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { inImported } from '@kestrel/agent-host/shared/imported-sessions';
import { until } from './test-agent.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const CAFE_MENU = 'cccccccc-0000-4000-8000-000000000001';
const lines = (file: string): Record<string, any>[] => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

async function world(adapters: Partial<Record<Agent, AgentAdapter>>) {
  const workspace = new Workspace(memoryPersistence());
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-continue-chat-')));
  const runtime = new SessionRuntime(workspace, adapters, dataDir);
  const zips = exportZips(realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-chat-export-'))));
  const run = await runtime.imports.settled(runtime.imports.start([], { paths: [zips.conversations], chats: [CAFE_MENU], projects: [] }).id);
  const chatId = run.sessionIds[0]!;
  const row = async (id: string) => (await workspace.state()).sessions.find((s) => s.id === id)!;
  /** The chat's first message, with the agent chosen in its box: answers the new session once its turn ends. */
  const carryOn = async (agent: Agent, text: string) => {
    expect(await runtime.reply(chatId, text, {}, { agent })).toBe('sent');
    const link = (await workspace.state()).links.find((l) => l.parentId === chatId)!;
    expect(link).toMatchObject({ kind: 'handoff' });
    await until(async () => (await row(link.childId)).state !== 'running', 'the turn ends');
    return row(link.childId);
  };
  /** What holds for every provider once the chat went on in `next`. */
  const checkCarried = async (next: Awaited<ReturnType<typeof carryOn>>, agent: Agent) => {
    const chat = await row(chatId);
    expect(next).toMatchObject({ agent, title: 'Cafe menu', startedIn: null });
    expect(next.importedFrom).toBeUndefined();
    // The chat: finished, kept as history, out of IMPORTED, saying where it went on.
    expect(chat.importedFrom!.continuedAt).toBeDefined();
    expect(inImported(chat)).toBe(false);
    expect(chat.state).toBe('done');
    expect((await workspace.storedDetail(chatId))!.messages.at(-1)!.started).toEqual({ sessionId: next.id, kind: 'handoff' });
    // The new session: the import card naming the chat, then the user's message with the conversation attached.
    const { messages } = (await workspace.storedDetail(next.id))!;
    expect(messages[0]!.imported).toMatchObject({ origin: 'Claude', carriesOn: { sessionId: chatId, title: 'Cafe menu' }, notCarried: { pictures: 1, files: 1, versions: 1 } });
    expect(messages[1]).toMatchObject({ author: 'you', text: 'What did I say about the fryer?' });
    const file = messages[1]!.attachments![0]!;
    expect(file).toMatchObject({ name: 'Earlier conversation - Cafe menu.md', mediaType: 'text/markdown' });
    const markdown = readFileSync(runtime.attachments.file(next.id, file.id)!.path, 'utf8');
    expect(markdown).toMatch(/^# Cafe menu\n/);
    expect(markdown).toContain('Seats twelve. No fryer.');
    expect(markdown).toContain('Soup 6, toast 4. Tea 3, coffee 3.');
    // Siblings: never drawn under each other.
    expect((await workspace.state()).links.filter((l) => l.childId === chatId)).toEqual([]);
    // The chat takes no more: a later message is refused, naming where it went on.
    await expect(runtime.reply(chatId, 'and again')).rejects.toThrow('“Cafe menu” went on in “Cafe menu”. Write there: this chat is kept as it was.');
  };
  return { workspace, runtime, chatId, row, carryOn, checkCarried };
}

describe('continuing an imported claude.ai chat', () => {
  it('with Claude: a new session, the conversation attached, the agent told what it is', async () => {
    const prompts: unknown[] = [];
    const queries: Record<string, any>[] = [];
    const runQuery = ((args: any) => {
      queries.push(args.options);
      void args.prompt[Symbol.asyncIterator]().next().then((first: { value: unknown }) => prompts.push(first.value));
      return Object.assign(
        (async function* () {
          yield { type: 'system', subtype: 'init', session_id: 'new-claude', model: 'm', tools: [], mcp_servers: [] };
          yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0, result: 'ok' };
        })(),
        { interrupt: async () => undefined },
      );
    }) as any;
    const w = await world({ claude: claudeAdapter(runQuery, (async () => ({ sessionId: 'x' })) as any, { availability: async () => ({ available: true }) }) });
    // A message from another session does not carry a chat on.
    await expect(w.runtime.reply(w.chatId, 'from elsewhere', {}, { fromAgent: true })).rejects.toThrow(/only the user carries it on/);
    const next = await w.carryOn('claude', 'What did I say about the fryer?');
    await w.checkCarried(next, 'claude');
    expect(queries[0]!.resume).toBeUndefined();
    const sent = JSON.stringify(prompts[0]);
    expect(sent).toContain('is that earlier conversation. Read it before you answer');
    expect(sent).toMatch(/Earlier conversation - Cafe menu\.md|# Cafe menu/);
    expect(sent).toContain('What did I say about the fryer?');
  });

  it('with Codex, chosen in the box', async () => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-codex-chat-')));
    const log = join(scratch, 'received.jsonl');
    const env = { ...process.env, CODEX_HOME: scratch, FAKE_CODEX_LOG: log };
    const w = await world({ codex: codexAdapter({ launch: codexLauncher(join(import.meta.dirname, 'agents', 'codex', 'fixtures', 'fake-app-server.mjs')), env, log: () => undefined }) });
    const next = await w.carryOn('codex', 'What did I say about the fryer?');
    await w.checkCarried(next, 'codex');
    const received = lines(log);
    expect(received.filter((m) => m.method === 'thread/fork')).toEqual([]);
    const turn = received.find((m) => m.method === 'turn/start')!;
    const input = JSON.stringify(turn.params.input);
    expect(input).toContain('is that earlier conversation');
    expect(input).toMatch(/Earlier conversation - Cafe menu\.md|# Cafe menu/);
    expect(input).toContain('What did I say about the fryer?');
  });

  describe('with OpenCode', () => {
    const servers: Awaited<ReturnType<OpencodeLaunch>>[] = [];
    afterEach(() => {
      for (const server of servers.splice(0)) server.kill();
    });
    it('chosen in the box', async () => {
      const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-opencode-chat-')));
      const log = join(scratch, 'received.jsonl');
      const launch: OpencodeLaunch = async (options) => {
        const server = await opencodeLauncher(join(import.meta.dirname, 'agents', 'opencode', 'fixtures', 'fake-opencode-serve.mjs'))(options);
        servers.push(server);
        return server;
      };
      const env = { PATH: process.env.PATH, HOME: scratch, FAKE_OPENCODE_LOG: log, FAKE_OPENCODE_STATE: join(scratch, 'state') };
      const w = await world({ opencode: opencodeAdapter({ launch, env, probeDirectory: scratch, log: () => undefined }) });
      const next = await w.carryOn('opencode', 'What did I say about the fryer?');
      await w.checkCarried(next, 'opencode');
      const prompts = lines(log).filter((m) => m.kind === 'request' && m.method === 'POST' && /\/prompt_async$/.test(m.path));
      expect(prompts).toHaveLength(1);
      const body = JSON.stringify(prompts[0]!.body);
      expect(body).toContain('is that earlier conversation');
      expect(body).toMatch(/Earlier conversation - Cafe menu\.md|# Cafe menu/);
      expect(body).toContain('What did I say about the fryer?');
    });
  });
});
