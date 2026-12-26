// What an MCP server runs or reaches, in a form two definitions of it can be compared by (docs/designs/mcp-servers.md,
// section 8). `target` is what makes it that server: the launcher and the package or script it starts, or the address.
// `args` is the whole of it. Neither says where a launcher is: uvx in one folder is uvx in another.
//
// An argument can be a secret nobody marked as one. `targetOpen` and `argsOpen` say whether every part is of a kind that
// is not: only then may another computer be told anything of it, a digest included. Pure.
import { looksLikeKey, splitArgs, splitUrl } from './setup-record.ts';

export interface McpLaunch { target: string; targetOpen: boolean; args: string; argsOpen: boolean }

/** A server's name without its case, spaces and punctuation; one that is nothing else is itself. */
export const foldedServerName = (name: string): string => name.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '') || name;

/** Launchers whose folder says nothing of what they start. */
const PACKAGE_RUNNERS = new Set(['npx', 'uvx', 'bunx', 'pnpx']);
const INTERPRETERS = /^(?:node|deno|bun|uv|npm|pnpm|yarn|docker|podman|python(?:\d+(?:\.\d+)*)?|py|ruby|java|dotnet|cmd|bash|sh|zsh|pwsh|powershell)$/;
/** Of those, the ones whose first word is the script they run. */
const RUNS_SCRIPT = /^(?:node|python(?:\d+(?:\.\d+)*)?|py|ruby|bash|sh|zsh)$/;

const launcherOf = (command: string): string => {
  const name = (command.split(/[\\/]/).pop() ?? command).toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, '');
  return PACKAGE_RUNNERS.has(name) || INTERPRETERS.test(name) ? name : command;
};

/** A package without the version asked for: `@scope/name@1.2`, `name==1.2`. */
const packageOf = (word: string): string => word.replace(/(?!^)(?:@|[=<>~!]=).*$/, '');

const isPlace = (word: string): boolean => /^(?:[a-z][a-z0-9+.-]*:\/\/|[~.]?[\\/]|[a-z]:[\\/])/i.test(word) || /^@?[\w.-]+\/[\w./:@-]+$/.test(word);
const isSetting = (word: string): boolean => /^(?:\d{1,6}|true|false)$/i.test(word);

/** Whether every argument is plainly no secret: an option, a place, a number, or a word no option is waiting for. */
function areOpen(args: readonly string[]): boolean {
  if (splitArgs(args).blanks.length) return false;
  return args.every((word, i) => {
    if (looksLikeKey(word)) return false;
    if (word.startsWith('-')) {
      const at = word.indexOf('=');
      return at < 0 ? word.startsWith('--') || word.length <= 2 : isPlace(word.slice(at + 1)) || isSetting(word.slice(at + 1));
    }
    const waiting = i > 0 && args[i - 1]!.startsWith('-') && !args[i - 1]!.includes('=');
    return !waiting || isPlace(word) || isSetting(word);
  });
}

function commandLaunch(command: string, given: readonly string[]): McpLaunch {
  const launcher = launcherOf(command);
  // Windows starts npx and its like through cmd.
  if (launcher === 'cmd' && given[0]?.toLowerCase() === '/c' && given[1]) return commandLaunch(given[1], given.slice(2));
  const args = launcher === 'npx' ? given.filter((word) => word !== '-y' && word !== '--yes') : [...given];
  const all = { args: JSON.stringify([launcher, ...args]), argsOpen: !looksLikeKey(launcher) && areOpen(args) };
  const [first, second] = args;
  const target = (words: string[], isOpen: boolean): McpLaunch => ({ target: JSON.stringify([launcher, ...words]), targetOpen: isOpen && !looksLikeKey(launcher), ...all });
  if (launcher === command && !PACKAGE_RUNNERS.has(launcher) && !INTERPRETERS.test(launcher)) return target([], true);
  if (first !== undefined && !first.startsWith('-')) {
    if (PACKAGE_RUNNERS.has(launcher)) return target([packageOf(first)], areOpen([first]));
    if (RUNS_SCRIPT.test(launcher)) return target([first], areOpen([first]));
  }
  if (first === '-m' && second && /^py/.test(launcher)) return { ...target(['-m', second], areOpen([second])), argsOpen: !looksLikeKey(second) && areOpen(args.slice(2)) };
  // Its first word is not what it runs (docker run, uv run, an option): all of them say what it is.
  return target(args, areOpen(args));
}

function addressLaunch(url: string): McpLaunch {
  const { url: open, blanks } = splitUrl(url);
  const trimmed = (text: string) => text.replace(/\/+(?=$|\?)/, '');
  if (open === null) return { target: url, targetOpen: false, args: url, argsOpen: false };
  return { target: trimmed(open), targetOpen: true, args: trimmed(new URL(url).href), argsOpen: !blanks.length };
}

export const launchOf = (server: { kind: string; command?: unknown; args?: unknown; url?: unknown }): McpLaunch =>
  (server.kind === 'stdio' ? commandLaunch(String(server.command ?? ''), Array.isArray(server.args) ? server.args.map(String) : []) : addressLaunch(String(server.url ?? '')));
