// The commit a review round read (`RoundFindings.reviewed`), known only when the checkout it read was one clean commit
// from before the reviewer's turn started until it handed its findings over, with no file written in between, even one
// put back as it was: the reviewer may have read it meanwhile. Anything else leaves it unknown, and
// findings whose commit is not known are never closed by a merge (merged-findings.ts).
import { createHash } from 'node:crypto';
import { lstat, readlink } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { git } from '../repository/git-run.ts';
import { headCommit, uncommittedFiles } from '../git.ts';

/** A clean checkout: its commit, how often HEAD has moved and when its files last changed, so going away and back is not taken for standing still. */
interface Checkout {
  commit: string;
  moves: number;
  files: string;
}

interface Started {
  round: number;
  checkout: Promise<Checkout | undefined>;
}

/** The entries in the worktree's HEAD reflog. Throws where git keeps none: a move could not be seen there. */
async function headMoves(worktree: string): Promise<number> {
  const moves = Number((await git(worktree, ['rev-list', '-g', '--count', 'HEAD'])).trim());
  if (!Number.isInteger(moves) || moves < 1) throw new Error('This worktree keeps no reflog.');
  return moves;
}

const STATS_AT_ONCE = 256;
const SUBMODULE = '160000';
const SYMLINK = '120000';

/**
 * Whether a symlink leads only to a tracked file, one step at a time; another tracked link counts, being checked itself.
 * Anything else can change without git or the stamp showing it: an ignored file, one outside the worktree, an absolute
 * path, nothing at all, and a directory, through which the ignored files in it are read as if they were tracked.
 */
function leadsToTrackedFile(link: string, target: string, files: ReadonlySet<string>, directories: ReadonlySet<string>): boolean {
  if (posix.isAbsolute(target)) return false;
  let at = posix.dirname(link);
  for (const step of target.split('/').filter((name) => name !== '' && name !== '.')) {
    // Only a real directory can be stepped through: past a link, `..` would lead elsewhere than its name says.
    if (!directories.has(at) || (step === '..' && at === '.')) return false;
    at = posix.join(at, step);
  }
  return files.has(at);
}

/** The tracked files, and every directory one is in (a file made there and removed again changes the directory). */
async function trackedPaths(worktree: string): Promise<string[]> {
  const [index, untracked] = await Promise.all([
    git(worktree, ['ls-files', '-v', '-s', '-z']),
    git(worktree, ['ls-files', '--others', '--directory', '--exclude-standard', '-z']),
  ]);
  // Also a directory git status does not name, having nothing to commit: what is made in it could not be seen.
  if (untracked) throw new Error('This worktree has files or directories git does not track.');
  const entries = index.split('\0').filter(Boolean).map((line) => {
    const [tag, mode] = line.split(' ', 2);
    // Marked assume-unchanged or skip-worktree: git does not say when it differs from the commit. A submodule has files of its own.
    if (tag !== 'H' || mode === SUBMODULE) throw new Error('This worktree has files whose changes git does not report.');
    return { path: line.slice(line.indexOf('\t') + 1), isLink: mode === SYMLINK };
  });
  const files = entries.map((entry) => entry.path);
  const directories = new Set<string>(['.']);
  for (const file of files) {
    for (let dir = posix.dirname(file); !directories.has(dir); dir = posix.dirname(dir)) directories.add(dir);
  }
  const tracked = new Set(files);
  for (const { path } of entries.filter((entry) => entry.isLink)) {
    if (!leadsToTrackedFile(path, await readlink(join(worktree, path)), tracked, directories)) throw new Error('This worktree has a link to something other than a tracked file.');
  }
  return [...files, ...directories];
}

/**
 * A digest of when each tracked file and its directories last changed. The change time (ctime) moves with every write
 * and cannot be set back, so a file edited and restored to the same content still counts as changed.
 */
async function filesStamp(worktree: string): Promise<string> {
  const paths = await trackedPaths(worktree);
  const digest = createHash('sha256');
  for (let i = 0; i < paths.length; i += STATS_AT_ONCE) {
    const slice = paths.slice(i, i + STATS_AT_ONCE);
    const stats = await Promise.all(slice.map((path) => lstat(join(worktree, path), { bigint: true })));
    stats.forEach((stat, n) => digest.update(`${slice[n]}\0${stat.ino}\0${stat.size}\0${stat.ctimeNs}\0`));
  }
  return digest.digest('hex');
}

/** The worktree's clean checkout; undefined when some of it is not committed, when it moved meanwhile, or when git cannot say. */
async function checkoutOf(worktree: string): Promise<Checkout | undefined> {
  try {
    // The stamp comes first: a change made after it, even while the rest is read, shows in the stamp at the end.
    const files = await filesStamp(worktree);
    const moves = await headMoves(worktree);
    const commit = await headCommit(worktree);
    const isClean = (await uncommittedFiles(worktree)) === 0;
    return isClean && (await headMoves(worktree)) === moves ? { commit, moves, files } : undefined;
  } catch {
    return undefined;
  }
}

/** What each reviewer's round started on. Live only: after a restart the commit of a round under way is not known. */
export class ReviewedCommits {
  private readonly started = new Map<string, Started>();

  /**
   * Read the checkout before the round's prompt reaches the reviewer. Later turns of the same round keep the first
   * reading: what the reviewer read since then counts too.
   */
  async start(reviewerId: string, round: number, worktree: string | null | undefined): Promise<void> {
    const before = this.started.get(reviewerId);
    const started = before?.round === round ? before : { round, checkout: worktree ? checkoutOf(worktree) : Promise.resolve(undefined) };
    this.started.set(reviewerId, started);
    await started.checkout;
  }

  /** The commit the round read; undefined when the checkout changed since it started, or its start is not known. */
  async of(reviewerId: string, round: number, worktree: string | null | undefined): Promise<string | undefined> {
    const started = this.started.get(reviewerId);
    if (!worktree || started?.round !== round) return undefined;
    const [before, now] = await Promise.all([started.checkout, checkoutOf(worktree)]);
    return before && now && before.commit === now.commit && before.moves === now.moves && before.files === now.files ? now.commit : undefined;
  }
}
