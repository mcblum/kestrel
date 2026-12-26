// Whether a server's command or an argument is a path in somebody's user folder that the computer chosen to run it does
// not have (docs/designs/mcp-servers.md, section 8). A path is judged by what it says, whichever computer asks: macOS
// `/Users/name`, Linux `/home/name`, `/var/home/name` and `/root`, Windows `C:\Users\name`, and any other folder a computer
// of the account says is its user's. Pure.
import type { McpServerDef } from './mcp-servers.ts';
import type { McpStatus } from './mcp-account.ts';

/** `home`: that computer's user folder as it writes it; null when it is not known, and then nothing is said of it. */
export interface ComputerHome { id: string; home: string | null }

/** How a computer's servers stand, by name, and its user folder; null when it is not known. */
export interface McpStatusThere { servers: Record<string, McpStatus>; home: string | null }

const HOME_MAX = 1024;
/** A user folder as another computer said it: a plain absolute path, or null (a Kestrel from before it says nothing). */
export function asHome(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > HOME_MAX || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  return /^\/[^/]/.test(raw) || /^[a-z]:[\\/][^\\/]/i.test(raw) ? raw : null;
}

export interface ForeignPath {
  /** The chosen computer that does not have it. */
  computer: string;
  where: 'command' | 'argument';
  path: string;
  /** The computers whose user folder it is in; none when it is no computer's of the account. */
  owners: string[];
}

/** Folders beside the users' own that are everyone's. */
const EVERYONES = new Set(['shared', 'public', 'default', 'default user', 'all users', 'guest']);
const isWindows = (path: string): boolean => /^[a-z]:[\\/]/i.test(path);
/** A path as its system compares it: macOS and Windows take no account of case. */
const folded = (path: string): string => {
  const slashed = isWindows(path) ? path.replace(/\\/g, '/') : path;
  const tidy = slashed.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  return isWindows(path) || /^\/users(?:\/|$)/i.test(tidy) ? tidy.toLowerCase() : tidy;
};
const isIn = (path: string, home: string): boolean => path === home || path.startsWith(`${home}/`);

/** The user folder a folded path names by its shape, or null. */
function homeIn(path: string): string | null {
  const match = /^(?:\/users\/([^/]+)|(?:\/var)?\/home\/([^/]+)|\/root(?=\/|$)|[a-z]:\/users\/([^/]+))/.exec(path);
  if (!match) return null;
  const name = match[1] ?? match[2] ?? match[3];
  return name !== undefined && match[2] === undefined && EVERYONES.has(name) ? null : match[0];
}

/** The absolute paths in one word of a command line: itself, after `=`, in a `file:` address, or in a list with `:` or `;`. */
function pathsIn(word: string): string[] {
  const text = word.replace(/^["']|["']$/g, '').replace(/^(-{0,2}[\w.-]+)=["']?/, '').replace(/["']$/, '').replace(/^file:\/\/(?:localhost)?(?=\/)/i, '');
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(text)) return [];
  const plain = text.replace(/^\/(?=[a-z]:[\\/])/i, '');
  // A colon after a single letter is a drive's, not a separator.
  return plain.split(/;|(?<!(?:^|[;:])[a-z]):/i).filter((part) => part.startsWith('/') || isWindows(part));
}

/** Every path of a local command that is in a user folder which is not that of a chosen computer. */
export function pathsInOtherHomes(server: Pick<McpServerDef, 'kind' | 'command' | 'args' | 'url'>, chosen: readonly string[], computers: readonly ComputerHome[]): ForeignPath[] {
  if (server.kind !== 'stdio') return [];
  const homes = computers.flatMap(({ id, home }) => (home ? [{ id, home: folded(home) }] : []));
  const paths = [{ where: 'command' as const, word: server.command ?? '' }, ...(server.args ?? []).map((word) => ({ where: 'argument' as const, word }))]
    .flatMap(({ where, word }) => pathsIn(word).map((path) => ({ where, path, at: folded(path) })));
  return chosen.flatMap((computer) => {
    const own = homes.find((h) => h.id === computer)?.home;
    if (own === undefined) return [];
    return paths.flatMap(({ where, path, at }): ForeignPath[] => {
      if (isIn(at, own)) return [];
      const owners = homes.filter((h) => isIn(at, h.home)).map((h) => h.id);
      return owners.length || homeIn(at) !== null ? [{ computer, where, path, owners }] : [];
    });
  });
}
