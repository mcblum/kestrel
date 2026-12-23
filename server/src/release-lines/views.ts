// The Releases view's lines (release-lines-plan.md, B.2 and B.3), derived from Git on the computer that holds the
// project's checkout, never stored: the develop line first, then each release line the branch pattern finds on the host,
// newest first, with its version, its unreleased changes and how many develop changes it lacks. Bounded: at most
// `LINES_MAX` lines and `UNRELEASED_MAX` unreleased changes per line.
import { Refused } from '@kestrel/agent-contract/core';
import type { HostKind } from '@kestrel/agent-contract/core';
import { LINES_MAX, SUBJECT_MAX, UNRELEASED_MAX, type ReleaseLineConfig, type ReleaseLineView, type UnreleasedChange } from '@kestrel/agent-contract/projects';
import { listLines, numbersOfVersion, releaseLineOf, type LineBranch } from '@kestrel/release-lines';
import { LACKS_MAX, missingFromLine, unreleasedOn } from './changes.ts';
import { commitOf, remoteBranches, remoteRef, type RepoGit } from './git.ts';
import { releaseFilesAt } from './lock-files/index.ts';
import { linePatchIds } from './picks.ts';
import { versionOfLine, type ReadCommand } from './versions.ts';

export interface ViewBounds {
  unreleasedMax: number;
  linesMax: number;
}

export const VIEW_DEFAULTS: ViewBounds = { unreleasedMax: UNRELEASED_MAX, linesMax: LINES_MAX };

/** Why the develop branch cannot be read. */
export const noDevelopBranch = (branch: string): string => `There is no branch ${branch} on the project's Git host, so Kestrel cannot read its release lines. Check the develop branch in the project's release-line settings.`;

/** A reason as a view carries it: one line, however many a command printed. */
const oneLine = (reason: string | null): string | null => reason && reason.replace(/[\u0000-\u001f\s]+/g, ' ').trim().slice(0, SUBJECT_MAX);

/** A line's view, and the develop commits it lacks by patch-id (`complete`: the list is whole, not cut at its bound). */
interface Read {
  view: ReleaseLineView;
  missing: ReadonlySet<string>;
  complete: boolean;
}

/** The files a cut of the line at `sha` changes, when they are more than its version file. Only told ahead: a cut looks again. */
async function filesOf(git: RepoGit, sha: string, source: ReleaseLineConfig['version']): Promise<{ files?: string[] }> {
  const files = source.from === 'file' ? await releaseFilesAt(git, sha, source).catch(() => []) : [];
  return files.length > 1 ? { files: [...files] } : {};
}

async function lineView(git: RepoGit, config: ReleaseLineConfig, line: LineBranch, developRef: string, host: HostKind | null, bounds: ViewBounds, command: ReadCommand): Promise<Read | null> {
  // Every read of the line is of the commit its branch was at when the view began, and develop's pinned commit
  // (round 4, finding 10): a fetch meanwhile never mixes two states of a branch into one view.
  const head = await commitOf(git, remoteRef(line.branch));
  if (!head) return null;
  const ref = head;
  const version = await versionOfLine(git, ref, line.branch, config.version, releaseLineOf(config.branchPattern, line.branch), command);
  const [unreleased, missing] = await Promise.all([
    unreleasedOn(git, ref, version.since, host, bounds.unreleasedMax), missingFromLine(git, ref, developRef)]);
  const files = await filesOf(git, ref, config.version);
  const view: ReleaseLineView = { branch: line.branch, major: line.major, minor: line.minor, version: version.version, versionProblem: oneLine(version.problem), head, unreleased, lacks: missing.length, develop: false, newest: false, ...(line.fixed ? { fixed: true as const } : {}), ...(version.reading ? { reading: true as const } : {}), ...files };
  return { view, missing: new Set(missing), complete: missing.length < LACKS_MAX };
}

const patchIdOf = async (git: RepoGit, diff: string): Promise<string | null> => (await git(['patch-id', '--stable'], { input: diff })).split(' ')[0]?.trim() || null;

/**
 * The develop changes among `shas` that are merges, each with its own patch-id against its first parent: what a
 * backport picks with `cherry-pick -m 1` (picks.ts `pickedPatchId`), conflict resolutions and all.
 */
async function mergePatches(git: RepoGit, shas: readonly string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (!shas.length) return out;
  const parents = (await git(['rev-list', '--no-walk=unsorted', '--parents', ...shas])).split('\n').filter(Boolean).map((l) => l.split(' '));
  for (const [sha, ...ps] of parents) {
    if (sha && ps.length >= 2) out.set(sha, await patchIdOf(git, await git(['diff', '--no-color', '--no-ext-diff', `${sha}^1`, sha])));
  }
  return out;
}

/**
 * Each develop change with the lines that have it already, newest line first, decided as a backport decides it
 * (picks.ts `pickedOnLine`, review round 1, finding 2): a line whose history holds the change has it, merge and all;
 * otherwise a commit by patch-id (the line's missing list), and a merge, which a backport picks with `-m 1`, by its own
 * first-parent patch being one of the line's commits. A line holding a merge's separate commits but not what the merge
 * itself changed is not said to have it, so the picker never withholds a backport the holder would make.
 */
async function withLines(git: RepoGit, changes: readonly UnreleasedChange[], reads: readonly Read[], developRef: string): Promise<UnreleasedChange[]> {
  if (!reads.length) return [...changes];
  const merges = await mergePatches(git, changes.map((c) => c.sha));
  const patches = new Map<string, Promise<ReadonlySet<string>>>();
  const patchesOf = (r: Read) => {
    if (!patches.has(r.view.branch)) patches.set(r.view.branch, linePatchIds(git, r.view.head, developRef));
    return patches.get(r.view.branch)!;
  };
  // Which shown changes each line's history holds: one bounded walk per line, never one check per change and line
  // (round 3, finding 8). A line that descends from a change has all of it, merge and all (round 2, finding 5).
  const shas = changes.map((c) => c.sha);
  const held = new Map(await mapLimit(reads, GIT_LINES_AT_ONCE, async (r) => [r.view.branch, await inHistoryOf(git, r.view.head, developRef, shas)] as const));
  const out: UnreleasedChange[] = [];
  for (const change of changes) {
    const onLines: string[] = [];
    for (const r of reads) {
      if (held.get(r.view.branch)?.has(change.sha)) {
        onLines.push(r.view.branch);
        continue;
      }
      if (!merges.has(change.sha)) {
        if (r.complete && !r.missing.has(change.sha)) onLines.push(r.view.branch);
        continue;
      }
      const own = merges.get(change.sha);
      if (own && (await patchesOf(r)).has(own)) onLines.push(r.view.branch);
    }
    out.push({ ...change, onLines });
  }
  return out;
}

/** How many lines' Git reads run at once: a view of many lines never starts a process per line all together. */
export const GIT_LINES_AT_ONCE = 4;

/** `work` over `items`, at most `limit` at a time, answers in their order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < items.length) {
      const at = next++;
      out[at] = await work(items[at]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}

/**
 * Which of `shas` (the newest commits of the develop branch's first-parent chain, newest first, as the view lists them)
 * the line's history holds, by one walk: the first `shas.length` first-parent commits of develop the line cannot reach.
 */
async function inHistoryOf(git: RepoGit, lineRef: string, developRef: string, shas: readonly string[]): Promise<Set<string>> {
  if (!shas.length) return new Set();
  const unreachable = new Set((await git(['rev-list', '--first-parent', `-n${shas.length}`, developRef, '--not', lineRef, '--'])).split('\n').filter(Boolean));
  return new Set(shas.filter((sha) => !unreachable.has(sha)));
}

/**
 * Every line of the project, read from its checkout's remote-tracking branches (the caller fetches first). `develop` is
 * the develop branch as resolved (`developBranchOf`); `host` names the requests commits came from, null when unknown;
 * `command` reads a version the project's own command says, and never makes the list wait (`ProjectVersions.command`).
 */
export async function readLineViews(git: RepoGit, config: ReleaseLineConfig, develop: string, host: HostKind | null, command: ReadCommand, bounds: ViewBounds = VIEW_DEFAULTS): Promise<ReleaseLineView[]> {
  const developHead = await commitOf(git, remoteRef(develop));
  if (!developHead) throw new Refused(noDevelopBranch(develop));
  // The develop branch as it was when the view began: every later read (its version, its changes, what each line
  // lacks, which lines hold which change) is of this commit, never the branch, which a fetch may move meanwhile.
  const developRef = developHead;
  const lines = listLines(config.branchPattern, await remoteBranches(git)).filter((l) => l.branch !== develop).slice(0, Math.max(0, bounds.linesMax - 1));
  const version = await versionOfLine(git, developRef, develop, config.version, null, command);
  const numbers = version.version ? numbersOfVersion(version.version) : null;
  const reads = (await mapLimit(lines, GIT_LINES_AT_ONCE, (line) => lineView(git, config, line, developRef, host, bounds, command))).filter((v): v is Read => v !== null);
  const developView: ReleaseLineView = {
    branch: develop,
    major: numbers?.major ?? 0,
    minor: numbers?.minor ?? 0,
    version: version.version,
    versionProblem: oneLine(version.problem),
    head: developHead,
    unreleased: await withLines(git, await unreleasedOn(git, developRef, version.since, host, bounds.unreleasedMax), reads, developRef),
    lacks: 0,
    develop: true,
    newest: false,
    ...(version.reading ? { reading: true as const } : {}),
    ...(await filesOf(git, developHead, config.version)),
  };
  return [developView, ...reads.map((r, i) => (i === 0 ? { ...r.view, newest: true } : r.view))];
}
