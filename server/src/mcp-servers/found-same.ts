// How one computer compares the servers in its other apps' files (docs/designs/mcp-servers.md, section 8), with one
// another and with Kestrel's list. The values are compared here, and what leaves is a letter for each distinct one, counted
// within a server: nothing is derived from a value, and a letter means nothing in another answer. A digest is made only of
// what launchOf (agent-contract's mcp-launch.ts) says holds nothing that could be a secret.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { foldedServerName, launchOf, letterOf, storageSlotOf, valueSlots, type DiscoveredServer, type McpFoundField, type McpFoundKestrel, type McpFoundSame, type McpServerDef, type McpSecretValues } from '@kestrel/agent-contract/connect';
import { digest } from './definition-key.ts';

const canon = (value: unknown): string => JSON.stringify(value, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? '';

/** The variables or headers of a found server, a header's name as every spelling of it is read. */
export function valuesIn({ kind, config }: DiscoveredServer): Map<string, string> {
  const list = (kind === 'stdio' ? config.env : config.headers) as Record<string, unknown> | undefined;
  return new Map(Object.entries(typeof list === 'object' && list !== null ? list : {}).map(([key, value]) => [kind === 'stdio' ? key : key.toLowerCase(), typeof value === 'string' ? value : canon(value)]));
}

const launchIn = ({ kind, config }: DiscoveredServer) => launchOf({ kind, command: config.command, args: config.args, url: config.url });

/** Letters for distinct texts, in the order they are met, one series for each place. */
function letters(): (series: string, text: string) => string {
  const seen = new Map<string, Map<string, string>>();
  return (series, text) => {
    const held = seen.get(series) ?? new Map<string, string>();
    seen.set(series, held);
    if (!held.has(text)) held.set(text, letterOf(held.size));
    return held.get(text)!;
  };
}

/** What each of these says of its likeness to the others, in their order. */
export function samenessOf(servers: readonly DiscoveredServer[]): McpFoundSame[] {
  const letter = letters();
  return servers.map((server) => {
    const launch = launchIn(server);
    const values = valuesIn(server);
    const group = JSON.stringify([foldedServerName(server.name), launch.target]);
    const said = (isOpen: boolean, series: string, text: string) => (isOpen ? `x:${digest(text).slice(0, 32)}` : `l:${letter(series, text)}`);
    return {
      target: said(launch.targetOpen, 'target', launch.target),
      args: said(launch.argsOpen, `args ${group}`, launch.args),
      names: [...values.keys()].sort(),
      variant: letter(`variant ${group}`, canon([server.kind, launch.args, Object.fromEntries(values)])),
      values: Object.fromEntries([...values].map(([name, value]) => [name, letter(`value ${group} ${name}`, value)])),
    };
  });
}

/** A server of Kestrel's list to compare with: `stored` is what this computer has of its own values, null when it does not run here. */
export interface Listed { id: string; pin: string; def: McpServerDef; stored: McpSecretValues | null }

/** The server of the list a found one is a copy of: the same name, however written, and the same program or address. */
export function kestrelsOf(server: DiscoveredServer, listed: readonly Listed[]): McpFoundKestrel | undefined {
  const launch = launchIn(server);
  const match = listed.find(({ def }) => foldedServerName(def.name) === foldedServerName(server.name) && launchOf(def).target === launch.target);
  if (!match) return undefined;
  const { id, pin, def, stored } = match;
  const found = valuesIn(server);
  const own = new Map(valueSlots(def).map(({ value, slot }) => [def.kind === 'stdio' ? value.key : value.key.toLowerCase(), { value, slot }]));
  const known = [...found].flatMap(([name, text]): ('same' | 'differ' | 'unknown')[] => {
    const at = own.get(name);
    if (!at) return [];
    // A Vault secret is not read for this: whether it is the same is not known.
    const place = at.value.secret && !at.value.vaultTemplate ? storageSlotOf(at.value, at.slot) : null;
    const has = at.value.secret ? (place === null ? undefined : stored?.[place]) : at.value.value ?? '';
    return [has === undefined ? 'unknown' : has === text ? 'same' : 'differ'];
  });
  const hasSameNames = canon([...own.keys()].sort()) === canon([...found.keys()].sort());
  const values = known.includes('differ') ? 'differ' : known.includes('unknown') || !hasSameNames ? 'unknown' : 'same';
  const isCommand = def.kind === 'stdio';
  const differs: [McpFoundField, boolean][] = [
    ['name', def.name !== server.name], ['kind', def.kind !== server.kind], [isCommand ? 'arguments' : 'address', launchOf(def).args !== launch.args],
    [isCommand ? 'variables' : 'headers', !hasSameNames], ['values', values === 'differ'],
  ];
  return { id, pin, name: def.name, differs: differs.flatMap(([field, isSo]) => (isSo ? [field] : [])), values };
}

/** Whether a found server starts or reaches exactly what a definition does. */
export const launchesAs = (server: DiscoveredServer, def: McpServerDef): boolean => server.kind === def.kind && launchIn(server).args === launchOf(def).args;
export const isNamedOrRunsAs = (server: DiscoveredServer, other: { name: string; launch: ReturnType<typeof launchOf> }): boolean =>
  foldedServerName(server.name) === foldedServerName(other.name) || launchIn(server).target === other.launch.target;

/**
 * An entry as it was looked at, to tell later whether it changed. Salted, and kept in this computer's own settings: the
 * file it is of is on the same disk, in clear, for the same user. Never told to anyone.
 */
export const sealOf = (server: DiscoveredServer, salt: string = randomBytes(16).toString('hex')): string => `${salt}:${createHash('sha256').update(salt).update(canon([server.name, server.kind, server.config])).digest('hex')}`;
export const isAsSealed = (server: DiscoveredServer, seal: string): boolean => sealOf(server, seal.split(':')[0]) === seal;

/** What was shown of each entry, by a word made up for it: applied to the entry only while it is as it was shown. */
export class Reviews {
  private readonly shown = new Map<string, { word: string; seal: string }>();

  wordFor(key: string, server: DiscoveredServer): string {
    const held = this.shown.get(key);
    if (held && isAsSealed(server, held.seal)) return held.word;
    const made = { word: randomUUID(), seal: sealOf(server) };
    this.shown.set(key, made);
    return made.word;
  }

  isAsShown(key: string, word: string, server: DiscoveredServer): boolean {
    const held = this.shown.get(key);
    return held !== undefined && held.word === word && isAsSealed(server, held.seal);
  }
}
