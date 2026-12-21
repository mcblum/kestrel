// Kestrel's MCP servers on any computer of the account (one account, one view; Matt, 2026-12-20): Settings → Agent
// setup with a computer picked lists, adds, changes, removes and tests that computer's servers through the funnel
// (@kestrel/held, asked of it by name). The same store functions the computer's own Settings call carry them out here.
//
// No secret value travels: the list is `McpServerView` (a secret only "set" or not), and `mcp.save` is refused a typed
// secret by its check in connect-ops.ts. A secret there is bound to a Vault item by id, which this computer resolves
// itself, so a binding to an item not shared with it is refused with what to do. A server kept to a project kept off
// Kestrel Connect here is neither shown nor changed from another device.
//
// Values typed here stay here in effect too: from another device, a server keeping them cannot have its kind, command,
// arguments, address, plain variables or plain headers changed (that would point them at another program or backend)
// while any such value is stored, clearing in the same save included (clear first, then change), and a Test answers only how many tools it has, or that it failed.
// Save, Remove and Test act only on the definition that was checked: a change in between is refused.
import { Refused } from '@kestrel/agent-contract/refused';
import type { McpComputerList, McpServerDef } from '@kestrel/agent-contract/shared/mcp-servers';
import type { HeldFunnel } from '@kestrel/held';
import type { McpServersApi } from './api.ts';
import { probeServer, type ProbeResult } from './probe.ts';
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
  /** This computer's Vault, which says why an item would not resolve here; null while Vault is not in use. */
  vault(): Pick<VaultSync, 'bindingProblem'> | null;
  /** Settings' Test; replaced in tests. */
  probe?: McpServersApi['probe'];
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
    if (offFor(from)(def.projectId)) throw new Refused(keptOffRefusal);
    return def;
  };

  held
    .handle('mcp.list', async (_args, from): Promise<McpComputerList> => {
      const off = offFor(from);
      const [list, projects] = await Promise.all([store().list(), deps.projects()]);
      return {
        servers: list.servers.filter((server) => !off(server.projectId)),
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
      return store().save(name, server, undefined, (now, next, typedHere) => {
        if (!sameDef(now, before ?? undefined)) throw new Refused(changedRefusal(next.name));
        // Clearing in the same save does not count: until the save's secret write the values are there for any reader.
        if (from !== null && now && typedHere.length && redirects(now, next)) throw new Refused(`${next.name} has values typed on ${deps.here()} (${typedHere.join(', ')}). Change its kind, command, arguments, address, plain variables or plain headers on ${deps.here()} itself, or clear those values first, save, and then make the change.`);
      });
    })
    .handle('mcp.remove', async ({ name }, from) => {
      const before = await reachable(name, from);
      const { valuesLeft } = await store().remove(name, (now) => {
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
      const result = await (deps.probe ?? probeServer)(config);
      return from === null ? result : remoteProbeResult(result, before, deps.here());
    });

  const changedRefusal = (name: string) => `${name} changed on ${deps.here()} while this was being sent. Reload it and try again.`;
}

const sameDef = (a: McpServerDef | undefined, b: McpServerDef | undefined): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * What decides where a server's values go: what runs and with what (its plain variables), or the address and its plain
 * headers, which can route a request at a shared endpoint. A secret's own row does not: a Vault binding is the account's.
 */
function redirects(before: McpServerDef, next: McpServerDef): boolean {
  // An environment variable's name is case-sensitive on Unix; a header's is not.
  const plain = (values: McpServerDef['env'], fold: boolean) => values.filter((v) => !v.secret).map((v) => [fold ? v.key.toLowerCase() : v.key, v.value ?? '']).sort();
  const shape = (d: McpServerDef) => JSON.stringify([d.kind, d.command ?? null, d.args ?? [], d.url ?? null, plain(d.env, false), plain(d.headers, true)]);
  return shape(before) !== shape(next);
}

/**
 * A Test's answer as another device sees it: how many tools it answered with, or that it failed, and no text the server
 * sent. Whatever a server says is its own, and a local one runs as the user there and can read that computer's
 * credentials whatever it is handed, so none of it crosses; Test on that computer shows it whole.
 */
export function remoteProbeResult(result: ProbeResult, def: McpServerDef, here: string): ProbeResult {
  if (result.ok) return { ok: true, tools: [], hidden: result.tools.length };
  return { ok: false, error: `${def.name} did not start or answer. What it said is shown only by Test on ${here} itself.` };
}
