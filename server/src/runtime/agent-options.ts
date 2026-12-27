import { localAgentProject } from '@kestrel/agent-contract/factories';
// The options a session's agent runs with (runtime/start-options.ts builds the common part): where
// it works, its Kestrel tools, its sandbox and signing access, and the check every file edit passes
// first (`editVerdict`). Moved out of runtime.ts as it was (0.0.18).
import { agentBriefOf, type AgentBrief } from '@kestrel/agent-host/shared/agent-brief';
import { notesAtStart } from '../agent-book/notes.ts';
import { teachingText } from '@kestrel/factories';
import { defaultFactoryOf, factoryForPart, factoryLines } from '@kestrel/agent-contract/factories';
import { BUILT_IN_ROLES, partLabel, roleNamed } from '@kestrel/agent-contract/core';
import type { RolesBook } from '@kestrel/agent-host/agents/instruction';
import { noWorktreeTail } from '@kestrel/code-review';
import { guestEditRefusal, hostEditRefusal } from '@kestrel/factories';
import { hostSandboxSupport } from '@kestrel/provider-claude/adapter/sandbox-support';
import { resolveEnv } from '../project-env/resolve.ts';
import { withProjectEnv } from '../node-control/node-git-env.ts';
import { existsSync, realpathSync } from 'node:fs';
import { workingTreeIn } from '../working-tree.ts';
import { MAIN_CHECKOUT } from '@kestrel/code-review';
import { join, sep } from 'node:path';
import { resolveReal } from '@kestrel/agent-host/agents/confine';
import { kestrelToolName } from '@kestrel/provider-claude/adapter/map';
import type { Intercept, StartOptions, ToolAction } from '@kestrel/agent-contract';
import type { ChildOrigin } from '../delegation.ts';
import type { Project, ProjectFolder, Session, SessionSettings } from '@kestrel/agent-contract/core';
import { folderOf } from '@kestrel/agent-contract/projects';
import { PROTECTED_FILE_NAMES, protectedRefusal } from '@kestrel/agent-contract/core';
import { otherProjectHolding, otherProjectRefusal, otherWorktreeHolding, otherWorktreeRefusal, within } from '@kestrel/setup';
import { Refused } from '../workspace.ts';
import { PROJECT_FILES_READ_ONLY } from '@kestrel/agent-contract/projects';
import { heldFilesRoot } from '../connect/link/project-files-held.ts';
import type { RuntimeHost } from './host.ts';
import type { Live } from './record.ts';
import { agentStartOptions } from './start-options.ts';
import { outsideInheritFor } from './outside-inherit.ts';

/** The file tools whose target is checked before an edit (Claude's names; Codex's changes are asked as Edit). */
const EDIT_PATH_KEYS: Record<string, string> = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' };

export type OptionsHost = Pick<RuntimeHost, 'workspace' | 'dataDir' | 'sessionGitEnv' | 'browser' | 'attachments' | 'projectFiles' | 'sandboxAllow' | 'commitSigning' | 'projectEdits' | 'knowledge' | 'projectEnv' | 'mcpServers' | 'whoDoesWhat' | 'agentBook' | 'factories' | 'foreman' | 'factoryDrafts' | 'isStage' | 'records' | 'mcpAccess' | 'toolHost' | 'checkPlainFolderFree' | 'nodeProjects' | 'nodePushes' | 'accountMaterial' | 'emitLive' | 'modelToSend'>;

/** Why a session whose worktree cannot be opened cannot go on. */
function cannotContinue(session: Session, guest: boolean): string {
  if (guest) return `"${session.title}" worked in another session's worktree, which is gone, so it cannot continue.`;
  if (session.worktreeRemoved) return `The worktree of "${session.title}" was removed, so it cannot continue yet.${noWorktreeTail(session)}`;
  if (session.worktreeDiscarded) return `The worktree of "${session.title}" was discarded, so it cannot continue. Start a new session for more work.`;
  return `The worktree ${session.worktreePath} is gone, so this session cannot resume.`;
}

/** Refuses a turn in a plain folder that another session is editing, or is held to edit (`checkPlainFolderFree`). */
export async function checkFolderFree(host: Pick<OptionsHost, 'workspace' | 'checkPlainFolderFree'>, session: Pick<Session, 'id' | 'startedIn'>): Promise<void> {
  const state = await host.workspace.state();
  const project = state.projects.find((p) => p.id === session.startedIn);
  const source = project ? folderOf(project, state.sessions.find((s) => s.id === session.id)?.folderId) : null;
  if (project && source && !source.isGit) host.checkPlainFolderFree(project, source, state.sessions, session.id);
}

/**
 * The options an existing session's agent runs with: where it works, its project, its settings.
 * `forTurn`: a turn will run, so a plain folder must not be in use by another session.
 */
export async function optionsFor(host: OptionsHost, session: Session, rec: Live, forTurn = true): Promise<StartOptions> {
  const state = await host.workspace.state();
  const project = state.projects.find((p) => p.id === session.startedIn) ?? null;
  const source = project ? folderOf(project, state.sessions.find((s) => s.id === session.id)?.folderId) : null;
  // The worktree it works in: its own, or its host's for a guest (shared/working-tree.ts). When that
  // is gone it cannot go on; a session that works in the main checkout works there.
  const where = workingTreeIn(state, { ...session, hostId: session.hostId ?? rec.guest?.hostId });
  if (!where.tree && where.reason !== MAIN_CHECKOUT) throw new Refused(cannotContinue(session, where.host !== null || rec.guest !== null));
  const directory = where.tree?.path ?? source?.path ?? join(host.dataDir, 'scratch');
  if (forTurn) await checkFolderFree(host, session);
  // A spawned session has no link to say another session started it: its record does.
  const settings = rec.reviewTarget && rec.settings.permission === 'bypass'
    ? { ...rec.settings, permission: 'auto' as const } : rec.settings;
  const options = await startOptions(host, session.id, directory, where.tree?.branch ?? session.branch, project, source, settings, rec.spawned ? 'spawn' : undefined);
  // What its agent is not given on purpose, so the tools endpoint (kestrel-mcp.ts) lists the same.
  rec.omitTools = options.omitTools ?? [];
  // "Allow all outside the sandbox", once chosen in this session, holds for as long as the session does.
  return rec.outsideAllowed && !rec.reviewTarget ? { ...options, outsideAllowed: true } : options;
}

/** Options for an agent (runtime/start-options.ts), with this session's Kestrel tools. */
export async function startOptions(host: OptionsHost, sessionId: string, directory: string, branch: string | null, project: Project | null, folder: ProjectFolder | null, settings: SessionSettings, origin?: ChildOrigin): Promise<StartOptions> {
  const tools = host.toolHost(sessionId);
  // Factories switched off (shared/factories-switch.ts): no agent, role, foreman or drafting block, and none of its tools.
  const factoriesOff = !host.agentBook.switch.on;
  // These independent reads can overlap. Only a scratch session needs the node's inventory.
  const [told, who, knowledge, notCloned, nodePushes] = await Promise.all([
    agentsTold(host, sessionId, project, project && folder?.isGit ? directory : null),
    host.whoDoesWhat.current(),
    host.knowledge.briefFor(project).catch(() => null),
    folder ? undefined : host.nodeProjects()?.rows().catch(() => undefined),
    host.nodePushes().catch(() => false),
  ]);
  const part = host.records.get(sessionId);
  const options = await agentStartOptions(host.workspace, {
    part, stage: host.isStage(sessionId), ...told, factoriesOff,
    sessionId, directory, branch, project, folder, settings, origin, tools,
    modelToSend: host.modelToSend,
    browserElement: (ref) => host.browser.elementName(sessionId, ref),
    attachmentsDir: host.attachments.readableDir(sessionId),
    ...(project && !project.away ? { projectFilesDir: host.projectFiles.dir(project.id) } : {}),
    material: host.accountMaterial, onProjectMissing: (missing) => noteProjectMissing(host, sessionId, missing),
    who, mcpServers: host.mcpServers, knowledge, notCloned, nodePushes,
  });
  await host.sandboxAllow.entries();
  const signing = options.confineShell ? await host.commitSigning.accessFor(directory) : undefined;
  // On a worker node the agent commits with the identity of its repository's host (runtime/session-git.ts); the
  // project's own variables, set by the person, still win, except that a project PATH keeps the node's ssh wrapper first.
  const { env: projectEnv } = await resolveEnv(await host.projectEnv.all(), project?.id ?? null, folder?.path ?? null);
  const env = withProjectEnv((await host.sessionGitEnv?.(directory)) ?? {}, projectEnv);
  // A confined session never reaches Kestrel's own credential store (shared/protected-files.ts).
  const secrets = options.confineShell ? protectedPaths(host.dataDir) : [];
  // No session writes among a project's files: only the user adds and removes them (project-material/files.ts).
  const filesRoot = join(host.dataDir, 'project-files');
  const intercept = async (action: ToolAction): Promise<Intercept> => {
    const refusal = protectedRefusal(action, secrets, (path) => resolveReal(path, directory), sep) ?? projectFilesRefusal(action, filesRoot, directory) ?? projectFilesRefusal(action, heldFilesRoot(host.dataDir), directory);
    return refusal ? { allow: false, message: refusal } : editVerdict(host, sessionId, project?.id ?? null, directory, action);
  };
  // Inheritance controls the extra Kestrel shell approval for a session another session started.
  const inherit = options.confineShell ? await outsideInheritFor(host, sessionId, settings.permission) : undefined;
  const guarded: StartOptions = { ...options, ...(Object.keys(env).length > 0 ? { env } : {}), ...(secrets.length ? { protectedFiles: secrets } : {}), intercept, sandboxAllow: host.sandboxAllow.access(), ...(signing ? { commitSigning: signing } : {}), ...(options.confineShell ? { sandboxSupport: hostSandboxSupport() } : {}), ...(inherit ? { outsideInherit: inherit } : {}) };
  const mcpAccess = host.mcpAccess();
  return mcpAccess ? { ...guarded, kestrelMcp: mcpAccess(sessionId) } : guarded;
}

/**
 * The roles that apply to a session's project and who fills each, and the agent that runs the session, at the version
 * its record says (Factories, design section 3): read from the one copy of the book, the same for every provider.
 */
async function agentsTold(host: Pick<OptionsHost, 'agentBook' | 'factories' | 'foreman' | 'factoryDrafts' | 'records' | 'workspace'>, sessionId: string, project: Project | null, gitDirectory: string | null): Promise<{ roles?: RolesBook; agent?: AgentBrief; teaching?: string[]; foreman?: string[]; drafting?: string[] }> {
  const view = await host.agentBook.inUse();
  const run = host.records.get(sessionId)?.roleRun ?? null;
  const ran = run?.agent ? view.agents.find((a) => a.id === run.agent!.id) : undefined;
  // A session teaching an agent is given that agent as the book holds it now (shared/agent-teach.ts).
  const session = (await host.workspace.state()).sessions.find((s) => s.id === sessionId);
  const teaches = session?.teaches;
  const taught = teaches ? view.agents.find((a) => a.id === teaches) : undefined;
  // A factory's foreman is given its factory's list to route from (factories/foreman.ts), the same for every provider.
  const foreman = session && host.agentBook.switch.on ? await host.foreman.blockFor(session).catch(() => null) : null;
  // A session drafting a factory is given what it may draft from (factories/drafts.ts), the same for every provider.
  const drafting = session && host.agentBook.switch.on ? await host.factoryDrafts.blockFor(session).catch(() => null) : null;
  // The repository's notes for the agent's role, when the file is there at the commit its working tree starts from
  // (agent-book/notes.ts): named in its block by path. A foreman is no agent of the book and gets none.
  const roleName = ran && run ? roleNamed(ran.def.role, view.roles)?.name ?? partLabel(run) : '';
  const notes = ran && !foreman ? await notesAtStart(gitDirectory, ran, roleName).catch(() => null) : null;
  const agent = {
    ...(foreman ? { foreman } : {}),
    ...(drafting ? { drafting } : {}),
    ...(ran && run?.agent ? { agent: { ...agentBriefOf(ran, roleName, run.agent.version), ...(notes ? { notes } : {}) } } : {}),
    ...(taught ? { teaching: teachingText(taught, roleNamed(taught.def.role, view.roles)?.name ?? taught.def.role) } : {}),
  };
  const homes = await host.factories.homes();
  if (view.agents.length === 0 && view.roles.length === BUILT_IN_ROLES.length && homes.factories.length === 0) return agent;
  const keys = !project ? [] : project.away ? (project.elsewhere?.repos ?? []) : await host.workspace.repos.ofProject(project);
  // Who fills each role is resolved where this session's own parts would be: its run's factory, else the project's default.
  const factory = factoryForPart(run?.factory ?? session?.ranBy?.factory ?? null, defaultFactoryOf(keys, homes.factories, homes.defaults));
  return { ...agent, roles: { roles: view.roles, agents: view.agents, keys, factory, ...(project && !project.away ? { localProject: localAgentProject(project.id) } : {}), factories: factoryLines(keys, homes.factories, homes.defaults) } };
}

/** What of its project's material a session's agent was not given: kept on its record and said in its header (SessionBar), only when it changed. */
function noteProjectMissing(host: Pick<OptionsHost, 'records' | 'emitLive'>, sessionId: string, missing: string[]): void {
  const rec = host.records.get(sessionId);
  if (!rec || JSON.stringify(rec.projectMissing) === JSON.stringify(missing)) return;
  rec.projectMissing = missing;
  host.emitLive(sessionId, { projectMissing: missing });
}

/** Why a file edit into a project's files folder is refused, or null when the edit is elsewhere (or no edit). */
export function projectFilesRefusal(action: ToolAction, filesRoot: string, directory: string): string | null {
  const key = EDIT_PATH_KEYS[action.tool];
  const target = key ? action.input[key] : undefined;
  if (typeof target !== 'string' || !target) return null;
  return within(resolveReal(target, directory), resolveReal(filesRoot, filesRoot)) ? PROJECT_FILES_READ_ONLY : null;
}

/** Kestrel's credential files in its data folder, by every spelling a path to them resolves to. */
export function protectedPaths(dataDir: string): string[] {
  const dirs = [...new Set([dataDir, existsSync(dataDir) ? realpathSync(dataDir) : dataDir])];
  return dirs.flatMap((dir) => PROTECTED_FILE_NAMES.map((name) => join(dir, name)));
}

/**
 * Whether a file edit may go ahead: refused, with what to do instead, when the file is inside
 * another session's worktree or another registered project and the user has not switched the
 * rule off (shared/project-edits.ts).
 * Asked by each adapter before an edit runs, in every permission mode. Only file tools carry a
 * path; a shell command cannot be checked this way.
 */
export async function editVerdict(host: Pick<RuntimeHost, 'workspace' | 'projectEdits' | 'records'>, sessionId: string, ownProjectId: string | null, directory: string, action: ToolAction): Promise<Intercept> {
  const key = EDIT_PATH_KEYS[action.tool];
  const target = key ? action.input[key] : undefined;
  if (typeof target !== 'string' || !target) return { allow: true };
  const path = resolveReal(target, directory);
  const state = await host.workspace.state();
  // One session writes in a worktree at a time (shared/worktree-guests.ts). This holds whatever the setting below says.
  const turn = worktreeTurn(host, state.sessions, sessionId, path);
  if (turn) return turn;
  if (!(await host.projectEdits.prefs()).keepInProject) return { allow: true };
  // Another session's worktree comes first: it is nobody's to change but that session's.
  const owner = otherWorktreeHolding(path, state.sessions.filter((s) => s.id !== host.records.get(sessionId)?.guest?.hostId).map((s) => ({ id: s.id, title: s.title, worktreePath: s.worktreePath ? resolveReal(s.worktreePath, s.worktreePath) : null })), sessionId);
  if (owner) return { allow: false, message: otherWorktreeRefusal(path, owner, kestrelToolName('ask_session')) };
  const projects = state.projects.map((p) => ({ id: p.id, name: p.name, folders: p.folders.map((f) => ({ path: resolveReal(f.path, f.path) })) }));
  const other = otherProjectHolding(path, projects, ownProjectId);
  return other ? { allow: false, message: otherProjectRefusal(path, other.name, kestrelToolName('delegate')) } : { allow: true };
}

/**
 * Whose turn it is to write in a shared worktree, for an edit to `path`: a reviewing guest never
 * writes there, a writing guest does (allowed here, ahead of the other-worktree rule), and the host
 * does not while a writing guest of its is at work. Null when the edit is no such case.
 */
function worktreeTurn(host: Pick<RuntimeHost, 'records'>, sessions: readonly Session[], sessionId: string, path: string): Intercept | null {
  const inside = (worktree: string | null): boolean => worktree !== null && within(path, resolveReal(worktree, worktree));
  const guest = host.records.get(sessionId)?.guest;
  if (guest) {
    const hostSession = sessions.find((s) => s.id === guest.hostId);
    if (!hostSession || !inside(hostSession.worktreePath)) return null;
    const refusal = guestEditRefusal(guest, path);
    return refusal ? { allow: false, message: refusal } : null;
  }
  const own = sessions.find((s) => s.id === sessionId);
  if (!own || !inside(own.worktreePath)) return null;
  const writer = sessions.find((s) => s.state === 'running' && host.records.get(s.id)?.guest?.hostId === sessionId && host.records.get(s.id)!.guest!.writes);
  return writer ? { allow: false, message: hostEditRefusal(path, { title: writer.title, id: writer.id, role: host.records.get(writer.id)!.guest!.role }) } : null;
}
