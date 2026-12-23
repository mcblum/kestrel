// A project's release-line settings (release-lines-plan.md, B.2): a field of the account's settings book, keyed by the
// name every computer knows the project by, so they reach every computer of the account; never a project kept off
// Kestrel Connect, and never a folder with no repository. Checked by the library's one rule before they are kept.
import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { accountSettingStore, ACCOUNT_SETTINGS, SettingsBook } from '../settings/book.ts';
import { arrivingSettings, travellingSettings, type ProjectNames } from '../shared/account-settings.ts';
import { releaseLineConfigProblem } from '@kestrel/agent-contract/projects';
import { RELEASE_LINES_KEY, ReleaseLineSettings } from './config-store.ts';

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
  return { db, book, settings: new ReleaseLineSettings({ settings: store, names }) };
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
