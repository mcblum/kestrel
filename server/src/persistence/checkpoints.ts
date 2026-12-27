// Keeps the server's thread from ever waiting for the disk on account of the SQLite database
// (docs/designs/kestrel.md, "Saves never wait for the disk").
//
// In WAL mode with synchronous = NORMAL a save only appends to the log, except when SQLite tidies the log: it syncs the
// log and the database inside one save, and the log's header inside the next. On a slow or busy disk each sync takes
// from a tenth of a second to many seconds. Here a thread of its own (checkpoint-program.ts) does all three:
//
// - each 4 MB of log are copied into the database while saves go on;
// - from 16 MB the log is emptied. That needs a moment without saves, which it gets as a turn in the queue of the
//   persistence facade: saves wait for it, the server's thread does not. It is taken when nothing was saved since the
//   copy, so only one small sync is waited for, or regardless once the log is over 64 MB;
// - several Kestrels on one database settle on one that empties the log (checkpoint-program.ts);
// - if a copy is so slow that the log passes 256 MB meanwhile, saves wait for it to end.
//
// When the thread cannot do its work, SQLite's own checkpoint inside the saves is switched on again, with one line in the
// log, and the thread is tried again later. What a crash or a power cut can cost is what it always was: SQLite's own
// checkpoint, from another thread.
import { stat } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { CHECKPOINT_PROGRAM } from './checkpoint-program.ts';
import { DatabaseFile } from './database-file.ts';

const MB = 1024 * 1024;
/** Sizes of the log, in bytes. */
export interface LogLimits { copy: number; turn: number; hard: number; hold: number }
const LIMITS: LogLimits = { copy: 4 * MB, turn: 16 * MB, hard: 64 * MB, hold: 256 * MB };
export const LOOK_MS = 1_000;
/** After the thread failed. */
export const AGAIN_MS = 60_000;
/** After another reader kept the log from being emptied. */
export const TURN_AGAIN_MS = 10_000;
/** One look may fail by chance; this many in a row do not. */
const UNSEEN_LOOKS = 3;
/** Saves that waited this long for the log to be emptied are worth a line. */
const SAY_WAIT_MS = 1_000;

export interface CheckpointHost {
  /** The database file as SQLite has it open, links followed: the log lies beside that one. */
  path: string;
  /** Runs `work` while no save or read is under way, and keeps the next ones waiting until it ends. */
  alone<T>(work: () => Promise<T>): Promise<T>;
  /** Switches SQLite's own checkpoint, inside the saves, on or off. */
  automatic(on: boolean): void;
}

export interface CheckpointDeps {
  start?(data: ThreadData): Worker;
  say?(line: string): void;
  now?(): number;
  /** The log's size, in bytes. */
  size?(): Promise<number>;
  /** Small ones, so that a test need not write much. */
  limits?: LogLimits;
  /** 0: a test looks by itself. */
  lookMs?: number;
  /** Handed the one that was made, for a test that looks by itself. */
  made?(checkpoints: Checkpoints): void;
}

type Told = 'guard' | 'copy' | 'turn';
interface Answer { id: number; turned?: boolean; failed?: string }

/** What the thread is started with: the database as SQLite opens it, and the open file it syncs. */
export interface ThreadData { url: string; fd: number }

const startThread = (data: ThreadData): Worker => new Worker(CHECKPOINT_PROGRAM, { eval: true, workerData: data, env: {}, execArgv: ['--no-warnings'], name: 'kestrel-checkpoints' });

export class Checkpoints {
  private worker: Worker | null = null;
  private readonly file: DatabaseFile;
  /** Looks in a row that could not see the log. */
  private unseen = 0;
  private exited: Promise<void> = Promise.resolve();
  private readonly asked = new Map<number, { done(answer: Answer): void; fail(error: Error): void }>();
  private nextId = 0;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  /** The thread has its hold on the log, and SQLite's own checkpoint is off. */
  private ready = false;
  /** How much of the log was there when it was last copied. */
  private copied = 0;
  private passing: Promise<void> | null = null;
  private copying: Promise<unknown> | null = null;
  private holding = false;
  private startAgainAt = 0;
  /** Of the last turn in vain: it counts only while `kept` does. */
  private turnAgainAt = 0;
  private saidFailed = false;
  /** Turns in vain, one after the other: someone else reads the log. */
  private kept = 0;
  private saidKept = false;
  private saidWaitAt = -Infinity;

  private readonly limits: LogLimits;

  constructor(private readonly host: CheckpointHost, private readonly deps: CheckpointDeps = {}) {
    this.limits = deps.limits ?? LIMITS;
    this.file = new DatabaseFile(host.path);
  }

  start(): void {
    this.deps.made?.(this);
    this.begin();
    const every = this.deps.lookMs ?? LOOK_MS;
    if (every === 0) return;
    this.timer = setInterval(() => void this.look(), every);
    this.timer.unref();
  }

  /** One look at the log. What it sets going goes on after it (`settled`). */
  async look(): Promise<void> {
    let size: number;
    try {
      size = await this.size();
      this.unseen = 0;
    } catch (error) {
      if (!this.closed && this.ready && ++this.unseen >= UNSEEN_LOOKS) this.giveUp(error);
      return;
    }
    if (this.closed) return;
    if (this.passing) {
      if (this.copying && size >= this.limits.hold && !this.holding) this.holdSaves(this.copying);
      return;
    }
    if (!this.worker) {
      if (this.now() >= this.startAgainAt) this.begin();
      return;
    }
    if (!this.ready) return;
    if (size < this.copied) {
      // Someone else emptied it. Theirs may be the only hold now, and they may close.
      const letGo = this.kept > 0;
      this.copied = 0;
      this.kept = 0;
      if (letGo) return this.run(this.guard());
    }
    if (this.kept > 0) {
      // After a turn in vain only the next try copies: it takes a hold again, and must not keep it from others for long.
      // It needs no more in the log: whoever read it may be gone.
      if (size >= this.limits.turn && this.now() >= this.turnAgainAt) this.run(this.pass(size));
      return;
    }
    if (size - this.copied >= this.limits.copy) this.run(this.pass(size));
  }

  /** Resolves when nothing it set going is under way. */
  async settled(): Promise<void> {
    while (this.passing) await this.passing;
  }

  /**
   * Ends the thread, once what it does is done. Called after the saving connection closed: the thread's is then the last,
   * so the last copy, which SQLite makes as a database closes, is made there too.
   */
  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const worker = this.worker;
    if (worker) {
      worker.ref();
      worker.postMessage({ id: 0, what: 'close' });
      await this.exited;
    }
    this.file.release();
  }

  private begin(): void {
    let worker: Worker;
    const url = pathToFileURL(this.host.path);
    // Never make a database that is not there.
    url.searchParams.set('mode', 'rw');
    try {
      worker = (this.deps.start ?? startThread)({ url: url.href, fd: this.file.fd });
    } catch (error) {
      this.failed(error);
      return;
    }
    this.worker = worker;
    worker.unref();
    let why: unknown = new Error('its thread ended');
    worker.on('error', (error) => (why = error));
    worker.on('message', (answer: Answer) => {
      const waiting = this.asked.get(answer.id);
      this.asked.delete(answer.id);
      if (answer.failed === undefined) return waiting?.done(answer);
      why = new Error(answer.failed);
      waiting?.fail(why as Error);
    });
    this.exited = new Promise((resolve) =>
      worker.once('exit', () => {
        this.worker = null;
        for (const waiting of this.asked.values()) waiting.fail(why as Error);
        this.asked.clear();
        this.failed(why);
        resolve();
      }),
    );
    this.run(this.guard());
  }

  /** Has the thread hold the log. SQLite's own checkpoint is off from then on. */
  private guard(): Promise<void> {
    return this.host.alone(async () => {
      if (this.closed) return;
      await this.ask('guard');
      if (this.closed) return;
      this.host.automatic(false);
      this.copied = 0;
      this.kept = 0;
      this.ready = true;
    });
  }

  private async pass(size: number): Promise<void> {
    this.copying = this.ask('copy');
    await this.copying.finally(() => (this.copying = null));
    this.copied = size;
    if (!this.ready) return;
    this.saidFailed = false;
    if (size < this.limits.turn) return;
    await this.host.alone(async () => {
      if (this.closed) return;
      const now = await this.size();
      if (this.closed || (now !== size && now < this.limits.hard && this.kept === 0)) return;
      const from = this.now();
      const { turned } = await this.ask('turn');
      this.sayWait(this.now() - from);
      this.copied = turned ? 0 : now;
      if (turned) {
        this.kept = 0;
        this.saidKept = false;
        return;
      }
      this.kept++;
      this.turnAgainAt = this.now() + TURN_AGAIN_MS;
      // The first time it may be another Kestrel's thread, which empties the log itself now that this one let go.
      if (this.kept > 1 && now >= this.limits.hard && !this.saidKept) {
        this.saidKept = true;
        this.say(`[kestrel] the database's log is ${Math.round(now / MB)} MB and cannot be emptied: another program is reading the database. It is tried again until that program is done.`);
      }
    });
  }

  /** What was set going, with its failure taken: the thread's end says why (`failed`). */
  private run(work: Promise<unknown>): void {
    const passing: Promise<void> = work.then(() => undefined, () => undefined).then(() => {
      if (this.passing === passing) this.passing = null;
    });
    this.passing = passing;
  }

  private holdSaves(copying: Promise<unknown>): void {
    this.holding = true;
    void this.host
      .alone(async () => {
        const from = this.now();
        await copying.catch(() => undefined);
        this.sayWait(this.now() - from);
      })
      .finally(() => (this.holding = false));
  }

  private ask(what: Told): Promise<Answer> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error('its thread ended'));
    const id = ++this.nextId;
    // Someone may be waiting for the answer, so the process stays for it.
    worker.ref();
    return new Promise<Answer>((done, fail) => {
      this.asked.set(id, { done, fail });
      worker.postMessage({ id, what });
    }).finally(() => {
      if (this.asked.size === 0 && !this.closed) worker.unref();
    });
  }

  /** The log cannot be watched, so nothing would keep it short: the saves tidy it, and the thread ends. */
  private giveUp(why: unknown): void {
    this.unseen = 0;
    this.failed(why);
    this.worker?.postMessage({ id: 0, what: 'close' });
  }

  private failed(why: unknown): void {
    this.ready = false;
    if (this.closed) return;
    this.startAgainAt = this.now() + AGAIN_MS;
    this.host.automatic(true);
    if (this.saidFailed) return;
    this.saidFailed = true;
    this.say(`[kestrel] the database's log cannot be tidied beside the server's work (${why instanceof Error ? why.message : String(why)}). Saves do it themselves until it can, and may wait for the disk.`);
  }

  private sayWait(ms: number): void {
    if (ms < SAY_WAIT_MS || this.now() - this.saidWaitAt < AGAIN_MS) return;
    this.saidWaitAt = this.now();
    this.say(`[kestrel] saves waited ${(ms / 1000).toFixed(1)} s for the disk. Everything else went on.`);
  }

  private async size(): Promise<number> {
    if (this.deps.size) return this.deps.size();
    try {
      return (await stat(`${this.host.path}-wal`)).size;
    } catch (error) {
      // Before the thread has its hold there may be no log. After, there always is one.
      if (!this.ready && (error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
  }

  private say(line: string): void {
    (this.deps.say ?? ((text) => console.warn(text)))(line);
  }

  private now(): number {
    return this.deps.now?.() ?? performance.now();
  }
}
