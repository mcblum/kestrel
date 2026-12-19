// Whether a command line OpenCode is about to run names a path outside the session's folder: Kestrel's own reading,
// because OpenCode's (`external_directory`) misses some. OpenCode 1 does not see a redirection's target
// (`echo x > /path`, checked on 1.19.6) and OpenCode 2 raises no `external_directory` for a shell command at all
// (checked on 2.6.3). It reads the disk only to follow symbolic links (`realOnDisk`), so a path in the folder that
// is a link to somewhere else counts as where it leads.
//
// The reading is forgiving where match.ts is strict: a line it cannot fully understand is still read for paths,
// never refused, so ordinary commands in the folder (globs, variables, pipes) run without a card. What counts as a
// path is match.ts's rule (starts with `/` or `~`, or has a `..` segment, also as an option's value), plus a
// redirection's target and `$HOME`. A command's own program word is not judged (`/usr/bin/env` runs a program, it
// does not work in that folder), but a script given to `sh -c` is read as a command line of its own. A path built
// at run time is not known, so a redirection's target or a path-shaped word built from another variable or `$(…)`
// (`> "$OUT"`, `$DEST/x`) counts as outside: the card asks. Anything else built at run time (a variable's value
// as a plain argument, a path inside a script file) is not seen: OpenCode has no sandbox.
import { realpathSync } from 'node:fs';
import { posix } from 'node:path';
import { pathIn, type Bounds } from '@kestrel/agent-contract/sandbox-allow/match';

/** Devices any command may write to: they reach no folder. */
const DEVICES = ['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', '/dev/fd'];
/** Ends a simple command: what follows starts a new one, with a program word of its own. */
const COMMAND_ENDS = new Set([';', '&', '|', '(', ')', '\n', '`']);
/** Splits words without ending the command: a redirection's target is an argument. */
const WORD_ENDS = new Set(['<', '>']);
const BLANK = new Set([' ', '\t', '\r']);
const SHELLS = /^(.*\/)?(sh|bash|zsh|dash|ksh)$/;
const SCRIPT_FLAGS = /^-[a-z]*c$/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const HOME_VARIABLE = /^(\$HOME|\$\{HOME\})(?=\/|$)/;
/** A variable other than HOME, or a substitution, as written in a word: its value is only known at run time. */
const RUN_TIME = /\$(?!HOME\b|\{HOME\})[A-Za-z_{(]|`/;
const MAX_DEPTH = 3;

/** One word of a command as read: its text with quotes taken off, as written, and whether it follows `<` or `>`. */
interface Word {
  text: string;
  raw: string;
  target: boolean;
}

/**
 * Where an absolute path, as written, really leads: its parts taken in order as the system takes them, each link
 * followed where it stands, so a `..` after a link goes up from where the link leads. `follow` answers a path's
 * real form, or throws when it does not exist; from there on the parts are only joined.
 */
export function walkPath(path: string, follow: (path: string) => string): string {
  let current = '/';
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      current = posix.dirname(current);
      continue;
    }
    const next = posix.join(current, part);
    try {
      current = follow(next);
    } catch {
      current = next;
    }
  }
  return current;
}

/** `walkPath` on this computer's disk. */
export const realOnDisk = (path: string): string => walkPath(path, (p) => realpathSync(p));

/** The last character of a redirection operator starting at `i` (`>`, `>>`, `>|`, `<`, `<<`, `<<<`, `<>`); a `&` after it is left. */
function redirection(line: string, i: number): number {
  let end = i;
  while (line[end + 1] === line[i]) end += 1;
  if (line[end + 1] === '|' || (line[i] === '<' && line[end + 1] === '>')) end += 1;
  return end;
}

/** Past a descriptor copy's `&` and its digits or `-`, from the `&` at `i`: the index of its last character. */
function duplicated(line: string, i: number): number {
  let end = i;
  while (/[0-9-]/.test(line[end + 1] ?? '')) end += 1;
  return end;
}

/** The simple commands of a line, each as its words with quotes taken off. Forgiving: never refuses. */
export function commandWords(line: string): string[][] {
  return readCommands(line).map((words) => words.map((w) => w.text));
}

function readCommands(line: string): Word[][] {
  const commands: Word[][] = [];
  let words: Word[] = [];
  let word = '';
  let raw = '';
  let started = false;
  let target = false;
  let nextIsTarget = false;
  const endWord = () => {
    if (started) {
      words = [...words, { text: word, raw, target }];
      nextIsTarget = false;
    }
    word = '';
    raw = '';
    started = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  const begin = () => {
    if (!started) target = nextIsTarget;
    started = true;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "'" || c === '"') {
      const close = line.indexOf(c, i + 1);
      const end = close === -1 ? line.length : close;
      begin();
      word += line.slice(i + 1, end);
      // A single-quoted `$` is only a character; a double-quoted one is still expanded.
      raw += c === "'" ? line.slice(i + 1, end).replace(/[$`]/g, '_') : line.slice(i + 1, end);
      i = end;
    } else if (c === '\\' && i + 1 < line.length) {
      begin();
      word += line[++i];
      raw += '_';
    } else if ((c === '$' && line[i + 1] === '(') || c === '`') {
      // A redirection to what a substitution prints goes to a place only known at run time.
      if (nextIsTarget && !started) words = [...words, { text: c === '`' ? '`…`' : '$(…)', raw: '$(', target: true }];
      endCommand();
      nextIsTarget = false;
      if (c === '$') i += 1;
    } else if (c === '&' && line[i + 1] === '>') {
      // `&>` and `&>>`: both outputs to the target, not the end of a command.
      endWord();
      i = redirection(line, i + 1);
      nextIsTarget = true;
    } else if (COMMAND_ENDS.has(c)) {
      endCommand();
      nextIsTarget = false;
    } else if (WORD_ENDS.has(c)) {
      // A descriptor written against the operator (`2>`, `10<`) is part of the redirection, not a word; but digits
      // that are already a redirection's target are a file the shell opens (`>1>/dev/null` opens `1`).
      if (started && !target && /^\d+$/.test(raw) && raw === word) {
        word = '';
        raw = '';
        started = false;
      } else endWord();
      const end = redirection(line, i);
      const copies = line[end + 1] === '&';
      // `>&2`, `2>&1`, `<&-`: a copy of a descriptor, which names no file; `>& file` still names one.
      const descriptor = copies && /[0-9-]/.test(line[end + 2] ?? '');
      nextIsTarget = !descriptor;
      i = descriptor ? duplicated(line, end + 1) : copies ? end + 1 : end;
    } else if (BLANK.has(c)) endWord();
    else {
      begin();
      word += c;
      raw += c;
    }
  }
  endCommand();
  return commands;
}

/** The words of one command that are its arguments: every redirection's target wherever it stands, any
 *  `NAME=value`'s value, and the words past the program word. */
function argumentsOf(words: readonly Word[]): { program: string; args: Word[] } {
  const targets = words.filter((w) => w.target);
  const rest = words.filter((w) => !w.target);
  let i = 0;
  while (i < rest.length && ASSIGNMENT.test(rest[i]!.text)) i += 1;
  // An assignment's value can name a path too (`OUT=/x make`).
  const assigned = rest.slice(0, i).map((w) => ({ ...w, text: w.text.slice(w.text.indexOf('=') + 1), raw: w.raw.slice(w.raw.indexOf('=') + 1) }));
  return { program: rest[i]?.text ?? '', args: [...targets, ...assigned, ...rest.slice(i + 1)] };
}

type Real = (path: string) => string;

/** Whether an absolute path, links followed, is in one of the folders, links followed. */
function inFolders(absolute: string, b: Bounds, real: Real): boolean {
  const there = real(absolute);
  return b.folders.some((folder) => {
    const f = real(folder);
    return there === f || there.startsWith(f.endsWith('/') ? f : `${f}/`);
  });
}

/** Where a word sends the command outside the folders, as written; null when it stays inside or names no path. */
function outsideWord(word: Word, b: Bounds, real: Real): string | null {
  // Built at run time: a redirection's target, or a word shaped like a path, goes to a place nobody can check.
  if (RUN_TIME.test(word.raw) && (word.target || word.text.includes('/'))) return word.text;
  const named = pathIn(word.text.replace(HOME_VARIABLE, '~'));
  // A relative word is in the folder as written, but may pass through a link out of it.
  const path = named ?? (word.target || word.text.includes('/') ? word.text : null);
  if (path === null || DEVICES.some((d) => path === d || path.startsWith(`${d}/`))) return null;
  if (path.startsWith('~') && path !== '~' && !path.startsWith('~/')) return path;
  // Not normalized here: a `..` must be taken after the links before it (walkPath).
  const expanded = path.startsWith('~') ? b.home + path.slice(1) : path;
  const absolute = expanded.startsWith('/') ? expanded : `${b.cwd}/${expanded}`;
  return inFolders(absolute, b, real) ? null : path;
}

function outsideOf(line: string, b: Bounds, real: Real, depth: number): string[] {
  const found: string[] = [];
  for (const words of readCommands(line)) {
    const { program, args } = argumentsOf(words);
    args.forEach((arg, i) => {
      if (SHELLS.test(program) && SCRIPT_FLAGS.test(args[i - 1]?.text ?? '') && depth < MAX_DEPTH) {
        found.push(...outsideOf(arg.text, b, real, depth + 1));
        return;
      }
      const outside = outsideWord(arg, b, real);
      if (outside !== null) found.push(outside);
    });
  }
  return found;
}

/** The paths `line` names outside the folders in bounds, as written; empty when it stays inside. `real` follows
 *  symbolic links (the disk's, unless a test gives its own). */
export function outsideCommandPaths(line: string, b: Bounds, real: Real = realOnDisk): string[] {
  return [...new Set(outsideOf(line, b, real, 0))];
}
