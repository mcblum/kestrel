// The service's API for the account data key, held records and waiting messages, typed (design doc
// kestrel-connect.md, "Phase 3 as built, part C, and phase 5 as built": the route table). Every
// sealed string here is opaque to the service; nothing is opened in this file.
import { ServiceRefusal, type ServiceMethod } from './service.ts';
import { deviceKindOf, type DeviceKind } from '@kestrel/agent-contract/shared/connect';
import type { FeedPage, FeedReader, WriteLog } from './held-feed.ts';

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

const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const q = encodeURIComponent;

function asRecord(raw: unknown, includeVersion = false): HeldRecord | null {
  const r = obj(raw);
  const id = str(r.id);
  const generation = num(r.generation);
  if (!id || generation === null) return null;
  return { id, generation, session: str(r.session), project: str(r.project), bytes: num(r.bytes) ?? 0, ...(includeVersion && num(r.version) !== null ? { version: r.version as number } : {}), ...(typeof r.body === 'string' ? { body: r.body } : {}), ...('list' in r ? { list: str(r.list) } : {}) };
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
  ) {}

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
    const answer = obj(await this.call('PUT', `/held/records/${q(id)}`, body));
    const seq = num(obj(answer.record).seq);
    if (body.list && seq !== null) this.writes?.wrote(body.list, id, seq);
    const usage = obj(answer.usage);
    return num(usage.bytes) !== null && num(usage.limit) !== null ? { bytes: usage.bytes as number, limit: usage.limit as number } : null;
  }

  /**
   * Many records in one call (`POST /held/records/write`, at most `HELD_WRITE_BATCH`): each written exactly as its own
   * `putRecord`, in order, independent of the others, with a refusal per record. Null when the service is from before the
   * route; the caller then writes them one by one.
   */
  async writeRecords(records: readonly HeldWrite[]): Promise<HeldWriteResult[] | null> {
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
      batch.forEach((record, at) => {
        const row = obj(results[at]);
        const error = obj(row.error);
        if (str(row.id) !== record.id) {
          out.push({ id: record.id, error: new ServiceRefusal(502, 'bad-answer', 'Kestrel Connect did not answer for this record.') });
        } else if (str(error.code)) {
          out.push({ id: record.id, error: new ServiceRefusal(409, error.code as string, str(error.message) ?? 'Kestrel Connect refused the record.') });
        } else {
          const seq = num(obj(row.record).seq);
          if (record.list && seq !== null) this.writes?.wrote(record.list, record.id, seq);
          out.push({ id: record.id });
        }
      });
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
      return id && seq !== null ? [{ id, seq, writer: str(row.writer), deleted: row.deleted === true }] : [];
    });
    return { changes, next: num(answer.next) ?? since, more: answer.more === true };
  }

  async recordsBelow(generation: number, limit = 50): Promise<HeldRecord[]> {
    return list(obj(await this.call('GET', `/held/records?below=${generation}&limit=${limit}`)).records).flatMap((r) => asRecord(r) ?? []);
  }

  /** Records by id, with their bodies (at most 100 at a time); an id the service does not hold is left out. */
  async readRecords(ids: readonly string[], includeVersion = false): Promise<HeldRecord[]> {
    const out: HeldRecord[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const answer = obj(await this.call('POST', '/held/records/read', { ids: ids.slice(i, i + 100) }));
      out.push(...list(answer.records).flatMap((r) => asRecord(r, includeVersion) ?? []));
    }
    return out;
  }

  async deleteRecord(id: string): Promise<void> {
    await this.call('DELETE', `/held/records/${q(id)}`);
  }

  async deleteRecords(by: { session: string } | { project: string }): Promise<void> {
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
