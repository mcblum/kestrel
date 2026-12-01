// rename_session, restore_session, compact_session, session_commands and take_back_messages (session-controls.ts;
// Matt, 2026-11-29: "The orchestrator is the boss and should be able to rename things / compact / tweak"). Each is the
// user's own action done by an agent to one of its own sessions (`archiveScope`), with a line in that session saying who
// did it; any other session, and the caller itself, is refused with the reason and no card. Through a real runtime with
// a scripted agent, and over the MCP endpoint Codex and OpenCode call.
import { mkdtempSync, realpathSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mcpSessionOf, mcpUrl, serveSessionMcp } from './kestrel-mcp.ts';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { sessionToken } from './security.ts';
import { FakeAgents, until, type Turn } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

type Result = { text: string; isError?: boolean };
type Tool = 'renameSession' | 'restoreSession' | 'compactSession' | 'sessionCommands' | 'takeBackMessages' | 'askSession';

/** The line of a turn's text that is the test's own message: news from other sessions may come with it. */
const asked = (text: string): string | undefined => text.split('\n').find((line) => line.startsWith('call '));

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-controls-')));
  const agents = new FakeAgents();
  const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, data);
  const a = await runtime.registerProject(makeRepo(), 'repoA');
  await runtime.registerProject(makeRepo(), 'repoB');
  const results: Result[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  agents.script = async (turn: Turn) => {
    if (turn.text === 'split') await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'Change B', title: 'Change B' }], name: 'Invoices' });
    else if (turn.text.endsWith('Change B') && turn.n === 1) {
      // Two commands: one that ended, and one left running in the background.
      turn.emit({ type: 'tool', id: 'c1', name: 'Bash', summary: 'pnpm lint', status: 'started', command: 'pnpm lint' });
      turn.emit({ type: 'tool', id: 'c1', name: 'Bash', summary: 'pnpm lint', status: 'finished' });
      turn.emit({ type: 'background-tasks', tasks: [{ id: 't1', kind: 'command', description: 'pnpm dev' }] });
      await gate;
    } else if (asked(turn.text)) {
      // News from a child that finished meanwhile rides with the message, so the line is found, not assumed first.
      const { tool, args } = JSON.parse(asked(turn.text)!.slice(5)) as { tool: Tool; args: Record<string, unknown> };
      results.push(await (turn.options.tools as unknown as Record<Tool, (a: unknown) => Promise<Result>>)[tool](args));
    }
  };
  /** A lead in repoA (Auto) that delegated "Change B", held running. */
  const lead = await runtime.start({ agent: 'claude', projectId: a.id, prompt: 'split', permission: 'auto' });
  await until(async () => (await workspace.state()).links.length === 1, 'the delegate');
  const b = (await workspace.state()).links[0]!.childId;
  await until(() => runtime.isRunning(b), 'B runs');
  await runtime.idle(lead.id);
  /** The agent of `id` calls `tool` in a turn of its own; its answer. */
  const call = async (id: string, tool: Tool, args: Record<string, unknown>) => {
    const before = results.length;
    await runtime.reply(id, `call ${JSON.stringify({ tool, args })}`);
    await until(() => results.length > before, 'the answer');
    await runtime.idle(id);
    return results[before]!;
  };
  const notices = (id: string) => (runtime.recordOf(id)?.messages ?? []).filter((m) => m.notice).map((m) => m.text);
  const titleOf = async (id: string) => (await workspace.state()).sessions.find((s) => s.id === id)?.title;
  /** Let B's first turn end. */
  const finishB = async () => {
    release();
    await until(() => !runtime.isRunning(b), 'B finishes');
    await runtime.idle(b);
  };
  return { workspace, runtime, agents, lead, b, call, notices, titleOf, finishB };
}

describe('rename_session', () => {
  it('renames a session it started, as the user\'s rename does, and that session says who did it', async () => {
    const w = await world();
    expect(await w.call(w.lead.id, 'renameSession', { session: w.b, title: 'Invoice totals' })).toEqual({ text: `Renamed "Change B" (${w.b}) to "Invoice totals".` });
    expect(await w.titleOf(w.b)).toBe('Invoice totals');
    expect(w.notices(w.b)).toContain('Renamed by the session "split" (it was "Change B").');
    await w.finishB();
  });

  it('checks the title as a delegate task\'s, and refuses itself and a session that is not its own, with no card', async () => {
    const w = await world();
    expect(await w.call(w.lead.id, 'renameSession', { session: w.b, title: 'x'.repeat(61) })).toMatchObject({ isError: true });
    expect(await w.call(w.lead.id, 'renameSession', { session: w.lead.id, title: 'Me' })).toEqual({ isError: true, text: 'That is this session. You rename the sessions you started or lead, not yourself.' });
    await w.finishB();
    const up = await w.call(w.b, 'renameSession', { session: w.lead.id, title: 'Boss' });
    expect(up).toEqual({ isError: true, text: '"split" is not one of your sessions (you did not start it, and it is not in a workstream you lead), so you cannot rename it. Tell the user; they can do it themselves.' });
    expect(w.runtime.recordOf(w.b)?.kestrelRequests.size ?? 0).toBe(0);
    expect(await w.titleOf(w.lead.id)).toBe('split');
  });
});

describe('restore_session', () => {
  it('restores an archived session it started, as the user\'s Restore does, with a line naming who and why', async () => {
    const w = await world();
    await w.finishB();
    await w.workspace.setArchived('session', w.b, true);
    expect((await w.workspace.state()).sessions.some((s) => s.id === w.b)).toBe(false);
    const r = await w.call(w.lead.id, 'restoreSession', { session: w.b, reason: 'one more fix' });
    expect(r.text).toMatch(/^Restored "Change B" \(.+\), with the sessions its archive took along\./);
    expect((await w.workspace.state()).sessions.some((s) => s.id === w.b)).toBe(true);
    expect(w.notices(w.b)).toContain('Restored by the session "split": one more fix');
    // Not archived now: nothing to restore.
    expect(await w.call(w.lead.id, 'restoreSession', { session: w.b })).toEqual({ isError: true, text: 'That session is not archived, so there is nothing to restore.' });
  });

  it('refuses one that is not its own, before anything else is looked at', async () => {
    const w = await world();
    await w.finishB();
    const r = await w.call(w.b, 'restoreSession', { session: w.lead.id });
    expect(r).toMatchObject({ isError: true, text: expect.stringMatching(/^"split" is not one of your sessions .* so you cannot restore it\./) });
    expect(await w.call(w.lead.id, 'restoreSession', { session: w.b, reason: 'x'.repeat(201) })).toEqual({ isError: true, text: 'The reason is 201 characters; keep it to 200.' });
  });
});

describe('compact_session', () => {
  it('is refused with the Compact button\'s reason while the session works, and compacts it once its turn ended', async () => {
    const w = await world();
    expect(await w.call(w.lead.id, 'compactSession', { session: w.b })).toEqual({ isError: true, text: 'The agent is working. Compact once this turn ends, or stop it first.' });
    await w.finishB();
    const r = await w.call(w.lead.id, 'compactSession', { session: w.b });
    expect(r.text).toMatch(/^Compacting "Change B"/);
    await until(() => w.agents.compactions.length === 1, 'the compaction runs');
    expect(w.notices(w.b)).toContain('Compacted at the request of the session "split".');
  });
});

describe('session_commands', () => {
  it('lists the commands, stops one, retries one that ended and stops all the background work, each with a line saying who', async () => {
    const w = await world();
    const listed = await w.call(w.lead.id, 'sessionCommands', { session: w.b, action: 'list' });
    const rows = JSON.parse(listed.text) as { id: string; what: string; status: string; background: boolean }[];
    expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'c1', what: 'pnpm lint', status: 'completed', background: false }), expect.objectContaining({ what: 'pnpm dev', status: 'running', background: true })]));
    const dev = rows.find((r) => r.what === 'pnpm dev')!;

    expect((await w.call(w.lead.id, 'sessionCommands', { session: w.b, action: 'stop', command: dev.id, reason: 'port clash' })).text).toMatch(/^Stopped that command in "Change B"/);
    expect(w.agents.stoppedTasks).toEqual(['t1']);
    expect(w.notices(w.b)).toContain('The session "split" stopped the command "pnpm dev": port clash');

    expect((await w.call(w.lead.id, 'sessionCommands', { session: w.b, action: 'stop_background' })).text).toMatch(/^Stopped the work "Change B" .* left running in the background \(1\)\./);
    expect(w.notices(w.b)).toContain('The session "split" stopped the work left running in the background.');

    expect((await w.call(w.lead.id, 'sessionCommands', { session: w.b, action: 'retry', command: 'c1' })).text).toMatch(/^Asked "Change B" .* to run that command again/);
    expect(w.notices(w.b)).toContain('The session "split" asked for the command "pnpm lint" to run again.');
    await w.finishB();
  });

  it('refuses an unknown action, a stop with no command, a command not listed, and a session that is not its own', async () => {
    const w = await world();
    expect(await w.call(w.lead.id, 'sessionCommands', { session: w.b, action: 'kill' })).toEqual({ isError: true, text: 'Unknown action "kill". Use one of: list, stop, retry, stop_background.' });
    expect(await w.call(w.lead.id, 'sessionCommands', { session: w.b, action: 'stop' })).toEqual({ isError: true, text: 'Name the command to stop: command is its id, as action "list" gives it.' });
    expect(await w.call(w.lead.id, 'sessionCommands', { session: w.b, action: 'retry', command: 'nope' })).toMatchObject({ isError: true, text: expect.stringMatching(/^That command is not listed/) });
    await w.finishB();
    expect(await w.call(w.lead.id, 'sessionCommands', { session: w.b, action: 'stop_background' })).toEqual({ isError: true, text: 'Nothing is running in the background there, so there is nothing to stop.' });
    expect(await w.call(w.b, 'sessionCommands', { session: w.lead.id, action: 'list' })).toMatchObject({ isError: true, text: expect.stringMatching(/^"split" is not one of your sessions/) });
  });
});

describe('take_back_messages', () => {
  it('takes back the work it queued in a busy session, which then does not tell it about that turn', async () => {
    const w = await world();
    expect((await w.call(w.lead.id, 'askSession', { session: w.b, message: 'Also do the footer.' })).isError).toBeFalsy();
    expect(w.runtime.recordOf(w.b)!.queue.items.map((m) => m.from?.sessionId)).toEqual([w.lead.id]);
    expect(w.runtime.recordOf(w.b)!.askers).toEqual([]);
    const r = await w.call(w.lead.id, 'takeBackMessages', { session: w.b });
    expect(r).toEqual({ text: `Took back the message you had queued for "Change B" (${w.b}); it will not get it. You will not be told about a turn you no longer asked for.` });
    expect(w.runtime.recordOf(w.b)!.queue.items).toEqual([]);
    expect(w.runtime.recordOf(w.b)!.askers).toEqual([]);
    expect(w.notices(w.b)).toContain('The session "split" took back the message it had queued.');
    expect(await w.call(w.lead.id, 'takeBackMessages', { session: w.b })).toMatchObject({ isError: true, text: expect.stringMatching(/^Nothing you sent "Change B" is waiting there/) });
    await w.finishB();
    expect(w.agents.turns.some((t) => !t.text.startsWith('call ') && t.text.includes('Also do the footer.'))).toBe(false);
  });

  it('keeps an active assignment when the same asker takes back queued follow-up work', async () => {
    const w = await world();
    await w.finishB();

    const script = w.agents.script;
    let finishAssignment!: () => void;
    const assignment = new Promise<void>((resolve) => { finishAssignment = resolve; });
    w.agents.script = async (turn) => {
      if (turn.text.endsWith('Update the invoice.')) await assignment;
      else await script?.(turn);
    };

    try {
      await w.call(w.lead.id, 'askSession', { session: w.b, message: 'Update the invoice.', completion: 'record' });
      const worker = w.runtime.recordOf(w.b)!;
      expect(worker.askers).toEqual([w.lead.id]);
      expect(worker.recordAskers).toEqual([w.lead.id]);

      await w.call(w.lead.id, 'askSession', { session: w.b, message: 'Also update the footer.' });
      expect(worker.queue.items.map((item) => item.from?.body)).toEqual(['Also update the footer.']);
      await w.call(w.lead.id, 'takeBackMessages', { session: w.b });
      expect(worker.queue.items).toEqual([]);
      expect(worker.askers).toEqual([w.lead.id]);
      expect(worker.recordAskers).toEqual([w.lead.id]);
    } finally {
      finishAssignment();
    }

    await until(async () => (await w.workspace.storedDetail(w.lead.id))?.recordedReports?.some((report) => report.includes('finished the turn you asked it for')) === true, 'the active assignment reports back');
    expect(w.agents.turns.some((turn) => !asked(turn.text) && turn.text.includes('Also update the footer.'))).toBe(false);
  });
});

const LAUNCH = 'launch-token-for-tests';
let server: Server | null = null;
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

describe('the session controls over the MCP endpoint (Codex and OpenCode; Claude gets the same server in-process)', () => {
  it('lists all five, and renames a session the caller started', async () => {
    const w = await world();
    server = createServer((req, res) => {
      const id = mcpSessionOf(req.url);
      if (!id) return void res.writeHead(404).end();
      void serveSessionMcp(req, res, id, { token: LAUNCH, allowedOrigins: [], port: (server!.address() as AddressInfo).port }, w.runtime);
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const call = async (body: unknown) =>
      (
        await fetch(mcpUrl(port, w.lead.id), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${sessionToken(LAUNCH, w.lead.id)}` },
          body: JSON.stringify(body),
        })
      ).json();
    const listed = await call({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(listed.result.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(['rename_session', 'restore_session', 'compact_session', 'session_commands', 'take_back_messages']));
    const ran = await call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'rename_session', arguments: { session: w.b, title: 'Over MCP' } } });
    expect(ran.result.content[0].text).toBe(`Renamed "Change B" (${w.b}) to "Over MCP".`);
    expect(await w.titleOf(w.b)).toBe('Over MCP');
    await w.finishB();
  });
});
