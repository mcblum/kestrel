// The service's API for the account data key, held records and waiting messages, typed (design doc
// kestrel-connect.md, "Phase 3 as built, part C, and phase 5 as built": the route table). Every
// sealed string here is opaque to the service; nothing is opened in this file.
import { ServiceRefusal, type ServiceMethod } from './service.ts';
import { deviceKindOf, type DeviceKind } from '@kestrel/agent-contract/connect';
import type { FeedPage, FeedReader, WriteLog } from './held-feed.ts';
import { readSplitting, type RecordReads, type RecordWant } from './record-reads.ts';
import { plaintextDigest, type RecordPlace, type WrittenPlaintext } from './written-plaintext.ts';
import { sealRecord } from '../account-key.ts';

/** One call, with the token and this computer's device id already bound (connect.ts). */
export type ServiceCall = (method: ServiceMethod, path: string, body?: unknown) => Promise<unknown>;

export interface KeysAnswer {
  generation: number | null;
  keyring: { version: number; text: string } | null;
  copy: { generation: number; wrapped: string } | null;
  recovery: { generation: number; wrapped: string } | null;
  previous: { generation: number; sealed: string }[];
  rotationDue: { removed: { name: string; removedAt: string }[] } | null;
  /** The account's devices with a copy of the current generation (step 8b). */
  holders: string[];
}

export interface AccountDevice {
  id: string;
  name: string;
  kind: DeviceKind;
}

export interface HeldRecord {
  id: string;
  generation: number;
  session: string | null;
  project: string | null;
  bytes: number;
  version?: number;
  /** The account-wide number of the write that made this body (rises with every write, never reused): for record-reads.ts, reseal.ts and `readNow` only. */
  seq?: number;
  body?: string;
  /** The change-feed list it is in, when the service says (null: in none). A write that leaves it out takes it out of its list. */
  list?: string | null;
}

/** One line of the change feed: a record of the list that was written, or one that was deleted. */
export interface HeldChange {
  id: string;
  seq: number;
  /** The device that wrote it, as the service says; null for a delete. */
  writer: string | null;
  deleted: boolean;
  /** The record's version after this write, when the service says (null for a delete): a body read at it or later is current. */
  version?: number | null;
}

/** A feed is read at most this many pages in one go; what is left is read on the next pass. */
const MAX_FEED_PAGES = 50;

export interface WaitingMessage {
  id: string;
  from: string | null;
  to: string;
  generation: number;
  body: string;
}

/** One record of a batch write: what `putRecord` takes, with its id. */
export type HeldWrite = { id: string; generation: number; session: string | null; project: string | null; list?: string | null; ifVersion?: number | null; body: string };
/** How one record of a batch went: written, or the refusal a PUT of it alone would have answered. */
export interface HeldWriteResult { id: string; error?: ServiceRefusal }
/** The service's bound on one batch write. */
export const HELD_WRITE_BATCH = 100;
/**
 * At most this many characters of sealed bodies in one batch write: well inside the service's 32 MB request body, so
 * records that each fit (30 MB at most) are sent in requests of their own rather than refused together.
 */
export const HELD_WRITE_BATCH_CHARS = 16 * 1024 * 1024;
/** How long a service found without the batch route is written one by one before it is asked again (it may be upgraded). */
export const BATCH_WRITES_RECHECK_MS = 60 * 60_000;
/**
 * Whether the service has the batch route, kept by the caller across the `HeldApi`s it makes (one per pass), so a
 * service from before it is asked once an hour, not once a pass.
 */
export interface BatchWritesMemo { unsupportedUntil: number }

export interface HeldUsage {
  bytes: number;
  limit: number;
}

/**
 * A record of a batch that was not sent because the batch route went away after part of it was: the caller writes it
 * alone (a `PUT`), and only it, so a record the service already took is not written twice.
 */
export const BATCH_UNSUPPORTED = 'batch-unsupported';
/** A record of a batch the service never tried (an earlier one's outcome was unknown): safe to send again alone. */
export const BATCH_NOT_WRITTEN = 'not-written';
/**
 * A record of a batch the service failed on unexpectedly, which may have been written: never sent again blindly. It is
 * read; holding exactly what was sent, it was written. Otherwise a write conditional on a version (`ifVersion`) is sent
 * again on that same condition, so a write by another device since is refused, not overwritten; an unconditional write
 * is answered with this code as its refusal (nothing proves the body there is older than this one), and the caller
 * keeps it owed, as for any refusal.
 */
export const BATCH_OUTCOME_UNKNOWN = 'outcome-unknown';
const unsent = (write: HeldWrite): HeldWriteResult => ({ id: write.id, error: new ServiceRefusal(404, BATCH_UNSUPPORTED, 'Kestrel Connect did not take the rest of the batch write; it is written one record at a time.') });

const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const q = encodeURIComponent;

/** A record as the service answers it, or null when it is not one; `version` only when asked for. */
export function asRecord(raw: unknown, includeVersion = false, includeSeq = false): HeldRecord | null {
  const r = obj(raw);
  const id = str(r.id);
  const generation = num(r.generation);
  if (!id || generation === null) return null;
  return { id, generation, session: str(r.session), project: str(r.project), bytes: num(r.bytes) ?? 0, ...(includeVersion && num(r.version) !== null ? { version: r.version as number } : {}), ...(includeSeq && num(r.seq) !== null ? { seq: r.seq as number } : {}), ...(typeof r.body === 'string' ? { body: r.body } : {}), ...('list' in r ? { list: str(r.list) } : {}) };
}

export class HeldApi {
  /**
   * `feed`: a named reader's view of the `changed` notices (held-feed.ts), which answers a feed read without a request
   * when it can. `writes`: where this computer's own writes are noted, so an older entry about a record it has since
   * written is not applied over it.
   */
  constructor(
    private readonly call: ServiceCall,
    private readonly feed?: FeedReader,
    private readonly writes?: WriteLog,
    private readonly batchWrites: BatchWritesMemo = { unsupportedUntil: 0 },
    private readonly now: () => number = Date.now,
    private readonly reads?: RecordReads,
    private readonly written?: WrittenPlaintext,
  ) {}

  /**
   * Seals `value` under `key` and writes it, unless it is exactly what this computer last wrote to `id` in the same
   * place (written-plaintext.ts): then nothing is sent and `written` is false. The plaintext is compared, never the
   * sealed text, which differs every time. Not for writes conditional on a version (`ifVersion`): those always go.
   */
  async putValue(id: string, place: RecordPlace, key: { adk: Buffer; generation: number }, value: unknown): Promise<{ written: boolean; usage: HeldUsage | null }> {
    if (place.generation !== key.generation) throw new Error('A record is sealed under the generation it is written with.');
    const digest = plaintextDigest(place, value);
    if (this.written?.same(id, digest)) return { written: false, usage: null };
    // Dropped first: a write that fails part-way leaves the record unknown, so the next one goes.
    this.written?.drop(id);
    const mark = this.written?.mark() ?? 0;
    const usage = await this.putSealed(id, { ...place, body: sealRecord(key.adk, 'record', id, key.generation, value) });
    this.written?.wrote(id, digest, mark);
    return { written: true, usage };
  }

  async keys(): Promise<KeysAnswer> {
    const a = obj(await this.call('GET', '/keys'));
    const keyring = obj(a.keyring);
    const copy = obj(a.copy);
    const recovery = obj(a.recovery);
    const due = a.rotationDue ? obj(a.rotationDue) : null;
    return {
      generation: num(a.generation),
      keyring: num(keyring.version) !== null && str(keyring.text) ? { version: keyring.version as number, text: keyring.text as string } : null,
      copy: num(copy.generation) !== null && str(copy.wrapped) ? { generation: copy.generation as number, wrapped: copy.wrapped as string } : null,
      recovery: num(recovery.generation) !== null && str(recovery.wrapped) ? { generation: recovery.generation as number, wrapped: recovery.wrapped as string } : null,
      previous: list(a.previous).flatMap((p) => {
        const r = obj(p);
        return num(r.generation) !== null && str(r.sealed) ? [{ generation: r.generation as number, sealed: r.sealed as string }] : [];
      }),
      rotationDue: due ? { removed: list(due.removed).map((d) => ({ name: str(obj(d).name) ?? 'a device', removedAt: str(obj(d).removedAt) ?? '' })) } : null,
      holders: list(a.holders).flatMap((h) => (str(h) ? [h as string] : [])),
    };
  }

  /** A keyring without a device that holds no copy (step 8b); the new version. */
  async withdraw(body: { generation: number; keyringVersion: number; keyring: string; deviceId: string }): Promise<number> {
    return num(obj(await this.call('POST', '/keys/withdraw', body)).keyringVersion) ?? body.keyringVersion + 1;
  }

  /** Deletes this device's own copy of the key (it discarded a key it was offered). */
  async deleteCopy(): Promise<void> {
    await this.call('DELETE', '/keys/copy');
  }

  async createKeys(body: { keyring: string; recovery: string; wrapped: string }): Promise<void> {
    await this.call('POST', '/keys', body);
  }

  async grant(body: { generation: number; keyringVersion: number; keyring: string; deviceId: string; wrapped: string }): Promise<number> {
    return num(obj(await this.call('POST', '/keys/grant', body)).keyringVersion) ?? body.keyringVersion + 1;
  }

  async rotate(body: { from: number; keyring: string; recovery: string; previous: string; copies: { deviceId: string; wrapped: string }[] }): Promise<void> {
    await this.call('POST', '/keys/rotate', body);
  }

  async dropPrevious(): Promise<void> {
    await this.call('DELETE', '/keys/previous');
  }

  async devices(): Promise<AccountDevice[]> {
    return list(obj(await this.call('GET', '/devices')).devices).flatMap((d) => {
      const r = obj(d);
      return str(r.id) && str(r.name) ? [{ id: r.id as string, name: r.name as string, kind: deviceKindOf(r.kind) } as AccountDevice] : [];
    });
  }

  /** `list`: the list the record is in (only a listed record is in the change feed). `ifVersion`: write only over that version (null: only when there is none). */
  async putRecord(id: string, body: { generation: number; session: string | null; project: string | null; list?: string | null; ifVersion?: number | null; body: string }): Promise<HeldUsage | null> {
    // Whatever it held before, it holds this now (or, failed, is unknown): nothing is known of its plaintext.
    this.written?.drop(id);
    return this.putSealed(id, body);
  }

  private async putSealed(id: string, body: { generation: number; session: string | null; project: string | null; list?: string | null; ifVersion?: number | null; body: string }): Promise<HeldUsage | null> {
    const answer = obj(await this.call('PUT', `/held/records/${q(id)}`, body));
    const seq = num(obj(answer.record).seq);
    if (body.list && seq !== null) this.writes?.wrote(body.list, id, seq);
    const usage = obj(answer.usage);
    return num(usage.bytes) !== null && num(usage.limit) !== null ? { bytes: usage.bytes as number, limit: usage.limit as number } : null;
  }

  /**
   * `putValue` for many records in one call (`writeRecords`): each sealed and sent only when its plaintext changed. By
   * id: `true` written, `false` unchanged and not sent, or the refusal a PUT of it alone would have answered. Null when
   * the service is from before the batch route: nothing was sent, and the caller writes them one by one.
   */
  async putValues(items: readonly { id: string; place: RecordPlace; value: unknown }[], key: { adk: Buffer; generation: number }): Promise<Map<string, boolean | ServiceRefusal> | null> {
    const out = new Map<string, boolean | ServiceRefusal>();
    const owed: { id: string; digest: string; write: HeldWrite }[] = [];
    for (const { id, place, value } of items) {
      if (place.generation !== key.generation) throw new Error('A record is sealed under the generation it is written with.');
      const digest = plaintextDigest(place, value);
      if (this.written?.same(id, digest)) {
        out.set(id, false);
        continue;
      }
      owed.push({ id, digest, write: { id, ...place, body: sealRecord(key.adk, 'record', id, key.generation, value) } });
    }
    if (owed.length === 0) return out;
    for (const { id } of owed) this.written?.drop(id);
    const mark = this.written?.mark() ?? 0;
    const results = await this.writeBounded(owed.map((o) => o.write));
    if (!results) return null;
    const byId = new Map(results.map((r) => [r.id, r.error]));
    for (const { id, digest } of owed) {
      const error = byId.get(id);
      if (error) out.set(id, error);
      else {
        this.written?.wrote(id, digest, mark);
        out.set(id, true);
      }
    }
    return out;
  }

  /**
   * `writeRecords` in requests of at most `HELD_WRITE_BATCH_CHARS` of bodies, so records that each fit are never
   * refused together for the request's size; a request the service still refuses as too big (413) is split in halves,
   * and a record refused so on its own is that record's refusal. Null when the service is from before the batch route.
   */
  private async writeBounded(writes: readonly HeldWrite[]): Promise<HeldWriteResult[] | null> {
    const groups: HeldWrite[][] = [];
    let group: HeldWrite[] = [];
    let chars = 0;
    for (const write of writes) {
      if (group.length > 0 && (chars + write.body.length > HELD_WRITE_BATCH_CHARS || group.length >= HELD_WRITE_BATCH)) {
        groups.push(group);
        group = [];
        chars = 0;
      }
      group.push(write);
      chars += write.body.length;
    }
    if (group.length > 0) groups.push(group);
    const out: HeldWriteResult[] = [];
    for (const [at, g] of groups.entries()) {
      const results = await this.writeSplitting(g);
      // Nothing sent at all: the caller writes them one by one. Some sent: what was not is marked to be written alone.
      if (!results) return at === 0 ? null : [...out, ...groups.slice(at).flat().map(unsent)];
      out.push(...results);
    }
    return out;
  }

  /**
   * One group, split in halves on a request-level 413. Null only when nothing of it was sent (the route is gone); a half
   * not sent after another was is marked `batch-unsupported`, so what the service took is never sent again.
   */
  private async writeSplitting(writes: readonly HeldWrite[]): Promise<HeldWriteResult[] | null> {
    try {
      return await this.writeRecordsRaw(writes);
    } catch (error) {
      if (!(error instanceof ServiceRefusal && error.status === 413)) throw error;
      if (writes.length === 1) return [{ id: writes[0]!.id, error: new ServiceRefusal(413, 'record-too-big', error.message) }];
      const half = Math.ceil(writes.length / 2);
      const first = await this.writeSplitting(writes.slice(0, half));
      if (!first) return null;
      const second = await this.writeSplitting(writes.slice(half));
      return [...first, ...(second ?? writes.slice(half).map(unsent))];
    }
  }

  /**
   * Many records in one call (`POST /held/records/write`, at most `HELD_WRITE_BATCH`): each written exactly as its own
   * `putRecord`, in order, independent of the others, with a refusal per record. Null when the service is from before the
   * route; the caller then writes them one by one.
   */
  async writeRecords(records: readonly HeldWrite[]): Promise<HeldWriteResult[] | null> {
    // Whatever they held before, nothing is known of their plaintext now.
    for (const record of records) this.written?.drop(record.id);
    return this.writeRecordsRaw(records);
  }

  private async writeRecordsRaw(records: readonly HeldWrite[]): Promise<HeldWriteResult[] | null> {
    if (this.now() < this.batchWrites.unsupportedUntil) return null;
    const out: HeldWriteResult[] = [];
    for (let i = 0; i < records.length; i += HELD_WRITE_BATCH) {
      const batch = records.slice(i, i + HELD_WRITE_BATCH);
      let answer: Record<string, unknown>;
      try {
        answer = obj(await this.call('POST', '/held/records/write', { records: batch }));
      } catch (error) {
        if (!(error instanceof ServiceRefusal) || error.status !== 404 || out.length) throw error;
        this.batchWrites.unsupportedUntil = this.now() + BATCH_WRITES_RECHECK_MS;
        return null;
      }
      const results = list(answer.results);
      const again: { at: number; record: HeldWrite; unknown: boolean }[] = [];
      batch.forEach((record, at) => {
        const row = obj(results[at]);
        const error = obj(row.error);
        if (str(row.id) !== record.id) {
          out.push({ id: record.id, error: new ServiceRefusal(502, 'bad-answer', 'Kestrel Connect did not answer for this record.') });
        } else if (error.code === BATCH_NOT_WRITTEN || error.code === BATCH_OUTCOME_UNKNOWN) {
          again.push({ at: out.length, record, unknown: error.code === BATCH_OUTCOME_UNKNOWN });
          out.push({ id: record.id });
        } else if (str(error.code)) {
          out.push({ id: record.id, error: new ServiceRefusal(409, error.code as string, str(error.message) ?? 'Kestrel Connect refused the record.') });
        } else {
          const seq = num(obj(row.record).seq);
          if (record.list && seq !== null) this.writes?.wrote(record.list, record.id, seq);
          out.push({ id: record.id });
        }
      });
      // Not the record's own refusal: settled alone, where a refusal is its own. A failure to reach the service fails
      // the call, as a failed batch would.
      const unknown = again.filter((a) => a.unknown).map((a) => a.record.id);
      const held = unknown.length > 0 ? await this.readFresh(unknown) : new Map<string, HeldRecord>();
      for (const { at, record, unknown: maybe } of again) {
        const { id, ...body } = record;
        const now = held.get(id);
        if (maybe && now?.body === record.body) {
          // It was written: noted as the write it was.
          if (record.list && now.seq !== undefined) this.writes?.wrote(record.list, id, now.seq);
          continue;
        }
        if (maybe && body.ifVersion === undefined) {
          out[at] = { id, error: new ServiceRefusal(409, BATCH_OUTCOME_UNKNOWN, 'Kestrel Connect could not say whether this record was written, and another body is there now; it is sent again on the next pass.') };
          continue;
        }
        try {
          await this.putSealed(id, body);
        } catch (error) {
          if (!(error instanceof ServiceRefusal)) throw error;
          out[at] = { id, error };
        }
      }
    }
    return out;
  }

  /**
   * What changed in one list after `since` (0: every record in it now), every page of it: ids and
   * numbers, no bodies. `next` is the number to ask from next time.
   */
  async changes(listTag: string, since: number): Promise<{ changes: HeldChange[]; next: number }> {
    const real = () => this.allChanges(listTag, since);
    const { changes, next } = this.feed ? await this.feed.read(listTag, since, undefined, real) : await real();
    return { changes, next };
  }

  async changePage(listTag: string, since: number, limit?: number, paged = false): Promise<FeedPage> {
    const real = () => this.servicePage(listTag, since, limit, paged);
    return this.feed ? this.feed.read(listTag, since, limit, real) : real();
  }

  /** Every page from the service; `more` when it stopped at `MAX_FEED_PAGES` with more left. */
  private async allChanges(listTag: string, since: number): Promise<FeedPage> {
    const changes: HeldChange[] = [];
    let from = since;
    for (let page = 0; page < MAX_FEED_PAGES; page++) {
      const answer = await this.servicePage(listTag, from);
      changes.push(...answer.changes);
      if (!answer.more || answer.next <= from) return { changes, next: Math.max(answer.next, from), more: false };
      from = answer.next;
    }
    return { changes, next: from, more: true };
  }

  private async servicePage(listTag: string, since: number, limit?: number, paged = false): Promise<FeedPage> {
    const answer = obj(await this.call('GET', `/held/changes?list=${q(listTag)}&since=${since}${limit === undefined ? '' : `&limit=${limit}`}${paged ? '&paged=1' : ''}`));
    const changes = list(answer.changes).flatMap((raw): HeldChange[] => {
      const row = obj(raw);
      const id = str(row.id);
      const seq = num(row.seq);
      const version = num(row.version);
      return id && seq !== null ? [{ id, seq, writer: str(row.writer), deleted: row.deleted === true, ...(version !== null ? { version } : {}) }] : [];
    });
    return { changes, next: num(answer.next) ?? since, more: answer.more === true };
  }

  /** The records sealed under a generation before `generation`, the oldest write first, each with its body, version and number; the service may answer fewer than there are.
   * `next`: where the rest begins, for `after`; null when there is no more, or on a service from before it, which always answers from the front. */
  async recordsBelow(generation: number, limit = HELD_WRITE_BATCH, after: string | null = null): Promise<{ records: HeldRecord[]; next: string | null }> {
    const answer = obj(await this.call('GET', `/held/records?below=${generation}&limit=${limit}${after === null ? '' : `&after=${encodeURIComponent(after)}`}`));
    return { records: list(answer.records).flatMap((r) => asRecord(r, true, true) ?? []), next: typeof answer.next === 'string' && answer.next ? answer.next : null };
  }

  /** Whether what a record holds is known to be what this computer last put there with `putValue` or `putValues`. */
  putHere(id: string): boolean {
    return this.written?.holds(id) ?? false;
  }

  /**
   * Records sealed again as they were, under the current key (reseal.ts), in batches, or one by one on a service from
   * before the batch route. How each went, in any order; throws only when the service cannot be used at all.
   *
   * Never noted as this computer's own writes: they say nothing new, and another computer's change of the same record,
   * told of before the re-seal, must still be read.
   */
  async resealRecords(records: readonly HeldWrite[]): Promise<HeldWriteResult[]> {
    for (const { id } of records) this.written?.drop(id);
    const quiet = new HeldApi(this.call, undefined, undefined, this.batchWrites, this.now);
    let results: HeldWriteResult[] | null;
    try {
      results = await quiet.writeBounded(records);
    } catch (error) {
      // One record the service cannot take at all refuses the request it is in: each is then tried alone.
      if (!(error instanceof ServiceRefusal && error.status === 400)) throw error;
      results = null;
    }
    const alone = new Set(results ? results.filter((r) => r.error?.code === BATCH_UNSUPPORTED).map((r) => r.id) : records.map((r) => r.id));
    const out = (results ?? []).filter((r) => !alone.has(r.id));
    for (const { id, ...body } of records) {
      if (!alone.has(id)) continue;
      try {
        await quiet.putSealed(id, body);
        out.push({ id });
      } catch (error) {
        // Not this record's own refusal: signed out, removed, asked too often, or the service failing.
        if (!(error instanceof ServiceRefusal) || error.status >= 500 || [401, 403, 429].includes(error.status)) throw error;
        out.push({ id, error });
      }
    }
    return out;
  }

  /**
   * Records by id, with their bodies (at most 100 at a time); an id the service does not hold is left out. A want with
   * the version the feed said lets the connection's reads (record-reads.ts) answer from a body already read at it, and
   * what several readers ask together goes in one request.
   */
  async readRecords(ids: readonly (string | RecordWant)[], includeVersion = false): Promise<HeldRecord[]> {
    if (this.reads) {
      const records = await this.reads.records(this.call, ids);
      return records.map(({ version, seq: _seq, ...record }) => (includeVersion && version !== undefined ? { ...record, version } : record));
    }
    return this.readEach(ids.map((want) => (typeof want === 'string' ? want : want.id)), includeVersion);
  }

  /** Records by id as the service holds them now, each with its version and number, never from a body read before. */
  readNow(ids: readonly string[]): Promise<HeldRecord[]> {
    return readSplitting(this.call, ids);
  }

  /** Records as the service holds them now, with version and seq, never from what was read before. */
  private async readFresh(ids: readonly string[]): Promise<Map<string, HeldRecord>> {
    const out = new Map<string, HeldRecord>();
    for (let i = 0; i < ids.length; i += 100) {
      const answer = obj(await this.call('POST', '/held/records/read', { ids: ids.slice(i, i + 100) }));
      for (const raw of list(answer.records)) {
        const record = asRecord(raw, true, true);
        if (record) out.set(record.id, record);
      }
    }
    return out;
  }

  private async readEach(ids: readonly string[], includeVersion: boolean): Promise<HeldRecord[]> {
    const out: HeldRecord[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const answer = obj(await this.call('POST', '/held/records/read', { ids: ids.slice(i, i + 100) }));
      out.push(...list(answer.records).flatMap((r) => asRecord(r, includeVersion) ?? []));
    }
    return out;
  }

  async deleteRecord(id: string): Promise<void> {
    this.written?.drop(id);
    await this.call('DELETE', `/held/records/${q(id)}`);
  }

  async deleteRecords(by: { session: string } | { project: string }): Promise<void> {
    this.written?.clear();
    await this.call('DELETE', 'session' in by ? `/held/records?session=${q(by.session)}` : `/held/records?project=${q(by.project)}`);
  }

  async usage(): Promise<HeldUsage> {
    const a = obj(await this.call('GET', '/held/usage'));
    return { bytes: num(a.bytes) ?? 0, limit: num(a.limit) ?? 0 };
  }

  /** Messages waiting for this computer, oldest first; `more` when the service holds back the rest for the next call. */
  async inbox(): Promise<{ messages: WaitingMessage[]; more: boolean }> {
    const answer = obj(await this.call('GET', '/held/messages/inbox'));
    const messages = list(answer.messages).flatMap((m) => {
      const r = obj(m);
      const generation = num(r.generation);
      return str(r.id) && str(r.body) && generation !== null ? [{ id: r.id as string, from: str(r.from), to: str(r.to) ?? '', generation, body: r.body as string }] : [];
    });
    return { messages, more: answer.more === true };
  }

  async deleteMessage(id: string): Promise<void> {
    await this.call('DELETE', `/held/messages/${q(id)}`);
  }
}
