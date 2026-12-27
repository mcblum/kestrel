// A branch names the remote tip by default, even after a history rewrite. Only the
// remote-tracking ref moves. Record the fetched commit as both HEAD and the diff base.
import { Refused } from '@kestrel/agent-contract/core';
import { AUTOMATIC, DEFAULT_REMOTE, missingBaseNotice, type GitDefaults } from '@kestrel/git-defaults';
import { execFile } from 'node:child_process';
import { currentBranch, git, isAncestor, type WorktreeStart } from './git.ts';
import { defaultBranchOf } from './start-base/check.ts';

/** How long a fetch may take before the session starts from the local base anyway. */
export const BASE_FETCH_TIMEOUT_MS = 5_000;
const MAX_REASON_CHARS = 200;
const FETCH_OUTPUT_BYTES = 1024 * 1024;

/** Runs `git <args>` in `repo`; rejects with the error (carrying `stderr`) when git fails or is past `timeoutMs`. */
export type FetchRunner = (repo: string, args: readonly string[], timeoutMs: number) => Promise<void>;

export interface BaseNotice {
  text: string;
  level: 'info' | 'warning';
}

/** Where a new worktree starts: `start` when a specific commit was resolved (else the checkout's HEAD, as before), and what to tell the user. */
export interface FreshStart {
  fetched?: true;
  start?: WorktreeStart;
  notice: BaseNotice | null;
}

export interface BaseRefreshOptions {
  /** Whether to fetch before creating worktrees (Settings → Git). Never throws. */
  enabled: () => Promise<boolean>;
  fetch?: FetchRunner;
  timeoutMs?: number;
}

interface Upstream {
  branch: string;
  remote: string;
  /** The branch on the remote, `refs/heads/…`. */
  merge: string;
  /** The remote-tracking ref it is fetched into, `refs/remotes/…`. */
  tracking: string;
}

const AS_TODAY: FreshStart = { notice: null };

// No prompt can hang a fetch or pop up: no terminal prompt, no askpass program (an empty
// GIT_ASKPASS turns off core.askPass and SSH_ASKPASS too), no ssh askpass, no credential manager UI.
// startFromDefault recognizes Git's missing-remote-ref diagnostic in the C locale.
const FETCH_ENV = { LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GCM_INTERACTIVE: 'never', GIT_OPTIONAL_LOCKS: '0' };

/** git with an argument list (no shell), killed at the time limit. */
export const runGitFetch: FetchRunner = (repo, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    const options = { cwd: repo, env: { ...process.env, ...FETCH_ENV }, timeout: timeoutMs, killSignal: 'SIGKILL' as const, maxBuffer: FETCH_OUTPUT_BYTES };
    execFile('git', [...args], options, (error, _stdout, stderr) => (error ? reject(Object.assign(error, { stderr })) : resolve()));
  });

/** The fetch of one branch: forced into its remote-tracking ref, as the default refspec does; no tags, no FETCH_HEAD, no submodules. */
export const fetchArgs = (up: Pick<Upstream, 'remote' | 'merge' | 'tracking'>): string[] => ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', up.remote, `+${up.merge}:${up.tracking}`];

/** A URL's user and password never reach a notice or a log. Pure. */
export const withoutCredentials = (text: string): string => text.replace(/(\w+:\/\/)[^/@\s]+@/g, '$1');

const secondsOf = (ms: number): string => `${Math.round(ms / 100) / 10} seconds`;

/** Why a fetch failed, in one line a person can act on. Pure. */
export function fetchFailure(error: unknown, timeoutMs: number): string {
  const e = error as { killed?: boolean; signal?: string | null; stderr?: string; message?: string };
  if (e.killed || e.signal) return `no answer within ${secondsOf(timeoutMs)}`;
  const lines = (e.stderr ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  const line = lines.find((l) => /^(fatal|error):/i.test(l)) ?? lines[0] ?? e.message ?? String(error);
  return withoutCredentials(line.replace(/^(fatal|error):\s*/i, '')).slice(0, MAX_REASON_CHARS);
}

export const fetchFailedNotice = (up: Pick<Upstream, 'remote' | 'branch'>, reason: string): string => `Could not check ${up.remote} for newer ${up.branch}: ${reason}. Started from the local ${up.branch}.`;

export const defaultStartNotice = (branch: string): string => `Started from the latest ${branch}.`;

export const newerNotice = (branch: string, count: number): string => `Started from the latest ${branch} (${count} ${count === 1 ? 'commit' : 'commits'} newer than the local one).`;

/** The checkout's branch and the remote branch it tracks; null when detached, or with no upstream on a remote. */
async function upstreamOf(repo: string, fallbackRemote: string): Promise<Upstream | null> {
  const branch = await currentBranch(repo);
  if (!branch) return null;
  const ask = (args: string[]) => git(repo, args, { allowFail: true }).then((out) => out.trim());
  const [remote, merge, tracking] = await Promise.all([
    ask(['config', '--get', `branch.${branch}.remote`]),
    ask(['config', '--get', `branch.${branch}.merge`]),
    ask(['rev-parse', '--symbolic-full-name', `${branch}@{upstream}`]),
  ]);
  // A checkout need not have a tracking configuration (for example after a local branch was created manually).
  if (!remote && !merge) {
    const fallback = namedBranch(branch, fallbackRemote);
    return await commitOf(repo, fallback.tracking) ? fallback : null;
  }
  // '.' is a local branch, not a remote; a name starting with '-' would read as an option.
  if (!remote || remote === '.' || remote.startsWith('-')) return null;
  if (!merge.startsWith('refs/heads/')) return null;
  if (!tracking) return { ...namedBranch(merge.slice('refs/heads/'.length), remote), branch };
  if (!tracking.startsWith('refs/remotes/')) return null;
  return { branch, remote, merge, tracking };
}

const commitOf = (repo: string, ref: string): Promise<string> => git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true }).then((out) => out.trim());

/** Whether the repository has any remote, so that a branch of it could be pushed. Throws when git cannot say: that is no "none". */
export const hasRemotes = async (repo: string): Promise<boolean> => (await git(repo, ['remote'])).trim() !== '';

/** Why a local base branch does not do where there is a remote. */
export const baseNotFetched = (branch: string, remote: string): string =>
  `Run git fetch ${remote} ${branch}:refs/remotes/${remote}/${branch} in the project’s folder, then try again. Kestrel does not know what ${remote} has on ${branch}, and the local ${branch} may hold commits that were never pushed. If ${remote} has no ${branch} yet, push it first.`;

function namedBranch(branch: string, remote: string): Upstream {
  return { branch, remote, merge: `refs/heads/${branch}`, tracking: `refs/remotes/${remote}/${branch}` };
}

async function fetchedStart(repo: string, up: Upstream, local: string, tip: string, current: boolean): Promise<FreshStart> {
  const start = { head: tip, base: tip, baseRef: up.branch };
  if (local && local !== tip && !(await isAncestor(repo, local, tip))) {
    const remoteBranch = up.tracking.slice('refs/remotes/'.length);
    return { fetched: true, start, notice: { text: `Started from ${remoteBranch}. Local commits on ${up.branch} that aren't on the remote remain in your checkout only.`, level: 'warning' } };
  }
  if (current && local === tip) return { fetched: true, start, notice: null };
  if (current && local) {
    const count = Number((await git(repo, ['rev-list', '--count', `${local}..${tip}`], { allowFail: true })).trim());
    return { fetched: true, start, notice: { text: newerNotice(up.branch, count), level: 'info' } };
  }
  return { fetched: true, start, notice: { text: defaultStartNotice(up.branch), level: 'info' } };
}

export class BaseRefresh {
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private readonly fetchedListeners = new Set<(repo: string) => void>();
  private readonly run: FetchRunner;
  private readonly timeoutMs: number;

  constructor(private readonly opts: BaseRefreshOptions) {
    this.run = opts.fetch ?? runGitFetch;
    this.timeoutMs = opts.timeoutMs ?? BASE_FETCH_TIMEOUT_MS;
  }

  /** Told when a fetch of a repository's base worked: what was read at the base before may have changed (agent-book/notes.ts). */
  onFetched(listener: (repo: string) => void): () => void {
    this.fetchedListeners.add(listener);
    return () => this.fetchedListeners.delete(listener);
  }

  /** Local-only check. A clean branch with no unique commits can fetch while the title is generated. */
  async canDefer(repo: string, defaults: GitDefaults, useDefault: boolean): Promise<boolean> {
    const current = await currentBranch(repo);
    const branch = useDefault ? defaults.baseBranch || (await defaultBranchOf(repo, defaults))?.name : current;
    if (!branch) return true;
    const local = await commitOf(repo, `refs/heads/${branch}`);
    const up = useDefault ? namedBranch(branch, defaults.remote || DEFAULT_REMOTE) : await upstreamOf(repo, defaults.remote || DEFAULT_REMOTE);
    const known = up && await commitOf(repo, up.tracking);
    // A preset branch unknown here must be verified before consuming the draft.
    if (!local) return Boolean(known);
    if (branch === current && await git(repo, ['status', '--porcelain', '-z', '--untracked-files=normal', '--ignore-submodules=all'])) return false;
    if (!up) return true;
    return known ? local === known || await isAncestor(repo, local, known) : !(await this.opts.enabled());
  }

  /** Where a new worktree in `repo` starts. Never throws and never refuses: anything wrong starts from the local base. */
  async startFor(repo: string, defaults: GitDefaults = AUTOMATIC): Promise<FreshStart> {
    try {
      if (!(await this.opts.enabled())) return AS_TODAY;
      const up = await upstreamOf(repo, defaults.remote || DEFAULT_REMOTE);
      if (!up) return AS_TODAY;
      const failure = await this.fetchOnce(repo, up);
      if (failure) return { notice: { text: fetchFailedNotice(up, failure), level: 'warning' } };
      const [local, tip] = await Promise.all([commitOf(repo, `refs/heads/${up.branch}`), commitOf(repo, up.tracking)]);
      return tip ? await fetchedStart(repo, up, local, tip, true) : AS_TODAY;
    } catch (error) {
      console.error('[kestrel] could not check for a newer base; starting from the local one', error);
      return AS_TODAY;
    }
  }

  /** Resolve a preset, an explicit branch or the project's default, regardless of the checkout. */
  async startFromDefault(repo: string, defaults: GitDefaults = AUTOMATIC): Promise<FreshStart> {
    try {
      const remote = defaults.remote || DEFAULT_REMOTE;
      const hasRemote = (await git(repo, ['config', '--get', `remote.${remote}.url`], { allowFail: true })).trim() !== '';
      const enabled = hasRemote && (await this.opts.enabled());
      // An explicit branch may never have been fetched here. Fetch before checking for local refs.
      const branch = defaults.baseBranch || (await defaultBranchOf(repo, defaults))?.name;
      if (!branch) return AS_TODAY;
      const up = namedBranch(branch, remote);
      const failure = enabled ? await this.fetchOnce(repo, up) : null;
      const [local, tracked] = await Promise.all([commitOf(repo, `refs/heads/${branch}`), commitOf(repo, up.tracking)]);
      if (enabled && !failure && tracked) return await fetchedStart(repo, up, local, tracked, false);
      const tip = local || tracked;
      if (!tip) return { notice: { text: missingBaseNotice(branch, remote), level: 'warning' } };
      if (local && !tracked && failure?.includes("couldn't find remote ref")) return { start: { head: local, base: local, baseRef: branch }, notice: null };
      const source = local ? `the local ${branch}` : `the last known ${remote}/${branch}`;
      const text = failure ? `Could not check ${remote} for newer ${branch}: ${failure}. Started from ${source}.` : `Started from ${source}.`;
      return { start: { head: tip, base: tip, baseRef: branch }, notice: { text, level: failure ? 'warning' : 'info' } };
    } catch (error) {
      console.error('[kestrel] could not find the default branch; starting from the checkout', error);
      return AS_TODAY;
    }
  }

  /**
   * The start of work that may hold nothing but the base, for its branch is pushed: refused where there is no such commit,
   * never the checkout's HEAD. Where there is a remote, only what it has or was last known to have will do: the local
   * branch may hold commits that were never pushed. It is the base only of a repository with no remote at all.
   */
  async startOnBase(repo: string, defaults: GitDefaults = AUTOMATIC): Promise<FreshStart & { start: WorktreeStart }> {
    const { start, notice, fetched } = await this.startFromDefault(repo, defaults);
    if (!start) throw new Refused(`This work starts from the project’s base branch, ${defaults.baseBranch ? `and ${defaults.baseBranch} could not be found` : 'and Kestrel could not find one'}. Check the base branch in the project’s settings, and that this computer can fetch it.`);
    if (fetched) return { fetched, start, notice };
    const remote = defaults.remote || DEFAULT_REMOTE;
    const known = start.baseRef ? await commitOf(repo, namedBranch(start.baseRef, remote).tracking) : '';
    if (!known && (await hasRemotes(repo))) throw new Refused(baseNotFetched(start.baseRef ?? 'the base branch', remote));
    if (!known || known === start.head) return { start, notice };
    return { start: { ...start, head: known, base: known }, notice: { text: `Started from the last known ${remote}/${start.baseRef}, not the local ${start.baseRef}.`, level: 'warning' } };
  }

  /** Share concurrent fetches only. A push between successive starts must be visible immediately. */
  private fetchOnce(repo: string, up: Upstream): Promise<string | null> {
    const key = `${repo}\0${up.tracking}`;
    const held = this.inFlight.get(key);
    if (held) return held;
    const result = this.fetchWithin(repo, up).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, result);
    void result.then((failure) => {
      if (failure !== null) return;
      for (const listener of this.fetchedListeners) listener(repo);
    });
    return result;
  }

  /** Null when the fetch worked, else why not. Gives up at the time limit even if the runner does not. */
  private async fetchWithin(repo: string, up: Upstream): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve(`no answer within ${secondsOf(this.timeoutMs)}`), this.timeoutMs);
    });
    const fetched = this.run(repo, fetchArgs(up), this.timeoutMs).then(
      () => null,
      (error: unknown) => fetchFailure(error, this.timeoutMs),
    );
    try {
      return await Promise.race([fetched, late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
