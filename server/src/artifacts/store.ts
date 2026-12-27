// The artifacts on this computer (docs/designs/kestrel-artifacts.md, sections 3 and 5). What is said about each goes
// through the Persistence facade with every version's content key wrapped; the bytes are sealed pieces in files under
// the data folder (`artifacts/<version>/<n>`, owner only), never written in the clear here. Saves are taken one at a
// time, so two saves under one name never make two artifacts. Nothing of a name or content is logged.
import { createHash, randomUUID } from 'node:crypto';
import { asHeldArtifactState, ARTIFACT_TAG_BYTES, folderPaths, inFolder, isFolderWithin, movedPath, parentFolder, type ArtifactPlace, type ArtifactsStorageView, type ArtifactSyncState, type HeldArtifact, type VersionManifest } from '@kestrel/artifacts';
import { readdir } from 'node:fs/promises';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Persistence } from '../persistence/types.ts';
import { Refused } from '@kestrel/agent-contract/core';
import {
  artifactExpiryProblem,
  artifactFolderNameProblem,
  artifactFolderProblem,
  expiresAt,
  expiryRemoval,
  ARTIFACT_CHUNK_BYTES,
  ARTIFACT_VERSION_MAX_BYTES,
  ARTIFACT_WORDS,
  ARTIFACTS_MAX,
  artifactKeyProblem,
  artifactKind,
  artifactMediaType,
  artifactName,
  artifactNameKey,
  artifactNameProblem,
  currentVersion,
  isRemoved,
  mergeArtifacts,
  keptVersions,
  sameScope,
  scopeKey,
  versionsToDrop,
  versionsToPurge,
  withField,
  type ArtifactMaker,
  type ArtifactRecord,
  type ArtifactScope,
  type ArtifactVersion,
} from '@kestrel/agent-contract/artifacts';
import type { FieldBookDb } from '../field-book.ts';
import { ArtifactFolderBook, foldersGone, foldersIn, foldersOf, MADE_FOLDERS_MAX, withFolder, withFoldersBack, withFoldersMoved, withoutFolders, type MadeFolder } from './folder-book.ts';
import type { ArtifactsKey } from './key.ts';
import { newContentKey, openChunk, sealChunk, unwrapContentKey, wrapContentKey } from './seal.ts';
import { isWrappedLinkKey, unwrapLinkKey, wrapLinkKey } from './link-seal.ts';
import { LINK_KEY, LINK_WORDS, linkField, type ArtifactLinkField, type ArtifactShareView } from '@kestrel/agent-contract/artifacts';

export type ArtifactDb = Pick<Persistence, 'listArtifacts' | 'getArtifact' | 'putArtifact' | 'artifactKey' | 'putArtifactKey' | 'deleteArtifactKeys' | 'artifactSyncStates' | 'putArtifactSyncState' | 'deleteArtifact' | 'transaction'>;
/** Beside the artifacts, the settings the folders made by hand are kept in (folder-book.ts). */
export type ArtifactStoreDb = ArtifactDb & FieldBookDb;

/**
 * Whether Kestrel Connect holds one version, so the account's other computers can open it: `held` only once the service's
 * own record lists it with every piece; `refused` with why the last try to send it was turned down; else `pending`.
 */
export type VersionSent = { state: 'held' } | { state: 'refused'; reason: string } | { state: 'pending' };

/** What the account's sync adds to the store (connect/link/artifacts-sync.ts); none with no account. */
export interface ArtifactsAcross {
  /** Fetches a version's sealed pieces this computer lacks; throws `Refused` with why it cannot. */
  fetch(record: ArtifactRecord, version: ArtifactVersion): Promise<void>;
  /** Where an artifact stands: kept off, not synced, its current version here or not. */
  place(record: ArtifactRecord): Promise<ArtifactPlace>;
  /** Whether Kestrel Connect holds a version now, asked of the service. Never throws: not known is `pending`. */
  sent(record: ArtifactRecord, version: ArtifactVersion): Promise<VersionSent>;
  /** What artifacts take here and on Kestrel Connect (Settings → Storage). */
  storage(): Promise<ArtifactsStorage>;
  /** The local pieces of versions this computer can fetch again, dropped (or, a dry run, listed) to make room (section 9). */
  dropFetchable?(ask: DropAsk): Promise<Dropped>;
  /** Public links (section 15): the user's new link, End link, and what the tab shows. */
  share?: {
    make(record: ArtifactRecord, days: number | null): Promise<ArtifactShareView>;
    end(record: ArtifactRecord): Promise<ArtifactShareView>;
    view(record: ArtifactRecord): Promise<ArtifactShareView>;
  };
}

/** How the low-disk pass asks for room (section 9). */
export interface DropAsk {
  /** Stop once this says there is room again. */
  enough(): boolean;
  /** List what would go and drop nothing (`kestrel node cleanup`). */
  dryRun?: boolean;
}

/** What it dropped, or would: how many versions and their sealed bytes here. */
export interface Dropped {
  versions: number;
  bytes: number;
}

export const NOTHING_DROPPED: Dropped = { versions: 0, bytes: 0 };

/** Settings → Storage's lines for artifacts (shared/artifact-manifest.ts). */
export type ArtifactsStorage = ArtifactsStorageView;

/** Where an artifact came from when it changed: saved or removed here, or taken in from the account. */
export type ChangeFrom = 'here' | 'account';

export interface SaveInput {
  scope: ArtifactScope;
  name: string;
  bytes: Buffer;
  description?: string | null;
  by: ArtifactMaker;
  /**
   * Keep the version in use where it is (a held artifact saved by an agent, section 8): the new version joins but is not
   * current until the user chooses it.
   */
  keepCurrent?: boolean;
  /** Mark it "may be run" (the user's choice only). */
  runnable?: boolean;
  /** When it moves to Removed by itself (checked by the caller); absent keeps what a later version's artifact had. */
  expires?: number;
}

export interface Saved {
  record: ArtifactRecord;
  version: ArtifactVersion;
  created: boolean;
  /** Joined, but not the version in use. */
  pending: boolean;
}

/** Which owners a folder's change is about, and which of them this window shows (a factory's only while Factories is on). */
export interface FolderReach {
  owner(scope: ArtifactScope): boolean;
  shown(scope: ArtifactScope): boolean;
}

/** How many of a folder's files a refusal names; the rest are counted. */
const REFUSED_NAMED = 3;

const FOLDER_WORDS = {
  notThere: (path: string) => `There is no folder “${path}” any more.`,
  exists: (path: string) => `There is already a folder named “${path}” there.`,
  notEmpty: (path: string, files: number) => `“${path}” has ${files === 1 ? 'a file' : `${files} files`} in it. Remove or rename ${files === 1 ? 'it' : 'them'} first.`,
  tooMany: `There are already ${MADE_FOLDERS_MAX} folders made by hand. Remove an empty one first.`,
  nothingToRestore: 'Those folders are there again already, or were taken back by the computer they were made on. Make a new folder instead.',
  factoriesOff: 'It belongs to a factory, and Factories is off. Turn it on in Settings, Experimental, to rename it.',
  notRenamed: (path: string, files: readonly string[]) =>
    `“${path}” was not renamed, and neither was anything in it. ${files.slice(0, REFUSED_NAMED).join(' ')}${files.length > REFUSED_NAMED ? ` And ${files.length - REFUSED_NAMED} more.` : ''}`,
};

const nameIn = (scope: ArtifactScope, name: string): string => `${scopeKey(scope)}|${artifactNameKey(name)}`;

const VERSION_ID = /^[A-Za-z0-9-]{1,64}$/;

export class ArtifactStore {
  private queue: Promise<unknown> = Promise.resolve();
  /** Versions being read now, by id: in use, so never dropped. */
  private readonly reading = new Map<string, number>();
  private readonly listeners = new Set<(id: string, from: ChangeFrom) => void>();
  private readonly sentListeners = new Set<() => void>();
  /** Someone was told a version is not on Kestrel Connect yet, and is owed word when that may have changed. */
  private sentAwaited = false;
  private across: ArtifactsAcross | null = null;
  readonly dir: string;
  /** The folders the user made by hand, which stay with nothing in them (folder-book.ts). */
  readonly folders: ArtifactFolderBook;

  constructor(
    private readonly db: ArtifactStoreDb,
    dataDir: string,
    private readonly key: ArtifactsKey,
    private readonly now: () => number = Date.now,
  ) {
    this.dir = join(dataDir, 'artifacts');
    this.folders = new ArtifactFolderBook(db, now);
  }

  /** Told the id of an artifact that changed, and whether it changed here or came from the account. */
  onChange(listener: (id: string, from: ChangeFrom) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  list(): Promise<ArtifactRecord[]> {
    return this.db.listArtifacts();
  }

  get(id: string): Promise<ArtifactRecord | null> {
    return this.db.getArtifact(id);
  }

  /** The artifact in `scope` with this name, removed ones left out. */
  async named(scope: ArtifactScope, name: string): Promise<ArtifactRecord | null> {
    const key = artifactNameKey(name);
    return (await this.db.listArtifacts()).find((r) => !isRemoved(r) && sameScope(r.scope, scope) && artifactNameKey(artifactName(r)) === key) ?? null;
  }

  /** Keep `bytes` as a new artifact or the next version of the one with that name. Refusals carry their reason. */
  save(input: SaveInput): Promise<Saved> {
    const run = this.queue.then(() => this.saveNow(input));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Saves inside a transaction the caller holds (a factory draft approved, whose scripts are saved in its one transaction):
   * the record and key are written with `tx`; the pieces are on disk first, and `discard` removes them if the caller's
   * transaction does not commit. `told` says the change once it has.
   */
  async saveIn(tx: ArtifactDb, input: SaveInput): Promise<{ saved: Saved; discard: () => void; told: () => void }> {
    const { droppedHere = [], ...saved } = await this.saveNow(input, tx) as Saved & { droppedHere?: string[] };
    return {
      saved,
      discard: () => rmSync(this.versionDir(saved.version.id), { recursive: true, force: true }),
      told: () => {
        for (const id of droppedHere) rmSync(this.versionDir(id), { recursive: true, force: true });
        this.told(saved.record.id, 'here');
      },
    };
  }

  private async saveNow(input: SaveInput, within?: ArtifactDb): Promise<Saved> {
    const { bytes, scope, name } = input;
    const nameProblem = artifactNameProblem(name);
    if (nameProblem) throw new Refused(nameProblem);
    if (bytes.length > ARTIFACT_VERSION_MAX_BYTES) throw new Refused(ARTIFACT_WORDS.tooLarge(bytes.length));
    const mediaType = artifactMediaType(name, bytes);
    const kind = artifactKind(name, mediaType);
    const keyProblem = artifactKeyProblem(kind, bytes);
    if (keyProblem) throw new Refused(keyProblem);
    const db = within ?? this.db;
    const key = artifactNameKey(name);
    const all = await db.listArtifacts();
    const existing = all.find((r) => !isRemoved(r) && sameScope(r.scope, scope) && artifactNameKey(artifactName(r)) === key) ?? null;
    if (!existing && all.length >= ARTIFACTS_MAX) throw new Refused(ARTIFACT_WORDS.full);

    // Later than what the same stage of the same run saved under any name too, so its last save is the latest one
    // (`WorkflowArtifacts.lastSaved`) whatever the clock says. Saves are one at a time, and a run's are all made here.
    const { by } = input;
    const ofStage = by.kind === 'run' ? all.flatMap((r) => r.versions).filter((v) => v.by.kind === 'run' && v.by.run === by.run && v.by.stage === by.stage) : [];
    const at = Math.max(this.now(), ...[...(existing?.versions ?? []), ...ofStage].map((v) => v.at + 1));
    const artifactId = existing?.id ?? randomUUID();
    const versionId = randomUUID();
    const contentKey = newContentKey();
    const chunks = Math.max(1, Math.ceil(bytes.length / ARTIFACT_CHUNK_BYTES));
    const version: ArtifactVersion = { id: versionId, at, size: bytes.length, mediaType, sha256: createHash('sha256').update(bytes).digest('hex'), chunks, by: input.by };

    // The pieces first, under a hidden name, then renamed into place: a failure leaves nothing half made.
    this.ensureDir();
    const temporary = join(this.dir, `.new-${versionId}`);
    const final = this.versionDir(versionId);
    mkdirSync(temporary, { recursive: true, mode: 0o700 });
    try {
      for (let index = 0; index < chunks; index++) {
        const piece = bytes.subarray(index * ARTIFACT_CHUNK_BYTES, (index + 1) * ARTIFACT_CHUNK_BYTES);
        writeFileSync(join(temporary, String(index)), sealChunk(contentKey, artifactId, versionId, index, chunks, piece), { mode: 0o600 });
      }
      renameSync(temporary, final);
    } catch (error) {
      rmSync(temporary, { recursive: true, force: true });
      throw error;
    }

    const wrapped = wrapContentKey(this.key.get(), artifactId, versionId, contentKey);
    let dropped: string[] = [];
    let saved: Saved;
    const write = within ? <T>(work: (tx: ArtifactDb) => Promise<T>) => work(within) : <T>(work: (tx: ArtifactDb) => Promise<T>) => this.db.transaction(work);
    try {
      saved = await write(async (tx) => {
        const before = existing ? await tx.getArtifact(existing.id) : null;
        const inUse = before ? currentVersion(before) : null;
        let record: ArtifactRecord = before
          ? { ...before, versions: [...before.versions, version] }
          : { v: 1, id: artifactId, scope, createdAt: at, fields: { name: [at, name.trim()] }, versions: [version], dropped: [] };
        if (input.description !== undefined) record = withField(record, 'description', input.description, at);
        if (input.runnable !== undefined) record = withField(record, 'runnable', input.runnable, at);
        if (input.expires !== undefined) record = withField(record, 'expires', input.expires, Math.max(at, (record.fields.expires?.[0] ?? 0) + 1));
        const pending = !!(input.keepCurrent && inUse);
        // Pinned to the version in use, so the newest is not current until the user chooses it.
        if (pending) record = withField(record, 'current', inUse!.id, at);
        else if (before) record = withField(record, 'current', null, at);
        dropped = versionsToDrop(record);
        if (dropped.length) record = { ...record, dropped: [...new Set([...record.dropped, ...dropped])].sort() };
        await tx.putArtifact(record);
        await tx.putArtifactKey(artifactId, versionId, wrapped);
        if (dropped.length) await tx.deleteArtifactKeys(dropped);
        await this.markPending(tx, artifactId, dropped);
        return { record, version, created: !before, pending };
      });
    } catch (error) {
      rmSync(final, { recursive: true, force: true });
      throw error;
    }
    // Inside a caller's transaction the dropped versions' pieces go only once it has committed (`saveIn`'s `told`).
    if (within) return { ...saved, droppedHere: dropped } as Saved;
    for (const id of dropped) rmSync(this.versionDir(id), { recursive: true, force: true });
    this.told(artifactId, 'here');
    return saved;
  }

  /** A version's bytes, opened and checked against what was recorded. */
  async read(record: ArtifactRecord, version: ArtifactVersion): Promise<Buffer> {
    const fail = () => new Refused(ARTIFACT_WORDS.cannotOpen(artifactName(record)));
    if (!VERSION_ID.test(version.id) || !keptVersions(record).some((v) => v.id === version.id)) throw fail();
    // In use from the moment it is asked for: the low-disk pass never drops its pieces meanwhile.
    this.reading.set(version.id, (this.reading.get(version.id) ?? 0) + 1);
    try {
      const wrapped = await this.db.artifactKey(version.id);
      if (!wrapped) throw fail();
      // Not here yet (saved on another computer): fetched first, a piece at a time, each checked as it is opened below.
      if (!this.hasBytes(version) && this.across) await this.across.fetch(record, version);
      return await this.openHere(record, version, wrapped, fail);
    } finally {
      const left = (this.reading.get(version.id) ?? 1) - 1;
      if (left > 0) this.reading.set(version.id, left);
      else this.reading.delete(version.id);
    }
  }

  private async openHere(record: ArtifactRecord, version: ArtifactVersion, wrapped: string, fail: () => Refused): Promise<Buffer> {
    try {
      const contentKey = unwrapContentKey(this.key.get(), record.id, version.id, wrapped);
      const pieces: Buffer[] = [];
      for (let index = 0; index < version.chunks; index++) {
        const path = join(this.versionDir(version.id), String(index));
        if (!existsSync(path)) throw new Error('missing piece');
        pieces.push(openChunk(contentKey, record.id, version.id, index, version.chunks, readFileSync(path)));
      }
      const bytes = Buffer.concat(pieces);
      if (bytes.length !== version.size || createHash('sha256').update(bytes).digest('hex') !== version.sha256) throw new Error('does not check out');
      return bytes;
    } catch {
      throw fail();
    }
  }

  /** A version opened into `target` (owner only), for an agent that asked for it. */
  async writeTo(record: ArtifactRecord, version: ArtifactVersion, target: string): Promise<void> {
    const bytes = await this.read(record, version);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, bytes, { mode: 0o600 });
    chmodSync(target, 0o600);
  }

  /**
   * Changes stamped fields of one artifact (the user's choice of the version in use, the "may be run" mark), one change
   * at a time with saves; `check` may refuse on the record as it is now.
   */
  setFields(id: string, values: Partial<Record<'current' | 'runnable', string | boolean | null>>, check?: (record: ArtifactRecord) => void): Promise<ArtifactRecord> {
    const run = this.queue.then(async () => {
      const at = this.now();
      const result = await this.db.transaction(async (tx) => {
        const before = await tx.getArtifact(id);
        if (!before) throw new Refused(ARTIFACT_WORDS.notFound(id));
        check?.(before);
        let next = before;
        for (const [name, value] of Object.entries(values)) if (value !== undefined) next = withField(next, name as 'current' | 'runnable', value, Math.max(at, (before.fields[name]?.[0] ?? 0) + 1));
        if (next === before) return { record: before, changed: false };
        await tx.putArtifact(next);
        await this.markPending(tx, id, []);
        return { record: next, changed: true };
      });
      if (result.changed) this.told(id, 'here');
      return result.record;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Put it out of sight: a tombstone in the record. Its bytes are kept 30 days, so it can be restored. */
  remove(id: string): Promise<ArtifactRecord> {
    return this.change(id, (before, at) => (isRemoved(before) ? before : withField(before, 'removed', at, at)));
  }

  /**
   * Back in sight (the user's Restore, and Undo of a removal): the removal cleared, stamped later, so every computer
   * takes it. Refused once it was purged (nothing is left to restore) or while another artifact holds its name there.
   */
  restore(id: string): Promise<ArtifactRecord> {
    return this.change(id, async (before, at, tx) => {
      if (!isRemoved(before)) return before;
      const name = artifactName(before);
      if (!keptVersions(before).length) throw new Refused(ARTIFACT_WORDS.purged(name));
      if (await this.nameHolder(tx, before, name)) throw new Refused(ARTIFACT_WORDS.restoreTaken(name));
      const restored = withField(before, 'removed', null, at);
      // An expiry that has passed goes with the removal, or the artifact would move straight back to Removed.
      const expires = expiresAt(restored);
      return expires !== null && expires <= at ? withField(restored, 'expires', null, at) : restored;
    });
  }

  /**
   * When it moves to Removed by itself, or null for never: the user's choice from a row, the document or the selection
   * bar. A time that has passed is refused with the reason; a removed artifact keeps its expiry until it is restored.
   */
  setExpiry(id: string, expires: number | null): Promise<ArtifactRecord> {
    return this.change(id, (before, at) => {
      if (expires !== null) {
        const problem = artifactExpiryProblem(expires, this.now());
        if (problem) throw new Refused(problem);
      }
      if (expiresAt(before) === expires) return before;
      if (isRemoved(before)) throw new Refused(ARTIFACT_WORDS.restoreBeforeExpiry(artifactName(before)));
      return withField(before, 'expires', expires, at);
    });
  }

  /** The soonest expiry still to come of an artifact in sight, or null: when the upkeep next looks. */
  async nextExpiry(): Promise<number | null> {
    let next: number | null = null;
    for (const r of await this.db.listArtifacts()) {
      const at = expiresAt(r);
      if (at !== null && !isRemoved(r) && (next === null || at < next)) next = at;
    }
    return next;
  }

  /**
   * Every artifact whose expiry has passed moved to Removed (kept 30 days, restorable), as the user's removal does. Done
   * by whichever computer notices first: the record written is the same on every computer (`expiryRemoval`), so a second
   * sweep, here or there, changes nothing. Answers how many moved.
   */
  expireDue(): Promise<number> {
    const run = this.queue.then(async () => {
      const now = this.now();
      let moved = 0;
      for (const listed of await this.db.listArtifacts()) {
        if (!expiryRemoval(listed, now)) continue;
        const changed = await this.db.transaction(async (tx) => {
          const before = await tx.getArtifact(listed.id);
          const next = before ? expiryRemoval(before, now) : null;
          if (!next) return false;
          await tx.putArtifact(next);
          await this.markPending(tx, next.id, []);
          return true;
        });
        if (!changed) continue;
        moved += 1;
        this.told(listed.id, 'here');
      }
      return moved;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The user's new name for it (each part by the project files' rule), unique in its scope. */
  rename(id: string, raw: string): Promise<ArtifactRecord> {
    return this.change(id, async (before, at, tx) => {
      const problem = artifactNameProblem(raw);
      if (problem) throw new Refused(problem);
      const name = raw.trim();
      if (name === artifactName(before)) return before;
      if (isRemoved(before)) throw new Refused(ARTIFACT_WORDS.restoreFirst(artifactName(before)));
      if (await this.nameHolder(tx, before, name)) throw new Refused(ARTIFACT_WORDS.nameTaken(name));
      return withField(before, 'name', name, at);
    });
  }

  /**
   * A folder renamed in place: every file under it, in subfolders too, and the folders made by hand there, as one
   * change. `can` picks the owners asked about and may refuse a file with the reason; if any file or folder cannot take
   * its new name nothing is renamed, and the refusal names them and why. Answers how many files it renamed.
   */
  renameFolder(from: string, rawName: string, can: FolderReach): Promise<{ path: string; files: number }> {
    const run = this.queue.then(async () => {
      const nameProblem = artifactFolderNameProblem(rawName);
      if (nameProblem) throw new Refused(nameProblem);
      const to = inFolder(parentFolder(from), rawName.trim());
      const folderProblem = artifactFolderProblem(to);
      if (folderProblem) throw new Refused(folderProblem);
      const moved = await this.folders.change(async (book, now, tx) => {
        const listed = (await tx.listArtifacts()).filter((r) => !isRemoved(r) && keptVersions(r).length > 0);
        const files = listed.filter((r) => can.owner(r.scope) && artifactName(r).startsWith(`${from}/`));
        const made = foldersIn(book).filter((f) => can.owner(f.scope) && can.shown(f.scope) && isFolderWithin(f.path, from));
        if (!files.length && !made.length) throw new Refused(FOLDER_WORDS.notThere(from));
        if (to === from) return { book, answer: [] as string[] };
        const moving = new Set(files.map((r) => r.id));
        const held = new Set(listed.filter((r) => !moving.has(r.id)).map((r) => nameIn(r.scope, artifactName(r))));
        const refused: string[] = [];
        for (const r of files) {
          const next = movedPath(artifactName(r), from, to);
          const problem = !can.shown(r.scope) ? FOLDER_WORDS.factoriesOff : artifactNameProblem(next) ?? (held.has(nameIn(r.scope, next)) ? ARTIFACT_WORDS.nameTaken(next) : null);
          if (problem) refused.push(`“${artifactName(r)}”: ${problem}`);
        }
        const renamed = made.map((folder) => ({ folder, path: movedPath(folder.path, from, to) }));
        for (const { folder, path } of renamed) {
          const problem = artifactFolderProblem(path);
          if (problem) refused.push(`“${folder.path}”: ${problem}`);
        }
        if (refused.length) throw new Refused(FOLDER_WORDS.notRenamed(from, refused));
        const states = new Map((await tx.artifactSyncStates()).map((row) => [row.id, row.json]));
        for (const r of files) {
          const at = Math.max(now, ...Object.values(r.fields).map((f) => f[0] + 1));
          await tx.putArtifact(withField(r, 'name', movedPath(artifactName(r), from, to), at));
          await this.writePending(tx, r.id, [], states.get(r.id) ?? null);
        }
        return { book: withFoldersMoved(book, renamed, now), answer: files.map((r) => r.id) };
      });
      for (const id of moved) this.told(id, 'here');
      return { path: to, files: moved.length };
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** A folder made by hand, which stays until the user removes it. Refused where one by that name shows already. */
  makeFolder(folder: MadeFolder, can: FolderReach): Promise<MadeFolder> {
    const path = folder.path.trim();
    const problem = artifactFolderProblem(path);
    if (problem) return Promise.reject(new Refused(problem));
    return this.folders.change(async (book, now, tx) => {
      const made = foldersOf(book);
      if (made.length >= MADE_FOLDERS_MAX) throw new Refused(FOLDER_WORDS.tooMany);
      const files = (await tx.listArtifacts()).filter((r) => !isRemoved(r) && keptVersions(r).length > 0 && can.owner(r.scope) && can.shown(r.scope));
      const there = [...files.map((r) => parentFolder(artifactName(r))), ...made.filter((f) => can.owner(f.scope) && can.shown(f.scope)).map((f) => f.path)];
      const key = artifactNameKey(path);
      if (there.some((p) => p !== '' && folderPaths(p).some((x) => artifactNameKey(x) === key))) throw new Refused(FOLDER_WORDS.exists(path));
      const kept = { scope: folder.scope, path };
      return { book: withFolder(book, kept, now), answer: kept };
    });
  }

  /** An empty folder removed, with the empty folders under it; refused while a file is in it. Answers how many went, and what its Undo names. */
  removeFolder(path: string, can: FolderReach): Promise<{ removed: number; undo: string }> {
    return this.folders.change(async (book, now, tx) => {
      const files = (await tx.listArtifacts()).filter((r) => !isRemoved(r) && keptVersions(r).length > 0 && can.owner(r.scope) && can.shown(r.scope) && artifactName(r).startsWith(`${path}/`));
      if (files.length) throw new Refused(FOLDER_WORDS.notEmpty(path, files.length));
      const gone = foldersIn(book).filter((f) => can.owner(f.scope) && can.shown(f.scope) && isFolderWithin(f.path, path));
      const undo = randomUUID();
      return { book: withoutFolders(book, gone, undo, now), answer: { removed: gone.length, undo } };
    });
  }

  /**
   * Undo of a removal: every folder that went in it, back, however many there are (computers' folders add up past what one
   * may make). The book itself remembers them, so nothing is sent back and forth, and nothing is left out.
   */
  restoreFolders(undo: string): Promise<number> {
    return this.folders.change((book, now) => {
      const back = foldersGone(book, undo);
      if (!back.length) throw new Refused(FOLDER_WORDS.nothingToRestore);
      return { book: withFoldersBack(book, back, now), answer: back.length };
    });
  }

  /**
   * A public link made, replaced or ended (section 15): only the user's word, carried out by the sync once the service
   * has taken it (artifacts-sync.ts `makeLink`, `endLink`). The key is kept wrapped here, never in the clear.
   */
  setLink(id: string, link: ArtifactLinkField | null): Promise<ArtifactRecord> {
    return this.change(id, (before, at) => {
      if (link && isRemoved(before)) throw new Refused(LINK_WORDS.removed(artifactName(before)));
      const value = link ? { id: link.id, key: wrapLinkKey(this.key.get(), before.id, link.id, link.key), until: link.until } : null;
      if (!value && !linkField(before)) return before;
      return withField(before, 'link', value, at);
    });
  }

  /** The record's link with its key in the clear (for the card, and the address the user copies); null when none. */
  linkOf(record: ArtifactRecord): ArtifactLinkField | null {
    const link = linkField(record);
    if (!link) return null;
    try {
      return { ...link, key: isWrappedLinkKey(link.key) ? unwrapLinkKey(this.key.get(), record.id, link.id, link.key) : link.key };
    } catch {
      return null;
    }
  }

  /**
   * The record as it travels in its sealed held body: the link's key in the clear (each computer wraps it under its own
   * key when it takes the record in). A link this computer cannot open is left out, so the account's copy wins.
   */
  heldRecord(record: ArtifactRecord): ArtifactRecord {
    const stamped = record.fields.link;
    if (!stamped || stamped[1] === null) return record;
    const link = this.linkOf(record);
    const fields = { ...record.fields };
    if (link) fields.link = [stamped[0], { id: link.id, key: link.key, until: link.until }];
    else delete fields.link;
    return { ...record, fields };
  }

  /** A record from the account as it is kept here: the link's key wrapped; a link that is not well formed is not taken. */
  private keptRecord(record: ArtifactRecord): ArtifactRecord {
    const stamped = record.fields.link;
    if (!stamped || stamped[1] === null) return record;
    const link = linkField(record);
    const fields = { ...record.fields };
    if (link && LINK_KEY.test(link.key)) fields.link = [stamped[0], { id: link.id, key: wrapLinkKey(this.key.get(), record.id, link.id, link.key), until: link.until }];
    else delete fields.link;
    return { ...record, fields };
  }

  /** Another artifact, not removed, with this name in the same scope. */
  private async nameHolder(tx: ArtifactDb, record: ArtifactRecord, name: string): Promise<ArtifactRecord | null> {
    const key = artifactNameKey(name);
    return (await tx.listArtifacts()).find((r) => r.id !== record.id && !isRemoved(r) && sameScope(r.scope, record.scope) && artifactNameKey(artifactName(r)) === key) ?? null;
  }

  /**
   * One change to one artifact's stamped fields, one at a time with saves, stamped later than what it changes so it
   * wins on every computer; marked owed, so the sync sends it. `make` answers the record unchanged for no change.
   */
  private change(id: string, make: (before: ArtifactRecord, at: number, tx: ArtifactDb) => ArtifactRecord | Promise<ArtifactRecord>): Promise<ArtifactRecord> {
    const run = this.queue.then(async () => {
      const result = await this.db.transaction(async (tx) => {
        const before = await tx.getArtifact(id);
        if (!before) throw new Refused(ARTIFACT_WORDS.notFound(id));
        const at = Math.max(this.now(), ...Object.values(before.fields).map((f) => f[0] + 1));
        const next = await make(before, at, tx);
        if (next === before) return { record: before, changed: false };
        await tx.putArtifact(next);
        await this.markPending(tx, id, []);
        return { record: next, changed: true };
      });
      if (result.changed) this.told(id, 'here');
      return result.record;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Removed more than 30 days ago (section 9): every kept version joins `dropped` as a tombstone, its key and pieces are
   * deleted here, and the sync deletes its pieces on Kestrel Connect and writes the record again. Answers how many were purged.
   */
  purgeExpired(): Promise<number> {
    const run = this.queue.then(async () => {
      const now = this.now();
      let purged = 0;
      for (const listed of await this.db.listArtifacts()) {
        if (!versionsToPurge(listed, now).length) continue;
        const gone = await this.db.transaction(async (tx) => {
          const before = await tx.getArtifact(listed.id);
          const drop = before ? versionsToPurge(before, now) : [];
          if (!before || !drop.length) return [];
          // Purged, the link goes with it: its address can never come back.
          const purgedRecord = { ...before, dropped: [...new Set([...before.dropped, ...drop])].sort() };
          await tx.putArtifact(linkField(before) ? withField(purgedRecord, 'link', null, Math.max(now, (before.fields.link?.[0] ?? 0) + 1)) : purgedRecord);
          await tx.deleteArtifactKeys(drop);
          await this.markPending(tx, before.id, drop);
          return drop;
        });
        if (!gone.length) continue;
        for (const id of gone) rmSync(this.versionDir(id), { recursive: true, force: true });
        purged += 1;
        this.told(listed.id, 'here');
      }
      return purged;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Whether a version is in use here now (being read), so the low-disk pass leaves its pieces. */
  inUse(versionId: string): boolean {
    return this.reading.has(versionId);
  }

  /**
   * Drops a version's local pieces to make room. Only the sync calls it, for a version whose every piece it has just seen
   * on Kestrel Connect, so it is fetched again when wanted; never one being read. Answers the sealed bytes freed.
   */
  dropLocal(version: Pick<ArtifactVersion, 'id' | 'size' | 'chunks'>): number {
    if (this.inUse(version.id) || !this.hasBytes(version)) return 0;
    rmSync(this.versionDir(version.id), { recursive: true, force: true });
    return version.size + version.chunks * ARTIFACT_TAG_BYTES;
  }

  /** The low-disk pass's first step (section 9): what this computer can fetch again goes first. Nothing with no account. */
  async dropFetchable(ask: DropAsk): Promise<Dropped> {
    return this.across?.dropFetchable ? this.across.dropFetchable(ask) : NOTHING_DROPPED;
  }

  // ---- across computers (connect/link/artifacts-sync.ts) -------------------------------------------------------------

  /** The account's sync, which fetches what this computer lacks and says where each artifact stands; null with none. */
  useAcross(across: ArtifactsAcross | null): void {
    this.across = across;
  }

  /** The user's new public link (only the user, from the artifact's view on a desktop); refused with why it cannot be. */
  async makeLink(id: string, days: number | null): Promise<ArtifactShareView> {
    const record = await this.mustGet(id);
    if (!this.across?.share) throw new Refused(LINK_WORDS.noAccount);
    return this.across.share.make(record, days);
  }

  /** The user's End link: the address stops working at once. */
  async endLink(id: string): Promise<ArtifactShareView> {
    const record = await this.mustGet(id);
    if (this.across?.share) return this.across.share.end(record);
    await this.setLink(id, null);
    return { link: null, blocked: LINK_WORDS.noAccount };
  }

  /** What the tab shows of an artifact's link. */
  async shareView(record: ArtifactRecord): Promise<ArtifactShareView> {
    if (this.across?.share) return this.across.share.view(record);
    return { link: null, blocked: LINK_WORDS.noAccount };
  }

  private async mustGet(id: string): Promise<ArtifactRecord> {
    const record = await this.db.getArtifact(id);
    if (!record) throw new Refused(ARTIFACT_WORDS.notFound(id));
    return record;
  }

  /** Where an artifact stands; with no account, everything is here and nothing is unusual. */
  async place(record: ArtifactRecord): Promise<ArtifactPlace> {
    if (this.across) return this.across.place(record);
    const current = currentVersion(record);
    return { account: false, keptOff: null, notSynced: null, currentHere: !current || this.hasBytes(current) };
  }

  /** Whether Kestrel Connect holds a version. One told `pending` hears through `onSent` when to ask again. */
  async sent(record: ArtifactRecord, version: ArtifactVersion): Promise<VersionSent> {
    // Noted before asking, so a send that ends meanwhile still says so.
    this.sentAwaited = true;
    return this.across ? this.across.sent(record, version) : { state: 'pending' };
  }

  /** Told after a sync pass, when someone waits for a version to reach Kestrel Connect. */
  onSent(listener: () => void): () => void {
    this.sentListeners.add(listener);
    return () => this.sentListeners.delete(listener);
  }

  /** A sync pass ended (whatever came of it). */
  passEnded(): void {
    if (!this.sentAwaited) return;
    this.sentAwaited = false;
    for (const listener of this.sentListeners) listener();
  }

  /** What artifacts take here, and on Kestrel Connect when there is an account. */
  async storage(): Promise<ArtifactsStorage> {
    if (this.across) return this.across.storage();
    return { here: await this.bytesHere(), held: null, notSynced: { count: 0, reason: null }, keptOff: 0, read: true };
  }

  /** The sealed bytes of every kept version whose pieces are here. */
  async bytesHere(records?: readonly ArtifactRecord[]): Promise<{ bytes: number; versions: number }> {
    let bytes = 0;
    let versions = 0;
    for (const record of records ?? (await this.list())) {
      for (const v of keptVersions(record)) {
        if (!(await this.allPiecesHere(v))) continue;
        bytes += v.size + v.chunks * ARTIFACT_TAG_BYTES;
        versions += 1;
      }
    }
    return { bytes, versions };
  }

  /** Every artifact's sync state; one with none (saved before this computer synced artifacts) is owed. */
  async syncStates(): Promise<Map<string, ArtifactSyncState>> {
    return new Map((await this.db.artifactSyncStates()).map(({ id, json }) => [id, asHeldArtifactState(json)]));
  }

  async syncState(id: string): Promise<ArtifactSyncState> {
    return (await this.syncStates()).get(id) ?? asHeldArtifactState(null);
  }

  /** Changes one artifact's sync state, one change at a time with saves. */
  updateSync(id: string, change: (state: ArtifactSyncState) => ArtifactSyncState): Promise<ArtifactSyncState> {
    const run = this.queue.then(async () => {
      const next = change(await this.syncState(id));
      await this.db.putArtifactSyncState(id, JSON.stringify(next));
      return next;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** A local change to send: owed, and the pieces of versions it dropped still to be deleted from Kestrel Connect. */
  private async markPending(tx: ArtifactDb, id: string, dropped: readonly string[]): Promise<void> {
    await this.writePending(tx, id, dropped, (await tx.artifactSyncStates()).find((row) => row.id === id)?.json ?? null);
  }

  /** `markPending` from the artifact's sync state as already read, so a change of many artifacts reads them once. */
  private async writePending(tx: ArtifactDb, id: string, dropped: readonly string[], json: string | null): Promise<void> {
    const state = asHeldArtifactState(json);
    const orphans = [...state.orphans, ...dropped.flatMap((v) => (state.objects[v] ?? []).map((o) => o.id))];
    const objects = Object.fromEntries(Object.entries(state.objects).filter(([v]) => !dropped.includes(v)));
    await tx.putArtifactSyncState(id, JSON.stringify({ ...state, pending: true, objects, orphans: [...new Set(orphans)] } satisfies ArtifactSyncState));
  }

  /** `hasBytes` for a look over every version: one listing of its folder, off the server's thread, not a question per piece. */
  private async allPiecesHere(version: Pick<ArtifactVersion, 'id' | 'chunks'>): Promise<boolean> {
    if (!VERSION_ID.test(version.id)) return false;
    if (version.chunks === 0) return true;
    const here = new Set(await readdir(this.versionDir(version.id)).catch(() => []));
    for (let index = 0; index < version.chunks; index++) if (!here.has(String(index))) return false;
    return true;
  }

  /** Whether every sealed piece of a version is on this computer. */
  hasBytes(version: Pick<ArtifactVersion, 'id' | 'chunks'>): boolean {
    if (!VERSION_ID.test(version.id)) return false;
    for (let index = 0; index < version.chunks; index++) if (!existsSync(join(this.versionDir(version.id), String(index)))) return false;
    return true;
  }

  /** Whether one piece is on this computer. */
  hasPiece(versionId: string, index: number): boolean {
    return existsSync(join(this.versionDir(versionId), String(index)));
  }

  /** One sealed piece as it is kept: what is uploaded, never opened. */
  sealedPiece(versionId: string, index: number): Buffer {
    return readFileSync(join(this.versionDir(versionId), String(index)));
  }

  /**
   * One sealed piece fetched from Kestrel Connect, kept as it came once it opens under the version's key with its bound
   * header (so a piece that is wrong, moved or changed is never kept). Written under a hidden name, then renamed.
   */
  async keepPiece(record: ArtifactRecord, version: ArtifactVersion, index: number, sealed: Buffer): Promise<void> {
    openChunk(await this.contentKey(record, version), record.id, version.id, index, version.chunks, sealed);
    this.ensureDir();
    const dir = this.versionDir(version.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temporary = join(dir, `.piece-${index}-${randomUUID()}`);
    writeFileSync(temporary, sealed, { mode: 0o600 });
    renameSync(temporary, join(dir, String(index)));
  }

  /** A version's content key, unwrapped: for its manifest, which travels only sealed under the account key. */
  async contentKey(record: Pick<ArtifactRecord, 'id'>, version: Pick<ArtifactVersion, 'id'>): Promise<Buffer> {
    const wrapped = await this.db.artifactKey(version.id);
    if (!wrapped) throw new Error('This computer has no key for that version.');
    return unwrapContentKey(this.key.get(), record.id, version.id, wrapped);
  }

  /**
   * An artifact's held record taken in (connect/link/artifacts-sync.ts): merged with what is here (versions and
   * tombstones join, fields the later write), each new version's content key wrapped under this computer's key, the
   * pieces of versions now dropped deleted here. Answers whether this computer has more to send than the account has.
   */
  takeIn(held: HeldArtifact, remoteVersion: number): Promise<{ owed: boolean }> {
    const run = this.queue.then(async () => {
      const incoming = this.keptRecord(held.record);
      let removedHere: string[] = [];
      let changed = false;
      const result = await this.db.transaction(async (tx) => {
        const local = await tx.getArtifact(incoming.id);
        // The scope is fixed when it is made: what is here wins.
        let merged = local ? mergeArtifacts(local, { ...incoming, scope: local.scope }) : incoming;
        const extra = versionsToDrop(merged);
        if (extra.length) merged = { ...merged, dropped: [...new Set([...merged.dropped, ...extra])].sort() };
        const dropped = new Set(merged.dropped);
        for (const v of incoming.versions) {
          const manifest = held.manifests[v.id];
          if (!manifest || dropped.has(v.id) || (await tx.artifactKey(v.id))) continue;
          await tx.putArtifactKey(incoming.id, v.id, wrapContentKey(this.key.get(), incoming.id, v.id, Buffer.from(manifest.key, 'base64')));
        }
        removedHere = (local?.versions ?? []).filter((v) => dropped.has(v.id) && !local!.dropped.includes(v.id)).map((v) => v.id);
        if (removedHere.length) await tx.deleteArtifactKeys(removedHere);
        changed = !local || recordText(local) !== recordText(merged);
        if (changed) await tx.putArtifact(merged);
        const state = asHeldArtifactState((await tx.artifactSyncStates()).find((row) => row.id === incoming.id)?.json ?? null);
        const objects: Record<string, VersionManifest['objects']> = { ...state.objects };
        const orphans = [...state.orphans];
        for (const [v, m] of Object.entries(held.manifests)) {
          if (dropped.has(v)) continue;
          // A version published again by another computer, under its own piece ids: the ones it replaces are listed, so
          // the computer that put them there deletes them (the sync deletes only its own, never one a record points to).
          const now = new Set(m.objects.map((o) => o.id));
          orphans.push(...(objects[v] ?? []).map((o) => o.id).filter((id) => !now.has(id)));
          objects[v] = m.objects;
        }
        for (const v of [...dropped]) if (objects[v]) {
          orphans.push(...objects[v]!.map((o) => o.id));
          delete objects[v];
        }
        const owed = recordText(merged) !== recordText(incoming);
        const next: ArtifactSyncState = { ...state, remote: remoteVersion, pending: (state.pending && !!local) || owed || orphans.length > state.orphans.length, objects, orphans: [...new Set(orphans)] };
        await tx.putArtifactSyncState(incoming.id, JSON.stringify(next));
        return { owed: next.pending };
      });
      for (const id of removedHere) rmSync(this.versionDir(id), { recursive: true, force: true });
      if (changed) this.told(incoming.id, 'account');
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Forgets an artifact here, its pieces too: one from another computer that is no longer on the account. */
  forget(id: string): Promise<void> {
    const run = this.queue.then(async () => {
      const record = await this.db.getArtifact(id);
      if (!record) return;
      await this.db.deleteArtifact(id);
      for (const v of record.versions) if (VERSION_ID.test(v.id)) rmSync(this.versionDir(v.id), { recursive: true, force: true });
      this.told(id, 'account');
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private versionDir(versionId: string): string {
    if (!VERSION_ID.test(versionId)) throw new Error('not a version id');
    return join(this.dir, versionId);
  }

  private ensureDir(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
  }

  private told(id: string, from: ChangeFrom): void {
    for (const listener of this.listeners) {
      try {
        listener(id, from);
      } catch {
        // A listener's failure is its own.
      }
    }
  }
}

/** A record as text with its versions and tombstones in one order, to tell whether two copies say the same. */
function recordText(r: ArtifactRecord): string {
  const fields = Object.keys(r.fields).sort().map((k) => [k, r.fields[k]]);
  return JSON.stringify([r.id, fields, [...r.versions].map((v) => v.id).sort(), [...r.dropped].sort()]);
}
