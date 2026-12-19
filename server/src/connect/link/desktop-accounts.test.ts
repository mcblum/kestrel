import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { accountId, connectVault, desktopAccountStore } from './desktop-accounts.ts';
import { tokensFor } from './connect-fakes.ts';
import { sqlitePersistence } from '../../persistence/sqlite.ts';
import { sealedCredentials, NO_CREDENTIALS } from '../../tickets/credentials.ts';
import { sealedSecrets } from '../../mcp-servers/secrets.ts';
import { PROTECTED_FILES } from '@kestrel/agent-contract/shared/protected-files';
import { Workspace } from '../../workspace.ts';

test.each([null, randomBytes(32)])('splits saved credentials and leaves existing account data in place', async (key) => {
  const root = await mkdtemp(join(tmpdir(), 'kestrel-desktop-accounts-'));
  try {
    const original = tokensFor(1, Date.now(), 'original');
    const second = tokensFor(2, Date.now(), 'second');
    const vault = connectVault(root, key);
    await vault.write({
      tokens: original, device: null,
      accounts: [{ id: accountId(second), email: second.email, data: { tokens: second, device: null } }],
    });
    const existing = join(root, 'kestrel.sqlite');
    await writeFile(existing, 'existing store');
    await desktopAccountStore(root, root, key);
    await desktopAccountStore(root, root, key);
    const parent = join(root, 'desktop-accounts');
    const [folder] = (await readdir(parent)).filter((item) => item !== 'owners');
    const dataDir = join(parent, folder!);
    const files = await readdir(dataDir);
    expect(files).toEqual([key ? 'connect.sealed' : 'connect.json']);
    expect(await readFile(existing, 'utf8')).toBe('existing store');
    expect(await vault.read()).toMatchObject({ tokens: original, deviceAccount: accountId(original) });
    expect((await vault.read()).accounts).toBeUndefined();
    expect(await connectVault(dataDir, key).read()).toMatchObject({ tokens: second, deviceAccount: accountId(second) });
    const claim = await desktopAccountStore(root, dataDir, key);
    expect(() => claim(accountId(original))).toThrow(/belongs to another account/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test.each([
  ['left selected', (added: ReturnType<typeof tokensFor>) => added],
  ['signed out of', () => null],
])('the existing store stays with the account it was made under when the added account was %s', async (_what, activeTokens) => {
  const root = await mkdtemp(join(tmpdir(), 'kestrel-desktop-owner-'));
  try {
    const first = tokensFor(1, Date.now(), 'first', 'first@example.com');
    const added = tokensFor(2, Date.now(), 'added', 'added@example.com');
    const vault = connectVault(root, null);
    // As the in-place build left it: the added account on top, the first one saved beside it with the computer's old choices.
    await vault.write({
      tokens: activeTokens(added), device: null, deviceAccount: accountId(added), accountEmail: added.email,
      sharing: { keptOff: [], attachments: false, shared: [] },
      accounts: [{ id: accountId(first), email: first.email, nickname: 'Work', data: { tokens: first, device: null, sharing: { keptOff: ['p1'], attachments: true } } }],
    });
    await desktopAccountStore(root, root, null);
    expect(await vault.read()).toMatchObject({ tokens: first, deviceAccount: accountId(first), accountEmail: first.email, accountNickname: 'Work', sharing: { keptOff: ['p1'], attachments: true } });
    expect((await vault.read()).accounts).toBeUndefined();
    const parent = join(root, 'desktop-accounts');
    const [folder] = (await readdir(parent)).filter((item) => item !== 'owners');
    expect(await connectVault(join(parent, folder!), null).read()).toMatchObject({ tokens: activeTokens(added), deviceAccount: accountId(added), accountEmail: added.email, sharing: { shared: [] } });
    // The added account can never claim the existing store afterwards.
    const claim = await desktopAccountStore(root, root, null);
    expect(() => claim(accountId(added))).toThrow(/already has a store|belongs to another account/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('each account opens its own workspace and secret stores', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kestrel-desktop-data-'));
  const original = sqlitePersistence(join(root, 'kestrel.sqlite'));
  const key = randomBytes(32);
  const owner = tokensFor(1, Date.now(), 'original');
  const second = tokensFor(2, Date.now(), 'second');
  try {
    const workspace = new Workspace(original);
    await workspace.addProject({ id: 'local', name: 'Original project', path: root, isGit: false });
    await workspace.addGroup('Original group');
    await original.putSetting('model-presets', 'original presets');
    const mcp = { example: { TOKEN: 'test value' } };
    const tracker = { ...NO_CREDENTIALS, linear: { key: 'test key' } };
    await sealedSecrets(join(root, PROTECTED_FILES.mcpSealed), key).write(mcp);
    await sealedCredentials(join(root, PROTECTED_FILES.trackersSealed), key).write(tracker);
    await connectVault(root, key).write({
      tokens: owner, device: null,
      accounts: [{ id: accountId(second), email: second.email, data: { tokens: second, device: null } }],
    });
    await desktopAccountStore(root, root, key);
    const accountFolder = join(root, 'desktop-accounts');
    const [name] = (await readdir(accountFolder)).filter((item) => item !== 'owners');
    const dataDir = join(accountFolder, name!);
    const added = sqlitePersistence(join(dataDir, 'kestrel.sqlite'));
    try {
      expect((await new Workspace(added).state()).projects).toEqual([]);
      expect(await added.listGroups()).toEqual([]);
      expect(await added.getSetting('model-presets')).toBeNull();
      expect(await sealedSecrets(join(dataDir, PROTECTED_FILES.mcpSealed), key).read()).toEqual({});
      expect(await sealedCredentials(join(dataDir, PROTECTED_FILES.trackersSealed), key).read()).toEqual(NO_CREDENTIALS);
      expect((await workspace.state()).projects).toMatchObject([{ id: 'local', name: 'Original project' }]);
      expect(await original.getSetting('model-presets')).toBe('original presets');
      expect(await sealedSecrets(join(root, PROTECTED_FILES.mcpSealed), key).read()).toEqual(mcp);
      expect(await sealedCredentials(join(root, PROTECTED_FILES.trackersSealed), key).read()).toEqual(tracker);
    } finally {
      await added.close();
    }
  } finally {
    await original.close();
    await rm(root, { recursive: true, force: true });
  }
});
