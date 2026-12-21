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
import { unimportedServers, asServerDef, asServerDefs, kestrelServersFor, mergeServers, missingValues, nextSecrets, parseServerInput, secretSlots, serverConfig, serverView, slotOf, templateSlotOf, valueSlots, vaultTemplateParts, type HandedServer, type McpSecrets, type McpServerDef, type McpServerView } from '@kestrel/agent-contract/shared/mcp-servers';
import { migrateImportedSwitches, switchServerEverywhere } from '../workspace-settings.ts';
import type { McpSecretStore } from './secrets.ts';

export const MCP_SERVERS_KEY = 'mcp-servers';

/** The list to show: what decodes, the rest left out. Never the basis of a change (strictDefs is). */
async function readDefs(db: Pick<Persistence, 'getSetting'>): Promise<McpServerDef[]> {
  try {
    return asServerDefs(JSON.parse((await db.getSetting(MCP_SERVERS_KEY)) ?? '[]'));
  } catch {
    return [];
  }
}

/**
 * The list for a decision that changes something (a save, a removal, deleting values): a read that fails is a refusal,
 * never an empty list, which would read as every name unused and every stored value an orphan.
 */
async function strictDefs(db: Pick<Persistence, 'getSetting'>): Promise<McpServerDef[]> {
  let raw: string | null;
  try { raw = await db.getSetting(MCP_SERVERS_KEY); }
  catch { throw new Refused('Kestrel could not read its list of MCP servers, so nothing was changed. Try again.'); }
  const unreadable = new Refused('Kestrel’s list of MCP servers holds an entry this version cannot read, so nothing was changed. Update Kestrel on this computer, then try again.');
  let parsed: unknown;
  try { parsed = JSON.parse(raw ?? '[]'); }
  catch { throw unreadable; }
  // Every entry must decode: a list that is not one, or an entry dropped as malformed, would read as names unused and
  // their stored values orphans to delete.
  if (!Array.isArray(parsed)) throw unreadable;
  const defs = parsed.map(asServerDef);
  if (defs.some((d) => d === null)) throw unreadable;
  return defs as McpServerDef[];
}

/** The list as the UI and other parts of Kestrel see it. */
export interface McpServerList {
  servers: McpServerView[];
  /** Where the values are kept: the OS keystore, or a file only the user can read. */
  storage: McpSecretStore['storage'];
}

/**
 * A check run inside a save's transaction on the definition as it stands there (`before`), the one replacing it (`next`)
 * and the names of its values typed on this computer (`storedHere`): refuse by throwing. A caller that authorized
 * a change against an earlier read checks here that nothing moved in between.
 */
export type SaveGuard = (before: McpServerDef | undefined, next: McpServerDef, storedHere: readonly string[]) => void | Promise<void>;

/**
 * The names of the new definition's values that have a value typed on this computer now (a template's text included),
 * whatever the save says about them: a value the save clears or replaces is still there until the save's secret write.
 */
function storedHere(def: McpServerDef, stored: Readonly<Record<string, string>>): string[] {
  return valueSlots(def).filter(({ value, slot }) => value.secret && !value.vaultId && (stored[slot] || stored[templateSlotOf(slot)])).map(({ value }) => value.key);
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
    // Values a failed removal left behind are tried again whenever the list is read.
    if (Object.keys(stored).some((name) => !defs.some((d) => d.name === name))) void this.sweep();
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
  async save(name: string | null, raw: unknown, source?: { key: string; name: string; appliesTo: (folder: string | null) => boolean; keepOriginal: boolean }, guard?: SaveGuard): Promise<McpServerView> {
    const projectIds = (await this.db.listProjects()).map((p) => p.id);
    const input = parseServerInput(raw, projectIds);
    const templates = valueSlots(input.def).filter(({ value, slot }) => value.vaultTemplate && input.typed[slot]);
    if (templates.length) {
      const account = (await this.vaultCredentials?.(input.def.projectId))?.account;
      if (!account) throw new Refused('Join your Kestrel account before saving a Vault template.');
      for (const { slot } of templates) input.typed[slot] = JSON.stringify({ account, template: input.typed[slot] });
    }
    if (name !== null && input.def.name !== name) throw new Refused("A server's name cannot be changed. Remove it and add it again under the new name.");
    // The definition and its secrets change as one step among this store's secret writers (fillValues, clearValues, other
    // saves): none runs between the guard's read of the values and the secret write that follows the commit, so what the
    // guard was shown is what the new definition is published with. A reader in between sees the new definition with the
    // values that were there before, which is why a guard refuses a redirect while any value is stored (held-ops.ts).
    await this.exclusive(async () => {
      // A new server starts with fresh secret storage: values left under its name by a removal whose cleanup failed go
      // first, before it exists, so no reader and no merge below ever pairs them with it. A failed write adds nothing.
      await this.sweepHere().catch(() => undefined);
      const adding = !(await strictDefs(this.db)).some((d) => d.name === input.def.name);
      if (adding) await this.dropSecrets(input.def.name);
      let added = false;
      await this.db.transaction(async (tx) => {
        const defs = await strictDefs(tx);
        const before = defs.find((d) => d.name === input.def.name);
        added = before === undefined;
        if (name === null && before) throw new Refused(`There is already an MCP server named ${input.def.name}.`);
        if (name !== null && !before) throw new Refused(`No MCP server named ${name}.`);
        if (guard) await guard(before, input.def, storedHere(input.def, (await this.secrets.read())[input.def.name] ?? {}));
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
      const all = await this.secrets.read();
      await this.secrets.write({ ...all, [input.def.name]: nextSecrets(input.def, added ? {} : all[input.def.name] ?? {}, input.typed, input.cleared) });
    });
    return this.view(input.def.name);
  }

  /** Removes a server and deletes its values. Cannot be undone. */
  /**
   * Removes a server and deletes its values. Cannot be undone. `valuesLeft`: the server is removed but its values could
   * not be deleted yet; they sit under a name no server has, and every later secret write and every reading of the list
   * tries again (`sweep`) until they are gone, or an add of that name drops them first.
   */
  async remove(name: string, guard?: (before: McpServerDef) => void): Promise<{ valuesLeft: boolean }> {
    // One step with saves and the other secret writers: an add of the same name waits until the values are gone.
    return this.exclusive(async () => {
      await this.db.transaction(async (tx) => {
        const defs = await strictDefs(tx);
        const before = defs.find((d) => d.name === name);
        if (!before) throw new Refused(`No MCP server named ${name}.`);
        guard?.(before);
        await tx.putSetting(MCP_SERVERS_KEY, JSON.stringify(defs.filter((d) => d.name !== name)));
        await switchServerEverywhere(tx, name, false);
      });
      try {
        await this.dropSecrets(name);
        return { valuesLeft: false };
      } catch {
        // Only that it failed, never a value.
        console.error(`[kestrel] the values of the removed MCP server ${name} could not be deleted yet; Kestrel tries again`);
        return { valuesLeft: true };
      }
    });
  }

  /**
   * Inside `exclusive` only: deletes values kept under names no server has (a removal whose cleanup failed). Decided on a
   * strict read: when the list cannot be read, nothing is deleted.
   */
  private async sweepHere(): Promise<void> {
    const stored = await this.secrets.read();
    const names = new Set((await strictDefs(this.db)).map((d) => d.name));
    const orphans = Object.keys(stored).filter((name) => !names.has(name));
    if (!orphans.length) return;
    await this.secrets.write(Object.fromEntries(Object.entries(stored).filter(([name]) => names.has(name))));
  }

  /** Tries again to delete values a failed removal left behind; a failure leaves them for the next try. */
  sweep(): Promise<void> {
    return this.exclusive(() => this.sweepHere()).catch(() => undefined);
  }

  /** Inside `exclusive` only: every value kept under a server's name. */
  private async dropSecrets(name: string): Promise<void> {
    const { [name]: gone, ...rest } = await this.secrets.read();
    if (gone !== undefined) await this.secrets.write(rest);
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
  async probeConfig(name: string, guard?: (def: McpServerDef) => void): Promise<McpConfig> {
    const def = (await this.defs()).find((d) => d.name === name);
    if (!def) throw new Refused(`No MCP server named ${name}.`);
    // The definition checked is the one probed: one read.
    guard?.(def);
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
    return this.exclusive(async () => {
      await this.sweepHere().catch(() => undefined);
      await this.secrets.write(change(await this.secrets.read()));
    });
  }

  /** One secret writer at a time, in order; a failure does not stop the next. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.writes.then(work);
    this.writes = run.catch(() => undefined);
    return run;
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

