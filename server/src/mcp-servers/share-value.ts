// One computer's own secret made the value every computer uses (docs/designs/mcp-servers.md, section 18.8), on the
// computer that has it. It puts the secret in the account's Vault itself, as Settings → Vault there would, and points the
// server at it: whoever asked is told which Vault secret it is and never the value.
//
// The Vault secret comes first, then the definition in one transaction, then this computer's own copy goes. Stopped in
// between, the server has the value it had, and Vault at most a secret nothing uses yet.
import type { VaultItem } from '@kestrel/agent-contract/connect';
import { Refused } from '@kestrel/agent-contract/core';
import type { VaultSync } from '../kestrel-vault/sync.ts';

/** This computer's Vault, as far as making a secret goes. */
export type VaultMaker = Pick<VaultSync, 'create' | 'remove'>;

export interface NewVaultSecret { name: string; value: string; projects: string[]; access: string[] }

/** What the asker is told: the Vault secret by id and name. Never the value. */
export type SharedValue = { state: 'shared'; vaultId: string; name: string };

/** Vault's words when a name is taken in the scope (kestrel-vault/sync.ts `checkName`). */
const NAME_TAKEN = 'Choose a different name in this scope.';

/** Makes a secret in Vault, never over one of its name, with a refusal that says what to do about it. */
export async function newVaultSecret(vault: Pick<VaultMaker, 'create'>, secret: NewVaultSecret): Promise<VaultItem> {
  try {
    return await vault.create({ ...secret, format: 'Text' });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    throw new Refused(error.message === NAME_TAKEN ? `Vault already has a secret named ${secret.name}. Choose that secret, or give the new one another name.` : `${secret.name} could not be saved in Vault: ${error.message}`);
  }
}
