// The folders the user made by hand in the Artifacts library (docs/designs/kestrel-artifacts.md, section 21, "Folders made
// by hand"). A folder is otherwise only a `/` prefix of artifact names; one made with New folder is remembered here, so it
// stays with nothing in it, on every computer of the account, until the user removes it. One book of stamped fields
// (field-book.ts), carried by connect/link/artifact-folders-sync.ts as the followups' is.
//
// A field is one folder, `f|<id>`, kept through every rename and removal wherever it is made. Its value names its owner and
// its path and says whether it is still kept: a removal keeps the owner, so what is kept off Kestrel Connect is known for a
// removal too and stays on this computer. Two folders may have one path (made on two computers at once, or one renamed
// onto the other): they show as one and change together, and each stays whose it is. Two spellings of one name are two
// folders, as they are for the files in them; New folder refuses to make the second.
//
// - The computer a folder was made on notes it as its own (`own`; the notes never travel). Its own folders of one owner are
//   a series: an id is `<series>.<round>.<folder>`. When the owner is kept off after the account was given any, they go on
//   here in the next round, and `w|<series>` says that every round below is withdrawn. It names nothing, it counts whatever
//   a copy's stamp, so a computer that renames its copy before it has heard brings nothing back, and there is one for each
//   computer and owner, however often sharing is turned on and off.
// - A removal is told as long as any copy may be about, so it is never left out of a record to make room. Instead a
//   computer whose own removals add up starts a next round for what is left, and the one mark stands for all of them.
// - A name another computer gave a part of an own folder's path is the account's; the one given here is noted beside it
//   (`names`). Another account finds the folders made here under those names, and nothing else (`useAccount`), each
//   stamped with when that name was given here (`named`), not with what an account's other computers did to it since:
//   so a rename made on one account never outdates the name the folder has on another.
// - A series is one account's: on another account the folders made here go on in a series of that account's own, and the
//   one they had is kept aside for the way back. So a withdrawal on one account names nothing of another's.
import { createHash, randomUUID } from 'node:crypto';
import { artifactFolderProblem, scopeKey, scopeOfKey, type ArtifactScope } from '@kestrel/agent-contract/artifacts';
import { keyShapeIn } from '@kestrel/agent-contract/connect';
import { asFields, later, MAX_FIELDS, sameStamped, stampSet, type Fields, type FieldValue, type Stamped } from '@kestrel/agent-contract/sidebar';
import { FieldBook, type FieldBookDb } from '../field-book.ts';

const ARTIFACT_FOLDERS_KEY = 'artifact-folders.book';
/** A digest of the account the book was last shared with. */
const ARTIFACT_FOLDERS_ACCOUNT_KEY = 'artifact-folders.account';
/** This computer's own series on each account it has shared with, by that digest: never sent anywhere. */
const ARTIFACT_FOLDERS_SERIES_KEY = 'artifact-folders.series';
/** Folders made by hand an account may have at once. */
export const MADE_FOLDERS_MAX = 500;
/** Removals of its own folders a computer lets every record carry before it folds them into a withdrawal. */
const REMOVED_CARRIED = 500;
/** A removal is not counted for this long, so that its Undo works wherever it was made; */
const REMOVED_SETTLES_MS = 60 * 60 * 1000;
/** unless there are this many, however new. */
const REMOVED_MOST = 5_000;

/** One folder made by hand: its path and whose it is. */
export interface MadeFolder {
  scope: ArtifactScope;
  path: string;
}

/** A folder as the book holds it. */
export interface FolderEntry extends MadeFolder {
  id: string;
  kept: boolean;
  /** The removal it went in, which its Undo names. */
  gone?: string;
  /** Made on this computer. The rest are notes on such a folder. */
  own?: true;
  /** The account has been given it. */
  sent?: true;
  /** What each part of its path is called here, where that differs from the path; null for a part this computer never named. */
  names?: readonly (string | null)[];
  /** When it was last named on this computer: made here, or renamed here. */
  named?: number;
  /** Brought from another account by the names given here, and this account's copy of it not met yet. */
  brought?: true;
}

/** What a computer knows of the account when it sends or takes folders. Owners it did not look at are in neither set. */
export interface FolderExchange {
  /** Its book as the pass began. */
  book: Fields;
  /** Scope keys whose folders may leave this computer, and those kept off Kestrel Connect here. */
  shared: ReadonlySet<string>;
  keptOff: ReadonlySet<string>;
}

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const ID = new RegExp(`^(${UUID})\\.(0|[1-9][0-9]{0,8})\\.(${UUID})$`);
const SERIES = new RegExp(`^w\\|(${UUID})$`);
const GONE = new RegExp(`^${UUID}$`);
const folderField = (id: string): string => `f|${id}`;
const seriesField = (series: string): string => `w|${series}`;

/** A folder's id in its parts; null when it is not one. */
function idParts(id: string): { series: string; round: number; folder: string } | null {
  const match = ID.exec(id);
  return match && { series: match[1]!, round: Number(match[2]), folder: match[3]! };
}

/** A series: the rounds of it that are withdrawn, and on the computer it belongs to, whose folders it is of. */
interface Series {
  below: number;
  scope?: string;
}

function seriesOf(field: string, value: FieldValue | undefined): Series | null {
  if (!SERIES.test(field) || typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { below, scope } = value as Record<string, unknown>;
  if (typeof below !== 'number' || !Number.isSafeInteger(below) || below < 0) return null;
  return { below, ...(typeof scope === 'string' && scopeOfKey(scope) ? { scope } : {}) };
}

/** Whether a folder of this id has been withdrawn, by what `book` knows. */
function isWithdrawn(id: string, book: Fields): boolean {
  const parts = idParts(id);
  const field = parts && seriesField(parts.series);
  const series = field ? seriesOf(field, book[field]?.[1]) : null;
  return !!parts && !!series && parts.round < series.below;
}

/** This computer's own series of an owner. */
function ownSeries(book: Fields, scope: string): { id: string; below: number } | null {
  for (const [field, [, value]] of Object.entries(book)) {
    const series = seriesOf(field, value);
    if (series?.scope === scope) return { id: field.slice(2), below: series.below };
  }
  return null;
}

function entryOf(field: string, value: FieldValue): FolderEntry | null {
  const id = field.startsWith('f|') ? field.slice(2) : '';
  if (!idParts(id) || typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { scope: owner, path, kept, gone, own, sent, names, named: givenAt, brought } = value as Record<string, unknown>;
  if (typeof owner !== 'string' || typeof path !== 'string' || typeof kept !== 'boolean') return null;
  const scope = scopeOfKey(owner);
  if (!scope || artifactFolderProblem(path)) return null;
  const named = Array.isArray(names) && names.length === path.split('/').length && names.every((n) => n === null || typeof n === 'string');
  return {
    id, scope, path, kept,
    ...(typeof gone === 'string' && GONE.test(gone) ? { gone } : {}),
    ...(own === true ? { own, ...(sent === true ? { sent } : {}), ...(named ? { names: names as (string | null)[] } : {}), ...(typeof givenAt === 'number' && Number.isFinite(givenAt) ? { named: givenAt } : {}), ...(brought === true ? { brought } : {}) } : {}),
  };
}

const valueOf = ({ id: _id, scope, ...entry }: FolderEntry): FieldValue => ({ ...entry, scope: scopeKey(scope) });
/** A folder as the account has it: without this computer's notes. */
const travelling = ({ id, scope, path, kept, gone }: FolderEntry): FieldValue => valueOf({ id, scope, path, kept, ...(gone ? { gone } : {}) });

/** Every folder of the book that is not withdrawn, removed ones too, each with its stamp. */
const entriesOf = (book: Fields): { entry: FolderEntry; at: number }[] =>
  Object.entries(book).flatMap(([field, [at, value]]) => {
    const entry = entryOf(field, value);
    return entry && !isWithdrawn(entry.id, book) ? [{ entry, at }] : [];
  });

/** Every folder kept, by path; two with one path are both here. */
export const foldersIn = (book: Fields): FolderEntry[] =>
  entriesOf(book).map(({ entry }) => entry).filter((f) => f.kept).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

const samePlace = (f: MadeFolder): string => JSON.stringify([scopeKey(f.scope), f.path]);
const oncePerPlace = <T extends MadeFolder>(folders: readonly T[]): T[] => [...new Map([...folders].reverse().map((f) => [samePlace(f), f])).values()].reverse();

/** The folders a book shows: one per owner and path. */
export const foldersOf = (book: Fields): MadeFolder[] => oncePerPlace(foldersIn(book)).map(({ scope, path }) => ({ scope, path }));

/** The folders that went in one removal and have not come back since. */
export const foldersGone = (book: Fields, gone: string): FolderEntry[] => entriesOf(book).map(({ entry }) => entry).filter((f) => !f.kept && f.gone === gone);

const put = (book: Fields, entries: readonly FolderEntry[], now: number): Fields =>
  entries.length ? stampSet(book, Object.fromEntries(entries.map((f) => [folderField(f.id), valueOf(f)])), now) : book;

/** What each part of an own folder's path is called here. */
const namesOf = (folder: FolderEntry): readonly (string | null)[] => folder.names ?? folder.path.split('/');

/** An own folder at a path whose parts are called `names` here. */
function called({ names: _names, ...folder }: FolderEntry, path: string, names: readonly (string | null)[]): FolderEntry {
  const parts = path.split('/');
  return { ...folder, path, ...(names.every((name, i) => name === parts[i]) ? {} : { names }) };
}

/**
 * What the folders a new one is made in are called here: by the own folders there, and null where none says. New folder
 * types only the last part of a path; a parent only files make may have come with them from another computer.
 */
function parentNames(path: string, folders: readonly FolderEntry[]): (string | null)[] {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, i) => {
    const above = parts.slice(0, i + 1).join('/');
    return folders.filter((f) => f.own && (f.path === above || f.path.startsWith(`${above}/`))).map((f) => namesOf(f)[i]!).find((name) => name !== null) ?? null;
  });
}

/** The book with a new folder of this computer's. */
export function withFolder(book: Fields, { scope, path }: MadeFolder, now: number): Fields {
  const owner = scopeKey(scope);
  const series = ownSeries(book, owner) ?? { id: randomUUID(), below: 0 };
  const base = book[seriesField(series.id)] ? book : { ...book, [seriesField(series.id)]: [now, { below: 0, scope: owner }] as Stamped };
  const made: FolderEntry = { id: `${series.id}.${series.below}.${randomUUID()}`, scope, path, kept: true, own: true, named: now };
  return put(base, [called(made, path, [...parentNames(path, foldersIn(book)), path.split('/').pop()!])], now);
}

/** The book with these folders at new paths: only the part that changed is named here now, and a part that never was stays so. */
export const withFoldersMoved = (book: Fields, moves: readonly { folder: FolderEntry; path: string }[], now: number): Fields =>
  put(book, moves.map(({ folder, path }) => {
    if (!folder.own) return { ...folder, path };
    const [before, after] = [folder.path.split('/'), path.split('/')];
    const was = namesOf(folder);
    const names = was.map((name, i) => (name === null || before[i] === after[i] ? name : after[i]!));
    // Named here now only if a part this computer named changed: renaming a folder above it that it never named names nothing here.
    return called(names.some((name, i) => name !== was[i]) ? { ...folder, named: now } : folder, path, names);
  }), now);

/** The book with these folders removed, in the removal `gone`. */
export const withoutFolders = (book: Fields, folders: readonly FolderEntry[], gone: string, now: number): Fields => put(book, folders.map((f) => ({ ...f, kept: false, gone })), now);

/** The book with these folders back as they were. */
export const withFoldersBack = (book: Fields, folders: readonly FolderEntry[], now: number): Fields => put(book, folders.map(({ gone: _gone, ...f }) => ({ ...f, kept: true })), now);

/** The owners the book names, whether their folders are still kept or not. */
export const scopesIn = (book: Fields): ArtifactScope[] =>
  [...new Set(entriesOf(book).map(({ entry }) => scopeKey(entry.scope)))].map((key) => scopeOfKey(key)!);

/**
 * What leaves this computer: every withdrawal, and only folders of owners known to be shared, no path of which has a
 * key shape. An own folder goes only once it is noted as sent, so it can always be withdrawn. A reader keeps only
 * `MAX_FIELDS` of a record (arrangement.ts), so this keeps to it: a withdrawal goes first, then a removal, as a stale
 * copy would bring back what neither speaks of; a folder still kept that finds no room is only not told again.
 */
export function foldersTravelling(book: Fields, { shared }: Pick<FolderExchange, 'shared'>): Fields {
  const withdrawals = Object.entries(book).flatMap(([field, [at, value]]): [string, Stamped][] => {
    const series = seriesOf(field, value);
    return series?.below ? [[field, [at, { below: series.below }]]] : [];
  });
  const newest = entriesOf(book)
    .filter(({ entry }) => shared.has(scopeKey(entry.scope)) && keyShapeIn(entry.path) === null && (!entry.own || entry.sent))
    .sort((a, b) => b.at - a.at);
  const folders = [...newest.filter(({ entry }) => !entry.kept), ...newest.filter(({ entry }) => entry.kept)].slice(0, Math.max(0, MAX_FIELDS - withdrawals.length));
  return Object.fromEntries([...withdrawals, ...folders.map(({ entry, at }): [string, Stamped] => [folderField(entry.id), [at, travelling(entry)]])]);
}

/**
 * What this computer takes from the account: withdrawals, and well-formed folders nobody withdrew. A change to one of
 * its own keeps the notes on it, and what it is called here where another computer gave it a new name.
 */
export function foldersArriving(fields: Fields, { book }: Pick<FolderExchange, 'book'>): Fields {
  const withdrawals = Object.entries(fields).flatMap(([field, [at, value]]): [string, Stamped][] => {
    const arrived = seriesOf(field, value);
    if (!arrived?.below) return [];
    const held = book[field];
    const known = seriesOf(field, held?.[1]);
    if (held && known && known.below >= arrived.below) return [];
    return [[field, [Math.max(at, (held?.[0] ?? 0) + 1), { below: arrived.below, ...(known?.scope ? { scope: known.scope } : {}) }]]];
  });
  const known = { ...book, ...Object.fromEntries(withdrawals) };
  const folders = Object.entries(fields).flatMap(([field, [at, value]]): [string, Stamped][] => {
    const entry = entryOf(field, value);
    if (!entry || isWithdrawn(entry.id, known)) return [];
    const arrived: Stamped = [at, travelling(entry)];
    const held = book[field];
    const own = held ? entryOf(field, held[1]) : null;
    if (!held || !own?.own) return [[field, arrived]];
    const mine: Stamped = [held[0], travelling(own)];
    const tied = held[0] === at;
    // On the same moment the larger stands, as for every field. Only a folder just brought from another account gives
    // way to the account's copy when they differ: nothing was named here since, and a folder made inside one this
    // computer never named was brought by its own name alone (`foldersMadeHere`).
    if (later(mine, arrived) === mine && !(tied && own.brought && !sameStamped(mine, arrived))) {
      // Its own copy come back says that the account has it, which a switch of accounts forgets. It is met now.
      const { brought, ...met } = own;
      return own.sent && !brought ? [] : [[field, [held[0] + 1, valueOf({ ...met, sent: true })]]];
    }
    const { gone } = entry;
    const names = namesOf(own);
    const depth = entry.path.split('/').length;
    // A rename keeps a folder's depth. Were it to change, only the folder's own name could still be told.
    const kept = names.length === depth ? names : [...Array<null>(depth - 1).fill(null), names[names.length - 1]!];
    const given = own.named === undefined ? {} : { named: own.named };
    // A moment later when tied: the copy held here carries this computer's notes, which must not outvote the one that stands.
    return [[field, [tied ? at + 1 : at, valueOf(called({ id: entry.id, scope: entry.scope, path: entry.path, kept: entry.kept, ...(gone ? { gone } : {}), own: true, sent: true, ...given }, entry.path, kept))]]];
  });
  return Object.fromEntries([...withdrawals, ...folders]);
}

/**
 * The book before it is shared: nothing withdrawn is left in it, an own folder is noted as sent before it is, and the own
 * folders of an owner kept off after any was sent go on in the next round, to be shared again as any others. `fold`: so
 * do those of a series with removals once this computer's add up, which its mark then stands for. Only with the
 * account's changes just merged, as one made to a folder of an earlier round is lost.
 */
export function foldersSettled(book: Fields, { shared, keptOff }: Pick<FolderExchange, 'shared' | 'keptOff'>, now: number, fold = false): Fields {
  const all = Object.entries(book).flatMap(([field, [at, value]]) => {
    const entry = entryOf(field, value);
    return entry ? [{ field, at, entry }] : [];
  });
  const seriesIn = (items: typeof all) => items.map(({ entry }) => idParts(entry.id)!.series);
  const ownSent = all.filter(({ entry }) => entry.own && entry.sent);
  const removed = ownSent.filter(({ entry }) => !entry.kept && shared.has(scopeKey(entry.scope)));
  const addsUp = removed.length > REMOVED_MOST || removed.filter(({ at }) => at < now - REMOVED_SETTLES_MS).length > REMOVED_CARRIED;
  const takenBack = new Set([...seriesIn(ownSent.filter(({ entry }) => keptOff.has(scopeKey(entry.scope)))), ...(fold && addsUp ? seriesIn(removed) : [])]);
  const next: Record<string, Stamped> = {};
  for (const id of takenBack) {
    const field = seriesField(id);
    const [at, value] = book[field] ?? [0, null];
    const series = seriesOf(field, value);
    const scope = series?.scope ?? scopeKey(all.find(({ entry }) => entry.own && idParts(entry.id)!.series === id)!.entry.scope);
    next[field] = [Math.max(now, at + 1), { below: (series?.below ?? 0) + 1, scope }];
  }
  const known = { ...book, ...next };
  const drop = new Set<string>();
  for (const { field, at, entry } of all) {
    if (!isWithdrawn(entry.id, known)) {
      const { own, sent, kept, scope, path } = entry;
      if (own && !sent && kept && shared.has(scopeKey(scope)) && keyShapeIn(path) === null) next[field] = [at, valueOf({ ...entry, sent: true })];
      continue;
    }
    drop.add(field);
    // An own folder is never lost to its series' withdrawal, however it was learned: the later of two copies goes on.
    if (!entry.own) continue;
    const { series, folder } = idParts(entry.id)!;
    const { sent: _sent, ...rest } = entry;
    const id = `${series}.${seriesOf(seriesField(series), known[seriesField(series)]![1])!.below}.${folder}`;
    const moved: Stamped = [at, valueOf({ ...rest, id })];
    next[folderField(id)] = later(next[folderField(id)] ?? book[folderField(id)], moved)!;
  }
  if (!drop.size && !Object.keys(next).length) return book;
  const settled = { ...Object.fromEntries(Object.entries(book).filter(([field]) => !drop.has(field))), ...next };
  // Those that went on in another round are noted in turn: once, as nothing in the round they are in now is withdrawn.
  return drop.size ? foldersSettled(settled, { shared, keptOff }, now) : settled;
}

/** This computer's own series in a book: what the account it is shared with knows its folders under. */
export const ownSeriesIn = (book: Fields): Fields => Object.fromEntries(Object.entries(book).filter(([field, [, value]]) => seriesOf(field, value)?.scope));

/**
 * The book as another account finds it: the folders made here, by the names given here, and no word of the account before.
 * `there`: this computer's own series on that account (`ownSeriesIn` of the book it left there), none on an account it
 * was never on. The folders go on in those, each in the round that account has reached, so what is withdrawn on one
 * account is never withdrawn on another, and back on the first its folders are found under the ids it knows. Each
 * comes as it was last named here: a later name of that account's own, from another of its computers, stays.
 */
export function foldersMadeHere(book: Fields, there: Fields = {}): Fields {
  const lines = new Map<string, { id: string; below: number }>();
  const fields: Record<string, Stamped> = {};
  for (const [field, stamped] of Object.entries(ownSeriesIn(there))) {
    const { scope, below } = seriesOf(field, stamped[1])!;
    if (lines.has(scope!)) continue;
    lines.set(scope!, { id: field.slice(2), below });
    fields[field] = stamped;
  }
  const own = entriesOf(book).flatMap(({ entry, at }) => {
    const path = namesOf(entry).filter((name) => name !== null).join('/');
    // Under the stamp of the name given here: what an account's other computers did to it since is that account's.
    const given = entry.named ?? at;
    return entry.own && entry.kept && !artifactFolderProblem(path) ? [{ at: given, id: entry.id, scope: entry.scope, path, kept: true, own: true as const, named: given, brought: true as const }] : [];
  });
  for (const { at, ...entry } of oncePerPlace(own)) {
    const owner = scopeKey(entry.scope);
    const line = lines.get(owner) ?? { id: randomUUID(), below: 0 };
    if (!lines.has(owner)) {
      lines.set(owner, line);
      fields[seriesField(line.id)] = [at, { below: 0, scope: owner }];
    }
    const id = `${line.id}.${line.below}.${idParts(entry.id)!.folder}`;
    fields[folderField(id)] = [at, valueOf({ ...entry, id })];
  }
  return fields;
}

/** The own series kept aside for each account, as stored; nothing where the setting is not one. */
function seriesByAccount(raw: string | null): Record<string, Fields> {
  try {
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).map(([account, fields]) => [account, ownSeriesIn(asFields(fields))]));
  } catch {
    return {};
  }
}

export class ArtifactFolderBook extends FieldBook {
  constructor(db: FieldBookDb, clock: () => number = Date.now) {
    super(db, ARTIFACT_FOLDERS_KEY, clock);
  }

  async folders(): Promise<MadeFolder[]> {
    return foldersOf(await this.book());
  }

  /**
   * Said before anything is exchanged with an account. Another one than the last finds only the folders made here, in
   * series of its own; the same one, after a sign-out too, finds the book as it was. The series of the account left are
   * kept aside, and found again on the way back.
   */
  useAccount(id: string): Promise<void> {
    const account = createHash('sha256').update(id).digest('hex');
    return this.kept(async (book, tx) => {
      const last = await tx.getSetting(ARTIFACT_FOLDERS_ACCOUNT_KEY);
      if (last === account) return book;
      await tx.putSetting(ARTIFACT_FOLDERS_ACCOUNT_KEY, account);
      if (last === null) return book;
      const aside = seriesByAccount(await tx.getSetting(ARTIFACT_FOLDERS_SERIES_KEY));
      await tx.putSetting(ARTIFACT_FOLDERS_SERIES_KEY, JSON.stringify({ ...aside, [last]: ownSeriesIn(book) }));
      return foldersMadeHere(book, aside[account]);
    });
  }

  /** Notes and withdraws (`foldersSettled`), one with every change made here, so none is lost to it. */
  settle(owners: Pick<FolderExchange, 'shared' | 'keptOff'>): Promise<void> {
    return this.kept(async (book) => foldersSettled(book, owners, this.clock()));
  }

  /** A change the sync makes to the book: the views are told, and no pass is asked for. */
  private kept(work: (book: Fields, tx: Pick<FieldBookDb, 'getSetting' | 'putSetting'>) => Promise<Fields>): Promise<void> {
    return this.serial(async () => {
      const changed = await this.db.transaction(async (tx) => {
        const before = await this.book(tx);
        const next = await work(before, tx);
        if (next !== before) await tx.putSetting(ARTIFACT_FOLDERS_KEY, JSON.stringify(next));
        return next !== before;
      });
      if (changed) this.told(false);
    });
  }
}
