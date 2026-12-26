// Kestrel's MCP servers on a computer of the account, asked by another (one account, one view; Matt, 2026-12-20), through
// the funnel (@kestrel/held, asked of it by name). What a server is, and where it runs, is one record of the account that
// every computer changes in its own book (account-book.ts), so no operation carries a definition between new Kestrels:
//
//   mcp.status   how servers stand there, from real checks (status.ts), and its user folder, for the warning that a
//                command's path is in another computer's. Answered to the asking window alone, and kept nowhere
//   mcp.values   which of a server's own values it has there, and the text of those that are not secret; mcp.value.set
//                puts one there, into its sealed store. The one operation that carries a value, to the computer it is for
//   mcp.value.share  makes that computer's own secret the one for every computer: it goes into Vault from there, and
//                only which Vault secret it is comes back (share-value.ts)
//   mcp.test     Settings' Test, there
//   mcp.setup    runs there the set-up step that installs what a server's command needs
//   mcp.found    the servers set up in other apps there (found.ts); mcp.bring brings one into Kestrel, mcp.use lets that
//                computer's sessions use one as it is; mcp.cover has a server of the list stand for copies of it there
//
// `mcp.list`, `mcp.save` and `mcp.remove` are what a Kestrel from before the account's list asks for: "this computer's
// servers". They change what runs on this computer alone (`saveHere`, `removeHere`), never the account's definition, so
// an older Kestrel cannot overwrite or delete it. A server kept on this computer is neither shown nor changed.
//
// Values typed here stay here in effect too: from another device, a server keeping them cannot have its kind, command,
// arguments, address, plain variables or plain headers changed by `mcp.save` (that would point them at another program or
// backend) while any such value is stored, clearing in the same save included (clear first, then change), and a Test
// answers only how many tools it has, or that it failed. Save, Remove and Test act only on the definition that was
// checked: a change in between is refused.
import { homedir } from 'node:os';
import { Refused } from '@kestrel/agent-contract/core';
import { destinationOf, type McpComputerList, type McpServerDef } from '@kestrel/agent-contract/connect';
import type { HeldFunnel } from '@kestrel/held';
import type { ProbeResult } from './probe.ts';
import type { FoundServers } from './found.ts';
import type { McpStatuses } from './status.ts';
import type { VaultSync } from '../kestrel-vault/sync.ts';
import type { McpServerStore } from './store.ts';

export interface McpServerOpsDeps {
  /** This computer's name, as a refusal says it. */
  here(): string;
  /** Its list; null in a copy of Kestrel without one. */
  store(): McpServerStore | null;
  /** Its projects, by local id. */
  projects(): Promise<readonly { id: string; name: string }[]>;
  /** The projects kept off Kestrel Connect here. */
  keptOff(): readonly string[];
  /** This computer's Vault, which says why an item would not resolve here and keeps a value shared from here; null while Vault is not in use. */
  vault(): Pick<VaultSync, 'bindingProblem' | 'create' | 'remove'> | null;
  /** How its servers stand here (status.ts). */
  statuses(): McpStatuses;
  /** The servers set up in other apps here (found.ts). */
  found(): FoundServers;
}

type Binding = { key: string; vaultId: string };

/** The Vault bindings a server as sent names, by value name. */
function bindingsOf(server: Readonly<Record<string, unknown>>): Binding[] {
  return (['env', 'headers'] as const).flatMap((field) => {
    const list = server[field];
    return Array.isArray(list) ? list.flatMap((item): Binding[] => (item && typeof item === 'object' && typeof item.vaultId === 'string' ? [{ key: String(item.key ?? '').trim(), vaultId: item.vaultId }] : [])) : [];
  });
}

const projectOf = (server: Readonly<Record<string, unknown>>): string | null => (typeof server.projectId === 'string' && server.projectId !== '' ? server.projectId : null);

export function registerMcpServerOps(held: HeldFunnel, deps: McpServerOpsDeps): void {
  const store = (): McpServerStore => {
    const found = deps.store();
    if (!found) throw new Refused(`${deps.here()} has no MCP servers list: it runs a copy of Kestrel without one.`);
    return found;
  };
  /** Asked from another device (`from` set): a project kept off Kestrel Connect here is not reached from there. */
  const offFor = (from: string | null) => (projectId: string | null): boolean => from !== null && projectId !== null && deps.keptOff().includes(projectId);
  const keptOffRefusal = `That server is kept to a project kept off Kestrel Connect on ${deps.here()}, so it is changed only on ${deps.here()} itself.`;
  /** A server named, refused when it is kept to a project kept off for this asker. */
  const reachable = async (name: string, from: string | null) => {
    const def = (await store().defs()).find((d) => d.name === name);
    if (!def) throw new Refused(`No MCP server named ${name} on ${deps.here()}.`);
    if (offFor(from)(def.projectId) || (from !== null && (await store().private()).has(name))) throw new Refused(keptOffRefusal);
    return def;
  };

  held
    .handle('mcp.list', async (_args, from): Promise<McpComputerList> => {
      const off = offFor(from);
      const [list, projects] = await Promise.all([store().list(), deps.projects()]);
      const kept = from === null ? new Set<string>() : await store().private();
      return {
        servers: list.servers.filter((server) => !off(server.projectId) && !kept.has(server.name)),
        storage: list.storage,
        projects: projects.filter((project) => !off(project.id)).map(({ id, name }) => ({ id, name })),
      };
    })
    .handle('mcp.save', async ({ name, server }, from) => {
      const before = name === null ? null : await reachable(name, from);
      const projectId = projectOf(server);
      if (offFor(from)(projectId)) throw new Refused(keptOffRefusal);
      // Only a binding new to this server (or one moved to another project) is checked, so a change elsewhere on the page
      // is not refused for a binding that was saved before.
      const kept = new Set([...(before?.env ?? []), ...(before?.headers ?? [])].flatMap((v) => (v.vaultId && before?.projectId === projectId ? [`${v.key}\u0000${v.vaultId}`] : [])));
      const fresh = bindingsOf(server).filter((b) => !kept.has(`${b.key}\u0000${b.vaultId}`));
      const vault = fresh.length ? deps.vault() : null;
      if (fresh.length && !vault) throw new Refused(`${deps.here()} has not joined your Kestrel account, so it cannot use Vault secrets.`);
      for (const binding of fresh) {
        const problem = await vault!.bindingProblem(binding.vaultId, projectId, deps.here());
        if (problem) throw new Refused(`${binding.key || 'A value'}: ${problem}`);
      }
      // Inside the save's transaction: the server is still the one checked above, and a change from another device
      // never points values typed here at another program or address.
      return store().saveHere(name, server, (now, next, typedHere) => {
        if (!sameDef(now, before ?? undefined)) throw new Refused(changedRefusal(next.name));
        // Clearing in the same save does not count: until the save's secret write the values are there for any reader.
        if (from !== null && now && typedHere.length && destinationOf(now) !== destinationOf(next)) throw new Refused(`${next.name} has values typed on ${deps.here()} (${typedHere.join(', ')}). Change its kind, command, arguments, address, plain variables or plain headers on ${deps.here()} itself, or clear those values first, save, and then make the change.`);
      });
    })
    .handle('mcp.remove', async ({ name }, from) => {
      const before = await reachable(name, from);
      const { valuesLeft } = await store().removeHere(name, (now) => {
        if (!sameDef(now, before)) throw new Refused(changedRefusal(name));
      });
      return { removed: name, valuesLeft };
    })
    .handle('mcp.test', async ({ name }, from) => {
      const before = await reachable(name, from);
      let config;
      try {
        config = await store().probeConfig(name, (now) => {
          if (!sameDef(now, before)) throw new Refused(changedRefusal(name));
        });
      } catch (error) {
        // Kestrel's own reason (a Vault value it cannot give, a change in between): no text from the server itself.
        if (error instanceof Refused) return { ok: false, error: error.message } satisfies ProbeResult;
        throw error;
      }
      const result = await deps.statuses().test(before, config);
      return from === null ? result : remoteProbeResult(result, before, deps.here());
    })
    // `projects`: these answers take into account which projects each server is for. A Kestrel from before it does not say so.
    .handle('mcp.status', async ({ servers }) => ({ servers: await deps.statuses().of(servers), projects: true, home: homedir() }))
    .handle('mcp.values', async ({ id, key }, from) => {
      const def = await store().running(id);
      if (def) await reachable(def.name, from);
      return store().ownValues(id, key);
    })
    .handle('mcp.value.set', async ({ id, key, name, value }, from) => {
      const def = await store().running(id);
      if (def) await reachable(def.name, from);
      return store().setOwnValue(id, key, name, value);
    })
    .handle('mcp.value.share', async ({ id, key, name, as }, from) => {
      const def = await store().running(id);
      if (def) await reachable(def.name, from);
      return store().shareOwnValue(id, key, name, as, deps.vault());
    })
    .handle('mcp.setup', async ({ id }, from) => {
      const def = await store().running(id);
      if (def) await reachable(def.name, from);
      await deps.statuses().setUp(id);
      return { started: true };
    })
    .handle('mcp.found', (_args, from) => deps.found().list(from))
    .handle('mcp.bring', (args, from) => deps.found().bring(args, from))
    .handle('mcp.cover', (args, from) => deps.found().cover(args, from))
    .handle('mcp.use', async ({ name, on }, from) => {
      await deps.found().use(name, on, from);
      return { name, on };
    });

  const changedRefusal = (name: string) => `${name} changed on ${deps.here()} while this was being sent. Reload it and try again.`;
}

const sameDef = (a: McpServerDef | undefined, b: McpServerDef | undefined): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * A Test's answer as another device sees it: how many tools it answered with, or that it failed, and no text the server
 * sent. Whatever a server says is its own, and a local one runs as the user there and can read that computer's
 * credentials whatever it is handed, so none of it crosses; Test on that computer shows it whole.
 */
export function remoteProbeResult(result: ProbeResult, def: McpServerDef, here: string): ProbeResult {
  if (result.ok) return { ok: true, tools: [], hidden: result.tools.length };
  return { ok: false, error: `${def.name} did not start or answer. What it said is shown only by Test on ${here} itself.` };
}
