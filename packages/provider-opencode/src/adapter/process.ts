// One `opencode serve` child per Kestrel session (and a short-lived one for each probe): the
// user's own OpenCode, started with a per-process configuration (OPENCODE_CONFIG_CONTENT, which
// OpenCode merges over the user's files without writing them) and a random password, so only
// Kestrel can talk to it although it listens on a loopback port. It prints
// "server listening on http://127.0.0.1:<port>" once ready (2.5.1), prefixed with "opencode " in 1.14.25.
// Every child is killed when the Kestrel server process exits, however it exits.
//
// OpenCode 1 and OpenCode 2 are two different servers (2 answers only under `/api`, with other shapes, and
// reads another configuration format), and the configuration goes in before the process starts. So the
// program is asked its version first (`opencode --version`, remembered per file), the process is given
// that generation's configuration and arguments, and what it started says which one it is (`major`):
// client.ts picks the client by it.
import { killAgentProcess, ownProcessGroup } from '@kestrel/agent-host/agents/process-group';
import { execFile, spawn } from 'node:child_process';
import { hostPlatform } from '@kestrel/agent-host/host';
import { binaryStamp, spawnTarget } from '@kestrel/agent-host/agents/find-program';
import { randomBytes } from 'node:crypto';
import { dirname, delimiter } from 'node:path';
import { Tail } from '@kestrel/agent-host/agents/output-tail';
import { findOpencode } from './binary.ts';
import { startGate, type StartGate } from './one-at-a-time.ts';
import type { TempFolders } from './temp.ts';
import { v2Config } from '../config.ts';
import type { OpencodeEndpoint, V2ClientOptions } from '../client.ts';

type Env = Record<string, string | undefined>;

export interface ExitInfo {
  code: number | null;
  signal: string | null;
  /** The end of what it wrote to stdout and stderr, colour codes removed. */
  output: string;
}

export interface OpencodeServer extends OpencodeEndpoint {
  /** Which OpenCode this is: 1 (the 1.x server and SDK) or 2 (the `/api` server). */
  major: OpencodeMajor;
  /** Ends the process (SIGTERM). Safe to call more than once. */
  kill(force?: boolean): void;
  /** Waits of an OpenCode 2 client of this server other than its defaults (a fake server in tests). */
  clientOptions?: V2ClientOptions;
}

/** The generation of OpenCode a program is: its server, client and configuration format go together. */
export type OpencodeMajor = 1 | 2;

export interface LaunchOptions {
  env: Env;
  /** OpenCode's configuration for this process only, as OPENCODE_CONFIG_CONTENT, in OpenCode 1's words: an OpenCode 2 gets it translated (v2/config.ts). */
  config: Record<string, unknown>;
  /** Run without the user's plugins (`--pure`): a session that does not load the user's setup. */
  pure: boolean;
  /** Called once when the process ends after it was ready. */
  onExit(info: ExitInfo): void;
}

/** Where a program's temp folder comes from (temp.ts): one of Kestrel's own, removed when the program ends. Absent: the system's. */
export interface TempChoice {
  temp?: TempFolders | null;
}

/** Starts a server and resolves once it listens. Rejects with `OpencodeUnavailable` when there is no OpenCode, or with what it printed when it would not start. */
export type Launch = (options: LaunchOptions) => Promise<OpencodeServer>;

/** OpenCode is not installed, or has nothing to run a model with: a reason the user can act on. */
export class OpencodeUnavailable extends Error {
  constructor(
    message: string,
    readonly kind: 'missing' | 'auth',
  ) {
    super(message);
  }
}

export const NOT_INSTALLED =
  'OpenCode is not installed: Kestrel found no `opencode` command on your PATH or in the usual install folders. Install OpenCode (`curl -fsSL https://opencode.ai/install | bash`, or `brew install opencode`), run `opencode auth login` in a terminal to sign in to a model provider, then send again.';
export const NOT_SIGNED_IN = 'OpenCode has no model provider it can use. Run `opencode auth login` in a terminal to sign in to one, then send again.';

/** How long a server may take to say it is listening. */
export const READY_TIMEOUT_MS = 30_000;
const READY_LINE = /^(?:opencode )?server listening on (https?:\/\/\S+)/m;
/** The user name OpenCode's server expects with OPENCODE_SERVER_PASSWORD. */
const SERVER_USER = 'opencode';

const alive = new Set<() => void>();
let exitHookInstalled = false;
function track(kill: () => void): () => void {
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once('exit', () => alive.forEach((k) => k()));
  }
  alive.add(kill);
  return () => alive.delete(kill);
}

/** What every OpenCode program Kestrel starts gets: the server's own environment minus Kestrel's launch token and any configuration handed down, with OpenCode's folder first on PATH. */
export function programEnv(env: Env, binary: string): Env {
  const { KESTREL_TOKEN: _launchToken, OPENCODE_CONFIG_CONTENT: _theirs, ...rest } = env;
  const path = [dirname(binary), ...(rest.PATH ?? '').split(delimiter).filter(Boolean)].join(delimiter);
  return { ...rest, PATH: path };
}

/**
 * The environment the child gets: the server's own minus Kestrel's launch token, OpenCode's
 * folder first on PATH, the configuration and password, and OpenCode's self-update switched off
 * (Kestrel never changes the user's installation).
 */
export function childEnv(env: Env, binary: string, config: Record<string, unknown>, password: string): Env {
  return { ...programEnv(env, binary), OPENCODE_CONFIG_CONTENT: JSON.stringify(config), OPENCODE_SERVER_PASSWORD: password, OPENCODE_DISABLE_AUTOUPDATE: '1' };
}

/** OpenCode 2 has no `--pure`: an unknown flag would stop it at start. */
export const serveArgs = (pure: boolean, major: OpencodeMajor = 1): string[] => ['serve', '--hostname=127.0.0.1', '--port=0', ...(pure && major === 1 ? ['--pure'] : [])];

/** The generation a `--version` answer names ("2.5.1", "opencode 1.14.25"); null when it names none. */
export function majorOf(version: string): OpencodeMajor | null {
  const match = /(?:^|[^\d.])(\d+)\.\d+\.\d+/.exec(version.trim());
  if (!match) return null;
  return Number(match[1]) >= 2 ? 2 : 1;
}

/** How long `opencode --version` may take. */
const VERSION_TIMEOUT_MS = 15_000;
const majors = new Map<string, Promise<OpencodeMajor>>();

/** Asks the program at `binary` its version. Remembered for as long as the file is the same one (an upgrade replaces it). */
export function opencodeMajor(binary: string, env: Env, temp: TempFolders | null = null): Promise<OpencodeMajor> {
  // Asked anyway when the file cannot be read: the failure says why.
  const key = binaryStamp(binary);
  const known = majors.get(key);
  if (known) return known;
  const target = spawnTarget(binary, hostPlatform());
  const lease = temp?.lease();
  const asked = new Promise<OpencodeMajor>((resolve, reject) => {
    execFile(target.command, ['--version'], { env: { ...programEnv(env, binary), ...lease?.env } as NodeJS.ProcessEnv, timeout: VERSION_TIMEOUT_MS, shell: target.shell, windowsHide: true, maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
      lease?.release();
      const major = majorOf(String(stdout)) ?? majorOf(String(stderr));
      if (major) return resolve(major);
      const said = `${String(stdout)}${String(stderr)}`.trim();
      const how = error && 'signal' in error && error.signal ? ` (${String(error.signal)})` : '';
      reject(new Error(`OpenCode stopped while starting${how}: \`opencode --version\` did not say which version it is.${said ? `\n\nIts output:\n${said}` : ''}`));
    });
  });
  majors.set(key, asked);
  asked.catch(() => majors.delete(key));
  return asked;
}

/** Starts any program that behaves like `opencode serve` (the real one, or a test's fake run by `command args…`). */
export function launchCommand(command: string, args: readonly string[], options: LaunchOptions & TempChoice & { binaryDir?: string; major?: OpencodeMajor }): Promise<OpencodeServer> {
  const password = randomBytes(24).toString('base64url');
  const major = options.major ?? 1;
  const lease = options.temp?.lease();
  const env = { ...childEnv(options.env, options.binaryDir ?? command, major === 2 ? v2Config(options.config) : options.config, password), ...lease?.env };
  const target = spawnTarget(command, hostPlatform());
  const child = spawn(target.command, [...args], { stdio: ['ignore', 'pipe', 'pipe'], env: env as NodeJS.ProcessEnv, detached: ownProcessGroup, shell: target.shell, windowsHide: true });
  const tail = new Tail();
  const kill = (force = false) => killAgentProcess(child, force);
  const untrack = track(kill);
  return new Promise((resolve, reject) => {
    let ready = false;
    let seen = '';
    const timer = setTimeout(() => {
      kill(true);
      reject(new Error(`OpenCode did not start within ${READY_TIMEOUT_MS / 1000} seconds.${tail.toString() ? `\n\nIts last output:\n${tail.toString()}` : ''}`));
    }, READY_TIMEOUT_MS);
    timer.unref();
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      tail.push(chunk);
      if (ready) return;
      seen += chunk;
      const match = READY_LINE.exec(seen);
      if (!match) return;
      ready = true;
      clearTimeout(timer);
      const authorization = `Basic ${Buffer.from(`${SERVER_USER}:${password}`).toString('base64')}`;
      resolve({ url: match[1]!, authorization, major, kill });
    });
    child.stderr.on('data', (chunk: string) => tail.push(chunk));
    const end = (code: number | null, signal: string | null, extra = '') => {
      untrack();
      // The program has ended: nothing holds its temp folder any more.
      lease?.release();
      clearTimeout(timer);
      if (extra) tail.push(`\n${extra}`);
      if (ready) return options.onExit({ code, signal, output: tail.toString() });
      ready = true;
      reject(new Error(`OpenCode stopped while starting (${signal ?? `exit code ${code}`}).${tail.toString() ? `\n\nIts last output:\n${tail.toString()}` : ''}`));
    };
    child.on('error', (error) => end(null, null, error.message));
    child.on('exit', (code, signal) => end(code, signal));
  });
}

/**
 * Starts the user's `opencode serve`, through the gate that lets one OpenCode program start at a time per data folder
 * (one-at-a-time.ts): it is held until the server says it is listening, so its database is made before the next starts.
 */
export function opencodeLauncher(gate: StartGate, temp: TempFolders | null = null): Launch {
  return async (options) => {
    const binary = findOpencode(options.env);
    if (!binary) throw new OpencodeUnavailable(NOT_INSTALLED, 'missing');
    // The version is asked inside the gate too: it is an OpenCode program starting, like any other.
    return gate.run(options.env, async () => {
      const major = await opencodeMajor(binary, options.env, temp);
      return launchCommand(binary, serveArgs(options.pure, major), { ...options, major, temp });
    });
  };
}

/** Starts the user's `opencode serve`, one at a time within this process (a test's or a tool's adapter). */
export const launchOpencode: Launch = opencodeLauncher(startGate(null));
