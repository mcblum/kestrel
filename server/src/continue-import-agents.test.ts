// Continuing an imported session with each real adapter (runtime/continue-import.ts; design section 6):
// found and imported through the Import page's own path (import/imports.ts), then the first message.
// Claude runs with the SDK's calls scripted; Codex and OpenCode against their fake servers
// (agents/*/fixtures), with made-up sessions whose folder is a real repository here. Each forks the
// source with the agent's own call, stores the copy, and runs the turn in the copy from a new worktree.
import { mkdtempSync, readFileSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SDKSessionInfo, SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { claudeAdapter } from '@kestrel/provider-claude';
import { claudeForeign } from '@kestrel/provider-claude/adapter/foreign';
import claudeFixture from './agents/claude/fixtures/foreign-session.json' with { type: 'json' };
import { codexAdapter, nodeLauncher as codexLauncher } from '@kestrel/provider-codex';
import { nodeLauncher as opencodeLauncher, opencodeAdapter } from '@kestrel/provider-opencode';
import type { Launch as OpencodeLaunch } from '@kestrel/provider-opencode/adapter/process';
import type { AgentAdapter } from '@kestrel/agent-contract';
import { Imports } from './import/imports.ts';
import type { Agent } from '@kestrel/agent-contract/model';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { awaitsContinuing } from '@kestrel/agent-host/shared/imported-sessions';
import { until } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const lines = (file: string): Record<string, any>[] => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** Imports the one session `id` the adapter lists, into the project its folder is in, and answers its Kestrel id. */
async function importOne(workspace: Workspace, adapters: Partial<Record<Agent, AgentAdapter>>, dataDir: string, id: string): Promise<string> {
  const imports = new Imports({ workspace, adapters, dataDirs: [dataDir] });
  const answer = await imports.found();
  expect(answer.refused).toEqual([]);
  const found = answer.sessions.find((s) => s.id === id)!;
  expect(found).toBeDefined();
  const run = await imports.settled(imports.start([found]).id);
  expect(run.sessionIds).toHaveLength(1);
  return run.sessionIds[0]!;
}

async function world(adapters: (repo: string) => Partial<Record<Agent, AgentAdapter>>) {
  const workspace = new Workspace(memoryPersistence());
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-continue-agents-')));
  const repo = makeRepo();
  const made = adapters(repo);
  const runtime = new SessionRuntime(workspace, made, dataDir);
  const project = await runtime.registerProject(repo, 'bakery');
  const row = async (id: string) => (await workspace.state()).sessions.find((s) => s.id === id)!;
  const continueIt = async (id: string, text: string) => {
    expect(await runtime.reply(id, text)).toBe('sent');
    await until(async () => (await row(id)).state !== 'running', 'the turn ends');
    return row(id);
  };
  return { workspace, dataDir, repo, made, runtime, project, row, continueIt };
}

describe('continuing an imported Claude Code session', () => {
  it('forks it with forkSession from its own folder, then resumes the copy from the new worktree', async () => {
    const forks: { id: string; dir?: string }[] = [];
    const queries: Record<string, any>[] = [];
    const runFork = (async (id: string, options?: { dir?: string }) => (forks.push({ id, ...(options?.dir ? { dir: options.dir } : {}) }), { sessionId: `${id}-copy` })) as any;
    const runQuery = ((args: any) => {
      queries.push(args.options);
      const session = args.options.resume ?? 'new';
      return Object.assign(
        (async function* () {
          yield { type: 'system', subtype: 'init', session_id: session, model: 'm', tools: [], mcp_servers: [] };
          yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0, result: 'ok' };
        })(),
        { interrupt: async () => undefined },
      );
    }) as any;
    const w = await world((repo) => {
      const sessions = (claudeFixture.sessions as SDKSessionInfo[]).filter((s) => s.sessionId === 'c-bakery').map((s) => ({ ...s, cwd: repo }));
      const messages = claudeFixture.messages as unknown as Record<string, SessionMessage[]>;
      const foreign = claudeForeign({ listSessions: async () => sessions, getSessionInfo: async (id) => sessions.find((s) => s.sessionId === id), getSessionMessages: async (id) => messages[id] ?? [] }, async () => new Map());
      return { claude: claudeAdapter(runQuery, runFork, { foreign, availability: async () => ({ available: true }) }) };
    });
    const id = await importOne(w.workspace, w.made, w.dataDir, 'c-bakery');
    expect(awaitsContinuing(await w.row(id))).toBe(true);
    const after = await w.continueIt(id, 'What was the first thing I asked?');
    expect(forks).toEqual([{ id: 'c-bakery', dir: w.repo }]);
    expect((await w.workspace.storedDetail(id))!.agentSessionId).toBe('c-bakery-copy');
    expect(after.importedFrom!.continuedAt).toBeDefined();
    expect(awaitsContinuing(after)).toBe(false);
    expect(queries.at(-1)).toMatchObject({ resume: 'c-bakery-copy', cwd: after.worktreePath });
  });
});

describe('continuing an imported Codex thread', () => {
  it('forks it with thread/fork into the new worktree, then resumes the copy there', async () => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-codex-continue-')));
    const log = join(scratch, 'received.jsonl');
    const w = await world((repo) => {
      const threads = JSON.parse(readFileSync(join(import.meta.dirname, 'agents', 'codex', 'fixtures', 'foreign-threads.json'), 'utf8'));
      threads.threads = threads.threads.map((t: Record<string, unknown>) => (t.id === 't-bakery' ? { ...t, cwd: repo } : t));
      const file = join(scratch, 'threads.json');
      writeFileSync(file, JSON.stringify(threads));
      const env = { ...process.env, CODEX_HOME: scratch, FAKE_CODEX_LOG: log, FAKE_CODEX_THREADS: file };
      return { codex: codexAdapter({ launch: codexLauncher(join(import.meta.dirname, 'agents', 'codex', 'fixtures', 'fake-app-server.mjs')), env, log: () => undefined }) };
    });
    const id = await importOne(w.workspace, w.made, w.dataDir, 't-bakery');
    const after = await w.continueIt(id, 'What was the first thing I asked?');
    const received = lines(log);
    const forks = received.filter((m) => m.method === 'thread/fork');
    expect(forks.map((m) => [m.params.threadId, m.params.cwd])).toEqual([['t-bakery', after.worktreePath]]);
    expect((await w.workspace.storedDetail(id))!.agentSessionId).toBe('t-bakery-fork');
    expect(awaitsContinuing(after)).toBe(false);
    const resumed = received.filter((m) => m.method === 'thread/resume').at(-1)!;
    expect(resumed.params).toMatchObject({ threadId: 't-bakery-fork', cwd: after.worktreePath });
    expect(received.some((m) => m.method === 'turn/start' && JSON.stringify(m.params.input).includes('What was the first thing I asked?'))).toBe(true);
    // The source thread is only read: never resumed, never written to.
    expect(received.filter((m) => /^thread\/(resume|start)$/.test(m.method ?? '') && m.params?.threadId === 't-bakery')).toEqual([]);
  });
});

describe('continuing an imported OpenCode session', () => {
  const servers: Awaited<ReturnType<OpencodeLaunch>>[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.kill();
  });

  it('forks it with session.fork, then prompts the copy from the new worktree', async () => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-opencode-continue-')));
    const log = join(scratch, 'received.jsonl');
    const launch: OpencodeLaunch = async (options) => {
      const server = await opencodeLauncher(join(import.meta.dirname, 'agents', 'opencode', 'fixtures', 'fake-opencode-serve.mjs'))(options);
      servers.push(server);
      return server;
    };
    const w = await world((repo) => {
      const stored = JSON.parse(readFileSync(join(import.meta.dirname, 'agents', 'opencode', 'fixtures', 'foreign-sessions.json'), 'utf8'));
      stored.sessions = stored.sessions.map((s: Record<string, unknown>) => (s.id === 'ses_bakery' ? { ...s, directory: repo } : s));
      const file = join(scratch, 'sessions.json');
      writeFileSync(file, JSON.stringify(stored));
      // HOME is the scratch folder, so the user's own OpenCode files are never read.
      const env = { PATH: process.env.PATH, HOME: scratch, FAKE_OPENCODE_LOG: log, FAKE_OPENCODE_FOREIGN: file, FAKE_OPENCODE_STATE: join(scratch, 'state') };
      return { opencode: opencodeAdapter({ launch, env, probeDirectory: scratch, log: () => undefined }) };
    });
    const id = await importOne(w.workspace, w.made, w.dataDir, 'ses_bakery');
    const after = await w.continueIt(id, 'What was the first thing I asked?');
    const requests = lines(log).filter((m) => m.kind === 'request');
    const forks = requests.filter((r) => r.method === 'POST' && r.path === '/session/ses_bakery/fork');
    expect(forks).toHaveLength(1);
    const copy = (await w.workspace.storedDetail(id))!.agentSessionId!;
    expect(copy).toBeTruthy();
    expect(copy).not.toBe('ses_bakery');
    expect(awaitsContinuing(after)).toBe(false);
    const prompts = requests.filter((r) => r.method === 'POST' && r.path === `/session/${copy}/prompt_async`);
    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts.at(-1)!.directory).toBe(after.worktreePath);
    expect(JSON.stringify(prompts.at(-1)!.body)).toContain('What was the first thing I asked?');
    // The source session is only read: nothing is prompted in it.
    expect(requests.filter((r) => r.method !== 'GET' && r.path.startsWith('/session/ses_bakery/') && !r.path.endsWith('/fork'))).toEqual([]);
  });
});
