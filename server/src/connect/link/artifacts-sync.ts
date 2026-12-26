// Kestrel Artifacts are the account's (docs/designs/kestrel-artifacts.md, section 6; the exact shapes are in
// kestrel-connect.md, "Artifacts held on Kestrel Connect"). One sealed held record per artifact, merged per field, read
// through the change feed with a durable cursor as the factory store's records are (factory-store-sync.ts); the sealed
// pieces go up to the service's object store exactly as they are kept here, resumably, and come down when something
// asks for a version this computer lacks, or in the background for small ones. A rotation of the account key re-seals
// the records (account-keys.ts `reseal`) and never touches a piece. Nothing of a name or content is logged.
import { createHash } from 'node:crypto';
import { Runner } from '../../background/runner.ts';
import type { Background } from '../../background/registry.ts';
import type { Persistence } from '../../persistence/types.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { NOTHING_DROPPED, type ArtifactStore, type ArtifactsStorage, type DropAsk, type Dropped, type VersionSent } from '../../artifacts/store.ts';
import {
  ARTIFACT_LABELS,
  ARTIFACT_PREFETCH_BYTES,
  ARTIFACT_TAG_BYTES,
  ARTIFACT_SYNC_WORDS,
  ARTIFACTS_HELD_MAX_BYTES,
  asHeldArtifact,
  heldBytes,
  pieceSizes,
  type ArtifactPlace,
  type ArtifactSyncState,
  type HeldArtifact,
  type VersionManifest,
} from '@kestrel/artifacts';
import {
  ARTIFACT_CHUNK_BYTES,
  artifactName,
  currentVersion,
  isRemoved,
  keptVersions,
  versionNumber,
  type ArtifactRecord,
  type ArtifactScope,
  type ArtifactVersion,
} from '@kestrel/agent-contract/artifacts';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import type { ReadyKey } from './account-keys.ts';
import type { HeldApi, HeldRecord } from './held-api.ts';
import type { HeldObjects } from './held-objects.ts';
import type { HeldLinks } from './held-links.ts';
import { newLinkId, newLinkKey, sealLinkCard } from '../../artifacts/link-seal.ts';
import { LINK_WORDS, linkAddress, linkCardOf, linkCardText, linkUntil, liveLink, type ArtifactLinkField, type ArtifactShareView, type LinkCard } from '@kestrel/agent-contract/artifacts';
import { ServiceRefusal } from './service.ts';

const READ_BATCH = 100;
const WRITE_BATCH = 8;
const PREFETCH_BATCH = 16;
const DEBOUNCE_MS = 250;
const RETRY_MS = 30_000;
/** Shared artifacts whose link is looked at in one pass, beyond those sent. */
const LINK_BATCH = 8;
/** How often the service's revision of a link is asked, to find a card behind the record (section 15). */
export const LINK_CHECK_MS = 10 * 60_000;
/**
 * How long an artifact that could not be sent (over the artifacts' budget, the account full, no object store, another
 * refusal) waits before it is tried again. Meanwhile it takes no place in a pass's batch, so the ones behind it go up.
 */
export const BLOCKED_RETRY_MS = 5 * 60_000;
/** How long the service is waited for when asked whether it holds a version; past it, that is not known yet. */
const SENT_CHECK_MS = 15_000;

/** Where the feed's place is kept, per list (so another account, or a new key's list, starts from the beginning). */
const cursorKey = (list: string) => `artifacts-feed|${list}`;
/** Other computers' pieces from records no longer on the service, each with the computer that put it there. */
const foreignKey = (list: string) => `artifacts-foreign|${list}`;
/** A keyring as artifacts' clean-up reads it. */
export interface Roster {
  /**
   * Each computer's membership: its device id and when the keyring added it (`membershipName`), so a device let in again
   * (a new entry) names its pieces apart from those of the membership that was removed.
   */
  devices: readonly string[];
  /** This computer's own membership, as above; null when the keyring here does not have it. */
  self: string | null;
  generation: number;
  version: number;
}

/** A computer's membership as pieces are named by it: its device and when the keyring it is in added it. */
export const membershipName = (device: string, addedAt: number): string => `${device}@${addedAt}`;

/** Whether keyring position `a` comes strictly after `b` (generation first, then version). */
const after = (a: readonly [number, number], b: readonly [number, number]): boolean => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

/**
 * Every computer this one has seen in a keyring of the account, with the newest keyring it was seen in: one missing from
 * a strictly newer keyring has left. An older keyring read again (a late answer) proves nothing.
 */
const seenKey = (list: string) => `artifacts-computers-seen|${list}`;
/** The name this computer's pieces last went under (`membershipName`). */
const uploaderKey = (list: string) => `artifacts-uploader|${list}`;
/** The names this computer's pieces went under before its current membership (pieces still to be put up again). */
const formerKey = (list: string) => `artifacts-uploader-former|${list}`;
/**
 * One such piece. The list has no cap of its own: every entry is a piece the service holds for the account, so it is
 * bounded by the account's room there, and letting one go would leave that piece held for good.
 */
interface ForeignPiece {
  id: string;
  /** The computer that named it, or null when the account's computers were not known when it was written down. */
  device: string | null;
  /** With no computer yet: the artifact and its versions, so whose it is can be worked out once the computers are known. */
  of?: { artifact: string; versions: { id: string; chunks: number }[] };
}
interface Cursor {
  seq: number;
  /** Read to the end once: this computer has read the account's artifacts. */
  ready: boolean;
}

export interface ArtifactsLink {
  api: HeldApi;
  objects: HeldObjects;
  key: ReadyKey;
  /** The service's public links; absent on a service from before them (nothing is shared then). */
  links?: HeldLinks;
}

export interface ArtifactsSyncDeps {
  registry: Background | null;
  store: ArtifactStore;
  /** Where the feed's cursor is kept, through the facade. */
  settings: Pick<Persistence, 'getSetting' | 'putSetting'>;
  /** The service and the account key while connected and set up; null otherwise. */
  link(): ArtifactsLink | null;
  /** Whether this computer is signed in to an account at all (no account: everything is local, nothing is said). */
  account(): boolean;
  keyFor(generation: number): Buffer;
  /**
   * Where a scope stands here: why an artifact of it stays on this computer (kept off), and the local project it
   * belongs to (for the project's tag, so deleting the project's held data takes its artifacts too).
   */
  placement(scope: ArtifactScope): Promise<{ keptOff: string | null; project: string | null }>;
  /** This computer's device id, for the project's tag. */
  device(): string | null;
  /**
   * The keyring this computer holds now: its devices (this one included) and where it stands (generation, then version),
   * or null while it is not known. Another computer's pieces are deleted here only once that computer is missing from a
   * keyring strictly newer than the last one it was seen in.
   */
  computers?(): Roster | null;
  pagedChanges?(): Promise<boolean>;
  /**
   * Whether the service keeps held objects (`config held.objects`) and how large one may be. Without it, records still
   * travel and every version stays here, not synced, with the reason. Absent: assumed, with one sealed piece's size.
   */
  objectStore?(): Promise<{ maxBytes: number } | null>;
  /** How long a change waits before a pass; tests make it long and run passes themselves. */
  debounceMs?: number;
  /**
   * Versions fetched ahead whatever their size: on a computer that takes factory work, the version in use of each
   * artifact a workflow names (kestrel-artifacts.md, section 6), so a run does not wait on a download.
   */
  wanted?(): Promise<readonly { record: ArtifactRecord; version: ArtifactVersion }[]>;
  /** The clock, for how long a blocked artifact waits; tests set it. */
  now?(): number;
  /**
   * Where the service serves public pages (`linkPageOrigin` of its config): null when it has public links off, never
   * another origin; throws when the service cannot be asked.
   */
  publicOrigin?(): Promise<string | null>;
}

/** What one artifact's send came to: the new total held, and whether nothing could be done for it (it waits a while). */
interface Sent {
  total: number;
  blocked: boolean;
}

const refusalText = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** The service refused for room: the account's (413 `held-full`), or every account's together (507 `storage-full`). */
const isFull = (error: ServiceRefusal) => error.code === 'held-full' || error.code === 'storage-full' || error.status === 507;
/** The service answered for itself and not for what was sent: signed out, too many requests, or a failure of its own. */
const isUnavailable = (error: ServiceRefusal) => !isFull(error) && (error.status === 401 || error.status === 429 || error.status >= 500);

export class ArtifactsSync {
  private readonly runner: Runner;
  private readonly unsubscribe: () => void;
  private pagedUnsupported = false;
  private readonly fetching = new Map<string, Promise<void>>();
  /** Artifacts that could not be sent, by id: when each is tried again. In memory: a restart tries them at once. */
  private readonly blocked = new Map<string, number>();
  /**
   * Why each version was not sent when its artifact last was, by artifact id then version id: a version saved since is not
   * in it, whatever the artifact's own `reason` says. In memory: a restart tries them at once.
   */
  private readonly refused = new Map<string, ReadonlyMap<string, string>>();
  /** The held body last written for each artifact, as its digest with the version it became: not written again unchanged. */
  private readonly written = new Map<string, { version: number; digest: string }>();
  /** When the service's revision of each artifact's link was last asked. In memory: a restart asks again. */
  private readonly linkChecked = new Map<string, number>();

  constructor(private readonly deps: ArtifactsSyncDeps) {
    this.runner = new Runner({
      registry: deps.registry, name: 'artifacts-sync', failure: 'could not sync the artifacts',
      pass: async () => {
        try {
          if (await this.pass()) this.kick();
          else this.runner.later(Math.max(RETRY_MS, this.deps.debounceMs ?? 0), undefined, { retry: true });
        } catch (error) {
          this.runner.later(Math.max(RETRY_MS, this.deps.debounceMs ?? 0), undefined, { retry: true });
          throw error;
        } finally {
          this.deps.store.passEnded();
        }
      },
    });
    this.unsubscribe = deps.store.onChange((_id, from) => {
      if (from === 'here') this.kick();
    });
    deps.store.useAcross({
      fetch: (r, v) => this.fetch(r, v), place: (r) => this.place(r), sent: (r, v) => this.sent(r, v), storage: () => this.storage(), dropFetchable: (ask) => this.dropFetchable(ask),
      share: { make: (r, days) => this.makeLink(r, days), end: (r) => this.endLink(r), view: (r) => this.shareView(r) },
    });
  }

  kick(): void {
    this.runner.later(this.deps.debounceMs ?? DEBOUNCE_MS, undefined);
  }

  close(): Promise<void> {
    this.unsubscribe();
    this.deps.store.useAcross(null);
    return this.runner.close();
  }

  private list(key: ReadyKey): string {
    return tagOf(key.idKey, ARTIFACT_LABELS.list);
  }

  private remoteId(key: ReadyKey, artifactId: string): string {
    return tagOf(key.idKey, ARTIFACT_LABELS.record(artifactId));
  }

  private async cursor(list: string): Promise<Cursor> {
    try {
      const raw = JSON.parse((await this.deps.settings.getSetting(cursorKey(list))) ?? 'null') as Partial<Cursor> | null;
      return { seq: typeof raw?.seq === 'number' ? raw.seq : 0, ready: raw?.ready === true };
    } catch {
      return { seq: 0, ready: false };
    }
  }

  /** Whether this computer has read the account's artifacts to the end once (false with no link to ask). */
  async read(): Promise<boolean> {
    const link = this.deps.link();
    return link ? (await this.cursor(this.list(link.key))).ready : false;
  }

  private opened(key: ReadyKey, held: HeldRecord): HeldArtifact {
    if (!held.body) throw new Error('An artifact record is missing its sealed body.');
    const artifact = asHeldArtifact(openRecord(this.deps.keyFor(held.generation), held.body, 'record', held.id, held.generation));
    if (!artifact || this.remoteId(key, artifact.record.id) !== held.id) throw new Error('An artifact record did not match its address.');
    return artifact;
  }

  private page(api: HeldApi, list: string, since: number, paged: boolean) {
    return api.changePage(list, since, READ_BATCH, paged && !this.pagedUnsupported).catch((error: unknown) => {
      if (!(paged && !this.pagedUnsupported && error instanceof ServiceRefusal && error.status === 400)) throw error;
      this.pagedUnsupported = true;
      return api.changePage(list, since, READ_BATCH);
    });
  }

  /** One bounded read of the feed, then one bounded set of uploads and fetches. True when there is more to do now. */
  async pass(): Promise<boolean> {
    const link = this.deps.link();
    if (!link) return false;
    const { api, key } = link;
    const list = this.list(key);
    const paged = !this.pagedUnsupported && (await this.deps.pagedChanges?.()) === true;
    const cursor = await this.cursor(list);
    const feed = await this.page(api, list, cursor.seq, paged);
    const changes = feed.changes.slice(0, READ_BATCH);
    const newest = new Map(changes.map((change) => [change.id, change]));
    const wanted = [...newest.values()].filter((change) => !change.deleted);
    const bodies = new Map((await api.readRecords(wanted, true)).map((row) => [row.id, row]));
    const reading = feed.more || feed.changes.length > changes.length;
    // A record can be deleted between the feed and its body: the feed says so later, so only what was read is taken in.
    let missing = false;
    const gone: string[] = [];
    for (const change of newest.values()) {
      if (change.deleted) {
        gone.push(change.id);
        continue;
      }
      const row = bodies.get(change.id);
      if (!row) {
        missing = true;
        continue;
      }
      try {
        await this.deps.store.takeIn(this.opened(key, row), row.version ?? 0);
      } catch (error) {
        // One that cannot be opened or does not match is no use here; the rest still are.
        if (error instanceof ServiceRefusal) throw error;
        console.error(`[kestrel] an artifact record could not be read: ${refusalText(error)}`);
      }
    }
    if (gone.length) await this.gone(link, new Set(gone));
    if (missing) return true;
    const seq = reading ? changes.at(-1)?.seq ?? cursor.seq : feed.next;
    await this.deps.settings.putSetting(cursorKey(list), JSON.stringify({ seq, ready: cursor.ready || !reading } satisfies Cursor));
    if (reading) return true;
    // An artifact past its expiry moves to Removed, and a removed one past its 30 days is purged, by whichever computer
    // notices first, once it has read the account (so a later expiry or restore from elsewhere is seen first).
    await this.deps.store.expireDue();
    await this.deps.store.purgeExpired();
    const sending = await this.upload(link);
    const linking = sending ? false : await this.checkLinks(link);
    const fetching = await this.prefetch();
    return sending || linking || fetching;
  }

  /**
   * Records no longer on Kestrel Connect (kept off, or withdrawn by the computer that saved them). One whose bytes are
   * nowhere here is forgotten, since it could not be opened; one with bytes here is owed again unless it is kept off.
   * The pieces this computer put there that will not be sent again (a withdrawal cut short, a partly sent version) are
   * deleted first, so their list is never lost: a failed delete throws, the feed is not moved on, and the departure is
   * taken again. Only this computer's own pieces are ever deleted (`ownIds`), so a departure read late never takes a piece
   * another computer has since published again: those have ids of their own.
   */
  private async gone(link: ArtifactsLink, ids: Set<string>): Promise<void> {
    for (const record of await this.deps.store.list()) {
      if (!ids.has(this.remoteId(link.key, record.id))) continue;
      const here = keptVersions(record).some((v) => this.deps.store.hasBytes(v));
      const { keptOff } = here ? await this.deps.placement(record.scope) : { keptOff: null };
      const resent = here && !keptOff;
      const all = this.knownIds(link.key, record, await this.deps.store.syncState(record.id));
      const own = this.ownIds(link.key, record);
      const leftover = all.filter((id) => own.has(id));
      // Its link first, so no card lists a piece about to go.
      if (!resent) await this.takeLinkDown(link, record.id);
      if (!resent && leftover.length) await link.objects.deleteMany(leftover);
      // Another computer's pieces of a record that is gone: deleted now when that computer has left the account, else
      // written down until it does (it deletes them itself when it reads the departure).
      await this.leaveForeign(link, record, all.filter((id) => !own.has(id)));
      if (!here) {
        await this.deps.store.forget(record.id);
        continue;
      }
      // Sent again: its pieces go up again under the same ids, and the rest of this computer's are listed for that send to
      // delete once its record is written (it keeps those the record points to).
      await this.deps.store.updateSync(record.id, (s) => ({ ...s, remote: null, objects: {}, sent: {}, orphans: resent ? leftover : [], pending: keptOff ? s.pending : true }));
    }
  }

  private projectTag(key: ReadyKey, project: string | null): string | null {
    const device = this.deps.device();
    return project && device ? tagOf(key.idKey, `project|${device}|${project}`) : null;
  }

  /** Sends what is owed, a few artifacts a pass; deletes what was dropped and withdraws what is now kept off. */
  private async upload(link: ArtifactsLink): Promise<boolean> {
    // Every computer of the keyring is noted on every pass, so one that leaves later is known to have left.
    await this.roster(link.key);
    await this.moveToNewName(link);
    await this.sweepForeign(link);
    const records = await this.deps.store.list();
    const states = await this.deps.store.syncStates();
    const state = (id: string) => states.get(id) ?? { pending: true, remote: null, reason: null, objects: {}, sent: {}, orphans: [] };
    // The pieces a version had partly sent before it was dropped (or the upload stopped) are deleted first.
    for (const record of records) {
      const s = state(record.id);
      const kept = new Set(keptVersions(record).map((v) => v.id));
      const stale = Object.keys(s.sent).filter((v) => !kept.has(v));
      if (!stale.length) continue;
      const ids = stale.flatMap((v) => this.partialIds(link.key, record, v, s.sent[v]!));
      if (ids.length) await link.objects.deleteMany(ids);
      const next = await this.deps.store.updateSync(record.id, (now) => ({ ...now, sent: Object.fromEntries(Object.entries(now.sent).filter(([v]) => !stale.includes(v))) }));
      states.set(record.id, next);
    }
    let total = heldBytes(records.map((record) => ({ record, objects: state(record.id).objects })));
    const owed = records.filter((r) => {
      const s = state(r.id);
      return s.pending || s.orphans.length > 0 || s.remote !== null;
    });
    let done = 0;
    const now = this.now();
    for (const record of owed) {
      if (done >= WRITE_BATCH) return true;
      const before = state(record.id);
      // Where it belongs first: one now kept off is taken off Kestrel Connect at once, whatever wait an upload of it had.
      const { keptOff, project } = await this.deps.placement(record.scope);
      if (keptOff) {
        this.blocked.delete(record.id);
        if (before.remote !== null || before.orphans.length || Object.keys(before.objects).length || Object.keys(before.sent).length) {
          await this.withdraw(link, record);
          done += 1;
        }
        continue;
      }
      // One that could not be sent waits its time and takes no place in the batch, so those behind it go up.
      if ((this.blocked.get(record.id) ?? 0) > now) continue;
      if (!before.pending && before.orphans.length === 0) continue;
      const sent = await this.send(link, record.id, this.projectTag(link.key, project), total);
      total = sent.total;
      if (sent.blocked) {
        this.blocked.set(record.id, now + BLOCKED_RETRY_MS);
        continue;
      }
      this.blocked.delete(record.id);
      done += 1;
    }
    // A blocked one is tried again on the first pass after its wait (the runner's retry comes back meanwhile).
    return false;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  /**
   * Takes an artifact's record and pieces off Kestrel Connect (its project or factory is now kept off); kept here. Every
   * piece it may have there is written down first, as orphans, before the record is deleted (the manifests are kept until
   * it is): a withdrawal cut short (a
   * failed delete, a quit) leaves that list, which the next pass, or the record's departure, finishes from.
   */
  private async withdraw(link: ArtifactsLink, record: ArtifactRecord): Promise<void> {
    // Only listed: what is held and partly sent stays as it is until the record is gone, so a withdrawal that stops before
    // then (and the artifact shared again) still has the manifest of every version on the service, bytes here or not.
    const listed = await this.deps.store.updateSync(record.id, (s) => ({ ...s, orphans: this.knownIds(link.key, record, s) }));
    // Its public link goes before its pieces (a project kept off takes its links with its records).
    await this.takeLinkDown(link, record.id);
    await link.api.deleteRecord(this.remoteId(link.key, record.id)).catch((error: unknown) => {
      if (!(error instanceof ServiceRefusal && error.status === 404)) throw error;
    });
    const own = this.ownIds(link.key, record);
    const mine = listed.orphans.filter((id) => own.has(id));
    if (mine.length) await link.objects.deleteMany(mine);
    await this.leaveForeign(link, record, listed.orphans.filter((id) => !own.has(id)));
    await this.deps.store.updateSync(record.id, (s) => ({ ...s, remote: null, objects: {}, sent: {}, orphans: [], reason: null, pending: true }));
  }

  /**
   * Every piece of an artifact this computer put on Kestrel Connect, as far as it knows: held, owed a delete, or partly
   * sent. Never another computer's: those are deleted by the computer that put them there.
   */
  private cleanupIds(key: ReadyKey, record: ArtifactRecord, state: ArtifactSyncState): string[] {
    const own = this.ownIds(key, record);
    return this.knownIds(key, record, state).filter((id) => own.has(id));
  }

  /** Every piece of an artifact this computer knows of on Kestrel Connect: held (its own or another's), owed a delete, partly sent. */
  private knownIds(key: ReadyKey, record: ArtifactRecord, state: ArtifactSyncState): string[] {
    const partly = Object.entries(state.sent).flatMap(([v, count]) => this.partialIds(key, record, v, count));
    return [...new Set([...Object.values(state.objects).flat().map((o) => o.id), ...state.orphans, ...partly])];
  }

  /**
   * The computers whose pieces may be told apart here: those of the keyring this computer holds now, and those it saw in
   * a keyring it accepted before that are in it no longer, which is the one proof that a computer has left the account
   * (a keyring is signed and only moves on). Null while the keyring is not known. A computer that joined and is not yet in
   * the keyring here is in neither, so its pieces are never taken for a departed computer's.
   */
  private async roster(key: ReadyKey): Promise<{ current: Set<string>; retired: Set<string> } | null> {
    const ring = this.deps.computers?.() ?? null;
    if (!ring || ring.devices.length === 0) return null;
    const at: [number, number] = [ring.generation, ring.version];
    const current = new Set([...ring.devices, ...(ring.self ? [ring.self] : [])]);
    const raw = JSON.parse((await this.deps.settings.getSetting(seenKey(this.list(key)))) ?? '{}') as unknown;
    const seen: Record<string, [number, number]> = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [d, pos] of Object.entries(raw)) if (Array.isArray(pos) && pos.length === 2 && pos.every((n) => Number.isFinite(n))) seen[d] = [pos[0], pos[1]];
    }
    let changed = false;
    for (const d of current) {
      if (!seen[d] || after(at, seen[d]!)) {
        seen[d] = at;
        changed = true;
      }
    }
    if (changed) await this.deps.settings.putSetting(seenKey(this.list(key)), JSON.stringify(seen));
    return { current, retired: new Set(Object.entries(seen).filter(([d, last]) => !current.has(d) && after(at, last)).map(([d]) => d)) };
  }

  /** Which of these computers named each id an artifact's pieces could have. */
  private namers(key: ReadyKey, devices: Iterable<string>, artifact: string, versions: readonly { id: string; chunks: number }[]): Map<string, string> {
    const out = new Map<string, string>();
    for (const device of devices) for (const v of versions) for (let n = 0; n < Math.max(v.chunks, 1); n++) out.set(tagOf(key.idKey, ARTIFACT_LABELS.object(artifact, v.id, device, n)), device);
    return out;
  }

  /**
   * The pieces some record here still points to, as far as this computer has read: never deleted as another's. `except`:
   * the artifact being let go, whose own list is what is being cleaned up (a record still on the service is never that).
   */
  private async livePieces(except: string | null): Promise<Set<string>> {
    const live = new Set<string>();
    for (const [id, s] of await this.deps.store.syncStates()) if (id !== except) for (const placed of Object.values(s.objects)) for (const o of placed) live.add(o.id);
    return live;
  }

  /**
   * Other computers' pieces of a record no longer on the service, or of versions it no longer points to. One named by a
   * computer that has left the account (`roster`: seen in a keyring here before, not in the current one) will never be
   * deleted by it, so it is deleted here. Every other is written down: one whose computer is in the account until that
   * computer leaves (it deletes them itself when it reads the change), one whose computer cannot be told yet with what is
   * needed to tell it later. Never deleted for want of a match, and never a piece a record here points to (`gone`: the
   * artifact's own record is no longer on the service).
   */
  private async leaveForeign(link: ArtifactsLink, record: ArtifactRecord, ids: readonly string[], gone = true): Promise<void> {
    if (!ids.length) return;
    const versions = record.versions.map((v) => ({ id: v.id, chunks: v.chunks }));
    const roster = await this.roster(link.key);
    const namers = roster ? this.namers(link.key, [...roster.current, ...roster.retired], record.id, versions) : new Map<string, string>();
    const live = await this.livePieces(gone ? record.id : null);
    const book = await this.foreignBook(link.key);
    const known = new Set(book.map((p) => p.id));
    const now: string[] = [];
    const later: ForeignPiece[] = [];
    for (const id of ids) {
      if (live.has(id)) continue;
      const device = namers.get(id) ?? null;
      if (device !== null && roster?.retired.has(device)) now.push(id);
      else if (!known.has(id)) later.push(device === null ? { id, device, of: { artifact: record.id, versions } } : { id, device });
    }
    if (now.length) await link.objects.deleteMany(now);
    if (later.length) await this.saveForeign(link.key, [...book, ...later]);
  }

  /**
   * Tells whose each written-down piece with no computer yet is, where the keyring here now says, and deletes the pieces
   * whose computer has left the account, unless a record here points to them again. The rest stay written down.
   */
  private async sweepForeign(link: ArtifactsLink): Promise<void> {
    const book = await this.foreignBook(link.key);
    if (!book.length) return;
    const roster = await this.roster(link.key);
    if (!roster) return;
    const devices = [...roster.current, ...roster.retired];
    const resolved = book.map((p): ForeignPiece => {
      if (p.device !== null || !p.of) return p;
      const device = this.namers(link.key, devices, p.of.artifact, p.of.versions).get(p.id) ?? null;
      return device === null ? p : { id: p.id, device };
    });
    const live = await this.livePieces(null);
    const gone = resolved.filter((p) => p.device !== null && roster.retired.has(p.device));
    const doomed = gone.filter((p) => !live.has(p.id)).map((p) => p.id);
    if (doomed.length) await link.objects.deleteMany(doomed);
    const done = new Set(gone.map((p) => p.id));
    const next = resolved.filter((p) => !done.has(p.id));
    if (gone.length || next.some((p, i) => p !== book[i])) await this.saveForeign(link.key, next);
  }

  private async foreignBook(key: ReadyKey): Promise<ForeignPiece[]> {
    const raw = JSON.parse((await this.deps.settings.getSetting(foreignKey(this.list(key)))) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((p): p is ForeignPiece => typeof p?.id === 'string' && (typeof p.device === 'string' || p.device === null) && (p.of === undefined || (typeof p.of?.artifact === 'string' && Array.isArray(p.of.versions)))) : [];
  }

  private async saveForeign(key: ReadyKey, book: readonly ForeignPiece[]): Promise<void> {
    await this.deps.settings.putSetting(foreignKey(this.list(key)), JSON.stringify(book));
  }

  /** The name this computer's pieces go under now: its membership of the keyring (`Roster.self`), else its device. */
  private uploader(): string {
    return this.deps.computers?.()?.self ?? this.deps.device() ?? 'none';
  }

  /**
   * When this computer's membership changed (it was let into the keyring again), the old name is remembered and every
   * artifact with a version held under it is owed a send: `send` puts that version's pieces up again under the new name
   * while the record still points to the old ones, switches the manifest only once every new piece is up, and the old
   * pieces are let go (as another's: the membership that put them there has left) only after a record pointing to the
   * new ones is written. If the service has no room for the second copy, the old manifest simply stays.
   */
  private async moveToNewName(link: ArtifactsLink): Promise<void> {
    const now = this.deps.computers?.()?.self ?? null;
    if (!now) return;
    const at = uploaderKey(this.list(link.key));
    const before = await this.deps.settings.getSetting(at);
    if (before === now) return;
    if (before) {
      const former = [...new Set([...(await this.formerNames(link.key)), before])].filter((n) => n !== now);
      await this.deps.settings.putSetting(formerKey(this.list(link.key)), JSON.stringify(former));
      const states = await this.deps.store.syncStates();
      for (const record of await this.deps.store.list()) {
        const state = states.get(record.id);
        if (!state) continue;
        const old = this.formerIds(link.key, record, former);
        const moving = keptVersions(record).some((v) => this.deps.store.hasBytes(v) && (state.objects[v.id] ?? []).some((o) => old.has(o.id)));
        if (moving) await this.deps.store.updateSync(record.id, (s) => ({ ...s, pending: true }));
      }
    }
    await this.deps.settings.putSetting(at, now);
  }

  /** The names this computer's pieces went under before its current membership. */
  private async formerNames(key: ReadyKey): Promise<string[]> {
    const raw = JSON.parse((await this.deps.settings.getSetting(formerKey(this.list(key)))) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string') : [];
  }

  /** Every id this computer gave a piece of the artifact under a former name. */
  private formerIds(key: ReadyKey, record: ArtifactRecord, former: readonly string[]): Set<string> {
    return new Set(former.flatMap((name) => record.versions.flatMap((v) => Array.from({ length: Math.max(v.chunks, 1) }, (_, n) => tagOf(key.idKey, ARTIFACT_LABELS.object(record.id, v.id, name, n))))));
  }

  /** The id of piece `n` of a version as this computer names it (`ARTIFACT_LABELS.object`). */
  private pieceId(key: ReadyKey, artifactId: string, versionId: string, n: number): string {
    return tagOf(key.idKey, ARTIFACT_LABELS.object(artifactId, versionId, this.uploader(), n));
  }

  /** Every id this computer could have given a piece of the artifact: the only pieces it ever deletes. */
  private ownIds(key: ReadyKey, record: ArtifactRecord): Set<string> {
    return new Set(record.versions.flatMap((v) => Array.from({ length: Math.max(v.chunks, 1) }, (_, n) => this.pieceId(key, record.id, v.id, n))));
  }

  /**
   * The ids of the pieces a version may have on Kestrel Connect from an upload that did not finish: those counted as sent
   * and the one after, which may have gone up just before it stopped (an id not held is no error to delete).
   */
  private partialIds(key: ReadyKey, record: ArtifactRecord, versionId: string, sent: number): string[] {
    const chunks = record.versions.find((v) => v.id === versionId)?.chunks ?? sent + 1;
    const upTo = Math.min(Math.max(sent, 0) + 1, Math.max(chunks, 1));
    return Array.from({ length: upTo }, (_, n) => this.pieceId(key, record.id, versionId, n));
  }

  /** One artifact: merged with the account's copy, its new versions' pieces up, its record written. Answers the new total held. */
  private async send(link: ArtifactsLink, id: string, project: string | null, heldBefore: number): Promise<Sent> {
    const { api, objects, key } = link;
    const remoteId = this.remoteId(key, id);
    const [row] = await api.readRecords([remoteId], true);
    let state = await this.deps.store.syncState(id);
    if (row && row.version !== state.remote) {
      await this.deps.store.takeIn(this.opened(key, row), row.version ?? 0);
      state = await this.deps.store.syncState(id);
    }
    const record = await this.deps.store.get(id);
    if (!record) return { total: heldBefore, blocked: false };
    if (!row && state.remote !== null) {
      // Its record left the service and the departure is not read yet: another computer's pieces may be going with it,
      // so only this computer's own are named again; the rest go up from the bytes here, or wait for whoever has them.
      const own = this.ownIds(key, record);
      state = await this.deps.store.updateSync(id, (s) => ({ ...s, remote: null, objects: Object.fromEntries(Object.entries(s.objects).filter(([, placed]) => placed.every((o) => own.has(o.id)))) }));
    }
    let total = heldBefore;
    let reason: string | null = null;
    let progressed = false;
    /** The versions turned down on this try, each for its own reason. */
    const refused = new Map<string, string>();
    const former = this.formerIds(key, record, await this.formerNames(key));
    for (const version of keptVersions(record)) {
      // Held under a former name of this computer's: put up again under the current one, the record meanwhile still
      // pointing to the old pieces (the manifest switches below, once every new piece is up).
      const moving = this.deps.store.hasBytes(version) && (state.objects[version.id] ?? []).some((o) => former.has(o.id));
      if (state.objects[version.id]?.length === version.chunks && !moving) continue;
      // Not here: the computer that has its bytes sends it.
      if (!this.deps.store.hasBytes(version)) continue;
      const sizes = pieceSizes(version.size, version.chunks, ARTIFACT_CHUNK_BYTES);
      const size = sizes.reduce((a, b) => a + b, 0);
      if (total + size > ARTIFACTS_HELD_MAX_BYTES) {
        reason = ARTIFACT_SYNC_WORDS.budget;
        refused.set(version.id, reason);
        continue;
      }
      const store = this.deps.objectStore ? await this.deps.objectStore() : { maxBytes: ARTIFACT_CHUNK_BYTES + ARTIFACT_TAG_BYTES };
      if (!store) {
        // The service keeps no pieces at all: that is every version's answer, not only this one's.
        reason = ARTIFACT_SYNC_WORDS.noObjects;
        for (const v of keptVersions(record)) if (state.objects[v.id]?.length !== v.chunks && !refused.has(v.id)) refused.set(v.id, reason);
        break;
      }
      if (sizes.some((n) => n > store.maxBytes)) {
        reason = ARTIFACT_SYNC_WORDS.noObjects;
        refused.set(version.id, reason);
        continue;
      }
      const ids = sizes.map((_, n) => this.pieceId(key, id, version.id, n));
      try {
        // Going on where it stopped: from the first piece the service does not have, of those sent before.
        // Counted before the first piece goes up, so a piece the service kept while its answer was lost (or Kestrel stopped)
        // is still known, to be deleted if the version is dropped or withdrawn before it finishes (`partialIds`).
        if (state.sent[version.id] === undefined) state = await this.deps.store.updateSync(id, (s) => ({ ...s, sent: { ...s.sent, [version.id]: 0 } }));
        let from = state.sent[version.id] ?? 0;
        if (from > 0) {
          const there = await objects.existing(ids.slice(0, from));
          from = ids.slice(0, from).findIndex((oid) => !there.has(oid));
          if (from < 0) from = state.sent[version.id]!;
        }
        for (let n = from; n < version.chunks; n++) {
          await objects.put(ids[n]!, this.deps.store.sealedPiece(version.id, n), project);
          progressed = true;
          state = await this.deps.store.updateSync(id, (s) => ({ ...s, sent: { ...s.sent, [version.id]: n + 1 } }));
        }
      } catch (error) {
        if (!(error instanceof ServiceRefusal)) throw error;
        reason = isFull(error) ? ARTIFACT_SYNC_WORDS.full : error.message;
        // The service itself is not taking anything now: nothing is known of any version, this one included.
        if (isUnavailable(error)) break;
        // Only this version's answer: a smaller one after it may still fit.
        refused.set(version.id, reason);
        continue;
      }
      const placed = ids.map((oid, n) => ({ id: oid, bytes: sizes[n]! }));
      state = await this.deps.store.updateSync(id, (s) => {
        const sent = { ...s.sent };
        delete sent[version.id];
        // What it replaces is let go only after a record pointing to the new pieces is written (the cleanup below).
        const now = new Set(placed.map((o) => o.id));
        const replaced = (s.objects[version.id] ?? []).map((o) => o.id).filter((o) => !now.has(o));
        return { ...s, objects: { ...s.objects, [version.id]: placed }, sent, orphans: [...new Set([...s.orphans, ...replaced])] };
      });
      total += size;
    }

    this.refused.set(id, refused);
    const body = await this.heldOf(record, state);
    const digest = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    const last = this.written.get(id);
    // Nothing went up and the record on the service is the one written last, with the same body: not written again.
    if (!progressed && reason !== null && row && last && last.version === row.version && last.digest === digest && state.remote === row.version) {
      await this.deps.store.updateSync(id, (s) => ({ ...s, reason }));
      return { total, blocked: true };
    }
    try {
      await api.putRecord(remoteId, { generation: key.generation, list: this.list(key), session: null, project, ifVersion: row?.version ?? null, body: sealRecord(key.adk, 'record', remoteId, key.generation, body) });
    } catch (error) {
      if (!(error instanceof ServiceRefusal)) throw error;
      if (error.code === 'record-changed') {
        // Another computer wrote it since: read, merged and sent on the next pass.
        this.kick();
        return { total, blocked: false };
      }
      const refusal = isFull(error) ? ARTIFACT_SYNC_WORDS.full : error.message;
      // The pieces are up and the record that names them is not: none of the versions it lists got there by it.
      const listed = keptVersions(record).filter((v) => state.objects[v.id]?.length === v.chunks);
      this.refused.set(id, new Map([...refused, ...(isUnavailable(error) ? [] : listed.map((v) => [v.id, refusal] as const))]));
      await this.deps.store.updateSync(id, (s) => ({ ...s, reason: refusal }));
      return { total, blocked: true };
    }
    this.written.set(id, { version: (row?.version ?? 0) + 1, digest });
    const left = keptVersions(record).some((v) => this.deps.store.hasBytes(v) && (state.objects[v.id]?.length !== v.chunks || (state.objects[v.id] ?? []).some((o) => former.has(o.id))));
    state = await this.deps.store.updateSync(id, (s) => ({ ...s, remote: (row?.version ?? 0) + 1, reason, pending: left }));
    // The card after the record (section 15), and a version taken off it before its pieces are deleted: while the
    // service has not taken the card, the pieces it may still list stay.
    const linked = await this.keepLink(link, record, project, true);
    state = await this.deps.store.syncState(id);
    if (linked && state.orphans.length) {
      // Never a piece the record just written points to: one listed by a withdrawal that did not finish (its record
      // delete failed, then the artifact was shared again) is live again under the same id, and leaves the list unharmed.
      const live = new Set(Object.values(state.objects).flat().map((o) => o.id));
      const handled = new Set(state.orphans);
      const own = this.ownIds(key, record);
      // Another computer's are left to it; this computer's that the record points to again stay.
      const doomed = state.orphans.filter((o) => own.has(o) && !live.has(o));
      if (doomed.length) await objects.deleteMany(doomed);
      await this.leaveForeign(link, record, state.orphans.filter((o) => !own.has(o) && !live.has(o)), false);
      await this.deps.store.updateSync(id, (s) => ({ ...s, orphans: s.orphans.filter((o) => !handled.has(o)) }));
    }
    return { total, blocked: !progressed && reason !== null };
  }

  /** The record's held body: versions whose pieces are all up (and the dropped ones), each with its manifest. */
  private async heldOf(record: ArtifactRecord, state: ArtifactSyncState): Promise<HeldArtifact> {
    const dropped = new Set(record.dropped);
    const manifests: Record<string, VersionManifest> = {};
    const versions: ArtifactVersion[] = [];
    for (const v of record.versions) {
      if (dropped.has(v.id)) {
        versions.push(v);
        continue;
      }
      const placed = state.objects[v.id];
      if (placed?.length !== v.chunks) continue;
      manifests[v.id] = { key: (await this.deps.store.contentKey(record, v)).toString('base64'), objects: placed };
      versions.push(v);
    }
    return { v: 1, record: { ...this.deps.store.heldRecord(record), versions }, manifests };
  }

  /** Small versions not here yet, fetched in the background so they open at once (section 6). */
  private async prefetch(): Promise<boolean> {
    const states = await this.deps.store.syncStates();
    let fetched = 0;
    const sent = (record: ArtifactRecord, version: ArtifactVersion) => states.get(record.id)?.objects[version.id]?.length === version.chunks;
    // What workflows run, first and whatever its size.
    for (const { record, version } of (await this.deps.wanted?.().catch(() => [])) ?? []) {
      if (this.deps.store.hasBytes(version) || !sent(record, version)) continue;
      if (fetched >= PREFETCH_BATCH) return true;
      fetched += 1;
      try {
        await this.fetch(record, version);
      } catch {
        // Tried again on a later pass; the stage that needs it says why it cannot be fetched.
      }
    }
    for (const record of await this.deps.store.list()) {
      if (isRemoved(record)) continue;
      for (const version of keptVersions(record)) {
        if (version.size >= ARTIFACT_PREFETCH_BYTES || this.deps.store.hasBytes(version)) continue;
        if (states.get(record.id)?.objects[version.id]?.length !== version.chunks) continue;
        if (fetched >= PREFETCH_BATCH) return true;
        fetched += 1;
        try {
          await this.fetch(record, version);
        } catch {
          // Tried again on a later pass; opening it says why it cannot be fetched.
        }
      }
    }
    return false;
  }

  /**
   * A version's pieces fetched from Kestrel Connect, those not here yet, each opened under its key before it is kept.
   * One fetch per version at a time. Refused, with why, when it cannot be.
   */
  fetch(record: ArtifactRecord, version: ArtifactVersion): Promise<void> {
    const running = this.fetching.get(version.id);
    if (running) return running;
    const run = this.fetchNow(record, version).finally(() => this.fetching.delete(version.id));
    this.fetching.set(version.id, run);
    return run;
  }

  private async fetchNow(record: ArtifactRecord, version: ArtifactVersion): Promise<void> {
    const words = (why: string) => new Refused(ARTIFACT_SYNC_WORDS.notHere(artifactName(record), versionNumber(record, version.id), why));
    if (!this.deps.account()) throw words(ARTIFACT_SYNC_WORDS.noAccount);
    const placed = (await this.deps.store.syncState(record.id)).objects[version.id];
    if (placed?.length !== version.chunks) throw words(ARTIFACT_SYNC_WORDS.notHeld);
    const link = this.deps.link();
    if (!link) throw words(ARTIFACT_SYNC_WORDS.offline);
    for (let n = 0; n < version.chunks; n++) {
      if (this.deps.store.hasPiece(version.id, n)) continue;
      let sealed: Buffer | null;
      try {
        sealed = await link.objects.get(placed[n]!.id);
      } catch (error) {
        throw words(error instanceof ServiceRefusal ? error.message : ARTIFACT_SYNC_WORDS.offline);
      }
      if (!sealed) throw words(ARTIFACT_SYNC_WORDS.notHeld);
      try {
        await this.deps.store.keepPiece(record, version, n, sealed);
      } catch {
        throw new Refused(`“${artifactName(record)}” cannot be opened on this computer: a piece fetched from Kestrel Connect does not check out.`);
      }
    }
  }

  /**
   * The low-disk pass's first step (kestrel-artifacts.md, section 9): the local pieces of versions this computer can
   * fetch again, largest first, until `enough`. A version goes only when it is not in use (being read, or a version a
   * workflow runs and this computer fetches ahead), not kept off, its manifest's every piece is known here, and the
   * service says just now that it has every one of them. What exists only here is never dropped. Versions under the
   * background-fetch size are left: they would come straight back. Nothing without the service to ask.
   */
  async dropFetchable(ask: DropAsk): Promise<Dropped> {
    const link = this.deps.link();
    if (!link || !this.deps.account()) return NOTHING_DROPPED;
    const states = await this.deps.store.syncStates();
    const wanted = new Set(((await this.deps.wanted?.().catch(() => [])) ?? []).map((w) => w.version.id));
    const candidates: { record: ArtifactRecord; version: ArtifactVersion; ids: string[] }[] = [];
    for (const record of await this.deps.store.list()) {
      if ((await this.deps.placement(record.scope)).keptOff) continue;
      const placed = states.get(record.id)?.objects ?? {};
      for (const version of keptVersions(record)) {
        if (version.size < ARTIFACT_PREFETCH_BYTES || wanted.has(version.id) || this.deps.store.inUse(version.id) || !this.deps.store.hasBytes(version)) continue;
        const ids = (placed[version.id] ?? []).map((o) => o.id);
        if (ids.length !== version.chunks) continue;
        candidates.push({ record, version, ids });
      }
    }
    candidates.sort((a, b) => b.version.size - a.version.size);
    let versions = 0;
    let bytes = 0;
    for (const { version, ids } of candidates) {
      if (ask.enough()) break;
      let there: Set<string>;
      try {
        there = await link.objects.existing(ids);
      } catch {
        // The service cannot say: keep it.
        continue;
      }
      if (!ids.every((id) => there.has(id))) continue;
      const freed = ask.dryRun ? version.size + version.chunks * ARTIFACT_TAG_BYTES : this.deps.store.dropLocal(version);
      if (!freed) continue;
      versions += 1;
      bytes += freed;
    }
    return { versions, bytes };
  }

  // ---- public links (kestrel-artifacts.md, section 15) ------------------------------------------------------------

  /** The card an artifact's link shows now: every kept version whose pieces are all on the service, with its revision. */
  private async cardFor(key: ReadyKey, record: ArtifactRecord): Promise<{ card: LinkCard; text: string; revision: string; objects: string[] }> {
    const state = await this.deps.store.syncState(record.id);
    const keys = new Map<string, string>();
    for (const v of keptVersions(record)) {
      if (state.objects[v.id]?.length !== v.chunks) continue;
      try {
        keys.set(v.id, (await this.deps.store.contentKey(record, v)).toString('base64'));
      } catch {
        // No key here for it: left off the card until this computer has one.
      }
    }
    const card = linkCardOf(record, (v) => (keys.has(v) ? { key: keys.get(v)!, objects: state.objects[v]!.map((o) => o.id) } : null));
    const text = linkCardText(card);
    const revision = tagOf(key.idKey, `artifact-link-card|${createHash('sha256').update(text).digest('hex')}`);
    return { card, text, revision, objects: card.versions.flatMap((v) => v.objects) };
  }

  /** Takes down the link this computer last put up for an artifact, if any (one already gone is no error). */
  private async takeLinkDown(link: ArtifactsLink, artifactId: string): Promise<void> {
    const up = (await this.deps.store.syncState(artifactId)).link;
    if (!up) return;
    if (link.links) await link.links.delete(up.id);
    await this.deps.store.updateSync(artifactId, (s) => ({ ...s, link: null }));
  }

  /**
   * Brings the service's link for one artifact in line with its record: the old one taken down when it was ended,
   * replaced, expired or the artifact removed; the card written when it is behind. `wrote`: this computer just wrote the
   * record, so a card that differs from the one it last put is written at once; otherwise the service is asked first,
   * and only a card behind (or none) is written. False when the service refused (said in `linkReason`): the pieces a
   * card may list are then kept.
   */
  private async keepLink(link: ArtifactsLink, record: ArtifactRecord, project: string | null, wrote: boolean): Promise<boolean> {
    if (!link.links) return true;
    try {
      const state = await this.deps.store.syncState(record.id);
      const live = liveLink(record, this.now()) ? this.deps.store.linkOf(record) : null;
      if (state.link && (!live || state.link.id !== live.id)) await this.takeLinkDown(link, record.id);
      if (!live) {
        if (state.linkReason) await this.deps.store.updateSync(record.id, (s) => ({ ...s, linkReason: null }));
        return true;
      }
      const built = await this.cardFor(link.key, record);
      const mine = state.link?.id === live.id ? state.link.revision : null;
      let behind = mine !== built.revision;
      const due = this.now() - (this.linkChecked.get(record.id) ?? -Infinity) >= LINK_CHECK_MS;
      if ((behind && !wrote) || (!behind && due)) {
        const held = await link.links.get(live.id);
        this.linkChecked.set(record.id, this.now());
        behind = !held || held.revision !== built.revision || held.expiresAt !== live.until;
        if (!behind && mine !== built.revision) await this.deps.store.updateSync(record.id, (s) => ({ ...s, link: { id: live.id, revision: built.revision } }));
      }
      if (behind) {
        await link.links.put(live.id, { card: sealLinkCard(live.key, live.id, built.text), objects: built.objects, expiresAt: live.until, project, revision: built.revision });
        this.linkChecked.set(record.id, this.now());
        await this.deps.store.updateSync(record.id, (s) => ({ ...s, link: { id: live.id, revision: built.revision }, linkReason: null }));
      }
      return true;
    } catch (error) {
      if (!(error instanceof ServiceRefusal)) throw error;
      await this.deps.store.updateSync(record.id, (s) => ({ ...s, linkReason: error.message }));
      return false;
    }
  }

  /** The shared artifacts not sent this pass, a few at a time: a card found behind is written again. True when more wait. */
  private async checkLinks(link: ArtifactsLink): Promise<boolean> {
    if (!link.links) return false;
    const states = await this.deps.store.syncStates();
    let looked = 0;
    for (const record of await this.deps.store.list()) {
      const state = states.get(record.id);
      if (!state?.link && !liveLink(record, this.now())) continue;
      const { keptOff, project } = await this.deps.placement(record.scope);
      if (keptOff) continue;
      const due = this.now() - (this.linkChecked.get(record.id) ?? -Infinity) >= LINK_CHECK_MS;
      const live = liveLink(record, this.now());
      // Nothing to do unless it is due, ended or replaced since, or a card here may be behind the record.
      if (!due && state?.link && live && state.link.id === live.id && (await this.cardFor(link.key, record)).revision === state.link.revision) continue;
      if (looked >= LINK_BATCH) return true;
      looked += 1;
      await this.keepLink(link, record, this.projectTag(link.key, project), false);
    }
    return false;
  }

  /** Why an artifact cannot be shared from here, or null. */
  private async shareBlocked(record: ArtifactRecord): Promise<string | null> {
    if (!this.deps.account()) return LINK_WORDS.noAccount;
    if (isRemoved(record)) return LINK_WORDS.removed(artifactName(record));
    const { keptOff } = await this.deps.placement(record.scope);
    if (keptOff) return LINK_WORDS.keptOff(keptOff);
    return (await this.linksOff()) ? LINK_WORDS.linksOff : null;
  }

  /** The service answered that it has public links off. Not when it could not be asked: that is said when acting. */
  private async linksOff(): Promise<boolean> {
    if (!this.deps.publicOrigin) return true;
    try {
      return (await this.deps.publicOrigin()) === null;
    } catch {
      return false;
    }
  }

  private async origin(): Promise<string> {
    if (!this.deps.publicOrigin) throw new Refused(LINK_WORDS.linksOff);
    let origin: string | null;
    try {
      origin = await this.deps.publicOrigin();
    } catch {
      throw new Refused(LINK_WORDS.offline);
    }
    if (!origin) throw new Refused(LINK_WORDS.linksOff);
    return origin;
  }

  /**
   * The user's new link (only from the artifact's view on a desktop): a new id and key, the card written to the service
   * first, and only once it took it the field set (so a refusal changes nothing). A link that was there is ended: its
   * address stops working. Answers the address to copy.
   */
  async makeLink(record: ArtifactRecord, days: number | null): Promise<ArtifactShareView> {
    const blocked = await this.shareBlocked(record);
    if (blocked) throw new Refused(blocked);
    const until = linkUntil(days, this.now());
    const link = this.deps.link();
    if (!link?.links) throw new Refused(LINK_WORDS.offline);
    const origin = await this.origin();
    const made: ArtifactLinkField = { id: newLinkId(), key: newLinkKey(), until };
    const built = await this.cardFor(link.key, record);
    if (!built.card.versions.length) throw new Refused(LINK_WORDS.nothingHeld(artifactName(record)));
    const { project } = await this.deps.placement(record.scope);
    const before = await this.deps.store.syncState(record.id);
    const old = this.deps.store.linkOf(record);
    try {
      await link.links.put(made.id, { card: sealLinkCard(made.key, made.id, built.text), objects: built.objects, expiresAt: until, project: this.projectTag(link.key, project), revision: built.revision });
    } catch (error) {
      if (error instanceof ServiceRefusal) throw new Refused(error.message);
      throw new Refused(LINK_WORDS.offline);
    }
    this.linkChecked.set(record.id, this.now());
    await this.deps.store.setLink(record.id, made);
    await this.deps.store.updateSync(record.id, (s) => ({ ...s, link: { id: made.id, revision: built.revision }, linkReason: null }));
    // The old address stops working now; if this fails the sync takes it down (it is no longer the field's).
    for (const id of new Set([before.link?.id, old?.id].filter((x): x is string => !!x && x !== made.id))) await link.links.delete(id).catch(() => undefined);
    return { link: { address: linkAddress(origin, made.id, made.key), until }, blocked: null };
  }

  /** The user's End link: taken down on the service at once, then the field cleared. Not undone; a new link is a new address. */
  async endLink(record: ArtifactRecord): Promise<ArtifactShareView> {
    const field = this.deps.store.linkOf(record);
    const up = (await this.deps.store.syncState(record.id)).link;
    if (this.deps.account()) {
      const link = this.deps.link();
      if (!link?.links) throw new Refused(LINK_WORDS.offline);
      try {
        for (const id of new Set([field?.id, up?.id].filter((x): x is string => !!x))) await link.links.delete(id);
      } catch (error) {
        throw new Refused(error instanceof ServiceRefusal ? error.message : LINK_WORDS.offline);
      }
    }
    await this.deps.store.setLink(record.id, null);
    await this.deps.store.updateSync(record.id, (s) => ({ ...s, link: null, linkReason: null }));
    return { link: null, blocked: await this.shareBlocked(record) };
  }

  /** What the tab shows of an artifact's link: the address while it is live, or why it cannot be shared. */
  async shareView(record: ArtifactRecord): Promise<ArtifactShareView> {
    const blocked = await this.shareBlocked(record);
    const live = liveLink(record, this.now()) ? this.deps.store.linkOf(record) : null;
    if (!live) return { link: null, blocked };
    const origin = (await this.deps.publicOrigin?.().catch(() => null)) ?? null;
    // With links off (said by `blocked`) or the service not answering, the link is still there to end, with nothing to
    // open or copy.
    return { link: { address: origin ? linkAddress(origin, live.id, live.key) : null, until: live.until }, blocked };
  }

  /** Where one artifact stands here, for its row and its tab. */
  async place(record: ArtifactRecord): Promise<ArtifactPlace> {
    const current = currentVersion(record);
    const currentHere = !current || this.deps.store.hasBytes(current);
    if (!this.deps.account()) return { account: false, keptOff: null, notSynced: null, currentHere };
    const { keptOff } = await this.deps.placement(record.scope);
    const state = await this.deps.store.syncState(record.id);
    return { account: true, keptOff, notSynced: state.reason, currentHere };
  }

  /**
   * Whether the service holds a version, so another computer can open it. Its pieces being up is not enough: the record
   * that names them is written after them and may be refused, so once they are up the service's own record is asked. That
   * also answers for a version sent before a restart, or by another computer.
   */
  async sent(record: ArtifactRecord, version: ArtifactVersion): Promise<VersionSent> {
    const up = (await this.deps.store.syncState(record.id)).objects[version.id]?.length === version.chunks;
    const held = up ? await this.heldNow(record.id, version) : false;
    if (held) return { state: 'held' };
    const reason = held === null ? undefined : this.refused.get(record.id)?.get(version.id);
    return reason === undefined ? { state: 'pending' } : { state: 'refused', reason };
  }

  /** Whether the service's record of an artifact lists a version with every piece; null when it could not be asked. */
  private async heldNow(id: string, version: ArtifactVersion): Promise<boolean | null> {
    const link = this.deps.link();
    if (!link) return null;
    const asked = link.api.readRecords([this.remoteId(link.key, id)], true).then(([row]) => {
      if (!row) return false;
      const { record, manifests } = this.opened(link.key, row);
      return keptVersions(record).some((v) => v.id === version.id) && manifests[version.id]?.objects.length === version.chunks;
    }).catch(() => null);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), SENT_CHECK_MS); });
    try {
      return await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Settings → Storage: what artifacts take here and on Kestrel Connect. */
  async storage(): Promise<ArtifactsStorage> {
    const records = await this.deps.store.list();
    const states = await this.deps.store.syncStates();
    const here = await this.deps.store.bytesHere(records);
    if (!this.deps.account()) return { here, held: null, notSynced: { count: 0, reason: null }, keptOff: 0, read: true };
    let keptOff = 0;
    let notSynced = 0;
    let reason: string | null = null;
    for (const record of records) {
      if ((await this.deps.placement(record.scope)).keptOff) keptOff += 1;
      else if (states.get(record.id)?.reason) {
        notSynced += 1;
        reason ??= states.get(record.id)!.reason;
      }
    }
    return {
      here,
      held: { bytes: heldBytes(records.map((record) => ({ record, objects: states.get(record.id)?.objects ?? {} }))), limit: ARTIFACTS_HELD_MAX_BYTES },
      notSynced: { count: notSynced, reason },
      keptOff,
      read: await this.read(),
    };
  }
}
