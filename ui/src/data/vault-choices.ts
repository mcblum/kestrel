// The Vault inventory's shape as the page holds it, and pure rules over it. No React or store here, so tests import it.
import type { VaultItem } from '@kestrel/agent-contract/shared/vault';

export interface VaultInventory {
  local: string | null;
  computers: { id: string; name: string }[];
  items: VaultItem[];
  projects?: { id: string; name: string; localId?: string }[];
}

/** A Vault secret an MCP server's value may name, and whether the computer that runs the server holds it. */
export interface McpVaultChoice { item: VaultItem; here: boolean }

/**
 * The Vault secrets an MCP server's value may name: every secret of the account that applies to the server's project
 * (app-wide, or scoped to that project), whether or not it is shared with this computer. A binding stores only the
 * secret's id and is resolved on the computer that runs the session (mcp-servers/store.ts), so a server that runs on a
 * worker node binds to a secret shared with that node alone; `here` says whether this computer holds it too. A server
 * with no project (a default server) starts in every project, so it is offered only app-wide secrets.
 */
export function mcpVaultChoices(inventory: VaultInventory | null, projectLocalId: string | null, computerId?: string): McpVaultChoice[] {
  if (!inventory) return [];
  // Another computer's server (`computerId`): its project ids are that computer's own, which this inventory cannot map,
  // so a server kept to a project is offered every secret and that computer refuses one out of the project's scope.
  const project = projectLocalId && !computerId ? inventory.projects?.find(({ localId }) => localId === projectLocalId)?.id : undefined;
  const holder = computerId ?? inventory.local;
  return inventory.items
    .filter((item) => !item.projects.length || (computerId !== undefined && projectLocalId !== null) || (project !== undefined && item.projects.includes(project)))
    .map((item) => ({ item, here: holder !== null && item.access.includes(holder) }));
}
