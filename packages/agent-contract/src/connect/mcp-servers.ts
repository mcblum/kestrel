// Kestrel's own list of MCP servers (docs/designs/mcp-servers.md). Pure: the types, the checks on
// what the user typed, the one split between a server's definition (kept in the database) and its
// secret values (kept in the sealed store, mcp-servers/secrets.ts), what the UI and other code may
// see of a server (never a secret value), which servers a session gets, and what each agent made of
// them for the session header.
//
// A server applies to every project (the default set) or to one project. A server for every project
// is switched on per project by the same lists as the servers found in the agents' own files
// (`ProjectSetup.mcpServers`); a project's own server is on in that project's sessions. When a name
// is in both Kestrel's list and an agent's own file, Kestrel's wins.
import { Refused } from '../core/refused.ts';
import type { McpConfig, McpServerInfo } from './setup.ts';

export type McpKind = 'stdio' | 'http' | 'sse';
export const MCP_KINDS: readonly McpKind[] = ['stdio', 'http', 'sse'];

/** Where a value goes: a local command's environment, or an address's request headers. */
export type McpValuePlace = 'env' | 'header';

/** The word a header's secret from Vault follows, as one space and then the secret. */
export type McpScheme = 'Bearer' | 'Basic' | 'Token';
const SCHEMES: readonly string[] = ['Bearer', 'Basic', 'Token'];
const asScheme = (value: unknown): McpScheme | undefined => (typeof value === 'string' && SCHEMES.includes(value) ? (value as McpScheme) : undefined);

/** One environment variable or header. Secret unless the user switched that off; a secret's value is never here. */
export interface McpValueDef {
  key: string;
  secret: boolean;
  vaultId?: string;
  /** With `vaultId`, in a header: the scheme word before the secret. */
  scheme?: McpScheme;
  vaultTemplate?: true;
  /** The template itself, when it is one reference every computer of the account may resolve, and the account it is of. */
  template?: { account: string; text: string };
  /** The value, for one that is not secret only. */
  value?: string;
  /**
   * Each computer's own value, and not a secret. Beside `secret: true` and never without it, so it is kept as a secret
   * is (in the computer's own store, never in the definition), and a reader that does not know the mark treats it as one.
   */
  plain?: true;
}

/** A server as the database keeps it: every value that is not secret, and the names of the secret ones. */
export interface McpServerDef {
  importedFrom?: string;
  name: string;
  kind: McpKind;
  /** A local command: what runs, and its arguments. */
  command?: string;
  args?: string[];
  /** An HTTP or SSE server's address. */
  url?: string;
  env: McpValueDef[];
  headers: McpValueDef[];
  /**
   * Null: every project (the default set). Otherwise the project it is for: the first of `projectIds`, or `NO_PROJECT`
   * when none of them is on this computer. Kept beside the list so an older Kestrel never reads one as every project.
   */
  projectId: string | null;
  /** The projects it applies to on this computer; absent for every project, and for the one of `projectId` alone. */
  projectIds?: string[];
  /** Its record in the account's list (mcp-account.ts). */
  recordId?: string;
}

/** A `projectId` no project has: the server's projects are all on other computers. */
export const NO_PROJECT = '-';

/** The projects of this computer a server applies to; null for every project. */
export const projectsOfDef = (def: Pick<McpServerDef, 'projectId' | 'projectIds'>): string[] | null =>
  (def.projectId === null ? null : (def.projectIds ?? [def.projectId]).filter((id) => id !== NO_PROJECT));

/** Whether a path or argument names a script, rather than a folder or some other file. */
export const isScriptPath = (path: string): boolean => /\.(?:[cm]?js|[cm]?ts|py|rb|sh|ps1|jar)$/i.test(path);

/** Secret values of one server, by slot (`slotOf`). Held only by the sealed store and at session start. */
export type McpSecretValues = Record<string, string>;
/** Every server's secret values, by server name. */
export type McpSecrets = Record<string, McpSecretValues>;

export const slotOf = (place: McpValuePlace, key: string): string => `${place}:${key}`;
export const templateSlotOf = (slot: string): string => `vault-template:${slot}`;
/**
 * Where a computer keeps its own value that is not a secret (`McpValueDef.plain`): apart from a secret of the same name,
 * so making a variable plain text never turns a secret typed somewhere into text anyone can read.
 */
export const plainSlotOf = (slot: string): string => `plain:${slot}`;
/** The slot a computer keeps this value in, or null when it keeps none (in the definition, or a Vault secret by id). */
export const storageSlotOf = (value: McpValueDef, slot: string): string | null =>
  (!value.secret || value.vaultId ? null : value.vaultTemplate ? templateSlotOf(slot) : value.plain ? plainSlotOf(slot) : slot);
/** Whether each computer has its own of this value, secret or not. */
export const isOwnValue = (value: Pick<McpValueDef, 'secret' | 'vaultId' | 'vaultTemplate'>): boolean => value.secret && !value.vaultId && !value.vaultTemplate;

/** What anyone but a session's agent may see of a value: whether a secret is set, never what it is. */
export interface McpValueView {
  key: string;
  secret: boolean;
  vaultId?: string;
  scheme?: McpScheme;
  vaultTemplate?: true;
  /** A template that is one Vault reference: the secret's name, and the scheme word before it. */
  vaultRef?: { name: string; scheme?: McpScheme };
  /** Each computer's own value, and not a secret (`McpValueDef.plain`). */
  plain?: true;
  /** Not secret: the value. */
  value?: string;
  /** Has a value (a secret: in the sealed store on this computer). */
  set: boolean;
}

/** What the UI, the onboarding record and logs may see of a server: no secret value. */
export interface McpServerView {
  importedFrom?: string;
  name: string;
  kind: McpKind;
  command?: string;
  args?: string[];
  url?: string;
  env: McpValueView[];
  headers: McpValueView[];
  projectId: string | null;
  projectIds?: string[];
  /** What it runs, or the host it connects to. */
  where: string;
  /** Why an agent cannot be handed it, by agent; absent when every agent can. */
  cannot?: Partial<Record<McpAgent, string>>;
}

export type McpAgent = 'claude' | 'codex' | 'opencode';

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** An HTTP header name (RFC 9110 token). */
const HEADER_KEY = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;
/** Kestrel's own tools' server: no user server may take its name. */
export const RESERVED_NAME = 'kestrel';

/**
 * The name a server from somewhere else (an agent's own file on another computer) gets in Kestrel's list,
 * where a name is letters, digits, - and _ only: "Home Assistant" is `Home-Assistant`. A name that is
 * already allowed is itself. One rule, so the step that adds it, the check that it is here and the copy of
 * its values all mean the same server. Pure.
 */
export function listNameOf(name: string): string {
  const made = name.trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '') || 'server';
  return made.toLowerCase() === RESERVED_NAME || made === 'new' ? `${made}-mcp` : made;
}
export const MCP_VALUE_MAX = 8000;
const MAX_VALUE = MCP_VALUE_MAX;

/** A server's name as the list keeps it. */
export const isServerName = (value: unknown): value is string => typeof value === 'string' && NAME.test(value);

/** The most a server sent to another computer (`mcp.save`) may take, as JSON. */
export const MCP_SERVER_MAX = 64_000;

/** One computer's list as another computer's Settings reads it (`mcp.list`): never a secret value. */
export interface McpComputerList {
  servers: McpServerView[];
  storage: 'keystore' | 'file';
  /** Its projects a server may be kept to, less those kept off Kestrel Connect. */
  projects: { id: string; name: string }[];
}

/**
 * A Vault template another computer may be sent (`mcp.save`): one Vault reference, optionally after an auth scheme
 * word. Nothing else, so no literal text pasted beside a reference (a credential) travels with it.
 */
export const REMOTE_TEMPLATE = /^(?:(?:Bearer|Basic|Token) )?\{\{vault\.[^{}\r\n]{1,100}\}\}$/;

/** One row as it may travel: each field rebuilt from its own primitive type, or why it is refused. */
function remoteRow(item: unknown): { ok: true; row: Record<string, unknown> } | { ok: false; reason: string } {
  if (!isObj(item) || typeof item.key !== 'string' || item.key.length > 128) return { ok: false, reason: 'Each variable or header needs a name of at most 128 characters.' };
  const name = item.key || 'this value';
  const row: Record<string, unknown> = { key: item.key };
  if (item.secret !== undefined) {
    if (typeof item.secret !== 'boolean') return { ok: false, reason: `Whether ${name} is secret must be true or false.` };
    row.secret = item.secret;
  }
  if (item.value !== undefined) {
    if (typeof item.value !== 'string' || item.value.length > MAX_VALUE) return { ok: false, reason: `The value of ${name} must be text of at most ${MAX_VALUE} characters.` };
    row.value = item.value;
  }
  for (const flag of ['vaultTemplate', 'clear'] as const) {
    if (item[flag] === undefined) continue;
    if (item[flag] !== true) return { ok: false, reason: `${flag} of ${name} must be true or left out.` };
    row[flag] = true;
  }
  if (item.vaultId !== undefined) {
    if (typeof item.vaultId !== 'string' || !VAULT_ID.test(item.vaultId)) return { ok: false, reason: `Choose one Vault secret for ${name}.` };
    if (row.value || row.clear || row.vaultTemplate || row.secret === false) return { ok: false, reason: `Choose one Vault secret for ${name}, with no value beside it.` };
    row.vaultId = item.vaultId;
  }
  const value = typeof row.value === 'string' ? row.value : '';
  const template = hasVaultReference(value);
  if (value && template && !REMOTE_TEMPLATE.test(value)) return { ok: false, reason: `A Vault template sent to another computer is one reference, such as {{vault.SECRET_KEY}} or Bearer {{vault.SECRET_KEY}}, with no other text. Put the whole value in Vault and bind ${name} to it.` };
  if (value && !template && row.secret !== false) return { ok: false, reason: `A secret value is never sent to another computer. Bind ${name} to a Vault secret shared with that computer, or type it in Settings on that computer itself.` };
  return { ok: true, row };
}

/**
 * A server as it may be sent to another computer (`mcp.save`), rebuilt field by field from validated primitives, or why
 * it is refused. Run by the sender before anything is sent and by the receiver on what arrived. A secret value never
 * travels between computers (onboarding.md O1): a secret there is bound to a Vault item by id with nothing else in its
 * row, kept as it is (no value), cleared, or a Vault template of the one shape `REMOTE_TEMPLATE` allows. A value marked
 * not secret travels as a setting. Pure.
 */
export function remoteServerOf(raw: Readonly<Record<string, unknown>>): { ok: true; server: Record<string, unknown> } | { ok: false; reason: string } {
  const server: Record<string, unknown> = {};
  for (const field of ['name', 'kind', 'command', 'url'] as const) {
    if (raw[field] === undefined) continue;
    if (typeof raw[field] !== 'string' || (raw[field] as string).length > MAX_VALUE) return { ok: false, reason: `${field} must be text.` };
    server[field] = raw[field];
  }
  if (raw.projectId !== undefined) {
    if (raw.projectId !== null && typeof raw.projectId !== 'string') return { ok: false, reason: 'projectId must be a project or none.' };
    server.projectId = raw.projectId;
  }
  if (raw.args !== undefined) {
    if (!Array.isArray(raw.args) || raw.args.length > MAX_ARGS || !raw.args.every((a) => typeof a === 'string' && a.length <= MAX_VALUE)) return { ok: false, reason: 'Arguments must be a short list of text.' };
    server.args = [...raw.args];
  }
  for (const field of ['env', 'headers'] as const) {
    const list = raw[field];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length > 200) return { ok: false, reason: `${field} must be a list of at most 200 values.` };
    const rows: Record<string, unknown>[] = [];
    for (const item of list) {
      const built = remoteRow(item);
      if (!built.ok) return built;
      rows.push(built.row);
    }
    server[field] = rows;
  }
  return { ok: true, server };
}
const MAX_ARGS = 100;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const VAULT_ID = /^[A-Za-z0-9._:-]{1,200}$/;
export const hasVaultReference = (value: string): boolean => value.includes('{{vault.');

/** Parse only the configured template. Resolved credentials are inserted verbatim, never expanded again. */
export function vaultTemplateParts(value: string): Array<string | { name: string }> | null {
  const parts: Array<string | { name: string }> = [];
  let remaining = value;
  for (let start = remaining.indexOf('{{vault.'); start !== -1; start = remaining.indexOf('{{vault.')) {
    const reference = /^\{\{vault\.([^{}\r\n]{1,100})\}\}/.exec(remaining.slice(start));
    const name = reference?.[1]?.trim();
    if (!reference || !name) return null;
    parts.push(remaining.slice(0, start), { name });
    remaining = remaining.slice(start + reference[0].length);
  }
  parts.push(remaining);
  return parts;
}

/** The words for each kind, for the UI and refusals. */
export const KIND_LABEL: Record<McpKind, string> = { stdio: 'Command', http: 'HTTP', sse: 'SSE' };

/** Why Codex cannot be handed a server of this kind, or null. Codex 0.167.2 speaks stdio and streamable HTTP only. */
export function codexCannot(server: Pick<McpServerDef, 'name' | 'kind'>): string | null {
  return server.kind === 'sse' ? `Codex cannot reach ${server.name}: it speaks only SSE, and Codex speaks only streamable HTTP. Claude and OpenCode can.` : null;
}

export function whereOf(server: Pick<McpServerDef, 'kind' | 'command' | 'url'>): string {
  if (server.kind === 'stdio') return (server.command ?? '').split('/').pop() || server.command || '';
  try {
    return new URL(server.url ?? '').host;
  } catch {
    return 'a remote server';
  }
}

/** What a server typed in Settings looks like as it arrives: values given in clear, secret or not. */
export interface McpServerInput {
  def: McpServerDef;
  /** Secret values typed this time, by slot. A secret not here keeps what the store has. */
  typed: McpSecretValues;
  /** Secret slots the user cleared. */
  cleared: string[];
  /** Shared text the user left blank on purpose, by slot (mcp-blank.ts). */
  emptied: string[];
}

function values(raw: unknown, place: McpValuePlace): Omit<McpServerInput, 'def'> & { defs: McpValueDef[] } {
  if (raw === undefined) return { defs: [], typed: {}, cleared: [], emptied: [] };
  if (!Array.isArray(raw)) throw new Refused(`${place === 'env' ? 'Environment variables' : 'Headers'} must be a list.`);
  const defs: McpValueDef[] = [];
  const typed: McpSecretValues = {};
  const cleared: string[] = [];
  const emptied: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isObj(item)) throw new Refused('Each variable or header needs a name.');
    const key = str(item.key).trim();
    if (!key && !str(item.value) && item.vaultId === undefined) continue; // an empty row
    if (place === 'env' && !ENV_KEY.test(key)) throw new Refused(`"${key}" is not a usable environment variable name: letters, digits and _, not starting with a digit.`);
    if (place === 'header' && !HEADER_KEY.test(key)) throw new Refused(`"${key}" is not a usable header name.`);
    const folded = place === 'header' ? key.toLowerCase() : key;
    if (seen.has(folded)) throw new Refused(`${key} is given twice.`);
    seen.add(folded);
    const secret = item.secret !== false;
    const value = item.value;
    if (value !== undefined && value !== null && typeof value !== 'string') throw new Refused(`The value of ${key} must be text.`);
    if (typeof value === 'string' && value.length > MAX_VALUE) throw new Refused(`The value of ${key} is too long.`);
    if (item.vaultId !== undefined) {
      if (typeof item.vaultId !== 'string' || !VAULT_ID.test(item.vaultId) || value || item.clear || !secret) {
        throw new Refused(`Choose one Vault secret for ${key}.`);
      }
      const scheme = place === 'header' ? asScheme(item.scheme) : undefined;
      defs.push({ key, secret: true, vaultId: item.vaultId, ...(scheme ? { scheme } : {}) });
      continue;
    }
    const template = typeof value === 'string' && hasVaultReference(value) ? value : null;
    if (template && !vaultTemplateParts(template)) throw new Refused(`Use a complete Vault reference such as {{vault.SECRET_KEY}} for ${key}.`);
    if (secret) {
      defs.push({ key, secret: true, ...(template || (!value && !item.clear && item.vaultTemplate === true) ? { vaultTemplate: true } : item.plain === true ? { plain: true } : {}) });
      if (typeof value === 'string' && value !== '') typed[slotOf(place, key)] = value;
      if (item.clear === true) cleared.push(slotOf(place, key));
    } else if (template) {
      defs.push({ key, secret: true, vaultTemplate: true });
      typed[slotOf(place, key)] = template;
    } else {
      defs.push({ key, secret: false, value: typeof value === 'string' ? value : '' });
      if (item.clear === true && !value) emptied.push(slotOf(place, key));
    }
  }
  return { defs, typed, cleared, emptied };
}

/**
 * A server as typed, checked and split: the definition (no secret value) and the secret values typed.
 * Refused, with the reason, when it cannot be used. `projectIds`: the projects that exist.
 */
export function parseServerInput(raw: unknown, projectIds: readonly string[]): McpServerInput {
  if (!isObj(raw)) throw new Refused('Give the server: its name, kind, and command or address.');
  const name = str(raw.name).trim();
  if (!NAME.test(name)) throw new Refused('A server name is 1 to 64 letters, digits, - or _, so every agent can use it.');
  if (name.toLowerCase() === RESERVED_NAME) throw new Refused('"kestrel" is the name of Kestrel\'s own tools. Choose another name.');
  if (name === 'new') throw new Refused('"new" is taken by the Add a server page. Choose another name.');
  const kind = raw.kind as McpKind;
  if (!MCP_KINDS.includes(kind)) throw new Refused('The kind is a local command, HTTP or SSE.');
  const projectId = raw.projectId === null || raw.projectId === undefined || raw.projectId === '' ? null : str(raw.projectId);
  if (projectId !== null && !projectIds.includes(projectId)) throw new Refused('No such project.');
  const env = values(raw.env, 'env');
  const headers = values(raw.headers, 'header');
  const base = { name, kind, projectId };
  if (kind === 'stdio') {
    const command = str(raw.command).trim();
    if (!command) throw new Refused('A local command needs the command to run.');
    if (raw.args !== undefined && (!Array.isArray(raw.args) || !raw.args.every((a) => typeof a === 'string'))) throw new Refused('Arguments must be a list of text.');
    const args = ((raw.args as string[] | undefined) ?? []).filter((a) => a !== '');
    if (args.length > MAX_ARGS) throw new Refused('Too many arguments.');
    if (headers.defs.length) throw new Refused('A local command takes environment variables, not headers.');
    return { def: { ...base, command, args, env: env.defs, headers: [] }, typed: env.typed, cleared: env.cleared, emptied: env.emptied };
  }
  const url = str(raw.url).trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Refused('The address must be a full URL, such as https://example.com/mcp.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Refused('The address must start with https:// or http://.');
  if (parsed.username || parsed.password) throw new Refused('Put credentials in a secret header, not in the address.');
  if (env.defs.length) throw new Refused('An address takes headers, not environment variables.');
  return { def: { ...base, url, env: [], headers: headers.defs }, typed: headers.typed, cleared: headers.cleared, emptied: headers.emptied };
}

/** The secret slots a definition has. */
export const valueSlots = (def: Pick<McpServerDef, 'env' | 'headers'>) => [
  ...def.env.map((value) => ({ value, place: 'env' as const, slot: slotOf('env', value.key) })),
  ...def.headers.map((value) => ({ value, place: 'header' as const, slot: slotOf('header', value.key) })),
];

/** The values each computer has its own of, each with where it keeps it. */
export const ownSlots = (def: Pick<McpServerDef, 'env' | 'headers'>) => valueSlots(def).filter(({ value }) => isOwnValue(value)).map((s) => ({ ...s, stored: storageSlotOf(s.value, s.slot)! }));

/** A server's stored values after a save: what was kept, what was typed, minus what was cleared or is no longer secret. */
export function nextSecrets(def: McpServerDef, before: McpSecretValues, typed: McpSecretValues, cleared: readonly string[]): McpSecretValues {
  return Object.fromEntries(valueSlots(def).flatMap(({ slot, value: def }) => {
    const storageSlot = storageSlotOf(def, slot);
    if (storageSlot === null) return [];
    const value = typed[slot] ?? (cleared.includes(slot) ? undefined : before[storageSlot]);
    return value ? [[storageSlot, value]] : [];
  }));
}

/** A stored definition, checked: anything malformed reads as no server. */
export function asServerDef(raw: unknown): McpServerDef | null {
  if (!isObj(raw)) return null;
  const valueList = (v: unknown): McpValueDef[] => Array.isArray(v) ? v.filter(isObj).flatMap((x): McpValueDef[] => {
    if (typeof x.key !== 'string' || !x.key) return [];
    if (x.vaultId !== undefined) return typeof x.vaultId === 'string' && VAULT_ID.test(x.vaultId) ? [{ key: x.key, secret: true, vaultId: x.vaultId, ...(asScheme(x.scheme) ? { scheme: asScheme(x.scheme)! } : {}) }] : [];
    if (x.vaultTemplate === true) {
      const template = isObj(x.template) && typeof x.template.account === 'string' && typeof x.template.text === 'string' && REMOTE_TEMPLATE.test(x.template.text) ? { template: { account: x.template.account, text: x.template.text } } : {};
      return [{ key: x.key, secret: true, vaultTemplate: true, ...template }];
    }
    return [x.secret === false ? { key: x.key, secret: false, value: str(x.value) } : { key: x.key, secret: true, ...(x.plain === true ? { plain: true } : {}) }];
  }) : [];
  const name = str(raw.name);
  const kind = raw.kind as McpKind;
  if (!NAME.test(name) || !MCP_KINDS.includes(kind)) return null;
  const projectId = typeof raw.projectId === 'string' && raw.projectId ? raw.projectId : null;
  const origin = { ...(typeof raw.importedFrom === 'string' ? { importedFrom: raw.importedFrom } : {}), ...(typeof raw.recordId === 'string' ? { recordId: raw.recordId } : {}) };
  const several = projectId !== null && Array.isArray(raw.projectIds) ? { projectIds: raw.projectIds.filter((id): id is string => typeof id === 'string' && id !== '') } : {};
  if (kind === 'stdio') {
    if (!str(raw.command)) return null;
    return { ...origin, name, kind, command: str(raw.command), args: Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === 'string') : [], env: valueList(raw.env), headers: [], projectId, ...several };
  }
  if (!str(raw.url)) return null;
  return { ...origin, name, kind, url: str(raw.url), env: [], headers: valueList(raw.headers), projectId, ...several };
}

export const asServerDefs = (raw: unknown): McpServerDef[] => (Array.isArray(raw) ? raw.map(asServerDef).filter((d): d is McpServerDef => d !== null) : []);

/** The one secret a shared template names, and the word before it. */
function vaultRefOf(text: string): { vaultRef?: McpValueView['vaultRef'] } {
  const parts = REMOTE_TEMPLATE.test(text) ? vaultTemplateParts(text) : null;
  const name = parts?.find((part) => typeof part !== 'string');
  const scheme = asScheme(typeof parts?.[0] === 'string' ? parts[0].trim() : undefined);
  return name && typeof name !== 'string' ? { vaultRef: { name: name.name, ...(scheme ? { scheme } : {}) } } : {};
}

/** What may be shown of a server: the names of its secrets and whether each is set, never a value. */
export function serverView(def: McpServerDef, stored: McpSecretValues = {}): McpServerView {
  const view = (place: McpValuePlace) => (v: McpValueDef): McpValueView => (v.secret
    ? { key: v.key, secret: true, set: Boolean(v.vaultId || v.template || stored[storageSlotOf(v, slotOf(place, v.key)) ?? '']),
        ...(v.vaultId ? { vaultId: v.vaultId } : {}), ...(v.scheme ? { scheme: v.scheme } : {}), ...(v.vaultTemplate ? { vaultTemplate: true } : {}), ...(v.template ? vaultRefOf(v.template.text) : {}), ...(v.plain ? { plain: true } : {}) }
    : { key: v.key, secret: false, value: v.value ?? '', set: (v.value ?? '') !== '' });
  const codex = codexCannot(def);
  return {
    ...(def.importedFrom ? { importedFrom: def.importedFrom } : {}),
    name: def.name,
    kind: def.kind,
    ...(def.kind === 'stdio' ? { command: def.command, args: def.args ?? [] } : { url: def.url }),
    env: def.env.map(view('env')),
    headers: def.headers.map(view('header')),
    projectId: def.projectId,
    ...(def.projectIds ? { projectIds: def.projectIds } : {}),
    where: whereOf(def),
    ...(codex ? { cannot: { codex } } : {}),
  };
}

/** The values a server needs that have none, by name, so the header can say "needs …". */
export function missingValues(def: McpServerDef, stored: McpSecretValues): string[] {
  return [...def.env.map((v) => ({ v, slot: slotOf('env', v.key) })), ...def.headers.map((v) => ({ v, slot: slotOf('header', v.key) }))].filter(({ v, slot }) => (v.secret ? !stored[slot] : !v.value)).map(({ v }) => v.key);
}

/**
 * A server with its values, in the shape the Claude Agent SDK takes (and the other adapters
 * translate): a value goes only into this server's own entry. A value with none is left out.
 */
export function serverConfig(def: McpServerDef, stored: McpSecretValues): McpConfig {
  const filled = (place: McpValuePlace, list: readonly McpValueDef[]): Record<string, string> | undefined => {
    const entries = list.flatMap((v) => {
      const value = v.secret ? stored[slotOf(place, v.key)] : v.value;
      return value ? [[v.key, value] as const] : [];
    });
    return entries.length ? Object.fromEntries(entries) : undefined;
  };
  if (def.kind === 'stdio') {
    const env = filled('env', def.env);
    return { command: def.command, args: def.args ?? [], ...(env ? { env } : {}) };
  }
  const headers = filled('header', def.headers);
  return { type: def.kind, url: def.url, ...(headers ? { headers } : {}) };
}

// ---- which servers a session gets -------------------------------------------------------

/** A server of Kestrel's list handed to a session, for the header: what it is and what it lacks. Never a value. */
export interface HandedServer {
  name: string;
  kind: McpKind;
  /** Values it needs that have none on this computer. */
  missing: string[];
}

/**
 * Kestrel's servers a session gets, by the rule of section 9: the default set's servers switched on
 * in `switchedOn` (the project's own setup, or the defaults), and, in a project, those for that project.
 * `projectId` null: the default set alone (no project, or a review of somebody else's pull request).
 */
export function kestrelServersFor(defs: readonly McpServerDef[], switchedOn: readonly string[], projectId: string | null): McpServerDef[] {
  return defs.filter((d) => (d.projectId === null ? switchedOn.includes(d.name) : projectId !== null && (projectsOfDef(d) ?? []).includes(projectId)));
}

/** The session's servers: the found ones switched on, then Kestrel's, which win on a shared name. */
export function mergeServers(found: Record<string, McpConfig>, kestrel: readonly McpServerDef[], secrets: McpSecrets): { mcpServers: Record<string, McpConfig>; handed: HandedServer[] } {
  const mcpServers: Record<string, McpConfig> = { ...found };
  for (const def of kestrel) mcpServers[def.name] = serverConfig(def, secrets[def.name] ?? {});
  const handed = kestrel.map((def) => ({ name: def.name, kind: def.kind, missing: missingValues(def, secrets[def.name] ?? {}) }));
  return { mcpServers, handed };
}

// ---- what the agent made of them --------------------------------------------------------

export type McpServerStateKind = 'connected' | 'starting' | 'failed' | 'needs-sign-in' | 'not-for-agent' | 'unknown';

/** One of Kestrel's servers in a session, as the agent reported it. Shown in the session header. */
export interface McpServerState {
  name: string;
  state: McpServerStateKind;
  /** The agent's reason, or why this agent was not given it. */
  reason?: string;
  /** Values it needed that had none. */
  missing?: string[];
}

/** What an agent said of one server, in its own words, reduced. */
export interface AgentServerReport {
  state: Exclude<McpServerStateKind, 'not-for-agent'>;
  reason?: string;
}

/** The header's line per handed server, from the agent's own report (`reports`, by name). Pure. */
export function serverStates(handed: readonly HandedServer[] | undefined, agent: McpAgent, reports: ReadonlyMap<string, AgentServerReport>): McpServerState[] {
  return (handed ?? []).map((h) => {
    const missing = h.missing.length ? { missing: h.missing } : {};
    const cannot = agent === 'codex' ? codexCannot(h) : null;
    if (cannot) return { name: h.name, state: 'not-for-agent', reason: cannot };
    const report = reports.get(h.name);
    return { name: h.name, state: report?.state ?? 'unknown', ...(report?.reason ? { reason: report.reason } : {}), ...missing };
  });
}

/** Words for one server's state, for the header. */
export function serverStateText(s: McpServerState): string {
  const needs = s.missing?.length ? ` (needs ${s.missing.join(', ')} on this computer)` : '';
  switch (s.state) {
    case 'connected':
      return `${s.name}: connected`;
    case 'starting':
      return `${s.name}: starting`;
    case 'needs-sign-in':
      return `${s.name}: needs signing in`;
    case 'not-for-agent':
      return s.reason ?? `${s.name}: not for this agent`;
    case 'failed':
      return `${s.name}: failed${s.reason ? `: ${s.reason}` : ''}${needs}`;
    default:
      return `${s.name}: the agent did not say${needs}`;
  }
}

/** A source is identified by the entry in its provider file, independently of the name chosen in Kestrel. */
export function mcpSourceKey(server: Pick<McpServerInfo, 'scope' | 'name'>, folder: string | null): string {
  return JSON.stringify([server.scope, server.scope === 'local' || server.scope === 'project' ? folder : null, server.name]);
}

export function unimportedServers<T extends McpServerInfo>(servers: readonly T[], defs: readonly McpServerDef[], folder: string | null): T[] {
  const imported = new Set(defs.map(d => d.importedFrom));
  return servers.filter(server => !imported.has(mcpSourceKey(server, folder)));
}

/**
 * The servers a setup's switches offer: Kestrel's own for every project first, then those found in the
 * agents' files whose name Kestrel's list does not take (Kestrel's wins). A project's own servers are
 * not switched: they are on in that project. Pure.
 */
export function switchableServers(found: readonly McpServerInfo[], defs: readonly McpServerDef[], folder: string | null = null): McpServerInfo[] {
  const taken = new Set(defs.map((d) => d.name));
  const own = defs.filter((d) => d.projectId === null).map((d): McpServerInfo => ({ name: d.name, scope: 'kestrel', kind: d.kind, where: whereOf(d) }));
  return [...own, ...unimportedServers(found, defs, folder).filter((s) => !taken.has(s.name))];
}
