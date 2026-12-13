import { useMemo } from 'react';
import { ready } from '@kestrel/server/sourced';
import type { VaultItem } from '@kestrel/server/vault';
import { useApp } from '../store.ts';
import { useResource } from './resources.ts';

export const VAULT_PATH = '/api/connect/vault';
export interface VaultInventory {
  local: string | null;
  computers: { id: string; name: string }[];
  items: VaultItem[];
  projects?: { id: string; name: string; localId?: string }[];
}
const parse = (raw: unknown) => ready(raw as VaultInventory);

export function useVaultInventory() {
  const account = useApp((state) => state.connect?.accounts?.find((entry) => entry.active)?.id);
  const switching = useApp((state) => state.connect?.accountSwitching);
  const path = switching ? null : account ? `${VAULT_PATH}?account=${encodeURIComponent(account)}` : VAULT_PATH;
  const revision = useApp((state) => state.connect?.vaultRevision ?? 0);
  const projects = useApp((state) => state.workspace?.projects);
  const projectKey = useMemo(() => JSON.stringify(projects?.map(({ id, name, alsoOn, folders }) => [id, name, alsoOn, folders])) ?? '', [projects]);
  return { ...useResource(path, parse, `${revision}:${projectKey}`, undefined, true), account, switching };
}
