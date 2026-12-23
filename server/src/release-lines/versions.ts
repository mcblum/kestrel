// What version a line says, and the commit it said it from (release-lines-plan.md, B.2): from a field of a JSON file at
// the line's head, or from the newest tag the pattern matches in the line's history. "Unreleased" is what came after
// that commit. The rules (fields, tags, semver) are the library's; this only reads Git.
import { compareVersions, formatVersion, matchTag, newestTagFor, readVersionField, type ReleaseLineConfig } from '@kestrel/release-lines';
import { fileAt, type RepoGit } from './git.ts';

/** How far back a version file's history is searched for the commit that last changed its version. */
export const VERSION_HISTORY_MAX = 100;

export interface LineVersion {
  version: string | null;
  /** Why there is no version, said plainly; null when there is one. */
  problem: string | null;
  /** The commit the version was set at; null when none was found (then every commit counts, within the view's bound). */
  since: string | null;
}

type Line = { major: number; minor: number } | null;

const readAt = async (git: RepoGit, ref: string, path: string, field: string): Promise<string | null> => {
  const text = await fileAt(git, ref, path);
  if (text === null) return null;
  const read = readVersionField(text, field);
  return read.ok ? read.value : null;
};

/** The newest commit, among the last `VERSION_HISTORY_MAX` to touch the file, whose version differs from its parent's. */
async function versionSetAt(git: RepoGit, ref: string, path: string, field: string): Promise<string | null> {
  const touched = (await git(['log', `-n${VERSION_HISTORY_MAX}`, '--format=%H', ref, '--', path])).split('\n').filter(Boolean);
  for (const commit of touched) {
    const [now, before] = await Promise.all([readAt(git, commit, path, field), readAt(git, `${commit}^`, path, field)]);
    if (now !== before) return commit;
  }
  return null;
}

async function fromFile(git: RepoGit, ref: string, branch: string, path: string, field: string): Promise<LineVersion> {
  const text = await fileAt(git, ref, path);
  if (text === null) return { version: null, problem: `There is no ${path} on ${branch}, so Kestrel cannot read its version.`, since: null };
  const read = readVersionField(text, field);
  if (!read.ok) return { version: null, problem: read.reason, since: null };
  return { version: read.value, problem: null, since: await versionSetAt(git, ref, path, field) };
}

async function fromTag(git: RepoGit, ref: string, branch: string, pattern: string, line: Line): Promise<LineVersion> {
  const tags = (await git(['tag', '--merged', ref, '--list'])).split('\n').filter(Boolean);
  const newest = line ? newestTagFor(pattern, tags, line) : newestOfAll(pattern, tags);
  if (!newest) return { version: null, problem: `No tag matching ${pattern} is on ${branch} yet.`, since: null };
  const since = (await git(['rev-list', '-n1', `refs/tags/${newest.tag}`])).trim();
  return { version: newest.version, problem: null, since: since || null };
}

function newestOfAll(pattern: string, tags: readonly string[]): { tag: string; version: string } | null {
  let best: { tag: string; version: NonNullable<ReturnType<typeof matchTag>> } | null = null;
  for (const tag of tags) {
    const version = matchTag(pattern, tag);
    if (version && (!best || compareVersions(version, best.version) > 0)) best = { tag, version };
  }
  return best && { tag: best.tag, version: formatVersion(best.version) };
}

/** The version `ref` (the line `branch`; `line` null for the develop line) says, and the commit it was set at. */
export function versionOfLine(git: RepoGit, ref: string, branch: string, source: ReleaseLineConfig['version'], line: Line): Promise<LineVersion> {
  return source.from === 'file' ? fromFile(git, ref, branch, source.path, source.field) : fromTag(git, ref, branch, source.pattern, line);
}
