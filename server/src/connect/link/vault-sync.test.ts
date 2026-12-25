import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { awayIdOfFolder, awayIdOfRepo } from '@kestrel/agent-contract/connect';
import { fileShareStore } from '../../kestrel-vault/store.ts';
import { memorySecrets } from '../../mcp-servers/secrets.ts';
import { McpServerStore, MCP_SERVERS_KEY } from '../../mcp-servers/store.ts';
import { until } from '../../test-agent.ts';
import { createProject } from '../../project-store.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { account, closeDesks, laptopWindow } from './two-desks.ts';
import { sealJson } from './vault.ts';

const PATH = '/api/connect/vault';
const VALUE = '  vault-private-sentinel:\r\n    - café\n\n';

afterEach(async () => {
  await closeDesks();
  vi.restoreAllMocks();
});

describe('account Vault', () => {
  it('exchanges inventory and values through the ordinary window and authenticated peer routes', async () => {
    const errors = vi.spyOn(console, 'error');
    const { laptop, mini, relay, quiesce } = await account({}, { accountVault: true });
    const source = await laptopWindow(laptop);
    const peer = await laptopWindow(mini);
    const copy = fileShareStore(mini.sharePath!, Buffer.alloc(32, 1));
    const poll = async () => {
      mini.desk.secretSync!.kick();
      await quiesce();
    };

    expect((await source.call('POST', PATH, { local: mini.id(), name: 'Wrong account', project: null, format: 'Text', value: VALUE })).status).toBe(409);
    expect((await source.call('POST', PATH, { local: laptop.id(), name: 'Build credentials', project: 'absent', format: 'YAML', value: VALUE })).status).toBeGreaterThanOrEqual(400);
    expect((await source.call('POST', PATH, { local: laptop.id(), name: 'Build credentials', project: null, format: 'YAML', value: VALUE })).status).toBe(201);
    const { items: [item] } = await source.get(PATH);
    expect(item).toMatchObject({ name: 'Build credentials', projects: [], format: 'YAML', revision: 1, access: [laptop.id()] });
    const reveal = (window: typeof source, local: string, revision: number) =>
      window.call('POST', `${PATH}/${item.id}/reveal`, { local, revision });
    expect((await reveal(source, laptop.id(), 1)).body).toEqual({ value: VALUE });
    expect((await reveal(source, mini.id(), 1)).status).toBe(409);
    await poll();
    expect((await peer.get(PATH)).items).toMatchObject([item]);
    expect(copy.read()[0]?.value).toBeNull();
    expect((await reveal(peer, mini.id(), 1)).status).toBe(409);

    const change = (revision: number, access: string[]) => peer.call('PUT', PATH + '/' + item.id, { local: mini.id(), revision, access });
    expect((await change(1, [mini.id()])).status).toBe(204);
    await poll();
    expect(copy.read()[0]).toMatchObject({ item: { revision: 2, access: [mini.id()] }, value: VALUE });
    expect((await reveal(peer, mini.id(), 2)).body).toEqual({ value: VALUE });
    expect((await reveal(peer, mini.id(), 1)).status).toBe(409);
    expect((await reveal(source, laptop.id(), 2)).status).toBe(409);
    expect(readFileSync(mini.sharePath!).includes(Buffer.from(VALUE))).toBe(false);
    expect((await change(1, [laptop.id()])).status).toBeGreaterThanOrEqual(400);
    expect((await change(2, ['untrusted'])).status).toBeGreaterThanOrEqual(400);
    await expect(laptop.desk.secretSync!.answer('untrusted', { inventory: true })).rejects.toThrow('no longer in your Kestrel account');

    let partitioned = true;
    relay.lose((text) => partitioned && JSON.parse(text).to === laptop.id());
    expect((await source.call('PUT', PATH + '/' + item.id, { local: laptop.id(), revision: 2, access: [] })).status).toBe(204);
    expect(await laptop.desk.secretSync!.answer(mini.id(), { inventory: true })).toMatchObject([{ revision: 3, access: [] }]);
    expect(await laptop.desk.secretSync!.answer(mini.id(), { id: item.id, revision: 3 })).toMatchObject({ value: null });
    await poll();
    expect(copy.read()[0]?.value).toBe(VALUE);
    partitioned = false;
    await poll();
    expect(copy.read()[0]).toMatchObject({ item: { revision: 3, access: [] }, value: null });
    expect((await reveal(peer, mini.id(), 3)).status).toBe(409);

    const project = await createProject(laptop.workspace, { name: 'Build' });
    const another = await createProject(laptop.workspace, { name: 'Docs' });
    const projects = [project.id, another.id].sort();
    const scoped = { local: laptop.id(), name: 'Build credentials', projects, format: 'JSON', value: '{"fake":true}' };
    const created = await source.call('POST', PATH, { ...scoped, projects: [project.id, another.id, project.id] });
    expect(created.status).toBe(201);
    const projectSecret = created.body!;
    const scopes = projects.map((id) => awayIdOfFolder(laptop.id(), id)).sort();
    expect(projectSecret.projects).toEqual(scopes);
    await poll();
    expect((await peer.get(PATH)).items).toEqual(expect.arrayContaining([expect.objectContaining({ projects: scopes, format: 'JSON' })]));
    expect(await laptop.desk.secretSync!.answer(mini.id(), { inventory: true })).toMatchObject([{ project: null }]);
    expect((await source.call('POST', PATH, { ...scoped, projects: [another.id] })).status).toBe(409);
    const editProjects = (next: string[]) => source.call('PUT', `${PATH}/${projectSecret.id}`, {
      local: laptop.id(), revision: 1, access: [laptop.id()], projects: next,
    });
    expect((await editProjects(['absent'])).status).toBe(409);
    expect((await editProjects([another.id])).status).toBe(204);
    await poll();
    expect((await peer.get(PATH)).items).toEqual(expect.arrayContaining([expect.objectContaining({ projects: [awayIdOfFolder(laptop.id(), another.id)] })]));
    expect(await laptop.desk.secretSync!.answer(mini.id(), { inventory: true })).toEqual(expect.arrayContaining([expect.objectContaining({ project: another.id })]));

    const visible = JSON.stringify([relay.carried, await source.get(PATH), await peer.get(PATH), await mini.workspace.state(), errors.mock.calls]);
    for (const sentinel of ['vault-private-sentinel', Buffer.from(VALUE).toString('base64')]) expect(visible).not.toContain(sentinel);

    expect((await change(3, [mini.id()])).status).toBe(204);
    await poll();
    expect(copy.read().some((record) => record.value === VALUE)).toBe(true);
    expect((await peer.call('POST', '/api/connect/sign-out')).status).toBe(200);
    expect(copy.read()).toEqual([]);
    expect(await peer.get(PATH)).toMatchObject({ local: null, items: [] });
  });

  it('compares one inventory per peer and clears missing or removed replicas', async () => {
    const { laptop, mini, service, quiesce } = await account({}, { accountVault: true });
    const source = laptop.desk.secretSync!;
    const recipient = mini.desk.secretSync!;
    const from = fileShareStore(laptop.sharePath!, Buffer.alloc(32, 1));
    const to = fileShareStore(mini.sharePath!, Buffer.alloc(32, 1));
    const item = await source.create({ name: 'Fixture', projects: [], format: 'Text', value: VALUE });
    await source.change(item.id, { revision: 1, access: [mini.id()] });
    const poll = async () => { recipient.kick(); await quiesce(); };
    await poll();
    expect(to.read()[0]?.value).toBe(VALUE);
    const answer = vi.spyOn(source, 'answer');
    await poll();
    expect(answer.mock.calls).toEqual([[mini.id(), { inventory: 'projects' }]]);
    from.write([]);
    await poll();
    expect(to.read()).toEqual([]);

    const second = await source.create({ name: 'Fixture two', projects: [], format: 'Text', value: VALUE });
    await source.change(second.id, { revision: 1, access: [mini.id()] });
    await poll();
    expect(to.read()[0]?.value).toBe(VALUE);
    service.sockets.find((socket) => socket.deviceId === mini.id() && socket.closedWith === null)!.events.closed(4001, 'removed');
    await until(() => mini.desk.wasRemoved(), 'the recipient was removed');
    await quiesce();
    expect(to.read()).toEqual([]);
  });

  it('grants a new secret to the chosen computers in the write that makes it, refusing one that is not trusted', async () => {
    const { laptop, mini, quiesce } = await account({}, { accountVault: true });
    const source = laptop.desk.secretSync!;
    const to = fileShareStore(mini.sharePath!, Buffer.alloc(32, 1));
    await expect(source.create({ name: 'Stranger', projects: [], format: 'Text', value: VALUE, access: [laptop.id(), 'not-a-computer'] }))
      .rejects.toThrow('A selected computer is no longer trusted.');
    expect((await source.view()).items).toEqual([]);
    const item = await source.create({ name: 'Shared', projects: [], format: 'Text', value: VALUE, access: [laptop.id(), mini.id()] });
    expect(item).toMatchObject({ revision: 1, access: [laptop.id(), mini.id()] });
    mini.desk.secretSync!.kick();
    await quiesce();
    expect(to.read()[0]?.value).toBe(VALUE);
  });

  it('rotates a value and its access set in one write at the source, also when asked from another computer', async () => {
    const { laptop, mini, quiesce } = await account({}, { accountVault: true });
    const source = laptop.desk.secretSync!;
    const from = fileShareStore(laptop.sharePath!, Buffer.alloc(32, 1));
    const to = fileShareStore(mini.sharePath!, Buffer.alloc(32, 1));
    const item = await source.create({ name: 'Rotated', projects: [], format: 'Text', value: 'old-value' });
    // A computer that is not trusted is refused before anything is written: the value and access set stay.
    await expect(source.change(item.id, { revision: 1, rotate: { replacement: { format: 'Text', value: VALUE }, access: [laptop.id(), 'not-a-computer'] } }))
      .rejects.toThrow('A selected computer is no longer trusted.');
    expect(from.read()[0]).toMatchObject({ value: 'old-value', item: { revision: 1, access: [laptop.id()] } });
    // Asked from the Mac mini, which may not yet read it: the source writes the new value and the grant together.
    mini.desk.secretSync!.kick();
    await quiesce();
    const rotated = await mini.desk.secretSync!.change(item.id, { revision: 1, rotate: { replacement: { format: 'Text', value: VALUE }, access: [laptop.id(), mini.id()] } });
    expect(rotated).toMatchObject({ revision: 2, access: [laptop.id(), mini.id()] });
    expect(from.read()[0]).toMatchObject({ value: VALUE, item: { revision: 2 } });
    mini.desk.secretSync!.kick();
    await quiesce();
    expect(to.read().find((row) => row.item.id === item.id)?.value).toBe(VALUE);
  });

  it('renames and replaces secrets on the source and syncs the new revision to granted peers', async () => {
    const { laptop, mini, relay, quiesce } = await account({}, { accountVault: true });
    const source = await laptopWindow(laptop);
    const peer = await laptopWindow(mini);
    const original = await laptop.desk.secretSync!.create({ name: 'Original name', projects: [], format: 'Text', value: VALUE });
    await laptop.desk.secretSync!.create({ name: 'Existing name', projects: [], format: 'Text', value: 'fixture' });
    await laptop.desk.secretSync!.change(original.id, { revision: 1, access: [laptop.id(), mini.id()] });
    const poll = async () => { mini.desk.secretSync!.kick(); await quiesce(); };
    await poll();

    const path = `${PATH}/${original.id}`;
    const update = (window: typeof source, local: string, revision: number, edit: unknown) =>
      window.call('PUT', path, { local, revision, edit });
    const reveal = (window: typeof source, local: string, revision: number) =>
      window.call('POST', `${path}/reveal`, { local, revision });
    expect((await update(source, laptop.id(), 2, {})).status).toBe(400);
    expect((await update(source, laptop.id(), 2, { replacement: { value: 'x'.repeat(16_385), format: 'Text' } })).status).toBe(400);
    expect((await update(peer, mini.id(), 2, { name: 'Existing name' })).status).toBe(409);
    expect((await update(source, laptop.id(), 2, { name: 'Renamed', displayName: 'Readable label', description: 'A sample description' })).body).toMatchObject({
      name: 'Renamed', revision: 3, access: [laptop.id(), mini.id()], format: 'Text', displayName: 'Readable label', description: 'A sample description',
    });
    await poll();
    expect((await reveal(peer, mini.id(), 3)).body).toEqual({ value: VALUE });

    const value = 'replacement-sentinel: café\r\n  # keep whitespace  \r\n';
    const edit = { name: 'Rotated', replacement: { value, format: 'YAML' } };
    expect((await update(peer, mini.id(), 2, edit)).status).toBe(409);
    const saved = await update(peer, mini.id(), 3, edit);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ name: 'Rotated', format: 'YAML', revision: 4, access: [laptop.id(), mini.id()], displayName: 'Readable label', description: 'A sample description' });
    expect((await reveal(peer, mini.id(), 4)).body).not.toEqual({ value: VALUE });
    expect((await reveal(source, laptop.id(), 4)).body).toEqual({ value });
    await poll();
    expect((await reveal(peer, mini.id(), 4)).body).toEqual({ value });
    expect(JSON.stringify([relay.carried, saved.body, await source.get(PATH), await peer.get(PATH)])).not.toContain('replacement-sentinel');
    expect(readFileSync(laptop.sharePath!).includes(Buffer.from(value))).toBe(false);
    expect(readFileSync(mini.sharePath!).includes(Buffer.from(value))).toBe(false);
    const project = await createProject(mini.workspace, { name: 'For this secret' });
    expect((await peer.call('PUT', path, {
      local: mini.id(), revision: 4, access: [mini.id()], projects: [project.id], agentAccess: 'projects',
    })).status).toBe(204);
    expect((await peer.get(PATH)).items.find(({ id }: { id: string }) => id === original.id)).toMatchObject({
      revision: 5, access: [mini.id()], projects: [awayIdOfFolder(mini.id(), project.id)], agentAccess: 'projects', displayName: 'Readable label',
    });
    const cleared = await update(peer, mini.id(), 5, { displayName: null, description: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body).not.toHaveProperty('displayName');
    expect(cleared.body).not.toHaveProperty('description');
  });

  it('reads a legacy protected record and syncs with a legacy inventory response', async () => {
    const { laptop, mini, quiesce } = await account({}, { accountVault: true });
    const source = laptop.desk.secretSync!;
    const project = await createProject(laptop.workspace, { name: 'Build' });
    const item = await source.create({ name: 'Legacy secret', projects: [project.id], format: 'Text', value: VALUE });
    await source.change(item.id, { revision: 1, access: [mini.id()] });
    const key = Buffer.alloc(32, 1);
    const [record] = fileShareStore(laptop.sharePath!, key).read();
    const { projects: _projects, agentAccess: _agentAccess, ...legacyItem } = record!.item;
    writeFileSync(laptop.sharePath!, sealJson(key, { version: 2, records: [
      { ...record, item: { ...legacyItem, project: project.id } },
    ] }));

    const answer = source.answer.bind(source);
    vi.spyOn(source, 'answer').mockImplementation((peer, args) => {
      if ('inventory' in args && args.inventory === 'projects') throw new Refused('The Vault request is invalid.');
      return answer(peer, args);
    });
    mini.desk.secretSync!.kick();
    await quiesce();
    const scope = [awayIdOfFolder(laptop.id(), project.id)];
    expect((await source.view()).items[0]?.projects).toEqual(scope);
    expect((await mini.desk.secretSync!.view()).items[0]?.projects).toEqual(scope);
    expect(mini.desk.secretSync!.reveal(item.id, 2)).toEqual({ value: VALUE });
  });

  it('resolves MCP references on the running machine and project and clears deleted replicas', async () => {
    const { laptop, mini, quiesce } = await account({}, { accountVault: true });
    const project = await createProject(laptop.workspace, { name: 'Build' });
    const clone = await createProject(mini.workspace, { name: 'Worker build' });
    const other = await createProject(mini.workspace, { name: 'Build' });
    const repo = 'example.test/team/build';
    vi.spyOn(laptop.workspace.repos, 'ofProject').mockImplementation(async (candidate) => candidate.id === project.id ? [repo] : []);
    vi.spyOn(mini.workspace.repos, 'ofProject').mockImplementation(async (candidate) => candidate.id === clone.id ? [repo] : []);
    const source = laptop.desk.secretSync!;
    const recipient = mini.desk.secretSync!;
    await source.create({ name: 'TOKEN', projects: [], format: 'Text', value: 'fixture-app-wide' });
    const secret = await source.create({ name: 'TOKEN', projects: [project.id], format: 'Text', value: 'fixture-first', agentAccess: 'projects' });
    const store = new McpServerStore(mini.persistence, memorySecrets(), (id) => recipient.credentials(id));
    const remote = { name: 'remote', kind: 'http', url: 'https://example.test/mcp' };
    const input = [{ key: 'Authorization', secret: false, value: 'Bearer {{vault.TOKEN}}' }];
    await expect(store.save(null, { ...remote, headers: [{ key: 'Authorization', value: 'Bearer {{vault.TOKEN' }] })).rejects.toThrow('complete Vault reference');
    expect(await store.save(null, { ...remote, headers: input })).toMatchObject({ headers: [{ key: 'Authorization', secret: true, vaultTemplate: true, set: true }] });
    await store.save(null, { name: 'local', kind: 'stdio', command: 'demo-mcp', env: [{ key: 'TOKEN', vaultId: secret.id }] });
    const setup = { loadSettings: true, mcpServers: ['remote', 'local'] };
    const start = (projectId: string | null) => store.forSession(setup, null, [], null, projectId);
    const poll = async () => { recipient.kick(); await quiesce(); };
    await poll();
    expect((await start(clone.id)).handed).toMatchObject([{ missing: ['Authorization'] }, { missing: ['TOKEN'] }]);
    await source.change(secret.id, { revision: 1, access: [mini.id()] });
    await poll();
    expect((await start(clone.id)).mcpServers).toMatchObject({
      remote: { headers: { Authorization: 'Bearer fixture-first' } },
      local: { env: { TOKEN: 'fixture-first' } },
    });
    expect((await recipient.view()).projects).toContainEqual({ id: awayIdOfRepo(repo), name: 'Worker build', localId: clone.id });
    expect((await recipient.agentRead('TOKEN', clone.id)).read()).toEqual({ value: 'fixture-first' });
    await expect(recipient.agentRead('TOKEN', other.id)).rejects.toThrow();
    expect((await start(other.id)).handed).toMatchObject([{ missing: ['Authorization'] }, { missing: ['TOKEN'] }]);
    expect((await start(null)).handed).toMatchObject([{ missing: ['Authorization'] }, { missing: ['TOKEN'] }]);
    expect(await store.configOf('remote')).not.toHaveProperty('headers');
    expect(await store.fillValues('remote', { Authorization: 'should not overwrite' })).toMatchObject({ copied: [] });
    // A template that is one reference is part of the definition, which the account shares; no value is in it.
    expect(await mini.persistence.getSetting(MCP_SERVERS_KEY)).toContain('Bearer {{vault.TOKEN}}');
    expect(await mini.persistence.getSetting(MCP_SERVERS_KEY)).not.toContain('fixture-');
    expect(JSON.stringify(await store.list())).not.toContain('fixture-first');
    await source.change(secret.id, { revision: 2, edit: { replacement: { value: 'fixture-rotated', format: 'Text' } } });
    await poll();
    expect((await start(clone.id)).mcpServers.remote?.headers).toEqual({ Authorization: 'Bearer fixture-rotated' });
    const remoteWindow = await laptopWindow(mini);
    const remove = (revision: number) => remoteWindow.call('DELETE', `${PATH}/${secret.id}`, { local: mini.id(), revision });
    expect((await remove(2)).status).toBe(409);
    expect((await remove(3)).status).toBe(204);
    expect((await source.view()).items.some(({ id }) => id === secret.id)).toBe(false);
    expect((await recipient.view()).items.some(({ id }) => id === secret.id)).toBe(false);
    expect((await start(clone.id)).handed).toMatchObject([{ missing: ['Authorization'] }, { missing: ['TOKEN'] }]);
  });

  it('reads a granted secret right after a restart, before the account’s devices are read again', async () => {
    const { laptop, mini, quiesce } = await account({}, { accountVault: true });
    const source = laptop.desk.secretSync!;
    await source.create({ name: 'TOKEN', projects: [], format: 'Text', value: 'fixture-kept', access: [laptop.id(), mini.id()] });
    await source.create({ name: 'LOCAL', projects: [], format: 'Text', value: 'fixture-withheld' });
    mini.desk.secretSync!.kick();
    await quiesce();

    // Kestrel is closed and opened again with Kestrel Connect away: its device list has not been read.
    const again = await mini.restartOffline();
    expect(again.keys.memberIds()).toEqual([]);
    const credentials = await again.secretSync!.credentials(null);
    expect(credentials?.byName('TOKEN')).toBe('fixture-kept');
    expect(credentials?.byName('LOCAL')).toBeUndefined();
    expect(again.otherComputers()).toEqual([{ id: laptop.id(), name: 'MacBook Pro' }]);
  });

  it('keeps a computer removed here denied after a restart, when Kestrel Connect never took the removal', async () => {
    const { service, laptop, mini, quiesce } = await account({}, { accountVault: true });
    await laptop.desk.secretSync!.create({ name: 'TOKEN', projects: [], format: 'Text', value: 'fixture-kept', access: [laptop.id(), mini.id()] });
    mini.desk.secretSync!.kick();
    await quiesce();
    const token = async (desk: typeof mini.desk) => (await desk.secretSync!.credentials(null))?.byName('TOKEN');
    expect(await token(mini.desk)).toBe('fixture-kept');

    vi.spyOn(service, 'removeDevice').mockRejectedValue(new Error('Connect is down'));
    await expect(mini.desk.removeDevice(laptop.id())).rejects.toThrow('can no longer reach this computer');
    expect(await token(mini.desk)).toBeUndefined();

    const again = await mini.restartOffline();
    // The keyring kept from before still lists it: the removal kept beside it is what denies it.
    expect(again.keys.member(laptop.id())).not.toBeNull();
    expect(again.otherComputers()).toEqual([]);
    expect(await token(again)).toBeUndefined();
  });

  it('asks Kestrel Connect to remove a device only once the removal is saved here, and saves it when removed again', async () => {
    const { service, laptop, mini, quiesce } = await account({}, { accountVault: true });
    await laptop.desk.secretSync!.create({ name: 'TOKEN', projects: [], format: 'Text', value: 'fixture-kept', access: [laptop.id(), mini.id()] });
    mini.desk.secretSync!.kick();
    await quiesce();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const asked = vi.spyOn(service, 'removeDevice');
    vi.spyOn(mini.vault, 'write').mockRejectedValueOnce(new Error('the disk is full'));

    // Connect is reachable, and is not asked: the device stays listed, so it can be removed again.
    await expect(mini.desk.removeDevice(laptop.id())).rejects.toThrow('could not save the removal here');
    expect(asked).not.toHaveBeenCalled();
    expect(mini.desk.view().devices.some((d) => d.id === laptop.id())).toBe(true);
    // Denied at once all the same, but not in what a restart reads.
    expect(mini.desk.otherComputers()).toEqual([]);
    expect((await mini.vault.read()).removed ?? []).toEqual([]);

    asked.mockRejectedValueOnce(new Error('Connect is down'));
    await expect(mini.desk.removeDevice(laptop.id())).rejects.toThrow('Remove it again when Connect is back.');
    expect((await mini.vault.read()).removed).toEqual([laptop.id()]);
    const again = await mini.restartOffline();
    expect((await again.secretSync!.credentials(null))?.byName('TOKEN')).toBeUndefined();
  });

  it('applies direct agent access and requires a fresh one-time approval', async () => {
    const { laptop } = await account({}, { accountVault: true });
    const { runtime, fake } = laptop;
    const vault = laptop.desk.secretSync!;
    const project = await createProject(laptop.workspace, { name: 'Build' });
    await vault.create({ name: 'Scoped', projects: [project.id], format: 'Text', value: VALUE, agentAccess: 'projects' });
    await expect(vault.agentRead('Scoped', null)).rejects.toThrow('unavailable');
    expect((await vault.agentRead('Scoped', project.id)).read()).toEqual({ value: VALUE });
    await vault.create({ name: 'Never', projects: [], format: 'Text', value: VALUE });
    await expect(vault.agentRead('Never', null)).rejects.toThrow('agent access policy');
    await vault.create({ name: 'Any', projects: [project.id], format: 'Text', value: VALUE, agentAccess: 'any' });
    await expect(vault.agentRead('Any', null)).rejects.toThrow('unavailable');
    expect((await vault.agentRead('Any', project.id)).read()).toEqual({ value: VALUE });
    await vault.create({ name: 'Scoped approval', projects: [project.id], format: 'Text', value: VALUE, agentAccess: 'approval' });
    await expect(vault.agentRead('Scoped approval', null)).rejects.toThrow('unavailable');
    expect((await vault.agentRead('Scoped approval', project.id)).approvalRequired).toBe(true);
    await vault.create({ name: 'Ask', projects: [], format: 'Text', value: VALUE, agentAccess: 'approval' });

    runtime.vault = vault;
    fake.hold = true;
    const session = await runtime.start({ agent: 'claude', projectId: null, prompt: 'Fixture task' });
    const read = runtime.toolsFor(session.id)!.host.vaultRead!;
    const ask = async (optionId: 'allow' | 'deny') => {
      const result = read('Ask').then(({ text }) => text, (error: Error) => error.message);
      const card = () => runtime.overlay(session.id)?.messages.find(({ input }) => input?.tool === 'vault_read' && !input.resolved)?.input;
      await until(() => Boolean(card()), 'the Vault approval is visible');
      expect(card()?.detail).not.toContain('vault-private-sentinel');
      await runtime.answer(session.id, card()!.id, { optionId });
      return result;
    };
    expect(await ask('deny')).toMatch(/not approved/);
    expect(await ask('allow')).toBe(VALUE);
    expect(await ask('deny')).toMatch(/not approved/);
    expect(JSON.stringify(runtime.overlay(session.id))).not.toContain('vault-private-sentinel');
    await runtime.stop(session.id);
  });

  it.each(['sign-out', 'leave', 'removal'] as const)('keeps a damaged protected store intact during %s', async (action) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { laptop, service, quiesce } = await account({}, { accountVault: true });
    const window = await laptopWindow(laptop);
    const path = laptop.sharePath!;
    writeFileSync(path, 'broken protected file');
    expect((await window.call('GET', PATH)).status).toBeGreaterThanOrEqual(400);
    if (action === 'sign-out') {
      expect((await window.call('POST', '/api/connect/sign-out')).status).toBe(200);
      expect(laptop.desk.view().account.state).toBe('signed-out');
    } else if (action === 'leave') {
      expect(await laptop.desk.leaveAccount()).toBe('left');
      expect(laptop.desk.view().account.state).toBe('signed-out');
      expect(laptop.desk.device()).toBeNull();
    } else {
      service.sockets.find((socket) => socket.deviceId === laptop.id() && socket.closedWith === null)!.events.closed(4001, 'removed');
      await quiesce();
      expect(laptop.desk.wasRemoved()).toBe(true);
      expect(laptop.desk.device()).toBeNull();
    }
    expect(errors).toHaveBeenCalledWith('[kestrel] Vault could not clear received copies.');
    expect(readFileSync(path, 'utf8')).toBe('broken protected file');
  });
});
