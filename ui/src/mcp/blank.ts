// A Save never puts nothing in the place of a value that works on some computer (docs/designs/mcp-servers.md, section
// 18.8). The rule is agent-contract's mcp-blank.ts, which the server asks again; this is what the page knows for it: what
// is typed, and what each computer said it has. One that cannot be asked may have a value. Pure, so tests import it.
import { blankedText, blankedValues, kindOfValue, type BlankedValue, type McpComputer, type McpServerView, type ValueShape } from '@kestrel/agent-contract/connect';
import { rowShape, type Draft, type ValueRow } from './draft.ts';
import type { ValuesByComputer } from './values.ts';

/** Whether a computer has its own of a saved value now; true when that is not known. */
function mayHave(server: McpServerView, key: string, host: McpComputer, there: ValuesByComputer): boolean {
  const saved = [...server.env, ...server.headers].find((v) => v.key === key);
  // A template is kept, and known, on this computer alone.
  if (saved?.vaultTemplate) return host.here && saved.set;
  const answer = there.get(host.id);
  if (answer?.state === 'ready') return answer.values[key]?.set ?? false;
  return host.here && saved ? saved.set : true;
}

function blankedIn(server: McpServerView, row: ValueRow, header: boolean, hosts: readonly McpComputer[], there: ValuesByComputer): BlankedValue[] {
  const { saved } = row;
  if (!saved) return [];
  const next = JSON.parse(rowShape(row)) as ValueShape;
  const given = (_key: string, computer: string) => row.own[computer] !== undefined;
  const has = (computer: string) => mayHave(server, saved.key, hosts.find((h) => h.id === computer)!, there);
  // Each computer keeps its own by the variable's name: under another it is a value nobody has.
  const isRenamed = header ? saved.key.toLowerCase() !== next.key.toLowerCase() : saved.key !== next.key;
  if (isRenamed && !row.shared && kindOfValue(saved) === kindOfValue(next)) {
    const left = hosts.map((h) => h.id).filter((id) => has(id) && !given(next.key, id));
    return left.length ? [{ key: next.key, computers: left }] : [];
  }
  const me = hosts.find((h) => h.here)?.id ?? '';
  return blankedValues([{ ...saved, key: next.key }], [next], { me, computers: hosts.map((h) => h.id), header, given, has: (_key, computer) => computer !== '' && has(computer), emptied: () => false });
}

/** Why a draft would lose a value, and what to do; null when it would not. */
export function blankProblem(server: McpServerView, draft: Draft, hosts: readonly McpComputer[], there: ValuesByComputer): string | null {
  const [blanked] = draft.values.flatMap((row) => blankedIn(server, row, draft.kind !== 'stdio', hosts, there));
  return blanked ? blankedText(blanked, (id) => hosts.find((h) => h.id === id)?.name ?? 'a computer') : null;
}

/**
 * The draft with what the page knows and the server cannot see: a computer that answered it has no value of its own is
 * left without one on purpose. For a draft with no `blankProblem`.
 */
export function withKnownBlank(server: McpServerView, draft: Draft, hosts: readonly McpComputer[], there: ValuesByComputer): Draft {
  return { ...draft, values: draft.values.map((row) => {
    const { saved } = row;
    if (!saved) return row;
    const next = JSON.parse(rowShape(row)) as ValueShape;
    const from = kindOfValue(saved), to = kindOfValue(next);
    if (from === to || (from !== 'own-secret' && from !== 'own-text')) return row;
    if (to === 'text') return next.value ? row : { ...row, emptied: true };
    if (to !== 'own-secret' && to !== 'own-text') return row;
    const none = hosts.filter((h) => row.own[h.id] === undefined && !mayHave(server, saved.key, h, there));
    return none.length ? { ...row, own: { ...row.own, ...Object.fromEntries(none.map((h) => [h.id, null])) } } : row;
  }) };
}
