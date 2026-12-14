import { Runner } from '../../background/runner.ts';
import type { Background } from '../../background/registry.ts';
import type { FactoryStore } from '../../factories/store.ts';
import { asStoreItem, type StoreAddress, type StoreItem } from '../../shared/factory-store-replica.ts';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import type { ReadyKey } from './account-keys.ts';
import type { HeldApi, HeldRecord } from './held-api.ts';
import { ServiceRefusal } from './service.ts';
import { WHOLE_AFTER_MS } from './replica-sync.ts';

const READ_BATCH = 100;
const WRITE_BATCH = 8;
const DEBOUNCE_MS = 250;
const RETRY_MS = 30_000;

const epochSuffix = (epoch?: number) => epoch === undefined ? '' : `|epoch:${epoch}`;
const listOf = (key: ReadyKey, factory: string, epoch?: number) => tagOf(key.idKey, `factory-store|${factory}${epochSuffix(epoch)}`);
const withdrawalOf = (key: ReadyKey, factory: string) => tagOf(key.idKey, `factory-store-withdrawal|${factory}`);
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

  constructor(private readonly deps: FactoryStoreSyncDeps) {
    this.runner = new Runner({
      registry: deps.registry, name: 'factory-store-sync', failure: 'could not sync the factory store',
      pass: async () => {
        try {
          if (await this.pass()) this.kick();
          else this.runner.later(RETRY_MS, undefined, { retry: true });
        } catch (error) {
          this.runner.later(RETRY_MS, undefined, { retry: true });
          throw error;
        }
      },
    });
    this.unsubscribe = deps.store.onWrite(() => this.kick());
  }

  /** Why a factory's records are still on Kestrel Connect after it was withdrawn (its marker could not be held), by factory. */
  waiting(): ReadonlyMap<string, string> {
    return this.held;
  }

  kick(): void {
    this.runner.later(DEBOUNCE_MS, undefined);
  }

  close(): Promise<void> {
    this.unsubscribe();
    return this.runner.close();
  }

  async ready(factory: string, key: ReadyKey): Promise<boolean> {
    return (await this.deps.store.cursor(listOf(key, factory))).ready;
  }

  private opened(key: ReadyKey, factory: string, held: HeldRecord, epoch?: number): StoreItem {
    if (!held.body) throw new Error('A factory store record is missing its sealed body.');
    const item = asStoreItem(openRecord(this.deps.keyFor(held.generation), held.body, 'record', held.id, held.generation));
    if (!item || item.factory !== factory || idOf(key, item, epoch) !== held.id) throw new Error('A factory store record did not match its address.');
    return item;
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
    await api.putRecord(id, { generation: key.generation, session: null, project: null, ifVersion: version, body });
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
    for (const factory of new Set([...travelling, ...withdrawn])) {
      const cursorList = listOf(key, factory);
      const decision = sharing?.get(factory);
      let marker = await this.withdrawal(api, key, factory);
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
          if (error.code !== 'record-changed') this.held.set(factory, error.message);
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
      const refresh = cursor.ready && cursor.scan === undefined && cursor.readAt !== undefined && now - cursor.readAt >= WHOLE_AFTER_MS;
      const scan = refresh ? now : cursor.scan;
      const since = refresh ? 0 : cursor.seq;
      const feed = await this.page(api, list, since, paged);
      // Today's initial answer is unpaged. Store items have positive sequence numbers, so
      // after committing this batch the next pass can resume with an incremental request.
      const changes = feed.changes.slice(0, READ_BATCH);
      const newest = new Map(changes.map((change) => [change.id, change]));
      const wanted = [...newest.values()].filter((change) => !change.deleted).map((change) => change.id);
      const held = await api.readRecords(wanted);
      const latest = await this.withdrawal(api, key, factory);
      if (latest?.withdrawn || latest?.epoch !== marker?.epoch) {
        more = true;
        continue;
      }
      if (held.length !== wanted.length) {
        // An item can disappear between metadata and bodies. Re-read the feed before
        // moving the cursor so a replacement cannot be silently skipped.
        more = true;
        continue;
      }
      const reading = feed.more || feed.changes.length > changes.length;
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
      if (reading) more = true;
      if (reading && (!cursor.ready || scan !== undefined)) continue;
      if (await this.upload(api, key, factory, list, marker?.epoch)) more = true;
    }
    return more;
  }

  private async upload(api: HeldApi, key: ReadyKey, factory: string, list: string, epoch?: number): Promise<boolean> {
    const items = await this.deps.store.pending(factory, WRITE_BATCH, this.positions.get(list));
    const remote = new Map((await api.readRecords(items.map((item) => idOf(key, item, epoch)), true)).map((row) => [row.id, row]));
    for (const candidate of items) {
      const marker = await this.withdrawal(api, key, factory);
      if (marker?.withdrawn || marker?.epoch !== epoch) return true;
      const id = idOf(key, candidate, epoch);
      const held = remote.get(id);
      if (held?.version === undefined && held) throw new Error('Connect did not return the factory store record version.');
      if (held && await this.deps.store.takeIn(factory, [{ remoteId: id, item: this.opened(key, factory, held, epoch) }])) continue;
      const item = await this.deps.store.item(candidate);
      if (!item?.pending) continue;
      try {
        const body = sealRecord(key.adk, 'record', id, key.generation, {
          factory, collection: item.collection, id: item.id, fields: item.fields,
        });
        await api.putRecord(id, { generation: key.generation, list, body, session: null, project: null, ifVersion: held?.version ?? null });
        const latest = await this.withdrawal(api, key, factory);
        if (latest?.withdrawn || latest?.epoch !== epoch) {
          await this.deleteHeldItem(api, id);
          return true;
        }
        await this.deps.store.delivered(item, id, null);
      } catch (error) {
        if (error instanceof ServiceRefusal && error.code === 'record-changed') this.kick();
        else if (error instanceof ServiceRefusal) await this.deps.store.delivered(item, id, error.message);
        else throw error;
      }
    }
    if (items.length === WRITE_BATCH) {
      this.positions.set(list, items[items.length - 1]!);
      return true;
    }
    this.positions.delete(list);
    return false;
  }
}
