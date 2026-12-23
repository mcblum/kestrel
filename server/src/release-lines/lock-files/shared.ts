// What the lock files of every package manager have in common here (release-lines-plan.md, B.13): how the repository is
// read, which manifest belongs to which workspace, and an edit that replaces only a version's own characters.
import { posix } from 'node:path';
import { Refused } from '@kestrel/agent-contract/core';

/** The files of one commit (or a checkout of it), by repository path. Only what Git tracks is ever seen. */
export interface RepoFiles {
  /** Which of these paths Git tracks. */
  tracked(paths: readonly string[]): Promise<ReadonlySet<string>>;
  /** Every tracked file called `name`, in any folder. */
  named(name: string): Promise<string[]>;
  /** The file's text, or null when it is not a plain text file. */
  text(path: string): Promise<string | null>;
}

/** The characters `start` to `end` of a text, to be replaced with `text`. */
export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** `text` with the edits made and every other character as it was. */
export const edited = (text: string, edits: readonly Edit[]): string =>
  [...edits].sort((a, b) => b.start - a.start).reduce((t, e) => t.slice(0, e.start) + e.text + t.slice(e.end), text);

const KEEP = 'Update the lock file with your package manager and commit it, or use custom commands that set the version and the lock file.';
export const noEntry = (lock: string, who: string): Refused => new Refused(`${lock} has no entry for ${who}, so Kestrel cannot set its version there. ${KEEP}`);
export const manyEntries = (lock: string, who: string, field?: string): Refused => new Refused(`${lock} has more than one entry for ${who}, so Kestrel cannot tell which one is this project's. ${KEEP}`, field);
export const noVersion = (lock: string, who: string): Refused => new Refused(`${lock} says no version for ${who}, so Kestrel cannot set it there. ${KEEP}`);
export const unreadable = (lock: string): Refused => new Refused(`Kestrel cannot read ${lock}, so it cannot set the project's version there. ${KEEP}`);

type Fields = Record<string, unknown>;
export const fieldsOf = (value: unknown): Fields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {});
export const textsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/** `path` from the folder `from`, as a repository path: '' for the repository itself, null outside it. */
export function within(from: string, path: string): string | null {
  const at = posix.normalize(posix.join(from || '.', path)).replace(/\/+$/, '');
  if (at === '.') return '';
  return at === '..' || at.startsWith('../') || posix.isAbsolute(at) ? null : at;
}

export const folderOf = (path: string): string => within(posix.dirname(path), '') ?? '';
export const inFolder = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);
/** `folder` seen from `root`, which is it or above it; '' for the root itself. */
export const seenFrom = (root: string, folder: string): string => (root ? folder.slice(root.length + 1) : folder);
export const isUnder = (folder: string, root: string): boolean => root === '' || folder === root || folder.startsWith(`${root}/`);

/** The folders above `folder`, the nearest first, up to the repository's own. */
export function above(folder: string): string[] {
  const out: string[] = [];
  for (let at = folder; at; ) out.push((at = folderOf(at)));
  return out;
}

/** Whether a workspace at `root` whose patterns are `patterns` has `folder`; a later `!pattern` takes one out again. */
export const matches = (root: string, patterns: readonly string[], folder: string): boolean =>
  patterns.reduce((is, pattern) => {
    const not = pattern.startsWith('!');
    const at = within(root, not ? pattern.slice(1) : pattern);
    return at !== null && (at === folder || posix.matchesGlob(folder, at)) ? !not : is;
  }, false);

/** The parsed manifests called `name`, each read once; null for one that is not there or cannot be read. */
export function manifestsOf(files: RepoFiles, name: string, parse: (text: string) => unknown): (folder: string) => Promise<Fields | null> {
  const read = new Map<string, Promise<Fields | null>>();
  const load = async (folder: string): Promise<Fields | null> => {
    const path = inFolder(folder, name);
    if (!(await files.tracked([path])).has(path)) return null;
    const text = await files.text(path);
    if (text === null) return null;
    try {
      return fieldsOf(parse(text.replace(/^\uFEFF/, '')));
    } catch {
      return null;
    }
  };
  return (folder) => {
    const known = read.get(folder) ?? load(folder);
    read.set(folder, known);
    return known;
  };
}

/** The nearest folder above `folder` whose manifest is a workspace that has it, else `folder` itself. */
export async function rootAbove(folder: string, has: (root: string) => Promise<boolean>): Promise<string> {
  for (const root of above(folder)) if (await has(root)) return root;
  return folder;
}
