import { owesWake } from '../shared/wake-owed.ts';
import { DESIGN_HOMES_MAX, sanitizeDesignResult, type DesignResult } from '@kestrel/agent-contract/reviews';
import { lastReplyOf, openCardsOf, recoverFindingRelays, reviewCardsOf } from '@kestrel/agent-contract/sessions';
// Bringing a session's agent up: a new session (`startSession`), a child one (`launchChild`), one
// stopped before its agent started (`restartUnstarted`), and one that predates this server run
// (`loadRecord`, then `reattach`). The order of what happens is what the tests and the UI rely on:
// the row and the first message first, then the working folder, then the agent. Moved out of
// runtime.ts as it was (0.0.18).
import { startupStats } from './startup-stats.ts';
import { agentListener, watchTurn } from './turn-watch.ts';
import { sessionSource } from '@kestrel/agent-contract/sessions';
import { sanitizeGuest, sanitizeReview, type Guest } from '@kestrel/factories';
import { partKind, kindWrites, sanitizeRoleRun, Refused, type RoleRun } from '@kestrel/agent-contract/core';
import { keepingImages, sanitizeUserSaid, saidImages, type UserSaid } from '@kestrel/agent-contract/sessions';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { failureKind, type AgentAdapter, type AgentHandle } from '@kestrel/agent-contract';
import type { DraftRefs } from '../attachments/store.ts';
import type { TranscriptAction } from '../transcript.ts';
import type { ChildOrigin } from '../delegation.ts';
import { baseOf, type WorktreeStart } from '../git.ts';
import { REVIEW_BRANCH_PREFIX } from '../review-requests/start.ts';
import type { ReviewMark } from '@kestrel/agent-contract/reviews';
import { isSessionIdShape, SESSION_ID_SHAPE_REFUSAL, SESSION_ID_TAKEN_REFUSAL } from '@kestrel/agent-contract/core';
import { AGENT_LABEL, type Agent, type Project, type ProjectFolder, type Session, type SessionSettings } from '@kestrel/agent-contract/core';
import { attachmentsLabel } from '@kestrel/agent-contract/sessions';
import { readUsage } from '@kestrel/agent-contract/core';
import { startBranchProblem } from '@kestrel/git-defaults';
import { resolveLocalWork } from '../start-base/local-work.ts';
import { effectiveBase, type LocalWorkAnswer, type BaseChoice } from '@kestrel/settings';
import { childPermission, DEFAULT_PERMISSION, isReadOnlyPurpose, type PermissionLevel } from '@kestrel/agent-contract/core';
import { afterTurn, EMPTY_QUEUE, type OutgoingPart } from '@kestrel/agent-contract/sessions';
import { titleFrom } from '../title.ts';
import { ACTIVITY, type RuntimeHost } from './host.ts';
import { folderOf } from '@kestrel/agent-contract/projects';
import { chosenFolder } from './projects.ts';
import { copiedNotice, copyIntoWorktree, resolveEnv } from '../project-env/resolve.ts';
import { runSetup, SetupFailed } from './project-scripts.ts';
import { newRecord, type Live } from './record.ts';
import { asTryFirstRecord } from '../shared/try-first.ts';
import { Abandoned, prepareWorkdir, type CloneStart, type Launch } from './workdir.ts';

export interface StartRequest {
  /** Prepare the lead's workspace and leave the agent dormant. */
  prepareOnly?: boolean | 'scheduled';
  jobRun?: Session['jobRun'];
  dispatchedTimeoutMinutes?: number;
  /**
   * The session's id, made by the device that asked for the start (a start from another computer of the account; Matt,
   * 2026-11-28, Option A): refused when it is not in the shape ids are made in or already names a session here
   * (shared/session-id.ts). Made here when absent.
   */
  id?: string;
  agent: Agent;
  projectId: string | null;
  /** Which of the project's directories; its default when absent. */
  folderId?: string | null;
  prompt: string;
  model?: string;
  permission?: PermissionLevel;
  /** Reasoning effort and fast mode (SessionSettings); absent leaves them to the model. */
  effort?: string;
  fast?: boolean;
  /** The user picked the agent, model, effort or fast mode for this session themselves, not what new sessions start with: it keeps them when it leads. */
  modelChosen?: boolean;
  groupId?: string | null;
  /** Files attached to the first message, uploaded to this draft (attachments/store.ts). */
  draft?: DraftRefs | null;
  /** Where the worktree starts, as the user answered in the New session box; the project's remembered answer, else as today, when absent. */
  base?: BaseChoice;
  /** From the project's base branch and nothing else: with git, refused when that cannot be found, never the checkout's HEAD. */
  fromBase?: true;
  /** A branch chosen for just this worktree. Missing branches must never fall back to HEAD. */
  startBranch?: string;
  localWork?: 'ask' | LocalWorkAnswer;
  /** Remember `base` for the project, so it is not asked again. */
  rememberBase?: boolean;
  /** The session's title, given: none is generated, and its branch is named from this one. */
  title?: string;
  /** The commit its worktree starts at, and its base, when that is not the project's HEAD (a review: review-requests/start.ts). */
  start?: WorktreeStart;
  /** A review of somebody else's request (shared/review-requests.ts). */
  review?: ReviewMark;
  /** Started from Set up this computer's Ask the agent, or drafting a factory (Session.purpose): with no project only. A drafting session is read-only. */
  purpose?: 'setup' | 'drafting';
  /** The agent of the account's book this session teaches (Session.teaches; shared/agent-teach.ts). Never in Bypass. */
  teaches?: string;
  /** The factory whose foreman this session is (Session.foremanOf; factories/foreman.ts): read-only, never anything else. */
  foremanOf?: string;
  /** What the agent is told before the prompt, not shown as the user's (a ticket the message named). */
  context?: string;
  /** Shown in the conversation before the first message (the import card of a claude.ai chat it carries on; design section 8). */
  before?: TranscriptAction[];
  /** The user typed the prompt (the New session box, a phone): a ticket it names is taken up (shared/ticket-mention.ts). Otherwise the prompt is drawn as before but never carried as the user's words (`composed`). */
  byUser?: boolean;
  /**
   * The user's own words, when another session started it (on another computer: connect/dispatcher.ts, which has put
   * their pictures with this session already; shared/user-said.ts). Recorded with it; its pictures go with the first
   * message only when `show` (a Design part), whose prompt already says the words.
   */
  userSaid?: { said: UserSaid; show: boolean };
  /** The role it was started for by a session on another computer (connect/dispatcher.ts), so a Design part is known as one here. */
  roleRun?: RoleRun;
  /** The agent of the account's book that runs it (Session.ranBy), when a session on another computer started it for a role one fills. */
  ranBy?: Session['ranBy'];
  /**
   * The project is cloned first (a worker node starting a session asked by another device, item 64): `projectId` is
   * null, the row says `clone.note` while it runs, and the session moves into the project once it is cloned.
   */
  clone?: CloneStart;
}

export type BringUpHost = Pick<
  RuntimeHost,
  'admitTurn' | 'heldTurns' | 'workspace' | 'adapters' | 'dataDir' | 'records' | 'agents' | 'upkeep' | 'commands' | 'attachments' | 'delegation' | 'titler' | 'gitPrefs' | 'baseRefresh' | 'startBase' | 'projectScripts' | 'projectEnv' | 'gitDefaults' | 'apply' | 'queue' | 'notice' | 'onEvent' | 'endRunning' | 'idle' | 'scratch' | 'checkPlainFolderFree' | 'optionsFor' | 'startOptions'
>;

/**
 * A new session. Its row is stored first, so it shows at once; in a git project the rest (its
 * title, its worktree and branch named from it, the agent) follows in the background, and a
 * failure there leaves the session failed with the reason. Elsewhere the agent is started before
 * this returns, and a failure to start it is thrown too.
 */
export async function startSession(host: BringUpHost, req: StartRequest): Promise<Session> {
  const admitted = host.admitTurn(undefined, req.agent);
  try {
    return await startAdmitted(host, req);
  } finally {
    admitted();
  }
}

async function startAdmitted(host: BringUpHost, req: StartRequest): Promise<Session> {
  const adapter = host.adapters[req.agent];
  if (!adapter && !req.prepareOnly) throw new Refused(`${AGENT_LABEL[req.agent]} is not available in Kestrel. Pick another agent.`);
  const prompt = req.prompt.trim() ? req.prompt : '';
  if (!prompt && !req.draft?.ids.length) throw new Refused('Describe the task first.');
  const state = await host.workspace.state();
  const project = req.projectId ? (state.projects.find((p) => p.id === req.projectId) ?? null) : null;
  if (req.projectId && !project) throw new Refused(`No such project: ${req.projectId}`);
  const source = project ? chosenFolder(project, req.folderId) : null;
  if (project && source) host.checkPlainFolderFree(project, source, state.sessions);
  if (source && !existsSync(source.path)) throw new Refused(`${source.path} no longer exists. Remove it from ${project!.name} and add it again.`);
  if (req.prepareOnly && !source) throw new Refused('Add a folder to the project before starting this workflow.');
  // A project with no directory yet works like no project at all: a scratch folder, no worktree.
  const folder = source?.path ?? host.scratch();

  // Resolve before claiming attachments or creating the session so a failed lookup leaves the draft intact.
  const base = project ? effectiveBase(req.base, await host.startBase.remembered(project.id), 'current') : undefined;
  let start = req.start;
  let branchNotice;
  if (req.startBranch !== undefined || (req.localWork && source?.isGit && !start)) {
    if (!source?.isGit || !project) throw new Refused('Choose a Git repository to start from a branch.');
    const defaults = { ...await host.gitDefaults.of(project.id) };
    const named = req.startBranch !== undefined;
    if (named) {
      const problem = startBranchProblem(req.startBranch!);
      if (problem) throw new Refused(problem);
      defaults.baseBranch = req.startBranch!;
    }
    const useDefault = named || base === 'default';
    if (req.localWork !== 'ask' || !(await host.baseRefresh.canDefer(source.path, defaults, useDefault))) {
      let fresh = useDefault ? await host.baseRefresh.startFromDefault(source.path, defaults) : await host.baseRefresh.startFor(source.path, defaults);
      if (named && !fresh.start) throw new Refused(`Could not find branch “${req.startBranch}” in ${project.name}. Check the branch name or choose another branch.`);
      if (req.localWork) fresh = await resolveLocalWork(source.path, fresh, req.localWork, project.id, source.id, await host.gitPrefs.startFromLatest());
      start = fresh.start;
      branchNotice = fresh.notice;
    }
  }

  if (project && req.base && req.rememberBase) await host.startBase.remember(project.id, req.base);
  const id = req.id === undefined ? randomUUID() : givenId(req.id, state);
  const given = host.attachments.claim(id, req.draft);
  const userSaid = req.userSaid?.said ?? null;
  const attachments = req.userSaid?.show ? [...given, ...saidImages(userSaid)] : given;
  const title = req.title ?? titleFrom(prompt || attachmentsLabel(given)); // files alone: titled by their names
  if (req.purpose && project) throw new Refused(req.purpose === 'drafting' ? 'A session drafting a factory starts with no project.' : 'A session from Set up this computer starts with no project.');
  if (req.clone && (project || req.purpose)) throw new Refused('A session whose project is cloned first starts with no project named.');
  const session = await host.workspace.addSession({ id, title, agent: req.agent, startedIn: project?.id ?? null, startedFolderId: source?.id ?? null, groupId: req.groupId ?? null, state: req.prepareOnly ? 'done' : 'running', note: req.prepareOnly ? 'Preparing workflow workspace…' : req.clone?.note ?? 'Starting…', ...(req.review ? { review: req.review } : {}), ...(req.prepareOnly === 'scheduled' ? { purpose: 'scheduled-workspace' as const } : req.purpose ? { purpose: req.purpose } : req.teaches ? { purpose: 'teach' as const, teaches: req.teaches } : req.foremanOf ? { purpose: 'foreman' as const, foremanOf: req.foremanOf } : {}), ...(req.jobRun ? { jobRun: req.jobRun } : {}), ...(req.ranBy ? { ranBy: req.ranBy } : {}) });
  const settings: SessionSettings = { ...(req.dispatchedTimeoutMinutes ? { dispatchedTimeoutMinutes: req.dispatchedTimeoutMinutes } : {}), model: req.model ?? '', permission: req.foremanOf || isReadOnlyPurpose(req.purpose) ? 'readonly' : req.jobRun ? (req.permission === 'readonly' ? 'readonly' : 'auto') : req.teaches && req.permission === 'bypass' ? 'auto' : req.permission ?? DEFAULT_PERMISSION, ...(req.effort ? { effort: req.effort } : {}), ...(req.fast !== undefined ? { fast: req.fast } : {}) };
  const rec = newRecord({ settings, modelChosen: req.modelChosen === true, userSaid, ...(req.roleRun ? { roleRun: req.roleRun } : {}) }, null);
  host.records.set(id, rec);
  rec.timeoutMinutes = req.dispatchedTimeoutMinutes ?? await host.workspace.sessionTimeoutMinutes();
  for (const action of req.before ?? []) host.apply(id, rec, action);
  // A prompt the user did not type (work from another computer, a review, a ticket's) is not counted as theirs (shared/user-said.ts).
  host.apply(id, rec, { type: 'user', id: `user-${randomUUID()}`, text: prompt, attachments, ...(req.byUser ? {} : { composed: true as const }) });
  if (branchNotice) host.notice(id, branchNotice.text, branchNotice.level);
  host.queue(rec, () => host.upkeep.persist(id, rec));
  const launch: Launch = { agent: req.agent, project, source, folder, prompt, ...(req.context ? { context: req.context } : {}), attachments, title, generateTitle: !req.prepareOnly && req.title === undefined, settings, ...(base ? { base } : {}), startBranch: req.startBranch, ...(req.fromBase ? { fromBase: true as const } : {}), ...(start ? { start } : {}), ...(req.clone ? { clone: req.clone } : {}) };
  if (req.prepareOnly) {
    try {
      const where = await launchWorkdir(host, id, launch);
      rec.base = where.base;
      rec.unstarted = { ...launch, workdir: where };
      await host.upkeep.persist(id, rec);
      await host.workspace.setDetail(id, { workflowLead: true });
      await host.workspace.setState(id, 'done', 'Workflow workspace ready');
      return (await host.workspace.state()).sessions.find((row) => row.id === id) ?? session;
    } catch (error) {
      await host.workspace.setState(id, 'done', error instanceof Error ? error.message : String(error));
      throw error;
    }
  }
  // Its worktree is made in the background; that a restart keeps the start is waited for, or it is not said to have been taken.
  const held = host.heldTurns.closed;
  const started = startLaunch(host, id, rec, launch);
  if (!held && (source?.isGit || req.clone)) return session;
  const failed = await started;
  if (failed) {
    await host.idle(id);
    throw new Refused(`The session was created but the agent could not be started: ${failed}`);
  }
  return session;
}

/** A session id another device made: used as it is, once it is in the shape ids are made in and names no session here. */
function givenId(id: string, state: { sessions: readonly { id: string }[]; archived: { sessions: readonly { id: string }[] } }): string {
  if (!isSessionIdShape(id)) throw new Refused(SESSION_ID_SHAPE_REFUSAL);
  if ([...state.sessions, ...state.archived.sessions].some((s) => s.id === id)) throw new Refused(SESSION_ID_TAKEN_REFUSAL);
  return id;
}

/**
 * The rest of starting a session whose row exists: its working folder (runtime/workdir.ts) and its
 * agent. A failure leaves the session failed with the reason, which is also returned (null when
 * it started).
 */
async function bringUp(host: BringUpHost, id: string, rec: Live, adapter: AgentAdapter | undefined, asked: Launch, signal?: AbortSignal): Promise<string | null> {
  const start = process.env.KESTREL_STARTUP_STATS === '1' ? performance.now() : null;
  let launch = asked;
  let where = launch.workdir;
  try {
    if (!adapter) throw new Refused(`${AGENT_LABEL[launch.agent]} is not available in Kestrel.`);
    if (launch.clone) launch = await cloned(host, id, launch, launch.clone, signal);
    const { project, source, prompt, settings } = launch;
    if (source && !existsSync(source.path)) throw new Refused(`${source.path} no longer exists. Remove it from ${project?.name ?? 'the project'} and add it again.`);
    const reviewStatus = (text: string) => {
      if (launch.start?.prefix === REVIEW_BRANCH_PREFIX) host.onEvent(id, rec, { type: 'status', text });
    };
    reviewStatus('Creating the review worktree…');
    where ??= await launchWorkdir(host, id, launch, signal);
    rec.base = where.base;
    // A worktree that starts ahead of its base (a review, at the request's commit) has changes to
    // show before anything is edited: read them now. Nothing else would until the first turn ends,
    // and opening the session earlier found no worktree to look at yet.
    if (launch.start && (launch.start.copyEdits || launch.start.head !== launch.start.base)) host.queue(rec, () => host.upkeep.refreshFiles(id, rec));
    // A new worktree gets the project's untracked files first, so the setup script and the agent find them.
    reviewStatus('Preparing the project environment…');
    const envSettings = await host.projectEnv.all();
    if (project && source && where.branch && !where.setupDone) {
      const files = await copyIntoWorktree(envSettings, project.id, source.path, where.directory);
      const copied = copiedNotice(files.copied);
      if (copied) host.notice(id, copied, 'info');
      files.problems.forEach((problem) => host.notice(id, problem, 'warning'));
    }
    const environment = await resolveEnv(envSettings, project?.id ?? null, source?.path ?? null);
    if (!where.setupDone) environment.problems.forEach((problem) => host.notice(id, problem, 'warning'));
    reviewStatus('Checking project setup…');
    const setup = await runSetup(host.projectScripts, { sessionId: id, project, source, where, signal, env: environment.env, emit: (event) => host.onEvent(id, rec, event) });
    if (setup?.status === 'stopped') throw new Abandoned();
    if (setup && setup.status !== 'ok') throw new SetupFailed(setup);
    where = { ...where, setupDone: true };
    reviewStatus('Starting the reviewer…');
    await host.delegation.beforePrompt(id);
    const options = await host.startOptions(id, where.directory, where.branch, project, source, settings, launch.origin);
    if (launch.wanted && !(await launch.wanted())) throw new Refused('it was cancelled before it started.');
    if (signal?.aborted) throw new Abandoned();
    rec.launching = null;
    host.agents.set(id, launch.agent);
    rec.unstarted = { ...launch, workdir: where };
    watchTurn(host, id, rec);
    rec.omitTools = options.omitTools ?? [];
    const stats = start === null ? null : startupStats(launch.agent, options, start);
    const listen = agentListener(host, id, rec);
    rec.handle = adapter.start(options, [launch.context, prompt].filter(Boolean).join('\n\n'), stats ? (event) => {
      listen(event);
      stats(event);
    } : listen, host.attachments.forAgent(id, launch.attachments));
    return null;
  } catch (error) {
    rec.launching = null;
    if (signal?.aborted) {
      // Stopped while starting: no agent, and the session ends as a stopped turn does. A worktree
      // already made stays on the row (deleting the session removes it); a reply starts the agent there.
      rec.unstarted = { ...launch, workdir: where };
      if (signal.reason instanceof Error && signal.reason.name === 'TimeoutError') {
        host.notice(id, signal.reason.message, 'warning');
        host.onEvent(id, rec, { type: 'done', reason: 'stopped', timeout: signal.reason.message });
        return signal.reason.message;
      }
      host.onEvent(id, rec, { type: 'done', reason: 'stopped' });
      return null;
    }
    // The row is already stored: do not leave it "Starting…" forever.
    const reason = error instanceof Error ? error.message : String(error);
    if (error instanceof CloneFailed) {
      // Nothing of the clone is left, and the session has no project: its row says why, in the words given.
      host.onEvent(id, rec, { type: 'failed', reason, kind: 'other' });
      return reason;
    }
    if (error instanceof SetupFailed) {
      // Its worktree stays, with no agent yet: a reply runs the script again there.
      rec.unstarted = { ...launch, workdir: where };
      host.onEvent(id, rec, { type: 'failed', reason, kind: 'other' });
      return reason;
    }
    host.onEvent(id, rec, { type: 'failed', reason: `The agent could not be started: ${reason}`, kind: failureKind(error) });
    return reason;
  }
}

/** The same folder and base selection for a new turn and a lead prepared without a turn. */
function launchWorkdir(host: BringUpHost, id: string, launch: Launch, signal?: AbortSignal) {
  const { project, source, prompt } = launch;
  return prepareWorkdir(
    {
      titler: host.titler, workspace: host.workspace, worktreesDir: join(host.dataDir, 'worktrees'),
      branchPrefix: () => host.gitPrefs.prefixForNewBranch(),
      freshStart: async (repo) => {
        if (launch.start) return { start: launch.start, notice: null };
        const defaults = await host.gitDefaults.of(project?.id);
        if (launch.startBranch) {
          const fresh = await host.baseRefresh.startFromDefault(repo, { ...defaults, baseBranch: launch.startBranch });
          if (!fresh.start) throw new Refused(`Could not find branch “${launch.startBranch}”.`);
          return fresh;
        }
        if (launch.fromBase) return host.baseRefresh.startOnBase(repo, defaults);
        return launch.base === 'default' ? host.baseRefresh.startFromDefault(repo, defaults) : host.baseRefresh.startFor(repo, defaults);
      },
      notice: (n) => host.notice(id, n.text, n.level),
    },
    { sessionId: id, agent: launch.agent, prompt: prompt || attachmentsLabel(launch.attachments ?? []), title: launch.title, generate: launch.generateTitle, repo: source?.isGit ? source.path : null, folder: launch.folder, signal },
  );
}

/** A clone that failed: its reason is said as it is, not as an agent that could not start. */
class CloneFailed extends Error {}

/**
 * The project of a start that clones it first: cloned (or found, cloned meanwhile), the session moved into it in its
 * default folder, and the row back to "Starting…". The launch then goes on as for any session of the project.
 */
async function cloned(host: BringUpHost, id: string, launch: Launch, clone: CloneStart, signal?: AbortSignal): Promise<Launch> {
  let project: Project;
  try {
    project = await clone.project(signal);
  } catch (error) {
    if (signal?.aborted) throw new Abandoned();
    throw new CloneFailed(error instanceof Error ? error.message : String(error));
  }
  if (signal?.aborted) throw new Abandoned();
  const source = chosenFolder(project, null);
  if (!source) throw new CloneFailed(`${project.name} has no folder on this computer.`);
  await host.workspace.moveToProject(id, { projectId: project.id, folderId: source.id, worktree: null });
  await host.workspace.setState(id, 'running', 'Starting…');
  const { clone: _done, ...rest } = launch;
  // The clone is on its base (the branch asked for, else origin's default): the worktree is cut from its latest, unless
  // the start is to be from the project's own base.
  return { ...rest, project, source, folder: source.path, base: 'current' };
}

/** `bringUp` in the background, for a session that gets a worktree; Stop abandons it meanwhile (`stop`). */
function startLaunch(host: BringUpHost, id: string, rec: Live, launch: Launch): Promise<string | null> {
  if (host.heldTurns.closed) return holdLaunch(host, id, rec, launch);
  return launchNow(host, id, rec, launch);
}

/**
 * A restart is about to happen: the session is there, starting, and its agent starts once Kestrel is back
 * (runtime/held-turns.ts). Null once that is stored; else why not, with the session failed saying so, as `bringUp` does.
 */
async function holdLaunch(host: BringUpHost, id: string, rec: Live, launch: Launch): Promise<string | null> {
  // Stopped meanwhile, or not kept, a reply starts it, as one stopped while its worktree was made.
  rec.unstarted = launch;
  try {
    await host.heldTurns.hold({ kind: 'start', sessionId: id, launch }, host.upkeep.recordWrite(id, rec));
    return null;
  } catch (error) {
    const reason = `Kestrel is about to restart and could not keep this start: ${error instanceof Error ? error.message : String(error)} Send a message to start it.`;
    host.onEvent(id, rec, { type: 'failed', reason, kind: 'other' });
    return reason;
  }
}

/** A start that was held begins now; not waited for, as any start with a worktree is not. */
export function beginHeldLaunch(host: BringUpHost, id: string, rec: Live, launch: Launch): void {
  rec.unstarted = null;
  void launchNow(host, id, rec, launch);
}

function launchNow(host: BringUpHost, id: string, rec: Live, launch: Launch): Promise<string | null> {
  const abort = new AbortController();
  rec.launchAbort = abort;
  watchTurn(host, id, rec);
  const started = bringUp(host, id, rec, host.adapters[launch.agent], launch, abort.signal);
  rec.launching = started.then(() => {
    rec.launching = null;
    rec.launchAbort = null;
  });
  return started;
}

/** A reply to a session stopped before its agent started: start it now, with its first prompt and the reply. False when it was `stopped` again before that: it is as it was. */
export async function restartUnstarted(host: BringUpHost, session: Session, rec: Live, parts: OutgoingPart[], stopped: () => boolean): Promise<boolean> {
  // Whether the first try was still wanted says nothing of this one.
  const unstarted = rec.unstarted!;
  const { wanted: _first, ...launch } = unstarted;
  rec.unstarted = null;
  await host.workspace.setState(session.id, 'running', 'Starting…', { ...ACTIVITY, byUser: rec.turnByUser });
  // From here to the launch, which Stop can abandon, nothing waits.
  if (stopped()) {
    rec.unstarted = unstarted;
    return false;
  }
  rec.stopped = false;
  parts.forEach((part) => host.apply(session.id, rec, { type: 'user', id: `user-${randomUUID()}`, ...part }));
  host.delegation.onSessionRunning(session.id);
  const held = host.heldTurns.closed;
  const started = startLaunch(host, session.id, rec, { ...launch, prompt: [launch.prompt, ...rec.recordedReports.splice(0), ...parts.map((p) => p.text)].filter(Boolean).join('\n\n'), attachments: [...(launch.attachments ?? []), ...parts.flatMap((p) => p.attachments ?? [])], title: session.title, generateTitle: false, settings: rec.settings });
  if (held) await started; // kept for the restart, or the session says why not
  return true;
}

/**
 * The user's words a child is given (shared/user-said.ts): the snapshot its starter made, the session whose attachments
 * folder holds their images, and whether it is shown them (a Design part) or only carries them for one further down.
 */
export interface CarriedSaid {
  said: UserSaid;
  from: string;
  show: boolean;
}

/**
 * Start the agent for a child session whose row already exists (handoff, delegate, spawn): its own
 * worktree (or the plain folder), its parent's level but never Bypass (`childPermission`), and the
 * brief as its first message. Failure is returned, not thrown, so the caller's tool can tell its
 * agent plainly.
 */
/** A child's effort and fast mode. `named`: its caller named its model or effort because the user asked for it, so Kestrel never moves it off them. */
export type ChildSpeed = Pick<SessionSettings, 'effort' | 'fast'> & { named?: true };

export async function launchChild(host: BringUpHost, child: Session, project: Project | null, source: ProjectFolder | null, prompt: string, origin: ChildOrigin, model: string, parentPermission: PermissionLevel | undefined, speed: ChildSpeed = {}, hosted?: Hosted, roleRun: RoleRun | null = null, spawnedBy: string | null = null, carried: CarriedSaid | null = null, parentCompletion?: import('@kestrel/agent-contract').CompletionMode, start?: WorktreeStart): Promise<{ ok: true } | { ok: false; reason: string }> {
  // `start`: where its worktree begins when that is not the project's HEAD (a part in a worktree of its own: shared/own-worktree.ts).
  // `spawnedBy`: the session that spawned it (no link says so), for whether it inherits leaving the sandbox (issue 74).
  // `speed`: the effort and fast mode of the role's preset, when the child was started for a role (shared/who-does-what.ts).
  const settings: SessionSettings = { model, permission: origin === 'handoff' && roleRun && !kindWrites(partKind(roleRun)) ? 'readonly' : childPermission(parentPermission), ...(speed.effort ? { effort: speed.effort } : {}), ...(speed.fast ? { fast: true } : {}) };
  // The user's words its starter had (shared/user-said.ts), their images copied to it as they are.
  const userSaid = carried ? keepingImages(carried.said, host.attachments.copy(carried.from, child.id, saidImages(carried.said))) : null;
  const attachments = carried?.show ? saidImages(userSaid) : [];
  const rec = newRecord({ settings, spawned: origin === 'spawn', spawnedBy: origin === 'spawn' ? spawnedBy : null, guest: hosted?.guest ?? null, roleRun, userSaid, modelChosen: speed.named === true }, null);
  rec.timeoutMinutes = await host.workspace.sessionTimeoutMinutes();
  rec.parentCompletion = parentCompletion;
  host.records.set(child.id, rec);
  // A guest's start counts against its host's worktree until it is working, so a safe removal cannot take it meanwhile.
  let admitted: () => void;
  try {
    admitted = host.admitTurn(hosted ? child.id : undefined, child.agent);
  } catch (error) {
    // Refused before anything began (its host's worktree is being removed): left idle, as for a failed start.
    await host.idle(child.id);
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  try {
    // What the caller read of the host may be stale: a safe removal could have ended between that look and this
    // admission. Read again now, inside it, before anything of the guest is recorded or launched.
    const checked = hosted ? await hostCheckoutNow(host, hosted) : { hosted };
    if ('refused' in checked) {
      await host.idle(child.id);
      return { ok: false, reason: checked.refused };
    }
    return await launchAdmitted(host, child, rec, project, source, prompt, origin, settings, attachments, checked.hosted, start);
  } finally {
    admitted();
  }
}

/** `wanted`: whether to start it still, asked as the last thing before its agent starts. */
export type Hosted = { guest: Guest; host: Pick<Session, 'worktreePath' | 'branch'>; wanted?: () => Promise<boolean> };

/** The guest's host's worktree as it is now: refused, saying why, when it was removed or is not on disk. */
async function hostCheckoutNow(host: Pick<BringUpHost, 'workspace'>, hosted: Hosted): Promise<{ hosted: Hosted } | { refused: string }> {
  const state = await host.workspace.state();
  const now = state.sessions.find((s) => s.id === hosted.guest.hostId) ?? state.archived.sessions.find((s) => s.id === hosted.guest.hostId);
  if (!now || now.worktreeDiscarded || !now.worktreePath || !existsSync(now.worktreePath)) {
    const title = now ? `"${now.title}"` : 'The session it was asked from';
    return { refused: `${title} has no worktree now (Kestrel removed it to free disk), so a guest cannot work in it. A reply in that session checks it out again; then ask again.` };
  }
  return { hosted: { ...hosted, host: { worktreePath: now.worktreePath, branch: now.branch } } };
}

async function launchAdmitted(host: BringUpHost, child: Session, rec: Live, project: Project | null, source: ProjectFolder | null, prompt: string, origin: ChildOrigin, settings: SessionSettings, attachments: ReturnType<typeof saidImages>, hosted?: Hosted, start?: WorktreeStart): Promise<{ ok: true } | { ok: false; reason: string }> {
  host.apply(child.id, rec, { type: 'user', id: `user-${randomUUID()}`, text: prompt, ...(attachments.length ? { attachments } : {}), byAgent: true });
  // Nobody is there to ask where it starts: the project's remembered answer, else the default branch.
  const base = project ? effectiveBase(undefined, await host.startBase.remembered(project.id), 'default') : undefined;
  // Only a title that fell back to the brief is generated: an explicit one is kept.
  const failed = await startLaunch(host, child.id, rec, { agent: child.agent, project, source, folder: source?.path ?? host.scratch(), prompt, ...(attachments.length ? { attachments } : {}), title: child.title, generateTitle: child.title === titleFrom(prompt), settings, origin, base, ...(start && !hosted ? { start } : {}),
    // A guest has no worktree of its own: it works in its host's, which is already made and set up (shared/worktree-guests.ts).
    ...(hosted?.host.worktreePath ? { workdir: { directory: hosted.host.worktreePath, branch: hosted.host.branch, base: null, setupDone: true } } : {}),
    ...(hosted?.wanted ? { wanted: hosted.wanted } : {}) });
  if (failed) {
    await host.idle(child.id);
    return { ok: false, reason: `The agent could not be started: ${failed}` };
  }
  host.queue(rec, () => host.upkeep.persist(child.id, rec));
  return { ok: true };
}

/** The live record of a session that predates this server run, loaded from storage; null when it never got an agent. */
export async function loadRecord(host: Pick<RuntimeHost, 'workspace' | 'records' | 'commands'>, session: Session): Promise<Live | null> {
  const stored = await host.workspace.storedDetail(session.id);
  // Only an agent's own conversation has a live record; an imported one not continued yet, and sample data, have none (shared/imported-sessions.ts).
  if (!stored || sessionSource(session, stored.agentSessionId) !== 'agent') return null;
  const base = session.worktreePath && session.branch ? await baseOf(session.worktreePath, session.branch) : null;
  // Another request may have opened this conversation while its storage or git base was read.
  const held = host.records.get(session.id);
  if (held) return held;
  const messages = recoverFindingRelays(stored.messages);
  // The transcript holds the decisions. Rebuild the index from that same version,
  // as startup's open-card projection does, even for a previously cached index.
  const reviewCards = reviewCardsOf(messages);
  host.workspace.setOpenCards(session.id, openCardsOf(messages, reviewCards));
  host.workspace.setLastReply(session.id, lastReplyOf(messages));
  const rec = newRecord({ messages, reviewCards, files: stored.files, agentOutput: stored.agentOutput, kestrelTools: stored.kestrelTools, kestrelMissing: stored.kestrelMissing ?? [], projectMissing: stored.projectMissing ?? [], mcpServers: stored.mcpServers ?? [], agentSessionId: stored.agentSessionId, settings: stored.settings ?? { model: '', permission: session.startedIn ? DEFAULT_PERMISSION : 'readonly' }, usage: readUsage(stored.usage),
    // Queued before the server last stopped: the turn they waited for is gone, so they wait for the user.
    queue: afterTurn(stored.queue ?? EMPTY_QUEUE, 'stopped') }, base);
  if (stored.workflowLead && !stored.agentSessionId) {
    const project = (await host.workspace.state()).projects.find((p) => p.id === session.startedIn);
    const source = project ? folderOf(project, session.startedFolderId) : null;
    const directory = session.worktreePath ?? source?.path;
    if (directory && existsSync(directory) && !session.worktreeDiscarded) {
      rec.unstarted = { agent: session.agent, project: project ?? null, source, folder: directory, prompt: stored.messages.find((m) => m.author === 'you')?.text ?? '', title: session.title, generateTitle: false, settings: rec.settings, workdir: { directory, branch: session.branch ?? null, base } };
    }
  }
  // News that was waiting for its next turn when the server last stopped still is.
  rec.inbox = [...(stored.inbox ?? [])];
  rec.wakeOwed = owesWake(stored) && (stored.wakeOwed || true);
  rec.receipts = [...(stored.receipts ?? [])];
  rec.spawned = stored.spawned === true;
  rec.spawnedBy = typeof stored.spawnedBy === 'string' ? stored.spawnedBy : null;
  rec.guest = sanitizeGuest(stored.guest);
  rec.review = sanitizeReview(stored.review);
  rec.roleRun = sanitizeRoleRun(stored.roleRun);
  const pass = stored.designPass;
  rec.designPass = pass && typeof pass.through === 'string' && pass.through && typeof pass.tokens === 'number' && Number.isFinite(pass.tokens) && pass.tokens >= 0 ? { through: pass.through.slice(0, 200), tokens: Math.floor(pass.tokens) } : null;
  rec.designHomes = sanitizeDesignHomes(stored.designHomes);
  rec.designsUp = (Array.isArray(stored.designsUp) ? stored.designsUp : []).map(sanitizeDesignResult).filter((d): d is DesignResult => d !== null);
  rec.verifies = typeof stored.verifies === 'string' && stored.verifies ? stored.verifies : null;
  rec.verifyWaits = typeof stored.verifyWaits === 'string' && stored.verifyWaits ? stored.verifyWaits : null;
  rec.tryFirst = asTryFirstRecord(stored.tryFirst);
  rec.userSaid = sanitizeUserSaid(stored.userSaid);
  rec.wroteAt = typeof stored.wroteAt === 'number' && Number.isFinite(stored.wroteAt) ? stored.wroteAt : null;
  // Kestrel's own cards kept over a restart stay open through later turns until answered.
  rec.keptSteps = new Set((stored.steps ?? []).filter((s) => s.status === 'waiting').map((s) => s.requestId));
  rec.modelChosen = stored.modelChosen === true;
  rec.askers = [...(stored.askers ?? [])];
  rec.recordAskers = [...(stored.recordAskers ?? [])];
  rec.asks = (stored.asks ?? []).map((x) => ({ ...x }));
  rec.recordedReports = [...(stored.recordedReports ?? [])];
  rec.parentCompletion = stored.parentCompletion;
  rec.outsideAllowed = stored.outsideAllowed === true;
  // The commands its agent listed are offered again before it next runs.
  rec.slashCommands = stored.slashCommands ?? [];
  // So is what its agent ran: the Commands pane shows it again, anything that was running as stopped.
  host.commands.restore(session.id, stored.commands);
  host.records.set(session.id, rec);
  return rec;
}

/** A new agent process for a session that has none, resuming its agent's own conversation. */
export async function reattach(host: BringUpHost, session: Session, rec: Live): Promise<AgentHandle> {
  const adapter = host.adapters[session.agent];
  if (!adapter) throw new Refused(`${AGENT_LABEL[session.agent]} is not available in Kestrel, so this session cannot continue.`);
  if (!rec.agentSessionId) throw new Refused('This session never got far enough to be resumed. Start a new one.');
  const options = await host.optionsFor(session, rec);
  // A new agent process: nothing an earlier one left running is listed any more.
  host.endRunning(session.id);
  host.agents.set(session.id, session.agent);
  return adapter.resume(rec.agentSessionId, options, agentListener(host, session.id, rec));
}

/** Where a session's Design parts last had their cards, as stored: strings only, at most `DESIGN_HOMES_MAX`. */
function sanitizeDesignHomes(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entries = Object.entries(raw as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string' && e[0].length > 0 && e[0].length <= 200 && e[1].length > 0 && e[1].length <= 200).slice(-DESIGN_HOMES_MAX);
  return entries.length ? Object.fromEntries(entries) : null;
}
