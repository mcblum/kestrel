// HTTP routes for a session's Details pane. Each section has its own source, and each answers with
// a Sourced value (shared/sourced.ts): ready, or unavailable with a reason. Shaped like
// organize-api.ts: the caller hands over the path parts and gets an answer, or null.
//
//   GET /api/sessions/:id/git                         { state, ... GitStatus }
//   GET /api/sessions/:id/pull-requests[?refresh=1]   { state, ... PullRequestLookup }   from the PR store (pull-requests/store.ts)
//
// A session's pull requests are those on its current branch plus every one linked to it before
// (pull-requests/session-requests.ts), so a branch change does not hide the ones it opened earlier.
// Each lookup records the state it saw each request in; a change there moves the session's status.
//   GET /api/sessions/:id/usage                       { state, ... SessionUsage }
//   GET /api/sessions/:id/change-counts               { state, ... ChangeCounts }   a sidebar row's changes icon
import { diffCounts } from './shared/diff-counts.ts';
import { existsSync } from 'node:fs';
import { originUrl } from './git.ts';
import { repositoryWebUrl } from './repository-url.ts';
import { changeCountsOf, gitStatusOf } from './git-status.ts';
import { sampleChangeCounts, sampleGitStatus } from './git-status-sample.ts';
import type { ProjectFolder, Session, SessionView, WorkspaceState } from '@kestrel/agent-contract/model';
import { folderOf } from '@kestrel/agent-contract/shared/project-folders';
import { syncBranch } from './branch-sync.ts';
import { currentWorkingTree } from './working-tree.ts';
import { sessionFinder, workingTreeOf, worktreeOwnerId, type WorkingTreeAnswer } from './shared/working-tree.ts';
import { pipelineKey, PullRequestStore } from './pull-requests/store.ts';
import { githubByNumber, gitlabByNumber } from './pull-requests/by-number.ts';
import { lookupFrom, pullRequestsFor, resolveProvider } from './pull-requests/choose.ts';
import { samplePullRequests, type SamplePullRequests } from './pull-requests/fake.ts';
import { githubProvider } from './pull-requests/github.ts';
import { gitlabProvider } from './pull-requests/gitlab.ts';
import { sharedGlabSignIn } from './pull-requests/glab.ts';
import { fetchLinked, linkedRequestsFor, linksCacheKey, NO_BRANCH, sessionPullRequests, type SessionRequestSources } from './pull-requests/session-requests.ts';
import { readUsage, type BasePipeline, type ChangeCounts, type PullRequestLookup } from '@kestrel/agent-contract/shared/details';
import { ready, unavailable, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import type { SessionRuntime } from './runtime.ts';
import type { Workspace } from './workspace.ts';

export type DetailsAnswer = { status: number; body?: unknown };

const MAX_ID = 100;
const SECTIONS = new Set(['git', 'pull-requests', 'usage', 'repository', 'change-counts']);
export const NOT_RECORDED = 'Not recorded for this session';

export interface DetailsSources {
  /** Pull requests for a repository's branch, and linked ones by number, with which kind of host answered. */
  pullRequests: SessionRequestSources;
  store: PullRequestStore;
  /** The pipeline on a commit of a target branch (Autopilot's watch after a merge), from whichever host the repository's remote calls for. */
  pipelineOn?(repoPath: string, sha: string, ref: string): Promise<Sourced<BasePipeline>>;
  /** The sample provider, which "Create pull request" adds to (fake store only). */
  samples?: SamplePullRequests;
}

/** The real sources (gh or glab by origin remote), or the sample provider (GitHub-flavoured) for the fake store. */
export function detailsSources(sample: boolean): DetailsSources {
  if (sample) {
    const samples = samplePullRequests();
    const pullRequests: SessionRequestSources = {
      pullRequestsFor: (repo, branch) => lookupFrom('github', samples, repo, branch),
      linkedRequests: (repo, links) => fetchLinked(samples, 'github', repo, links.filter((link) => link.host === 'github')),
    };
    return { pullRequests, store: new PullRequestStore(), samples, pipelineOn: (repo, sha, ref) => samples.pipelineOn(repo, sha, ref) };
  }
  const sources = { github: githubProvider(), gitlab: gitlabProvider(), glabSignIn: sharedGlabSignIn, originOf: originUrl };
  const linked = { github: githubByNumber(), gitlab: gitlabByNumber(), glabSignIn: sharedGlabSignIn, originOf: originUrl };
  const pullRequests: SessionRequestSources = {
    pullRequestsFor: (repo, branch) => pullRequestsFor(sources, repo, branch),
    linkedRequests: (repo, links) => linkedRequestsFor(linked, repo, links),
  };
  const pipelineOn = async (repo: string, sha: string, ref: string): Promise<Sourced<BasePipeline>> => {
    const choice = await resolveProvider(await originUrl(repo), sharedGlabSignIn);
    return choice.kind === 'none' ? unavailable(choice.reason) : sources[choice.kind].pipelineOn(repo, sha, ref);
  };
  return { pullRequests, store: new PullRequestStore(), pipelineOn };
}

/**
 * Have the PR store keep the pipeline on `sha` of `base` current for a session (Autopilot's watch after its
 * request merged), asked in the folder the session's pull requests are asked in. Its answer is read from the
 * store (`PullRequestStore.pipeline`, keyed by `pipelineKey`).
 */
export async function watchBasePipeline(workspace: Workspace, sources: DetailsSources, sessionId: string, base: string, sha: string): Promise<void> {
  const state = await workspace.state();
  const asked = state.sessions.find((s) => s.id === sessionId);
  if (!asked) return;
  const session = ownerOf(state, asked);
  const started = state.projects.find((p) => p.id === session.startedIn);
  const project = started ? folderOf(started, session.folderId) : null;
  const key = pipelineKey(base, sha);
  const pipelineOn = sources.pipelineOn;
  if (!project?.isGit || !pipelineOn) {
    sources.store.watchPipeline(sessionId, key, async () => unavailable(project?.isGit ? 'Pipelines cannot be asked for here' : 'No Git repository'));
    return;
  }
  sources.store.watchPipeline(sessionId, key, () => pipelineOn(project.path, sha, base));
}

/** Why a session's pull requests cannot be asked for, or null when they can. */
function noPullRequestsReason(session: Session, project: ProjectFolder | null, sample: boolean): string | null {
  if (!project) return 'No repository';
  if (!project.isGit) return 'Plain folder, no change history';
  if (!sample && !existsSync(project.path)) return 'The project folder is missing';
  if (!session.branch) return NO_BRANCH; // checked last: with links, a session with no branch still has an answer
  return null;
}

async function pullRequestsOf(session: Session, project: ProjectFolder | null, workspace: Workspace, sources: DetailsSources, refresh: boolean, sample: boolean): Promise<Sourced<PullRequestLookup>> {
  const reason = noPullRequestsReason(session, project, sample);
  // Answers that need no host are kept in the store too, so every session in sight has one.
  const without = (why: string) => sources.store.get(session.id, `none\n${why}`, async () => unavailable(why), refresh);
  if (!project || (reason && reason !== NO_BRANCH)) return without(reason ?? 'No repository');
  const links = await workspace.requestLinks(session.id);
  if (reason && links.length === 0) return without(reason);
  const branch = session.branch;
  // A link made on another branch changes the key, so it is shown at once (linksCacheKey).
  const key = `${project.path}\n${branch ?? ''}\n${linksCacheKey(links, branch)}`;
  const record = (seen: Parameters<typeof workspace.recordRequests>[1]) => workspace.recordRequests(session.id, seen);
  return sources.store.get(session.id, key, () => sessionPullRequests(sources.pullRequests, project.path, branch, links, record), refresh);
}

/**
 * A session's pull requests as its Details route answers them: on the branch its worktree is on
 * now, through the PR store. The workspace's Pull requests page asks this too (pull-request-list-api.ts),
 * so a session one place already looked up costs the other nothing.
 */
export async function sessionLookup(state: WorkspaceState, asked: SessionView, workspace: Workspace, sources: DetailsSources, refresh: boolean, sample: boolean): Promise<Sourced<PullRequestLookup>> {
  // A guest shows its host's requests, looked up and held under the host (shared/working-tree.ts).
  const stored = ownerOf(state, asked);
  const session = sample ? stored : { ...stored, branch: await syncBranch(workspace, stored) };
  const started = state.projects.find((p) => p.id === session.startedIn);
  const project = started ? folderOf(started, session.folderId) : null;
  return pullRequestsOf(session, project, workspace, sources, refresh, sample);
}

async function usageOf(id: string, workspace: Workspace, runtime: SessionRuntime | undefined) {
  const usage = readUsage(runtime?.overlay(id)?.usage) ?? readUsage((await workspace.storedDetail(id))?.usage);
  return usage ? ready(usage) : unavailable(NOT_RECORDED);
}

/** The fake store's counts: its seeded Changes (stored with the session), not a worktree. */
async function sampleCountsOf(session: Session, tree: WorkingTreeAnswer, workspace: Workspace): Promise<Sourced<ChangeCounts> | null> {
  if (!tree.tree) return null;
  return sampleChangeCounts(tree.tree.branch, (await workspace.storedDetail(session.id))?.files?.length ?? 0);
}

/**
 * The counts with the lines added and removed, from the session's changed files as it holds them:
 * the same files, counted the same way, as the session bar shows (shared/diff-counts.ts).
 */
async function withLineCounts(counts: Sourced<ChangeCounts>, sessionId: string, workspace: Workspace, runtime: SessionRuntime | undefined): Promise<Sourced<ChangeCounts>> {
  if (counts.state !== 'ready') return counts;
  // The live list when the session has one: it is what the bar shows, and newer than what is stored.
  const files = runtime?.overlay(sessionId)?.files ?? (await workspace.storedDetail(sessionId))?.files ?? [];
  return { ...counts, value: { ...counts.value, ...diffCounts(files.map((f) => f.diff)) } };
}

/** The session whose worktree `session` works in and whose pull requests it shows: its host for a guest, else itself. */
function ownerOf(state: WorkspaceState, session: SessionView): SessionView {
  const ownerId = worktreeOwnerId(session);
  if (ownerId === session.id) return session;
  return state.sessions.find((s) => s.id === ownerId) ?? state.archived.sessions.find((s) => s.id === ownerId) ?? session;
}

/** Answers a Details route, or null when the path is not one. */
export async function detailsRoute(parts: readonly string[], method: string, url: URL, workspace: Workspace, runtime: SessionRuntime | undefined, sources: DetailsSources, sample: boolean): Promise<DetailsAnswer | null> {
  if (method !== 'GET' || parts[1] !== 'sessions' || parts.length !== 4 || !SECTIONS.has(parts[3]!)) return null;
  const id = parts[2]!;
  if (id.length > MAX_ID) return { status: 400, body: { error: 'The session id is too long.' } };
  const refresh = url.searchParams.get('refresh');
  if (refresh !== null && refresh !== '1') return { status: 400, body: { error: 'refresh must be 1 or absent.' } };
  const state = await workspace.state();
  const stored = state.sessions.find((s) => s.id === id);
  if (!stored) return { status: 404, body: { error: 'No such session' } };
  // The directory the session works in: a project with several has one per session.
  const started = state.projects.find((p) => p.id === stored.startedIn);
  const project = started ? folderOf(started, stored.folderId) : null;
  if (parts[3] === 'repository') {
    if (!project?.isGit) return { status: 200, body: unavailable('No Git repository') };
    const link = repositoryWebUrl(await originUrl(project.path));
    return { status: 200, body: link ? ready(link) : unavailable('No web remote configured') };
  }
  if (parts[3] === 'usage') return { status: 200, body: await usageOf(id, workspace, runtime) };
  if (parts[3] === 'pull-requests') return { status: 200, body: await sessionLookup(state, stored, workspace, sources, refresh === '1', sample) };
  // Details are about the worktree the session works in (its own, or its host's for a guest), on the
  // branch it is on now, not the one it was made with (working-tree.ts, branch-sync.ts).
  const tree = sample ? workingTreeOf(stored, sessionFinder(state)) : await currentWorkingTree(workspace, state, stored);
  if (parts[3] === 'git') return { status: 200, body: (sample && tree.tree && sampleGitStatus(tree.tree.branch)) || (await gitStatusOf(tree, project)) };
  if (parts[3] === 'change-counts') {
    const sampled = sample ? await sampleCountsOf(stored, tree, workspace) : null;
    const counts = sampled ?? (await changeCountsOf(tree, project));
    // A count taken from the worktree that the session's list does not match: the list is read again.
    if (!sampled && counts.state === 'ready') runtime?.changesCounted(id, counts.value.changed);
    return { status: 200, body: await withLineCounts(counts, id, workspace, runtime) };
  }
  return null;
}
