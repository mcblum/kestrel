// The same server set up in several files is one server with several copies (docs/designs/mcp-servers.md, section 8).
// Each computer compares its own files, values too, and says what is equal with letters that mean nothing outside its
// answer (mcp-servers/found-same.ts); this puts the answers of all of them together. Between two computers a value, or an
// argument that may be one, is never compared: whether those agree is not known. Pure.
import { foldedServerName } from './mcp-launch.ts';
import type { McpFoundField, McpFoundKestrel, McpFoundServer } from './setup.ts';

export interface McpFoundCopy { computer: string; found: McpFoundServer }

/** Copies known to say the same, their values included. */
export interface McpFoundVariant { label: string; copies: McpFoundCopy[] }

export interface McpFoundGroup {
  /** The same as long as its first copy is there: for a list's selection, not to be kept. */
  id: string;
  name: string;
  variants: McpFoundVariant[];
  /** Where copies are known to differ, and which of their variables or headers have another value. */
  differs: McpFoundField[];
  differing: string[];
  /** Whether all copies say the same, but for how the name is written; `unknown`: they may, and nobody can tell. */
  agree: 'yes' | 'no' | 'unknown';
  /** The server of Kestrel's list these are copies of. */
  kestrel?: McpFoundKestrel;
  /** Other groups of this name, which run or reach something else. */
  sameName: string[];
}

const FIELDS: readonly McpFoundField[] = ['name', 'kind', 'command', 'arguments', 'address', 'variables', 'headers', 'values'];
const isLocal = (word: string): boolean => word.startsWith('l:');

/** `servers` of each computer as it answered `mcp.found`. One from an older Kestrel says too little to be grouped. */
export function foundGroups(answers: readonly { computer: string; servers: readonly McpFoundServer[] }[]): McpFoundGroup[] {
  const groups = new Map<string, McpFoundCopy[]>();
  for (const { computer, servers } of answers) for (const found of servers) {
    const { same } = found;
    const key = same ? JSON.stringify([foldedServerName(found.name), same.target, isLocal(same.target) ? computer : null]) : JSON.stringify([computer, found.key]);
    groups.set(key, [...(groups.get(key) ?? []), { computer, found }]);
  }
  const made = [...groups.values()].map(groupOf);
  const names = made.map((g) => foldedServerName(g.name));
  return made.map((g, i) => ({ ...g, sameName: made.filter((_, j) => j !== i && names[j] === names[i]).map((other) => other.id) }));
}

/** What tells two copies apart, as far as both can be compared: a computer's own letters only with its own. */
function variantOf({ computer, found }: McpFoundCopy): string {
  const { same } = found;
  if (!same) return JSON.stringify([computer, found.key]);
  const isOpen = !same.names.length && !isLocal(same.args);
  return JSON.stringify(isOpen ? [found.kind, same.args] : [computer, same.variant]);
}

function groupOf(copies: McpFoundCopy[]): Omit<McpFoundGroup, 'sameName'> {
  const variants = new Map<string, McpFoundCopy[]>();
  for (const copy of copies) variants.set(variantOf(copy), [...(variants.get(variantOf(copy)) ?? []), copy]);
  const { differs, differing, isUnsure } = compared(copies);
  const first = copies[0]!;
  const kestrel = copies.find((c) => c.found.kestrel)?.found.kestrel;
  return {
    id: JSON.stringify([first.computer, first.found.key]), name: first.found.name,
    variants: [...variants.values()].map((list, i) => ({ label: letterOf(i), copies: list })),
    differs, differing, agree: differs.some((f) => f !== 'name') ? 'no' : isUnsure ? 'unknown' : 'yes',
    ...(kestrel ? { kestrel } : {}),
  };
}

function compared(copies: readonly McpFoundCopy[]): { differs: McpFoundField[]; differing: string[]; isUnsure: boolean } {
  const known = copies.flatMap(({ computer, found }) => (found.same ? [{ computer, found, same: found.same }] : []));
  const differs = new Set<McpFoundField>(), differing = new Set<string>();
  let isUnsure = false;
  const distinct = (of: (c: (typeof known)[number]) => string): boolean => new Set(known.map(of)).size > 1;
  if (distinct((c) => c.found.name)) differs.add('name');
  if (distinct((c) => c.found.kind)) differs.add('kind');
  if (distinct((c) => JSON.stringify([...c.same.names].sort()))) differs.add(known.some((c) => c.found.kind === 'stdio') ? 'variables' : 'headers');
  known.forEach((a, i) => known.slice(i + 1).forEach((b) => {
    const isHere = a.computer === b.computer;
    if (isHere || (!isLocal(a.same.args) && !isLocal(b.same.args))) {
      if (a.same.args !== b.same.args) differs.add(a.found.kind === 'stdio' ? 'arguments' : 'address');
    } else isUnsure = true;
    for (const name of a.same.names) {
      if (!b.same.names.includes(name)) continue;
      if (!isHere) isUnsure = true;
      else if (a.same.values[name] !== b.same.values[name]) {
        differs.add('values');
        differing.add(name);
      }
    }
  }));
  return { differs: FIELDS.filter((f) => differs.has(f)), differing: [...differing], isUnsure };
}

/** A, B, … Z, AA: a word for the first, second, … distinct thing. */
export const letterOf = (index: number): string => (index < 26 ? '' : letterOf(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + (index % 26));
