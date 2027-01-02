import type { ComputerRow } from '../delegation/delegate-computers.ts';
// The one interface every agent implements (Claude, Codex and OpenCode).
// Designed against the capability table in docs/spike-results.md:
//   - Claude: one in-process query() per run with its input kept open (streaming input), resumed by session id.
//   - Codex: one long-lived `codex app-server` process, JSON-RPC; approvals arrive as requests.
//   - OpenCode: `opencode serve` over HTTP + SSE; permissions arrive as events.
// Everything below is what Kestrel needs from any of them and nothing agent-specific.
import type { AgentSignIn } from '../agent-sign-in/sign-in.ts';
import type { SlashCommand } from './slash-commands.ts';
import type { Agent, CardQuestion, InputCard, TodoItem, WidgetCard } from '../core/model.ts';
import type { PermissionLevel } from '../core/permissions.ts';
import type { ContextUsage } from './context-usage.ts';
import type { PlanUsage, TurnTokens } from './plan-usage.ts';
import type { BackgroundTask } from './background-tasks.ts';
import type { SandboxAllowEntry, SandboxOffer } from './sandbox-allow.ts';
import type { SigningAccess } from '../connect/commit-signing.ts';
import type { Bounds } from '../sandbox/match.ts';
import type { NodeAgentProblem } from '../computers/node-agents.ts';
import type { HandedServer, McpServerState } from '../connect/mcp-servers.ts';
import type { NotClonedRow } from '../projects/project-clone.ts';
import type { ForeignSession, KestrelOwn } from '../sessions/foreign-sessions.ts';
import type { TranscriptAction } from '../core/transcript-action.ts';

/** Whether the host can enforce agent sandboxing. */
export type SandboxSupport = { available: true } | { available: false; reason: string };

// ---- events out -------------------------------------------------------------------

/** Whether the agent has Kestrel's tools. Checked from the agent's own start-up report. */
export type KestrelToolsStatus = 'connected' | 'missing';

/** Where a fork's conversation comes from and works, and the turn it ends with (absent: as it stands). */
export interface ForkWhere {
  from: string;
  to: string;
  at?: string;
}

export type AgentEvent =
  /** The agent process is up. Sent once per start or resume, before anything else. */
  | { type: 'started'; agentSessionId: string; model: string; kestrelTools: KestrelToolsStatus; /** Kestrel tools the agent did not have. */ missing?: string[]; detail?: string;
      /** Set when the session carries tool servers Kestrel did not give it (claude.ai connectors, say). */
      warning?: string;
      /** Kestrel's own MCP servers in this session, as the agent reported them (shared/mcp-servers.ts). */
      mcpServers?: McpServerState[] }
  /**
   * The agent took the message this turn was started with: it is in its conversation now, whatever becomes of the turn.
   * After `started`, which says only that the process is up. News Kestrel gave with the message counts as delivered from here.
   */
  | { type: 'prompt-accepted' }
  /** Agent text. `text` is everything so far for this message; `delta` is the new piece. */
  | { type: 'message'; id: string; text: string; delta: string; done: boolean }
  /** What the agent is doing right now, in a few words ("Thinking…"). Shown live, never stored. */
  | { type: 'status'; text: string }
  /** Something a helper the agent started (its sub-agent tool call `id`) said or did. Shown beside the conversation, never in it. */
  | { type: 'subagent-output'; id: string; text: string }
  /** One tool use. Sent when it starts and again when it ends (same id). */
  | {
      type: 'tool'; id: string; name: string; summary: string; status: 'started' | 'finished' | 'failed'; detail?: string;
      /** A tool call that runs a shell command: the full command line, and the agent's words for it. Listed in the Commands pane. */
      command?: string; label?: string;
      /** Files the call edits, relative to the session's working folder (agents/edited-paths.ts). */
      paths?: string[];
      /** The command was sent to the background: its tool call returns at once while it keeps running. */
      inBackground?: boolean;
      /** Where a background command's output is written, when the agent says (Claude names a file). */
      outputFile?: string;
      /** Kestrel refused this call by a rule of its own (the edit rule, the read-only folders): the reason. Not set for a tool that simply failed. */
      refusal?: string;
      /** The call went through although Kestrel would have refused it, because it could not be stopped (Codex in Auto): the reason. */
      warning?: string }
  /** More of what a running command printed (Codex streams it; Claude is asked for it instead). */
  | { type: 'tool-output'; id: string; delta: string }
  /** The agent's whole task list, as it now stands. */
  | { type: 'todos'; items: TodoItem[] }
  /** One task of the list was added or changed. `status: 'deleted'` removes it. */
  | { type: 'task'; id: string; text?: string; status?: TodoItem['status'] | 'deleted' }
  /** A picture a tool returned, base64. */
  | { type: 'image'; id: string; mediaType: string; data: string }
  /** The user approved a plan: the session leaves plan mode for this level. */
  | { type: 'mode'; permission: PermissionLevel }
  /** The agent is blocked until the user answers. Answer it with `answer(requestId, …)`. */
  | { type: 'needs-input'; request: InputRequest }
  /** Something on disk probably changed; the caller recomputes the list from git. */
  | { type: 'files-changed'; paths: string[] }
  /**
   * The agent finished what it was saying but left work running in the background (`background`):
   * the turn is over for the user and `busy()` is false, so `send` delivers a new message into the
   * same run while that work keeps running. `working`: it started talking again by itself (a task
   * it left running finished and it reacts). A later `done` or `failed` ends the run. Claude only.
   */
  | { type: 'phase'; phase: 'background' | 'working' }
  /** A run ended (its last turn, and any background work it left). The session is idle until the next `send`. `costUsd` and `tokens` are the run's totals, where the agent reports them. */
  | { type: 'done'; reason: 'complete' | 'stopped'; timeout?: string; costUsd?: number; tokens?: TurnTokens }
  /**
   * The account's plan limits as the agent just reported them (shared/plan-usage.ts): some windows or all,
   * merged into the one copy the server holds per agent. The account's, not the session's: never stored with it.
   */
  | { type: 'limits'; usage: PlanUsage }
  /** The agent read these messages sent into its running turn (`AgentHandle.sendNow`), by their ids. Sent only by an agent that can tell. */
  | { type: 'picked-up'; ids: string[] }
  /**
   * These messages went into the run (`sendNow`) but the agent never read them before it ended (it was
   * stopped, or failed). Sent just before the run's `done` or `failed`; Kestrel holds them for the user.
   */
  | { type: 'unread'; ids: string[] }
  /** The turn could not finish. `auth` means sign-in is needed, which the UI says plainly. */
  | { type: 'failed'; reason: string; kind: 'auth' | 'other' }
  /** How full the context window is, measured as a turn ends. Shown by the ring under the message box; never stored. */
  | { type: 'context'; usage: ContextUsage }
  /** The slash commands the agent offers in this session, the whole list (shared/slash-commands.ts). */
  | { type: 'slash-commands'; commands: SlashCommand[] }
  /** The user chose "Allow all outside the sandbox": the session keeps that choice, so a restart does not ask again. */
  | { type: 'outside-allowed' }
  /**
   * Where the turn that just ended ends in the agent's own conversation (Claude: its last message's
   * uuid; Codex: the turn id): what `fork` takes as `at` to copy the conversation through it. Sent as
   * each of the agent's turns ends; the latest one stands for the user's turn. Stored, not shown.
   */
  | { type: 'turn-point'; point: string }
  /** Every piece of work the agent left running in the background, as it now stands (replaces the last list). Helpers are not in it. Shown live, never stored. */
  | { type: 'background-tasks'; tasks: BackgroundTask[] }
  /** One piece of background work ended, and how (Claude's task_notification). */
  | { type: 'background-ended'; taskId: string; status: 'completed' | 'failed' | 'stopped'; /** The file its output was written to, when the agent says. */ outputFile?: string };

export interface InputRequest {
  delegationTasks?: InputCard['delegationTasks'];
  id: string;
  /** `approval`: allow or deny one action. `question`: the agent asked something with choices. */
  kind: 'approval' | 'question';
  /** One line for the card title, e.g. "Write a file". */
  title: string;
  /** What exactly is being asked: the command, the file and its content, or the question. */
  detail: string;
  /** Tool the approval is for; empty for a question. */
  tool: string;
  options: InputOption[];
  /** `detail` is markdown (a plan). */
  markdown?: boolean;
  /** For a question: every question asked, with its choices. */
  questions?: CardQuestion[];
  /** For a command outside the sandbox: what its "Always allow" choices would add (sandbox-allow/). */
  sandboxOffer?: SandboxOffer;
  /** Kestrel's own card (`requestApproval`), not the agent's: it can outlive its turn. Set by Kestrel only. */
  kestrel?: true;
}

/**
 * The user's always-allowed list for commands outside the sandbox, as a session's agent sees it
 * (sandbox-allow/store.ts). Read-only: an agent has no way to add to it. Claude only for now.
 */
export interface SandboxAllowAccess {
  /** The entries as they stand at this moment: a change reaches a running session's next request. */
  entries(): readonly SandboxAllowEntry[];
  /** What a card for this command may offer to add. */
  offer(command: string, bounds: Bounds): Promise<SandboxOffer>;
}

/** How a session another session started stands with the switch that lets it leave its sandbox unasked (issue 74). */
export interface OutsideInherit {
  /** Its commands that leave the sandbox run without asking now (`inheritsOutside`). */
  allows(): boolean;
  /** Its sandbox card may offer to turn the switch on (`offersInherit`): it is off, and on would let this session through. */
  offerable(): boolean;
}

export interface InputOption {
  id: string;
  label: string;
  /** Shown as the primary choice; `deny` options stop the action. */
  role: 'allow' | 'deny' | 'choice';
}

/** What the user chose. `optionId` is one of the request's options; `text` is a free reply. */
export interface InputAnswer {
  cancelled?: boolean;
  optionId?: string;
  text?: string;
  /** For a card with questions: the answer to each, keyed by the question's text. */
  answers?: Record<string, string>;
  /**
   * The person confirmed a choice that asks first, where they answered (the window's dialog, or a device's own). A
   * choice that needs it is refused without it (sandbox-allow/store.ts, "Always allow for sessions started by another
   * session"). Kestrel's, never passed to the agent.
   */
  confirmed?: boolean;
}

/**
 * Whether a session can start now. `problem` says which kind of reason it is, when it is one of the two a person
 * fixes at the computer (the program is missing, it is not signed in), so a worker node can say it in its own words
 * (shared/node-agents.ts). `signIn`: Kestrel can sign it in from here.
 */
export interface AvailabilityAnswer {
  available: boolean;
  reason?: string;
  signIn?: boolean;
  problem?: 'missing' | 'auth';
  /** On a worker node: why it cannot run, as a value, so the node's own terminal words it for itself (runtime/agent-trouble.ts). */
  nodeProblem?: NodeAgentProblem;
}

/** Whether an error thrown while starting an agent says it is not signed in (it carries `kind: 'auth'`). */
export function failureKind(error: unknown): 'auth' | 'other' {
  return typeof error === 'object' && error !== null && (error as { kind?: unknown }).kind === 'auth' ? 'auth' : 'other';
}

// ---- calls in ---------------------------------------------------------------------

/** Kestrel's tools, by their plain names. Each adapter exposes them in its own way (in-process
 *  MCP, a stdio MCP server, an MCP entry in the server config) and spells the names its own way. */
/** What `foreman_route` takes (factories/foreman.ts): start (one route per project), ask the user, or decline. */
export interface ForemanRouteArgs {
  action: 'start' | 'ask' | 'decline';
  starts?: { project: string; workflow: string; options?: Record<string, unknown> }[];
  question?: string;
  reason?: string;
}

/** What `factory_request` takes (factories/requests.ts): the other factory, what is asked, its title, the project it concerns, whether to wait. */
export interface FactoryRequestToolArgs {
  factory: string;
  request: string;
  /** A plain one-line title naming the outcome (shared/request-title.ts): what the arrival and its run are called. */
  title?: string;
  project?: string;
  wait?: boolean;
}

/** What `factory_propose` takes (factories/tools.ts): for a change, the factory and only what changes. */
export interface FactoryProposeArgs {
  factory?: string;
  name?: string;
  purpose?: string;
  projects?: string[];
  context?: string;
  foreman_instructions?: string;
  foreman_asks?: 'always' | 'unsure';
  why?: string;
}

export const KESTREL_TOOLS = [
  'job_report',
  'job_list',
  'job_read',
  'job_propose',
  'job_preflight',
  'job_run',
  'job_pause',
  'vault_read',
  'list_projects',
  'add_project',
  'handoff',
  'move_to_project',
  'delegate',
  'spawn',
  'session_status',
  'ask_session',
  'send_note',
  'complete_sessions',
  'complete_workstream',
  'wait_for',
  'archive_session',
  'fold_session',
  'stop_session',
  'scope_of_work',
  'merge_part',
  'rename_session',
  'restore_session',
  'compact_session',
  'session_commands',
  'take_back_messages',
  'show_widget',
  'suggest_followup',
  'send_file',
  'artifact_save',
  'artifact_list',
  'artifact_read',
  'artifact_remove',
  'next_step',
  'post_review',
  'start_review',
  'offer_pr_workflow',
  'suggest',
  'ticket_read',
  'ticket_list',
  'ticket_update',
  'followup_read',
  'followup_check',
  'followup_archive',
  'followup_plan',
  'followup_combine',
  'followup_change',
  'knowledge_search',
  'knowledge_read',
  'agent_list',
  'agent_read',
  'agent_learn',
  'agent_propose',
  'verify_report',
  'stage_report',
  'workflow_list',
  'workflow_read',
  'workflow_propose',
  'workflow_start',
  'factory_list',
  'factory_read',
  'factory_propose',
  'factory_draft',
  'foreman_route',
  'factory_request',
  'store_list',
  'store_get',
  'store_put',
  'store_delete',
  'run_note',
  'knowledge_propose',
  'setup_list',
  'setup_run_step',
  'setup_run_command',
  'imported_list',
  'imported_read',
  'imported_file',
  'imported_propose_project',
  'browser_navigate',
  'browser_read',
  'browser_click',
  'browser_type',
  'browser_screenshot',
  'browser_console',
  'sim_list',
  'sim_boot',
  'sim_launch',
  'sim_screenshot',
  'sim_tap',
  'sim_swipe',
  'sim_pinch',
  'sim_type',
  'sim_key',
  'sim_button',
  'sim_open_url',
  'sim_appearance',
] as const;
export type KestrelToolName = (typeof KESTREL_TOOLS)[number];

/** A direct Vault read is returned to the agent alone. Its transcript activity gets a receipt. */
export const vaultReadDetail = (name: string, failed: boolean): string | null =>
  name === 'mcp__kestrel__vault_read' ? (failed ? 'Vault value was not delivered.' : 'Vault value delivered to the agent.') : null;

/** Claude gets these schemas immediately. Keep spawn visible even when the agent never searches.
 *  A new tool is discoverable by default. Loading one up front requires an explicit budget decision. */
const EAGER_TOOLS: readonly KestrelToolName[] = [
  'list_projects', 'delegate', 'spawn', 'ask_session', 'offer_pr_workflow', 'next_step', 'send_file', 'knowledge_search',
];

/** A session with a required final action should never have to look up how to finish. */
export const FINAL_ACTIONS = [
  'post_review', 'job_report', 'stage_report', 'verify_report', 'factory_draft', 'foreman_route',
] as const satisfies readonly KestrelToolName[];

/** The Claude SDK's alwaysLoad hint only. Registration and authorization are independent. */
export function loadsWithSession(name: string, sessionTools: readonly KestrelToolName[] = []): boolean {
  return EAGER_TOOLS.some((tool) => tool === name) || sessionTools.some((tool) => tool === name);
}

/** What a Kestrel tool call gives back to the agent: plain text, never an exception. */
export interface ToolResult {
  text: string;
  isError?: boolean;
  /** A picture for the agent to see as well (base64). It is shown in the conversation too. */
  image?: { mediaType: string; data: string };
}

export interface ProjectInfo {
  name: string;
  /** The default directory's path; null when the project has none yet. */
  path: string | null;
  isGit: boolean;
  /** Every directory, the default first. */
  folders: { name: string; path: string; isGit: boolean }[];
  /** The account's other computers that have it or would clone it, and whether each takes work now (shared/delegate-computers.ts). */
  computers?: ComputerRow[];
}

/** A project only other computers of the account have: work goes there with `delegate`'s or `spawn`'s `machine`. */
export interface ElsewhereProjectInfo {
  name: string;
  here: false;
  computers: ComputerRow[];
}

/** What an agent may ask Kestrel for, on behalf of one session. Built per session by the runtime. */
export interface KestrelToolHost {
  /** Whether Factories is switched on for the account (shared/factories-switch.ts); absent: on (a test's host). Its tools refuse while off. */
  factoriesOn?(): boolean;
  vaultRead?(name: string): Promise<ToolResult>;
  jobTool?(action: 'list' | 'read' | 'propose' | 'preflight' | 'run' | 'pause', args: Record<string, unknown>): Promise<ToolResult>;
  jobReport?(report: { outcome: 'ok' | 'failed'; summary: string }): Promise<ToolResult>;
  /** The registered projects; on a worker node, then the account's projects it has not cloned (`cloned: false`, worker-nodes.md 9.3). */
  listProjects(): Promise<(ProjectInfo | NotClonedRow | ElsewhereProjectInfo)[]>;
  /** Register a folder the agent found on disk as a project, after the user approves. */
  addProject(args: { path: string; name?: string }): Promise<ToolResult>;
  /** The caller is finished with this work and all of it belongs in another project: start a linked session there and stop here. It does not report back. */
  handoff(args: { project: string; folder?: string; summary: string; agent?: string; model?: string; effort?: string; archive_self?: boolean; title?: string; machine?: string }): Promise<ToolResult>;
  /**
   * A session with no project moves itself into one, keeping its conversation, after the user approves. One that works
   * for a followup's run is moved by the run's orchestrator instead, which names it in `session`.
   */
  moveToProject(args: { project: string; folder?: string; reason?: string; session?: string }): Promise<ToolResult>;
  /** `start`: the user asked in a message they typed since the card was offered to start the waiting workflow. */
  offerPRWorkflow(args: { title?: string | undefined; body?: string | undefined; base?: string | undefined; start?: boolean | undefined }): Promise<ToolResult>;
  /** `start_review`: the user's first message asked for a review of a pull request; offer to make this a review session. */
  startReview(args: { pull_request: string }): Promise<ToolResult>;
  /** Work for one or more sessions of their own, which report back: one child session each; the caller stays as the orchestrator. `name` and `objective` describe the workstream a split across projects makes. A review task's `session` names one of the caller's own sessions, here or on another computer, whose work is reviewed, at once (issues 140, 141). */
  delegate(args: { tasks: { project?: string; folder?: string; brief?: string; agent?: string; model?: string; effort?: string; role?: string; title?: string; machine?: string; needs?: import('../computers/abilities.ts').Ability[]; session?: string; worktree?: string; completion?: import('./turn-reports.ts').CompletionMode }[]; name?: string; objective?: string }): Promise<ToolResult>;
  /** An unrelated new task in a project. No link. */
  spawn(args: { project: string; folder?: string; brief: string; agent?: string; model?: string; effort?: string; role?: string; title?: string; machine?: string; needs?: import('../computers/abilities.ts').Ability[] }): Promise<ToolResult>;
  /** Send work to a session that already exists (the one whose worktree needs the change); the caller is told when it finishes its turn. */
  askSession(args: { session: string; message: string; completion?: import('./turn-reports.ts').CompletionMode }): Promise<ToolResult>;
  /** A note for a session of the same workstream, or one linked to this one: information for the turn it is on (shared/notes.ts). */
  sendNote(args: { session: string; note: string }): Promise<ToolResult>;
  /** State of the caller's own sessions (or one of them). */
  sessionStatus(args: { id?: string }): Promise<ToolResult>;
  completeSessions(args: { sessions: string[] }): Promise<ToolResult>;
  /** The lead of a workstream says the whole task is finished: the workstream is marked complete. Nothing is archived, moved or stopped. */
  completeWorkstream(args: Record<string, never>): Promise<ToolResult>;
  /** The caller, in a workstream, waits on another session of it (shown on the workstream page) and is told when that one finishes; `clear` ends the caller's own wait on it. It does not block. */
  waitFor(args: { session?: string; reason?: string; clear?: boolean }): Promise<ToolResult>;
  /** Archive a session: this one when its turn ends, one it started or one of a workstream it leads at once, any other on the user's yes. Never stops, deletes or restores. */
  archiveSession(args: { session?: string; sessions?: string[]; reason?: string }): Promise<ToolResult>;
  /** Bring an existing independent session under the caller after user approval. */
  foldSession(args: { session: string }): Promise<ToolResult>;
  /** Stop the running turn of one of the caller's own sessions (started by it, or in a workstream it leads), as the user's Stop does; any other is refused. Never the sessions under it. */
  stopSession(args: { session: string; reason: string }): Promise<ToolResult>;
  /** Merge a finished part the caller started with a worktree of its own into the caller's branch (shared/own-worktree.ts); a conflict changes nothing. */
  /** The caller's Scope of Work (shared/scope-of-work.ts): read it, move or remove its queued parts, set the out-of-scope lines. */
  scopeOfWork(args: { action?: string; part?: string; parts?: string[]; by?: number; lines?: string[] }): Promise<ToolResult>;
  mergePart(args: { session?: string }): Promise<ToolResult>;
  /** Rename one of the caller's own sessions (session-controls.ts); its title is checked as a delegate task's is. */
  renameSession(args: { session: string; title: string }): Promise<ToolResult>;
  /** Restore one of the caller's own archived sessions as the user's Restore does, with what its archive took along. */
  restoreSession(args: { session: string; reason?: string }): Promise<ToolResult>;
  /** Compact the conversation of one of the caller's own sessions, as the context popup's Compact does. */
  compactSession(args: { session: string }): Promise<ToolResult>;
  /** List, stop or retry the commands of one of the caller's own sessions, or stop all its background work. */
  sessionCommands(args: { session: string; action: string; command?: string; reason?: string }): Promise<ToolResult>;
  /** Take back the messages the caller queued in a session (ask_session, send_note) that it has not been given yet. */
  takeBackMessages(args: { session: string }): Promise<ToolResult>;
  /** Draw something in the conversation: an SVG picture or a small HTML page. */
  showWidget(args: WidgetCard): Promise<ToolResult>;
  /** Put a file the agent made in front of the user. */
  sendFile(args: { path: string; caption?: string; reply?: string }): Promise<ToolResult>;
  /** Kestrel Artifacts (artifacts/tools.ts): keep a file as an artifact or its next version, list, fetch, remove what this session made. */
  artifactSave?(args: { path: string; name?: string; scope?: string; description?: string; expires_at?: string; expires_in_days?: number; expires_in_hours?: number }): Promise<ToolResult>;
  artifactList?(args: { scope?: string; words?: string; page?: number }): Promise<ToolResult>;
  artifactRead?(args: { name: string; scope?: string; version?: string | number }): Promise<ToolResult>;
  artifactRemove?(args: { name: string; scope?: string }): Promise<ToolResult>;
  /** End the turn with where things stand and replies the user can pick. */
  nextStep(args: { recap: string; headline?: string; details?: string; ask?: string; replies?: string[] }): Promise<ToolResult>;
  /** Hand over a finished review of somebody else's pull request; the user posts it (review-requests/reply.ts). */
  postReview(args: { verdict?: unknown; summary?: unknown; findings?: unknown; earlier?: unknown }): Promise<ToolResult>;
  /** Drop an optional action into the conversation (suggestions/service.ts). Never waits for the user. */
  suggest(args: { kind: string } & Record<string, unknown>): Promise<ToolResult>;
  /** A ticket as the tracker has it now (status, description, criteria, comments): the session's own, or a listed one named by `key`. Read only. */
  ticketList?(args: import('../tickets/tickets.ts').TicketListQuery): Promise<ToolResult>;
  ticketRead(args?: { key?: string }): Promise<ToolResult>;
  /** Propose a change to the session's ticket (In progress, In review, a comment), as a `ticket` suggestion: never waits for the user. */
  ticketUpdate(args: { change: string; key?: string; body?: string; reason?: string }): Promise<ToolResult>;
  /** The followups this session offered or was started from, each item numbered. Read only. */
  followupRead(): Promise<ToolResult>;
  /** Check (or uncheck) one item of such a followup: the item it was started from, or any item of one it offered. */
  /** `item`: its key. A number (its place in the list) is taken only where it can mean one item. */
  followupCheck(args: { followup: string; item: string | number; checked?: boolean; result?: string }): Promise<ToolResult>;
  /** Archive (or restore) a followup it offered, or the one it was started from once nothing on it is open. */
  followupArchive(args: { followup: string; archived?: boolean }): Promise<ToolResult>;
  /** The plan a session that reviews a followup's list proposes; refused, with everything to mend, when it cannot be used. */
  followupPlan(args: Record<string, unknown>): Promise<ToolResult>;
  /** Proposes a change to a run its orchestrator was asked for by the user: a card, and nothing written until they accept it. */
  followupChange(args: { track?: { name: string; items: { text: string; context?: string }[]; project?: string; step?: string }; item?: { text: string; context?: string; track?: string; project?: string; step?: string }; remove?: { item: string; delete?: boolean } }): Promise<ToolResult>;
  /** Brings a run's finished work together: asked for by its orchestrator, handed in by the session that did it. */
  followupCombine(args: { project?: string; track?: string; items?: string[]; finished?: { title?: string; checks: string }; problem?: string }): Promise<ToolResult>;
  /** The entries of the knowledge base in use that match a query, as index lines. Read only. */
  knowledgeSearch(args: { query: string }): Promise<ToolResult>;
  /** The account's agents and every role, one short record each (shared/agent-brief.ts `agentListText`). Read only. */
  agentList(): Promise<ToolResult>;
  /** One agent of the account's book, whole, by its id or name. Read only. */
  agentRead(args: { agent: string }): Promise<ToolResult>;
  /** One lesson for this session's agent or a child's (agent-book/learn.ts): proposed on a card in Ask first, kept with a line and Undo in Keep, and prune. */
  agentLearn(args: { lesson: string; taught_by: string; user_in?: 'caller' | 'target'; what?: string; session?: string; where?: string; project?: string; path?: string }): Promise<ToolResult>;
  /** `verify_report`: a part whose role is of kind verify hands over what it tried (verify-reports.ts). */
  verifyReport(args: { claims?: unknown; summary?: unknown }): Promise<ToolResult>;
  /** `stage_report` (workflows/runner.ts `report`): a stage of a run under way says how it ended and where the work goes next. */
  stageReport(args: { outcome: string; to?: string; headline: string; summary: string; evidence?: string[]; values?: Record<string, unknown>; card?: Record<string, unknown> }): Promise<ToolResult>;
  /** `workflow_list`, `workflow_read`: the account's workflows and one whole, with its runs. Read only. */
  workflowList(): Promise<ToolResult>;
  workflowRead(args: { workflow: string }): Promise<ToolResult>;
  /** `workflow_propose` (workflows/tools.ts): a new workflow, or a new version of one, on a card that never blocks. */
  workflowPropose(args: { workflow?: string; definition: string; why?: string; factory?: string }): Promise<ToolResult>;
  /** `workflow_start`: start a run of a workflow from this session, asked by its mode as `delegate` asks. */
  workflowStart(args: { workflow: string; text?: string; options?: Record<string, unknown> }): Promise<ToolResult>;
  /** `agent_propose` (agent-book/propose.ts): a new agent, or a new version of one's instructions, on a card that never blocks. */
  agentPropose(args: { agent?: string; instructions: string; name?: string; role?: string; project?: string; factory?: string; notes?: string; folded_lessons?: string[]; why?: string }): Promise<ToolResult>;
  /** `factory_list`, `factory_read` (factories/tools.ts): the account's factories, The Nest included, and one whole. Read only. */
  factoryList(): Promise<ToolResult>;
  factoryRead(args: { factory: string }): Promise<ToolResult>;
  /** `factory_propose` (factories/tools.ts): a new factory, or a change to one, on a card that never blocks. */
  factoryPropose(args: FactoryProposeArgs): Promise<ToolResult>;
  /** `factory_draft` (factories/drafts.ts): a drafting session hands over its whole draft, checked before it is accepted. */
  factoryDraft(args: import('../factories/factory-draft.ts').FactoryDraftArgs): Promise<ToolResult>;
  /** `foreman_route` (factories/foreman.ts): a factory's foreman says where what arrived goes, once per arrival. */
  foremanRoute(args: ForemanRouteArgs): Promise<ToolResult>;
  /** `factory_request` (factories/requests.ts): a session asks another factory for something: a stage for its run, any other session for itself. */
  factoryRequest(args: FactoryRequestToolArgs): Promise<ToolResult>;
  runNote?(args: { run: string; note: string }): Promise<ToolResult>;
  factoryStore?(args: import('../factories/factory-store-operations.ts').StoreOperation): Promise<ToolResult>;
  /** One entry of the knowledge base, whole. Read only. */
  knowledgeRead(args: { id: string }): Promise<ToolResult>;
  /** Propose an entry, or a correction to one, as a `knowledge` suggestion: never waits for the user, and nothing leaves this computer before they agree. */
  knowledgePropose(args: { title: string; summary: string; body: string; area?: string; applies_to?: string; updates?: string; reason?: string }): Promise<ToolResult>;
  /** This computer's Set up this computer checklist, as text: every line, its state and needs. Read only. */
  setupList(args: Record<string, never>): Promise<ToolResult>;
  /** Run one checklist step, as the page's Run would, after the person's yes on a card. Ask the agent's sessions only. */
  setupRunStep(args: { line: string }): Promise<ToolResult>;
  /** Run one command the agent worked out, as the user, after the person's yes on a card. Ask the agent's sessions only. */
  setupRunCommand(args: { command: string[]; cwd?: string; why: string }): Promise<ToolResult>;
  /** The sessions under IMPORTED, those with no project (or, filtered by a project, its imported sessions not carried on; with show 'failed', those the last imports could not read), a page at a time. Read only (import/sort-tools.ts). */
  importedList(args: { show?: string; filter?: { no_project?: boolean; project?: string; origin?: string; words?: string }; cursor?: string }): Promise<ToolResult>;
  /** A clipped reading of one imported conversation, marked as information. Read only. */
  importedRead(args: { session: string; max_chars?: number }): Promise<ToolResult>;
  /** File imported sessions in projects (or none), through `Workspace.fileImported`: one line with Undo per call. */
  importedFile(args: { moves: { session: string; project: string | null }[] }): Promise<ToolResult>;
  /** Propose a new project (no folder) for several imported sessions, on a card that never blocks. */
  importedProposeProject(args: { name: string; sessions: string[]; reason?: string }): Promise<ToolResult>;
  /** The session's browser pane, which the user watches. See browser-tools.ts. */
  browserNavigate(args: { url: string }): Promise<ToolResult>;
  browserRead(args: { max_chars?: number }): Promise<ToolResult>;
  browserClick(args: { ref: number }): Promise<ToolResult>;
  browserType(args: { ref: number; text: string; submit?: boolean }): Promise<ToolResult>;
  browserScreenshot(): Promise<ToolResult>;
  browserConsole(): Promise<ToolResult>;
  /** The iOS Simulator, driven by the server (works with the session in the background). See sim-tools.ts. */
  simList(): Promise<ToolResult>;
  simBoot(args: { device: string }): Promise<ToolResult>;
  simLaunch(args: { app_path?: string; bundle_id?: string }): Promise<ToolResult>;
  simScreenshot(): Promise<ToolResult>;
  simTap(args: { x: number; y: number; duration_ms?: number }): Promise<ToolResult>;
  simSwipe(args: { x1: number; y1: number; x2: number; y2: number; duration_ms?: number }): Promise<ToolResult>;
  simPinch(args: { x: number; y: number; scale: number; rotation_deg?: number; duration_ms?: number }): Promise<ToolResult>;
  simType(args: { text: string }): Promise<ToolResult>;
  simKey(args: { key: string; modifiers?: ('command' | 'shift' | 'option' | 'control')[] }): Promise<ToolResult>;
  simButton(args: { button: 'home' | 'lock' | 'siri' | 'volume_up' | 'volume_down' | 'shake' }): Promise<ToolResult>;
  simOpenUrl(args: { url: string }): Promise<ToolResult>;
  simAppearance(args: { mode: 'light' | 'dark' }): Promise<ToolResult>;
}

/** An action an agent is about to take, for rules to inspect (annoyances, later). */
export interface ToolAction {
  tool: string;
  input: Record<string, unknown>;
}
export type Intercept = { allow: true } | { allow: false; message: string };

export interface StartOptions {
  /** Opt-in startup diagnostics only. Input includes reads and writes to the prompt cache. */
  instructionChars?: Record<string, number>;
  observeInput?: (input: number, cached: unknown) => void;
  /** Variables from the environment settings (shared/project-env.ts), added to the agent's process; none when absent. */
  env?: Record<string, string>;
  /** Where the agent works: a worktree, a plain folder, or a scratch folder when read-only. */
  directory: string;
  /** Standing instruction for this session (same text for every agent). */
  instruction: string;
  tools: KestrelToolHost;
  /**
   * Tools left out of registration beyond each adapter's read-only restrictions. Includes Factories'
   * tools while it is off and inapplicable session tools for OpenCode. Not reported missing.
   */
  omitTools?: readonly string[];
  /** Which session-specific tools apply to this session, including its final action if any. */
  sessionTools?: readonly KestrelToolName[];
  model?: string;
  /** Reasoning effort, one of the model's `efforts`; absent means the model's own default. */
  effort?: string;
  /** Fast mode on or off; absent leaves it to the agent. Only for a model with `fast`. */
  fast?: boolean;
  /** How much the agent may do without asking. `readonly` means no edits and no commands;
   *  `readableDirectories` can still be read. */
  permission: PermissionLevel;
  readableDirectories?: string[];
  /**
   * Hold this session's shell commands to its own folder, as its file edits already are: set for a
   * session another session started (handoff, delegate, spawn). An agent that cannot do it itself
   * ignores it (Codex sandboxes every session's commands already).
   */
  confineShell?: boolean;
  /**
   * Whether this computer can sandbox commands (agents/claude/sandbox-support.ts), set with
   * `confineShell`. Absent means it can. Where it cannot (Windows; Linux without bubblewrap), a
   * confined Claude session runs no command without asking, and the card says why.
   */
  sandboxSupport?: SandboxSupport;
  /**
   * The user already chose "Allow all outside the sandbox" in this session: its commands that
   * leave the sandbox run without asking, from its first turn after a restart too.
   */
  outsideAllowed?: boolean;
  /**
   * For a session another session started: whether its commands that leave the sandbox run without asking because the
   * user switched on "Sessions started by another session may run commands outside their sandbox" and the session that
   * started it would not be asked (shared/sandbox-inherit.ts; issue 74). Read at each such command, so the switch and
   * the modes above it count as they are then. Absent for a session the user started.
   */
  outsideInherit?: OutsideInherit;
  /** The always-allowed list (Settings → Workflow): its folders widen the sandbox, its commands skip the card. */
  sandboxAllow?: SandboxAllowAccess;
  /**
   * Kestrel's own credential files (shared/protected-files.ts), resolved, set with `confineShell`: a Claude
   * child's sandbox cannot read them, and `intercept` refuses any call that reads, searches or names them.
   */
  protectedFiles?: string[];
  /** What a confined session's sandbox lets through so a signed commit works (shared/commit-signing.ts); absent when its repository does not sign or the user switched it off. */
  commitSigning?: SigningAccess;
  /**
   * What of the user's own agent setup this session gets. Absent means none of it: the session
   * runs isolated, with only Kestrel's tools.
   */
  setup?: {
    /** Load the user's instructions, skills, commands and hooks. */
    loadSettings: boolean;
    /** The session works in a project, so that project's own settings apply too. */
    inProject: boolean;
    /** The user's MCP servers switched on for this project, by name, with their configuration. */
    mcpServers: Record<string, Record<string, unknown>>;
    /** Which of them are from Kestrel's own list (shared/mcp-servers.ts), for the header: names and what they lack, never a value. */
    kestrelServers?: HandedServer[];
  };
  /** The name of an element the agent read in the browser pane, by ref, for approval titles. */
  browserElement?: (ref: number) => string | null;
  /** Called before every tool use; `{allow:false}` returns the message to the agent. */
  intercept?: (action: ToolAction) => Promise<Intercept>;
  /**
   * Kestrel's tools served over HTTP for this one session (kestrel-mcp/), for an agent that runs
   * them out of process (Codex). `token` is good for this session's tools only.
   */
  kestrelMcp?: { url: string; token: string };
}

/** One entry in a model picker. `id` is what the agent takes; empty means its default. */
export interface ModelOption {
  id: string;
  label: string;
  description?: string;
  /** Reasoning effort levels the model takes, lowest first; absent when it has none. */
  efforts?: readonly string[];
  /** It can run in fast mode. */
  fast?: boolean;
  /** The agent's canonical id this entry stands for (an alias such as `opus` resolves to one). */
  resolves?: string;
  /** The adapter recommends showing this entry first in the model menu. */
  recommended?: boolean;
  /**
   * Not a model on offer: an id the agent's list does not have, kept so a choice saved under it still has its name
   * and, through `resolves`, the listed model it stands for (former-models.ts). Never a row of a menu.
   */
  former?: true;
}

/** An agent's own answer to which models it offers. */
export interface ModelList {
  models: ModelOption[];
  /** The agent answered for itself; false: a stand-in list. */
  fromSdk: boolean;
  /**
   * Ids the agent does not list but its adapter can place: an alias it still accepts, a model it hides. `resolves` is
   * the canonical id each stands for, as `models` says it. What only that provider's package knows is said here.
   */
  former?: ModelOption[];
  /**
   * The agent answered in full and offers no model to choose (the last one was withdrawn): `models` holds its Default
   * alone and still is its answer. Without this, such a list reads as a listing that failed and the last one stands.
   */
  noneOffered?: true;
}

/**
 * What an agent offers, for the controls under the message box: the UI shows only what is here.
 * Built by the runtime from the adapter (its models, `permissions`, and whether it has `contextUsage`).
 */
export interface AgentCapabilities {
  /** What it offers, then the ids it no longer lists (`former`). For what can be chosen use `offeredModels`. */
  models: ModelOption[];
  fromSdk: boolean;
  /** The permission levels it understands; the mode menu offers only these. */
  permissions: readonly PermissionLevel[];
  /** It can say how full a session's context window is. */
  contextUsage: boolean;
}

/**
 * A file the user attached to a message, as an agent gets it: `file` is where Kestrel stored it
 * (the session's attachments folder, which the session may read). Each adapter decides how the
 * model sees it: Claude gets pictures and PDFs as content (agents/claude/content.ts); an agent
 * that cannot take them gets the note from agents/attachment-note.ts and reads the file itself.
 */
export interface AgentAttachment {
  name: string;
  mediaType: string;
  size: number;
  kind: 'image' | 'file';
  file: string;
}

/** A message the user wrote while a turn runs, handed to the agent at once (`AgentHandle.sendNow`). */
export interface MidTurnMessage {
  /** Kestrel's id for it: what `picked-up` and `unread` name. */
  id: string;
  text: string;
  attachments?: readonly AgentAttachment[];
}

export interface AgentHandle {
  /** The agent's own id for the conversation; what `resume` needs. Known after `started`. */
  agentSessionId(): string | null;
  /** True while a turn is running: the agent is generating or running a tool. Not while it only waits on background work (`phase`). */
  busy(): boolean;
  /** Send a message (its text and any files attached to it) and run a turn. Refuses (throws) while busy; quiet on background work, the message goes into the live run. */
  send(text: string, attachments?: readonly AgentAttachment[]): void;
  /**
   * Optional (0.0.18). Give the agent a message while its turn runs (`busy()`), by the agent's own
   * means, for it to take into account as soon as it can within that same turn (Claude: its streaming
   * input; Codex: `turn/steer`). Resolves true once the agent has it, false when it cannot take one at
   * this moment (no turn running, the turn ending); never rejects for that. On false Kestrel holds the
   * message and sends it when it can, at the latest as the next turn. When the agent reads it, the
   * handle sends `picked-up` with `message.id`, where the agent can tell; one it took and never read
   * before its run ended is listed in `unread`. Absent: every message written during a turn is held
   * and sent as the next turn, as before 0.0.18, so an adapter written without it works unchanged.
   */
  sendNow?(message: MidTurnMessage): Promise<boolean>;
  /** Answer a pending `needs-input`. Throws if there is no such request. */
  answer(requestId: string, answer: InputAnswer): void;
  /** End the running turn. Pending requests are denied. The session can be resumed later. Claude: ends any background work too. */
  stop(): Promise<void>;
  /** End an unresponsive process without waiting for its control protocol. */
  terminate?(): void;
  /**
   * Compact the conversation by the agent's own means, as a turn of its own that ends like any other
   * (Claude: its `/compact` command; Codex: `thread/compact/start`; OpenCode: `session.summarize`).
   * Throws while busy, as `send` does. Absent: the agent cannot compact a conversation from Kestrel.
   */
  compact?(): void;
  /** End the agent's process too, for an agent that keeps one per session. The handle is not used again. */
  close?(): Promise<void>;
  /**
   * Stop one piece of background work (a `background-tasks` entry) while its run lasts. Rejects with
   * a reason the user can read when it cannot, as a `BackgroundStopFailed` when the agent can say
   * why (so Kestrel can end the process itself, or show the row as ended). Absent: the agent has no
   * such work to stop.
   */
  stopBackgroundTask?(taskId: string): Promise<void>;
  /** The end of what one piece of background work printed (at most the last 8 KiB, raw). Rejects with a reason when the agent cannot say. */
  backgroundOutput?(taskId: string): Promise<{ text: string; truncated: boolean }>;
}

export interface AgentAdapter {
  readonly agent: Agent;
  /** The models this agent offers right now, from the agent itself where it can say. */
  models(): Promise<ModelList>;
  /**
   * The account's plan limits now, asked of the agent without a session and without running a turn
   * (shared/plan-usage.ts); null when it cannot say. Absent: the agent reports none this way. Never rejects.
   */
  planUsage?(): Promise<PlanUsage | null>;
  /** Begin a new conversation and run its first turn (the prompt and any files attached to it). */
  start(options: StartOptions, prompt: string, emit: (event: AgentEvent) => void, attachments?: readonly AgentAttachment[]): AgentHandle;
  /** Reattach to an earlier conversation (after a restart). Nothing runs until `send`. */
  resume(agentSessionId: string, options: StartOptions, emit: (event: AgentEvent) => void): AgentHandle;
  /**
   * Copy a conversation into a new one of the agent's own that `resume` takes (Fork): as it stands,
   * or through the turn whose `turn-point` was `at` (the copy ends with that turn). `from` is the
   * folder the conversation was held in, `to` the folder the copy will work in. Nothing runs.
   * Returns the new conversation's id; rejects with a reason. Absent: the agent cannot fork.
   */
  fork?(agentSessionId: string, where: ForkWhere): Promise<string>;
  /**
   * Whether a session can start now (installed, signed in), and if not, what the user should do.
   * `signIn`: it is not signed in, and `signIn` below can do it from Kestrel. Absent: always.
   */
  availability?(): Promise<AvailabilityAnswer>;
  /**
   * Forget any answer kept about whether it can start, so the next `availability` asks the agent again. A worker
   * node calls it after `kestrel node agents` installed or signed it in (node-control/agents-terminal.ts).
   */
  recheck?(): void;
  /**
   * Signing the agent in from Kestrel, with the agent's own program (sign-in.ts). Absent where that
   * program cannot do it without a terminal of its own: OpenCode signs in to one of many model
   * providers, chosen in its own prompt.
   */
  readonly signIn?: AgentSignIn;
  /** The permission levels it understands. Absent: all of them. */
  readonly permissions?: readonly PermissionLevel[];
  /** How full an idle conversation's context window is, asked without running a turn. Absent when the agent cannot say. */
  contextUsage?(agentSessionId: string, options: StartOptions): Promise<ContextUsage | null>;
  /** The slash commands a session with these options would offer, asked without running a turn. Absent when the agent has none to list. */
  slashCommands?(options: StartOptions): Promise<SlashCommand[] | null>;
  /** The agent's sessions on this computer that Kestrel did not start, for importing (docs/designs/import.md, section 3). Absent: it cannot list them. */
  readonly foreign?: AgentForeign;
}

/**
 * Finding and reading an agent's own sessions. Read only: nothing is started, resumed, forked or
 * changed in the agent's store. Both reject with `Refused` and a reason meant for the Import page when
 * the agent cannot be asked (not installed, will not start), never with an empty answer.
 */
export interface AgentForeign {
  /** Every session of the agent here, less Kestrel's own (`isKestrelOwn`), newest first. */
  list(own: KestrelOwn): Promise<ForeignSession[]>;
  /** One session's conversation, ready for `applyToTranscript` (shared/imported-conversation.ts). */
  read(id: string): Promise<TranscriptAction[]>;
  /**
   * Several sessions' conversations, in the order given, through one agent server for the whole batch
   * (a Codex or OpenCode read is nearly all server start-up; docs/designs/import.md, section 3). `each`
   * hears every id with its conversation, or the reason that one could not be read; answering false
   * stops the batch there. Rejects with `Refused` only when the agent cannot be asked at all.
   */
  readMany(ids: readonly string[], each: (id: string, read: ForeignRead) => Promise<boolean>): Promise<void>;
  /**
   * Whether the agent still has this session here (it was not deleted or cleaned up since it was imported),
   * asked before an imported session is carried on (step 6). Rejects with `Refused` only when the agent cannot be asked.
   */
  has(id: string): Promise<boolean>;
}

/** One session of a batch read: its conversation, or why it could not be read (it is gone, it would not parse). */
export type ForeignRead = { actions: TranscriptAction[] } | { refused: string };

/** The reason a batch read gives for one session, from what reading it threw. */
export const foreignReadRefusal = (error: unknown): ForeignRead => ({ refused: error instanceof Error ? error.message : String(error) });

/** How long one session's read in a batch may take before it fails, so a stuck agent server never holds an import (and its Stop and Undo) for ever. */
export const FOREIGN_READ_MS = 60_000;

/** Why a session of a batch was not read: the agent's server did not answer in time, so it and the rest of the batch fail. */
export const foreignReadTimeout = (agent: string, ms: number): string => `${agent} did not answer within ${Math.max(1, Math.round(ms / 1000))} seconds when asked for this session, so it was not imported. Try it again later.`;

/**
 * A batch read, one session at a time, each within `limitMs`. One that does not answer in time fails with
 * the reason, and so does every one after it without being asked (the server is stuck); the batch then ends,
 * and with it the agent's server.
 */
export async function readEachWithin(ids: readonly string[], each: (id: string, read: ForeignRead) => Promise<boolean>, read: (id: string) => Promise<TranscriptAction[]>, agent: string, limitMs: number): Promise<void> {
  let stuck: string | null = null;
  for (const id of ids) {
    let answer: ForeignRead;
    if (stuck) answer = { refused: stuck };
    else {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), limitMs)));
      const got = await Promise.race([read(id).then((actions): ForeignRead => ({ actions }), foreignReadRefusal), late]).finally(() => clearTimeout(timer));
      if (got === 'late') stuck = foreignReadTimeout(agent, limitMs);
      answer = got === 'late' ? { refused: stuck! } : got;
    }
    if (!(await each(id, answer))) return;
  }
}

/**
 * Why stopping one piece of background work failed: it had already ended (`endedAs` says how), the
 * agent does not know it (`unknown`: a task an earlier process started), the agent did not answer
 * (`no-answer`), or it refused for another reason.
 */
export type StopFailure = 'ended' | 'unknown' | 'no-answer' | 'refused';

export class BackgroundStopFailed extends Error {
  // Fields written out rather than as constructor parameter properties: the UI's tests run this file under Node's
  // type stripping, which supports only erasable TypeScript (ui/tsconfig.json sets erasableSyntaxOnly).
  readonly why: StopFailure;
  readonly endedAs: 'completed' | 'failed' | 'stopped';

  constructor(message: string, why: StopFailure, endedAs: 'completed' | 'failed' | 'stopped' = 'stopped') {
    super(message);
    this.name = 'BackgroundStopFailed';
    this.why = why;
    this.endedAs = endedAs;
  }
}
