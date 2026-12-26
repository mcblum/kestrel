// "Found in other apps" as rows and choices (docs/designs/mcp-servers.md, section 8; drawn in design/mcp-copies): one row
// for each server however many files have it, what still has to be chosen, what a bar's action does to the rows picked,
// and what is said of it afterwards. The grouping itself is agent-contract's mcp-found.ts. Pure, so tests import it.
import { letterOf, MCP_COPIES_MAX, type McpAccountList, type McpAccountServer, type McpComputer, type McpFoundCopy, type McpFoundField, type McpFoundGroup, type McpFoundServer, type McpServerInfo } from '@kestrel/agent-contract/connect';
import { joined, scopeText, type ProjectNamer } from './rules.ts';

const SOURCE: Record<McpServerInfo['scope'], string> = { user: 'Claude Code', local: 'Claude Code', project: '.mcp.json', desktop: 'Claude Desktop', opencode: 'OpenCode', codex: 'Codex', kestrel: 'Kestrel' };
export const appOf = (found: Pick<McpFoundServer, 'scope'>): string => SOURCE[found.scope];
const folderName = (folder: string): string => folder.split(/[/\\]/).filter(Boolean).at(-1) ?? folder;
/** The app a copy is in, and its folder when it is one folder's. */
export const sourceOf = ({ scope, folder }: Pick<McpFoundServer, 'scope' | 'folder'>): string =>
  (folder === null ? SOURCE[scope] : scope === 'project' ? `${folderName(folder)}/.mcp.json` : `${SOURCE[scope]} in ${folderName(folder)}`);

export const copyId = ({ computer, found }: McpFoundCopy): string => JSON.stringify([computer, found.key]);
export const copiesIn = (group: McpFoundGroup): McpFoundCopy[] => group.variants.flatMap((v) => v.copies);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Copies that come to the same when brought in: the same settings, in the same projects. */
export interface CopyOption {
  id: string;
  copies: McpFoundCopy[];
  /** The one brought in; null when none of them can be, for `blocked`. */
  from: McpFoundCopy | null;
  blocked: string | null;
}

export type RowState = 'ready' | 'choose' | 'blocked' | 'existing';

export interface FoundRow {
  /** This row as it is shown: another once a copy, or the server Kestrel has, is not what it was. What is picked or chosen is for this key. */
  key: string;
  group: McpFoundGroup;
  copies: McpFoundCopy[];
  options: CopyOption[];
  state: RowState;
  /** What a ready row brings in: its only option, or the one chosen. */
  chosen: CopyOption | null;
  /** The account's server it is a copy of. */
  server: McpAccountServer | null;
}

/** One choice for each variant and access: a folder's own copy is for its projects alone, and brings no more. */
function optionsOf(group: McpFoundGroup): CopyOption[] {
  const options = new Map<string, McpFoundCopy[]>();
  for (const { label, copies } of group.variants) for (const copy of copies) {
    const { folder } = copy.found;
    const key = JSON.stringify([label, folder === null ? null : [copy.computer, folder]]);
    options.set(key, [...(options.get(key) ?? []), copy]);
  }
  return [...options.values()].map((copies) => {
    const from = copies.find((c) => c.found.blocked === undefined) ?? null;
    return { id: copyId(copies[0]!), copies, from, blocked: from ? null : copies[0]!.found.blocked! };
  });
}

/** The group with what a computer said of another version of the server than the one listed left out: that is not a comparison with this one. */
function comparedNow(group: McpFoundGroup, server: McpAccountServer): McpFoundGroup {
  const pins = new Set(server.versions.map((v) => v.pin));
  const now = ({ kestrel, ...found }: McpFoundServer): McpFoundServer => (kestrel && pins.has(kestrel.pin) ? { ...found, kestrel } : found);
  return { ...group, variants: group.variants.map((v) => ({ ...v, copies: v.copies.map((c) => ({ ...c, found: now(c.found) })) })) };
}

/** `choices`: the option chosen for a row, by the row's key. One that is not there any more is no choice. */
export function foundRows(groups: readonly McpFoundGroup[], choices: ReadonlyMap<string, string>, list: Pick<McpAccountList, 'servers'>): FoundRow[] {
  return groups.map((group) => {
    const options = optionsOf(group), copies = copiesIn(group);
    const server = group.kestrel && copies.every((c) => c.found.seen !== undefined) ? list.servers.find((s) => s.id === group.kestrel!.id || s.versions.some((v) => v.id === group.kestrel!.id)) ?? null : null;
    const key = JSON.stringify([group.id, server?.versions.map((v) => [v.id, v.pin]) ?? null, copies.map((c) => [copyId(c), c.found.seen ?? null])]);
    const base = { key, group, copies, options };
    if (server) {
      const compared = comparedNow(group, server);
      return { key, group: compared, copies: copiesIn(compared), options: optionsOf(compared), state: 'existing', chosen: null, server };
    }
    if (options.every((o) => o.from === null)) return { ...base, state: 'blocked', chosen: null, server };
    const only = options.length === 1 ? options[0]! : null;
    const chosen = only ?? options.find((o) => o.id === choices.get(key) && o.from !== null) ?? null;
    return { ...base, state: chosen ? 'ready' : 'choose', chosen, server };
  });
}

export function matchesFound({ group, copies }: FoundRow, query: string, computers: readonly McpComputer[]): boolean {
  const words = copies.flatMap(({ computer, found }) => [found.name, found.where, appOf(found), found.folder ?? '', computers.find((c) => c.id === computer)?.name ?? '']);
  return [group.name, group.kestrel?.name ?? '', ...words].join(' ').toLowerCase().includes(query.trim().toLowerCase());
}

// ---- what a row says ------------------------------------------------------------------------------

const placesText = (copies: readonly McpFoundCopy[]): string => {
  const apps = [...new Set(copies.filter((c) => c.found.folder === null).map((c) => appOf(c.found)))];
  const folders = [...new Set(copies.flatMap((c) => (c.found.folder === null ? [] : [folderName(c.found.folder)])))];
  return joined([
    ...(apps.length ? [apps.length === 1 ? apps[0]! : plural(apps.length, 'app')] : []),
    ...(folders.length > 2 ? [plural(folders.length, 'folder')] : folders),
  ]);
};

export interface CellWords { title: string; detail: string }

export function foundCell({ copies, state, group }: FoundRow, computers: readonly McpComputer[]): CellWords {
  const names = computers.filter((c) => copies.some((copy) => copy.computer === c.id)).map((c) => c.name);
  if (state === 'existing') return { title: joined(names), detail: `${plural(copies.length, 'copy', 'copies')}${group.variants.length > 1 ? ` · ${group.variants.length} variants` : ''}` };
  const [only] = copies;
  return { title: plural(copies.length, 'copy', 'copies'), detail: copies.length === 1 ? [sourceOf(only!.found), ...(computers.length > 1 ? names : [])].join(' · ') : placesText(copies) };
}

const FIELD_WORDS: Record<McpFoundField, string> = { name: 'name', kind: 'kind', command: 'command', arguments: 'arguments', address: 'address', variables: 'variables', headers: 'headers', values: 'saved value' };
const PLURAL: ReadonlySet<McpFoundField> = new Set(['arguments', 'variables', 'headers']);
/** A target that differs is a command's program, or an address's host: the group is then of names alone. */
const said = (fields: readonly McpFoundField[]): McpFoundField[] => fields.filter((f) => f !== 'name');

export interface ReviewWords { title: string; help: string }

/** Over the copies of a server Kestrel does not have yet. */
export function reviewWords({ group, options, copies, state }: FoundRow): ReviewWords {
  if (copies.length === 1) return state === 'blocked' ? { title: 'This copy can’t be brought in', help: 'The file stays as it is.' } : { title: 'One copy', help: 'It runs on the computer it was found on, in the projects it is for there.' };
  if (options.length === 1) return { title: 'These copies match', help: 'Kestrel brings in one and stops offering the others.' };
  const fields = said(group.differs);
  const isPlural = fields.length > 1 || (fields.length === 1 && PLURAL.has(fields[0]!));
  const title = fields.length ? `${capital(joined(fields.map((f) => FIELD_WORDS[f])))} differ${isPlural ? '' : 's'}`
    : group.agree === 'unknown' ? 'Saved values can’t be compared between computers' : 'These copies are for different projects';
  return { title, help: 'Choose the copy to use. Only its computer and projects get access.' };
}

/**
 * Letters for the values copies have, the same letter for the same values. Only one computer's copies can be told apart:
 * across computers nobody compares them, and there is no letter. `kestrel` first, so A is what Kestrel has.
 */
export function valueLetters(copies: readonly McpFoundCopy[]): (copy: McpFoundCopy) => string | null {
  if (new Set(copies.map((c) => c.computer)).size !== 1) return () => null;
  const valued = copies.filter((c) => c.found.same?.names.length);
  const wordOf = (copy: McpFoundCopy): string => JSON.stringify(Object.entries(copy.found.same?.values ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)));
  const isKestrels = (copy: McpFoundCopy) => copy.found.kestrel?.values === 'same';
  const words = [...new Set([...valued.filter(isKestrels), ...valued.filter((c) => !isKestrels(c))].map(wordOf))];
  // With nothing known to be Kestrel's, A is not taken for its value.
  const first = valued.some((c) => c.found.kestrel) && !valued.some(isKestrels) ? 1 : 0;
  return (copy) => (copy.found.same?.names.length ? letterOf(words.indexOf(wordOf(copy)) + first) : null);
}

const valueNoun = (copy: McpFoundCopy): string => (copy.found.same?.names.length === 1 ? 'value' : 'values');
/** What is said of the values one copy has; '' when it has none. Never the value, nor anything made from it. */
export function savedText(copy: McpFoundCopy, letter: string | null): string {
  if (!copy.found.same?.names.length) return '';
  return letter ? `Saved ${valueNoun(copy)} ${letter}` : `Saved ${valueNoun(copy)} · equality unknown`;
}

const accessText = ({ folder }: McpFoundServer): string => (folder === null ? 'All projects' : `Only ${folderName(folder)}`);

export interface CopyWords { title: string; detail: string }

/** One copy in full: where it is and what it is called there. */
export const copyWords = (copy: McpFoundCopy, computers: readonly McpComputer[], letter: string | null = null): CopyWords => ({
  title: [sourceOf(copy.found), ...(computers.length > 1 ? [computers.find((c) => c.id === copy.computer)?.name ?? 'Another computer'] : []), copy.found.name].join(' · '),
  detail: [copy.found.where, savedText(copy, letter), accessText(copy.found)].filter(Boolean).join(' · '),
});

/** The warning under the bar: what is picked and brings nothing in yet. */
export function chooseText(rows: readonly FoundRow[]): string | null {
  const names = rows.filter((r) => r.state === 'choose').map((r) => r.group.name);
  if (!names.length) return null;
  return `Choose a copy of ${joined(names)} to include ${names.length === 1 ? 'it' : 'them'} in this import.`;
}

// ---- copies of a server Kestrel has ---------------------------------------------------------------

/** Differences that another program or address shows; an argument could be a secret, and is not shown. */
const ELSEWHERE: ReadonlySet<McpFoundField> = new Set(['kind', 'command', 'address']);

export interface ExistingVariant { id: string; title: string; detail: string; copies: McpFoundCopy[] }

/** The variables or headers one copy has and Kestrel's server has not. */
function namesOnlyIn(copy: McpFoundCopy, server: McpAccountServer): string[] {
  const { kind, env, headers } = server.versions[0]!.server;
  const word = (name: string): string => (kind === 'stdio' ? name : name.toLowerCase());
  const own = new Set([...env, ...headers].map((v) => word(v.key)));
  return (copy.found.same?.names ?? []).filter((name) => !own.has(word(name)));
}

export function existingVariants({ group, copies, server }: FoundRow): ExistingVariant[] {
  const letter = valueLetters(copies);
  return group.variants.map(({ copies: same }) => {
    const [first] = same, kestrel = first!.found.kestrel, mark = letter(first!);
    const fields = kestrel ? said(kestrel.differs).filter((f) => f !== 'values') : [];
    const words = fields.map((f) => FIELD_WORDS[f]);
    const hasOther = kestrel?.values === 'differ';
    const differing = [...words, ...(hasOther ? [`saved value${mark ? ` ${mark}` : ''}`] : [])];
    const title = !kestrel ? 'Not compared with Kestrel'
      : differing.length ? `Different ${joined(differing)}`
      : kestrel.values === 'unknown' ? 'Same settings · saved value not compared' : 'Matches Kestrel';
    const lacking = kestrel ? namesOnlyIn(first!, server!) : [];
    return { id: copyId(first!), title, detail: [placesText(same), ...(lacking.length ? [`Kestrel has no ${joined(lacking)}`] : []), ...(fields.some((f) => ELSEWHERE.has(f)) ? [first!.found.where] : [])].join(' · '), copies: same };
  });
}

export interface ExistingWords { title: string; command: string; after: string }

export function existingWords({ server, copies }: FoundRow): ExistingWords {
  const def = server!.versions[0]!.server;
  const isShared = [...def.env, ...def.headers].some((v) => v.vaultId || v.vaultRef);
  const what = def.kind === 'stdio' ? 'command' : 'address';
  const isLettered = new Set(copies.map((c) => c.computer)).size === 1 && copies.some((c) => c.found.kestrel?.values === 'same' && c.found.same?.names.length);
  return { title: `Keep Kestrel’s ${what}${isShared ? ' and shared secret' : ''}`, command: def.where, after: isLettered ? ' and saved value A. Matching letters indicate the same value.' : '.' };
}

/** The computers with a copy that do not run the server yet, and could. One kept to a computer, or in several versions, is settled on its own page. */
export function couldRun({ server, copies }: FoundRow, computers: readonly McpComputer[]): McpComputer[] {
  if (!server || server.stays !== null || server.versions.length !== 1) return [];
  return computers.filter((c) => copies.some((copy) => copy.computer === c.id) && !server.versions[0]!.runsOn.includes(c.id));
}

export interface RunWords { label: string; help: string }

export function runWords({ server }: FoundRow, computer: McpComputer, isOn: boolean, computers: readonly McpComputer[], nameOf: ProjectNamer): RunWords {
  const version = server!.versions[0]!;
  const now = joined(computers.filter((c) => version.runsOn.includes(c.id)).map((c) => c.name));
  const scope = version.everyProject ? 'all projects' : scopeText(version, nameOf);
  const isShared = [...version.server.env, ...version.server.headers].some((v) => v.vaultId || v.vaultRef);
  const what = version.server.kind === 'stdio' ? 'command' : 'address';
  return {
    label: `Also run ${server!.name} on ${computer.name} for ${scope}`,
    help: isOn ? `Sessions on ${computer.name} will use Kestrel’s ${what}${isShared ? ' and shared secret' : ''}.${now ? ` ${now} ${now.includes(' and ') ? 'keep' : 'keeps'} access.` : ''}`
      : now ? `Only ${now} will continue to run ${server!.name} in Kestrel.` : `${server!.name} stays off in Kestrel.`,
  };
}

// ---- what the bar does ----------------------------------------------------------------------------

/** `runs`: the computers chosen to run an existing server too, by the row's key. */
export type RunChoices = ReadonlyMap<string, readonly string[]>;

export function actionLabel(picked: readonly FoundRow[], runs: RunChoices, computers: readonly McpComputer[]): string {
  const ready = picked.filter((r) => r.state === 'ready').length, existing = picked.filter((r) => r.state === 'existing');
  const copies = existing.reduce((n, r) => n + r.copies.length, 0);
  if (!existing.length) return ready ? `Bring ${ready} into Kestrel` : 'Bring into Kestrel';
  const resolve = `esolve ${plural(copies, 'copy', 'copies')}`;
  if (ready) return `Bring ${ready} and r${resolve}`;
  const on = [...new Set(existing.flatMap((r) => runningToo(r, runs, computers)))];
  return `R${resolve}${on.length ? ` and enable on ${on.length === 1 ? computers.find((c) => c.id === on[0])!.name : plural(on.length, 'computer')}` : ''}`;
}

const runningToo = (row: FoundRow, runs: RunChoices, computers: readonly McpComputer[]): string[] => couldRun(row, computers).map((c) => c.id).filter((id) => runs.get(row.key)?.includes(id));

export interface CopyRef { computer: string; key: string; seen: string }
const refsOf = (copies: readonly McpFoundCopy[]): CopyRef[] => copies.flatMap(({ computer, found }) => (found.seen === undefined ? [] : [{ computer, key: found.key, seen: found.seen }]));

/** The calls that settle one row: the first brings in or covers, the rest cover what one call cannot carry (`MCP_COPIES_MAX`). */
export interface RowPlan {
  bring: { computer: string; key: string; seen?: string } | null;
  /** The account's server that covers; null: the one just brought in. */
  server: { id: string; pin: string } | null;
  parts: { copies: CopyRef[]; run: string[] }[];
}

export function planOf(row: FoundRow, runs: RunChoices, computers: readonly McpComputer[]): RowPlan | null {
  const { state, chosen, copies, server } = row;
  if (state === 'existing') return { bring: null, server: { id: server!.id, pin: server!.versions[0]!.pin }, parts: partsOf(refsOf(copies), runningToo(row, runs, computers)) };
  if (state !== 'ready' || !chosen?.from) return null;
  const { computer, found } = chosen.from;
  const bring = { computer, key: found.key, ...(found.seen === undefined ? {} : { seen: found.seen }) };
  if (found.seen === undefined) return { bring, server: null, parts: [] };
  // Where the app gave it to every project, it goes on running there. Another computer's folder is no project of this choice.
  const run = found.folder === null ? [...new Set(chosen.copies.map((c) => c.computer))].filter((id) => id !== computer) : [];
  return { bring, server: null, parts: partsOf(refsOf(copies.filter((c) => c !== chosen.from)), run) };
}

function partsOf(copies: readonly CopyRef[], run: readonly string[]): RowPlan['parts'] {
  // A computer that is to run it hears so with its first copies.
  const parts: RowPlan['parts'] = [];
  const told = new Set<string>();
  for (let at = 0; at < copies.length; at += MCP_COPIES_MAX) {
    const part = copies.slice(at, at + MCP_COPIES_MAX);
    const here = run.filter((id) => !told.has(id) && part.some((c) => c.computer === id));
    here.forEach((id) => told.add(id));
    parts.push({ copies: part, run: here });
  }
  return parts;
}

/** What the server answered for one row's calls together (cover-copies.ts `CoverResult`). */
export interface Settled { name: string; covered: number; left: { computer: string; key: string; reason: string }[]; missing: { computer: string; key: string }[] }

export interface Receipt { title: string; detail: string; warn: boolean }

export function receiptOf(row: FoundRow, plan: RowPlan, settled: Settled, computers: readonly McpComputer[]): Receipt {
  const nameOf = (id: string) => computers.find((c) => c.id === id)?.name ?? 'a computer';
  const copyAt = (at: { computer: string; key: string }) => row.copies.find((c) => c.computer === at.computer && c.found.key === at.key);
  const problems = [
    ...settled.left.map((l) => { const copy = copyAt(l); return `${copy ? sourceOf(copy.found) : 'A copy'} on ${nameOf(l.computer)}: ${l.reason}`; }),
    ...[...new Set(settled.missing.map((m) => m.computer))].map((id) => `${settled.name} needs ${joined([...new Set(settled.missing.filter((m) => m.computer === id).map((m) => m.key))])} on ${nameOf(id)}. Open it to enter the value.`),
  ];
  if (row.state !== 'existing') return { title: `Brought ${settled.name} into Kestrel${settled.covered ? ` · ${plural(settled.covered, 'more copy', 'more copies')} settled` : ''}`, detail: ['Other apps’ files are unchanged.', ...problems].join(' '), warn: problems.length > 0 };
  const failed = new Set(settled.left.map((l) => l.computer));
  const now = plan.parts.flatMap((p) => p.run).filter((id) => !failed.has(id));
  const before = computers.filter((c) => row.server!.versions.some((v) => v.runsOn.includes(c.id))).map((c) => c.name);
  const runs = now.length ? `Now running on ${joined([...before, ...now.map(nameOf)])}.` : before.length ? `Still running only on ${joined(before)}.` : 'It stays off.';
  return { title: `Kept ${settled.name} in Kestrel · ${plural(settled.covered, 'copy', 'copies')} resolved`, detail: [runs, 'Other apps’ files are unchanged.', ...problems].join(' '), warn: problems.length > 0 };
}

