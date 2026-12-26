// The account's MCP servers over two and three real desks: one definition, chosen computers, the move from separate lists,
// removals, an older Kestrel, projects off Kestrel Connect, and what never leaves a computer.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { McpServerDef } from '@kestrel/agent-contract/connect';
import { createProject } from '../../project-store.ts';
import { MCP_SERVERS_KEY } from '../../mcp-servers/store.ts';
import { sessionServers } from '../../mcp-servers/session.ts';
import { account, closeDesks, joinDesk, type Desk } from './two-desks.ts';

afterEach(closeDesks);

const SECRET = 'fixture-typed-value-0042';
const search = { name: 'search', kind: 'http', url: 'https://search.example.com/mcp' };
const files = { name: 'files', kind: 'stdio', command: 'node', args: ['files.mjs'] };
const legacy = (over: Partial<McpServerDef>): McpServerDef => ({ name: 'search', kind: 'http', url: search.url, env: [], headers: [], projectId: null, ...over });

/** Each desk reads and sends, twice over, so everyone has heard everyone. */
async function sync(...desks: Desk[]): Promise<void> {
  for (let pass = 0; pass < 2; pass++) for (const d of desks) await d.desk.mcpSync!.run();
}
const running = async (d: Desk) => (await d.mcp.defs()).map((s) => s.name).sort();
const row = async (d: Desk, name: string) => (await d.mcp.account()).servers.find((s) => s.name === name);
const start = (extra: object = {}) => account({}, { mcpServers: true, ...extra });
/** What a desk kept before there was an account list, and its switches. */
const oldList = (lists: Record<string, McpServerDef[]>, setups: Record<string, object> = {}) => async (name: string, workspace: Desk['workspace']) => {
  const db = (workspace as unknown as { db: Desk['persistence'] }).db;
  if (lists[name]) await db.putSetting(MCP_SERVERS_KEY, JSON.stringify(lists[name]));
  // A Kestrel from before the account's list switched each server it added on.
  if (lists[name] && !setups[name]) await db.putSetting('project-setup', JSON.stringify({ '*': { loadSettings: true, mcpServers: lists[name].map((d) => d.name) } }));
  if (setups[name]) await db.putSetting('project-setup', JSON.stringify(setups[name]));
};
const everything = async (d: Desk) => JSON.stringify([await d.mcp.book.book(), await d.persistence.getSetting(MCP_SERVERS_KEY), await d.mcp.account()]);

describe('one definition', () => {
  it('starts an address on every computer, later ones too, and a command only where it was added', async () => {
    const { service, relay, laptop, mini } = await start();
    await laptop.mcp.save(null, { ...search, projectId: null });
    await laptop.mcp.save(null, { ...files, projectId: null });
    await sync(laptop, mini);
    expect(await running(laptop)).toEqual(['files', 'search']);
    expect(await running(mini)).toEqual(['search']);
    // Newly here for every project: on in this computer's sessions.
    expect((await mini.workspace.defaultSetup()).mcpServers).toEqual(['search']);
    const third = await joinDesk(service, relay, laptop, 'Studio', undefined, { mcpServers: true });
    await sync(laptop, mini, third);
    expect(await running(third)).toEqual(['search']);
    expect((await row(mini, 'files'))!.versions[0]).toMatchObject({ computers: [laptop.id()], runsOn: [laptop.id()], everyComputer: false });

    await mini.mcp.place((await row(mini, 'files'))!.id, { computers: [laptop.id(), mini.id()] });
    await sync(mini, laptop, third);
    expect(await running(mini)).toEqual(['files', 'search']);
    expect(await running(third)).toEqual(['search']);
  });

  it.each(['claude', 'codex', 'opencode'] as const)('gives a %s session on another computer the server it was added for', async (agent) => {
    const { laptop, mini } = await start();
    await laptop.mcp.save(null, { ...search, projectId: null });
    await sync(laptop, mini);
    const project = await createProject(mini.workspace, { name: 'Shop' });
    const session = await mini.runtime.start({ agent, projectId: project.id, prompt: 'hello' });
    await mini.settle();
    const servers = await sessionServers(mini.workspace, mini.mcp, session.id, { project, folder: null }, () => []);
    expect(servers.mcpServers).toEqual({ search: { type: 'http', url: search.url } });
    expect(servers.handed).toEqual([{ name: 'search', kind: 'http', missing: [] }]);
  });

  it('applies one server to several projects, each computer by its own', async () => {
    const { laptop, mini } = await start();
    const [shop, notes] = [await createProject(laptop.workspace, { name: 'Shop' }), await createProject(laptop.workspace, { name: 'Notes' })];
    const clone = await createProject(mini.workspace, { name: 'Shop here' });
    vi.spyOn(laptop.workspace.repos, 'ofProject').mockImplementation(async (p) => (p.id === shop.id ? ['git.example.com/team/shop'] : []));
    vi.spyOn(mini.workspace.repos, 'ofProject').mockImplementation(async (p) => (p.id === clone.id ? ['git.example.com/team/shop'] : []));
    await laptop.mcp.save(null, { ...search, projects: [shop.id, notes.id] });
    await sync(laptop, mini);
    expect((await laptop.mcp.defs())[0]).toMatchObject({ projectIds: expect.arrayContaining([shop.id, notes.id]) });
    expect((await mini.mcp.defs())[0]).toMatchObject({ projectId: clone.id });
    expect((await mini.workspace.defaultSetup()).mcpServers).toEqual([]);
    const given = (id: string | null) => mini.mcp.forSession({ loadSettings: true, mcpServers: [] }, id, [], null).then((s) => Object.keys(s.mcpServers));
    expect(await given(clone.id)).toEqual(['search']);
    expect(await given(null)).toEqual([]);
    // Named on the other computer by the id its window lists the plain folder under.
    expect((await row(mini, 'search'))!.versions[0]!.projects).toEqual(expect.arrayContaining([clone.id, `machine|${laptop.id()}|${notes.id}`]));
  });

  it('keeps edits of different things from both computers, and the later of two definitions whole', async () => {
    const { laptop, mini } = await start();
    await laptop.mcp.save(null, { ...files, args: ['one.mjs'] });
    await sync(laptop, mini);
    const id = (await row(mini, 'files'))!.id;
    await laptop.mcp.save('files', { ...files, command: 'node22', args: ['two.mjs'] });
    await mini.mcp.place(id, { computers: 'all' });
    await sync(laptop, mini);
    for (const d of [laptop, mini]) expect((await d.mcp.defs())[0]).toMatchObject({ command: 'node22', args: ['two.mjs'] });
    await laptop.mcp.save('files', { ...files, command: 'bun', args: ['three.mjs'] });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await mini.mcp.save('files', { ...files, command: 'deno', args: ['four.mjs'] });
    await sync(laptop, mini);
    for (const d of [laptop, mini]) expect((await d.mcp.defs())[0]).toMatchObject({ command: 'deno', args: ['four.mjs'] });
  });

  it('refuses a save made against a version that changed meanwhile', async () => {
    const { laptop, mini } = await start();
    await laptop.mcp.save(null, search);
    await sync(laptop, mini);
    const { revision } = (await row(mini, 'search'))!.versions[0]!;
    await laptop.mcp.save('search', { ...search, url: 'https://new.example.com/mcp' });
    await sync(laptop, mini);
    await expect(mini.mcp.save('search', { ...search, revision })).rejects.toThrow('changed while you were editing it');
  });

  it('never lets a command reach a computer chosen while the server was an address', async () => {
    const { laptop, mini } = await start();
    await laptop.mcp.save(null, search);
    await sync(laptop, mini);
    await laptop.mcp.save('search', { name: 'search', kind: 'stdio', command: 'serve' });
    await sync(laptop, mini);
    expect(await running(laptop)).toEqual(['search']);
    expect(await running(mini)).toEqual([]);
  });
});

describe('a computer taken out of a server for all computers', () => {
  /** Each computer added the same server for all of them, so it is two records read as one; then the mini was taken out. */
  const takenOut = async (theirs: object = search) => {
    const { laptop, mini } = await start();
    await laptop.mcp.save(null, search);
    await mini.mcp.save(null, theirs);
    await sync(laptop, mini);
    return { laptop, mini };
  };
  const off = async (laptop: Desk, mini: Desk) => {
    await sync(mini, laptop);
    expect(await running(laptop)).toEqual(['search']);
    expect(await running(mini)).toEqual([]);
    expect((await row(laptop, 'search'))!.versions).toMatchObject([{ everyComputer: true, runsOn: [laptop.id()] }]);
  };

  it('stays out through a change of something else, and is back only when it is chosen', async () => {
    const { laptop, mini } = await takenOut();
    await mini.mcp.switchHere('search', false);
    await off(laptop, mini);
    await laptop.mcp.save('search', { ...search, url: 'https://new.example.com/mcp' });
    await sync(laptop, mini);
    await off(laptop, mini);
    await laptop.mcp.place('search', { computers: 'all' });
    await sync(laptop, mini);
    expect(await running(mini)).toEqual(['search']);
  });

  it('stays out when one of two versions is chosen, and when both are kept', async () => {
    for (const keep of [false, true]) {
      const { laptop, mini } = await takenOut();
      await mini.mcp.switchHere('search', false);
      await sync(mini, laptop);
      // Two versions from here on, the mini out of both; the second is two records that say the same.
      const book = await laptop.mcp.book.book();
      const [, second] = Object.keys(book).filter((f) => f.endsWith('|def')).sort();
      const id2 = second!.split('|')[1]!;
      await laptop.mcp.book.set(Object.fromEntries(Object.entries(book).filter(([f]) => f.startsWith(`s|${id2}|`)).map(([f, [, value]]) => [f.replace(id2, 'zzz'), value])));
      await laptop.mcp.book.set({ 's|zzz|def': { ...search, url: 'https://other.example.com/mcp', env: [], headers: [] } as never });
      await laptop.mcp.book.set({ [second!]: { ...search, url: 'https://other.example.com/mcp', env: [], headers: [] } as never });
      const { id, versions } = (await row(laptop, 'search'))!;
      expect(versions).toHaveLength(2);
      await laptop.mcp.resolve(id, keep ? { names: { [versions[0]!.id]: 'search', [versions[1]!.id]: 'search-2' } } : { use: versions[1]!.id });
      await sync(laptop, mini);
      expect(await running(mini)).toEqual([]);
      expect(await running(laptop)).toEqual(keep ? ['search', 'search-2'] : ['search']);
    }
  });
});

describe('a typed value', () => {
  it('stays on the computer it was typed on, and is not used for another address', async () => {
    const { laptop, mini } = await start();
    await laptop.mcp.save(null, { ...search, headers: [{ key: 'Authorization', secret: true, value: SECRET }, { key: 'X-Team', secret: false, value: 'core' }] });
    await sync(laptop, mini);
    expect(await everything(mini)).not.toContain(SECRET);
    expect(await everything(laptop)).not.toContain(SECRET);
    expect(await mini.mcpSecrets.read()).toEqual({});
    expect((await mini.mcp.view('search')).headers).toEqual([{ key: 'Authorization', secret: true, set: false }, { key: 'X-Team', secret: false, value: 'core', set: true }]);
    expect((await laptop.mcp.view('search')).headers[0]).toMatchObject({ set: true });

    const changed = { ...search, headers: [{ key: 'Authorization', secret: true }, { key: 'X-Team', secret: false, value: 'core' }] };
    await mini.mcp.save('search', { ...changed, url: 'https://elsewhere.example.com/mcp' });
    await sync(mini, laptop);
    expect(JSON.stringify(await laptop.mcp.probeConfig('search'))).not.toContain(SECRET);
    expect((await laptop.mcp.view('search')).headers[0]).toMatchObject({ set: false });
    // Another save here that does not type it again does not hand it over either.
    await laptop.mcp.save('search', { ...changed, url: 'https://elsewhere.example.com/mcp', headers: [...changed.headers, { key: 'X-More', secret: true }] });
    expect(JSON.stringify(await laptop.mcp.probeConfig('search'))).not.toContain(SECRET);
    // The address it was typed for again: it is that server's.
    await mini.mcp.save('search', changed);
    await sync(mini, laptop);
    expect(JSON.stringify(await laptop.mcp.probeConfig('search'))).toContain(SECRET);
  });

  it('shares a Vault reference and a one-reference template, and keeps any other template here', async () => {
    const { laptop, mini, quiesce } = await start({ accountVault: true });
    const item = await laptop.desk.secretSync!.create({ name: 'API', projects: [], format: 'Text', value: SECRET, access: [laptop.id(), mini.id()] });
    mini.desk.secretSync!.kick();
    await quiesce();
    await laptop.mcp.save(null, { ...search, headers: [{ key: 'A', secret: true, vaultId: item.id }, { key: 'B', secret: true, value: 'Bearer {{vault.API}}' }, { key: 'C', secret: true, value: 'pasted-literal {{vault.API}}' }] });
    await sync(laptop, mini);
    const headers = (await mini.mcp.view('search')).headers;
    expect(headers.map((h) => [h.key, h.set])).toEqual([['A', true], ['B', true], ['C', false]]);
    expect(await everything(mini)).not.toContain('pasted-literal');
    await vi.waitFor(async () => {
      const { mcpServers } = await mini.mcp.forSession({ loadSettings: true, mcpServers: ['search'] }, null, [], null);
      expect(mcpServers.search!.headers).toEqual({ A: SECRET, B: `Bearer ${SECRET}` });
    });
  });

  it('is not shared inside arguments: a server with a key in them stays here', async () => {
    const { laptop, mini } = await start();
    await laptop.mcp.save(null, { ...files, args: ['--api-key', SECRET], computers: 'all' });
    await sync(laptop, mini);
    expect(await row(mini, 'files')).toBeUndefined();
    expect(await everything(mini)).not.toContain(SECRET);
    expect((await row(laptop, 'files'))!.stays).toBe('key');
    await laptop.mcp.save(null, search);
    await sync(laptop, mini);
    await expect(laptop.mcp.save('search', { ...search, url: `https://search.example.com/mcp?token=${SECRET}` })).rejects.toThrow('looks like a key');
  });
});

describe('moving separate lists over', () => {
  it('names a repository as the account does, though the list is read before it knows the account', async () => {
    const repo = 'git.example.com/team/shop';
    const ids: Record<string, string> = {};
    const beforeConnect = async (name: string, workspace: Desk['workspace']) => {
      const project = await createProject(workspace, { name: 'Shop' });
      ids[name] = project.id;
      vi.spyOn(workspace.repos, 'ofProject').mockResolvedValue([repo]);
      if (name === 'MacBook Pro') await oldList({ [name]: [legacy({ projectId: project.id })] })(name, workspace);
    };
    const { laptop, mini } = await start({ beforeConnect, beforeJoin: async (_name: string, mcp: Desk['mcp']) => void (await mcp.defs()) });
    await sync(laptop, mini);
    await laptop.mcp.place((await row(laptop, 'search'))!.id, { computers: 'all' });
    await sync(laptop, mini);
    expect(Object.keys(await laptop.mcp.book.book()).filter((field) => field.includes('|p|'))).toEqual([expect.stringContaining(`|p|account|${repo}`)]);
    const given = await mini.mcp.forSession({ loadSettings: true, mcpServers: [] }, ids['Mac mini']!, [], null);
    expect(Object.keys(given.mcpServers)).toEqual(['search']);
  });

  it('gives a repository recorded by one computer’s own id its account name, on every computer', async () => {
    const { laptop, mini } = await start();
    const shop = await createProject(laptop.workspace, { name: 'Shop' });
    const clone = await createProject(mini.workspace, { name: 'Shop' });
    await laptop.mcp.save(null, { ...search, projects: [shop.id] });
    await sync(laptop, mini);
    const given = async () => Object.keys((await mini.mcp.forSession({ loadSettings: true, mcpServers: [] }, clone.id, [], null)).mcpServers);
    expect(await given()).toEqual([]);
    for (const d of [laptop, mini]) vi.spyOn(d.workspace.repos, 'ofProject').mockResolvedValue(['git.example.com/team/shop']);
    await sync(laptop, mini);
    expect(await given()).toEqual(['search']);
    expect((await row(mini, 'search'))!.versions[0]!.projects).toEqual([clone.id]);
    expect((await laptop.mcp.defs())[0]).toMatchObject({ projectId: shop.id });
  });

  it('combines matching copies by itself, and a computer where it was off by default is not chosen for it', async () => {
    const off = { '*': { loadSettings: false, mcpServers: ['from-codex'] } };
    const token = [{ key: 'T', secret: true }];
    const { laptop, mini } = await start({ beforeConnect: oldList({ 'MacBook Pro': [legacy({ headers: token })], 'Mac mini': [legacy({ headers: token })] }, { 'Mac mini': off }) });
    await mini.mcpSecrets.write({ search: { 'header:T': SECRET } });
    await sync(laptop, mini);
    const server = (await row(laptop, 'search'))!;
    expect(server.versions).toHaveLength(1);
    expect(server.versions[0]).toMatchObject({ everyProject: true, everyComputer: false, runsOn: [laptop.id()] });
    expect(await running(mini)).toEqual([]);
    // What else that computer's defaults said stays, and so does the value typed there.
    expect(await mini.workspace.defaultSetup()).toEqual({ loadSettings: false, mcpServers: ['from-codex'] });
    expect(await mini.mcpSecrets.read()).toEqual({ search: { 'header:T': SECRET } });
    // Again, after a restart of the store's reading: nothing new, nothing written.
    const books = async () => JSON.stringify([await laptop.mcp.book.book(), await mini.mcp.book.book()]);
    const before = await books();
    await Promise.all([laptop.mcp.defs(), mini.mcp.defs()]);
    await sync(laptop, mini);
    expect(await books()).toBe(before);
    // Chosen for it later: it runs there with the value it always had, on in its sessions.
    await laptop.mcp.place('search', { computers: [laptop.id(), mini.id()] });
    await sync(laptop, mini);
    expect(JSON.stringify(await mini.mcp.probeConfig('search'))).toContain(SECRET);
    expect((await mini.workspace.defaultSetup()).mcpServers).toEqual(['from-codex', 'search']);
  });

  it('turns a server off by default and on in one project into one for that project', async () => {
    let shop = '', notes = '';
    const { mini } = await start({ beforeConnect: async (name: string, workspace: Desk['workspace']) => {
      if (name !== 'Mac mini') return;
      [shop, notes] = [(await createProject(workspace, { name: 'Shop' })).id, (await createProject(workspace, { name: 'Notes' })).id];
      await oldList({ 'Mac mini': [legacy({})] }, { 'Mac mini': { '*': { loadSettings: true, mcpServers: [] }, [shop]: { loadSettings: false, mcpServers: ['search'] }, [notes]: { importSwitches: { search: false } } } })(name, workspace);
    } });
    await sync(mini);
    expect((await row(mini, 'search'))!.versions).toMatchObject([{ everyProject: false, projects: [shop], runsOn: [mini.id()] }]);
    const given = async (id: string | null) => Object.keys((await mini.mcp.forSession(id ? (await mini.workspace.projectSetup(id)).setup : await mini.workspace.defaultSetup(), id, [], null)).mcpServers);
    expect([await given(shop), await given(notes), await given(null)]).toEqual([['search'], [], []]);
    expect((await mini.workspace.projectSetup(shop)).setup.loadSettings).toBe(false);
  });

  it('keeps three differing copies working as before until one is chosen, a late computer’s too', async () => {
    const lists = { 'MacBook Pro': [legacy({})], 'Mac mini': [legacy({ url: 'https://mini.example.com/mcp' })], Studio: [legacy({ headers: [{ key: 'X-Extra', secret: true }] })] };
    const beforeConnect = oldList(lists);
    const { service, relay, laptop, mini } = await start({ beforeConnect });
    await sync(laptop, mini);
    const studio = await joinDesk(service, relay, laptop, 'Studio', undefined, { mcpServers: true, beforeConnect });
    // The fake service tells the other computers of no new keyring, as the real one does (`key-changed`).
    await (mini.desk as unknown as { linkUp(): Promise<void> }).linkUp();
    await vi.waitFor(() => expect(mini.desk.otherComputers()).toHaveLength(2));
    await sync(laptop, mini, studio);
    const url = async (d: Desk) => (await d.mcp.defs())[0]!.url;
    expect([await url(laptop), await url(mini), await url(studio)]).toEqual([search.url, 'https://mini.example.com/mcp', search.url]);
    const server = (await row(mini, 'search'))!;
    expect(server.versions).toHaveLength(3);
    expect(server.differs).toEqual(['address', 'headers']);
    await expect(laptop.mcp.save('search', search)).rejects.toThrow('3 versions');

    const chosen = server.versions.find((v) => v.server.url === 'https://mini.example.com/mcp')!;
    await laptop.mcp.resolve('search', { use: chosen.id });
    await sync(laptop, mini, studio);
    for (const d of [laptop, mini, studio]) {
      expect(await d.mcp.defs()).toHaveLength(1);
      expect(await url(d)).toBe('https://mini.example.com/mcp');
      expect((await row(d, 'search'))!.versions).toHaveLength(1);
    }
  });

  it('keeps both under different names, each with its typed values and switches', async () => {
    const { laptop, mini } = await start({ beforeConnect: oldList({ 'MacBook Pro': [legacy({})], 'Mac mini': [legacy({ url: 'https://mini.example.com/mcp', headers: [{ key: 'T', secret: true }] })] }, { 'Mac mini': { '*': { loadSettings: true, mcpServers: ['search'] }, p1: { loadSettings: true, mcpServers: [] } } }) });
    await mini.mcpSecrets.write({ search: { 'header:T': SECRET } });
    await sync(laptop, mini);
    const server = (await row(laptop, 'search'))!;
    const theirs = server.versions.find((v) => v.server.url?.includes('mini'))!;
    await expect(laptop.mcp.resolve('search', { names: {} })).rejects.toThrow('Give each version its own name');
    await laptop.mcp.resolve('search', { names: { [theirs.id]: 'search-mini' } });
    await sync(laptop, mini);
    expect(await running(laptop)).toEqual(['search']);
    expect(await running(mini)).toEqual(['search-mini']);
    expect(await mini.mcpSecrets.read()).toEqual({ 'search-mini': { 'header:T': SECRET } });
    expect((await mini.mcp.view('search-mini')).headers[0]).toMatchObject({ set: true });
    expect((await mini.workspace.defaultSetup()).mcpServers).toEqual(['search-mini']);
    expect(JSON.parse((await mini.persistence.getSetting('project-setup'))!).p1.mcpServers).toEqual([]);
  });

  it.each(['off', 'running'])('under a name this computer’s own server has, which is %s here: each keeps its values', async (own) => {
    const theirUrl = 'https://mini.example.com/mcp';
    const { laptop, mini } = await start({ beforeConnect: oldList({ 'MacBook Pro': [legacy({})], 'Mac mini': [legacy({ url: theirUrl, headers: [{ key: 'T', secret: true }] })] }) });
    await mini.mcpSecrets.write({ search: { 'header:T': SECRET } });
    await sync(laptop, mini);
    const secretive = await createProject(mini.workspace, { name: 'Secretive' });
    await mini.desk.setHeld({ keptOff: [secretive.id] });
    const headers = [{ key: 'T', secret: true }];
    // The same address too, so only whose they are tells the values apart.
    await mini.mcp.save(null, { ...search, name: 'renamed', url: theirUrl, projects: [secretive.id], headers: [{ ...headers[0], value: 'private-value' }] });
    const hidden = (await row(mini, 'renamed'))!;
    if (own === 'off') await mini.mcp.place(hidden.id, { computers: [] });
    await sync(laptop, mini);
    const theirs = (await row(laptop, 'search'))!.versions.find((v) => v.server.url === theirUrl)!;
    await laptop.mcp.resolve('search', { names: { [theirs.id]: 'renamed' } });
    await sync(laptop, mini);

    const headerSet = async (stays: boolean) => (await mini.mcp.account()).servers.find((s) => s.name === 'renamed' && (s.stays !== null) === stays)!.versions[0]!.server.headers[0]!.set;
    const kept = async () => Object.entries(await mini.mcpSecrets.read()).map(([name, v]) => [name[0] === '@' ? 'aside' : name, v]).sort();
    await mini.mcp.sweep();
    await sync(laptop, mini);
    expect(await kept()).toEqual([['aside', { 'header:T': SECRET }], ['renamed', { 'header:T': 'private-value' }]]);
    expect([await headerSet(true), await headerSet(false)]).toEqual([true, true]);
    // One of a name runs here. Whichever it is, it starts with its own value.
    const runs = (await mini.mcp.defs()).find((d) => d.name === 'renamed')!.recordId;
    expect(JSON.stringify(await mini.mcp.probeConfig('renamed'))).toContain(runs === hidden.id ? 'private-value' : SECRET);
    if (own === 'off') expect(runs).toBe(theirs.id);
    if (own === 'off') {
      const saved = await mini.mcp.commit(theirs.id, { ...search, name: 'renamed', url: theirUrl, headers });
      expect(saved.view.headers[0]!.set).toBe(true);
      await expect(mini.mcp.commit(theirs.id, { ...search, name: 'renamed', url: theirUrl, headers: [{ ...headers[0], value: 'new' }] })).rejects.toThrow('keeps values for another server');
    }
    expect((await kept()).length).toBe(2);
    // The name is free: they go to it, and it is an ordinary server again.
    await mini.mcp.remove(hidden.id);
    expect(await mini.mcpSecrets.read()).toEqual({ renamed: { 'header:T': SECRET } });
    expect(JSON.stringify(await mini.mcp.probeConfig('renamed'))).toContain(SECRET);
    await mini.mcp.save(theirs.id, { ...search, name: 'renamed', url: theirUrl, headers: [{ ...headers[0], value: 'new' }] });
    expect(await mini.mcpSecrets.read()).toEqual({ renamed: { 'header:T': 'new' } });
    expect(await everything(laptop)).not.toMatch(/private-value|Secretive/);
  });

  describe('a header it no longer has', () => {
    const theirUrl = 'https://mini.example.com/mcp';
    const T = { key: 'T', secret: true }, U = { key: 'U', secret: true };
    const body = (headers: object[]) => ({ ...search, name: 'renamed', url: theirUrl, headers });
    /** Two desks; on the mini the account's `renamed` has values set aside, for its own server has the name. */
    const collided = async () => {
      const { laptop, mini } = await start({ beforeConnect: oldList({ 'MacBook Pro': [legacy({})], 'Mac mini': [legacy({ url: theirUrl, headers: [T, U] })] }) });
      await mini.mcpSecrets.write({ search: { 'header:T': SECRET, 'header:U': 'other-value' } });
      await sync(laptop, mini);
      const secretive = await createProject(mini.workspace, { name: 'Secretive' });
      await mini.desk.setHeld({ keptOff: [secretive.id] });
      await mini.mcp.save(null, { ...body([{ ...T, value: 'private-value' }]), projects: [secretive.id] });
      const hidden = (await row(mini, 'renamed'))!.id;
      await mini.mcp.place(hidden, { computers: [] });
      await sync(laptop, mini);
      const { id } = (await row(laptop, 'search'))!.versions.find((v) => v.server.url === theirUrl)!;
      await laptop.mcp.resolve('search', { names: { [id]: 'renamed' } });
      await sync(laptop, mini);
      const aside = async () => Object.entries(await mini.mcpSecrets.read()).find(([place]) => place.startsWith('@'))![1];
      const set = async () => (await mini.mcp.account()).servers.find((s) => s.name === 'renamed' && s.stays === null)!.versions[0]!.server.headers.map((h) => [h.key, h.set]);
      expect(await aside()).toEqual({ 'header:T': SECRET, 'header:U': 'other-value' });
      return { laptop, mini, id, hidden, aside, set };
    };

    it.each(['deleted', 'made shared text'])('and has values set aside: %s here, its value is gone at once and does not come back', async (how) => {
      const { mini, id, hidden, aside, set } = await collided();
      await mini.mcp.save(id, body(how === 'deleted' ? [U] : [{ key: 'T', secret: false, value: 'words' }, U]));
      expect(await aside()).toEqual({ 'header:U': 'other-value' });
      // Shared text has no computer to go to here, so it is cleared before it is each computer's own.
      if (how !== 'deleted') await expect(mini.mcp.save(id, body([T, U]))).rejects.toThrow('leave T with no value');
      if (how !== 'deleted') await mini.mcp.save(id, body([{ key: 'T', secret: false, value: '' }, U]));
      await mini.mcp.save(id, body([T, U]));
      expect((await set())[0]).toEqual(['T', false]);
      await mini.mcp.remove(hidden);
      expect(await mini.mcpSecrets.read()).toEqual({ renamed: { 'header:U': 'other-value' } });
    });

    it('and has values set aside: deleted on another computer, the cleanup here takes it', async () => {
      const { laptop, mini, id, aside, set } = await collided();
      await laptop.mcp.save(id, body([U]));
      await sync(laptop, mini);
      expect(await aside()).toEqual({ 'header:U': 'other-value' });
      await laptop.mcp.save(id, body([T, U]));
      await sync(laptop, mini);
      expect(await set()).toEqual([['T', false], ['U', true]]);
      expect(await mini.mcpSecrets.read()).toMatchObject({ renamed: { 'header:T': 'private-value' } });
    });

    it('and is off here: deleted on another computer, the cleanup here takes it', async () => {
      const { laptop, mini } = await start();
      await mini.mcp.save(null, { ...search, headers: [{ ...T, value: SECRET }, { ...U, value: 'other-value' }], projects: 'all', computers: 'all' });
      const { id } = (await row(mini, 'search'))!;
      await mini.mcp.place(id, { computers: [laptop.id()] });
      await sync(laptop, mini);
      expect(await mini.mcpSecrets.read()).toEqual({ search: { 'header:T': SECRET, 'header:U': 'other-value' } });
      await laptop.mcp.save(id, { ...search, headers: [U] });
      await sync(laptop, mini);
      expect(await mini.mcpSecrets.read()).toEqual({ search: { 'header:U': 'other-value' } });
    });
  });

  it('survives two computers choosing differently at once', async () => {
    const { laptop, mini } = await start({ beforeConnect: oldList({ 'MacBook Pro': [legacy({})], 'Mac mini': [legacy({ url: 'https://mini.example.com/mcp' })] }) });
    await sync(laptop, mini);
    const [one, two] = (await row(laptop, 'search'))!.versions;
    await laptop.mcp.resolve('search', { use: one!.id });
    await mini.mcp.resolve('search', { use: two!.id });
    await sync(laptop, mini);
    const urls = await Promise.all([laptop, mini].map(async (d) => (await d.mcp.defs()).map((s) => s.url)));
    expect(urls[0]).toHaveLength(1);
    expect(urls[1]).toEqual(urls[0]);
  });
});

describe('removing', () => {
  it('is not undone by a computer that was offline and edited it, and deletes the values there', async () => {
    const { laptop, mini } = await start();
    await laptop.mcp.save(null, { ...search, headers: [{ key: 'T', secret: true }] });
    await sync(laptop, mini);
    await mini.mcp.save('search', { ...search, headers: [{ key: 'T', secret: true, value: SECRET }] });
    await laptop.mcp.remove('search');
    await mini.mcp.save('search', { ...search, url: 'https://later.example.com/mcp', headers: [{ key: 'T', secret: true, value: SECRET }] });
    await sync(laptop, mini);
    for (const d of [laptop, mini]) expect(await d.mcp.defs()).toEqual([]);
    expect(await mini.mcpSecrets.read()).toEqual({});
    expect((await mini.workspace.defaultSetup()).mcpServers).toEqual([]);
    // Added again under the name: a new server, with none of the old values.
    await laptop.mcp.save(null, { ...search, headers: [{ key: 'T', secret: true }] });
    await sync(laptop, mini);
    expect((await mini.mcp.view('search')).headers[0]).toMatchObject({ set: false });
  });

  it('and added again under its name while a computer was away: that one gives the new server none of the old values', async () => {
    const { laptop, mini } = await start();
    const keyed = { ...search, headers: [{ key: 'X-Key', secret: true }] };
    await laptop.mcp.save(null, keyed);
    await sync(laptop, mini);
    await mini.mcp.save('search', { ...keyed, headers: [{ key: 'X-Key', secret: true, value: SECRET }] });
    await sync(mini, laptop);
    const headers = async () => ((await mini.mcp.forSession({ loadSettings: true, mcpServers: ['search'] }, null, [], null)).mcpServers.search as { headers?: object }).headers;
    expect(await headers()).toEqual({ 'X-Key': SECRET });
    // The same words in every part, so only which server it is tells them apart. Both reach the mini in one pass.
    await laptop.mcp.remove('search');
    await laptop.mcp.save(null, keyed);
    await laptop.desk.mcpSync!.run();
    await mini.desk.mcpSync!.run();
    expect((await row(mini, 'search'))!.versions[0]!.server.headers).toEqual([{ key: 'X-Key', secret: true, set: false }]);
    expect(await headers()).toBeUndefined();
    expect(JSON.stringify(await mini.mcpSecrets.read())).not.toContain(SECRET);
    await mini.mcp.fillValues('search', { 'X-Key': 'a-new-one' });
    await sync(mini, laptop);
    expect(await headers()).toEqual({ 'X-Key': 'a-new-one' });
  });

  it('of a computer leaves its servers in the list, off, and the shared ones running', async () => {
    const { laptop, mini } = await start();
    await mini.mcp.save(null, files);
    await mini.mcp.save(null, search);
    await sync(mini, laptop);
    const gone = mini.id();
    vi.spyOn(laptop.desk, 'otherComputers').mockReturnValue([]);
    const list = await laptop.mcp.account();
    expect(list.servers.map((s) => [s.name, s.versions[0]!.runsOn])).toEqual([['files', []], ['search', [laptop.id()]]]);
    // It can be given to this computer though the one that had it is gone.
    await laptop.mcp.place('files', { computers: [laptop.id(), gone] });
    expect(await running(laptop)).toEqual(['files', 'search']);
  });

  it('goes on without the account after signing out, and is this computer’s own again', async () => {
    const { laptop, mini } = await start();
    await laptop.mcp.save(null, search);
    await sync(laptop, mini);
    await mini.desk.signOut();
    expect(await running(mini)).toEqual(['search']);
    expect((await mini.mcp.account()).computers).toEqual([{ id: 'here', name: 'This computer', here: true }]);
    await mini.mcp.save(null, files);
    expect(await running(mini)).toEqual(['files', 'search']);
  });
});

describe('an older Kestrel', () => {
  it('opened over this folder: what it changed is this computer’s alone, and the account’s is untouched', async () => {
    const { laptop, mini } = await start();
    await laptop.mcp.save(null, search);
    await laptop.mcp.save(null, { ...files, computers: 'all' });
    await sync(laptop, mini);
    // It reads the list it knows, drops what it does not, changes one server, removes one and adds one.
    const list = JSON.parse((await mini.persistence.getSetting(MCP_SERVERS_KEY))!) as McpServerDef[];
    const old = list.map(({ recordId: _r, projectIds: _p, ...def }) => def);
    const edited = [{ ...old.find((d) => d.name === 'search')!, url: 'https://mini.example.com/mcp' }, legacy({ name: 'extra' })];
    await mini.persistence.putSetting(MCP_SERVERS_KEY, JSON.stringify(edited));
    await mini.workspace.patchDefaultSetup({ names: ['extra'], enabled: true });
    await sync(mini, laptop);
    expect(await running(mini)).toEqual(['extra', 'search']);
    expect((await mini.mcp.defs()).find((d) => d.name === 'search')!.url).toBe('https://mini.example.com/mcp');
    expect(await running(laptop)).toEqual(['files', 'search']);
    expect((await laptop.mcp.defs()).find((d) => d.name === 'search')!.url).toBe(search.url);
    expect((await row(laptop, 'search'))!.versions).toHaveLength(2);
    expect((await row(laptop, 'files'))!.versions[0]).toMatchObject({ everyComputer: true, runsOn: [laptop.id()] });
  });

  it('on another computer, saving to and removing from this one, never reaches the account’s server', async () => {
    const { laptop, mini } = await start();
    await laptop.mcp.save(null, search);
    await sync(laptop, mini);
    await mini.mcp.saveHere('search', { ...search, url: 'https://mini.example.com/mcp' });
    await sync(mini, laptop);
    expect((await laptop.mcp.defs())[0]!.url).toBe(search.url);
    await mini.mcp.removeHere('search');
    await sync(mini, laptop);
    expect(await running(mini)).toEqual([]);
    expect(await running(laptop)).toEqual(['search']);
  });

  it('switched one off by default over this folder, or from another computer: it stops here alone', async () => {
    const { laptop, mini } = await start();
    await laptop.mcp.save(null, search);
    await laptop.mcp.save(null, { ...files, computers: 'all' });
    await sync(laptop, mini);
    await mini.workspace.patchDefaultSetup({ names: ['search'], enabled: false });
    expect(await mini.mcp.switches()).toEqual([{ name: 'files', on: true }, { name: 'search', on: false }]);
    await mini.mcp.switchHere('files', false);
    await sync(mini, laptop);
    expect([await running(mini), await running(laptop)]).toEqual([[], ['files', 'search']]);
    expect((await row(laptop, 'search'))!.versions[0]).toMatchObject({ everyComputer: true, runsOn: [laptop.id()] });
    await mini.mcp.switchHere('search', true);
    await mini.mcp.switchHere('files', true);
    await sync(mini, laptop);
    expect([await running(mini), await running(laptop)]).toEqual([['files', 'search'], ['files', 'search']]);
    // The only computer it runs on: off, and still in the list.
    await mini.mcp.save(null, { ...files, name: 'own' });
    await mini.mcp.switchHere('own', false);
    expect((await row(mini, 'own'))!.versions[0]).toMatchObject({ runsOn: [] });
    expect((await mini.mcp.switches()).find((s) => s.name === 'own')).toEqual({ name: 'own', on: false });
  });

  it('never reads a server for other computers’ projects as one for every project', async () => {
    const { laptop, mini } = await start();
    const notes = await createProject(laptop.workspace, { name: 'Notes' });
    await laptop.mcp.save(null, { ...search, projects: [notes.id] });
    await sync(laptop, mini);
    const [def] = JSON.parse((await mini.persistence.getSetting(MCP_SERVERS_KEY))!) as McpServerDef[];
    expect(def!.projectId).toEqual(expect.any(String));
    expect((await mini.workspace.state()).projects.map((p) => p.id)).not.toContain(def!.projectId);
  });
});

describe('a project off Kestrel Connect', () => {
  const twoProjects = async (laptop: Desk) => {
    const [secretive, shop] = [await createProject(laptop.workspace, { name: 'Notebook' }), await createProject(laptop.workspace, { name: 'Shop' })];
    vi.spyOn(laptop.workspace.repos, 'ofProject').mockImplementation(async (p) => [p.id === secretive.id ? 'git.example.com/me/notebook' : 'git.example.com/team/shop']);
    return { secretive, shop };
  };

  it('keeps its server here, and one picked together with a shared project too', async () => {
    const { laptop, mini } = await start();
    const { secretive, shop } = await twoProjects(laptop);
    await laptop.desk.setHeld({ keptOff: [secretive.id] });
    await laptop.mcp.save(null, { ...search, projects: [secretive.id] });
    await laptop.mcp.save(null, { ...search, name: 'mixed', projects: [secretive.id, shop.id] });
    await sync(laptop, mini);
    expect(await everything(mini)).not.toMatch(/notebook|search|mixed/i);
    const server = (await row(laptop, 'mixed'))!;
    expect(server).toMatchObject({ stays: 'project', versions: [{ runsOn: [laptop.id()], everyComputer: false }] });
    expect(await running(laptop)).toEqual(['mixed', 'search']);
    // Without that project it is the account's.
    await laptop.mcp.save(server.id, { ...search, name: 'mixed', projects: [shop.id] });
    await sync(laptop, mini);
    expect((await row(mini, 'mixed'))!.stays).toBeNull();
    expect(await everything(mini)).not.toMatch(/notebook/i);
  });

  it('added to a server two computers brought: this one goes on with its own copy, and the other keeps the account’s', async () => {
    const { laptop, mini } = await start({ beforeConnect: oldList({ 'MacBook Pro': [legacy({})], 'Mac mini': [legacy({})] }) });
    await sync(laptop, mini);
    const secretive = await createProject(laptop.workspace, { name: 'Secretive' });
    await laptop.desk.setHeld({ keptOff: [secretive.id] });
    await laptop.mcp.place('search', { projects: [secretive.id] });
    await sync(laptop, mini);
    expect(await running(mini)).toEqual(['search']);
    expect(await running(laptop)).toEqual(['search']);
    expect((await laptop.mcp.defs())[0]).toMatchObject({ projectId: secretive.id });
  });

  it('switched off after its server was shared: this computer goes on with its own copy, the others with theirs', async () => {
    const { laptop, mini } = await start();
    const { secretive, shop } = await twoProjects(laptop);
    await laptop.mcp.save(null, { ...search, projects: [secretive.id, shop.id], computers: [laptop.id()] });
    await laptop.mcp.save(null, { ...search, name: 'both', projects: [secretive.id], headers: [{ key: 'T', secret: true, value: SECRET }] });
    await sync(laptop, mini);
    expect(await row(mini, 'search')).toBeDefined();
    await laptop.desk.setHeld({ keptOff: [secretive.id] });
    await sync(laptop, mini);
    // Nobody else ran the first: it is withdrawn. The second goes on where it was.
    expect(await row(mini, 'search')).toBeUndefined();
    expect(await running(mini)).toEqual(['both']);
    expect(await running(laptop)).toEqual(['both', 'search']);
    expect(JSON.stringify(await laptop.mcp.probeConfig('both'))).toContain(SECRET);
    // What is changed here from now on stays here.
    const own = (await laptop.mcp.account()).servers.find((s) => s.name === 'both' && s.stays)!;
    await laptop.mcp.save(own.id, { ...search, name: 'both', url: 'https://hidden.example.com/mcp', projects: [secretive.id] });
    await sync(laptop, mini);
    expect(await everything(mini)).not.toContain('hidden.example.com');
  });
});
