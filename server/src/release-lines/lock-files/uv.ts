// uv.lock: one file beside the workspace's root pyproject.toml, where a package of the project is the `[[package]]`
// whose source is its own folder. uv compares versions, not their spelling, so the version is kept as it was typed.
import { edited, fieldsOf, folderOf, inFolder, manifestsOf, manyEntries, matches, noEntry, noVersion, rootAbove, seenFrom, textsOf, unreadable, type RepoFiles } from './shared.ts';
import { inlineOf, packagesIn, retext, textOf, tomlValue, type LockPackage, type Value } from './toml.ts';

export interface UvLock {
  readonly lock: string | null;
  /** The project's folder as the lock file names it; '' for the root. */
  readonly member: string;
}

export async function uvLock(files: RepoFiles, manifest: string): Promise<UvLock> {
  const folder = folderOf(manifest);
  const read = manifestsOf(files, 'pyproject.toml', tomlValue);
  const workspaceAt = async (at: string) => fieldsOf(fieldsOf(fieldsOf((await read(at))?.tool).uv).workspace);
  const root = await rootAbove(folder, async (at) => {
    const { members, exclude } = await workspaceAt(at);
    return matches(at, textsOf(members), folder) && !matches(at, textsOf(exclude), folder);
  });
  const lock = inFolder(root, 'uv.lock');
  return { lock: (await files.tracked([lock])).has(lock) ? lock : null, member: seenFrom(root, folder) };
}

const OWN_SOURCES = ['editable', 'virtual', 'directory'];

const inlineTables = (value: Value): ReadonlyMap<string, Value>[] => {
  if (value.type === 'TOMLArray') return value.elements.flatMap(inlineTables);
  return value.type === 'TOMLInlineTable' ? [inlineOf(value)] : [];
};

/** The lock file's text with the project's own version set, or a refusal naming the file. */
export function uvLockText(lock: string, text: string, member: string, version: string): string {
  let packages: LockPackage[];
  try {
    packages = packagesIn(text);
  } catch {
    throw unreadable(lock);
  }
  const who = member || 'this project';
  const isOwn = (fields: ReadonlyMap<string, Value>): boolean => {
    const source = inlineOf(fields.get('source'));
    return OWN_SOURCES.some((kind) => textOf(source.get(kind)) === (member || '.'));
  };
  const own = packages.filter((p) => isOwn(p.fields));
  if (!own.length) throw noEntry(lock, who);
  if (own.length > 1) throw manyEntries(lock, who);
  const at = own[0]!.fields.get('version');
  if (!at) throw noVersion(lock, who);
  // A dependent names the version as well when another package has the same name.
  const named = packages.flatMap((p) => [...p.fields.values(), ...p.below]).flatMap(inlineTables).filter(isOwn).flatMap((f) => f.get('version') ?? []);
  return edited(text, [at, ...named].flatMap((value) => {
    const was = textOf(value);
    if (was === null) throw noVersion(lock, who);
    return retext(value, was, version) ?? [];
  }));
}
