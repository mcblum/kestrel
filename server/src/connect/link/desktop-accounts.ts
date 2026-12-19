import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Refused } from '@kestrel/agent-contract/refused';
import { PROTECTED_FILES } from '@kestrel/agent-contract/shared/protected-files';
import { tokenIssuer } from './identity.ts';
import { keyedFileVault, plainFileVault, type SavedAccount, type StoredTokens, type VaultData } from './vault.ts';

export const accountId = (tokens: StoredTokens): string => JSON.stringify([tokenIssuer(tokens), tokens.subject]);

/**
 * The account the data already on this computer was made under, among the sign-ins of a vault from the build that
 * switched accounts in place. Not simply the one last active: someone who added an account and left it selected (or
 * signed out of it) would have their existing work handed to the new account. The first account's choices were taken
 * over from the computer's old settings, which had no list of shared projects; an account added later always has one
 * (`AccountSharing.shared`). When exactly one sign-in is of the first kind it is the owner; otherwise the active one.
 */
export function originalAccount(all: readonly SavedAccount[], active: string | undefined): string | undefined {
  const first = all.filter((saved) => saved.data.sharing?.shared === undefined);
  return first.length === 1 ? first[0]!.id : active;
}

export function connectVault(dataDir: string, key: Buffer | null) {
  return key ? keyedFileVault(join(dataDir, PROTECTED_FILES.connectSealed), key) : plainFileVault(join(dataDir, PROTECTED_FILES.connectPlain));
}

/** Only the original server performs migration, before the supervisor starts the others. */
export async function desktopAccountStore(root: string, dataDir: string, key: Buffer | null) {
  const accountsDir = join(root, 'desktop-accounts');
  const owners = join(accountsDir, 'owners');
  mkdirSync(owners, { recursive: true, mode: 0o700 });
  function claim(id: string, directory = dataDir) {
    const ownerKey = createHash('sha256').update(id).digest('hex');
    const path = join(owners, ownerKey);
    const location = resolve(directory);
    // Even a missing or unreadable vault cannot turn an owned data store into a fresh one.
    for (const entry of readdirSync(owners)) {
      if (entry !== ownerKey && readFileSync(join(owners, entry), 'utf8') === location) {
        throw new Refused('This store belongs to another account. Add or switch accounts in the desktop app.');
      }
    }
    try {
      writeFileSync(path, location, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (readFileSync(path, 'utf8') !== location) throw new Refused('This account already has a store on this computer. Sign in from that account’s window.');
    }
  }
  const vault = connectVault(dataDir, key);
  const data = await vault.read();
  const active = data.tokens ? accountId(data.tokens) : data.deviceAccount;
  if (resolve(root) !== resolve(dataDir) || !data.accounts) {
    if (active) claim(active);
    return claim;
  }
  // The vault of the build that switched accounts in place: one store, several sign-ins. The store stays where it
  // is, with the account it was made under; every other sign-in gets a folder of its own.
  const { accounts, attentionToken: _subscription, ...current } = data;
  const all: SavedAccount[] = [
    ...(active ? [{ id: active, email: current.tokens?.email ?? current.accountEmail ?? '', ...(current.accountNickname ? { nickname: current.accountNickname } : {}), data: current }] : []),
    ...accounts.filter((saved) => saved.id !== active),
  ];
  const owner = originalAccount(all, active);
  if (owner) claim(owner);
  for (const saved of all) {
    if (saved.id === owner) continue;
    const directory = join(accountsDir, createHash('sha256').update(saved.id).digest('hex'));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    claim(saved.id, directory);
    const path = join(directory, key ? PROTECTED_FILES.connectSealed : PROTECTED_FILES.connectPlain);
    if (!existsSync(path)) {
      const { attentionToken: _token, ...signIn } = saved.data;
      await connectVault(directory, key).write({
        ...signIn, deviceAccount: saved.id, accountEmail: saved.email, ...(saved.nickname ? { accountNickname: saved.nickname } : {}),
      });
    }
  }
  const kept = all.find((saved) => saved.id === owner);
  const source: Omit<VaultData, 'accounts'> = kept?.data ?? current;
  const { attentionToken: _kept, ...original } = source;
  await vault.write({
    ...original, deviceAccount: owner,
    ...(kept && kept.id !== active ? { accountEmail: kept.email, ...(kept.nickname ? { accountNickname: kept.nickname } : {}) } : {}),
  });
  return claim;
}
