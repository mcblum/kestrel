// The workflows' incoming hooks' secrets on this computer (Factories design, section 7): each hook's address secret (the
// part of its address a sender proves it was given; the service holds only its SHA-256) and, when its sender signs, the
// signing secret the user pasted. Kept where the tracker credentials are (tickets/credentials.ts): sealed under the key the
// app keeps in the OS keystore, or a file only the user can read where there is none. Never the database, never an
// agent's environment, never a log. Shown afterwards only as set or not set.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { ConnectStorage } from '@kestrel/agent-contract/shared/connect';
import { HOOK_ID } from '@kestrel/agent-contract/shared/workflow-input';
import { openJson, sealJson, writeAtomically } from '../../connect/link/vault.ts';

export interface HookSecrets {
  /** The secret in the hook's address. */
  address: string;
  /** The sender's signing secret, when its sender signs. */
  signing: string | null;
}

export type HookSecretBook = Readonly<Record<string, HookSecrets>>;

export interface HookSecretStore {
  readonly storage: ConnectStorage;
  read(): Promise<HookSecretBook>;
  write(book: HookSecretBook): Promise<void>;
}

const SECRET = /^[\x21-\x7e]{1,512}$/;

/** A stored book, checked: anything malformed reads as that hook having no secret here. Pure. */
export function asHookSecrets(raw: unknown): HookSecretBook {
  const out: Record<string, HookSecrets> = {};
  if (typeof raw !== 'object' || raw === null) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!HOOK_ID.test(id) || typeof v !== 'object' || v === null) continue;
    const { address, signing } = v as Record<string, unknown>;
    if (typeof address !== 'string' || !SECRET.test(address)) continue;
    out[id] = { address, signing: typeof signing === 'string' && SECRET.test(signing) ? signing : null };
  }
  return out;
}

export function sealedHookSecrets(path: string, key: Buffer): HookSecretStore {
  return {
    storage: 'keystore',
    async read() {
      if (!existsSync(path)) return {};
      try {
        return asHookSecrets(openJson(key, readFileSync(path)));
      } catch {
        console.error("[kestrel] the incoming hooks' secrets could not be opened; their hooks read as not set");
        return {};
      }
    },
    async write(book) {
      if (Object.keys(book).length === 0 && existsSync(path)) rmSync(path);
      else writeAtomically(path, sealJson(key, book));
    },
  };
}

export function plainHookSecrets(path: string): HookSecretStore {
  return {
    storage: 'file',
    async read() {
      if (!existsSync(path)) return {};
      try {
        return asHookSecrets(JSON.parse(readFileSync(path, 'utf8')));
      } catch {
        return {};
      }
    },
    async write(book) {
      if (Object.keys(book).length === 0 && existsSync(path)) rmSync(path);
      else writeAtomically(path, Buffer.from(JSON.stringify(book), 'utf8'));
    },
  };
}

export function memoryHookSecrets(initial: HookSecretBook = {}): HookSecretStore & { current(): HookSecretBook } {
  let book = initial;
  return {
    storage: 'keystore',
    read: async () => book,
    write: async (next) => {
      book = next;
    },
    current: () => book,
  };
}
