// The one long-lived helper process that starts the server's short commands (helper-program.ts), and the server's end of
// it. Starting a program copies the starting process's page tables on Linux, on the calling thread: tens of
// milliseconds from a server of several hundred megabytes, during which it answers nothing. From a small process the
// same start costs two or three, and none of it on the server's thread.
//
// A helper that stops is replaced at the next command. A command it had not taken yet is given to the next one; one it
// was running is ended where that is safe (orphan.ts) and only then fails with a reason, which says so when it may still
// be running; it is never run twice by itself, since what it had done is not known. When no helper can
// be started at all, `run` answers false and the caller starts the command itself.
//
// The helper keeps each command's time limit. The server does not rely on it for an answer: while a command is with the
// helper it is asked now and then whether it still answers, and one that does not is ended and replaced as above. A
// command well past its limit with a helper that does answer (it cannot be killed: a dead mount) fails alone.
import { spawn, type ChildProcess } from 'node:child_process';
import { HELPER_PROGRAM } from './helper-program.ts';
import { GRACE_MS, endOrphan, type ProcessMark } from './orphan.ts';

/** What `execFile` is given, as the helper passes it on. */
export interface StartOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  maxBuffer?: number;
  killSignal?: NodeJS.Signals;
  shell?: boolean | string;
  windowsHide?: boolean;
}

export interface CommandRequest {
  file: string;
  args: readonly string[];
  options: StartOptions;
  input?: string | Uint8Array;
}

/** How a command ended: `error` as `execFile` gives it, null when it exited 0. */
export interface CommandEnd {
  error: CommandError | null;
  stdout: Buffer;
  stderr: Buffer;
}

/** What `execFile` says of a command that failed: `code` is its exit code, or why it could not be started. */
export interface CommandError extends Error {
  code?: string | number | null;
  killed?: boolean;
  signal?: NodeJS.Signals | null;
  cmd?: string;
}

interface Running {
  request: CommandRequest;
  end(result: CommandEnd): void;
  /** Given to a helper that said it is ready: it may have started, so it is never given to another. */
  taken: boolean;
  /** When it must have ended, by its own limit and what the helper takes to enforce it. Null without a limit, or until it is taken. */
  late: number | null;
  /** The first ask sent once it was late: a helper that answers that one, and still has not ended it, cannot. */
  asked: number | null;
  /** The process, as its helper marked it. Null until it says so, and once the process ended by itself (something it started still holds its output): its id is then no longer its own. */
  mark: ProcessMark | null;
  out: Buffer[];
  err: Buffer[];
}

interface FromHelper {
  ready?: true;
  pong?: number;
  id?: number;
  mark?: ProcessMark;
  exited?: true;
  out?: Uint8Array;
  err?: Uint8Array;
  done?: true;
  error?: Record<string, unknown>;
}

/** Helpers that end before they are ready, one after the other, before the server starts commands itself. */
const TRIES = 3;

/** How long the channel of a helper that ended has to give what it still holds (a command's process id). */
const DRAIN_MS = 1_000;

export interface HelperPatience {
  /** How often a helper with something to do is asked whether it still answers. */
  askMs: number;
  /** Asked this often in a row with nothing heard, it is replaced. Counted, not timed: a server that was held up itself (a long pass, a computer asleep) asks once, then reads the answer. */
  asks: number;
  /** How long past its limit a command may take: the helper's own SIGKILL comes 3 seconds after it. */
  lateMs: number;
}
const PATIENCE: HelperPatience = { askMs: 3_000, asks: 5, lateMs: 8_000 };

/** The helper's own environment: Kestrel's executable as Node (Electron needs telling), and none of the server's Node options (an inspector's port, a loader). */
function helperEnv(): NodeJS.ProcessEnv {
  const { NODE_OPTIONS: _options, ...env } = process.env;
  return process.versions.electron ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env;
}

const startHelper = (): ChildProcess => spawn(process.execPath, ['-e', HELPER_PROGRAM], { env: helperEnv(), stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'advanced', windowsHide: true });

const bufferOf = (data: Uint8Array): Buffer => (Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength));

/** Said of a command whose helper stopped under it. Names the program only, never its arguments. */
export const helperStopped = (file: string): string => `${file} was stopped before it finished: the process Kestrel runs commands in ended. Try again.`;
/** The same when it is not known that it ended. */
export const helperLost = (file: string): string => `${file} may still be running: the process Kestrel runs commands in ended, and it is not known to have been stopped. Check before you try again.`;

/** Said of a command that outlived its limit and every signal. */
export const helperLate = (file: string): string => `${file} did not end within its time limit and could not be stopped. It may still be running: check before you try again.`;

export class CommandHelper {
  private child: ChildProcess | null = null;
  private ready = false;
  /** The helper's process ended and its channel is still being read. */
  private ended = false;
  private failures = 0;
  private asking: NodeJS.Timeout | null = null;
  /** How often it was asked since it was last heard. */
  private unanswered = 0;
  private asks = 0;
  private nextId = 0;
  /** Who waits for a helper to be ready, or for this one to be over (`whenReady`). */
  private readonly waiters: (() => void)[] = [];
  private readonly running = new Map<number, Running>();

  private readonly start: () => ChildProcess;

  private readonly patience: HelperPatience;

  constructor(start: () => ChildProcess = startHelper, patience: HelperPatience = PATIENCE) {
    this.start = start;
    this.patience = patience;
  }

  /** Starts the helper now, while the server is still small, rather than at the first command. */
  warm(): void {
    if (!this.child && this.failures < TRIES) this.open();
  }

  /** Whether a command given now would first wait for a helper to start. */
  get starting(): boolean {
    return this.child ? !this.ready || this.ended : this.failures < TRIES;
  }

  /** Resolves once a command given now starts at once: a helper is ready, or none can be started. */
  async whenReady(): Promise<void> {
    while (this.starting) {
      this.warm();
      if (!this.starting) return;
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        this.hold();
      });
    }
  }

  private tellWaiters(): void {
    for (const waiter of this.waiters.splice(0)) waiter();
    this.hold();
  }

  /** The helper's process id, or null while there is none. */
  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  /**
   * Has the helper run a command; `end` is called once. Returns what ends it early, or null when there is no helper to
   * run it (none could be started): the caller then runs it itself.
   */
  run(request: CommandRequest, end: (result: CommandEnd) => void): (() => void) | null {
    this.warm();
    if (!this.child) return null;
    const id = ++this.nextId;
    this.running.set(id, { request, end, taken: false, late: null, asked: null, mark: null, out: [], err: [] });
    this.hold();
    if (this.ready && !this.ended) this.give(id);
    return () => {
      const command = this.running.get(id);
      if (!command) return;
      if (command.taken) this.child?.send({ abort: id, signal: request.options.killSignal ?? 'SIGTERM' }, () => undefined);
      else this.finish(id, null);
    };
  }

  private open(): void {
    let child: ChildProcess;
    try {
      child = this.start();
    } catch {
      this.failures = TRIES;
      return;
    }
    this.child = child;
    this.ready = false;
    this.ended = false;
    this.unanswered = 0;
    let over = false;
    const stopped = () => {
      if (over) return;
      over = true;
      this.stopped(child);
    };
    child.once('error', stopped);
    // Its last words may still be in the channel, which closes once they are read: nothing more is given to it meanwhile.
    child.once('exit', () => {
      if (this.child === child) this.ended = true;
      if (child.connected) setTimeout(stopped, DRAIN_MS);
      else stopped();
    });
    child.once('disconnect', stopped);
    child.on('message', (message) => this.heard(message as FromHelper));
    this.hold();
  }

  private give(id: number): void {
    const command = this.running.get(id)!;
    command.taken = true;
    const limit = command.request.options.timeout;
    if (limit) command.late = performance.now() + limit + this.patience.lateMs;
    // A failed send is followed by the helper's end, which settles the command.
    this.child!.send({ id, file: command.request.file, args: [...command.request.args], options: command.request.options, input: command.request.input }, () => undefined);
  }

  /** Whether the helper still answers, and whether a command should have ended long ago. */
  private look(): void {
    const child = this.child;
    if (!child || this.ended) return;
    if (this.unanswered >= this.patience.asks) {
      // Its end is followed by what it still had to say, and then by `stopped`; which comes regardless if it cannot end.
      this.ended = true;
      child.kill('SIGKILL');
      setTimeout(() => this.stopped(child), GRACE_MS);
      return;
    }
    this.unanswered++;
    const ask = ++this.asks;
    const now = performance.now();
    for (const command of this.running.values()) if (command.late !== null && command.asked === null && now > command.late) command.asked = ask;
    child.send({ ping: ask }, () => undefined);
  }

  private heard(message: FromHelper): void {
    this.unanswered = 0;
    if (message.pong) {
      // Only an answer to an ask made after the limit says that the helper is well and the command is not. Until then it
      // stays under watch, to be ended with a helper that hangs.
      for (const [id, { asked, request }] of [...this.running]) if (asked !== null && message.pong >= asked) this.finish(id, Object.assign(new Error(helperLate(request.file)), { code: 'ECOMMANDLATE', killed: false, signal: null }));
      return;
    }
    if (message.ready) {
      this.ready = true;
      this.failures = 0;
      if (!this.ended) for (const [id, command] of this.running) if (!command.taken) this.give(id);
      this.tellWaiters();
      return;
    }
    const command = this.running.get(message.id!);
    if (!command) return;
    if (message.mark) command.mark = message.mark;
    if (message.exited) command.mark = null;
    if (message.out) command.out.push(bufferOf(message.out));
    if (message.err) command.err.push(bufferOf(message.err));
    if (message.done) this.finish(message.id!, message.error ? errorOf(message.error) : null);
  }

  private finish(id: number, error: CommandError | null): void {
    const command = this.running.get(id);
    if (!command) return;
    this.running.delete(id);
    this.hold();
    command.end({ error, stdout: Buffer.concat(command.out), stderr: Buffer.concat(command.err) });
  }

  private stopped(child: ChildProcess): void {
    if (this.child !== child) return;
    if (!this.ready) this.failures++;
    this.child = null;
    this.ready = false;
    child.kill('SIGKILL');
    const left = [...this.running];
    this.running.clear();
    this.tellWaiters();
    const again: [number, Running][] = [];
    for (const [id, command] of left) {
      if (!command.taken) {
        again.push([id, command]);
        continue;
      }
      // Its parent is gone and nobody reads what it prints: ended here, and its caller told once it is.
      void (command.mark ? endOrphan(command.mark) : Promise.resolve(false)).then((killed) => {
        command.end({ error: Object.assign(new Error((killed ? helperStopped : helperLost)(command.request.file)), { code: 'EHELPERSTOPPED', killed, signal: null }), stdout: Buffer.concat(command.out), stderr: Buffer.concat(command.err) });
      });
    }
    if (again.length === 0) return;
    this.warm();
    for (const [id, command] of again) {
      if (this.child) this.running.set(id, command);
      else command.end({ error: Object.assign(new Error(helperStopped(command.request.file)), { code: 'ENOHELPER' }), stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
    }
    this.hold();
  }

  /** The helper keeps the server's process open, and is asked whether it answers, only while a command runs or waits for it. */
  private hold(): void {
    const wanted = this.running.size > 0 || this.waiters.length > 0;
    if (wanted && !this.asking) {
      this.unanswered = 0;
      this.asking = setInterval(() => this.look(), this.patience.askMs);
      this.asking.unref();
    } else if (!wanted && this.asking) {
      clearInterval(this.asking);
      this.asking = null;
    }
    const child = this.child;
    if (!child) return;
    const channel = child.channel as { ref?(): void; unref?(): void } | null | undefined;
    if (wanted) {
      child.ref();
      channel?.ref?.();
    } else {
      child.unref();
      channel?.unref?.();
    }
  }
}

function errorOf(plain: Record<string, unknown>): CommandError {
  const { name, message, ...rest } = plain;
  const error = Object.assign(new Error(String(message)), rest) as CommandError;
  if (typeof name === 'string' && name !== 'Error') error.name = name;
  return error;
}
