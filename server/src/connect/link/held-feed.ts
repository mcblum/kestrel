// What the service's `changed` notice says changed, applied to the change-feed readers without reading every feed
// (account-sessions.md section 5, "The change feed"; kestrel-connect.md, the notices). A service that carries the
// entries sends `after` (the previous notice's number on this connection), `held` (every listed record written or
// deleted since then, as `GET /held/changes` would answer, with its list) and `read` (the feeds to read in full).
// One of these per connection's worth of state: a dropped link forgets it, and the readers' catch-up reads on
// connect make each list current again.
import type { HeldChange } from './held-api.ts';

/** The feeds outside the held lists that a notice may say changed. */
export type NoticeFeed = 'expectations' | 'hooks';

export const NOTICE_FEEDS: ReadonlySet<NoticeFeed> = new Set(['expectations', 'hooks']);

/** One entry of a notice: a change-feed line and the list it is in (or, deleted, the list it left). */
export interface NoticeEntry extends HeldChange {
  list: string;
  /** The generation the record is sealed under, when the service says (always with `body`). */
  generation?: number;
  /** The record's sealed text as the service stores it, when small enough to ride the notice (a write only). */
  body?: string;
}

/** A body the notice carried, for the record reader to answer the read of that write with (record-reads.ts `pushed`). */
export interface PushedBody {
  id: string;
  seq: number;
  generation: number;
  version?: number;
  body: string;
}

export interface ChangedNotice {
  seq: number | null;
  /** A held entry could not be read: what the notice carries is not the whole of what changed. */
  damaged: boolean;
  /** Absent (undefined) from a service that sends no entries; null for the first notice on a connection. */
  after: number | null | undefined;
  held: NoticeEntry[];
  read: ReadonlySet<'held' | NoticeFeed>;
}

/** What a notice asks of this computer: which held readers to run (every one, or those `kick` names), and which other feeds to read. */
export interface NoticePlan {
  held: 'all' | ((reader: string) => boolean);
  feeds: ReadonlySet<NoticeFeed>;
  /**
   * The bodies the notice carried, but none older than this computer's own last write of the record. Each is the
   * record as written by its `seq`, so it answers the read of that write whether the notice was chained or not; the
   * caller hands on only those sealed under a generation it holds.
   */
  pushed: PushedBody[];
}

/** This computer's own writes, as the held API notes them (held-api.ts `putRecord`, `deleteRecord`). */
export interface WriteLog {
  /** A listed record written here, answered with `seq`. */
  wrote(list: string, id: string, seq: number): void;
}

/**
 * At most this many own writes are kept; past it, the oldest go (each is needed only until its list's mark passes it).
 * One let go before its list's mark passed it leaves that list read from the service before anything pushed is served.
 */
export const WRITES_KEPT_MAX = 1000;

/** A page of a list's feed, as the service answers one. */
export interface FeedPage {
  changes: HeldChange[];
  next: number;
  more: boolean;
}

/** The feed as one named reader asks it (held-api.ts): an answer from the notices when it can be, else `real`. */
export interface FeedReader {
  read(list: string, since: number, limit: number | undefined, real: () => Promise<FeedPage>): Promise<FeedPage>;
}

const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * One entry as the contract shapes it, or null: `deleted` a boolean; a delete with `writer` and `version` null; a live
 * entry with its writer's id and a number or null for `version`. Anything else is not guessed at (a live reading of a
 * deletion would be missed for good); the notice is then taken as not whole and every list is read.
 */
function entryOf(raw: unknown): NoticeEntry | null {
  const r = obj(raw);
  const list = str(r.list);
  const id = str(r.id);
  const seq = num(r.seq);
  if (!list || !id || seq === null || typeof r.deleted !== 'boolean') return null;
  if (!('version' in r) || (r.version !== null && num(r.version) === null)) return null;
  if (r.deleted) return r.writer === null && r.version === null ? { list, id, seq, writer: null, deleted: true } : null;
  const writer = str(r.writer);
  const version = num(r.version);
  if (!writer) return null;
  // A body is sealed under its generation: one without a whole generation is read as if it had none.
  const generation = num(r.generation);
  const body = typeof r.body === 'string' && r.body.length > 0 && generation !== null && Number.isInteger(generation) ? r.body : null;
  return {
    list, id, seq, writer, deleted: false,
    ...(version !== null ? { version } : {}),
    ...(generation !== null ? { generation } : {}),
    ...(body !== null ? { body } : {}),
  };
}

/** The bodies of the entries that carry one and are not older than this computer's own write of the record. */
function pushedOf(entries: readonly NoticeEntry[], stale: (entry: NoticeEntry) => boolean): PushedBody[] {
  const out: PushedBody[] = [];
  for (const entry of entries) {
    if (entry.deleted || entry.body === undefined || entry.generation === undefined || stale(entry)) continue;
    out.push({ id: entry.id, seq: entry.seq, generation: entry.generation, body: entry.body, ...(typeof entry.version === 'number' ? { version: entry.version } : {}) });
  }
  return out;
}

/** The change-feed line of an entry: what a reader is answered with, without its list or the body it carried. */
function changeOf(entry: NoticeEntry): HeldChange {
  const { list: _list, generation: _generation, body: _body, ...change } = entry;
  return change;
}

/** The notice as sent; one that says it carries entries but does not hold them in shape is read as from an older service. */
export function changedNoticeOf(raw: Record<string, unknown>): ChangedNotice {
  const seq = num(raw.seq);
  const older: ChangedNotice = { seq, damaged: false, after: undefined, held: [], read: new Set() };
  // With no number of its own, the next notice cannot be chained to this one: read as from an older service.
  if (seq === null || !('after' in raw) || !Array.isArray(raw.held) || !Array.isArray(raw.read)) return older;
  const after = raw.after === null ? null : num(raw.after);
  if (after === null && raw.after !== null) return older;
  const read = new Set<'held' | NoticeFeed>();
  for (const feed of raw.read) if (feed === 'held' || feed === 'expectations' || feed === 'hooks') read.add(feed);
  const held = raw.held.map(entryOf);
  const entries = held.filter((e): e is NoticeEntry => e !== null);
  return { seq, damaged: entries.length !== held.length, after, held: entries, read };
}

interface ListState {
  /** A full read of it finished on this connection, since the last time every list was forgotten. */
  live: boolean;
  /** The number the last answer handed out ended at; a reader asking from it is up to date but for `inbox`. */
  through: number | null;
  /** Entries newer than `through` from notices, oldest first. */
  inbox: HeldChange[];
  /** Real reads of it under way. */
  reading: number;
}

const writeKey = (list: string, id: string): string => `${list}\u0000${id}`;

/** How many times a read is asked again because writes of its list were let go while it was on its way. */
const MAX_READ_AGAIN = 3;

export class HeldFeed implements WriteLog {
  /**
   * For each record and list this computer wrote, the `seq` its last write was answered with. An entry about it with
   * a lower number (a notice sent before the write was answered, or a read under way during it) is older than what is
   * there now and is not applied. Kept across a dropped link (a read may still be answering); bounded by the marks.
   */
  private readonly written = new Map<string, number>();
  /** The `seq` of the last `changed` notice on this connection; null before the first. */
  private last: number | null = null;
  /** Bumped whenever every list is forgotten, so a read that started before does not make its list live. */
  private epoch = 0;
  private lists = new Map<string, ListState>();
  private readonly follows = new Map<string, Set<string>>();
  /** Per list, how many of its own writes were let go before its mark passed them: a read that saw this change asks again. */
  private readonly evictions = new Map<string, number>();

  /** The link dropped (or the key changed): nothing carried before counts on the next connection. */
  reset(): void {
    this.last = null;
    this.forget();
    this.follows.clear();
  }

  /**
   * The Connect account changed (connect.ts `changeAccount`, once the old account's calls have ended: a late answer
   * from it is refused by the call itself, so it notes nothing here). Its numbers belong to another account's sequence
   * and are never compared with the new one's, so everything goes, the own writes too.
   */
  forgetAccount(): void {
    this.reset();
    this.written.clear();
    this.evictions.clear();
  }

  wrote(list: string, id: string, seq: number): void {
    const key = writeKey(list, id);
    if ((this.written.get(key) ?? -Infinity) >= seq) return;
    this.written.delete(key);
    this.written.set(key, seq);
    while (this.written.size > WRITES_KEPT_MAX) {
      const [oldest, kept] = this.written.entries().next().value!;
      this.written.delete(oldest);
      this.letGo(oldest.slice(0, oldest.indexOf('\u0000')), kept);
    }
  }

  /**
   * An own write let go to keep the bound. When its list's mark has not passed it, an older entry about that record
   * could no longer be told from a real change: the list is no longer up to date, so nothing pushed is kept or served
   * for it until it is read from the service, which moves its mark past the write; a read under way asks again.
   */
  private letGo(list: string, seq: number): void {
    const state = this.lists.get(list);
    if (state && state.reading === 0 && state.through !== null && state.through >= seq) return;
    this.evictions.set(list, (this.evictions.get(list) ?? 0) + 1);
    if (!state) return;
    state.live = false;
    if (state.reading === 0) state.inbox = [];
  }

  // This computer's own delete changes nothing kept here: a delete is answered with no number, and its answer may come
  // back after the answer of a later write of the same record. A number kept past our delete hides only entries older
  // than our last write of a record we deleted since (an older deletion agrees; an older live entry describes a record
  // that is gone); a live entry newer than it is someone's real write and is applied. Pruning and the bound let it go.

  /** How many own writes are kept (for tests of the bound). */
  writesKept(): number {
    return this.written.size;
  }

  /** An entry older than this computer's last write of the same record and list. */
  private stale(list: string, change: HeldChange): boolean {
    const seq = this.written.get(writeKey(list, change.id));
    return seq !== undefined && change.seq < seq;
  }

  /** Own writes the list's mark has passed, with no read of it under way that started before them, are let go. */
  private prune(list: string, state: ListState): void {
    if (state.reading > 0 || state.through === null) return;
    const prefix = `${list}\u0000`;
    for (const [key, seq] of [...this.written]) if (key.startsWith(prefix) && seq <= state.through) this.written.delete(key);
  }

  noticed(raw: Record<string, unknown>): NoticePlan {
    const notice = changedNoticeOf(raw);
    const chained = notice.after !== undefined && notice.after === this.last;
    this.last = notice.seq;
    // Taken before anything is forgotten: the own writes are kept across it, and a body answers its own write either way.
    const pushed = pushedOf(notice.held, (entry) => this.stale(entry.list, entry));
    if (!chained) {
      this.forget();
      return { held: 'all', feeds: NOTICE_FEEDS, pushed };
    }
    const feeds = new Set([...notice.read].filter((f): f is NoticeFeed => f !== 'held'));
    // An entry it could not read is a change it would skip: every list is read, as for `held`.
    if (notice.read.has('held') || notice.damaged) {
      this.forget();
      return { held: 'all', feeds, pushed };
    }
    const changed = new Set<string>();
    for (const entry of notice.held) {
      const state = this.lists.get(entry.list);
      // A list not read yet (or whose read failed) is read in full when its reader runs: that read covers this.
      if (!state || (!state.live && state.reading === 0)) continue;
      const change = changeOf(entry);
      if (state.through !== null && change.seq <= state.through) continue;
      if (this.stale(entry.list, change)) continue;
      if (!state.inbox.some((c) => c.id === change.id && c.seq === change.seq)) state.inbox = [...state.inbox, change].sort((a, b) => a.seq - b.seq);
      changed.add(entry.list);
    }
    const due = (reader: string): boolean => {
      const lists = this.follows.get(reader);
      if (!lists || lists.size === 0) return true;
      return [...lists].some((list) => {
        const state = this.lists.get(list);
        return changed.has(list) || !state || (!state.live && state.reading === 0);
      });
    };
    return { held: due, feeds, pushed };
  }

  reader(name: string): FeedReader {
    return { read: (list, since, limit, real) => this.read(name, list, since, limit, real) };
  }

  private forget(): void {
    this.epoch++;
    this.lists = new Map();
  }

  private async read(reader: string, list: string, since: number, limit: number | undefined, real: () => Promise<FeedPage>): Promise<FeedPage> {
    const lists = this.follows.get(reader) ?? new Set<string>();
    lists.add(list);
    this.follows.set(reader, lists);
    let state = this.lists.get(list);
    if (!state) {
      state = { live: false, through: null, inbox: [], reading: 0 };
      this.lists.set(list, state);
    }
    // A reader asking from where the last answer ended, on a list whose every change since is in hand: no request.
    // `since` 0 is a whole read, which the notices cannot answer.
    if (state.live && since > 0 && since === state.through) {
      // A write here since the notice arrived makes an entry about that record older than what is there.
      state.inbox = state.inbox.filter((c) => !this.stale(list, c));
      const take = limit === undefined ? state.inbox : state.inbox.slice(0, limit);
      const next = Math.max(since, take.at(-1)?.seq ?? since);
      state.inbox = state.inbox.slice(take.length);
      state.through = next;
      this.prune(list, state);
      return { changes: take, next, more: state.inbox.length > 0 };
    }
    const epoch = this.epoch;
    state.reading++;
    let answer: FeedPage;
    try {
      // A write of this list let go while the read was on its way: its answer may predate that write, so ask again.
      for (let tries = 0; ; tries++) {
        const evicted = this.evictions.get(list) ?? 0;
        answer = await real();
        if ((this.evictions.get(list) ?? 0) === evicted) break;
        // Still being let go after this many: the answer cannot be trusted, and the reader's next pass reads again.
        if (tries >= MAX_READ_AGAIN) throw new Error('this computer wrote faster than the list could be read; it is read again on the next pass');
      }
    } catch (error) {
      state.reading--;
      if (epoch === this.epoch) state.live = false;
      if (!state.live && state.reading === 0) state.inbox = [];
      throw error;
    }
    state.reading--;
    if (epoch === this.epoch) {
      // A page with more after it does not cover the list: the next read goes to the service.
      state.live = !answer.more;
      state.through = answer.next;
      state.inbox = state.inbox.filter((c) => c.seq > answer.next);
    }
    if (!state.live && state.reading === 0) state.inbox = [];
    // A read under way while this computer wrote may answer with the record as it was before.
    const changes = answer.changes.filter((c) => !this.stale(list, c));
    if (state.live) this.prune(list, state);
    return { ...answer, changes };
  }
}
