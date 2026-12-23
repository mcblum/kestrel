// A session's Kestrel tools over MCP HTTP (for Codex and OpenCode): who may call them, and that they are the
// session's own tools.
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NO_TOOLS } from './agents/test-support.ts';
import { KESTREL_TOOLS, type KestrelToolHost } from '@kestrel/agent-contract';
import { mcpSessionOf, mcpUrl, READ_ONLY_OMITTED, serveSessionMcp } from './kestrel-mcp.ts';
import { sessionToken } from './security.ts';
import { LIST_PROJECTS_DESCRIPTION } from '@kestrel/provider-claude/adapter/tools';
import { FACTORIES_OFF, FACTORY_TOOLS, toolsOffWhen } from '@kestrel/factories';

const LAUNCH = 'launch-token-for-tests';
const host: KestrelToolHost = { ...NO_TOOLS, listProjects: async () => [{ name: 'alpha' }] as never };
let server: Server | null = null;

afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

async function serve(omit: readonly string[] = [], served: KestrelToolHost = host): Promise<number> {
  server = createServer((req, res) => {
    const id = mcpSessionOf(req.url);
    if (!id) return void res.writeHead(404).end();
    const port = (server!.address() as AddressInfo).port;
    void serveSessionMcp(req, res, id, { token: LAUNCH, allowedOrigins: [], port }, { toolsFor: (s) => (s === 'one' ? { host: served, omit } : null) });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

const call = (port: number, session: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(mcpUrl(port, session), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${sessionToken(LAUNCH, session)}`, ...headers },
    body: JSON.stringify(body),
  });
const rpc = (id: number, method: string, params: unknown = {}) => ({ jsonrpc: '2.0', id, method, params });

describe('session MCP endpoint', () => {
  it('finds the session in the path', () => {
    expect(mcpSessionOf('/api/sessions/abc-1/mcp')).toBe('abc-1');
    expect(mcpSessionOf('/api/sessions/abc-1/mcp/')).toBe('abc-1');
    expect(mcpSessionOf('/api/sessions/abc-1')).toBeNull();
    expect(mcpSessionOf('/api/sessions/../mcp')).toBeNull();
  });

  it("each session's token differs, and differs from the launch token", () => {
    expect(sessionToken(LAUNCH, 'one')).not.toBe(sessionToken(LAUNCH, 'two'));
    expect(sessionToken(LAUNCH, 'one')).not.toContain(LAUNCH);
    expect(sessionToken('another-launch', 'one')).not.toBe(sessionToken(LAUNCH, 'one'));
  });

  it("lists and runs the session's own tools", async () => {
    const port = await serve();
    const listed = await (await call(port, 'one', rpc(1, 'tools/list'))).json();
    expect(listed.result.tools.map((t: { name: string }) => t.name)).toContain('list_projects');
    const ran = await (await call(port, 'one', rpc(2, 'tools/call', { name: 'list_projects', arguments: {} }))).json();
    expect(ran.result.content[0].text).toBe('[{"name":"alpha"}]');
  });

  it('refuses a job report outside a scheduled run', async () => {
    const port = await serve();
    const { result } = await (await call(port, 'one', rpc(1, 'tools/call', {
      name: 'job_report', arguments: { outcome: 'ok', summary: 'Complete' },
    }))).json();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('active scheduled job run');
  });

  it('rejects a missed outcome from an agent report', async () => {
    const port = await serve();
    const { result } = await (await call(port, 'one', rpc(1, 'tools/call', {
      name: 'job_report', arguments: { outcome: 'missed', summary: 'Missed' },
    }))).json();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).not.toContain('active scheduled job run');
  });

  it('passes the suggested checklist through MCP in order and rejects empty items', async () => {
    const port = await serve();
    const suggest = vi.spyOn(host, 'suggest').mockResolvedValue({ text: 'Offered' });
    try {
      const offer = (items: unknown[]) => call(port, 'one', rpc(1, 'tools/call', {
        name: 'suggest_followup', arguments: { title: 'Release', description: 'Merge the schema before the client.', items },
      })).then(response => response.json());
      const items = ['Prepare release', { text: 'Merge schema', depth: 1, context: 'After CI passes.' }, 'Merge client'];
      expect((await offer(items)).result.content[0].text).toBe('Offered');
      expect(suggest).toHaveBeenCalledWith({ kind: 'followup', title: 'Release', description: 'Merge the schema before the client.', items });
      await offer([]);
      expect(suggest).toHaveBeenCalledTimes(1);
    } finally {
      suggest.mockRestore();
    }
  });

  // Every provider gets every tool (Matt, 2026-11-21): Claude is handed this server in-process, Codex
  // and OpenCode reach it here, so a tool missing from it is missing for all three, and a name in
  // KESTREL_TOOLS that is not served is a tool no agent has.
  it('serves exactly the tools in KESTREL_TOOLS, so no provider is given fewer', async () => {
    const port = await serve();
    const listed = await (await call(port, 'one', rpc(1, 'tools/list'))).json();
    const names: string[] = listed.result.tools.map((t: { name: string }) => t.name);
    expect([...names].sort()).toEqual([...KESTREL_TOOLS].sort());
  });

  // Every provider reads one list_projects description, which tells agents of a computer's status (live, load).
  it('gives Codex and OpenCode the same list_projects description as Claude', async () => {
    const port = await serve();
    const listed = await (await call(port, 'one', rpc(1, 'tools/list'))).json();
    const description = listed.result.tools.find((t: { name: string }) => t.name === 'list_projects').description;
    expect(description).toBe(LIST_PROJECTS_DESCRIPTION);
    expect(description).toContain('prefer a live, less loaded computer');
  });

  // Issue 140: a review task names whose work it reads by `session`, for every provider from the one definition.
  it('gives every provider delegate’s per-task session, with project and brief left optional for it', async () => {
    const port = await serve();
    const listed = await (await call(port, 'one', rpc(1, 'tools/list'))).json();
    const task = listed.result.tools.find((t: { name: string }) => t.name === 'delegate').inputSchema.properties.tasks.items;
    expect(task.properties.session.type).toBe('string');
    expect(task.properties.session.description).toContain('Only with role "review"');
    expect(task.required ?? []).not.toContain('project');
    expect(task.required ?? []).not.toContain('brief');
  });

  it('requires an explicit decision to add an eager schema or exceed the default MCP budget', async () => {
    const port = await serve();
    const listed = await (await call(port, 'one', rpc(1, 'tools/list'))).json();
    const tools: { name: string; _meta?: Record<string, unknown> }[] = listed.result.tools;
    const always = tools.filter((tool) => tool._meta?.['anthropic/alwaysLoad'] === true);
    expect(always.map((tool) => tool.name).sort()).toEqual([
      'ask_session', 'delegate', 'knowledge_search', 'list_projects', 'next_step', 'offer_pr_workflow', 'send_file', 'spawn',
    ]);
    // Compact JSON is a stable size check, separate from the provider's own token estimate.
    expect(Buffer.byteLength(JSON.stringify(always))).toBeLessThanOrEqual(15_000);
  });

  it('leaves out the tools a read-only session may not use', async () => {
    const port = await serve(READ_ONLY_OMITTED);
    const listed = await (await call(port, 'one', rpc(1, 'tools/list'))).json();
    const names: string[] = listed.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('browser_read');
    expect(names).not.toContain('browser_click');
    expect(READ_ONLY_OMITTED.length).toBeGreaterThan(0);
  });

  it('leaves out Factories\' tools while Factories is off, and refuses a call to one with where to turn it on', async () => {
    const port = await serve(toolsOffWhen(false), { ...host, factoriesOn: () => false });
    const listed = await (await call(port, 'one', rpc(1, 'tools/list'))).json();
    const names: string[] = listed.result.tools.map((t: { name: string }) => t.name);
    for (const tool of FACTORY_TOOLS) expect(names).not.toContain(tool);
    expect([...names].sort()).toEqual(KESTREL_TOOLS.filter((t) => !(FACTORY_TOOLS as readonly string[]).includes(t)).sort());
    // A session that started while it was on keeps the tool in its list; a call is refused once it is off.
    server!.close();
    const again = await serve([], { ...host, factoriesOn: () => false });
    const { result } = await (await call(again, 'one', rpc(2, 'tools/call', { name: 'factory_list', arguments: {} }))).json();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(FACTORIES_OFF);
    const store = await (await call(again, 'one', rpc(3, 'tools/call', { name: 'store_list', arguments: {} }))).json();
    expect(store.result).toMatchObject({ isError: true, content: [{ text: FACTORIES_OFF }] });
  });

    it("refuses another session's token, the launch token, no token, a browser origin and a foreign host", async () => {
    const port = await serve();
    expect((await call(port, 'one', rpc(1, 'tools/list'), { Authorization: `Bearer ${sessionToken(LAUNCH, 'two')}` })).status).toBe(401);
    expect((await call(port, 'one', rpc(1, 'tools/list'), { Authorization: `Bearer ${LAUNCH}` })).status).toBe(401);
    expect((await call(port, 'one', rpc(1, 'tools/list'), { Authorization: '' })).status).toBe(401);
    expect((await call(port, 'one', rpc(1, 'tools/list'), { Origin: 'http://evil.example' })).status).toBe(403);
    // fetch will not send another Host, so this one goes by hand.
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/api/sessions/one/mcp', method: 'POST', headers: { Host: 'evil.example', Authorization: `Bearer ${sessionToken(LAUNCH, 'one')}` } }, (res) => (res.resume(), resolve(res.statusCode ?? 0)));
      req.on('error', reject);
      req.end('{}');
    });
    expect(status).toBe(403);
  });

  it('answers 404 for a session that is not running and 405 for anything but POST', async () => {
    const port = await serve();
    expect((await call(port, 'two', rpc(1, 'tools/list'))).status).toBe(404);
    const get = await fetch(mcpUrl(port, 'one'), { headers: { Authorization: `Bearer ${sessionToken(LAUNCH, 'one')}` } });
    expect(get.status).toBe(405);
  });
});
