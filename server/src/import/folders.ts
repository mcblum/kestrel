// What git says of the folders found sessions worked in, for the one rule of where each goes
// (shared/import-place.ts). Each distinct folder is asked once per listing or import, a few at a time.
import { existsSync, realpathSync } from 'node:fs';
import { mainCheckoutOf, repoRoot } from '../git.ts';
import type { FolderFacts } from '@kestrel/imported-sessions';

/** How many folders git is asked about at once. */
const AT_ONCE = 8;

/** One folder's facts: whether it is there, the work tree it is in, and that work tree's main checkout. */
export async function folderFacts(path: string): Promise<FolderFacts> {
  if (!existsSync(path)) return { path, exists: false, root: null, repository: null };
  let real = path;
  try {
    real = realpathSync(path);
  } catch {
    return { path, exists: false, root: null, repository: null };
  }
  const root = await repoRoot(real);
  if (!root) return { path: real, exists: true, root: null, repository: null };
  return { path: real, exists: true, root, repository: (await mainCheckoutOf(root)) ?? root };
}

export type FactsReader = (path: string) => Promise<FolderFacts>;

/** Every distinct folder's facts, by the path as given. */
export async function factsOfAll(paths: readonly string[], read: FactsReader = folderFacts): Promise<Map<string, FolderFacts>> {
  const distinct = [...new Set(paths)];
  const facts = new Map<string, FolderFacts>();
  for (let i = 0; i < distinct.length; i += AT_ONCE) {
    const batch = distinct.slice(i, i + AT_ONCE);
    const answers = await Promise.all(batch.map(read));
    batch.forEach((path, n) => facts.set(path, answers[n]!));
  }
  return facts;
}
