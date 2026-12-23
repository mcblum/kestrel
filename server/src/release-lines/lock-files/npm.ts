// package-lock.json and npm-shrinkwrap.json: npm keeps the project's version at the top and in `packages[""]`, and a
// workspace member's in `packages["<its folder>"]` of the lock file beside the workspace's root manifest.
import { jsonTextSpan } from '@kestrel/release-lines';
import { edited, fieldsOf, folderOf, inFolder, manifestsOf, manyEntries, matches, noEntry, noVersion, rootAbove, seenFrom, textsOf, unreadable, type RepoFiles } from './shared.ts';

const LOCKS = ['package-lock.json', 'npm-shrinkwrap.json'];

export interface NpmLocks {
  /** The lock files that record the package, by path. */
  readonly locks: readonly string[];
  /** The package's folder as they name it; '' for the root. */
  readonly member: string;
}

export async function npmLocks(files: RepoFiles, manifest: string): Promise<NpmLocks> {
  const folder = folderOf(manifest);
  const read = manifestsOf(files, 'package.json', JSON.parse);
  const root = await rootAbove(folder, async (at) => {
    const spaces = (await read(at))?.workspaces;
    return matches(at, textsOf(Array.isArray(spaces) ? spaces : fieldsOf(spaces).packages), folder);
  });
  const locks = LOCKS.map((name) => inFolder(root, name));
  const there = await files.tracked(locks);
  return { locks: locks.filter((l) => there.has(l)), member: seenFrom(root, folder) };
}

/** The lock file's text with the package's own version set, or a refusal naming the file. */
export function npmLockText(lock: string, text: string, member: string, version: string): string {
  const body = text.replace(/^\uFEFF/, '');
  const who = member || 'this project';
  let whole: Record<string, unknown>;
  try {
    whole = fieldsOf(JSON.parse(body));
  } catch {
    throw unreadable(lock);
  }
  // A lock file from npm 6 has no `packages`: the project's version is only at the top.
  const inPackages = member !== '' || whole.packages !== undefined;
  const entry = fieldsOf(whole.packages)[member];
  if (inPackages && entry === undefined) throw noEntry(lock, who);
  const places = [...(member === '' ? [['version']] : []), ...(inPackages ? [['packages', member, 'version']] : [])];
  if ((member === '' && typeof whole.version !== 'string') || (inPackages && typeof fieldsOf(entry).version !== 'string')) throw noVersion(lock, who);
  const edits = places.map((keys) => {
    const span = jsonTextSpan(body, keys);
    if (!span.ok) throw manyEntries(lock, who);
    return { ...span.value, text: JSON.stringify(version) };
  });
  return text.slice(0, text.length - body.length) + edited(body, edits);
}
