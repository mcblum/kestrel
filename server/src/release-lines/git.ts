// Git for release lines (release-lines-plan.md, B.2), through the git CLI in the project's checkout: the host's branches
// and tags as the last fetch left them (Kestrel's own `refs/kestrel/…`), a file at a commit, and the develop branch. Every call has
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

/** git in `cwd`, each call bounded by `timeoutMs`; `env` is added to every call's environment. */
export function repoGit(cwd: string, timeoutMs = GIT_TIMEOUT_MS, env: Readonly<Record<string, string>> = {}): RepoGit {
  return (args, opts = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn('git', [...args], { cwd, env: { ...gitEnv(), ...env }, timeout: timeoutMs, stdio: ['pipe', 'pipe', 'pipe'] });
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
 * Kestrel's own copy of the host's tags. The checkout's `refs/tags/` also holds tags never published, ones the host has
 * deleted since and ones it has at another commit, so no release is judged by those, and Kestrel never writes them.
 */
export const HOST_TAGS = 'refs/kestrel/tags/';

/** Kestrel's ref for a host tag, as its last fetch left it. */
export const hostTagRef = (tag: string): string => `${HOST_TAGS}${tag}`;

/**
 * Brings Kestrel's copy of the host's branches and tags up to date. Answers null, or why it could not (the reads
 * then use the last fetch). The refspecs cover every branch and tag and only Kestrel's refs, so `--prune` drops exactly
 * what the host deleted, and `--no-tags` leaves the checkout's own tags alone; the empty `--refmap` keeps git from also moving the checkout's configured tracking refs.
 */
export async function fetchOrigin(git: RepoGit): Promise<string | null> {
  try {
    await git(['fetch', '--quiet', '--prune', '--no-tags', '--no-recurse-submodules', '--refmap=', 'origin', `+refs/heads/*:${HOST_REFS}*`, `+refs/tags/*:${HOST_TAGS}*`]);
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

const lines = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter(Boolean);

/** Hosting services that publish `https://` and `git@` addresses of one repository under the same owner and name. */
const PAIRED_HOSTS: ReadonlySet<string> = new Set(['github.com', 'gitlab.com', 'bitbucket.org']);

/**
 * Whether two addresses are one repository. Only the same address is, but for the usual pair on a service known to
 * serve both from one place: `https://` to read and `git@` to push. On any other host the two can be different
 * repositories (an SSH path is a folder there, a web path is whatever the server maps it to), and so can two addresses
 * that differ in a port, a login, a leading slash or the case of a path.
 */
export function sameRepository(a: string, b: string): boolean {
  if (a === b) return true;
  const named = (host: string, path: string): string | null => (PAIRED_HOSTS.has(host) && !path.startsWith('/') ? `${host}/${path.replace(/\.git$/, '')}` : null);
  const web = (address: string): string | null => {
    const at = /^https:\/\/([^/:@?#]+)\/([^?#]+)$/.exec(address);
    return at && named(at[1]!, at[2]!);
  };
  const ssh = (address: string): string | null => {
    const at = /^ssh:\/\/git@([^/:@]+)\/(.+)$/.exec(address) ?? /^git@([^/:@]+):(.+)$/.exec(address);
    return at && named(at[1]!, at[2]!);
  };
  const pair = (read: string, push: string): boolean => web(read) !== null && web(read) === ssh(push);
  return pair(a, b) || pair(b, a);
}

/** The part of a configuration key a person names: `x.y` of `remote.x.y.url`. */
const configured = (key: string): string => key.slice(key.indexOf('.') + 1, key.lastIndexOf('.'));

/**
 * Refuses an address Git would take for the name of a remote: it looks a word up among the project's remotes before it
 * reads it as an address, and a remote may be named like a path or a whole URL. Git is asked what the address comes to
 * as well, which also covers remotes kept in the old `.git/remotes` files.
 */
async function refuseRemoteName(git: RepoGit, address: string): Promise<void> {
  const remotes = (await git(['config', '--null', '--name-only', '--get-regexp', '^remote\\.'], { allowFail: true })).split('\0').filter(Boolean);
  const named = remotes.some((key) => configured(key) === address) || (await git(['ls-remote', '--get-url', address])).trim() !== address;
  if (named) throw new Refused('Git would read origin\'s address as the name of another remote or address, so Kestrel cannot tell where a push would go. Rename that remote, or give origin its full address (git remote set-url origin …).');
}

/**
 * The one address Kestrel publishes to (a release tag, a new line's branch): where `git push origin` goes, which can be
 * another address than the one fetched from, or several. Refused unless it is one, and the same repository the branches
 * were read from, since everything the person was shown and confirmed came from there. Every look at the host and the
 * push itself then name this address, so none of them can mean another repository. An address the push would still
 * rewrite is refused too: the checks and the push would go to different places.
 */
export async function publishTo(git: RepoGit): Promise<string> {
  const [from] = lines(await git(['remote', 'get-url', '--all', 'origin']));
  const to = lines(await git(['remote', 'get-url', '--push', '--all', 'origin']));
  if (to.length !== 1) throw new Refused(`This project's origin pushes to ${to.length} addresses, so Kestrel cannot publish to exactly the one you confirmed. Keep one push address for origin (git remote set-url --push origin …).`);
  const [address] = to as [string];
  if (from === undefined || !sameRepository(from, address)) throw new Refused('This project\'s origin pushes to another repository, or another address, than the one it fetches from, so what you confirmed may not be what is there. Make the two the same (git remote set-url --push origin …).');
  await refuseRemoteName(git, address);
  const rewrites = (await git(['config', '--null', '--get-regexp', '^url\\..*\\.(pushinsteadof|insteadof)$'], { allowFail: true })).split('\0').filter(Boolean);
  const rewritten = rewrites.some((entry) => {
    const [key, prefix] = [entry.slice(0, entry.indexOf('\n')), entry.slice(entry.indexOf('\n') + 1)];
    return address.startsWith(prefix) && configured(key) !== prefix;
  });
  if (rewritten) throw new Refused('Git\'s url…insteadOf settings rewrite this project\'s push address more than once, so Kestrel cannot tell where a push would go. Set origin\'s push address to the final one.');
  return address;
}

/** The commit a tag names on the host at `address`, and the branch's there; null where it has none. Throws when it does not answer. */
export async function onHost(git: RepoGit, address: string, tag: string, branch: string): Promise<{ tag: string | null; branch: string | null }> {
  const ref = `refs/tags/${tag}`;
  const refs = new Map(lines(await git(['ls-remote', address, ref, `${ref}^{}`, `refs/heads/${branch}`])).map((l) => {
    const [sha, name] = l.split('\t');
    return [name!, sha!] as const;
  }));
  // An annotated tag's own object is listed first and the commit it names as `^{}`.
  return { tag: refs.get(`${ref}^{}`) ?? refs.get(ref) ?? null, branch: refs.get(`refs/heads/${branch}`) ?? null };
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
