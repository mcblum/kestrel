// An approved proposal becomes a pull request against the knowledge base (design doc:
// docs/designs/knowledge.md, "A proposal is a pull request, written by Kestrel"). No agent writes
// the file: Kestrel renders it from the checked fields, so every proposal from every developer has
// the same shape, costs no tokens, and passes the check the index is built with.
//
// The work happens in a throwaway worktree cut from the fetched default branch, so the user's own
// checkout of the knowledge base is never touched, whatever it has checked out or uncommitted.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deleteBranch } from '../repository/git-branches.ts';
import { git } from '../repository/git-run.ts';
import { originUrl } from '../git.ts';
import { resolveProvider } from '../pull-requests/choose.ts';
import { publishPR } from '../pull-requests/create.ts';
import { execRunner, githubCommands } from '../pull-requests/github.ts';
import { gitlabCommands } from '../pull-requests/gitlab.ts';
import { sharedGlabSignIn } from '../pull-requests/glab.ts';
import type { BranchRequest, CommandRunner, HostCommands } from '../pull-requests/types.ts';
import { entryPath, proposalBranch } from '@kestrel/agent-contract/factories';
import { Refused } from '@kestrel/agent-contract/core';
import type { CheckedProposal } from './service.ts';

export interface ProposeOptions {
  /** A folder Kestrel owns, where the throwaway worktree is made. */
  workDir: string;
  /** The host's commands; chosen from the repository's remote when absent. */
  commands?: HostCommands;
  run?: CommandRunner;
}

const COMMANDS = { github: githubCommands, gitlab: gitlabCommands } as const;

/** How long the host is given to say which pull request an existing proposal branch has: the refusal never waits longer. */
const LOOKUP_TIMEOUT_MS = 15_000;

/**
 * The entry's branch is already on the remote: somebody proposed it before (this session, another one, another
 * person). Carries the branch and, when the host named one, its open pull request, so the card can close saying
 * where that request is rather than leaving its now-outdated text to be accepted later.
 */
export class AlreadyProposed extends Refused {
  constructor(readonly branch: string, readonly url: string | null) {
    super(
      url
        ? `This has been proposed already: ${url} (branch ${branch}) is open on the knowledge base. Add to that one, or propose again once it is merged or closed.`
        : `This has been proposed already: the branch ${branch} is on the knowledge base’s remote, but no open pull request from it was found. If its request was merged or closed, delete the branch, then propose again.`,
    );
  }
}

/** The open pull request from `branch`, or null when the host names none or cannot be asked in time. Never throws. */
async function openRequestOf(repo: string, branch: string, commands: HostCommands, run: CommandRunner = execRunner): Promise<string | null> {
  try {
    return await commands.openRequestUrl(async (bin, args) => (await run(bin, args, { cwd: repo, timeoutMs: LOOKUP_TIMEOUT_MS })).stdout.trim(), branch);
  } catch {
    return null;
  }
}

/**
 * Nobody can say whether the host made the request: its answer was lost. The pushed branch stays, since deleting it
 * would close a request the host is still making; a second yes finds the request, or opens it from that branch.
 */
export class MaybeProposed extends Refused {}

/** The host answered, and the answer was no. */
const REFUSED = /\bHTTP 4(?!08|29)\d\d\b|: 4(?!08|29)\d\d \{|\bGraphQL: /;
/** A no that does not say there is no request, or that is the host's own trouble. */
const NOT_A_REFUSAL = /already exists|something went wrong|time(?:d )?-?out/i;

/** Whether the failed create command certainly made no request: it never ran, or the host refused it. Unsure is false. */
function madeNothing(error: unknown): boolean {
  const { code, killed, stderr } = (error ?? {}) as { code?: unknown; killed?: unknown; stderr?: unknown };
  if (code === 'ENOENT') return true;
  return killed !== true && typeof code === 'number' && typeof stderr === 'string' && REFUSED.test(stderr) && !NOT_A_REFUSAL.test(stderr);
}

/**
 * Take back the branch this very try pushed for a request that was certainly not made, so it does not stand there without one. It goes
 * only while it is at the commit pushed from here. Never throws: left there, a second yes goes on from it.
 */
async function takeBack(repo: string, commit: string, branch: string): Promise<void> {
  try {
    if ((await remoteCommit(repo, branch)) !== commit) return;
    await git(repo, ['push', '--quiet', `--force-with-lease=refs/heads/${branch}:${commit}`, 'origin', `:refs/heads/${branch}`]);
  } catch {
    // Left as it is.
  }
}

/** The commit `branch` has on the remote; null when it is not there. Throws when the remote cannot be asked. */
async function remoteCommit(repo: string, branch: string): Promise<string | null> {
  return (await git(repo, ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`])).split(/\s/)[0] || null;
}

/**
 * Whether the branch at `commit` on the remote is this very proposal, pushed by an earlier try whose end is not known:
 * one commit on the default branch that writes the entry's file as the user was shown it, and nothing else. Throws when
 * git cannot fetch or read any of it: that says neither. False only for what was read and is something else.
 */
async function isThisProposal(repo: string, ref: string, branch: string, commit: string, checked: CheckedProposal): Promise<boolean> {
  await git(repo, ['fetch', '--quiet', 'origin', `refs/heads/${branch}`]);
  await git(repo, ['cat-file', '-e', `${commit}^{commit}`]);
  const file = entryPath(checked.id);
  // "<commit> <parent>": more commits, a merge or a history of its own is not what Kestrel pushes.
  const own = (await git(repo, ['rev-list', '--parents', `${ref}..${commit}`])).trim();
  if (own.split(/\s+/).length !== 2) return false;
  const changed = (await git(repo, ['diff-tree', '--no-commit-id', '--name-status', '--no-renames', '-r', commit])).trim();
  if (changed !== `A\t${file}` && changed !== `M\t${file}`) return false;
  return (await git(repo, ['show', `${commit}:${file}`])) === checked.text;
}

/** Every request from `branch`, within the lookup's time. Throws when the host cannot say. */
const requestsFrom = (repo: string, branch: string, commands: HostCommands, run: CommandRunner = execRunner): Promise<BranchRequest[]> =>
  commands.requestsOf(async (bin, args) => (await run(bin, args, { cwd: repo, timeoutMs: LOOKUP_TIMEOUT_MS })).stdout.trim(), branch);

/** The open request that is exactly what the user approved: this commit, into this base. */
const approvedIn = (requests: readonly BranchRequest[], commit: string, base: string): string | null =>
  requests.find((r) => r.open && r.headSha === commit && r.base === base)?.url ?? null;

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The throwaway worktrees this run of Kestrel is using. */
const inUse = new Set<string>();

/** Remove the throwaway worktrees a run that was stopped left behind: each holds its entry's branch, so the next try could not take it. */
async function clearLeftovers(repo: string, workDir: string): Promise<void> {
  const home = realpathSync(workDir);
  const listed = await git(repo, ['worktree', 'list', '--porcelain'], { allowFail: true });
  const trees = listed.split('\n').flatMap((line) => (line.startsWith('worktree ') ? [line.slice('worktree '.length)] : []));
  for (const tree of trees) {
    if (dirname(tree) !== home || inUse.has(tree)) continue;
    await git(repo, ['worktree', 'remove', '--force', tree], { allowFail: true });
  }
}

async function commandsFor(repo: string): Promise<HostCommands> {
  const choice = await resolveProvider(await originUrl(repo), sharedGlabSignIn);
  if (choice.kind === 'none') throw new Refused(`${choice.reason}, so no pull request can be opened for the knowledge base.`);
  return COMMANDS[choice.kind];
}

/** What the pull request says: what it adds or corrects, and why the session thought it worth keeping. */
export function proposalForm(checked: CheckedProposal, reason: string, base: string): { title: string; body: string; base: string; draft: false } {
  const what = checked.isUpdate ? 'Corrects' : 'Adds';
  const lines = [`${what} \`${entryPath(checked.id)}\`.`, '', checked.entry.summary, ...(reason ? ['', `Why: ${reason}`] : []), '', 'Proposed from a Kestrel session and approved there by the person who opened this. Check it as you would anything written down for everyone: is it true, is it in the right place, and is the owner right?'];
  return { title: `knowledge: ${checked.entry.title}`, body: lines.join('\n'), base, draft: false };
}

/** The request opened for a proposal, and what the user approved: only that commit, into that base, is ever merged. */
export interface OpenedProposal {
  url: string;
  commit: string;
  base: string;
}

/**
 * What an earlier try left on the remote at `there`: its open request, or null when none was ever made and one may be
 * opened from it. Throws `AlreadyProposed` for somebody else's branch or a request that is over, and `MaybeProposed`
 * when the remote or the host cannot say: the card is then answered again, never closed.
 */
async function leftBefore(repo: string, ref: string, base: string, branch: string, there: string, checked: CheckedProposal, commands: HostCommands, run?: CommandRunner): Promise<string | null> {
  let isOurs: boolean;
  let requests: BranchRequest[] = [];
  try {
    isOurs = await isThisProposal(repo, ref, branch, there, checked);
    if (isOurs) requests = await requestsFrom(repo, branch, commands, run);
  } catch (error) {
    throw new MaybeProposed(error instanceof Refused ? reasonOf(error) : commands.failureReason(error));
  }
  if (!isOurs) throw new AlreadyProposed(branch, await openRequestOf(repo, branch, commands, run));
  const open = approvedIn(requests, there, base);
  if (open) return open;
  if (requests.some((r) => r.headSha === there)) throw new AlreadyProposed(branch, requests.find((r) => r.open)?.url ?? null);
  return null;
}

/**
 * Open the pull request for a checked proposal. `ref` is the fetched default branch the entry was
 * checked against (`origin/main`). Throws a `Refused` with a reason a person can act on.
 */
export async function openProposal(repo: string, ref: string, checked: CheckedProposal, reason: string, opts: ProposeOptions): Promise<OpenedProposal> {
  if (!(await originUrl(repo))) throw new Refused('The knowledge base has no remote, so there is nowhere to open a pull request.');
  if (!ref.startsWith('origin/')) throw new Refused('The knowledge base’s remote has not been fetched yet. Try again in a moment.');
  const base = ref.slice('origin/'.length);
  const commands = opts.commands ?? (await commandsFor(repo));
  const branch = proposalBranch(checked.id);
  // One branch per entry: a second person proposing the same thing is sent to the first one's request.
  // Except this very proposal, left by a try that was cut off or whose answer was lost: that one is gone on with.
  const there = await remoteCommit(repo, branch);
  if (there) {
    const open = await leftBefore(repo, ref, base, branch, there, checked, commands, opts.run);
    if (open) return { url: open, commit: there, base };
  }
  mkdirSync(opts.workDir, { recursive: true });
  await clearLeftovers(repo, opts.workDir);
  const tree = realpathSync(mkdtempSync(join(opts.workDir, 'proposal-')));
  inUse.add(tree);
  try {
    // -f: a branch left behind by an attempt that failed is Kestrel's own, and is started again. It tracks nothing until it
    // is pushed, so that no config is written here.
    await git(repo, ['branch', '--no-track', '-f', branch, there ?? ref]);
    await git(repo, ['worktree', 'add', '--quiet', tree, branch]);
    if (!there) {
      const file = join(tree, entryPath(checked.id));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, checked.text);
      await git(tree, ['add', '--', entryPath(checked.id)]);
      await git(tree, ['commit', '--quiet', '-m', `knowledge: ${checked.entry.title}`]);
    }
    const commit = (await git(tree, ['rev-parse', 'HEAD'])).trim();
    let asked = false;
    const tracked: HostCommands = {
      ...commands,
      // A request already open from the branch counts only when it is the approved one, never by the branch's name.
      openRequestUrl: async (command, from) => approvedIn(await commands.requestsOf(command, from), commit, base),
      createCommand: (from, form) => {
        const command = commands.createCommand(from, form);
        asked = true;
        return command;
      },
    };
    try {
      const { url } = await publishPR(tree, branch, proposalForm(checked, reason, base), { commands: tracked, ...(opts.run ? { run: opts.run } : {}) });
      return { url, commit, base };
    } catch (error) {
      const made = approvedIn(await requestsFrom(repo, branch, commands, opts.run).catch(() => []), commit, base);
      if (made) return { url: made, commit, base };
      // Somebody else's proposal took the branch meanwhile.
      const now = await remoteCommit(repo, branch).catch(() => null);
      if (now && now !== commit) throw new AlreadyProposed(branch, await openRequestOf(repo, branch, commands, opts.run));
      // A branch an earlier try left may have a request the host is still making, whatever became of this one: it stays.
      if (there || (asked && !madeNothing(error))) throw new MaybeProposed(commands.failureReason(error));
      await takeBack(repo, commit, branch);
      throw new Refused(commands.failureReason(error));
    }
  } finally {
    await git(repo, ['worktree', 'remove', '--force', tree], { allowFail: true });
    rmSync(tree, { recursive: true, force: true });
    inUse.delete(tree);
    await deleteBranch(repo, branch).catch(() => undefined);
  }
}
