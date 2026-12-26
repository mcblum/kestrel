// The account's MCP servers as this computer keeps them (docs/designs/mcp-servers.md, section 18): one book of stamped
// fields (@kestrel/agent-contract's mcp-account.ts, field-book.ts), with or without an account, which
// connect/link/mcp-sync.ts merges with every other computer's.
//
// Beside it, written in the same transaction as every change of the book, whoever made it:
//
//   mcp-servers            the servers that run on this computer, in the shape Kestrel kept before there was a book. Every
//                          session start reads it, and an older Kestrel opened over this folder goes on with it
//   mcp-servers.mirrored   that list as this Kestrel last wrote it. When the two differ an older Kestrel changed its list:
//                          what it added, changed or took out is taken in for this computer alone, never the account's
//   mcp-servers.typed      what each server's values typed here were typed for (`destinationOf`): they are used only
//                          while the server still runs or reaches exactly that
//   mcp-servers.typed-by   the record they were typed for: values are kept by name, and a server removed and added again
//                          under its name is another one, whose values they are not, however alike the two are
//                          Values set aside while another server has the name are under `@<record>` in both stores
//   mcp-servers.kept-off   the projects off Kestrel Connect here as last seen, so one switched off is noticed once
//
// The list from before the book is taken in by the same comparison (nothing was written yet, so everything is new): each
// server becomes its own record, on this computer only. Copies that say the same are combined when they are read
// (`groupsOf`), so computers may take theirs in at the same time, twice, or years apart.
import { randomUUID } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/core';
import {
  asServerDef, computerChanges, ownSlots, definitionOf, destinationOf, goneChange, groupsOf, isOwnValue, MCP_HERE, newRecord, newRecordId, NO_PROJECT, offChanges, projectChanges, recordField,
  recordsOf, runningOn, runsOn, sharedTemplate, staysHere, successorOf, templateSlotOf, valueSlots, withoutGone, isAwayProjectId,
  type McpChange, type McpRecord, type McpServerDef, type McpSecrets, type McpSecretValues,
} from '@kestrel/agent-contract/connect';
import { keepFields, mergeFields, NO_FIELDS, sameFields, sameStamped, stampSet, type FieldValue, type Fields } from '@kestrel/agent-contract/sidebar';
import { FieldBook, parseBook } from '../field-book.ts';
import type { Persistence } from '../persistence/types.ts';
import type { ProjectNames } from '../shared/account-settings.ts';
import { renameServerSwitches, switchedOnIn, switchServerEverywhere } from '../workspace-settings.ts';

export const MCP_SERVERS_KEY = 'mcp-servers';
export const MCP_BOOK_KEY = 'mcp-servers.book';
const MIRRORED_KEY = 'mcp-servers.mirrored';
const TYPED_KEY = 'mcp-servers.typed';
const TYPED_BY_KEY = 'mcp-servers.typed-by';
const KEPT_OFF_KEY = 'mcp-servers.kept-off';

/** What no server is for: values kept under it are not used, and go with the next sweep. */
export const NOT_FIT = '-';

/**
 * The mark for values whose secret write is still to come: they are for `destination`, except those in `not`, which that
 * write replaces or takes away. Until it is done these are for nothing, and the ones nobody touched stay usable. One
 * mark says both, so it goes with a rename and is replaced whole.
 */
export const fitExcept = (destination: string, not: readonly string[]): string => (not.length ? JSON.stringify({ for: destination, not }) : destination);

/** The values kept here that a mark says are for this destination. No mark: as the server stands. */
export function fitting(stored: McpSecretValues, mark: string | undefined, destination: string): McpSecretValues {
  if (mark === undefined || mark === destination) return stored;
  const not = notFitIn(mark);
  return not && not.for === destination ? Object.fromEntries(Object.entries(stored).filter(([slot]) => !not.not.includes(slot))) : {};
}

/** Whether a mark says a value is for no server: it goes with the next sweep. */
export const forNothing = (mark: string | undefined, slot: string): boolean => mark === NOT_FIT || (mark !== undefined && Boolean(notFitIn(mark)?.not.includes(slot)));

function notFitIn(mark: string): { for: string; not: string[] } | null {
  // A destination is a JSON list (`destinationOf`), so only a mark of this kind opens with a brace.
  if (!mark.startsWith('{')) return null;
  try {
    const { for: destination, not } = JSON.parse(mark) as { for?: unknown; not?: unknown };
    return typeof destination === 'string' && Array.isArray(not) ? { for: destination, not: not.filter((slot): slot is string => typeof slot === 'string') } : null;
  } catch { return null; }
}

/** Where a record's values are while its name has another server's. No server can have such a name. */
const asideOf = (id: string): string => `@${id}`;
export const isAside = (name: string): boolean => name.startsWith('@');
/** The place of a server's values set aside, if it has any. A place without a mark is a move that was not finished. */
export const asideFor = (book: Fields, typed: TypedFor, ids: readonly string[]): string | undefined =>
  Object.keys(typed).find((name) => isAside(name) && ids.includes(successorOf(book, name.slice(1)) ?? ''));

/** The server the values kept under a name are for, whether or not it runs here; null when it is gone or renamed. */
function ownerOf(book: Fields, by: Readonly<Record<string, string>>, name: string): McpRecord | null {
  const id = by[name] === undefined ? null : successorOf(book, by[name]!);
  return recordsOf(book).find((r) => r.id === id && r.def.name === name) ?? null;
}

/** The server the values in one place are for, a name or a record's own (`asideOf`); null when it is not known or gone. */
export function keptIn(book: Fields, by: Readonly<Record<string, string>>, place: string): McpRecord | null {
  if (!isAside(place)) return ownerOf(book, by, place);
  const id = successorOf(book, place.slice(1));
  return recordsOf(book).find((r) => r.id === id) ?? null;
}

/** Whether the values kept under a name are for another server than these records: one switched off here still has its own. */
export function areAnothers(book: Fields, by: Readonly<Record<string, string>>, name: string, ids: readonly string[]): boolean {
  if (by[name] !== undefined && ids.includes(by[name]!)) return false;
  const owner = ownerOf(book, by, name);
  if (!owner || ids.includes(owner.id)) return false;
  // Records that say the same are one server.
  return !groupsOf(recordsOf(book)).some((g) => g.versions.some((v) => v.ids.includes(owner.id) && ids.some((id) => v.ids.includes(id))));
}

type Read = Pick<Persistence, 'getSetting'>;

/** What the values typed here were typed for, by server name. A name without one: as the server stands. */
export type TypedFor = Readonly<Record<string, string>>;

/** What a change works with: this computer's projects by scope, and which of them are off Kestrel Connect. */
export interface BookContext {
  names: ProjectNames;
  keptOff: ReadonlySet<string>;
}

export interface BookPorts {
  names(): Promise<ProjectNames>;
  /** Projects off Kestrel Connect here, by local id; null while that is not known yet. */
  keptOff(): Promise<readonly string[] | null>;
  /** Every value typed here, to move one with a renamed server and to read a template saved before templates were shared. */
  secrets: { read(): Promise<McpSecrets>; write(all: McpSecrets): Promise<void> };
}

/** What one change asks for, beyond the fields it sets. */
export interface Edit<T> {
  changes: McpChange;
  answer: T;
  /** Values typed in this window for a server: what they are for from now on. */
  typedFor?: Record<string, string>;
  /** The record those are for, by server name. */
  typedBy?: Record<string, string>;
  /** The entry of an agent's own file a server was brought in from, by server name: kept in this computer's list only. */
  imported?: Record<string, string>;
  /** Run in the change's transaction after the list is written, in place of switching this server on everywhere. */
  switches?: { name: string; run(tx: Persistence, takenBefore: ReadonlySet<string>): Promise<void> };
}

const UNREADABLE = 'Kestrel’s list of MCP servers holds an entry this version cannot read, so nothing was changed. Update Kestrel on this computer, then try again.';

/** The list, for a decision that changes something: an entry that does not decode is a refusal, never one server fewer. */
function strict(raw: string | null): McpServerDef[] {
  let parsed: unknown;
  try { parsed = JSON.parse(raw ?? '[]'); } catch { throw new Refused(UNREADABLE); }
  if (!Array.isArray(parsed)) throw new Refused(UNREADABLE);
  const defs = parsed.map(asServerDef);
  if (defs.some((d) => d === null)) throw new Refused(UNREADABLE);
  return defs as McpServerDef[];
}

export async function strictSetting(db: Read, key: string): Promise<string | null> {
  try { return await db.getSetting(key); }
  catch { throw new Refused('Kestrel could not read its list of MCP servers, so nothing was changed. Try again.'); }
}

function strictBook(raw: string | null): Fields {
  if (raw === null) return NO_FIELDS;
  try { JSON.parse(raw); } catch { throw new Refused(UNREADABLE); }
  return parseBook(raw);
}

const object = (raw: string | null): Record<string, string> => {
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}');
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
  } catch { return {}; }
};
const strings = (raw: string | null): string[] => {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
};

/** An entry as an older Kestrel keeps it: the fields it knows. */
const asOlder = (def: McpServerDef): string => {
  const { recordId: _r, projectIds: _p, ...rest } = asServerDef(def)!;
  const plain = (list: McpServerDef['env']) => list.map(({ template: _t, plain: _own, scheme: _s, ...value }) => value);
  return JSON.stringify({ ...rest, env: plain(rest.env), headers: plain(rest.headers) });
};

/** This computer's projects a record applies to. A plain folder's scope is its own id, and stays so once it has a remote. */
export function projectsHere(record: Pick<McpRecord, 'projects'>, names: ProjectNames): string[] {
  return [...new Set(record.projects.flatMap((scope) => (!isAwayProjectId(scope) && names.scopeOf(scope) !== null ? [scope] : names.idsOf(scope))))];
}

/** The servers that run here, as the setting keeps them, in the order they were in. Pure. */
export function mirrorOf(book: Fields, names: ProjectNames, before: readonly McpServerDef[], imported: Readonly<Record<string, string>> = {}): McpServerDef[] {
  const wasOf = (record: McpRecord) => before.find((d) => d.recordId !== undefined && successorOf(book, d.recordId) === record.id) ?? before.find((d) => d.name === record.def.name);
  const defs = runningOn(recordsOf(book), MCP_HERE).map((record) => {
    const was = wasOf(record);
    const ids = record.everyProject ? null : projectsHere(record, names);
    const importedFrom = imported[record.def.name] ?? was?.importedFrom;
    const def = asServerDef({
      ...record.def, recordId: record.id, ...(importedFrom ? { importedFrom } : {}),
      projectId: ids === null ? null : ids[0] ?? NO_PROJECT, ...(ids !== null && ids.length !== 1 ? { projectIds: ids } : {}),
    })!;
    return { def, place: was ? before.indexOf(was) : before.length };
  });
  return defs.map((d, i) => ({ ...d, i })).sort((a, b) => a.place - b.place || a.i - b.i).map(({ def }) => def);
}

export class McpAccountBook extends FieldBook {
  constructor(db: Persistence, private readonly ports: BookPorts, clock: () => number = Date.now) {
    super(db, MCP_BOOK_KEY, clock);
  }

  /** `given`: the projects off Kestrel Connect as a sync pass was given them. */
  async context(given?: readonly string[]): Promise<BookContext> {
    const [names, off] = await Promise.all([this.ports.names(), given ?? this.ports.keptOff()]);
    // Not known yet, while Kestrel starts: as last seen, so nothing is taken for switched back on.
    if (off === null) return { names, keptOff: new Set(strings(await this.db.getSetting(KEPT_OFF_KEY))) };
    return { names, keptOff: new Set(off.flatMap((id) => { const scope = names.scopeOf(id); return scope ? [scope] : []; })) };
  }

  async typedFor(source: Read = this.db): Promise<TypedFor> {
    return object(await source.getSetting(TYPED_KEY));
  }

  /** The record the values kept under each name are for, by server name. */
  async typedBy(source: Read = this.db): Promise<Readonly<Record<string, string>>> {
    return object(await source.getSetting(TYPED_BY_KEY));
  }

  /** Whether the list differs from what the book says runs here: an older Kestrel's change, a project added or removed. */
  async stale(): Promise<boolean> {
    const [raw, mirrored, book, off] = await Promise.all([this.db.getSetting(MCP_SERVERS_KEY), this.db.getSetting(MIRRORED_KEY), this.db.getSetting(MCP_BOOK_KEY), this.db.getSetting(KEPT_OFF_KEY)]);
    if ((raw ?? '[]') !== (mirrored ?? '[]')) return true;
    if (book === null) return false;
    const context = await this.context();
    if (JSON.stringify([...context.keptOff].sort()) !== (off ?? '[]')) return true;
    const list = strict(raw);
    if (JSON.stringify(mirrorOf(parseBook(book), context.names, list)) !== (raw ?? '[]')) return true;
    return [...(await switchedOnIn(this.db, forEvery(list)))].some(([, projects]) => projects !== null);
  }

  /**
   * One change: what an older Kestrel did to the list is taken in, `work` says which fields to set, and the list, the
   * switches and what typed values are for follow, all in one transaction.
   */
  async edit<T>(work: (book: Fields, now: number, context: BookContext, list: readonly McpServerDef[], tx: Persistence) => Edit<T> | Promise<Edit<T>>, off?: readonly string[]): Promise<T> {
    const context = await this.context(off);
    return this.change(async (_book, now, tx) => {
      const before = strictBook(await strictSetting(tx, MCP_BOOK_KEY));
      const { book, list, typed } = await this.takeIn(before, now, tx, context);
      const named = this.followNames(book, now, context.names);
      const settled = await this.followSwitches(await this.followKeptOff(named, now, tx, context), now, tx, context, list);
      const running = mirrorOf(settled, context.names, list);
      // `work` reads what typed values are for: a removal that arrived meanwhile is in it.
      await put(tx, TYPED_KEY, sorted(typed), '{}');
      const edit = await work(settled, now, context, running, tx);
      const next = withoutGone(Object.keys(edit.changes).length ? stampSet(settled, edit.changes, now) : settled);
      await this.follow(tx, next, context, list, { ...typed, ...edit.typedFor }, edit, before);
      return { book: sameFields(next, before) ? _book : next, answer: edit.answer };
    });
  }

  /**
   * Keeps what a pass of the sync worked out, laid under what was set here meanwhile (FieldBook.saveBook), and the list
   * and switches with it. A list this version cannot read is left as it is; the book still keeps what the account says.
   */
  override async saveBook(fields: Fields, read: Fields): Promise<void> {
    const context = await this.context();
    return this.serial(async () => {
      const saved = await this.db.transaction(async (tx) => {
        const latest = await this.book(tx);
        const since = keepFields(latest, (key, stamped) => !sameStamped(read[key], stamped));
        const next = withoutGone(Object.keys(since).length > 0 ? mergeFields([fields, since]) : fields);
        if (sameFields(next, latest)) return false;
        await tx.putSetting(MCP_BOOK_KEY, JSON.stringify(next));
        const before = await this.unchanged(tx);
        if (before) {
          const typed = await this.typedStill(tx, next, before);
          await this.follow(tx, next, context, before, typed, await this.keepText(next, context, before));
        }
        return true;
      });
      if (saved) this.told(false);
    });
  }

  /**
   * What typed values are for, less those whose record is gone. Read against the book before a change made here, which
   * may give a server a new record on purpose (`keepHere`), and against the one that arrived from other computers.
   */
  private async typedStill(tx: Read, book: Fields, list: readonly McpServerDef[]): Promise<TypedFor> {
    const [typed, by] = await Promise.all([this.typedFor(tx), tx.getSetting(TYPED_BY_KEY).then(object)]);
    const records = recordsOf(book);
    const nowOf = (id: string) => { const now = successorOf(book, id); return records.find((r) => r.id === now); };
    const gone = (name: string): boolean => {
      const id = by[name] ?? list.find((d) => d.name === name)?.recordId;
      if (id === undefined) return false;
      // Under another name now: its values move along (`moveValues`).
      return !nowOf(id);
    };
    const names = new Set([...Object.keys(typed), ...list.map((d) => d.name)]);
    return { ...typed, ...Object.fromEntries([...names].filter(gone).map((name) => [name, NOT_FIT])) };
  }

  /**
   * Shared text that became each computer's own in a change from another computer. An older Kestrel saves that with
   * nothing for any computer but its own: this one goes on with the text it had, as its own, until it is given another
   * or it is cleared. Only for the program or address the text was for, and only where nothing is kept for the server:
   * what is kept is for the server with that text in it.
   */
  private async keepText(next: Fields, context: BookContext, before: readonly McpServerDef[]): Promise<Pick<Edit<unknown>, 'typedFor' | 'typedBy'>> {
    const texts = mirrorOf(next, context.names, before).flatMap((def) => {
      const was = before.find((d) => d.name === def.name && d.recordId !== undefined && successorOf(next, d.recordId) === def.recordId);
      if (!was || launchOf(was) !== launchOf(def)) return [];
      const values = Object.fromEntries(ownSlots(def).flatMap(({ slot, stored }) => {
        const text = valueSlots(was).find((s) => s.slot === slot && !s.value.secret)?.value.value;
        return text ? [[stored, text] as const] : [];
      }));
      return Object.keys(values).length ? [{ def, values }] : [];
    });
    if (!texts.length) return {};
    const all = await this.ports.secrets.read();
    const mine = texts.filter(({ def }) => !Object.keys(all[def.name] ?? {}).length);
    if (!mine.length) return {};
    await this.ports.secrets.write({ ...all, ...Object.fromEntries(mine.map(({ def, values }) => [def.name, values])) });
    return { typedFor: Object.fromEntries(mine.map(({ def }) => [def.name, destinationOf(def)])), typedBy: Object.fromEntries(mine.map(({ def }) => [def.name, def.recordId!])) };
  }

  /** The list, when it is as this Kestrel wrote it and reads whole; null otherwise (the next change takes it in). */
  private async unchanged(tx: Read): Promise<McpServerDef[] | null> {
    const [raw, mirrored] = await Promise.all([tx.getSetting(MCP_SERVERS_KEY), tx.getSetting(MIRRORED_KEY)]);
    if ((raw ?? '[]') !== (mirrored ?? '[]')) return null;
    try { return strict(raw); } catch { return null; }
  }

  /** What an older Kestrel (or the list from before the book) has that the book does not, for this computer alone. */
  private async takeIn(book: Fields, now: number, tx: Persistence, context: BookContext): Promise<{ book: Fields; list: McpServerDef[]; typed: TypedFor }> {
    const [raw, mirrored] = [await strictSetting(tx, MCP_SERVERS_KEY), await strictSetting(tx, MIRRORED_KEY)];
    const list = strict(raw);
    const typed = await this.typedStill(tx, book, list);
    if ((raw ?? '[]') === (mirrored ?? '[]')) return { book, list, typed };
    const seen = strict(mirrored);
    let next = book;
    const typedHere: Record<string, string> = { ...typed };
    const secrets = await this.ports.secrets.read();
    // A record removed or combined meanwhile still names what the list's entry is.
    const recordOf = (def: McpServerDef) => {
      const id = seen.find((d) => d.name === def.name)?.recordId;
      return id === undefined ? undefined : recordsOf(next).find((r) => r.id === successorOf(next, id));
    };
    for (const def of seen) {
      if (list.some((d) => d.name === def.name)) continue;
      const record = recordOf(def);
      if (record) next = stampSet(next, offHere(record), now);
    }
    for (const def of list) {
      const was = seen.find((d) => d.name === def.name);
      if (was && asOlder(was) === asOlder(def)) continue;
      const kept = keptFromOlder(was && was.projectId === def.projectId && was.projectIds ? { ...def, projectIds: was.projectIds } : def, was);
      const changes = ownCopy(next, recordOf(def), withTemplates(kept, secrets[def.name] ?? {}), now, context);
      next = stampSet(next, changes, now);
      typedHere[def.name] = destinationOf(def);
    }
    return { book: next, list, typed: typedHere };
  }

  /**
   * A project the book has under this computer's own id though the account knows it by its repository: a folder that got
   * a remote since, or one taken in before its repository was known. It gets the account's name, or no other computer
   * would know the project. Only the computer whose id it is can tell.
   */
  private followNames(book: Fields, now: number, names: ProjectNames): Fields {
    let next = book;
    for (const record of recordsOf(book)) {
      const projects = [...new Set(record.projects.map((scope) => (isAwayProjectId(scope) ? scope : names.scopeOf(scope) ?? scope)))];
      if (record.everyProject || projects.every((scope) => record.projects.includes(scope))) continue;
      next = stampSet(next, projectChanges(next, record.id, false, projects), now);
    }
    return next;
  }

  /**
   * A project switched off Kestrel Connect since the last look: a server for it that runs here becomes this computer's
   * own copy, never sent again, and the account's goes on without this computer, or goes when nobody else runs it. One
   * switched back on: a copy kept here only for it is the account's again.
   */
  private async followKeptOff(book: Fields, now: number, tx: Persistence, { keptOff }: BookContext): Promise<Fields> {
    const before = new Set(strings(await tx.getSetting(KEPT_OFF_KEY)));
    const newly = new Set([...keptOff].filter((scope) => !before.has(scope)));
    if (!newly.size && [...before].every((scope) => keptOff.has(scope))) return book;
    await tx.putSetting(KEPT_OFF_KEY, JSON.stringify([...keptOff].sort()));
    let next = book;
    for (const record of recordsOf(book)) {
      if (record.local) {
        if (staysHere(record, keptOff) === null) next = stampSet(next, shareAgain(record, record, now), now);
        continue;
      }
      if (record.everyProject || !record.projects.some((scope) => newly.has(scope)) || !runsOn(record, MCP_HERE)) continue;
      next = stampSet(next, keepHere(record, record.def, record.everyProject, record.projects, now), now);
    }
    return next;
  }

  /**
   * A server for every project that is switched off by default here, as each computer could have it before the server
   * itself said which computers run it: this computer is not chosen for it, or it is for the projects that had it on.
   * An older Kestrel opened over this folder can still switch one off, so this is looked at every time.
   */
  private async followSwitches(book: Fields, now: number, tx: Persistence, context: BookContext, list: readonly McpServerDef[]): Promise<Fields> {
    const running = mirrorOf(book, context.names, list);
    // One not in the list yet gets its switches when it is written (`follow`).
    const before = new Set(forEvery(list));
    const off = await switchedOnIn(tx, forEvery(running).filter((name) => before.has(name)));
    let next = book;
    for (const [name, projects] of off) {
      if (projects === null) continue;
      const def = running.find((d) => d.name === name)!;
      const record = recordsOf(next).find((r) => r.id === def.recordId);
      if (!record) continue;
      const here = projects.filter((id) => context.names.scopeOf(id) !== null);
      next = stampSet(next, here.length ? ownCopy(next, record, { ...def, projectId: here[0]!, projectIds: here }, now, context) : notHere(next, record), now);
    }
    return next;
  }

  /**
   * The list, the switches and what typed values are for, after the book became `next`. `list`: the list before; `was`:
   * the book before, for a change made here.
   */
  private async follow(tx: Persistence, next: Fields, context: BookContext, list: readonly McpServerDef[], typed: TypedFor, edit: Pick<Edit<unknown>, 'typedFor' | 'typedBy' | 'switches' | 'imported'> = {}, was: Fields | null = null): Promise<void> {
    const own = edit.switches;
    const defs = mirrorOf(next, context.names, list, edit.imported);
    const live = new Set(recordsOf(next).map((r) => r.def.name));
    const names = new Set(defs.map((d) => d.name));
    /** Servers of the list whose record now has another name. */
    const renamed = defs.flatMap((d) => {
      const was = names.has(d.name) && !list.some((b) => b.name === d.name) ? list.find((b) => b.recordId !== undefined && successorOf(next, b.recordId) === d.recordId) : undefined;
      return was ? [{ from: was, to: d }] : [];
    });
    const by = object(await tx.getSetting(TYPED_BY_KEY));
    const values = await this.moveValues(next, list, typed, by, edit);
    const newNameOf = new Map(renamed.map(({ from, to }) => [from.name, to.name]));
    const owners = this.ownersAfter(next, defs, list, { ...by, ...values.by, ...edit.typedBy }, was);

    const typedFor: Record<string, string> = {};
    for (const [name, destination] of Object.entries(typed)) if (live.has(name) && !values.from.has(name)) typedFor[name] = destination;
    // Values kept for a server until now were for what it was: a definition from another computer does not take them along.
    for (const def of list) if (!(def.name in typed) && live.has(def.name)) typedFor[def.name] = destinationOf(def);
    for (const name of owners.gone) if (name in typedFor && !values.from.has(name)) typedFor[name] = NOT_FIT;
    // What is left under the old name was copied to the new one: another server of the old name has no use for it.
    for (const name of values.from) if (names.has(name)) typedFor[name] = NOT_FIT;
    Object.assign(typedFor, values.marks);
    // New here, with nothing typed for it: values left under the name by another server are not its.
    for (const def of defs) typedFor[def.name] ??= '';
    Object.assign(typedFor, Object.fromEntries(Object.entries(edit.typedFor ?? {}).filter(([name]) => live.has(name))));
    const every = (all: readonly McpServerDef[], name: string) => all.some((d) => d.name === name && d.projectId === null);
    for (const { from, to } of renamed) if (from.projectId === null && to.projectId === null) await renameServerSwitches(tx, from.name, to.name);
    if (own) await own.run(tx, new Set(list.map((d) => d.name)));
    for (const def of defs) {
      const from = renamed.find(({ to }) => to.name === def.name)?.from;
      if (def.projectId === null && !every(list, def.name) && from?.projectId !== null && own?.name !== def.name) await switchServerEverywhere(tx, def.name, true);
    }
    for (const def of list) {
      if (def.projectId === null && !every(defs, def.name) && !(newNameOf.has(def.name) && every(defs, newNameOf.get(def.name)!))) await switchServerEverywhere(tx, def.name, false);
    }

    const raw = JSON.stringify(defs);
    await put(tx, MCP_SERVERS_KEY, raw, '[]');
    await put(tx, MIRRORED_KEY, raw, '[]');
    await put(tx, TYPED_KEY, sorted(typedFor), '{}');
    await put(tx, TYPED_BY_KEY, sorted(Object.fromEntries(Object.keys(typedFor).flatMap((name) => { const id = owners.of(name); return id === undefined ? [] : [[name, id]]; }))), '{}');
  }

  /**
   * Values go along with the server they are for when its record has another name now, wherever it was renamed. Where the
   * new name has values of another server (one switched off here, which the computer that renamed this one cannot know
   * of), neither set is lost: these are set aside under the record (`asideOf`), and go to the name once it is free.
   */
  private async moveValues(next: Fields, list: readonly McpServerDef[], typed: TypedFor, by: Readonly<Record<string, string>>, edit: Pick<Edit<unknown>, 'typedFor' | 'typedBy'>): Promise<{ marks: Record<string, string>; by: Record<string, string>; from: Set<string> }> {
    const records = recordsOf(next);
    const recordNow = (id: string) => { const now = successorOf(next, id); return records.find((r) => r.id === now); };
    const ids = { ...Object.fromEntries(list.flatMap((d) => (d.recordId === undefined ? [] : [[d.name, d.recordId]]))), ...by };
    const markOf = (name: string): string => { const def = list.find((d) => d.name === name); return typed[name] ?? (def ? destinationOf(def) : ''); };
    const renamed = Object.entries(ids).flatMap(([name, id]) => { const record = recordNow(id); return record && record.def.name !== name ? [{ at: name, record, mark: markOf(name) }] : []; });
    const aside = Object.keys(typed).filter(isAside).flatMap((at) => { const record = recordNow(at.slice(1)); return record ? [{ at, record, mark: typed[at]! }] : []; });
    const moved = { marks: {} as Record<string, string>, by: {} as Record<string, string>, from: new Set(renamed.map(({ at }) => at)) };
    if (!renamed.length && !aside.length) return moved;

    const all = await this.ports.secrets.read();
    const has = (name: string): boolean => Object.keys(all[name] ?? {}).length > 0;
    const owners = { ...ids, ...edit.typedBy };
    const isFree = (name: string): boolean => moved.marks[name] === undefined && edit.typedFor?.[name] === undefined && !(has(name) && ownerOf(next, owners, name));
    const written: McpSecrets = {};
    for (const { at, record, mark } of [...renamed, ...aside]) {
      const free = isFree(record.def.name);
      if (!free && !has(at)) continue;
      const to = free ? record.def.name : asideOf(record.id);
      moved.marks[to] = mark;
      if (free) moved.by[to] = record.id;
      if (has(at) && to !== at) written[to] = all[at]!;
    }
    if (Object.keys(written).length) await this.ports.secrets.write({ ...all, ...written });
    return moved;
  }

  /**
   * Whose the values kept under each name are after a change. They stay their server's while there is one, switched off
   * here too. They go along when a change made here gives the server that ran a record of its own in its place
   * (`keepHere`, `ownCopy`), and are for nothing (`gone`) when it was removed.
   */
  private ownersAfter(next: Fields, defs: readonly McpServerDef[], list: readonly McpServerDef[], by: Readonly<Record<string, string>>, was: Fields | null): { of(name: string): string | undefined; gone: string[] } {
    const records = recordsOf(next);
    const had = was && new Set(recordsOf(was).map((r) => r.id));
    const inItsPlace = (name: string, owner: McpRecord | null): string | undefined => {
      const running = defs.find((d) => d.name === name)?.recordId;
      if (!had || running === undefined || had.has(running) || (owner && runsOn(owner, MCP_HERE))) return undefined;
      const ran = list.find((d) => d.name === name);
      return ran && (ran.recordId === undefined || !areAnothers(was, by, name, [ran.recordId])) ? running : undefined;
    };
    const of = (name: string): string | undefined => {
      const owner = ownerOf(next, by, name);
      return inItsPlace(name, owner) ?? owner?.id ?? defs.find((d) => d.name === name)?.recordId ?? (records.find((r) => r.def.name === name && !r.local) ?? records.find((r) => r.def.name === name))?.id;
    };
    return { of, gone: was ? Object.keys(by).filter((name) => !ownerOf(next, by, name) && inItsPlace(name, null) === undefined) : [] };
  }

  /**
   * The names whose typed values are kept: the list's, and those of a server that does not run here now whose values
   * were typed for it. Strict: a list that cannot be read is a refusal.
   */
  async liveNames(): Promise<Set<string>> {
    const [list, book, typed] = await Promise.all([strictSetting(this.db, MCP_SERVERS_KEY), strictSetting(this.db, MCP_BOOK_KEY), strictSetting(this.db, TYPED_KEY)]);
    const typedFor = object(typed);
    return new Set([...strict(list).map((d) => d.name), ...recordsOf(strictBook(book)).map((r) => r.def.name).filter((name) => typedFor[name] !== undefined), ...Object.keys(typedFor).filter(isAside)]);
  }
}

/** What a server runs or reaches, without its values. */
const launchOf = (def: McpServerDef): string => JSON.stringify([def.kind, def.command ?? null, def.args ?? [], def.url ?? null]);

/** The servers for every project, by name. */
const forEvery = (list: readonly McpServerDef[]): string[] => list.filter((d) => d.projectId === null).map((d) => d.name);

const sorted = (all: Readonly<Record<string, string>>): string => JSON.stringify(Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1))));

/** Written only when it differs; `none`: what nothing stored means. */
async function put(tx: Persistence, key: string, value: string, none: string): Promise<void> {
  if ((await tx.getSetting(key) ?? none) !== value) await tx.putSetting(key, value);
}

/** Templates of the shared shape saved before they were shared: their text goes into the definition. */
function withTemplates(def: McpServerDef, stored: Readonly<Record<string, string>>): McpServerDef {
  const texts = new Map(valueSlots(def).flatMap(({ value, slot }) => {
    if (!value.vaultTemplate || value.template) return [];
    try {
      const held = JSON.parse(stored[templateSlotOf(slot)] ?? 'null') as { account?: unknown; template?: unknown } | null;
      return typeof held?.account === 'string' && typeof held.template === 'string' && sharedTemplate(held.template) ? [[value, { account: held.account, text: held.template }] as const] : [];
    } catch { return []; }
  }));
  const fill = (list: McpServerDef['env']) => list.map((value) => (texts.has(value) ? { ...value, template: texts.get(value)! } : value));
  return texts.size ? { ...def, env: fill(def.env), headers: fill(def.headers) } : def;
}

/** A definition an older Kestrel sent back, with the marks of its values it does not know left as they were. */
export function keptFromOlder(def: McpServerDef, was: Pick<McpServerDef, 'env' | 'headers'> | undefined): McpServerDef {
  const kept = (list: McpServerDef['env'], before: McpServerDef['env'] = []) => list.map((value) => {
    const old = before.find((v) => v.key === value.key);
    if (value.vaultId) return old?.scheme && old.vaultId === value.vaultId ? { ...value, scheme: old.scheme } : value;
    return isOwnValue(value) && old && isOwnValue(old) && old.plain ? { ...value, plain: true as const } : value;
  });
  return { ...def, env: kept(def.env, was?.env), headers: kept(def.headers, was?.headers) };
}

/** Whether this computer is the only one the record runs on. */
export const onlyHere = (record: McpRecord): boolean => !record.everyComputer && record.computers.every((m) => m === MCP_HERE);

/** The record no longer runs here; gone when no other computer runs it. */
export const offHere = (record: McpRecord): McpChange => (onlyHere(record) ? goneChange(record.id) : offChanges(record, MCP_HERE));

/** The record no longer runs here, and stays in the list when no other computer runs it either. */
export const notHere = (book: Fields, record: McpRecord): McpChange => (onlyHere(record) ? computerChanges(book, record.id, record.def.kind, false, []) : offChanges(record, MCP_HERE));

/** This computer's own copy, kept here, in place of the account's record: that one goes on for the others, or goes. */
export function keepHere(record: McpRecord, def: McpRecord['def'], everyProject: boolean, projects: readonly string[], now: number): McpChange {
  const id = newRecordId(now, randomUUID());
  return {
    ...newRecord({ id, def, everyProject, projects: [...projects], everyComputer: false, computers: [MCP_HERE], local: true }),
    ...(onlyHere(record) ? goneChange(record.id, id) : offChanges(record, MCP_HERE)),
  };
}

/**
 * A server kept here that the account may have now: a new record, never the old one, whose cleared fields still name the
 * projects off Kestrel Connect it was for.
 */
export function shareAgain(record: McpRecord, next: Pick<McpRecord, 'def' | 'everyProject' | 'projects' | 'everyComputer' | 'computers'>, now: number): McpChange {
  const id = newRecordId(now, randomUUID());
  return { ...newRecord({ id, def: next.def, everyProject: next.everyProject, projects: next.projects, everyComputer: next.everyComputer, computers: next.computers, local: false }), ...goneChange(record.id, id) };
}

/** A definition for this computer alone: the record's own when only this computer runs it, else one of its own beside it. */
export function ownCopy(book: Fields, record: McpRecord | undefined, def: McpServerDef, now: number, { names, keptOff }: BookContext): McpChange {
  const ids = def.projectId === null ? [] : (def.projectIds ?? [def.projectId]).filter((id) => id !== NO_PROJECT);
  // A project gone from this computer is kept by the id it had: it is not every project.
  const here = ids.map((id) => names.scopeOf(id) ?? id);
  const elsewhere = record && def.projectId !== null ? record.projects.filter((scope) => projectsHere({ projects: [scope] }, names).length === 0) : [];
  const everyProject = def.projectId === null;
  const projects = [...new Set([...here, ...elsewhere])];
  const next = { def: definitionOf(def), everyProject, projects };
  const local = staysHere(next, keptOff) !== null;
  if (record && onlyHere(record) && record.local === local) {
    return {
      [recordField(record.id, 'def')]: next.def as unknown as FieldValue,
      ...projectChanges(book, record.id, everyProject, projects),
      ...computerChanges(book, record.id, def.kind, false, [MCP_HERE]),
    };
  }
  const id = newRecordId(now, randomUUID());
  return {
    ...newRecord({ id, ...next, everyComputer: false, computers: [MCP_HERE], local }),
    ...(record ? (onlyHere(record) ? goneChange(record.id, id) : offChanges(record, MCP_HERE)) : {}),
  };
}
