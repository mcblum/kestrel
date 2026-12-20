// stop_session (delegation.ts `stopSession`; Matt, 2026-11-29): an agent stops the running turn of one of its own
// sessions (one it started, or one of a workstream it leads) as the user's Stop does, with a reason the user reads in
// that session. Any other session is refused with no card; so is one not running, and the caller itself. Nothing under
// the stopped session is stopped. Whoever the stopped turn was news for hears it was stopped, by whom and why; the
// stopper does not. Through a real runtime with a scripted agent, and over the MCP endpoint Codex and OpenCode call.
import { inboxText } from '@kestrel/agent-contract/shared/delegation-report';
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

/** The line of a turn's text that is the test's own message: news from other sessions may come with it. */
const asked = (text: string, prefix: string): string | undefined => text.split('\n').find((line) => line.startsWith(prefix));

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-stop-tool-')));
  const agents = new FakeAgents();
  const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, data);
  const a = await runtime.registerProject(makeRepo(), 'repoA');
  await runtime.registerProject(makeRepo(), 'repoB');
  await runtime.registerProject(makeRepo(), 'repoC');
  const results: Result[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  agents.script = async (turn: Turn) => {
    if (turn.text === 'split') await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'Change B', title: 'Change B' }], name: 'Invoices' });
    else if (turn.text.endsWith('Change B') && turn.n === 1) {
      await turn.options.tools.delegate({ tasks: [{ project: 'repoC', brief: 'Change C', title: 'Change C' }] });
      await gate;
    } else if (turn.text.endsWith('Change C') && turn.n === 1) await gate;
    else if (asked(turn.text, 'stop ')) {
      // News from a child that finished meanwhile rides with the message, so the line is found, not assumed first.
      const [, session, ...reason] = asked(turn.text, 'stop ')!.split(' ');
      results.push(await turn.options.tools.stopSession({ session: session!, reason: reason.join(' ') }));
    }
  };
  /** A lead in repoA (Auto) that delegated "Change B", which delegated "Change C"; both held running. */
  const lead = await runtime.start({ agent: 'claude', projectId: a.id, prompt: 'split', permission: 'auto' });
  await until(async () => (await workspace.state()).links.length === 2, 'both delegates');
  const links = (await workspace.state()).links;
  const b = links.find((l) => l.parentId === lead.id)!.childId;
  const c = links.find((l) => l.parentId === b)!.childId;
  await until(() => runtime.isRunning(b) && runtime.isRunning(c), 'both run');
  await runtime.idle(lead.id);
  /** The agent of `id` calls stop_session in a turn of its own; its answer. */
  const stop = async (id: string, session: string, reason: string) => {
    const before = results.length;
    await runtime.reply(id, `stop ${session} ${reason}`);
    await until(() => results.length > before, 'the answer');
    return results[before]!;
  };
  const notices = (id: string) => (runtime.recordOf(id)?.messages ?? []).filter((m) => m.notice).map((m) => m.text);
  return { workspace, runtime, agents, lead, b, c, stop, notices, release };
}

describe('stop_session', () => {
  it('stops a session it started, as the Stop button does, with a line saying who and why; nothing under it stops, and the stopper is not told', async () => {
    const w = await world();
    const r = await w.stop(w.lead.id, w.b, 'the plan changed');
    expect(r).toEqual({ text: expect.stringMatching(/^Stopped "Change B" \(.+\): its turn ended, as the user's Stop ends one, and its conversation says you stopped it and why\. Nothing under it was stopped\./) });
    await until(async () => (await w.workspace.state()).sessions.find((s) => s.id === w.b)?.state === 'done', 'its turn ends');
    expect((await w.workspace.state()).sessions.find((s) => s.id === w.b)?.note).toBe('Stopped');
    expect(w.notices(w.b)).toContain('Stopped by the session "split": the plan changed');
    expect(w.runtime.isRunning(w.c)).toBe(true);
    expect(w.agents.turns.some((t) => t.text.includes('was stopped by the session'))).toBe(false);
    w.release();
  });

  it('a lead stops a session of its workstream it did not start, and that session\'s parent hears it was stopped, by whom and why', async () => {
    const w = await world();
    const r = await w.stop(w.lead.id, w.c, 'C is not needed');
    expect(r.isError).toBeFalsy();
    // B is at work, so it hears with its next turn: the news waits in its inbox.
    await until(() => (w.runtime.recordOf(w.b)?.inbox ?? []).map(inboxText).some((t) => t.includes('Your delegated session "Change C"')), 'its parent, B, hears');
    const told = w.runtime.recordOf(w.b)!.inbox.map(inboxText).find((t) => t.includes('Your delegated session "Change C"'))!;
    expect(told).toMatch(/^\[Kestrel\] Your delegated session "Change C" \(.+\) in repoC was stopped by the session "split" \(C is not needed\)\./);
    expect(w.runtime.recordOf(w.lead.id)?.inbox ?? []).toEqual([]);
    w.release();
  });

  it('refuses itself, a session that is not its own (no card), and one not running', async () => {
    const w = await world();
    expect(await w.stop(w.lead.id, w.lead.id, 'x')).toEqual({ isError: true, text: 'That is this session. To stop, end your turn.' });
    expect(await w.stop(w.lead.id, w.b, '')).toMatchObject({ isError: true, text: expect.stringMatching(/why/) });
    w.release();
    await until(() => !w.runtime.isRunning(w.b) && !w.runtime.isRunning(w.c), 'both finish');
    await w.runtime.idle(w.b);
    // B did not start the lead, and leads no workstream: refused, and no card is raised.
    const up = await w.stop(w.b, w.lead.id, 'x');
    expect(up.isError).toBe(true);
    expect(up.text).toMatch(/^"split" is not one of your sessions .* Tell the user; they can stop it themselves\.$/);
    expect((w.runtime.recordOf(w.b)?.kestrelRequests.size ?? 0)).toBe(0);
    expect(await w.stop(w.lead.id, w.b, 'late')).toEqual({ isError: true, text: '"Change B" is not running a turn, so there is nothing to stop.' });
    expect(await w.stop(w.lead.id, 'nope', 'x')).toMatchObject({ isError: true, text: expect.stringMatching(/^No session nope is known/) });
  });
});

const LAUNCH = 'launch-token-for-tests';
let server: Server | null = null;
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

describe('stop_session over the MCP endpoint (Codex and OpenCode; Claude gets the same server in-process)', () => {
  it('is listed, and stops a session the caller started', async () => {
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
    expect(listed.result.tools.map((t: { name: string }) => t.name)).toContain('stop_session');
    const ran = await call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'stop_session', arguments: { session: w.b, reason: 'over MCP' } } });
    expect(ran.result.content[0].text).toMatch(/^Stopped "Change B"/);
    await until(() => !w.runtime.isRunning(w.b), 'B stops');
    expect(w.notices(w.b)).toContain('Stopped by the session "split": over MCP');
    w.release();
  });
});
