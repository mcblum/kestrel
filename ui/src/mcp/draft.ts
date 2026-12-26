// What the user types on a server's page before it is saved: what the server is, and each variable or header, which is
// either the same on every computer (text, or a secret from Vault) or each computer's own (text, or a secret kept in that
// computer's sealed store and known here only as set). Pure, so tests import it.
import { destinationOf, hasVaultReference, type McpComputer, type McpKind, type McpSaved, type McpScheme, type McpServerDef, type McpServerView, type McpValueLeft, type McpValueView, type McpVersionView } from '@kestrel/agent-contract/connect';
import { joined } from './rules.ts';

export interface ValueRow {
  id: string;
  key: string;
  secret: boolean;
  /** The same on all computers; otherwise each computer has its own. */
  shared: boolean;
  /** Shared text. */
  text: string;
  /** Shared secret: the Vault secret's id, or '' for one to be made. */
  vaultId: string;
  /** Shared secret typed as `{{vault.NAME}}`: kept as it is until another is chosen. */
  ref: { name: string; scheme?: McpScheme } | null;
  scheme: McpScheme | null;
  /** The secret to make in Vault, and its name there ('' for the variable's own). */
  fresh: string;
  freshName: string;
  /** The computer whose own secret becomes the one for all, by its id: it is put in Vault under that name on Save. '' for none. */
  take: string;
  /** Said to be entered now, where a computer's own could be used instead (sources.ts). */
  typing: boolean;
  /** Typed this time for one computer, by its id; null clears what it has. */
  own: Readonly<Record<string, string | null>>;
  /** A template this computer keeps whole, because it is more than one Vault reference. */
  template: boolean;
  /** Shared text that is blank on purpose: no computer had a value to lose (blank.ts). */
  emptied?: true;
  /** As it is saved; absent for a new one. */
  saved?: McpValueView;
}

export interface Draft {
  name: string;
  kind: McpKind;
  command: string;
  /** One argument per line. */
  args: string;
  url: string;
  values: ValueRow[];
}

const blank = { text: '', vaultId: '', ref: null, scheme: null, fresh: '', freshName: '', take: '', typing: false, own: {}, template: false };

let made = 0;
export const newRow = (shared: boolean): ValueRow => ({ ...blank, id: `new-${made++}`, key: '', secret: true, shared });

export const emptyDraft = (): Draft => ({ name: '', kind: 'http', command: '', args: '', url: '', values: [] });

/** What a saved value is, in the row's terms. */
function savedRow(v: McpValueView): Omit<ValueRow, 'id' | 'key'> {
  const shared = !v.secret || v.vaultId !== undefined || v.vaultRef !== undefined;
  return { ...blank, saved: v, secret: v.secret && !v.plain, shared, text: v.value ?? '', vaultId: v.vaultId ?? '', ref: v.vaultRef ?? null, scheme: v.scheme ?? v.vaultRef?.scheme ?? null, template: Boolean(v.vaultTemplate && !v.vaultRef) };
}

export function draftOf(server: McpServerView): Draft {
  const values = (server.kind === 'stdio' ? server.env : server.headers).map((v): ValueRow => ({ id: `saved-${v.key}`, key: v.key, ...savedRow(v) }));
  return { name: server.name, kind: server.kind, command: server.command ?? '', args: (server.args ?? []).join('\n'), url: server.url ?? '', values };
}

/** The row with another choice of where its value is and whether it is secret: as saved when that is what it was, else empty. */
export function switched(row: ValueRow, shared: boolean, secret: boolean): ValueRow {
  if (row.shared === shared && row.secret === secret) return row;
  const was = row.saved && savedRow(row.saved);
  return was && was.shared === shared && was.secret === secret ? { id: row.id, key: row.key, ...was } : { ...blank, id: row.id, key: row.key, shared, secret, ...(row.saved ? { saved: row.saved } : {}) };
}

/** Whether what each computer has for this row now is still its value once saved: its kind and its name are as they were. */
export function keepsOwn(row: ValueRow): boolean {
  const was = row.saved && savedRow(row.saved);
  return Boolean(was && !was.shared && !row.shared && was.secret === row.secret && row.saved!.key === row.key.trim());
}

/** The name a new Vault secret gets. */
export const vaultNameOf = (row: ValueRow): string => row.freshName.trim() || row.key.trim();
/** Whether saving makes a secret in Vault. */
export const makesSecret = (row: ValueRow): boolean => row.shared && row.secret && !row.vaultId && !row.ref;

function rowBody(row: ValueRow, header: boolean, me: string): Record<string, unknown> {
  const key = row.key.trim();
  const scheme = header && row.scheme ? { scheme: row.scheme } : {};
  if (row.shared && !row.secret) return { key, secret: false, value: row.text, ...(row.emptied && !row.text ? { clear: true } : {}) };
  if (row.shared) {
    if (row.ref) return { key, secret: true, vaultTemplate: true };
    return { key, secret: true, ...scheme, ...(row.vaultId ? { vaultId: row.vaultId } : { create: { name: vaultNameOf(row), ...(row.take ? { from: { computer: row.take, key: row.saved!.key } } : { value: row.fresh }) } }) };
  }
  const { [me]: mine, ...others } = row.own;
  return {
    key, secret: true, ...(row.secret ? {} : { plain: true }), ...(row.template && mine === undefined ? { vaultTemplate: true } : {}),
    ...(typeof mine === 'string' ? { value: mine } : mine === null ? { clear: true } : {}), ...(Object.keys(others).length ? { others } : {}),
  };
}

/** What is sent. `me`: this computer, whose own values go with the server; the others' are each sent to their computer. */
export function bodyOf(draft: Draft, me: string): Record<string, unknown> {
  const values = draft.values.map((row) => rowBody(row, draft.kind !== 'stdio', me));
  const base = { name: draft.name.trim(), kind: draft.kind };
  return draft.kind === 'stdio'
    ? { ...base, command: draft.command.trim(), args: draft.args.split('\n').map((a) => a.trim()).filter(Boolean), env: values }
    : { ...base, url: draft.url.trim(), headers: values };
}

/** The draft with values only for computers that run the server: one entered for another before it was taken off is not sent. */
export function forHosts(draft: Draft, hosts: readonly string[]): Draft {
  return { ...draft, values: draft.values.map((row) => ({ ...row, own: Object.fromEntries(Object.entries(row.own).filter(([computer]) => hosts.includes(computer))) })) };
}

/** Comparable form: what would be saved, without the row ids. */
export const shapeOf = (draft: Draft): string => JSON.stringify(bodyOf(draft, ''));
export const rowShape = (row: ValueRow): string => JSON.stringify(rowBody(row, true, ''));
/** Whether saving changes this row. */
export const rowChanged = (row: ValueRow): boolean => !row.saved || rowShape(row) !== rowShape({ id: '', key: row.saved.key, ...savedRow(row.saved) });

/** What decides why a draft cannot be saved, beyond its own words. */
export interface DraftContext {
  me: string;
  /** Whether Vault has a secret of this name where the new one would go. */
  nameTaken(name: string): boolean;
}

/** The most a Vault secret's name may be (`vaultCreate`). */
const VAULT_NAME_MAX = 100;

function rowProblem(row: ValueRow, noun: string, { me, nameTaken }: DraftContext): string | null {
  const key = row.key.trim();
  if (!key) return `Enter a name for each ${noun}.`;
  if (makesSecret(row)) {
    const name = vaultNameOf(row);
    if (nameTaken(name)) return `Vault already has a secret named ${name}. Use it, or choose another name for the new one.`;
    if (name.length > VAULT_NAME_MAX) return `A name in Vault is at most ${VAULT_NAME_MAX} characters. Give the secret for ${key} a shorter one.`;
    if (!row.fresh && !row.take) return `Enter the secret for ${key}, or choose one from Vault.`;
  }
  if (!row.shared && Object.entries(row.own).some(([computer, value]) => computer !== me && value && hasVaultReference(value))) return `To use a Vault secret for ${key}, choose Same on all computers.`;
  return null;
}

export function problemOf(draft: Draft, context: DraftContext): string | null {
  const noun = draft.kind === 'stdio' ? 'variable' : 'header';
  if (!draft.name.trim()) return 'Give the server a name.';
  if (draft.kind === 'stdio' && !draft.command.trim()) return 'Give the command to run.';
  if (draft.kind !== 'stdio' && !draft.url.trim()) return 'Give the address.';
  for (const row of draft.values) {
    const problem = rowProblem(row, noun, context);
    if (problem) return problem;
  }
  // A header's name is the same whatever its letters' case; a variable's is not.
  const names = draft.values.map((v) => (draft.kind === 'stdio' ? v.key.trim() : v.key.trim().toLowerCase()));
  const again = draft.values.find((_, i) => names.indexOf(names[i]!) !== i);
  return again ? `${again.key.trim()} is there twice. Give each ${noun} its own name.` : null;
}

/**
 * Whether what the server runs or reaches changes: another computer then stops using the values entered for it as it
 * was (`destinationOf`), so none is ever handed to a program or address it was not entered for.
 */
export function movesValues(server: McpServerView, draft: Draft): boolean {
  const plain = (values: readonly { key: string; secret: boolean; value?: unknown }[]) => values.filter((v) => !v.secret).map((v) => ({ key: v.key, secret: false, value: String(v.value ?? '') }));
  const body = bodyOf(draft, '') as { kind: McpKind; command?: string; args?: string[]; url?: string; env?: []; headers?: [] };
  const to = { ...body, env: plain(body.env ?? []), headers: plain(body.headers ?? []) } as unknown as McpServerDef;
  const from = { kind: server.kind, command: server.command, args: server.args, url: server.url, env: plain(server.env), headers: plain(server.headers) } as unknown as McpServerDef;
  return destinationOf(from) !== destinationOf(to);
}

/** After a save that could not give some computers their values: the server as saved, with those still typed. */
export function withLeft(saved: McpServerView, typed: Draft, left: readonly McpValueLeft[]): Draft {
  const draft = draftOf(saved);
  return { ...draft, values: draft.values.map((row) => {
    const from = typed.values.find((v) => v.key.trim() === row.key);
    const own = Object.fromEntries(left.flatMap(({ key, computer }): [string, string | null][] => (key === row.key && from?.own[computer] !== undefined ? [[computer, from.own[computer]!]] : [])));
    return { ...row, own };
  }) };
}

/** What the user has typed over the saved server: which server, its definition then, and the revision it is a change of. */
export interface Edit { id: string; draft: Draft; over: string; revision: string; /** The save that could not finish. */ left?: McpSaved }

/** Whether the page still shows the server an edit is of, as it was: another of the same name and settings is not it. */
const isOver = (edit: Edit, now: McpVersionView): boolean => now.id === edit.id && (now.revision === edit.revision || JSON.stringify(now.server) === edit.over);

/**
 * Which server a Save changes, and which revision of it. An edit stays with the server it was typed for, whatever has its
 * name now. Its revision moves on only with that same server, when nothing but its computers or projects changed.
 */
export function savesOver(edit: Edit | null, now: McpVersionView): { id: string; revision: string } {
  return edit ? { id: edit.id, revision: isOver(edit, now) ? now.revision : edit.revision } : { id: now.id, revision: now.revision };
}

/**
 * What a save left to do, as the page's draft. Entered for the server as it was saved: when the server is another by now,
 * the next Save is one over that old version, which is refused, so nothing goes to a server the user has not looked at.
 */
export function leftOver(saved: McpSaved, draft: Draft, now: McpVersionView): Edit {
  return { id: saved.id, draft, over: now.id === saved.id && now.revision === saved.revision ? JSON.stringify(now.server) : '', revision: saved.revision, left: saved };
}

/**
 * After a Save that was refused: a computer's own secret it was to take may be in Vault by now, and the server uses it
 * (mcp-servers/save.ts). Such a row is as saved from here on, and when that is all that changed the edit goes on over the
 * server as it is now, so the next Save does the rest. `before`: the server the refused Save was over.
 */
export function afterRefusal(edit: Edit, before: McpVersionView, now: McpVersionView): Edit {
  if (now.id !== edit.id || now.revision === before.revision) return edit;
  const boundNow = (row: ValueRow): McpValueView | undefined => (row.take && row.saved ? [...now.server.env, ...now.server.headers].find((v) => v.key === row.saved!.key && v.vaultId) : undefined);
  const taken = edit.draft.values.filter(boundNow).map((row) => row.saved!.key);
  const rest = ({ server, everyProject, projects }: McpVersionView) => JSON.stringify([{ ...server, env: server.env.filter((v) => !taken.includes(v.key)), headers: server.headers.filter((v) => !taken.includes(v.key)) }, everyProject, projects]);
  if (!taken.length || rest(before) !== rest(now)) return edit;
  const values = edit.draft.values.map((row): ValueRow => { const saved = boundNow(row); return saved ? { ...row, ...savedRow(saved), scheme: row.scheme } : row; });
  return { ...edit, draft: { ...edit.draft, values }, over: JSON.stringify(now.server), revision: now.revision };
}

/** Said while a server is saved and some of its values are not on their computer yet. They stay typed for the next Save. */
export function leftText(edit: Edit, now: McpVersionView, computers: readonly McpComputer[]): string | null {
  if (!edit.left) return null;
  const { left } = edit.left;
  const nameOf = (id: string) => computers.find((c) => c.id === id)?.name ?? 'a computer';
  const keys = (id: string) => joined([...new Set(left.filter((l) => l.computer === id).map((l) => l.key))]);
  const ids = [...new Set(left.map((l) => l.computer))];
  return `The server is saved, except ${joined(ids.map((id) => `${keys(id)} on ${nameOf(id)}`))}. ${[...new Set(left.map((l) => l.reason))].join(' ')} ${isOver(edit, now) ? 'What you entered is kept on this page: save again to finish.' : 'The server has changed since. Discard, check it, then enter them again.'}`;
}
