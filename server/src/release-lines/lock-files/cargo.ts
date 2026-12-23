// Cargo.lock: one file beside the workspace's root manifest, where a package of the workspace is a `[[package]]` with
// its name and no `source`. Another package of that name makes its dependents say "name version", which is the same
// version once more. A version set for the workspace is every member's that inherits it, and no other's.
import { VERSION_FIELD } from '@kestrel/agent-contract/projects';
import { edited, fieldsOf, folderOf, inFolder, isUnder, manifestsOf, manyEntries, matches, noEntry, noVersion, rootAbove, textsOf, unreadable, within, type Edit, type RepoFiles } from './shared.ts';
import { packagesIn, retext, textOf, tomlValue, type LockPackage } from './toml.ts';

type Fields = Record<string, unknown>;
type Read = (folder: string) => Promise<Fields | null>;

/** Whether the workspace at `root` leaves `folder` out: `exclude` by folder, unless `members` names it. */
function leavesOut(root: string, manifest: Fields, folder: string): boolean {
  const { exclude, members } = fieldsOf(manifest.workspace);
  const holds = (paths: unknown) => textsOf(paths).some((p) => {
    const at = within(root, p);
    return at !== null && isUnder(folder, at);
  });
  return holds(exclude) && !holds(members);
}

/** The folder of the workspace a manifest belongs to: its own, the one it names, or the nearest above that has it. */
async function workspaceOf(read: Read, folder: string): Promise<string | null> {
  const own = await read(folder);
  if (own?.workspace !== undefined) return folder;
  const named = fieldsOf(own?.package).workspace;
  if (typeof named === 'string') return within(folder, named);
  return rootAbove(folder, async (at) => {
    const manifest = await read(at);
    return manifest?.workspace !== undefined && !leavesOut(at, manifest, folder);
  });
}

/** The folders a manifest's path dependencies are in, one taken from the workspace's own list included. */
function pathDependencies(folder: string, manifest: Fields, root: string, workspace: Fields): string[] {
  const shared = fieldsOf(fieldsOf(workspace.workspace).dependencies);
  const kinds = [manifest, ...Object.values(fieldsOf(manifest.target)).map(fieldsOf)];
  const all = kinds.flatMap((t) => ['dependencies', 'dev-dependencies', 'dev_dependencies', 'build-dependencies', 'build_dependencies'].flatMap((k) => Object.entries(fieldsOf(t[k]))));
  return all.flatMap(([name, value]) => {
    const { path, workspace: inherited } = fieldsOf(value);
    const sharedPath = inherited === true ? fieldsOf(shared[name]).path : undefined;
    const at = typeof path === 'string' ? within(folder, path) : typeof sharedPath === 'string' ? within(root, sharedPath) : null;
    return at === null ? [] : [at];
  });
}

/** The names of the workspace's packages that take its version: its members, and the path dependencies Cargo adds to them. */
async function inheriting(files: RepoFiles, read: Read, root: string): Promise<string[]> {
  const workspace = (await read(root)) ?? {};
  const members = textsOf(fieldsOf(workspace.workspace).members);
  const folders = (await files.named('Cargo.toml')).map(folderOf);
  const queue = folders.filter((f) => f === root || (matches(root, members, f) && !leavesOut(root, workspace, f)));
  const seen = new Set<string>();
  const names: string[] = [];
  for (let folder = queue.shift(); folder !== undefined; folder = queue.shift()) {
    if (seen.has(folder)) continue;
    seen.add(folder);
    const manifest = await read(folder);
    if (!manifest || (folder !== root && manifest.workspace !== undefined)) continue;
    const own = fieldsOf(manifest.package);
    if (fieldsOf(own.version).workspace === true && typeof own.name === 'string') names.push(own.name);
    queue.push(...pathDependencies(folder, manifest, root, workspace).filter((f) => isUnder(f, root) && !leavesOut(root, workspace, f)));
  }
  return names;
}

export interface CargoLock {
  readonly lock: string | null;
  /** The packages whose version changes; read only when the lock file is to be written. */
  names(): Promise<string[]>;
}

export async function cargoLock(files: RepoFiles, manifest: string, whole: boolean): Promise<CargoLock> {
  const folder = folderOf(manifest);
  const read = manifestsOf(files, 'Cargo.toml', tomlValue);
  const root = await workspaceOf(read, folder);
  const lock = root === null ? null : inFolder(root, 'Cargo.lock');
  const there = lock !== null && (await files.tracked([lock])).has(lock);
  return {
    lock: there ? lock : null,
    names: async () => {
      if (whole) return inheriting(files, read, folder);
      const name = fieldsOf((await read(folder))?.package).name;
      return typeof name === 'string' ? [name] : [];
    },
  };
}

function packageEdits(lock: string, packages: readonly LockPackage[], name: string, version: string): (Edit | null)[] {
  const called = packages.filter((p) => textOf(p.fields.get('name')) === name);
  const own = called.filter((p) => !p.fields.has('source'));
  if (!own.length) throw noEntry(lock, name);
  if (own.length > 1) throw manyEntries(lock, name);
  const at = own[0]!.fields.get('version');
  const was = textOf(at);
  if (!at || was === null) throw noVersion(lock, name);
  const dependencies = packages.flatMap((p) => {
    const list = p.fields.get('dependencies');
    return list?.type === 'TOMLArray' ? list.elements : [];
  });
  const naming = (v: string) => dependencies.filter((d) => textOf(d) === `${name} ${v}`);
  // Another package of this name has the new version and is named by it: the two could not be told apart any more.
  if (was !== version && naming(version).length) throw manyEntries(lock, `${name} ${version}`, VERSION_FIELD);
  return [at, ...naming(was)].map((value) => retext(value, was, version));
}

/** The lock file's text with the version of the packages `names` set, or a refusal naming the file. */
export function cargoLockText(lock: string, text: string, names: readonly string[], version: string): string {
  let packages: LockPackage[];
  try {
    packages = packagesIn(text);
  } catch {
    throw unreadable(lock);
  }
  return edited(text, [...new Set(names)].flatMap((name) => packageEdits(lock, packages, name, version)).filter((e) => e !== null));
}
