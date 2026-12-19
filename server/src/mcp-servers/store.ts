// Kestrel's list of MCP servers (docs/designs/mcp-servers.md): each server's definition in the
// database through the persistence facade (one setting, `mcp-servers`), its secret values in the sealed
// store (secrets.ts). The split is shared/mcp-servers.ts's; nothing here returns a secret value except
// `forSession`, whose answer goes only into the configuration an agent is handed.
//
// A server for every project is switched on in the defaults and every project's own setup when it is
// added, and off everywhere when it is removed or moved to one project (workspace-settings.ts), in the
// same transaction as the list.
import type { Persistence } from '../persistence/types.ts';
import { validateHeaderValue } from 'node:http';
import type { VaultCredentials } from '../kestrel-vault/sync.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { enabledServers, type DiscoveredServer, type ProjectSetup, type McpConfig } from '@kestrel/agent-contract/shared/setup';
import { unimportedServers, asServerDefs, kestrelServersFor, mergeServers, missingValues, nextSecrets, parseServerInput, secretSlots, serverConfig, serverView, slotOf, templateSlotOf, valueSlots, vaultTemplateParts, type HandedServer, type McpSecrets, type McpServerDef, type McpServerView } from '@kestrel/agent-contract/shared/mcp-servers';
import { migrateImportedSwitches, switchServerEverywhere } from '../workspace-settings.ts';
import type { McpSecretStore } from './secrets.ts';

export const MCP_SERVERS_KEY = 'mcp-servers';

async function readDefs(db: Pick<Persistence, 'getSetting'>): Promise<McpServerDef[]> {
  try {
    return asServerDefs(JSON.parse((await db.getSetting(MCP_SERVERS_KEY)) ?? '[]'));
  } catch {
    return [];
  }
}

/** The list as the UI and other parts of Kestrel see it. */
export interface McpServerList {
  servers: McpServerView[];
  /** Where the values are kept: the OS keystore, or a file only the user can read. */
  storage: McpSecretStore['storage'];
}

export class McpServerStore {
  /** Secret writes run one after another, so two saves cannot drop each other's values. */
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: Persistence,
    private readonly secrets: McpSecretStore,
    private readonly vaultCredentials?: (projectId: string | null) => Promise<VaultCredentials | null> | VaultCredentials | null,
  ) {}

  defs(): Promise<McpServerDef[]> {
    return readDefs(this.db);
  }

  /** Every server, without a secret value: the names of its secrets and whether each is set. */
  async list(): Promise<McpServerList> {
    const [defs, stored] = await Promise.all([this.defs(), this.secrets.read()]);
    return { servers: defs.map((d) => serverView(d, stored[d.name])), storage: this.secrets.storage };
  }

  async view(name: string): Promise<McpServerView> {
    const { servers } = await this.list();
    const found = servers.find((s) => s.name === name);
    if (!found) throw new Refused(`No MCP server named ${name}.`);
    return found;
  }

  /**
   * Adds a server (`name` null) or changes the one named. The name of a server cannot change: its
   * name is what the setup lists and its values are kept by. Values typed are sealed; a secret left
   * empty keeps what it had.
   */
  async save(name: string | null, raw: unknown, source?: { key: string; name: string; appliesTo: (folder: string | null) => boolean; keepOriginal: boolean }): Promise<McpServerView> {
    const projectIds = (await this.db.listProjects()).map((p) => p.id);
    const input = parseServerInput(raw, projectIds);
    const templates = valueSlots(input.def).filter(({ value, slot }) => value.vaultTemplate && input.typed[slot]);
    if (templates.length) {
      const account = (await this.vaultCredentials?.(input.def.projectId))?.account;
      if (!account) throw new Refused('Join your Kestrel account before saving a Vault template.');
      for (const { slot } of templates) input.typed[slot] = JSON.stringify({ account, template: input.typed[slot] });
    }
    if (name !== null && input.def.name !== name) throw new Refused("A server's name cannot be changed. Remove it and add it again under the new name.");
    await this.db.transaction(async (tx) => {
      const defs = await readDefs(tx);
      const before = defs.find((d) => d.name === input.def.name);
      if (name === null && before) throw new Refused(`There is already an MCP server named ${input.def.name}.`);
      if (name !== null && !before) throw new Refused(`No MCP server named ${name}.`);
      const importedFrom = source?.key;
      if (importedFrom && defs.some(d => d.importedFrom === importedFrom)) throw new Refused('This MCP configuration has already been imported.');
      const origin = importedFrom ?? before?.importedFrom;
      if (origin) input.def.importedFrom = origin;
      const next = before ? defs.map((d) => (d.name === input.def.name ? input.def : d)) : [...defs, input.def];
      await tx.putSetting(MCP_SERVERS_KEY, JSON.stringify(next));
      // Added for every project, or moved there: on everywhere. Moved to one project: off in the lists.
      const wasEvery = before !== undefined && before.projectId === null;
      const isEvery = input.def.projectId === null;
      if (source) await migrateImportedSwitches(tx, source, input.def.name, defs.some(d => d.name === source.name));
      else if (isEvery && !wasEvery) await switchServerEverywhere(tx, input.def.name, true);
      if (!isEvery && wasEvery) await switchServerEverywhere(tx, input.def.name, false);
    });
    await this.writeSecrets((all) => ({ ...all, [input.def.name]: nextSecrets(input.def, all[input.def.name] ?? {}, input.typed, input.cleared) }));
    return this.view(input.def.name);
  }

  /** Removes a server and deletes its values. Cannot be undone. */
  async remove(name: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const defs = await readDefs(tx);
      if (!defs.some((d) => d.name === name)) throw new Refused(`No MCP server named ${name}.`);
      await tx.putSetting(MCP_SERVERS_KEY, JSON.stringify(defs.filter((d) => d.name !== name)));
      await switchServerEverywhere(tx, name, false);
    });
    await this.writeSecrets(({ [name]: _gone, ...rest }) => rest);
  }

  /**
   * The servers a session starts with: the found ones switched on (`found`), and Kestrel's own by the
   * rule in shared/mcp-servers.ts, with their values. Built once per start; the answer goes only into
   * the configuration the agent is handed.
   */
  async forSession(setup: ProjectSetup, projectId: string | null, discovered: DiscoveredServer[], folder: string | null, credentialProjectId = projectId): Promise<{ mcpServers: Record<string, McpConfig>; handed: HandedServer[] }> {
    const all = await this.defs();
    const found = enabledServers(setup, unimportedServers(discovered, all, folder));
    const defs = kestrelServersFor(all, setup.mcpServers, projectId);
    return mergeServers(found, defs, await this.resolveSecrets(defs, credentialProjectId));
  }

  /**
   * Values copied from another computer (onboarding.md section 19) into a server's secret slots that have
   * no value here, by name: its environment variable of that name, else its header. Never over a value set
   * here. Answers the names written, never a value.
   */
  async fillValues(name: string, values: Readonly<Record<string, string>>): Promise<string[]> {
    const def = (await this.defs()).find((d) => d.name === name);
    if (!def) throw new Refused(`No MCP server named ${name}.`);
    const slots = secretSlots(def);
    const slotFor = (before: Readonly<Record<string, string>>, key: string) => [slotOf('env', key), slotOf('header', key)].find((slot) => slots.includes(slot) && !before[slot]);
    let written: string[] = [];
    await this.writeSecrets((all) => {
      const before = all[name] ?? {};
      const filled = Object.entries(values).flatMap(([key, value]) => {
        const slot = slotFor(before, key);
        return slot && value ? [[slot, value, key] as const] : [];
      });
      written = filled.map(([, , key]) => key);
      return { ...all, [name]: { ...before, ...Object.fromEntries(filled.map(([slot, value]) => [slot, value])) } };
    });
    return written;
  }

  /** Undo of `fillValues`: those names' secret values here are cleared again. */
  async clearValues(name: string, keys: readonly string[]): Promise<void> {
    const gone = new Set(keys.flatMap((key) => [slotOf('env', key), slotOf('header', key)]));
    await this.writeSecrets((all) => (all[name] ? { ...all, [name]: Object.fromEntries(Object.entries(all[name]!).filter(([slot]) => !gone.has(slot))) } : all));
  }

  /** One server's manual values for the existing setup copy flow. */
  async configOf(name: string): Promise<McpConfig> {
    const def = (await this.defs()).find((d) => d.name === name);
    if (!def) throw new Refused(`No MCP server named ${name}.`);
    const stored = (await this.secrets.read())[name] ?? {};
    const slots = new Set(secretSlots(def));
    return serverConfig(def, Object.fromEntries(Object.entries(stored).filter(([slot]) => slots.has(slot))));
  }

  /** Settings Test uses the project's scope, or app-wide scope for a default server. */
  async probeConfig(name: string): Promise<McpConfig> {
    const def = (await this.defs()).find((d) => d.name === name);
    if (!def) throw new Refused(`No MCP server named ${name}.`);
    const secrets = (await this.resolveSecrets([def], def.projectId))[name] ?? {};
    const required = new Set(valueSlots(def).filter(({ value }) => value.vaultId || value.vaultTemplate).map(({ value }) => value.key));
    const missing = missingValues(def, secrets).filter((key) => required.has(key));
    if (missing.length) throw new Refused(`Vault values are unavailable for ${missing.join(', ')}. Check machine access and project scope. A test of a default server uses app-wide secrets.`);
    return serverConfig(def, secrets);
  }

  private async resolveSecrets(defs: readonly McpServerDef[], projectId: string | null): Promise<McpSecrets> {
    if (!defs.length) return {};
    const stored = await this.secrets.read();
    let vault: VaultCredentials | null = null;
    const configured = defs.some((def) => valueSlots(def).some(({ value }) => value.vaultId || value.vaultTemplate));
    if (configured) {
      try { vault = await this.vaultCredentials?.(projectId) ?? null; }
      catch (error) { if (!(error instanceof Refused)) throw error; }
    }
    return Object.fromEntries(defs.map((def) => {
      const values = { ...stored[def.name] };
      for (const { value, slot, place } of valueSlots(def)) {
        if (!value.vaultId && !value.vaultTemplate) continue;
        delete values[slot];
        if (!vault) continue;
        const resolved = value.vaultId ? vault.byId(value.vaultId) : expandVaultTemplate(values[templateSlotOf(slot)], vault);
        if (!resolved || resolved.includes('\u0000')) continue;
        if (place === 'header') {
          try { validateHeaderValue(value.key, resolved); } catch { continue; }
        }
        values[slot] = resolved;
      }
      return [def.name, values];
    }));
  }

  private writeSecrets(change: (all: Awaited<ReturnType<McpSecretStore['read']>>) => Awaited<ReturnType<McpSecretStore['read']>>): Promise<void> {
    const work = this.writes.then(async () => this.secrets.write(change(await this.secrets.read())));
    this.writes = work.catch(() => undefined);
    return work;
  }
}

function expandVaultTemplate(stored: string | undefined, vault: VaultCredentials): string | undefined {
  if (!stored) return undefined;
  let binding;
  try { binding = JSON.parse(stored) as { template?: unknown; account?: unknown } | null; } catch { return undefined; }
  if (binding?.account !== vault.account || typeof binding.template !== 'string') return undefined;
  const parts = vaultTemplateParts(binding.template);
  if (!parts || parts.length === 1) return undefined;
  const values = parts.map((part) => typeof part === 'string' ? part : vault.byName(part.name));
  return values.includes(undefined) ? undefined : values.join('');
}

