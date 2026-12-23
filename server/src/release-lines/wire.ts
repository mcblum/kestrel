// Release lines put on the server (release-lines-plan.md, B.4 and B.8): what `ReleaseLinesHost` needs, from the runtime
// and the workspace. A backport's or cut's session is started the way the runtime starts any session, with its agent
// left dormant (`prepareOnly`, so its worktree is cut from the line's branch by the named start-branch path and no model
// runs), Build's runner chosen up front for a conflict's first turn, never Bypass and never a guest; its branch is then
// renamed to the backport's or cut's name. The request opens through the session's PR workflow with the user's defaults
// and the line as its base, its pipeline watch off (decision A-6), its text Kestrel's own (no writer runs for a workflow
// lead that never started its agent).
import { Refused } from '@kestrel/agent-contract/core';
import type { Agent, Session, SessionView } from '@kestrel/agent-contract/core';
import { defaultFolder, folderOf } from '@kestrel/agent-contract/projects';
import { workflowPlan, type WorkflowPrefs } from '@kestrel/agent-contract/reviews';
import type { PRWorkflowChoices } from '@kestrel/agent-contract/reviews';
import { withReleaseLineWatch } from '@kestrel/agent-contract/projects';
import { partOf, roleNamed, type RoleRun } from '@kestrel/agent-contract/core';
import { nextRunner, runnersOf, type WhoDoesWhat } from '@kestrel/agent-contract';
import type { PullRequestLookup } from '@kestrel/agent-contract/core';
import type { Sourced } from '@kestrel/agent-contract/core';
import { matchBranch } from '@kestrel/release-lines';
import { renameBranch } from '../branch-rename.ts';
import { originUrl } from '../git.ts';
import { resolveProvider } from '../pull-requests/choose.ts';
import type { PRForm } from '../pull-requests/create.ts';
import type { SamplePullRequests } from '../pull-requests/fake.ts';
import { sharedGlabSignIn } from '../pull-requests/glab.ts';
import { githubMerged, gitlabMerged } from '../pull-requests/merged.ts';
import { ownProjectOf } from '../projects/held-ops.ts';
import type { StartRequest } from '../runtime/bring-up.ts';
import type { Workspace } from '../workspace.ts';
import type { BackportSessions } from './backport.ts';
import { openCutOnHost } from './open-cuts.ts';
import { workflowLive } from '../pull-requests/workflow-records.ts';
import type { ReleaseLinesHost } from './service.ts';

/** What of the runtime release lines use. */
export interface ReleaseRuntime {
  start(req: StartRequest): Promise<Session>;
  reply(sessionId: string, text: string): Promise<unknown>;
  isRunning(sessionId: string): boolean;
  availableAgents(): Agent[];
  startPRWorkflow(session: SessionView, form: PRForm, branch: string, choices: PRWorkflowChoices, remember: Record<string, never>): Promise<void>;
  workflowReviewer(sessionId: string): Promise<{ reviewer: unknown }>;
  whoDoesWhat: { current(): Promise<WhoDoesWhat> };
  completionPrefs: { prefs(): Promise<WorkflowPrefs> };
  gitPrefs: { prefixForNewBranch(): Promise<string> };
  gitDefaults: { of(projectId: string | null): Promise<{ baseBranch: string; remote: string }> };
}

export interface ReleaseWireDeps {
  runtime: ReleaseRuntime;
  workspace: Workspace;
  /** This computer's id on the account; null while it has none. */
  me(): string | null;
  /** The session's requests as the PR store holds them. */
  requests(sessionId: string, fresh?: boolean): Promise<Sourced<PullRequestLookup> | undefined>;
  /** The sample host while the server runs on fake data; null with a real store. */
  samples(): SamplePullRequests | null;
  /** Whether `branch` is a release line of the project (for the pipeline watch). */
  isLine(projectId: string, branch: string): Promise<boolean>;
}

/** Build's first runner that can run now, as the session's agent and model; else the first agent there is. */
function buildRunner(who: WhoDoesWhat, available: readonly Agent[]): { agent: Agent; model: string; roleRun: Omit<RoleRun, 'brief'> | null } {
  const role = roleNamed('build');
  const preset = nextRunner(runnersOf(who, 'build'), [], available);
  if (preset && role) return { agent: preset.agent, model: preset.model, roleRun: { ...partOf(role), tried: [preset.id] } };
  const agent = available[0];
  if (!agent) throw new Refused('No agent is connected on this computer, so a backport\'s session cannot be made here. Connect one in Settings.');
  return { agent, model: '', roleRun: null };
}

function sessionsPort(deps: ReleaseWireDeps): BackportSessions {
  const { runtime, workspace } = deps;
  const find = async (id: string) => {
    const state = await workspace.state();
    return state.sessions.find((s) => s.id === id) ?? null;
  };
  return {
    async start(args) {
      const build = buildRunner(await runtime.whoDoesWhat.current(), runtime.availableAgents());
      const session = await runtime.start({
        agent: build.agent, model: build.model, modelChosen: true, permission: 'auto', projectId: args.projectId, prompt: args.prompt, title: args.title,
        // The exact commit the release checks read, with the line as its base (finding 4): never a local branch.
        start: { head: args.at, base: args.at, baseRef: args.line }, prepareOnly: true, byUser: false, ...(build.roleRun ? { roleRun: { ...build.roleRun, brief: args.prompt } } : {}),
      });
      const made = await find(session.id);
      if (!made?.worktreePath || !made.branch) throw new Refused('The session\'s worktree could not be made, so nothing was picked.');
      let branch = made.branch;
      if (branch !== args.branch) {
        const project = (await workspace.state()).projects.find((p) => p.id === args.projectId);
        const repo = project ? (folderOf(project, made.startedFolderId) ?? defaultFolder(project))?.path : undefined;
        try {
          if (repo) {
            await renameBranch(repo, branch, args.branch);
            await workspace.setBranch(session.id, args.branch);
            branch = args.branch;
          }
        } catch (error) {
          console.log(`[kestrel] the backport's branch keeps its name ${branch}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (args.parent) await workspace.linkChild(args.parent, session.id);
      await workspace.setState(session.id, 'done', args.title);
      return { sessionId: session.id, worktree: made.worktreePath, branch };
    },
    exists: async (id) => (await find(id)) !== null,
    worktreeOf: async (id) => (await find(id))?.worktreePath ?? null,
    wake: async (id, brief) => void (await runtime.reply(id, brief)),
    working: (id) => runtime.isRunning(id),
    async openRequest(id, form, branch, opts) {
      const session = (await workspace.state()).sessions.find((s) => s.id === id);
      if (!session) throw new Refused('The backport\'s session is gone, so its request cannot be opened.');
      const canReview = !!(await runtime.workflowReviewer(id)).reviewer;
      const { choices } = workflowPlan(await runtime.completionPrefs.prefs(), { canReview, reviewOffered: false });
      const line = session.startedIn ? await deps.isLine(session.startedIn, form.base) : false;
      try {
        // A request that sets a version is merged by a person: no Autopilot merge, whatever the defaults (finding 2).
        const chosen = opts.autoMerge ? choices : { ...choices, merge: false };
        await runtime.startPRWorkflow(session as SessionView, form, branch, withReleaseLineWatch(chosen, line), {});
      } catch (error) {
        if (!(error instanceof Refused && /already running/.test(error.message))) throw error;
      }
    },
    async requestOf(id, branch, opts) {
      const lookup = await deps.requests(id, opts?.fresh === true);
      const pr = lookup?.state === 'ready' ? lookup.value.pullRequests.find((p) => (p.headBranch ?? branch) === branch) : undefined;
      if (pr) return { url: pr.url, number: pr.number, open: pr.state === 'open' || pr.state === 'draft', state: pr.state };
      // With nothing held for the session (a restart, a session out of the watched set), the request linked to it and
      // the state a lookup last saw are read from the session's durable links (round 2, finding 2), when asked for them
      // (`saved`: activity's display). Never for a fresh ask, nor for a guard (round 3, finding 9).
      if (opts?.fresh || !opts?.saved) return null;
      const link = (await workspace.requestLinks(id)).filter((l) => l.branch === branch).at(-1);
      return link?.state ? { url: link.url, number: link.number, open: link.state === 'open' || link.state === 'draft', state: link.state } : null;
    },
    async workflowOpened(id, branch) {
      const flows = (await workspace.prWorkflowLists())[id]?.filter((f) => (f.branch ?? branch) === branch) ?? [];
      return flows.some((f) => f.number !== undefined);
    },
    async workflowEnded(id, branch) {
      const flows = (await workspace.prWorkflowLists())[id]?.filter((f) => (f.branch ?? branch) === branch) ?? [];
      if (!flows.length) return 'Its pull request workflow is gone, so no request was opened.';
      if (flows.some((f) => workflowLive(f) || f.number !== undefined)) return null;
      const last = flows.at(-1)!;
      return last.cancelled ? 'Its pull request workflow was cancelled before the request opened.' : `Its pull request workflow stopped before the request opened${last.line ? `: ${last.line}` : '.'}`;
    },
  };
}

export function releaseLinesHost(deps: ReleaseWireDeps): ReleaseLinesHost {
  const { workspace, runtime } = deps;
  return {
    accountSettings: workspace.settings,
    // Keys that are not the account's fall through to this computer's own settings table (settings/book.ts).
    localSettings: workspace.settings,
    names: () => workspace.projectNames(),
    async checkout(projectId) {
      const project = await ownProjectOf({ workspace, me: deps.me }, projectId);
      const folder = project ? defaultFolder(project) : null;
      if (!project || !folder) throw new Refused('That project is not on this computer.');
      if (!folder.isGit) throw new Refused(`${project.name} is not a Git repository, so it has no release lines.`);
      const remote = (await runtime.gitDefaults.of(project.id)).remote;
      if (remote && remote !== 'origin') throw new Refused(`${project.name} uses the remote ${remote}; release lines read the origin remote. Set the project's remote to origin in its Git settings to use them.`);
      return { projectId: project.id, path: folder.path };
    },
    baseBranch: async (projectId) => (await runtime.gitDefaults.of(projectId)).baseBranch,
    async host(cwd) {
      const provider = await resolveProvider(await originUrl(cwd), sharedGlabSignIn);
      return provider.kind === 'none' ? null : provider.kind;
    },
    merged: (cwd, kind, number) => { const samples = deps.samples(); return samples ? samples.mergedRequest(cwd, number) : (kind === 'gitlab' ? gitlabMerged() : githubMerged()).mergedRequest(cwd, number); },
    openCut: (cwd, kind, line) => (deps.samples() ? Promise.resolve(null) : openCutOnHost(cwd, kind, line)),
    prefix: () => runtime.gitPrefs.prefixForNewBranch(),
    sessions: sessionsPort(deps),
    onChange: (listener) => workspace.onChange(listener),
    background: workspace.background,
  };
}

/** Whether `branch` is one of `projectId`'s release lines under its settings. */
export const isReleaseLine = (config: { enabled: boolean; branchPattern: string } | null, branch: string): boolean => !!config?.enabled && matchBranch(config.branchPattern, branch) !== null;
