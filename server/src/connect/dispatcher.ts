import { scopeAction } from '../scope-of-work/routes.ts';
import { readAlong } from '@kestrel/conversation';
import { StartReceiver } from '../remote-starts/receive.ts';
import { originUrl } from '../git.ts';
import type { TerminalAcrossFrame } from '@kestrel/agent-contract/computers';
import { outOfScopeRev } from '../scope-of-work/phone-rev.ts';
import { phoneScopesOf, scopeReceiptsTravelling, type PhoneScope, type ScopesView } from '@kestrel/agent-contract/delegation';
import { holdsKey } from '@kestrel/agent-contract/projects';
import { localJobCard } from '@kestrel/agent-contract/core';
import { ASSIGNMENT_GUIDANCE } from '@kestrel/agent-contract';
// Kestrel Connect's dispatcher: carries out a phone's request, already decrypted, in this process, by
// calling the same functions the HTTP routes call (docs/designs/kestrel-connect.md, sections 3, 4, 6).
// It is never reached through the HTTP listener and adds none: the loopback, token, Origin and Host
// checks in security.ts are untouched. What a phone may ask is the closed list in shared/connect-ops.ts;
// anything else is refused with a reason. Nothing here knows which agent a session runs on.
import { archiveElsewhere, archivesOnAccount, arrangeElsewhereRoute } from '../arrange-elsewhere.ts';
import { accountArchiveView } from '../account-view.ts';
import { readFile } from 'node:fs/promises';
import { draftRefs, servedType } from '../attachments/api.ts';
import { LIVE_FLUSH_MS, mergePatch } from '../live-channel.ts';
import { AGENT_LABEL, type Agent, type ChatMessage, type LivePatch, type Session, type TreeNode, type WorkspaceState } from '@kestrel/agent-contract/core';
import type { KestrelKind } from '@kestrel/agent-contract/core';
import { isSetupRunTool, SETUP_AT_DESK } from '@kestrel/setup';
import { isAbsolute } from 'node:path';
import { Refused } from '@kestrel/agent-contract/core';
import { NOT_THERE, readCardFile, type CardFileAnswer } from './card-files.ts';
import { DESIGN_KIND, sanitizeDesignResult } from '@kestrel/agent-contract/reviews';
import { whereIsMachine } from '@kestrel/agent-contract/computers';
import type { SessionRuntime } from '../runtime.ts';
import { setAutopilot } from '../pull-requests/autopilot-api.ts';
import { completeSession } from '../completion-prefs/complete-session.ts';
import { checkEnvelope, checkRequestFrom, CONNECT_PROTOCOL_VERSION, heldOf, isConnectId, versionRefusal, type ConnectOpArgs, type ConnectRequest, type ConnectResponse, type Envelope } from '@kestrel/agent-contract/connect';
import { carriedFiles } from '../shared/remote-carry.ts';
import type { SessionRoute } from '../session-routes.ts';
import { deskSessionOp, isDeskSessionRequest } from './desk-session.ts';
import { checkEditTravels, checkFollowupShown, phoneFollowupsOf, type PhoneFollowup } from '../followups/over-connect.ts';
import { followupId, type FollowupsView } from '@kestrel/factories';
import { pageRefusal, transcriptPage } from '@kestrel/agent-contract/sessions';
import { AT } from '@kestrel/agent-contract/core';
import { heldLists, heldPullRequests, type PullRequestsAnswer, type ReviewsAnswer, type StateAnswer, type TicketsAnswer } from '../shared/connect-lists.ts';
import { projectOfSession } from '@kestrel/agent-contract/projects';
import { ASIDE_REFUSAL, CONNECT_OPS } from '@kestrel/agent-contract/connect';
import { connectCompletionRefusal, parentsIn, shownOverConnect, workflowsShown } from '../shared/connect-visibility.ts';
import { isComputerKind, type DeviceKind } from '@kestrel/agent-contract/connect';
import { refusalOf } from '@kestrel/held';
import { asCardPayload, CARD_KEPT_OFF, CARD_KIND, withheldCardMessages } from '@kestrel/agent-contract/factories';
import type { Workspace } from '../workspace.ts';
import { phoneScopes, sharedIds, travellingMessages } from '../sessions/over-connect.ts';
import type { ValueRequests } from '../setup-values/requests.ts';
import type { VaultSync } from '../kestrel-vault/sync.ts';
import { connectLists, type ConnectLists, type ListKind } from './lists.ts';
import { isRunMark } from '@kestrel/agent-contract/sidebar';
import { runMarkKeys } from '@kestrel/factories';
import { phoneWorkflowsOf } from '../shared/phone-workflows.ts';
import { phoneArtifactsOf } from '../shared/phone-artifacts.ts';
import { deskLeadChoices } from '../remote-starts/choices.ts';
import { remoteStartsOff } from '../remote-starts/prefs.ts';
import { agentModels, offersNow, offersSource } from '../remote-starts/offers.ts';
import { remoteStartRun, type AgentModels } from '@kestrel/agent-contract/delegation';
import { checkClone, type CloneProbe } from '../project-clone/checks.ts';
import type { ProjectCloner } from '../project-clone/clone.ts';
import { cloneTargetOf, cloningNote } from '@kestrel/agent-contract/projects';
import { doesNotHave } from '@kestrel/agent-contract/delegation';
import { noRunnerThere, startLine, withoutParent, withParent } from '@kestrel/agent-contract/delegation';
import { nextRunner, type WhoDoesWhat } from '@kestrel/agent-contract';
import { routedRunners } from '@kestrel/settings';
import { agentRunners, localAgentProject } from '@kestrel/agent-contract/factories';
import { defaultFactoryOf, whoDoes } from '@kestrel/agent-contract/factories';
import { partLabel, partOf, partPresets, roleNamed, unknownRoleRefusal, type PartAgent, type RoleDef } from '@kestrel/agent-contract/core';
import { withRoleOpening } from '@kestrel/factories';
import { fromWire } from '@kestrel/agent-contract/sessions';
import { startAt } from '../delegate-elsewhere/carry.ts';
import { chosenFolder } from '../runtime/projects.ts';
import type { CloneStart } from '../runtime/workdir.ts';
import type { ReviewRequestStore } from '../review-requests/store.ts';
import { ticketsRoute, type TicketsApi } from '../tickets/api.ts';

/** The ops another desktop may ask of a sidebar outside the funnel: watching it live and marking it seen, as its own window does. */
const ASIDE_DESK_OPS: ReadonlySet<string> = new Set(['session.watch', 'session.unwatch', 'session.seen']);

/** A live patch as another device is sent it. `followups`: the session's, whole, as they are now; a phone only (a desktop holds the account's book itself). */
export type RemotePatch = LivePatch & { followups?: PhoneFollowup[] };

/**
 * A frame pushed to a phone: live output of a session it watches, or the Code reviews or Tickets list
 * again when it changed, to a device that read it since its channel opened; and the state again when the
 * seen record changed, to a device that read the state since its channel opened.
 */
export type ConnectPush = TerminalAcrossFrame | { type: 'live'; sessionId: string; patch: RemotePatch } | { type: 'state'; state: StateAnswer } | { type: 'reviews'; reviews: ReviewsAnswer } | { type: 'tickets'; tickets: TicketsAnswer } | { type: 'pull-requests'; pullRequests: PullRequestsAnswer };

export interface ConnectDeps {
  workspace: Workspace;
  runtime: SessionRuntime;
  /** This computer's device id: a frame addressed elsewhere is refused. */
  deviceId: string;
  /** How a refusal names this computer ("your Mac"). */
  here: string;
  /** Sends a frame to a device (encrypted and carried by the link; a test collects them). */
  send: (frame: Envelope<ConnectPush | ConnectResponse>) => void;
  /** Makes frame ids. Default: a counter. */
  newId?: () => string;
  /** The Code reviews and Tickets lists. Default: the runtime's review setting and no stores (empty lists). */
  lists?: ConnectLists;
  /** The review requests the pages' buttons act on; absent where Kestrel asks no host. */
  reviewRequests?: ReviewRequestStore | null;
  /** The Tickets routes the pages' buttons call (`tickets/api.ts`); absent where there are none. */
  tickets?: TicketsApi | null;
  /** What only another computer, a desktop or a worker node, may ask (`who: 'desk'`); absent: every such operation is refused. */
  desk?: DeskOps | null;
  /** Projects kept off Kestrel Connect: left out of what this computer offers, as its record leaves them out. */
  keptOff: () => readonly string[];
  projectKeptOff?(project: string | null): boolean;
  /** Which kind of server carries the requests out (default the app): a worker node refuses a start its agent cannot take. */
  kind?: KestrelKind;
  /** The session page's routes (session-routes.ts), which another desktop's desk-only operations call; absent, those are refused. */
  sessionRoute?: SessionRoute | null;
  /** On a worker node: how a project it does not have is checked and cloned when a session starts in it (item 64). */
  clones?: NodeClones | null;
  /** This copy's Kestrel version, which what it offers carries (worker-nodes.md 4.2); absent, none is said. */
  version?: string;
}

/** A worker node's clone on demand (project-clone/): the checks before a start is accepted, and the clone after. */
export interface NodeClones {
  cloner: Pick<ProjectCloner, 'projectFor'>;
  probe: CloneProbe;
}

/** What `session.start` answers: the session, and what a desktop that started it draws its row with until its head arrives. */
interface StartAnswer {
  sessionId: string;
  title?: string;
  agent?: Agent;
  note?: string;
}

/** The desk-only operations' part: who a device is, by this computer's keyring, and the set-up value requests. */
export interface DeskOps {
  /** What the keyring this computer accepted says a device is; null when it is not in it. */
  kindOf(device: string): DeviceKind | null;
  /**
   * Asked only when `kindOf` knows nothing of a device and its request needs a computer: the key opened again where
   * the device is in the keyring last accepted, then what that keyring says it is, or why it still cannot tell
   * (`unconfirmed`), so a computer of the account is never told it is a phone.
   */
  confirmKind?(device: string): Promise<{ kind: DeviceKind | null; unconfirmed?: string }>;
  sharePresets?(): boolean;
  values?: Pick<ValueRequests, 'ask' | 'withdraw' | 'dropDevice' | 'close'> | null;
  vault?: Pick<VaultSync, 'answer'> | null;
}

/**
 * What of a live patch another device is sent: for a phone, the conversation as the window shows it, cards and all, and
 * where it stands; for a desktop also what its window draws beside the conversation (the changed files as carried, the
 * commands, background work and helpers), so the page there is this page. Never the agent's raw output.
 */
function remotePatch(patch: RemotePatch, desk: boolean): RemotePatch | null {
  const out: RemotePatch = {
    ...(patch.messages ? { messages: patch.messages.filter((message) => !localJobCard(message.suggestion)) } : {}),
    ...(patch.removedMessages ? { removedMessages: patch.removedMessages } : {}),
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.queue ? { queue: patch.queue } : {}),
    ...(patch.settings ? { settings: patch.settings } : {}),
    ...(patch.replacedBy ? { replacedBy: patch.replacedBy } : {}),
    // How full the context window is, as the window's ring shows it; counts and category names only.
    ...(patch.context ? { context: patch.context } : {}),
    ...(desk ? deskPart(patch) : patch.followups ? { followups: patch.followups } : {}),
  };
  return Object.keys(out).length > 0 ? out : null;
}

/** What a device reads and is then sent again when it changes: a list, or the state (only when what was seen changed). */
type ReadKind = ListKind | 'state';
/** What only a desktop is sent of a live patch (`remotePatch`). */
function deskPart(patch: LivePatch): LivePatch {
  return {
    ...(patch.activeReview !== undefined ? { activeReview: patch.activeReview } : {}),
    ...(patch.files ? { files: carriedFiles(patch.files) } : {}),
    ...(patch.filesProblem !== undefined ? { filesProblem: patch.filesProblem } : {}),
    ...(patch.subagents ? { subagents: patch.subagents } : {}),
    ...(patch.subagentsAfter !== undefined ? { subagentsAfter: patch.subagentsAfter } : {}),
    ...(patch.backgroundTasks ? { backgroundTasks: patch.backgroundTasks } : {}),
    ...(patch.commands ? { commands: patch.commands } : {}),
    ...(patch.slashCommands ? { slashCommands: patch.slashCommands } : {}),
    ...(patch.kestrelTools ? { kestrelTools: patch.kestrelTools } : {}),
    ...(patch.kestrelMissing ? { kestrelMissing: patch.kestrelMissing } : {}),
    ...(patch.projectMissing ? { projectMissing: patch.projectMissing } : {}),
    ...(patch.mcpServers ? { mcpServers: patch.mcpServers } : {}),
  };
}

/** Why a card's file of a session on another computer is not read here: the file is on that computer. */
const filesThere = (machine: string, here: string): string => `That session runs on ${machine}, and its files are there, not on ${here}. Open it from ${machine}.`;

const SOMETHING_WENT_WRONG = (here: string) => `Something went wrong on ${here}. Try again, or look at Kestrel there.`;

export class ConnectDispatcher {
  /** Device id -> the sessions it watches. */
  private readonly watching = new Map<string, Set<string>>();
  private readonly pending = new Map<string, RemotePatch>();
  /** Device id -> the lists it has read since its channel opened, and so is sent again when they change. */
  private readonly reading = new Map<string, Set<ReadKind>>();
  private readonly changedLists = new Set<ReadKind>();
  private timer: NodeJS.Timeout | null = null;
  private counter = 0;
  private readonly lists: ConnectLists;
  private readonly unsubscribe: () => void;
  /** Hears the followups change; set once a device watches a session (`followFollowups`). */
  private offFollowups: (() => void) | null = null;
  /** Session id -> its followups as last pushed, so a change to another session's list sends nothing. */
  private readonly followupsSent = new Map<string, string>();

  constructor(private readonly deps: ConnectDeps) {
    // A start asked of this computer reaches it only through the funnel (@kestrel/held), whichever device asked.
    const starts = new StartReceiver(deps);
    deps.runtime.startReceiver = starts;
    // Another device's read of this computer's pull requests (connect/held-ops.ts), which also has them pushed to it.
    deps.runtime.listReader = (device, kind) => this.readList(device, kind);
    // The Start review button of another device, and a session's start_review elsewhere (review-requests/held-ops.ts).
    deps.runtime.reviewStarts = {
      mayStart: () => starts.mayStart(),
      store: () => deps.reviewRequests ?? null,
      projects: async () => (await deps.workspace.state()).projects,
      projectKeptOff: (projectId) => deps.projectKeptOff?.(projectId) ?? false,
      originOf: originUrl,
      requestToReview: (home, number, url) => deps.runtime.requestToReview(home, number, url),
      startReview: (request, opts) => deps.runtime.startReview(request, opts),
    };
    this.lists = deps.lists ?? connectLists(deps.runtime.reviewPrefs, null, null);
    // What this computer's New session box offers another device, answered through the funnel (remote-starts/held-ops.ts).
    deps.runtime.startChoicesHere = () => this.startChoices();
    // Its set-up value request cards, which another computer's copy reaches through the funnel (setup-values/held-ops.ts).
    deps.runtime.setupValuesHere = () => deps.desk?.values ?? null;
    const offLive = deps.runtime.onLive((sessionId, patch) => this.publish(sessionId, patch));
    const offLists = this.lists.onChange((kind) => this.listChanged(kind));
    // A session read on any window, phone or computer of the account: a phone's unread dots follow at once.
    const offSeen = deps.workspace.seen.onChange(() => this.listChanged('state'));
    // Pinned or unpinned on any window, phone or computer of the account: a phone's PINNED follows at once.
    const offPins = deps.workspace.onPinsChange(() => this.listChanged('state'));
    // The account's sidebar orders or colours changed, here or taken from another computer: a phone's sidebar follows.
    const offOwn = deps.workspace.arrangement.onOwnChange(() => this.listChanged('state'));
    const offOrders = deps.workspace.arrangement.onOrders(() => this.listChanged('state'));
    const offColours = deps.runtime.colours.onChange(() => this.listChanged('state'));
    const offJobs = deps.workspace.jobs.onChange(() => this.listChanged('state'));
    // A workflow or a run changed (a gate reached, a stage moved): a phone's workflows follow.
    const offWorkflows = deps.runtime.workflows.onChange(() => this.listChanged('state'));
    // A part queued, moved, removed or started in a Scope of Work: a phone's scopes follow.
    const offScopes = deps.workspace.scopes.onChange(() => this.listChanged('state'));
    // An artifact saved, chosen or removed, here or taken in from the account: a phone's list follows.
    const offArtifacts = deps.runtime.artifacts.onChange(() => this.listChanged('state'));
    // Terminal and Run across computers: a session's terminal output for the desk that opened it, on this push path.
    const pushTerminal = (device: string, frame: TerminalAcrossFrame) => this.deps.send({ v: CONNECT_PROTOCOL_VERSION, from: this.deps.deviceId, to: device, kind: 'push', id: this.newId(), body: frame });
    deps.runtime.terminalPush = pushTerminal;
    const offTerminal = () => {
      if (deps.runtime.terminalPush === pushTerminal) deps.runtime.terminalPush = null;
    };
    this.unsubscribe = () => {
      offTerminal();
      offArtifacts();
      offScopes();
      offWorkflows();
      offLive();
      offLists();
      offSeen();
      offPins();
      offOwn();
      offOrders();
      offColours();
      offJobs();
    };
  }

  /**
   * One frame from the link. A request is answered with a response frame (also sent); a frame that
   * cannot be addressed back (no valid `from` or `id`) is dropped, since there is nobody to tell.
   */
  async receive(raw: unknown): Promise<Envelope<ConnectResponse> | null> {
    const checked = checkEnvelope(raw);
    if (!checked.ok) {
      const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
      return isConnectId(r.from) && isConnectId(r.id) ? this.reply(r.from, r.id, { ok: false, reason: checked.reason }) : null;
    }
    const frame = checked.value;
    const version = versionRefusal(frame.v, this.deps.here);
    if (version) return this.reply(frame.from, frame.id, { ok: false, reason: version });
    if (frame.to !== this.deps.deviceId) return this.reply(frame.from, frame.id, { ok: false, reason: `That was meant for another device, not ${this.deps.here}.` });
    if (frame.kind === 'bye') {
      this.forget(frame.from);
      return null;
    }
    if (frame.kind !== 'request') return this.reply(frame.from, frame.id, { ok: false, reason: `${this.deps.here} takes requests here, not a ${frame.kind}.` });
    return this.reply(frame.from, frame.id, await this.answer(frame.from, frame.body));
  }

  /** Carries out one decrypted request body for a device. Never throws: a refusal is the answer. */
  async answer(device: string, body: unknown): Promise<ConnectResponse> {
    // Desk-only operations, and a model or mode on a message, only from a computer of this computer's keyring, a desktop or a worker node (onboarding.md 19.6; worker-nodes.md, W2).
    const request = await this.checkFrom(device, body);
    if (!request.ok) return { ok: false, reason: request.reason };
    try {
      return { ok: true, result: await this.run(device, request.value) };
    } catch (error) {
      if (error instanceof Refused) return refusalOf(error);
      console.error('[kestrel] connect request failed', request.value.op, error);
      return { ok: false, reason: SOMETHING_WENT_WRONG(this.deps.here), failed: true };
    }
  }

  /**
   * A request as the asking device may make it. A device the keyring says nothing of, asking what only a computer may,
   * gets its kind confirmed first (`confirmKind`); still unknown, a member of the keyring last accepted is told why
   * rather than what a phone is told. A phone, and a device in no keyring, are refused as before.
   */
  private async checkFrom(device: string, body: unknown): Promise<ReturnType<typeof checkRequestFrom>> {
    const desk = this.deps.desk;
    const kind = desk?.kindOf(device) ?? null;
    const request = checkRequestFrom(body, isComputerKind(kind));
    if (request.ok || kind !== null || !desk?.confirmKind || checkRequestFrom(body, true).ok === false) return request;
    const confirmed = await desk.confirmKind(device);
    if (isComputerKind(confirmed.kind)) return checkRequestFrom(body, true);
    return confirmed.kind === null && confirmed.unconfirmed ? { ok: false, reason: confirmed.unconfirmed } : request;
  }

  /** A device went away: it watches nothing any more. */
  forget(device: string): void {
    this.deps.desk?.values?.dropDevice(device);
    // Terminal and Run across computers: the shells that device opened here close with its link.
    this.deps.runtime.terminalsAcross?.host.dropDevice(device);
    this.watching.delete(device);
    this.reading.delete(device);
  }

  close(): void {
    this.deps.desk?.values?.close();
    this.unsubscribe();
    this.offFollowups?.();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
    this.watching.clear();
    this.changedLists.clear();
    this.reading.clear();
  }

  private reply(to: string, replyTo: string, body: ConnectResponse): Envelope<ConnectResponse> {
    const frame: Envelope<ConnectResponse> = { v: CONNECT_PROTOCOL_VERSION, from: this.deps.deviceId, to, kind: 'response', id: this.newId(), replyTo, body };
    this.deps.send(frame);
    return frame;
  }

  private newId(): string {
    return this.deps.newId?.() ?? `d${++this.counter}`;
  }

  private async run(device: string, request: ConnectRequest): Promise<unknown> {
    // An operation on a held item goes only through the funnel (@kestrel/held; Matt, 2026-12-20). A phone's request is
    // carried to whichever computer holds the item; another computer's is carried out only if this one holds it, and
    // is never passed on again.
    if (this.deps.runtime.held.carries(request.op)) {
      const held = this.deps.runtime.held;
      // A session of a project kept off Kestrel Connect is never acted on from another device, here or passed on; nor is
      // a sidebar from a phone. A desktop of the account uses a sidebar as one held here (kestrel-connect.md, "Sidebars").
      const named = heldOf(request.op);
      const sessionId = named?.kind === 'session' ? (request.args as Record<string, unknown>)[named.by] : undefined;
      if (typeof sessionId === 'string') await this.notAside(device, sessionId);
      // Whether a card was answered from a phone is said by the computer a phone asked (a phone's own word is not taken); a
      // computer passing a phone's answer on to the holder carries it.
      const fromComputer = isComputerKind(this.deps.desk?.kindOf(device) ?? null);
      const args = CONNECT_OPS[request.op].fields.includes('phone') ? { ...request.args, phone: fromComputer ? (request.args as { phone?: unknown }).phone === true : true } : request.args;
      // A phone's request is carried to the holder from here; another computer's, or one asked of this computer by name
      // (`by: AT`: a start, a draft's file), is carried out here or refused, never passed on.
      return this.deps.desk?.kindOf(device) === 'phone' && !held.askedByName(request.op) ? held.perform(request.op, args as never) : held.receive(request.op, args as never, device);
    }
    // A sidebar is used only beside its conversation at a desktop: a phone's op never acts on one, and another desktop's
    // only watches it and marks it seen, as its own window does; it is in no list to arrange (kestrel-connect.md, "Sidebars").
    if ('sessionId' in request.args) await this.notAside(device, request.args.sessionId, !ASIDE_DESK_OPS.has(request.op));
    // Tagging a session another computer runs, or moving it into a group, is the account's arrangement: carried out
    // here, as the window does it, with nothing asked of that computer (arrange-elsewhere.ts; Matt, 2026-11-29).
    if (request.op === 'session.tag' || request.op === 'session.group') {
      const arranged = await this.arrangeElsewhere(request);
      if (arranged !== null) return arranged;
    }
    // Archiving or restoring a session another computer runs is the account's too (issue 123): set here, as the window's
    // Archive does it, with nothing asked of that computer; a session of this computer's keeps its own archive below.
    if (request.op === 'session.archive' && (await archivesOnAccount(this.deps.workspace, request.args.sessionId))) {
      if (request.args.receipt && request.args.archived) return this.deps.workspace.archiveAccountMember(request.args.sessionId);
      await archiveElsewhere(this.deps.workspace, request.args.sessionId, request.args.archived);
      return {};
    }
    // A followup is the account's: changed here by the window's own route, whichever computer's session offered it.
    if (request.op === 'session.followupItem') {
      await this.followupShown(device, followupId(request.args.sessionId, request.args.turn));
      if ('edit' in request.args) checkEditTravels(request.args.edit);
      return deskSessionOp(request, this.deps.sessionRoute ?? null, this.deps.runtime, this.deps.here);
    }
    // A session's page as another desktop shows it: the route's own function (desk-session.ts).
    if (isDeskSessionRequest(request)) {
      await this.session(request.args.sessionId);
      return deskSessionOp(request, this.deps.sessionRoute ?? null, this.deps.runtime, this.deps.here);
    }
    switch (request.op) {
      case 'state.read':
        this.markRead(device, 'state');
        return this.stateAnswer();
      case 'session.watch':
        return this.watch(device, request.args.sessionId);
      case 'session.unwatch':
        this.watching.get(device)?.delete(request.args.sessionId);
        return Promise.resolve({ watching: false });
      case 'session.seen':
        return this.seen(request.args.sessionId);
      case 'pins.set':
        return this.pin(device, request.args);
      case 'session.complete':
        // The window's Mark complete, by the route's own function: its sessions under it, its refusals, its unpinning.
        // Every session it would touch, a retry's receipt too, is checked as the top one is: a sidebar is never acted on,
        // and one state.read leaves out is never changed or named.
        return completeSession(this.deps.workspace, this.deps.runtime.completionPrefs, request.args.sessionId, request.args.complete, {
          only: request.args.only, requestId: request.args.requestId, refusal: (s) => connectCompletionRefusal(s, this.deps.projectKeptOff),
        });
      case 'session.group':
        return this.group(request.args);
      case 'followups.undoCompletion': {
        const runs = this.deps.runtime.followupRuns;
        if (!runs) throw new Refused(`Followups are not available on ${this.deps.here}.`);
        await this.followupShown(device, request.args.id);
        await runs.undo(request.args.id, request.args.token);
        return {};
      }
      case 'reviews.read':
        return this.readList(device, 'reviews');
      case 'tickets.read':
        return this.readList(device, 'tickets');
      case 'reviews.seen':
        this.reviewStore().markSeen(request.args.keys, request.args.seen);
        return Promise.resolve({ ok: true });
      case 'reviews.dismiss':
        this.reviewStore().dismiss(request.args.keys, request.args.dismissed);
        return Promise.resolve({ ok: true });
      case 'tickets.seen':
        return this.ticket('seen', 'PUT', { keys: request.args.keys, seen: request.args.seen });
      case 'tickets.dismiss':
        return this.ticket('dismissed', 'PUT', { keys: request.args.keys, dismissed: request.args.dismissed });
      case 'tickets.statuses':
        return this.ticket('statuses', 'GET', {}, request.args.key);
      case 'tickets.move':
        return this.ticket('move', 'POST', { key: request.args.key, to: request.args.to });
      case 'tickets.comment':
        return this.ticket('comment', 'POST', { key: request.args.key, body: request.args.body });
      case 'tickets.detail':
        return this.ticket('read', 'POST', { key: request.args.key });
      case 'tickets.work':
        return this.workTicket(request.args.key);
      // Desk only, checked in `answer` against this computer's keyring (onboarding.md 19.6).
      case 'vault.poll': {
        const vault = this.deps.desk?.vault;
        if (!vault) throw new Refused('Kestrel Vault is unavailable on this computer.');
        try {
          return await vault.answer(device, request.args);
        } catch (error) {
          throw error instanceof Refused ? error : new Refused('Kestrel Vault could not answer.');
        }
      }
      // Desk only: a worker node's Update now (worker-nodes.md 4.2).
    }
  }

  /**
   * Refuses a sidebar to a phone, by the kind the keyring says the asking device is (never a field it sets), whichever
   * computer holds it; to a desktop only for an op that `always` refuses one. A session kept off Kestrel Connect is
   * refused to every device. Any other id (one not in Kestrel too) is left to the op's own check.
   */
  private async notAside(device: string, sessionId: string, always = false): Promise<void> {
    const state = await this.deps.workspace.state();
    const session = state.sessions.find((s) => s.id === sessionId) ?? state.archived.sessions.find((s) => s.id === sessionId);
    const refusesAside = always || !isComputerKind(this.deps.desk?.kindOf(device) ?? null);
    if (refusesAside && (session ? session.aside : (await this.deps.workspace.view()).sessions.some((s) => s.id === sessionId && s.aside))) throw new Refused(ASIDE_REFUSAL);
    if (session && !this.shownToPhone(session, state)) throw new Refused('That session is kept off Kestrel Connect.');
  }

  /**
   * `session.tag` and `session.group` for a session another computer of the account runs: the same routes the window's
   * Tag and Move to group call for one (arrange-elsewhere.ts), stamping its fields in the account's arrangement, so a
   * phone need not reach the computer it runs on. Null when the session is this computer's (or nowhere): the op's own
   * check then answers.
   */
  private async arrangeElsewhere(request: Extract<ConnectRequest, { op: 'session.tag' | 'session.group' }>): Promise<unknown> {
    const id = request.args.sessionId;
    const state = await this.deps.workspace.state();
    if (state.sessions.some((s) => s.id === id) || state.archived.sessions.some((s) => s.id === id)) return null;
    const session = (await this.deps.workspace.view()).sessions.find((s) => s.id === id && s.runsOn);
    if (!session) return null;
    const call =
      request.op === 'session.group'
        ? { parts: ['api', 'sessions', id, 'move'], method: 'POST', body: { groupId: request.args.groupId } }
        : request.args.on
          ? { parts: ['api', 'sessions', id, 'tags'], method: 'POST', body: { tag: request.args.tag } }
          : { parts: ['api', 'sessions', id, 'tags', encodeURIComponent(request.args.tag)], method: 'DELETE', body: {} };
    const answer = await arrangeElsewhereRoute(call.parts, call.method, async () => call.body, session, this.deps.workspace);
    if (!answer) return null;
    const error = typeof answer.body === 'object' && answer.body !== null ? (answer.body as { error?: unknown }).error : undefined;
    if (answer.status >= 400) throw new Refused(typeof error === 'string' ? error : 'That could not be done.');
    return answer.body ?? {};
  }

  /** Whether another device is shown a session: not a private job's run, not in a project kept off Kestrel Connect (a sidebar by its parent's). */
  private shownToPhone(session: Session, state: WorkspaceState): boolean {
    return shownOverConnect(session, this.deps.projectKeptOff, parentsIn(state));
  }

  /** A session anywhere in the workspace, archived ones too, or refused. */
  private async session(sessionId: string): Promise<Session> {
    const state = await this.deps.workspace.state();
    const session = state.sessions.find((s) => s.id === sessionId) ?? state.archived.sessions.find((s) => s.id === sessionId);
    if (!session) throw new Refused('That session is no longer in Kestrel.');
    if (!this.shownToPhone(session, state)) throw new Refused('That session is kept off Kestrel Connect.');
    return session;
  }

  /** What leaves this computer of a conversation, by the one rule (sessions/over-connect.ts). */
  private overConnect() {
    return { workspace: this.deps.workspace, runtime: this.deps.runtime, keptOff: this.deps.projectKeptOff ?? null };
  }

  private withheldCards(messages: readonly ChatMessage[], shared?: ReadonlySet<string>): Promise<ChatMessage[]> {
    return travellingMessages(this.overConnect(), messages, shared);
  }

  /** The sessions this computer shares over Kestrel Connect, archived ones included. */
  private sharedIds(state: WorkspaceState): Set<string> {
    return sharedIds(state, this.deps.projectKeptOff);
  }

  /** Refuses a followup the asking device is not shown (followups/over-connect.ts). */
  private async followupShown(device: string, id: string): Promise<void> {
    const { workspace, runtime } = this.deps;
    if (runtime.followups) await checkFollowupShown({ workspace, followups: runtime.followups, keptOff: this.deps.projectKeptOff ?? null }, id, !isComputerKind(this.deps.desk?.kindOf(device) ?? null));
  }

  /** From the first watch on, each watched session's followups go to the phones watching it whenever they change, wherever they were changed. */
  private followFollowups(): void {
    this.offFollowups ??= this.deps.runtime.followups?.onChange((json) => {
      const watched = new Set([...this.watching.values()].flatMap((ids) => [...ids]));
      if (!watched.size) return;
      const view = JSON.parse(json) as FollowupsView;
      for (const sessionId of watched) {
        const followups = phoneFollowupsOf(view, sessionId);
        const said = JSON.stringify(followups);
        if (this.followupsSent.get(sessionId) === said) continue;
        this.followupsSent.set(sessionId, said);
        this.publish(sessionId, { followups });
      }
    }) ?? null;
  }

  private async watch(device: string, sessionId: string) {
    await this.session(sessionId);
    this.followFollowups();
    // What this device read before it watched is not known: the next change is sent whatever was sent before.
    this.followupsSent.delete(sessionId);
    const set = this.watching.get(device) ?? new Set<string>();
    this.watching.set(device, set.add(sessionId));
    return { watching: true };
  }

  /**
   * As the window does when a session is opened: its activity counts as looked at (shared/unread.ts), and so does that
   * of every session under it (read-along.ts). Only what the device is shown: a session under it that is kept off
   * Kestrel Connect was not read there, and keeps its dot.
   */
  private async seen(sessionId: string) {
    await this.session(sessionId);
    const state = await this.deps.workspace.state();
    const own = new Map(state.sessions.map((s) => [s.id, s]));
    // A session another computer holds reached this one over Kestrel Connect, so it is shown already.
    const shown = (id: string) => { const session = own.get(id); return !session || this.shownToPhone(session, state); };
    await this.deps.workspace.seen.mark(readAlong(sessionId, await this.deps.workspace.view()).filter(shown));
    return { seen: true };
  }

  /** As the window's Pin and Unpin (POST /api/pins): the same call, the same refusals. The new pins reach every window and phone by the state push. */
  private async pin(device: string, { kind, id, pinned }: ConnectOpArgs['pins.set']) {
    // A sidebar is listed nowhere, so it is never pinned (kestrel-connect.md, "Sidebars").
    if (kind === 'session') await this.notAside(device, id, true);
    await this.deps.workspace.setPinned(kind, id, pinned);
    return {};
  }

  /** The Scopes of Work a phone draws, by the one rule (sessions/over-connect.ts `phoneScopes`). */
  private phoneScopes(state: WorkspaceState, view: ScopesView): PhoneScope[] {
    return phoneScopes(state, view, this.deps.projectKeptOff);
  }

  /** As the sidebar's Move to group (POST /api/sessions/:id/move): the same call, the same refusals; the sessions moved with it come back. */
  private async group({ sessionId, groupId }: ConnectOpArgs['session.group']) {
    await this.session(sessionId);
    return { moved: await this.deps.workspace.moveSession(sessionId, groupId) };
  }

  /** From now on the device is sent this again when it changes, until it says bye. */
  private markRead(device: string, kind: ReadKind): void {
    const set = this.reading.get(device) ?? new Set<ReadKind>();
    this.reading.set(device, set.add(kind));
  }

  /** The state as GET /api/state gives it, with the seen record as GET /api/seen gives it. */
  private async stateAnswer(): Promise<StateAnswer> {
    const ws = this.deps.workspace;
    const [whole, allSeen, view, orders, colours, heads, book, jobs, workflowsView, factoriesView, scopesView] = await Promise.all([ws.state(), ws.seen.view(), ws.view(), ws.arrangement.orders(), this.deps.runtime.colours.current(), ws.account.heads(), ws.arrangement.book(), this.deps.runtime.jobActions?.accountView(), this.deps.runtime.workflows.view(), this.deps.runtime.factories.view(), ws.scopes.view()]);
    // No phone draws the end of a worker's reply: it reads the conversation.
    const state: WorkspaceState = { ...whole, sessions: whole.sessions.map((s) => {
      if (!s.lastReply) return s;
      const { lastReply: _reply, ...rest } = s;
      return rest;
    }) };
    // The pins in sight in the window's view, in the account's order: a pinned session of another computer is listed too.
    // The sidebar's orders and colours are the account's arrangement, so a phone draws the same sidebar, and so are the
    // archives: those of other computers' sessions it would not learn from their sleeping computer, and why one was set back.
    const own = new Set([...state.sessions, ...state.archived.sessions].map((s) => s.id));
    const archive = accountArchiveView(view, heads, own, book);
    const keptOff = this.deps.projectKeptOff ?? (() => false);
    const foremanCards = (await this.deps.runtime.foreman?.openCards().catch(() => undefined)) ?? [];
    // While Factories is switched off (shared/factories-switch.ts) a phone gets no workflows or arrivals at all.
    const workflows = this.deps.runtime.agentBook.switch.on ? phoneWorkflowsOf({ ...workflowsView, factories: factoriesView.factories, arrivals: factoriesView.arrivals, foremanCards }, keptOff) : undefined;
    const scopes = this.phoneScopes(state, scopesView);
    // Run marks carry the lead and run IDs. Share them only with the corresponding phone runs.
    const runKeys = runMarkKeys(workflows?.runs ?? []);
    const seen = Object.fromEntries(Object.entries(allSeen).filter(([id]) => !isRunMark(id) || runKeys.has(id)));
    // The artifacts, read only (kestrel-artifacts.md, section 11): none kept off, removed, or of a factory while Factories is off.
    const listed = phoneArtifactsOf(await this.deps.runtime.phoneArtifacts().catch(() => []), this.deps.runtime.agentBook.switch.on);
    const artifacts = listed.length ? { artifacts: listed } : {};
    const hasPrivateRuns = [...state.sessions, ...state.archived.sessions].some((session) => session.jobRun?.private);
    if (!hasPrivateRuns && !this.hasPrivateProjects(state)) return { ...state, pins: view.pins, seen, orders, colours, accountArchive: archive, ...artifacts, ...(scopes.length ? { scopes } : {}), ...(workflows ? { workflows } : {}), ...(jobs ? { jobs } : {}) };
    const parentOf = parentsIn(state);
    const keep = (session: Session) => shownOverConnect(session, this.deps.projectKeptOff, parentOf);
    const hidden = new Set([...state.sessions, ...state.archived.sessions].filter((s) => !keep(s)).map((s) => s.id));
    const show = (id: string) => !hidden.has(id);
    // A workflow's completion names only sessions shown here, whoever started it (shared/connect-visibility.ts).
    const sessions = state.sessions.filter(keep).map((s) => workflowsShown(s, show));
    const archivedSessions = state.archived.sessions.filter(keep).map((s) => workflowsShown(s, show));
    const projects = state.projects.filter((p) => !keptOff(p.id));
    const groups = state.groups.filter((g) => !keptOff(g.projectId ?? null));
    const archivedGroups = state.archived.groups.filter((g) => !keptOff(g.projectId ?? null));
    const visibleGroups = new Set([...groups, ...archivedGroups].map((g) => g.id));
    const links = state.links.filter((l) => show(l.parentId) && show(l.childId));
    const tree = (rows: TreeNode[]): TreeNode[] => rows.flatMap((row) => {
      const children = tree(row.children);
      return show(row.sessionId) ? [{ ...row, children, movedFrom: row.movedFrom && show(row.movedFrom) ? row.movedFrom : null }] : children;
    });
    const workstreams = state.workstreams.filter((w) => w.sessionIds.every(show));
    const archivedWorkstreams = state.archivedWorkstreams.filter((w) => w.sessionIds.every(show));
    return {
      ...state, projects, groups, sessions, links, workstreams, archivedWorkstreams, ...artifacts, ...(scopes.length ? { scopes } : {}), ...(workflows ? { workflows } : {}), ...(jobs ? { jobs } : {}),
      trees: Object.fromEntries(Object.entries(state.trees).filter(([id]) => id === 'ungrouped' || visibleGroups.has(id)).map(([id, rows]) => [id, tree(rows)])),
      waits: state.waits?.filter((w) => show(w.waiterId) && show(w.targetId) && workstreams.some((s) => s.id === w.workstreamId)),
      archived: { sessions: archivedSessions, projects: state.archived.projects.filter((p) => !keptOff(p.id)), groups: archivedGroups },
      pins: view.pins.filter((p) => p.kind === 'session' ? show(p.id) : p.kind === 'project' ? !keptOff(p.id) : p.kind === 'group' && visibleGroups.has(p.id)),
      seen: Object.fromEntries(Object.entries(seen).filter(([id]) => show(id))),
      accountArchive: { archived: archive.archived.filter(show), restored: archive.restored.filter(show), refused: archive.refused.filter((r) => show(r.sessionId)) },
    };
  }

  /** The list as the window's page has it, or off in the desk's words; and the device is sent it again when it changes. */
  private readList(device: string, kind: ListKind): Promise<ReviewsAnswer | TicketsAnswer | PullRequestsAnswer> {
    this.markRead(device, kind);
    return this.listAnswer(kind);
  }

  private hasPrivateProjects(state: WorkspaceState): boolean {
    return Boolean(this.deps.projectKeptOff?.(null) || [...state.projects, ...state.archived.projects].some((p) => this.deps.projectKeptOff?.(p.id)));
  }

  private async listAnswer(kind: ListKind): Promise<ReviewsAnswer | TicketsAnswer | PullRequestsAnswer> {
    const ws = this.deps.workspace;
    const state = await ws.state();
    if (!this.hasPrivateProjects(state)) {
      if (kind === 'reviews') return this.lists.reviews();
      if (kind === 'pull-requests') return this.lists.pullRequests();
      return this.lists.tickets();
    }
    const projectOf = new Map([...state.sessions, ...state.archived.sessions].map((s) => [s.id, projectOfSession(s) ?? 'none']));
    if (kind === 'pull-requests') {
      const allowed = new Set([...projectOf].filter(([, project]) => !this.deps.projectKeptOff?.(project)).map(([id]) => id));
      return heldPullRequests(await this.lists.pullRequests(), allowed);
    }
    const off = [...state.projects, ...state.archived.projects].filter((p) => this.deps.projectKeptOff?.(p.id)).map((p) => p.id);
    if (this.deps.projectKeptOff?.(null)) off.push('none');
    const lists = heldLists(await this.lists.reviews(), this.lists.tickets(), off, (id) => projectOf.get(id) ?? null);
    return kind === 'reviews' ? lists.reviews : lists.tickets;
  }

  // ---- the pages' buttons (Matt, 2026-11-24; kestrel-connect.md, "Actions") ---------------------

  private reviewStore(): ReviewRequestStore {
    if (!this.deps.reviewRequests) throw new Refused(`Review requests are not available on ${this.deps.here}.`);
    return this.deps.reviewRequests;
  }

  /** A Tickets route, called as the window calls it: its refusals (tickets off, a source off, a ticket not held) are the phone's. */
  private async ticket(what: string, method: string, body: Record<string, unknown>, key?: string): Promise<unknown> {
    const url = new URL(`http://kestrel/api/tickets/${what}`);
    if (key !== undefined) url.searchParams.set('key', key);
    const answer = await ticketsRoute(['api', 'tickets', what], method, url, async () => body, this.deps.tickets ?? undefined);
    if (!answer) throw new Refused(`${this.deps.here} cannot do that with tickets.`);
    if (answer.status >= 400) throw new Refused((answer.body as { error?: string }).error ?? `${this.deps.here} could not do that with the ticket.`);
    return answer.body;
  }

  /** A8: another device starts a session here only while this computer's switch allows it, and not while a worker node updates (worker-nodes.md 4.2). */
  private async mayStart(): Promise<Set<string>> {
    const updating = this.deps.runtime.nodeUpdate?.refusal();
    if (updating) throw new Refused(updating);
    if (!(await this.deps.runtime.remoteStarts.prefs()).allowed) throw new Refused(remoteStartsOff(this.deps.here));
    return new Set((await this.deps.workspace.state()).sessions.map((s) => s.id));
  }

  /** What a phone may start a session here with: the same value this computer holds as its `offers` record (remote-starts/offers.ts). */
  private async startChoices() {
    const { projects } = await this.deps.workspace.state();
    const off = this.deps.projectKeptOff ? projects.filter((p) => this.deps.projectKeptOff!(p.id)).map((p) => p.id) : this.deps.keptOff();
    const offers = await offersNow(offersSource(this.deps.runtime, this.deps.workspace, this.deps.here, undefined, undefined, this.deps.kind ?? 'app', this.deps.version), off);
    return this.deps.desk?.sharePresets?.() === false ? { ...offers, presets: [] } : offers;
  }


  /** The ticket's Start work button, with the choices the window's button sends, never in Bypass. */
  private async workTicket(key: string) {
    const before = await this.mayStart();
    const choices = deskLeadChoices(await this.deps.workspace.getUiState());
    const session = (await this.ticket('work', 'POST', { key, ...choices })) as Session;
    return { sessionId: session.id, started: !before.has(session.id) };
  }

  // ---- live output ------------------------------------------------------------------------

  private listChanged(kind: ReadKind): void {
    if (![...this.reading.values()].some((kinds) => kinds.has(kind))) return;
    this.changedLists.add(kind);
    this.timer ??= setTimeout(() => this.flush(), LIVE_FLUSH_MS);
  }

  private watched(sessionId: string): boolean {
    for (const set of this.watching.values()) if (set.has(sessionId)) return true;
    return false;
  }

  /** Gathered for a moment and sent once per session to each device watching it, as the window's live channel does. */
  private publish(sessionId: string, patch: RemotePatch): void {
    if (!this.watched(sessionId)) return;
    this.pending.set(sessionId, mergePatch(this.pending.get(sessionId) ?? {}, patch));
    this.timer ??= setTimeout(() => this.flush(), LIVE_FLUSH_MS);
  }

  /** The live batches being filtered and sent, in order (`flush`). */
  private liveChain: Promise<void> = Promise.resolve();

  /** Settles once every live batch flushed so far was sent; for tests. */
  livePushed(): Promise<void> {
    return this.liveChain;
  }

  /** The live batches in the chain not yet sent (`flush`). */
  private liveFiltering = 0;

  /** Sends what was gathered now. Called by the timer; tests call it so they need not wait. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.flushLists();
    const pending = [...this.pending];
    this.pending.clear();
    if (!pending.length) return;
    // With no kept-off check there is no Kestrel Connect sharing to keep anything from (a dispatcher on its own), so a batch
    // needs no filtering unless a Scope of Work card goes with it, whose rows are checked against the sessions they name, or a
    // followup checklist, which may hold a key.
    const filtered = !!this.deps.projectKeptOff || pending.some(([, patch]) => patch.messages?.some((m) => m.scope || m.followup));
    // Batches are sent in the order they were gathered: one that needs no filtering goes at once only while no earlier batch
    // is still being filtered (a lookup waiting), else behind it in the same chain, so it never overtakes one a device would
    // then apply over it.
    if (!filtered && this.liveFiltering === 0) return this.sendLive(pending);
    this.liveFiltering++;
    this.liveChain = this.liveChain.then(async () => {
      if (!filtered) return this.sendLive(pending);
      const state = await this.deps.workspace.state();
      const shared = this.sharedIds(state);
      // Archived sessions too: a device watches and reads one, and its followups change after it is archived.
      const allowed = this.deps.projectKeptOff ? shared : null;
      // A shared conversation may show a card about a run kept off: it goes withheld, as a read of the transcript shows it.
      const shown = await Promise.all(pending.filter(([id]) => !allowed || allowed.has(id)).map(async ([id, patch]): Promise<[string, RemotePatch]> => [id, patch.messages ? { ...patch, messages: await this.withheldCards(patch.messages, shared) } : patch]));
      this.sendLive(shown);
    }).catch((error) => console.error('[kestrel] connect live push failed', error)).finally(() => { this.liveFiltering--; });
  }

  private sendLive(pending: [string, RemotePatch][]): void {
    for (const [sessionId, gathered] of pending) {
      // Shaped once per kind of device: a phone gets the conversation's part, a desktop the page's too.
      const shaped = new Map<boolean, RemotePatch | null>();
      for (const [device, ids] of this.watching) {
        if (!ids.has(sessionId)) continue;
        const desk = isComputerKind(this.deps.desk?.kindOf(device));
        if (!shaped.has(desk)) shaped.set(desk, remotePatch(gathered, desk));
        const patch = shaped.get(desk);
        if (patch) this.deps.send({ v: CONNECT_PROTOCOL_VERSION, from: this.deps.deviceId, to: device, kind: 'push', id: this.newId(), body: { type: 'live', sessionId, patch } });
      }
    }
  }

  /** Each changed list (or the state) once, from the view the store already built, to every device that read it. */
  private flushLists(): void {
    const kinds = [...this.changedLists];
    this.changedLists.clear();
    for (const kind of kinds) {
      const devices = [...this.reading].filter(([, read]) => read.has(kind)).map(([device]) => device);
      if (devices.length === 0) continue;
      const send = (body: ConnectPush) => {
        for (const device of devices) if (this.reading.get(device)?.has(kind)) this.deps.send({ v: CONNECT_PROTOCOL_VERSION, from: this.deps.deviceId, to: device, kind: 'push', id: this.newId(), body });
      };
      if (kind === 'tickets' && !this.deps.projectKeptOff) send({ type: 'tickets', tickets: this.lists.tickets() });
      else if (kind === 'tickets') void this.listAnswer(kind).then((tickets) => send({ type: 'tickets', tickets: tickets as TicketsAnswer }), (error) => console.error('[kestrel] connect tickets push failed', error));
      else if (kind === 'state') void this.stateAnswer().then((state) => send({ type: 'state', state }), (error) => console.error('[kestrel] connect state push failed', error));
      else if (kind === 'pull-requests') void this.listAnswer(kind).then((pullRequests) => send({ type: 'pull-requests', pullRequests: pullRequests as PullRequestsAnswer }), (error) => console.error('[kestrel] connect pull-requests push failed', error));
      else void this.listAnswer(kind).then((reviews) => send({ type: 'reviews', reviews: reviews as ReviewsAnswer }), (error) => console.error('[kestrel] connect reviews push failed', error));
    }
  }
}
