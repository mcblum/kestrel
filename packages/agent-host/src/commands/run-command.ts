// The one way Kestrel runs a short command (git, gh, glab, an agent's status check, systemctl, du) and reads its answer.
// Options and failures are `execFile`'s. The server turns the helper on when it starts (`startCommandHelper`), so no
// command is started from its own large process; a small process (a terminal command, a test) starts them itself.
// How many run at once and who goes first is the queue's (queue.ts), either way.
//
// Not for a program that lives on or is talked to: agents, their servers, terminals, project scripts, sign-in flows. Those
// are started directly, once each, by the module that owns them (agents/rules/state.md lists them).
import { execFile } from 'node:child_process';
import { CommandHelper, type CommandEnd, type CommandError, type CommandRequest, type StartOptions } from './command-helper.ts';
import { CommandQueue } from './queue.ts';
import { waitedFor, type WaitedFor } from './waiting.ts';

export type { CommandError } from './command-helper.ts';

export interface CommandOptions extends StartOptions {
  /** Ends it: the caller is answered at once with an `AbortError`. */
  signal?: AbortSignal;
  /** Written to its standard input, which is then closed; without it, it reads nothing. */
  input?: string | Uint8Array;
  /** Who waits for it. Default: as marked by `inBackground` and `forPerson`. */
  waitedFor?: WaitedFor;
  /**
   * Asked once it is this command's turn, right before it starts: it may have waited for its place, or for a helper, and what
   * made it right may be over. When it throws, nothing is started and that is the command's failure. It must run no command itself.
   */
  before?: () => Promise<void>;
  /** Waits for no place: only for what stops something else, which must not wait behind what it may be stopping. */
  atOnce?: boolean;
}

/** How a command ended, never thrown: `error` null when it exited 0. */
export interface CommandAnswer {
  error: CommandError | null;
  stdout: string;
  stderr: string;
}

/** A command under way or waiting for its place: the program and its subcommand, never an argument that could hold a path or a value. */
export interface CommandUnderWay {
  what: string;
  since: number;
}

const NOTHING = Buffer.alloc(0);

/** Runs a command in this process: what a small process does, and the server when no helper can be started. */
function runHere(request: CommandRequest, end: (result: CommandEnd) => void): () => void {
  try {
    const child = execFile(request.file, [...request.args], { ...request.options, encoding: 'buffer' }, (error, stdout, stderr) => {
      // With nothing on stderr, `execFile` puts an empty buffer on a line of its own.
      if (error && stderr.length === 0) error.message = error.message.replace(/\n$/, '');
      end({ error: error as CommandError | null, stdout, stderr });
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(request.input);
    return () => void child.kill(request.options.killSignal ?? 'SIGTERM');
  } catch (error) {
    end({ error: error as CommandError, stdout: NOTHING, stderr: NOTHING });
    return () => undefined;
  }
}

const abortError = (signal: AbortSignal): CommandError => Object.assign(new Error('The operation was aborted', { cause: signal.reason }), { name: 'AbortError', code: 'ABORT_ERR' });

/** The subcommand of git, gh, glab or systemctl, past its options; '' for any other program or anything not a plain word. */
export function commandLabel(file: string, args: readonly string[]): string {
  const program = (file.split(/[\\/]/).at(-1) ?? file).replace(/\.(exe|cmd)$/i, '');
  if (!/^(git|gh|glab|systemctl)$/.test(program)) return program;
  let at = 0;
  while (args[at]?.startsWith('-')) at += args[at] === '-c' || args[at] === '-C' ? 2 : 1;
  const sub = args[at] ?? '';
  return /^[a-z][a-z-]{0,30}$/.test(sub) ? `${program} ${sub}` : program;
}

export class Commands {
  private helper: CommandHelper | null = null;
  private readonly under = new Set<CommandUnderWay>();

  private readonly queue: CommandQueue;

  constructor(queue: CommandQueue = new CommandQueue()) {
    this.queue = queue;
  }

  /** From now on commands are started by `helper`, begun at once. */
  useHelper(helper: CommandHelper): void {
    this.helper = helper;
    helper.warm();
  }

  underWay(): CommandUnderWay[] {
    return [...this.under];
  }

  /** The answer as bytes. */
  bytes(file: string, args: readonly string[], options: CommandOptions = {}): Promise<CommandEnd> {
    const { signal, input, waitedFor: who = waitedFor(), atOnce, before, ...start } = options;
    // The environment as it is now: the helper has its own, and this one's may have changed since.
    const request: CommandRequest = { file, args, options: { ...start, env: { ...(start.env ?? process.env) } }, ...(input !== undefined ? { input } : {}) };
    if (signal?.aborted) return Promise.resolve({ error: abortError(signal), stdout: NOTHING, stderr: NOTHING });
    const entry: CommandUnderWay = { what: commandLabel(file, args), since: Date.now() };
    this.under.add(entry);
    return new Promise((resolve) => {
      let stop: (() => void) | null = null;
      let cancel = () => false;
      let over = false;
      const settle = (result: CommandEnd) => {
        over = true;
        signal?.removeEventListener('abort', onAbort);
        this.under.delete(entry);
        resolve(result);
      };
      const onAbort = () => {
        const waited = cancel();
        // Answered first: ending one that no helper took yet ends it on the spot, which must not pass for its being done.
        settle({ error: abortError(signal!), stdout: NOTHING, stderr: NOTHING });
        if (!waited) stop?.();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const begin = (leave: () => void) => {
        const ended = (result: CommandEnd) => {
          leave();
          settle(result);
        };
        const direct = () => (stop = runHere(request, ended));
        stop = this.helper?.run(request, (result) => (result.error?.code === 'ENOHELPER' ? direct() : ended(result))) ?? null;
        if (!stop) direct();
      };
      const asking = async (leave: () => void, ask: () => Promise<void>) => {
        try {
          // Asked last: a helper that has to be started first would leave time for the answer to change.
          do {
            await this.helper?.whenReady();
            await ask();
          } while (this.helper?.starting && !over);
        } catch (error) {
          leave();
          return settle({ error: error as CommandError, stdout: NOTHING, stderr: NOTHING });
        }
        if (over) leave();
        else begin(leave);
      };
      const enter = before ? (leave: () => void) => void asking(leave, before) : begin;
      if (atOnce) enter(() => undefined);
      else cancel = this.queue.enter(who, enter);
    });
  }

  async answer(file: string, args: readonly string[], options: CommandOptions = {}): Promise<CommandAnswer> {
    const { error, stdout, stderr } = await this.bytes(file, args, options);
    return { error, stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8') };
  }

  /** What it printed; a failure is thrown as `execFile`'s, with `stdout` and `stderr` on it. */
  async run(file: string, args: readonly string[], options: CommandOptions = {}): Promise<{ stdout: string; stderr: string }> {
    const { error, stdout, stderr } = await this.answer(file, args, options);
    if (error) throw Object.assign(error, { stdout, stderr });
    return { stdout, stderr };
  }
}

/** This process's commands. */
export const commands = new Commands();

/** The server's: every command from here on is started by a small helper process, never by this one. Once per process. */
export function startCommandHelper(): void {
  helperStarted ??= new CommandHelper();
  commands.useHelper(helperStarted);
}
let helperStarted: CommandHelper | null = null;

/** Runs a command: what it printed, or a failure as `execFile` throws it. */
export const runCommand = (file: string, args: readonly string[], options?: CommandOptions): Promise<{ stdout: string; stderr: string }> => commands.run(file, args, options);

/** Runs a command and answers how it ended; never rejects. */
export const commandAnswer = (file: string, args: readonly string[], options?: CommandOptions): Promise<CommandAnswer> => commands.answer(file, args, options);

/** `commandAnswer` with what it printed as bytes. */
export const commandBytes = (file: string, args: readonly string[], options?: CommandOptions): Promise<CommandEnd> => commands.bytes(file, args, options);
