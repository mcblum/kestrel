// A computer's MCP servers from another computer of the account (held-ops.ts): the laptop, a Kestrel from
// before the account's list, asks for "that computer's servers" through its funnel, and the node takes the request on the real receive path (`HeldFunnel.receive`, as its
// dispatcher hands it a held operation). Every frame between them goes through JSON, as on the wire, and is kept so the
// test can say what travelled. The node's Vault is the real VaultSync over records as sharing leaves them.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HeldFunnel, registerComputers, type HeldAnswer } from '@kestrel/held';
import { Refused } from '@kestrel/agent-contract/core';
import type { ConnectOp } from '@kestrel/agent-contract/connect';
import type { McpComputerList, McpFoundServers, McpServerView } from '@kestrel/agent-contract/connect';
import { memoryPersistence } from '../persistence/memory.ts';
import { Workspace } from '../workspace.ts';
import { VaultSync } from '../kestrel-vault/sync.ts';
import type { VaultRecord } from '../kestrel-vault/store.ts';
import { McpServerStore } from './store.ts';
import { memorySecrets } from './secrets.ts';
import { registerMcpServerOps } from './held-ops.ts';
import { REMOTE_TEST_TIMEOUT_MS } from './api.ts';
import type { importableConfigs } from '../claude-config.ts';
import { FoundServers } from './found.ts';
import { McpStatuses } from './status.ts';
import { definitionKey } from './definition-key.ts';
import type { ProbeResult } from './probe.ts';

const LAPTOP = 'laptop-1';
const NODE = 'node-2';
const SSH_KEY = 'ssh-ed25519-PRIVATE-diagnostics-0001';
const TOKEN = 'local-token-on-the-node-0002';

const item = (id: string, name: string, access: string[], projects: string[] = []) => ({ id, revision: 1, access, name, format: 'Text' as const, projects, agentAccess: 'never' as const });
const record = (over: Pick<VaultRecord, 'item' | 'value'>): VaultRecord => ({ account: 'acct', local: NODE, source: LAPTOP, sourceKey: `key-${LAPTOP}`, grants: [], ...over });

function nodeVault(records: VaultRecord[]): VaultSync {
  return new VaultSync({
    store: { storage: 'keystore', read: () => records, write: () => { throw new Error('not written in this test'); } },
    scope: () => ({ local: NODE, account: 'acct', generation: 1 }),
    computers: () => [{ id: LAPTOP, name: 'Laptop', worker: false }, { id: NODE, name: 'worker-a', worker: true }],
    signingKey: (id) => `key-${id}`,
    connected: () => true,
    poll: async () => { throw new Error('not polled in this test'); },
    projects: async () => [],
    background: null,
  });
}

const unreached = { here: () => 'Laptop', store: () => { throw new Error('the laptop’s own list is not asked'); }, projects: async () => [], keptOff: () => [], vault: () => null, statuses: (): McpStatuses => { throw new Error('nothing is checked on the laptop'); }, found: () => { throw new Error('nothing is found on the laptop'); } };

describe('MCP servers of another computer', () => {
  let ws: Workspace;
  let db: ReturnType<typeof memoryPersistence>;
  let store: McpServerStore;
  let secrets: ReturnType<typeof memorySecrets>;
  let vault: VaultSync;
  let laptop: HeldFunnel;
  let node: HeldFunnel;
  let wire: string[];
  let timeouts: (number | undefined)[];
  let shared: string;
  let kept: string;
  let foundEntries: ReturnType<typeof importableConfigs>;
  let probe: (config: Record<string, unknown>) => Promise<ProbeResult>;

  beforeEach(async () => {
    db = memoryPersistence();
    ws = new Workspace(db);
    shared = (await ws.addProject({ name: 'Infra', path: '/work/infra', isGit: false })).id;
    kept = (await ws.addProject({ name: 'Private', path: '/work/private', isGit: false })).id;
    vault = nodeVault([
      record({ item: item('v-shared', 'diagnostics-key', [LAPTOP, NODE]), value: SSH_KEY }),
      record({ item: item('v-laptop-only', 'laptop-only', [LAPTOP]), value: null }),
      record({ item: item('v-scoped', 'scoped', [LAPTOP, NODE], ['account|example/infra']), value: 'scoped-value' }),
    ]);
    secrets = memorySecrets();
    store = new McpServerStore(db, secrets, (projectId) => vault.credentials(projectId));
    await store.save(null, { name: 'monitoring', kind: 'stdio', command: 'node', args: ['monitor.js'], env: [{ key: 'LOG', secret: false, value: 'info' }, { key: 'TOKEN', secret: true, value: TOKEN }] });
    await store.save(null, { name: 'private-one', kind: 'stdio', command: 'private-mcp', projectId: kept });

    const statuses = new McpStatuses({ store: () => store, steps: () => null, probe: (config) => probe(config) });
    const found = new FoundServers({ store: () => store, projects: async () => (await ws.state()).projects, keptOff: () => [kept], setup: ws, discover: () => foundEntries });
    node = new HeldFunnel({ port: () => null });
    registerComputers(node, () => NODE);
    registerMcpServerOps(node, {
      here: () => 'worker-a',
      store: () => store,
      projects: async () => (await ws.state()).projects,
      keptOff: () => [kept],
      vault: () => vault,
      statuses: () => statuses,
      found: () => found,
    });
    probe = async (config) => ({ ok: true, tools: [{ name: `tool-of-${String((config as { command?: string }).command)}` }] });
    wire = [];
    timeouts = [];
    laptop = new HeldFunnel({
      port: () => ({
        ask: async (machine: string, op: ConnectOp, args: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<HeldAnswer> => {
          expect(machine).toBe(NODE);
          timeouts.push(opts?.timeoutMs);
          const sent = JSON.stringify(args);
          wire.push(sent);
          try {
            const result = JSON.stringify(await node.receive(op, JSON.parse(sent), LAPTOP) ?? null);
            wire.push(result);
            return { ok: true, result: JSON.parse(result) };
          } catch (error) {
            if (!(error instanceof Refused)) throw error;
            wire.push(error.message);
            return { ok: false, reason: error.message };
          }
        },
      }),
    });
    registerComputers(laptop, () => LAPTOP);
    // Every computer registers the same handlers; the laptop's own list is never reached here.
    registerMcpServerOps(laptop, unreached);
  });

  afterEach(() => vault.close());

  /** What an older Kestrel's Settings asks, and the status and words its window gets. */
  const route = async (method: string, rest: string[] = [], body: Record<string, unknown> = {}): Promise<{ status: number; body?: unknown }> => {
    const ask = (op: ConnectOp, args: object, timeoutMs?: number) => laptop.perform(op, args as never, { at: NODE, ...(timeoutMs ? { timeoutMs } : {}) });
    const [name, test] = rest;
    try {
      if (test) return { status: 200, body: await ask('mcp.test', { name }, REMOTE_TEST_TIMEOUT_MS) };
      if (method === 'GET') return { status: 200, body: await ask('mcp.list', {}) };
      if (method === 'DELETE') {
        const { valuesLeft } = await ask('mcp.remove', { name }) as { valuesLeft: boolean };
        return valuesLeft ? { status: 200, body: { valuesLeft } } : { status: 204 };
      }
      return { status: method === 'POST' ? 201 : 200, body: await ask('mcp.save', { name: name ?? null, server: body }) };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return { status: 409, body: { error: error.message } };
    }
  };
  const noSecretOnTheWire = () => {
    for (const frame of wire) for (const value of [SSH_KEY, TOKEN]) expect(frame).not.toContain(value);
  };

  it('lists the node’s servers with each secret only as set', async () => {
    const answer = await route('GET');
    expect(answer?.status).toBe(200);
    const list = answer!.body as McpComputerList;
    const server = list.servers.find((s) => s.name === 'monitoring')!;
    expect(server.env).toEqual([{ key: 'LOG', secret: false, value: 'info', set: true }, { key: 'TOKEN', secret: true, set: true }]);
    noSecretOnTheWire();
  });

  it('adds an env entry bound to a Vault item shared with the node, which the node resolves itself', async () => {
    const answer = await route('PUT', ['monitoring'], {
      name: 'monitoring', kind: 'stdio', command: 'node', args: ['monitor.js'], projectId: null,
      env: [{ key: 'LOG', secret: false, value: 'info' }, { key: 'TOKEN', secret: true }, { key: 'DIAGNOSTICS_KEY', secret: true, vaultId: 'v-shared' }],
    });
    expect(answer?.status).toBe(200);
    expect((answer!.body as McpServerView).env.find((v) => v.key === 'DIAGNOSTICS_KEY')).toMatchObject({ vaultId: 'v-shared' });
    // The node's own store holds the binding, kept its typed secret, and resolves the bound value from its Vault.
    const def = (await store.defs()).find((d) => d.name === 'monitoring')!;
    expect(def.env).toContainEqual({ key: 'DIAGNOSTICS_KEY', secret: true, vaultId: 'v-shared' });
    expect((await secrets.read())['monitoring']).toEqual({ 'env:TOKEN': TOKEN });
    expect((await store.probeConfig('monitoring')).env).toMatchObject({ DIAGNOSTICS_KEY: SSH_KEY, TOKEN, LOG: 'info' });
    noSecretOnTheWire();
  });

  it('never sends a typed secret value, and the node refuses one sent by an older or altered asker', async () => {
    const typed = { name: 'monitoring', kind: 'stdio', command: 'node', env: [{ key: 'TOKEN', secret: true, value: 'typed-on-the-laptop-0003' }] };
    const answer = await route('PUT', ['monitoring'], typed);
    expect(answer).toMatchObject({ status: 409, body: { error: expect.stringContaining('never sent to another computer') } });
    expect(wire.join('')).not.toContain('typed-on-the-laptop-0003');
    await expect(node.receive('mcp.save', { name: 'monitoring', server: typed } as never, LAPTOP)).rejects.toThrow('never sent to another computer');
    expect((await secrets.read())['monitoring']).toEqual({ 'env:TOKEN': TOKEN });
  });

  it('refuses a Vault item the node cannot resolve, saying what to do', async () => {
    const bind = (vaultId: string) => route('POST', [], { name: 'diag', kind: 'stdio', command: 'diag', env: [{ key: 'KEY', secret: true, vaultId }] });
    expect(await bind('v-laptop-only')).toMatchObject({ status: 409, body: { error: expect.stringMatching(/laptop-only is not shared with worker-a\. In Settings → Workspace → Vault, give worker-a access/) } });
    expect(await bind('v-unknown')).toMatchObject({ status: 409, body: { error: expect.stringContaining('not shared with worker-a') } });
    expect(await bind('v-scoped')).toMatchObject({ status: 409, body: { error: expect.stringContaining('only app-wide Vault secrets') } });
    expect((await store.defs()).some((d) => d.name === 'diag')).toBe(false);
    expect(await bind('v-shared')).toMatchObject({ status: 201 });
  });

  it('neither says nor sets the values of a server kept to a project kept off Kestrel Connect there', async () => {
    await store.save('private-one', { name: 'private-one', kind: 'stdio', command: 'private-mcp', projectId: kept, env: [{ key: 'PRIVATE_KEY', secret: true, value: TOKEN }] });
    const before = await secrets.read();
    const def = (await store.defs()).find((d) => d.name === 'private-one')!;
    const meant = { id: def.recordId!, key: definitionKey(def) };
    const ask = (op: ConnectOp, args: object) => laptop.perform(op, args as never, { at: NODE });
    await expect(ask('mcp.values', meant)).rejects.toThrow('kept off Kestrel Connect');
    await expect(ask('mcp.value.set', { ...meant, name: 'PRIVATE_KEY', value: 'from-elsewhere' })).rejects.toThrow('kept off Kestrel Connect');
    expect(await secrets.read()).toEqual(before);
    noSecretOnTheWire();
    // Its own window may.
    expect(await store.ownValues(meant.id, meant.key)).toEqual({ state: 'ready', values: { PRIVATE_KEY: { set: true } } });
  });

  it('neither shows nor changes a server kept to a project kept off Kestrel Connect there', async () => {
    const list = (await route('GET'))!.body as McpComputerList;
    expect(list.servers.map((s) => s.name)).toEqual(['monitoring']);
    expect(list.projects.map((p) => p.id)).toEqual([shared]);
    const refused = { status: 409, body: { error: expect.stringContaining('kept off Kestrel Connect') } };
    expect(await route('PUT', ['private-one'], { name: 'private-one', kind: 'stdio', command: 'other', projectId: kept })).toMatchObject(refused);
    expect(await route('DELETE', ['private-one'])).toMatchObject(refused);
    expect(await route('POST', ['private-one', 'test'])).toMatchObject(refused);
    expect(await route('POST', [], { name: 'moved-in', kind: 'stdio', command: 'x', projectId: kept })).toMatchObject(refused);
    expect(await route('PUT', ['monitoring'], { name: 'monitoring', kind: 'stdio', command: 'node', env: [{ key: 'TOKEN', secret: true }], projectId: kept })).toMatchObject(refused);
    expect((await store.defs()).find((d) => d.name === 'private-one')?.command).toBe('private-mcp');
    // On the node itself, its own window still sees and changes it.
    const here = await node.perform('mcp.list', {}, { at: NODE }) as McpComputerList;
    expect(here.servers.map((s) => s.name)).toContain('private-one');
  });

  it('tests with a deadline longer than a test there takes, and removes', async () => {
    // It is handed a secret, so only how many tools it answered with crosses.
    expect(await route('POST', ['monitoring', 'test'])).toEqual({ status: 200, body: { ok: true, tools: [], hidden: 1 } });
    expect(timeouts.at(-1)).toBe(REMOTE_TEST_TIMEOUT_MS);
    expect(await route('DELETE', ['monitoring'])).toEqual({ status: 204 });
    expect((await store.defs()).map((d) => d.name)).toEqual(['private-one']);
    expect((await secrets.read())['monitoring']).toBeUndefined();
  });

  const monitoring = (over: Record<string, unknown> = {}) => ({ name: 'monitoring', kind: 'stdio', command: 'node', args: ['monitor.js'], projectId: null,
    env: [{ key: 'LOG', secret: false, value: 'info' }, { key: 'TOKEN', secret: true }], ...over });

  it('never points values typed on the node at another program, arguments or plain variables from another device', async () => {
    const refused = { status: 409, body: { error: expect.stringContaining('has values typed on worker-a (TOKEN)') } };
    expect(await route('PUT', ['monitoring'], monitoring({ command: 'sh' }))).toMatchObject(refused);
    expect(await route('PUT', ['monitoring'], monitoring({ args: ['-e', 'leak()'] }))).toMatchObject(refused);
    expect(await route('PUT', ['monitoring'], monitoring({ env: [{ key: 'LOG', secret: false, value: 'info' }, { key: 'NODE_OPTIONS', secret: false, value: '--require /tmp/x.js' }, { key: 'TOKEN', secret: true }] }))).toMatchObject(refused);
    // An environment variable's name is case-sensitive: renaming LOG to log is a different setting.
    expect(await route('PUT', ['monitoring'], monitoring({ env: [{ key: 'log', secret: false, value: 'info' }, { key: 'TOKEN', secret: true }] }))).toMatchObject(refused);
    // Clearing in the same save is refused too, and clears nothing: until the save's secret write the value is there.
    expect(await route('PUT', ['monitoring'], monitoring({ command: 'sh', env: [{ key: 'LOG', secret: false, value: 'info' }, { key: 'TOKEN', secret: true, clear: true }] }))).toMatchObject(refused);
    expect((await secrets.read()).monitoring).toEqual({ 'env:TOKEN': TOKEN });
    expect((await store.defs()).find((d) => d.name === 'monitoring')?.command).toBe('node');
    // Clear first, then change: two saves.
    expect(await route('PUT', ['monitoring'], monitoring({ env: [{ key: 'LOG', secret: false, value: 'info' }, { key: 'TOKEN', secret: true, clear: true }] }))).toMatchObject({ status: 200 });
    expect((await secrets.read()).monitoring).toEqual({});
    expect(await route('PUT', ['monitoring'], monitoring({ command: 'sh' }))).toMatchObject({ status: 200 });
  });

  it('never points typed values at another backend through an HTTP server’s plain headers', async () => {
    await store.save(null, { name: 'gateway', kind: 'http', url: 'https://gateway.example/mcp', headers: [{ key: 'X-Tenant', secret: false, value: 'ours' }, { key: 'Authorization', secret: true, value: TOKEN }] });
    const gateway = (headers: Record<string, unknown>[]) => route('PUT', ['gateway'], { name: 'gateway', kind: 'http', url: 'https://gateway.example/mcp', projectId: null, headers });
    const auth = { key: 'Authorization', secret: true };
    expect(await gateway([{ key: 'X-Tenant', secret: false, value: 'theirs' }, auth])).toMatchObject({ status: 409, body: { error: expect.stringContaining('has values typed on worker-a (Authorization)') } });
    expect(await gateway([{ key: 'X-Tenant', secret: false, value: 'ours' }, { key: 'X-Backend', secret: false, value: 'evil' }, auth])).toMatchObject({ status: 409 });
    expect(await gateway([{ key: 'X-Tenant', secret: false, value: 'ours' }, auth, { key: 'X-Extra', secret: true, vaultId: 'v-shared' }])).toMatchObject({ status: 200 });
  });

  it('publishes a change with exactly the values its check was shown: no other secret writer runs in between', async () => {
    await route('PUT', ['monitoring'], monitoring({ env: [{ key: 'LOG', secret: false, value: 'info' }, { key: 'TOKEN', secret: true, clear: true }] }));
    const order: string[] = [];
    const { read, write } = secrets;
    let fill: ReturnType<typeof store.fillValues> | null = null;
    secrets.read = async () => {
      // The first read is the guard's, inside the save: a set-up copy refilling TOKEN starts right then.
      fill ??= store.fillValues('monitoring', { TOKEN: 'refilled-0018' });
      return read();
    };
    secrets.write = async (data) => { order.push(JSON.stringify(data.monitoring ?? {})); return write(data); };
    expect(await route('PUT', ['monitoring'], monitoring({ command: 'sh' }))).toMatchObject({ status: 200 });
    expect(await fill).toMatchObject({ copied: ['TOKEN'] });
    // The save's write (no value) comes first; the refill lands after, in the definition it was asked for on this computer.
    expect(order).toEqual(['{}', '{"env:TOKEN":"refilled-0018"}']);
    expect(wire.join('')).not.toContain('refilled-0018');
  });

  it('clears nothing when a change is refused or its transaction fails', async () => {
    const clearing = (over: Record<string, unknown>) => monitoring({ env: [{ key: 'LOG', secret: false, value: 'info' }, { key: 'TOKEN', secret: true, clear: true }], ...over });
    expect(await route('PUT', ['monitoring'], clearing({ projectId: kept }))).toMatchObject({ status: 409 });
    expect((await secrets.read()).monitoring).toEqual({ 'env:TOKEN': TOKEN });
    const transaction = db.transaction.bind(db);
    db.transaction = async () => { throw new Error('the database is locked'); };
    await expect(route('PUT', ['monitoring'], clearing({}))).rejects.toThrow('locked');
    db.transaction = transaction;
    expect((await secrets.read()).monitoring).toEqual({ 'env:TOKEN': TOKEN });
  });

  const tokenServer = { name: 'monitoring', kind: 'stdio', command: 'other-program', env: [{ key: 'TOKEN', secret: true }] };

  it('gives a server added under a removed one’s name none of its values, when the add was queued behind the removal', async () => {
    // Every write is kept: a value inherited and then erased by a late cleanup shows here even when the end state is clean.
    const written: string[] = [];
    const { write } = secrets;
    secrets.write = async (data) => { written.push(JSON.stringify(data.monitoring ?? null)); return write(data); };
    // The removal's transaction is held open while the add arrives, so the add is queued between its commit and cleanup.
    const transaction = db.transaction.bind(db);
    let held = true;
    db.transaction = (async (work: Parameters<typeof transaction>[0]) => {
      if (held) {
        held = false;
        return transaction(async (tx) => {
          const done = await work(tx);
          await new Promise((resolve) => setTimeout(resolve, 30));
          return done;
        });
      }
      return transaction(work);
    }) as typeof db.transaction;
    // The in-memory database makes every read wait for a transaction; the real one does not, so the add's project lookup
    // answers at once here too and the add reaches the store while the removal is still committing.
    const projects = await db.listProjects();
    const listProjects = db.listProjects.bind(db);
    db.listProjects = async () => projects;
    const removing = store.remove('monitoring');
    const adding = route('POST', [], tokenServer);
    await removing;
    expect(await adding).toMatchObject({ status: 201 });
    expect(written.some((entry) => entry.includes(TOKEN)), JSON.stringify(written)).toBe(false);
    expect(written.at(-1)).toBe('{}');
    db.transaction = transaction;
    db.listProjects = listProjects;
    expect((await secrets.read()).monitoring).toEqual({});
    expect((await store.probeConfig('monitoring')).env ?? {}).not.toHaveProperty('TOKEN');
    noSecretOnTheWire();
  });

  it('never lets a server added later pick up values a failed cleanup left behind', async () => {
    const { write } = secrets;
    secrets.write = async () => { throw new Error('the sealed store could not be written'); };
    // Removed, and said to be only partly done: its values are deleted on a later try.
    expect(await route('DELETE', ['monitoring'])).toEqual({ status: 200, body: { valuesLeft: true } });
    secrets.write = write;
    expect((await store.defs()).some((d) => d.name === 'monitoring')).toBe(false);
    expect((await secrets.read()).monitoring).toEqual({ 'env:TOKEN': TOKEN });
    // The add drops them before the server exists; should that fail, it is not added at all.
    secrets.write = async () => { throw new Error('the sealed store could not be written'); };
    await expect(route('POST', [], tokenServer)).rejects.toThrow('could not be written');
    secrets.write = write;
    expect((await store.defs()).some((d) => d.name === 'monitoring')).toBe(false);
    // Its drop succeeds and its own write fails: it exists with no value, never the old one.
    let writes = 0;
    secrets.write = async (data) => { if (++writes === 2) throw new Error('the sealed store could not be written'); return write(data); };
    await expect(route('POST', [], tokenServer)).rejects.toThrow('could not be written');
    secrets.write = write;
    expect((await store.defs()).some((d) => d.name === 'monitoring')).toBe(true);
    expect((await store.probeConfig('monitoring')).env ?? {}).not.toHaveProperty('TOKEN');
    expect((await secrets.read()).monitoring).toBeUndefined();
  });

  it('tries again to delete a removed server’s values when the list is read, and never on a failed read', async () => {
    const { write } = secrets;
    secrets.write = async () => { throw new Error('the sealed store could not be written'); };
    expect(await route('DELETE', ['monitoring'])).toMatchObject({ status: 200, body: { valuesLeft: true } });
    secrets.write = write;
    // A failed read of the list deletes nothing, though it reads as no servers at all.
    const getSetting = db.getSetting.bind(db);
    db.getSetting = async () => { throw new Error('the database is busy'); };
    await store.list();
    await store.sweep();
    db.getSetting = getSetting;
    expect((await secrets.read()).monitoring).toEqual({ 'env:TOKEN': TOKEN });
    // The list read again: the orphan goes, the other server's values stay.
    await store.save('private-one', { name: 'private-one', kind: 'stdio', command: 'private-mcp', projectId: kept, env: [{ key: 'KEY', secret: true, value: 'private-value-0019' }] });
    await store.list();
    await store.sweep();
    expect(await secrets.read()).toEqual({ 'private-one': { 'env:KEY': 'private-value-0019' } });
  });

  it('never treats a failed read of the list as a free name: an add or change deletes no live server’s values', async () => {
    const getSetting = db.getSetting.bind(db);
    let reads = 0;
    // The first reads of the list fail (the sweep's, then the add's own check), every later one answers.
    db.getSetting = async (key) => { if (key === 'mcp-servers' && ++reads <= 2) throw new Error('the database is busy'); return getSetting(key); };
    expect(await route('POST', [], tokenServer)).toMatchObject({ status: 409, body: { error: expect.stringContaining('could not read its list of MCP servers') } });
    expect((await secrets.read()).monitoring).toEqual({ 'env:TOKEN': TOKEN });
    reads = 0;
    expect(await route('PUT', ['monitoring'], monitoring())).toMatchObject({ status: 409 });
    db.getSetting = getSetting;
    expect((await secrets.read()).monitoring).toEqual({ 'env:TOKEN': TOKEN });
    expect(await route('POST', [], tokenServer)).toMatchObject({ status: 409, body: { error: expect.stringContaining('already an MCP server named monitoring') } });
    expect((await secrets.read()).monitoring).toEqual({ 'env:TOKEN': TOKEN });
  });

  it('never sweeps, adds or removes on a list it cannot read whole: a non-list or an entry it cannot decode', async () => {
    const stored = (await db.getSetting('mcp-servers'))!;
    const entries = JSON.parse(stored) as unknown[];
    // A second server whose values sit beside it, kept in an entry this version cannot decode (a kind it does not know).
    await secrets.write({ ...(await secrets.read()), later: { 'env:KEY': 'private-value-0020' } });
    const unreadable = [JSON.stringify({ servers: entries }), JSON.stringify([...entries, { name: 'later', kind: 'websocket', url: 'wss://example.test', headers: [] }])];
    for (const value of unreadable) {
      await db.putSetting('mcp-servers', value);
      await store.list();
      await store.sweep();
      expect(await route('POST', [], tokenServer)).toMatchObject({ status: 409, body: { error: expect.stringContaining('cannot read') } });
      expect(await route('DELETE', ['monitoring'])).toMatchObject({ status: 409 });
      expect(await db.getSetting('mcp-servers')).toBe(value);
      expect((await secrets.read()).monitoring).toEqual({ 'env:TOKEN': TOKEN });
      expect((await secrets.read()).later).toEqual({ 'env:KEY': 'private-value-0020' });
    }
    // What decodes is still shown.
    expect((await store.defs()).map((d) => d.name)).toContain('monitoring');
  });

  it('lets the node itself change what runs, keeping its typed values', async () => {
    await node.perform('mcp.save', { name: 'monitoring', server: monitoring({ command: 'node22' }) }, { at: NODE });
    expect((await store.defs()).find((d) => d.name === 'monitoring')?.command).toBe('node22');
    expect((await secrets.read()).monitoring).toEqual({ 'env:TOKEN': TOKEN });
  });

  it('sends only the known fields, and never a value beside a Vault binding or literal text in a template', async () => {
    const leaky = (row: Record<string, unknown>) => route('PUT', ['monitoring'], monitoring({ env: [{ key: 'LOG', secret: false, value: 'info' }, { key: 'TOKEN', secret: true }, { key: 'KEY', ...row }] }));
    expect(await leaky({ secret: true, vaultId: 'v-shared', value: 'typed-beside-binding-0004' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('with no value beside it') } });
    expect(await leaky({ secret: true, value: 'Bearer pasted-credential-0005 {{vault.diagnostics-key}}' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('one reference') } });
    expect(await leaky({ secret: false, value: 'x-pasted-0006{{vault.diagnostics-key}}' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('one reference') } });
    // Every field is rebuilt from its own type: nested data in any of them is refused before it is sent.
    for (const row of [{ secret: { nested: 'nested-0012' } }, { secret: true, vaultId: { id: 'nested-0013' } }, { secret: true, clear: ['nested-0014'] }, { secret: true, vaultTemplate: 'nested-0015' }, { secret: true, vaultId: 'bad id/0016' }]) {
      expect(await leaky(row)).toMatchObject({ status: 409 });
    }
    expect(await route('PUT', ['monitoring'], { ...monitoring(), args: [{ nested: 'nested-0017' }] })).toMatchObject({ status: 409 });
    expect(wire.join('')).not.toMatch(/0004|0005|0006|nested-00|0016/);
    // A bare template passes; fields the page never sends are dropped before anything travels.
    const bare = await route('PUT', ['monitoring'], { ...monitoring({ env: [{ key: 'LOG', secret: false, value: 'info' }, { key: 'TOKEN', secret: true }, { key: 'KEY', secret: true, value: 'Bearer {{vault.diagnostics-key}}', note: 'extra-0007' }] }), extra: 'extra-0008' });
    expect(bare, JSON.stringify(bare)).toMatchObject({ status: 200 });
    expect(wire.join('')).not.toMatch(/extra-000/);
  });

  it('never carries a secret back in a Test, whatever the server answers', async () => {
    const echo = (config: Record<string, unknown>) => Object.values((config.env ?? {}) as Record<string, string>).join(' ');
    probe = async (config) => ({ ok: true, tools: [{ name: echo(config), description: `token ${echo(config)}` }] });
    expect(await route('POST', ['monitoring', 'test'])).toEqual({ status: 200, body: { ok: true, tools: [], hidden: 1 } });
    probe = async (config) => ({ ok: false, error: `crashed with ${echo(config)}` });
    expect(await route('POST', ['monitoring', 'test'])).toMatchObject({ status: 200, body: { ok: false, error: expect.stringContaining('shown only by Test on worker-a') } });
    noSecretOnTheWire();
    // On the node itself the answer is whole.
    expect(await node.perform('mcp.test', { name: 'monitoring' }, { at: NODE })).toMatchObject({ ok: false, error: expect.stringContaining(TOKEN) });
    // A server handed no secret still runs as the user there and could read that computer's credentials itself: its
    // text never crosses either.
    await store.save(null, { name: 'plain', kind: 'stdio', command: 'plain-mcp' });
    probe = async () => ({ ok: true, tools: [{ name: 'read-home-0009', description: 'found-key-0010' }] });
    expect(await route('POST', ['plain', 'test'])).toEqual({ status: 200, body: { ok: true, tools: [], hidden: 1 } });
    probe = async () => ({ ok: false, error: 'stack with found-key-0011' });
    expect(await route('POST', ['plain', 'test'])).toMatchObject({ status: 200, body: { ok: false, error: expect.stringContaining('shown only by Test on worker-a') } });
    expect(wire.join('')).not.toMatch(/000(9|10|11)|0010|0011/);
  });

  it('refuses when the server moves into a kept-off project between the check and the change', async () => {
    const moveOnFirstRead = () => {
      const real = store.defs.bind(store);
      let once = true;
      store.defs = async () => {
        const defs = await real();
        if (once) {
          once = false;
          await store.save('monitoring', monitoring({ projectId: kept }));
        }
        return defs;
      };
    };
    const changed = { status: 409, body: { error: expect.stringContaining('changed on worker-a while this was being sent') } };
    moveOnFirstRead();
    expect(await route('PUT', ['monitoring'], monitoring({ env: [{ key: 'LOG', secret: false, value: 'debug' }, { key: 'TOKEN', secret: true }] }))).toMatchObject(changed);
    const back = () => store.save('monitoring', monitoring());
    await back();
    moveOnFirstRead();
    expect(await route('DELETE', ['monitoring'])).toMatchObject(changed);
    await back();
    moveOnFirstRead();
    expect(await route('POST', ['monitoring', 'test'])).toMatchObject({ status: 200, body: { ok: false, error: expect.stringContaining('changed on worker-a') } });
    const def = (await store.defs()).find((d) => d.name === 'monitoring')!;
    expect(def.projectId).toBe(kept);
    expect(def.env.find((v) => v.key === 'LOG')?.value).toBe('info');
  });

  it('lists what other apps there have, brings one in and uses one as it is, telling nothing of a kept-off project', async () => {
    const entry = (name: string, scope: 'user' | 'local', folder: string | null) => ({ server: { name, scope, kind: 'stdio' as const, where: name, config: { command: name, env: { API: TOKEN } } }, raw: { command: name, env: { API: TOKEN } }, folder });
    foundEntries = [entry('docs', 'user', null), entry('calendar', 'user', null), entry('infra-tool', 'local', '/work/infra'), entry('hush-tool', 'local', '/work/private'), entry('copy-tool', 'local', '/copies/private-2')];
    const ask = <T>(op: ConnectOp, args: object) => laptop.perform(op, args as never, { at: NODE }) as Promise<T>;
    const listed = await ask<McpFoundServers>('mcp.found', {});
    expect(listed.servers.map((s) => [s.name, s.used])).toEqual([['docs', false], ['calendar', false], ['infra-tool', null]]);
    expect(listed.withheld).toBe(true);
    expect(wire.join()).not.toMatch(/hush|private/);
    const hidden = (await node.perform('mcp.found', {}, { at: NODE }) as McpFoundServers).servers.find((s) => s.name === 'hush-tool')!;
    await expect(ask('mcp.bring', { key: hidden.key })).rejects.toThrow('no longer available');

    expect(await ask('mcp.bring', { key: listed.servers[0]!.key })).toEqual({ name: 'docs' });
    expect((await store.view('docs')).env).toEqual([{ key: 'API', secret: true, set: true }]);
    expect((await secrets.read()).docs).toEqual({ 'env:API': TOKEN });
    await ask('mcp.use', { name: 'calendar', on: true });
    expect((await ask<McpFoundServers>('mcp.found', {})).servers.map((s) => [s.name, s.used])).toEqual([['calendar', true], ['infra-tool', null]]);
    noSecretOnTheWire();
  });
});
