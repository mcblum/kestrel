// The Vault inventory's shape as the page holds it, and pure rules over it. No React or store here, so tests import it.
import type { VaultItem } from '@kestrel/agent-contract/connect';

export interface VaultInventory {
  local: string | null;
  computers: { id: string; name: string }[];
  items: VaultItem[];
  projects?: { id: string; name: string; localId?: string }[];
}

/** A Vault secret an MCP server's value may name, and which of the computers that run the server it is not shared with. */
export interface McpVaultChoice { item: VaultItem; missing: string[] }

/**
 * The Vault secrets an MCP server's value may name: every secret of the account that applies to all the server's
 * projects (app-wide, or scoped to each of them), whether or not it is shared with the computers that run it: a binding
 * stores only the secret's id and is resolved on each computer (mcp-servers/store.ts), so `missing` names the ones
 * (`computers`, by device id) still to share it with. A server for every project is offered only app-wide secrets.
 */
export function mcpVaultChoices(inventory: VaultInventory | null, projects: 'all' | readonly string[], computers: readonly string[]): McpVaultChoice[] {
  if (!inventory) return [];
  const scopes = projects === 'all' ? [] : projects.map((id) => inventory.projects?.find((p) => p.localId === id || p.id === id)?.id ?? null);
  const names = new Map(inventory.computers.map((c) => [c.id, c.name]));
  return inventory.items
    .filter((item) => !item.projects.length || (scopes.length > 0 && scopes.every((scope) => scope !== null && item.projects.includes(scope))))
    .map((item) => ({ item, missing: computers.filter((id) => !item.access.includes(id)).map((id) => names.get(id) ?? 'another computer') }));
}
