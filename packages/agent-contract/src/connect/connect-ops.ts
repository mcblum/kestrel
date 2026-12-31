import { isMoveBy, MOVE_BY_REFUSAL, OUT_OF_SCOPE_LINE_MAX, OUT_OF_SCOPE_MAX, SCOPE_REMOVE_MAX } from '../delegation/scope-of-work.ts';
import { RUN_INSTRUCTIONS_MAX } from '../core/followup-plan.ts';
import { validTimeoutMinutes, TIMEOUT_PROBLEM } from '../core/session-timeout.ts';
// Kestrel Connect: the closed list of what a paired phone may ask of this computer, and the envelope
// every frame between two devices travels in (docs/designs/kestrel-connect.md, sections 4 and 6).
// One definition: the dispatcher (connect/dispatcher.ts) carries out only what is named here, and a
// request for anything else is refused with a reason the phone shows. Adding an operation is a
// design change, not a code change. Pure: no Node, so a client written from this file can share it.
import { FORM_FIELDS_MAX, isAnswersShape } from '../workflows/workflow-fields.ts';
import { ANSWER_TEXT_MAX, QUESTION_MAX, QUESTIONS_MAX } from '../core/answers.ts';
import { readReportBody, type ReportBody } from '../delegation/delegation-report.ts';
import { DESIGN_APPROVAL_COMMENTS_MAX, DESIGN_NOTE_MAX, DESIGN_RESULTS_BYTES_MAX, DESIGN_RESULTS_MAX } from '../reviews/design-review.ts';
import { ANSWER_MAX, FINDING_ACTIONS, FINDING_IDS_MAX, findingTargetsProblem, validFindingAnswers, type FindingAction } from '../reviews/findings.ts';
import { REVIEW_END_ACTIONS, type ReviewEndAction } from '../reviews/round-findings.ts';
import { isPicks, isToggles } from '../core/suggestions.ts';
import { VALUE_NAME, VALUE_NAMES_MAX } from './setup-values.ts';
import type { McpFoundRef } from './setup.ts';
import { vaultPoll, type VaultPoll } from './vault.ts';
import type { PageAsk } from '../sessions/transcript-page.ts';
import { SELECTABLE_AGENTS, type Agent, type PinKind } from '../core/model.ts';
import { isPermissionLevel, type PermissionLevel } from '../core/permissions.ts';
import { computerSettingRefusal, nodeSettingRefusal, PUBLISHED_WORKTREES_MAX, type ComputerSettingKey, type NodeSettingKey } from '../computers/computer-settings.ts';
import { isSessionIdShape, SESSION_ID_SHAPE_REFUSAL } from '../core/session-id.ts';
import { MAX_PIN_ID_LENGTH, PIN_KINDS } from '../sidebar/pins.ts';
import { COMMAND_ACTIONS, CONTROL_REASON_MAX, commandRefusal, type CommandAction } from '../sessions/session-controls.ts';
import { ASKS_MAX, BETWEEN_SESSIONS_FROM_PHONE, DELEGATE_FROM_PHONE, REPORT_AS, reportTextMax, SHA, STOP_REASON_MAX, type ElsewhereFrom, type ElsewhereLink, type ReportAs } from '../delegation/delegate-elsewhere.ts';
import { NOTE_MAX } from '../sessions/notes.ts';
import { REQUEST_TEXT_MAX } from '../factories/factory-requests.ts';
import { REQUEST_TITLE_MAX } from '../sessions/request-title.ts';
import { readPRWorkflow, type PRWorkflowChoices } from '../reviews/pr-workflow.ts';
import { readWorkflowRemember, type WorkflowRemember } from '../reviews/pr-workflow-parts.ts';
import { WAIT_REASON_MAX } from '../sessions/waits.ts';
import { RUN_LEAD_CARD_KINDS, RUN_LEAD_EVENTS, RUN_LEAD_LINE_MAX, RUN_LEAD_TEXT_MAX, RUN_TICKET_STATES, runLeadProblem, type RunLeadArgs, type RunTicketArgs } from '../workflows/run-lead.ts';
import { checkWireSaid, type WireUserSaid } from '../sessions/user-said.ts';
import { sanitizeReportedBranch } from '../delegation/own-worktree.ts';
import { AT, type HeldBy } from '../core/held.ts';
import { isServerName, MCP_SERVER_MAX, MCP_VALUE_MAX, remoteServerOf } from './mcp-servers.ts';
import { DRAFT_REQUEST_MAX } from '../factories/factory-draft.ts';
import { ARRIVAL_TEXT_MAX } from '../workflows/workflow-input.ts';
import { REASON_MAX as ARRIVAL_REASON_MAX } from '../sessions/arrivals.ts';
import { checkTerminalAcross, type TerminalAcrossRequest } from '../computers/terminal-across.ts';
import { ASIDE_KEY_MAX, checkSubject, type AsideSubject } from '../sessions/asides.ts';

/**
 * The protocol version this copy of Kestrel speaks, and puts on every frame it sends.
 * 2: frames sealed with AES-256-GCM (1 was ChaCha20-Poly1305, which the app's Electron cannot do).
 */
export const CONNECT_PROTOCOL_VERSION = 3;
/**
 * The oldest protocol this copy still accepts (worker-nodes.md 4.2): devices are refused by protocol range, never by
 * app version, so two app versions work together while their ranges overlap. Raising it in a release is how an old
 * device is turned away, a decision made release by release. Today the same as `CONNECT_PROTOCOL_VERSION`.
 */
export const CONNECT_PROTOCOL_MIN = 3;

/** Whether a frame of protocol `v` is one this copy reads: within `CONNECT_PROTOCOL_MIN`..`CONNECT_PROTOCOL_VERSION`. */
export const protocolAccepted = (v: number): boolean => v >= CONNECT_PROTOCOL_MIN && v <= CONNECT_PROTOCOL_VERSION;

export const ENVELOPE_KINDS = ['request', 'response', 'push', 'hello', 'bye'] as const;
export type EnvelopeKind = (typeof ENVELOPE_KINDS)[number];

/**
 * One frame between two devices of an account. `body` is ciphertext on the wire (the service never
 * reads it); once decrypted it is the kind's own shape (`ConnectRequest`, `ConnectResponse`, a push).
 */
export interface Envelope<B = unknown> {
  v: number;
  from: string;
  to: string;
  kind: EnvelopeKind;
  id: string;
  /** For a `response`: the `id` of the request it answers. */
  replyTo?: string;
  body: B;
}

/** Device ids and frame ids: what a service and a device make, nothing that could be a path. */
// Projects and computer settings (one account, one view): an operation asked of a computer the caller chooses.
const COMPUTER: HeldBy = { kind: 'computer', by: AT };
const ID = /^[A-Za-z0-9_-]{1,128}$/;
export const isConnectId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);

export type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/** "3", or "3 to 4" where this copy accepts a range. */
const spoken = (): string => (CONNECT_PROTOCOL_MIN === CONNECT_PROTOCOL_VERSION ? String(CONNECT_PROTOCOL_VERSION) : `${CONNECT_PROTOCOL_MIN} to ${CONNECT_PROTOCOL_VERSION}`);

/**
 * Why a device cannot read a frame of version `v`, said for the device that sent it, or null when it can (`v` within
 * `CONNECT_PROTOCOL_MIN`..`CONNECT_PROTOCOL_VERSION`). It names who to update: `here` names this computer ("your Mac",
 * "Worker node 1"), so a device ahead of it knows to update this one, and one behind it knows to update itself.
 */
export function versionRefusal(v: number, here: string): string | null {
  if (protocolAccepted(v)) return null;
  return v > CONNECT_PROTOCOL_VERSION ? `Update Kestrel on ${here}: it speaks Kestrel Connect ${spoken()}, and this device speaks ${v}.` : `Update Kestrel on this device to use ${here}: ${here} speaks Kestrel Connect ${spoken()}, and this device speaks ${v}.`;
}

/** Checks a decoded frame's envelope. The body is left to its kind; the version is checked by `versionRefusal`. */
export function checkEnvelope(raw: unknown): Checked<Envelope> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('A frame must be an object.');
  const e = raw as Record<string, unknown>;
  if (typeof e.v !== 'number' || !Number.isInteger(e.v) || e.v < 1) return fail('A frame needs its protocol version, v, a whole number from 1.');
  if (!isConnectId(e.from)) return fail('A frame needs from, the id of the device that sent it.');
  if (!isConnectId(e.to)) return fail('A frame needs to, the id of the device it is for.');
  if (!ENVELOPE_KINDS.includes(e.kind as EnvelopeKind)) return fail(`A frame's kind must be one of ${ENVELOPE_KINDS.join(', ')}.`);
  if (!isConnectId(e.id)) return fail('A frame needs id, made of letters, digits, - and _.');
  if (e.kind === 'response' && !isConnectId(e.replyTo)) return fail('A response needs replyTo, the id of the request it answers.');
  if (e.kind !== 'response' && e.replyTo !== undefined) return fail('Only a response carries replyTo.');
  if (!('body' in e)) return fail('A frame needs a body.');
  const known = new Set(['v', 'from', 'to', 'kind', 'id', 'replyTo', 'body']);
  const extra = Object.keys(e).find((k) => !known.has(k));
  if (extra) return fail(`A frame has nothing called ${extra}.`);
  return { ok: true, value: { v: e.v, from: e.from, to: e.to, kind: e.kind as EnvelopeKind, id: e.id, ...(e.kind === 'response' ? { replyTo: e.replyTo as string } : {}), body: e.body } };
}

// ---- the operations ------------------------------------------------------------------------

/** The most messages one page of a conversation holds, and how many a page holds when none is asked. */
export const PAGE_MAX = 200;
export const PAGE_DEFAULT = 50;
/** As the message box: a message is at most this many characters. */
export const MESSAGE_MAX = 20_000;
/** As one attached file (shared/attachments.ts, ATTACHMENT_MAX_FILE_BYTES), counted in base64. */
export const PHOTO_MAX_BASE64 = Math.ceil((20 * 1024 * 1024 * 4) / 3) + 4;


export interface ConnectOpArgs {
  'job.pause': { jobId: string; paused: boolean };
  'job.preflight': { jobId: string };
  'job.run': { jobId: string; runId: string };
  'state.read': Record<string, never>;
  'session.read': { sessionId: string; page: PageAsk };
  'session.watch': { sessionId: string };
  'session.unwatch': { sessionId: string };
  'session.attach': { draftId: string; name: string; mediaType: string; data: string };
  /**
   * The model, effort, fast mode and mode ride on the next message, as the window's own reply does; only a desktop may
   * send them (a phone is refused with `NEVER_REMOTE['session.model']` or `['session.permission']`), never Bypass.
   */
  /** `agent`: the agent chosen in the box of an imported claude.ai chat, whose first message starts a new session with it (design import.md, section 8); ignored for any other session. */
  /**
   * `relay`: desk only (a design card's note sent back to a designer on this computer by the computer its card is on,
   * design-reviews.ts): the user's own words, whose turn is a pass that reports up (runtime/turns.ts `relay`). `relayId`:
   * that send-back's own id, so one asked again because its answer came late is taken once.
   */
  'session.reply': { sessionId: string; text: string; draftId?: string; attachments?: string[]; model?: string; permission?: PermissionLevel; effort?: string; fast?: boolean; agent?: Agent; confirmUsage?: boolean; relay?: boolean; relayId?: string };
  /** `confirmed`: the person confirmed, on that device, a choice that asks first (issue 74); refused without it. */
  'session.answer': { sessionId: string; requestId: string; optionId?: string; text?: string; answers?: Record<string, string>; confirmed?: boolean; cancelled?: boolean };
  /**
   * Stop a session's running turn, as its Stop does. From another computer's session (`stop_session`), `by` names the
   * session that stopped it and `reason` says why, for the line in its conversation; desk only, a phone sends neither.
   */
  'session.stop': { sessionId: string; by?: { sessionId: string; title: string }; reason?: string };
  /**
   * Archive or restore a session, from any device of the account (Matt, 2026-11-27: "Archive should be allowed from
   * anywhere"). `skipScript`: archive without its project's archive script, after that script failed and the person
   * chose to archive anyway.
   */
  /** With `by` (a desktop only, and only to restore): `restore_session`, the user's Restore with a line naming who and why. */
  'session.archive': { sessionId: string; archived: boolean; skipScript?: boolean; receipt?: boolean; exactRestore?: boolean };
  /** restore_session from a session on another computer, for one the account has no head of: the user's Restore, with the line naming who and why. */
  'session.restoreBy': { sessionId: string; by: { sessionId: string; title: string }; reason?: string };
  /** Compact the conversation (Matt, 2026-11-24): what the window's Compact button does. */
  /** With `by` (a desktop only): `compact_session`, the user's Compact with a line naming who asked. */
  'session.compact': { sessionId: string; by?: { sessionId: string; title: string } };
  'session.seen': { sessionId: string };
  /**
   * Pin or unpin a session, a project, a group or a review request, as the sidebar's Pin does (Matt, 2026-11-29: "In the
   * iOS app, I should be able to long press and pin / unpin an item"). Pins are the account's: the change reaches every
   * computer and phone of it (shared/account-pins.ts).
   */
  'pins.set': { kind: PinKind; id: string; pinned: boolean };
  /**
   * The Scope of Work (design doc, "The Scope of Work"; Matt approved the drawing 2026-12-17): a phone moves a queued
   * part earlier or later, removes queued parts (and takes that back), and edits what was decided to be out of scope,
   * as the window's column does, by the same function (scope-of-work/routes.ts `scopeAction`).
   */
  'scope.move': { sessionId: string; part: string; by: number };
  'scope.remove': { sessionId: string; parts: string[] };
  'scope.restore': { sessionId: string; parts: string[] };
  /** `rev` is the scope's `outOfScopeRev` as the phone read it (a SHA-256 of the lines it was shown, 43 characters): an edit made from lines that changed since is refused. */
  'scope.outOfScope': { sessionId: string; lines: string[]; rev: string };
  /**
   * A new session on this computer, from a blank page (A8; account-sessions.md section 11, stage 6). The phone
   * picks the machine by which desk it sends this to. A preset or an agent, else the New session box's choices
   * here; the mode Manual (`ask`) or Auto, else the box's, never Bypass.
   */
  /**
   * `startId`: made by the starting device, the same on every retry of one start, so a machine that already started it
   * answers with that session instead of starting another (item 81). It is also the session's id there (Matt,
   * 2026-11-28, Option A): the starting device lists and opens the session under it before the answer comes. It must be
   * in the shape a computer makes a session id in (shared/session-id.ts), and one that already names another session
   * there is refused. A machine from before answers with an id of its own, which the starting device follows. `base`: the branch the session starts from, when the
   * starting device names one; a machine that clones the project refuses one that is not on `origin`.
   */
  /**
   * Desk only, from a session delegating to this computer (Matt, 2026-11-29; worker-nodes.md section 11, "As built"):
   * `link` (who started it: that session, its title, its computer, `kind: 'delegate'`, how deep it is there; needs
   * `startId`), `from` (the branch and exact commit on `origin` its worktree starts at), `role` (by id, a built-in role or one the
   * user added, the account's on every computer; resolved by that computer's agents and Who does what, both the account's, unless the caller supplies the preset the user picked), `title`, and `userSaid` (the user's own words its starter had, shared/user-said.ts,
   * each line with a key shape left out before it left; with it, `draftId` and `attachments` are their pictures, in
   * order), and `namedModel` and `namedEffort` (what the user asked for this session, by id or by name, in place of what the role or
   * the agent would run on; checked there, and refused by a computer from before them). A phone's start never carries them (`DELEGATE_FROM_PHONE`).
   */
  'project.stash': { projectId: string; folderId: string; revision: string };
  'session.start': { localWork?: 'ask' | { revision: string; local: boolean }; timeoutMinutes?: number; projectId?: string; folderId?: string; presetId?: string; agent?: Agent; model?: string; modelPicked?: boolean; effort?: string; fast?: boolean; mode?: 'ask' | 'auto'; text: string; draftId?: string; attachments?: string[]; startId?: string; base?: string; link?: ElsewhereLink; from?: ElsewhereFrom; fromBase?: boolean; role?: string; namedModel?: string; namedEffort?: string; title?: string; userSaid?: WireUserSaid };
  /** What `session.start` may pick from here: this computer's switch, its agents and presets, and what its New session box starts with. */
  'session.startChoices': Record<string, never>;
  /** What "/" offers in a New session box aimed at this computer: its agent's commands, in its project and folder (by its own ids). */
  'agent.slashCommands': { agent: Agent; projectId?: string; folderId?: string };
  /** A factory address's signing secret set (or cleared, null) on the computer that holds its secrets, sealed to it. Desk only; never answered back. */
  'hook.signing': { factoryId: string; inputId: string; signing: string | null };
  'media.read': { sessionId: string; name: string };
  'attachment.read': { sessionId: string; attachmentId: string };
  /**
   * The file a card in the conversation shows (Matt, 2026-12-10): a `send_file` card, or a compaction marker's summary,
   * by the message that holds it. Never a path: the desk reads the path the card stored, confined again, and only
   * pictures, Markdown, PDF and plain text up to one attachment's size (`NEVER_REMOTE.files` still refuses a path).
   */
  'file.read': { sessionId: string; messageId: string };
  /** One screenshot of a design card in the conversation, by the card and its place in `shots`; read as `file.read` reads. */
  'design.shotRead': { sessionId: string; suggestionId: string; index: number };
  'design.approved': { sessionId: string; designerId: string; title: string; finalPass: boolean; comments?: string };
  /** Checked by ReviewReplies.post, as the desk's are: the same edits and the same refusals. */
  /** `close`: Cancel review on the card, which ends it without posting anything (`ReviewReplies.close`). */
  'review.post': { sessionId: string; cardId: string; verdict?: unknown; summary?: unknown; findings?: unknown; withoutComment?: unknown; close?: boolean };
  /** A suggestion card in the conversation (a tag, a ticket change, a move, a review offer): one of its buttons, its x, or Undo on the line it left. */
  /** `picks`: what was chosen on a card that offers names to choose (`Suggestion.picks`: a tag card's tags). Left out, the card's own choice is taken. */
  /** `toggles`: the ticked choices of the pressed button's `toggles` (Autopilot's offer). Left out, the button's older single `toggle` applies. */
  /** `text`: what the user typed with the answer (a design card's note, sent back with it); a kind that takes none refuses it. */
  /** `phone`: answered from a phone, which draws a card whole; set by the dispatcher of the computer the phone asked, never trusted from the phone itself. */
  'suggestion.answer': { sessionId: string; suggestionId: string; button: string; picks?: string[]; toggles?: string[]; text?: string; revision?: string; answers?: Record<string, unknown>; phone?: boolean };
  'suggestion.dismiss': { sessionId: string; suggestionId: string };
  'suggestion.undo': { sessionId: string; suggestionId: string };
  // Toggle the incoming review session’s watch from a connected device.
  'review.watch': { sessionId: string; on: boolean; cardId?: string; autoApprove?: boolean };
  /** Autopilot for the session's pull request: on, off, Merge when green, or Watch the target branch's pipeline (docs/designs/pr-autopilot.md). */
  'autopilot.set': { sessionId: string; on: boolean; merge?: boolean; watch?: boolean };
  /** The Code reviews page's list, as the window has it, or off in the desk's words (Matt, 2026-11-24). */
  'reviews.read': Record<string, never>;
  /** The Tickets page's list, as the window has it, or off in the desk's words (Matt, 2026-11-24). */
  'tickets.read': Record<string, never>;
  // The pages' buttons (Matt, 2026-11-24; kestrel-connect.md, "Actions"): each calls what the desk's does.
  'reviews.seen': { keys: string[]; seen: boolean };
  'reviews.dismiss': { keys: string[]; dismissed: boolean };
  /**
   * `key`: a request in this computer's own review list (its Start review button). `pullRequest`: the link of a request
   * a session elsewhere was asked to review (`start_review`), in a project only this computer holds. One of the two.
   */
  'reviews.start': { key?: string; pullRequest?: string; autoPermissions?: boolean };
  'tickets.seen': { keys: string[]; seen: boolean };
  'tickets.dismiss': { keys: string[]; dismissed: boolean };
  'tickets.statuses': { key: string };
  'tickets.move': { key: string; to: string };
  'tickets.comment': { key: string; body: string };
  'tickets.detail': { key: string };
  'tickets.work': { key: string };
  /** A session's pull request and what needs the user, as the window has them (2026-11-24). */
  'pullRequests.read': Record<string, never>;
  /** One finding of a review card: answer its question, ask for it to be fixed, dismiss it or take it back (2026-11-24). */
  /** For a fix, `findingIds` in place of `findingId` names several, asked for in one message (2026-11-29). */
  'findings.act': { sessionId: string; cardId: string; findingId?: string; findingIds?: string[]; action: FindingAction; comments?: Record<string, string>; answers?: Record<string, string>; text?: string };
  /** The card left when a review of a session's own work ended with findings open: fix, carry on, or undo that (2026-11-24). */
  'reviewEnd.act': { sessionId: string; cardId: string; action: ReviewEndAction; findingIds?: string[] };
  // Desk only (`who: 'desk'`): another computer of the keyring, never a phone (onboarding.md section 19; Matt, 2026-11-25).
  /** A set-up step's missing values, asked of the computer that has them; answered only after its person's Allow there. */
  'setup.values': { requestId: string; line: string; names: string[] };
  /** The asking computer took its request back (Cancel, or it gave up waiting). */
  'setup.values.withdraw': { requestId: string };
  'vault.poll': VaultPoll;
  // Desk only: what the window's own page does with a session, asked by another desktop that shows it (Matt,
  // 2026-11-27: "the view should (where possible) be exactly the same as with a local session"; account-sessions.md,
  // "A session on another computer drawn as one here"). Each calls the route's own function there (session-routes.ts).
  /** What a window watching the session starts from, less its conversation and agent output: files, settings, queue, commands. */
  'session.checkTurn': { sessionId: string; stopActivityAt?: number };
  /** What taught a session's agent a lesson, read where it runs for agent_learn naming it (agent-book/learn.ts). */
  'session.lessonFacts': { sessionId: string };
  /** What only the computer that runs a session knows of its `session_status` row: files changed, its last message. */
  'session.statusHere': { sessionId: string };
  /** Where a session's own branch is, for bringing finished work together (followups/branch-state.ts). `push`: to the project's remote first, never forced. */
  'session.branch': { sessionId: string; push?: boolean };
  'session.snapshot': { sessionId: string };
  /** A Details source: git status, a row's change counts, the repository link, usage, or the pull requests (`refresh`: ask the host now). */
  'session.details': { sessionId: string; section: SessionSection; refresh?: boolean };
  'session.context': { sessionId: string };
  'session.files': { sessionId: string; path: string; folder?: string };
  'session.file': { sessionId: string; path: string; folder?: string };
  'session.document': { sessionId: string; path: string };
  'session.documentPlace': { sessionId: string; path: string };
  'session.raw': { sessionId: string; path: string };
  /** One file of the session, whole and of any kind, for an app of the asking desktop (a read-only copy there). */
  'session.fileCopy': { sessionId: string; path: string };
  /** Any file the message box takes, for a message from another desktop (`session.attach` takes a phone's photos only). */
  'session.attachFile': { draftId: string; name: string; mediaType: string; data: string };
  'workstream.setStatus': { workstreamId: string; status: 'active' | 'complete' };
  'session.rename': { sessionId: string; title: string };
  'session.delete': { sessionId: string };
  'session.tag': { sessionId: string; tag: string; on: boolean };
  /** Into a group, or out of every group (null): the sidebar menu's Move to group (Matt, 2026-11-29: "one account, one view"). */
  'session.group': { sessionId: string; groupId: string | null };
  'session.role': { sessionId: string; role: 'design' | 'build'; brief?: string };
  /**
   * A session's pull request workflow, from any device of the account (2026-12-10): the composer card's Start, Resume,
   * Skip and its undo, and cancel, each what `POST /api/sessions/:id/pr-workflow` does with the same refusals. Merging,
   * preparing and creating a request stay at a computer (`pr.merge`, `pr.mergePreview`, `pr.prepare`, `pr.create`).
   */
  'pr.cancelWorkflow': { sessionId: string; workflowId: string };
  'pr.startWorkflow': { sessionId: string; number?: number; workflow: PRWorkflowChoices; /** Each part's Next time (shared/pr-workflow-parts.ts). */ remember?: WorkflowRemember; /** From a device older than the per-part form: accepted and ignored. */ rememberWorkflow?: boolean; workflowId?: string };
  'pr.resumeWorkflow': { sessionId: string; index: number; number?: number; workflowId?: string };
  /** The user's answer to a repair's question: `commit` may pass the check `check` names, once. Never an agent's to give. */
  'pr.skipCheck': { sessionId: string; workflowId: string; check: string; commit: string };
  /** `skip` true skips the offer and answers its `workflowId`; false brings the skipped offer back. */
  'pr.skipWorkflow': { sessionId: string; skip: boolean; number?: number; workflowId?: string };
  /**
   * Mark a session and the sessions under it complete, or open again, as the window's Mark complete does (2026-12-10).
   * `only`: exactly these sessions, as the window's Undo sends a completion's `changed` back (its `unpinned` are pinned
   * again with `pins.set`); `requestId` makes a retry answer the same `changed`.
   */
  'session.complete': { sessionId: string; complete: boolean; only?: string[]; requestId?: string };
  'session.stopReview': { sessionId: string; reviewerId: string };
  'session.reviewOf': { sessionId: string };
  'session.review': { sessionId: string; comment?: boolean };
  'session.fork': { sessionId: string; turn?: string };
  /**
   * A sidebar from a point of a session's conversation, from a desktop of the account (Matt, 2026-12-20: "if I'm
   * interfacing with a session running on a Mac Mini but I'm on my laptop, I should still be able to chat about a
   * thing"): the one there is with that key, or a new one, as `POST /api/sessions/:id/asides` (asides.ts). Never a phone.
   */
  'session.aside': { sessionId: string; at: string; key?: string; subject?: AsideSubject | null; agent?: Agent };
  /** A followup checklist made from a finished reply, as `POST /api/sessions/:id/followup/:turn` (session-routes.ts). */
  'session.followup': { sessionId: string; turn: string };
  /** One change to a followup checklist in the conversation, exactly as the window's `PATCH /api/sessions/:id/followup/:turn` takes it. */
  'session.followupItem': { sessionId: string; turn: string } & FollowupChange;
  /**
   * Run list on a followup, by its id: starts its orchestrator on the computer asked, or answers the one it has.
   * `machine`: where its workers run, one of the computers an earlier answer offered (null: the one that runs the
   * orchestrator). `phone`: asked from a phone; set by the dispatcher of the computer the phone asked, never trusted from it.
   */
  'followups.run': { id: string; machine?: string | null; phone?: boolean; /** How this run is to go; absent: by the user's default. */ instructions?: string };
  /** `followups.run` asked of the computer the user chose for the orchestrator, for a list nobody runs yet. */
  'followups.runOn': { id: string; instructions?: string };
  /**
   * Desk only: one thing asked of the plan a followup's list is worked through by (review again, cancel the review, move,
   * choose, settings, start, retry), on the computer that runs the list. Its meaning is checked there (server followups/plans.ts).
   */
  'followups.plan': { id: string; change: Record<string, unknown> };
  /** Undo on an item an agent completed: `token` is its `agentCompletion.token`. */
  'followups.undoCompletion': { id: string; token: string };
  'queue.send': { sessionId: string };
  'queue.remove': { sessionId: string; messageId: string };
  'background.stop': { sessionId: string; taskId: string };
  'command.output': { sessionId: string; commandId: string };
  'command.retry': { sessionId: string; commandId: string };
  'command.stop': { sessionId: string; commandId: string };
  /** The New PR form's pre-fill, and creating the request; the form is checked there as the route checks it. */
  'pr.prepare': { sessionId: string; generated: boolean };
  'pr.create': { sessionId: string; title: unknown; body: unknown; base: unknown; draft: unknown; autopilot?: unknown };
  'pr.mergePreview': { sessionId: string; number: number };
  'pr.merge': { sessionId: string; number: number; sha: string; base: string; method: string };
  /**
   * A worker node's Update now (worker-nodes.md 4.2, W6): it moves to the newest version a desktop of the account runs,
   * waiting only for its running turns, which the answer names. Desk only: a desktop or another node, never a phone.
   */
  'node.update': Record<string, never>;
  /**
   * One setting of a worker node, from its page on another computer (worker-nodes.md section 10): one key of the closed
   * list `NODE_SETTINGS` (shared/node-settings.ts) and one value, which the node carries out by the setting's own
   * function or refuses with the reason. Desk only.
   */
  'node.settings.set': { key: NodeSettingKey; value: unknown };
  /** Restart a worker node's service; refused while a turn runs there, naming the sessions. Desk only. */
  'node.restart': Record<string, never>;
  /**
   * One setting of any computer of the account, from Settings with that computer picked (worker-nodes.md 18.3): one key
   * of the closed list `COMPUTER_SETTINGS` (shared/computer-settings.ts) and one value, which that computer carries out
   * by the setting's own function or refuses with the reason (a key its kind does not have, a value out of range).
   * Desk only. Replaces `node.settings.set`, which stays accepted for desktops from before.
   */
  'computer.settings.set': { key: ComputerSettingKey; value: unknown };
  /** Settings → Storage's removal of chosen worktrees on another computer: only those that lose nothing. Desk only. */
  'computer.worktrees.remove': { sessionIds: string[] };
  /**
   * Kestrel's MCP servers on a computer of the account, from an older Kestrel's Settings with that computer picked
   * (mcp-servers.md, "Any computer's servers"): its list (never a secret value), Add or change one (a secret only by
   * Vault binding, never a typed value), Remove and Test. Carried out there by mcp-servers/held-ops.ts. Desk only.
   */
  'mcp.list': Record<string, never>;
  'mcp.save': { name: string | null; server: Record<string, unknown> };
  'mcp.remove': { name: string };
  'mcp.test': { name: string };
  /** How the account's MCP servers stand on that computer, from real checks; each by its record's id and which definition is meant, and for which
   * projects (`projects`; a Kestrel from before it leaves it out, or does not read it). Desk only. */
  'mcp.status': { servers: { id: string; key: string; projects?: string }[] };
  /** Which of a server's own values that computer has, and the text of those that are not secret; never a secret. Desk only. */
  'mcp.values': { id: string; key: string };
  /**
   * Sets or clears (null) one of a server's own values on that computer, into its sealed store, for the definition meant.
   * The one operation that carries a value typed for the computer it is sent to; neither end logs or keeps it otherwise.
   */
  'mcp.value.set': { id: string; key: string; name: string; value: string | null };
  /**
   * Makes that computer's own secret for `name` the one every computer uses: it puts it in the account's Vault itself, as
   * `as`, and points the server at it. The answer names the Vault secret and never carries the value. Desk only.
   */
  'mcp.value.share': { id: string; key: string; name: string; as: string };
  /** Runs there the set-up step that installs what a server's command needs (mcp-servers/status.ts). Desk only. */
  'mcp.setup': { id: string };
  /** The servers set up in other apps on that computer, without a value (mcp-servers/found.ts). Desk only. */
  'mcp.found': Record<string, never>;
  /**
   * Brings one of them into Kestrel there, by the entry it is; its values stay there. With `seen` (`McpFoundServer.seen`)
   * it is the copy chosen of several as it was shown, for the projects it was for, and stands for those of `covers`. An
   * older Kestrel says no entry's `seen`, so it is never sent one. Desk only.
   */
  'mcp.bring': { key: string; seen?: string; covers?: McpFoundRef[] };
  /**
   * Has a server of the account's list stand for copies of it that computer has, as they were shown: they are not offered
   * or started again while it is there. `pin` (`McpVersionView.pin`) is the server as it was shown: another definition or
   * other projects are never settled for. `run`: that computer runs the server too, in its own projects. Desk only.
   */
  'mcp.cover': { id: string; pin: string; copies: McpFoundRef[]; run?: true };
  /** Whether that computer's sessions get one as it is in the other app's file. Desk only. */
  'mcp.use': { name: string; on: boolean };
  /** Projects and computer settings: a project's settings changed from any computer, carried out where it is held. Desk only. */
  'project.change': ProjectChangeArgs;
  /** Projects and computer settings: what a project's Settings tab shows of its setup or scripts, read where it is held. Desk only. */
  'project.read': { projectId: string; what: ProjectRead };
  /**
   * Projects and computer settings: one file added to a project held on another computer, its bytes in base64 within one
   * attachment's size (as `session.attach` carries a photo). `addId` is the add's idempotency key: a retry of the same add
   * is answered with the file the first made. Desk only.
   */
  /** Projects and computer settings: a project removed from Kestrel on a computer that holds it, asked of it by name (Remove on a project held elsewhere). Desk only. */
  'project.remove': { projectId: string };
  'project.fileAdd': { projectId: string; addId: string; name: string; mediaType?: string; data: string };
  /**
   * Desk only: the computer a delegated child runs on tells the computer of the session that started it that the
   * child's turn ended (finished,
   * failed, needs the user), with the report as that computer's parent is to read it. Accepted only from the computer
   * the child runs on and only for a link this computer made (delegate-elsewhere/reports.ts); `reportId` makes a report
   * sent again delivered once.
   */
  /**
   * `design`: what Design parts drew, riding up with the report (design-reviews.ts), each read again by
   * `sanitizeDesignResult` there; their screenshots went ahead into the draft `draftId` by `session.attach`.
   */
  'session.report': { reportId: string; fromId: string; toId: string; as: ReportAs; text: string; reportBody?: ReportBody; design?: unknown[]; draftId?: string; completion?: import('../agents/turn-reports.ts').CompletionMode; asks?: string[]; waitId?: string; branch?: import('../delegation/own-worktree.ts').ReportedBranch };
  /**
   * Desk only (`ask_session` across computers): work for a session that runs on the computer asked, as a turn from the
   * session `fromId` on the asking computer, which is told when that turn ends (a `session.report` as `asker`).
   */
  'session.fold': { fromId: string; fromTitle: string; toId: string; level: number; foldId: string };
  'session.refold': { parentId: string; childId: string; foldId: string };
  'session.detachFold': { childId: string; foldId: string; side: 'parent' | 'child' | 'owner' };
  'session.ask': { fromId: string; fromTitle: string; toId: string; message: string; completion?: import('../agents/turn-reports.ts').CompletionMode; askId?: string };
  /** Desk only (`send_note` across computers): a note into the session's running turn at its next step, or its next turn. */
  'run.note': import('../sessions/notes.ts').RunNoteRequest;
  /** `now`: a run that is stopping leaves its last steps out too (Stop now). Sent only for such a run, which only a Kestrel that reads it can hold. */
  'run.stop': { run: string; reason?: string; now?: boolean };
  /** Desk only: a person's Retry, Skip, Pause, Resume, gate answer or start options for a run, on the computer that runs it. */
  'run.control': RunControlArgs;
  'session.note': { fromId: string; fromTitle: string; toId: string; note: string };
  /**
   * Desk only (`wait_for` across computers): the session `fromId` on the asking computer waits on `toId` here and is told
   * when it finishes (a `session.report` as `waiter`); `clear` ends the wait.
   */
  'session.wait': { fromId: string; fromTitle: string; toId: string; reason?: string; clear?: boolean; waitId?: string };
  /**
   * Desk only (`session_commands` across computers): the Commands pane's list, Stop and Retry, or the background strip's
   * Stop for all, done by the session `by` on the asking computer to one of its own sessions here.
   */
  'session.commands': { sessionId: string; by: { sessionId: string; title: string }; action: CommandAction; commandId?: string; reason?: string };
  /** Desk only (`take_back_messages` across computers): what the session `fromId` there queued in `toId` here, taken back. */
  'session.unqueue': { fromId: string; fromTitle: string; toId: string };
  /**
   * Desk only (a request to another factory, shared/factory-requests.ts): the computer asked takes it as an arrival of
   * that factory, for its foreman, with `key` as its key (so its id is the one the asking computer expects reports
   * about); how it ends comes back as a `session.report` as `factory` (notes before that as `factory-note`).
   */
  'factory.request': FactoryRequestArgs;
  /**
   * Desk only (`delegate` with role "review" naming a session across computers, issue 141): a review of the work of the
   * session here, started at once with no card by the session `by` on the asking computer, which hears once how it ended
   * (a `session.report` as `review`).
   */
  'session.reviewBy': { sessionId: string; by: { sessionId: string; title: string } };
  // Workstreams and session actions on any computer of the account (Matt, 2026-12-20: "one account, one view"), each
  // carried out by the computer that holds the workstream or runs the session, through the funnel (server/src/held/).
  /** Stop all sessions of a workstream and what they started, as its menu's Stop all does there. */
  'workstream.stop': { workstreamId: string };
  'workstream.delete': { workstreamId: string };
  /** Take a session out of a workstream; answers the place it had, for `workstream.addSession` (Undo). */
  'workstream.removeSession': { workstreamId: string; sessionId: string };
  'workstream.addSession': { workstreamId: string; sessionId: string; index: number };
  /** What discarding a session's worktree would lose, and discarding it (landing-api.ts). */
  'session.discardPreview': { sessionId: string };
  'session.discard': { sessionId: string; deleteBranch?: boolean };
  /** Move to another project, for a session another computer runs: its agent's summary, then the move, both there. */
  'session.draftSummary': { sessionId: string; projectName: string };
  /** `projectId`: the project's id on the computer that runs the session (`projectOn`). */
  'session.moveToProject': { sessionId: string; projectId: string; summary: string };
  /** One changed file's diff, for a diff too large to carry with the rest (shared/remote-carry.ts `heldBack`). */
  'session.diff': { sessionId: string; path: string };
  // ---- Factories, runs and drafts held on any computer (Matt, 2026-12-20: one account, one view) ----
  /** Desk only: Approve, Request changes, Ask again or Discard of a factory draft, on the computer its session runs on. */
  'factory.draft': FactoryDraftArgs;
  /** Desk only: a person's answer for the foreman on an arrival, on the computer that took it. */
  'arrival.answer': ArrivalAnswerArgs;
  /** Desk only: a run of an arrival moved to another project or workflow, on the computer that took the arrival. */
  'run.move': { run: string; project?: string; workflow?: string };
  /** Desk only: a workflow started by hand, asked of a computer it runs on (`perform(..., { at })`). */
  'run.start': RunStartArgs;
  /** Desk only: an event of a run for its lead, a session on the asked computer (shared/run-lead.ts). */
  'run.lead': RunLeadArgs;
  /** Desk only: a ticket step card's answer on the lead's computer, for a run on the asked computer (shared/run-lead.ts). */
  'run.ticket': RunTicketArgs;
  // Terminal and Run across computers: a session's terminal from another desk, carried by the held-operation funnel.
  /** Desk only: the window's terminal messages for a session held on the asked computer, in order (shared/terminal-across.ts). */
  'session.terminal': TerminalAcrossRequest;
}

/**
 * A change to a followup, one of three: choose an option of a question (`rev`: the question as it was read,
 * @kestrel/factories `decisionRev`; `option` null: no choice any more); check or uncheck an item by its place, with the `outline` ([text, depth] of every
 * item) it was read with; or save an edited checklist (items added, reworded, moved or removed), with the `original` it
 * was made from and, per saved item, its place in that original or null for a new one (`itemOrigins`).
 */
export type FollowupChange =
  | { choose: { key: string; option: string | null; rev: string } }
  | { item: number; checked: boolean; outline: [string, number][] }
  | { original: Record<string, unknown>; edit: Record<string, unknown>; itemOrigins: (number | null)[] };

/** The largest change to a followup, as JSON in UTF-8: what the window's own request may be (http.ts `MAX_BODY_BYTES`). */
export const FOLLOWUP_CHANGE_MAX_BYTES = 64 * 1024;
/** A followup's id: its session and turn as JSON, or a UUID; the length the window's pin route takes. */
export const FOLLOWUP_ID_MAX = 1024;

/** What a person does to a factory draft (factories/drafts.ts `actHere`). */
export const FACTORY_DRAFT_ACTIONS = ['approve', 'revise', 'again', 'discard'] as const;
export type FactoryDraftAction = (typeof FACTORY_DRAFT_ACTIONS)[number];
/** A draft's Request changes note, as the drafts take it. */
export const FACTORY_DRAFT_NOTE_MAX = DRAFT_REQUEST_MAX;
export interface FactoryDraftArgs { session: string; action: FactoryDraftAction; note?: string }
/** An answer for the foreman: a route (project, workflow, options), words for the foreman, or a decline. */
export interface ArrivalAnswerArgs { arrival: string; project?: string; workflow?: string; options?: Record<string, unknown>; text?: string; decline?: string | true }
/** A workflow started by hand in a factory's project. */
/**
 * `lead`: the session that asked for the start (`workflow_start`), on the asking computer: it leads the run as it would
 * lead one here, its events going back to it as `run.lead` (shared/run-lead.ts). Absent for a start by hand.
 */
export interface RunStartArgs { factory: string; workflow: string; project?: string; text?: string; options?: Record<string, unknown>; lead?: RunStartLead }
/** The session that leads a run started on another computer, as it asked. */
export interface RunStartLead { session: string; title?: string; orchestrator?: string }
/** The words a by-hand start or an answer for the foreman may carry, as an arrival keeps them. */
export const ROUTE_TEXT_MAX = ARRIVAL_TEXT_MAX;
/** A decline's reason, as the foreman keeps it. */
const REASON_TEXT_MAX = ARRIVAL_REASON_MAX;

/** The Details sources another desktop may ask of a session (details-api.ts's sections). */
export const SESSION_SECTIONS = ['git', 'change-counts', 'repository', 'usage', 'pull-requests'] as const;
export type SessionSection = (typeof SESSION_SECTIONS)[number];
/** A path inside a session's folder, as the routes take it; the route there confines it to the folder. */
export const PATH_MAX = 4096;

/** As many findings as one Fix sends (shared/findings.ts, the routes' own limit). */
export { FINDING_IDS_MAX };
export type ConnectOp = keyof ConnectOpArgs;

/** What `factory.request` carries: the request, and the run, stage and session it came from. */
export interface FactoryRequestArgs {
  key: string;
  factory: string;
  text: string;
  /** Its one-line title (shared/request-title.ts); left out by an older computer and for a kept-off session's request. */
  title?: string;
  project?: string;
  label: string;
  fromFactoryName: string;
  fromRun: string;
  fromWorkflow: string;
  fromStage?: string;
  fromSession: string;
  waits: boolean;
  depth: number;
}

/** A decrypted request body: one operation and its arguments. */
export type ConnectRequest = { [K in ConnectOp]: { op: K; args: ConnectOpArgs[K] } }[ConnectOp];
/** A decrypted response body. A refusal carries the reason the phone shows. */
/** The controls of a run `run.control` carries; Stop has its own operation (`run.stop`). */
export const RUN_CONTROLS = ['retry', 'skip', 'pause', 'resume', 'answer', 'options', 'decline'] as const;
export type RunControlName = (typeof RUN_CONTROLS)[number];
/** A card gate's decision note, as the run's answer route keeps it. */
export const RUN_CONTROL_NOTE_MAX = 4_000;
/** A control of a run as it goes to the computer that runs it (workflows/run-controls.ts reads it back). */
/**
 * `decline`: a gate's or card's red ×, which pauses the run at `stage` with `note` as its reason. `phone`: a card's decision
 * made on a phone, so the run keeps its check that a card answered at the desk refuses one (shared/factory-card-run.ts).
 */
export type RunControlArgs = { run: string; control: RunControlName; to?: string; stage?: string; answers?: Record<string, unknown>; revision?: string; note?: string; phone?: boolean };

/**
 * A refusal may name the `field` it is about (`Refused.field`). `failed`: the work broke there, so what was done is not
 * known; `reason` says so. Both are left out by, and mean nothing to, a Kestrel from before them.
 */
export type ConnectResponse = { ok: true; result: unknown } | { ok: false; reason: string; field?: string; failed?: true };

const FIELD_NAME = /^[\w.-]{1,64}$/;
/** What a refusal's reply says beside its reason, as far as it can be read. */
export const refusalMarks = (reply: { field?: unknown; failed?: unknown }): { field?: string; failed?: true } => ({
  ...(typeof reply.field === 'string' && FIELD_NAME.test(reply.field) ? { field: reply.field } : {}),
  ...(reply.failed === true ? { failed: true as const } : {}),
});

/** What of a project `project.change` changes; `value` is what that tab's own route takes (projects/held-ops.ts checks it). */
/** The longest signing secret `hook.signing` carries. */
export const HOOK_SIGNING_MAX = 4096;
export const PROJECT_CHANGES = ['setup', 'scripts', 'instructions', 'folderAdd', 'folderRemove', 'folderOrder', 'folderDefault', 'fileRemove', 'fileRestore'] as const;
export type ProjectChange = (typeof PROJECT_CHANGES)[number];
/** The longest `value` of a project change, as JSON: instructions and a setup fit; a file's bytes never travel in one. */
export const PROJECT_CHANGE_MAX = 256_000;
export type ProjectChangeArgs = { projectId: string; change: ProjectChange; value: unknown };
/** What of a project `project.read` reads: what its Settings tab shows that is not in the account's copy of it. */
export const PROJECT_READS = ['setup', 'scripts'] as const;
export type ProjectRead = (typeof PROJECT_READS)[number];
/** A project as the view lists it: its own id, or the name a project only another computer has travels under. */
const PROJECT_REF_MAX = 600;
const projectRef = (a: Args, field: string): Checked<string> => (typeof a[field] === 'string' && (a[field] as string).length > 0 && (a[field] as string).length <= PROJECT_REF_MAX && !/[\u0000-\u001f]/.test(a[field] as string) ? { ok: true, value: a[field] as string } : fail(`${field} must be a project's id.`));

type Args = Record<string, unknown>;
const KEY = /^[A-Za-z0-9._:-]{1,200}$/;
const id = (a: Args, field: string): Checked<string> => (typeof a[field] === 'string' && KEY.test(a[field] as string) ? { ok: true, value: a[field] as string } : fail(`${field} must be an id.`));
const givenSessionId = (a: Args, field: string): Checked<string> => (isSessionIdShape(a[field]) ? { ok: true, value: a[field] } : fail(SESSION_ID_SHAPE_REFUSAL));
const isRecordId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-z-]{1,80}$/.test(value);
/** An entry of another app's file: its app, its folder and its name there, which that app does not bound. */
const MCP_SOURCE_KEY_MAX = 6000;
const MCP_FOUND_NAME_MAX = 1000;
export const MCP_COPIES_MAX = 40;
/** The word an entry was shown with (mcp-servers/found-same.ts `Reviews`). */
const MCP_SEEN = /^[0-9a-f-]{36}$/;
const MCP_VALUE_NAME_MAX = 128;
/** The most a Vault secret's name may be (`vaultCreate`). */
const VAULT_NAME_MAX = 100;
/** Which definition, or which projects, are meant (mcp-servers/definition-key.ts). */
const MCP_KEY = /^[0-9a-f]{32}$/;
/** A server by its record, and which definition of it is meant. */
const mcpMeant = (a: Args): Checked<{ id: string; key: string }> => (isRecordId(a.id) && MCP_KEY.test(String(a.key)) ? { ok: true, value: { id: a.id, key: String(a.key) } } : fail('Name the MCP server by its id and definition.'));
const mcpName = (a: Args, field: string): Checked<string> => (isServerName(a[field]) ? { ok: true, value: a[field] } : fail(`${field} must be an MCP server's name.`));
const FOUND_REFS = `Name at most ${MCP_COPIES_MAX} copies, each by its entry and the word it was shown with.`;
/** Copies of a server as they were shown, rebuilt from their known fields; null when they are not that. */
function foundRefs(raw: unknown): McpFoundRef[] | null {
  if (!Array.isArray(raw) || raw.length > MCP_COPIES_MAX) return null;
  const refs = raw.flatMap((c: unknown): McpFoundRef[] => {
    const { key, seen } = (typeof c === 'object' && c !== null ? c : {}) as Args;
    return typeof key === 'string' && key && key.length <= MCP_SOURCE_KEY_MAX && typeof seen === 'string' && MCP_SEEN.test(seen) ? [{ key, seen }] : [];
  });
  return refs.length === raw.length ? refs : null;
}
const optional = <T>(a: Args, field: string, check: (a: Args, f: string) => Checked<T>): Checked<T | undefined> => (a[field] === undefined ? { ok: true, value: undefined } : check(a, field));
const text = (max: number, allowEmpty = false) => (a: Args, field: string): Checked<string> =>
  typeof a[field] === 'string' && (a[field] as string).length <= max && (allowEmpty || (a[field] as string).trim() !== '') ? { ok: true, value: a[field] as string } : fail(`${field} must be ${allowEmpty ? '' : 'non-empty '}text of at most ${max} characters.`);
/** A pull request's number, as the merge route takes it. */
const requestNumber = (a: Args, field: string): Checked<number> => (Number.isSafeInteger(a[field]) && (a[field] as number) >= 1 ? { ok: true, value: a[field] as number } : fail(`${field} must be a request's number.`));
const count = (a: Args, field: string): Checked<number> =>
  Number.isInteger(a[field]) && (a[field] as number) >= 1 && (a[field] as number) <= PAGE_MAX ? { ok: true, value: a[field] as number } : fail(`${field} must be a whole number from 1 to ${PAGE_MAX}.`);

/** A review request's or a ticket's key (`github.com/acme/shop#12`, `jira:site/PLAT-1`), as the stores take them. */
const RECORD_KEY_MAX = 300;
/** As many keys as one Dismiss all or Mark read sends. */
export const KEYS_MAX = 200;
/** A pin's id: a session's, project's or group's id, or a review request's key (host, repository and number). */
const pinId = (a: Args, field: string): Checked<string> => (typeof a[field] === 'string' && (a[field] as string).length > 0 && (a[field] as string).length <= MAX_PIN_ID_LENGTH ? { ok: true, value: a[field] as string } : fail(`${field} must be the pinned item's id, at most ${MAX_PIN_ID_LENGTH} characters.`));
/** A pull or merge request's link, as start_review is given it. */
const REQUEST_LINK_MAX = 500;
const recordKey = (a: Args, field: string): Checked<string> => (typeof a[field] === 'string' && (a[field] as string).length > 0 && (a[field] as string).length <= RECORD_KEY_MAX ? { ok: true, value: a[field] as string } : fail(`${field} must be a key of at most ${RECORD_KEY_MAX} characters.`));
const recordKeys = (a: Args, field: string): Checked<string[]> => {
  const v = a[field];
  return Array.isArray(v) && v.length >= 1 && v.length <= KEYS_MAX && v.every((k) => typeof k === 'string' && k.length > 0 && k.length <= RECORD_KEY_MAX) ? { ok: true, value: v as string[] } : fail(`${field} must be a list of 1 to ${KEYS_MAX} keys.`);
};
/** A model id as an agent's list has it ('' is the agent's own default; OpenCode's are `provider/model`). Which ones exist is the desk's to check. */
const MODEL_ID_MAX = 300;
const modelId = (a: Args, field: string): Checked<string> => (typeof a[field] === 'string' && (a[field] as string).length <= MODEL_ID_MAX && !/[\u0000-\u001f]/.test(a[field] as string) ? { ok: true, value: a[field] as string } : fail(`${field} must be a model id of at most ${MODEL_ID_MAX} characters.`));
const oneOf = <T extends string>(names: readonly T[]) => (a: Args, field: string): Checked<T> => (names.includes(a[field] as T) ? { ok: true, value: a[field] as T } : fail(`${field} must be one of: ${names.join(', ')}.`));
const ids = (max: number) => (a: Args, field: string): Checked<string[]> => {
  const v = a[field];
  return Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && KEY.test(x)) ? { ok: true, value: v as string[] } : fail(`${field} must be a list of at most ${max} ids.`);
};
/** A branch as git would take it: no `..`, no leading `-` or `/`, no trailing `/`, `.` or `.lock`. */
const BRANCH = /^(?![-/])(?!.*\.\.)(?!.*\/\/)(?!.*(?:\/|\.|\.lock)$)[A-Za-z0-9._/-]{1,200}$/;
const branchName = (a: Args, field: string): Checked<string> => (typeof a[field] === 'string' && BRANCH.test(a[field] as string) ? { ok: true, value: a[field] as string } : fail(`${field} must be a branch name.`));
/** Wire wording used by older receivers. Delegated starts recognize it to retry without the extra field. */
export const unknownNestedField = (field: string, extra: string): string => `${field} has nothing called ${extra.slice(0, 60)}.`;

/** A delegated start's link (shared/delegate-elsewhere.ts): the session that asked, its title and computer, and how deep it is there. */
const LINK_FIELDS = ['parentId', 'parentTitle', 'computer', 'kind', 'depth', 'completion', 'inheritsCommands'];
function checkedLocalWork(a: Args, field: string): Checked<NonNullable<ConnectOpArgs['session.start']['localWork']>> {
  const value = a[field];
  if (value === 'ask') return { ok: true, value };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('Invalid local work choice.');
  const answer = value as Args;
  if (Object.keys(answer).some(k => k !== 'revision' && k !== 'local')) return fail('Unexpected local work field.');
  const revision = id(answer, 'revision');
  if (!revision.ok) return revision;
  const local = flag(answer, 'local');
  return local.ok ? { ok: true, value: { revision: revision.value, local: local.value } } : local;
}

function elsewhereLink(a: Args, field: string): Checked<ElsewhereLink> {
  const v = a[field];
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail(`${field} must be an object: parentId, parentTitle, computer, kind and depth.`);
  const l = v as Args;
  const extra = Object.keys(l).find((k) => !LINK_FIELDS.includes(k));
  if (extra) return fail(unknownNestedField(field, extra));
  if (l.kind !== 'delegate') return fail(`${field}.kind must be delegate.`);
  if (!Number.isInteger(l.depth) || (l.depth as number) < 0 || (l.depth as number) > 20) return fail(`${field}.depth must be a whole number from 0 to 20.`);
  if (l.inheritsCommands !== undefined && l.inheritsCommands !== true) return fail(`${field}.inheritsCommands must be true when present.`);
  const checked = all({ parentId: id(l, 'parentId'), parentTitle: text(200)(l, 'parentTitle'), computer: text(200)(l, 'computer') });
  return checked.ok ? { ok: true, value: { parentId: checked.value.parentId as string, parentTitle: checked.value.parentTitle as string, computer: checked.value.computer as string, kind: 'delegate', depth: l.depth as number, ...(l.inheritsCommands === true ? { inheritsCommands: true } : {}), ...(l.completion === 'record' ? { completion: 'record' } : {}) } } : checked;
}
/** A delegated start's branch and exact commit on `origin`. */
function elsewhereFrom(a: Args, field: string): Checked<ElsewhereFrom> {
  const v = a[field];
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail(`${field} must be an object: branch and sha.`);
  const f = v as Args;
  const extra = Object.keys(f).find((k) => k !== 'branch' && k !== 'sha');
  if (extra) return fail(unknownNestedField(field, extra));
  const branch = branchName(f, 'branch');
  if (!branch.ok) return branch;
  return typeof f.sha === 'string' && SHA.test(f.sha) ? { ok: true, value: { branch: branch.value, sha: f.sha } } : fail(`${field}.sha must be a full commit id.`);
}
/** As controls-api.ts: an effort is a short word, empty for the model's default. */
const EFFORT = /^[a-z]{0,16}$/;
/** A path inside a session's folder ('' is the folder itself); the route there confines it. */
const path = (a: Args, field: string): Checked<string> => (typeof a[field] === 'string' && (a[field] as string).length <= PATH_MAX && !/[\u0000-\u001f]/.test(a[field] as string) ? { ok: true, value: a[field] as string } : fail(`${field} must be a path of at most ${PATH_MAX} characters.`));
/** A file of the message box, in base64: any kind, at most what one attached file may be. */
const fileData = (a: Args, field: string): Checked<string> => (typeof a[field] === 'string' && (a[field] as string).length > 0 && (a[field] as string).length <= PHOTO_MAX_BASE64 && /^[A-Za-z0-9+/]*={0,2}$/.test(a[field] as string) ? { ok: true, value: a[field] as string } : fail(`${field} must be the file in base64, at most 20 MB.`));
const asIs = (a: Args, field: string): Checked<unknown> => ({ ok: true, value: a[field] });
/** As the completion route takes a request id. */
const COMPLETION_REQUEST = /^[\w-]{1,80}$/;
/** A phone's `session.complete` would change a session kept off Kestrel Connect (one under the one it named). */
export const COMPLETE_KEPT_OFF = 'Part of this work is kept off Kestrel Connect. Mark it complete at a computer.';
/** A pull request workflow's choices, read by the route's own reader (`readPRWorkflow`). */
const prWorkflow = (a: Args, field: string): Checked<PRWorkflowChoices> => {
  const choices = readPRWorkflow(a[field]);
  return choices ? { ok: true, value: choices } : fail(`${field} must be a workflow's choices: order (draft, review or skip), ci, merge, pipeline and complete, true or false, merge only with ci.`);
};
/** A workflow step's place, from 0. */
const stepIndex = (a: Args, field: string): Checked<number> => (Number.isInteger(a[field]) && (a[field] as number) >= 0 && (a[field] as number) <= 100 ? { ok: true, value: a[field] as number } : fail(`${field} must be a step's place, a whole number from 0.`));
// A review is read whole, with no count bound on its screenshots: any place on the card, the card refusing one it does not have.
const shotIndex = (a: Args, field: string): Checked<number> => (Number.isSafeInteger(a[field]) && (a[field] as number) >= 0 ? { ok: true, value: a[field] as number } : fail(`${field} must be a screenshot's place on the card, a whole number from 0.`));
/** A report's design results: as many as one report carries, within `DESIGN_RESULTS_BYTES_MAX` as JSON, refused whole past it. */
const designResults = (b: Args, field: string): Checked<unknown[]> => {
  const list = b[field];
  if (!Array.isArray(list) || list.length > DESIGN_RESULTS_MAX || !list.every((d) => typeof d === 'object' && d !== null)) return fail(`${field} must be at most ${DESIGN_RESULTS_MAX} design results.`);
  const bytes = new TextEncoder().encode(JSON.stringify(list)).length;
  return bytes <= DESIGN_RESULTS_BYTES_MAX ? { ok: true, value: list } : fail(`${field} is ${bytes.toLocaleString('en-US')} bytes, more than the ${DESIGN_RESULTS_BYTES_MAX.toLocaleString('en-US')} a report's design results may take: the report is refused whole, never cut.`);
};
const workflowRemember = (a: Args, field: string): Checked<WorkflowRemember> => {
  const read = readWorkflowRemember(a[field]);
  return read ? { ok: true, value: read } : fail(`${field} must say true or false for route, findings or after.`);
};
/** Queued parts of one scope, as many as one Remove takes. */
const scopeParts = (a: Args, field: string): Checked<string[]> => {
  const v = ids(SCOPE_REMOVE_MAX)(a, field);
  return v.ok && v.value.length === 0 ? fail(`${field} must name at least one part.`) : v;
};
/** A scope's out-of-scope lines; the book checks them again (`checkOutOfScope`). */
const outOfScopeLines = (a: Args, field: string): Checked<string[]> => {
  const v = a[field];
  return Array.isArray(v) && v.length <= OUT_OF_SCOPE_MAX && v.every((l) => typeof l === 'string' && l.length <= OUT_OF_SCOPE_LINE_MAX) ? { ok: true, value: v as string[] } : fail(`${field} must be at most ${OUT_OF_SCOPE_MAX} lines of at most ${OUT_OF_SCOPE_LINE_MAX} characters.`);
};
const record = (a: Args, field: string): Checked<Record<string, unknown>> => (typeof a[field] === 'object' && a[field] !== null && !Array.isArray(a[field]) ? { ok: true, value: a[field] as Record<string, unknown> } : fail(`${field} must be an object.`));
const startLead = (a: Args, field: string): Checked<RunStartLead> => {
  const v = a[field];
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail(`${field} must name the session that leads the run.`);
  const l = v as Args;
  const c = all({ session: givenSessionId(l, 'session'), title: optional(l, 'title', text(200, true)), orchestrator: optional(l, 'orchestrator', givenSessionId) });
  if (!c.ok) return c;
  return Object.keys(l).every((k) => k === 'session' || k === 'title' || k === 'orchestrator') ? { ok: true, value: c.value as unknown as RunStartLead } : fail(`${field} takes only session, title and orchestrator.`);
};
const followupPlace = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const CHECK_FIELDS = ['item', 'checked', 'outline'];
const EDIT_FIELDS = ['original', 'edit', 'itemOrigins'];
const CHOOSE_FIELDS = ['choose'];
/** One change to a followup: its shape and size here; what it may say is the followup's own check (server followups/edit.ts), for a window and a phone alike. */
function followupChange(a: Args): Checked<Args> {
  if (a.choose !== undefined) {
    if ([...CHECK_FIELDS, ...EDIT_FIELDS].some((f) => a[f] !== undefined)) return fail('Choose an option on its own, with no other change.');
    const asked = record(a, 'choose');
    if (!asked.ok) return asked;
    if (Object.keys(asked.value).some((k) => k !== 'key' && k !== 'option' && k !== 'rev')) return fail('choose takes only key, option and rev.');
    const choose = all({ key: text(400)(asked.value, 'key'), option: asked.value.option === null ? { ok: true, value: null } : text(64)(asked.value, 'option'), rev: text(100)(asked.value, 'rev') });
    return choose.ok ? { ok: true, value: { choose: choose.value } } : choose;
  }
  const edits = EDIT_FIELDS.some((f) => a[f] !== undefined);
  if (edits && CHECK_FIELDS.some((f) => a[f] !== undefined)) return fail('Check an item or save an edit, not both.');
  const outline = a.outline;
  const origins = a.itemOrigins;
  const checked = edits
    ? all({
        original: record(a, 'original'), edit: record(a, 'edit'),
        itemOrigins: Array.isArray(origins) && origins.every((o) => o === null || followupPlace(o)) ? { ok: true, value: origins } : fail('itemOrigins must say, for each saved item, its place in the original or null.'),
      })
    : all({
        item: followupPlace(a.item) ? { ok: true, value: a.item } : fail('item must be an item\'s place in the list, a whole number from 0.'), checked: flag(a, 'checked'),
        outline: Array.isArray(outline) && outline.every((o) => Array.isArray(o) && o.length === 2 && typeof o[0] === 'string' && followupPlace(o[1])) ? { ok: true, value: outline } : fail('outline must list each item\'s text and depth.'),
      });
  if (!checked.ok) return checked;
  return new TextEncoder().encode(JSON.stringify(checked.value)).length <= FOLLOWUP_CHANGE_MAX_BYTES ? checked : fail(`A change to a followup is at most ${FOLLOWUP_CHANGE_MAX_BYTES / 1024} KB.`);
}
const flag = (a: Args, field: string): Checked<boolean> => (typeof a[field] === 'boolean' ? { ok: true, value: a[field] as boolean } : fail(`${field} must be true or false.`));
/** A session named by another computer's session: its id and its title, as `stop_session`'s `by`. */
const sessionRef = (v: unknown): Checked<{ sessionId: string; title: string }> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail('by must be { sessionId, title }.');
  const r = v as Args;
  if (Object.keys(r).some((k) => k !== 'sessionId' && k !== 'title')) return fail('by takes only sessionId and title.');
  const c = all({ sessionId: id(r, 'sessionId'), title: text(200)(r, 'title') });
  return c.ok ? { ok: true, value: c.value as { sessionId: string; title: string } } : c;
};

/** The files a message names: `draftId` and the ids uploaded to it with `session.attach`. Checked again by the runtime. */
function files(a: Args): Checked<{ draftId?: string; attachments?: string[] }> {
  if (a.attachments === undefined) return a.draftId === undefined ? { ok: true, value: {} } : fail('draftId goes with attachments.');
  if (!Array.isArray(a.attachments) || a.attachments.some((x) => typeof x !== 'string' || !KEY.test(x))) return fail('attachments must be a list of attachment ids.');
  const draft = id(a, 'draftId');
  return draft.ok ? { ok: true, value: { draftId: draft.value, attachments: a.attachments as string[] } } : fail('draftId must name the draft the photos were attached to.');
}

/** Which page of a conversation `last`, or `before` and `limit`, ask for; the end when none is given. */
export function checkPage(a: Args): Checked<PageAsk> {
  // Already checked (a request passed on to the computer that holds the session): checked again as it was asked.
  if (typeof a.page === 'object' && a.page !== null && !Array.isArray(a.page)) return checkPage(a.page as Args);
  if (a.before !== undefined) {
    const before = id(a, 'before');
    if (!before.ok) return before;
    const limit = a.limit === undefined ? { ok: true as const, value: PAGE_DEFAULT } : count(a, 'limit');
    return limit.ok ? { ok: true, value: { before: before.value, limit: limit.value } } : limit;
  }
  if (a.limit !== undefined) return fail('limit goes with before; for the end of a conversation give last.');
  const last = a.last === undefined ? { ok: true as const, value: PAGE_DEFAULT } : count(a, 'last');
  return last.ok ? { ok: true, value: { last: last.value } } : last;
}

function findingTextById(args: Args, field: string): Checked<Record<string, string>> {
  const value = args[field];
  return validFindingAnswers(value) ? { ok: true, value } : fail(`Invalid finding ${field}.`);
}

function answers(a: Args): Checked<Record<string, string> | undefined> {
  const value = a.answers;
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail('answers must be an object of question -> answer.');
  const entries = Object.entries(value as Args);
  if (entries.length > QUESTIONS_MAX || entries.some(([q, x]) => q.length > QUESTION_MAX || typeof x !== 'string' || x.length > ANSWER_TEXT_MAX)) return fail(`answers must be at most ${QUESTIONS_MAX} questions, each answered with text of at most ${ANSWER_TEXT_MAX} characters.`);
  return { ok: true, value: value as Record<string, string> };
}

/** A set-up line whose values may be copied: an MCP server's or a settings file's (onboarding.md 19.6). */
const SETUP_LINE_MAX = 300;
const setupLine = (a: Args, field: string): Checked<string> => {
  const v = a[field];
  return typeof v === 'string' && v.length <= SETUP_LINE_MAX && /^(?:mcp|file):[^\u0000-\u001f]+$/.test(v) ? { ok: true, value: v } : fail(`${field} must name an MCP server's or a settings file's line.`);
};
const valueNames = (a: Args, field: string): Checked<string[]> => {
  const v = a[field];
  return Array.isArray(v) && v.length >= 1 && v.length <= VALUE_NAMES_MAX && new Set(v).size === v.length && v.every((n) => typeof n === 'string' && VALUE_NAME.test(n)) ? { ok: true, value: v as string[] } : fail(`${field} must list 1 to ${VALUE_NAMES_MAX} different names of environment variables or headers.`);
};

/** Runs field checks in order; the first failure is the answer. */
const picks = (a: Args, field: string): Checked<string[]> => (isPicks(a[field]) ? { ok: true, value: a[field] } : fail(`${field} must be a short list of names.`));
// A Factory Card's form answers, apart from its note: the shape at the boundary, each field's own check in the run's step.
const cardAnswers = (a: Args, field: string): Checked<Record<string, unknown>> => (isAnswersShape(a[field]) ? { ok: true, value: a[field] } : fail(`${field} must be an object of at most ${FORM_FIELDS_MAX} answers, each within its field's bound.`));
const toggles = (a: Args, field: string): Checked<string[]> => (isToggles(a[field]) ? { ok: true, value: a[field] } : fail(`${field} must be a short list of the button's choices.`));

function all(checks: Record<string, Checked<unknown>>): Checked<Args> {
  const out: Args = {};
  for (const [field, c] of Object.entries(checks)) {
    if (!c.ok) return c;
    if (c.value !== undefined) out[field] = c.value;
  }
  return { ok: true, value: out };
}

const spread = (c: Checked<Args>): Record<string, Checked<unknown>> => (c.ok ? Object.fromEntries(Object.entries(c.value).map(([k, v]) => [k, { ok: true, value: v }])) : { files: c });

interface OpSpec {
  /** What it maps to on the desktop: the route whose functions it calls. */
  mapsTo: string;
  /** The fields it takes; anything else is refused. */
  fields: readonly string[];
  check: (a: Args) => Checked<Args>;
  /** Who may ask it: absent is any device of the keyring; 'desk' is a computer only (a desktop or a worker node, `isComputerKind`), and a phone is refused (`phoneRefusal`). */
  who?: 'desk';
  /** For a desk-only operation: the `NEVER_REMOTE` reason a phone is refused with; absent, it is told it is not something Kestrel Connect does. */
  never?: string;
  /**
   * An operation on an item one computer holds: which kind, and the argument naming it (held.ts). Such an operation is
   * carried out only through the funnel (server/src/held/): the same handler here or on the holder, never another path.
   */
  held?: HeldBy;
  /**
   * For an operation that names a session, run, workstream, project, draft, request or job but is not carried by the
   * funnel: why (one-way.test.ts requires `held` or this on every such operation, so none is left undecided). Only for a
   * 100% technical reason, said in words a person can check (Matt, 2026-12-20).
   */
  notHeld?: string;
}

/** The list (spec section 4). Closed: a request for anything not here is refused. */
export const CONNECT_OPS: { readonly [K in ConnectOp]: OpSpec } = {
  'job.pause': { mapsTo: 'PATCH /api/jobs/:id', held: { kind: 'job', by: 'jobId' }, fields: ['jobId', 'paused'],
    check: (a) => all({ jobId: id(a, 'jobId'), paused: flag(a, 'paused') }) },
  // Asked of each computer in the job's list the caller chooses (`perform(..., { at })`), as Try job and Run now are.
  'job.preflight': { mapsTo: 'POST /api/jobs/:id/preflight', who: 'desk', never: 'job.preflight', held: { kind: 'computer', by: AT },
    fields: ['jobId'], check: (a) => all({ jobId: id(a, 'jobId') }) },
  'job.run': { mapsTo: 'POST /api/jobs/:id/run', who: 'desk', never: 'job.run', held: { kind: 'computer', by: AT },
    fields: ['jobId', 'runId'], check: (a) => all({ jobId: id(a, 'jobId'), runId: id(a, 'runId') }) },
  'state.read': { mapsTo: 'GET /api/state, with GET /api/seen\'s map as seen; pushed again when seen changes', fields: [], check: () => ({ ok: true, value: {} }) },
  'session.read': { held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'GET /api/sessions/:id, a page at a time',
    fields: ['sessionId', 'last', 'before', 'limit', 'page'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), page: checkPage(a) }),
  },
  'session.checkTurn': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel.
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'worker liveness and reconciliation of abandoned turns', who: 'desk', fields: ['sessionId', 'stopActivityAt'],
    check: a => all({ sessionId: id(a, 'sessionId'), stopActivityAt: optional(a, 'stopActivityAt', (v, k) => Number.isSafeInteger(v[k]) && Number(v[k]) > 0 ? { ok: true, value: v[k] as number } : fail('stopActivityAt must be a timestamp.')) }),
  },
  'session.lessonFacts': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel.
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'agent_learn naming a session (runtime.ts lessonFactsHere)', who: 'desk', fields: ['sessionId'],
    check: (a) => all({ sessionId: id(a, 'sessionId') }),
  },
  'session.statusHere': {
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'session_status naming a session another computer runs (delegation.ts statusHere)', who: 'desk', fields: ['sessionId'],
    check: (a) => all({ sessionId: id(a, 'sessionId') }),
  },
  'session.branch': {
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'the finished work of a followup’s run, brought together (followups/branch-state.ts branchStateHere)', who: 'desk', fields: ['sessionId', 'push'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), push: optional(a, 'push', flag) }),
  },
  'session.watch': { notHeld: 'a subscription, not an operation: the computer that runs the session pushes its live patches straight to the watching device by that device\'s id, so the device asks that computer itself (the session\'s runsOn in the account state); a forwarded watch would subscribe the forwarding computer instead', mapsTo: 'the watch message and live patches', fields: ['sessionId'], check: (a) => all({ sessionId: id(a, 'sessionId') }) },
  'session.unwatch': { notHeld: 'a subscription, not an operation: the computer that runs the session pushes its live patches straight to the watching device by that device\'s id, so the device asks that computer itself (the session\'s runsOn in the account state); a forwarded watch would subscribe the forwarding computer instead', mapsTo: 'the unwatch message', fields: ['sessionId'], check: (a) => all({ sessionId: id(a, 'sessionId') }) },
  'session.attach': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel.
    held: { kind: 'computer', by: AT },
    mapsTo: 'POST /api/attachments/drafts/:draftId (photos only, never a path)',
    fields: ['draftId', 'name', 'mediaType', 'data'],
    check: (a) =>
      all({
        draftId: id(a, 'draftId'),
        name: text(200)(a, 'name'),
        mediaType: typeof a.mediaType === 'string' && /^image\/[a-z0-9.+-]{1,40}$/.test(a.mediaType) ? { ok: true, value: a.mediaType } : fail('Only photos can be sent from a phone: mediaType must be image/….'),
        data: typeof a.data === 'string' && a.data.length > 0 && a.data.length <= PHOTO_MAX_BASE64 && /^[A-Za-z0-9+/]*={0,2}$/.test(a.data) ? { ok: true, value: a.data } : fail('data must be the photo in base64, at most 20 MB.'),
      }),
  },
  'session.reply': {
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/sessions/:id/reply (the model, effort, fast mode and mode from a desktop only, never Bypass)',
    fields: ['sessionId', 'text', 'draftId', 'attachments', 'model', 'permission', 'effort', 'fast', 'agent', 'confirmUsage', 'relay', 'relayId'],
    check: (a) => {
      if (a.permission === 'bypass') return fail(BYPASS_FROM_ELSEWHERE);
      const f = files(a);
      return all({
        sessionId: id(a, 'sessionId'),
        text: text(MESSAGE_MAX, f.ok && f.value.attachments !== undefined)(a, 'text'),
        ...spread(f),
        model: optional(a, 'model', modelId),
        permission: optional(a, 'permission', (b, field) => (isPermissionLevel(b[field]) ? { ok: true as const, value: b[field] as PermissionLevel } : fail(`${field} must be a mode: ask, auto, edits, plan or readonly.`))),
        effort: optional(a, 'effort', (b, field) => (typeof b[field] === 'string' && EFFORT.test(b[field] as string) ? { ok: true, value: b[field] as string } : fail(`${field} must be a level name such as low, medium or high, or empty for the default.`))),
        fast: optional(a, 'fast', flag),
        agent: optional(a, 'agent', oneOf(SELECTABLE_AGENTS)),
        confirmUsage: optional(a, 'confirmUsage', flag),
        relay: optional(a, 'relay', flag),
        relayId: optional(a, 'relayId', id),
      });
    },
  },
  'session.answer': {
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/sessions/:id/answer',
    fields: ['sessionId', 'requestId', 'optionId', 'text', 'answers', 'confirmed', 'cancelled'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), requestId: id(a, 'requestId'), optionId: optional(a, 'optionId', id), text: optional(a, 'text', text(2000, true)), answers: answers(a), confirmed: optional(a, 'confirmed', flag), cancelled: optional(a, 'cancelled', flag) }),
  },
  'session.stop': {
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/sessions/:id/stop; with by and reason (a desktop only), stop_session\'s own stop (Delegation.stopFor)',
    fields: ['sessionId', 'by', 'reason'],
    check: (a) => {
      if ((a.by === undefined) !== (a.reason === undefined)) return fail('by and reason go together: who stopped it and why.');
      const by = a.by === undefined ? { ok: true as const, value: undefined } : sessionRef(a.by);
      return all({ sessionId: id(a, 'sessionId'), by, reason: optional(a, 'reason', text(STOP_REASON_MAX)) });
    },
  },
  'session.archive': {
    notHeld: 'account field: an archive is the account arrangement (s|<id>|archived), written where it is asked and carried out by the computer that runs it when it next reads the account',
    mapsTo: 'POST /api/archive (kind session)',
    fields: ['sessionId', 'archived', 'skipScript', 'receipt', 'exactRestore'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), archived: flag(a, 'archived'), skipScript: optional(a, 'skipScript', flag), receipt: optional(a, 'receipt', flag), exactRestore: optional(a, 'exactRestore', flag) }),
  },
  'session.restoreBy': {
    // Workstreams, groups and session actions (Matt, 2026-12-20): carried only by the funnel, to the computer that holds it.
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'restore_session naming a session the account has no head of (SessionControls.restoreFor)', who: 'desk',
    fields: ['sessionId', 'by', 'reason'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), by: sessionRef(a.by), reason: optional(a, 'reason', text(CONTROL_REASON_MAX)) }),
  },

  // Matt, 2026-11-24: "Within the context stuff, there should be a button to trigger compacting the convo"
  // (kestrel-connect.md, "The context window, and Compact"). The same call the window's button makes.
  'session.compact': {
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/sessions/:id/compact; with by (a desktop only), compact_session\'s own (SessionControls.compactFor)',
    fields: ['sessionId', 'by'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), by: a.by === undefined ? { ok: true as const, value: undefined } : sessionRef(a.by) }),
  },
  // Matt, 2026-11-24: "add the ability for the phone to start a new session on any worker" (A8, stage 6).
  'project.stash': {
    mapsTo: 'POST /api/start-base/stash on the selected computer',
    who: 'desk',
    held: COMPUTER,
    fields: ['projectId', 'folderId', 'revision'],
    check: (a) => all({ projectId: id(a, 'projectId'), folderId: id(a, 'folderId'), revision: id(a, 'revision') }),
  },
  'session.start': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel.
    held: { kind: 'computer', by: AT },
    mapsTo: 'POST /api/sessions (A8: this computer\'s switch, never Bypass)',
    // `userSaid`: the user's own words a session started by another session is given (shared/user-said.ts, issue 145);
    // with it, the draft's pictures are theirs, in order, not the first message's.
    fields: ['projectId', 'folderId', 'presetId', 'agent', 'model', 'modelPicked', 'effort', 'fast', 'mode', 'text', 'draftId', 'attachments', 'startId', 'base', 'localWork', 'link', 'from', 'fromBase', 'role', 'namedModel', 'namedEffort', 'title', 'userSaid', 'timeoutMinutes'],
    check: (a) => {
      if (a.mode === 'bypass') return fail(BYPASS_FROM_ELSEWHERE);
      if (a.presetId !== undefined && (a.agent !== undefined || a.model !== undefined)) return fail('Give a preset or an agent, not both.');
      if (a.model !== undefined && a.agent === undefined) return fail('Say which agent the model is for.');
      if (a.modelPicked !== undefined && a.model === undefined) return fail('modelPicked goes with model: it says the user picked that one.');
      if ((a.effort !== undefined || a.fast !== undefined) && a.model === undefined) return fail('effort and fast go with model: a preset has its own.');
      if (a.link !== undefined && a.startId === undefined) return fail('A start that carries a link needs startId.');
      // A spawn on another computer carries a role and a title without a link; a branch and commit go only with one.
      if (a.from !== undefined && a.link === undefined) return fail('from goes with link: it is a delegated start\'s.');
      if (a.fromBase !== undefined && (a.link === undefined || a.from !== undefined)) return fail('fromBase goes with link, and without from: it says where a delegated start begins.');
      if ((a.namedModel !== undefined || a.namedEffort !== undefined) && (a.startId === undefined || a.presetId !== undefined || a.model !== undefined)) return fail('namedModel and namedEffort go with startId, and without presetId or model: they are a start by another session\'s.');
      if (a.role !== undefined && a.presetId !== undefined && a.link === undefined) return fail('A role with an explicit preset needs a delegation link.');
      if (a.userSaid !== undefined && a.startId === undefined) return fail('userSaid goes with startId: it is a start by another session\'s.');
      const said = a.userSaid === undefined ? undefined : checkWireSaid(a.userSaid);
      if (said === null) return fail('userSaid must be the user\'s words as Kestrel sends them.');
      const f = files(a);
      return all({
        localWork: optional(a, 'localWork', checkedLocalWork),
        link: optional(a, 'link', elsewhereLink),
        from: optional(a, 'from', elsewhereFrom),
        // From the base branch of the folder it starts in, as the receiving computer finds it.
        fromBase: optional(a, 'fromBase', flag),
        // By id: a built-in role, or one the user added, which every computer of the account holds the same (shared/account-agents.ts).
        role: optional(a, 'role', id),
        namedModel: optional(a, 'namedModel', modelId),
        namedEffort: optional(a, 'namedEffort', text(40)),
        title: optional(a, 'title', text(200)),
        projectId: optional(a, 'projectId', id),
        folderId: optional(a, 'folderId', id),
        presetId: optional(a, 'presetId', id),
        agent: optional(a, 'agent', oneOf(SELECTABLE_AGENTS)),
        model: optional(a, 'model', modelId),
        // The user picked this model, so an empty id is Default and never the model saved there (delegation/session-start.ts).
        modelPicked: optional(a, 'modelPicked', flag),
        effort: optional(a, 'effort', text(40, true)),
        fast: optional(a, 'fast', flag),
        mode: optional(a, 'mode', oneOf(['ask', 'auto'] as const)),
        timeoutMinutes: optional(a, 'timeoutMinutes', (v, k) => validTimeoutMinutes(v[k]) ? { ok: true, value: Number(v[k]) } : fail(TIMEOUT_PROBLEM)),
        startId: optional(a, 'startId', givenSessionId),
        base: optional(a, 'base', branchName),
        text: text(MESSAGE_MAX, f.ok && f.value.attachments !== undefined)(a, 'text'),
        userSaid: { ok: true as const, value: said },
        ...spread(f),
      });
    },
  },
  'session.startChoices': { mapsTo: 'the New session box\'s choices and Settings → Workflow\'s switch', held: COMPUTER, fields: [], check: () => ({ ok: true, value: {} }) },
  // One account, one view (Matt, 2026-12-20): an address's signing secret is replaced or cleared from any computer, sealed to
  // the computer that holds the address's secrets (workflows/inputs/held-ops.ts). The value is never published or answered.
  'hook.signing': {
    mapsTo: 'PUT /api/factories/:id/hooks/:input { signing } on the computer that holds the address (workflows/inputs/hooks-service.ts)',
    who: 'desk',
    held: COMPUTER,
    fields: ['factoryId', 'inputId', 'signing'],
    check: (a) => all({ factoryId: id(a, 'factoryId'), inputId: id(a, 'inputId'), signing: a.signing === null ? { ok: true as const, value: null } : text(HOOK_SIGNING_MAX)(a, 'signing') }),
  },
  // One account, one view (Matt, 2026-12-20): a New session box aimed at another computer offers that computer's "/" commands.
  'agent.slashCommands': {
    mapsTo: 'GET /api/agents/:agent/slash-commands on the computer the New session box is aimed at (remote-starts/held-ops.ts)',
    held: COMPUTER,
    fields: ['agent', 'projectId', 'folderId'],
    check: (a) => all({ agent: oneOf(SELECTABLE_AGENTS)(a, 'agent'), projectId: optional(a, 'projectId', id), folderId: optional(a, 'folderId', id) }),
  },
  'session.seen': { notHeld: 'account field: read state is the account seen record, written where it is asked', mapsTo: 'POST /api/seen (the one seen map, pushed to every window)', fields: ['sessionId'], check: (a) => all({ sessionId: id(a, 'sessionId') }) },
  // Matt, 2026-11-29: "one account, one view": a phone pins and unpins as a window does, the same call, the same refusals.
  'pins.set': {
    mapsTo: 'POST /api/pins (Workspace.setPinned; the account\'s pins, pushed to every window and phone)',
    fields: ['kind', 'id', 'pinned'],
    check: (a) => all({ kind: oneOf(PIN_KINDS)(a, 'kind'), id: pinId(a, 'id'), pinned: flag(a, 'pinned') }),
  },
  // The Scope of Work (2026-12-17): the column's drag and drop (any distance), Remove, its Undo and the out-of-scope lines.
  'scope.move': { held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/scopes/:session/move (scopeAction; the account\'s scopes, pushed to every window and phone)',
    fields: ['sessionId', 'part', 'by'],
    check: (a) => (isMoveBy(a.by) ? all({ sessionId: id(a, 'sessionId'), part: id(a, 'part'), by: { ok: true, value: a.by } }) : fail(MOVE_BY_REFUSAL)),
  },
  'scope.remove': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/scopes/:session/remove (scopeAction; kept for Undo)', fields: ['sessionId', 'parts'], check: (a) => all({ sessionId: id(a, 'sessionId'), parts: scopeParts(a, 'parts') }) },
  'scope.restore': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/scopes/:session/restore (scopeAction; the Undo of a removal)', fields: ['sessionId', 'parts'], check: (a) => all({ sessionId: id(a, 'sessionId'), parts: scopeParts(a, 'parts') }) },
  'scope.outOfScope': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'PUT /api/scopes/:session/out-of-scope (scopeAction)', fields: ['sessionId', 'lines', 'rev'], check: (a) => all({ sessionId: id(a, 'sessionId'), lines: outOfScopeLines(a, 'lines'), rev: text(64)(a, 'rev') }) },
  'media.read': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/media/:name', fields: ['sessionId', 'name'], check: (a) => all({ sessionId: id(a, 'sessionId'), name: id(a, 'name') }) },
  'attachment.read': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/attachments/:id', fields: ['sessionId', 'attachmentId'], check: (a) => all({ sessionId: id(a, 'sessionId'), attachmentId: id(a, 'attachmentId') }) },
  // Matt, 2026-12-10: a phone opens what a card put in front of the user, named by the card, never by a path.
  'file.read': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'a file card\'s file (connect/card-files.ts), as the window opens it', fields: ['sessionId', 'messageId'], check: (a) => all({ sessionId: id(a, 'sessionId'), messageId: id(a, 'messageId') }) },
  'design.shotRead': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'a design card\'s screenshot (connect/card-files.ts), as the card draws it', fields: ['sessionId', 'suggestionId', 'index'], check: (a) => all({ sessionId: id(a, 'sessionId'), suggestionId: id(a, 'suggestionId'), index: shotIndex(a, 'index') }) },
  'design.approved': {
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'wake the session that started an approved design, from the computer that holds its card',
    who: 'desk', never: 'between-sessions',
    // `comments`: what the user approved the screens with (shared/design-review.ts, `approvalCommentsText`), for the builder.
    fields: ['sessionId', 'designerId', 'title', 'finalPass', 'comments'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), designerId: id(a, 'designerId'), title: text(200)(a, 'title'), finalPass: flag(a, 'finalPass'), comments: optional(a, 'comments', text(DESIGN_APPROVAL_COMMENTS_MAX)) }),
  },
  'review.post': { held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/sessions/:id/review-reply',
    fields: ['sessionId', 'cardId', 'verdict', 'summary', 'findings', 'withoutComment', 'close'],
    // The edits are passed on as they came: ReviewReplies.post checks them, for the desk and a phone alike.
    check: (a) => all({ sessionId: id(a, 'sessionId'), cardId: id(a, 'cardId'), verdict: { ok: true, value: a.verdict }, summary: { ok: true, value: a.summary }, findings: { ok: true, value: a.findings }, withoutComment: { ok: true, value: a.withoutComment }, close: optional(a, 'close', flag) }),
  },
  // A suggestion card is in the chat window, so a phone answers it as the desk does (Matt, 2026-11-22: "if it's
  // in the chat window, the phone can interact with it"). Each calls what the suggestion route calls, for
  // every kind alike; a kind's own refusals (Kestrel-only, nothing to undo) are the phone's too.
  'suggestion.answer': { held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/sessions/:id/suggestions/:sid/answer',
    fields: ['sessionId', 'suggestionId', 'button', 'picks', 'toggles', 'text', 'revision', 'answers', 'phone'],
    // Only the shape is checked here, as the route does (`isPicks`): what each name may be is the kind's to say, for the desk and a phone alike.
    check: (a) => all({ sessionId: id(a, 'sessionId'), suggestionId: id(a, 'suggestionId'), button: id(a, 'button'), picks: optional(a, 'picks', picks), toggles: optional(a, 'toggles', toggles), text: optional(a, 'text', text(DESIGN_NOTE_MAX)), revision: optional(a, 'revision', text(100)), answers: optional(a, 'answers', cardAnswers), phone: optional(a, 'phone', flag) }),
  },
  'suggestion.dismiss': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/suggestions/:sid/dismiss', fields: ['sessionId', 'suggestionId'], check: (a) => all({ sessionId: id(a, 'sessionId'), suggestionId: id(a, 'suggestionId') }) },
  'suggestion.undo': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/suggestions/:sid/undo', fields: ['sessionId', 'suggestionId'], check: (a) => all({ sessionId: id(a, 'sessionId'), suggestionId: id(a, 'suggestionId') }) },
  // Toggle the incoming review session’s watch from a connected device.
  'review.watch': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/review-autopilot', fields: ['sessionId', 'on', 'cardId', 'autoApprove'], check: (a) => all({ sessionId: id(a, 'sessionId'), on: flag(a, 'on'), cardId: optional(a, 'cardId', id), autoApprove: optional(a, 'autoApprove', flag) }) },
  // Matt, 2026-11-24 (pr-autopilot.md section 4): the request pill's Autopilot entry, as the desk has it.
  // 2026-11-27: and Watch the target branch's pipeline after merging (pr-autopilot.md, "Watching the target branch's pipeline").
  'autopilot.set': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/autopilot', fields: ['sessionId', 'on', 'merge', 'watch'], check: (a) => all({ sessionId: id(a, 'sessionId'), on: flag(a, 'on'), merge: optional(a, 'merge', flag), watch: optional(a, 'watch', flag) }) },
  // Matt, 2026-11-24: "please add the code review and tickets pages" (kestrel-connect.md, "The Code reviews and
  // Tickets pages on a phone"). Reads only: no action on a request or a ticket is on the list yet.
  'reviews.read': { mapsTo: 'the review-requests push (ReviewRequestStore.view)', fields: [], check: () => ({ ok: true, value: {} }) },
  'tickets.read': { mapsTo: 'the tickets push (TicketStore.view)', fields: [], check: () => ({ ok: true, value: {} }) },
  // Matt, 2026-11-24, on the pages' actions: "1. Yep, it's the same seen 2. Yes, agree 3. Yes, agree 4. Also agree
  // 5. Let's allow it to start a review / work a ticket." Each is the desk's button: the same call, the same refusals.
  // The two starts are A8's first use: this computer's switch, and never Bypass (kestrel-connect.md, "Actions").
  'reviews.seen': { mapsTo: 'PUT /api/review-requests/seen', fields: ['keys', 'seen'], check: (a) => all({ keys: recordKeys(a, 'keys'), seen: flag(a, 'seen') }) },
  'reviews.dismiss': { mapsTo: 'PUT /api/review-requests/dismissed', fields: ['keys', 'dismissed'], check: (a) => all({ keys: recordKeys(a, 'keys'), dismissed: flag(a, 'dismissed') }) },
  'reviews.start': {
    // Asked of the computer that takes the review (remote-starts/held-ops.ts): a phone's or desk's Start review there,
    // or a session's start_review for a project only that computer holds. Carried only by the funnel.
    held: { kind: 'computer', by: AT },
    mapsTo: 'POST /api/review-requests/start (A8)',
    fields: ['key', 'pullRequest', 'autoPermissions'],
    check: (a) => (a.key === undefined) === (a.pullRequest === undefined)
      ? fail('Name the review: its key, or the pull request\'s link (one of the two).')
      : all({ key: optional(a, 'key', recordKey), pullRequest: optional(a, 'pullRequest', text(REQUEST_LINK_MAX)), autoPermissions: optional(a, 'autoPermissions', flag) }),
  },
  'tickets.seen': { mapsTo: 'PUT /api/tickets/seen', fields: ['keys', 'seen'], check: (a) => all({ keys: recordKeys(a, 'keys'), seen: flag(a, 'seen') }) },
  'tickets.dismiss': { mapsTo: 'PUT /api/tickets/dismissed', fields: ['keys', 'dismissed'], check: (a) => all({ keys: recordKeys(a, 'keys'), dismissed: flag(a, 'dismissed') }) },
  'tickets.statuses': { mapsTo: 'GET /api/tickets/statuses', fields: ['key'], check: (a) => all({ key: recordKey(a, 'key') }) },
  'tickets.move': { mapsTo: 'POST /api/tickets/move (moveTicket)', fields: ['key', 'to'], check: (a) => all({ key: recordKey(a, 'key'), to: text(200)(a, 'to') }) },
  'tickets.comment': { mapsTo: 'POST /api/tickets/comment (commentOnTicket)', fields: ['key', 'body'], check: (a) => all({ key: recordKey(a, 'key'), body: text(MESSAGE_MAX)(a, 'body') }) },
  'tickets.detail': { mapsTo: 'POST /api/tickets/read', fields: ['key'], check: (a) => all({ key: recordKey(a, 'key') }) },
  'tickets.work': { mapsTo: 'POST /api/tickets/work (A8)', fields: ['key'], check: (a) => all({ key: recordKey(a, 'key') }) },
  // The day's desk changes on the phone (2026-11-24; kestrel-connect.md, "What a phone gets of the desk's changes").
  'pullRequests.read': { mapsTo: 'the pull-requests push (PullRequestStore.all) and Settings → Git’s choices (connect/held-ops.ts)', held: COMPUTER, fields: [], check: () => ({ ok: true, value: {} }) },
  // A finding and the review-end card are in the chat window (Matt, 2026-11-22: "if it's in the chat window, the phone
  // can interact with it"); their buttons are routes of their own, so each op calls what its route calls.
  'findings.act': { held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/sessions/:id/findings',
    fields: ['sessionId', 'cardId', 'findingId', 'findingIds', 'action', 'text', 'answers', 'comments'],
    check: (a) => {
      const checked = all({ sessionId: id(a, 'sessionId'), cardId: id(a, 'cardId'), comments: optional(a, 'comments', findingTextById), answers: optional(a, 'answers', findingTextById), findingId: optional(a, 'findingId', id), findingIds: optional(a, 'findingIds', ids(FINDING_IDS_MAX)), action: oneOf(FINDING_ACTIONS)(a, 'action'), text: optional(a, 'text', text(ANSWER_MAX, true)) });
      const problem = checked.ok ? findingTargetsProblem(checked.value.action as FindingAction, checked.value.findingId, checked.value.findingIds, checked.value.answers, checked.value.comments) : null;
      return problem ? fail(problem) : checked;
    },
  },
  'reviewEnd.act': { held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/sessions/:id/review-end',
    fields: ['sessionId', 'cardId', 'action', 'findingIds'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), cardId: id(a, 'cardId'), action: oneOf(REVIEW_END_ACTIONS)(a, 'action'), findingIds: optional(a, 'findingIds', ids(FINDING_IDS_MAX)) }),
  },
  // Copying a set-up step's values (onboarding.md section 19): desk to desk, on a click there and Allow here.
  'setup.values': { mapsTo: 'the request card on Set up this computer and Connections (setup-values/requests.ts)', who: 'desk', never: 'setup', held: COMPUTER, fields: ['requestId', 'line', 'names'], check: (a) => all({ requestId: id(a, 'requestId'), line: setupLine(a, 'line'), names: valueNames(a, 'names') }) },
  'setup.values.withdraw': { mapsTo: 'the request card goes (setup-values/requests.ts)', who: 'desk', never: 'setup', held: COMPUTER, fields: ['requestId'], check: (a) => all({ requestId: id(a, 'requestId') }) },
  'vault.poll': { mapsTo: 'account Vault inventory and edits', who: 'desk', never: 'setup', fields: ['inventory', 'id', 'revision', 'access', 'projects', 'agentAccess', 'edit', 'rotate', 'remove'], check: (a) => {
    const parsed = vaultPoll.safeParse(a);
    return parsed.success ? { ok: true, value: parsed.data } : fail('The Vault request is invalid.');
  } },
  // A session on another computer drawn as one here (Matt, 2026-11-27; account-sessions.md, "A session on another
  // computer drawn as one here, as built"). Desk only: a phone gets none of these. Each calls the route's own function
  // there (session-routes.ts), with that computer's checks; a file is confined to the session's folder by the same code.
  'session.snapshot': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'the watch message\'s snapshot (runtime.snapshot), less the conversation', who: 'desk', fields: ['sessionId'], check: (a) => all({ sessionId: id(a, 'sessionId') }) },
  'session.details': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/{git,change-counts,repository,usage,pull-requests}', who: 'desk', fields: ['sessionId', 'section', 'refresh'], check: (a) => all({ sessionId: id(a, 'sessionId'), section: oneOf(SESSION_SECTIONS)(a, 'section'), refresh: optional(a, 'refresh', flag) }) },
  'session.context': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/context', who: 'desk', fields: ['sessionId'], check: (a) => all({ sessionId: id(a, 'sessionId') }) },
  'session.files': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/files', who: 'desk', never: 'files', fields: ['sessionId', 'path', 'folder'], check: (a) => all({ sessionId: id(a, 'sessionId'), path: path(a, 'path'), folder: optional(a, 'folder', id) }) },
  'session.file': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/file', who: 'desk', never: 'files', fields: ['sessionId', 'path', 'folder'], check: (a) => all({ sessionId: id(a, 'sessionId'), path: path(a, 'path'), folder: optional(a, 'folder', id) }) },
  'session.document': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/document', who: 'desk', never: 'files', fields: ['sessionId', 'path'], check: (a) => all({ sessionId: id(a, 'sessionId'), path: path(a, 'path') }) },
  'session.documentPlace': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/document-place', who: 'desk', never: 'files', fields: ['sessionId', 'path'], check: (a) => all({ sessionId: id(a, 'sessionId'), path: path(a, 'path') }) },
  'session.raw': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/raw', who: 'desk', never: 'files', fields: ['sessionId', 'path'], check: (a) => all({ sessionId: id(a, 'sessionId'), path: path(a, 'path') }) },
  'session.fileCopy': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/file-copy', who: 'desk', never: 'files', fields: ['sessionId', 'path'], check: (a) => all({ sessionId: id(a, 'sessionId'), path: path(a, 'path') }) },
  'session.attachFile': {
    held: { kind: 'computer', by: AT },
    mapsTo: 'POST /api/attachments/drafts/:draftId (any file the message box takes, from a desktop)',
    who: 'desk',
    never: 'files',
    fields: ['draftId', 'name', 'mediaType', 'data'],
    check: (a) => all({ draftId: id(a, 'draftId'), name: text(200)(a, 'name'), mediaType: typeof a.mediaType === 'string' && /^[a-z]{1,20}\/[A-Za-z0-9.+-]{1,100}$/.test(a.mediaType) ? { ok: true, value: a.mediaType } : fail('mediaType must be a media type such as text/plain.'), data: fileData(a, 'data') }),
  },
  'workstream.setStatus': { held: { kind: 'workstream', by: 'workstreamId' }, mapsTo: 'PATCH /api/workstreams/:id', who: 'desk', fields: ['workstreamId', 'status'], check: (a) => all({ workstreamId: id(a, 'workstreamId'), status: oneOf(['active', 'complete'] as const)(a, 'status') }) },
  'session.rename': { notHeld: 'account field: the title set for it is the account arrangement (s|<id>|title), written where it is asked and taken by the computer that runs it', mapsTo: 'PATCH /api/sessions/:id', who: 'desk', never: 'session.rename', fields: ['sessionId', 'title'], check: (a) => all({ sessionId: id(a, 'sessionId'), title: text(200)(a, 'title') }) },
  'session.delete': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'DELETE /api/sessions/:id', who: 'desk', fields: ['sessionId'], check: (a) => all({ sessionId: id(a, 'sessionId') }) },
  // Matt, 2026-11-29: "one account, one view": a phone arranges as the sidebar's session menu does in one click, tagging
  // and moving into a group, the same calls and refusals. Renaming stays at a computer (`NEVER_REMOTE['session.rename']`).
  'session.tag': { notHeld: 'account field: tags are the account arrangement (s|<id>|tags), written where they are asked', mapsTo: 'POST /api/sessions/:id/tags, DELETE /api/sessions/:id/tags/:tag', fields: ['sessionId', 'tag', 'on'], check: (a) => all({ sessionId: id(a, 'sessionId'), tag: text(200)(a, 'tag'), on: flag(a, 'on') }) },
  'session.group': { notHeld: 'account field: its group is the account arrangement (s|<id>|group), written where it is asked', mapsTo: 'POST /api/sessions/:id/move (Workspace.moveSession: with the sessions under it in the same group)', fields: ['sessionId', 'groupId'], check: (a) => all({ sessionId: id(a, 'sessionId'), groupId: a.groupId === null ? { ok: true, value: null } : id(a, 'groupId') }) },
  'session.role': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/role', who: 'desk', fields: ['sessionId', 'role', 'brief'], check: (a) => all({ sessionId: id(a, 'sessionId'), role: oneOf(['design', 'build'] as const)(a, 'role'), brief: optional(a, 'brief', text(MESSAGE_MAX, true)) }) },
  // 2026-12-10: the pull request workflow card is in the chat window, so a phone answers it as the desk does, through
  // the route's own function (connect/desk-session.ts). Merging stays at a computer.
  'pr.cancelWorkflow': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/pr-workflow (cancel)', fields: ['sessionId', 'workflowId'], check: (a) => all({ sessionId: id(a, 'sessionId'), workflowId: id(a, 'workflowId') }) },
  'pr.startWorkflow': {
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/sessions/:id/pr-workflow (start)',
    fields: ['sessionId', 'number', 'workflow', 'remember', 'rememberWorkflow', 'workflowId'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), number: optional(a, 'number', requestNumber), workflow: prWorkflow(a, 'workflow'), remember: optional(a, 'remember', workflowRemember), rememberWorkflow: optional(a, 'rememberWorkflow', flag), workflowId: optional(a, 'workflowId', id) }),
  },
  'pr.resumeWorkflow': {
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/sessions/:id/pr-workflow (resume)',
    fields: ['sessionId', 'index', 'number', 'workflowId'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), index: stepIndex(a, 'index'), number: optional(a, 'number', requestNumber), workflowId: optional(a, 'workflowId', id) }),
  },
  'pr.skipCheck': {
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/sessions/:id/pr-workflow (skipCheck: the commit and the check the card asked about, once)',
    fields: ['sessionId', 'workflowId', 'check', 'commit'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), workflowId: id(a, 'workflowId'), check: text(200)(a, 'check'), commit: text(64)(a, 'commit') }),
  },
  'pr.skipWorkflow': {
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'POST /api/sessions/:id/pr-workflow (skip true, or false to restore the offer)',
    fields: ['sessionId', 'skip', 'number', 'workflowId'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), skip: flag(a, 'skip'), number: optional(a, 'number', requestNumber), workflowId: optional(a, 'workflowId', id) }),
  },
  'session.complete': {
    notHeld: 'account field: marked complete is the account arrangement (s|<id>|complete), written where it is asked',
    mapsTo: 'POST /api/sessions/:id/completion (completeSession: with the sessions under it, unpinning by Settings → Workflow; with only, the Undo)',
    fields: ['sessionId', 'complete', 'only', 'requestId'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), complete: flag(a, 'complete'), only: optional(a, 'only', ids(KEYS_MAX)), requestId: optional(a, 'requestId', (b, f) => (typeof b[f] === 'string' && COMPLETION_REQUEST.test(b[f] as string) ? { ok: true, value: b[f] as string } : fail(`${f} must be letters, digits, - and _, at most 80.`))) }),
  },
  'session.stopReview': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/review/stop', who: 'desk', fields: ['sessionId', 'reviewerId'], check: (a) => all({ sessionId: id(a, 'sessionId'), reviewerId: id(a, 'reviewerId') }) },
  'session.reviewOf': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/review', who: 'desk', fields: ['sessionId'], check: (a) => all({ sessionId: id(a, 'sessionId') }) },
  'session.review': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/review', who: 'desk', fields: ['sessionId', 'comment'], check: (a) => all({ sessionId: id(a, 'sessionId'), comment: optional(a, 'comment', flag) }) },
  'session.fork': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/fork', who: 'desk', fields: ['sessionId', 'turn'], check: (a) => all({ sessionId: id(a, 'sessionId'), turn: optional(a, 'turn', id) }) },
  'session.aside': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/asides', who: 'desk', never: 'aside', fields: ['sessionId', 'at', 'key', 'subject', 'agent'],
    check: (a) => {
      const subject = checkSubject(a.subject);
      if ('problem' in subject) return fail(subject.problem);
      return all({ sessionId: id(a, 'sessionId'), at: text(200)(a, 'at'), key: optional(a, 'key', text(ASIDE_KEY_MAX)), subject: { ok: true, value: subject.subject ?? undefined }, agent: optional(a, 'agent', oneOf(SELECTABLE_AGENTS)) });
    } },
  'session.followup': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/followup/:turn', who: 'desk', fields: ['sessionId', 'turn'], check: (a) => all({ sessionId: id(a, 'sessionId'), turn: id(a, 'turn') }) },
  // Matt, 2026-12-23: what the chat window does to a followup, a phone does too; the same writes, the same refusals.
  'session.followupItem': {
    notHeld: 'account book: a followup is the account\'s own record, written where it is asked and carried to every computer by its sync (followups/book.ts)',
    mapsTo: 'PATCH /api/sessions/:id/followup/:turn (choose an option, check, uncheck, add, edit and remove items)',
    fields: ['sessionId', 'turn', ...CHOOSE_FIELDS, ...CHECK_FIELDS, ...EDIT_FIELDS],
    check: (a) => {
      const change = followupChange(a);
      return change.ok ? all({ sessionId: id(a, 'sessionId'), turn: id(a, 'turn'), ...spread(change) }) : change;
    },
  },
  'followups.run': {
    held: { kind: 'followup', by: 'id' },
    mapsTo: 'POST /api/followups/run (FollowupRuns.start; a new start from another device by that computer\'s switch, never Bypass)',
    fields: ['id', 'machine', 'phone', 'instructions'],
    check: (a) => all({ id: text(FOLLOWUP_ID_MAX)(a, 'id'), machine: a.machine === null ? { ok: true, value: null } : optional(a, 'machine', id), phone: optional(a, 'phone', flag), instructions: optional(a, 'instructions', text(RUN_INSTRUCTIONS_MAX)) }),
  },
  'followups.runOn': {
    held: COMPUTER,
    mapsTo: 'POST /api/followups/run { on } (FollowupRuns.start on the computer chosen for the orchestrator, by its switch, never Bypass)',
    who: 'desk',
    fields: ['id', 'instructions'],
    check: (a) => all({ id: text(FOLLOWUP_ID_MAX)(a, 'id'), instructions: optional(a, 'instructions', text(RUN_INSTRUCTIONS_MAX)) }),
  },
  'followups.plan': {
    held: { kind: 'followup', by: 'id' },
    mapsTo: 'POST /api/followups/plan (FollowupPlans.ask; what starts work by that computer\'s switch, never Bypass)',
    who: 'desk',
    fields: ['id', 'change'],
    check: (a) => {
      const change = record(a, 'change');
      if (change.ok && new TextEncoder().encode(JSON.stringify(change.value)).length > FOLLOWUP_CHANGE_MAX_BYTES) return fail(`A change to a plan is at most ${FOLLOWUP_CHANGE_MAX_BYTES / 1024} KB.`);
      return all({ id: text(FOLLOWUP_ID_MAX)(a, 'id'), change });
    },
  },
  'followups.undoCompletion': {
    notHeld: 'account book: a followup is the account\'s own record, written where it is asked and carried to every computer by its sync (followups/book.ts)',
    mapsTo: 'POST /api/followups/undo-completion (FollowupRuns.undo)',
    fields: ['id', 'token'],
    check: (a) => all({ id: text(FOLLOWUP_ID_MAX)(a, 'id'), token: id(a, 'token') }),
  },
  // Matt, 2026-12-23: a phone sends or takes back the message waiting above its reply box, as the window does.
  'queue.send': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/queue/send', fields: ['sessionId'], check: (a) => all({ sessionId: id(a, 'sessionId') }) },
  'queue.remove': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'DELETE /api/sessions/:id/queue/:messageId', fields: ['sessionId', 'messageId'], check: (a) => all({ sessionId: id(a, 'sessionId'), messageId: id(a, 'messageId') }) },
  'background.stop': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/background-tasks/:taskId/stop', who: 'desk', fields: ['sessionId', 'taskId'], check: (a) => all({ sessionId: id(a, 'sessionId'), taskId: id(a, 'taskId') }) },
  'command.output': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/commands/:commandId/output', who: 'desk', fields: ['sessionId', 'commandId'], check: (a) => all({ sessionId: id(a, 'sessionId'), commandId: id(a, 'commandId') }) },
  'command.retry': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/commands/:commandId/retry', who: 'desk', fields: ['sessionId', 'commandId'], check: (a) => all({ sessionId: id(a, 'sessionId'), commandId: id(a, 'commandId') }) },
  'command.stop': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/commands/:commandId/stop', who: 'desk', fields: ['sessionId', 'commandId'], check: (a) => all({ sessionId: id(a, 'sessionId'), commandId: id(a, 'commandId') }) },
  'pr.prepare': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/pr-prepare', who: 'desk', fields: ['sessionId', 'generated'], check: (a) => all({ sessionId: id(a, 'sessionId'), generated: flag(a, 'generated') }) },
  // The form is passed on as it came: validatePRForm checks it there, for a desktop as for the window.
  'pr.create': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/pr-create', who: 'desk', fields: ['sessionId', 'title', 'body', 'base', 'draft', 'autopilot'], check: (a) => all({ sessionId: id(a, 'sessionId'), title: asIs(a, 'title'), body: asIs(a, 'body'), base: asIs(a, 'base'), draft: asIs(a, 'draft'), autopilot: asIs(a, 'autopilot') }) },
  'pr.mergePreview': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/pr-merge-preview', who: 'desk', fields: ['sessionId', 'number'], check: (a) => all({ sessionId: id(a, 'sessionId'), number: requestNumber(a, 'number') }) },
  'pr.merge': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/pr-merge', who: 'desk', fields: ['sessionId', 'number', 'sha', 'base', 'method'], check: (a) => all({ sessionId: id(a, 'sessionId'), number: requestNumber(a, 'number'), sha: typeof a.sha === 'string' && /^[a-f0-9]{40,64}$/i.test(a.sha) ? { ok: true, value: a.sha } : fail('sha must be the commit the preview showed.'), base: text(300)(a, 'base'), method: text(40)(a, 'method') }) },
  // Matt, 2026-11-28 (worker-nodes.md 4.2): the one operation this section adds. Carried out by the node's updater
  // (node-update/updater.ts); refused on a computer that is not a node.
  'node.update': { mapsTo: 'the node page\'s Update now (node-update/updater.ts)', who: 'desk', never: 'node.update', held: COMPUTER, fields: [], check: () => ({ ok: true, value: {} }) },
  // Matt, 2026-11-28 (worker-nodes.md section 10, "The closed list"): a node's settings and its Restart, from its page on
  // another computer. Carried out by node-settings/service.ts; refused on a computer that is not a node.
  'node.settings.set': {
    mapsTo: 'the computer page’s settings (node-settings/service.ts), one key of NODE_SETTINGS',
    who: 'desk',
    never: 'node.settings',
    held: COMPUTER,
    fields: ['key', 'value'],
    check: (a) => {
      const refusal = nodeSettingRefusal(a.key, a.value);
      return refusal ? fail(refusal) : { ok: true, value: { key: a.key, value: a.value } };
    },
  },
  'node.restart': { mapsTo: 'the node page\'s Restart (node-settings/service.ts)', who: 'desk', never: 'node.restart', held: COMPUTER, fields: [], check: () => ({ ok: true, value: {} }) },
  // Matt, 2026-12-11 (worker-nodes.md 18.3): any computer's settings and its worktrees, from Settings with it picked.
  'computer.settings.set': {
    mapsTo: 'Settings with this computer picked (node-settings/service.ts setComputer), one key of COMPUTER_SETTINGS',
    who: 'desk',
    never: 'computer.settings',
    held: COMPUTER,
    fields: ['key', 'value'],
    check: (a) => {
      const refusal = computerSettingRefusal(a.key, a.value);
      return refusal ? fail(refusal) : { ok: true, value: { key: a.key as ComputerSettingKey, value: a.value } };
    },
  },
  'computer.worktrees.remove': {
    mapsTo: 'Settings → Storage\'s Remove with this computer picked (node-settings/service.ts removeWorktrees)',
    who: 'desk',
    never: 'computer.worktrees',
    held: COMPUTER,
    fields: ['sessionIds'],
    check: (a) => (Array.isArray(a.sessionIds) && a.sessionIds.length > 0 && a.sessionIds.length <= PUBLISHED_WORKTREES_MAX && a.sessionIds.every((x) => typeof x === 'string' && x.length > 0 && x.length < 200) ? { ok: true, value: { sessionIds: a.sessionIds as string[] } } : fail(`sessionIds must be 1 to ${PUBLISHED_WORKTREES_MAX} session ids.`)),
  },
  // One account, one view (Matt, 2026-12-20): a computer's MCP servers, listed and edited from any desktop of the account.
  // No secret value travels: a secret is bound to a Vault item by id, which that computer resolves itself.
  'mcp.list': { mapsTo: 'GET /api/mcp-servers on the picked computer (mcp-servers/held-ops.ts)', who: 'desk', never: 'settings', held: COMPUTER, fields: [], check: () => ({ ok: true, value: {} }) },
  'mcp.save': {
    mapsTo: 'POST and PUT /api/mcp-servers on the picked computer (mcp-servers/held-ops.ts)',
    who: 'desk',
    never: 'settings',
    held: COMPUTER,
    fields: ['name', 'server'],
    check: (a) => {
      const name = a.name === null ? { ok: true as const, value: null } : mcpName(a, 'name');
      if (!name.ok) return name;
      if (typeof a.server !== 'object' || a.server === null || Array.isArray(a.server)) return fail('server must be the server as Settings sends it.');
      const sized = (() => { try { return JSON.stringify(a.server).length <= MCP_SERVER_MAX; } catch { return false; } })();
      if (!sized) return fail(`A server is at most ${MCP_SERVER_MAX} characters.`);
      // Rebuilt from its known fields: what is sent, and what the holder carries out, is this and nothing else.
      const built = remoteServerOf(a.server as Record<string, unknown>);
      return built.ok ? { ok: true, value: { name: name.value, server: built.server } } : fail(built.reason);
    },
  },
  'mcp.remove': { mapsTo: 'DELETE /api/mcp-servers/:name on the picked computer (mcp-servers/held-ops.ts)', who: 'desk', never: 'settings', held: COMPUTER, fields: ['name'], check: (a) => all({ name: mcpName(a, 'name') }) },
  'mcp.test': { mapsTo: 'POST /api/mcp-servers/:name/test on the picked computer (mcp-servers/held-ops.ts)', who: 'desk', never: 'settings', held: COMPUTER, fields: ['name'], check: (a) => all({ name: mcpName(a, 'name') }) },
  'mcp.status': {
    mapsTo: 'GET /api/mcp-servers/status for the picked computer (mcp-servers/held-ops.ts)', who: 'desk', never: 'settings', held: COMPUTER, fields: ['servers'],
    check: (a) => {
      const ok = Array.isArray(a.servers) && a.servers.length <= 500 && a.servers.every((s) => typeof s === 'object' && s !== null && isRecordId((s as Args).id) && MCP_KEY.test(String((s as Args).key)) && ((s as Args).projects === undefined || MCP_KEY.test(String((s as Args).projects))));
      return ok ? { ok: true, value: { servers: (a.servers as { id: string; key: string; projects?: string }[]).map(({ id, key, projects }) => ({ id, key, ...(projects === undefined ? {} : { projects }) })) } } : fail('servers must be at most 500 MCP servers by id.');
    },
  },
  'mcp.values': { mapsTo: 'GET /api/mcp-servers/:id/values/:computer (mcp-servers/held-ops.ts)', who: 'desk', never: 'settings', held: COMPUTER, fields: ['id', 'key'], check: (a) => mcpMeant(a) },
  'mcp.value.set': {
    mapsTo: 'PUT /api/mcp-servers/:id with a value typed for the picked computer (mcp-servers/save.ts)', who: 'desk', never: 'settings', held: COMPUTER, fields: ['id', 'key', 'name', 'value'],
    check: (a) => {
      const meant = mcpMeant(a);
      if (!meant.ok) return meant;
      if (typeof a.name !== 'string' || !a.name || a.name.length > 128) return fail('name must be a variable or header of the server.');
      if (a.value !== null && (typeof a.value !== 'string' || !a.value || a.value.length > MCP_VALUE_MAX)) return fail(`A value is 1 to ${MCP_VALUE_MAX} characters.`);
      return { ok: true, value: { ...meant.value, name: a.name, value: a.value as string | null } };
    },
  },
  'mcp.value.share': {
    mapsTo: 'POST /api/mcp-servers/:id/values/:computer/share (mcp-servers/share-value.ts)', who: 'desk', never: 'settings', held: COMPUTER, fields: ['id', 'key', 'name', 'as'],
    check: (a) => {
      const meant = mcpMeant(a);
      if (!meant.ok) return meant;
      const names = all({ name: text(MCP_VALUE_NAME_MAX)(a, 'name'), as: text(VAULT_NAME_MAX)(a, 'as') });
      return names.ok ? { ok: true, value: { ...meant.value, ...names.value } } : names;
    },
  },
  'mcp.setup': { mapsTo: 'POST /api/mcp-servers/:id/setup for the picked computer (mcp-servers/held-ops.ts)', who: 'desk', never: 'settings', held: COMPUTER, fields: ['id'], check: (a) => (isRecordId(a.id) ? { ok: true, value: { id: a.id } } : fail('id must be an MCP server\'s id.')) },
  'mcp.found': { mapsTo: 'GET /api/mcp-servers/found for the picked computer (mcp-servers/found.ts)', who: 'desk', never: 'settings', held: COMPUTER, fields: [], check: () => ({ ok: true, value: {} }) },
  'mcp.bring': {
    mapsTo: 'POST /api/mcp-servers/found/:computer/bring (mcp-servers/found.ts)', who: 'desk', never: 'settings', held: COMPUTER, fields: ['key', 'seen', 'covers'],
    check: (a) => {
      const key = all({ key: text(MCP_SOURCE_KEY_MAX)(a, 'key') });
      if (!key.ok || (a.seen === undefined && a.covers === undefined)) return key;
      const chosen = foundRefs([a]), covers = foundRefs(a.covers ?? []);
      return chosen && covers ? { ok: true, value: { ...chosen[0]!, covers } } : fail(FOUND_REFS);
    },
  },
  'mcp.cover': {
    mapsTo: 'POST /api/mcp-servers/:id/cover (mcp-servers/found.ts)', who: 'desk', never: 'settings', held: COMPUTER, fields: ['id', 'pin', 'copies', 'run'],
    check: (a) => {
      const copies = foundRefs(a.copies);
      if (!isRecordId(a.id)) return fail('id must be an MCP server\'s id.');
      if (typeof a.pin !== 'string' || !/^[0-9a-f]{32}$/.test(a.pin)) return fail('pin must name the server as it was shown.');
      if (!copies?.length) return fail(FOUND_REFS);
      if (a.run !== undefined && a.run !== true) return fail('run must be true or left out.');
      return { ok: true, value: { id: a.id, pin: a.pin, copies, ...(a.run ? { run: true as const } : {}) } };
    },
  },
  'mcp.use': {
    mapsTo: 'POST /api/mcp-servers/found/:computer/use (mcp-servers/found.ts)', who: 'desk', never: 'settings', held: COMPUTER, fields: ['name', 'on'],
    check: (a) => (typeof a.on === 'boolean' ? all({ name: text(MCP_FOUND_NAME_MAX)(a, 'name'), on: { ok: true as const, value: a.on } }) : fail('on must be true or false.')),
  },
  // Projects and computer settings (Matt, 2026-12-20, "one account, one view"): a project's setup, scripts, folders,
  // instructions and files, changed from any computer and carried out by one that holds it (projects/held-ops.ts).
  'project.change': {
    mapsTo: 'a project\'s Settings, Folders, Scripts, Agent setup, Instructions and Files tabs on the computer that holds it (projects/held-ops.ts)',
    who: 'desk',
    never: 'project.change',
    held: { kind: 'project', by: 'projectId' },
    fields: ['projectId', 'change', 'value'],
    check: (a) => {
      const sized = (() => { try { return JSON.stringify(a.value ?? null).length <= PROJECT_CHANGE_MAX; } catch { return false; } })();
      if (!sized) return fail(`A project change is at most ${PROJECT_CHANGE_MAX} characters.`);
      return all({ projectId: projectRef(a, 'projectId'), change: oneOf(PROJECT_CHANGES)(a, 'change'), value: { ok: true, value: a.value ?? null } });
    },
  },
  'project.remove': {
    mapsTo: 'DELETE /api/projects/:id on each computer that holds the project (projects/held-ops.ts)',
    who: 'desk',
    never: 'project.change',
    held: COMPUTER,
    fields: ['projectId'],
    check: (a) => all({ projectId: projectRef(a, 'projectId') }),
  },
  'project.fileAdd': {
    mapsTo: 'POST /api/projects/:id/files on the computer that holds the project (projects/held-ops.ts)',
    who: 'desk',
    never: 'project.change',
    held: { kind: 'project', by: 'projectId' },
    fields: ['projectId', 'addId', 'name', 'mediaType', 'data'],
    check: (a) => all({
      projectId: projectRef(a, 'projectId'),
      addId: id(a, 'addId'),
      name: text(255)(a, 'name'),
      mediaType: optional(a, 'mediaType', text(200)),
      data: typeof a.data === 'string' && a.data.length > 0 && a.data.length <= PHOTO_MAX_BASE64 && /^[A-Za-z0-9+/]*={0,2}$/.test(a.data) ? { ok: true, value: a.data } : fail('data must be the file in base64, at most 20 MB.'),
    }),
  },
  'project.read': {
    mapsTo: 'GET /api/projects/:id/setup and the project\'s scripts on the computer that holds it (projects/held-ops.ts)',
    who: 'desk',
    never: 'project.change',
    held: { kind: 'project', by: 'projectId' },
    fields: ['projectId', 'what'],
    check: (a) => all({ projectId: projectRef(a, 'projectId'), what: oneOf(PROJECT_READS)(a, 'what') }),
  },
  // Matt, 2026-11-29 (worker-nodes.md section 11): a delegated child's report crossing back to its parent's computer.
  'session.report': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel.
    held: { kind: 'computer', by: AT },
    mapsTo: 'what a local child\'s turn end does for its delegate parent (Delegation.deliver), from the computer the child runs on',
    who: 'desk',
    never: 'delegate',
    fields: ['reportId', 'fromId', 'toId', 'as', 'text', 'design', 'draftId', 'completion', 'reportBody', 'asks', 'waitId', 'branch'],
    check: (a) =>
      all({
        reportId: id(a, 'reportId'),
        fromId: id(a, 'fromId'),
        toId: id(a, 'toId'),
        as: oneOf(REPORT_AS)(a, 'as'),
        completion: optional(a, 'completion', oneOf(['wake', 'record'] as const)),
        asks: optional(a, 'asks', (b, field) => (Array.isArray(b[field]) && (b[field] as unknown[]).length <= ASKS_MAX && (b[field] as unknown[]).every((x) => typeof x === 'string' && KEY.test(x)) ? { ok: true, value: b[field] as string[] } : fail(`${field} must be at most ${ASKS_MAX} ids.`))),
        text: text(reportTextMax(a.as))(a, 'text'),
        reportBody: optional(a, 'reportBody', (b, field) => {
          const body = readReportBody(b[field], typeof b.text === 'string' ? b.text : '');
          return body ? { ok: true as const, value: body } : fail('Invalid session report body.');
        }),
        waitId: optional(a, 'waitId', id),
        design: optional(a, 'design', designResults),
        draftId: optional(a, 'draftId', id),
        // A part's branch and head when its turn ended (shared/own-worktree.ts), for `merge_part` on the parent's computer.
        branch: optional(a, 'branch', (b, field) => { const branch = sanitizeReportedBranch(b[field]); return branch ? { ok: true as const, value: branch } : fail(`${field} must be a branch name, a commit and whether it is pushed.`); }),
      }),
  },
  // Matt, 2026-11-29: "Why not? Isn't it basically just a session?" ask_session, send_note and wait_for across computers.
  'session.fold': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel.
    held: { kind: 'session', by: 'toId' },
    mapsTo: 'Fold a local session under an approved parent on the calling computer',
    who: 'desk', never: 'between-sessions',
    fields: ['fromId', 'fromTitle', 'toId', 'level', 'foldId'],
    check: (a) => all({ fromId: id(a, 'fromId'), fromTitle: text(200)(a, 'fromTitle'), toId: id(a, 'toId'), level: count(a, 'level'), foldId: id(a, 'foldId') }),
  },
  'session.refold': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel. Asked of the parent's
    // computer by name: the Undo of a detach knows it, and the parent may be in no record or head here any more.
    held: { kind: 'computer', by: AT },
    mapsTo: 'Undo a detach from the session menu', who: 'desk', never: 'between-sessions',
    fields: ['parentId', 'childId', 'foldId'],
    check: (a) => all({ parentId: id(a, 'parentId'), childId: id(a, 'childId'), foldId: id(a, 'foldId') }),
  },
  'session.detachFold': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel.
    held: { kind: 'computer', by: AT },
    mapsTo: 'Remove the named fold from its matching computer',
    who: 'desk', never: 'between-sessions',
    fields: ['childId', 'foldId', 'side'],
    check: (a) => all({ childId: id(a, 'childId'), foldId: id(a, 'foldId'), side: oneOf(['parent', 'child', 'owner'] as const)(a, 'side') }),
  },
  'session.ask': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel.
    held: { kind: 'session', by: 'toId' },
    mapsTo: 'what ask_session does for a session here (Delegation.askFrom), from a session on the asking computer',
    who: 'desk',
    never: 'between-sessions',
    fields: ['fromId', 'fromTitle', 'toId', 'message', 'completion', 'askId'],
    check: (a) => all({ fromId: id(a, 'fromId'), fromTitle: text(200)(a, 'fromTitle'), toId: id(a, 'toId'), message: text(MESSAGE_MAX)(a, 'message'), completion: optional(a, 'completion', oneOf(['wake', 'record'] as const)), askId: optional(a, 'askId', id) }),
  },
  'run.note': {
    mapsTo: 'Deliver a note to a run under way on its owning computer',
    who: 'desk', never: 'between-sessions', held: { kind: 'run', by: 'run' },
    fields: ['run', 'factory', 'id', 'fromId', 'fromTitle', 'note'],
    check: (a) => all({ run: id(a, 'run'), factory: id(a, 'factory'), id: id(a, 'id'), fromId: id(a, 'fromId'), fromTitle: text(200)(a, 'fromTitle'), note: text(NOTE_MAX)(a, 'note') }),
  },
  // Matt, 2026-12-18: a run held on another computer could not be stopped from here at all.
  'run.stop': {
    mapsTo: 'POST /api/runs/:id/stop on the computer that runs it (WorkflowRunner.control, a stop)',
    who: 'desk', never: 'between-sessions', held: { kind: 'run', by: 'run' },
    fields: ['run', 'reason', 'now'],
    check: (a) => all({ run: id(a, 'run'), reason: optional(a, 'reason', text(500)), now: optional(a, 'now', flag) }),
  },
  // Matt, 2026-12-20: every control of a run works from any computer of the account, not only Stop.
  'run.control': {
    mapsTo: 'POST /api/runs/:id/<control> on the computer that runs it (WorkflowRunner.control)',
    who: 'desk', never: 'between-sessions', held: { kind: 'run', by: 'run' },
    fields: ['run', 'control', 'to', 'stage', 'answers', 'revision', 'note', 'phone'],
    check: (a) => all({ run: id(a, 'run'), control: oneOf(RUN_CONTROLS)(a, 'control'), to: optional(a, 'to', id), stage: optional(a, 'stage', id), answers: optional(a, 'answers', cardAnswers), revision: optional(a, 'revision', text(100)), note: optional(a, 'note', text(RUN_CONTROL_NOTE_MAX)), phone: optional(a, 'phone', flag) }),
  },
  'session.note': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel.
    held: { kind: 'session', by: 'toId' },
    mapsTo: 'what send_note does for a session here (Delegation.noteFrom), from a session on the asking computer',
    who: 'desk',
    never: 'between-sessions',
    fields: ['fromId', 'fromTitle', 'toId', 'note'],
    check: (a) => all({ fromId: id(a, 'fromId'), fromTitle: text(200)(a, 'fromTitle'), toId: id(a, 'toId'), note: text(NOTE_MAX)(a, 'note') }),
  },
  'session.wait': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel.
    held: { kind: 'session', by: 'toId' },
    mapsTo: 'what wait_for records for a session here (Delegation.waitFrom), from a session on the asking computer',
    who: 'desk',
    never: 'between-sessions',
    fields: ['fromId', 'fromTitle', 'toId', 'reason', 'clear', 'waitId'],
    check: (a) => all({ fromId: id(a, 'fromId'), fromTitle: text(200)(a, 'fromTitle'), toId: id(a, 'toId'), reason: optional(a, 'reason', text(WAIT_REASON_MAX)), clear: optional(a, 'clear', flag), waitId: optional(a, 'waitId', id) }),
  },
  // Matt, 2026-11-29: "The orchestrator is the boss and should be able to rename things / compact / tweak".
  'session.commands': { held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'what session_commands does for a session here (SessionControls.commandsFor): the Commands pane\'s list, Stop and Retry, the background Stop',
    who: 'desk',
    never: 'between-sessions',
    fields: ['sessionId', 'by', 'action', 'commandId', 'reason'],
    check: (a) => {
      const refusal = commandRefusal(String(a.action ?? ''), typeof a.commandId === 'string' ? a.commandId : undefined);
      if (refusal) return fail(refusal);
      return all({ sessionId: id(a, 'sessionId'), by: sessionRef(a.by), action: oneOf(COMMAND_ACTIONS)(a, 'action'), commandId: optional(a, 'commandId', id), reason: optional(a, 'reason', text(CONTROL_REASON_MAX)) });
    },
  },
  'factory.request': {
    mapsTo: 'what a request to another factory does when this computer takes it (FactoryRequests.take), from a run on the asking computer',
    who: 'desk', held: { kind: 'computer', by: AT },
    never: 'between-sessions',
    fields: ['key', 'factory', 'text', 'title', 'project', 'label', 'fromFactoryName', 'fromRun', 'fromWorkflow', 'fromStage', 'fromSession', 'waits', 'depth'],
    check: (a) => all({
      key: id(a, 'key'), factory: id(a, 'factory'), text: text(REQUEST_TEXT_MAX + 400)(a, 'text'), title: optional(a, 'title', text(REQUEST_TITLE_MAX * 2)), project: optional(a, 'project', text(300)), label: text(300)(a, 'label'),
      fromFactoryName: text(200)(a, 'fromFactoryName'), fromRun: id(a, 'fromRun'), fromWorkflow: text(200, true)(a, 'fromWorkflow'), fromStage: optional(a, 'fromStage', id), fromSession: id(a, 'fromSession'),
      waits: flag(a, 'waits'), depth: typeof a.depth === 'number' && Number.isInteger(a.depth) && a.depth >= 1 && a.depth <= 10 ? { ok: true, value: a.depth } : fail('depth must be a whole number from 1 to 10.'),
    }),
  },
  'session.unqueue': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel.
    held: { kind: 'session', by: 'toId' },
    mapsTo: 'what take_back_messages does for a session here (SessionControls.takeBackFor): the queue\'s remove, for what that session queued',
    who: 'desk',
    never: 'between-sessions',
    fields: ['fromId', 'fromTitle', 'toId'],
    check: (a) => all({ fromId: id(a, 'fromId'), fromTitle: text(200)(a, 'fromTitle'), toId: id(a, 'toId') }),
  },
  // Matt, 2026-11-30: "I do think we need to treat a session as a session, even if it's across workstations." (issue 141)
  'session.reviewBy': {
    // Agent tools across computers (delegate-elsewhere/held-ops.ts): carried only by the funnel.
    held: { kind: 'session', by: 'sessionId' },
    mapsTo: 'what delegate with role review and session does for a session here (Delegation.reviewFrom): the user\'s own start of a review, with no card',
    who: 'desk',
    never: 'between-sessions',
    fields: ['sessionId', 'by'],
    check: (a) => all({ sessionId: id(a, 'sessionId'), by: sessionRef(a.by) }),
  },
  // Workstreams and session actions on any computer of the account (Matt, 2026-12-20): carried out where the item is.
  'workstream.stop': { held: { kind: 'workstream', by: 'workstreamId' }, mapsTo: 'POST /api/workstreams/:id/stop (Delegation.stopWorkstream)', who: 'desk', fields: ['workstreamId'], check: (a) => all({ workstreamId: id(a, 'workstreamId') }) },
  'workstream.delete': { held: { kind: 'workstream', by: 'workstreamId' }, mapsTo: 'DELETE /api/workstreams/:id (Workspace.deleteWorkstream)', who: 'desk', fields: ['workstreamId'], check: (a) => all({ workstreamId: id(a, 'workstreamId') }) },
  'workstream.removeSession': { held: { kind: 'workstream', by: 'workstreamId' }, mapsTo: 'DELETE /api/workstreams/:id/sessions/:session (Workspace.removeFromWorkstream)', who: 'desk', fields: ['workstreamId', 'sessionId'], check: (a) => all({ workstreamId: id(a, 'workstreamId'), sessionId: id(a, 'sessionId') }) },
  'workstream.addSession': {
    held: { kind: 'workstream', by: 'workstreamId' }, mapsTo: 'POST /api/workstreams/:id/sessions (Workspace.addBackToWorkstream)', who: 'desk', fields: ['workstreamId', 'sessionId', 'index'],
    check: (a) => all({ workstreamId: id(a, 'workstreamId'), sessionId: id(a, 'sessionId'), index: Number.isInteger(a.index) && (a.index as number) >= 0 && (a.index as number) <= 10_000 ? { ok: true, value: a.index as number } : fail('index must be a whole number from 0 to 10000.') }),
  },
  'session.discardPreview': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/discard-preview (landing-api.ts)', who: 'desk', fields: ['sessionId'], check: (a) => all({ sessionId: id(a, 'sessionId') }) },
  'session.draftSummary': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/draft-summary (Delegation.draftSummary)', who: 'desk', fields: ['sessionId', 'projectName'], check: (a) => all({ sessionId: id(a, 'sessionId'), projectName: text(200)(a, 'projectName') }) },
  'session.moveToProject': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/move-to-project (Delegation.manualMove)', who: 'desk', fields: ['sessionId', 'projectId', 'summary'], check: (a) => all({ sessionId: id(a, 'sessionId'), projectId: id(a, 'projectId'), summary: text(20_000)(a, 'summary') }) },
  'session.diff': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'GET /api/sessions/:id/diff (one file of the Changes pane, carried alone)', who: 'desk', never: 'files', fields: ['sessionId', 'path'], check: (a) => all({ sessionId: id(a, 'sessionId'), path: path(a, 'path') }) },
  'session.discard': { held: { kind: 'session', by: 'sessionId' }, mapsTo: 'POST /api/sessions/:id/discard (landing-api.ts)', who: 'desk', fields: ['sessionId', 'deleteBranch'], check: (a) => all({ sessionId: id(a, 'sessionId'), deleteBranch: optional(a, 'deleteBranch', flag) }) },
  // ---- Factories, runs and drafts held on any computer (Matt, 2026-12-20: one account, one view) ----
  'factory.draft': {
    mapsTo: 'POST /api/factories/drafts/:session/<action> on the computer the draft\'s session runs on (FactoryDrafts.actHere)',
    who: 'desk', never: 'between-sessions', held: { kind: 'draft', by: 'session' },
    fields: ['session', 'action', 'note'],
    check: (a) => all({ session: id(a, 'session'), action: oneOf(FACTORY_DRAFT_ACTIONS)(a, 'action'), note: optional(a, 'note', text(FACTORY_DRAFT_NOTE_MAX)) }),
  },
  'arrival.answer': {
    mapsTo: 'POST /api/factories/:id/arrivals/:arrival/answer on the computer that took the arrival (Foreman.answerHere)',
    who: 'desk', never: 'between-sessions', held: { kind: 'arrival', by: 'arrival' },
    fields: ['arrival', 'project', 'workflow', 'options', 'text', 'decline'],
    check: (a) => all({
      arrival: id(a, 'arrival'), project: optional(a, 'project', text(300)), workflow: optional(a, 'workflow', text(200)), options: optional(a, 'options', cardAnswers),
      text: optional(a, 'text', text(ROUTE_TEXT_MAX, true)),
      decline: a.decline === undefined || a.decline === true ? { ok: true, value: a.decline as true | undefined } : text(REASON_TEXT_MAX)(a, 'decline'),
    }),
  },
  'run.move': {
    mapsTo: 'POST /api/factories/:id/runs/:run/move on the computer that took the run\'s arrival (Foreman.moveHere)',
    who: 'desk', never: 'between-sessions', held: { kind: 'run', by: 'run' },
    fields: ['run', 'project', 'workflow'],
    check: (a) => all({ run: id(a, 'run'), project: optional(a, 'project', text(300)), workflow: optional(a, 'workflow', text(200)) }),
  },
  'run.start': {
    mapsTo: 'POST /api/factories/:id/start on a computer the workflow runs on (Foreman.startHere)',
    who: 'desk', never: 'between-sessions', held: { kind: 'computer', by: AT },
    fields: ['factory', 'workflow', 'project', 'text', 'options', 'lead'],
    check: (a) => all({ factory: id(a, 'factory'), workflow: text(200)(a, 'workflow'), project: optional(a, 'project', text(300)), text: optional(a, 'text', text(ROUTE_TEXT_MAX, true)), options: optional(a, 'options', cardAnswers), lead: optional(a, 'lead', startLead) }),
  },
  // A run's lead on another computer (docs/designs/factories.md section 18): what a local lead is given, carried to the
  // computer that holds the lead session, which carries each key out once. Asked of the computer the run recorded.
  'run.lead': {
    mapsTo: 'what a run does for its lead session here (workflows/run-lead.ts `applyLeadEvent`, the code a local lead uses)',
    who: 'desk', never: 'between-sessions', held: { kind: 'computer', by: AT },
    fields: ['session', 'run', 'key', 'event', 'kind', 'payload', 'again', 'line', 'live', 'text', 'orchestrator'],
    check: (a) => {
      const c = all({ session: givenSessionId(a, 'session'), run: id(a, 'run'), key: id(a, 'key'), event: oneOf(RUN_LEAD_EVENTS)(a, 'event'), kind: optional(a, 'kind', oneOf(RUN_LEAD_CARD_KINDS)), payload: optional(a, 'payload', record), again: optional(a, 'again', flag), line: optional(a, 'line', text(RUN_LEAD_LINE_MAX, true)), live: optional(a, 'live', text(200, true)), text: optional(a, 'text', text(RUN_LEAD_TEXT_MAX)), orchestrator: optional(a, 'orchestrator', givenSessionId) });
      const problem = c.ok ? runLeadProblem(c.value as unknown as RunLeadArgs) : null;
      return problem ? fail(problem) : c;
    },
  },
  // A ticket step card's answer, from the lead's computer to the run's (the step reads it as its own card's). Asked of
  // the computer that sent the card, so it reaches the run before that computer has the run's record.
  'run.ticket': {
    mapsTo: 'a ticket step card\'s answer, read by the step as its card (workflows/run-lead.ts `takeTicketAnswer`)',
    who: 'desk', never: 'between-sessions', held: { kind: 'computer', by: AT },
    fields: ['run', 'key', 'attempt', 'state', 'line', 'created'],
    check: (a) => all({ run: id(a, 'run'), key: id(a, 'key'), attempt: text(200)(a, 'attempt'), state: oneOf(RUN_TICKET_STATES)(a, 'state'), line: text(RUN_LEAD_LINE_MAX, true)(a, 'line'), created: optional(a, 'created', text(300)) }),
  },
  // Terminal and Run across computers (Matt, 2026-12-20, "one account, one view"): the Terminal pane and a code block's
  // Run for a session held on another computer. The shells run there, in the session's worktree; their output comes
  // back as `terminal` pushes (server/src/terminal-across/). Desk only: a phone has no terminal.
  'session.terminal': {
    mapsTo: 'the window\'s terminal socket messages (terminal-socket.ts) for a session held there, played into that computer\'s own terminal socket',
    who: 'desk', never: 'terminal', held: { kind: 'session', by: 'sessionId' },
    fields: ['sessionId', 'channel', 'seq', 'messages', 'ack', 'release'],
    check: (a) => checkTerminalAcross(a) as Checked<Args>,
  },
};

/** Why a phone is refused an operation only a desktop may ask: its `NEVER_REMOTE` reason, or that it is not something Kestrel Connect does. */
export function phoneRefusal(op: ConnectOp): string {
  const never = CONNECT_OPS[op].never;
  return (never && NEVER_REMOTE[never]) || notConnect(op);
}

const notConnect = (op: string): string => `A phone cannot ask for "${op.slice(0, 60)}": it is not something Kestrel Connect does.`;

/**
 * Whether a refusal is what a computer says of an operation it does not know (`checkRequest`'s words, the same since
 * 0.0.34): its Kestrel is older than the one asking, and must be updated before it can be asked that.
 */
export const unknownThere = (op: string, reason: string): boolean => reason === notConnect(op);

/** Whether only a desktop of the keyring may ask an operation (a phone is refused). */
export const deskOnly = (op: ConnectOp): boolean => CONNECT_OPS[op].who === 'desk';

export const CONNECT_OP_NAMES = Object.keys(CONNECT_OPS) as ConnectOp[];
/** What an operation acts on, when it acts on an item one computer holds (held.ts); null for any other. */
export const heldOf = (op: ConnectOp): HeldBy | null => CONNECT_OPS[op].held ?? null;

export const isConnectOp = (value: unknown): value is ConnectOp => typeof value === 'string' && Object.hasOwn(CONNECT_OPS, value);

/**
 * What is never done from a phone, whatever the account says (spec section 4): the reasons a phone's request for one
 * of these is refused, so it can say why. Some name what a desktop of the account may now do on another desktop's
 * session (rename, a model or mode on the next message, a session's files): those are desk-only operations of the
 * list (`who: 'desk'`, `never` naming the reason here), and a phone asking one gets these words (`phoneRefusal`). The
 * A desktop opens another desktop's session's terminal (`session.terminal`); the browser and simulator panes drive the
 * screen of the computer they run on, so they stay there.
 */
export const NEVER_REMOTE: Readonly<Record<string, string>> = {
  'job.preflight': 'Ask for a job pre-flight from a computer.',
  'job.run': 'Ask for a job test run from a computer.',
  terminal: 'The terminal is only at the desk.',
  browser: 'The browser pane is only at the desk.',
  simulator: 'The simulator pane is only at the desk.',
  files: 'Files are not read by path from a phone.',
  settings: 'Settings are changed at the desk.',
  setup: 'Setting up this computer is done at the desk.',
  'sandbox-allow': 'The always-allowed list is edited in Settings at the desk. From a phone, a sandbox card\'s own choices add to it.',
  'project-edits': '"Keep each project\'s edits in its own session" is changed at the desk.',
  'review-mode': 'How reviews start is changed at the desk.',
  'session.rename': 'A session is renamed at the desk.',
  'session.move': 'A session is moved at the desk.',
  'session.model': 'A session\'s model is changed at the desk.',
  'session.permission': 'A session\'s mode is changed at the desk.',
  pair: 'Devices are paired at a desk or an already-paired phone, never by a request.',
  'node.update': 'A worker node is updated from a desktop or its own terminal, not from a phone.',
  'node.settings': 'A worker node\'s settings are changed from a desktop, not from a phone.',
  'node.restart': 'A worker node is restarted from a desktop or its own terminal, not from a phone.',
  'computer.settings': 'A computer\'s settings are changed from a desktop, not from a phone.',
  'computer.worktrees': 'A computer\'s worktrees are removed from a desktop or its own Settings, not from a phone.',
  'project.change': 'A project\'s settings are changed from a desktop, not from a phone.',
  delegate: DELEGATE_FROM_PHONE,
  'between-sessions': BETWEEN_SESSIONS_FROM_PHONE,
  // A sidebar is a pane beside its conversation, which a phone never draws (kestrel-connect.md, "Sidebars").
  aside: 'A sidebar is used beside its conversation at the desk.',
};

/** Bypass is never chosen from another device (A8). */
export const BYPASS_FROM_ELSEWHERE = 'Bypass is chosen on the computer the session runs on.';

/**
 * A phone is refused every op that names a sidebar or starts one with this (kestrel-connect.md, "Sidebars"). A desktop
 * of the account uses a sidebar of a session held by any computer as one held here (Matt, 2026-12-20).
 */
export const ASIDE_REFUSAL = NEVER_REMOTE.aside!;

/** Why no other session's tool (ask_session, send_note, wait_for, fold_session) acts on a sidebar, here or held elsewhere. */
export const ASIDE_FROM_SESSIONS = 'A sidebar is the user\'s side conversation: no other session acts on it.';

/** The refusal for an argument an operation does not take; the same words on every release, so a sender can recognise it. */
export const unknownFieldRefusal = (op: string, field: string): string => `${op} takes no ${field.slice(0, 60)}.`;

/** Checks a decrypted request body against the list. Anything not on it is refused with a reason. */
export function checkRequest(raw: unknown): Checked<ConnectRequest> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('A request must be an object with op and args.');
  const { op, args = {} } = raw as { op?: unknown; args?: unknown };
  if (!isConnectOp(op)) {
    const never = typeof op === 'string' ? Object.entries(NEVER_REMOTE).find(([k]) => op === k || op.startsWith(`${k}.`)) : undefined;
    return fail(never ? never[1] : typeof op === 'string' ? notConnect(op) : 'A phone cannot ask for that: it is not something Kestrel Connect does.');
  }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return fail('args must be an object.');
  const spec = CONNECT_OPS[op];
  const extra = Object.keys(args).find((k) => !spec.fields.includes(k));
  if (extra) return fail(unknownFieldRefusal(op, extra));
  const checked = spec.check(args as Args);
  if (!checked.ok) return checked;
  const value = op === 'session.read' ? { sessionId: checked.value.sessionId, page: checked.value.page } : checked.value;
  return { ok: true, value: { op, args: value } as ConnectRequest };
}

/** The fields of `session.start` only a computer of the keyring may send: a delegated start's. */
const DELEGATED_FIELDS = ['localWork', 'link', 'from', 'fromBase', 'role', 'namedModel', 'namedEffort', 'title', 'userSaid'];
/**
 * The fields only a computer of the keyring may send: one session acting on another (`stop_session`,
 * `compact_session`). A phone asks these as the user, with none of them.
 */
const BY_FIELDS: Partial<Record<ConnectOp, readonly string[]>> = { 'session.stop': ['by', 'reason'], 'session.compact': ['by'], 'session.reply': ['relay', 'relayId'] };

/** Which change a reply carries, if any: the mode is named apart from the model, effort and fast mode. */
export function replyChanges(args: ConnectOpArgs['session.reply']): 'permission' | 'model' | null {
  if (args.permission !== undefined) return 'permission';
  return args.model !== undefined || args.effort !== undefined || args.fast !== undefined ? 'model' : null;
}

/**
 * A request as the device that sent it may make it: a phone is refused every desk-only operation (in `NEVER_REMOTE`'s
 * words where it has some, before its fields are looked at) and a model or mode on a message; a desktop of the keyring
 * is checked by the list alone.
 */
export function checkRequestFrom(raw: unknown, desktop: boolean): Checked<ConnectRequest> {
  const op = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as { op?: unknown }).op : undefined;
  if (!desktop && isConnectOp(op) && deskOnly(op)) return fail(phoneRefusal(op));
  if (!desktop && op === 'session.start' && DELEGATED_FIELDS.some((k) => k in ((raw as { args?: object }).args ?? {}))) return fail(DELEGATE_FROM_PHONE);
  if (!desktop && isConnectOp(op) && BY_FIELDS[op]?.some((k) => k in ((raw as { args?: object }).args ?? {}))) return fail(BETWEEN_SESSIONS_FROM_PHONE);
  const checked = checkRequest(raw);
  if (!checked.ok || desktop || checked.value.op !== 'session.reply') return checked;
  const change = replyChanges(checked.value.args);
  return change ? fail(NEVER_REMOTE[change === 'permission' ? 'session.permission' : 'session.model']!) : checked;
}
