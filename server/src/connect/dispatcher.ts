import { scopeAction } from '../scope-of-work/routes.ts';
import { outOfScopeRev } from '../scope-of-work/phone-rev.ts';
import { phoneScopesOf, scopeReceiptsTravelling, type PhoneScope, type ScopesView } from '@kestrel/agent-contract/shared/scope-of-work';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';
import { localJobCard } from '@kestrel/agent-contract/shared/suggestions';
import { ASSIGNMENT_GUIDANCE } from '@kestrel/agent-contract/shared/turn-reports';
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
import { AGENT_LABEL, type Agent, type ChatMessage, type LivePatch, type Session, type TreeNode, type WorkspaceState } from '@kestrel/agent-contract/model';
import type { KestrelKind } from '@kestrel/agent-contract/shared/host-kind';
import { isSetupRunTool, SETUP_AT_DESK } from '../shared/setup-agent.ts';
import { isAbsolute } from 'node:path';
import { Refused } from '@kestrel/agent-contract/refused';
import { NOT_THERE, readCardFile, type CardFileAnswer } from './card-files.ts';
import { DESIGN_KIND, sanitizeDesignResult } from '@kestrel/agent-contract/shared/design-review';
import { whereIsMachine } from '@kestrel/agent-contract/shared/machines';
import type { SessionRuntime } from '../runtime.ts';
import { setAutopilot } from '../pull-requests/autopilot-api.ts';
import { completeSession } from '../completion-prefs/complete-session.ts';
import { checkEnvelope, checkRequestFrom, CONNECT_PROTOCOL_VERSION, isConnectId, versionRefusal, type ConnectOpArgs, type ConnectRequest, type ConnectResponse, type Envelope } from '@kestrel/agent-contract/shared/connect-ops';
import { carriedFiles } from '../shared/remote-carry.ts';
import type { SessionRoute } from '../session-routes.ts';
import { deskSessionOp, isDeskSessionRequest } from './desk-session.ts';
import { pageRefusal, transcriptPage } from '@kestrel/agent-contract/shared/transcript-page';
import { heldLists, heldPullRequests, type PullRequestsAnswer, type ReviewsAnswer, type StateAnswer, type TicketsAnswer } from '../shared/connect-lists.ts';
import { projectOfSession } from '@kestrel/agent-contract/shared/project-groups';
import { ASIDE_REFUSAL } from '@kestrel/agent-contract/shared/connect-ops';
import { connectCompletionRefusal, shownOverConnect, workflowsShown } from '../shared/connect-visibility.ts';
import { isComputerKind, type DeviceKind } from '@kestrel/agent-contract/shared/connect';
import { asCardPayload, CARD_KEPT_OFF, CARD_KIND, withheldCardMessages } from '@kestrel/agent-contract/shared/factory-card-payload';
import type { Workspace } from '../workspace.ts';
import type { ValueRequests } from '../setup-values/requests.ts';
import type { VaultSync } from '../kestrel-vault/sync.ts';
import { connectLists, type ConnectLists, type ListKind } from './lists.ts';
import { isRunMark } from '@kestrel/agent-contract/shared/account-seen';
import { runMarkKeys } from '../shared/run-failures.ts';
import { phoneWorkflowsOf } from '../shared/phone-workflows.ts';
import { phoneArtifactsOf } from '../shared/phone-artifacts.ts';
import { deskLeadChoices } from '../remote-starts/choices.ts';
import { remoteStartsOff } from '../remote-starts/prefs.ts';
import { agentModels, offersNow, offersSource } from '../remote-starts/offers.ts';
import { remoteStartRun, type AgentModels } from '@kestrel/agent-contract/remote-starts/session-start';
import { checkClone, type CloneProbe } from '../project-clone/checks.ts';
import type { ProjectCloner } from '../project-clone/clone.ts';
import { cloneTargetOf, cloningNote } from '@kestrel/agent-contract/shared/project-clone';
import type { UpdateNowAnswer } from '@kestrel/agent-contract/shared/node-update';
import { notANode } from '@kestrel/agent-contract/shared/computer-settings';
import type { NodeSettingsOps } from '../node-settings/service.ts';
import { doesNotHave } from '@kestrel/agent-contract/shared/start-computer';
import { noRunnerThere, startLine, withoutParent, withParent } from '@kestrel/agent-contract/shared/delegate-elsewhere';
import { nextRunner, type WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { routedRunners } from '../shared/smart-routing.ts';
import { agentRunners, localAgentProject } from '@kestrel/agent-contract/shared/account-agents';
import { defaultFactoryOf, whoDoes } from '@kestrel/agent-contract/shared/account-factories';
import { partLabel, partOf, partPresets, roleNamed, unknownRoleRefusal, type PartAgent, type RoleDef } from '@kestrel/agent-contract/shared/roles';
import { withRoleOpening } from '@kestrel/agent-host/shared/design-work';
import { fromWire } from '@kestrel/agent-contract/shared/user-said';
import { startAt } from '../delegate-elsewhere/carry.ts';
import { chosenFolder } from '../runtime/projects.ts';
import type { CloneStart } from '../runtime/workdir.ts';
import { startRequestedReview } from '../review-requests/start-requested.ts';
import type { ReviewRequestStore } from '../review-requests/store.ts';
import { ticketsRoute, type TicketsApi } from '../tickets/api.ts';

/**
 * A frame pushed to a phone: live output of a session it watches, or the Code reviews or Tickets list
 * again when it changed, to a device that read it since its channel opened; and the state again when the
 * seen record changed, to a device that read the state since its channel opened.
 */
export type ConnectPush = { type: 'live'; sessionId: string; patch: LivePatch } | { type: 'state'; state: StateAnswer } | { type: 'reviews'; reviews: ReviewsAnswer } | { type: 'tickets'; tickets: TicketsAnswer } | { type: 'pull-requests'; pullRequests: PullRequestsAnswer };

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
function remotePatch(patch: LivePatch, desk: boolean): LivePatch | null {
  const out: LivePatch = {
    ...(patch.messages ? { messages: patch.messages.filter((message) => !localJobCard(message.suggestion)) } : {}),
    ...(patch.removedMessages ? { removedMessages: patch.removedMessages } : {}),
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.queue ? { queue: patch.queue } : {}),
    ...(patch.settings ? { settings: patch.settings } : {}),
    ...(patch.replacedBy ? { replacedBy: patch.replacedBy } : {}),
    // How full the context window is, as the window's ring shows it; counts and category names only.
    ...(patch.context ? { context: patch.context } : {}),
    ...(desk ? deskPart(patch) : {}),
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
  private readonly pending = new Map<string, LivePatch>();
  /** Device id -> the lists it has read since its channel opened, and so is sent again when they change. */
  private readonly reading = new Map<string, Set<ReadKind>>();
  private readonly changedLists = new Set<ReadKind>();
  private timer: NodeJS.Timeout | null = null;
  private counter = 0;
  private readonly lists: ConnectLists;
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: ConnectDeps) {
    this.lists = deps.lists ?? connectLists(deps.runtime.reviewPrefs, null, null);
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
    this.unsubscribe = () => {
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
      if (error instanceof Refused) return { ok: false, reason: error.message };
      console.error('[kestrel] connect request failed', request.value.op, error);
      return { ok: false, reason: SOMETHING_WENT_WRONG(this.deps.here) };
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
    this.watching.delete(device);
    this.reading.delete(device);
  }

  close(): void {
    this.deps.desk?.values?.close();
    this.unsubscribe();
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
    // A sidebar is used only beside its conversation at the desk: no op acts on one (kestrel-connect.md, "Sidebars").
    if ('sessionId' in request.args) await this.notAside(request.args.sessionId);
    // restore_session from a session on another computer: the user's Restore, with the line naming who and why.
    if (request.op === 'session.archive' && request.args.by) {
      await this.session(request.args.sessionId);
      await this.deps.runtime.delegation.controls.restoreFor(request.args.sessionId, request.args.by, request.args.reason);
      return { restored: true };
    }
    // Tagging a session another computer runs, or moving it into a group, is the account's arrangement: carried out
    // here, as the window does it, with nothing asked of that computer (arrange-elsewhere.ts; Matt, 2026-11-29).
    if (request.op === 'session.tag' || request.op === 'session.group') {
      const arranged = await this.arrangeElsewhere(request);
      if (arranged !== null) return arranged;
    }
    // Archiving or restoring a session another computer runs is the account's too (issue 123): set here, as the window's
    // Archive does it, with nothing asked of that computer; a session of this computer's keeps its own archive below.
    if (request.op === 'session.archive' && !request.args.by && (await archivesOnAccount(this.deps.workspace, request.args.sessionId))) {
      if (request.args.receipt && request.args.archived) return this.deps.workspace.archiveAccountMember(request.args.sessionId);
      await archiveElsewhere(this.deps.workspace, request.args.sessionId, request.args.archived);
      return {};
    }
    // A session's page as another desktop shows it: the route's own function (desk-session.ts).
    if (isDeskSessionRequest(request)) {
      await this.session(request.args.sessionId);
      return deskSessionOp(request, this.deps.sessionRoute ?? null, this.deps.runtime, this.deps.here);
    }
    switch (request.op) {
      case 'job.pause': {
        const jobs = this.deps.runtime.jobActions;
        if (!jobs) throw new Refused('Scheduled jobs are unavailable on this computer.');
        const job = await jobs.read(request.args.jobId);
        if (await jobs.privateJob?.(job)) throw new Refused('This job stays on this computer.');
        await jobs.edit(job.id, { paused: request.args.paused });
        return { paused: request.args.paused };
      }
      case 'job.preflight': {
        const preflight = this.deps.runtime.jobActions?.preflightHere;
        if (!preflight) throw new Refused('Job pre-flight is unavailable on this computer.');
        return preflight(request.args.jobId, true);
      }
      case 'job.run': {
        const run = this.deps.runtime.jobActions?.runHere;
        if (!run) throw new Refused('Job test runs are unavailable on this computer.');
        await this.mayStart();
        return run(request.args.jobId, request.args.runId, true);
      }
      case 'workstream.setStatus':
        return this.deps.workspace.setWorkstreamStatus(request.args.workstreamId, request.args.status);
      case 'state.read':
        this.markRead(device, 'state');
        return this.stateAnswer();
      case 'session.read':
        return this.read(request.args);
      case 'session.watch':
        return this.watch(device, request.args.sessionId);
      case 'session.unwatch':
        this.watching.get(device)?.delete(request.args.sessionId);
        return Promise.resolve({ watching: false });
      case 'session.attach':
        return this.attach(request.args);
      case 'session.reply':
        return this.replyTo(request.args);
      case 'session.answer':
        return this.answerCard(request.args);
      case 'session.checkTurn':
        return this.deps.runtime.checkWorkerTurn(await this.session(request.args.sessionId));
      case 'session.stop':
        return request.args.by ? this.stopBy(device, request.args.sessionId, request.args.by, request.args.reason ?? '') : this.stop(request.args.sessionId);
      case 'session.compact':
        return request.args.by ? this.compactBy(request.args.sessionId, request.args.by) : this.compact(request.args.sessionId);
      case 'session.commands':
      case 'session.unqueue':
        return this.controlled(request);
      case 'session.reviewBy':
        return this.reviewBy(device, request.args);
      case 'session.start':
        return this.startSession(device, request.args);
      case 'session.report':
        return this.deps.runtime.delegation.reportFromElsewhere(device, request.args);
      case 'run.note':
        return this.deps.runtime.takeRunNote(request.args);
      case 'run.stop':
        return this.deps.runtime.stopRun(request.args.run, request.args.reason);
      case 'factory.request':
        // A run on that computer asks a factory whose project is here (factories/requests.ts): recorded for its foreman.
        return this.deps.runtime.factoryRequests.take(request.args, device);
      case 'session.fold':
        await this.session(request.args.toId);
        await this.notAside(request.args.toId);
        return this.deps.runtime.delegation.foldFrom(device, request.args);
      case 'session.refold':
        await this.session(request.args.parentId);
        await this.notAside(request.args.parentId);
        await this.deps.runtime.delegation.refold(request.args.parentId, request.args.childId, request.args.foldId);
        return {};
      case 'session.detachFold':
        if (request.args.side === 'owner') {
          await this.session(request.args.childId);
          return this.deps.runtime.delegation.detachFold(request.args.childId, 'fold|' + request.args.foldId);
        }
        await this.deps.workspace.releaseRemoteFold(request.args.childId, request.args.foldId, request.args.side, device);
        return {};
      case 'session.ask':
      case 'session.note':
      case 'session.wait':
        return this.betweenSessions(device, request);
      case 'session.startChoices':
        return this.startChoices();
      case 'session.seen':
        return this.seen(request.args.sessionId);
      case 'pins.set':
        return this.pin(request.args);
      case 'scope.move':
        return this.scope(request.args.sessionId, 'move', request.args);
      case 'scope.remove':
        return this.scope(request.args.sessionId, 'remove', request.args);
      case 'scope.restore':
        return this.scope(request.args.sessionId, 'restore', request.args);
      case 'scope.outOfScope':
        return this.scope(request.args.sessionId, 'out-of-scope', request.args);
      case 'session.complete':
        // The window's Mark complete, by the route's own function: its sessions under it, its refusals, its unpinning.
        // Every session it would touch, a retry's receipt too, is checked as the top one is: a sidebar is never acted on,
        // and one state.read leaves out is never changed or named.
        return completeSession(this.deps.workspace, this.deps.runtime.completionPrefs, request.args.sessionId, request.args.complete, {
          only: request.args.only, requestId: request.args.requestId, refusal: (s) => connectCompletionRefusal(s, this.deps.projectKeptOff),
        });
      case 'session.group':
        return this.group(request.args);
      case 'media.read':
        return this.media(request.args);
      case 'attachment.read':
        return this.attachment(request.args);
      case 'file.read':
        return this.cardFile(request.args);
      case 'design.shotRead':
        return this.designShot(request.args);
      case 'design.approved': {
        const { sessionId, designerId, title, finalPass } = request.args;
        await this.session(sessionId);
        await this.notAside(sessionId);
        const deferred = await this.deps.runtime.delegation.receiveDesignApprovalFromElsewhere(sessionId, { id: designerId, title, finalPass });
        return deferred ? { deferred } : {};
      }
      case 'review.post':
        return this.postReview(request.args);
      case 'suggestion.answer':
        return this.suggestion(request.args.sessionId, request.args.suggestionId, (s) => s.answer(request.args.sessionId, request.args.suggestionId, request.args.button, request.args.picks, request.args.toggles, request.args.text, { ...(request.args.revision !== undefined ? { revision: request.args.revision } : {}), ...(request.args.answers !== undefined ? { answers: request.args.answers } : {}), phone: !isComputerKind(this.deps.desk?.kindOf(device) ?? null) }));
      case 'suggestion.dismiss':
        return this.suggestion(request.args.sessionId, request.args.suggestionId, (s) => s.dismiss(request.args.sessionId, request.args.suggestionId));
      case 'suggestion.undo':
        return this.suggestion(request.args.sessionId, request.args.suggestionId, (s) => s.undo(request.args.sessionId, request.args.suggestionId));
      case 'review.watch':
        await this.session(request.args.sessionId);
        await this.deps.runtime.reviewAutopilot.set(request.args.sessionId, request.args.on, request.args.cardId, request.args.autoApprove);
        return { on: request.args.on };
      case 'autopilot.set':
        return this.autopilotSet(request.args);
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
      case 'reviews.start':
        return this.startReview(request.args.key, request.args.autoPermissions);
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
      case 'pullRequests.read':
        return this.readList(device, 'pull-requests');
      case 'findings.act':
        return this.findingAct(request.args);
      case 'reviewEnd.act':
        return this.reviewEndAct(request.args);
      // Desk only, checked in `answer` against this computer's keyring (onboarding.md 19.6).
      case 'setup.values':
        return this.setupValues(device, request.args);
      case 'setup.values.withdraw':
        this.deps.desk?.values?.withdraw(device, request.args.requestId);
        return {};
      case 'vault.poll': {
        const vault = this.deps.desk?.vault;
        if (!vault) throw new Refused('Kestrel Vault is unavailable on this computer.');
        try {
          return await vault.answer(device, request.args);
        } catch (error) {
          throw error instanceof Refused ? error : new Refused('Kestrel Vault could not answer.');
        }
      }
      case 'session.attachFile':
        return this.attach(request.args);
      // Desk only: a worker node's Update now (worker-nodes.md 4.2).
      case 'node.update':
        return this.updateNode();
      // Desk only: a worker node's settings and Restart, from its page on another computer (worker-nodes.md section 10).
      case 'node.settings.set':
        return this.nodeSettings().set(request.args.key, request.args.value);
      case 'node.restart':
        return this.nodeSettings().restart();
      // Desk only: any computer's settings and its worktrees, from Settings with it picked (worker-nodes.md 18.3).
      case 'computer.settings.set':
        return this.nodeSettings().setComputer(request.args.key, request.args.value);
      case 'computer.worktrees.remove':
        return this.nodeSettings().removeWorktrees(request.args.sessionIds);
    }
  }

  /**
   * Another computer asks for a set-up step's values: answered only after the person here says Allow
   * (setup-values/requests.ts). What comes back is put in this reply alone, which the channel seals; it is
   * never logged, so every failure here is a refusal in fixed words.
   */
  private async setupValues(device: string, args: ConnectOpArgs['setup.values']): Promise<unknown> {
    const values = this.deps.desk?.values;
    if (!values) throw new Refused(`${this.deps.here} cannot copy set-up values: Set up this computer is not available there.`);
    try {
      return await values.ask(device, args);
    } catch (error) {
      throw error instanceof Refused ? error : new Refused(`${this.deps.here} could not answer.`);
    }
  }

  /** Update now: the node's updater, which waits only for running turns and names them. A computer that is not a node refuses. */
  private async updateNode(): Promise<UpdateNowAnswer> {
    const updater = this.deps.runtime.nodeUpdate;
    if ((this.deps.kind ?? 'app') !== 'node' || !updater) throw new Refused(`${this.deps.here} is not a worker node: it is updated as an app.`);
    return updater.updateNow();
  }

  /** The target computer’s settings service (node-settings/service.ts). */
  private nodeSettings(): NodeSettingsOps {
    const settings = this.deps.runtime.nodeSettings;
    if (!settings) throw new Refused(notANode(this.deps.here));
    return settings;
  }

  /** Refuses a sidebar; any other id (one not in Kestrel too) is left to the op's own check. */
  private async notAside(sessionId: string): Promise<void> {
    const state = await this.deps.workspace.state();
    const session = state.sessions.find((s) => s.id === sessionId) ?? state.archived.sessions.find((s) => s.id === sessionId);
    if (session?.aside) throw new Refused(ASIDE_REFUSAL);
    if (session && !this.shownToPhone(session)) throw new Refused('That session is kept off Kestrel Connect.');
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

  /** A session anywhere in the workspace, archived ones too, or refused. */
  /** Whether another device is shown a session: not a private job's run, not in a project kept off Kestrel Connect. */
  private shownToPhone(session: Session): boolean {
    return shownOverConnect(session, this.deps.projectKeptOff);
  }

  private async session(sessionId: string): Promise<Session> {
    const state = await this.deps.workspace.state();
    const session = state.sessions.find((s) => s.id === sessionId) ?? state.archived.sessions.find((s) => s.id === sessionId);
    if (!session) throw new Refused('That session is no longer in Kestrel.');
    if (!this.shownToPhone(session)) throw new Refused('That session is kept off Kestrel Connect.');
    return session;
  }

  /** The conversation as GET /api/sessions/:id gives it: what is stored, with the live one over it. */
  private async messages(sessionId: string): Promise<{ messages: ChatMessage[]; queue: unknown }> {
    const detail = await this.deps.workspace.detail(sessionId);
    if (!detail) throw new Refused('That session is no longer in Kestrel.');
    this.deps.runtime.imports?.opened(detail.session);
    const overlay = this.deps.runtime.overlay(sessionId);
    const shown = (overlay?.messages ?? detail.messages).filter((message) => !localJobCard(message.suggestion));
    return { messages: await this.withheldCards(shown), queue: overlay?.queue ?? detail.queue };
  }

  /**
   * A Factory Card about a run in a project kept off Kestrel Connect, shown in a conversation that is not, goes to
   * another device with nothing of its content and no decision (docs/designs/factory-cards.md, section 4).
   */
  private async withheldCards(messages: readonly ChatMessage[], shared?: ReadonlySet<string>): Promise<ChatMessage[]> {
    // A Scope of Work card's rows leave only as the scope itself would show them: nothing withheld from a phone, with a key
    // shape, or naming a session that is not shared (`scopeReceiptTravelling`).
    const ids = messages.some((m) => m.scope) ? shared ?? this.sharedIds(await this.deps.workspace.state()) : new Set<string>();
    const travelling = scopeReceiptsTravelling(messages, (id) => ids.has(id));
    if (!this.deps.projectKeptOff) return travelling;
    return withheldCardMessages(travelling, (runId) => this.runKeptOff(runId));
  }

  /** The sessions this computer shares over Kestrel Connect (`shownOverConnect`), archived ones included. */
  private sharedIds(state: WorkspaceState): Set<string> {
    return new Set([...state.sessions, ...state.archived.sessions].filter((s) => shownOverConnect(s, this.deps.projectKeptOff)).map((s) => s.id));
  }

  /** Whether a run's cards stay at the desk: its project is kept off Kestrel Connect, or this computer does not hold it (what it is about cannot be known here). */
  private async runKeptOff(runId: string): Promise<boolean> {
    if (!this.deps.projectKeptOff) return false;
    const run = await this.deps.runtime.workflows.runs.get(runId).catch(() => null);
    return !run || this.deps.projectKeptOff(run.project);
  }

  private async read({ sessionId, page }: ConnectOpArgs['session.read']) {
    const { messages, queue } = await this.messages(sessionId);
    const refusal = pageRefusal(messages, page);
    if (refusal) throw new Refused(refusal);
    const found = transcriptPage(messages, page);
    // The page at the end carries how full the window is, by the call the window's ring makes.
    const context = 'before' in page ? {} : await this.deps.runtime.contextShown(sessionId);
    return { sessionId, ...found, messages: found.messages, ...(queue ? { queue } : {}), ...context };
  }

  private async watch(device: string, sessionId: string) {
    await this.session(sessionId);
    const set = this.watching.get(device) ?? new Set<string>();
    this.watching.set(device, set.add(sessionId));
    return { watching: true };
  }

  private async attach({ draftId, name, mediaType, data }: ConnectOpArgs['session.attach'] | ConnectOpArgs['session.attachFile']) {
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length === 0) throw new Refused(mediaType.startsWith('image/') ? 'That photo is empty.' : `${name} is empty.`);
    return this.deps.runtime.attachments.saveDraft(draftId, { name, mediaType }, bytes);
  }

  private async replyTo({ sessionId, text, draftId, attachments, model, permission, effort, fast, agent, relay }: ConnectOpArgs['session.reply']) {
    await this.session(sessionId);
    // A design card's note from the computer its card is on: the user's words, carried as a pass (design-reviews.ts).
    if (relay) return { outcome: await this.deps.runtime.relayDesignNote(sessionId, text) };
    // A desktop's message carries its model, effort, fast mode and mode as the window's route takes them (refused from
    // a phone in `answer`, and Bypass by the list's check); a phone's goes on as the session was set at the desk.
    const settings = { ...(model !== undefined ? { model: model.slice(0, 80) } : {}), ...(permission !== undefined ? { permission } : {}), ...(effort !== undefined ? { effort } : {}), ...(fast !== undefined ? { fast } : {}) };
    // `agent` matters only to an imported claude.ai chat's first message, which starts a new session with it (runtime/continue-chat.ts).
    const outcome = await this.deps.runtime.reply(sessionId, text, settings, { draft: draftRefs({ draftId, attachments }), ...(agent ? { agent } : {}) });
    return { outcome };
  }

  private async answerCard({ sessionId, requestId, optionId, text, answers, confirmed, cancelled }: ConnectOpArgs['session.answer']) {
    const { messages } = await this.messages(sessionId);
    const card = messages.find((m) => m.input?.id === requestId)?.input;
    if (!card && cancelled && messages.some(m => m.id === requestId && m.next)) {
      await this.deps.runtime.answer(sessionId, requestId, { cancelled: true });
      return { answered: true };
    }
    if (!card || card.resolved) throw new Refused('That card is no longer waiting for an answer.');
    // A set-up command runs on this computer only on the word of the person at it (onboarding.md 18.14).
    if (isSetupRunTool(card.tool)) throw new Refused(SETUP_AT_DESK);
    if (optionId !== undefined && !card.options.some((o) => o.id === optionId)) throw new Refused('That is not one of the card\'s choices.');
    await this.deps.runtime.answer(sessionId, requestId, { ...(optionId !== undefined ? { optionId } : {}), ...(text !== undefined ? { text } : {}), ...(answers ? { answers } : {}), ...(confirmed === true ? { confirmed: true } : {}), ...(cancelled === true ? { cancelled: true } : {}) });
    return { answered: true };
  }

  /** As the request pill's Autopilot entry: the same call, the same refusals. */
  private async autopilotSet({ sessionId, on, merge, watch }: ConnectOpArgs['autopilot.set']) {
    await this.session(sessionId);
    return { autopilot: await setAutopilot(this.deps.runtime.autopilot, sessionId, { on, ...(merge === undefined ? {} : { merge }), ...(watch === undefined ? {} : { watch }) }) };
  }

  /**
   * `stop_session` from a session on another computer: whether that session may stop this one was checked there, by
   * the same rule as here (`archiveScope`); this stops it as the user's Stop does, with the line saying who and why.
   */
  private async stopBy(device: string, sessionId: string, by: { sessionId: string; title: string }, reason: string) {
    await this.session(sessionId);
    await this.deps.runtime.delegation.stopFor(sessionId, { ...by, device }, reason);
    return { stopped: true };
  }

  /**
   * `ask_session`, `send_note` and `wait_for` from a session on another computer, for a session here: who may ask whom
   * was checked there by the same rules as here (the asking computer holds both sides' relations); here the session
   * must exist, not be a sidebar, and be able to take it.
   */
  private async betweenSessions(device: string, request: Extract<ConnectRequest, { op: 'session.ask' | 'session.note' | 'session.wait' }>) {
    await this.session(request.args.toId);
    await this.notAside(request.args.toId);
    const delegation = this.deps.runtime.delegation;
    if (request.op === 'session.ask') return delegation.askFrom(device, request.args);
    if (request.op === 'session.note') return delegation.noteFrom(device, request.args);
    return delegation.waitFrom(device, request.args);
  }

  /**
   * `session_commands` and `take_back_messages` from a session on another computer: whose session this is was checked
   * there (`archiveScope`; a queued message is the asker's own), and here it is done by the function the window's own
   * buttons call (session-controls.ts), with the line naming who did it.
   */
  private async controlled(request: Extract<ConnectRequest, { op: 'session.commands' | 'session.unqueue' }>) {
    const controls = this.deps.runtime.delegation.controls;
    if (request.op === 'session.commands') {
      const { sessionId, by, action, commandId, reason } = request.args;
      await this.session(sessionId);
      return controls.commandsFor(sessionId, by, { action, ...(commandId ? { commandId } : {}), ...(reason ? { reason } : {}) });
    }
    await this.session(request.args.toId);
    await this.notAside(request.args.toId);
    return controls.takeBackFor(request.args.toId, { sessionId: request.args.fromId, title: request.args.fromTitle });
  }

  /**
   * `delegate` with role "review" naming a session here, from a session on another computer (issue 141): checked there
   * by `archiveScope`, and again here over this computer's relations; then the start a review asked for here makes,
   * with this computer's reviewers and checks, each refusal its reason. What `reviewStartedTold` needs comes back.
   */
  private async reviewBy(device: string, args: { sessionId: string; by: { sessionId: string; title: string } }) {
    await this.session(args.sessionId);
    return this.deps.runtime.delegation.reviewFrom(device, args);
  }

  /** `compact_session` from a session on another computer: the Compact button's own refusals, and a line naming who asked. */
  private async compactBy(sessionId: string, by: { sessionId: string; title: string }) {
    await this.session(sessionId);
    await this.deps.runtime.delegation.controls.compactFor(sessionId, by);
    return { compacting: true };
  }

  private async stop(sessionId: string) {
    await this.session(sessionId);
    await this.deps.runtime.stop(sessionId);
    return { stopped: true };
  }

  /** As the context popup's Compact button: the agent compacts the conversation as a turn, or the reason it cannot now. */
  private async compact(sessionId: string) {
    await this.session(sessionId);
    await this.deps.runtime.compact(sessionId);
    return { compacting: true };
  }

  /** As the window does when a session is opened: its activity counts as looked at (shared/unread.ts). */
  private async seen(sessionId: string) {
    await this.session(sessionId);
    await this.deps.workspace.seen.mark([sessionId]);
    return { seen: true };
  }

  /** As the window's Pin and Unpin (POST /api/pins): the same call, the same refusals. The new pins reach every window and phone by the state push. */
  private async pin({ kind, id, pinned }: ConnectOpArgs['pins.set']) {
    // A sidebar is listed nowhere, so it is never pinned (kestrel-connect.md, "Sidebars").
    if (kind === 'session') await this.notAside(id);
    await this.deps.workspace.setPinned(kind, id, pinned);
    return {};
  }

  /**
   * The Scope of Work's column, by the route's own function: an orchestrator the phone is shown, the same refusals. The
   * answer is never the raw book: the ids or lines the change itself names (`removed`, `restored`, `lines`) and the
   * scopes exactly as the phone's state carries them (`phoneScopes`), so nothing `phoneScopesOf` leaves out comes back.
   */
  private async scope(sessionId: string, action: 'move' | 'remove' | 'restore' | 'out-of-scope', args: object) {
    await this.session(sessionId);
    // An out-of-scope edit from a phone changes only the lines it was shown (`phoneOutOfScopeEdit`); the window replaces the list.
    const book = this.deps.workspace.scopes;
    const answer = await this.deps.runtime.scopeReceipt(sessionId, async () => action === 'out-of-scope'
      ? { lines: await book.phoneOutOfScope(sessionId, (args as { lines?: unknown }).lines, (args as { rev?: unknown }).rev) }
      : await scopeAction(book, sessionId, action, args as Record<string, unknown>));
    const [state, view] = await Promise.all([this.deps.workspace.state(), this.deps.workspace.scopes.view()]);
    const own = action === 'move' ? {} : (answer as Record<string, unknown>);
    const named = Object.fromEntries(Object.entries(own)
      .filter(([k, v]) => ['removed', 'restored', 'lines'].includes(k) && Array.isArray(v))
      .map(([k, v]) => [k, (v as unknown[]).filter((x) => typeof x === 'string' && !holdsKey(x))]));
    return { ...named, scopes: this.phoneScopes(state, view) };
  }

  /** The Scopes of Work a phone draws (`phoneScopesOf`): bounded, a brief only its first part, none of a session kept off. */
  private phoneScopes(state: WorkspaceState, view: ScopesView): PhoneScope[] {
    const shownIds = new Set([...state.sessions, ...state.archived.sessions].filter((s) => this.shownToPhone(s)).map((s) => s.id));
    return phoneScopesOf(view, { sessions: state.sessions.filter((s) => shownIds.has(s.id)), links: state.links.filter((l) => shownIds.has(l.parentId) && shownIds.has(l.childId)) }, (id) => shownIds.has(id), outOfScopeRev);
  }

  /** As the sidebar's Move to group (POST /api/sessions/:id/move): the same call, the same refusals; the sessions moved with it come back. */
  private async group({ sessionId, groupId }: ConnectOpArgs['session.group']) {
    await this.session(sessionId);
    return { moved: await this.deps.workspace.moveSession(sessionId, groupId) };
  }

  /** A suggestion card's button, x or Undo, as the suggestion route does them (suggestions/api.ts): the settled card comes back. */
  private async suggestion(sessionId: string, suggestionId: string, act: (suggestions: SessionRuntime['suggestions']) => Promise<unknown>) {
    await this.session(sessionId);
    const suggestions = this.deps.runtime.suggestions;
    const card = (await suggestions.cardsIn(sessionId)).find((c) => c.id === suggestionId);
    if (card && localJobCard(card)) throw new Refused('This job card stays on this computer.');
    // A Factory Card about a run kept off Kestrel Connect is withheld from every other device, so nothing is done to it
    // from one, and nothing of it comes back in the answer (docs/designs/factory-cards.md, section 4).
    const payload = card?.kind === CARD_KIND ? asCardPayload(card.payload) : null;
    if (payload && (await this.runKeptOff(payload.runId))) throw new Refused(CARD_KEPT_OFF);
    return { suggestion: await act(suggestions) };
  }

  /** As the review card's Post at the desk: the same edits, the same refusals (review-requests/reply.ts). */
  private async postReview({ sessionId, cardId, verdict, summary, findings, withoutComment, close }: ConnectOpArgs['review.post']) {
    if (close === true) return { review: this.deps.runtime.reviewReplies.close(sessionId, cardId) };
    const edit = { ...(verdict !== undefined ? { verdict } : {}), ...(summary !== undefined ? { summary } : {}), ...(findings !== undefined ? { findings } : {}), ...(withoutComment !== undefined ? { withoutComment } : {}) };
    return { review: await this.deps.runtime.reviewReplies.post(sessionId, cardId, edit) };
  }

  /** One finding of a review card, as its route does it (finding-actions.ts): the finding as it now is; for a fix of several (`findingIds`), one message, and each as it now is. */
  private async findingAct({ sessionId, cardId, findingId, findingIds, action, text, answers, comments }: ConnectOpArgs['findings.act']) {
    await this.session(sessionId);
    if (action === 'close') {
      await this.deps.runtime.findingActions.close(sessionId, cardId);
      return { closed: true };
    }
    if (findingIds) return { findings: await this.deps.runtime.findingActions.fix(sessionId, cardId, findingIds, answers, comments) };
    return { finding: await this.deps.runtime.findingActions.act(sessionId, cardId, findingId ?? '', action, text ?? '') };
  }

  /** The review-end card, as its route does it (review-end.ts): the card as it now is. */
  private async reviewEndAct({ sessionId, cardId, action, findingIds }: ConnectOpArgs['reviewEnd.act']) {
    await this.session(sessionId);
    return { reviewEnd: await this.deps.runtime.reviewEnds.act(sessionId, cardId, action, findingIds ?? []) };
  }

  private async media({ sessionId, name }: ConnectOpArgs['media.read']) {
    const media = this.deps.runtime.display.mediaFile(sessionId, name);
    if (!media) throw new Refused('That picture is no longer there.');
    return { type: media.type, data: (await readFile(media.path)).toString('base64') };
  }

  private async attachment({ sessionId, attachmentId }: ConnectOpArgs['attachment.read']) {
    const stored = this.deps.runtime.attachments.file(sessionId, attachmentId);
    if (!stored) throw new Refused('That attachment is no longer there.');
    return { type: servedType(stored.attachment), name: stored.attachment.name, data: (await readFile(stored.path)).toString('base64') };
  }

  /**
   * A session whose cards' files a phone may read: this computer's, shown over Kestrel Connect, not a sidebar. One that runs
   * on another computer has its files there, and is said to be, rather than "no longer in Kestrel".
   */
  private async cardSession(sessionId: string): Promise<Session> {
    const state = await this.deps.workspace.state();
    if (!state.sessions.some((s) => s.id === sessionId) && !state.archived.sessions.some((s) => s.id === sessionId)) {
      const view = await this.deps.workspace.view();
      const elsewhere = [...view.sessions, ...view.archived.sessions].find((s) => s.id === sessionId && s.runsOn);
      if (elsewhere?.runsOn) throw new Refused(filesThere(whereIsMachine(elsewhere.runsOn, view.machines ?? []).name, this.deps.here));
    }
    await this.notAside(sessionId);
    return this.session(sessionId);
  }

  /** `file.read`: the file a message's card shows (a `send_file` card, or a compaction's summary), by the path the card stored. */
  private async cardFile({ sessionId, messageId }: ConnectOpArgs['file.read']): Promise<CardFileAnswer> {
    await this.cardSession(sessionId);
    const message = (await this.messages(sessionId)).messages.find((m) => m.id === messageId);
    if (!message) throw new Refused('That message is no longer in this conversation.');
    if (message.file) return readCardFile(message.file.path, message.file.name, await this.deps.runtime.display.cardFileRoots(sessionId));
    const summary = message.compacted?.summary;
    if (summary) return readCardFile(summary.path, summary.name, [this.deps.runtime.attachments.sessionDir(sessionId)]);
    throw new Refused('That message shows no file.');
  }

  /** `design.shotRead`: one screenshot of an open or answered design card, from the designer's folder or the attachment it was carried as. */
  private async designShot({ sessionId, suggestionId, index }: ConnectOpArgs['design.shotRead']): Promise<CardFileAnswer> {
    await this.cardSession(sessionId);
    const card = (await this.deps.runtime.suggestions.cardsIn(sessionId)).find((c) => c.id === suggestionId);
    if (!card || card.kind !== DESIGN_KIND) throw new Refused('That design card is no longer in this conversation.');
    if (card.state !== 'open' && card.state !== 'answered') throw new Refused('That design card was put away, so its screenshots are not shown.');
    const shot = sanitizeDesignResult(card.payload)?.shots[index];
    if (!shot) throw new Refused('That design card has no screenshot there.');
    const attachments = this.deps.runtime.attachments;
    if (shot.kind === 'attachment') {
      const stored = attachments.file(shot.sessionId, shot.ref);
      if (!stored) throw new Refused(NOT_THERE);
      return readCardFile(stored.path, shot.name, [attachments.sessionDir(shot.sessionId)]);
    }
    // A raw shot is where the window's raw route serves it from (session-routes.ts, rawImage): the designer's folder, and
    // for an absolute path also the designer's own attachments folder, which `send_file` may publish from.
    const state = await this.deps.workspace.state();
    const designer = state.sessions.find((s) => s.id === shot.sessionId) ?? state.archived.sessions.find((s) => s.id === shot.sessionId);
    if (designer && !this.shownToPhone(designer)) throw new Refused('That session is kept off Kestrel Connect.');
    const directory = designer ? await this.deps.runtime.directoryOf(designer.id) : null;
    const roots = !designer || !directory ? [] : isAbsolute(shot.ref) ? [directory, attachments.sessionDir(designer.id)] : [directory];
    return readCardFile(shot.ref, shot.name, roots);
  }

  /** From now on the device is sent this again when it changes, until it says bye. */
  private markRead(device: string, kind: ReadKind): void {
    const set = this.reading.get(device) ?? new Set<ReadKind>();
    this.reading.set(device, set.add(kind));
  }

  /** The state as GET /api/state gives it, with the seen record as GET /api/seen gives it. */
  private async stateAnswer(): Promise<StateAnswer> {
    const ws = this.deps.workspace;
    const [state, allSeen, view, orders, colours, heads, book, jobs, workflowsView, factoriesView, scopesView] = await Promise.all([ws.state(), ws.seen.view(), ws.view(), ws.arrangement.orders(), this.deps.runtime.colours.current(), ws.account.heads(), ws.arrangement.book(), this.deps.runtime.jobActions?.accountView(), this.deps.runtime.workflows.view(), this.deps.runtime.factories.view(), ws.scopes.view()]);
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
    const keep = (session: Session) => this.shownToPhone(session);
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

  /**
   * A new session here from a blank page on another device (A8): the same start the New session box makes,
   * with the user's typed message, so a ticket it names is taken up. Only while this computer's switch
   * allows it, and never in Bypass. The project and folder are checked by the runtime, as the box's are.
   * With a start id, a repeat (the starting device did not get the first answer in time) is answered with the
   * session the first made, never a second one (item 81), and the session is made with that id (Matt, 2026-11-28,
   * Option A; shared/session-id.ts), refused when it already names another session here. The answer comes once the row exists: a clone and the
   * agent's start come after it.
   */
  private async startSession(device: string, { startId, ...args }: ConnectOpArgs['session.start']): Promise<StartAnswer> {
    if (!startId) return this.startOnce(args);
    let first: StartAnswer | null = null;
    // The start id is the session's id here (Option A): the starting device has listed it under that id already.
    const { sessionId } = await this.deps.runtime.remoteStarts.ids.once(startId, async () => (first = await (args.link || args.role || args.title !== undefined || args.userSaid ? this.startDelegated(device, args, startId) : this.startOnce(args, startId))).sessionId);
    return first ?? (await this.answerFor(sessionId));
  }

  /**
   * Work another computer's session sent here (worker-nodes.md section 11, "As built"): `delegate` (with `link`, and
   * `from` when it carries the caller's branch) or `spawn` (a role and a title, no link). The same checks as any start
   * (this computer's switch, never Bypass, the project here or cloned); the role resolved by this computer's own Who
   * does what (refused when none of its presets can run here); with `from`, the branch fetched and the commit checked to
   * be on it before anything is made, and the worktree cut from that commit. A delegated child's parent is recorded
   * first, so it is filed and confined as a child from its first moment (`startLinkOf`), and its first message says
   * where it starts and who asked. Its turns are never the user's: its parent hears them.
   */
  private async startDelegated(device: string, a: Omit<ConnectOpArgs['session.start'], 'startId'>, id: string): Promise<StartAnswer> {
    await this.mayStart();
    const who = await this.deps.runtime.whoDoesWhat.current();
    const role = a.role ? await this.roleHere(a.role) : null;
    const where = await this.whereToStart(a.projectId ?? null, a.from?.branch);
    const filled = await this.bookAgentFor(a, role, who, where.projectId);
    const pick: { presetId?: string; agent?: Agent; mode?: 'ask' | 'auto' } = filled?.pick ?? this.delegatedPick(a, role, who);
    const agents = pick.agent !== undefined ? await agentModels(this.deps.runtime, pick.agent) : [];
    const run = remoteStartRun(pick, who.presets, await this.deps.workspace.getUiState(), this.deps.here, agents);
    await this.refuseAgentThatCannotRun(run.agent, agents);
    // A project cloned for this start has every branch `origin` has: its worktree is cut from the commit once it arrives.
    const start = !a.from ? undefined : where.clone ? { head: a.from.sha, base: a.from.sha, baseRef: a.from.branch } : await startAt(await this.repoOf(where.projectId, a.folderId), a.from, this.deps.here);
    if (a.link) {
      const link = a.link;
      await this.deps.workspace.updateElsewhere((r) => withParent(r, { childId: id, parentId: link.parentId, parentTitle: link.parentTitle, machine: { id: device, name: link.computer }, depth: link.depth, completion: link.completion, ...(link.inheritsCommands ? { inheritsCommands: true } : {}) }));
    }
    // The user's own words its starter had, with their pictures, which arrived ahead in a draft, put with this session (shared/user-said.ts).
    const pictures = a.userSaid ? this.deps.runtime.attachments.claim(id, draftRefs({ draftId: a.draftId, attachments: a.attachments })) : [];
    try {
      const said = a.userSaid ? fromWire(a.userSaid, pictures) : null;
      // A role's own opening and, for a Design part, the user's words (shared/design-work.ts) are said here, where the child starts, as for one started here.
      const text = withRoleOpening(role?.kind ?? null, a.text, said);
      const prompt = a.link ? `${startLine(a.link, a.from ?? null)}\n\n${ASSIGNMENT_GUIDANCE}\n\n${text}` : text;
      const session = await this.deps.runtime.start({ ...run, dispatchedTimeoutMinutes: a.timeoutMinutes, id, projectId: where.projectId, folderId: where.clone ? null : (a.folderId ?? null), prompt, byUser: false, ...(a.title ? { title: a.title } : {}), ...(start ? { start } : {}), ...(where.clone ? { clone: where.clone } : {}), ...(said ? { userSaid: { said, show: role?.kind === 'design' } } : {}), ...(role ? { roleRun: { ...partOf(role), brief: a.text, tried: pick.presetId ? [pick.presetId] : [], ...(filled ? { agent: filled.ranBy } : {}) } } : {}), ...(filled ? { ranBy: filled.ranBy } : {}) });
      return { sessionId: session.id, title: session.title, agent: session.agent, note: session.note };
    } catch (error) {
      for (const p of pictures) this.deps.runtime.attachments.removeFile(id, p.id);
      if (a.link) await this.deps.workspace.updateElsewhere((r) => withoutParent(r, id));
      throw error;
    }
  }

  /**
   * The agent of the account's book that fills a role started here from another computer, as one started here would be
   * filled (delegation.ts `runnerFor`, shared/account-factories.ts `whoDoes`): in the project's default factory, the one
   * for the role scoped to this project, else the factory's, run on its first runner that can run here. Recorded as the session's `ranBy`, so its parts count on its
   * scorecard. None when the start names a preset, names no role, or the project is not here yet (one being cloned).
   */
  private async bookAgentFor(a: Omit<ConnectOpArgs['session.start'], 'startId'>, role: RoleDef | null, who: WhoDoesWhat, projectId: string | null): Promise<{ pick: { presetId: string; mode?: 'ask' | 'auto' }; ranBy: PartAgent } | null> {
    if (!role || a.presetId !== undefined) return null;
    const book = await this.deps.runtime.agentBook.inUse();
    if (book.agents.length === 0) return null;
    const project = projectId ? (await this.deps.workspace.state()).projects.find((p) => p.id === projectId) : undefined;
    const keys = project ? await this.deps.workspace.repos.ofProject(project) : [];
    const homes = await this.deps.runtime.factories.homes();
    const agent = whoDoes(role.id, keys, defaultFactoryOf(keys, homes.factories, homes.defaults), book.agents, project && !project.away ? localAgentProject(project.id) : undefined);
    if (!agent) return null;
    const preset = nextRunner(agentRunners(agent, who.presets), [], this.deps.runtime.availableAgents());
    if (!preset) return null;
    return { pick: { presetId: preset.id, ...(a.mode ? { mode: a.mode } : {}) }, ranBy: { id: agent.id, version: agent.text.version, factory: agent.def.factory ?? undefined } };
  }

  /** What runs delegated work here: the role's first preset that can run (refused when it has some and none can), else the agent named. */
  private delegatedPick(a: Omit<ConnectOpArgs['session.start'], 'startId'>, role: RoleDef | null, who: WhoDoesWhat): { presetId?: string; agent?: Agent; mode?: 'ask' | 'auto' } {
    const mode = a.mode ? { mode: a.mode } : {};
    if (a.presetId !== undefined) return { presetId: a.presetId, ...mode };
    // A role the user added runs on the presets of its kind's built-in role; a verify role with no agent, on the agent named.
    const presets = role ? partPresets(partOf(role)) : null;
    if (role && presets) {
      const { runners } = routedRunners(who, presets, this.deps.runtime.planUsage.view(), this.deps.runtime.availableAgents(), Date.now());
      const preset = nextRunner(runners, [], this.deps.runtime.availableAgents());
      if (preset) return { presetId: preset.id, ...mode };
      if (runners.length > 0) throw new Refused(noRunnerThere(partLabel(partOf(role)), runners[0]!.name, this.deps.here, runners.length > 1));
    }
    return { ...(a.agent ? { agent: a.agent } : {}), ...mode };
  }

  /**
   * The role a start names, by id, as this computer's book holds it: the account's roles, so one the user added on the
   * caller's computer is here too. Refused, with the roles there are, when the book has not reached this computer yet.
   */
  private async roleHere(id: string): Promise<RoleDef> {
    const { roles } = await this.deps.runtime.agentBook.inUse();
    const role = roleNamed(id, roles);
    if (!role) throw new Refused(`${unknownRoleRefusal(id, roles) ?? `Unknown role "${id}".`} ${this.deps.here} may not have the account's roles yet. Nothing was started.`);
    return role;
  }

  /** The repository a delegated start's commit is checked in: the folder named, else the project's default. */
  private async repoOf(projectId: string | null, folderId: string | undefined): Promise<string> {
    const project = projectId ? (await this.deps.workspace.state()).projects.find((p) => p.id === projectId) : undefined;
    const folder = project ? chosenFolder(project, folderId) : null;
    if (!project || !folder) throw new Refused(`${this.deps.here} has no such project, so nothing was started.`);
    if (!folder.isGit) throw new Refused(`${project.name} is a plain folder on ${this.deps.here}, so it cannot start from a pushed branch. Nothing was started.`);
    return folder.path;
  }

  /** What a repeated start answers: the session it started, as it is now. */
  private async answerFor(sessionId: string): Promise<StartAnswer> {
    const state = await this.deps.workspace.state();
    const session = [...state.sessions, ...state.archived.sessions].find((s) => s.id === sessionId);
    return session ? { sessionId, title: session.title, agent: session.agent, note: session.note } : { sessionId };
  }

  private async startOnce({ timeoutMinutes, projectId, folderId, presetId, agent, model, mode, text, draftId, attachments, base }: Omit<ConnectOpArgs['session.start'], 'startId'>, id?: string): Promise<StartAnswer> {
    await this.mayStart();
    const { presets } = await this.deps.runtime.whoDoesWhat.current();
    // The agent's list is asked for only when a model is named, and only the agent named: a start is accepted quickly.
    const agents = model !== undefined && agent !== undefined ? await agentModels(this.deps.runtime, agent) : [];
    const pick = { ...(presetId !== undefined ? { presetId } : {}), ...(agent !== undefined ? { agent } : {}), ...(model !== undefined ? { model } : {}), ...(mode !== undefined ? { mode } : {}) };
    const run = remoteStartRun(pick, presets, await this.deps.workspace.getUiState(), this.deps.here, agents);
    await this.refuseAgentThatCannotRun(run.agent, agents);
    const where = await this.whereToStart(projectId ?? null, base);
    const session = await this.deps.runtime.start({ ...run, dispatchedTimeoutMinutes: timeoutMinutes, ...(id ? { id } : {}), projectId: where.projectId, folderId: where.clone ? null : (folderId ?? null), prompt: text, draft: draftRefs({ draftId, attachments }), byUser: true, ...(where.clone ? { clone: where.clone } : {}) });
    // The title, agent and note are for a desktop that started it, to draw its row before the head arrives (issue 52).
    return { sessionId: session.id, title: session.title, agent: session.agent, note: session.note };
  }

  /**
   * The project a start names, as this computer has it: its own project; its own project of the same repository when
   * the start names it by another computer's id; or, on a worker node, one it clones first, checked now so a refusal
   * comes before anything is made (worker-nodes.md section 9). An id it knows nothing of goes to the runtime, which says so.
   */
  private async whereToStart(projectId: string | null, base: string | undefined): Promise<{ projectId: string | null; clone?: CloneStart }> {
    if (projectId === null) {
      if (this.deps.projectKeptOff?.(null)) throw new Refused('Sessions with no project are kept off Kestrel Connect.');
      return { projectId };
    }
    const { projects } = await this.deps.workspace.view();
    const mine = projects.find((p) => !p.away && (p.id === projectId || p.alsoOn?.some((m) => m.projectId === projectId)));
    if (mine) {
      if (this.deps.projectKeptOff?.(mine.id)) throw new Refused('That project is kept off Kestrel Connect.');
      return { projectId: mine.id };
    }
    const target = cloneTargetOf(projects, projectId);
    if (!target) return { projectId };
    const clones = this.deps.clones;
    if ((this.deps.kind ?? 'app') !== 'node' || !clones) throw new Refused(doesNotHave(this.deps.here, target.name));
    const plan = await checkClone(target, { node: this.deps.here, keptOff: this.deps.keptOff(), ...(base ? { base } : {}), probe: clones.probe });
    return { projectId: null, clone: { note: cloningNote(plan.repos.map((r) => r.key)), project: (signal) => clones.cloner.projectFor(plan, { ...(base ? { base } : {}), ...(signal ? { signal } : {}) }) } };
  }

  /**
   * On a worker node, a start for an agent that cannot run there is refused with the node's own sentence (which names
   * it and the command to run there; runtime/agent-trouble.ts), instead of a session whose first turn fails. The app
   * lets the session start and says it on the session, as before.
   */
  private async refuseAgentThatCannotRun(agent: Agent, known: readonly AgentModels[]): Promise<void> {
    if ((this.deps.kind ?? 'app') !== 'node') return;
    const here = (known.length > 0 ? known : await agentModels(this.deps.runtime, agent, false)).find((a) => a.agent === agent);
    if (here && !here.available) throw new Refused(here.reason?.trim() || `${AGENT_LABEL[agent]} cannot run on ${this.deps.here} now.`);
  }

  /** The request's Start review button: restored, read, and its review started (or given back), never in Bypass. */
  private async startReview(key: string, autoPermissions?: boolean) {
    const before = await this.mayStart();
    const session = await startRequestedReview(this.reviewStore(), (request, opts) => {
      if (this.deps.projectKeptOff?.(request.projectId)) throw new Refused('That project is kept off Kestrel Connect.');
      return this.deps.runtime.startReview(request, opts);
    }, key, { remote: true, autoPermissions });
    return { sessionId: session.id, started: !before.has(session.id) };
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
  private publish(sessionId: string, patch: LivePatch): void {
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
    // needs no filtering unless a Scope of Work card goes with it, whose rows are checked against the sessions they name.
    const filtered = !!this.deps.projectKeptOff || pending.some(([, patch]) => patch.messages?.some((m) => m.scope));
    // Batches are sent in the order they were gathered: one that needs no filtering goes at once only while no earlier batch
    // is still being filtered (a lookup waiting), else behind it in the same chain, so it never overtakes one a device would
    // then apply over it.
    if (!filtered && this.liveFiltering === 0) return this.sendLive(pending);
    this.liveFiltering++;
    this.liveChain = this.liveChain.then(async () => {
      if (!filtered) return this.sendLive(pending);
      const state = await this.deps.workspace.state();
      const shared = this.sharedIds(state);
      const allowed = this.deps.projectKeptOff ? new Set(state.sessions.filter((s) => shared.has(s.id)).map((s) => s.id)) : null;
      // A shared conversation may show a card about a run kept off: it goes withheld, as a read of the transcript shows it.
      const shown = await Promise.all(pending.filter(([id]) => !allowed || allowed.has(id)).map(async ([id, patch]): Promise<[string, LivePatch]> => [id, patch.messages ? { ...patch, messages: await this.withheldCards(patch.messages, shared) } : patch]));
      this.sendLive(shown);
    }).catch((error) => console.error('[kestrel] connect live push failed', error)).finally(() => { this.liveFiltering--; });
  }

  private sendLive(pending: [string, LivePatch][]): void {
    for (const [sessionId, gathered] of pending) {
      // Shaped once per kind of device: a phone gets the conversation's part, a desktop the page's too.
      const shaped = new Map<boolean, LivePatch | null>();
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
