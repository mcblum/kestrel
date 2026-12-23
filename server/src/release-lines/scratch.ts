// Scratch copies for release versions (release-lines-plan.md, B.13): a throwaway checkout of one exact commit, outside
// the project's own, where a version is read and written before anything is saved or a request opens. It is a repository
// of its own, not a linked worktree: what the project's commands do to tags, branches, configuration or the index there
// goes with it, however they end. Only its objects are borrowed, for reading. Kestrel's own look at what changed uses
// the project's repository with a private index (`host`), so no command can hide a change from it. It is always removed
// after its use. One left by a Kestrel that stopped is removed at the next start, only when its name says it is
// one of these and the process that made it is gone.
import { appendFile, copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { devNull } from 'node:os';
import { join, resolve } from 'node:path';
import type { RepoGit } from './git.ts';
import { HOST_TAGS, repoGit } from './git.ts';

/** Scratch copies in use at once, so a project with many lines never runs its command on all of them together. */
export const SCRATCH_AT_ONCE = 2;
const NAME = /^version-(\d{1,10})-[0-9a-f-]{36}$/;

export interface ScratchTree {
  readonly path: string;
  /** Git as the project's commands have it there: the copy's own repository. */
  readonly git: RepoGit;
  /** The copy's files seen from the project's repository, against the commit as it was checked out. */
  readonly host: RepoGit;
  /** A second copy, fresh, of a commit of the Git tree `tree` on this one's, as a release would be; it goes with this one. */
  withCommit(tree: string, message: string): Promise<ScratchTree>;
}

/** Settings of the project's checkout that would leave files out of the copy, share its state with it or run its hooks. */
const HOST_CONFIG: Readonly<Record<string, string>> = {
  GIT_CONFIG_COUNT: '4',
  GIT_CONFIG_KEY_0: 'core.sparseCheckout', GIT_CONFIG_VALUE_0: 'false',
  GIT_CONFIG_KEY_1: 'core.splitIndex', GIT_CONFIG_VALUE_1: 'false',
  GIT_CONFIG_KEY_2: 'core.fsmonitor', GIT_CONFIG_VALUE_2: 'false',
  GIT_CONFIG_KEY_3: 'core.hooksPath', GIT_CONFIG_VALUE_3: devNull,
};

/**
 * The tags and branches a copy gets, a line each: all the refs a command there can see. Its tags are the host's, as the
 * last fetch left them: a release is described by those, not by one only this checkout has.
 */
export const copiedRefs = async (git: RepoGit): Promise<string> => {
  const [tags, branches] = await Promise.all([git(['for-each-ref', '--format=%(objectname) refs/tags/%(refname:strip=3)', HOST_TAGS]), git(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes'])]);
  return `${branches}${tags}`;
};

/** Who a copy's own commit is by: it never leaves the copy, and a computer may have no Git identity set. */
const COPY_AUTHOR = { GIT_AUTHOR_NAME: 'Kestrel', GIT_AUTHOR_EMAIL: 'kestrel@localhost', GIT_COMMITTER_NAME: 'Kestrel', GIT_COMMITTER_EMAIL: 'kestrel@localhost' };

/**
 * The commit `sha` of the repository at `repo`, checked out in `dir/tree` as a repository of its own; with `change`, a
 * commit of that tree on it instead, made in the copy, so what a command asks Git there is what it would after a release.
 */
async function checkOut(repo: string, sha: string, dir: string, change?: { tree: string; message: string }): Promise<ScratchTree> {
  const path = join(dir, 'tree');
  const index = join(dir, 'index');
  await mkdir(path, { recursive: true, mode: 0o700 });
  const source = repoGit(repo);
  const said = async (...args: string[]): Promise<string> => (await source(['rev-parse', ...args])).trim();
  const [gitDir, objects, shallow, format] = await Promise.all([said('--absolute-git-dir'), said('--git-path', 'objects'), said('--git-path', 'shallow'), said('--show-object-format')]);
  const git = repoGit(path);
  await git(['-c', 'init.defaultRefFormat=files', 'init', '--quiet', '--template=', `--object-format=${format}`]);
  const own = join(path, '.git');
  await mkdir(join(own, 'objects', 'info'), { recursive: true });
  await writeFile(join(own, 'objects', 'info', 'alternates'), `${resolve(repo, objects).replaceAll('\\', '/')}\n`);
  await copyFile(resolve(repo, shallow), join(own, 'shallow')).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  // The project's tags and branches as they are now, so a command that describes the commit by its tags still can.
  await appendFile(join(own, 'packed-refs'), await copiedRefs(source));
  const head = change ? (await repoGit(path, undefined, COPY_AUTHOR)(['commit-tree', change.tree, '-p', sha, '-m', change.message])).trim() : sha;
  await git(['update-ref', '--no-deref', 'HEAD', head]);
  const host = repoGit(path, undefined, { ...HOST_CONFIG, GIT_DIR: gitDir, GIT_WORK_TREE: path, GIT_INDEX_FILE: index });
  await host(['read-tree', '--reset', '-u', change?.tree ?? sha]);
  await copyFile(index, join(own, 'index'));
  return { path, git, host, withCommit: (tree, message) => checkOut(repo, sha, join(dir, randomUUID()), { tree, message }) };
}

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

export class ScratchTrees {
  private inUse = 0;
  private readonly waiting: (() => void)[] = [];
  private swept: Promise<void> | null = null;

  /** `root` is this computer's own folder for them; `running` is asked whether a process still is (tests pass one). */
  constructor(private readonly root: string, private readonly running: (pid: number) => boolean = isRunning) {}

  private async turn(): Promise<() => void> {
    if (this.inUse >= SCRATCH_AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    else this.inUse += 1;
    return () => {
      const next = this.waiting.shift();
      if (next) next();
      else this.inUse -= 1;
    };
  }

  /** Removes copies whose maker is gone. Anything else in the folder is left alone. */
  sweep(): Promise<void> {
    return (this.swept ??= (async () => {
      const names = await readdir(this.root).catch(() => [] as string[]);
      const gone = names.filter((name) => {
        const pid = NAME.exec(name)?.[1];
        return pid !== undefined && Number(pid) !== process.pid && !this.running(Number(pid));
      });
      await Promise.all(gone.map((name) => rm(join(this.root, name), { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)));
    })());
  }

  /** `work` in a copy of the repository at `repo` with commit `sha` checked out and no branch; the copy goes after it. */
  async at<T>(repo: string, sha: string, work: (tree: ScratchTree) => Promise<T>): Promise<T> {
    await this.sweep();
    const done = await this.turn();
    const dir = join(this.root, `version-${process.pid}-${randomUUID()}`);
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      return await work(await checkOut(repo, sha, dir));
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
      done();
    }
  }
}
