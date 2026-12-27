// What a person changes on a factory's Data page (docs/designs/factories.md, section 15, "Editing a record"): one record
// made or changed, and the records they confirmed deleted. Written as any other write of the store is, on this computer
// and then by the sync, so it is the same on every computer of the account.
import { STORE_WAITING, storeName, STORE_NAME_PROBLEM, type StoreLocation } from '@kestrel/agent-contract/factories';
import { Refused } from '@kestrel/agent-contract/core';
import type { StoreDeleteAnswer, StoreWriteAnswer } from '@kestrel/factories';
import type { Persistence } from '../persistence/types.ts';
import { StoreCollectionExists, StoreConflict, storeRead, storeRevision, type FactoryStore, type StoreEdit } from './store.ts';

/** Who the store says wrote a record a person changed. */
const WRITER = 'User';

export class StoreEditor {
  constructor(
    private readonly db: Pick<Persistence, 'storeRecord'>,
    private readonly store: FactoryStore,
    private readonly location: (factory: string) => Promise<StoreLocation>,
  ) {}

  /** Writes only the fields given and removed. `read` is the record's revision as they were read, or null for a new record. */
  async write(factory: string, collection: string, change: StoreEdit): Promise<StoreWriteAnswer> {
    const account = await this.shared(factory);
    try {
      return { saved: storeRead(await this.store.edit(factory, collection, change, WRITER, account)) };
    } catch (error) {
      if (error instanceof StoreCollectionExists) return { exists: error.record && storeRead(error.record) };
      if (error instanceof StoreConflict) return { changed: error.record && storeRead(error.record) };
      throw error;
    }
  }

  /** The revision of each of these, of those still there: what a confirmation is asked about, and what it deletes. */
  async revisions(factory: string, collection: string, ids: readonly string[]): Promise<{ records: [id: string, revision: string][] }> {
    await this.shared(factory);
    if (!storeName(collection)) throw new Refused(STORE_NAME_PROBLEM);
    const records: [string, string][] = [];
    for (const id of ids) {
      const record = await this.db.storeRecord(factory, collection, id);
      if (record) records.push([id, storeRevision(record)]);
    }
    return { records };
  }

  async remove(factory: string, collection: string, records: readonly (readonly [string, string])[]): Promise<StoreDeleteAnswer> {
    return this.store.deleteRead(factory, collection, records, await this.shared(factory));
  }

  /** Whether the store is the account's, refused while it has not been read here. */
  private async shared(factory: string): Promise<boolean> {
    const location = await this.location(factory);
    if (location === 'waiting') throw new Refused(STORE_WAITING);
    return location === 'account';
  }
}
