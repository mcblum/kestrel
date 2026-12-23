// What version a line says, and the commit it said it from (release-lines-plan.md, B.2 and B.13): from the project's
// version file at the line's head, from its own command, or from a tag of the host's in the line's history. "Unreleased" is what came
// after that commit. The rules (fields, tags, order) are the library's; this only reads Git.
import { newestTagByName, versionFormatOf, versionTextOfTag, type FileSource, type LineNumbers, type ReleaseCutLine, type ReleaseLineConfig, type TagVersion } from '@kestrel/release-lines';
import { fileAt, HOST_TAGS, hostTagRef, type RepoGit } from './git.ts';
import type { Known } from './version-reads.ts';
import { readFileVersion } from './version-files/index.ts';

/** How far back a version file's history is searched for the commit that last changed its version. */
export const VERSION_HISTORY_MAX = 100;
/** How far back a tag with no sortable name is looked for. */
export const TAG_HISTORY_MAX = 50_000;

export interface LineVersion {
  version: string | null;
  /** Why there is no version, said plainly; null when there is one. */
  problem: string | null;
  /** The commit the version was set at; null when none was found (then every commit counts, within the view's bound). */
  since: string | null;
  /** The project's command is still reading it; a `version` beside it is the one known before the tags or branches changed. */
  reading?: true;
}

/** Runs the project's read command at a commit, or answers what is known: null while it is being read. */
export type ReadCommand = (sha: string) => Promise<Known | null>;

export const stillReading = (branch: string): string => `Kestrel is reading ${branch}'s version with the project's command.`;

const readAt = async (git: RepoGit, ref: string, source: FileSource): Promise<string | null> => {
  const text = await fileAt(git, ref, source.path);
  if (text === null) return null;
  const read = readFileVersion(text, source);
  return read.ok ? read.value : null;
};

/** The newest commit, among the last `VERSION_HISTORY_MAX` to touch the file, whose version differs from its parent's. */
async function versionSetAt(git: RepoGit, ref: string, source: FileSource): Promise<string | null> {
  const touched = (await git(['log', `-n${VERSION_HISTORY_MAX}`, '--format=%H', ref, '--', source.path])).split('\n').filter(Boolean);
  for (const commit of touched) {
    const [now, before] = await Promise.all([readAt(git, commit, source), readAt(git, `${commit}^`, source)]);
    if (now !== before) return commit;
  }
  return null;
}

async function fromFile(git: RepoGit, ref: string, branch: string, source: FileSource): Promise<LineVersion> {
  const text = await fileAt(git, ref, source.path);
  if (text === null) return { version: null, problem: `There is no ${source.path} on ${branch}, so Kestrel cannot read its version.`, since: null };
  const read = readFileVersion(text, source);
  if (!read.ok) return { version: null, problem: read.reason, since: null };
  return { version: read.value, problem: null, since: await versionSetAt(git, ref, source) };
}

/** From the project's command, run at `ref` alone: the last change is the last commit that touched a version file. */
async function fromCommand(git: RepoGit, ref: string, branch: string, files: readonly string[], command: ReadCommand): Promise<LineVersion> {
  const read = await command(ref);
  if (read === null) return { version: null, problem: stillReading(branch), since: null, reading: true };
  if (!read.ok) return { version: null, problem: read.reason, since: null };
  const since = (await git(['log', '-n1', '--format=%H', ref, '--', ...files.map((f) => `:(top,literal)${f}`)])).trim();
  return { version: read.value, problem: null, since: since || null, ...(read.reading ? { reading: true as const } : {}) };
}

/**
 * The matching tag nearest the tip `ref` in the history, for names nothing orders: the fewest commits away, through any
 * parent. Two at the same distance are told apart by name, the last in code-unit order, so the answer never changes by
 * itself.
 */
async function nearestTag(git: RepoGit, ref: string, tagged: readonly TagVersion[], added?: { tag: string; sha: string }): Promise<TagVersion | null> {
  const names = new Map(tagged.map((t) => [t.tag, t]));
  const byCommit = new Map<string, TagVersion[]>();
  for (const line of (await git(['for-each-ref', '--format=%(objectname) %(*objectname) %(refname:strip=3)', '--merged', ref, HOST_TAGS])).split('\n').filter(Boolean)) {
    const [object, peeled, ...name] = line.split(' ');
    const found = names.get(name.join(' '));
    const commit = peeled || object!;
    if (found) byCommit.set(commit, [...(byCommit.get(commit) ?? []), found]);
  }
  const own = added && names.get(added.tag);
  if (own) byCommit.set(added.sha, [...(byCommit.get(added.sha) ?? []), own]);
  const parents = new Map((await git(['rev-list', '--parents', `-n${TAG_HISTORY_MAX}`, ref])).split('\n').filter(Boolean).map((l) => {
    const [sha, ...ps] = l.split(' ');
    return [sha!, ps] as const;
  }));
  const seen = new Set<string>();
  let level = [(await git(['rev-parse', `${ref}^{commit}`])).trim()];
  while (level.length) {
    const here = level.flatMap((sha) => byCommit.get(sha) ?? []);
    if (here.length) return here.reduce((a, b) => (b.tag > a.tag ? b : a));
    level.forEach((sha) => seen.add(sha));
    level = [...new Set(level.flatMap((sha) => parents.get(sha) ?? []))].filter((sha) => !seen.has(sha));
  }
  return null;
}

/** The host's tag that says the version at `ref`: the newest by name, else among names the nearest. `added` counts as there. */
async function currentTag(git: RepoGit, ref: string, pattern: string, line: LineNumbers | null, added?: { tag: string; sha: string }): Promise<TagVersion | null> {
  const there = (await git(['for-each-ref', '--format=%(refname:strip=3)', '--merged', ref, HOST_TAGS])).split('\n').filter(Boolean);
  const tags = added ? [...there.filter((t) => t !== added.tag), added.tag] : there;
  const named = newestTagByName(pattern, tags, line);
  if (named) return named;
  const unordered = tags.flatMap((tag) => {
    const version = versionTextOfTag(pattern, tag);
    return version !== null && versionFormatOf(version) === null ? [{ tag, version }] : [];
  });
  return unordered.length ? nearestTag(git, ref, unordered, added) : null;
}

const numbersOfTarget = (line: ReleaseCutLine | null): LineNumbers | null => (line?.kind === 'release' ? line : null);

/** Whether a tag made at `sha`, in the history of `ref`, would be the one the line's version is read from. */
export const tagWouldLead = async (git: RepoGit, ref: string, pattern: string, line: ReleaseCutLine | null, added: { tag: string; sha: string }): Promise<boolean> =>
  (await currentTag(git, ref, pattern, numbersOfTarget(line), added))?.tag === added.tag;

async function fromTag(git: RepoGit, ref: string, branch: string, pattern: string, line: LineNumbers | null): Promise<LineVersion> {
  const newest = await currentTag(git, ref, pattern, line);
  if (!newest) return { version: null, problem: `No tag matching ${pattern} is on ${branch} yet.`, since: null };
  const since = (await git(['rev-list', '-n1', hostTagRef(newest.tag)])).trim();
  return { version: newest.version, problem: null, since: since || null };
}

/** The version `ref` (the line `branch`; `line` null for the develop line) says, and the commit it was set at. */
export function versionOfLine(git: RepoGit, ref: string, branch: string, source: ReleaseLineConfig['version'], line: ReleaseCutLine | null, command: ReadCommand): Promise<LineVersion> {
  if (source.from === 'file') return fromFile(git, ref, branch, source);
  if (source.from === 'commands') return fromCommand(git, ref, branch, source.files, command);
  return fromTag(git, ref, branch, source.pattern, numbersOfTarget(line));
}
