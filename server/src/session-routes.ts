// The routes of one session's page that are not its conversation: the Details sources, the Changes pane's files, a
// document tab, the queue, the Commands pane, the request form and merge, rename, tags, archive, roles, review and fork. One
// function answers them for this computer's window (http.ts) and, in process, for another desktop of the account that
// shows the session (connect/dispatcher.ts, the desk-only operations of shared/connect-ops.ts). So a session there is
// read and acted on by exactly the checks a session here is: the same path confinement, the same refusals.
//
// Shaped like details-api.ts: the caller hands over the path parts and gets an answer, or null when the path is not
// one of these. A file's bytes come back as `{ type, bytes }`; everything else as a JSON body.
import { followupId } from '@kestrel/factories';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute } from 'node:path';
import { detailsRoute, type DetailsSources } from './details-api.ts';
import { controlsRoute } from './controls-api.ts';
import { IMAGE_TYPES } from './display.ts';
import { fileToRead, placeOf } from './file-to-read.ts';
import { OutsideFolder, listDirectory, readFileContent, resolveInside } from './files.ts';
import { organizeRoute } from './organize-api.ts';
import { createPRRoutes } from './pull-requests/create-api.ts';
import { samplePullRequests } from './pull-requests/fake.ts';
import { mergePRRoute } from './pull-requests/merge-api.ts';
import type { TitleProvider } from './agents/title-providers.ts';
import { SIDE_ASK_AGENTS, type SideAsk } from '@kestrel/agent-host/agents/side-ask';
import { TITLE_MODEL } from '@kestrel/provider-claude/adapter/title';
import { FOLLOWUP_INSTRUCTION, readFollowup } from './followup.ts';
import type { Agent, Followup } from '@kestrel/agent-contract/core';
import { turnFooters } from '@kestrel/agent-contract';
import { Refused } from '@kestrel/agent-contract/core';
import { artifactKind, artifactName, artifactPreview, keptVersions } from '@kestrel/agent-contract/artifacts';
import { BadRequest, decodedSegment, optionalId, str } from './request-fields.ts';
import type { SessionRuntime } from './runtime.ts';
import { noFolderReason } from './scope-folder.ts';
import { viewableKind } from '@kestrel/code-review';
import { FILE_CARRY_MAX } from './shared/remote-carry.ts';
import { AUTOMATIC } from '@kestrel/git-defaults';
import type { Workspace } from './workspace.ts';

/** A local picture a markdown image may point at. */
export const RAW_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

export type Body = Record<string, unknown>;
export type RouteAnswer = { status: number; body?: unknown } | { status: 200; type: string; bytes: Buffer };
/** How long one model is given to write a followup checklist from a reply. */
export const FOLLOWUP_ASK_MS = 30_000;
/** How long making a followup may take, every model tried in turn: what a remote request for one waits (remote-actions.ts). */
export const FOLLOWUP_TIMEOUT_MS = SIDE_ASK_AGENTS.length * FOLLOWUP_ASK_MS + 15_000;

export type SessionRoute = (parts: readonly string[], method: string, url: URL, read: () => Promise<Body>) => Promise<RouteAnswer | null>;

export interface SessionRouteDeps {
  workspace: Workspace;
  runtime: SessionRuntime | null;
  details: { sources: DetailsSources; sample: boolean };
  /** Who may write a request's generated text (index.ts chooses them once, for titles too). */
  writers?: readonly TitleProvider[];
  followupAsks?: Partial<Record<Agent, SideAsk>>;
}

export interface SessionRoutes {
  route: SessionRoute;
  /** A session was deleted through the route: what else goes with it here (its shells). */
  onDeleted(listener: (sessionId: string) => void): () => void;
}

/** One directory, or one file, inside a scope's folder (scope-folder.ts): the Files view, and a changed file's content. */
export async function scopeFiles(runtime: SessionRuntime, key: string, what: 'files' | 'file', url: URL): Promise<RouteAnswer> {
  const directory = await runtime.folderOf(key, url.searchParams.get('folder'));
  if (!directory || !existsSync(directory)) return { status: 404, body: { error: noFolderReason(key) } };
  const path = url.searchParams.get('path') ?? '';
  try {
    return { status: 200, body: what === 'files' ? { root: directory, entries: listDirectory(directory, path), note: await runtime.folderNote(key) } : readFileContent(directory, path) };
  } catch (error) {
    if (error instanceof OutsideFolder) return { status: 400, body: { error: error.message } };
    throw error;
  }
}

/**
 * An image file in the session's folder, for a markdown image that points at a local file, or a file card's picture,
 * which may also be in the session's own attachments folder (display.ts). A relative path is the session folder's
 * only; the attachments folder is reached by an absolute path, whether or not the session folder is on disk.
 */
async function rawImage(runtime: SessionRuntime, sessionId: string, url: URL): Promise<RouteAnswer> {
  const directory = await runtime.directoryOf(sessionId);
  if (!directory) return { status: 404, body: { error: NO_FOLDER } };
  const path = url.searchParams.get('path') ?? '';
  const type = IMAGE_TYPES[extname(path).slice(1).toLowerCase()];
  if (!type) return { status: 400, body: { error: 'Only png, jpg, gif, webp and svg images are served.' } };
  const roots = isAbsolute(path) ? [directory, runtime.attachments.sessionDir(sessionId)] : [directory];
  const file = insideOne(roots, path);
  if (!file.ok) return { status: 404, body: { error: file.error } };
  const stat = statSync(file.path);
  if (!stat.isFile()) return { status: 404, body: { error: 'That is not a file.' } };
  if (stat.size > RAW_IMAGE_MAX_BYTES) return { status: 413, body: { error: 'That image is larger than 10 MB.' } };
  return { status: 200, type, bytes: readFileSync(file.path) };
}

const NO_FOLDER = 'This session has no folder on disk.';

/** The real path of `path` under the first of `roots` that is on disk and holds it, or the first refusal. */
function insideOne(roots: string[], path: string): { ok: true; path: string } | { ok: false; error: string } {
  let first: string | null = null;
  for (const root of roots) {
    if (!existsSync(root)) continue;
    try {
      return { ok: true, path: resolveInside(root, path) };
    } catch (error) {
      if (!(error instanceof OutsideFolder)) throw error;
      first ??= error.message;
    }
  }
  return { ok: false, error: first ?? NO_FOLDER };
}

/**
 * A Markdown or PDF file the user opened to read in a tab of the session (file-to-read.ts decides which files, and
 * says why not), or where it is, for the tab.
 */
async function document(workspace: Workspace, runtime: SessionRuntime, sessionId: string, what: 'document' | 'document-place', url: URL): Promise<RouteAnswer> {
  try {
    const directory = await runtime.directoryOf(sessionId);
    const file = fileToRead(url.searchParams.get('path') ?? '', directory);
    if (what === 'document') return { status: 200, type: file.type, bytes: readFileSync(file.path) };
    const sessions = (await workspace.state()).sessions;
    return { status: 200, body: placeOf(file.path, sessionId, directory, sessions.map((s) => ({ id: s.id, title: s.title, path: s.worktreePath }))) };
  } catch (error) {
    if (error instanceof Refused) return { status: 404, body: { error: error.message } };
    throw error;
  }
}

/**
 * One file of the session whole, whatever its kind, for an app of the desktop that asked (sessions/open-elsewhere.ts).
 * By path it may be only in the session's own folder or its own attachments folder; a file a card of this conversation
 * shows may be wherever `send_file` took it from; and a Markdown or PDF file wherever its tab may read it
 * (file-to-read.ts), since that desktop reads those bytes already. Its size is checked before it is read.
 */
async function fileCopy(workspace: Workspace, runtime: SessionRuntime, sessionId: string, url: URL): Promise<RouteAnswer> {
  const path = url.searchParams.get('path') ?? '';
  const directory = await runtime.directoryOf(sessionId);
  const attachments = isAbsolute(path) ? [runtime.attachments.sessionDir(sessionId)] : [];
  let file = insideOne([...(directory ? [directory] : []), ...attachments], path);
  if (!file.ok && isAbsolute(path) && (await cardShows(workspace, runtime, sessionId, path))) file = insideOne(await runtime.display.cardFileRoots(sessionId), path);
  if (!file.ok && viewableKind(path.trim())) {
    try {
      file = { ok: true, path: fileToRead(path, directory).path };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      file = { ok: false, error: error.message };
    }
  }
  if (!file.ok) return { status: 404, body: { error: file.error } };
  const stat = statSync(file.path);
  if (!stat.isFile()) return { status: 404, body: { error: 'That is not a file.' } };
  const type = 'application/octet-stream';
  // Only how large it is, never read: the asking computer says so (remote-actions.ts `bytes`).
  if (stat.size > FILE_CARRY_MAX) return { status: 200, body: { type, tooLarge: stat.size } };
  return { status: 200, type, bytes: readFileSync(file.path) };
}

/** Whether a file card of this conversation shows exactly this path. */
async function cardShows(workspace: Workspace, runtime: SessionRuntime, sessionId: string, path: string): Promise<boolean> {
  const messages = runtime.overlay(sessionId)?.messages ?? (await workspace.detail(sessionId))?.messages ?? [];
  return messages.some((m) => m.file?.path === path);
}

/** An artifact for its tab (shared/artifacts.ts `artifactView`), or one version's bytes opened (artifacts/store.ts). */
async function artifactRoute(runtime: SessionRuntime, artifactId: string, versionId: string | null, preview = false): Promise<RouteAnswer> {
  const record = await runtime.artifacts.get(artifactId);
  if (!record) return { status: 404, body: { error: 'That artifact is not on this computer.' } };
  if (versionId === null) {
    return { status: 200, body: await runtime.artifactView(record) };
  }
  const version = keptVersions(record).find((v) => v.id === versionId);
  if (!version) return { status: 404, body: { error: 'That version is no longer kept.' } };
  try {
    if (preview) return { status: 200, body: { text: artifactPreview(artifactKind(artifactName(record), version.mediaType), await runtime.artifacts.read(record, version)) } };
    // HTML is drawn only in the sandboxed frame, from its text: never served as a page of Kestrel's own origin.
    return { status: 200, type: version.mediaType === 'text/html' ? 'text/plain; charset=utf-8' : version.mediaType, bytes: await runtime.artifacts.read(record, version) };
  } catch (error) {
    if (error instanceof Refused) return { status: 404, body: { error: error.message } };
    throw error;
  }
}

/** The routes that need the agent runtime: files, the queue, commands, roles, review and fork. Null when the path is not one. */
async function runtimeRoute(runtime: SessionRuntime, workspace: Workspace, parts: readonly string[], method: string, url: URL, read: () => Promise<Body>): Promise<RouteAnswer | null> {
  const id = parts[2]!;
  const [what, sub, action] = [parts[3], parts[4], parts[5]];
  if (parts.length === 4 && method === 'GET') {
    // The Files view of a session (a bare id is a session's scope key).
    if (what === 'files' || what === 'file') return scopeFiles(runtime, decodedSegment(id), what, url);
    if (what === 'raw') return rawImage(runtime, id, url);
    if (what === 'file-copy') return fileCopy(workspace, runtime, decodedSegment(id), url);
    if (what === 'document' || what === 'document-place') return document(workspace, runtime, id, what, url);
  }
  // An artifact opened from the conversation in a tab of the session: what is said about it, and a version's bytes, opened.
  if (what === 'artifacts' && sub && method === 'GET' && (parts.length === 5 || parts.length === 6)) return artifactRoute(runtime, decodedSegment(sub), parts.length === 6 ? decodedSegment(parts[5]!) : null);
  if (what === 'artifacts' && sub && method === 'GET' && parts.length === 7 && parts[6] === 'preview') return artifactRoute(runtime, decodedSegment(sub), decodedSegment(parts[5]!), true);
  // A review of the session's work by the Review role's agent (delegation.ts `startReview`): where it stands, and
  // starting one; with who would review it, or why nobody can: whoever wrote the code does not review it.
  if (what === 'review' && parts.length === 4 && method === 'GET') return { status: 200, body: { review: runtime.delegation.reviewOf(id), ...(await runtime.workflowReviewer(id)) } };
  if (what === 'review' && parts.length === 4 && method === 'POST') return { status: 200, body: { review: await runtime.startOwnReview(id, { comment: (await read()).comment === true }) } };
  if (what === 'review' && sub === 'stop' && parts.length === 5 && method === 'POST') {
    await runtime.stopOwnReview(decodedSegment(id), (await read()).reviewerId);
    return { status: 204 };
  }
  // A role's part started by the user from the message box (delegation.ts `startRole`).
  if (what === 'role' && parts.length === 4 && method === 'POST') {
    const body = await read();
    if (body.role !== 'design' && body.role !== 'build') throw new BadRequest('role must be design or build');
    return { status: 200, body: { session: await runtime.delegation.startRole(id, body.role, typeof body.brief === 'string' ? body.brief : '') } };
  }
  if (what === 'fork' && parts.length === 4 && method === 'POST') {
    // `turn`: the message that started the turn to fork from; absent, the end of the conversation.
    const turn = optionalId((await read()).turn, 'turn');
    return { status: 201, body: await runtime.forks.fork(id, turn ?? undefined) };
  }
  if (parts.length === 6 && sub) {
    const item = decodedSegment(sub);
    // Stop one piece of work the agent left running in the background (runtime/background.ts).
    if (method === 'POST' && what === 'background-tasks' && action === 'stop') {
      await runtime.stopBackgroundTask(id, item);
      return { status: 204 };
    }
    // The Commands pane: what one command printed, running one again, and stopping one (runtime/commands.ts).
    if (what === 'commands' && action === 'output' && method === 'GET') return { status: 200, body: await runtime.commandOutput(id, item) };
    if (what === 'commands' && action === 'retry' && method === 'POST') return { status: 200, body: { outcome: await runtime.retryCommand(id, item) } };
    if (what === 'commands' && action === 'stop' && method === 'POST') {
      await runtime.stopCommand(id, item);
      return { status: 204 };
    }
  }
  // The queue of messages written while the agent worked: send it now, or drop one message.
  if (what === 'queue' && parts.length === 5 && method === 'POST' && sub === 'send') {
    await runtime.sendQueued(id);
    return { status: 204 };
  }
  if (what === 'queue' && parts.length === 5 && method === 'DELETE' && sub) {
    await runtime.removeQueued(id, decodedSegment(sub));
    return { status: 204 };
  }
  return null;
}

/** The session-page routes, built once; see the top of this file. */
export function sessionRoutes(deps: SessionRouteDeps): SessionRoutes {
  const { workspace, runtime, details } = deps;
  const generating = new Map<string, Promise<Followup | null>>();

  async function followupRoute(id: string, turn: string, method: string, read: () => Promise<Body>): Promise<RouteAnswer> {
    if (method === 'PATCH') {
      // A change goes to the account's followups (followups/service.ts), whichever computer's session offered it.
      const followups = runtime?.followups;
      const row = followups && (await followups.view()).rows.find((candidate) => candidate.id === followupId(id, turn));
      if (!followups || !row) return { status: 404, body: { error: 'Followup not found.' } };
      const { sessionTitle: _t, plan: _p, ...followup } = await followups.patch(row, await read(), false);
      return { status: 200, body: { followup } };
    }
    const state = await workspace.state();
    const session = state.sessions.find(candidate => candidate.id === id);
    if (!runtime || !session) return { status: 404, body: { error: 'Session not found.' } };
    const loaded = await runtime.recordFor(session);
    const rec = runtime.recordOf(id) ?? loaded;
    const footer = rec && turnFooters(rec.messages, session.state === 'running').find((candidate) => candidate.fork.turn === turn);
    if (!footer || (!footer.markdown && !footer.followup) || footer.fork.imported) return { status: 404, body: { error: 'Finished reply not found.' } };

    if (footer.followup) {
      // The account's copy, with every check made since on any device (followups/service.ts); the turn's own until listed.
      const row = (await runtime.followups?.view())?.rows.find((candidate) => candidate.id === followupId(id, turn));
      if (!row) return { status: 200, body: { followup: footer.followup } };
      const { sessionTitle: _t, plan: _p, ...followup } = row;
      return { status: 200, body: { followup } };
    }
    const key = JSON.stringify([id, turn]);
    let pending = generating.get(key);
    if (!pending) {
      const reply = footer.markdown;
      if (reply.length > 40_000) return { status: 422, body: { error: 'This reply is too long to extract a followup.' } };
      const agents = [...SIDE_ASK_AGENTS].sort((a, b) => Number(b === session.agent) - Number(a === session.agent));
      const asks = agents.flatMap((agent) => {
        const ask = deps.followupAsks?.[agent];
        return ask ? [ask] : [];
      });
      if (!asks.length) return { status: 503, body: { error: 'No model is available to create a followup.' } };
      pending = (async () => {
        for (const ask of asks) {
          let followup: Followup | null;
          try {
            const { text } = await ask.ask({
              instruction: FOLLOWUP_INSTRUCTION, input: reply, model: ask.agent === 'claude' ? TITLE_MODEL : '', timeoutMs: FOLLOWUP_ASK_MS,
            });
            followup = readFollowup(text, reply);
          } catch {
            continue;
          }
          return followup && runtime.updateFollowup(session, turn, (current) => current ?? followup);
        }
        throw new Error('No usable model reply');
      })().finally(() => generating.delete(key));
      generating.set(key, pending);
    }
    try {
      return { status: 200, body: { followup: await pending } };
    } catch {
      return { status: 502, body: { error: 'Could not create a followup. Try again.' } };
    }
  }

  const deleted = new Set<(sessionId: string) => void>();
  const createPR = createPRRoutes({
    samples: details.sample ? (details.sources.samples ?? samplePullRequests()) : null,
    writers: deps.writers ?? [],
    ...(runtime ? { modelToSend: (agent, id) => runtime.modelToSend(agent, id) } : {}),
    gitDefaults: async (projectId) => (runtime ? runtime.gitDefaults.of(projectId) : AUTOMATIC),
    startWorkflow: runtime ? (session, form, branch, choices, remember) => runtime.startPRWorkflow(session, form, branch, choices, remember) : undefined,
    onCreated: (sessionId, autopilot, reviewNext) => runtime?.noteFormRequest(sessionId, autopilot, reviewNext),
  });
  /**
   * A session's own archive runs its project's archive script first; a failure stops the archive and says why, with
   * the script's output, and the same request with `skipScript` archives without it. Restoring runs nothing. Refusals
   * (a session still working, one that does not exist) are the workspace's own.
   */
  const archive = async (id: string, body: Body): Promise<RouteAnswer> => {
    const archived = body.archived !== false;
    const changed: string[] = [];
    if (runtime && archived) {
      const failure = await runtime.archiveSession(id, body.skipScript === true, Array.isArray(body.agreed) ? (body.agreed as string[]) : undefined, false, changed);
      if (failure) return { status: 409, body: { error: failure.reason, archiveScript: { output: failure.output } } };
    } else {
      await workspace.setArchived('session', id, archived, { changedIds: changed, exactRestore: body.exactRestore === true });
    }
    return body.receipt === true ? { status: 200, body: { changed } } : { status: 204 };
  };
  const route: SessionRoute = async (parts, method, url, read) => {
    if (parts[0] !== 'api' || parts[1] !== 'sessions' || !parts[2]) return null;
    if (parts.length === 5 && parts[3] === 'followup' && (method === 'POST' || method === 'PATCH')) {
      return followupRoute(decodedSegment(parts[2]), decodedSegment(parts[4]!), method, read);
    }
    const id = parts[2];
    if (parts.length === 4 && parts[3] === 'pr-workflow' && method === 'POST' && runtime) {
      const body = await read();
      if (body.action === 'cancel') await runtime.cancelPRWorkflow(decodedSegment(id), body.workflowId);
      else if (body.action === 'resume') await runtime.resumePRWorkflow(decodedSegment(id), body.index, body.number, body.workflowId, body.viaConnect === true);
      else if (body.action === 'skipCheck') await runtime.skipPRCheck(decodedSegment(id), body.workflowId, body.check, body.commit, body.viaConnect === true);
      else if (body.skip === true) return { status: 200, body: { workflowId: await runtime.skipLinkedPRWorkflow(decodedSegment(id), body.number, body.workflowId) } };
      else if (body.skip === false) await runtime.restoreLinkedPROffer(decodedSegment(id), body.number, body.workflowId);
      // `viaConnect` (connect/desk-session.ts): asked by another device, so the workflow's Mark complete keeps to what it may change.
      else await runtime.startLinkedPRWorkflow(decodedSegment(id), body.number, body.workflow, body.remember, body.workflowId, body.viaConnect === true);
      return { status: 204 };
    }
    if (parts.length === 3 && method === 'PATCH') {
      await workspace.renameSession(id, str((await read()).title, 'title', 200));
      return { status: 204 };
    }
    // Archive or restore it: what `/api/archive` does for a session, here or for any device of the account.
    if (parts.length === 4 && parts[3] === 'archive' && method === 'POST') return archive(id, await read());
    if (parts.length === 3 && method === 'DELETE' && runtime) {
      await runtime.deleteSession(id);
      for (const listener of deleted) listener(id); // its shells go with it (not before: a refused delete keeps them)
      return { status: 204 };
    }
    // Tags (organize-api.ts).
    if (parts[3] === 'tags') return organizeRoute(parts, method, read, workspace);
    // The Details sources: git status, pull requests, usage, the repository, a row's change counts (details-api.ts).
    const shown = await detailsRoute(parts, method, url, workspace, runtime ?? undefined, details.sources, details.sample);
    if (shown) return shown;
    // How full the context window is (controls-api.ts).
    if (parts[3] === 'context') return controlsRoute(parts, method, runtime);
    // The New PR form, and merging a request (pull-requests/create-api.ts, merge-api.ts).
    const created = await createPR(parts, method, read, workspace);
    if (created) return created;
    const merged = await mergePRRoute(parts, method, read, workspace, details.sample, details.sources.store);
    if (merged) return merged;
    return runtime ? runtimeRoute(runtime, workspace, parts, method, url, read) : null;
  };
  return {
    route,
    onDeleted(listener) {
      deleted.add(listener);
      return () => deleted.delete(listener);
    },
  };
}
