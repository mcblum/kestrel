import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { openJson, sealJson, writeAtomically } from '../connect/link/vault.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { vaultEntry, vaultId } from '@kestrel/agent-contract/shared/vault';

const record = vaultEntry.extend({
  account: z.string(),
  local: vaultId,
  source: vaultId,
  sourceKey: z.string(),
  grants: z.array(z.object({ id: vaultId, key: z.string() })),
});
const data = z.strictObject({ version: z.literal(2), records: z.array(record) });
export type VaultRecord = z.infer<typeof record>;

export interface ShareStore {
  storage: 'keystore' | 'file';
  read(): VaultRecord[];
  write(records: VaultRecord[]): void;
}

export function fileShareStore(path: string, key: Buffer | null): ShareStore {
  return {
    storage: key ? 'keystore' : 'file',
    read() {
      try {
        const bytes = readFileSync(path);
        return data.parse(key ? openJson(key, bytes) : JSON.parse(bytes.toString('utf8'))).records;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw new Refused('Kestrel Vault could not open its protected store.');
      }
    },
    write(records) {
      try {
        const wrapped = { version: 2, records };
        writeAtomically(path, key ? sealJson(key, wrapped) : Buffer.from(JSON.stringify(wrapped)));
      } catch {
        throw new Refused('Kestrel Vault could not save its protected store.');
      }
    },
  };
}
