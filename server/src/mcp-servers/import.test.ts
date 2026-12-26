import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { importableConfigs } from '../claude-config.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { defaultSetup, patchDefaultSetup } from '../workspace-settings.ts';
import { Workspace } from '../workspace.ts';
import { threadConfig } from '@kestrel/provider-codex/adapter/config';
import { FoundServers } from './found.ts';
import type { McpFoundServer } from '@kestrel/agent-contract/connect';
import { memorySecrets } from './secrets.ts';
import { McpServerStore } from './store.ts';

test('imports the selected folder definition independently of its source, with credentials kept off the wire', async () => {
  const home = mkdtempSync(join(tmpdir(), 'kestrel-import-'));
  try {
    const secret = 'example-test-secret';
    const file = join(home, '.claude.json');
    const source = JSON.stringify({ mcpServers: { ha: { command: 'other' } }, projects: { '/old/project': { mcpServers: {
      ha: { command: 'ha-mcp', env: { HA_TOKEN: secret } },
    } } } });
    writeFileSync(file, source);
    mkdirSync(join(home, '.codex'));
    writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.remote]\nurl="https://example.test/mcp"\nbearer_token_env_var="TOKEN"');
    const db = memoryPersistence();
    const store = new McpServerStore(db, memorySecrets());
    const ws = new Workspace(db);
    const owner = await ws.addProject({ name: 'Owner', path: '/old/project', isGit: false });
    const unrelated = await ws.addProject({ name: 'Other', path: '/other', isGit: false });
    await ws.setDefaultSetup({ loadSettings: true, mcpServers: ['ha'] });
    const found = new FoundServers({ store: () => store, projects: async () => (await ws.state()).projects, keptOff: () => [], setup: ws, discover: paths => importableConfigs(paths, home) });
    const list = async () => (await found.list(null)).servers;
    const entry = async (name: string, scope: string) => (await list()).find(e => e.name === name && e.scope === scope) as McpFoundServer;
    expect(await list()).toHaveLength(3);
    expect(JSON.stringify(await list())).not.toContain(secret);
    expect([(await entry('ha', 'user')).used, (await entry('ha', 'local')).used, (await entry('remote', 'codex')).used]).toEqual([true, null, false]);
    const { key } = await entry('ha', 'local');
    // A folder's own, used by that project's sessions: it is that project's.
    expect(await found.bring({ key }, null)).toEqual({ name: 'ha-2' });
    expect(await store.defs()).toMatchObject([{ name: 'ha-2', projectId: owner.id }]);
    expect(await list()).toHaveLength(2);
    await expect(found.bring({ key }, null)).rejects.toThrow('already been imported');
    await store.save('ha-2', { name: 'ha-2', kind: 'stdio', command: 'ha-mcp', env: [{ key: 'HA_TOKEN' }], projectId: owner.id });
    expect(await list()).toHaveLength(2);
    const discovered = importableConfigs([], home).filter(e => e.folder === '/old/project').map(e => e.server);
    const session = async (id: string | null) => store.forSession(id ? (await ws.projectSetup(id)).setup : await defaultSetup(db), id, discovered, '/old/project');
    expect(Object.keys((await session(owner.id)).mcpServers)).toEqual(['ha-2']);
    expect(Object.keys((await session(unrelated.id)).mcpServers)).toEqual([]);
    const given = await session(owner.id);
    expect(threadConfig({ setup: { loadSettings: true, ...given, inProject: true }, configuredServers: [], kestrelUrl: null })['mcp_servers.ha-2']).toEqual({ command: 'ha-mcp', args: [], env: { HA_TOKEN: secret } });
    expect(JSON.stringify(await store.list())).not.toContain(secret);
    expect(readFileSync(file, 'utf8')).toBe(source);
    await expect(found.bring({ key: (await entry('remote', 'codex')).key }, null)).rejects.toThrow('bearer_token_env_var');

    // One sessions use as it is, switched off and on again without touching the rest.
    await found.use('remote', true, null);
    expect((await ws.defaultSetup()).mcpServers).toEqual(['ha', 'remote']);
    await found.use('remote', false, null);
    expect((await ws.defaultSetup()).mcpServers).toEqual(['ha']);
    await expect(found.use('nothing', true, null)).rejects.toThrow('no longer available');

    rmSync(file);
    await expect(found.bring({ key }, null)).rejects.toThrow('no longer available');
    writeFileSync(file, source);
    await store.remove('ha-2');
    expect(await list()).toHaveLength(3);
    // The one for every project, on by default: on in every project it was on in.
    expect(await found.bring({ key: (await entry('ha', 'user')).key }, null)).toEqual({ name: 'ha-2' });
    expect((await ws.projectSetup(owner.id)).setup.mcpServers).not.toContain('ha-2');
    expect((await ws.projectSetup(unrelated.id)).setup.mcpServers).toContain('ha-2');
    expect((await ws.defaultSetup()).mcpServers).toContain('ha-2');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('one no session used until now is on where it is brought in: everywhere, or in its folder’s project', async () => {
  const db = memoryPersistence();
  const store = new McpServerStore(db, memorySecrets());
  const ws = new Workspace(db);
  const owner = await ws.addProject({ name: 'Owner', path: '/work/owner', isGit: false });
  const custom = await ws.addProject({ name: 'Custom', path: '/work/custom', isGit: false });
  await ws.setProjectSetup(custom.id, { loadSettings: true, mcpServers: [] });
  const entry = (name: string, scope: 'user' | 'project', folder: string | null) => ({ server: { name, scope, kind: 'stdio' as const, where: name, config: { command: name } }, raw: { command: name }, folder });
  const entries = [entry('docs', 'user', null), entry('build', 'project', '/work/custom')];
  const found = new FoundServers({ store: () => store, projects: async () => (await ws.state()).projects, keptOff: () => [], setup: ws, discover: () => entries });
  for (const { key } of (await found.list(null)).servers) await found.bring({ key }, null);
  expect(await store.defs()).toMatchObject([{ name: 'docs', projectId: null }, { name: 'build', projectId: custom.id }]);
  expect((await ws.projectSetup(owner.id)).setup.mcpServers).toEqual(['docs']);
});

test('changing session defaults preserves other servers and applies at startup', async () => {
  const db = memoryPersistence();
  const secrets = memorySecrets();
  const store = new McpServerStore(db, secrets);
  await store.save(null, { name: 'issues', kind: 'stdio', command: 'issues-mcp' });
  const workspace = new Workspace(db);
  const project = await workspace.addProject({ name: 'Custom', path: '/tmp/custom', isGit: false });
  await workspace.setProjectSetup(project.id, { loadSettings: true, mcpServers: [] });
  await patchDefaultSetup(db, { loadSettings: false });

  const restored = new McpServerStore(db, secrets);
  const setup = await defaultSetup(db);
  expect(setup).toEqual({ loadSettings: false, mcpServers: ['issues'] });
  expect(await workspace.projectSetup(project.id)).toEqual({ inherits: false, setup: { loadSettings: true, mcpServers: [] } });
  const session = await restored.forSession(setup, null, [], null);
  expect(threadConfig({ setup: { ...setup, ...session, inProject: true }, configuredServers: [], kestrelUrl: null })).toMatchObject({ project_doc_max_bytes: 0, 'mcp_servers.issues': { command: 'issues-mcp' } });
  expect((await restored.forSession((await workspace.projectSetup(project.id)).setup, project.id, [], null)).mcpServers).toEqual({});
});

test('renaming an imported global server preserves default and custom project switches', async () => {
  const db = memoryPersistence();
  const ws = new Workspace(db);
  const project = await ws.addProject({ name: 'Custom', path: '/tmp/custom', isGit: false });
  await ws.setDefaultSetup({ loadSettings: true, mcpServers: ['old'] });
  await ws.setProjectSetup(project.id, { loadSettings: true, mcpServers: [] });
  await new McpServerStore(db, memorySecrets()).save(null, { name: 'new-name', kind: 'stdio', command: 'serve' }, {
    key: JSON.stringify(['user', null, 'old']), name: 'old', appliesTo: () => true, keepOriginal: false,
  });
  expect((await ws.defaultSetup()).mcpServers).toEqual(['new-name']);
  expect((await ws.projectSetup(project.id)).setup.mcpServers).toEqual([]);
});

test('a server brought in runs on this computer alone, and is the account’s own when it has it already', async () => {
  const db = memoryPersistence();
  const machines = [{ id: 'laptop-1', name: 'Laptop' }, { id: 'node-2', name: 'Worker' }];
  const names = async () => ({ scopeOf: (id: string) => id, idsOf: (scope: string) => [scope] });
  const store = new McpServerStore(db, memorySecrets(), undefined, { names, keptOff: async () => [], here: () => machines[0]!, computers: () => machines.slice(1) });
  const source = { key: 'source-1', name: 'docs', appliesTo: () => true, keepOriginal: false };
  const docs = { name: 'docs', kind: 'http', url: 'https://docs.example.com/mcp', headers: [{ key: 'T', secret: true, value: 'typed-0001' }] };
  await store.save(null, docs, source);
  expect((await store.account()).servers[0]!.versions[0]).toMatchObject({ everyComputer: false, computers: ['laptop-1'] });
  await store.place('docs', { computers: ['node-2'] });
  expect(await store.defs()).toEqual([]);
  // Set up this computer finds the account has it: it runs here too, not a second one.
  await store.bring({ ...docs, headers: [{ key: 'T', secret: true }] });
  expect((await store.account()).servers[0]!.versions).toMatchObject([{ computers: ['laptop-1', 'node-2'] }]);
  await expect(store.bring({ ...docs, url: 'https://other.example.com/mcp' })).rejects.toThrow('already an MCP server named docs');
  await expect(store.save(null, docs)).rejects.toThrow('Open it to choose the computers');
  // Bring into Kestrel gives another server of that name the first free one.
  expect(await store.freeName(docs)).toBe('docs');
  expect(await store.freeName({ ...docs, url: 'https://other.example.com/mcp' })).toBe('docs-2');
  expect(await store.freeName({ ...docs, name: 'new-one' })).toBe('new-one');
  // Undo takes it off this computer only.
  await store.removeHere('docs');
  expect((await store.account()).servers[0]!.versions).toMatchObject([{ computers: ['node-2'] }]);
});
