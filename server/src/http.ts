import { channelsRoute } from './notify-channels/routes.ts';
import { forPerson } from '@kestrel/agent-host/commands';
import { asHideMarks } from '@kestrel/navigation';
import { attachJobs, jobsRoute } from './jobs/routes.ts';
import { agentsRoute, attachAgents } from './agent-book/routes.ts';
import { FACTORIES_OFF } from '@kestrel/factories';

/** The first part of every Factories route under /api, refused while the switch is off. */
const FACTORIES_ROUTES: ReadonlySet<string> = new Set(['workflows', 'runs', 'workflow-inputs', 'factories', 'factory-defaults', 'factory-drafts']);
import { attachWorkflows, isRunAnswer, workflowsRoute } from './workflows/routes.ts';
import { resultsRoute } from './workflows/results-routes.ts';
import { attachFactories, factoriesRoute, factoryDraftsRoute } from './factories/routes.ts';
import { attachStores, storeDataRoute, STORE_DATA_BODY_BYTES } from './factories/store-routes.ts';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ANSWER_TEXT_MAX, ANSWERS_BODY_BYTES, QUESTION_MAX, QUESTIONS_MAX } from '@kestrel/agent-contract/core';
import { canonicalHost } from '@kestrel/agent-contract/core';
import { parseRequestRef, requestHome } from './review-requests/convert.ts';
import { originUrl } from './git.ts';
import { archiveElsewhere, archivesOnAccount, arrangeElsewhereRoute, placeElsewhere } from './arrange-elsewhere.ts';
import { importRoute } from './import/routes.ts';
import { autopilotRoute } from './pull-requests/autopilot-api.ts';
import { WORKSTREAM_NAME_MAX, WORKSTREAM_OBJECTIVE_MAX } from '@kestrel/agent-contract/delegation';
import { arrangeWorkstreamElsewhere, isViewPatch } from './workstreams/arrange-elsewhere.ts';
import { landingRoute, worktreesRoute } from './landing-api.ts';
// HTTP and WebSocket API. Thin: checks access, validates input, calls the Workspace.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { attachBearings, bearingsRoute } from './bearings/routes.ts';
import { askOfPlan, runList, runListOn } from './followups/held-ops.ts';
import { discussDecision, readDiscuss, type DiscussDeps } from './followups/discuss.ts';
import { judgedFollowup } from './followups/stays.ts';
import { staysHere } from './followups/plan-places.ts';
import { attachFollowups, followupsRoute } from './followups/routes.ts';
import { attachScopes, scopesRoute } from './scope-of-work/routes.ts';
import { isSelectableAgent, SELECTABLE_AGENTS, type Agent, type ChatMessage, type Project, type Session, type SessionView } from '@kestrel/agent-contract/core';
import { conversationStamp, whereIsMachine, type Machine } from '@kestrel/agent-contract/computers';
import { notHereRefusal } from '@kestrel/agent-contract/connect';
import { thisComputer } from '@kestrel/agent-contract/core';
import { isPermissionLevel } from '@kestrel/agent-contract/core';
import { sanitize } from '@kestrel/agent-contract/sidebar';
import { readFileSync } from 'node:fs';
import { attachmentRoute, draftRefs } from './attachments/api.ts';
import { projectMaterialRoute } from './project-material/api.ts';
import { removeAwayProject } from './projects/away-routes.ts';
import { Terminals } from './terminals/terminals.ts';
import { TerminalHost, TerminalRelay } from './terminals/across/index.ts';
import { terminalFolder } from './scope-folder.ts';
import { scopeKey } from '@kestrel/agent-contract/core';
import { terminalSocket, type TerminalMessage } from './terminals/terminal-socket.ts';
import { BrowserBridge, isBrowserMessage } from './browser-bridge.ts';
import { simRoute } from './sim-api.ts';
import { windowThingOf } from './window-routes.ts';
import { organizeRoute } from './organize-api.ts';
import { isSuggestionAnswer, suggestionRoute } from './suggestions/api.ts';
import { FORM_ANSWER_BODY_BYTES } from '@kestrel/agent-contract/workflows';
import { gitSettingsRoute } from './git-settings/api.ts';
import { loadRoutingRoute } from './load-routing/api.ts';
import { projectEditsRoute } from './project-edits/api.ts';
import { completionPrefsRoute } from './completion-prefs/api.ts';
import { completeSession } from './completion-prefs/complete-session.ts';
import { knowledgeRoute } from './knowledge/api.ts';
import { remoteStartsRoute } from './remote-starts/api.ts';
import type { StartReviewOptions } from './review-requests/start.ts';
import { isSessionIdShape } from '@kestrel/agent-contract/core';
import { startRequestedReview, startSelectedReviews } from './review-requests/start-requested.ts';
import { isBaseChoice, type BaseChoice } from '@kestrel/settings';
import { LocalWorkRequired, localWorkAnswer } from './start-base/local-work.ts';
import { startBaseRoute } from './start-base/api.ts';
import { keepAwakeRoute } from './keep-awake/api.ts';
import { whoDoesWhatRoute } from './who-does-what/api.ts';
import { cleanupPolicyRoute } from './cleanup/api.ts';
import { notificationsRoute } from './notifications/api.ts';
import { gitDefaultsRoute } from './git-defaults/api.ts';
import { sessionPresetsRoute } from './session-presets/api.ts';
import { savedActionsRoute } from './saved-actions/api.ts';
import { resolveAction, type PreviewWait } from './saved-actions/run.ts';
import { projectEnvRoute } from './project-env/api.ts';
import { mcpServersRoute } from './mcp-servers/api.ts';
import type { ProbeResult } from './mcp-servers/probe.ts';
import { projectScriptsRoute } from './project-scripts/api.ts';
import { runInstructionsRoute } from './followups/run-instructions.ts';
import { commandsKeptRoute } from './commands-kept/api.ts';
import { delegationLimitsRoute } from './limits-api.ts';
import { validTimeoutMinutes, TIMEOUT_PROBLEM } from '@kestrel/agent-contract/core';
import { reviewRoundsRoute } from './review-rounds.ts';
import { ADMITTED_WAIT_MS, restartWhenIdle } from '@kestrel/settings';
import { FACTORY_WORK_SETTING, nodeSettingRefusal, UPDATE_SETTING } from '@kestrel/agent-contract/computers';
import { quitCheckNow } from './quit-check-now.ts';
import { commitSigningRoute } from './commit-signing/api.ts';
import { crashReportsRoute } from './crash-reports/api.ts';
import { whatsNewRoute } from './whats-new/api.ts';
import type { NotesSource } from './whats-new/notes.ts';
import type { WhatsNew } from './whats-new/store.ts';
import type { CrashReportSetup } from '@kestrel/settings';
import { sandboxAllowRoute } from './sandbox-allow/api.ts';
import { projectRoute } from './project-api.ts';
import { projectPath } from '@kestrel/agent-contract/projects';
import { detailsSources, type DetailsSources } from './details-api.ts';
import { asReviewOrder, reviewRequestKey } from '@kestrel/agent-contract/reviews';
import type { ReviewRequestStore } from './review-requests/store.ts';
import { ticketsRoute, type TicketsApi } from './tickets/api.ts';
import { reviewSettingsRoute } from './review-settings/api.ts';
import { coloursRoute } from './colours/api.ts';
import { tagRoute } from './tag-actions.ts';
import { pullRequestListRoute } from './pull-request-list-api.ts';
import type { TitleProvider } from './agents/title-providers.ts';
import { onboardingRoute } from './onboarding/api.ts';
import { controlsRoute, speedFields } from './controls-api.ts';
import { signInRoute } from './sign-in-api.ts';
import { connectRoute } from './connect/link/api.ts';
import type { KestrelConnect } from './connect/link/connect.ts';
import { fileOpenRoute, openInDefaultApp, runCommand, type FileOpenDeps } from './file-open-api.ts';
import { appIcons } from './app-icons.ts';
import { hostKind, hostPlatform } from '@kestrel/agent-host/host';
import { CliUpdates } from './cli-updates.ts';
import { openersFor, type Openers } from './openers.ts';
import { isSimMessage, simSocket } from './sim-socket.ts';
import { isArchiveKind } from './shared/archive.ts';
import { switchableHere } from './mcp-servers/switchable.ts';
import { isMenuItem, sanitizeSidebar } from '@kestrel/agent-contract/sidebar';
import { checkPage } from '@kestrel/agent-contract/connect';
import { pageRefusal, transcriptPage, type PageAsk } from '@kestrel/agent-contract/sessions';
import { RemoteConversations } from './remote-conversation.ts';
import { WatchElsewhere } from './watch-elsewhere.ts';
import { chosenFolderHere, folderHere } from './account-project-here.ts';
import { createProject, existingFolder } from './project-store.ts';
import { PROJECT_NAME_MAX, projectField, sessionField, SET_ELSEWHERE, type ProjectFieldName } from './shared/account-arrangement.ts';
import { holderOf } from './account-view.ts';
import { awayProjectRoute, awayScriptsRoute } from './projects/away-routes.ts';
import { asideHeadFrom, asked, remoteActionRoute, type ActionAnswer, type RemoteActionDeps } from './sessions/remote-actions.ts';
import { pullRequestsHeld, readHeld, snapshotHeld } from './sessions/held-answers.ts';
import { remoteStartRoute, type StartComputers } from './remote-starts/start-elsewhere.ts';
import { asStartChoices, projectOn, unreachableStart, type StartComputerAnswer } from '@kestrel/agent-contract/delegation';
import { checkAccess, LOOPBACK_HOST, type AccessPolicy } from './security.ts';
import { mcpSessionOf, serveSessionMcp } from './kestrel-mcp.ts';
import { LiveChannel } from './live-channel.ts';
import { ASIDE_KEY_MAX, ASIDE_WORD, checkSubject } from '@kestrel/agent-contract/sessions';
import { FINDING_ACTIONS, isFindingAction } from './finding-actions.ts';
import { FINDING_IDS_MAX, findingTargetsProblem } from '@kestrel/agent-contract/reviews';
import { isReviewEndAction, REVIEW_END_ACTIONS } from './review-end.ts';
import { sessionAgents, sessionRoleRun } from '@kestrel/factories';
import { defaultFactoryOf } from '@kestrel/agent-contract/factories';
import { kindWrites, partOf } from '@kestrel/agent-contract/core';
import { matchingPreset } from '@kestrel/agent-contract';
import type { SessionRuntime } from './runtime.ts';
import { failureMarks, runClearRef, RUNS_SEEN_MAX } from '@kestrel/factories';
import { Refused } from '@kestrel/agent-contract/core';
import type { Workspace } from './workspace.ts';
import { NotAnswered } from '@kestrel/held';
import { sourceText, BadRequest, decodedSegment, optionalId, str } from './request-fields.ts';
import { openElsewhereRoute } from './sessions/open-elsewhere.ts';
import { scopeFiles, sessionRoutes, type SessionRoutes } from './session-routes.ts';
import { ARTIFACT_COMMAND_MAX_BYTES } from './shared/artifact-command.ts';
import { artifactRoutes, workflowArtifactsRoute } from './artifacts/routes.ts';

/** What every byte answer carries, whatever its type: never sniffed, never drawn as a page, no script, no subresource. */
export const BYTES_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Disposition': 'attachment',
  'Content-Security-Policy': "sandbox; default-src 'none'",
};
import { artifactLibraryRoute } from './artifacts/library.ts';

const MAX_BODY_BYTES = 64 * 1024;
/** A saved followup's whole outline with the details its edit is about (followups/edit.ts): a hundred items of any script fit. */
const FOLLOWUP_BODY_BYTES = 1024 * 1024;
/** A `kestrel store` request may carry a batch of records (`STORE_BATCH_BYTES_MAX`, with room for the envelope). */
const STORE_COMMAND_BODY_BYTES = 5 * 1024 * 1024;
/** What a body over the cap is refused with: a sentence the page can show as it is. */
export const BODY_TOO_LARGE = 'That is more than Kestrel takes in one request. Choose fewer and try again.';
/** Writes that land within this window go out as one broadcast. */
const BROADCAST_COALESCE_MS = 15;

async function projectAgentStart(runtime: SessionRuntime, projectId: string | null, id: string | null, roleId: string | null, prompt: string, controls: Parameters<typeof matchingPreset>[1]) {
  if (!id) {
    const role = (await runtime.agentBook.inUse()).roles.find(r => r.id === roleId);
    if (!role) throw new Refused('That role is no longer available.');
    return { roleRun: { ...partOf(role), tried: [], brief: prompt }, ...(!kindWrites(role.kind) ? { permission: 'readonly' as const } : {}) };
  }
  const [scopes, book, homes, who] = await Promise.all([runtime.agentScopes(), runtime.agentBook.inUse(), runtime.factories.homes(), runtime.whoDoesWhat.current()]);
  const project = scopes.find(p => p.projectId === projectId);
  if (!project) throw new Refused('Choose a project for this agent.');
  const factory = defaultFactoryOf(project.keys, homes.factories, homes.defaults);
  const choice = sessionAgents(project, factory, book.agents, book.roles, who.presets).find(a => a.id === id);
  if (!choice || !matchingPreset([choice.runner], controls)) throw new Refused('The project agent or its runner changed. Choose the agent again.');
  const roleRun = sessionRoleRun({ role: choice.role, runner: choice.runner, selected: choice }, prompt);
  return {
    ranBy: roleRun.agent, modelChosen: true, roleRun,
    ...(!kindWrites(choice.role.kind) ? { permission: 'readonly' as const } : {}),
  };
}

/** Effort and fast mode from a body (controls-api.ts), a bad value as a 400. */
/** The agent a new session is to teach (shared/agent-teach.ts), when it is the account's; refused with the reason otherwise. */
async function teachable(runtime: SessionRuntime, id: string): Promise<string> {
  if (!(await runtime.agentBook.view()).agents.some((a) => a.id === id)) throw new Refused('That agent is no longer in the account\'s book, so there is nothing to teach.');
  return id;
}

function speed(body: Record<string, unknown>): ReturnType<typeof speedFields> {
  try {
    return speedFields(body);
  } catch (error) {
    throw new BadRequest(error instanceof Error ? error.message : String(error));
  }
}

/** The answers of a question card: question text -> chosen label(s). The bounds are the phone's too (shared/answers.ts). */
export function answersOf(value: unknown): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new BadRequest('answers must be an object of question -> answer');
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > QUESTIONS_MAX) throw new BadRequest('answers has too many questions');
  for (const [q, a] of entries) {
    if (q.length > QUESTION_MAX) throw new BadRequest(`A question in answers is longer than ${QUESTION_MAX} characters.`);
    if (typeof a !== 'string' || a.length > ANSWER_TEXT_MAX) throw new BadRequest(`each answer must be text of at most ${ANSWER_TEXT_MAX} characters`);
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

/** A message's text, which may be empty when it carries files. */
function messageText(value: unknown, field: string, hasFiles: boolean): string {
  if (hasFiles && (value === undefined || value === null || value === '')) return '';
  return sourceText(value, field, 20_000);
}

/**
 * How large a body a session's route reads. An answer carries the agent's questions back as its keys, which together
 * may pass the general limit (shared/answers.ts); one rule for a session here and one on another computer, so a form
 * that can be answered at its own desk can be answered from any.
 */
export const sessionBodyBytes = (parts: readonly string[], method: string): number =>
  method === 'POST' && parts.length === 4 && parts[1] === 'sessions' && parts[3] === 'answer' ? ANSWERS_BODY_BYTES
    // A suggestion's answer may carry a Factory Card's form (suggestions/api.ts), here or for a session on another computer.
    : isSuggestionAnswer(parts, method) ? FORM_ANSWER_BODY_BYTES
    : MAX_BODY_BYTES;

async function readJson(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new BadRequest(BODY_TOO_LARGE);
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new BadRequest('Body must be a JSON object');
  }
}

export interface KestrelServer {
  server: Server;
  /** Some window is connected: the PR store's background refresh runs only then (pull-request-sync.ts). */
  watched(): boolean;
  /** Some window has this session open: its pull requests are asked about every few seconds. */
  watching(sessionId: string): boolean;
  listen(): Promise<void>;
  /** The port really bound: the one asked for, or the free one found for port 0. Right once `listen` has answered. */
  port(): number;
  close(): Promise<void>;
}

export interface KestrelServerOptions {
  /** The user's shells; tests pass one with a stand-in pty. */
  terminals?: Terminals;
  kind?: import('@kestrel/agent-contract/core').KestrelKind;
  /** How a saved action's preview address is waited for (saved-actions/run.ts); tests pass a stand-in. */
  actionPreview?: PreviewWait;
  /** Where the Details pane's pull requests come from; `sample` for the fake store. Default: the real sources. */
  details?: { sources: DetailsSources; sample: boolean };
  /** The requests the user was asked to review, pushed to every window (review-requests/store.ts). */
  reviewRequests?: ReviewRequestStore;
  /** The user's tickets, pushed to every window, and their routes (tickets/). */
  tickets?: TicketsApi;
  /** Kestrel Connect: its Settings routes, and its state pushed to every window (connect/link/). */
  connect?: KestrelConnect;
  /**
   * The computers a New session may run on and how they are asked (issue 52). Absent: Kestrel Connect's, the
   * account's other desktops over the sealed channel. Only the account preview of a checkout passes its own.
   */
  startComputers?: StartComputers;
  /** How long a start on another computer waits for its answer; `START_TIMEOUT_MS` unless a test makes it shorter. */
  startTimeoutMs?: number;
  /** How this copy reports its own failures, or null when it never does (shared/crash-reports.ts). Default: never. */
  crashReporting?: CrashReportSetup | null;
  /** What's new: the notes this copy carries and the record of what was shown, pushed to every window (whats-new/). */
  whatsNew?: { store: WhatsNew; notes: NotesSource };
  /** Who may write a generated pull request's text: the title providers (index.ts). Default: none. */
  writers?: readonly TitleProvider[];
  /** The session page's routes, shared with what another desktop asks (session-routes.ts). Default: built here. */
  sessionRoutes?: SessionRoutes;
  /** How files are opened and shown in the file manager (file-open-api.ts); tests pass a stand-in runner. Default: this computer's own way (openers.ts). */
  /** Bearings on this computer: its routes and its own channel (bearings/routes.ts). Default: none. */
  bearings?: import('./bearings/service.ts').BearingsService;
  jobs?: import('./jobs/service.ts').JobsService;
  /** The followups of every session: their routes and their own channel (followups/routes.ts). Default: none. */
  followups?: import('./followups/service.ts').FollowupsService;
  fileOpen?: Partial<Pick<FileOpenDeps, 'run' | 'editors' | 'canOpen' | 'folderApps' | 'folderAppIcons' | 'platform' | 'launch'>>;
}

export function createKestrelServer(workspace: Workspace, givenPolicy: AccessPolicy, runtime?: SessionRuntime, options: KestrelServerOptions = {}): KestrelServer {
  // Port 0 asks for any free port: the Host check and the MCP endpoints use the one really bound, so the policy is this server's own copy.
  const policy: AccessPolicy = { ...givenPolicy };
  const cliUpdates = runtime && hostKind() === 'app' && process.env.KESTREL_PACKAGED === '1' && process.env.KESTREL_FAKE !== '1'
    ? new CliUpdates(workspace, runtime) : null;
  // A session another computer runs is watched there while some window here watches it (remote-sessions.ts).
  let releaseCliRestart: (() => void) | undefined;
  const preparingReviews = new Map<string, string>();
  const live = new LiveChannel((id, watched) => void watchElsewhere(id, watched));
  const unsubscribeLive = runtime?.onLive((id, patch) => live.publish(id, patch));
  const unsubscribeRemote = options.connect?.remote.onLive((id, patch) => live.publish(id, patch));
  const send = (req: IncomingMessage, res: ServerResponse, status: number, body?: unknown) => {
    const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
    const origin = req.headers.origin;
    if (origin && policy.allowedOrigins.includes(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Vary'] = 'Origin';
      headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
      headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
    }
    if (body === undefined) {
      res.writeHead(status, headers).end();
      return;
    }
    headers['Content-Type'] = 'application/json';
    res.writeHead(status, headers).end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  /**
   * Bytes (a picture, a file, an artifact) with the same headers as `send`. The page fetches every one of them into a
   * blob, so they are never meant to be opened as a page of this origin: an SVG or HTML file visited directly is a
   * download in a sandbox, never a document that runs script beside the API (`BYTES_HEADERS`).
   */
  const sendBytes = (req: IncomingMessage, res: ServerResponse, type: string, bytes: Buffer) => {
    const headers: Record<string, string> = { 'Cache-Control': 'no-store', 'Content-Type': type, 'Content-Length': String(bytes.length), ...BYTES_HEADERS };
    const origin = req.headers.origin;
    if (origin && policy.allowedOrigins.includes(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Vary'] = 'Origin';
    }
    res.writeHead(200, headers).end(bytes);
  };
  /** Text made as it is sent, with the same headers. A failure on the way breaks the connection, so what arrived is never taken for all of it. */
  const sendPieces = async (req: IncomingMessage, res: ServerResponse, type: string, pieces: AsyncGenerator<string>) => {
    const headers: Record<string, string> = { 'Cache-Control': 'no-store', 'Content-Type': type, ...BYTES_HEADERS };
    const origin = req.headers.origin;
    if (origin && policy.allowedOrigins.includes(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Vary'] = 'Origin';
    }
    res.writeHead(200, headers);
    await pipeline(Readable.from(pieces), res).catch((error: unknown) => {
      if ((error as { code?: string }).code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('[kestrel] an answer broke off', req.method, error);
      res.destroy();
    });
  };

  // The state is serialized once per change and the same string goes to every reader.
  let stateJson: Promise<string> | null = null;
  const detailsConfig = options.details ?? { sources: detailsSources(false), sample: false };
  const sessionPage = options.sessionRoutes ?? sessionRoutes({ workspace, runtime: runtime ?? null, details: detailsConfig, writers: options.writers ?? [] });
  // Found once: which apps are installed does not change while Kestrel runs.
  let found: Openers | null = null;
  const openers = (): Openers => (found ??= openersFor(options.fileOpen?.platform ?? hostPlatform()));
  let folderAppIcons: Promise<Record<string, string>> | null = null;
  const fileOpen: Omit<FileOpenDeps, 'directoryOf' | 'folderOf' | 'openIn'> = {
    // Read once: an app's icon does not change while Kestrel runs.
    // An app's own icon is read from its bundle, which only a Mac has: elsewhere the menu shows names alone.
    folderAppIcons: options.fileOpen?.folderAppIcons ?? (() => (folderAppIcons ??= openers().platform === 'mac' ? appIcons(fileOpen.folderApps().map((a) => ({ id: a.id, app: a.iconApp ?? a.app }))) : Promise.resolve({}))),
    folderApps: options.fileOpen?.folderApps ?? (() => openers().folderApps),
    run: options.fileOpen?.run ?? runCommand,
    editors: options.fileOpen?.editors ?? (() => openers().editors),
    canOpen: options.fileOpen?.canOpen ?? true,
    platform: options.fileOpen?.platform ?? hostPlatform(),
    launch: options.fileOpen?.launch ?? { openFile: (editor, file) => openers().openFile(editor, file), reveal: (target) => openers().reveal(target), openFolder: (app, folder) => openers().openFolder(app, folder) },
  };
  // A window is sent this computer's sessions and the account's other computers' (`Workspace.view`).
  const currentStateJson = () => (stateJson ??= workspace.view().then((s) => JSON.stringify(s)));

  /** A session that runs on another computer of the account, with that machine; null for this computer's own, and for none. */
  async function remoteSession(id: string): Promise<{ session: SessionView; machine: Machine; archived: boolean } | null> {
    const view = await workspace.view();
    if (!view.machines) return null;
    // An archived one too: it is restored, or opened from Archived, through its machine.
    const shown = view.sessions.find((s) => s.id === id && s.runsOn);
    const session = shown ?? view.archived.sessions.find((s) => s.id === id && s.runsOn);
    if (!session?.runsOn) return null;
    return { session, machine: whereIsMachine(session.runsOn, view.machines), archived: !shown };
  }

  /** A project another computer of the account has and no folder of this one is (account-view.ts), or null. */
  async function awayProject(id: unknown): Promise<Project | null> {
    if (typeof id !== 'string' || id.length === 0) return null;
    const view = await workspace.view();
    // An archived one too: it is restored, renamed or opened from Archived like any other.
    return [...view.projects, ...view.archived.projects].find((p) => p.id === id && p.away) ?? null;
  }
  const here = () => thisComputer(options.fileOpen?.platform ?? hostPlatform());

  /**
   * Renames or archives a project only another computer has, here: the account's field for it set from a computer that
   * does not hold it, stamped now (shared/account-arrangement.ts, `projectField`). Nothing is asked of the computers that
   * hold it; each takes it from the account when it next reads it.
   */
  async function arrangeAwayProject(project: Project, field: ProjectFieldName, value: string | boolean): Promise<void> {
    await workspace.arrangement.setElsewhere({ [projectField(project.id, field, SET_ELSEWHERE)]: value });
  }

  /**
   * Remote conversations: the account's copy at once, the other computer asked only when it may have more, and
   * what it answers sent on the session's live channel (remote-conversation.ts).
   */
  const remoteConversations = new RemoteConversations({
    read: options.connect && runtime ? (_machine, id, page, opts) => readHeld(runtime.held, id, page, opts) : null,
    kept: async (id) => {
      const kept = await options.connect?.replica?.conversation(id);
      if (kept) return { messages: kept.messages, current: kept.current, readAt: kept.readAt, stamp: conversationStamp(kept.head), ...(kept.head.settings ? { settings: kept.head.settings } : {}) };
      // No account link here: the copy is whatever was kept, current when it was read whole at its head's stamp.
      const [head, mark] = await Promise.all([workspace.account.head(id), workspace.account.detailMark(id)]);
      const stamp = head ? conversationStamp(head) : undefined;
      return { messages: await workspace.account.messages(id), current: stamp !== undefined && mark?.stamp === stamp, readAt: mark?.readAt ?? null, ...(stamp ? { stamp } : {}), ...(head?.settings ? { settings: head.settings } : {}) };
    },
    publish: (id, messages) => live.publish(id, { messages }),
    beingMade: (id) => workspace.account.isProvisional(id),
  });

  /** Its conversation, whole or a page; `again` when the person pressed Try again. */
  function remoteRead(found: { session: SessionView; machine: Machine }, ask: PageAsk | null, again: boolean) {
    return remoteConversations.detail(found.session, found.machine, ask, again);
  }

  /**
   * A session another computer just made from one of its own at this window's word (a fork): listed here at once, from
   * the head it was made from, until its own head arrives in the change feed (as a start elsewhere is, remote-start.ts).
   */
  async function listedThere(machine: Machine, fromId: string, made: Record<string, unknown>): Promise<void> {
    const from = await workspace.account.head(fromId);
    if (!from || typeof made.id !== 'string' || !made.id) return;
    const now = Date.now();
    const title = typeof made.title === 'string' && made.title ? made.title : from.title;
    const { hostId: _guestOf, ...head } = from;
    await workspace.account.started(machine, { ...head, id: made.id, title, state: 'running', note: '', request: null, stopped: undefined, completedAt: undefined, createdAt: now, updatedAt: now, lastActivityAt: now, messages: 0, chunks: 0 });
    // Made there already: an ordinary head, not one waiting on an answer.
    workspace.account.answered(made.id);
  }

  /**
   * A sidebar another computer just made of one of its sessions at this window's word: drawn in its pane here at once,
   * from the parent's head, until its own head arrives in the change feed. Never over a head that computer sent.
   */
  async function listedAsideThere(machine: Machine, parentId: string, made: Record<string, unknown>, replaced: string | null): Promise<Record<string, unknown> | null> {
    // Made again with another agent: the one that computer said it replaced is gone, whether or not its head ever
    // reached the feed. Only that one: a late answer never takes away a newer sidebar of the same key.
    const parent = await workspace.account.head(parentId);
    if (replaced) await workspace.account.replaced(machine.id, [replaced]);
    const head = parent && asideHeadFrom(parent, made, Date.now());
    if (!head?.aside) return null;
    // Never one dropped here already (replaced, or deleted in the feed), nor one a newer sidebar of the same parent and
    // key replaced: a late answer does not bring it back, and the window is given the current one instead.
    await workspace.account.started(machine, head);
    workspace.account.answered(head.id);
    const of = head.aside;
    const listed = (await workspace.view()).sessions.filter((s) => s.aside && s.aside.sessionId === of.sessionId && s.aside.key === of.key);
    if (listed.some((s) => s.id === head.id)) return null;
    const current = listed.sort((a, b) => (b.aside!.order ?? 0) - (a.aside!.order ?? 0))[0];
    if (!current) throw new Refused(`That ${ASIDE_WORD} was replaced on ${machine.name} in the meantime. Open it again.`);
    return current as unknown as Record<string, unknown>;
  }

  /** A project as the window lists it, as `machine` knows it (its id there and its name), or null when it has none. */
  async function projectThere(projectId: string, machine: string): Promise<{ id: string; name: string } | null> {
    const project = (await workspace.view()).projects.find((p) => p.id === projectId);
    const there = project ? projectOn(project, machine) : undefined;
    return project && there ? { id: there, name: project.name } : null;
  }
  /** Why a session another computer runs cannot be acted on from here: no agent runtime, so no funnel to carry it. */
  const NO_RUNTIME_TO_CARRY = 'Kestrel has no agent runtime running here, so it cannot reach the computer that runs this session.';
  /** How a session on another computer is acted on there, through the funnel, or null with no runtime. */
  function remoteDeps(): RemoteActionDeps | null {
    return runtime ? { perform: (op, args, opts) => runtime.held.perform(op, args, opts), drafts: runtime.attachments, listed: listedThere, listedAside: listedAsideThere, projectThere, placed: placeElsewhere(workspace) } : null;
  }

  /** What a sidebar about a followup's question is made with (followups/discuss.ts). */
  function discussDeps(followups: Pick<import('./followups/service.ts').FollowupsService, 'view'>, live: SessionRuntime): DiscussDeps {
    return {
      followup: async (id) => {
        // Takes in what is on a transcript only, so the book has it.
        await followups.view();
        return judgedFollowup(workspace, live.connectKeptOff, id);
      },
      sessions: async () => (await workspace.view()).sessions,
      asides: live.asides,
      agentHere: async (asked) => {
        const here = live.availableAgents().filter(isSelectableAgent);
        const agent = asked && here.includes(asked) ? asked : here[0];
        if (!agent) throw new Refused('No agent is available on this computer to talk to.');
        return agent;
      },
      openThere: async (session, request) => {
        const there = await madeElsewhere(await remoteSession(session.id));
        const deps = remoteDeps();
        if (!there || !deps) return null;
        const answer = await remoteActionRoute(['api', 'sessions', session.id, 'asides'], 'POST', async () => ({ ...request }), session.id, there.machine, deps);
        const made = answer.status === 200 && 'body' in answer ? (answer.body as { session?: Session } | undefined)?.session : undefined;
        return made ?? null;
      },
    };
  }

  /** The account's other computers a session may be started on from here (each asked through the funnel); none with no account. */
  const startSource: StartComputers | null = options.startComputers ?? (options.connect ? { list: () => options.connect!.otherComputers() } : null);
  const otherComputers = (): Machine[] => startSource?.list() ?? [];

  /** A New session sent to another computer of the account (remote-start.ts), or refused with why it cannot go. */
  async function startElsewhere(body: Record<string, unknown>): Promise<ActionAnswer> {
    const machine = typeof body.machine === 'string' ? otherComputers().find((m) => m.id === body.machine) : undefined;
    const deps = startSource && runtime ? { held: runtime.held, drafts: runtime.attachments } : null;
    if (!machine || !deps) return { status: 409, body: { error: 'That computer is not one of your account’s, or Kestrel Connect is not connected. Start the session here, or try again when it is.' } };
    // Its group is the account's arrangement (arrange-elsewhere.ts `placeElsewhere`): checked before it starts, set once it has.
    const groupId = typeof body.groupId === 'string' && body.groupId ? body.groupId : null;
    const placed = placeElsewhere(workspace);
    const misplaced = groupId ? await placed.refusal(typeof body.projectId === 'string' ? body.projectId : null, groupId) : null;
    if (misplaced) return { status: 409, body: { error: misplaced } };
    const answer = await remoteStartRoute(body, machine, {
      ...deps,
      timeoutMinutes: await workspace.sessionTimeoutMinutes(),
      projects: (await workspace.view()).projects,
      reposOf: (project) => workspace.repos.ofProject(project),
      started: (m, head) => workspace.account.started(m, head),
      withdraw: (id) => workspace.account.withdraw(id),
      answered: (id) => workspace.account.answered(id),
      now: Date.now,
      // What it published it offers: where a project it would clone is found (a worker node, item 64).
      offersOf: async (m) => (await workspace.accountOffers.view())[m.id]?.offers ?? null,
      ...(options.startTimeoutMs ? { startTimeoutMs: options.startTimeoutMs } : {}),
    });
    const id = (answer.body as { id?: unknown } | undefined)?.id;
    if (groupId && answer.status === 201 && typeof id === 'string') await placed.put(id, groupId);
    return answer;
  }

  /** What a computer of the account offers a New session, asked through the funnel (remote-starts/held-ops.ts); never directly. */
  async function askStartChoices(machine: string): Promise<{ ok: true; result: unknown } | { ok: false; reason: string | null }> {
    if (!runtime) return { ok: false, reason: null };
    try {
      return { ok: true, result: await runtime.held.perform('session.startChoices', {}, { at: machine }) };
    } catch (error) {
      // Not answered (not reached, or late): the caller says it in its own words; a refusal carries that computer's.
      if (error instanceof NotAnswered) return { ok: false, reason: null };
      if (error instanceof Refused) return { ok: false, reason: error.message };
      throw error;
    }
  }

  /** What another computer offers a New session from here: its published record, else its live `session.startChoices`; or why neither. */
  async function startChoicesOf(id: string): Promise<StartComputerAnswer> {
    const machine = otherComputers().find((m) => m.id === id);
    if (!machine || !startSource) return { ok: false, reason: 'That computer is not one of your account’s any more.' };
    // What it published on Kestrel Connect, read from this computer's own copy: at once, and whether or not it is
    // awake. It is asked directly only when it has published nothing (a Kestrel from before it did).
    const published = (await workspace.accountOffers.view())[machine.id];
    if (published) return { ok: true, choices: published.offers };
    const answer = await askStartChoices(machine.id);
    if (!answer.ok) return { ok: false, reason: answer.reason ?? unreachableStart(machine.name) };
    const choices = asStartChoices(answer.result);
    return choices ? { ok: true, choices } : { ok: false, reason: `${machine.name} answered with something Kestrel cannot read. Update Kestrel there.` };
  }

  /**
   * Sessions some window watches that run on another computer: their machine is asked to send live output while they
   * may, and nothing is asked of it about one it is still making (watch-elsewhere.ts).
   */
  const elsewhereRemote = options.connect?.remote;
  const elsewhereWatch = elsewhereRemote && new WatchElsewhere({
    remote: elsewhereRemote,
    snapshot: (id) => (runtime ? snapshotHeld(runtime.held, id) : Promise.resolve({ ok: false, reached: false, reason: NO_RUNTIME_TO_CARRY })),
    pullRequests: (machine) => (runtime ? pullRequestsHeld(runtime.held, machine) : Promise.resolve({ ok: false, reached: false, reason: NO_RUNTIME_TO_CARRY })),
    find: (id) => remoteSession(id),
    isWatched: (id) => live.isWatched(id),
    publish: (id, patch) => live.publish(id, patch),
    beingMade: (id) => workspace.account.isProvisional(id),
    readConversation: (found) => remoteConversations.follow(found.session, found.machine),
  });
  // What a test's quiesce() waits out (background/registry.ts): the snapshots and reads it asks, and its listeners' watches.
  const unregisterWatch = elsewhereWatch ? workspace.background.register(elsewhereWatch) : () => undefined;
  async function watchElsewhere(id: string, watched: boolean): Promise<void> {
    // Open here: the account's copy of its conversation is read whenever it is behind, not only once it has settled.
    options.connect?.replica?.watched(id, watched);
    await elsewhereWatch?.watch(id, watched);
  }
  // A start there was made, or taken back: what a window held back is asked now, or nothing is.
  const unsubscribeMade = workspace.account.onMade((id, made) => {
    elsewhereWatch?.background(elsewhereWatch.made(id, made));
  });

  /**
   * A session on another computer, once it is made there: one still being made (`isProvisional`) is asked nothing until
   * it is, and is then found again, so a start taken back meanwhile is no session of another computer any more.
   */
  async function madeElsewhere(found: Awaited<ReturnType<typeof remoteSession>>): Promise<Awaited<ReturnType<typeof remoteSession>>> {
    if (!found || !workspace.account.isProvisional(found.session.id)) return found;
    await workspace.account.made(found.session.id);
    return remoteSession(found.session.id);
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean); // ['api', 'sessions', ':id', 'move']
    const method = req.method ?? 'GET';
    if (parts[0] !== 'api') return send(req, res, 404, { error: 'Not found' });

    // What needs a screen is refused on a computer with none, with the reason (window-routes.ts).
    const windowThing = windowThingOf(parts, method);
    const noScreen = windowThing && runtime ? runtime.noWindow[windowThing] : null;
    if (noScreen) throw new Refused(noScreen);

    if (parts[1] === 'sessions' && method === 'GET' && parts.length === 3) {
      // `?last=N`, or `?before=<message>&limit=N`: one page of the conversation (shared/transcript-page.ts). Without them, all of it, as before.
      // `?again=1`: the person pressed Try again on a session another computer runs.
      const asked = ['last', 'before', 'limit'].filter((k) => url.searchParams.has(k));
      const ask = asked.length === 0 ? null : checkPage(Object.fromEntries(asked.map((k) => [k, k === 'before' ? url.searchParams.get(k) : Number(url.searchParams.get(k))])));
      if (ask && !ask.ok) throw new BadRequest(ask.reason);
      // A local transcript is ready independently of the account view and its project Git lookups.
      const id = decodedSegment(parts[2]!);
      const detail = await workspace.detail(id);
      if (!detail) {
        const elsewhere = await remoteSession(id);
        if (!elsewhere) return send(req, res, 404, { error: 'No such session' });
        const answer = await remoteRead(elsewhere, ask?.value ?? null, url.searchParams.get('again') === '1');
        return send(req, res, answer.status, answer.body);
      }
      runtime?.imports?.opened(detail.session);
      const whole = { ...detail, ...runtime?.overlay(id) };
      if (!ask) return send(req, res, 200, whole);
      const refusal = pageRefusal(whole.messages, ask.value);
      if (refusal) return send(req, res, 404, { error: refusal });
      const page = transcriptPage(whole.messages, ask.value);
      return send(req, res, 200, { ...whole, messages: page.messages, page: { before: page.before, total: page.total } });
    }

    if (parts[1] === 'sessions' && parts[3] === 'completion' && parts.length === 4 && method === 'POST') {
      const { complete, only, requestId } = await readJson(req);
      if (requestId !== undefined && (typeof requestId !== 'string' || !/^[\w-]{1,80}$/.test(requestId))) throw new BadRequest('Invalid completion request ID.');
      if (typeof complete !== 'boolean') throw new BadRequest('complete must be a boolean.');
      if (only !== undefined && !(Array.isArray(only) && only.every((id) => typeof id === 'string' && id.length))) throw new BadRequest('only must contain session IDs.');
      return send(req, res, 200, await completeSession(workspace, runtime?.completionPrefs ?? null, decodedSegment(parts[2]!), complete, { only, requestId }));
    }
    // A change to a followup goes to the account's followups here, whichever computer's session offered it
    // (followups/service.ts): never forwarded, since that computer has no operation for it and reads the same book.
    if (parts[1] === 'sessions' && parts[3] === 'followup' && parts.length === 5 && method === 'PATCH') {
      const answer = await sessionPage.route(parts, method, url, () => readJson(req, FOLLOWUP_BODY_BYTES));
      if (answer && !('bytes' in answer)) return send(req, res, answer.status, answer.body);
    }
    // A session's outputs are the account's artifacts, read here wherever the session runs (kestrel-artifacts.md, section 7).
    if (runtime && method === 'GET' && parts[1] === 'sessions' && parts.length === 4 && parts[3] === 'outputs') {
      const outputs = await artifactRoutes(parts, method, url, () => readJson(req), runtime.artifactRouteDeps());
      if (outputs) return send(req, res, outputs.status, outputs.body);
    }
    // So is an artifact a card of the conversation shows: its preview (asked as the card is drawn), its tab and a version's
    // bytes, by the same function as for a session here. The store fetches a version it lacks from Kestrel Connect.
    if (runtime && method === 'GET' && parts[1] === 'sessions' && parts[3] === 'artifacts' && parts.length >= 5) {
      const answer = await sessionPage.route(parts, method, url, () => readJson(req));
      if (answer) return 'bytes' in answer ? sendBytes(req, res, answer.type, answer.bytes) : send(req, res, answer.status, answer.body);
    }
    // A session another computer runs is read here and acted on there (remote-actions.ts): a route with an
    // operation of the closed list is asked of that computer, anything else is refused saying where it runs
    // (shared/machines.ts), before any route can take its id for one of this computer's.
    const listedElsewhere = parts[1] === 'sessions' && parts[2] ? await remoteSession(decodedSegment(parts[2])) : null;
    if (listedElsewhere) {
      // Its group, tags and title are the account's arrangement: changed here, nothing asked of its computer (arrange-elsewhere.ts).
      const arranged = await arrangeElsewhereRoute(parts, method, () => readJson(req), listedElsewhere.session, workspace);
      if (arranged) return arranged.body === undefined ? send(req, res, arranged.status) : send(req, res, arranged.status, arranged.body);
    }
    // Asked of that computer only once it has made the session (issue 126).
    const elsewhere = await madeElsewhere(listedElsewhere);
    if (elsewhere) {
      const deps = remoteDeps();
      if (!deps) return send(req, res, 409, { error: NO_RUNTIME_TO_CARRY });
      // Opened or shown on this computer's screen, from a copy brought here (sessions/open-elsewhere.ts).
      const bring = (path: string) => remoteActionRoute(['api', 'sessions', elsewhere.session.id, 'file-copy'], 'GET', async () => ({}), elsewhere.session.id, elsewhere.machine, deps, new URL(`http://kestrel/?path=${encodeURIComponent(path)}`));
      const openedCopy = await openElsewhereRoute(parts, method, () => readJson(req), { ...fileOpen, bring, machine: elsewhere.machine.name });
      if (openedCopy) return send(req, res, openedCopy.status, openedCopy.body);
      const held = options.connect?.held;
      if (held && !elsewhere.archived) deps.heldAttachment = (machine, sessionId, attachmentId) => held.readAttachment(machine, sessionId, attachmentId);
      const answer = await remoteActionRoute(parts, method, () => readJson(req, sessionBodyBytes(parts, method)), elsewhere.session.id, elsewhere.machine, deps, url);
      if (elsewhere.session.markedComplete && method === 'POST' && parts[3] === 'reply' && parts.length === 4 && answer.status === 200) {
        await workspace.setSessionComplete(elsewhere.session.id, false);
      }
      return 'bytes' in answer ? sendBytes(req, res, answer.type, answer.bytes) : send(req, res, answer.status, answer.body);
    }

    // The computers a New session may run on (issue 52): the account's others, and what each offers when asked.
    if (method === 'GET' && parts[1] === 'start-computers') {
      if (parts.length === 2) return send(req, res, 200, { computers: otherComputers() });
      if (parts.length === 3) return send(req, res, 200, await startChoicesOf(decodedSegment(parts[2]!)));
    }

    // A project not on this computer is listed, and nothing here may act on it as one of its own (account-sessions.md, 10.2).
    const notHere = parts[1] === 'projects' && parts[2] && method !== 'GET' ? await awayProject(decodedSegment(parts[2])) : null;
    // The one thing done to it here: the folder of this computer that is its repository becomes a project.
    if (notHere && method === 'POST' && parts.length === 4 && parts[3] === 'here') {
      const path = await chosenFolderHere(notHere, existingFolder(str((await readJson(req)).path, 'path', 4096)));
      return send(req, res, 200, await createProject(workspace, { name: notHere.name, folders: [path] }));
    }
    // Its name and its archive are the account's (`arrangedProject`): set here as a field, drawn so by every device at
    // once, and taken by each computer that holds it when it next reads the account.
    if (notHere && method === 'PATCH' && parts.length === 3) {
      const name = str((await readJson(req)).name, 'name', PROJECT_NAME_MAX).trim();
      if (!name) throw new Refused('A project needs a name.');
      await arrangeAwayProject(notHere, 'name', name);
      return send(req, res, 204);
    }
    // Its setup, folders, instructions and files: read from and carried out by a computer that holds it (projects/away-routes.ts).
    if (notHere && runtime) {
      const answer = await awayProjectRoute(notHere.id, parts, method, () => readJson(req), (args) => runtime.held.perform('project.change', args));
      if (answer) return send(req, res, answer.status, answer.body);
    }
    // Remove: on every computer that holds it, each asked by name through the funnel. What did not go is said by name.
    if (notHere && runtime && method === 'DELETE' && parts.length === 3) {
      const failed = await removeAwayProject(notHere, (machine) => runtime.held.perform('project.remove', { projectId: notHere.id }, { at: machine }));
      return failed ? send(req, res, 409, { error: failed }) : send(req, res, 204);
    }
    // Adding a file, here or to a project held elsewhere, goes on to project-material/api.ts: one route, through the
    // funnel (`project.fileAdd`), under the add id the window made so a retry adds it once.

    if (method === 'GET' && parts[1] === 'state' && parts.length === 2) return send(req, res, 200, await currentStateJson());
    // The shell's quit check (app/quit-guard.mjs): what quitting would stop, by the one rule (shared/quit-check.ts).
    if (method === 'GET' && parts[1] === 'quit-check' && parts.length === 2) return send(req, res, 200, await quitCheckNow(workspace, runtime ?? null));

    if (cliUpdates && parts[1] === 'cli-updates' && parts.length === 2) {
      if (method === 'GET') return send(req, res, 200, await cliUpdates.view(url.searchParams.has('refresh')));
      if (method === 'POST') {
        const { action, agent } = await readJson(req);
        await cliUpdates.action(action, agent);
        return send(req, res, 204);
      }
    }
    if (method === 'GET' && parts[1] === 'cli-installing' && parts.length === 2) {
      return send(req, res, 200, { restart: cliUpdates?.installing === true });
    }
    if (parts[1] === 'cli-restart-check' && parts.length === 2 && runtime) {
      if (method === 'DELETE') {
        releaseCliRestart?.();
        releaseCliRestart = undefined;
        return send(req, res, 200, { restart: false });
      }
      if (method === 'GET') {
        releaseCliRestart = runtime.holdForRestart();
        const release = releaseCliRestart;
        // Match the shell request deadline. A slow answer cannot reserve the runtime after the shell has refused.
        const settled = await runtime.admittedSettled(1000);
        const check = await quitCheckNow(workspace, runtime).catch(() => null);
        const restart = releaseCliRestart === release && settled && restartWhenIdle(true, check) && !(await cliUpdates?.blockers());
        if (!restart) release();
        return send(req, res, 200, { restart });
      }
    }
    if (method === 'GET' && parts[1] === 'update-restart-check' && parts.length === 2) {
      const settings = await runtime?.nodeSettings?.desktopUpdate();
      if (!runtime || !settings?.restartWhenIdle) return send(req, res, 200, { restart: false });
      // Reserved before the check, so no turn starts between a yes and the server stopping; released on a no.
      const release = runtime.holdForRestart();
      // A turn or session admitted just before the hold is still starting: waited for, then seen working, never as idle.
      const settled = await runtime.admittedSettled(ADMITTED_WAIT_MS);
      const restart = settled && restartWhenIdle(true, await quitCheckNow(workspace, runtime).catch(() => null)) && !(await cliUpdates?.blockers());
      if (!restart) release();
      return send(req, res, 200, { restart });
    }
    // Settings → Storage's artifacts lines (kestrel-artifacts.md section 9): what they take here and on Kestrel Connect.
    if (method === 'GET' && parts[1] === 'artifacts' && parts[2] === 'storage' && parts.length === 3 && runtime) return send(req, res, 200, await runtime.artifacts.storage());
    // `kestrel artifacts` from the app's launcher (artifacts/cli.ts): one version's bytes may ride in the request.
    if (method === 'POST' && parts[1] === 'artifacts' && parts[2] === 'command' && parts.length === 3 && runtime) {
      if (options.kind === 'node') throw new Refused('Use the node control socket for kestrel artifacts.');
      return send(req, res, 200, await runtime.artifactCommands.handle(await readJson(req, ARTIFACT_COMMAND_MAX_BYTES)));
    }
    // A session's outputs, Changes between two versions, and the user's "Use version N" (artifacts/routes.ts).
    const artifactAnswer = runtime ? await artifactRoutes(parts, method, url, () => readJson(req), runtime.artifactRouteDeps()) : null;
    if (artifactAnswer) return send(req, res, artifactAnswer.status, artifactAnswer.body);
    // The Artifacts page: the library, Add file, rename, remove and restore, and an artifact in a tab of the top strip (artifacts/library.ts).
    const libraryAnswer = runtime ? await artifactLibraryRoute(parts, method, url, req, () => readJson(req), runtime.artifactLibraryDeps(), (record) => runtime.artifactView(record)) : null;
    if (libraryAnswer) return libraryAnswer.bytes ? sendBytes(req, res, libraryAnswer.type ?? 'application/octet-stream', libraryAnswer.bytes) : send(req, res, libraryAnswer.status, libraryAnswer.body);
    // What this computer publishes for Settings elsewhere (worker-nodes.md 18.3): Storage's disk here reads it, account or not.
    if (method === 'GET' && parts[1] === 'computer' && parts.length === 2 && runtime?.nodeSettings) return send(req, res, 200, await runtime.nodeSettings.computer());
    // This computer's update switch (Settings → General), account or not; the same function as from another computer.
    if (parts[1] === 'computer' && parts[2] === 'settings' && parts.length === 3 && runtime?.nodeSettings) {
      if (method === 'GET') return send(req, res, 200, (await runtime.nodeSettings.desktopUpdate()) ?? { error: 'This computer has no update switch here.' });
      if (method === 'POST') {
        const body = await readJson(req);
        const refusal = nodeSettingRefusal(body.key, body.value);
        if (refusal || (body.key !== UPDATE_SETTING && body.key !== FACTORY_WORK_SETTING)) return send(req, res, 400, { error: refusal ?? 'Only the update switch and "Takes factory work" are changed here.' });
        await runtime.nodeSettings.set(body.key, body.value);
        return send(req, res, 200, (await runtime.nodeSettings.desktopUpdate()) ?? {});
      }
    }
    const connected = options.connect ? await connectRoute(parts, method, () => readJson(req), options.connect, workspace.accountOffers, runtime ? (op, args, at, timeoutMs) => runtime.held.perform(op, args as never, { at, ...(timeoutMs ? { timeoutMs } : {}) }) : undefined, runtime?.nodeSettings ?? undefined) : null;
    if (connected) return send(req, res, connected.status, connected.body);

    const onboarding = await onboardingRoute(parts, method, () => readJson(req), workspace.onboarding);
    if (onboarding) return send(req, res, onboarding.status, onboarding.body);

    // The simulator pane (sim-api.ts).
    const sim = runtime ? await simRoute(parts, method, () => readJson(req), runtime) : null;
    if (sim) return send(req, res, sim.status, sim.body);
    // The Import page (import/routes.ts).
    const imported = runtime ? await importRoute(parts, method, () => readJson(req), runtime.imports, workspace, url.searchParams) : null;
    if (imported) return send(req, res, imported.status, imported.body);
    // Tags and pins (organize-api.ts).
    const organized = await organizeRoute(parts, method, () => readJson(req), workspace);
    if (organized) return send(req, res, organized.status, organized.body);
    // Optional actions the agent dropped in, and the user's standing answers to them (suggestions/api.ts).
    const suggested = runtime ? await suggestionRoute(parts, method, () => readJson(req, sessionBodyBytes(parts, method)), runtime.suggestions) : null;
    if (suggested) return send(req, res, suggested.status, suggested.body);
    // Settings → Git: the branch name prefix (git-settings/api.ts).
    const gitSettings = runtime ? await gitSettingsRoute(parts, method, () => readJson(req), runtime.gitPrefs) : null;
    if (gitSettings) return send(req, res, gitSettings.status, gitSettings.body);
    // Where a new session starts when the checkout is not on its default branch (start-base/api.ts).
    const startBase = runtime ? await startBaseRoute(parts, method, () => readJson(req), workspace, runtime.startBase, (projectId) => runtime.gitDefaults.of(projectId), runtime) : null;
    if (startBase) return send(req, res, startBase.status, startBase.body);
    // A project's setup and archive scripts (project-scripts/api.ts).
    // For a project only other computers have, read from and carried out by one that holds it (projects/away-routes.ts),
    // laid over this computer's own projects' scripts.
    if (runtime && parts[1] === 'project-scripts' && parts.length === 2 && method === 'GET' && url.searchParams.has('project')) {
      const asked = url.searchParams.get('project');
      const own = await runtime.projectScripts.scripts.all();
      if (!(await awayProject(asked))) return send(req, res, 200, { scripts: own });
      const theirs = (await runtime.held.perform('project.read', { projectId: asked!, what: 'scripts' })) as { scripts?: Record<string, unknown> };
      return send(req, res, 200, { scripts: { ...own, ...(theirs.scripts ?? {}) } });
    }
    if (runtime && parts[1] === 'project-scripts' && parts.length === 2 && method === 'PUT') {
      const body = await readJson(req);
      if (await awayProject(body.projectId)) {
        const answer = await awayScriptsRoute(body, (args) => runtime.held.perform('project.change', args));
        const theirs = (answer.body as { scripts?: Record<string, unknown> }).scripts ?? {};
        return send(req, res, answer.status, { scripts: { ...(await runtime.projectScripts.scripts.all()), ...theirs } });
      }
      const answer = await projectScriptsRoute(parts, method, async () => body, workspace, runtime.projectScripts.scripts);
      if (answer) return send(req, res, answer.status, answer.body);
    }
    const projectScripts = runtime ? await projectScriptsRoute(parts, method, () => readJson(req), workspace, runtime.projectScripts.scripts) : null;
    if (projectScripts) return send(req, res, projectScripts.status, projectScripts.body);
    // Settings → Workflow → Keep awake (keep-awake/api.ts).
    const keepAwake = runtime ? await keepAwakeRoute(parts, method, () => readJson(req), runtime.keepAwake) : null;
    if (keepAwake) return send(req, res, keepAwake.status, keepAwake.body);
    // The model presets and the "Who does what" table (who-does-what/api.ts).
    const whoDoesWhat = runtime ? await whoDoesWhatRoute(parts, method, () => readJson(req), runtime.whoDoesWhat) : null;
    if (whoDoesWhat) return send(req, res, whoDoesWhat.status, whoDoesWhat.body);
    // What is done when a pull request is merged (cleanup/api.ts).
    const cleanup = runtime ? await cleanupPolicyRoute(parts, method, () => readJson(req), workspace, runtime.cleanupPrefs) : null;
    if (cleanup) return send(req, res, cleanup.status, cleanup.body);
    // Settings → Workflow → Notifications (notifications/api.ts).
    const notifications = runtime ? await notificationsRoute(parts, method, () => readJson(req), runtime.notifications) : null;
    if (notifications) return send(req, res, notifications.status, notifications.body);
    // A project's base branch and remote (git-defaults/api.ts).
    const gitDefaults = runtime ? await gitDefaultsRoute(parts, method, url.searchParams, () => readJson(req), workspace, runtime.gitDefaults) : null;
    if (gitDefaults) return send(req, res, gitDefaults.status, gitDefaults.body);
    // New session's session presets (session-presets/api.ts).
    const sessionPresets = await sessionPresetsRoute(parts, method, () => readJson(req), workspace.sessionPresets);
    if (sessionPresets) return send(req, res, sessionPresets.status, sessionPresets.body);
    // A project's saved actions (saved-actions/api.ts).
    const savedActions = runtime ? await savedActionsRoute(parts, method, () => readJson(req), workspace, runtime.savedActions) : null;
    if (savedActions) return send(req, res, savedActions.status, savedActions.body);
    // Bearings: moments, its status and its settings (bearings/routes.ts).
    const bearings = options.bearings ? await bearingsRoute(parts, method, () => readJson(req), url.searchParams, options.bearings) : null;
    if (bearings) return send(req, res, bearings.status, bearings.body);
    // The sidebar about a question in a saved followup (followups/discuss.ts).
    if (parts[1] === 'followups' && parts.length === 3 && parts[2] === 'discuss' && method === 'POST' && options.followups && runtime) {
      return send(req, res, 200, { session: await discussDecision(discussDeps(options.followups, runtime), readDiscuss(await readJson(req), isSelectableAgent)) });
    }
    if (parts[1] === 'followups' && parts.length === 3 && method === 'POST' && options.followups?.runs && (parts[2] === 'run' || parts[2] === 'plan' || parts[2] === 'undo-completion')) {
      const runs = options.followups.runs;
      const body = await readJson(req);
      if (typeof body.id !== 'string') throw new BadRequest('Choose a followup.');
      if (parts[2] === 'undo-completion') {
        if (typeof body.token !== 'string') throw new BadRequest('Choose a completion to undo.');
        await runs.undo(body.id, body.token);
        return send(req, res, 200, {});
      }
      if (!runtime) throw new Refused('Followups are not available here.');
      if (parts[2] === 'plan') {
        if (typeof body.change !== 'object' || body.change === null) throw new BadRequest('Say what to change.');
        await askOfPlan(runtime.held, body.id, body.change as Record<string, unknown>);
        // Another computer that runs the list wrote it there: its book is read before the window is told it is done.
        if (!(await runtime.followupsHere(body.id))) await runtime.elsewhere?.syncRuns?.();
        return send(req, res, 200, { plan: (await options.followups.view()).rows.find((row) => row.id === body.id)?.plan ?? null });
      }
      if (parts[2] === 'run') {
        const { on } = body;
        if (on != null && typeof on !== 'string') throw new BadRequest('Choose the computer that runs the list.');
        // The computer chosen for the orchestrator. A list that has a run is that run's computer's, whatever was chosen.
        const row = on ? (await options.followups.view()).rows.find((r) => r.id === body.id) : undefined;
        if (on && row && !row.runSessionId) {
          const answer = await runListOn({ held: runtime.held, elsewhere: runtime.elsewhere, stays: () => staysHere(runtime, workspace, row) }, row.id, on, typeof body.instructions === 'string' ? body.instructions : undefined);
          return send(req, res, 200, answer);
        }
        // Through the funnel: a list another computer is already running is asked of that computer.
        return send(req, res, 200, await runList(runtime.held, { id: body.id, machine: body.machine as string | null | undefined, ...(typeof body.instructions === 'string' ? { instructions: body.instructions } : {}) }));
      }
    }
    const jobs = options.jobs ? await jobsRoute(parts, method, () => readJson(req), options.jobs, options.writers) : null;
    if (jobs) return send(req, res, jobs.status, jobs.body);
    // Results of a workflow or an agent (workflows/results-routes.ts), behind the Factories switch.
    const results = runtime ? await resultsRoute(parts, method, url.searchParams, {
      factoriesOn: () => runtime.agentBook.switch.on,
      workflow: (id) => runtime.workflows.workflow(id),
      runs: () => runtime.workflows.runs.list(),
      agents: () => runtime.agentBook.view(),
      parts: () => workspace.agentParts.list(),
      factories: async () => (await runtime.factories.homes()).factories,
    }) : null;
    if (results) return send(req, res, results.status, results.body);
    // The account's agents and the roles the user added (agent-book/routes.ts).
    const agents = runtime ? await agentsRoute(parts, method, () => readJson(req), runtime.agentBook, () => runtime.agentScopes(), () => runtime.factoriesSwitchOffRefusal()) : null;
    if (agents) return send(req, res, agents.status, agents.body);
    // The account's notification channels (notify-channels/routes.ts): not behind the Factories switch.
    const channels = runtime ? await channelsRoute(parts, method, () => readJson(req), runtime.channels) : null;
    if (channels) return send(req, res, channels.status, channels.body);
    // Factories behind its switch (shared/factories-switch.ts): while it is off every route of theirs is refused with where
    // to turn it on (the agents' book's own routes say so themselves, as its view and the switch answer).
    if (runtime && !runtime.agentBook.switch.on && FACTORIES_ROUTES.has(parts[1] ?? '')) return send(req, res, 409, { error: FACTORIES_OFF });
    // A workflow's scripts and the version its next run uses; what a run kept and made (artifacts/routes.ts).
    const scriptsAnswer = runtime ? await workflowArtifactsRoute(parts, method, runtime.artifactRouteDeps()) : null;
    if (scriptsAnswer) return send(req, res, scriptsAnswer.status, scriptsAnswer.body);
    if (runtime && method === 'POST' && parts[1] === 'factories' && parts[2] === 'store-command' && parts.length === 3) {
      if (options.kind === 'node') throw new Refused('Use the node control socket for store commands.');
      return send(req, res, 200, await runtime.factoryStoreCommand(await readJson(req, STORE_COMMAND_BODY_BYTES)));
    }
    if (runtime && method === 'GET' && parts[1] === 'factories' && parts[3] === 'store' && parts.length <= 6) {
      const [factory, collection, id] = [parts[2], parts[4], parts[5]];
      if (id) return send(req, res, 200, await runtime.factoryStoreOperation({ op: 'get', factory, collection, id }));
      const number = (key: string) => {
        const value = url.searchParams.get(key);
        return value === null ? undefined : Number(value);
      };
      let filter: unknown;
      try {
        const raw = url.searchParams.get('filter');
        if (raw !== null) filter = JSON.parse(raw);
      } catch {
        throw new Refused('The store filter must be JSON.');
      }
      return send(req, res, 200, await runtime.factoryStoreOperation({
        op: 'list', factory, collection, offset: number('offset'), limit: number('limit'), changedSince: number('changedSince'),
        sort: url.searchParams.get('sort') ?? undefined, descending: url.searchParams.get('descending') === 'true', filter,
      }));
    }
    // A factory's Data page (factories/store-routes.ts).
    const data = runtime ? await storeDataRoute(parts, method, url.searchParams, () => readJson(req, STORE_DATA_BODY_BYTES), { browser: runtime.storeBrowser, editor: runtime.storeEditor }, (id) => runtime.factoryNamed(id)) : null;
    if (data) return 'pieces' in data ? sendPieces(req, res, 'application/json', data.pieces) : send(req, res, data.status, data.body);
    // The account's workflows and the workflows held here (workflows/routes.ts).
    // A gate's answer from the run page may carry a whole form, as a suggestion's answer may (`FORM_ANSWER_BODY_BYTES`).
    const workflows = runtime ? await workflowsRoute(parts, method, () => readJson(req, isRunAnswer(parts, method) ? FORM_ANSWER_BODY_BYTES : MAX_BODY_BYTES), runtime.workflows, runtime.workflowRunner, (id, event) => runtime.controlRun(id, event)) : null;
    if (workflows) return send(req, res, workflows.status, workflows.body);
    // The account's factories (factories/routes.ts).
    const factories = runtime ? await factoriesRoute(parts, method, () => readJson(req), runtime.factories, { hooks: runtime.factoryHooks, counts: (f, i) => runtime.hookCounts(f, i), notes: (f) => runtime.inputNotes(f), collected: async (f) => await runtime.factoryStoreLocation(f) === 'waiting' ? null : workspace.factoryStore.collected(f) }, { fromYou: (f, b) => runtime.foreman.fromYou(f, b), startByHand: (f, b) => runtime.foreman.startByHand(f, b), perform: (op, args, opts) => runtime.held.perform(op, args, opts) }) : null;
    if (factories) return send(req, res, factories.status, factories.body);
    const drafts = runtime ? await factoryDraftsRoute(parts, method, () => readJson(req), runtime.factoryDrafts, runtime.held) : null;
    if (drafts) return send(req, res, drafts.status, drafts.body);
    const followups = options.followups ? await followupsRoute(parts, method, () => readJson(req, FOLLOWUP_BODY_BYTES), options.followups) : null;
    if (followups) return send(req, res, followups.status, followups.body);
    // The Scopes of Work (scope-of-work/routes.ts).
    const scopes = await scopesRoute(parts, method, () => readJson(req), workspace.scopes, runtime ? (id, work) => runtime.scopeReceipt(id, work) : undefined);
    if (scopes) return send(req, res, scopes.status, scopes.body);
    // Variables, .env files and files copied into new worktrees (project-env/api.ts).
    const projectEnv = runtime ? await projectEnvRoute(parts, method, () => readJson(req), workspace, runtime.projectEnv) : null;
    if (projectEnv) return send(req, res, projectEnv.status, projectEnv.body);
    // Kestrel's own list of MCP servers: add, change, remove, Test (mcp-servers/api.ts). No answer carries a secret value.
    const mcp = runtime ? await mcpServersRoute(parts, method, () => readJson(req), runtime.mcpServers ? { store: runtime.mcpServers, vault: () => runtime.vault, found: runtime.mcpFound, statuses: runtime.mcpStatuses, perform: (op, args, at, timeoutMs) => runtime.held.perform(op, args as never, { at, ...(timeoutMs ? { timeoutMs } : {}) }) } : undefined) : null;
    if (mcp) return send(req, res, mcp.status, mcp.status === 204 ? undefined : mcp.body);
    // Settings → Workflow: how many commands each session keeps (commands-kept/api.ts).
    const commandsKept = runtime ? await commandsKeptRoute(parts, method, () => readJson(req), runtime.commandsKept) : null;
    if (commandsKept) return send(req, res, commandsKept.status, commandsKept.body);
    // Settings → Workflow: how a followup's run goes by default (followups/run-instructions.ts).
    const runInstructions = await runInstructionsRoute(parts, method, () => readJson(req), workspace.settings);
    if (runInstructions) return send(req, res, runInstructions.status, runInstructions.body);
    // Settings → Git: what is done with the requests the user was asked to review (review-settings/api.ts).
    if (parts.join('/') === 'api/review-auto-approve' && method === 'PUT') {
      const { selected } = await readJson(req);
      if (typeof selected !== 'boolean') throw new BadRequest('selected must be boolean');
      await workspace.arrangement.setElsewhere({ 'review|autoApprove': selected });
      return send(req, res, 200, { selected });
    }
    const reviewSettings = runtime ? await reviewSettingsRoute(parts, method, () => readJson(req), workspace, runtime.reviewPrefs) : null;
    if (reviewSettings) return send(req, res, reviewSettings.status, reviewSettings.body);
    // Settings → Colours: the review and workstream colours, and each tag's (colours/api.ts).
    const colours = runtime ? await coloursRoute(parts, method, () => readJson(req), runtime.colours) : null;
    if (colours) return send(req, res, colours.status, colours.body);
    // A tag renamed, removed from every session, or put back by Undo, with its colour and place (tag-actions.ts).
    const tagged = await tagRoute(parts, method, () => readJson(req), { workspace, colours: runtime?.colours ?? null });
    if (tagged) return send(req, res, tagged.status, tagged.body);
    // Settings → Workflow: keeping each project's edits in its own session (project-edits/api.ts).
    const projectEdits = runtime ? await projectEditsRoute(parts, method, () => readJson(req), runtime.projectEdits) : null;
    if (projectEdits) return send(req, res, projectEdits.status, projectEdits.body);
    // Settings → Workflow: load-based routing (load-routing/api.ts).
    const loadRouting = runtime ? await loadRoutingRoute(parts, method, () => readJson(req), runtime.loadRouting) : null;
    if (loadRouting) return send(req, res, loadRouting.status, loadRouting.body);
    // Settings → Workflow: what happens beside marking a session complete (completion-prefs/api.ts).
    const completionPrefs = runtime ? await completionPrefsRoute(parts, method, () => readJson(req), runtime.completionPrefs) : null;
    if (completionPrefs) return send(req, res, completionPrefs.status, completionPrefs.body);
    const knowledge = runtime ? await knowledgeRoute(parts, method, () => readJson(req), runtime.knowledge) : null;
    if (knowledge) return send(req, res, knowledge.status, knowledge.body);
    // Settings → Workflow: whether other devices of the account may start sessions here (remote-starts/api.ts).
    const remoteStarts = runtime ? await remoteStartsRoute(parts, method, () => readJson(req), runtime.remoteStarts) : null;
    if (remoteStarts) return send(req, res, remoteStarts.status, remoteStarts.body);
    // Settings → Workflow: letting a confined session's signed commits through its sandbox (commit-signing/api.ts).
    const signing = runtime ? await commitSigningRoute(parts, method, () => readJson(req), runtime.commitSigning) : null;
    if (signing) return send(req, res, signing.status, signing.body);
    // Settings → General: reporting Kestrel's own failures (crash-reports/api.ts).
    const crashReports = runtime ? await crashReportsRoute(parts, method, () => readJson(req), runtime.crashReports, options.crashReporting ?? null) : null;
    if (crashReports) return send(req, res, crashReports.status, crashReports.body);
    // What's new: the notes by release, their pictures, the switch, and "shown" (whats-new/api.ts).
    const whatsNew = options.whatsNew ? await whatsNewRoute(parts, method, () => readJson(req), options.whatsNew.store, options.whatsNew.notes) : null;
    if (whatsNew) return 'bytes' in whatsNew ? sendBytes(req, res, whatsNew.type, whatsNew.bytes) : send(req, res, whatsNew.status, whatsNew.body);
    // Settings → Workflow: the delegation limits (limits-api.ts).
    const limits = await delegationLimitsRoute(parts, method, () => readJson(req), workspace.limits);
    if (limits) return send(req, res, limits.status, limits.body);
    if (parts.length === 2 && parts[1] === 'session-timeout') {
      if (method === 'GET') return send(req, res, 200, { minutes: await workspace.sessionTimeoutMinutes() });
      if (method === 'PUT') {
        const { minutes } = await readJson(req);
        if (!validTimeoutMinutes(minutes)) return send(req, res, 400, { error: TIMEOUT_PROBLEM });
        return send(req, res, 200, { minutes: await workspace.setSessionTimeoutMinutes(minutes) });
      }
    }
    // Settings → Workflow: how many rounds a review of a session's own work runs (review-rounds.ts).
    const reviewRounds = await reviewRoundsRoute(parts, method, () => readJson(req), workspace.reviewRounds);
    if (reviewRounds) return send(req, res, reviewRounds.status, reviewRounds.body);
    // Settings → Workflow: commands and folders always allowed outside the sandbox (sandbox-allow/api.ts).
    const sandboxAllow = runtime ? await sandboxAllowRoute(parts, method, () => readJson(req), runtime.sandboxAllow) : null;
    if (sandboxAllow) return send(req, res, sandboxAllow.status, sandboxAllow.body);
    // Projects and their directories (project-api.ts).
    const projectAnswer = await projectRoute(parts, method, url, () => readJson(req), workspace, runtime);
    if (projectAnswer) return send(req, res, projectAnswer.status, projectAnswer.body);
    if (runtime && method === 'POST' && parts.length === 4 && parts[1] === 'sessions' && parts[3] === 'review-autopilot') {
      const { on, cardId, autoApprove } = await readJson(req);
      if (typeof on !== 'boolean' || (cardId !== undefined && typeof cardId !== 'string') ||
          (autoApprove !== undefined && typeof autoApprove !== 'boolean')) {
        return send(req, res, 400, { error: 'Choose whether to watch this review.' });
      }
      await runtime.reviewAutopilot.set(parts[2]!, on, cardId, autoApprove);
      return send(req, res, 200, { on });
    }
    const autopilotAnswer = await autopilotRoute(parts, method, () => readJson(req), runtime?.autopilot ?? null);
    if (autopilotAnswer) return send(req, res, autopilotAnswer.status, autopilotAnswer.body);
    // Merging a session's worktree locally, or discarding it (landing-api.ts).
    const worktrees = await worktreesRoute(parts, method, url.searchParams.get('refresh') === '1', () => readJson(req), runtime ?? null);
    if (worktrees) return send(req, res, worktrees.status, worktrees.body);
    const landed = await landingRoute(parts, method, () => readJson(req), runtime ?? null);
    if (landed) return send(req, res, landed.status, landed.body);
    // A session's page beside its conversation: Details, files, documents, the queue, commands, the request form and
    // merge, rename, delete, tags, roles, review and fork (session-routes.ts; another desktop asks the same function).
    const sessionAnswer = await sessionPage.route(parts, method, url, () => readJson(req));
    if (sessionAnswer) return 'bytes' in sessionAnswer ? sendBytes(req, res, sessionAnswer.type, sessionAnswer.bytes) : send(req, res, sessionAnswer.status, sessionAnswer.body);
    // The order the user dragged the CODE REVIEWS rows into (review-requests/store.ts).
    if (parts[1] === 'review-requests' && parts[2] === 'order' && parts.length === 3 && method === 'PUT') {
      const order = asReviewOrder((await readJson(req)).order);
      if (!order || !options.reviewRequests) return send(req, res, 400, { error: 'order must be a list of request keys.' });
      options.reviewRequests.setOrder(order);
      return send(req, res, 204, null);
    }
    // Dismiss requests the user was asked to review, or restore dismissed ones (review-requests/store.ts).
    if (parts[1] === 'review-requests' && parts[2] === 'dismissed' && parts.length === 3 && method === 'PUT') {
      const body = await readJson(req);
      const keys = asReviewOrder(body.keys);
      if (!keys || typeof body.dismissed !== 'boolean' || !options.reviewRequests) return send(req, res, 400, { error: 'Give keys, a list of request keys, and dismissed, true or false.' });
      options.reviewRequests.dismiss(keys, body.dismissed);
      return send(req, res, 200, { ok: true });
    }
    // Mark requests read, or unread again (review-requests/store.ts).
    if (parts[1] === 'review-requests' && parts[2] === 'seen' && parts.length === 3 && method === 'PUT') {
      const body = await readJson(req);
      const keys = asReviewOrder(body.keys);
      if (!keys || typeof body.seen !== 'boolean' || !options.reviewRequests) return send(req, res, 400, { error: 'Give keys, a list of request keys, and seen, true or false.' });
      options.reviewRequests.markSeen(keys, body.seen);
      return send(req, res, 200, { ok: true });
    }
    // Tickets: dismiss, mark read, a ticket's detail, Work this ticket (tickets/api.ts).
    const ticketAnswer = await ticketsRoute(parts, method, url, () => readJson(req), options.tickets);
    if (ticketAnswer) return send(req, res, ticketAnswer.status, ticketAnswer.body);
    // Start reviewing a request the user was asked to review, or open the review already started (review-requests/start.ts).
    if (parts[1] === 'review-requests' && parts[2] === 'start' && parts.length === 3 && method === 'POST') {
      if (!runtime || !options.reviewRequests) return send(req, res, 409, { error: 'Reviews need a running agent runtime.' });
      const body = await readJson(req);
      const autoPermissions = body.autoPermissions;
      if (autoPermissions !== undefined && typeof autoPermissions !== 'boolean') throw new BadRequest('autoPermissions must be true or false');
      const store = options.reviewRequests;
      const startByKey = (key: string, opts: StartReviewOptions) => startRequestedReview(store, (request, options) => runtime.startReview(request, options), key, opts);
      if (body.keys !== undefined) {
        const keys = asReviewOrder(body.keys);
        if (!keys?.length) throw new BadRequest('Choose at least one review request.');
        return send(req, res, 200, await startSelectedReviews(keys, async key => {
          const progress = (text: string) => store.setStartStatus(key, text);
          progress('Preparing review…');
          try {
            const session = await startByKey(key, { autoPermissions, progress });
            store.setStartStatus(key, null);
            return session;
          } catch (error) {
            progress(`Could not start: ${error instanceof Error ? error.message : String(error)}`);
            throw error;
          }
        }));
      }
      const startId = body.startId;
      if (startId !== undefined && !isSessionIdShape(startId)) throw new BadRequest('Invalid review session id.');
      if (startId && preparingReviews.has(startId)) throw new BadRequest('This review is already starting.');
      const progress = (status: string) => {
        if (!startId) return;
        preparingReviews.set(startId, status);
        live.publish(startId, { status });
      };
      progress('Finding the review project…');
      const opts = { autoPermissions, startId, progress };
      try {
        let key: string;
        if (body.url !== undefined) {
          const ref = parseRequestRef(str(body.url, 'url', 4096));
          if (!ref?.url || !ref.hostName || !ref.repository || !ref.number) return send(req, res, 400, { error: 'Enter a GitHub pull request or GitLab merge request link.' });
          key = reviewRequestKey({ hostName: canonicalHost(ref.hostName), repository: ref.repository, number: ref.number });
          store.setStartStatus(key, null);
          const inbox = options.reviewRequests.view();
          if (![...inbox.requests, ...inbox.approved, ...inbox.dismissed].some(row => row.key === key && row.projectId)) {
            const home = await requestHome(ref, (await workspace.state()).projects, null, originUrl);
            if (!home) return send(req, res, 409, { error: 'Add this repository as a Kestrel project to review it.' });
            progress('Reading request details…');
            const request = await runtime.requestToReview(home, ref.number, ref.url);
            return send(req, res, 201, await runtime.startReview(request, opts));
          }
        } else {
          key = str(body.key, 'key', 400);
          store.setStartStatus(key, null);
        }
        return send(req, res, 201, await startByKey(key, opts));
      } finally {
        if (startId) preparingReviews.delete(startId);
      }
    }
    // The workspace's Pull requests page: every linked request, de-duplicated (pull-request-list-api.ts).
    const requestList = await pullRequestListRoute(parts, method, url, workspace, detailsConfig.sources, detailsConfig.sample);
    if (requestList) return send(req, res, requestList.status, requestList.body);
    // Signing an agent in from Kestrel (sign-in-api.ts).
    const signedIn = await signInRoute(parts, method, () => readJson(req), runtime ?? null);
    if (signedIn) return send(req, res, signedIn.status, signedIn.body);
    // What an agent offers the controls under the message box, and a session's context window (controls-api.ts).
    const controls = await controlsRoute(parts, method, runtime ?? null);
    if (controls) return send(req, res, controls.status, controls.body);
    // Opening a session's file in an editor, or showing it in Finder (file-open-api.ts).
    const opened = runtime ? await fileOpenRoute(parts, method, () => readJson(req), { ...fileOpen, directoryOf: (id) => runtime.directoryOf(id), folderOf: (scope) => runtime.folderOf(scope), openIn: runtime.openIn }) : null;
    if (opened) return send(req, res, opened.status, opened.body);
    // A project's instructions and files (project-material/api.ts). A failure is logged without the request's
    // address or the error's text, which could name a file: nothing from them goes into a log.
    if (runtime && parts[1] === 'projects' && (parts[3] === 'instructions' || parts[3] === 'files')) {
      const material = await projectMaterialRoute(parts, method, req, url, () => readJson(req), { material: workspace.projectMaterial, files: runtime.projectFiles, across: runtime.accountMaterial, open: (path) => openInDefaultApp(fileOpen, path), carry: { fileAdd: (args) => runtime.held.performWhere('project.fileAdd', args), change: (args) => runtime.held.performWhere('project.change', args) } }).catch((error: unknown) => {
        if (error instanceof Refused || error instanceof BadRequest) throw error;
        console.error('[kestrel] project files request failed', method, (error as { code?: string }).code ?? 'unknown error');
        return { status: 500, body: { error: 'Kestrel could not do that with the project’s files.' } };
      });
      if (material) return send(req, res, material.status, material.body);
    }
    // Files the user attaches to messages (attachments/api.ts).
    const attached = runtime ? await attachmentRoute(parts, method, req, url, runtime.attachments) : null;
    if (attached) return 'bytes' in attached ? sendBytes(req, res, attached.type, attached.bytes) : send(req, res, attached.status, attached.body);

    if (parts[1] === 'folds' && method === 'DELETE' && parts.length === 4) {
      if (!runtime) throw new Refused('Session controls are unavailable.');
      return send(req, res, 200, await runtime.delegation.detachFold(decodedSegment(parts[2]!), decodedSegment(parts[3]!)));
    }
    if (parts[1] === 'folds' && method === 'POST' && parts.length === 3) {
      if (!runtime) throw new Refused('Session controls are unavailable.');
      const body = await readJson(req);
      await runtime.delegation.refold(str(body.parentId, 'parentId', 200), decodedSegment(parts[2]!), str(body.foldId, 'foldId', 200), body.parentMachine ? str(body.parentMachine, 'parentMachine', 200) : undefined);
      return send(req, res, 204);
    }

    if (parts[1] === 'sessions') {
      // A picture a tool returned, stored under the session's media folder.
      if (runtime && method === 'GET' && parts.length === 5 && parts[3] === 'media') {
        const media = runtime.display.mediaFile(parts[2]!, parts[4]!);
        if (!media) return send(req, res, 404, { error: 'No such picture' });
        return sendBytes(req, res, media.type, readFileSync(media.path));
      }
      if (method === 'POST' && parts.length === 2) {
        const body = await readJson(req);
        const projectAgent = optionalId(body.projectAgent, 'projectAgent');
        const projectRole = optionalId(body.projectRole, 'projectRole');
        if ((projectAgent || projectRole) && (!runtime || body.machine || body.purpose || body.teaches)) throw new BadRequest('Choose a project agent for a regular local session.');
        const startBranch = body.startBranch === undefined ? undefined : str(body.startBranch, 'startBranch', 200);
        if (startBranch !== undefined && (!runtime || body.purpose || body.teaches || body.base !== undefined || body.rememberBase !== undefined)) {
          throw new BadRequest('Choose a starting branch for a regular local session only.');
        }
        // The New session box named another computer of the account: started there (remote-start.ts, issue 52).
        if (body.machine !== undefined && body.machine !== null) {
          const answer = await startElsewhere(body);
          return send(req, res, answer.status, answer.body);
        }
        // A project only other computers have: started on one of them that holds it and Kestrel Connect lists.
        const startIn = await awayProject(body.projectId);
        if (startIn) {
          const holder = holderOf(startIn, otherComputers());
          if (!holder) return send(req, res, 409, { error: notHereRefusal(startIn, here()) });
          const answer = await startElsewhere({ ...body, machine: holder.id });
          return send(req, res, answer.status, answer.body);
        }
        const agent = body.agent as Agent;
        if (!isSelectableAgent(agent)) throw new BadRequest(`agent must be ${SELECTABLE_AGENTS.join(', ')}`);
        if (runtime) {
          const model = body.model === undefined ? undefined : str(body.model, 'model', 80);
          if (body.permission !== undefined && !isPermissionLevel(body.permission)) throw new BadRequest('permission must be auto, ask, edits, plan, readonly or bypass');
          const draft = draftRefs(body);
          if (body.base !== undefined && !isBaseChoice(body.base)) throw new BadRequest('base must be "default" or "current"');
          if (body.rememberBase !== undefined && typeof body.rememberBase !== 'boolean') throw new BadRequest('rememberBase must be true or false');
          const base = body.base === undefined ? {} : { base: body.base as BaseChoice, rememberBase: body.rememberBase === true };
          const projectId = optionalId(body.projectId, 'projectId');
          const prompt = messageText(body.prompt, 'prompt', draft !== null);
          const speedOptions = speed(body);
          const assignment = projectAgent || projectRole ? await projectAgentStart(runtime, projectId, projectAgent, projectRole, prompt, { agent, model: model ?? '', ...speedOptions }) : {};
          const session = await runtime.start({ agent, projectId, folderId: optionalId(body.folderId, 'folderId'), prompt, draft, model, permission: body.permission as never, ...speedOptions, ...assignment, ...(body.modelChosen === true ? { modelChosen: true } : {}), groupId: optionalId(body.groupId, 'groupId'), ...base, startBranch, localWork: localWorkAnswer(body.localWork), ...(body.purpose === 'setup' ? { purpose: 'setup' as const } : {}), ...(typeof body.teaches === 'string' && body.teaches ? { teaches: await teachable(runtime, body.teaches) } : {}), byUser: true });
          return send(req, res, 201, session);
        }
        const session = await workspace.addSession({
          title: str(body.title, 'title'),
          agent,
          startedIn: optionalId(body.projectId, 'projectId'),
          groupId: optionalId(body.groupId, 'groupId'),
          state: 'running',
          note: 'Preview session · no agent attached yet',
        });
        return send(req, res, 201, session);
      }
      // A review of the session's work by the Review role's agent (delegation.ts `startReview`): where it stands, and starting one.
      // Post a review of somebody else's pull request, as the user left its card (review-requests/reply.ts).
      if (runtime && parts[3] === 'review-reply' && parts.length === 4 && method === 'POST') {
        const body = await readJson(req);
        // Cancel review: the card ends without posting anything (`close`), the same route a phone's card uses.
        if (body.close === true) return send(req, res, 200, runtime.reviewReplies.close(parts[2]!, String(body.cardId ?? '')));
        return send(req, res, 200, await runtime.reviewReplies.post(parts[2]!, String(body.cardId ?? ''), { ...(body.verdict !== undefined ? { verdict: body.verdict } : {}), ...(body.summary !== undefined ? { summary: body.summary } : {}), ...(body.findings !== undefined ? { findings: body.findings } : {}), ...(body.withoutComment !== undefined ? { withoutComment: body.withoutComment } : {}) }));
      }
      // One finding of a review card: answer its question, ask for it to be fixed, dismiss it or take it back (finding-actions.ts).
      if (runtime && parts[3] === 'findings' && parts.length === 4 && method === 'POST') {
        const body = await readJson(req);
        if (!isFindingAction(body.action)) throw new BadRequest(`action must be one of: ${FINDING_ACTIONS.join(', ')}`);
        if (body.action === 'close') {
          const problem = findingTargetsProblem(body.action, body.findingId, body.findingIds, body.answers, body.comments);
          if (problem) throw new BadRequest(problem);
          await runtime.findingActions.close(parts[2]!, String(body.cardId ?? ''));
          return send(req, res, 200, { closed: true });
        }
        // For a fix, `findingIds` names several, asked for in one message (Matt, 2026-11-29); `findingId` alone as before.
        if (body.findingIds !== undefined) {
          const problem = findingTargetsProblem(body.action, body.findingId, body.findingIds, body.answers, body.comments);
          if (problem) throw new BadRequest(problem);
          const ids = (body.findingIds as unknown[]).map((x) => (typeof x === 'string' ? x : ''));
          return send(req, res, 200, { findings: await runtime.findingActions.fix(parts[2]!, String(body.cardId ?? ''), ids, body.answers as Record<string, string> | undefined, body.comments as Record<string, string> | undefined) });
        }
        return send(req, res, 200, { finding: await runtime.findingActions.act(parts[2]!, String(body.cardId ?? ''), String(body.findingId ?? ''), body.action, typeof body.text === 'string' ? body.text : '') });
      }
      // The card that stays when a review of this session's work ended with findings open: ask for fixes, carry on, or undo that (review-end.ts).
      if (runtime && parts[3] === 'review-end' && parts.length === 4 && method === 'POST') {
        const body = await readJson(req);
        if (!isReviewEndAction(body.action)) throw new BadRequest(`action must be one of: ${REVIEW_END_ACTIONS.join(', ')}`);
        const ids = Array.isArray(body.findingIds) ? body.findingIds.filter((x): x is string => typeof x === 'string').slice(0, FINDING_IDS_MAX) : [];
        return send(req, res, 200, { reviewEnd: await runtime.reviewEnds.act(parts[2]!, String(body.cardId ?? ''), body.action, ids) });
      }
      // A sidebar from one point of the conversation: the one there is with that key, or a new one (asides.ts).
      if (runtime && parts[3] === 'asides' && parts.length === 4 && method === 'POST') {
        const body = await readJson(req);
        const subject = checkSubject(body.subject);
        if ('problem' in subject) throw new BadRequest(subject.problem);
        if (body.agent !== undefined && !isSelectableAgent(body.agent)) throw new BadRequest(`agent must be ${SELECTABLE_AGENTS.join(', ')}`);
        return send(req, res, 200, { session: await runtime.asides.open(parts[2]!, { at: str(body.at, 'at', 200), ...(body.key !== undefined ? { key: str(body.key, 'key', ASIDE_KEY_MAX) } : {}), subject: subject.subject, ...(body.agent !== undefined ? { agent: body.agent as Agent } : {}) }) });
      }
      // Compact the conversation (the context popup's button; a phone's `session.compact` calls the same).
      if (runtime && method === 'POST' && parts.length === 4 && parts[3] === 'compact') {
        await runtime.compact(parts[2]!);
        return send(req, res, 200, { compacting: true });
      }
      if (runtime && method === 'POST' && parts.length === 4 && ['reply', 'answer', 'stop'].includes(parts[3]!)) {
        const body = await readJson(req, sessionBodyBytes(parts, method));
        const id = parts[2]!;
        if (parts[3] === 'reply') {
          if (body.permission !== undefined && !isPermissionLevel(body.permission)) throw new BadRequest('permission must be auto, ask, edits, plan, readonly or bypass');
          const model = typeof body.model === 'string' ? body.model.slice(0, 80) : undefined;
          // 200 with how it went: a message written while the agent works is queued, not refused.
          const draft = draftRefs(body);
          if (body.agent !== undefined && !isSelectableAgent(body.agent)) throw new BadRequest(`agent must be ${SELECTABLE_AGENTS.join(', ')}`);
          const agent = body.agent as Agent | undefined;
          const outcome = await runtime.reply(id, messageText(body.text, 'text', draft !== null), { model, permission: body.permission as never, ...speed(body) }, { draft, ...(agent ? { agent } : {}), ...(body.confirmUsage === true ? { confirmUsage: true } : {}) });
          return send(req, res, 200, { outcome });
        }
        else if (parts[3] === 'stop') await runtime.stop(id);
        else await runtime.answer(id, str(body.requestId, 'requestId', 200), { optionId: typeof body.optionId === 'string' ? body.optionId : undefined, text: typeof body.text === 'string' ? body.text : undefined, answers: answersOf(body.answers), ...(body.confirmed === true ? { confirmed: true } : {}), ...(body.cancelled === true ? { cancelled: true } : {}) });
        return send(req, res, 204);
      }
      if (runtime && method === 'POST' && parts.length === 4 && parts[3] === 'draft-summary') {
        const body = await readJson(req);
        const project = (await workspace.state()).projects.find((p) => p.id === body.projectId);
        if (!project) throw new BadRequest('projectId must be a registered project');
        return send(req, res, 200, { summary: await runtime.delegation.draftSummary(parts[2]!, project.name) });
      }
      if (runtime && method === 'POST' && parts.length === 4 && parts[3] === 'move-to-project') {
        const body = await readJson(req);
        return send(req, res, 201, await runtime.delegation.manualMove(parts[2]!, str(body.projectId, 'projectId', 100), str(body.summary, 'summary', 20_000), body.groupId === undefined ? undefined : optionalId(body.groupId, 'groupId')));
      }
      if (method === 'POST' && parts.length === 4 && parts[3] === 'move') {
        const body = await readJson(req);
        const moved = await workspace.moveSession(parts[2]!, optionalId(body.groupId, 'groupId'));
        return send(req, res, 200, { moved });
      }
    }

    // The Files view of any scope (shared/scope.ts): a session, a project page, a group page.
    if (runtime && parts[1] === 'scopes' && method === 'GET' && parts.length === 4 && (parts[3] === 'files' || parts[3] === 'file')) return files(req, res, runtime, decodedSegment(parts[2]!), parts[3], url);
    // A project another computer lists: the folder of this computer that is already that repository, if any,
    // so its page offers to add it (account-project-here.ts).
    if (method === 'GET' && parts[1] === 'projects' && parts.length === 4 && parts[3] === 'here') {
      const away = await awayProject(decodedSegment(parts[2]!));
      const beside = (await workspace.state()).projects.flatMap((p) => p.folders.map((f) => f.path));
      return send(req, res, 200, { folder: away ? await folderHere(away, beside) : null });
    }
    // What of the user's Claude Code setup a project's sessions get, and the MCP servers on offer; for a project only
    // other computers have, what one that holds it answers.
    if (runtime && method === 'GET' && parts[1] === 'projects' && parts.length === 4 && parts[3] === 'setup' && (await awayProject(decodedSegment(parts[2]!)))) {
      return send(req, res, 200, await runtime.held.perform('project.read', { projectId: decodedSegment(parts[2]!), what: 'setup' }));
    }
    if (parts[1] === 'projects' && parts.length === 4 && parts[3] === 'setup') {
      const project = (await workspace.state()).projects.find((p) => p.id === parts[2]);
      if (!project) return send(req, res, 404, { error: 'No such project' });
      if (method === 'PUT') {
        // `{ inherits: true }` puts the project back on the defaults; anything else is its own setup.
        const body = await readJson(req);
        await workspace.setProjectSetup(project.id, body.inherits === true ? null : body);
      }
      if (method === 'GET' || method === 'PUT') return send(req, res, 200, { ...(await workspace.projectSetup(project.id)), servers: await switchableHere(runtime?.mcpServers ?? null, projectPath(project), project.id) });
    }
    // The defaults every project starts from.
    if (parts[1] === 'setup' && parts.length === 2) {
      if (method === 'PUT') await workspace.setDefaultSetup(await readJson(req));
      if (method === 'PATCH') await workspace.patchDefaultSetup(await readJson(req));
      if (method === 'GET' || method === 'PUT' || method === 'PATCH') return send(req, res, 200, { setup: await workspace.defaultSetup(), inherits: false, servers: await switchableHere(runtime?.mcpServers ?? null, null, null) });
    }
    if (parts[1] === 'projects' && method === 'PATCH' && parts.length === 3) {
      await workspace.renameProject(parts[2]!, str((await readJson(req)).name, 'name', 80));
      return send(req, res, 204);
    }
    // What archiving these sessions would archive with each, read before the person is asked. Nothing is written.
    if (parts[1] === 'archive' && parts[2] === 'plan' && method === 'POST' && parts.length === 3) {
      const { ids } = await readJson(req);
      if (!(Array.isArray(ids) && ids.every((each) => typeof each === 'string'))) throw new BadRequest('ids must be a list of session ids');
      return send(req, res, 200, { plans: await workspace.archivePlans(ids) });
    }
    // Archive or restore a session, a project or a group.
    if (parts[1] === 'archive' && method === 'POST' && parts.length === 2) {
      const body = await readJson(req);
      if (!isArchiveKind(body.kind)) throw new BadRequest('kind must be session, project or group');
      const id = str(body.id, 'id', 100);
      // The sessions whoever asked was told of: an archive that would take more is refused, here or on its own computer.
      if (body.agreed !== undefined && !(Array.isArray(body.agreed) && body.agreed.every((each) => typeof each === 'string'))) throw new BadRequest('agreed must be a list of session ids');
      const agreed = body.agreed as string[] | undefined;
      // A session on another computer of the account is archived or restored there, as one here is (session.archive).
      const found = body.kind === 'session' ? await remoteSession(id) : null;
      // With an account its archive is the account's: set here, every device draws it at once, and that computer carries
      // it out when it next reads the account, or sets it back with why (issue 123). Nothing is asked of it, so there
      // is no wait for a session whose start it has not answered yet: its field is set at once like any other.
      const archiveBody = { archived: body.archived !== false, skipScript: body.skipScript === true, receipt: body.receipt === true, exactRestore: body.exactRestore === true, ...(agreed ? { agreed } : {}) };
      if (found) {
        if (body.receipt === true && body.archived !== false) {
          return send(req, res, 200, await workspace.archiveAccountMember(id, agreed));
        }
        await archiveElsewhere(workspace, id, body.archived !== false, agreed);
        return send(req, res, 204);
      }
      const awayP = body.kind === 'project' ? await awayProject(id) : null;
      if (awayP) {
        await arrangeAwayProject(awayP, 'archived', body.archived !== false);
        return send(req, res, 204);
      }
      // A session's own archive runs its project's archive script first; a failure stops the archive
      // and says why, and the same request with `skipScript` archives without it.
      if (body.kind === 'session') {
        const answer = await sessionPage.route(['api', 'sessions', id, 'archive'], 'POST', url, async () => archiveBody);
        return answer && !('bytes' in answer) ? send(req, res, answer.status, answer.body) : send(req, res, 500, { error: 'The archive could not be done.' });
      }
      await workspace.setArchived(body.kind, id, body.archived !== false);
      return send(req, res, 204);
    }
    if (runtime && parts[1] === 'projects' && method === 'DELETE' && parts.length === 3) {
      await workspace.removeProject(parts[2]!);
      terminals.kill(scopeKey({ kind: 'project', id: parts[2]! })); // the project page's shells go with it
      return send(req, res, 204);
    }
    if (parts[1] === 'agents' && method === 'GET') {
      if (parts.length === 4 && parts[3] === 'models' && runtime && isSelectableAgent(parts[2])) return send(req, res, 200, await runtime.models(parts[2] as Agent));
      // What "/" offers in the new-session box, for the agent and project chosen there.
      // Aimed at another computer of the account: that computer's commands, asked through the funnel (remote-starts/held-ops.ts).
      const slashOn = url.searchParams.get('machine');
      if (parts.length === 4 && parts[3] === 'slash-commands' && runtime && isSelectableAgent(parts[2]) && slashOn) {
        const listed = url.searchParams.get('projectId') ? (await workspace.view()).projects.find((p) => p.id === url.searchParams.get('projectId')) : null;
        const theirs = listed ? projectOn(listed, slashOn) : null;
        const folderId = url.searchParams.get('folderId');
        const args = { agent: parts[2] as Agent, ...(theirs ? { projectId: theirs } : {}), ...(theirs && folderId ? { folderId } : {}) };
        return send(req, res, 200, await runtime.held.perform('agent.slashCommands', args, { at: slashOn }));
      }
      if (parts.length === 4 && parts[3] === 'slash-commands' && runtime && isSelectableAgent(parts[2])) return send(req, res, 200, { commands: await runtime.draftSlashCommands(parts[2] as Agent, url.searchParams.get('projectId') || null, url.searchParams.get('folderId') || null) });
      return send(req, res, 200, runtime ? await runtime.agentAvailability() : { available: [], notes: {}, signIn: [] });
    }
    if (parts[1] === 'sidebar-menu' && parts.length === 2 && method === 'PUT') {
      const { id, hidden } = await readJson(req);
      if (typeof id !== 'string' || !isMenuItem(id) || typeof hidden !== 'boolean') throw new Refused('Choose a sidebar destination and its visibility.');
      await workspace.arrangement.setOrders((orders) => ({ menuHidden: { ...orders.menuHidden, [id]: hidden } }));
      return send(req, res, 200, await workspace.arrangement.orders());
    }
    if (parts[1] === 'ui-state' && parts.length === 2) {
      if (method === 'GET') {
        const raw = await workspace.getUiState();
        return send(req, res, 200, raw ?? '{}');
      }
      if (method === 'PUT') {
        const body = await readJson(req);
        // Only well-formed tab state is kept; the rest of the blob is the UI's own.
        const tabs = sanitize(body.tabs);
        // What new sessions start with, read back through storedRemembered (shared/sticky-controls.ts).
        const remembered = typeof body.remembered === 'object' && body.remembered !== null ? body.remembered : null;
        // What was looked at is the server's own record now (seen.ts): read it first, so one kept here
        // by an older window is moved out before this write, and never kept here again.
        await workspace.seen.view();
        // The sidebar's orders are the account's (arrangement-store.ts): a window's are kept only when it changed them itself.
        await workspace.saveWindowState({ tabs, remembered, sidebar: sanitizeSidebar(body.sidebar) }, body.ordersChanged === true);
        return send(req, res, 204);
      }
    }

    // Posts hidden from Kestrel Feed, or shown again, and next steps kept there though read (feed/feed-hidden.ts): nothing they wait for is answered or read.
    if (parts[1] === 'feed' && parts[2] === 'hidden' && parts.length === 3 && method === 'PUT') {
      const body = await readJson(req);
      const marks = asHideMarks(body.marks);
      if (!marks || typeof body.hidden !== 'boolean') return send(req, res, 400, { error: 'Give marks, a list of posts by id and rev, and hidden, true or false.' });
      return send(req, res, 200, { hidden: await workspace.feedHidden.set(marks, body.hidden) });
    }

    // What the user has looked at: one record, changed here by every window and by a paired phone, pushed to every window.
    if (parts[1] === 'seen' && parts.length === 2) {
      if (method === 'GET') return send(req, res, 200, { seen: await workspace.seen.view() });
      if (method === 'POST') {
        const body = await readJson(req);
        if (body.workflow !== undefined) {
          const workflow = body.workflow;
          if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
            return send(req, res, 400, { error: 'Give the workflow reference and its visible revision.' });
          }
          const { sessionId, ref, revision } = workflow as Record<string, unknown>;
          if (typeof sessionId !== 'string' || typeof ref !== 'string' || ref.length > 180 ||
            typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
            return send(req, res, 400, { error: 'Give the workflow reference and its visible revision.' });
          }
          await workspace.markWorkflowSeen(sessionId, ref, revision);
          return send(req, res, 200, { seen: await workspace.seen.view() });
        }
        // A finished workflow's card put away (or shown again) for the whole account (shared/account-seen.ts).
        if (body.workflowClosed !== undefined) {
          const w = body.workflowClosed as Record<string, unknown> | null;
          if (!w || typeof w !== 'object' || typeof w.sessionId !== 'string' || typeof w.ref !== 'string' || w.ref.length > 180 || typeof w.closed !== 'boolean') {
            return send(req, res, 400, { error: 'Give the workflow\'s session id, its reference and closed: true or false.' });
          }
          await workspace.closeWorkflowCard(w.sessionId, w.ref, w.closed);
          return send(req, res, 200, { seen: await workspace.seen.view() });
        }
        if (body.scope !== undefined) {
          const scope = body.scope as Record<string, unknown> | null;
          const sessionId = scope && typeof scope === 'object' ? scope.sessionId : undefined;
          const changedAt = scope && typeof scope === 'object' ? scope.changedAt : undefined;
          if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 180 || typeof changedAt !== 'number' || !Number.isSafeInteger(changedAt) || changedAt < 1) {
            return send(req, res, 400, { error: 'Give the Scope of Work\'s session id and the change it showed (changedAt).' });
          }
          await workspace.markScopeSeen(sessionId, changedAt);
          return send(req, res, 200, { seen: await workspace.seen.view() });
        }
        // Failed runs looked at (the Factories row's red count, shared/run-failures.ts): each acknowledged up to when it failed.
        if (body.runs !== undefined) {
          const runIds = Array.isArray(body.runs) && body.runs.length <= RUNS_SEEN_MAX && body.runs.every((x: unknown) => typeof x === 'string' && x.length < 200) ? (body.runs as string[]) : null;
          if (!runIds) return send(req, res, 400, { error: `Give runs, a list of at most ${RUNS_SEEN_MAX} run ids.` });
          const revisions = body.failedAt;
          if (revisions !== undefined && (!Array.isArray(revisions) || revisions.length !== runIds.length ||
              !revisions.every((at: unknown) => typeof at === 'number' && Number.isSafeInteger(at) && at > 0))) {
            return send(req, res, 400, { error: 'Give one failure time per run.' });
          }
          if (!runtime) return send(req, res, 409, { error: 'Runs are not available here.' });
          if (body.cleared !== undefined && typeof body.cleared !== 'boolean') return send(req, res, 400, { error: 'Give cleared: true to clear the runs from the Failed list, or false to show them again.' });
          const { runs } = await runtime.workflows.view();
          // Cleared from Factory overview's Failed list (Clear), or shown again (its Undo): not an acknowledgement. A run
          // with no lead is cleared too; `count` says how many were, for the toast.
          if (typeof body.cleared === 'boolean') {
            const marks = failureMarks(runs, runIds, revisions as number[] | undefined, runClearRef);
            await workspace.seen.markRunsCleared(marks, body.cleared);
            return send(req, res, 200, { seen: await workspace.seen.view(), count: marks.length });
          }
          await workspace.seen.markWorkflows(failureMarks(runs, runIds, revisions as number[] | undefined));
          return send(req, res, 200, { seen: await workspace.seen.view() });
        }
        const ids = Array.isArray(body.sessionIds) && body.sessionIds.length <= 500 && body.sessionIds.every((x: unknown) => typeof x === 'string' && x.length < 200) ? (body.sessionIds as string[]) : null;
        if (!ids || (body.unread !== undefined && typeof body.unread !== 'boolean')) return send(req, res, 400, { error: 'Give sessionIds, a list of at most 500 session ids, and unread: true to mark them unread.' });
        const seen = body.unread === true ? await workspace.seen.markUnread(ids) : await workspace.seen.mark(ids);
        // Another computer's session too: the mark is this computer's, and travels as the account's record (seen-sync.ts).
        return send(req, res, 200, { seen });
      }
    }

    // Workstreams are made by a delegate that spans projects; here they are renamed, described,
    // thinned, stopped and deleted. None of it moves or deletes a session.
    if (parts[1] === 'workstreams' && parts[2]) {
      const id = decodedSegment(parts[2]);
      const patch = method === 'PATCH' && parts.length === 3 ? await readJson(req) : null;
      // Its live operations (status, Stop all, delete, membership) go through the funnel to the computer that holds it,
      // this one or another (workstreams/held-ops.ts); with no runtime there is no funnel, and only this computer's own.
      const live = (op: 'workstream.setStatus' | 'workstream.stop' | 'workstream.delete' | 'workstream.removeSession' | 'workstream.addSession', args: Record<string, unknown>, here: () => Promise<unknown>): Promise<unknown> => (runtime ? runtime.held.perform(op, args as never) : here());
      const view = method === 'GET' ? null : await workspace.view();
      const elsewhere = view ? [...view.workstreams, ...view.archivedWorkstreams].find((w) => w.id === id && w.heldOn) : undefined;
      if (elsewhere && patch) {
        const { status, receipt, ...rest } = patch;
        if (status !== undefined && status !== 'active' && status !== 'complete') throw new BadRequest('status must be "active" or "complete"');
        const changed = status !== undefined ? await live('workstream.setStatus', { workstreamId: id, status }, async () => undefined) : undefined;
        // Its name, objective and archive are the account's view of it: set here, nothing asked of its computer (workstreams/arrange-elsewhere.ts).
        const viewed = isViewPatch({ ...rest }) ? await arrangeWorkstreamElsewhere(workspace, elsewhere, { ...rest, ...(receipt !== undefined ? { receipt } : {}) }) : null;
        if (receipt === true && status !== undefined && Object.keys(rest).length === 0) return send(req, res, 200, changed);
        if (receipt === true && viewed && rest.archived === true && Object.keys(rest).length === 1) return send(req, res, 200, viewed);
        return send(req, res, 204);
      }
      if (patch) {
        const body = patch;
        if (body.name !== undefined) await workspace.renameWorkstream(id, str(body.name, 'name', WORKSTREAM_NAME_MAX));
        // Complete is the work's status; archiving is whether it is still in the sidebar. Separate things.
        if (body.status !== undefined) {
          if (body.status !== 'active' && body.status !== 'complete') throw new BadRequest('status must be "active" or "complete"');
          const receipt = await live('workstream.setStatus', { workstreamId: id, status: body.status }, () => workspace.setWorkstreamStatus(id, body.status as 'active' | 'complete'));
          if (body.receipt === true && Object.keys(body).every(k => k === 'status' || k === 'receipt')) return send(req, res, 200, receipt);
        }
        if (body.archived !== undefined) {
          if (typeof body.archived !== 'boolean') throw new BadRequest('archived must be true or false');
          // `sessions: true` on a restore brings its archived sessions back with it.
          const changed = body.archived ? await workspace.archiveWorkstream(id) : await workspace.restoreWorkstream(id, { withSessions: body.sessions === true });
          if (body.receipt === true && body.archived === true && Object.keys(body).every(k => k === 'archived' || k === 'receipt')) return send(req, res, 200, { changed });
        }
        if (body.objective !== undefined) {
          if (typeof body.objective !== 'string' || body.objective.length > WORKSTREAM_OBJECTIVE_MAX) throw new BadRequest(`objective must be text of at most ${WORKSTREAM_OBJECTIVE_MAX} characters`);
          await workspace.setWorkstreamObjective(id, body.objective);
        }
        return send(req, res, 204);
      }
      if (runtime && method === 'POST' && parts.length === 4 && parts[3] === 'stop') return send(req, res, 200, await live('workstream.stop', { workstreamId: id }, async () => undefined));
      if (method === 'DELETE' && parts.length === 5 && parts[3] === 'sessions') {
        const sessionId = decodeURIComponent(parts[4]!);
        return send(req, res, 200, await live('workstream.removeSession', { workstreamId: id, sessionId }, async () => ({ index: (await workspace.removeFromWorkstream(id, sessionId)).index })));
      }
      // Undo of the above: the session back at the place it had.
      if (method === 'POST' && parts.length === 4 && parts[3] === 'sessions') {
        const body = (await readJson(req)) as { sessionId?: unknown; index?: unknown };
        if (typeof body.sessionId !== 'string' || !body.sessionId) throw new BadRequest('sessionId must be a session id');
        if (typeof body.index !== 'number' || !Number.isInteger(body.index) || body.index < 0) throw new BadRequest('index must be a whole number of at least 0');
        const { sessionId, index } = body as { sessionId: string; index: number };
        await live('workstream.addSession', { workstreamId: id, sessionId, index }, () => workspace.addBackToWorkstream(id, sessionId, index));
        return send(req, res, 204);
      }
      if (method === 'DELETE' && parts.length === 3) {
        await live('workstream.delete', { workstreamId: id }, () => workspace.deleteWorkstream(id));
        return send(req, res, 204);
      }
      return send(req, res, 404, { error: 'Not found' });
    }

    if (parts[1] === 'groups') {
      if (method === 'POST' && parts.length === 2) {
        const body = await readJson(req);
        return send(req, res, 201, await workspace.addGroup(str(body.name, 'name', 80), { projectId: optionalId(body.projectId, 'projectId') }));
      }
      // A Sessions-list group moved into a project (shared/project-groups.ts says when it may).
      if (method === 'POST' && parts.length === 4 && parts[3] === 'project') {
        await workspace.moveGroupToProject(parts[2]!, str((await readJson(req)).projectId, 'projectId', 100));
        return send(req, res, 204);
      }
      if (method === 'PATCH' && parts.length === 3) {
        const body = await readJson(req);
        if (body.name !== undefined) await workspace.renameGroup(parts[2]!, str(body.name, 'name', 80));
        return send(req, res, 204);
      }
      if (runtime && method === 'POST' && parts.length === 4 && parts[3] === 'stop') return send(req, res, 200, { stopped: await runtime.delegation.stopGroup(parts[2]!) });
      if (method === 'DELETE' && parts.length === 3) {
        await workspace.deleteGroup(parts[2]!, url.searchParams.get('unpinSessions') === '1');
        terminals.kill(scopeKey({ kind: 'group', id: parts[2]! })); // the group page's shells go with it
        return send(req, res, 204);
      }
    }
    return send(req, res, 404, { error: 'Not found' });
  }

  const server = createServer((req, res) => {
    // A session's Kestrel tools for an out-of-process agent: its own token and checks (kestrel-mcp.ts).
    const mcpSession = runtime ? mcpSessionOf(req.url) : null;
    if (mcpSession && runtime) return void serveSessionMcp(req, res, mcpSession, policy, runtime);
    const access = checkAccess(req, policy);
    if (!access.ok) return send(req, res, access.status, { error: access.reason });
    if (req.method === 'OPTIONS') return send(req, res, 204);
    forPerson(() => route(req, res)).catch((error: unknown) => {
      if (error instanceof LocalWorkRequired) return send(req, res, 200, { localWork: error.question });
      if (error instanceof BadRequest) return send(req, res, 400, { error: error.message });
      if (error instanceof Refused) return send(req, res, 409, { error: error.message, field: error.field });
      console.error('[kestrel] request failed', req.method, req.url, error);
      send(req, res, 500, { error: 'Internal error' });
    });
  });

  // The user's own shells, several per session. Only with a runtime (it knows each session's folder).
  const terminals = options.terminals ?? new Terminals();
  // A deleted session's shells go with it, whoever asked for the delete.
  const unsubscribeDeleted = sessionPage.onDeleted((id) => terminals.kill(id));
  const folderOf = async (key: string) => runtime && terminalFolder((await workspace.state()).projects, key, (k) => runtime.folderOf(k));
  const actionRunner = runtime && { resolve: (key: string, actionId: string) => resolveAction({ state: () => workspace.state(), actions: () => runtime.savedActions.all(), env: () => runtime.projectEnv.all(), folderOf: async (k) => (await folderOf(k)) || null }, key, actionId), preview: options.actionPreview };
  const noteOf = async (key: string) => (runtime ? runtime.folderNote(key) : null);
  // Terminal across computers: a session held elsewhere has its shells there, carried over Kestrel Connect (terminals/across/).
  const sessionOf = async (id: string) => (await workspace.state()).sessions.find((s) => s.id === id);
  const hereName = () => runtime?.elsewhere?.here()?.name ?? 'this computer';
  const terminalsAcross = runtime && {
    host: new TerminalHost({
      terminals, folderOf, noteOf, actions: actionRunner || undefined,
      heldHere: async (id) => {
        const session = await sessionOf(id);
        return !!session && !session.runsOn;
      },
      push: (device, frame) => runtime.terminalPush?.(device, frame),
      here: hereName,
    }),
    relay: new TerminalRelay({
      holderOf: async (id) => {
        const runsOn = (await sessionOf(id))?.runsOn;
        return runsOn ? whereIsMachine(runsOn, runtime.elsewhere?.computers() ?? []) : null;
      },
      perform: (request) => runtime.held.perform('session.terminal', request),
      here: hereName,
    }),
  };
  // What a desk asks of a session's terminal held here reaches this host through the funnel (terminals/held-ops.ts).
  if (runtime && terminalsAcross) runtime.terminalsAcross = terminalsAcross;
  // A project removed from another computer takes its page's shells here with it, as this computer's own Remove does.
  if (runtime) runtime.projectRemovedHere = (id) => terminals.kill(scopeKey({ kind: 'project', id }));
  const unsubscribeTerminalFrames = terminalsAcross && options.connect?.remote.onTerminal((from, frame) => terminalsAcross.relay.receive(from, frame));

  /** One directory, or one file, inside a scope's folder (scope-folder.ts). */
  
async function files(req: IncomingMessage, res: ServerResponse, runtime: SessionRuntime, key: string, what: 'files' | 'file', url: URL): Promise<void> {
    const answer = await scopeFiles(runtime, key, what, url);
    return send(req, res, answer.status, 'body' in answer ? answer.body : undefined);
  }

  const sockets = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const access = checkAccess(req, policy);
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (!access.ok || path !== '/ws') {
      socket.write(`HTTP/1.1 ${access.ok ? 404 : access.status} Refused\r\n\r\n`);
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => sockets.emit('connection', ws));
  });

  const push = (ws: WebSocket, json: string) => {
    if (ws.readyState === ws.OPEN) ws.send(`{"type":"state","state":${json}}`);
  };
  sockets.on('connection', (ws: WebSocket) => {
    ws.on('error', (error) => console.error('[kestrel] socket error', error));
    const terminalHere = terminalSocket(ws, terminals, folderOf, actionRunner || undefined, noteOf);
    const terminal = terminalsAcross ? terminalsAcross.relay.socket({ say: (payload) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(payload)), buffered: () => ws.bufferedAmount }, terminalHere) : terminalHere;
    // The agent's browser calls, performed by the window that shows the session (browser-bridge.ts).
    const bridge = runtime?.browser.backend;
    const browser = bridge instanceof BrowserBridge ? bridge.connect((payload) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(payload))) : undefined;
    // The simulator's live picture and the user's touches (sim-socket.ts).
    const sim = runtime && simSocket(runtime.sim.simulator, runtime.sim, {
      sendText: (payload) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(payload)),
      sendBinary: (data) => ws.readyState === ws.OPEN && ws.send(data, { binary: true }),
      buffered: () => ws.bufferedAmount,
    });
    ws.on('close', () => {
      live.forget(ws);
      terminal.close();
      browser?.close();
      sim?.close();
    });
    ws.on('message', (data) => {
      try {
        const m = JSON.parse(data.toString()) as { type?: string; sessionId?: unknown };
        if (typeof m !== 'object' || m === null) return;
        if (isBrowserMessage(m.type)) return browser?.message(m as Record<string, unknown>);
        if (isSimMessage(m.type)) return sim?.message(m as Record<string, unknown>);
        if (typeof m.sessionId !== 'string' || m.sessionId.length > 120) return;
        if (m.type?.startsWith('term-')) return void terminal.message(m as TerminalMessage);
        if (m.type === 'unwatch') return live.unwatch(ws, m.sessionId);
        if (m.type !== 'watch') return;
        live.watch(ws, m.sessionId);
        const id = m.sessionId;
        void runtime?.snapshot(id).then((snapshot) => {
          if (snapshot) live.sendTo(ws, id, snapshot);
          else if (preparingReviews.has(id)) live.sendTo(ws, id, { status: preparingReviews.get(id) });
        });
      } catch {
        // Not a message this server understands; ignore it.
      }
    });
    currentStateJson().then((json) => push(ws, json), (error) => console.error('[kestrel] could not send state', error));
    // Every session's pull requests the server already holds; changes follow as they come.
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'pull-requests', all: { ...Object.fromEntries(remoteRequests), ...detailsConfig.sources.store.all() } }));
    if (options.reviewRequests && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'review-requests', view: options.reviewRequests.view() }));
    if (options.tickets && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'tickets', view: options.tickets.store.view() }));
    if (options.connect && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'connect-state', view: options.connect.view() }));
    if (options.connect?.steps && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'setup-runs', runs: options.connect.steps.runs(), activeSections: options.connect.steps.activeSections(), runningSection: options.connect.steps.runningSection() }));
    if (runtime && runtime.imports.runs().length > 0 && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'import-runs', runs: runtime.imports.runs() }));
    if (options.connect?.values && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'setup-value-requests', requests: options.connect.values.view() }));
    workspace.seen.view().then((seen) => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ type: 'seen', seen })), (error) => console.error('[kestrel] could not send what was seen', error));
    workspace.feedHidden.view().then((hidden) => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ type: 'feed-hidden', hidden })), (error) => console.error('[kestrel] could not send what is hidden from Feed', error));
    workspace.accountOffers.view().then((offers) => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ type: 'machine-offers', offers })), (error) => console.error('[kestrel] could not send what the other computers offer', error));
    options.whatsNew?.store.view().then((view) => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ type: 'whats-new', view })), (error) => console.error('[kestrel] could not send what is new', error));
    if (runtime && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'plan-usage', usage: runtime.planUsage.view() }));
  });

  // Bearings' view, whole, on its own channel (bearings/routes.ts).
  const unsubscribeBearings = options.bearings ? attachBearings(sockets, options.bearings) : null;
  const unsubscribeJobs = options.jobs ? attachJobs(sockets, options.jobs) : null;
  const unsubscribeAgents = runtime ? attachAgents(sockets, runtime.agentBook) : null;
  const unsubscribeWorkflows = runtime ? attachWorkflows(sockets, runtime.workflows) : null;
  const unsubscribeFactories = runtime ? attachFactories(sockets, runtime.factories) : null;
  const unsubscribeStores = attachStores(sockets, workspace.factoryStore, workspace.background);
  const unsubscribeFollowups = options.followups ? attachFollowups(sockets, options.followups) : null;
  const unsubscribeScopes = attachScopes(sockets, workspace.scopes);

  // Each agent account's plan usage, whole, whenever what a window draws changed (plan-usage.ts): never per token.
  const unsubscribePlanUsage = runtime?.planUsage.onChange((usage) => {
    const json = JSON.stringify({ type: 'plan-usage', usage });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // What's new, whole, whenever it changes: notes shown, or the switch.
  const unsubscribeWhatsNew = options.whatsNew?.store.onChange((view) => {
    const json = JSON.stringify({ type: 'whats-new', view });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // The account's sidebar orders, when they were taken here from another computer (arrangement-store.ts): each window holds them.
  const unsubscribeOrders = workspace.arrangement.onOrders((orders) => {
    const json = JSON.stringify({ type: 'sidebar-orders', orders });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });
  // Settings → Colours, whenever they change, here or taken from the account.
  const unsubscribeColours = runtime?.colours.onChange((colours) => {
    const json = JSON.stringify({ type: 'colours', colours });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // What was looked at, whole, whenever it changes: from this window, another, or a phone.
  const unsubscribeSeen = workspace.seen.onChange((seen) => {
    const json = JSON.stringify({ type: 'seen', seen });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // The posts hidden from Feed, whole, whenever they change: here, in another window, or on another computer.
  const unsubscribeHidden = workspace.feedHidden.onShown((hidden) => {
    const json = JSON.stringify({ type: 'feed-hidden', hidden });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // What the account's other computers offer for a new session, whole, whenever a reading of their records changed it.
  const unsubscribeOffers = workspace.accountOffers.onChange((offers) => {
    const json = JSON.stringify({ type: 'machine-offers', offers });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // How Kestrel behaves is the account's (settings/book.ts): a change here or from another computer has every window
  // ask again for the settings it shows.
  const unsubscribeAccountSettings = workspace.settingsBook.onChange(() => {
    if (sockets.clients.size === 0) return;
    const json = JSON.stringify({ type: 'account-settings-changed' });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // An artifact saved, renamed, removed or restored here or on another computer: every window asks again for the
  // artifact routes it holds (the library, a tab, a session's outputs). One message per burst of changes.
  let artifactsTold: ReturnType<typeof setTimeout> | null = null;
  const tellArtifacts = () => {
    if (sockets.clients.size === 0 || artifactsTold) return;
    artifactsTold = setTimeout(() => {
      artifactsTold = null;
      const json = JSON.stringify({ type: 'artifacts-changed' });
      for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
    }, 150);
    artifactsTold.unref?.();
  };
  const unsubscribeArtifacts = runtime?.artifacts.onChange(tellArtifacts);
  // The folders made by hand are the library's too.
  const unsubscribeArtifactFolders = runtime?.artifacts.folders.onChange(tellArtifacts);

  const unsubscribeComputerSettings = runtime?.nodeSettings?.onChange(() => {
    if (sockets.clients.size === 0) return;
    const json = JSON.stringify({ type: 'computer-settings-changed' });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // Another computer's pull requests, as it sent them (RemoteSessions.readPullRequests), held once and pushed to every
  // window as this computer's own are, so a session there shows its request as a session here does.
  const remoteRequests = new Map<string, unknown>();
  const unsubscribeRemoteRequests = options.connect?.remote.onPullRequests((_machine, lookups) => {
    const changes: Record<string, unknown> = {};
    for (const [id, lookup] of Object.entries(lookups)) {
      if (JSON.stringify(remoteRequests.get(id)) === JSON.stringify(lookup)) continue;
      remoteRequests.set(id, lookup);
      changes[id] = lookup;
    }
    if (Object.keys(changes).length === 0) return;
    const json = JSON.stringify({ type: 'pull-requests', changes });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // The PR store's changes, gathered for a moment and sent to every window together.
  let prChanges: Record<string, unknown> | null = null;
  const unsubscribePullRequests = detailsConfig.sources.store.onChange((sessionId, value) => {
    if (sockets.clients.size === 0) return;
    if (!prChanges) {
      prChanges = {};
      setTimeout(() => {
        const json = JSON.stringify({ type: 'pull-requests', changes: prChanges });
        prChanges = null;
        for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
      }, BROADCAST_COALESCE_MS);
    }
    prChanges[sessionId] = value;
  });

  // The review requests, whole, whenever they change: the list is short.
  const unsubscribeReviewRequests = options.reviewRequests?.onChange((view) => {
    const json = JSON.stringify({ type: 'review-requests', view });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // The tickets, whole, whenever they change: the list is short.
  const unsubscribeTickets = options.tickets?.store.onChange((view) => {
    const json = JSON.stringify({ type: 'tickets', view });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // Set up this computer's runs, whole, whenever one changes: a few lines at most.
  const unsubscribeSetupRuns = options.connect?.steps?.onChange((runs) => {
    const json = JSON.stringify({ type: 'setup-runs', runs, activeSections: options.connect?.steps?.activeSections(), runningSection: options.connect?.steps?.runningSection() });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // An import under way and the ones kept, whole, at most once a burst: its count changes with every session, and
  // each run carries the ids it brought in, so a push per change was quadratic in bytes (issue 143). The latest runs
  // are read when the push goes, so the last change (the run's end) is always sent; a window that connects later is
  // sent them on connecting.
  let importsPending: NodeJS.Timeout | null = null;
  const unsubscribeImports = runtime?.imports.onChange(() => {
    if (importsPending || sockets.clients.size === 0) return;
    importsPending = setTimeout(() => {
      importsPending = null;
      const json = JSON.stringify({ type: 'import-runs', runs: runtime.imports.runs() });
      for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
    }, BROADCAST_COALESCE_MS);
  });

  // Other computers' requests for set-up values, waiting on the person here: names only, whole, whenever one comes or goes.
  const unsubscribeValueRequests = options.connect?.values?.onChange((requests) => {
    const json = JSON.stringify({ type: 'setup-value-requests', requests });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  const unsubscribeConnect = options.connect?.onChange((view) => {
    const json = JSON.stringify({ type: 'connect-state', view });
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  });

  // A simulator tool ran for a session, or a device changed: every window hears it and the ones that care act.
  const everyone = (payload: object) => {
    const json = JSON.stringify(payload);
    for (const ws of sockets.clients) if (ws.readyState === ws.OPEN) ws.send(json);
  };
  // A project's instructions or files changed, here or on another computer of the account (issue 92): every window
  // reads the tabs it holds again. The text itself is never pushed, and never in the workspace state.
  const unsubscribeCliUpdates = cliUpdates?.onChange(() => everyone({ type: 'cli-updates-changed' }));
  const unsubscribeMaterial = workspace.projectMaterial.onChange((projectId) => everyone({ type: 'project-material', projectId }));
  const unsubscribeHeldMaterial = workspace.accountProjects.onMaterial(() => everyone({ type: 'project-material', projectId: null }));

  // A session that gives way to another will be archived or deleted: every window hears which one took its place
  // at once and before the workspace without it, whether or not it was watching (the live channel
  // holds a patch for LIVE_FLUSH_MS and sends it to watchers only), so its tab follows instead of closing.
  const unsubscribeReplaced = runtime?.onLive((sessionId, patch) => {
    if (patch.replacedBy) everyone({ type: 'live', sessionId, patch: { replacedBy: patch.replacedBy } });
  });
  const unsubscribeSimShow = runtime?.onSimShow((sessionId, udid) => everyone({ type: 'sim-show', sessionId, udid }));
  const unsubscribeSimChange = runtime?.sim.simulator.onChange((udid) => everyone({ type: 'sim-changed', udid }));

  let pending: NodeJS.Timeout | null = null;
  const unsubscribe = workspace.onChange(() => {
    stateJson = null;
    if (elsewhereWatch?.any) elsewhereWatch.background(elsewhereWatch.rewatch());
    if (pending || sockets.clients.size === 0) return;
    pending = setTimeout(() => {
      pending = null;
      currentStateJson().then(
        (json) => {
          for (const ws of sockets.clients) push(ws, json);
        },
        (error) => console.error('[kestrel] could not broadcast state', error),
      );
    }, BROADCAST_COALESCE_MS);
  });

  return {
    server,
    watched: () => sockets.clients.size > 0,
    watching: (sessionId) => live.isWatched(sessionId),
    port: () => policy.port,
    listen: () =>
      new Promise((resolve) =>
        server.listen(policy.port, LOOPBACK_HOST, () => {
          // The browser pane never opens Kestrel's own API (the port really bound) or its interface.
          const bound = server.address();
          if (typeof bound === 'object' && bound) policy.port = bound.port;
          runtime?.browser.protect({ serverPort: policy.port, appOrigins: policy.allowedOrigins });
          resolve();
        }),
      ),
    close: () =>
      new Promise((resolve) => {
        unsubscribe();
        unsubscribePullRequests();
        unsubscribeDeleted();
        unsubscribeRemoteRequests?.();
        unsubscribeSeen();
        unsubscribeHidden();
        unsubscribeOrders();
        unsubscribeColours?.();
        unsubscribeOffers();
        unsubscribeComputerSettings?.();
        unsubscribeArtifacts?.();
        unsubscribeArtifactFolders?.();
        if (artifactsTold) clearTimeout(artifactsTold);
        unsubscribeAccountSettings();
        unsubscribeMaterial();
        unsubscribeHeldMaterial();
        unsubscribeWhatsNew?.();
        unsubscribeBearings?.();
        unsubscribeFollowups?.();
        unsubscribeScopes();
        unsubscribeJobs?.();
        unsubscribeAgents?.();
        unsubscribeWorkflows?.();
        unsubscribeFactories?.();
        unsubscribeStores();
        unsubscribePlanUsage?.();
        unsubscribeReviewRequests?.();
        unsubscribeTickets?.();
        unsubscribeConnect?.();
        unsubscribeSetupRuns?.();
        unsubscribeImports?.();
        unsubscribeValueRequests?.();
        unsubscribeLive?.();
        unsubscribeMade();
      unregisterWatch();
        unsubscribeRemote?.();
        unsubscribeSimShow?.();
        unsubscribeReplaced?.();
        unsubscribeSimChange?.();
        unsubscribeCliUpdates?.();
        cliUpdates?.close();
        runtime?.sim.simulator.close();
        live.close();
        unsubscribeTerminalFrames?.();
        terminalsAcross?.host.close();
        terminals.closeAll();
        if (pending) clearTimeout(pending);
        if (importsPending) clearTimeout(importsPending);
        for (const ws of sockets.clients) ws.terminate();
        sockets.close();
        server.close(() => resolve());
        // close() alone waits for every connection to end by itself, and one that never does (a
        // request still being answered, a client that went quiet) kept the server up until the
        // shell gave up and killed it: an eight-second quit. Nothing is worth waiting for here.
        server.closeAllConnections();
      }),
  };
}
