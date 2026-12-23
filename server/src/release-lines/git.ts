// Git for release lines (release-lines-plan.md, B.2), through the git CLI in the project's checkout: the host's branches
// as the last fetch left them (Kestrel's own `refs/kestrel/origin/…`), a file at a commit, tags, and the develop branch. Every call has
// a time limit and runs with no terminal prompt. Reads never change the checkout.
import { spawn } from 'node:child_process';
import { Refused } from '@kestrel/agent-contract/core';
import { gitEnv } from '../git.ts';

/** One git command in the repository: its output, or a `Refused` naming the command and git's reason. */
export type RepoGit = (args: readonly string[], opts?: { input?: string; allowFail?: boolean }) => Promise<string>;

export const GIT_TIMEOUT_MS = 60_000;
/** The most output one read takes in; a repository with more is read in part, never all at once. */
const OUTPUT_MAX = 64 * 1024 * 1024;

const subcommand = (args: readonly string[]): string => {
  let at = 0;
  while (args[at] === '-c') at += 2;
  return args[at] ?? 'git';
};

/** git in `cwd`, each call bounded by `timeoutMs`. */
export function repoGit(cwd: string, timeoutMs = GIT_TIMEOUT_MS): RepoGit {
  return (args, opts = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn('git', [...args], { cwd, env: gitEnv(), timeout: timeoutMs, stdio: ['pipe', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let size = 0;
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size <= OUTPUT_MAX) out.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
      child.on('error', (error) => (opts.allowFail ? resolve('') : reject(new Refused(`git ${subcommand(args)} could not run in ${cwd}: ${error.message}`))));
      child.on('close', (code, signal) => {
        if (code === 0) return resolve(Buffer.concat(out).toString('utf8'));
        if (opts.allowFail) return resolve('');
        const why = signal ? `stopped after ${Math.round(timeoutMs / 1000)} seconds` : Buffer.concat(err).toString('utf8').trim() || `exit ${code}`;
        reject(new Refused(`git ${subcommand(args)} failed in ${cwd}: ${why}`));
      });
      child.stdin.on('error', () => undefined);
      child.stdin.end(opts.input ?? '');
    });
}

/**
 * Kestrel's own copy of the host's branches. `refs/remotes/origin/` belongs to the checkout's fetch configuration, which
 * may leave branches out or keep other refs there (pull requests under `origin/pr/`), so Kestrel never writes or prunes it.
 */
const HOST_REFS = 'refs/kestrel/origin/';

/** Kestrel's ref for a host branch, as its last fetch left it. */
export const remoteRef = (branch: string): string => `${HOST_REFS}${branch}`;

/**
 * Brings Kestrel's copy of the host's branches, and the tags, up to date. Answers null, or why it could not (the reads
 * then use the last fetch). The refspec covers every branch and only Kestrel's refs, so `--prune` drops exactly the
 * branches the host deleted; the empty `--refmap` keeps git from also moving the checkout's configured tracking refs.
 */
export async function fetchOrigin(git: RepoGit): Promise<string | null> {
  try {
    await git(['fetch', '--quiet', '--prune', '--tags', '--no-recurse-submodules', '--refmap=', 'origin', `+refs/heads/*:${HOST_REFS}*`]);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * For reads that only show the lines: the host's branches now, or as the last fetch left them when the host does not
 * answer. Refused, with why, when there was no earlier fetch either, rather than saying the host has no branches.
 */
export async function fetchOriginOrLast(git: RepoGit): Promise<void> {
  const unfetched = await fetchOrigin(git);
  if (unfetched && !(await remoteBranches(git)).length) throw new Refused(`Kestrel could not fetch the project's origin, and has no earlier copy of its branches to show. Try again when the host answers: ${unfetched}`);
}

/**
 * Brings the host's branches up to date before Kestrel acts on them (starts a line, backports, cuts): refused, with why,
 * when the fetch fails, because the refs it would read are then the last fetch's, which the host may have
 * since moved, rewound or deleted. Reads that only show the lines use fetchOriginOrLast.
 */
export async function fetchOriginOrRefuse(git: RepoGit, doing: string): Promise<void> {
  const unfetched = await fetchOrigin(git);
  if (unfetched) throw new Refused(`Kestrel could not fetch the project's origin, so it does not ${doing} from branches it cannot see as they are now. Nothing was changed. Try again when the host answers: ${unfetched}`);
}

/** The host's branches, as the last fetch left them. */
export async function remoteBranches(git: RepoGit): Promise<string[]> {
  const out = await git(['for-each-ref', '--format=%(refname)', HOST_REFS]);
  return out.split('\n').filter(Boolean).map((ref) => ref.slice(HOST_REFS.length));
}

/** The commit a ref names, or null when there is none. */
export async function commitOf(git: RepoGit, ref: string): Promise<string | null> {
  const out = (await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true })).trim();
  return out || null;
}

/** The host's default branch, as the clone recorded it (`origin/HEAD`), or null. */
export async function originDefaultBranch(git: RepoGit): Promise<string | null> {
  const out = (await git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], { allowFail: true })).trim();
  return out.startsWith('refs/remotes/origin/') ? out.slice('refs/remotes/origin/'.length) || null : null;
}

/**
 * The develop branch (release-lines-plan.md, B.2): the configured one, else the project's base branch (Git defaults),
 * else the host's default. Refused when none is known.
 */
export async function developBranchOf(git: RepoGit, configured: string, baseBranch: string): Promise<string> {
  const branch = configured || baseBranch || (await originDefaultBranch(git));
  if (!branch) throw new Refused('Kestrel cannot tell which branch is the develop branch. Set it in the project\'s release-line settings.');
  return branch;
}

/** A file's text at a commit, or null when the commit has no such file. */
export async function fileAt(git: RepoGit, ref: string, path: string): Promise<string | null> {
  const type = (await git(['cat-file', '-t', `${ref}:${path}`], { allowFail: true })).trim();
  if (type !== 'blob') return null;
  return git(['show', `${ref}:${path}`]);
}

/** Whether `commit` is in the history of `ref`. */
export async function isInHistory(git: RepoGit, commit: string, ref: string): Promise<boolean> {
  try {
    await git(['merge-base', '--is-ancestor', commit, ref]);
    return true;
  } catch {
    return false;
  }
}
