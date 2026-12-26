// A server's variables over real desks with the real Vault: one value for all computers, each computer's own, a Save that
// creates and shares Vault secrets, a computer that is offline, one that joins without an account, and what never leaves.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { McpAccountList, McpSaved, McpValuesThere } from '@kestrel/agent-contract/connect';
import { Refused } from '@kestrel/agent-contract/core';
import { NotAnswered } from '@kestrel/held';
import { mcpServersRoute, type McpServersApi } from '../../mcp-servers/api.ts';
import { memorySecrets } from '../../mcp-servers/secrets.ts';
import { MCP_SERVERS_KEY, McpServerStore } from '../../mcp-servers/store.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { createProject } from '../../project-store.ts';
import { account, closeDesks, joinDesk, type Desk } from './two-desks.ts';

afterEach(closeDesks);

const HERE = 'fixture-value-for-laptop-01';
const THERE = 'fixture-value-for-mini-02';
const SHARED = 'fixture-value-for-everyone-03';
const files = { name: 'files', kind: 'stdio', command: 'node', args: ['files.mjs'] };

async function sync(...desks: Desk[]): Promise<void> {
  for (let pass = 0; pass < 2; pass++) for (const d of desks) await d.desk.mcpSync!.run();
}
const start = () => account({}, { mcpServers: true, accountVault: true });

/** The routes of one desk, as its window calls them. */
function windowOf(d: Desk, extra: Partial<McpServersApi> = {}) {
  const api: McpServersApi = {
    store: d.mcp, vault: () => d.runtime.vault, found: d.runtime.mcpFound, statuses: d.runtime.mcpStatuses,
    perform: (op, args, at, timeoutMs) => d.runtime.held.perform(op, args as never, { at, ...(timeoutMs ? { timeoutMs } : {}) }),
    ...extra,
  };
  const call = async (method: string, path: string, body: object = {}) => (await mcpServersRoute(['api', 'mcp-servers', ...path.split('/').filter(Boolean)], method, async () => body as Record<string, unknown>, api))!.body;
  return {
    save: (ref: string | null, body: object) => call(ref ? 'PUT' : 'POST', ref ?? '', body) as Promise<McpSaved>,
    list: () => call('GET', 'account') as Promise<McpAccountList>,
    share: (ref: string, computer: string, name: string, as?: string) => call('POST', `${ref}/values/${computer}/share`, { name, ...(as ? { as } : {}) }) as Promise<{ vaultId: string; name: string }>,
    values: (ref: string, computer: string) => call('GET', `${ref}/values/${computer}`) as Promise<McpValuesThere>,
  };
}
const started = async (d: Desk, name = 'files') => (await d.mcp.forSession({ loadSettings: true, mcpServers: [name] }, null, [], null)).mcpServers[name] as { env?: Record<string, string>; headers?: Record<string, string> };
const kept = async (d: Desk) => JSON.stringify([await d.mcp.book.book(), await d.persistence.getSetting(MCP_SERVERS_KEY), await windowOf(d).list()]);

describe('each computer’s own value', () => {
  it('is set on another computer from this one, stays there, and is nowhere else', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { relay, laptop, mini } = await start();
    const saved = await windowOf(laptop).save(null, { ...files, computers: 'all', projects: 'all', env: [
      { key: 'API_TOKEN', secret: true, value: HERE, others: { [mini.id()]: THERE } },
      { key: 'CACHE_DIR', secret: true, plain: true, value: '/tmp/laptop', others: { [mini.id()]: '/tmp/mini' } },
    ] });
    expect(saved.left).toEqual([]);
    expect(await laptop.mcpSecrets.read()).toEqual({ files: { 'env:API_TOKEN': HERE, 'plain:env:CACHE_DIR': '/tmp/laptop' } });
    expect(await mini.mcpSecrets.read()).toEqual({ files: { 'env:API_TOKEN': THERE, 'plain:env:CACHE_DIR': '/tmp/mini' } });
    expect((await started(laptop)).env).toEqual({ API_TOKEN: HERE, CACHE_DIR: '/tmp/laptop' });
    expect((await started(mini)).env).toEqual({ API_TOKEN: THERE, CACHE_DIR: '/tmp/mini' });
    // A window is told that the secret is set, and shown the text of the one that is no secret.
    expect(await windowOf(laptop).values(saved.id, mini.id())).toEqual({ state: 'ready', values: { API_TOKEN: { set: true }, CACHE_DIR: { set: true, text: '/tmp/mini' } } });
    const seen = [JSON.stringify(saved), await kept(laptop), await kept(mini), JSON.stringify(relay.carried), JSON.stringify(logged.mock.calls)].join();
    for (const value of [HERE, THERE]) expect(seen).not.toContain(value);
  });

  it('is cleared there from here, and a secret made plain text is never shown', async () => {
    const { laptop, mini } = await start();
    const { save, values } = windowOf(laptop);
    const { id } = await save(null, { ...files, computers: 'all', projects: 'all', env: [{ key: 'API_TOKEN', secret: true, value: HERE, others: { [mini.id()]: THERE } }] });
    const plain = { key: 'API_TOKEN', secret: true, plain: true, value: 'words' };
    // Left out, the other computer would lose its value for nothing: refused, and it still has it.
    await expect(save(id, { ...files, env: [plain] })).rejects.toThrow('leave API_TOKEN with no value on Mac mini');
    expect((await started(mini)).env).toEqual({ API_TOKEN: THERE });
    await save(id, { ...files, env: [{ ...plain, others: { [mini.id()]: null } }] });
    await sync(laptop, mini);
    expect(await values(id, mini.id())).toEqual({ state: 'ready', values: { API_TOKEN: { set: false } } });
    expect((await started(mini)).env).toBeUndefined();
    // What it replaced is gone there, not kept for the day it is a secret again.
    expect(JSON.stringify(await mini.mcpSecrets.read())).not.toContain(THERE);
    await save(id, { ...files, env: [{ key: 'API_TOKEN', secret: true, plain: true, others: { [mini.id()]: 'other words' } }] });
    expect(await values(id, mini.id())).toMatchObject({ values: { API_TOKEN: { set: true, text: 'other words' } } });
    await save(id, { ...files, env: [{ key: 'API_TOKEN', secret: true, plain: true, others: { [mini.id()]: null } }] });
    expect(await values(id, mini.id())).toMatchObject({ values: { API_TOKEN: { set: false } } });
    expect((await started(laptop)).env).toEqual({ API_TOKEN: 'words' });
  });

  it('typed for another address is dropped, never carried along by a new value', async () => {
    const { laptop, mini } = await start();
    const search = { name: 'search', kind: 'http', url: 'https://one.example.com/mcp' };
    const own = (key: string, extra: object = {}) => ({ key, secret: true, ...extra });
    const { save } = windowOf(laptop);
    const { id } = await save(null, { ...search, projects: 'all', computers: 'all', headers: [own('X-One', { value: HERE, others: { [mini.id()]: THERE } }), own('X-Two')] });
    await save(id, { ...search, url: 'https://two.example.com/mcp', headers: [own('X-One'), own('X-Two')] });
    await sync(laptop, mini);
    expect((await started(mini, 'search')).headers).toBeUndefined();
    // While the old values are replaced they are marked as for no server, so a stop there pairs none with either address.
    const marks: (string | undefined)[] = [];
    const write = mini.mcpSecrets.write.bind(mini.mcpSecrets);
    const spy = vi.spyOn(mini.mcpSecrets, 'write').mockImplementation(async (all) => { marks.push((await mini.mcp.book.typedFor()).search); return write(all); });
    const { left } = await save(id, { ...search, url: 'https://two.example.com/mcp', headers: [own('X-One'), own('X-Two', { others: { [mini.id()]: 'second' } })] });
    expect(left).toEqual([]);
    expect(marks).toContain('-');
    expect(marks.every((mark) => mark === '-')).toBe(true);
    spy.mockRestore();
    expect((await started(mini, 'search')).headers).toEqual({ 'X-Two': 'second' });
  });

  it('goes only to the server it was saved with: one changed right after Save gets none of it, nor does a retry', async () => {
    const { relay, laptop, mini } = await start();
    const search = { name: 'search', kind: 'http', url: 'https://one.example.com/mcp' };
    const headers = [{ key: 'X-Key', secret: true, others: { [mini.id()]: THERE } }];
    const { save } = windowOf(laptop);
    const commit = laptop.mcp.commit.bind(laptop.mcp);
    vi.spyOn(laptop.mcp, 'commit').mockImplementationOnce(async (ref, raw) => {
      const saved = await commit(ref, raw);
      await laptop.mcp.save('search', { ...search, url: 'https://two.example.com/mcp', headers: [{ key: 'X-Key', secret: true }] });
      return saved;
    });
    const saved = await save(null, { ...search, projects: 'all', computers: 'all', headers });
    expect(saved.left).toEqual([{ key: 'X-Key', computer: mini.id(), reason: 'The server was changed after this was saved.' }]);
    expect(saved.server.url).toBe('https://one.example.com/mcp');
    await expect(save(saved.id, { ...search, headers, revision: saved.revision })).rejects.toThrow('changed while you were editing');
    await sync(laptop, mini);
    expect((await started(mini, 'search')).headers).toBeUndefined();
    expect(JSON.stringify([await mini.mcpSecrets.read(), relay.carried])).not.toContain(THERE);
  });

  it('waits for a computer that is offline: the rest is saved, it is said which, and the next Save finishes', async () => {
    const { service, relay, laptop, mini } = await start();
    const studio = await joinDesk(service, relay, laptop, 'Studio', undefined, { mcpServers: true, accountVault: true });
    await sync(laptop, mini, studio);
    await mini.desk.close();
    const row = { key: 'API_TOKEN', secret: true };
    const body = { ...files, projects: 'all', computers: 'all' };
    const saved = await windowOf(laptop).save(null, { ...body, env: [{ ...row, value: HERE, others: { [mini.id()]: THERE, [studio.id()]: 'for-studio' } }] });
    expect(saved.left).toEqual([{ key: 'API_TOKEN', computer: mini.id(), reason: expect.stringMatching(/offline|did not answer/) }]);
    expect((await started(studio)).env).toEqual({ API_TOKEN: 'for-studio' });
    expect(await windowOf(laptop).values(saved.id, mini.id())).toEqual({ state: 'offline' });
    // Again, with only what is left: the same answer, and nothing else is lost.
    const again = await windowOf(laptop).save(saved.id, { ...files, env: [{ ...row, others: { [mini.id()]: THERE } }] });
    expect(again.left).toHaveLength(1);
    expect((await started(laptop)).env).toEqual({ API_TOKEN: HERE });
    expect((await started(studio)).env).toEqual({ API_TOKEN: 'for-studio' });
  });
});

describe('one value for all computers', () => {
  it('made blank shared text is refused while another computer has its own, and that computer keeps it', async () => {
    const { laptop, mini } = await start();
    const { save } = windowOf(laptop);
    const { id } = await save(null, { ...files, computers: 'all', projects: 'all', env: [{ key: 'API_TOKEN', secret: true, others: { [mini.id()]: THERE } }] });
    await expect(save(id, { ...files, env: [{ key: 'API_TOKEN', secret: false, value: '' }] })).rejects.toThrow('leave API_TOKEN with no value on Mac mini');
    await sync(laptop, mini);
    expect((await started(mini)).env).toEqual({ API_TOKEN: THERE });
  });

  it('makes the Vault secret, shares it and saves the server in one step', async () => {
    const { relay, laptop, mini, quiesce } = await start();
    const saved = await windowOf(laptop).save(null, { name: 'search', kind: 'http', url: 'https://search.example.com/mcp', computers: 'all', projects: 'all', headers: [{ key: 'Authorization', secret: true, scheme: 'Bearer', create: { name: 'search-key', value: SHARED } }] });
    expect(saved).toMatchObject({ left: [], server: { headers: [{ key: 'Authorization', secret: true, scheme: 'Bearer', set: true, vaultId: expect.any(String) }] } });
    const item = (await laptop.desk.secretSync!.view()).items[0]!;
    expect(item).toMatchObject({ name: 'search-key', access: expect.arrayContaining([laptop.id(), mini.id()]), agentAccess: 'never' });
    await sync(laptop, mini);
    mini.desk.secretSync!.kick();
    await quiesce();
    for (const d of [laptop, mini]) expect((await started(d, 'search')).headers).toEqual({ Authorization: `Bearer ${SHARED}` });
    for (const d of [laptop, mini]) expect(await kept(d)).not.toContain(SHARED);
    expect(JSON.stringify([saved, relay.carried])).not.toContain(SHARED);
  });

  it('never overwrites a secret Vault has by the name, and leaves nothing behind when the server is refused', async () => {
    const { laptop, mini } = await start();
    const vault = laptop.desk.secretSync!;
    const held = await vault.create({ name: 'API_TOKEN', projects: [], format: 'Text', value: 'held-before' });
    const { save, list } = windowOf(laptop);
    const make = (name: string) => ({ key: 'API_TOKEN', secret: true, create: { name, value: SHARED } });
    const body = { ...files, projects: 'all', computers: 'all' };
    await expect(save(null, { ...body, env: [make('API_TOKEN')] })).rejects.toThrow('Vault already has a secret named API_TOKEN. Choose that secret, or give the new one another name.');
    expect(vault.reveal(held.id, 1)).toEqual({ value: 'held-before' });
    // The definition is refused after the secret was made: it is deleted again, so the next Save can make it.
    await expect(save(null, { ...body, command: '', env: [make('files-token')] })).rejects.toThrow(Refused);
    expect((await vault.view()).items.map((i) => i.name)).toEqual(['API_TOKEN']);
    // Vault refuses the share: the new secret beside it goes too, and the server is not there.
    const change = vi.spyOn(vault, 'change').mockRejectedValue(new Refused('Could not save.'));
    await expect(save(null, { ...body, env: [make('files-token'), { key: 'OTHER', secret: true, vaultId: held.id }] })).rejects.toThrow(/API_TOKEN could not be shared with .*, so the server was not saved/);
    expect((await vault.view()).items.map((i) => i.name)).toEqual(['API_TOKEN']);
    expect((await list()).servers).toEqual([]);
    change.mockRestore();
    await save(null, { ...body, env: [make('files-token'), { key: 'OTHER', secret: true, vaultId: held.id }] });
    expect((await vault.view()).items.map((i) => [i.name, [...i.access].sort()])).toEqual([['API_TOKEN', [laptop.id(), mini.id()].sort()], ['files-token', [laptop.id(), mini.id()].sort()]]);
  });

  it('keeps a Vault secret the saved server uses when this computer cannot write its values, and says which are left', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { laptop, mini } = await start();
    const { save, list } = windowOf(laptop);
    const url = 'https://one.example.com/mcp';
    const body = { name: 'search', kind: 'http', projects: 'all', computers: 'all' };
    const failing = () => vi.spyOn(laptop.mcpSecrets, 'write').mockRejectedValueOnce(new Error('disk full'));
    const own = { key: 'X-Key', secret: true };
    failing();
    const first = await save(null, { ...body, url, headers: [{ key: 'Authorization', secret: true, create: { name: 'search-key', value: SHARED } }, { ...own, value: HERE }] });
    expect(first.left).toEqual([{ key: 'X-Key', computer: laptop.id(), reason: 'MacBook Pro could not keep it.' }]);
    const item = (await laptop.desk.secretSync!.view()).items[0]!;
    expect(item.name).toBe('search-key');
    const shared = { key: 'Authorization', secret: true, vaultId: item.id };
    expect((await list()).servers[0]!.versions[0]!.revision).toBe(first.revision);
    // The same Save again, over what was saved, finishes it.
    expect((await save(first.id, { name: 'search', kind: 'http', url, revision: first.revision, headers: [shared, { ...own, value: HERE }] })).left).toEqual([]);
    expect((await started(laptop, 'search')).headers).toEqual({ Authorization: SHARED, 'X-Key': HERE });
    // A new address with a new value that could not be written: the old value is not given to it, now or later.
    failing();
    const moved = await save(first.id, { name: 'search', kind: 'http', url: 'https://two.example.com/mcp', headers: [shared, { ...own, value: 'the-new-one' }] });
    expect(moved.left).toHaveLength(1);
    expect((await started(laptop, 'search')).headers).toEqual({ Authorization: SHARED });
    await sync(laptop, mini);
    expect((await started(laptop, 'search')).headers).toEqual({ Authorization: SHARED });
  });

  it('goes on with a value nobody touched when a new address’s other value could not be written, and a retry finishes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { laptop, mini } = await start();
    const { save, list } = windowOf(laptop);
    const headers = (edited: object) => [{ key: 'X-Edited', secret: true, ...edited }, { key: 'X-Kept', secret: true }];
    const body = { name: 'search', kind: 'http' };
    const first = await save(null, { ...body, url: 'https://one.example.com/mcp', projects: 'all', computers: 'all', headers: [{ key: 'X-Edited', secret: true, value: 'old' }, { key: 'X-Kept', secret: true, value: HERE }] });
    const url = 'https://two.example.com/mcp';
    vi.spyOn(laptop.mcpSecrets, 'write').mockRejectedValueOnce(new Error('disk full'));
    const moved = await save(first.id, { ...body, url, headers: headers({ value: 'new' }) });
    expect(moved.left).toEqual([{ key: 'X-Edited', computer: laptop.id(), reason: 'MacBook Pro could not keep it.' }]);
    const asSet = [{ key: 'X-Edited', set: false }, { key: 'X-Kept', set: true }];
    expect(moved.server.headers).toMatchObject(asSet);
    expect((await started(laptop, 'search')).headers).toEqual({ 'X-Kept': HERE });
    // The passes that tidy up take the replaced value alone.
    await laptop.mcp.sweep();
    await sync(laptop, mini);
    expect(await laptop.mcpSecrets.read()).toEqual({ search: { 'header:X-Kept': HERE } });
    expect((await list()).servers[0]!.versions[0]!.server.headers).toMatchObject(asSet);
    // A second failure loses nothing either; then it is finished, and nothing is marked any more.
    vi.spyOn(laptop.mcpSecrets, 'write').mockRejectedValueOnce(new Error('disk full'));
    const again = { ...body, url, headers: headers({ value: 'new' }), revision: moved.revision };
    expect((await save(moved.id, again)).left).toHaveLength(1);
    expect((await save(moved.id, again)).left).toEqual([]);
    await laptop.mcp.sweep();
    expect((await started(laptop, 'search')).headers).toEqual({ 'X-Edited': 'new', 'X-Kept': HERE });
    // One that is written at once leaves no value marked for the next pass to take.
    expect((await save(moved.id, { ...body, url: 'https://three.example.com/mcp', headers: headers({ value: 'newer' }) })).left).toEqual([]);
    await laptop.mcp.sweep();
    expect((await started(laptop, 'search')).headers).toEqual({ 'X-Edited': 'newer', 'X-Kept': HERE });
  });

  it('replaces each computer’s own only when it is saved, and they do not come back', async () => {
    const { laptop, mini } = await start();
    const { save } = windowOf(laptop);
    const { id } = await save(null, { ...files, computers: 'all', projects: 'all', env: [{ key: 'API_TOKEN', secret: true, value: HERE, others: { [mini.id()]: THERE } }] });
    await save(id, { ...files, env: [{ key: 'API_TOKEN', secret: true, create: { name: 'shared', value: SHARED } }] });
    await sync(laptop, mini);
    for (const d of [laptop, mini]) expect(JSON.stringify(await d.mcpSecrets.read())).not.toMatch(new RegExp(`${HERE}|${THERE}`));
    await expect(save(id, { ...files, env: [{ key: 'API_TOKEN', secret: true }] })).rejects.toThrow('leave API_TOKEN with no value on MacBook Pro and Mac mini');
    await save(id, { ...files, env: [{ key: 'API_TOKEN', secret: true, clear: true, others: { [mini.id()]: null } }] });
    await sync(laptop, mini);
    for (const d of [laptop, mini]) expect((await started(d)).env).toBeUndefined();
  });
});

describe('one computer’s secret made the one for all', () => {
  const row = { key: 'API_TOKEN', secret: true };
  const body = { ...files, computers: 'all', projects: 'all' };

  it('goes from that computer to Vault itself: nobody who asked is told it, and every computer has it', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { relay, laptop, mini, quiesce } = await start();
    const { save, share, list } = windowOf(laptop);
    const { id } = await save(null, { ...body, env: [{ ...row, value: HERE, others: { [mini.id()]: THERE } }, { key: 'CACHE_DIR', secret: true, value: 'fixture-other-04' }] });
    const answer = await share(id, mini.id(), 'API_TOKEN', 'files-token');
    expect(answer).toEqual({ vaultId: expect.any(String), name: 'files-token' });
    await sync(mini, laptop);
    laptop.desk.secretSync!.kick();
    await quiesce();
    expect((await list()).servers[0]!.versions[0]!.server.env).toMatchObject([{ key: 'API_TOKEN', secret: true, vaultId: answer.vaultId, set: true }, { key: 'CACHE_DIR', secret: true, set: true }]);
    expect((await laptop.desk.secretSync!.view()).items).toMatchObject([{ name: 'files-token', source: mini.id(), agentAccess: 'never', projects: [] }]);
    expect((await started(laptop)).env).toEqual({ API_TOKEN: THERE, CACHE_DIR: 'fixture-other-04' });
    expect((await started(mini)).env).toEqual({ API_TOKEN: THERE });
    // What each had of its own is gone, and the value is in no answer, list, record or log.
    expect(JSON.stringify([await laptop.mcpSecrets.read(), await mini.mcpSecrets.read()])).not.toMatch(new RegExp(`${HERE}|${THERE}`));
    expect([JSON.stringify(answer), await kept(laptop), await kept(mini), JSON.stringify(relay.carried), JSON.stringify(logged.mock.calls)].join()).not.toMatch(new RegExp(`${HERE}|${THERE}`));
  });

  it('works for this computer’s own too', async () => {
    const { laptop, mini } = await start();
    const { save, share } = windowOf(laptop);
    const { id } = await save(null, { ...body, env: [{ ...row, value: HERE, others: { [mini.id()]: THERE } }] });
    expect((await share(id, laptop.id(), 'API_TOKEN')).name).toBe('API_TOKEN');
    expect((await started(laptop)).env).toEqual({ API_TOKEN: HERE });
  });

  it('is refused, with the server and Vault as they were, when it cannot be done', async () => {
    const { laptop, mini } = await start();
    const { save, share } = windowOf(laptop);
    const { id } = await save(null, { ...body, env: [{ ...row, others: { [mini.id()]: THERE } }, { key: 'DIR', secret: true, plain: true, others: { [mini.id()]: '/srv' } }] });
    await expect(share(id, laptop.id(), 'API_TOKEN')).rejects.toThrow('MacBook Pro has no value of its own for API_TOKEN.');
    await expect(share(id, mini.id(), 'DIR')).rejects.toThrow('DIR is plain text');
    await expect(share(id, mini.id(), 'OTHER')).rejects.toThrow('OTHER is not one of');
    const vault = mini.desk.secretSync!;
    const held = await vault.create({ name: 'API_TOKEN', projects: [], format: 'Text', value: 'held-before' });
    await expect(share(id, mini.id(), 'API_TOKEN')).rejects.toThrow('Vault already has a secret named API_TOKEN. Choose that secret, or give the new one another name.');
    // The definition cannot be saved after the secret was made: the secret goes again.
    vi.spyOn(mini.mcp.book, 'edit').mockRejectedValue(new Refused('Try again.'));
    await expect(share(id, mini.id(), 'API_TOKEN', 'files-token')).rejects.toThrow('Try again.');
    vi.restoreAllMocks();
    expect((await vault.view()).items.map((i) => i.id)).toEqual([held.id]);
    expect((await started(mini)).env).toEqual({ API_TOKEN: THERE, DIR: '/srv' });
  });

  it('says so when that computer is offline, does not know how, or is too slow to say', async () => {
    const { laptop, mini } = await start();
    const { save, share } = windowOf(laptop);
    const { id } = await save(null, { ...body, env: [{ ...row, others: { [mini.id()]: THERE } }] });
    const perform = vi.spyOn(laptop.runtime.held, 'perform');
    perform.mockRejectedValueOnce(new Refused('A phone cannot ask for "mcp.value.share": it is not something Kestrel Connect does.'));
    await expect(share(id, mini.id(), 'API_TOKEN')).rejects.toThrow(/runs an older Kestrel\. Update Kestrel there/);
    perform.mockRejectedValueOnce(new NotAnswered('late', true));
    await expect(share(id, mini.id(), 'API_TOKEN')).rejects.toThrow(/did not answer in time\. It may have moved/);
    perform.mockRestore();
    await mini.desk.close();
    await expect(share(id, mini.id(), 'API_TOKEN')).rejects.toThrow(/Mac mini is offline|did not answer in time/);
  });

  it('is refused for a server of a project off Kestrel Connect, asked there or here', async () => {
    const { laptop, mini } = await start();
    const project = await createProject(mini.workspace, { name: 'Secretive' });
    const saved = await windowOf(mini).save(null, { ...files, computers: [mini.id()], projects: [project.id], env: [{ ...row, value: THERE }] });
    await sync(mini, laptop);
    const asked = (await mini.mcp.askable(mini.id()))[0]!;
    await mini.desk.setHeld({ keptOff: [project.id] });
    const now = (await mini.mcp.account()).servers[0]!.id;
    await expect(windowOf(mini).share(now, mini.id(), 'API_TOKEN')).rejects.toThrow('off Kestrel Connect');
    await expect(laptop.runtime.held.perform('mcp.value.share', { id: asked.id, key: asked.key, name: 'API_TOKEN', as: 'API_TOKEN' }, { at: mini.id() })).rejects.toThrow('Kestrel Connect');
    expect((await mini.desk.secretSync!.view()).items).toEqual([]);
    expect(saved.left).toEqual([]);
  });
});

describe('one computer’s secret taken for all by Save', () => {
  const row = { key: 'API_TOKEN', secret: true };
  const body = { ...files, computers: 'all', projects: 'all' };
  const take = (computer: string, name = 'files-token', key = 'API_TOKEN') => ({ ...row, create: { name, from: { computer, key } } });
  async function two(opts: Partial<McpServersApi> = {}) {
    const desks = await start();
    const { laptop, mini } = desks;
    const { id } = await windowOf(laptop).save(null, { ...body, env: [{ ...row, value: HERE, others: { [mini.id()]: THERE } }, { key: 'MODE', secret: false, value: 'one' }] });
    await sync(laptop, mini);
    const version = async () => (await windowOf(laptop).list()).servers[0]!.versions[0]!;
    const save = async (env: object[], extra: object = {}, revision?: string) => windowOf(laptop, opts).save(id, { ...files, env, revision: revision ?? (await version()).revision, ...extra });
    return { ...desks, id, version, save };
  }

  it('puts it in Vault there and saves the rest, all in one step', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { relay, laptop, mini, version, save, quiesce } = await two();
    const saved = await save([take(mini.id()), { key: 'MODE', secret: false, value: 'two' }], { args: ['other.mjs'] });
    expect(saved.left).toEqual([]);
    expect((await version()).server).toMatchObject({ args: ['other.mjs'], env: [{ key: 'API_TOKEN', vaultId: expect.any(String) }, { key: 'MODE', value: 'two' }] });
    await sync(laptop, mini);
    laptop.desk.secretSync!.kick();
    await quiesce();
    expect((await started(laptop)).env).toEqual({ API_TOKEN: THERE, MODE: 'two' });
    expect((await started(mini)).env).toEqual({ API_TOKEN: THERE, MODE: 'two' });
    expect([JSON.stringify(saved), await kept(laptop), await kept(mini), JSON.stringify(relay.carried), JSON.stringify(logged.mock.calls)].join()).not.toMatch(new RegExp(`${HERE}|${THERE}`));
  });

  it('takes this computer’s own, and under another variable name', async () => {
    const { laptop, version, save } = await two();
    await save([{ ...take(laptop.id()), key: 'NEW_TOKEN' }, { key: 'MODE', secret: false, value: 'one' }]);
    expect((await version()).server.env).toMatchObject([{ key: 'NEW_TOKEN', vaultId: expect.any(String) }, { key: 'MODE' }]);
    expect((await started(laptop)).env).toEqual({ NEW_TOKEN: HERE, MODE: 'one' });
  });

  it('puts nothing in Vault for a save that would be refused anyway', async () => {
    const { mini, version, save } = await two();
    const before = await version();
    await expect(save([take(mini.id()), { key: 'not usable', secret: false, value: 'x' }])).rejects.toThrow('not a usable');
    await expect(save([take(mini.id())], {}, 'an-older-one')).rejects.toThrow('changed while you were editing it');
    await expect(save([{ ...row, create: { name: 'x', from: { computer: mini.id() } } }])).rejects.toThrow('Choose which computer');
    await expect(save([take('nobody')])).rejects.toThrow('not in your Kestrel account');
    expect(await version()).toEqual(before);
    expect((await mini.desk.secretSync!.view()).items).toEqual([]);
  });

  it('says exactly what was saved when the rest cannot be, and the server keeps a value everywhere', async () => {
    const { laptop, mini, version, save, quiesce } = await two();
    vi.spyOn(laptop.mcp, 'commit').mockRejectedValueOnce(new Refused('No room.'));
    await expect(save([take(mini.id()), { key: 'MODE', secret: false, value: 'two' }])).rejects.toThrow('No room. API_TOKEN from Mac mini is now in Vault as files-token, and every computer that runs files uses it. The rest was not saved.');
    expect((await version()).server.env).toMatchObject([{ key: 'API_TOKEN', vaultId: expect.any(String) }, { key: 'MODE', value: 'one' }]);
    laptop.desk.secretSync!.kick();
    await quiesce();
    expect((await started(laptop)).env).toEqual({ API_TOKEN: THERE, MODE: 'one' });
  });

  it('reads again before it says anything of an answer that never came', async () => {
    const { laptop, mini, version, save } = await two({ readWithinMs: 5000 });
    const real = laptop.runtime.held.perform.bind(laptop.runtime.held);
    // Done there, and the answer lost: the save goes on.
    const perform = vi.spyOn(laptop.runtime.held, 'perform').mockImplementationOnce(async (op, args, at) => { await real(op, args as never, at); throw new NotAnswered('late', true); });
    expect((await save([take(mini.id()), { key: 'MODE', secret: false, value: 'two' }])).left).toEqual([]);
    expect((await version()).server.env).toMatchObject([{ key: 'API_TOKEN', vaultId: expect.any(String) }, { key: 'MODE', value: 'two' }]);
    perform.mockRestore();
  });

  it('says that it is not known when nothing shows either way, and that nothing else was saved', async () => {
    const { laptop, mini, version, save } = await two({ readWithinMs: 200 });
    const before = await version();
    const perform = vi.spyOn(laptop.runtime.held, 'perform').mockRejectedValueOnce(new NotAnswered('late', true));
    await expect(save([take(mini.id()), { key: 'MODE', secret: false, value: 'two' }])).rejects.toThrow(/did not answer in time, so it is not known whether API_TOKEN is in Vault/);
    expect(await version()).toEqual(before);
    perform.mockRejectedValueOnce(new NotAnswered('off', false));
    await expect(save([take(mini.id())])).rejects.toThrow('Mac mini is offline');
    expect(await version()).toEqual(before);
    perform.mockRestore();
  });

  it('is not for a server that is not there yet', async () => {
    const { laptop } = await start();
    await expect(windowOf(laptop).save(null, { ...body, env: [take(laptop.id())] })).rejects.toThrow('has no value yet');
  });
});

describe('a server of the same name', () => {
  const search = { name: 'search', kind: 'http', url: 'https://account.example.com/mcp' };
  const own = (extra: object = {}) => ({ key: 'X-Key', secret: true, ...extra });

  it('that this computer keeps to itself is not what a save of the account’s one answers, and keeps its values', async () => {
    const { laptop, mini } = await start();
    const { save, list } = windowOf(laptop);
    const { id } = await save(null, { ...search, projects: 'all', computers: [mini.id()], headers: [own()] });
    // Its address holds a key, so it stays on this computer; its header has the same name as the account's.
    const secretive = { name: 'search', kind: 'http', url: `https://private.example.com/mcp?token=${SHARED}`, headers: [own({ value: HERE })], projectId: null };
    await laptop.mcp.saveHere(null, secretive);
    expect([...(await laptop.mcp.private())]).toEqual(['search']);
    await sync(laptop, mini);
    await mini.desk.close();
    const values = JSON.stringify(await laptop.mcpSecrets.read());
    const url = 'https://account-two.example.com/mcp';
    const saved = await save(id, { ...search, url, headers: [own({ others: { [mini.id()]: THERE } })] });
    expect(saved.left).toMatchObject([{ key: 'X-Key', computer: mini.id() }]);
    expect(saved.id).toBe(id);
    expect(saved.server).toMatchObject({ kind: 'http', url, headers: [{ key: 'X-Key', set: false }] });
    expect(JSON.stringify(saved)).not.toContain('private.example');
    // The one here has what it had, and only it says so.
    expect(JSON.stringify(await laptop.mcpSecrets.read())).toBe(values);
    expect((await started(laptop, 'search')).headers).toEqual({ 'X-Key': HERE });
    const all = (await list()).servers.filter((s) => s.name === 'search');
    expect(all.map((s) => [s.stays === null, s.versions[0]!.server.headers.map((v) => v.set)]).sort()).toEqual([[false, [true]], [true, [false]]]);
    // A value for this computer has nowhere to go: nothing is saved.
    await expect(save(id, { ...search, url: 'https://three.example.com/mcp', headers: [own({ value: 'lost' })] })).rejects.toThrow('runs its own server named search');
    expect(JSON.stringify([await laptop.mcpSecrets.read(), await list()])).not.toMatch(/lost|three\.example/);
  });

  it('and the same address, for a project off Kestrel Connect, does not make the account’s one read as set', async () => {
    const { laptop, mini } = await start();
    const { save, list } = windowOf(laptop);
    await save(null, { ...search, projects: 'all', computers: [mini.id()], headers: [own()] });
    const secretive = await createProject(laptop.workspace, { name: 'Secretive' });
    await laptop.desk.setHeld({ keptOff: [secretive.id] });
    await laptop.mcp.saveHere(null, { ...search, headers: [own({ value: HERE })], projectId: secretive.id });
    const set = (await list()).servers.map((s) => [s.stays, s.versions[0]!.server.headers[0]!.set]);
    expect(set).toHaveLength(2);
    expect(set).toEqual(expect.arrayContaining([[null, false], ['project', true]]));
  });

  it.each(['another address', 'the same address'])('that is off here, with %s, keeps its values through every save of the account’s one', async (which) => {
    const { laptop, mini } = await start();
    const { save, list } = windowOf(laptop);
    const { id } = await save(null, { ...search, projects: 'all', computers: [mini.id()], headers: [own()] });
    const secretive = await createProject(laptop.workspace, { name: 'Secretive' });
    await laptop.desk.setHeld({ keptOff: [secretive.id] });
    const url = which === 'the same address' ? search.url : 'https://private.example.com/mcp';
    await laptop.mcp.saveHere(null, { ...search, url, headers: [own({ value: HERE })], projectId: secretive.id });
    const theirs = async (stays: string | null) => (await list()).servers.find((s) => s.stays === stays)!;
    const off = await theirs('project');
    await laptop.mcp.place(off.id, { computers: [] });
    expect(await laptop.mcp.defs()).toEqual([]);
    const values = { search: { 'header:X-Key': HERE } };
    const twoSlots = [own(), { key: 'X-Two', secret: true }];

    // Edited while it runs elsewhere only, then chosen for this computer: neither takes them, uses them or clears them.
    await save(id, { ...search, headers: twoSlots });
    await laptop.mcp.sweep();
    expect(await laptop.mcpSecrets.read()).toEqual(values);
    await laptop.mcp.place(id, { computers: 'all' });
    await save(id, { ...search, headers: [{ key: 'X-Two', secret: true }] });
    await save(id, { ...search, headers: twoSlots });
    await laptop.mcp.sweep();
    expect(await laptop.mcpSecrets.read()).toEqual(values);
    expect((await started(laptop, 'search')).headers).toBeUndefined();
    expect((await theirs(null)).versions[0]!.server.headers.map((v) => v.set)).toEqual([false, false]);
    expect((await theirs('project')).versions[0]!.server.headers.map((v) => v.set)).toEqual([true]);
    // One typed for it here has no place: refused, from this window and from another computer's.
    const typed = [own({ value: 'account-value' }), { key: 'X-Two', secret: true }];
    await expect(save(id, { ...search, headers: typed })).rejects.toThrow('keeps values for another server named search');
    await sync(laptop, mini);
    const fromMini = await windowOf(mini).save(id, { ...search, headers: [own({ others: { [laptop.id()]: 'account-value' } }), { key: 'X-Two', secret: true }] });
    expect(fromMini.left).toEqual([{ key: 'X-Key', computer: laptop.id(), reason: expect.stringContaining('keeps values for another server') }]);
    await expect(laptop.mcp.fillValues('search', { 'X-Key': 'account-value' })).rejects.toThrow('keeps values for another server');
    expect(await laptop.mcpSecrets.read()).toEqual(values);

    // Saved itself while it is off, it has them still.
    const again = await save(off.id, { ...search, url, headers: [own()] });
    expect(again.server.headers[0]!.set).toBe(true);
    expect(await laptop.mcpSecrets.read()).toEqual(values);
    // Removed, its values go with it and are never the other's, which has the place now.
    await laptop.mcp.remove(off.id);
    expect((await started(laptop, 'search')).headers).toBeUndefined();
    expect(JSON.stringify(await laptop.mcpSecrets.read())).not.toContain(HERE);
    expect((await save(id, { ...search, headers: typed })).left).toEqual([]);
    expect((await started(laptop, 'search')).headers).toEqual({ 'X-Key': 'account-value' });
  });

  it('added after it was removed is not changed by what was typed for the first', async () => {
    const { laptop } = await start();
    const { save, list } = windowOf(laptop);
    const body = { ...search, projects: 'all', computers: 'all', headers: [own()] };
    const first = await save(null, body);
    await laptop.mcp.remove(first.id);
    const second = await save(null, body);
    for (const revision of [first.revision, second.revision]) {
      await expect(save(first.id, { ...search, headers: [own({ value: HERE })], revision })).rejects.toThrow('search was removed or replaced while you were editing it.');
    }
    expect((await list()).servers.map((s) => s.versions[0]!.revision)).toEqual([second.revision]);
    expect(JSON.stringify(await laptop.mcpSecrets.read())).not.toContain(HERE);
  });
});

describe('values an older Kestrel wrote in this folder', () => {
  const search = { name: 'search', kind: 'http', url: 'https://one.example.com/mcp', projectId: null };
  const A = { key: 'A', secret: true }, B = { key: 'B', secret: true };

  it.each(['another server is saved', 'the server itself is saved', 'cleanup runs', 'the account’s changes arrive'])('are kept when, before anything reads its list, %s', async (first) => {
    const [db, secrets] = [memoryPersistence(), memorySecrets()];
    const store = new McpServerStore(db, secrets);
    await store.save(null, { ...search, computers: [store.me()], headers: [{ ...A, value: HERE }] });
    // It keeps the list in the shape it knows, and values by server name: a new header, and a new server.
    const legacy = { ...search, env: [], headers: [A, B] };
    await db.putSetting(MCP_SERVERS_KEY, JSON.stringify([legacy, { ...legacy, name: 'added', url: 'https://added.example.com/mcp', headers: [A] }]));
    // It switches on each server it adds.
    await db.putSetting('project-setup', JSON.stringify({ '*': { loadSettings: true, mcpServers: ['search', 'added'] } }));
    await secrets.write({ search: { 'header:A': HERE, 'header:B': THERE }, added: { 'header:A': SHARED } });

    if (first === 'another server is saved') await store.save(null, { ...search, name: 'unrelated', headers: [] });
    if (first === 'the server itself is saved') await store.save('search', { ...search, headers: [A, B] });
    if (first === 'cleanup runs') await store.sweep();
    if (first === 'the account’s changes arrive') { const { book } = store.synced(); const read = await book.book(); await book.saveBook({ ...read, 's|elsewhere|gone': [1, true] }, read); }

    await store.sweep();
    expect(await secrets.read()).toMatchObject({ search: { 'header:A': HERE, 'header:B': THERE }, added: { 'header:A': SHARED } });
    const { mcpServers } = await store.forSession({ loadSettings: true, mcpServers: ['search', 'added'] }, null, [], null);
    expect(mcpServers).toMatchObject({ search: { headers: { A: HERE, B: THERE } }, added: { headers: { A: SHARED } } });
    // One it took out is still cleaned up.
    await db.putSetting(MCP_SERVERS_KEY, JSON.stringify([{ ...legacy, headers: [A] }]));
    await store.sweep();
    expect(await secrets.read()).toMatchObject({ search: { 'header:A': HERE } });
    expect(JSON.stringify(await secrets.read())).not.toMatch(new RegExp(`${THERE}|${SHARED}`));
  });

  it('are kept when its list cannot be read, whatever is saved', async () => {
    const [db, secrets] = [memoryPersistence(), memorySecrets()];
    const store = new McpServerStore(db, secrets);
    await store.save(null, { ...search, headers: [{ ...A, value: HERE }] });
    const values = { search: { 'header:A': HERE, 'header:B': THERE } };
    await secrets.write(values);
    await db.putSetting(MCP_SERVERS_KEY, JSON.stringify([{ name: 'search', kind: 'of-a-later-version' }]));
    await store.sweep();
    await expect(store.save(null, { ...search, name: 'unrelated', headers: [] })).rejects.toThrow('cannot read');
    expect(await secrets.read()).toEqual(values);
  });
});

describe('Undo of values copied from another computer', () => {
  const server = { name: 'search', kind: 'http', url: 'https://one.example.com/mcp', projectId: null, headers: [{ key: 'A', secret: true }, { key: 'B', secret: true }] };
  const made = async () => {
    const secrets = memorySecrets();
    const store = new McpServerStore(memoryPersistence(), secrets);
    await store.save(null, server);
    return { secrets, store, copy: await store.fillValues('search', { A: HERE, B: THERE }) };
  };

  it('clears what was copied, and not a value entered since', async () => {
    const { secrets, store, copy } = await made();
    expect(copy.copied).toEqual(['A', 'B']);
    await store.save('search', { ...server, headers: [{ key: 'A', secret: true, value: 'entered-since' }, { key: 'B', secret: true }] });
    await copy.undo();
    expect(await secrets.read()).toEqual({ search: { 'header:A': 'entered-since' } });
    await expect(copy.undo()).rejects.toThrow('can no longer be undone');
    expect(await secrets.read()).toEqual({ search: { 'header:A': 'entered-since' } });
  });

  it.each(['a save', 'one value set', 'one cleared and copied again'])('leaves the same text alone when it was entered again by %s', async (how) => {
    const { secrets, store, copy } = await made();
    const { id, key } = (await store.askable(store.me()))[0]!;
    if (how === 'a save') await store.save('search', { ...server, headers: [{ key: 'A', secret: true, value: HERE }, { key: 'B', secret: true }] });
    if (how === 'one value set') await store.setOwnValue(id, key, 'A', HERE);
    if (how === 'one cleared and copied again') {
      await store.setOwnValue(id, key, 'A', null);
      expect((await store.fillValues('search', { A: HERE })).copied).toEqual(['A']);
    }
    await copy.undo();
    expect(await secrets.read()).toEqual({ search: { 'header:A': HERE } });
    await expect(copy.undo()).rejects.toThrow('can no longer be undone');
    expect(await secrets.read()).toEqual({ search: { 'header:A': HERE } });
  });

  it.each(['a save', 'one value set'])('still clears what it wrote when %s could not write another value over it', async (how) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { secrets, store, copy } = await made();
    const { id, key } = (await store.askable(store.me()))[0]!;
    vi.spyOn(secrets, 'write').mockRejectedValueOnce(new Error('disk full'));
    const replace = how === 'a save' ? store.save('search', { ...server, headers: [{ key: 'A', secret: true, value: 'not-kept' }, { key: 'B', secret: true }] }) : store.setOwnValue(id, key, 'A', 'not-kept');
    await expect(replace).rejects.toThrow('disk full');
    expect(await secrets.read()).toEqual({ search: { 'header:A': HERE, 'header:B': THERE } });
    await copy.undo();
    expect(await secrets.read()).toEqual({ search: {} });
  });

  it('still clears what it wrote after a save that left it as it was, and after a failed clear', async () => {
    const { secrets, store, copy } = await made();
    await store.save('search', { ...server, url: 'https://two.example.com/mcp' });
    const write = vi.spyOn(secrets, 'write').mockRejectedValueOnce(new Error('disk full'));
    await expect(copy.undo()).rejects.toThrow('disk full');
    write.mockRestore();
    await copy.undo();
    expect(await secrets.read()).toEqual({ search: {} });
  });

  it.each(['entered-for-the-new-one', HERE])('leaves a server added again under the name alone, whatever its value', async (value) => {
    const { secrets, store, copy } = await made();
    await store.remove('search');
    await store.save(null, { ...server, headers: [{ key: 'A', secret: true, value }] });
    await expect(copy.undo()).rejects.toThrow('can no longer be undone');
    expect(await secrets.read()).toEqual({ search: { 'header:A': value } });
  });
});

describe('without an account', () => {
  it('keeps secrets here, offers no Vault, and changes nothing when one is asked for', async () => {
    const secrets = memorySecrets();
    const store = new McpServerStore(memoryPersistence(), secrets);
    const api = { store, vault: () => null, perform: async () => { throw new Error('nobody is asked'); } } as unknown as McpServersApi;
    const call = async (method: string, path: string, body: object = {}) => (await mcpServersRoute(['api', 'mcp-servers', ...path.split('/').filter(Boolean)], method, async () => body as Record<string, unknown>, api))!.body;
    await call('POST', '', { ...files, env: [{ key: 'API_TOKEN', secret: true, value: HERE }, { key: 'REGION', secret: false, value: 'eu' }] });
    expect(await call('GET', 'files/values/here')).toEqual({ state: 'ready', values: { API_TOKEN: { set: true } } });
    await expect(call('PUT', 'files', { ...files, env: [{ key: 'API_TOKEN', secret: true, create: { name: 'x', value: SHARED } }] })).rejects.toThrow('Join your Kestrel account');
    expect(await secrets.read()).toEqual({ files: { 'env:API_TOKEN': HERE } });
  });
});
