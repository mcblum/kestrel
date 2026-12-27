// Reading records other computers wrote: the one way every reader of a list opens and accepts them
// (docs/designs/account-history-sync.md, section 4). A record is taken when it opens under the account key, is about a
// computer of the keyring, and is held under the id its own words make (`isRecordAsSaid`). The service's `writer` is
// never asked: after the account key changed it names the computer that re-sealed the record, not the one it is about.
import { isRecordAsSaid, type RecordSays } from '@kestrel/agent-contract/connect';
import { slices } from '../../background/breathe.ts';
import { openRecord, tagOf } from '../account-key.ts';
import type { ReadyKey } from './account-keys.ts';
import type { HeldApi, HeldChange, HeldRecord } from './held-api.ts';

export interface AccountRecordReader<T> {
  key: ReadyKey;
  keyFor(generation: number): Buffer;
  /** The computers of the keyring whose records count here. */
  members: { has(machine: string): boolean };
  /** The record as opened: whose it is, under which label, and what is taken of it; null when it is not one. */
  read(opened: unknown, id: string): (RecordSays & { value: T }) | null;
  /** A sealed body longer than this is refused before it is opened. */
  maxBody?: number;
}

export interface AccountRecord<T> {
  id: string;
  /** The number of the write it was read as, or of the change it was asked for by; null when it was asked for by id alone. */
  seq: number | null;
  machine: string;
  value: T;
}

export interface AccountRecordsRead<T> {
  accepted: AccountRecord<T>[];
  /** The ids of those not taken: not what they say, not this kind of record, or not opened. */
  refused: string[];
  /** The ids, among `refused`, of those this computer could not open. */
  unopened: string[];
  /**
   * The key of some is not here (a change of the key still on its way). They are not refused for good: the caller keeps
   * its place in the feed, and reads them again once the key is here.
   */
  waiting: boolean;
}

export async function readAccountRecords<T>(api: HeldApi, wants: readonly (string | HeldChange)[], reader: AccountRecordReader<T>): Promise<AccountRecordsRead<T>> {
  const out: AccountRecordsRead<T> = { accepted: [], refused: [], unopened: [], waiting: false };
  if (wants.length === 0) return out;
  const seqs = new Map(wants.map((w) => (typeof w === 'string' ? [w, null] : [w.id, w.seq])));
  const tag = (label: string): string => tagOf(reader.key.idKey, label);
  const keyOf = (generation: number): Buffer | null => {
    try {
      return reader.keyFor(generation);
    } catch {
      return null;
    }
  };
  const take = (record: HeldRecord, key: Buffer): void => {
    const { id, body, generation } = record;
    if (!body) return;
    if (reader.maxBody !== undefined && body.length > reader.maxBody) {
      out.refused.push(id);
      return;
    }
    let opened: unknown;
    try {
      opened = openRecord(key, body, 'record', id, generation);
    } catch {
      out.refused.push(id);
      out.unopened.push(id);
      return;
    }
    const said = reader.read(opened, id);
    if (said && isRecordAsSaid(id, said, tag, reader.members)) out.accepted.push({ id, seq: record.seq ?? seqs.get(id) ?? null, machine: said.machine, value: said.value });
    else out.refused.push(id);
  };
  const keyless: string[] = [];
  // Opening one can take tens of milliseconds (a book is up to a few megabytes), so others get a turn between them.
  const turn = slices();
  for (const record of await api.readRecords(wants)) {
    const wait = turn(record.body?.length ?? 0);
    if (wait) await wait;
    const key = keyOf(record.generation);
    if (key) take(record, key);
    else keyless.push(record.id);
  }
  if (keyless.length === 0) return out;
  // Their key is not here. An older one was let go once every record was sealed again, so such a body was read before
  // that: what the service holds now is under the new key. (A newer one is still on its way.)
  for (const record of await api.readNow(keyless)) {
    const key = keyOf(record.generation);
    if (key) {
      take(record, key);
      continue;
    }
    out.refused.push(record.id);
    out.unopened.push(record.id);
    out.waiting = true;
  }
  return out;
}

/**
 * Whether what a change wrote is known to be this computer's own words, so there is nothing to read back. That it made
 * the last write is not enough: a re-seal writes other computers' records, which it may not have read yet.
 */
export function isOwnWrite(api: HeldApi, change: HeldChange, deskId: string): boolean {
  return change.writer === deskId && api.putHere(change.id);
}

/**
 * The scope a reader keeps its place in a list under. Raised when the rule for taking a record changed, so a computer
 * that skipped records under the old one reads each list whole once.
 */
export const feedScope = (scope: string): string => `${scope}|by-id`;
