// What the page says of a server's variables and headers: where each value is, and which computers have it. Pure rules
// over the draft (draft.ts) and what each computer answered, so tests import them.
import type { McpComputer, McpServerView, McpValuesThere, VaultItem } from '@kestrel/agent-contract/connect';
import { mcpVaultChoices, type VaultInventory } from '../data/vault-choices.ts';
import { keepsOwn, makesSecret, movesValues, rowChanged, type Draft, type ValueRow } from './draft.ts';
import { joined } from './rules.ts';

/** What each computer has of its own values, by computer id; one not answered yet is not there. */
export type ValuesByComputer = ReadonlyMap<string, McpValuesThere>;

/** Whether one computer has a value of its own for this row once saved; null when that is not known. */
export function hasOwn(row: ValueRow, computer: McpComputer, there: ValuesByComputer): boolean | null {
  const typed = row.own[computer.id];
  if (typed !== undefined) return typed !== null;
  if (!keepsOwn(row)) return false;
  if (computer.here && row.template) return row.saved!.set;
  const answer = there.get(computer.id);
  return answer?.state === 'ready' ? answer.values[row.saved!.key]?.set ?? false : null;
}

/** The text one computer has now, for a row that is each computer's own text. */
export function ownText(row: ValueRow, computer: string, there: ValuesByComputer): string | undefined {
  const answer = there.get(computer);
  return keepsOwn(row) && !row.secret && answer?.state === 'ready' ? answer.values[row.saved!.key]?.text : undefined;
}

/** The Vault secret a row uses, as the page knows it. */
export function secretOf(row: ValueRow, items: readonly VaultItem[]): VaultItem | undefined {
  return row.ref ? items.find((item) => item.name === row.ref!.name) : items.find((item) => item.id === row.vaultId);
}

function has(row: ValueRow, computer: McpComputer, there: ValuesByComputer, items: readonly VaultItem[] | null): boolean | null {
  if (!row.shared) return hasOwn(row, computer, there);
  if (!row.secret) return row.text !== '';
  if (makesSecret(row)) return row.fresh !== '' || row.take !== '';
  if (!items) return null;
  const item = secretOf(row, items);
  // One chosen now is shared with every computer that runs the server when it is saved.
  return item !== undefined && (rowChanged(row) || item.access.includes(computer.id));
}

export interface ValueWords { tone: 'ready' | 'warn' | 'quiet'; text: string }

/** The row's right side. `hosts`: the computers that run the server; `items`: Vault's, null until read. */
export function valueWords(row: ValueRow, hosts: readonly McpComputer[], there: ValuesByComputer, items: readonly VaultItem[] | null): ValueWords {
  if (!hosts.length) return { tone: 'quiet', text: 'Server off' };
  const known = hosts.map((host) => ({ host, has: has(row, host, there, items) }));
  const missing = known.filter((k) => k.has === false), unknown = known.filter((k) => k.has === null);
  if (missing.length === hosts.length) return { tone: 'warn', text: 'Not set' };
  if (missing.length) return { tone: 'warn', text: `Missing on ${missing.map((k) => k.host.name).join(', ')}` };
  if (unknown.length) {
    const away = unknown.filter((k) => { const state = there.get(k.host.id)?.state; return !row.shared && (state === 'offline' || state === 'older'); });
    return { tone: 'quiet', text: away.length ? `Not known on ${away.map((k) => k.host.name).join(', ')}` : 'Checking…' };
  }
  return { tone: 'ready', text: `${rowChanged(row) ? 'Will set' : 'Set'}${hosts.length === 1 ? '' : ` on all ${hosts.length}`}` };
}

/** What kind of value it is, under its name. `solo`: no account, so there is nowhere else for it to be. */
export function valueKind(row: ValueRow, solo: boolean, items: readonly VaultItem[] | null): string {
  if (row.shared && row.secret) {
    const item = items && secretOf(row, items);
    const name = item ? item.displayName ?? item.name : row.ref?.name;
    return `Shared secret · Vault${name ? ` · ${name}` : ''}`;
  }
  if (row.shared) return `${solo ? 'Plain text' : 'Shared text'}${row.text ? ` · ${row.text}` : ''}`;
  return solo && row.secret ? 'Local secret' : row.secret ? 'Secret per computer' : 'Text per computer';
}

/** What saving replaces, for a row whose value moves, changes kind or is renamed; null when nothing is lost. */
export function replacesText(row: ValueRow, hosts: readonly McpComputer[], there: ValuesByComputer, solo: boolean): string | null {
  const { saved } = row;
  // A value taken from one of the computers is said of beside the choice (sources.ts).
  if (!saved || row.take || !rowChanged(row)) return null;
  const wasOwn = saved.secret && !saved.vaultId && !saved.vaultRef;
  if (!wasOwn) {
    if (row.shared && row.secret === saved.secret) return null;
    return `Saving replaces the shared value.${saved.secret ? ' The secret stays in Vault.' : ''}`;
  }
  if (keepsOwn(row)) return null;
  const renamed = !row.shared && row.secret === !saved.plain;
  const answers = hosts.map((host) => ({ host, answer: there.get(host.id) }));
  const having = answers.filter(({ host, answer }) => (host.here && saved.set) || (answer?.state === 'ready' && answer.values[saved.key]?.set)).map(({ host }) => host.name);
  const unknown = answers.filter(({ host, answer }) => !having.includes(host.name) && answer?.state !== 'ready').map(({ host }) => host.name);
  if (!having.length && !unknown.length) return null;
  const values = having.length ? solo ? 'the saved value' : `the value${having.length > 1 ? 's' : ''} on ${joined(having)}` : null;
  const also = unknown.length ? `${values ? ', and' : ''} any value on ${joined(unknown)}, which cannot be asked now` : '';
  return `Saving replaces ${values ?? ''}${also}.${renamed ? ' A value is kept by its name, so enter it again under the new one.' : ''}`.replace('replaces  any', 'replaces any');
}

/** The secret of Vault that has the name a new one would get, where the new one would go (kestrel-vault/sync.ts `checkName`). */
export function secretNamed(inventory: VaultInventory | null, name: string, projects: 'all' | readonly string[]): VaultItem | undefined {
  if (!inventory || !name) return undefined;
  const scopes = projects === 'all' ? [] : projects.map((id) => inventory.projects?.find((p) => p.localId === id || p.id === id)?.id ?? id);
  return inventory.items.find((item) => item.name === name && (scopes.length ? item.projects.some((id) => scopes.includes(id)) : !item.projects.length));
}

/** Whether a server for these projects may use this secret at all. */
export const mayUse = (inventory: VaultInventory | null, item: VaultItem, projects: 'all' | readonly string[]): boolean => mcpVaultChoices(inventory, projects, []).some((choice) => choice.item.id === item.id);

/**
 * What a change of the command, arguments, address or shared text costs: the values other computers have were entered for
 * the server as it was, and each stops using them until they are entered again.
 */
export function movesText(server: McpServerView, draft: Draft, hosts: readonly McpComputer[], there: ValuesByComputer): string | null {
  if (!movesValues(server, draft)) return null;
  const lost = hosts.filter((host) => !host.here).flatMap((host) => {
    const keys = draft.values.filter((row) => !row.shared && row.own[host.id] === undefined && hasOwn(row, host, there) !== false).map((row) => row.key.trim());
    return keys.length ? [{ host: host.name, keys }] : [];
  });
  if (!lost.length) return null;
  return `${joined(lost.map(({ host }) => host))} will need ${joined([...new Set(lost.flatMap(({ keys }) => keys))])} entered again: a computer uses its own values only for the command, address and shared text they were entered for.`;
}
