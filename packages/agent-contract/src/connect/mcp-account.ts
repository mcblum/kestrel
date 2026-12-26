// One list of MCP servers per account (docs/designs/mcp-servers.md, section 18). Pure and browser-safe: how a server is
// laid out as stamped fields (sidebar/arrangement.ts's `Fields`, merged per field, the later stamp winning), how records
// of the same name are combined or kept apart, which servers run on this computer, and what may leave it.
//
//   s|<id>|def            the definition: name, kind, command and arguments or address, variables and headers. One value,
//                         so a save wins or loses whole and never pairs one edit's command with another's arguments
//   s|<id>|p|*            it applies to every project
//   s|<id>|p|<scope>      it applies to this project: one field each, so two computers can each add one
//   s|<id>|c|*            it runs on every computer, later ones included
//   s|<id>|c|<machine>    it runs on this computer
//   s|<id>|x|<machine>    it does not run on this computer though it runs on every other: an older Kestrel took it out there
//   s|<id>|gone           removed (true: nothing brings it back), or the id of the record it was combined into
//   s|<id>|local          kept on this computer (an off-Connect project, or a key in its arguments): never sent
//
// - A computer field holds the class of server it was chosen for (`command` or `remote`) and counts only while the
//   definition is of that class: "All computers" chosen for an address never lets a command run.
// - In the book a computer keeps, its own computer is `here` and its plain folders are their local ids; `outgoing` and
//   `incoming` translate them, so a new device id after signing in again changes nothing.
// - A record's id starts with the time it was made, so ids sort oldest first.
import type { FieldValue, Fields } from '../sidebar/arrangement.ts';
import { awayIdOfFolder, isAwayProjectId } from './account-projects.ts';
import { asServerDef, REMOTE_TEMPLATE, MCP_SERVER_MAX, MCP_VALUE_MAX, type McpKind, type McpServerDef, type McpServerView, type McpValueDef } from './mcp-servers.ts';
import { keyShapeIn, looksLikeKey, splitArgs, splitUrl } from './setup-record.ts';

/** The list every computer's record is in, before tagging. */
export const MCP_LIST = 'mcp-servers';
export const mcpLabel = (machineId: string): string => `mcp-servers|${machineId}`;

const P = 's|';
export const MCP_HERE = 'here';
const EVERY = '*';

export type McpClass = 'command' | 'remote';
export const classOf = (kind: McpKind): McpClass => (kind === 'stdio' ? 'command' : 'remote');

/** What a server is, without where it applies or runs. */
export type McpDefinition = Omit<McpServerDef, 'projectId' | 'projectIds' | 'importedFrom' | 'recordId'>;

/** One server of the account as the book holds it. Projects by scope, computers by id (`here` for this one). */
export interface McpRecord {
  id: string;
  def: McpDefinition;
  everyProject: boolean;
  projects: string[];
  everyComputer: boolean;
  computers: string[];
  /** With every computer: the ones it was taken out of there. */
  except: string[];
  local: boolean;
  /** When the definition was last saved. */
  at: number;
}

export const recordField = (id: string, part: string): string => `${P}${id}|${part}`;
const projectField = (id: string, scope: string): string => recordField(id, `p|${scope}`);
const computerField = (id: string, machine: string): string => recordField(id, `c|${machine}`);

/** A new record's id: the time first, so the oldest sorts first. `unique`: random text. */
export const newRecordId = (now: number, unique: string): string => `${Math.max(0, Math.floor(now)).toString(36).padStart(9, '0')}-${unique}`;

function partsOf(field: string): { id: string; part: string } | null {
  if (!field.startsWith(P)) return null;
  const cut = field.indexOf('|', P.length);
  return cut < 0 ? null : { id: field.slice(P.length, cut), part: field.slice(cut + 1) };
}

/** The definition of a server, rebuilt from its known fields. */
export function definitionOf(def: McpServerDef | McpDefinition): McpDefinition {
  const values = (list: readonly McpValueDef[]): McpValueDef[] => list.map((v) => (v.secret
    ? { key: v.key, secret: true, ...(v.vaultId ? { vaultId: v.vaultId, ...(v.scheme ? { scheme: v.scheme } : {}) } : {}), ...(v.vaultTemplate ? { vaultTemplate: true as const } : {}), ...(v.vaultTemplate && v.template ? { template: { account: v.template.account, text: v.template.text } } : {}), ...(v.plain && !v.vaultId && !v.vaultTemplate ? { plain: true as const } : {}) }
    : { key: v.key, secret: false, value: v.value ?? '' }));
  return def.kind === 'stdio'
    ? { name: def.name, kind: def.kind, command: def.command ?? '', args: [...(def.args ?? [])], env: values(def.env), headers: [] }
    : { name: def.name, kind: def.kind, url: def.url ?? '', env: [], headers: values(def.headers) };
}

const asDefinition = (raw: FieldValue): McpDefinition | null => {
  const def = asServerDef(raw);
  return def && definitionOf(def);
};

/** Every server of the book that is not removed, oldest first; one this version cannot read is left out (and kept in the book). */
export function recordsOf(book: Fields): McpRecord[] {
  const byId = new Map<string, { def?: McpDefinition | null; at: number; local: boolean; projects: string[]; computers: [string, FieldValue][]; except: string[] }>();
  for (const [field, [at, value]] of Object.entries(book)) {
    const parts = partsOf(field);
    if (!parts || value === null) continue;
    const record = byId.get(parts.id) ?? { at: 0, local: false, projects: [], computers: [], except: [] };
    byId.set(parts.id, record);
    if (parts.part === 'def') { record.def = asDefinition(value); record.at = at; }
    else if (parts.part === 'local') record.local = value === true;
    else if (parts.part.startsWith('p|') && value === true) record.projects.push(parts.part.slice(2));
    else if (parts.part.startsWith('c|')) record.computers.push([parts.part.slice(2), value]);
    else if (parts.part.startsWith('x|') && value === true) record.except.push(parts.part.slice(2));
  }
  return [...byId.entries()].flatMap(([id, r]): McpRecord[] => {
    if (!r.def || isGone(book, id)) return [];
    const kind = classOf(r.def.kind);
    const computers = r.computers.filter(([, value]) => value === kind).map(([machine]) => machine);
    return [{
      id, def: r.def, at: r.at, local: r.local,
      everyProject: r.projects.includes(EVERY), projects: r.projects.filter((s) => s !== EVERY).sort(),
      everyComputer: computers.includes(EVERY) && !r.local, computers: computers.filter((m) => m !== EVERY).sort(), except: r.except.sort(),
    }];
  }).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * Whether a record was removed or combined into another. Two computers that combined the same two records the opposite
 * way round at once make a circle: its oldest record then stays, so neither choice loses the server.
 */
function isGone(book: Fields, id: string): boolean {
  const seen: string[] = [];
  let current = id;
  for (;;) {
    const gone = book[recordField(current, 'gone')]?.[1];
    if (gone === undefined || gone === null) return current !== id;
    if (typeof gone !== 'string') return true;
    if (seen.includes(current)) {
      const circle = seen.slice(seen.indexOf(current));
      return !circle.includes(id) || circle.some((other) => other < id);
    }
    seen.push(current);
    current = gone;
  }
}

/** Where a record's server is now: itself, or the record it was combined into, followed to its end; null when removed. */
export function successorOf(book: Fields, id: string): string | null {
  const seen = new Set<string>();
  let current = id;
  while (isGone(book, current)) {
    const gone = book[recordField(current, 'gone')]?.[1];
    if (typeof gone !== 'string' || seen.has(current)) return null;
    seen.add(current);
    current = gone;
  }
  return current;
}

// ---- changes, as the fields they set --------------------------------------------------------------

export type McpChange = Record<string, FieldValue>;

/** The fields that make the record's projects exactly these: only what differs is set, so another computer's is kept. */
export function projectChanges(book: Fields, id: string, everyProject: boolean, scopes: readonly string[]): McpChange {
  return setChanges(book, recordField(id, 'p|'), [...(everyProject ? [EVERY] : []), ...(everyProject ? [] : scopes)], true);
}

/** The fields that make the record run on exactly these computers. `except`: with every computer, the ones it stays off. */
export function computerChanges(book: Fields, id: string, kind: McpKind, everyComputer: boolean, computers: readonly string[], except: readonly string[] = []): McpChange {
  return {
    ...setChanges(book, recordField(id, 'c|'), [...(everyComputer ? [EVERY] : []), ...computers], classOf(kind)),
    ...setChanges(book, recordField(id, 'x|'), everyComputer ? except : [], true),
  };
}

/** The fields that take the record off one computer and leave it on every other. */
export function offChanges(record: McpRecord, machine: string): McpChange {
  return {
    ...(record.computers.includes(machine) ? { [computerField(record.id, machine)]: null } : {}),
    ...(record.everyComputer ? { [recordField(record.id, `x|${machine}`)]: true } : {}),
  };
}

function setChanges(book: Fields, prefix: string, members: readonly string[], value: FieldValue): McpChange {
  const out: McpChange = {};
  const wanted = new Set(members);
  for (const member of wanted) if (book[`${prefix}${member}`]?.[1] !== value) out[`${prefix}${member}`] = value;
  for (const [field, [, held]] of Object.entries(book)) if (held !== null && field.startsWith(prefix) && !wanted.has(field.slice(prefix.length))) out[field] = null;
  return out;
}

/** Every field of a new record. */
export function newRecord(record: Omit<McpRecord, 'at' | 'except'>): McpChange {
  return {
    [recordField(record.id, 'def')]: definitionOf(record.def) as unknown as FieldValue,
    ...projectChanges({}, record.id, record.everyProject, record.projects),
    ...computerChanges({}, record.id, record.def.kind, record.everyComputer, record.computers),
    ...(record.local ? { [recordField(record.id, 'local')]: true } : {}),
  };
}

/** The record a change gives a definition, or null when it sets none. */
export function definedIn(change: McpChange): string | null {
  for (const field of Object.keys(change)) {
    const parts = partsOf(field);
    if (parts?.part === 'def') return parts.id;
  }
  return null;
}

export const goneChange = (id: string, into?: string): McpChange => ({ [recordField(id, 'gone')]: into ?? true });

/** Removed records keep only the field that says so: what was edited meanwhile elsewhere never brings one back. */
export function withoutGone(book: Fields): Fields {
  const ids = new Set(Object.keys(book).flatMap((field) => (partsOf(field)?.part === 'gone' ? [partsOf(field)!.id] : [])));
  const gone = new Set([...ids].filter((id) => isGone(book, id)));
  const kept = Object.entries(book).filter(([field]) => {
    const parts = partsOf(field);
    return !parts || !gone.has(parts.id) || parts.part === 'gone';
  });
  return kept.length === Object.keys(book).length ? book : Object.fromEntries(kept);
}

// ---- what stays on this computer ------------------------------------------------------------------

/** Why a server is kept on this computer: a project off Kestrel Connect, or its own text holds a key or is too long. */
export type McpStays = 'project' | 'key' | 'size';

/** What of a definition looks like a key outside a secret value: its arguments, its address, or a value marked not secret. */
function holdsKey(def: McpDefinition): boolean {
  const flagged = splitArgs(def.args ?? []).blanks.some((b) => b.kind === 'argument' || b.kind === 'url-user' || b.kind === 'url-password' || b.kind === 'url-path');
  const url = def.url ? splitUrl(def.url) : null;
  let query: string[] = [];
  try { query = def.url ? [...new URL(def.url).searchParams].flatMap(([name, value]) => (/key|token|secret|pass|auth|sig/i.test(name) && value ? [name] : looksLikeKey(value) ? [name] : [])) : []; } catch { /* no address */ }
  const plain = [...def.env, ...def.headers].filter((v) => !v.secret).map((v) => v.value ?? '');
  return flagged || query.length > 0 || Boolean(url?.blanks.some((b) => b.kind === 'url-user' || b.kind === 'url-password' || b.kind === 'url-path'))
    || [def.command ?? '', def.url ?? '', ...(def.args ?? []), ...plain].some((text) => keyShapeIn(text) !== null);
}

/** Why this server may not leave this computer, or null. `keptOff`: the scopes of the projects off Kestrel Connect here. */
export function staysHere(record: Pick<McpRecord, 'def' | 'everyProject' | 'projects'>, keptOff: ReadonlySet<string>): McpStays | null {
  if (!record.everyProject && record.projects.some((scope) => keptOff.has(scope))) return 'project';
  if (holdsKey(record.def)) return 'key';
  return JSON.stringify(record.def).length > MCP_SERVER_MAX ? 'size' : null;
}

// ---- between this computer's book and the account's -----------------------------------------------

/** What of the book leaves this computer, as the account names it. Nothing of a record kept here. */
export function outgoingServers(book: Fields, desk: string, keptOff: ReadonlySet<string>): Fields {
  const held = new Set(recordsOf(book).filter((r) => r.local || holdsKey(r.def) || JSON.stringify(r.def).length > MCP_SERVER_MAX).map((r) => r.id));
  // A project that went off Kestrel Connect a moment ago, before this computer's own copy was made of a server never sent.
  const local = new Set(Object.entries(book).flatMap(([field, [, value]]) => (partsOf(field)?.part === 'local' && value === true ? [partsOf(field)!.id] : [])));
  return Object.fromEntries(Object.entries(book).flatMap(([field, stamped]) => {
    const parts = partsOf(field);
    if (!parts || parts.part === 'local' || held.has(parts.id) || local.has(parts.id)) return [];
    if (parts.part === `c|${MCP_HERE}`) return [[computerField(parts.id, desk), stamped]];
    if (parts.part === `x|${MCP_HERE}`) return [[recordField(parts.id, `x|${desk}`), stamped]];
    if (parts.part.startsWith('p|') && parts.part !== 'p|*') {
      const scope = parts.part.slice(2);
      // A plain folder kept off Kestrel Connect is never named, whatever the record says.
      if (!isAwayProjectId(scope)) return keptOff.has(scope) ? [] : [[projectField(parts.id, awayIdOfFolder(desk, scope)), stamped]];
    }
    return [[field, stamped]];
  }));
}

/** The account's fields as this computer keeps them. */
export function incomingServers(fields: Fields, desk: string): Fields {
  const mine = awayIdOfFolder(desk, '');
  return Object.fromEntries(Object.entries(fields).flatMap(([field, stamped]) => {
    const parts = partsOf(field);
    // `local` and `here` are a computer's own words: another's record never says them.
    if (!parts || parts.part === 'local' || parts.part === `c|${MCP_HERE}` || parts.part === `x|${MCP_HERE}`) return [];
    if (parts.part === `x|${desk}`) return [[recordField(parts.id, `x|${MCP_HERE}`), stamped]];
    if (parts.part === `c|${desk}`) return [[computerField(parts.id, MCP_HERE), stamped]];
    if (parts.part.startsWith(`p|${mine}`)) return [[projectField(parts.id, parts.part.slice(2 + mine.length)), stamped]];
    return [[field, stamped]];
  }));
}

// ---- which servers run here -----------------------------------------------------------------------

/** Whether the user chose this computer (`machine`) for the record, by name or with every computer. */
export const runsOn = (record: McpRecord, machine: string): boolean => record.computers.includes(machine) || (record.everyComputer && !record.except.includes(machine));

/**
 * The one record of each name that runs on `machine`: one that names the computer wins over one for every computer, then
 * the oldest. Two under one name are two versions the user has not chosen between yet.
 */
export function runningOn(records: readonly McpRecord[], machine: string): McpRecord[] {
  const byName = new Map<string, McpRecord>();
  for (const record of records) {
    if (!runsOn(record, machine)) continue;
    const held = byName.get(record.def.name);
    if (!held || (record.computers.includes(machine) && !held.computers.includes(machine))) byName.set(record.def.name, record);
  }
  return [...byName.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

// ---- versions of one server ------------------------------------------------------------------------

const canon = (value: unknown): string => JSON.stringify(value, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const byKey = (list: readonly McpValueDef[]) => [...list].sort((a, b) => (a.key < b.key ? -1 : 1));

/** Two records with the same words are one server: everything but the order its variables were typed in. */
export const sameServerKey = (record: Pick<McpRecord, 'def' | 'everyProject' | 'projects'>): string =>
  canon({ ...definitionOf(record.def), env: byKey(definitionOf(record.def).env), headers: byKey(definitionOf(record.def).headers), projects: record.everyProject ? '*' : [...record.projects].sort() });

/**
 * The projects a record is for, spelt the same on every computer: a plain folder by the computer it is on. `desk`: the
 * computer whose book the record is from.
 */
export const projectScopes = (record: Pick<McpRecord, 'everyProject' | 'projects'>, desk: string): string[] =>
  record.everyProject ? [EVERY] : [...new Set(record.projects.map((scope) => (isAwayProjectId(scope) ? scope : awayIdOfFolder(desk, scope))))].sort();

/** One version of a server: the records that say the same, as one. Its id is the oldest's. */
export interface McpVersion extends McpRecord {
  ids: string[];
}

/** One server of the list: its name, and its versions (one, unless computers brought different ones). */
export interface McpGroup {
  name: string;
  /** Kept on this computer: its own row, whatever the account has under the name. */
  local: boolean;
  versions: McpVersion[];
}

/** The account's servers by name, matching records combined. Nothing is written: combining is read off the records. */
export function groupsOf(records: readonly McpRecord[]): McpGroup[] {
  const groups = new Map<string, McpGroup>();
  for (const record of [...records].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const key = `${record.local ? 'local' : 'account'}|${record.def.name}`;
    const group = groups.get(key) ?? { name: record.def.name, local: record.local, versions: [] };
    groups.set(key, group);
    const same = group.versions.find((v) => sameServerKey(v) === sameServerKey(record));
    if (same) {
      const computers = [...new Set([...same.computers, ...record.computers])].sort();
      const except = (same.everyComputer && record.everyComputer ? same.except.filter((m) => record.except.includes(m)) : same.everyComputer ? same.except : record.except).filter((m) => !computers.includes(m));
      Object.assign(same, { ids: [...same.ids, record.id], everyComputer: same.everyComputer || record.everyComputer, computers, except, at: Math.max(same.at, record.at) });
    } else group.versions.push({ ...record, ids: [record.id] });
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name) || Number(a.local) - Number(b.local));
}

/**
 * A copy that only computers no longer in the account had, beside one a computer still has, is not a version to choose:
 * nobody runs it. Left out while the computers are known; it stays in the book.
 */
export function liveGroups(groups: readonly McpGroup[], known: ReadonlySet<string>): McpGroup[] {
  return groups.map((group) => {
    if (group.versions.length < 2) return group;
    const live = group.versions.filter((v) => v.everyComputer || v.computers.some((c) => known.has(c)) || v.computers.length === 0);
    return live.length ? { ...group, versions: live } : group;
  });
}

/** What two or more versions differ in, for the page that asks which to use. */
export type McpDifference = 'kind' | 'address' | 'command' | 'arguments' | 'variables' | 'headers' | 'projects';

export function differencesOf(versions: readonly Pick<McpRecord, 'def' | 'everyProject' | 'projects'>[]): McpDifference[] {
  const differ = (read: (v: Pick<McpRecord, 'def' | 'everyProject' | 'projects'>) => unknown) => new Set(versions.map((v) => canon(read(v)))).size > 1;
  const kinds = differ((v) => v.def.kind);
  const oneClass = new Set(versions.map((v) => classOf(v.def.kind))).size === 1;
  const out: McpDifference[] = [];
  if (kinds) out.push('kind');
  if (differ((v) => v.def.url ?? null)) out.push(oneClass ? 'address' : 'command');
  if (!out.includes('command') && differ((v) => v.def.command ?? null)) out.push('command');
  if (oneClass && differ((v) => v.def.args ?? [])) out.push('arguments');
  if (differ((v) => byKey(definitionOf(v.def).env))) out.push('variables');
  if (differ((v) => byKey(definitionOf(v.def).headers))) out.push('headers');
  if (differ((v) => (v.everyProject ? '*' : v.projects))) out.push('projects');
  return out;
}

// ---- where a typed value may go --------------------------------------------------------------------

/**
 * What decides where a server's values go: what runs and with what (its plain variables), or the address and its plain
 * headers, which can route a request at a shared endpoint. A value typed on a computer is used only while this is what it
 * was typed for, so a change made on another computer never sends it to another program or address.
 */
export function destinationOf(def: McpServerDef | McpDefinition): string {
  // An environment variable's name is case-sensitive on Unix; a header's is not.
  const plain = (values: readonly McpValueDef[], fold: boolean) => values.filter((v) => !v.secret).map((v) => [fold ? v.key.toLowerCase() : v.key, v.value ?? '']).sort();
  return JSON.stringify([def.kind, def.command ?? null, def.args ?? [], def.url ?? null, plain(def.env, false), plain(def.headers, true)]);
}

/** A template every computer of the account may resolve: one Vault reference, optionally after a scheme word. */
export const sharedTemplate = (text: string): boolean => REMOTE_TEMPLATE.test(text);

// ---- as Settings shows it -------------------------------------------------------------------------

/** One version as Settings shows it. Projects by the ids the window lists them under, computers by device id. */
export interface McpVersionView {
  id: string;
  server: McpServerView;
  everyProject: boolean;
  projects: string[];
  everyComputer: boolean;
  computers: string[];
  /** The computers of the account this version runs on now. */
  runsOn: string[];
  /** What it was when it was read: a save against another is refused. */
  revision: string;
  /** Its definition and projects, the same word on every computer that has read them: what covering copies is done for (`mcp.cover`). */
  pin: string;
}

export interface McpAccountServer {
  /** The oldest version's id: the server's address in Settings. */
  id: string;
  name: string;
  /** Why it is kept on this computer; null when the account shares it. */
  stays: McpStays | null;
  versions: McpVersionView[];
  differs: McpDifference[];
}

export interface McpComputer {
  id: string;
  name: string;
  here: boolean;
}

export interface McpAccountList {
  servers: McpAccountServer[];
  computers: McpComputer[];
  /** Projects off Kestrel Connect here, by the ids the window lists them under. */
  keptOff: string[];
  /** Whether this computer is in an account, so the list is shared. */
  shared: boolean;
  /** Where a typed value is kept on this computer. */
  storage: 'keystore' | 'file';
}

// ---- how a server stands on one computer ----------------------------------------------------------

/** What a check on one computer found. Only words of this list travel, never what the server said. */
export type McpStatus =
  /** `unsure`: it answers there, and that computer's Kestrel is too old to say whether sessions there get it. */
  | { state: 'ready'; tools: number; unsure?: true }
  | { state: 'checking' }
  | { state: 'off' }
  /** Bound to Vault items this computer cannot open for the server's project. */
  | { state: 'needs-vault'; values: { key: string; vaultId?: string }[] }
  /** Secret values with none on this computer. */
  | { state: 'needs-secret'; values: string[] }
  /** Its command is not on this computer; `tool`: the setup step that provides it, when there is one. */
  | { state: 'no-command'; command: string; tool?: string; setupFailed?: true }
  /** The setup step that installs its command is running there. */
  | { state: 'setting-up' }
  /** A file its arguments name is not on this computer. */
  | { state: 'no-file'; file: string }
  /** None of the projects it is for is on this computer, so no session there gets it; `starts`: whether it answers there all the same. */
  | { state: 'no-project'; starts: boolean }
  | { state: 'failed' }
  /** That computer has not read this change from the account yet. */
  | { state: 'syncing' }
  | { state: 'offline' }
  /** It runs a Kestrel from before the account's list. */
  | { state: 'older' };

const COUNT = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);
const TEXT = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** A status as another computer answered it, rebuilt from its known fields; anything else reads as failed. */
export function asMcpStatus(raw: unknown): McpStatus {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(r.values) ? r.values.slice(0, 200) : [];
  switch (r.state) {
    case 'ready': return { state: 'ready', tools: COUNT(r.tools) };
    case 'checking': case 'off': case 'syncing': case 'setting-up': return { state: r.state };
    case 'needs-vault': return { state: 'needs-vault', values: list.flatMap((v) => (typeof v === 'object' && v !== null && typeof (v as { key?: unknown }).key === 'string' ? [{ key: TEXT((v as { key: string }).key, 128), ...(typeof (v as { vaultId?: unknown }).vaultId === 'string' ? { vaultId: TEXT((v as { vaultId: string }).vaultId, 200) } : {}) }] : [])) };
    case 'needs-secret': return { state: 'needs-secret', values: list.filter((v): v is string => typeof v === 'string').map((v) => TEXT(v, 128)) };
    case 'no-command': return { state: 'no-command', command: TEXT(r.command), ...(typeof r.tool === 'string' ? { tool: TEXT(r.tool, 60) } : {}), ...(r.setupFailed === true ? { setupFailed: true as const } : {}) };
    case 'no-file': return { state: 'no-file', file: TEXT(r.file) };
    case 'no-project': return { state: 'no-project', starts: r.starts === true };
    default: return { state: 'failed' };
  }
}

// ---- each computer's own values --------------------------------------------------------------------

/** One value a computer has its own of: whether it is set there, and the text of one that is not a secret. */
export interface McpOwnValue {
  set: boolean;
  text?: string;
}

/** What one computer has of a server's own values, by variable or header name; never a secret. */
export type McpValuesThere =
  | { state: 'ready'; values: Record<string, McpOwnValue> }
  /** That computer has not read the server's last change yet. */
  | { state: 'syncing' }
  | { state: 'offline' }
  | { state: 'older' };

/** As another computer answered it, rebuilt from its known fields; anything else reads as not known. */
export function asMcpValues(raw: unknown): McpValuesThere {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as { state?: unknown; values?: unknown };
  if (r.state !== 'ready' || typeof r.values !== 'object' || r.values === null) return { state: 'syncing' };
  return {
    state: 'ready',
    values: Object.fromEntries(Object.entries(r.values).slice(0, 400).flatMap(([key, value]): [string, McpOwnValue][] => {
      if (typeof value !== 'object' || value === null || key.length > 128) return [];
      const { set, text } = value as { set?: unknown; text?: unknown };
      return [[key, { set: set === true, ...(typeof text === 'string' ? { text: text.slice(0, MCP_VALUE_MAX) } : {}) }]];
    })),
  };
}

/** A value a save could not put on its computer: the server is saved, and this is still to do. */
export interface McpValueLeft {
  key: string;
  /** The computer's id. */
  computer: string;
  reason: string;
}

/** What a save came to. */
export interface McpSaved {
  id: string;
  server: McpServerView;
  /** What was saved, as `McpVersionView.revision`: what is left was entered for this and for nothing newer. */
  revision: string;
  left: McpValueLeft[];
}
