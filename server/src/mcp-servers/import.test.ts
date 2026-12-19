import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { importableConfigs } from '../claude-config.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { defaultSetup, patchDefaultSetup } from '../workspace-settings.ts';
import { Workspace } from '../workspace.ts';
import { threadConfig } from '@kestrel/provider-codex/adapter/config';
import { mcpServersRoute } from './api.ts';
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
    const request = (method: string, body = {}) => mcpServersRoute(['api', 'mcp-servers', 'sources', 'import'], method, async () => body, { store, discover: paths => importableConfigs(paths, home) });
    const listed = await request('GET');
    expect(listed?.body).toHaveLength(3);
    expect(JSON.stringify(listed)).not.toContain(secret);
    const body = { name: 'ha', nameInKestrel: 'shared-ha', scope: 'local', folder: '/old/project' };
    expect(await request('POST', body)).toEqual({ status: 201, body: { name: 'shared-ha' } });
    expect(await request('GET')).toMatchObject({ body: expect.arrayContaining([expect.objectContaining({ name: 'ha', scope: 'user' })]) });
    expect((await request('GET'))?.body).toHaveLength(2);
    await expect(request('POST', { ...body, nameInKestrel: 'another-name' })).rejects.toThrow('already');
    await store.save('shared-ha', { name: 'shared-ha', kind: 'stdio', command: 'ha-mcp', env: [{ key: 'HA_TOKEN' }] });
    expect((await request('GET'))?.body).toHaveLength(2);
    const discovered = importableConfigs([], home).filter(e => e.folder === '/old/project').map(e => e.server);
    const both = await store.forSession({ loadSettings: true, mcpServers: ['ha', 'shared-ha'] }, null, discovered, '/old/project');
    expect(Object.keys(both.mcpServers)).toEqual(['shared-ha']);
    expect((await ws.projectSetup(owner.id)).setup.mcpServers).toContain('shared-ha');
    expect((await ws.projectSetup(unrelated.id)).setup.mcpServers).not.toContain('shared-ha');
    expect((await ws.defaultSetup()).mcpServers).not.toContain('shared-ha');
    await patchDefaultSetup(db, { names: ['calendar'], enabled: true, loadSettings: false });
    expect(await ws.projectSetup(owner.id)).toEqual({
      inherits: true, setup: { loadSettings: false, mcpServers: ['ha', 'calendar', 'shared-ha'] },
    });
    await patchDefaultSetup(db, { names: ['calendar'], enabled: false, loadSettings: true });
    expect((await ws.projectSetup(owner.id)).setup).toEqual({ loadSettings: true, mcpServers: ['ha', 'shared-ha'] });
    expect(readFileSync(file, 'utf8')).toBe(source);
    await expect(request('POST', body)).rejects.toThrow('already');
    await expect(request('POST', { name: 'remote', nameInKestrel: 'remote', scope: 'codex', folder: null })).rejects.toThrow('bearer_token_env_var');
    rmSync(file);
    expect((await store.forSession(await defaultSetup(db), null, [], null)).mcpServers).toEqual({});
    const setup = await patchDefaultSetup(db, { names: ['shared-ha'], enabled: true });
    const session = await store.forSession(setup, null, [], null);
    expect(threadConfig({ setup: { ...setup, ...session, inProject: false }, configuredServers: [], kestrelUrl: null })['mcp_servers.shared-ha']).toEqual({ command: 'ha-mcp', args: [], env: { HA_TOKEN: secret } });
    expect(JSON.stringify(await store.list())).not.toContain(secret);
    await expect(request('POST', body)).rejects.toThrow('no longer available');
    writeFileSync(file, source);
    await store.remove('shared-ha');
    expect((await request('GET'))?.body).toHaveLength(3);
    const global = await request('POST', { name: 'ha', nameInKestrel: 'ha', scope: 'user', folder: null });
    expect(global?.body).toEqual({ name: 'ha-2' });
    expect((await ws.projectSetup(owner.id)).setup.mcpServers).not.toContain('ha-2');
    expect((await ws.projectSetup(unrelated.id)).setup.mcpServers).toContain('ha-2');
    expect((await ws.defaultSetup()).mcpServers).toContain('ha-2');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('changing session defaults preserves other servers and applies at startup', async () => {
  const db = memoryPersistence();
  const secrets = memorySecrets();
  const store = new McpServerStore(db, secrets);
  await store.save(null, { name: 'docs', kind: 'stdio', command: 'docs-mcp' });
  await store.save(null, { name: 'issues', kind: 'stdio', command: 'issues-mcp' });
  const workspace = new Workspace(db);
  const project = await workspace.addProject({ name: 'Custom', path: '/tmp/custom', isGit: false });
  await workspace.setProjectSetup(project.id, { loadSettings: true, mcpServers: ['docs'] });
  await patchDefaultSetup(db, { names: ['docs'], enabled: false });
  await patchDefaultSetup(db, { loadSettings: false });

  const restored = new McpServerStore(db, secrets);
  const setup = await defaultSetup(db);
  expect(setup).toEqual({ loadSettings: false, mcpServers: ['issues'] });
  expect(await workspace.projectSetup(project.id)).toEqual({ inherits: false, setup: { loadSettings: true, mcpServers: ['docs'] } });
  const session = await restored.forSession(setup, null, [], null);
  const config = threadConfig({ setup: { ...setup, ...session, inProject: true }, configuredServers: [], kestrelUrl: null });
  expect(config).toMatchObject({ project_doc_max_bytes: 0, 'mcp_servers.issues': { command: 'issues-mcp' } });
  expect(config).not.toHaveProperty(['mcp_servers.docs']);
  await patchDefaultSetup(db, { names: ['docs'], enabled: true });
  expect(await defaultSetup(db)).toEqual({ loadSettings: false, mcpServers: ['issues', 'docs'] });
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
