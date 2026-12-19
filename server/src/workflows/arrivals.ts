// The arrivals this computer holds (shared/arrivals.ts): one row each through the Persistence facade, those it took and
// those the account's other computers took. Only the intake and the routing write this computer's own (`change`); the
// sync keeps the others' (`saveBook`), as the runs' store does (workflows/runs.ts). Every write goes through one queue,
// each reading and writing in one transaction; after each write of its own the factory's bound is kept (the oldest
// finished ones dropped). The list is read once per change and shared.
import { keepFields, mergeFields, sameFields, sameStamped, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import { arrivalOfField, arrivalsAsFields, arrivalsOverBound, type ArrivalRecord } from '@kestrel/agent-contract/shared/arrivals';
import type { Persistence } from '../persistence/types.ts';

type ArrivalsDb = Pick<Persistence, 'listArrivals' | 'getArrival' | 'putArrival' | 'deleteArrivals' | 'transaction'>;

export class Arrivals {
  private writes: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly ownListeners = new Set<() => void>();
  private cached: Promise<ArrivalRecord[]> | null = null;

  constructor(private readonly db: ArrivalsDb, private readonly now: () => number = Date.now) {}

  /** Every arrival held, the newest first: read once per change and shared, so never changed by a reader. */
  list(): Promise<ArrivalRecord[]> {
    this.cached ??= this.db.listArrivals();
    return this.cached;
  }

  get(id: string): Promise<ArrivalRecord | null> {
    return this.db.getArrival(id);
  }

  /**
   * One arrival read and written in one turn of the queue: `next` is given it as stored and says what it becomes, or
   * null to leave it. Resolves with what `next` answered alongside.
   */
  change<T>(id: string, next: (stored: ArrivalRecord | null) => { write: ArrivalRecord | null; answer: T }): Promise<T> {
    return this.serial(async () => {
      let answer!: T;
      let wrote = false;
      await this.db.transaction(async (tx) => {
        const result = next(await tx.getArrival(id));
        answer = result.answer;
        if (!result.write) return;
        await tx.putArrival(result.write);
        const over = arrivalsOverBound((await tx.listArrivals()).filter((a) => a.factory === result.write!.factory), undefined, this.now(), result.write.id);
        if (over.length > 0) await tx.deleteArrivals(over);
        wrote = true;
      });
      if (wrote) this.told(true);
      return answer;
    });
  }

  // ---- the book the sync carries -------------------------------------------------------------------------------------

  async book(): Promise<Fields> {
    return arrivalsAsFields(await this.db.listArrivals());
  }

  /** Keeps what a pass worked out; one changed here since the pass read it stays as it is now, the later stamp winning. */
  saveBook(fields: Fields, read: Fields): Promise<void> {
    return this.serial(async () => {
      let changed = false;
      await this.db.transaction(async (tx) => {
        const latest = arrivalsAsFields(await tx.listArrivals());
        const since = keepFields(latest, (key, stamped) => !sameStamped(read[key], stamped));
        const next = Object.keys(since).length > 0 ? mergeFields([fields, since]) : fields;
        if (sameFields(next, latest)) return;
        const gone = Object.keys(latest).filter((key) => !(key in next));
        if (gone.length > 0) await tx.deleteArrivals(gone.map((key) => key.slice(3)));
        for (const [key, stamped] of Object.entries(next)) {
          if (sameStamped(latest[key], stamped)) continue;
          const a = arrivalOfField(key, stamped[1]);
          if (a) await tx.putArrival(a);
        }
        changed = true;
      });
      if (changed) this.told(false);
    });
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onOwnChange(listener: () => void): () => void {
    this.ownListeners.add(listener);
    return () => this.ownListeners.delete(listener);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work, work);
    this.writes = next.catch(() => undefined);
    return next;
  }

  private told(own: boolean): void {
    this.cached = null;
    for (const listener of this.listeners) listener();
    if (own) for (const listener of this.ownListeners) listener();
  }
}
