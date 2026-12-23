// Starting a release line (release-lines-plan.md, B.6 step 4; decision B-3: Kestrel may create a line's branch behind a
// confirmation naming the commit). The request carries the confirmation (`checkLineStart`); here, on the computer that
// holds the checkout, it is checked again against the repository as it is: the name is one the pattern makes, the commit
// is on the develop branch, and the branch is not on the host yet. The push names the branch as absent
// (`--force-with-lease=<ref>:`), so a branch created meanwhile is never moved. It publishes nothing: what a new branch
// does is the project's CI's.
import { Refused } from '@kestrel/agent-contract/core';
import { notALine, releaseLinesOff, type LineStartRequest, type LineStarted, type ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { matchBranch } from '@kestrel/release-lines';
import { commitOf, developBranchOf, fetchOrigin, fetchOriginOrRefuse, isInHistory, remoteRef, repoGit, type RepoGit } from './git.ts';

export interface StartLineDeps {
  config(projectId: string): Promise<ReleaseLineConfig | null>;
  checkout(projectId: string): Promise<{ projectId: string; path: string }>;
  baseBranch(projectId: string): Promise<string>;
  git?(cwd: string): RepoGit;
}

export async function startLine(deps: StartLineDeps, req: LineStartRequest): Promise<LineStarted> {
  const config = await deps.config(req.projectId);
  if (!config?.enabled) throw new Refused(releaseLinesOff);
  if (!matchBranch(config.branchPattern, req.line)) throw new Refused(notALine(req.line));
  const checkout = await deps.checkout(req.projectId);
  const git = (deps.git ?? repoGit)(checkout.path);
  await fetchOriginOrRefuse(git, 'start a release line');
  const develop = await developBranchOf(git, config.developBranch, await deps.baseBranch(checkout.projectId));
  if (req.line === develop) throw new Refused(`${req.line} is the develop branch, so it cannot be started as a release line.`);
  const there = await commitOf(git, remoteRef(req.line));
  if (there === req.sha) return { line: req.line, sha: req.sha, existed: true };
  if (there) throw new Refused(`${req.line} is already on the host at ${there.slice(0, 12)}. Kestrel never moves a release line; choose another line.`);
  if (!(await commitOf(git, req.sha)) || !(await isInHistory(git, req.sha, remoteRef(develop)))) throw new Refused(`${req.sha.slice(0, 12)} is not on ${develop}. A release line starts at a commit of the develop branch.`);
  await git(['push', '--quiet', `--force-with-lease=refs/heads/${req.line}:`, 'origin', `${req.sha}:refs/heads/${req.line}`]);
  await fetchOrigin(git);
  return { line: req.line, sha: req.sha, existed: false };
}
