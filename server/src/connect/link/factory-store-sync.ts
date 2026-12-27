import { Runner } from '../../background/runner.ts';
import type { Background } from '../../background/registry.ts';
import type { FactoryStore, UnsettledWrites } from '../../factories/store.ts';
import { STORE_UPDATE_NEEDED, storeUnreadableNotice } from '@kestrel/agent-contract/factories';
import { asStoreItem, type StoreAddress, type StoreItem, type StoredStoreItem } from '../../shared/factory-store-replica.ts';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import type { ReadyKey } from './account-keys.ts';
import { HELD_WRITE_BATCH, type HeldApi, type HeldRecord, type HeldWrite, type HeldWriteResult } from './held-api.ts';
import { ServiceRefusal } from './service.ts';
import { WHOLE_AFTER_MS } from './replica-sync.ts';

const READ_BATCH = 100;
/** Pending records uploaded in one pass: one batch write (`HELD_WRITE_BATCH`). */
const WRITE_BATCH = HELD_WRITE_BATCH;
/**
 * A batch stops at this many characters of sealed bodies, so a hundred records at the size limit go in a few requests
 * that each finish within the call's time on a slow connection.
 */
const WRITE_BATCH_CHARS = 4 * 1024 * 1024;
/** Writes in flight at once to a service from before the batch write. */
const SINGLE_WRITES_AT_ONCE = 8;
const FAILURE = 'could not sync the factory store';
const DEBOUNCE_MS = 250;
const RETRY_MS = 30_000;

const epochSuffix = (epoch?: number) => epoch === undefined ? '' : `|epoch:${epoch}`;
const listOf = (key: ReadyKey, factory: string, epoch?: number) => tagOf(key.idKey, `factory-store|${factory}${epochSuffix(epoch)}`);
const withdrawalOf = (key: ReadyKey, factory: string) => tagOf(key.idKey, `factory-store-withdrawal|${factory}`);
/**
 * The list every factory's withdrawal marker is written in, so a change to one reaches the other computers in the
 * `changed` notice (and wakes this reader) instead of each computer reading every marker on a timer.
 */
const withdrawalsListOf = (key: ReadyKey) => tagOf(key.idKey, 'factory-store-withdrawals');
const idOf = (key: ReadyKey, item: StoreAddress, epoch?: number) => tagOf(key.idKey, `factory-store|${item.factory}|${item.collection}|${item.id}${epochSuffix(epoch)}`);

type Sharing = { at: number; withdrawn: boolean; owner?: string };
type SharingMarker = Sharing & { version: number; epoch?: number };

export interface FactoryStoreSyncDeps {
  registry: Background | null;
  store: FactoryStore;
  /** Factories eligible to travel at the time of the pass. */
  factories(): Promise<readonly string[]>;
  sharing?(): Promise<ReadonlyMap<string, Sharing>>;
  device?(): string | null;
  link(): { api: HeldApi; key: ReadyKey } | null;
  keyFor(generation: number): Buffer;
  pagedChanges?(): Promise<boolean>;
  now?(): number;
}

export class FactoryStoreSync {
  private readonly runner: Runner;
  private readonly unsubscribe: () => void;
  private pagedUnsupported = false;
  private readonly withdrawals = new Map<string, number>();
  private readonly held = new Map<string, string>();
  private readonly positions = new Map<string, StoreAddress>();
  /**
   * The withdrawal markers as last read, by factory, while `markersList` is the list they are followed in: read each
   * directly once per connection (`relinked`), then again only when the markers' list or the factory's own list says
   * one may have changed. A computer from before the list writes its marker outside it, which the list shows as the
   * record leaving it (read again), or, for a marker never listed, is seen on the next connection or factory change.
   */
  private markers = new Map<string, SharingMarker | null>();
  private markersList: string | null = null;
  private markersSeq = 0;
  /** A record was refused since the passes last ran out of work, and stays owed: tried again after `RETRY_MS`. */
  private refusedOwed = false;
  /** Per list, whether what an earlier version could not read was asked for again since this one started. */
  private readonly reread = new Set<string>();
  /** Per factory, how many unreadable records were last reported, so an idle pass says nothing again. */
  private readonly reported = new Map<string, number>();
  constructor(private readonly deps: FactoryStoreSyncDeps) {
    this.runner = new Runner({
      registry: deps.registry, name: 'factory-store-sync', failure: FAILURE,
      pass: async () => {
        try {
          // Nothing left to do: the next pass comes from a write here, a notice naming a followed list, or a new
          // connection, never a timer. Only a marker that could not be held is tried again later.
          // A refusal holds across the passes that continue a batch (`positions`) and is answered once they end.
          if (await this.pass()) this.kick();
          else {
            if (this.held.size > 0 || this.refusedOwed) this.runner.later(RETRY_MS, undefined, { retry: true });
            this.refusedOwed = false;
          }
        } catch (error) {
          this.runner.later(RETRY_MS, undefined, { retry: true });
          this.refusedOwed = false;
          throw error;
        }
      },
    });
    this.unsubscribe = deps.store.onWrite(() => this.kick());
    deps.store.remoteIdOf = (address) => this.remoteIdOf(address);
  }

  /** The id a record is held under now; null while the connection, or which epoch the factory is in, is not known. */
  private remoteIdOf(address: StoreAddress): string | null {
    const link = this.deps.link();
    if (!link || this.markersList !== withdrawalsListOf(link.key) || !this.markers.has(address.factory)) return null;
    return idOf(link.key, address, this.markers.get(address.factory)?.epoch);
  }

  /** Why a factory's records are still on Kestrel Connect after it was withdrawn (its marker could not be held), by factory. */
  waiting(): ReadonlyMap<string, string> {
    return this.held;
  }

  kick(): void {
    this.runner.later(DEBOUNCE_MS, undefined);
  }

  /** A new connection to the service: every withdrawal marker is read again on the next pass. */
  relinked(): void {
    this.markersList = null;
    this.kick();
  }

  /**
   * The factory's withdrawal marker as last known, brought up to date from the markers' list: on the first pass of a
   * connection (or under a new key) every factory's marker is read; after that only those the list says changed.
   */
  private async knownWithdrawal(api: HeldApi, key: ReadyKey, factory: string, factories: ReadonlySet<string>): Promise<SharingMarker | null> {
    const list = withdrawalsListOf(key);
    if (this.markersList !== list) {
      const { next } = await api.changes(list, 0);
      this.markers = new Map();
      for (const f of factories) this.markers.set(f, await this.withdrawal(api, key, f));
      this.markersList = list;
      this.markersSeq = next;
    } else {
      const { changes, next } = await api.changes(list, this.markersSeq);
      const changed = new Set(changes.map((c) => c.id));
      for (const f of factories) if (changed.has(withdrawalOf(key, f)) || !this.markers.has(f)) this.markers.set(f, await this.withdrawal(api, key, f));
      this.markersSeq = next;
    }
    return this.markers.get(factory) ?? null;
  }
  close(): Promise<void> {
    this.unsubscribe();
    this.deps.store.remoteIdOf = null;
    return this.runner.close();
  }

  async ready(factory: string, key: ReadyKey): Promise<boolean> {
    return (await this.deps.store.cursor(listOf(key, factory))).ready;
  }

  /** A record as sealed, or `unreadable` when it opens but holds something this version does not know how to read whole. */
  private opened(key: ReadyKey, factory: string, held: HeldRecord, epoch?: number): StoreItem | 'unreadable' {
    if (!held.body) throw new Error('A factory store record is missing its sealed body.');
    const item = asStoreItem(openRecord(this.deps.keyFor(held.generation), held.body, 'record', held.id, held.generation));
    if (!item) return 'unreadable';
    if (item.factory !== factory || idOf(key, item, epoch) !== held.id) throw new Error('A factory store record did not match its address.');
    return item;
  }

  /** Once per start (an update is one), the records found unreadable before are read again. */
  private async readAgain(api: HeldApi, key: ReadyKey, factory: string, list: string, epoch?: number): Promise<void> {
    if (this.reread.has(list)) return;
    const ids = await this.deps.store.unreadable(factory);
    for (let i = 0; i < ids.length; i += READ_BATCH) {
      const asked = ids.slice(i, i + READ_BATCH);
      const held = await api.readRecords(asked);
      await this.deps.store.takeIn(factory, held.map((record) => ({ remoteId: record.id, item: this.opened(key, factory, record, epoch) })));
      const found = new Set(held.map(({ id }) => id));
      await this.deps.store.forgetUnreadable(factory, asked.filter((id) => !found.has(id)));
    }
    this.reread.add(list);
  }

  private async reportUnreadable(factory: string): Promise<void> {
    const count = (await this.deps.store.unreadable(factory)).length;
    if (count && this.reported.get(factory) !== count) console.error(`[kestrel] ${FAILURE}: ${storeUnreadableNotice(count)}`);
    this.reported.set(factory, count);
  }

  private async withdrawal(api: HeldApi, key: ReadyKey, factory: string): Promise<SharingMarker | null> {
    const id = withdrawalOf(key, factory);
    const [held] = await api.readRecords([id], true);
    if (!held) return null;
    if (!held.body || held.version === undefined) throw new Error('Connect did not return the factory store withdrawal.');
    const value = openRecord(this.deps.keyFor(held.generation), held.body, 'record', id, held.generation) as Partial<SharingMarker>;
    if (typeof value?.at !== 'number') throw new Error('Invalid factory store withdrawal.');
    return { at: value.at, withdrawn: value.withdrawn !== false, owner: value.owner, epoch: value.epoch, version: held.version };
  }

  private async publishSharing(api: HeldApi, key: ReadyKey, factory: string, decision: Sharing & { epoch?: number }, version: number | null): Promise<void> {
    const id = withdrawalOf(key, factory);
    const body = sealRecord(key.adk, 'record', id, key.generation, decision);
    // Forgotten first: whatever the answer, the next pass reads it again.
    this.markers.delete(factory);
    await api.putRecord(id, { generation: key.generation, session: null, project: null, list: withdrawalsListOf(key), ifVersion: version, body });
  }

  private async deleteHeldItem(api: HeldApi, id: string): Promise<void> {
    await api.deleteRecord(id).catch((error: unknown) => {
      if (!(error instanceof ServiceRefusal && error.status === 404)) throw error;
    });
  }

  private async withdraw(api: HeldApi, list: string, paged: boolean): Promise<boolean> {
    // Service tombstones are deliberately left in the feed. No local replica or queue is changed.
    const since = this.withdrawals.get(list) ?? 0;
    const page = await this.page(api, list, since, paged, WRITE_BATCH);
    const batch = page.changes.slice(0, WRITE_BATCH);
    const live = batch.filter((record) => !record.deleted);
    for (const record of live.slice(0, WRITE_BATCH)) {
      await this.deleteHeldItem(api, record.id);
    }
    const more = page.more || page.changes.length > batch.length;
    this.withdrawals.set(list, more ? batch.at(-1)?.seq ?? since : page.next);
    // A scan from a cursor can observe a peer's late write after the initial sweep.
    return more;
  }

  private async page(api: HeldApi, list: string, since: number, paged: boolean, limit = READ_BATCH) {
    return api.changePage(list, since, limit, paged && !this.pagedUnsupported).catch((error: unknown) => {
      if (!(paged && !this.pagedUnsupported && error instanceof ServiceRefusal && error.status === 400)) throw error;
      this.pagedUnsupported = true;
      return api.changePage(list, since, limit);
    });
  }

  /** One body batch and one bounded set of writes per factory, with a pause between passes. */
  async pass(): Promise<boolean> {
    const link = this.deps.link();
    if (!link) return false;
    const { api, key } = link;
    const now = this.deps.now?.() ?? Date.now();
    const paged = !this.pagedUnsupported && await this.deps.pagedChanges?.() === true;
    let more = false;
    const travelling = new Set(await this.deps.factories());
    const sharing = await this.deps.sharing?.();
    const withdrawn = [...sharing ?? []].filter(([, policy]) => policy.withdrawn).map(([factory]) => factory);
    const factories = new Set([...travelling, ...withdrawn]);
    // Writes sent under an epoch never confirmed current afterwards, kept through a restart (`noteUnsettled`).
    const unsettled = await this.deps.store.unsettledWrites();
    for (const factory of Object.keys(unsettled)) {
      if (!factories.has(factory)) await this.settle(api, factory, await this.withdrawal(api, key, factory), unsettled[factory]);
    }
    for (const factory of factories) {
      const cursorList = listOf(key, factory);
      const decision = sharing?.get(factory);
      let marker = await this.knownWithdrawal(api, key, factory, factories);
      // What an earlier pass may have written under an epoch it could not confirm, settled whether or not anything is
      // pending now.
      await this.settle(api, factory, marker, unsettled[factory]);
      const list = listOf(key, factory, marker?.epoch);
      const newer = decision && (!marker || decision.at > marker.at) ? decision : undefined;
      if (newer?.withdrawn) {
        try {
          await this.publishSharing(api, key, factory, { ...newer, epoch: marker?.epoch }, marker?.version ?? null);
        } catch (error) {
          if (!(error instanceof ServiceRefusal)) throw error;
          // Nothing is removed before the marker is held: a computer that has yet to read the factory's change would
          // take the removals as deletions and lose its own copy. The book's decision already blocks uploads here; the
          // marker is tried again on the next pass, and what holds it up is kept for whoever asks (`waiting`).
          // Another computer wrote the marker first: read again and decide on the next pass.
          if (error.code !== 'record-changed') this.held.set(factory, error.message);
          else more = true;
          continue;
        }
        this.held.delete(factory);
        marker = { ...newer, epoch: marker?.epoch, version: (marker?.version ?? 0) + 1 };
      }
      if (marker?.withdrawn) {
        const sweeping = await this.withdraw(api, list, paged);
        if (sweeping) more = true;
        if (!sweeping && newer && !newer.withdrawn && travelling.has(factory) && marker.owner === this.deps.device?.()) {
          const restored = { ...newer, epoch: newer.at, owner: marker.owner };
          try {
            await this.publishSharing(api, key, factory, restored, marker.version);
            more = true;
          } catch (error) {
            if (!(error instanceof ServiceRefusal) || error.code !== 'record-changed') throw error;
            more = true;
          }
        }
        continue;
      }
      if (!travelling.has(factory) || (marker && (!decision || decision.at < marker.at))) continue;
      this.withdrawals.delete(list);
      let cursor = await this.deps.store.cursor(cursorList);
      if (marker && cursor.restoredAt !== marker.at) {
        cursor = await this.deps.store.restoreSharing(factory, cursorList, marker.at, marker.owner === this.deps.device?.());
      }
      await this.readAgain(api, key, factory, list, marker?.epoch);
      const refresh = cursor.ready && cursor.scan === undefined && cursor.readAt !== undefined && now - cursor.readAt >= WHOLE_AFTER_MS;
      const scan = refresh ? now : cursor.scan;
      const since = refresh ? 0 : cursor.seq;
      const feed = await this.page(api, list, since, paged);
      // Today's initial answer is unpaged. Store items have positive sequence numbers, so
      // after committing this batch the next pass can resume with an incremental request.
      const changes = feed.changes.slice(0, READ_BATCH);
      const newest = new Map(changes.map((change) => [change.id, change]));
      const wanted = [...newest.values()].filter((change) => !change.deleted);
      const held = await api.readRecords(wanted);
      const reading = feed.more || feed.changes.length > changes.length;
      // Something of the factory changed, or a whole scan is about to end (which prunes every local row it did not
      // see): its marker is read first. A withdrawal by a computer from before the markers' list shows here first, as
      // its records being removed, and a sweep must never be taken as the records being gone. Otherwise nothing is read.
      if (changes.length > 0 || (!reading && scan !== undefined)) {
        const latest = await this.withdrawal(api, key, factory);
        this.markers.set(factory, latest);
        if (latest?.withdrawn || latest?.epoch !== marker?.epoch) {
          more = true;
          continue;
        }
      }
      if (held.length !== wanted.length) {
        // An item can disappear between metadata and bodies. Re-read the feed before
        // moving the cursor so a replacement cannot be silently skipped.
        more = true;
        continue;
      }
      const seq = reading ? changes.at(-1)?.seq ?? since : feed.next;
      const bodies = new Map(held.map((record) => [record.id, record]));
      await this.deps.store.takeIn(factory, [...newest.values()].map((change) => ({
        remoteId: change.id,
        item: change.deleted ? null : this.opened(key, factory, bodies.get(change.id)!, marker?.epoch),
      })), {
        list: cursorList,
        cursor: { seq, restoredAt: cursor.restoredAt, ready: cursor.ready || !reading, readAt: now, ...(reading && scan !== undefined ? { scan } : {}) },
        ...(!reading && scan !== undefined ? { doneScan: scan } : {}),
      });
      await this.reportUnreadable(factory);
      if (reading) more = true;
      if (reading && (!cursor.ready || scan !== undefined)) continue;
      if (await this.upload(api, key, factory, list, marker?.epoch)) more = true;
    }
    return more;
  }

  /**
   * One batch of pending records: the withdrawal marker is read once before and once after (not around every record),
   * and the batch goes in one write (`writeRecords`), or a few at a time to a service from before it.
   */
  private async upload(api: HeldApi, key: ReadyKey, factory: string, list: string, epoch?: number): Promise<boolean> {
    const items = await this.deps.store.pending(factory, WRITE_BATCH, this.positions.get(list));
    if (!items.length) {
      this.positions.delete(list);
      return false;
    }
    const remote = new Map((await api.readRecords(items.map((item) => idOf(key, item, epoch)), true)).map((row) => [row.id, row]));
    const before = await this.withdrawal(api, key, factory);
    // What was read is what is known: the next pass starts from it, not from a marker this one found out of date.
    this.markers.set(factory, before);
    if (before?.withdrawn || before?.epoch !== epoch) return true;
    const sending: { item: StoredStoreItem; write: HeldWrite }[] = [];
    let chars = 0;
    let last = items[items.length - 1]!;
    let cut = false;
    for (const candidate of items) {
      if (chars >= WRITE_BATCH_CHARS) {
        cut = true;
        break;
      }
      last = candidate;
      const id = idOf(key, candidate, epoch);
      const held = remote.get(id);
      if (held?.version === undefined && held) throw new Error('Connect did not return the factory store record version.');
      const theirs = held && this.opened(key, factory, held, epoch);
      if (theirs === 'unreadable') {
        // Never written over: the write here stays owed until this computer can read what it would merge with.
        await this.deps.store.delivered(candidate, id, STORE_UPDATE_NEEDED);
        continue;
      }
      if (theirs && await this.deps.store.takeIn(factory, [{ remoteId: id, item: theirs }])) continue;
      const item = await this.deps.store.item(candidate);
      if (!item?.pending) continue;
      const body = sealRecord(key.adk, 'record', id, key.generation, { factory, collection: item.collection, id: item.id, fields: item.fields });
      chars += body.length;
      sending.push({ item, write: { id, generation: key.generation, list, body, session: null, project: null, ifVersion: held?.version ?? null } });
    }
    const current = async () => {
      const marker = await this.withdrawal(api, key, factory);
      this.markers.set(factory, marker);
      return !marker?.withdrawn && marker?.epoch === epoch;
    };
    // Noted before anything is sent: whatever happens next, even a restart, these ids are settled against the marker.
    await this.deps.store.noteUnsettled(factory, epoch, sending.map(({ write }) => write.id));
    const { results, failure } = sending.length ? await this.write(api, sending.map(({ write }) => write), current) : { results: [], failure: null };
    // Read again after the last write whatever happened: a write may have landed even when its answer was lost.
    if (sending.length && !await current()) {
      for (const result of results) if (result.outcome !== 'refused') await this.deleteHeldItem(api, result.id);
      await this.deps.store.clearUnsettled(factory, { epoch });
      return true;
    }
    if (sending.length) await this.deps.store.clearUnsettled(factory, { epoch });
    for (const [at, { item }] of sending.entries()) {
      const result = results[at];
      if (!result || result.outcome === 'unknown') continue;
      if (result.outcome === 'written') await this.deps.store.delivered(item, result.id, null);
      else if (result.error.code === 'record-changed') this.kick();
      else {
        // Refused (the account full, say): it stays owed and is tried again after a while, as nothing else may wake
        // this reader when room is made.
        this.refusedOwed = true;
        await this.deps.store.delivered(item, result.id, result.error.message);
      }
    }
    if (failure) throw failure;
    if (cut || items.length === WRITE_BATCH) {
      this.positions.set(list, last);
      return true;
    }
    this.positions.delete(list);
    return false;
  }

  /**
   * Records earlier writes left unconfirmed: those sent under an epoch the marker no longer names current (withdrawn,
   * or restored as another) are deleted; those under the current one are where they belong. Then forgotten.
   */
  private async settle(api: HeldApi, factory: string, marker: SharingMarker | null, loose: UnsettledWrites | undefined): Promise<void> {
    if (!loose?.length) return;
    for (const { epoch, ids } of loose) {
      if (marker?.withdrawn || marker?.epoch !== epoch) for (const id of ids) await this.deleteHeldItem(api, id);
    }
    await this.deps.store.clearUnsettled(factory);
  }

  /**
   * The batch write, or for a service from before it, the same records a few at a time with the withdrawal marker read
   * between each few, stopping when it changed. Every record attempted has a result: written, refused, or unknown (its
   * answer was lost, so it may have been written); a transport failure stops the writes and comes back as `failure`.
   */
  private async write(api: HeldApi, writes: readonly HeldWrite[], current: () => Promise<boolean>): Promise<{ results: Attempt[]; failure: unknown }> {
    let batch: HeldWriteResult[] | null;
    try {
      batch = await api.writeRecords(writes);
    } catch (failure) {
      return { results: writes.map(({ id }) => ({ id, outcome: 'unknown' })), failure };
    }
    if (batch) return { results: batch.map(attemptOf), failure: null };
    const results: Attempt[] = [];
    for (let i = 0; i < writes.length; i += SINGLE_WRITES_AT_ONCE) {
      if (i > 0) {
        // A failed read here still hands back what was written, so the caller can settle it.
        try {
          if (!await current()) break;
        } catch (failure) {
          return { results, failure };
        }
      }
      const settled = await Promise.allSettled(writes.slice(i, i + SINGLE_WRITES_AT_ONCE).map(({ id, ...body }) => api.putRecord(id, body)));
      let failure: unknown = null;
      settled.forEach((answer, at) => {
        const id = writes[i + at]!.id;
        if (answer.status === 'fulfilled') results.push({ id, outcome: 'written' });
        else if (answer.reason instanceof ServiceRefusal) results.push({ id, outcome: 'refused', error: answer.reason });
        else {
          results.push({ id, outcome: 'unknown' });
          failure ??= answer.reason;
        }
      });
      if (failure) return { results, failure };
    }
    return { results, failure: null };
  }
}

/** How one record's write went (`write`). */
type Attempt = { id: string; outcome: 'written' } | { id: string; outcome: 'unknown' } | { id: string; outcome: 'refused'; error: ServiceRefusal };

const attemptOf = (result: HeldWriteResult): Attempt =>
  result.error ? { id: result.id, outcome: 'refused', error: result.error } : { id: result.id, outcome: 'written' };
