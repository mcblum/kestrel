// Every session's moments as Bearings reads and writes them, this computer's and the account's other computers' alike
// (docs/designs/bearings.md, sections 4 and 5: the lead reads every session of the account, and every computer shows
// every session's moments).
//
// A session of this computer keeps its moments in its own row (`putMoments`, deleted with the session). A session of
// another computer has no row in `sessions` here, so its moments are kept among the replica's records, under
// `bearings-moments|<session id>`, held in memory once read; they go when its head goes (`keepOnly`). Callers see one
// store: Bearings' service and pass, and connect/link/moments-sync.ts, which brings in what the lead wrote and sends
// what this computer, as the lead, read.
import type { Persistence } from '../persistence/types.ts';
import { needsClassification, type MomentMark, type SessionMoments } from '../shared/bearings.ts';

const PREFIX = 'bearings-moments|';

/** The part of the store Bearings uses. */
export type MomentsDb = Pick<Persistence, 'getMoments' | 'putMoments' | 'listMoments' | 'listMomentMarks' | 'listUnclassifiedSessionIds' | 'listSpend' | 'putSpend' | 'deleteSpendBefore' | 'transaction' | 'getSetting'>;
type Backing = MomentsDb & Pick<Persistence, 'listAccountRecords' | 'putAccountRecord' | 'deleteAccountRecord'>;
type TxBacking = Pick<Persistence, 'getMoments' | 'putMoments' | 'listSpend' | 'putSpend' | 'putAccountRecord'>;

const newestOf = (r: SessionMoments): number => r.moments.reduce((n, m) => Math.max(n, m.at), r.through);

/**
 * Whether `incoming` has read further than `current`: further through the conversation, or as far with a newer moment.
 * A record from another computer replaces this one's only then, so a former lead's late write never undoes a read.
 */
export function readFurther(incoming: SessionMoments, current: SessionMoments | null): boolean {
  if (!current) return true;
  if (incoming.through !== current.through) return incoming.through > current.through;
  return newestOf(incoming) > newestOf(current);
}

export type MomentsListener = (sessionId: string, record: SessionMoments, from: 'here' | 'account') => void;

export class MomentsStore implements MomentsDb {
  private others: Map<string, SessionMoments> | null = null;
  private loading: Promise<Map<string, SessionMoments>> | null = null;
  private readonly listeners = new Set<MomentsListener>();

  /** The other computers' sessions as last read, before any transaction (`ready`). */
  private remote: ReadonlySet<string> = new Set();

  /** `elsewhere`: the sessions that run on another computer of the account (the replica's heads). */
  constructor(private readonly db: Backing, private readonly elsewhere: () => Promise<ReadonlySet<string>> = async () => new Set()) {}

  /** Read before a write, never inside a transaction: the store serializes, so asking it meanwhile would wait forever. */
  private async ready(): Promise<void> {
    await this.loaded();
    this.remote = await this.elsewhere();
  }

  onChange(listener: MomentsListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private told(sessionId: string, record: SessionMoments, from: 'here' | 'account'): void {
    for (const listener of this.listeners) listener(sessionId, record, from);
  }

  private async loaded(): Promise<Map<string, SessionMoments>> {
    if (this.others) return this.others;
    this.loading ??= this.db.listAccountRecords().then((rows) => {
      const out = new Map<string, SessionMoments>();
      for (const { key, value } of rows) {
        if (!key.startsWith(PREFIX)) continue;
        try {
          out.set(key.slice(PREFIX.length), JSON.parse(value) as SessionMoments);
        } catch {
          // Not readable: left out, and replaced by the next write.
        }
      }
      this.others = out;
      this.loading = null;
      return out;
    });
    return this.loading;
  }

  private other(sessionId: string): SessionMoments | null {
    return this.others?.get(sessionId) ?? null;
  }

  async getMoments(sessionId: string): Promise<SessionMoments | null> {
    return (await this.db.getMoments(sessionId)) ?? (await this.loaded()).get(sessionId) ?? null;
  }

  async putMoments(sessionId: string, record: SessionMoments): Promise<boolean> {
    await this.ready();
    return this.put(this.db, sessionId, record, 'here');
  }

  private async put(db: TxBacking, sessionId: string, record: SessionMoments, from: 'here' | 'account'): Promise<boolean> {
    // This computer's session: its own row; another computer's: the replica's records; one that is nowhere: nothing.
    if (await db.putMoments(sessionId, record)) {
      this.told(sessionId, record, from);
      return true;
    }
    if (!this.remote.has(sessionId)) return false;
    // Read before any transaction began (`loaded`), so nothing outside it is asked meanwhile.
    const others = this.others ?? new Map<string, SessionMoments>();
    await db.putAccountRecord(PREFIX + sessionId, JSON.stringify(record));
    this.others = new Map(others).set(sessionId, record);
    this.told(sessionId, record, from);
    return true;
  }

  /** A record another computer wrote: kept when it has read further than what is here. */
  async takeIn(sessionId: string, record: SessionMoments): Promise<boolean> {
    await this.ready();
    return this.db.transaction(async (tx) => {
      const current = (await tx.getMoments(sessionId)) ?? this.other(sessionId);
      if (!readFurther(record, current)) return false;
      return this.put(tx, sessionId, record, 'account');
    });
  }

  async listMoments(limit: number): Promise<{ sessionId: string; record: SessionMoments }[]> {
    const [here, others] = await Promise.all([this.db.listMoments(limit), this.loaded()]);
    if (others.size === 0) return here;
    const all = [...here, ...[...others].map(([sessionId, record]) => ({ sessionId, record }))];
    return all.sort((a, b) => newestOf(b.record) - newestOf(a.record) || (a.sessionId < b.sessionId ? -1 : Number(a.sessionId !== b.sessionId))).slice(0, limit);
  }

  async listMomentMarks(): Promise<MomentMark[]> {
    const [here, others] = await Promise.all([this.db.listMomentMarks(), this.loaded()]);
    return [...here, ...[...others].map(([sessionId, r]) => ({ sessionId, mark: r.mark, through: r.through }))];
  }

  async listUnclassifiedSessionIds(): Promise<string[]> {
    const [here, others] = await Promise.all([this.db.listUnclassifiedSessionIds(), this.loaded()]);
    return [...here, ...[...others].filter(([, r]) => r.moments.some(needsClassification)).map(([id]) => id)].sort();
  }

  /** Drops the other computers' sessions that are no longer the account's. */
  async keepOnly(sessionIds: ReadonlySet<string>): Promise<void> {
    const others = await this.loaded();
    const gone = [...others.keys()].filter((id) => !sessionIds.has(id));
    if (gone.length === 0) return;
    for (const id of gone) await this.db.deleteAccountRecord(PREFIX + id);
    const kept = new Map(others);
    for (const id of gone) kept.delete(id);
    this.others = kept;
    for (const id of gone) this.told(id, { mark: null, through: 0, moments: [] }, 'account');
  }

  listSpend: MomentsDb['listSpend'] = (from) => this.db.listSpend(from);
  putSpend: MomentsDb['putSpend'] = (row) => this.db.putSpend(row);
  deleteSpendBefore: MomentsDb['deleteSpendBefore'] = (day) => this.db.deleteSpendBefore(day);
  getSetting: MomentsDb['getSetting'] = (key) => this.db.getSetting(key);

  /** A transaction whose handle reads and writes moments as this store does. */
  async transaction<T>(fn: (tx: Persistence) => Promise<T>): Promise<T> {
    await this.ready();
    return this.db.transaction((tx) => {
      const wrapped = new Proxy(tx, {
        get: (target, key) => {
          if (key === 'getMoments') return async (id: string) => (await target.getMoments(id)) ?? this.other(id);
          if (key === 'putMoments') return (id: string, record: SessionMoments) => this.put(target, id, record, 'here');
          const value = Reflect.get(target, key) as unknown;
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
      return fn(wrapped);
    });
  }
}
