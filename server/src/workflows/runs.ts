// The runs this computer holds (shared/workflow-run.ts): one row each through the Persistence facade, those it runs
// and those the account's other computers run. Only the runner writes this computer's own (`put`, `change`), and the
// pull request workflow's writes of a run not yet started (`transact`, pull-requests/pr-runs.ts); the sync keeps
// the others' (`saveBook`), in the shape the agents' parts use (agent-book/parts.ts). Every write goes through one
// queue, each reading and writing in one transaction, so two writers never overwrite each other. The list is read once
// per change and shared.
import { keepFields, mergeFields, sameFields, sameStamped, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import { runOfField, runsAsFields } from '../shared/account-runs.ts';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import type { Persistence } from '../persistence/types.ts';

type RunsDb = Pick<Persistence, 'listRuns' | 'getRun' | 'putRun' | 'deleteRuns' | 'transaction'>;

/** What a transaction over the runs may do. */
export interface RunsTx {
  list(): Promise<Run[]>;
  get(id: string): Promise<Run | null>;
  put(run: Run): Promise<void>;
  delete(ids: readonly string[]): Promise<void>;
}

export class Runs {
  private writes: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly ownListeners = new Set<() => void>();

  constructor(private readonly db: RunsDb) {}

  private cached: Promise<Run[]> | null = null;

  /** Every run held, the most recently changed first: read once per change and shared, so never changed by a reader. */
  list(): Promise<Run[]> {
    this.cached ??= this.db.listRuns();
    return this.cached;
  }

  get(id: string): Promise<Run | null> {
    return this.db.getRun(id);
  }

  /** One of this computer's own runs, as the runner moved it. */
  put(run: Run): Promise<void> {
    return this.serial(async () => {
      await this.db.putRun(run);
      this.told(true);
    });
  }

  /**
   * One run read and written in one turn of the queue: `next` is given it as stored and says what it becomes, or
   * null to leave it. Resolves with what `next` answered alongside.
   */
  change<T>(id: string, next: (stored: Run | null) => { write: Run | null; answer: T }): Promise<T> {
    return this.serial(async () => {
      let answer!: T;
      let wrote = false;
      await this.db.transaction(async (tx) => {
        const result = next(await tx.getRun(id));
        answer = result.answer;
        if (result.write) {
          await tx.putRun(result.write);
          wrote = true;
        }
      });
      if (wrote) this.told(true);
      return answer;
    });
  }

  /**
   * Several of this computer's runs read and written together, in one turn of the queue and one transaction. `db`
   * is that transaction whole, for what else must be read or written in it (the setting the runs are read from).
   */
  transact<T>(work: (tx: RunsTx, db: Persistence) => Promise<T>): Promise<T> {
    return this.serial(async () => {
      let wrote = false;
      const result = await this.db.transaction((tx) =>
        work({
          list: () => tx.listRuns(),
          get: (id) => tx.getRun(id),
          put: async (w) => {
            await tx.putRun(w);
            wrote = true;
          },
          delete: async (ids) => {
            if (ids.length === 0) return;
            await tx.deleteRuns(ids);
            wrote = true;
          },
        }, tx),
      );
      if (wrote) this.told(true);
      return result;
    });
  }

  // ---- the book the sync carries -------------------------------------------------------------------------------------

  async book(): Promise<Fields> {
    return runsAsFields(await this.db.listRuns());
  }

  /** Keeps what a pass worked out; one changed here since the pass read it stays as it is now, the later stamp winning. */
  saveBook(fields: Fields, read: Fields): Promise<void> {
    return this.serial(async () => {
      let changed = false;
      await this.db.transaction(async (tx) => {
        const latest = runsAsFields(await tx.listRuns());
        const since = keepFields(latest, (key, stamped) => !sameStamped(read[key], stamped));
        const next = Object.keys(since).length > 0 ? mergeFields([fields, since]) : fields;
        if (sameFields(next, latest)) return;
        const gone = Object.keys(latest).filter((key) => !(key in next));
        if (gone.length > 0) await tx.deleteRuns(gone.map((key) => key.slice(3)));
        for (const [key, stamped] of Object.entries(next)) {
          if (sameStamped(latest[key], stamped)) continue;
          const run = runOfField(key, stamped[1]);
          if (run) await tx.putRun(run);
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
