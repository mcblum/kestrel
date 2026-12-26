// The servers of other apps' files as one definition each (docs/designs/mcp-servers.md, section 8): which are the same,
// one brought in for all its copies, copies covered by a server Kestrel has, and what a changed or removed one does.
import { describe, expect, it } from 'vitest';
import { foundGroups, type DiscoveredServer, type McpFoundServer } from '@kestrel/agent-contract/connect';
import type { importableConfigs } from '../claude-config.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { Workspace } from '../workspace.ts';
import { FoundServers } from './found.ts';
import { memorySecrets } from './secrets.ts';
import { McpServerStore } from './store.ts';

type Entry = ReturnType<typeof importableConfigs>[number];
const ONE = 'fixture-value-one', TWO = 'fixture-value-two';
const FOLDER = '/work/shop';
const files = { name: 'files', kind: 'stdio', command: 'npx', args: ['files-mcp'], env: [{ key: 'TOKEN', secret: true, value: ONE }] };

function entry(name: string, scope: DiscoveredServer['scope'], config: Record<string, unknown> = {}, folder: string | null = null): Entry {
  const full = { command: 'npx', args: ['-y', 'files-mcp'], ...config };
  return { server: { name, scope, kind: 'stdio', where: String(full.command), config: full }, raw: full, folder };
}

async function setUp(...entries: Entry[]) {
  const db = memoryPersistence(), secrets = memorySecrets();
  const store = new McpServerStore(db, secrets);
  const ws = new Workspace(db);
  const shop = await ws.addProject({ name: 'Shop', path: FOLDER, isGit: false });
  const other = await ws.addProject({ name: 'Other', path: '/work/other', isGit: false });
  let files = entries;
  const make = () => new FoundServers({ store: () => store, projects: async () => (await ws.state()).projects, keptOff: () => [], setup: ws, discover: () => files });
  const found = make();
  const list = async () => (await found.list(null)).servers;
  const at = async (scope: string, folder: string | null = null): Promise<McpFoundServer> => (await list()).find((s) => s.scope === scope && s.folder === folder)!;
  const ref = ({ key, seen }: McpFoundServer) => ({ key, seen: seen! });
  /** The server as a window shows it now: what a cover is asked for. */
  const shown = async (id: string) => ({ id, pin: (await store.account()).servers.flatMap((s) => s.versions).find((v) => v.id === id)!.pin });
  /** What a session in a folder starts with, by name, with each one's environment. */
  const session = async (project: { id: string } | null, folder: string | null) => {
    const here = files.filter((e) => e.folder === null || e.folder === folder);
    const discovered = [...new Map(here.map((e) => [e.server.name, e.server])).values()];
    const setup = project ? (await ws.projectSetup(project.id)).setup : await ws.defaultSetup();
    return Object.fromEntries(Object.entries((await store.forSession(setup, project?.id ?? null, discovered, folder)).mcpServers).map(([name, config]) => [name, (config as { env?: object }).env ?? {}]));
  };
  return { db, secrets, store, ws, shop, other, found, make, list, at, ref, shown, session, change: (...next: Entry[]) => { files = next; } };
}

describe('which entries are the same server', () => {
  it('is told without a value: equal or not, by a letter that means nothing elsewhere', async () => {
    const t = await setUp(entry('Files', 'user', { env: { TOKEN: ONE } }), entry('files', 'codex', { command: '/opt/bin/npx', args: ['files-mcp'], env: { TOKEN: ONE } }), entry('files', 'desktop', { env: { TOKEN: TWO } }), entry('files', 'opencode', { args: ['notes-mcp'] }));
    const servers = await t.list();
    const groups = foundGroups([{ computer: 'a', servers }]);
    expect(groups.map((g) => [g.variants.map((v) => v.copies.map((c) => c.found.scope)), g.differs, g.differing, g.agree])).toEqual([
      [[['user', 'codex'], ['desktop']], ['name', 'values'], ['TOKEN'], 'no'],
      [[['opencode']], [], [], 'yes'],
    ]);
    const said = JSON.stringify(servers);
    for (const value of [ONE, TWO]) expect(said).not.toContain(value);
    expect(servers.map((s) => s.same!.values)).toEqual([{ TOKEN: 'A' }, { TOKEN: 'A' }, { TOKEN: 'B' }, {}]);
    // The same review as long as nothing changed, and one that says nothing of what is in the file.
    expect((await t.list()).map((s) => s.seen)).toEqual(servers.map((s) => s.seen));
    expect(new Set(servers.map((s) => s.seen)).size).toBe(4);
    expect((await t.make().list(null)).servers[0]!.seen).not.toBe(servers[0]!.seen);
  });

  it('knows a copy of a server Kestrel has, and in what it differs', async () => {
    const t = await setUp(entry('Files', 'user', { env: { TOKEN: TWO } }), entry('files', 'codex', { env: { TOKEN: ONE } }), entry('files', 'desktop', { args: ['notes-mcp'] }));
    const { id } = await t.store.commit(null, { name: 'files', kind: 'stdio', command: 'npx', args: ['files-mcp'], env: [{ key: 'TOKEN', secret: true, value: ONE }] });
    const { pin } = await t.shown(id);
    expect((await t.list()).map((s) => s.kestrel)).toEqual([{ id, pin, name: 'files', differs: ['name', 'values'], values: 'differ' }, { id, pin, name: 'files', differs: [], values: 'same' }, undefined]);
  });

  it('never says a value is Kestrel’s when Kestrel has none for it, or has others', async () => {
    const t = await setUp(entry('files', 'user', { args: files.args, env: { TOKEN: ONE } }), entry('files', 'codex', { args: files.args, env: { TOKEN: ONE, EXTRA: TWO } }), entry('files', 'desktop', { args: files.args }));
    const said = async () => (await t.list()).map((s) => [s.kestrel!.differs, s.kestrel!.values]);
    const { id } = await t.store.commit(null, { ...files, env: [] });
    expect(await said()).toEqual([[['variables'], 'unknown'], [['variables'], 'unknown'], [[], 'same']]);
    const { name: _name, ...rest } = files;
    await t.store.commit(id, { ...rest, name: 'files' });
    expect(await said()).toEqual([[[], 'same'], [['variables'], 'unknown'], [['variables'], 'unknown']]);
  });

  it('says why one cannot be brought in, with the variable’s name', async () => {
    const t = await setUp(entry('files', 'user', { env: { TOKEN: '${HOME_TOKEN}' } }), entry('files', 'codex'), entry('files', 'local', {}, '/copies/elsewhere'));
    const [blocked, fine, nowhere] = await t.list();
    expect(blocked!.blocked).toMatch(/^TOKEN uses a substitution/);
    expect(blocked!.blocked).not.toContain('HOME_TOKEN');
    expect(fine!.blocked).toBeUndefined();
    expect(nowhere!.blocked).toMatch(/folder that is no project/);
    await expect(t.found.bring({ ...t.ref(blocked!), covers: [] }, null)).rejects.toThrow('TOKEN uses a substitution');
    await expect(t.found.bring({ ...t.ref(nowhere!), covers: [] }, null)).rejects.toThrow('no project');
    // It blocks only itself, and is still covered by the one that is brought in.
    const brought = await t.found.bring({ ...t.ref(fine!), covers: [t.ref(blocked!), t.ref(nowhere!)] }, null);
    expect(brought).toMatchObject({ name: 'files', covered: [blocked!.key, nowhere!.key], refused: [] });
    expect(await t.list()).toEqual([]);
  });
});

describe('one brought in for all its copies', () => {
  it('is a single server under its own name, and no copy is offered or started again until it is removed', async () => {
    const t = await setUp(entry('Home Files', 'desktop', { env: { TOKEN: TWO } }), entry('files', 'codex', { env: { TOKEN: TWO } }), entry('files', 'user', { env: { TOKEN: ONE } }));
    await t.ws.setDefaultSetup({ loadSettings: true, mcpServers: ['Home Files', 'files'] });
    expect(await t.session(t.other, '/work/other')).toEqual({ files: { TOKEN: ONE }, 'Home Files': { TOKEN: TWO } });
    const { name, id } = await t.found.bring({ ...t.ref(await t.at('user')), covers: [t.ref(await t.at('codex')), t.ref(await t.at('desktop'))] }, null);
    expect(name).toBe('files');
    expect((await t.store.askable(t.store.me())).map((s) => s.id)).toEqual([id]);
    expect(await t.list()).toEqual([]);
    expect(await t.session(t.other, '/work/other')).toEqual({ files: { TOKEN: ONE } });
    // Read again by a new Kestrel over the same folder.
    expect((await t.make().list(null)).servers).toEqual([]);
    await t.store.remove('files');
    expect((await t.list()).map((s) => s.scope)).toEqual(['desktop', 'codex', 'user']);
    expect(Object.keys(await t.session(t.other, '/work/other'))).toContain('Home Files');
  });

  it('is for the project of the copy that was chosen, and the others go on where it is not', async () => {
    const t = await setUp(entry('files', 'user', { env: { TOKEN: TWO } }), entry('files', 'project', { env: { TOKEN: ONE } }, FOLDER));
    await t.ws.setDefaultSetup({ loadSettings: true, mcpServers: ['files'] });
    await t.found.bring({ ...t.ref(await t.at('project', FOLDER)), covers: [t.ref(await t.at('user'))] }, null);
    expect(await t.store.defs()).toMatchObject([{ name: 'files', projectId: t.shop.id }]);
    expect(await t.session(t.shop, FOLDER)).toEqual({ files: { TOKEN: ONE } });
    expect(await t.session(t.other, '/work/other')).toEqual({ files: { TOKEN: TWO } });
    expect(await t.list()).toEqual([]);
  });

  it('keeps its own number while another server of its name is left, and a plain bring is as it was', async () => {
    const t = await setUp(entry('files', 'user'), entry('files', 'codex'), entry('files', 'desktop', { args: ['notes-mcp'] }));
    expect(await t.found.bring({ ...t.ref(await t.at('user')), covers: [t.ref(await t.at('codex'))] }, null)).toMatchObject({ name: 'files-2' });
    const plain = await setUp(entry('files', 'user'), entry('files', 'codex'));
    expect(await plain.found.bring({ key: (await plain.at('user')).key }, null)).toEqual({ name: 'files-2' });
    expect((await plain.list()).map((s) => s.scope)).toEqual(['codex']);
  });

  it('refuses a copy that changed since it was looked at, or is another server, and says which', async () => {
    const t = await setUp(entry('files', 'user'), entry('files', 'codex', { env: { TOKEN: ONE } }), entry('notes', 'desktop', { args: ['notes-mcp'] }));
    const [user, codex, desktop] = await t.list();
    t.change(entry('files', 'user'), entry('files', 'codex', { env: { TOKEN: TWO } }), entry('notes', 'desktop', { args: ['notes-mcp'] }));
    const { covered, refused } = await t.found.bring({ ...t.ref(user!), covers: [t.ref(codex!), t.ref(desktop!)] }, null) as { covered: string[]; refused: { key: string; reason: string }[] };
    expect(covered).toEqual([]);
    expect(refused).toEqual([{ key: codex!.key, reason: expect.stringMatching(/changed since/) }, { key: desktop!.key, reason: expect.stringMatching(/another server/) }]);
    expect((await t.list()).map((s) => s.scope)).toEqual(['codex', 'desktop']);
    t.change(entry('files', 'user', { args: ['other-mcp'] }));
    const again = await setUp(entry('files', 'user'));
    const old = await again.at('user');
    again.change(entry('files', 'user', { env: { TOKEN: ONE } }));
    await expect(again.found.bring({ ...again.ref(old), covers: [] }, null)).rejects.toThrow('changed since');
    expect(await again.store.defs()).toEqual([]);
  });
});

describe('copies of a server Kestrel has', () => {

  it('are covered by it, with nothing else about it changed, and offered again once one changes', async () => {
    const t = await setUp(entry('Files', 'user', { env: { TOKEN: ONE } }), entry('files', 'codex', { env: { TOKEN: TWO } }));
    await t.ws.setDefaultSetup({ loadSettings: true, mcpServers: ['Files'] });
    const { id } = await t.store.commit(null, files);
    const before = JSON.stringify([await t.store.defs(), await t.secrets.read(), await t.store.account()]);
    const [user, codex] = await t.list();
    expect(await t.found.cover({ ...await t.shown(id), copies: [t.ref(user!), t.ref(codex!)] }, null)).toEqual({ state: 'covered', covered: [user!.key, codex!.key], refused: [], missing: [] });
    expect(JSON.stringify([await t.store.defs(), await t.secrets.read(), await t.store.account()])).toBe(before);
    expect(await t.list()).toEqual([]);
    expect(await t.session(t.other, '/work/other')).toEqual({ files: { TOKEN: ONE } });
    t.change(entry('Files', 'user', { env: { TOKEN: 'fixture-value-new' } }), entry('files', 'codex', { env: { TOKEN: TWO } }));
    expect((await t.list()).map((s) => s.scope)).toEqual(['user']);
    // Nothing kept of a copy says what is in it.
    expect(await t.db.getSetting('mcp-servers.covered')).not.toMatch(/fixture-value/);
  });

  it('stay in the sessions of a computer the server does not run on, or has no value on', async () => {
    const t = await setUp(entry('My files', 'user', { env: { TOKEN: TWO } }));
    await t.ws.setDefaultSetup({ loadSettings: true, mcpServers: ['My files'] });
    const { id } = await t.store.commit(null, { ...files, name: 'my-files', env: [{ key: 'TOKEN', secret: true }], computers: [] });
    await t.found.cover({ ...await t.shown(id), copies: [t.ref(await t.at('user'))] }, null);
    expect(await t.list()).toEqual([]);
    expect(await t.session(t.other, '/work/other')).toEqual({ 'My files': { TOKEN: TWO } });
    expect((await t.store.unreplaced([entry('My files', 'user', { env: { TOKEN: TWO } }).server], null, null)).map((s) => s.name)).toEqual(['My files']);
    await t.store.runHere(id, (await t.shown(id)).pin);
    expect(Object.keys(await t.session(t.other, '/work/other')).sort()).toEqual(['My files', 'my-files']);
    await t.store.save('my-files', { ...files, name: 'my-files' });
    expect(await t.session(t.other, '/work/other')).toEqual({ 'my-files': { TOKEN: ONE } });
  });

  it('make it run here only when that is asked for, with the value they have, and in its own projects', async () => {
    const t = await setUp(entry('files', 'user', { env: { TOKEN: TWO } }));
    const { id } = await t.store.commit(null, { ...files, env: [{ key: 'TOKEN', secret: true }, { key: 'EXTRA', secret: true }], computers: [], projects: [t.shop.id] });
    expect(await t.found.cover({ ...await t.shown(id), copies: [t.ref(await t.at('user'))], run: true }, null)).toMatchObject({ state: 'covered', missing: ['EXTRA'] });
    expect(await t.store.defs()).toMatchObject([{ name: 'files', projectId: t.shop.id }]);
    expect(await t.secrets.read()).toEqual({ files: { 'env:TOKEN': TWO } });
    // A copy that runs something else gives it nothing.
    const u = await setUp(entry('files', 'user', { args: ['files-mcp', '--other'], env: { TOKEN: TWO } }));
    const second = await u.store.commit(null, { ...files, env: [{ key: 'TOKEN', secret: true }], computers: [] });
    expect(await u.found.cover({ ...await u.shown(second.id), copies: [u.ref(await u.at('user'))], run: true }, null)).toMatchObject({ missing: ['TOKEN'] });
    expect(JSON.stringify(await u.secrets.read())).not.toContain(TWO);
  });

  it('never put a value they have where another computer is told it', async () => {
    const t = await setUp(entry('files', 'user', { env: { TOKEN: TWO, OTHER: ONE } }));
    const { id } = await t.store.commit(null, { ...files, env: [{ key: 'TOKEN', secret: true, plain: true }, { key: 'OTHER', secret: true }], computers: [] });
    expect(await t.found.cover({ ...await t.shown(id), copies: [t.ref(await t.at('user'))], run: true }, null)).toMatchObject({ state: 'covered', missing: ['TOKEN'] });
    expect(await t.secrets.read()).toEqual({ files: { 'env:OTHER': ONE } });
    const [asked] = await t.store.askable(t.store.me());
    const told = await t.store.ownValues(asked!.id, asked!.key);
    expect(told).toMatchObject({ values: { TOKEN: { set: false }, OTHER: { set: true } } });
    for (const value of [ONE, TWO]) expect(JSON.stringify(told)).not.toContain(value);
  });

  it('go on in sessions under the very name of a server that lacks a value, until it has one', async () => {
    const t = await setUp(entry('files', 'user', { env: { TOKEN: TWO } }));
    await t.ws.setDefaultSetup({ loadSettings: true, mcpServers: ['files'] });
    const { id } = await t.store.commit(null, { ...files, env: [{ key: 'TOKEN', secret: true }] });
    const handed = async () => (await t.store.forSession(await t.ws.defaultSetup(), null, [entry('files', 'user', { env: { TOKEN: TWO } }).server], null)).handed;
    // Not covered, Kestrel's wins on its name as ever, and says what it lacks.
    expect(await handed()).toMatchObject([{ name: 'files', missing: ['TOKEN'] }]);
    await t.found.cover({ ...await t.shown(id), copies: [t.ref(await t.at('user'))] }, null);
    expect(await t.session(t.other, '/work/other')).toEqual({ files: { TOKEN: TWO } });
    expect(await handed()).toEqual([]);
    await t.store.save('files', files);
    expect(await t.session(t.other, '/work/other')).toEqual({ files: { TOKEN: ONE } });
    expect(await handed()).toMatchObject([{ name: 'files', missing: [] }]);
  });

  it('give a folder’s own value to no project but the folder’s', async () => {
    const asked = { ...files, env: [{ key: 'TOKEN', secret: true }], computers: [] };
    const covering = async (projects: 'all' | 'shop' | 'both') => {
      const t = await setUp(entry('files', 'project', { env: { TOKEN: TWO } }, FOLDER));
      const { id } = await t.store.commit(null, { ...asked, ...(projects === 'all' ? {} : { projects: projects === 'shop' ? [t.shop.id] : [t.shop.id, t.other.id] }) });
      const answer = await t.found.cover({ ...await t.shown(id), copies: [t.ref(await t.at('project', FOLDER))], run: true }, null);
      return { answer, kept: await t.secrets.read() };
    };
    for (const wider of ['all', 'both'] as const) {
      const { answer, kept } = await covering(wider);
      expect(answer).toMatchObject({ state: 'covered', missing: ['TOKEN'] });
      expect(JSON.stringify(kept)).not.toContain(TWO);
    }
    expect(await covering('shop')).toMatchObject({ answer: { missing: [] }, kept: { files: { 'env:TOKEN': TWO } } });
  });

  it('are settled against the server as it was shown, and nothing is done once it or its projects changed', async () => {
    const t = await setUp(entry('files', 'user', { env: { TOKEN: TWO } }));
    const { id } = await t.store.commit(null, { ...files, env: [{ key: 'TOKEN', secret: true }], computers: [], projects: [t.shop.id] });
    const was = await t.shown(id), copies = [t.ref(await t.at('user'))];
    for (const change of [{ args: ['other-mcp'] }, { projects: [t.shop.id, t.other.id] }]) {
      const { name: _name, ...rest } = files;
      await t.store.commit(id, { ...rest, name: 'files', env: [{ key: 'TOKEN', secret: true }], ...change });
      const before = JSON.stringify([await t.store.book.book(), await t.secrets.read()]);
      expect((await t.shown(id)).pin).not.toBe(was.pin);
      expect(await t.found.cover({ ...was, copies, run: true }, null)).toEqual({ state: 'syncing' });
      // The same inside each step, for a change that comes between them.
      await expect(t.store.runHere(id, was.pin)).rejects.toThrow('changed since it was shown');
      await expect(t.store.cover(id, [], was.pin)).rejects.toThrow('changed since it was shown');
      expect(JSON.stringify([await t.store.book.book(), await t.secrets.read()])).toBe(before);
    }
    expect(await t.store.defs()).toEqual([]);
    expect(await t.list()).toHaveLength(1);
  });

  it('are not brought in as a copy chosen of several while Kestrel has the server', async () => {
    const t = await setUp(entry('files', 'project', { args: files.args, env: { TOKEN: TWO } }, FOLDER));
    const copy = t.ref(await t.at('project', FOLDER));
    await t.store.commit(null, { ...files, env: [{ key: 'TOKEN', secret: true }] });
    await expect(t.found.bring({ ...copy, covers: [] }, null)).rejects.toThrow('already in Kestrel');
    expect(JSON.stringify(await t.secrets.read())).not.toContain(TWO);
  });

  it('wait for a server this computer has not read yet', async () => {
    const t = await setUp(entry('files', 'user'));
    expect(await t.found.cover({ id: '0my1qoruc-6b0f', pin: 'a'.repeat(32), copies: [t.ref(await t.at('user'))] }, null)).toEqual({ state: 'syncing' });
    expect(await t.list()).toHaveLength(1);
  });
});
