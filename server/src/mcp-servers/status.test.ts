// How servers stand on a computer (status.ts), and the account routes over it (api.ts): two computers joined by their
// funnels, every frame through JSON, each check either the real client against a small command or a stand-in.
import { homedir } from 'node:os';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeldFunnel, registerComputers, type HeldAnswer } from '@kestrel/held';
import { Refused } from '@kestrel/agent-contract/core';
import type { ConnectOp, McpAccountList, McpFoundThere, McpStatus } from '@kestrel/agent-contract/connect';
import type { SetupList } from '@kestrel/setup';
import { memoryPersistence } from '../persistence/memory.ts';
import { Workspace } from '../workspace.ts';
import { testTempDir } from '../test-temp.ts';
import { mcpServersRoute } from './api.ts';
import { registerMcpServerOps } from './held-ops.ts';
import { FoundServers } from './found.ts';
import type { ProbeResult } from './probe.ts';
import { memorySecrets } from './secrets.ts';
import { McpStatuses, type StatusDeps } from './status.ts';
import { McpServerStore, type AccountPorts } from './store.ts';

const everyName = async () => ({ scopeOf: (id: string) => id, idsOf: (scope: string) => [scope] });
const MACHINES = [{ id: 'laptop-1', name: 'Laptop' }, { id: 'node-2', name: 'Worker' }];

/** One computer: its store, checks, funnel and routes. */
function computer(id: string, deps: Partial<StatusDeps> = {}, names: AccountPorts['names'] = everyName) {
  const ports: AccountPorts = { names, keptOff: async () => [], here: () => MACHINES.find((m) => m.id === id)!, computers: () => MACHINES.filter((m) => m.id !== id) };
  const db = memoryPersistence();
  const store = new McpServerStore(db, memorySecrets(), undefined, ports);
  const elsewhere = { server: { name: 'docs', scope: 'user' as const, kind: 'stdio' as const, where: 'docs', config: { command: `docs-${id}` } }, raw: { command: `docs-${id}` }, folder: null };
  const found = new FoundServers({ store: () => store, projects: async () => [], keptOff: () => [], setup: new Workspace(db), discover: () => [elsewhere] });
  const statuses = new McpStatuses({ store: () => store, steps: () => null, ...deps });
  let peer: HeldFunnel | null = null;
  let refuse: string | null = null;
  const wire: string[] = [];
  const asked: Record<string, unknown>[] = [];
  const held: HeldFunnel = new HeldFunnel({ port: () => (peer ? { ask: async (_machine: string, op: ConnectOp, args: Record<string, unknown>): Promise<HeldAnswer> => {
    asked.push(args);
    if (refuse) return { ok: false, reason: refuse };
    try {
      const result = JSON.stringify(await peer!.receive(op, JSON.parse(JSON.stringify(args)), id) ?? null);
      wire.push(result);
      return { ok: true, result: JSON.parse(result) };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return { ok: false, reason: error.message };
    }
  } } : null) });
  registerComputers(held, () => id);
  registerMcpServerOps(held, { here: () => id, store: () => store, projects: async () => [], keptOff: () => [], vault: () => null, statuses: () => statuses, found: () => found });
  const call = async (method: string, path: string, body: Record<string, unknown> = {}) => mcpServersRoute(['api', 'mcp-servers', ...path.split('/').filter(Boolean)], method, async () => body, { store, vault: () => null, statuses, found, perform: (op, args, at, timeoutMs) => held.perform(op, args as never, { at, ...(timeoutMs ? { timeoutMs } : {}) }) });
  const status = async (at: string) => ((await call('GET', `status/${at}`))!.body as { servers: Record<string, McpStatus> }).servers;
  return { id, store, held, call, status, wire, asked, join: (other: HeldFunnel) => { peer = other; }, answerWith: (reason: string | null) => { refuse = reason; } };
}

/** What the sync does, in one step: `to` has everything `from` has. */
async function carry(from: ReturnType<typeof computer>, to: ReturnType<typeof computer>): Promise<void> {
  const { incomingServers, outgoingServers } = await import('@kestrel/agent-contract/connect');
  await to.store.defs();
  const there = to.store.synced().book;
  const read = await there.book();
  const { mergeFields } = await import('@kestrel/agent-contract/sidebar');
  await there.saveBook(mergeFields([read, incomingServers(outgoingServers(await from.store.book.book(), from.id, new Set()), to.id)]), read);
}

const ok = (tools: number): ProbeResult => ({ ok: true, tools: Array.from({ length: tools }, (_, i) => ({ name: `t${i}` })) });
const settled = async (read: () => Promise<Record<string, McpStatus>>) => vi.waitFor(async () => {
  const now = await read();
  expect(Object.values(now).some((s) => s.state === 'checking' || s.state === 'setting-up')).toBe(false);
  return now;
}, 8_000);

afterEach(() => vi.useRealTimers());

describe('how a server stands on this computer', () => {
  it('is not known until checked, then says what a real client was answered', async () => {
    const dir = testTempDir('kestrel-mcp-');
    // A server in a few lines: newline-delimited JSON-RPC with two tools.
    writeFileSync(join(dir, 'server.mjs'), `process.stdin.setEncoding('utf8');let b='';process.stdin.on('data',c=>{b+=c;let i;while((i=b.indexOf('\\n'))>=0){const m=JSON.parse(b.slice(0,i));b=b.slice(i+1);const r=m.method==='initialize'?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'x',version:'1'}}:m.method==='tools/list'?{tools:['a','b'].map(name=>({name,inputSchema:{type:'object'}}))}:null;if(m.id!==undefined&&r)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:r})+'\\n')}});`);
    const a = computer('laptop-1');
    await a.store.save(null, { name: 'real', kind: 'stdio', command: process.execPath, args: [join(dir, 'server.mjs')] });
    await a.store.save(null, { name: 'no-script', kind: 'stdio', command: process.execPath, args: [join(dir, 'gone.mjs')] });
    await a.store.save(null, { name: 'no-program', kind: 'stdio', command: 'kestrel-no-such-program' });
    expect(await a.status('laptop-1')).toMatchObject({ real: { state: 'checking' } });
    expect(await settled(() => a.status('laptop-1'))).toEqual({
      real: { state: 'ready', tools: 2 },
      'no-script': { state: 'no-file', file: join(dir, 'gone.mjs') },
      'no-program': { state: 'no-command', command: 'kestrel-no-such-program' },
    });
  });

  it('says which values it needs without starting it, and checks again when it changes', async () => {
    const probe = vi.fn(async () => ok(3));
    const a = computer('laptop-1', { probe });
    const server = { name: 'search', kind: 'http', url: 'https://search.example.com/mcp', headers: [{ key: 'Authorization', secret: true }, { key: 'X-Id', secret: true, vaultId: 'v1' }] };
    await a.store.save(null, server);
    expect(await a.status('laptop-1')).toEqual({ search: { state: 'needs-vault', values: [{ key: 'X-Id', vaultId: 'v1' }] } });
    await a.store.save('search', { ...server, headers: [{ key: 'Authorization', secret: true }] });
    expect(await a.status('laptop-1')).toEqual({ search: { state: 'needs-secret', values: ['Authorization'] } });
    expect(probe).not.toHaveBeenCalled();
    await a.store.save('search', { ...server, headers: [{ key: 'Authorization', secret: true, value: 'typed-0001' }] });
    expect(await settled(() => a.status('laptop-1'))).toEqual({ search: { state: 'ready', tools: 3 } });
    await a.status('laptop-1');
    expect(probe).toHaveBeenCalledTimes(1);
    await a.store.save('search', { ...server, url: 'https://new.example.com/mcp', headers: [{ key: 'Authorization', secret: true }] });
    expect(await a.status('laptop-1')).toEqual({ search: { state: 'checking' } });
    await settled(() => a.status('laptop-1'));
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('starts at most three at once', async () => {
    let running = 0;
    let most = 0;
    const a = computer('laptop-1', { probe: async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return ok(1);
    } });
    for (let n = 0; n < 8; n++) await a.store.save(null, { name: `s${n}`, kind: 'http', url: `https://s${n}.example.com` });
    expect(Object.keys(await settled(() => a.status('laptop-1')))).toHaveLength(8);
    expect(most).toBe(3);
  });

  it('offers a setup step only when one installs the command, runs it, and checks again', async () => {
    const line = { id: 'tool:uv', group: 'tools', kind: 'install', title: 'uv', does: '', secrets: [], done: false, dismissed: false, action: { kind: 'install', tool: 'uv', why: [] }, run: 'command', command: { text: 'brew install uv' }, page: null, needs: [], askAgent: true, items: null };
    let there = false;
    const runLine = vi.fn(async () => { there = true; return { done: ['uv'], waiting: [], failed: [], also: [], undo: null }; });
    const steps = { list: async () => ({ lines: [line], sources: [] }) as unknown as SetupList, runLine };
    const a = computer('laptop-1', { probe: async () => (there ? ok(1) : { ok: false, error: 'spawn uvx ENOENT' }), hasProgram: () => there, steps: () => steps as never });
    await a.store.save(null, { name: 'py', kind: 'stdio', command: 'uvx', args: ['server'] });
    await a.store.save(null, { name: 'box', kind: 'stdio', command: 'docker' });
    expect(await settled(() => a.status('laptop-1'))).toEqual({ py: { state: 'no-command', command: 'uvx', tool: 'uv' }, box: { state: 'no-command', command: 'docker' } });
    await expect(a.call('POST', 'box/setup')).rejects.toThrow('No setup step installs what box needs');
    expect(await a.call('POST', 'py/setup')).toMatchObject({ status: 202 });
    expect(await settled(() => a.status('laptop-1'))).toMatchObject({ py: { state: 'ready', tools: 1 } });
    expect(runLine).toHaveBeenCalledWith('tool:uv');
  });
});

describe('from another computer', () => {
  const pair = (deps: Partial<StatusDeps> = {}) => {
    const [laptop, node] = [computer('laptop-1', { probe: async () => ok(1) }), computer('node-2', deps)];
    laptop.join(node.held);
    return { laptop, node };
  };

  it('is asked there, waits for a change to arrive, and says nothing the server said', async () => {
    const { laptop, node } = pair({ probe: async () => ({ ok: false, error: 'stack with private-text-0099' }) });
    await laptop.store.save(null, { name: 'search', kind: 'http', url: 'https://search.example.com' });
    expect(await laptop.status('node-2')).toEqual({ search: { state: 'syncing' } });
    await carry(laptop, node);
    expect(await settled(() => laptop.status('node-2'))).toEqual({ search: { state: 'failed' } });
    expect((await laptop.call('POST', 'search/test', { computer: 'node-2' }))!.body).toMatchObject({ ok: false });
    expect(laptop.wire.join('')).not.toContain('private-text-0099');
    await laptop.store.save('search', { name: 'search', kind: 'http', url: 'https://two.example.com' });
    expect(await laptop.status('node-2')).toEqual({ search: { state: 'syncing' } });
  });

  it('asks each computer about the copy it runs when matching copies are combined', async () => {
    const { laptop, node } = pair({ probe: async () => ok(4) });
    const server = { name: 'files', kind: 'stdio', command: 'serve' };
    await laptop.store.save(null, server);
    await node.store.save(null, server);
    await carry(laptop, node);
    await carry(node, laptop);
    const { servers } = (await laptop.call('GET', 'account'))!.body as McpAccountList;
    expect(servers[0]!.versions).toHaveLength(1);
    expect(await settled(() => laptop.status('node-2'))).toEqual({ files: { state: 'ready', tools: 4 } });
    // Saved from here: one record from now on, on both.
    await laptop.store.place('files', { computers: ['laptop-1', 'node-2'] });
    await carry(laptop, node);
    expect(await settled(() => laptop.status('node-2'))).toEqual({ files: { state: 'ready', tools: 4 } });
  });

  // Two repositories of the account and which computer has them, under ids of its own.
  const REPO = 'account|git.example.com/team/';
  const has = (...repos: string[]) => async () => ({
    scopeOf: (id: string) => (repos.includes(id.split('-')[0]!) ? REPO + id.split('-')[0]! : null),
    idsOf: (scope: string) => repos.filter((r) => REPO + r === scope).map((r) => `${r}-here`),
  });
  const apart = (deps: Partial<StatusDeps> = {}) => {
    const probe = vi.fn(async () => ok(9));
    const [laptop, node] = [computer('laptop-1', { probe: async () => ok(9) }, has('shop', 'notes')), computer('node-2', { probe, ...deps }, has('notes'))];
    laptop.join(node.held);
    return { laptop, node, probe };
  };
  const metrics = { name: 'metrics', kind: 'http', url: 'https://metrics.example.com' };

  it('that has none of the server’s projects says so, never ready, and names no project', async () => {
    const { laptop, node, probe } = apart();
    await laptop.store.save(null, { ...metrics, projects: ['shop-here'] });
    await carry(laptop, node);
    expect(await settled(() => laptop.status('laptop-1'))).toEqual({ metrics: { state: 'ready', tools: 9 } });
    expect(await settled(() => laptop.status('node-2'))).toEqual({ metrics: { state: 'no-project', starts: true } });
    expect(laptop.wire.join('')).not.toContain('shop');
    // Test still runs there, and does not clear it.
    expect((await laptop.call('POST', 'metrics/test', { computer: 'node-2' }))!.body).toMatchObject({ ok: true, hidden: 9 });
    expect(probe).toHaveBeenCalledTimes(2);
    expect(await laptop.status('node-2')).toEqual({ metrics: { state: 'no-project', starts: true } });
  });

  it('is asked again once it has read which projects the server is for now', async () => {
    const { laptop, node } = apart();
    await laptop.store.save(null, { ...metrics, projects: ['shop-here'] });
    await carry(laptop, node);
    expect(await settled(() => laptop.status('node-2'))).toMatchObject({ metrics: { state: 'no-project' } });
    // One of two is enough.
    await laptop.store.place('metrics', { projects: ['shop-here', 'notes-here'] });
    expect(await laptop.status('node-2')).toEqual({ metrics: { state: 'syncing' } });
    await carry(laptop, node);
    expect(await settled(() => laptop.status('node-2'))).toEqual({ metrics: { state: 'ready', tools: 9 } });
    await laptop.store.place('metrics', { projects: 'all' });
    await carry(laptop, node);
    expect(await settled(() => laptop.status('node-2'))).toEqual({ metrics: { state: 'ready', tools: 9 } });
  });

  it('knows a folder of the other computer is not its own project', async () => {
    const folder = async () => ({ scopeOf: (id: string) => (id === 'folder-1' ? id : null), idsOf: (scope: string) => (scope === 'folder-1' ? ['folder-1'] : []) });
    const laptop = computer('laptop-1', { probe: async () => ok(9) }, folder), node = computer('node-2', { probe: async () => ok(9) }, has('notes'));
    laptop.join(node.held);
    await laptop.store.save(null, { ...metrics, projects: ['folder-1'] });
    await carry(laptop, node);
    expect([await settled(() => laptop.status('laptop-1')), await settled(() => laptop.status('node-2'))]).toMatchObject([{ metrics: { state: 'ready' } }, { metrics: { state: 'no-project' } }]);
  });

  it('says it has none of the projects before anything a value or a program would fix, and that it does not start', async () => {
    const { laptop, node } = apart({ probe: async () => ({ ok: false, error: 'no' }), hasFile: () => false });
    await laptop.store.save(null, { ...metrics, projects: ['shop-here'], headers: [{ key: 'Authorization', secret: true, value: 'typed-0001' }] });
    await laptop.store.save(null, { name: 'script', kind: 'stdio', command: process.execPath, args: ['/opt/metrics/collect.py'], projects: ['shop-here'] });
    await laptop.store.place('script', { computers: ['laptop-1', 'node-2'] });
    await carry(laptop, node);
    expect(await settled(() => laptop.status('node-2'))).toEqual({ metrics: { state: 'no-project', starts: false }, script: { state: 'no-project', starts: false } });
  });

  it('is answered as before when a Kestrel from before it asks without the projects', async () => {
    const { laptop, node } = apart();
    await laptop.store.save(null, { ...metrics, projects: ['notes-here'] });
    await carry(laptop, node);
    await settled(() => laptop.status('node-2'));
    const { projects, ...older } = (laptop.asked.at(-1) as { servers: { id: string; key: string; projects?: string }[] }).servers[0]!;
    expect(projects).toMatch(/^[0-9a-f]{32}$/);
    expect(await laptop.held.perform('mcp.status', { servers: [older] }, { at: 'node-2' })).toMatchObject({ servers: { [older.id]: { state: 'ready', tools: 9 } } });
  });

  it('on a Kestrel from before it could tell is not known to give sessions a server, whichever projects it is for', async () => {
    const { laptop, node } = apart();
    await laptop.store.save(null, { ...metrics, projects: ['shop-here'] });
    await laptop.store.save(null, { ...metrics, name: 'docs', projects: 'all' });
    await carry(laptop, node);
    // 0.5.0-beta.11: it answers whether the server starts, whatever it is asked about projects.
    const beforeIt = new HeldFunnel({ port: () => null });
    beforeIt.handle('mcp.status', async ({ servers }) => ({ servers: Object.fromEntries(servers.map(({ id }) => [id, { state: 'ready', tools: 9 }])) }));
    laptop.join(beforeIt);
    expect(await laptop.status('node-2')).toEqual({ metrics: { state: 'ready', tools: 9, unsure: true }, docs: { state: 'ready', tools: 9, unsure: true } });
    // Put on every project now: that computer may not have read it, and could not say so.
    await laptop.store.place('metrics', { projects: 'all' });
    expect(await laptop.status('node-2')).toMatchObject({ metrics: { state: 'ready', unsure: true } });
    await laptop.store.place('metrics', { projects: ['shop-here'] });
    await carry(laptop, node);
    laptop.join(node.held);
    expect(await settled(() => laptop.status('node-2'))).toEqual({ metrics: { state: 'no-project', starts: true }, docs: { state: 'ready', tools: 9 } });
  });

  it('answers for the projects it was asked about when they change while it is answering', async () => {
    const { laptop, node } = apart();
    await laptop.store.save(null, { ...metrics, projects: ['shop-here'] });
    await carry(laptop, node);
    await settled(() => laptop.status('node-2'));
    await laptop.store.place('metrics', { projects: ['notes-here'] });
    const running = node.store.running.bind(node.store);
    vi.spyOn(node.store, 'running').mockImplementationOnce(async (ref) => { const def = await running(ref); await carry(laptop, node); return def; });
    const readiness = vi.spyOn(node.store, 'readiness');
    // Never the definition of the projects before, with the values those may use.
    expect(await laptop.status('node-2')).toEqual({ metrics: { state: 'syncing' } });
    expect(readiness).not.toHaveBeenCalled();
    expect(await settled(() => laptop.status('node-2'))).toEqual({ metrics: { state: 'ready', tools: 9 } });
  });

  it('is offline or older, never assumed to be ready', async () => {
    const { laptop } = pair();
    await laptop.store.save(null, { name: 'search', kind: 'http', url: 'https://search.example.com' });
    laptop.answerWith('Worker is offline.');
    expect(await laptop.status('node-2')).toEqual({ search: { state: 'offline' } });
    laptop.answerWith('A phone cannot ask for "mcp.status": it is not something Kestrel Connect does.');
    expect(await laptop.status('node-2')).toEqual({ search: { state: 'older' } });
  });

  it('come with that computer’s user folder, even while none runs there, and it is kept nowhere', async () => {
    const { laptop, node } = pair();
    const there = async (at: string) => (await laptop.call('GET', `status/${at}`))!.body;
    expect([await there('laptop-1'), await there('node-2')]).toEqual([{ servers: {}, home: homedir() }, { servers: {}, home: homedir() }]);
    await laptop.store.save(null, { name: 'search', kind: 'http', url: 'https://search.example.com' });
    await there('node-2');
    expect(JSON.stringify([await laptop.store.book.book(), await node.store.book.book(), await laptop.store.account()])).not.toContain(homedir());
    // One from before it, one that says something else, and one that does not answer: not known.
    for (const home of [undefined, 7, 'relative/folder', '/a\nb']) {
      const other = new HeldFunnel({ port: () => null });
      other.handle('mcp.status', async () => ({ servers: {}, projects: true, ...(home === undefined ? {} : { home }) }));
      laptop.join(other);
      expect(await there('node-2')).toMatchObject({ home: null });
    }
    laptop.answerWith('Worker is offline.');
    expect(await there('node-2')).toMatchObject({ home: null });
  });

  it('of other apps are listed, used and brought in on the computer they are on, from any of them', async () => {
    const { laptop, node } = pair();
    const found = async (at: string) => (await laptop.call('GET', `found/${at}`))!.body as McpFoundThere;
    const there = await found('node-2');
    expect(there).toMatchObject({ state: 'ready', servers: [{ name: 'docs', used: false }] });
    expect(await laptop.call('POST', 'found/node-2/use', { name: 'docs', on: true })).toEqual({ status: 204, body: null });
    expect([await found('node-2'), await found('laptop-1')]).toMatchObject([{ servers: [{ used: true }] }, { servers: [{ used: false }] }]);
    const { key } = (there as Extract<McpFoundThere, { state: 'ready' }>).servers[0]!;
    expect(await laptop.call('POST', 'found/node-2/bring', { key })).toEqual({ status: 201, body: { name: 'docs' } });
    expect(await node.store.defs()).toMatchObject([{ name: 'docs', command: 'docs-node-2' }]);
    expect([await laptop.store.defs(), await found('node-2')]).toMatchObject([[], { servers: [] }]);
    laptop.answerWith('Worker is offline.');
    expect(await found('node-2')).toEqual({ state: 'offline' });
    laptop.answerWith('A phone cannot ask for "mcp.found": it is not something Kestrel Connect does.');
    expect(await found('node-2')).toEqual({ state: 'older' });
  });

  it('is never asked about, or told of, a server kept on this computer', async () => {
    const { laptop, node } = pair();
    await node.store.save(null, { name: 'mine', kind: 'stdio', command: 'serve', args: ['--token', 'abc'] });
    expect(await laptop.held.perform('mcp.list', {}, { at: 'node-2' })).toMatchObject({ servers: [] });
    await expect(laptop.held.perform('mcp.remove', { name: 'mine' }, { at: 'node-2' })).rejects.toThrow();
    expect((await node.store.defs()).map((d) => d.name)).toEqual(['mine']);
  });
});
