// This computer's artifacts key (docs/designs/kestrel-artifacts.md, section 5): 32 random bytes under which every
// version's content key is wrapped. It lives only in the protected store: sealed under the key the app keeps in the OS
// keystore, or, where there is none, a file only the user can read (which Settings says in the words it already uses).
// Never the database, never a log. Made the first time an artifact is saved; never made again over one that cannot be
// opened, since that would lose every artifact sealed under it.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConnectStorage } from '@kestrel/agent-contract/shared/connect';
import { PROTECTED_FILES } from '@kestrel/agent-contract/shared/protected-files';
import { openJson, sealJson, writeAtomically } from '../connect/link/vault.ts';

export interface ArtifactsKey {
  readonly storage: ConnectStorage;
  /** The key, made and kept the first time it is wanted. Throws when the store holds one that cannot be opened. */
  get(): Buffer;
}

const asKey = (raw: unknown): Buffer | null => {
  const text = raw && typeof raw === 'object' ? (raw as { key?: unknown }).key : null;
  const key = typeof text === 'string' ? Buffer.from(text, 'base64') : null;
  return key && key.length === 32 ? key : null;
};

/** The artifacts key in `dataDir`, sealed under `vaultKey` when there is one. */
export function artifactsKey(dataDir: string, vaultKey: Buffer | null): ArtifactsKey {
  const path = join(dataDir, vaultKey ? PROTECTED_FILES.artifactsSealed : PROTECTED_FILES.artifactsPlain);
  let held: Buffer | null = null;
  return {
    storage: vaultKey ? 'keystore' : 'file',
    get() {
      if (held) return held;
      if (existsSync(path)) {
        let opened: Buffer | null = null;
        try {
          const bytes = readFileSync(path);
          opened = asKey(vaultKey ? openJson(vaultKey, bytes) : JSON.parse(bytes.toString('utf8')));
        } catch {
          opened = null;
        }
        if (!opened) throw new Error('Artifacts cannot be opened on this computer: its protected store could not be read.');
        held = opened;
        return held;
      }
      const made = randomBytes(32);
      const value = { key: made.toString('base64') };
      writeAtomically(path, vaultKey ? sealJson(vaultKey, value) : Buffer.from(JSON.stringify(value), 'utf8'));
      held = made;
      return held;
    },
  };
}
