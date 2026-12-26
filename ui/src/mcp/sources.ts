// A value of each computer made the same for all: which computers' own values it could be (docs/designs/mcp-servers.md,
// section 18.8; drawn in design/mcp-copies, `value` and `several`). A secret is named by its computer only: the page is
// never told one, nor whether two are the same. Pure, so tests import it.
import type { McpComputer } from '@kestrel/agent-contract/connect';
import type { Draft, ValueRow } from './draft.ts';
import { joined } from './rules.ts';
import type { ValuesByComputer } from './values.ts';

export interface ValueSource {
  computer: McpComputer;
  /** Why its value cannot be used now, or null. */
  away: 'offline' | 'older' | 'checking' | null;
  /** The text itself, for a value that is no secret. */
  text?: string;
}

const isOwn = (row: ValueRow): boolean => Boolean(row.saved?.secret && !row.saved.vaultId && !row.saved.vaultRef && !row.saved.vaultTemplate);

/** The computers that have, or may have, a value the row could take now that it is one for all. */
export function sourcesOf(row: ValueRow, hosts: readonly McpComputer[], there: ValuesByComputer): ValueSource[] {
  // A secret does not become text, nor text a secret, without being entered.
  if (!row.shared || !isOwn(row) || row.secret === Boolean(row.saved!.plain)) return [];
  return hosts.flatMap((computer): ValueSource[] => {
    const answer = there.get(computer.id);
    if (answer?.state === 'ready') {
      const value = answer.values[row.saved!.key];
      return value?.set && (row.secret || value.text !== undefined) ? [{ computer, away: null, ...(row.secret ? {} : { text: value.text! }) }] : [];
    }
    return [{ computer, away: answer?.state === 'offline' || answer?.state === 'older' ? answer.state : 'checking' }];
  });
}

/** The row just made one for all: with one value there is to take, that one; with several, none until one is chosen. */
export function offered(row: ValueRow, hosts: readonly McpComputer[], there: ValuesByComputer): ValueRow {
  const [only, ...more] = sourcesOf(row, hosts, there);
  if (!only || more.length || only.away !== null || row.vaultId || row.ref || row.fresh || row.text) return row;
  return row.secret ? { ...row, take: only.computer.id } : { ...row, text: only.text! };
}

/** Which of the choices is made: a computer's own, a Vault secret, a new one, or none yet. */
export const sourcePicked = (row: ValueRow): string =>
  (row.take ? `take:${row.take}` : row.vaultId ? `vault:${row.vaultId}` : row.ref ? 'ref' : row.typing || row.fresh ? 'new' : '');

const AWAY: Record<'offline' | 'older' | 'checking', string> = { offline: 'Offline', older: 'Older Kestrel', checking: 'Checking…' };
export const sourceLabel = ({ computer, away }: ValueSource): string => `Saved on ${computer.name}${away ? ` · ${AWAY[away]}` : ''}`;

/** Why the value chosen cannot be used now; null when it can. */
export function awayText({ computer, away }: ValueSource): string | null {
  if (away === 'offline') return `${computer.name} is offline. Retry when it reconnects or choose another source. Saved values stay unchanged.`;
  if (away === 'older') return `${computer.name} runs an older Kestrel. Update it there or choose another source. Saved values stay unchanged.`;
  return away ? `Checking whether ${computer.name} has a value…` : null;
}

/** Why a draft cannot be saved yet: a value for all that nobody chose, or one that cannot be had now. */
export function sourceProblem(draft: Draft, hosts: readonly McpComputer[], there: ValuesByComputer): string | null {
  for (const row of draft.values) {
    if (!row.shared || !row.secret) continue;
    const sources = sourcesOf(row, hosts, there);
    if (!sources.length && !row.take) continue;
    const picked = sourcePicked(row);
    if (!picked) return 'Choose a value before saving';
    if (!row.take) continue;
    const source = sources.find((s) => s.computer.id === row.take);
    if (!source) return `The computer chosen has no value for ${row.saved!.key} now. Choose another.`;
    const away = awayText(source);
    if (away) return away;
  }
  return null;
}

/** Over the choices: what each computer has now, or what the one chosen replaces. */
export function sourcesText(row: ValueRow, sources: readonly ValueSource[]): string | null {
  const having = sources.filter((s) => s.away === null).map((s) => s.computer.name), away = sources.filter((s) => s.away !== null).map((s) => s.computer.name);
  if (!sourcePicked(row)) {
    const have = having.length ? `${joined(having)} ${having.length > 1 ? 'each have' : 'has'} a saved value` : '';
    const may = away.length ? `${joined(away)} may have one` : '';
    return `${[have, may].filter(Boolean).join(', and ')}. Choose the one every computer will use.`;
  }
  const others = sources.filter((s) => s.computer.id !== row.take).map((s) => s.computer.name);
  return others.length ? `This replaces the separate ${others.length > 1 ? 'values' : 'value'} on ${joined(others)}.` : null;
}

/** What Save does with the value of one computer. */
export const takeNote = (computer: string, server: string): string => `Save ${computer}’s secret in Vault. All computers running ${server} will use it.`;
