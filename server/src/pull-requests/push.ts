// Pushing a workflow's branch, so that a check that refuses it is told apart from every other failure, and is never
// skipped but for the one commit and the one hook the user chose to let past (docs/designs/pr-autopilot.md, "The workflow
// repairs itself"). Never a force-push: a branch somebody else moved is refused by the host, and that is the answer.
import { writeWhenFree } from '../repository/git-config.ts';
import { CheckRefused, NotAllowed, outputOf, Passing, tellingLine, type HookPrint } from './step-failure.ts';
import type { RepoCommand } from './types.ts';

/** The user's one-time choice: this commit, past this hook as it was when it refused. */
export interface SkipOnce {
  commit: string;
  hook: HookPrint;
}

export interface PushOptions {
  /** The step is being tried again: what is already on the host is not pushed again. */
  again?: boolean;
  /** The hook that refused before. Changed or gone since, nothing is pushed: that would be skipping it. */
  guard?: HookPrint;
  skip?: SkipOnce;
  /** Asked right before git pushes, after everything that is read first: `NotAllowed` is thrown once it says no. */
  allowed?: () => Promise<boolean>;
}

/**
 * Throws `NotAllowed` once `allowed` says no. Asked before a step that reaches the host, and again as its command starts
 * (`CommandRunner`'s `before`): the command may have waited for its turn, and it may have been cancelled meanwhile.
 */
export async function assertAllowed(allowed: PushOptions['allowed']): Promise<void> {
  if (allowed && !(await allowed())) throw new NotAllowed('That is not allowed any more.');
}

const SHA = /^[0-9a-f]{40,64}$/i;

/** The full id of the branch's commit here; throws when the branch is gone. Independent of what is checked out. */
export async function branchHead(command: RepoCommand, branch: string): Promise<string> {
  const sha = await command('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]).catch(() => '');
  if (!SHA.test(sha)) throw new Error(`The branch ${branch} is no longer in this repository.`);
  return sha;
}

/** The commit `branch` has on origin (or at `where`); null when it is not there. */
export async function remoteHead(command: RepoCommand, branch: string, where = 'origin'): Promise<string | null> {
  const out = await command('git', ['ls-remote', where, `refs/heads/${branch}`]);
  const sha = out.split(/\s/)[0] ?? '';
  return SHA.test(sha) ? sha : null;
}

/**
 * Whether every place `git push origin` sends to has `commit` on the branch already. `remote.origin.pushurl` can name
 * other repositories than the one git fetches from, so each is asked; one that cannot be read has not been seen to have it.
 */
async function pushedAlready(command: RepoCommand, branch: string, commit: string): Promise<boolean> {
  const urls = async (...which: string[]) => (await command('git', ['remote', 'get-url', '--all', ...which, 'origin']).catch(() => '')).split('\n').filter(Boolean);
  const [from, to] = [await urls(), await urls('--push')];
  // By its name where it can be, so that what is configured for the remote itself holds.
  const places = to.every((url) => url === from[0]) ? ['origin'] : to;
  for (const place of places) if ((await remoteHead(command, branch, place).catch(() => null)) !== commit) return false;
  return true;
}

/** What makes `branch` track its own name on origin. */
const trackingOf = (branch: string) => [[`branch.${branch}.remote`, 'origin'], [`branch.${branch}.merge`, `refs/heads/${branch}`]] as const;

/** What every branch tracks, as the config says it: each setting's last value. */
async function trackingNow(command: RepoCommand): Promise<Map<string, string>> {
  const lines = (await command('git', ['config', '--get-regexp', '^branch\\..*\\.(remote|merge)$']).catch(() => '')).split('\n');
  return new Map(lines.map((line) => [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' ') + 1)]));
}

/**
 * `branch` tracks its own name on origin, as `git push --set-upstream` leaves it. git does that only for a branch it is
 * given by name, never for a commit; and while another process holds the config's lock it pushes, exits 0 and tracks nothing. The
 * commit is on the host by then, so this fails nothing: what cannot be written yet is written later. The push is not made
 * again for it, which would run the hooks and reach the host once more. The commands' output is in English (github.ts).
 */
async function track(command: RepoCommand, branch: string): Promise<void> {
  const before = await trackingNow(command);
  const missing = (now: ReadonlyMap<string, string>) => trackingOf(branch).filter(([key, value]) => now.get(key) !== value);
  if (missing(before).length === 0) return;
  const cwd = await command('git', ['rev-parse', '--show-toplevel']).catch(() => '');
  if (!cwd) return;
  await writeWhenFree(cwd, `tracking:${branch}`, `record what ${branch} tracks`, async () => {
    const now = await trackingNow(command);
    const left = missing(now);
    // Later it may track something else, by somebody's choice, or be gone: that stays as it is.
    if (left.some(([key]) => (now.get(key) ?? '') !== (before.get(key) ?? '')) || !(await branchHead(command, branch).catch(() => ''))) return;
    for (const [key, value] of left) await command('git', ['config', '--replace-all', key, value]);
  });
}

/** The pre-push hook git runs here, by its place and content (`core.hooksPath` included); null when there is none. */
export async function prePushHook(command: RepoCommand): Promise<HookPrint | null> {
  const path = await command('git', ['rev-parse', '--git-path', 'hooks/pre-push']).catch(() => '');
  if (!path) return null;
  const hash = await command('git', ['hash-object', '--no-filters', '--', path]).catch(() => '');
  return SHA.test(hash) ? { path, hash } : null;
}

const sameHook = (a: HookPrint | null | undefined, b: HookPrint | null | undefined): boolean => !!a && !!b && a.path === b.path && a.hash === b.hash;

const FAILED_REFS = 'error: failed to push some refs to';

/**
 * Who refused a failed push. The host answers per branch (" ! [rejected] …", " ! [remote rejected] …") right before git's
 * last line; a hook that refuses leaves only that line after its own output, with exit 1. Pure.
 */
export function pushRefusal(error: unknown, hasHook: boolean): { by: 'hook' | 'host'; output: string } | null {
  const { code, killed, stderr } = (error ?? {}) as { code?: unknown; killed?: unknown; stderr?: unknown };
  if (code !== 1 || killed === true || typeof stderr !== 'string') return null;
  const lines = stderr.split('\n');
  const end = lines.findLastIndex((line) => line.startsWith(FAILED_REFS));
  if (end < 0) return null;
  const answer = lines.slice(0, end).findLast((line) => line.trim()) ?? '';
  if (/^ ! \[remote rejected\]/.test(answer)) return /cannot lock ref|failed to update ref/i.test(answer) ? null : { by: 'host', output: outputOf(error) };
  if (/^ ! \[/.test(answer)) return null;
  return hasHook ? { by: 'hook', output: outputOf(error).split('\n').filter((line) => !line.startsWith(FAILED_REFS)).join('\n') } : null;
}

/** Pushes `branch` to origin. Throws `CheckRefused` when a check refused it, else what git said. */
export async function pushBranch(command: RepoCommand, branch: string, options: PushOptions = {}): Promise<void> {
  const ref = `refs/heads/${branch}`;
  if (options.again && (await pushedAlready(command, branch, await branchHead(command, branch)))) return;
  if (options.guard || options.skip) {
    const commit = await branchHead(command, branch);
    const hook = await prePushHook(command);
    if (options.skip && options.skip.commit === commit && sameHook(options.skip.hook, hook)) {
      // The commit itself, not the branch: what is pushed past the hook is exactly what the user was asked about.
      // No tags with it either (`push.followTags`): the hook would have seen those too, and nobody was asked about them.
      await push(command, branch, ['push', '--no-verify', '--no-follow-tags', 'origin', `${commit}:${ref}`], options.allowed);
      await track(command, branch);
      return;
    }
    if (options.guard && !sameHook(options.guard, hook)) {
      throw new CheckRefused('The pre-push hook was changed or removed after it refused this push, so nothing was pushed.', { by: 'hook', commit }, '', true);
    }
  }
  // --set-upstream, so a later plain `git push` or `git pull` in the worktree (and gh's own lookups) find it.
  await push(command, branch, ['push', '--set-upstream', 'origin', `${ref}:${ref}`], options.allowed);
  await track(command, branch);
}

async function push(command: RepoCommand, branch: string, args: string[], allowed: PushOptions['allowed']): Promise<void> {
  // Read before git runs: a refusal is about these, not about what the branch or the hook became meanwhile.
  const commit = await branchHead(command, branch).catch(() => '');
  const hook = await prePushHook(command);
  const before = () => assertAllowed(allowed);
  await before();
  try {
    await command('git', args, before);
  } catch (error) {
    // Only a push that git itself ended with exit 1 can be a refusal; anything else is told as it is.
    if ((error as { code?: unknown } | null)?.code !== 1) throw error;
    const hookNow = await prePushHook(command);
    const refused = pushRefusal(error, hook !== null || hookNow !== null);
    if (!refused) throw error;
    // With no such branch here git ends the same way, before any hook ran.
    if (!commit) throw error;
    const why = tellingLine(refused.output);
    if (refused.by === 'hook') {
      // Which hook refused, or which commit, is not known then: neither may be offered to be skipped.
      if (!hook || !sameHook(hook, hookNow)) {
        throw new CheckRefused('The pre-push hook was changed while it checked this push, so nothing was pushed.', { by: 'hook', commit, ...(hook ? { hook } : {}) }, refused.output, true);
      }
      if ((await branchHead(command, branch).catch(() => '')) !== commit) throw new Passing('The branch got new commits while it was being pushed, so it is pushed again.');
      throw new CheckRefused(`The pre-push hook refused the push: ${why}`, { by: 'hook', commit, hook }, refused.output);
    }
    throw new CheckRefused(`The host refused the push: ${why}`, { by: 'host', commit }, refused.output);
  }
}
