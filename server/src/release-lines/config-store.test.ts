// A project's release-line settings (release-lines-plan.md, B.2): a field of the account's settings book, keyed by the
// name every computer knows the project by, so they reach every computer of the account; never a project kept off
// Kestrel Connect, and never a folder with no repository. Checked by the library's one rule before they are kept.
import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { accountSettingStore, ACCOUNT_SETTINGS, SettingsBook } from '../settings/book.ts';
import { arrivingSettings, travellingSettings, type ProjectNames } from '../shared/account-settings.ts';
import { readReleaseLineConfig, releaseLineConfigProblem } from '@kestrel/agent-contract/projects';
import { OLDER_KESTREL_SAYS, RELEASE_LINES_KEY, RELEASE_SOURCES_KEY, ReleaseLineSettings, setUpByNewer } from './config-store.ts';

const REPO = 'account|gitlab.example.com/acme/shop';
const OTHER = 'account|github.com/acme/tools';

/** p1 and p2 are clones of repositories; folder is a plain folder known only here. */
const names = async (): Promise<ProjectNames> => ({
  scopeOf: (id) => ({ p1: REPO, p2: OTHER, folder: 'folder' } as Record<string, string>)[id] ?? null,
  idsOf: (scope) => ({ [REPO]: ['p1'], [OTHER]: ['p2'] } as Record<string, string[]>)[scope] ?? [],
});

const shop = { enabled: true, branchPattern: 'release/{major}.{minor}', developBranch: '', version: { from: 'file', path: 'app/package.json', field: 'version' }, prerelease: 'beta', notes: { path: 'whats-new/{major}.{minor}.0.md', newFileFor: 'minor' } };
const tools = { enabled: true, branchPattern: 'stable-{major}-{minor}', developBranch: 'trunk', version: { from: 'tag', pattern: 'v{version}' }, prerelease: '', notes: null };

function computer() {
  const db = memoryPersistence();
  const book = new SettingsBook(db);
  const store = accountSettingStore(db, book, names);
  return { db, book, store, settings: new ReleaseLineSettings({ settings: store, names }) };
}

describe('ReleaseLineSettings', () => {
  it('keeps each project\'s settings apart, as the library reads them', async () => {
    const { settings } = computer();
    expect(await settings.of('p1')).toBeNull();
    await settings.set('p1', shop);
    await settings.set('p2', { ...tools, branchPattern: '  stable-{major}-{minor} ', later: 'a newer Kestrel field' });
    expect(await settings.of('p1')).toEqual(shop);
    expect(await settings.of('p2')).toEqual(tools);
  });

  it('refuses settings the library refuses, with its reason, and keeps what was there', async () => {
    const { settings } = computer();
    await settings.set('p1', shop);
    await expect(settings.set('p1', { ...shop, branchPattern: 'release/{major}.{patch}' })).rejects.toThrow(/\{patch\}/);
    await expect(settings.set('p1', { ...shop, developBranch: 'release/1.2' })).rejects.toThrow(/matches the branch pattern/);
    expect(await settings.of('p1')).toEqual(shop);
  });

  it('saves only what the save check takes, and reads what was kept under looser reading rules', async () => {
    // Names with large line numbers would be too long for git: the save check refuses it, the reading rules take it.
    const long = { ...shop, branchPattern: `release/${'é'.repeat(110)}-{major}.{minor}` };
    expect(releaseLineConfigProblem(long)).toMatch(/too long/);
    const { settings, db } = computer();
    await expect(settings.set('p1', long)).rejects.toThrow(/too long/);
    expect(await settings.of('p1')).toBeNull();
    // Kept before the rule existed (written straight to the store, as an older Kestrel did): still read, so views work.
    const store = accountSettingStore(db, new SettingsBook(db), names);
    await store.putSetting(RELEASE_LINES_KEY, JSON.stringify({ [REPO]: { project: REPO, config: long } }));
    expect(await new ReleaseLineSettings({ settings: store, names }).of('p1')).toEqual(long);
  });

  it('finds a project held only on another computer by the name it travels under', async () => {
    const { settings } = computer();
    await settings.set(REPO, shop);
    expect(await settings.of(REPO)).toEqual(shop);
    expect(await settings.of('p1')).toEqual(shop);
  });

  it('refuses a folder with no repository, which has no Git host to open requests on', async () => {
    const { settings } = computer();
    await expect(settings.set('folder', shop)).rejects.toThrow(/repository on a Git host/);
    await expect(settings.set('machine|mini|p9', shop)).rejects.toThrow(/repository on a Git host/);
  });

  it('removes a project\'s settings', async () => {
    const { settings } = computer();
    await settings.set('p1', shop);
    await settings.set('p2', tools);
    await settings.remove('p1');
    expect(await settings.of('p1')).toBeNull();
    expect(await settings.of('p2')).toEqual(tools);
  });

  it('travels to the account, except a project kept off Kestrel Connect', async () => {
    const here = computer();
    await here.settings.set('p1', shop);
    await here.settings.set('p2', tools);
    const book = await here.book.book();
    const sent = travellingSettings(ACCOUNT_SETTINGS, book, new Set([OTHER]));
    expect(Object.keys(sent).filter((f) => f.startsWith(`${RELEASE_LINES_KEY}|`))).toEqual([`${RELEASE_LINES_KEY}|${REPO}`]);

    // Another computer of the account takes the fields in, and reads the same settings for its own clone.
    const there = computer();
    await there.book.change((fields) => ({ book: { ...fields, ...arrivingSettings(ACCOUNT_SETTINGS, sent) }, answer: undefined }));
    expect(await there.settings.of('p1')).toEqual(shop);
    expect(await there.settings.of('p2')).toBeNull();
  });
});

describe('settings an older Kestrel cannot read (B.13)', () => {
  const commands = { ...shop, version: { from: 'commands', read: 'make -s version', set: 'make set-version', files: ['version.mk', 'app/version.txt'] } };
  const stable = { ...shop, branchPattern: 'stable', version: { from: 'file', path: 'Cargo.toml', field: 'package.version', format: 'toml' }, prerelease: '', notes: null };
  /** A computer of the account on a Kestrel from before the second setting: it reads and writes only the first. */
  const older = (c: ReturnType<typeof computer>) => ({
    async read(scope: string) {
      const all = JSON.parse((await c.store.getSetting(RELEASE_LINES_KEY)) ?? '{}') as Record<string, { config: unknown }>;
      return all[scope]?.config;
    },
    async write(scope: string, config: unknown) {
      const all = JSON.parse((await c.store.getSetting(RELEASE_LINES_KEY)) ?? '{}') as Record<string, unknown>;
      await c.store.putSetting(RELEASE_LINES_KEY, JSON.stringify({ ...all, [scope]: { project: scope, config } }));
    },
  });

  it('keeps every new source and a fixed branch whole, through JSON and to another computer', async () => {
    const here = computer();
    await here.settings.set('p1', commands);
    await here.settings.set('p2', stable);
    expect(await here.settings.of('p1')).toEqual(commands);
    expect(await here.settings.of('p2')).toEqual(stable);
    const there = computer();
    const sent = JSON.parse(JSON.stringify(travellingSettings(ACCOUNT_SETTINGS, await here.book.book(), new Set())));
    await there.book.change((fields) => ({ book: { ...fields, ...arrivingSettings(ACCOUNT_SETTINGS, sent) }, answer: undefined }));
    expect(await there.settings.of('p1')).toEqual(commands);
    expect(await there.settings.of('p2')).toEqual(stable);
  });

  it('gives an older Kestrel settings it reads, whose version file says to update', async () => {
    const c = computer();
    await c.settings.set('p1', commands);
    await c.settings.set('p2', stable);
    for (const scope of [REPO, OTHER]) {
      const seen = await older(c).read(scope);
      expect(readReleaseLineConfig(seen)).toMatchObject({ ok: true });
      // Only the fields and values the first shape had.
      expect(seen).toMatchObject({ version: { from: 'file', path: OLDER_KESTREL_SAYS, field: 'version' } });
      expect(Object.keys((seen as { version: object }).version)).toEqual(['from', 'path', 'field']);
      expect((seen as { branchPattern: string }).branchPattern).toMatch(/\{major\}.*\{minor\}/);
    }
  });

  it('loses nothing when an older Kestrel saves over what it was given', async () => {
    const c = computer();
    await c.settings.set('p1', commands);
    await older(c).write(REPO, shop);
    expect(await c.settings.of('p1')).toEqual(commands);
  });

  it('keeps settings of the first shape where every Kestrel reads them, and nowhere else', async () => {
    const c = computer();
    await c.settings.set('p1', shop);
    expect(await older(c).read(REPO)).toEqual(shop);
    expect(JSON.parse((await c.store.getSetting(RELEASE_SOURCES_KEY)) ?? '{}')).toEqual({});
    await c.settings.set('p1', commands);
    await c.settings.set('p1', tools);
    expect(await c.settings.of('p1')).toEqual(tools);
    expect(await older(c).read(REPO)).toEqual(tools);
    expect(JSON.parse((await c.store.getSetting(RELEASE_SOURCES_KEY)) ?? '{}')).toEqual({});
  });

  it('says settings of a newer Kestrel are, and neither writes over nor removes them', async () => {
    const c = computer();
    const newer = { project: REPO, config: { ...shop, version: { from: 'registry', url: 'later' } }, format: 3 };
    await c.store.putSetting(RELEASE_SOURCES_KEY, JSON.stringify({ [REPO]: newer }));
    expect(await c.settings.look('p1')).toEqual({ config: null, problem: setUpByNewer });
    await expect(c.settings.set('p1', shop)).rejects.toThrow(setUpByNewer);
    await expect(c.settings.remove('p1')).rejects.toThrow(setUpByNewer);
    await c.settings.set('p2', commands);
    expect(JSON.parse((await c.store.getSetting(RELEASE_SOURCES_KEY))!)[REPO]).toEqual(newer);
  });

  it('reads one whole set of settings when a save stops between its two writes, whichever way it went', async () => {
    const c = computer();
    let failing = false;
    let writes = 0;
    const flaky = { getSetting: (k: string) => c.store.getSetting(k), putSetting: async (k: string, v: string) => { writes += 1; if (failing && writes === 2) throw new Error('disk full'); await c.store.putSetting(k, v); } };
    const settings = new ReleaseLineSettings({ settings: flaky as never, names });
    const cut = async (config: unknown) => { failing = true; writes = 0; await expect(settings.set('p1', config)).rejects.toThrow('disk full'); failing = false; };
    await settings.set('p1', shop);
    await cut(commands);
    expect(await settings.of('p1')).toEqual(commands);
    await settings.set('p1', commands);
    await cut(tools);
    expect(await settings.of('p1')).toEqual(commands);
    // Saved again, it goes through.
    await settings.set('p1', tools);
    expect(await settings.of('p1')).toEqual(tools);
  });

  it('keeps a project kept off Kestrel Connect here in both settings, and removes both', async () => {
    const c = computer();
    await c.settings.set('p1', commands);
    const sent = travellingSettings(ACCOUNT_SETTINGS, await c.book.book(), new Set([REPO]));
    expect(Object.keys(sent).filter((f) => f.includes(REPO))).toEqual([]);
    await c.settings.remove('p1');
    expect(await c.settings.of('p1')).toBeNull();
    expect(await older(c).read(REPO)).toBeUndefined();
  });
});
