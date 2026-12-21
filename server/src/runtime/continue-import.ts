// Continuing an imported session (docs/designs/import.md, section 6): the first message the user sends
// in it. Where it runs is prepared as a new session's bring-up prepares it (runtime/carry-over.ts, the
// same step `move_to_project` uses): in a git project a worktree cut from the source's branch while that
// branch exists, else from the project's start base; in a plain folder the folder; with no project the
// scratch folder, read-only. Then the agent forks its own conversation there (each adapter's `fork`, as
// Fork does) and the copy's id, the mode and the worktree are stored with `continuedAt` in one write
// (`Workspace.markImportContinued`). The source is only read. Until that write the session is imported as
// it was: a failure removes whatever was made and puts the stored conversation back. After it nothing is
// undone: a later step that fails is said in the conversation.
import { existsSync } from 'node:fs';
import { git, uncommittedFiles, type WorktreeStart } from '../git.ts';
import { AGENT_LABEL, type Project, type ProjectFolder, type Session, type SessionSettings } from '@kestrel/agent-contract/model';
import { tildePath } from '../shared/project-search.ts';
import type { StoredDetail } from '../persistence/types.ts';
import { DEFAULT_REMOTE, type GitDefaults } from '@kestrel/git-defaults';
import { continuedForAgent, continuedLines, sourceGoneRefusal, type ContinuedAt } from '@kestrel/agent-host/shared/imported-sessions';
import { remoteStartPermission } from '@kestrel/agent-contract/shared/permissions';
import { effectiveBase } from '../shared/start-base.ts';
import { choicesFor, storedRemembered } from '@kestrel/agent-contract/shared/sticky-controls';
import { defaultBranchOf } from '../start-base/check.ts';
import { Refused } from '../workspace.ts';
import type { BringUpHost } from './bring-up.ts';
import { carryInto, type CarriedTo } from './carry-over.ts';
import { chosenFolder } from './projects.ts';
import { newRecord, type Live } from './record.ts';

export type ContinueHost = Pick<BringUpHost, 'workspace' | 'adapters' | 'records' | 'dataDir' | 'gitPrefs' | 'baseRefresh' | 'startBase' | 'gitDefaults' | 'projectEnv' | 'projectScripts' | 'notice' | 'onEvent' | 'scratch' | 'checkPlainFolderFree' | 'upkeep' | 'idle' | 'commands'>;

/** Continuings under way, per runtime (its `records`): a second message waits for the first's. */
const underWay = new WeakMap<Map<string, Live>, Map<string, Promise<Live>>>();

/** The continuing of this session under way, if any: what its live record will be. */
export function continuing(host: Pick<ContinueHost, 'records'>, sessionId: string): Promise<Live> | undefined {
  return underWay.get(host.records)?.get(sessionId);
}

/**
 * Carry `session`, imported and not continued, on in Kestrel. Answers its live record, with the agent's copy
 * as `agentSessionId` and the lines under the card shown; the caller then sends the turn, which resumes the
 * copy. Refused with the reason, leaving the session imported and its conversation as it was.
 */
export function continueImported(host: ContinueHost, session: Session): Promise<Live> {
  let held = underWay.get(host.records);
  if (!held) underWay.set(host.records, (held = new Map()));
  const running = held.get(session.id);
  if (running) return running;
  const work = carryOn(host, session).finally(() => held.delete(session.id));
  held.set(session.id, work);
  return work;
}

async function carryOn(host: ContinueHost, session: Session): Promise<Live> {
  const from = session.importedFrom;
  if (!from || from.continuedAt !== undefined) throw new Refused(`"${session.title}" is not an imported session waiting to be carried on.`);
  const stored = await host.workspace.storedDetail(session.id);
  if (!stored) throw new Refused(`"${session.title}" has no imported conversation to carry on.`);
  const adapter = host.adapters[session.agent];
  const label = AGENT_LABEL[session.agent];
  const fork = adapter?.fork;
  if (!adapter || !fork || !adapter.foreign) throw new Refused(`${label} in Kestrel cannot carry on a conversation it did not start, so "${session.title}" cannot take a reply. Its conversation is kept as it was.`);
  // Not installed, not signed in: the reason it gives anywhere.
  const answer = adapter.availability ? await adapter.availability() : { available: true };
  if (!answer.available) throw new Refused(answer.reason ?? `${label} cannot start a session on this computer now.`);
  if (!(await adapter.foreign.has(from.id))) throw new Refused(sourceGoneRefusal(session.title, from.origin));

  const state = await host.workspace.state();
  const project = session.startedIn ? (state.projects.find((p) => p.id === session.startedIn) ?? null) : null;
  const source = project ? chosenFolder(project, session.startedFolderId) : null;
  if (project && source && !existsSync(source.path)) throw new Refused(`${source.path} no longer exists. Remove it from ${project.name} and add it again.`);
  if (project && source && !source.isGit) host.checkPlainFolderFree(project, source, state.sessions);
  const settings = await settingsFor(host, session, project);

  const rec = newRecord({ messages: stored.messages, files: stored.files, agentOutput: stored.agentOutput, kestrelTools: stored.kestrelTools, kestrelMissing: stored.kestrelMissing ?? [], settings, agentSessionId: null }, null);
  host.records.set(session.id, rec);
  await host.workspace.setState(session.id, 'running', 'Starting…');
  // The agent copies its own conversation into the folder it works in from now on, and the one write follows.
  const carried = async ({ directory, made }: CarriedTo): Promise<ContinuedAt> => {
    const copy = await fork(from.id, { from: from.folder ?? directory, to: directory }).catch((error: unknown) => {
      throw new Refused(`${label} could not carry the conversation on: ${error instanceof Error ? error.message : String(error)}`);
    });
    // Kestrel's own from the moment it exists, so the Import page never offers it, whatever happens next.
    await host.workspace.rememberAgentSessionId(copy);
    await host.workspace.markImportContinued(session.id, { agentSessionId: copy, settings, worktree: made ? { path: made.path, branch: made.branch } : null, startedIn: session.startedIn ?? null });
    rec.agentSessionId = copy;
    rec.base = made?.base ?? null;
    // After the one write nothing may throw, or carryInto would remove the worktree the row now names.
    return { oldFolder: from.folder ?? null, directory, newWorktree: made !== null, uncommittedLeft: await uncommittedLeft(from.folder ?? null, directory).catch(() => false) };
  };
  let where: ContinuedAt;
  try {
    where = project && source ? await carryInto(host, session, rec, { project, source, ...(await startOf(host, session.id, project, source, from.branch)) }, carried) : await carried({ directory: host.scratch(), made: null });
  } catch (error) {
    await putBack(host, session, rec, stored);
    throw error;
  }
  // The one write is made: nothing after it is undone. A step that fails is said, and the turn goes on.
  try {
    continuedLines(where, tildePath).forEach((line) => host.notice(session.id, line, 'info'));
    const told = continuedForAgent(where);
    if (told) rec.inbox.push(told);
    await host.upkeep.persist(session.id, rec);
  } catch (error) {
    try {
      host.notice(session.id, `It was carried on, but Kestrel could not save it all: ${error instanceof Error ? error.message : String(error)} It is saved again as the conversation goes on.`, 'warning');
    } catch {
      // Nothing more can be said here; the turn still goes on in the copy.
    }
  }
  return rec;
}

/** The mode and model a new session would start with here, never Bypass; with no project, read-only. */
function settingsFor(host: ContinueHost, session: Session, project: Project | null): Promise<SessionSettings> {
  return newSessionSettings(host, session.agent, project !== null);
}

/** What the New session box would start `agent` with here (its remembered choices), never Bypass; with no project, read-only. */
export async function newSessionSettings(host: Pick<ContinueHost, 'workspace'>, agent: Session['agent'], hasProject: boolean): Promise<SessionSettings> {
  let stored: Record<string, unknown> = {};
  try {
    const raw = await host.workspace.getUiState();
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (typeof parsed === 'object' && parsed !== null) stored = parsed as Record<string, unknown>;
  } catch {
    // Unreadable: what a new session starts with by default.
  }
  const choice = choicesFor(storedRemembered(stored), agent);
  return { model: choice.model, permission: hasProject ? remoteStartPermission(choice.permission) : 'readonly', ...(choice.effort ? { effort: choice.effort } : {}), ...(choice.fast ? { fast: true } : {}) };
}

/**
 * Where the worktree starts: the source's branch while it exists here (locally, or on the remote), with the
 * default branch as its base so its own commits read as its work; else where a new session of the project
 * starts when nobody is asked (the remembered answer, else the default branch). Nothing for a plain folder.
 */
async function startOf(host: ContinueHost, sessionId: string, project: Project, source: ProjectFolder, branch: string | undefined): Promise<{ start?: WorktreeStart }> {
  if (!source.isGit) return {};
  const defaults = await host.gitDefaults.of(project.id);
  const fromBranch = branch ? await branchStart(source.path, branch, defaults.remote || DEFAULT_REMOTE, defaults) : null;
  if (fromBranch) return { start: fromBranch };
  const base = effectiveBase(undefined, await host.startBase.remembered(project.id), 'default');
  const fresh = base === 'default' ? await host.baseRefresh.startFromDefault(source.path, defaults) : await host.baseRefresh.startFor(source.path, defaults);
  if (fresh.notice) host.notice(sessionId, fresh.notice.text, fresh.notice.level);
  return fresh.start ? { start: fresh.start } : {};
}

const commitOf = (repo: string, ref: string): Promise<string> => git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true }).then((out) => out.trim());

/** The source's branch in `repo` as a worktree start, or null when it is not there any more. */
async function branchStart(repo: string, branch: string, remote: string, defaults: GitDefaults): Promise<WorktreeStart | null> {
  if (branch.startsWith('-')) return null;
  const head = (await commitOf(repo, `refs/heads/${branch}`)) || (await commitOf(repo, `refs/remotes/${remote}/${branch}`));
  if (!head) return null;
  const main = await defaultBranchOf(repo, defaults);
  const base = main ? (await git(repo, ['merge-base', head, main.ref], { allowFail: true })).trim() : '';
  return { head, base: base || head, baseRef: main?.name ?? branch };
}

/** Whether the old folder still has changes that were not committed, which the new folder does not have. */
async function uncommittedLeft(oldFolder: string | null, directory: string): Promise<boolean> {
  if (!oldFolder || oldFolder === directory || !existsSync(oldFolder)) return false;
  return (await uncommittedFiles(oldFolder).catch(() => 0)) > 0;
}

/** A continuing that failed: no live record, no Commands of its own, the stored conversation and the row's state as they were. */
async function putBack(host: ContinueHost, session: Session, rec: Live, stored: StoredDetail): Promise<void> {
  host.upkeep.cancelTimers(rec);
  if (host.records.get(session.id) === rec) host.records.delete(session.id);
  await host.idle(session.id).catch(() => undefined);
  host.upkeep.cancelTimers(rec);
  host.commands.restore(session.id, stored.commands);
  await host.workspace.restoreDetail(session.id, stored).catch(() => undefined);
  await host.workspace.setState(session.id, session.state, session.note, { stopped: session.stopped === true }).catch(() => undefined);
}
