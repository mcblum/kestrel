// The bodies of held records, read for every reader of one connection together (kestrel-connect.md, "Reading and
// writing only what changed"). Each reader used to ask `POST /held/records/read` for its own records as soon as a
// notice woke it, so a notice that woke several asked several times, and two readers wanting one record asked twice.
// Here:
//
// - what is asked within one short window (shorter still after a quiet time) goes in one request (at most `READ_BATCH` ids each; split again when the
//   service says the answer would be too big);
// - a record already being read is not asked again: the caller waits for the read under way (its failure too), and
//   asks again only when that answer was written before the change the caller was told of;
// - a record whose change the caller was told of, and which was read as written by that change or a later one, is
//   answered from the bodies kept here, so a whole re-read of a list does not fetch it again.
//
// Freshness is judged by the account-wide number of the write (`seq`), which rises with every write and is never
// reused, never by a record's `version`, which starts again at 1 when a record is deleted and written again.
//
// One per connection to the service, for the life of the account on it: `forget` when the account changes.
import { asRecord, type HeldRecord, type ServiceCall } from './held-api.ts';
import { ServiceRefusal } from './service.ts';

/** A record to read: its id, and the number of the change the feed or a notice said it was written by (when it said). */
export interface RecordWant {
  id: string;
  seq?: number | null;
}

/** The service's bound on one read. */
export const READ_BATCH = 100;
/** How long what is asked is gathered before one request goes (production; a test may pass 0, the same turn only). */
export const RECORD_READS_WINDOW_MS = 250;
/** After a quiet time only this long: the readers one notice woke ask within a few milliseconds of each other. */
export const FIRST_READ_MS = 25;
/** At most this many characters of bodies are kept, the least recently used going first. */
export const BODIES_KEPT_CHARS = 8 * 1024 * 1024;

type Read = (call: ServiceCall, ids: readonly string[]) => Promise<HeldRecord[]>;
type Kept = HeldRecord & { seq: number };

/** A body a `changed` notice carried (held-feed.ts `PushedBody`), sealed under a generation this computer holds. */
export interface Pushed {
  id: string;
  seq: number;
  generation: number;
  version?: number;
  body: string;
}

interface Waiting {
  resolve(record: HeldRecord | null): void;
  reject(error: unknown): void;
}

const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

export class RecordReads {
  /** Ids asked for in this window, with who waits for each. */
  private pending = new Map<string, Waiting[]>();
  private call: ServiceCall | null = null;
  private timer: NodeJS.Timeout | null = null;
  private scheduled = false;
  private sentAt = -Infinity;
  /** Reads sent and not answered yet, by id: the record, null when the service does not hold it, or the read's failure. */
  private inflight = new Map<string, Promise<HeldRecord | null>>();
  /** Bodies read, by id, with the number of the write that made them; most recently used last. */
  private kept = new Map<string, Kept>();
  private keptChars = 0;
  /** Bumped by `forget`: an answer to a read sent before is not kept. */
  private epoch = 0;
  /** Counts bodies taken from notices; `pushedAt` says, per kept id, the count when its body was pushed. */
  private pushes = 0;
  private readonly pushedAt = new Map<string, number>();
  /** How many requests went to the service (for tests). */
  requests = 0;

  constructor(
    private readonly windowMs: number = RECORD_READS_WINDOW_MS,
    private readonly read: Read = readSplitting,
  ) {}

  /** Records by id, with their bodies; an id the service does not hold is left out. A failed read fails every asker. */
  async records(call: ServiceCall, wants: readonly (string | RecordWant)[]): Promise<HeldRecord[]> {
    // One ask per id, at the newest change any want of it names (null: none said).
    const asked = new Map<string, number | null>();
    for (const want of wants) {
      const id = typeof want === 'string' ? want : want.id;
      const seq = typeof want === 'string' ? null : (want.seq ?? null);
      const before = asked.get(id) ?? null;
      asked.set(id, before === null ? seq : seq === null ? before : Math.max(before, seq));
    }
    const answers = await Promise.all([...asked].map(([id, seq]) => this.one(call, id, seq)));
    return answers.filter((r): r is HeldRecord => r !== null);
  }

  /**
   * A body a notice carried: kept as the record written by `seq`, so a reader told of that write (or an earlier one) is
   * answered without a request. Never replaces a body kept from a later write. Only a reader that names the write it
   * was told of is answered from it, as with every kept body; the notice says nothing of the record's session or
   * project, which no such reader uses.
   */
  pushed(record: Pushed): void {
    const had = this.kept.get(record.id);
    if (had && had.seq >= record.seq) return;
    const kept: Kept = {
      id: record.id, generation: record.generation, session: null, project: null, bytes: record.body.length,
      seq: record.seq, body: record.body, ...(record.version !== undefined ? { version: record.version } : {}),
    };
    this.keep(record.id, kept);
    if (this.kept.get(record.id) === kept) this.pushedAt.set(record.id, ++this.pushes);
  }

  /** The account changed: nothing read for the old one is answered or kept. */
  forget(): void {
    this.epoch++;
    this.kept.clear();
    this.pushedAt.clear();
    this.keptChars = 0;
    this.inflight.clear();
    const waiting = this.pending;
    this.pending = new Map();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.scheduled = false;
    for (const list of waiting.values()) for (const w of list) w.reject(new Error('The Connect account changed.'));
  }

  private async one(call: ServiceCall, id: string, seq: number | null): Promise<HeldRecord | null> {
    // A body is current for this asker only when it was written by the change it was told of, or a later one.
    const current = (record: HeldRecord | null): boolean => seq === null || (record?.seq ?? -Infinity) >= seq;
    if (seq !== null) {
      const kept = this.kept.get(id);
      if (kept && kept.seq >= seq) {
        this.kept.delete(id);
        this.kept.set(id, kept);
        return kept;
      }
    }
    const under = this.inflight.get(id);
    if (under) {
      // Its failure is this asker's failure too: only a read that answered can say the record is not held.
      const answer = await under;
      if (answer ? current(answer) : seq === null) return answer;
      // Sent before the change this asker was told of: ask again.
    }
    return this.ask(call, id);
  }

  private ask(call: ServiceCall, id: string): Promise<HeldRecord | null> {
    this.call = call;
    return new Promise((resolve, reject) => {
      const list = this.pending.get(id) ?? [];
      list.push({ resolve, reject });
      this.pending.set(id, list);
      if (this.pending.size >= READ_BATCH) return this.flush();
      this.schedule();
    });
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    if (this.windowMs > 0) {
      // The first after a quiet time goes almost at once; while reads go often, at most one each window.
      const wait = Math.max(Math.min(this.windowMs, FIRST_READ_MS), this.sentAt + this.windowMs - Date.now());
      this.timer = setTimeout(() => this.flush(), Math.min(wait, this.windowMs));
      this.timer.unref?.();
    } else {
      // Only what is asked in the same turn goes together.
      queueMicrotask(() => { if (this.scheduled) this.flush(); });
    }
  }

  private flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.scheduled = false;
    const batch = this.pending;
    const call = this.call;
    this.pending = new Map();
    if (batch.size === 0 || !call) return;
    const ids = [...batch.keys()];
    const epoch = this.epoch;
    const sentAt = this.pushes;
    this.sentAt = Date.now();
    this.requests++;
    const answered = this.read(call, ids).then((records) => new Map(records.map((r) => [r.id, r])));
    for (const id of ids) {
      const one = answered.then((byId) => byId.get(id) ?? null);
      // Nobody may be left holding an unhandled rejection: each joiner awaits `one` itself.
      one.catch(() => undefined);
      this.inflight.set(id, one);
      void one.then(() => undefined, () => undefined).finally(() => {
        if (this.inflight.get(id) === one) this.inflight.delete(id);
      });
    }
    answered.then(
      (byId) => {
        for (const [id, waiting] of batch) {
          const record = byId.get(id) ?? null;
          if (epoch === this.epoch) this.answered(id, record, sentAt);
          for (const w of waiting) w.resolve(record);
        }
      },
      (error: unknown) => {
        for (const waiting of batch.values()) for (const w of waiting) w.reject(error);
      },
    );
  }

  /**
   * A read's answer, kept unless what is kept is newer: a body from a later write (pushed while the read was on its way,
   * or read since), or, when the service said it does not hold the record, a body pushed after the read was sent (the
   * record was written again after the read was answered; a deletion after that push names its own, later number).
   */
  private answered(id: string, record: HeldRecord | null, sentAt: number): void {
    const had = this.kept.get(id);
    if (had && record && typeof record.seq === 'number' && had.seq > record.seq) return;
    if (had && !record && (this.pushedAt.get(id) ?? 0) > sentAt) return;
    if (had && record && typeof record.seq !== 'number') return;
    this.keep(id, record);
  }

  private keep(id: string, record: HeldRecord | null): void {
    const had = this.kept.get(id);
    if (had) {
      this.keptChars -= had.body?.length ?? 0;
      this.kept.delete(id);
      this.pushedAt.delete(id);
    }
    if (!record || typeof record.seq !== 'number' || !record.body) return;
    if (record.body.length > BODIES_KEPT_CHARS / 4) return;
    this.kept.set(id, record as Kept);
    this.keptChars += record.body.length;
    for (const [oldest, r] of this.kept) {
      if (this.keptChars <= BODIES_KEPT_CHARS) break;
      this.kept.delete(oldest);
      this.pushedAt.delete(oldest);
      this.keptChars -= r.body?.length ?? 0;
    }
  }
}

/** One `POST /held/records/read` (at most `READ_BATCH` ids at a time), each record with its version and the number of its write. */
async function readOnce(call: ServiceCall, ids: readonly string[]): Promise<HeldRecord[]> {
  const out: HeldRecord[] = [];
  for (let i = 0; i < ids.length; i += READ_BATCH) {
    const answer = obj(await call('POST', '/held/records/read', { ids: ids.slice(i, i + READ_BATCH) }));
    for (const raw of Array.isArray(answer.records) ? answer.records : []) {
      const record = asRecord(raw, true, true);
      if (record) out.push(record);
    }
  }
  return out;
}

/**
 * `readOnce`, split in halves while the service says the answer would be too big (`413 read-too-big`, over 64 MB), down
 * to one record a request: records gathered together must never fail where each alone would be read.
 */
export async function readSplitting(call: ServiceCall, ids: readonly string[]): Promise<HeldRecord[]> {
  try {
    return await readOnce(call, ids);
  } catch (error) {
    if (!(error instanceof ServiceRefusal && error.code === 'read-too-big') || ids.length < 2) throw error;
    const half = Math.ceil(ids.length / 2);
    return [...(await readSplitting(call, ids.slice(0, half))), ...(await readSplitting(call, ids.slice(half)))];
  }
}
