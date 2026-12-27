// How an agent is started or resumed, kept out of runtime.ts: the options it gets (where it works,
// what it may do, the tools and instruction Kestrel gives it), the one-editor rule for plain
// folders, and what a restart does to sessions that were running.
import { ARTIFACT_TOOLS } from '@kestrel/agent-contract/artifacts';
import { lastReplyOf, openCardsOf, recoverFindingRelays } from '@kestrel/agent-contract/sessions';
import type { WhoDoesWhat } from '@kestrel/agent-contract';
import type { KnowledgeBrief } from '../knowledge/service.ts';
import { kestrelToolName } from '@kestrel/provider-claude/adapter/map';
import { instructionForSession, type InstructionContext, type RolesBook } from '@kestrel/agent-host/agents/instruction';
import type { AgentBrief } from '@kestrel/agent-host/shared/agent-brief';
import type { InputRequest, StartOptions } from '@kestrel/agent-contract';
import { userMcpServers } from '../claude-config.ts';
import { sessionServers, starterOf } from '../mcp-servers/session.ts';
import type { McpServerStore } from '../mcp-servers/store.ts';
import type { DiscoveredServer } from '@kestrel/agent-contract/connect';
import type { ChildOrigin } from '../delegation.ts';
import type { Agent, Project, ProjectFolder, Session, SessionSettings, WorkspaceState } from '@kestrel/agent-contract/core';
import { folderName, repositoryLabel, resolveStartedFolder } from '@kestrel/agent-contract/projects';
import type { NotClonedRow } from '@kestrel/agent-contract/projects';
import { mostUsedTags } from '@kestrel/session-tags';
import { turnUnderWay } from '@kestrel/agent-contract';
import { withHeld, withoutListener, type HeldReport } from '@kestrel/agent-contract/delegation';
import { CUT_OFF_STEP, cutOffNews, survives } from '@kestrel/settings';
import { startLinkOf } from '@kestrel/agent-contract/core';
import { sessionOmissions, sessionToolsFor } from './session-tools.ts';
import { Refused, type Workspace } from '../workspace.ts';
import type { Live } from './record.ts';
import type { AccountMaterial } from '../project-material/across.ts';

export interface StartRequestParts {
  sessionId: string;
  directory: string;
  branch: string | null;
  project: Project | null;
  /** The project's directory it works in; null with no project or none yet (it works in scratch then). */
  folder: ProjectFolder | null;
  settings: SessionSettings;
  /** The id to start an agent on for the saved one, when its list has the same model under another (runtime/agent-info.ts). */
  modelToSend?: (agent: Agent, id: string) => string;
  origin?: ChildOrigin;
  /** The role the session actually started with, including a reviewer in its author's worktree. */
  part?: Pick<Live, 'guest' | 'roleRun'>;
  stage?: boolean;
  /** The Kestrel tools this session gets (delegation, display, suggestions, browser, simulator). */
  tools: StartOptions['tools'];
  browserElement: StartOptions['browserElement'];
  /** The user's "Who does what" table, for the standing instruction (shared/who-does-what.ts). */
  who?: WhoDoesWhat;
  /** The roles that apply to the session's project and who fills each (agents/instruction.ts `rolesText`). */
  roles?: RolesBook;
  /** The agent that runs the session (shared/agent-brief.ts). */
  agent?: AgentBrief;
  /** For a session teaching an agent: that agent as the book holds it now (shared/agent-teach.ts `teachingText`). */
  teaching?: string[];
  /** For a factory's foreman: its factory's list to route from (shared/foreman.ts `foremanBlock`). */
  foreman?: string[];
  /** For a session drafting a factory: what it may draft from (shared/factory-draft.ts `draftingBlock`). */
  drafting?: string[];
  /** Factories is switched off for the account (shared/factories-switch.ts): its tools are left out and not named. */
  factoriesOff?: boolean;
  /** The knowledge base in use, as this session is told of it (knowledge/service.ts `briefFor`); absent or null: none. */
  knowledge?: KnowledgeBrief | null;
  /** The session's attachments folder (attachments/store.ts): always readable. */
  attachmentsDir?: string;
  /** Kestrel's own list of MCP servers (mcp-servers/); absent: only the servers found in the agents' files. */
  mcpServers?: McpServerStore | null;
  /** Reads the servers in the agents' own files; tests pass a stand-in. */
  discover?: (projectPath: string | null) => DiscoveredServer[];
  /** On a worker node, the account's projects it has not cloned (shared/project-clone.ts `notClonedRows`); absent in the app. */
  notCloned?: readonly NotClonedRow[];
  /** A worker node that pushes each session's branch when a turn ends (runtime/node-push.ts). */
  nodePushes?: boolean;
  /** The folder the project's files are kept in (project-material/files.ts `projectFilesDir`); absent: it has none to read. */
  projectFilesDir?: string;
  /** The project's instructions and files across the account's computers (project-material/across.ts); absent: this computer's own only. */
  material?: Pick<AccountMaterial, 'brief'>;
  /** Told what of the project's instructions and files the session is not given, for its header (empty: nothing). */
  onProjectMissing?(missing: string[]): void;
}

/** What a session is told of its project's instructions and files, and the folder it may read them in. */
export interface ProjectBrief {
  name: string;
  instructions: string | null;
  files: { dir: string; names: string[] } | null;
  /** Another computer's files of the same project, read here from Kestrel Connect. */
  there?: { machine: string; dir: string; names: string[] }[];
  /** What of them it is not given, and where it is: said in its standing instruction and its header. */
  missing?: string[];
}

/**
 * Whether the session reviews somebody else's pull request, or was started by one that does: it gets
 * none of the project's instructions or files, as it gets only the default MCP servers (mcp-servers/session.ts).
 */
export function inSomeoneElsesReview(sessionId: string, state: Pick<WorkspaceState, 'sessions' | 'links'>): boolean {
  const reviews = (id: string) => state.sessions.find((s) => s.id === id)?.review !== undefined;
  return reviews(sessionId) || reviews(starterOf(sessionId, state.links));
}

/**
 * The project's instructions and files as the session is told of them: those of the project it starts
 * in, whoever started it. Read from the project's own record through the workspace alone, never from a
 * window, so a worker node's sessions get them the same way. Null for a session with no project or one
 * reviewing somebody else's pull request.
 */
export async function projectBriefOf(workspace: Pick<Workspace, 'projectMaterial'>, sessionId: string, project: Project | null, state: Pick<WorkspaceState, 'sessions' | 'links'>, filesDir: string | undefined, material?: Pick<AccountMaterial, 'brief'>): Promise<ProjectBrief | null> {
  if (!project || project.away || inSomeoneElsesReview(sessionId, state)) return null;
  // Across the account (issue 92): the later edit's instructions, and the other computers' files where they are held.
  if (material) {
    const brief = await material.brief(project, filesDir);
    return { name: project.name, instructions: brief.instructions, files: brief.own, ...(brief.there.length ? { there: brief.there } : {}), ...(brief.missing.length ? { missing: brief.missing } : {}) };
  }
  const [instructions, files] = await Promise.all([workspace.projectMaterial.instructions(project.id), workspace.projectMaterial.files(project.id)]);
  const names = files.map((f) => f.name);
  return { name: project.name, instructions: instructions?.text ?? null, files: filesDir && names.length ? { dir: filesDir, names } : null };
}

/** Options for an agent: where it works, what it may do, and the tools and instruction Kestrel gives it. */
export async function agentStartOptions(workspace: Workspace, req: StartRequestParts): Promise<StartOptions> {
  const { sessionId, directory, branch, project, folder, settings, origin } = req;
  const state = await workspace.state();
  const session = state.sessions.find((s) => s.id === sessionId);
  const sessionTools = sessionToolsFor(session, req.part, req.stage === true, folder === null);
  const hideArtifacts = inSomeoneElsesReview(sessionId, state);
  const omitTools = [...sessionOmissions(session?.agent, sessionTools, !req.factoriesOff), ...(hideArtifacts ? ARTIFACT_TOOLS : [])];
  // The project's other directories: readable, and editable under the session's mode like any path outside its folder.
  const siblings = project && folder ? project.folders.filter((f) => f.id !== folder.id) : [];
  const readOnly = settings.permission === 'readonly';
  const workspaceKind: InstructionContext['workspace'] = readOnly ? { kind: 'read-only', noProject: folder === null } : folder === null ? { kind: 'scratch' } : branch ? { kind: 'worktree', branch } : { kind: 'folder' };
  // A session another session started (handoff or delegate) is confined and told so. A fork is not.
  const link = startLinkOf(sessionId, state.links);
  // The user's own Claude Code setup: their instructions and skills, from the project's own setup or
  // the defaults. A session with no project uses the defaults. Its MCP servers, Kestrel's and those
  // found in the agents' files, follow mcp-servers/session.ts: a child gets its starter's, a review of
  // somebody else's pull request the default set.
  const { setup: chosen } = await workspace.projectSetup(project?.id ?? null);
  const brief = await projectBriefOf(workspace, sessionId, project, state, req.projectFilesDir, req.material);
  req.onProjectMissing?.(brief?.missing ?? []);
  const servers = await sessionServers(workspace, req.mcpServers ?? null, sessionId, { project, folder }, req.discover ?? userMcpServers);
  const setup = { loadSettings: chosen.loadSettings, inProject: folder !== null, mcpServers: servers.mcpServers, ...(servers.handed.length ? { kestrelServers: servers.handed } : {}) };
  return {
    directory,
    setup,
    model: (session && req.modelToSend ? req.modelToSend(session.agent, settings.model) : settings.model) || undefined,
    ...(settings.effort ? { effort: settings.effort } : {}),
    ...(settings.fast !== undefined ? { fast: settings.fast } : {}),
    tools: req.tools,
    sessionTools,
    ...(omitTools.length ? { omitTools } : {}),
    browserElement: req.browserElement,
    permission: settings.permission,
    // A session another session started is held to its own folder, commands included.
    ...(origin ?? link?.kind ? { confineShell: true } : {}),
    // A session with no directory works in a scratch folder and may read every registered project;
    // one in a project with several directories may read the others.
    // Every session may read the files the user attached to its messages.
    // So may its project's files: read only, they are outside every worktree (runtime/agent-options.ts refuses an edit there).
    readableDirectories: readableFor([...(readOnly || folder === null ? state.projects.flatMap((p) => p.folders.map((f) => f.path)) : siblings.map((f) => f.path)), ...(brief?.files ? [brief.files.dir] : []), ...(brief?.there ?? []).map((t) => t.dir)], req.attachmentsDir),
    ...instructionForSession({
      toolName: kestrelToolName,
      // Keep path boundaries local. Only sessions without a directory need the full inventory up front.
      projects: folder ? [] : state.projects,
      ...(folder && project ? { localProject: project } : {}),
      ...(!folder && req.notCloned ? { notCloned: req.notCloned } : {}),
      ...(req.nodePushes ? { nodePushes: true } : {}),
      workspace: workspaceKind,
      jobRun: Boolean(session?.jobRun),
      reviewingPullRequest: Boolean(session?.review),
      hideArtifacts,
      sessionTools: sessionTools.filter((name) => !omitTools.includes(name)),
      origin: origin ?? link?.kind,
      ...(req.who ? { who: req.who } : {}),
      ...(req.roles ? { roles: req.roles } : {}),
      ...(req.agent ? { agent: req.agent } : {}),
      ...(req.teaching?.length ? { teaching: req.teaching } : {}),
      ...(req.foreman?.length ? { foreman: req.foreman } : {}),
      ...(req.drafting?.length ? { drafting: req.drafting } : {}),
      ...(req.factoriesOff ? { factoriesOff: true } : {}),
      ...(req.knowledge ? { knowledge: req.knowledge } : {}),
      ...(brief && (brief.instructions || brief.files || brief.there || brief.missing) ? { project: brief } : {}),
      // Most used first: the instruction lists only the first few.
      existingTags: mostUsedTags(state.sessions),
      ...(project && siblings.length ? { siblings: { project: project.name, folders: siblings.map((f) => ({ name: folderName(f), path: f.path })) } } : {}),
    }, process.env.KESTREL_STARTUP_STATS === '1'),
  };
}

/** The folders a session may read besides its own; undefined when there are none. */
function readableFor(folders: string[], attachmentsDir: string | undefined): string[] | undefined {
  const all = attachmentsDir ? [...folders, attachmentsDir] : folders;
  return all.length ? all : undefined;
}

/**
 * A plain directory has no worktree, so two editing sessions in it would trample each other. A session that is starting,
 * or whose turn a restart holds (`held`), has it as one at work does.
 */
export function assertPlainFolderFree(project: Project, folder: ProjectFolder, sessions: readonly Session[], recordOf: (id: string) => Live | undefined, except?: string, held: (id: string) => boolean = () => false): void {
  if (folder.isGit) return;
  for (const s of sessions) {
    if (s.startedIn !== project.id || s.id === except || resolveStartedFolder(project, s)?.id !== folder.id) continue;
    const rec = recordOf(s.id);
    if (rec?.handle?.busy() || rec?.pendingInput.size || rec?.launching || held(s.id)) throw new Refused(`${repositoryLabel(project, folder)} is a plain folder and "${s.title}" is already editing it. Plain folders allow one editing session at a time; wait for it or stop it.`);
  }
}

/**
 * What an agent is told, with its next turn, about a request the restart left unanswered. Kestrel
 * cannot ask it again: the tool call that was waiting died with the agent's process.
 */
export function lostRequestNews(request: Pick<InputRequest, 'kind' | 'title' | 'tool'>): string {
  if (request.kind === 'question') return `[Kestrel] Kestrel restarted while you were waiting for the user's answer to your question "${request.title}". It was never answered. Ask it again if you still need the answer.`;
  const tool = request.tool ? ` (${request.tool})` : '';
  return `[Kestrel] Kestrel restarted while you were waiting for the user's answer to "${request.title}"${tool}. It was never answered and that action did not run. Ask again if you still need it.`;
}

const CUT_OFF_NEWS = '[Kestrel] Kestrel restarted while you were working, so your last turn was cut off. Check what you had finished before you carry on.';

/** The id of the report that a turn of `sessionId` asked for by `askerId` was cut off: the same however often recovery runs for it. */
const cutOffReportId = (sessionId: string, askerId: string, turn: string): string => `cutoff.${sessionId}.${askerId}.${turn}`.slice(0, 200);

/** What a session hears when a session it asked for work (`ask_session`) was cut off by a restart. */
export const askCutOffNews = (title: string, id: string): string =>
  `[Kestrel] The session "${title}" (${id}) that you asked was cut off when Kestrel restarted, before it finished the turn you asked it for. The user has to reply to it to resume it; you cannot answer for it. Check its work before relying on it.`;

/**
 * The cards already open when Kestrel starts (2026-12-10): read once from the stored conversations, those of the sessions
 * in a tree first (another session's view draws them), then every other session on the lists: the feed posts what each
 * holds open (2026-12-24), and a restart must not turn an open question into a finished result. One conversation at a
 * time, in the background. A session that is not loaded later keeps what was read here until its conversation changes.
 */
export async function seedOpenCards(workspace: Workspace, loaded: (id: string) => boolean = () => false): Promise<void> {
  const state = await workspace.state();
  const linked = new Set(state.links.flatMap((l) => [l.parentId, l.childId]));
  const inTree = state.sessions.filter((s) => linked.has(s.id));
  for (const s of [...inTree, ...state.sessions.filter((x) => !linked.has(x.id))]) {
    if (loaded(s.id)) continue;
    const stored = await workspace.storedDetail(s.id);
    if (!stored || loaded(s.id)) continue;
    workspace.setOpenCards(s.id, openCardsOf(recoverFindingRelays(stored.messages)));
    workspace.setLastReply(s.id, lastReplyOf(stored.messages));
  }
}

/**
 * After a restart no agent process exists: running sessions are interrupted and open prompts
 * abandoned. Each agent hears what it lost with its next turn (the stored inbox). One of Kestrel's
 * own cards from a turn that had ended, whose step is stored as waiting, stays open and is taken up
 * when answered (runtime/turns.ts `answerStoredStep`); the session comes back as needing the user.
 * A step found being carried out was cut off part way: its card is closed and it is never run again.
 * `starting`: sessions whose first start a restart held (runtime/held-turns.ts): nothing of theirs was cut off, and it begins now.
 */
export async function interruptAfterRestart(workspace: Workspace, starting: ReadonlySet<string> = new Set()): Promise<number> {
  const state = await workspace.state();
  let n = 0;
  for (const s of state.sessions) {
    if ((s.state !== 'running' && s.state !== 'attention') || starting.has(s.id)) continue;
    const stored = await workspace.storedDetail(s.id);
    if (!stored || stored.agentSessionId === undefined) continue; // fake data, not a real session
    const ended = s.state === 'attention' && !turnUnderWay(stored.messages);
    const steps = stored.steps ?? [];
    const open = stored.messages.flatMap((m) => (m.input && !m.input.resolved ? [m.input] : []));
    // Waiting on the user with its turn done and no card a restart would close (a review's findings,
    // a failure): nothing was lost, so it stays as it was, card, note and all (Matt, 2026-11-24).
    if (ended && open.length === 0) continue;
    const kept = new Set(ended ? open.filter((i) => i.kestrel === true && survives(steps, i.id)).map((i) => i.id) : []);
    const cutOff = new Set(open.filter((i) => i.kestrel === true && steps.some((st) => st.requestId === i.id && st.status === 'taking')).map((i) => i.id));
    const closing = (id: string): string => (cutOff.has(id) ? CUT_OFF_STEP : 'Interrupted by restart');
    const messages = stored.messages.map((m) => (m.input && !m.input.resolved && !kept.has(m.input.id) ? { ...m, input: { ...m.input, resolved: closing(m.input.id) } } : { ...m, streaming: false }));
    const lost = open.flatMap((i) => (kept.has(i.id) ? [] : [cutOff.has(i.id) ? cutOffNews({ tool: i.tool ?? '', title: i.title, detail: i.detail ?? '' }) : lostRequestNews(i)]));
    const news = lost.length ? lost : s.state === 'running' ? [CUT_OFF_NEWS] : [];
    // Whoever asked it for work (`ask_session`) is waiting to hear how that turn ended: it did not. Nobody is left to
    // tell them later (the askers go with the turn), so they are told now, also where its own cards are kept; and
    // before the askers are cleared below, so a recovery that stops part way finds them again and can finish.
    // A request the cut-off turn was doing may still be in the stored queue too: the turn starts before the queue
    // without it is written (runtime/turns.ts `sendQueued`). It is reported as cut off here, so its queued copy goes:
    // left there, it would run again when the session is resumed, after its asker was told it will not be done.
    const cutOffAsks = new Set((stored.asks ?? []).map((x) => x.id));
    const queued = (stored.queue?.items ?? []).filter((m) => !(m.from?.askId && cutOffAsks.has(m.from.askId)));
    for (const askerId of stored.askers ?? []) {
      const news = askCutOffNews(s.title, s.id);
      const asker = await workspace.storedDetail(askerId);
      if (asker) {
        // Once, though this may run again after a recovery that did not finish.
        if (!(asker.inbox ?? []).includes(news)) await workspace.setDetail(askerId, { inbox: [...(asker.inbox ?? []), news], wakeOwed: true });
        continue;
      }
      // An asker on another computer: the same words, held for it as a turn's report is, naming the requests of its
      // that were being done, so what waits on them there (a review holding for a fix) is settled and it can go on.
      const asks = (stored.asks ?? []).filter((x) => x.who === askerId).map((x) => x.id);
      await workspace.updateElsewhere((r) => {
        const listener = r.listeners.find((l) => l.targetId === s.id && l.whoId === askerId && l.as === 'asker');
        if (!listener) return null;
        // The same id each time this turn's cut-off is reported: held once here, and taken once there.
        const report: HeldReport = { id: cutOffReportId(s.id, askerId, asks[0] ?? String(stored.messages.length)), fromId: s.id, toId: askerId, machine: listener.machine, as: 'asker', text: news, ...(asks.length ? { asks } : {}), at: Date.now() };
        // Its relation goes unless more of its work still waits in this session's queue, to be done and reported later.
        const more = queued.some((m) => m.from?.sessionId === askerId && m.from.kind === 'work');
        return withHeld(more ? r : withoutListener(r, listener), report);
      });
    }
    await workspace.setDetail(s.id, { messages, steps: steps.filter((st) => kept.has(st.requestId)), ...(news.length ? { inbox: [...(stored.inbox ?? []), ...news] } : {}), askers: [], recordAskers: [], asks: [], ...(stored.queue && queued.length !== stored.queue.items.length ? { queue: { ...stored.queue, items: queued } } : {}) });
    workspace.setPendingInputs(s.id, [...kept]);
    // Its cards are still there to answer: it needs the user, as before the restart.
    const first = open.find((i) => kept.has(i.id));
    if (first) {
      await workspace.setState(s.id, 'attention', `Needs you · ${first.title}`);
      continue;
    }
    await workspace.setState(s.id, 'interrupted', 'Interrupted · server restarted. Reply to resume.');
    n++;
  }
  return n;
}
