// The account's MCP servers as the pages read and change them: one list for the account, and how each server stands on
// each computer, both held in the store (`resources`). A computer or project choice shows at once and is saved behind it.
import { useCallback, useEffect, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { McpAccountList, McpAccountServer, McpComputer, McpFoundThere, McpStatusThere, McpValuesThere, ComputerHome } from '@kestrel/agent-contract/connect';
import { ready, type Sourced } from '@kestrel/agent-contract/core';
import { askHeldAgain, fetchResource, useResource } from '../data/resources.ts';
import { useVaultInventory } from '../data/vault.ts';
import { act, appStore, call, putResource, useApp } from '../store.ts';
import { isMoving, type FoundThere, type ProjectNamer, type StatusesByComputer, type VaultLookup } from './rules.ts';

export const MCP_SERVERS_PATH = '/api/mcp-servers';
export const MCP_ACCOUNT_PATH = `${MCP_SERVERS_PATH}/account`;
const STATUS_PATH = `${MCP_SERVERS_PATH}/status/`;
const statusPath = (computer: string): string => STATUS_PATH + encodeURIComponent(computer);
export const serverPath = (id: string): string => `${MCP_SERVERS_PATH}/${encodeURIComponent(id)}`;

const asList = (raw: unknown): Sourced<McpAccountList> => ready(raw as McpAccountList);
const asStatuses = (raw: unknown): Sourced<McpStatusThere> => ready(raw as McpStatusThere);

/** While a check, a setup step or the account's change is under way somewhere, how often it is asked about. */
const ASK_AGAIN_MS = 2000;

/** Changes whenever the account's list, or who is there to run it, may have. */
export const useMcpRevision = (): string => useApp((s) => `${s.connect?.mcpRevision ?? 0}|${s.connect?.account.state ?? ''}|${(s.connect?.devices ?? []).map((d) => `${d.id}${d.inAccount ? '+' : '-'}${d.connected ? '+' : '-'}`).join()}`);

export function useMcpAccount(): Sourced<McpAccountList> {
  return useResource(MCP_ACCOUNT_PATH, asList, useMcpRevision(), undefined, true).value;
}

/** How every server stands on each of these computers, asked again while anything is under way. */
export function useMcpStatuses(ids: readonly string[]): StatusesByComputer {
  const revision = useMcpRevision();
  const vault = useApp((s) => s.connect?.vaultRevision ?? 0);
  const held = useApp(useShallow((s) => ids.map((id) => s.resources.get(statusPath(id)) as Sourced<McpStatusThere> | undefined)));
  const key = ids.join('\n');
  useEffect(() => {
    for (const id of key.split('\n').filter(Boolean)) void fetchResource(statusPath(id), asStatuses);
  }, [key, revision, vault]);
  const moving = ids.filter((_, i) => {
    const answer = held[i];
    return answer?.state === 'ready' && Object.values(answer.value.servers).some(isMoving);
  }).join('\n');
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => { for (const id of moving.split('\n')) void fetchResource(statusPath(id), asStatuses); }, ASK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [moving]);
  return useMemo(() => new Map(ids.flatMap((id, i) => {
    const answer = held[i];
    return answer?.state === 'ready' ? [[id, answer.value.servers] as const] : [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  })), [key, held]);
}

/** Each computer's user folder, for the warning that a command's path is another's; null while it is not known. */
export function useMcpHomes(computers: readonly McpComputer[]): ComputerHome[] {
  const ids = computers.map((c) => c.id);
  const homes = useApp(useShallow((s) => ids.map((id) => { const held = s.resources.get(statusPath(id)) as Sourced<McpStatusThere> | undefined; return held?.state === 'ready' ? held.value.home ?? null : null; })));
  const revision = useMcpRevision();
  const key = ids.join('\n');
  useEffect(() => {
    for (const id of key.split('\n').filter(Boolean)) void fetchResource(statusPath(id), asStatuses);
  }, [key, revision]);
  return ids.map((id, i) => ({ id, home: homes[i]! }));
}

const valuesPath = (server: string, computer: string): string => `${serverPath(server)}/values/${encodeURIComponent(computer)}`;
const asValues = (raw: unknown): Sourced<McpValuesThere> => ready(raw as McpValuesThere);

/** What each of these computers has of a server's own values, asked again while one is still reading a change. */
export function useMcpValues(server: string, ids: readonly string[]): ReadonlyMap<string, McpValuesThere> {
  const revision = useMcpRevision();
  const held = useApp(useShallow((s) => ids.map((id) => s.resources.get(valuesPath(server, id)) as Sourced<McpValuesThere> | undefined)));
  const key = ids.join('\n');
  const ask = useCallback((which: string) => { for (const id of which.split('\n').filter(Boolean)) void fetchResource(valuesPath(server, id), asValues); }, [server]);
  useEffect(() => ask(key), [ask, key, revision]);
  const reading = ids.filter((_, i) => { const answer = held[i]; return answer?.state === 'ready' && answer.value.state === 'syncing'; }).join('\n');
  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(() => ask(reading), ASK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [ask, reading]);
  return useMemo(() => new Map(ids.flatMap((id, i) => {
    const answer = held[i];
    return answer?.state === 'ready' ? [[id, answer.value] as const] : [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  })), [key, held]);
}

const FOUND_PATH = `${MCP_SERVERS_PATH}/found/`;
export const foundPath = (computer: string): string => FOUND_PATH + encodeURIComponent(computer);
const asFound = (raw: unknown): Sourced<McpFoundThere> => ready(raw as McpFoundThere);

/** The servers other apps have on each of these computers; one not answered yet is not in the map. */
export function useMcpFound(ids: readonly string[]): ReadonlyMap<string, FoundThere> {
  const revision = useMcpRevision();
  const held = useApp(useShallow((s) => ids.map((id) => s.resources.get(foundPath(id)) as Sourced<McpFoundThere> | undefined)));
  const key = ids.join('\n');
  useEffect(() => {
    for (const id of key.split('\n').filter(Boolean)) void fetchResource(foundPath(id), asFound);
  }, [key, revision]);
  return useMemo(() => new Map(ids.flatMap((id, i): [string, FoundThere][] => {
    const answer = held[i];
    if (!answer || answer.state === 'loading') return [];
    return [[id, answer.state === 'ready' ? answer.value : { state: 'failed', reason: answer.reason }]];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  })), [key, held]);
}

export const refreshFound = async (computers: readonly string[]): Promise<void> => void (await Promise.all(computers.map((id) => fetchResource(foundPath(id), asFound, true))));

export async function refreshMcp(): Promise<void> {
  await fetchResource(MCP_ACCOUNT_PATH, asList, true);
  askHeldAgain((path) => path.startsWith(STATUS_PATH) || (path.startsWith(`${MCP_SERVERS_PATH}/`) && path.includes('/values/')) || path === '/api/setup' || (path.startsWith('/api/projects/') && path.endsWith('/setup')));
}

export const refreshStatus = (computer: string): Promise<void> => fetchResource(statusPath(computer), asStatuses, true);

export interface Placement {
  projects?: 'all' | readonly string[];
  computers?: 'all' | readonly string[];
}

/** The list with one server's choice made, as it will read once saved. */
export function placed(list: McpAccountList, id: string, to: Placement): McpAccountList {
  const every = list.computers.map((c) => c.id);
  return {
    ...list,
    servers: list.servers.map((server) => (server.id !== id ? server : {
      ...server,
      versions: server.versions.map((v) => ({
        ...v,
        ...(to.projects === undefined ? {} : { everyProject: to.projects === 'all', projects: to.projects === 'all' ? [] : [...to.projects] }),
        ...(to.computers === undefined ? {} : { everyComputer: to.computers === 'all', computers: to.computers === 'all' ? [] : [...to.computers], runsOn: to.computers === 'all' ? every : every.filter((c) => to.computers!.includes(c)) }),
      })),
    })),
  };
}

/** The list as it is held now. */
export function heldAccount(): McpAccountList | null {
  const held = appStore.get().resources.get(MCP_ACCOUNT_PATH) as Sourced<McpAccountList> | undefined;
  return held?.state === 'ready' ? held.value : null;
}

let saving: Promise<void> = Promise.resolve();
let owed = 0;

/** Saves which computers or projects a server is for. Shown at once; what the server says follows, and a refusal puts it back. */
export function placeServer(server: McpAccountServer, to: Placement): Promise<void> {
  const held = heldAccount();
  if (held) putResource(MCP_ACCOUNT_PATH, ready(placed(held, server.id, to)));
  owed++;
  // One at a time and in order: each carries the whole choice, so the last one made is the one that stays.
  saving = saving.then(async () => {
    await act(() => call(serverPath(server.id), { method: 'PATCH', body: JSON.stringify(to) }));
    if (--owed === 0) await refreshMcp();
  });
  return saving;
}

/** Project names as this window lists them. */
export function useProjectNames(): ProjectNamer {
  const projects = useApp((s) => s.workspace?.projects);
  return useCallback((id) => projects?.find((p) => p.id === id)?.name ?? 'A project not listed here', [projects]);
}

/** The Vault's secrets by id, and sharing one with a computer. */
export function useVaultSecrets(): { lookup: VaultLookup; inventory: ReturnType<typeof useVaultInventory>['value']; share: (ids: readonly string[], computer: string) => Promise<void> } {
  const { value: inventory, refresh } = useVaultInventory();
  const items = inventory.state === 'ready' ? inventory.value.items : null;
  const local = inventory.state === 'ready' ? inventory.value.local : null;
  const lookup = useCallback<VaultLookup>((id) => {
    const item = items?.find((i) => i.id === id);
    return item && { name: item.displayName ?? item.name, access: item.access };
  }, [items]);
  const share = async (ids: readonly string[], computer: string) => {
    for (const id of ids) {
      const item = items?.find((i) => i.id === id);
      if (!item || item.access.includes(computer)) continue;
      await call(`/api/connect/vault/${id}`, { method: 'PUT', body: JSON.stringify({ local, revision: item.revision, access: [...item.access, computer] }) });
    }
    await refresh();
    await refreshStatus(computer);
  };
  return { lookup, inventory, share };
}
