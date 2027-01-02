import { isDeepStrictEqual } from 'node:util';
import { ArtifactStore } from './artifacts/store.ts';
import { ArtifactUpkeep } from './artifacts/upkeep.ts';
import { dropCopies, savedCopiesOf, uncommittedInWorktree, type Uncommitted } from './artifacts/copies.ts';
import { ArtifactTools, type ArtifactSession } from './artifacts/tools.ts';
import { artifactsKey } from './artifacts/key.ts';
import { WorkflowArtifacts } from './artifacts/workflow-artifacts.ts';
import { ArtifactCommands } from './artifacts/command.ts';
import type { ArtifactRoutesDeps } from './artifacts/routes.ts';
import { artifactViewOf, type ArtifactLibraryDeps } from './artifacts/library.ts';
import type { ArtifactScopeChoice } from '@kestrel/artifacts';
import { artifactProposalKind, proposalPayload } from './artifacts/proposal-kind.ts';
import { ARTIFACT_PROPOSAL_KIND, asProposalPayload, proposalAnsweredLine } from '@kestrel/artifacts';
import type { Suggestion } from '@kestrel/agent-contract/core';
import { namedArtifacts } from '@kestrel/agent-contract/workflows';
import { artifactName, artifactNameKey, artifactView, currentVersion, isRemoved, keptVersions, scopeKey, type ArtifactRecord, type ArtifactVersion, type ArtifactView } from '@kestrel/agent-contract/artifacts';
import type { PhoneArtifactFacts } from './shared/phone-artifacts.ts';
import type { ArtifactScope } from '@kestrel/agent-contract/artifacts';
import { vaultProjects } from './kestrel-vault/projects.ts';
import { noteRefusal, type RunNoteRequest } from '@kestrel/agent-contract/sessions';
import { withScopeReceipt } from './scope-of-work/receipts.ts';
import { textHasKey } from '@kestrel/agent-contract/connect';
import { defaultFactoryOf, factoriesOfProject, factoryNamed as findFactory } from '@kestrel/agent-contract/factories';
import { STORE_VALUE_WORDS, storeOperation, type StoreOperation } from '@kestrel/agent-contract/factories';
import { Runner } from './background/runner.ts';
import type { StoreBrowser } from './factories/store-browse.ts';
import type { StoreEditor } from './factories/store-edit.ts';
import { ScopeQueue } from './scope-of-work/queue.ts';
import { JOB_CARD, Refused } from '@kestrel/agent-contract/core';
import { jobCard } from './jobs/tool-cards.ts';
import type { JobsScheduler } from './jobs/scheduler.ts';
// Runs real agent sessions: creates the worktree, starts the adapter, keeps the live transcript,
// stores it, and files the session from git evidence. Streaming output leaves here on its own
// channel (`onLive`) and never goes through the workspace state.
//
// `SessionRuntime` is the one facade callers use. It owns the live records, the live channel and
// the side-effect chain, and hands the rest to the slices under `runtime/`, each given the part of
// `runtime/host.ts` it needs: `runtime/bring-up.ts` (starting, resuming and child sessions),
// `runtime/turns.ts` (the user's side of a turn: replies, the queue, cards, Stop),
// `runtime/events.ts` (what the agent reports, and a turn's end), `runtime/agent-options.ts` (an
// agent's options and the edit check), `runtime/agent-info.ts` (models, capabilities, slash
// commands, context use) and `runtime/session-worktrees.ts` (deleting sessions, discarding
// worktrees, Settings → Worktrees).
//
// The pieces around those: `runtime/record.ts` (the in-memory record of a session),
// `runtime/projects.ts` (registering folders), `runtime/upkeep.ts` (throttled storing, file
// refresh and row notes), `runtime/titling.ts` (short generated titles), `runtime/workdir.ts`
// (a new session's worktree, named from its title), `runtime/start-options.ts` (an agent's
// start options, the plain-folder rule, restart recovery), `delegation.ts`
// (handoff, delegate, spawn), `display.ts` (widgets, files, next steps and pictures shown in the
// conversation), `suggestions/` (optional actions the agent drops in), `browser-tools.ts` (the browser
// pane, driven through the window that shows it) and `sim-tools.ts` (the iOS Simulator, driven by the server itself).
import { startersOf } from './runtime/outside-inherit.ts';
import { leavesSandboxUnasked } from '@kestrel/settings';
import { Imports } from './import/imports.ts';
import { kestrelDataDirs } from '@kestrel/agent-host/data-dir';
import type { NodeUpdateOps } from './node-update/updater.ts';
import type { NodeSettingsOps } from './node-settings/service.ts';
import { PlanUsageStore } from './plan-usage.ts';
import type { McpServerStore } from './mcp-servers/store.ts';
import { McpStatuses } from './mcp-servers/status.ts';
import type { VaultSync } from './kestrel-vault/sync.ts';
import { finishedProposal, pullRequestProposals } from './tickets/moments.ts';
import { sameTag } from '@kestrel/session-tags';
import { commentOnPR, markReady } from './pull-requests/create.ts';
import { hostTerms, type RunAuthority, type RunPolicy } from '@kestrel/agent-contract/core';
import { reviewRequestKey } from '@kestrel/agent-contract/reviews';
import { channelSecretOf } from '@kestrel/agent-contract/factories';
import { ChannelsService } from './notify-channels/service.ts';
import { policyInForce, runPartOf, type RunPart, runWork, workflowsOf } from '@kestrel/factories';
import { fetchTransport } from './workflows/notify-send.ts';
import type { RequestHome } from './review-requests/convert.ts';
import { githubCommands } from './pull-requests/github.ts';
import { gitlabCommands } from './pull-requests/gitlab.ts';
import { runMayMerge, runOwnsRequestsOf, RunPublications } from './pull-requests/request-actions.ts';
import { REVIEW_KIND, reviewKind } from './suggestions/review-kind.ts';
import type { RequestLink } from '@kestrel/agent-contract/core';
import { REVIEW_ASKED, REVIEW_STARTS, type Guest, type Review } from '@kestrel/factories';
import { offeredModels, offersReview, presetSummary, startsReviewAlone, type ModelNamer, type ModelPreset } from '@kestrel/agent-contract';
import type { RoleRun } from '@kestrel/agent-contract/core';
import { AgentsService } from './agent-book/service.ts';
import { agentListText, agentReadText, learnText, partMayWrite, withLearnText, type LessonPlaces } from '@kestrel/agent-host/shared/agent-brief';
import { notesPathOf } from '@kestrel/agent-contract/sessions';
import { AgentNotes, onDefaultBranch } from './agent-book/notes.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentAdapter, AgentCapabilities, InputAnswer, InputRequest, Intercept, KestrelToolHost, ToolAction, ToolResult } from '@kestrel/agent-contract';
import { AttachmentStore } from './attachments/store.ts';
import { ProjectFileStore } from './project-material/files.ts';
import { AccountMaterial } from './project-material/across.ts';
import { noteTurnEnd } from './bearings/turn-ends.ts';
import type { HeldProjectFiles } from './connect/link/project-files-held.ts';
import type { ElsewherePort } from './delegate-elsewhere/port.ts';
import { ElsewhereReports } from './delegate-elsewhere/reports.ts';
import { withExpect, withoutExpect } from '@kestrel/agent-contract/delegation';
import { BaseRefresh } from './base-refresh.ts';
import { BrowserBridge } from './browser-bridge.ts';
import { BrowserTools } from './browser-tools.ts';
import { shotsDirOf } from './browser-shots.ts';
import { HeadlessBrowser } from './headless-browser/headless.ts';
import { browserPin, locateNodeBrowser, NodeBrowserSetting } from './headless-browser/locate.ts';
import { computerWords, noBrowserRefusal, type NodeBrowser } from '@kestrel/agent-contract/computers';
import type { Platform } from '@kestrel/agent-contract/core';
import { needsWindow, type WindowRefusals } from './shared/no-window.ts';
import { CommitSigning } from './commit-signing/prefs.ts';
import { CrashReports } from './crash-reports/prefs.ts';
import { Delegation, reportOf, type ChildOrigin } from './delegation.ts';
import { VerifyReports } from './verify-reports.ts';
import { verifyCounts } from '@kestrel/agent-contract/reviews';
import { verifyKind } from './suggestions/verify-kind.ts';
import { gateKind } from './workflows/gate-kind.ts';
import { cardKind } from './workflows/card-kind.ts';
import { foremanKind } from './factories/foreman-kind.ts';
import { kestrelWorkflowHost } from './workflows/kestrel-host.ts';
import { WorkflowRunner, type WorkflowHost } from './workflows/runner.ts';
import { controlArgsOf } from './workflows/run-controls.ts';
import { registerRunOps } from './workflows/held-ops.ts';
import { registerNodeSettingsOps } from './node-settings/held-ops.ts';
import { FoundServers } from './mcp-servers/found.ts';
import { registerMcpServerOps } from './mcp-servers/held-ops.ts';
import { registerRemoteStartOps, registerStartOps } from './remote-starts/held-ops.ts';
import { registerSetupValueOps, type SetupValueOpsDeps } from './setup-values/held-ops.ts';
import { registerHookOps } from './workflows/inputs/held-ops.ts';
import { registerProjectOps } from './projects/held-ops.ts';
import { projectPath } from '@kestrel/agent-contract/projects';
import { switchableHere } from './mcp-servers/switchable.ts';
import { RunLeads } from './workflows/run-lead.ts';
import { registerFactoryOps } from './factories/held-ops.ts';
import { registerJobOps } from './jobs/held-ops.ts';
import { remoteStartsOff } from './remote-starts/prefs.ts';
import { HeldFunnel, NotAnswered, registerComputers } from '@kestrel/held';
import { registerSessionOps, sessionHolder } from './sessions/held-ops.ts';
import { registerFollowupOps } from './followups/held-ops.ts';
import { registerWorkstreamOps } from './workstreams/held-ops.ts';
import { registerAttachmentOps } from './attachments/held-ops.ts';
import type { SessionRoute } from './session-routes.ts';
import { registerDelegateOps } from './delegate-elsewhere/held-ops.ts';
import { registerListOps, type ListReader } from './connect/held-ops.ts';
import { registerReviewStartOps, type ReviewStartDeps } from './review-requests/held-ops.ts';
import type { StartReceiver } from './remote-starts/receive.ts';
import { registerTerminalOps } from './terminals/held-ops.ts';
import { StepActions, ticketCardStand } from './workflows/step-actions.ts';
import { stepDeps } from './workflows/step-host.ts';
import { Foreman } from './factories/foreman.ts';
import { FactoryRequests, type RequestingSession } from './factories/requests.ts';
import { otherFactoryNudge, factoryRequestReply } from '@kestrel/agent-contract/factories';
import { FactoryDrafts } from './factories/drafts.ts';
import { kestrelToolName } from '@kestrel/provider-claude/adapter/map';
import type { FactoryHooks } from './workflows/inputs/hooks-service.ts';
import type { HookCounts } from './workflows/inputs/hook.ts';
import type { InputNote } from './workflows/inputs/sources.ts';
import type { Intake } from './workflows/inputs/intake.ts';
import { WorkflowsService } from './workflows/service.ts';
import { FactoriesService } from './factories/service.ts';
import { FindingActions } from './finding-actions.ts';
import { ReviewEndActions } from './review-end.ts';
import { Asides } from './asides.ts';
import { ReviewAutopilot } from './review-requests/autopilot.ts';
import { reviewAnchors } from './review-requests/anchors.ts';
import { ASIDE_TOOL_REFUSAL, ASIDE_TOOLS } from '@kestrel/agent-contract/sessions';
import { Display } from './display.ts';
import { followupKind } from './suggestions/followup-kind.ts';
import { replyIdOf, turnSpans } from '@kestrel/agent-contract';
import { Forks } from './fork.ts';
import { GitPrefs } from './git-settings/prefs.ts';
import { READ_ONLY_OMITTED, type McpSessions } from './kestrel-mcp.ts';
import { runsKeepingItOn, switchOffRefusal, toolsOffWhen } from '@kestrel/factories';
import { isBuiltInWorkflow } from '@kestrel/agent-contract/reviews';
import { AGENT_LABEL, type Agent, type Followup, type LivePatch, type Project, type ProjectFolder, type Session, type SessionDetail, type SessionSettings } from '@kestrel/agent-contract/core';
import { OpenIn } from './open-in/prefs.ts';
import { LoadRouting } from './load-routing/service.ts';
import { ProjectEdits } from './project-edits/prefs.ts';
import { CompletionPrefsStore } from './completion-prefs/prefs.ts';
import { followupTools } from './followups/agent-tools.ts';
import { PLAN_NOT_ASKED } from './followups/plans.ts';
import { CHANGE_NOT_YOURS, proposeChange, runChangeKind, type RunChangeDeps } from './followups/change-kind.ts';
import { COMBINE_NOT_YOURS } from './followups/combiner.ts';
import { Knowledge } from './knowledge/service.ts';
import { homedir } from 'node:os';
import { hostPlatform } from '@kestrel/agent-host/host';
import { setupToolsFor } from './setup-actions/agent-tools.ts';
import { nodeRunner } from './setup-actions/io.ts';
import type { SetupSteps } from './setup-actions/steps.ts';
import { KNOWLEDGE_KIND, knowledgeKind } from './suggestions/knowledge-kind.ts';
import { RemoteStarts } from './remote-starts/prefs.ts';
import { StartBase } from './start-base/prefs.ts';
import { CommandsKept } from './commands-kept/prefs.ts';
import { CliProbeDeferred, AgentInfo, type AgentAvailability, type ContextShown, type ModelList } from './runtime/agent-info.ts';
import type { AgentSignIn } from '@kestrel/agent-contract/agent-sign-in';
import { checkFolderFree, editVerdict, optionsFor, startOptions } from './runtime/agent-options.ts';
import { BackgroundWork } from './runtime/background.ts';
import { unmergedCommits } from './own-worktree/merge.ts';
import { launchChild, loadRecord, startSession, type CarriedSaid, type StartRequest } from './runtime/bring-up.ts';
import { githubByNumber, gitlabByNumber } from './pull-requests/by-number.ts';
import { git } from './repository/git-run.ts';
import { commitIsHere, currentBranch, originUrl, uncommittedFiles, type WorktreeStart } from './git.ts';
import { COMMIT_REQUEST } from '@kestrel/code-review';
import { startReview, type StartReviewOptions } from './review-requests/start.ts';
import type { ReviewingComments } from './review-requests/reviewing.ts';
import { ReviewReplies } from './review-requests/reply.ts';
import { ReviewPrefs } from './review-settings/prefs.ts';
import { ColourPrefs } from './colours/prefs.ts';
import { execRunner } from './pull-requests/github.ts';
import type { TitleProvider } from './agents/title-providers.ts';
import { CommitRequired, preparePR, publishPR, validatePRForm, type PRForm } from './pull-requests/create.ts';
import { resolveProvider } from './pull-requests/choose.ts';
import { askGlabAgain, sharedGlabSignIn } from './pull-requests/glab.ts';
import { pullRequestNumberOf } from '@kestrel/code-review';
import type { SessionView } from '@kestrel/agent-contract/core';
import { assertAllowed } from './pull-requests/push.ts';
import { forPerson } from '@kestrel/agent-host/commands';
import { PRWorkflow, type PRWorkflowRecord } from './pull-requests/workflow.ts';
import { GRANT_TAKEN_BACK, grantedWorkflow } from './pull-requests/run-grant.ts';
import type { RunGrant } from './pull-requests/pr-runs.ts';
import { connectCompletionRefusal } from './shared/connect-visibility.ts';
import { COMPLETE_KEPT_OFF } from '@kestrel/agent-contract/connect';
import { endedByUserAt, findWorkflow, workflowInTheWay, workflowLive, writtenSince } from './pull-requests/workflow-records.ts';
import { reviewEndId } from '@kestrel/agent-contract/reviews';
import { PR_STEPS, readPRWorkflow, sessionWorkflows, workflowSteps, type CheckedFollowup, type PRWorkflowChoices } from '@kestrel/agent-contract/reviews';
import { startAskedIn } from './shared/typed-start.ts';
import { draftedWorkflow, NO_WORKFLOW_DRAFT, readWorkflowRemember, savedFromStart, workflowPlan, type WorkflowRemember } from '@kestrel/agent-contract/reviews';
import type { ReviewRequest } from '@kestrel/agent-contract/reviews';
import { moveKind } from './suggestions/move-kind.ts';
import { moveFailed } from './shared/session-move.ts';
import { ARCHIVE_KIND, archiveKind } from './suggestions/archive-kind.ts';
import { completeSessionsKind, completeWorkstreamKind } from './suggestions/complete-sessions-kind.ts';
import { archiveSessionKind } from './suggestions/archive-session-kind.ts';
import { archiveElsewhere, archivesOnAccount } from './arrange-elsewhere.ts';
import { importedFileKind, importedProjectKind, type ImportedKindDeps } from './suggestions/imported-kinds.ts';
import { importedSortTools, type ImportedSortTools } from './import/sort-tools.ts';
import { createProject } from './project-store.ts';
import { StepPresses, TICKET_KIND, ticketKind } from './suggestions/ticket-kind.ts';
import { TICKET_WORK_KIND, ticketWorkKind } from './suggestions/ticket-work-kind.ts';
import { REQUEST_KIND, requestKind } from './suggestions/request-kind.ts';
import { AttentionWatch } from './pull-requests/attention-watch.ts';
import { closeMergedFindings, MergedHistory } from './pull-requests/merged-findings.ts';
import { Autopilot } from './pull-requests/autopilot.ts';
import { currentAutopilot, mergeContextOf, mergeWhenGreen, type MergeAllowed } from './pull-requests/merge-api.ts';
import { cancelConflictCI } from './pull-requests/cancel-conflict-ci.ts';
import type { AutopilotChoice } from './pull-requests/create-api.ts';
import { AUTOPILOT_KIND, autopilotKind } from './suggestions/autopilot-kind.ts';
import { isWanted, type AutopilotPrefs } from '@kestrel/agent-contract/reviews';
import { pipelineKey, type PullRequestStore } from './pull-requests/store.ts';
import { unavailable } from '@kestrel/agent-contract/core';
import { requestAttention } from '@kestrel/agent-contract/sessions';
import { cardSession, requestCardGone, requestCardHome } from '@kestrel/code-review';
import { ticketMention } from './shared/ticket-mention.ts';
import { NO_SESSION_TICKETS, type SessionTickets } from './tickets/session.ts';
import { ticketLead, ticketOf, type Ticket } from '@kestrel/agent-contract/tickets';
import { moveRefusal, moveToProject } from './runtime/move-project.ts';
import { Commands } from './runtime/commands.ts';
import { onAgentEvent, showImage } from './runtime/events.ts';
import type { RuntimeHost } from './runtime/host.ts';
import { systemProcesses } from './runtime/kill-task.ts';
import type { MidTurnHost } from './runtime/mid-turn.ts';
import { ensureProject, registerProject } from './runtime/projects.ts';
import { ProjectEnvPrefs } from './project-env/prefs.ts';
import { resolveEnv } from './project-env/resolve.ts';
import { KeepAwake } from './keep-awake/hold.ts';
import { WhoDoesWhatPrefs } from './who-does-what/prefs.ts';
import { CleanupPrefs } from './cleanup/prefs.ts';
import { MergeCleanup, unpushedCommits } from './cleanup/on-merge.ts';
import { AutoCleanup, type CleanupOutcome } from './cleanup/auto.ts';
import { DISK_WARN_BYTES } from '@kestrel/agent-contract/computers';
import { DiskWatch } from './cleanup/disk-watch.ts';
import { AUTO_REMOVED_NOTICE, KEPT_FOR_RETRY, RECENTLY_USED_MS, staleReason, type AutoFacts } from '@kestrel/agent-contract/delegation';
import { defersMergeRemoval, failedRunKeepDays, policyFor } from '@kestrel/settings';
import { sizeText } from '@kestrel/agent-contract/computers';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import { NotifyPrefsStore } from './notifications/prefs.ts';
import { GitDefaultsPrefs } from './git-defaults/prefs.ts';
import { SavedActionsPrefs } from './saved-actions/prefs.ts';
import { ProjectScriptsPrefs } from './project-scripts/prefs.ts';
import { runArchive, type ScriptsHost } from './runtime/project-scripts.ts';
import { scriptFailure, type ScriptOutcome } from '@kestrel/setup';
import type { InboxNews, ReportCard } from '@kestrel/agent-contract/delegation';
import { moreOwed } from './shared/wake-owed.ts';
import { claimTurn, clock, isWorking, lastAgentTextOf, lastTurnTextOf, noteFromText, settleArrival, takeReceipt, waitingNews, type ArrivingReport, type Live } from './runtime/record.ts';
import type { StoredDetail } from './persistence/types.ts';
import { inReplay, WaitingSteps } from './runtime/steps.ts';
import { SessionWorktrees } from './runtime/session-worktrees.ts';
import { assertPlainFolderFree, inSomeoneElsesReview, interruptAfterRestart, seedOpenCards } from './runtime/start-options.ts';
import { openCardsOf, reviewCardsOf } from '@kestrel/agent-contract/sessions';
import { WorkStopper } from './runtime/stop-work.ts';
import { Titler } from './runtime/titling.ts';
import { answerCard, compactTurn, deliverHeldQueue, dropQueued, flushQueue, isUserReply, moveSettings, note, reply, sendQueued, stopTurn, type ReplyOptions } from './runtime/turns.ts';
import type { MessageFrom, NoteOutcome } from '@kestrel/agent-contract/sessions';
import { Upkeep } from './runtime/upkeep.ts';
import type { RuntimeOptions } from './runtime/workdir.ts';
import { folderContext } from './sandbox-allow/context.ts';
import { SandboxAllowList } from './sandbox-allow/store.ts';
import { projectDirectory, scopeFolder, sessionDirectory, sessionFolderOf } from './scope-folder.ts';
import { parseScope } from '@kestrel/agent-contract/core';
import { canRetry, retryMessage, type CommandOutput } from '@kestrel/agent-contract';
import type { ContextUsage } from '@kestrel/agent-contract';
import { isReadOnlyPurpose, type PermissionLevel } from '@kestrel/agent-contract/core';
import { afterTurn, removeQueued, type SessionQueue } from '@kestrel/agent-contract/sessions';
import type { SlashCommand } from '@kestrel/agent-contract';
import type { BulkRemoval } from '@kestrel/agent-contract/delegation';
import { SimTools } from './sim-tools.ts';
import { Simulator } from './simulator.ts';
import { createSuggestions, type Suggestions } from './suggestions/index.ts';
import { SHOWN_TEXT } from './suggestions/service.ts';
import { titleFrom } from './title.ts';
import { appendOutput, applyToTranscript, outputLine, type TranscriptAction } from './transcript.ts';
import type { WorktreeList } from './worktree-cleanup.ts';
import type { Workspace } from './workspace.ts';
import { keepsForRetry, leadElsewhere, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { ADMITTED_WAIT_MS, RESTART_HOLD_MS, RESTART_HOLD_REFUSAL, type QuitSession } from '@kestrel/settings';
import { HELD_TURNS_KEY, HeldTurns, type HeldTurn } from './runtime/held-turns.ts';
import { beginHeldLaunch } from './runtime/bring-up.ts';
import { cloneStart } from './project-clone/clone-start.ts';
import type { ProjectCloner } from './project-clone/clone.ts';
import { MORE_UNDER_IT } from '@kestrel/navigation';
import type { KestrelKind } from '@kestrel/agent-contract/core';
import { sessionGitEnvFor } from './runtime/session-git.ts';
import type { NodeProjectsTools } from './project-clone/mirror.ts';
import type { NodePusher } from './runtime/node-push.ts';
import { DesignReviews, designShotBytes } from './design-reviews.ts';
import { designKind } from './suggestions/design-kind.ts';
import { lessonKind } from './agent-book/lesson-kind.ts';
import { agentProposeTool, proposalKind } from './agent-book/propose.ts';
import { workflowProposalKind, workflowTools } from './workflows/tools.ts';
import { factoryProposalKind, factoryTools } from './factories/tools.ts';
import { NEST_REFUSAL } from '@kestrel/agent-contract/factories';
import { lastModel, remembered } from '@kestrel/agent-contract';
import { destinationRole, sessionAgents, sessionRoleRun, projectOwnsAgent, type AgentScope } from '@kestrel/factories';
import { presetRoleOf, roleNamed } from '@kestrel/agent-contract/core';
import { orchestratorsOf, presetForRole as rolePreset } from '@kestrel/agent-contract';
import { agentLearnTool, lastTypedOf, lessonFactsOf, type LessonFacts } from './agent-book/learn.ts';
import { REDRAW_TEXT } from '@kestrel/factories';

/** Why a safe removal keeps a worktree a workflow run works in (`holdForWorkflow`, `leadsOfUnfinishedRuns`). */
const WORKFLOW_USING_IT = 'a workflow run is using it.';
/** A turn into a worktree a safe removal holds (`removeSafely`). */
const WORKTREE_BEING_REMOVED = 'Kestrel is removing this worktree to free disk. Send it again in a moment: a reply checks it out again.';

export type { ContextShown, ModelList } from './runtime/agent-info.ts';
export type { ReplyOptions } from './runtime/turns.ts';
export type { StartRequest } from './runtime/bring-up.ts';
export { titleFrom, noteFromText };

/** How long a review the Create form asked to start right after its request is waited for before Autopilot stops holding for it. */
export const REVIEW_COMING_MS = 2 * 60_000;

/** A report on its way to a session (`arrive`), for whoever writes it with something of its own. */
export interface Arrival {
  /** The session's record with the report in it, read as it is written. */
  write: { id: string; detail: (stored: StoredDetail) => Partial<StoredDetail> };
  /** The write is over: the report is the session's news now, or, when it failed, nothing of it is left. */
  settle: (kept: boolean) => void;
}

/** The id of a report that may be sent again (`queueNews`). */
export interface Receipt { id: string; again: boolean }

/** A report to keep with a session (`keepReport`, `arrive`). */
export interface KeptReport {
  text: string;
  card?: ReportCard | undefined;
  fromId?: string;
  receipt?: string | undefined;
  /** News it should be woken for, a workflow's outcome, or one that only goes along with its next turn. */
  as: 'wake' | 'workflow' | 'record';
  /** For an archived session: with its next turn once restored, or nobody is told. */
  archived: 'keep' | 'drop';
}

export class SessionRuntime implements McpSessions {
  private readonly records = new Map<string, Live>();
  /**
   * Side effects queued on the sessions' chains (`queue`) that have not ended: what `quiesce()` waits out. Held apart
   * from `records`, so one whose session was deleted meanwhile is still waited for, on the work itself.
   */
  private readonly sideEffects = new Set<Promise<unknown>>();
  private readonly listeners = new Set<(sessionId: string, patch: LivePatch) => void>();
  readonly delegation: Delegation;
  /** Starts the queued parts of every Scope of Work whose orchestrator runs here (scope-of-work/queue.ts). */
  readonly scopeQueue: ScopeQueue;
  followupRuns?: import('./followups/runs.ts').FollowupRuns;
  /** The followups (start-server.ts), for `followup_read`, `followup_check` and `followup_archive`. */
  followups?: import('./followups/service.ts').FollowupsService;
  /** A Design part's result shown on one card before it is built on, the gate and the stop (issue 145). */
  readonly designs: DesignReviews;
  /** A verify part's report, its card and its rounds (verify-reports.ts). */
  readonly verifies: VerifyReports;
  /** The account's workflows and the workflows held here (workflows/service.ts). */
  readonly workflows: WorkflowsService;
  /** The account's factories (factories/service.ts): what a part's agent is looked for in, the routes, the push and the tools. */
  readonly factories: FactoriesService;
  /** What moves this computer's workflows (workflows/runner.ts). */
  readonly workflowRunner: WorkflowRunner;
  /** A standalone installation can still address its own checkout through the computer handler. */
  localComputerId(): string {
    return this.elsewhere?.here()?.id ?? 'local';
  }

  /**
   * The one funnel for every operation on an item one computer of the account holds (@kestrel/held): `perform` runs
   * the same handler here or on the holder. Matt, 2026-12-20: no such operation goes any other way.
   */
  readonly held: HeldFunnel = new HeldFunnel({ port: () => this.elsewhere, nameOf: (id) => this.elsewhere?.computers().find((m) => m.id === id)?.name ?? null });
  /**
   * The session page's routes (session-routes.ts), which the funnel's session operations call on this computer for a
   * window or computer anywhere in the account; attached by the server once it has built them.
   */
  sessionRoute: SessionRoute | null = null;
  /** What takes a start another device asks of this computer (remote-starts/receive.ts), once Kestrel Connect runs. */
  startReceiver: StartReceiver | null = null;
  /** What reads this computer's lists for another device, once Kestrel Connect runs (connect/held-ops.ts). */
  listReader: ListReader | null = null;
  /** What takes a review another device asks of this computer, once Kestrel Connect runs (review-requests/held-ops.ts). */
  reviewStarts: ReviewStartDeps | null = null;
  /** Each factory's foreman (factories/foreman.ts): routes what arrives, and the user's hand on it. */
  readonly foreman: Foreman;
  /** Requests a run sends to another factory, and their outcomes coming back (factories/requests.ts). */
  readonly factoryRequests: FactoryRequests;
  /** This computer's own "Takes factory work", set where the server is started. */
  takesFactoryWork: () => Promise<boolean> = async () => true;
  /** Factories drafted by an agent (factories/drafts.ts): one drafting session per draft, applied on the person's approval. */
  readonly factoryDrafts: FactoryDrafts;
  factoryStoreBin: string | null = null;
  factoryStoreHost: 'app' | 'node' = 'app';
  factoryStoreLocation: (factory: string) => Promise<'local' | 'waiting' | 'account'> = async () => 'local';
  /** What a factory's Data page reads of its store (factories/store-routes.ts). */
  readonly storeBrowser: StoreBrowser;
  readonly storeEditor: StoreEditor;
  /** What starts a workflow from outside a session (workflows/inputs/), set where Kestrel Connect starts. */
  workflowIntake: Intake | null = null;
  /** Making and changing the factories' incoming addresses (workflows/inputs/hooks-service.ts); null with fake data or before start. */
  factoryHooks: FactoryHooks | null = null;
  /** Frames one address dropped here, by reason (never what they held). */
  hookCounts: (factory: string, input: string) => HookCounts = () => ({ dropped: {} });
  /** What a factory's inputs refused lately. */
  inputNotes: (factory: string) => InputNote[] = () => [];
  /** On a worker node, the account's projects it mirrors (project-clone/mirror.ts), handed over once Kestrel Connect is made; null in the app. */
  nodeProjects: NodeProjectsTools | null = null;
  /** The projects kept off Kestrel Connect while it holds anything (on and signed in), or null (start-server.ts): what an imported session's filing line says. */
  private heldKeptOff: () => ((projectId: string | null) => boolean) | null = () => null;
  /** On a worker node, the push of a session's branch when a turn ends (runtime/node-push.ts); null in the app. */
  nodePush: NodePusher | null = null;
  /** The account's other computers (`useElsewhere`); null with no account. */
  elsewhere: ElsewherePort | null = null;
  // Terminal across computers (terminals/across/): a session's terminal opened from another desk of the account. Both sides
  // are made by the server (http.ts, which owns the shells); output goes back on Connect's push path (`terminalPush`,
  // set by the dispatcher while it runs).
  terminalsAcross: import('./terminals/across/index.ts').TerminalsAcross | null = null;
  terminalPush: ((device: string, frame: import('./terminals/across/index.ts').TerminalAcrossFrame) => void) | null = null;
  /** A delegated child's reports for its parent on another computer, held until delivered (delegate-elsewhere/reports.ts). */
  readonly elsewhereReports: ElsewhereReports;
  readonly runLeads: RunLeads;
  /** What the workflow runner asks of the rest of Kestrel (workflows/kestrel-host.ts). */
  private workflowHost!: WorkflowHost;
  /** On a worker node, its update to the version its desktops run (node-update/updater.ts); null in the app. */
  nodeUpdate: NodeUpdateOps | null = null;
  /** On a worker node, the settings another computer may change and its Restart (node-settings/service.ts); null in the app. */
  nodeSettings: NodeSettingsOps | null = null;
  /** Kestrel's own steps waiting on a card, stored so they survive a restart (runtime/steps.ts). */
  readonly steps: WaitingSteps;
  /** What a restart's closed gate keeps to begin afterwards (runtime/held-turns.ts). */
  readonly heldTurns: HeldTurns;
  /** Fork a session: a copy of its conversation in a new session (fork.ts). */
  readonly forks: Forks;
  /** Sidebars about a finding (asides.ts). */
  readonly asides: Asides;
  readonly display: Display;
  readonly browser: BrowserTools;
  /** A worker node's headless browser, its Browser setting and where the tools find it (`browserTools`). Absent in the app. */
  private headless?: HeadlessBrowser;
  private stopHeadlessWatch?: () => void;
  nodeBrowserSetting?: NodeBrowserSetting;
  private nodeBrowserNow?: () => NodeBrowser;
  readonly sim: SimTools;
  /** What needs a window and is refused here, with the reason: nothing in the app, every one on a worker node (shared/no-window.ts). */
  readonly noWindow: WindowRefusals;
  /** This computer's name, as its refusals say it. */
  /** This computer's name as the account shows it ('' when not known). */
  readonly computerName: string;
  /** Generated session titles, in the background (runtime/titling.ts). */
  readonly titler: Titler;
  /** Who may write a pull request's text (agents/title-providers.ts), as Create pull request asks them. */
  private readonly prWriters: readonly TitleProvider[];
  readonly suggestions: Suggestions;
  /** The Allows on workflow steps' ticket cards under way, shared by the ticket kind and the steps (no second change). */
  private readonly stepPresses = new StepPresses();
  private readonly stopReviewOffer: () => void;
  /** The PR store, once handed over (`watchRequestAttention`): what the failed-checks card reads. */
  private prWorkflow?: PRWorkflow;
  private stopPRWorkflowLookup?: () => void;
  private requestStore: PullRequestStore | null = null;
  private attentionWatch: AttentionWatch | null = null;
  private readonly mergedHistory = new MergedHistory();
  /** Autopilot for sessions' pull requests (pull-requests/autopilot.ts); made with the PR store. */
  autopilot: Autopilot | null = null;
  readonly reviewAutopilot: ReviewAutopilot;
  /** Adds a comment to a pull request (pull-requests/create.ts `commentOnPR`); tests pass their own. */
  private readonly requestComment: NonNullable<RuntimeOptions['requestComment']>;
  /** Settings → Git: the branch name prefix new worktrees get (git-settings/prefs.ts). */
  readonly gitPrefs: GitPrefs;
  private readonly baseRefresh: BaseRefresh;
  /** Settings → Workflow: whether an edit to another project's file is refused (project-edits/prefs.ts). */
  readonly projectEdits: ProjectEdits;
  /** Settings → Workflow: work that names no computer goes to the least busy one (load-routing/service.ts). */
  readonly loadRouting: LoadRouting;
  readonly completionPrefs: CompletionPrefsStore;
  /**
   * Which projects are kept off Kestrel Connect, set by the link when it is made (connect/link/start.ts); null where
   * there is none. A workflow started over Connect completes nothing without it.
   */
  connectKeptOff: ((project: string | null) => boolean) | null = null;
  /** Kestrel Connect's page that opens Kestrel (connect/link/connect.ts `openPage`); null before Connect is wired. */
  connectOpenPage: (() => Promise<string | null>) | null = null;
  /** The knowledge base in use (knowledge/service.ts). */
  readonly knowledge: Knowledge;
  /** Whether other devices of the account may start sessions here (A8; Settings → Workflow). */
  readonly remoteStarts: RemoteStarts;
  readonly startBase: StartBase;
  /** Each project's setup and archive scripts (project-scripts/prefs.ts), and what runs them. */
  readonly projectScripts: ScriptsHost;
  /** Variables, .env files and files copied into new worktrees (project-env/prefs.ts). */
  readonly projectEnv: ProjectEnvPrefs;
  readonly mcpServers: McpServerStore | null;
  /** How the account's MCP servers stand on this computer (mcp-servers/status.ts). */
  readonly mcpStatuses: McpStatuses;
  /** The MCP servers set up in other apps on this computer. */
  readonly mcpFound: FoundServers;
  /** Each project's saved actions (saved-actions/prefs.ts); run from a Terminal pane (terminal-socket.ts). */
  readonly savedActions: SavedActionsPrefs;
  /** Each project's base branch and remote (git-defaults/prefs.ts). */
  readonly gitDefaults: GitDefaultsPrefs;
  /** Settings → Workflow → Notifications (notifications/prefs.ts); the UI shows them (ui/src/notifier.ts). */
  readonly notifications: NotifyPrefsStore;
  /** What is done by itself when a session's pull request is merged (cleanup/). */
  readonly cleanupPrefs: CleanupPrefs;
  readonly mergeCleanup: MergeCleanup;
  /** Worktrees removed by themselves when their work is safe elsewhere (cleanup/auto.ts; worker-nodes.md 17.2). */
  readonly autoCleanup: AutoCleanup;
  /** The 30-day purge of removed artifacts, also with no account (artifacts/upkeep.ts). */
  readonly artifactUpkeep: ArtifactUpkeep;
  /** How low the disk is where the worktrees are (cleanup/disk-watch.ts; worker-nodes.md 17.4). */
  readonly diskWatch: DiskWatch;
  private stopDiskWatch: () => void = () => undefined;
  /** Whether a turn runs now, as the last change said: the disk's five-minute look runs only then. */
  private anyRunning = false;
  private readonly stopMergeCleanup: () => void;
  /** The model presets and the "Who does what" table (who-does-what/prefs.ts). */
  readonly whoDoesWhat: WhoDoesWhatPrefs;
  /** The account's agents and the roles the user added (agent-book/service.ts over the workspace's book). */
  readonly agentBook: AgentsService;
  /** The account's notification channels, for Settings → Notifications (notify-channels/service.ts). */
  readonly channels: ChannelsService;
  /** Which projects have each agent's notes file (agent-book/notes.ts). */
  readonly agentNotes: AgentNotes;
  /** Settings → Workflow → Keep awake: holds the Mac awake while any session is working (keep-awake/hold.ts). */
  readonly keepAwake: KeepAwake;
  private readonly stopKeepAwake: () => void;
  /** Settings → Workflow → Commands kept per session (commands-kept/prefs.ts). */
  readonly commandsKept: CommandsKept;
  /** The user's default "Open in" app (Settings → Workflow). */
  readonly openIn: OpenIn;
  /** Settings → Workflow: commands and folders always allowed outside a child's sandbox (sandbox-allow/). */
  readonly sandboxAllow: SandboxAllowList;
  /** Files the user attached to messages (attachments/store.ts). */
  readonly attachments: AttachmentStore;
  /** Kestrel Artifacts on this computer: sealed files and their records (artifacts/store.ts). */
  readonly artifacts: ArtifactStore;
  /** The four artifact tools, one host for every provider (artifacts/tools.ts). */
  private readonly artifactTools: ArtifactTools;
  /** Artifacts and workflows: held scripts, the versions a run keeps, what runs made (artifacts/workflow-artifacts.ts). */
  readonly workflowArtifacts: WorkflowArtifacts;
  /** `kestrel artifacts`, for the node's socket and the app's listener (artifacts/command.ts). */
  readonly artifactCommands: ArtifactCommands;
  /** Each project's files, kept under the data folder and readable by its sessions (project-material/files.ts). */
  readonly projectFiles: ProjectFileStore;
  /** A project's instructions and files across the account's computers (project-material/across.ts). */
  readonly accountMaterial: AccountMaterial;
  /** Reads another computer's held project files (Kestrel Connect, start-server.ts); null without it. */
  private heldProjectFiles: HeldProjectFiles | null = null;
  private readonly simShows = new Set<(sessionId: string, udid: string) => void>();
  private readonly upkeep: Upkeep;
  /** When turns start and end (shared/turns.ts), and when background work was first seen. */
  private readonly now: () => number;
  /** Work each session's agent left running in the background (runtime/background.ts). Live only. */
  readonly background: BackgroundWork;
  /** Every command each session's agent is running or ran (runtime/commands.ts). Live only. */
  readonly commands: Commands;
  /** Settings → Workflow → Commit signing: what a confined session's sandbox lets through to sign (commit-signing/). */
  readonly commitSigning: CommitSigning;
  /** Settings → General → Crash reports: whether a failure in Kestrel is reported (crash-reports/). */
  readonly crashReports: CrashReports;
  /** Settings → Git → Review requests (review-settings/prefs.ts). */
  readonly reviewPrefs: ReviewPrefs;
  /** Settings → Colours: the review and workstream colours, and each tag's (colours/prefs.ts). */
  readonly colours: ColourPrefs;
  /** The "Reviewing" comments on a request (review-requests/reviewing.ts); null where no host is asked. */
  private readonly reviewing: ReviewingComments | null;
  /** The `post_review` tool, and posting a review card to its host (review-requests/reply.ts). */
  readonly reviewReplies: ReviewReplies;
  /** What the user does to one finding of a review card (finding-actions.ts). */
  readonly findingActions: FindingActions;
  readonly reviewEnds: ReviewEndActions;
  /** Stops one command or piece of background work on the user's word (runtime/stop-work.ts). */
  private readonly stopper: WorkStopper;
  /** Which agent each live session runs, for the words the Commands pane uses. */
  private readonly agents = new Map<string, Agent>();
  /** What the slices in runtime/ share (runtime/host.ts). */
  private readonly host: RuntimeHost;
  /** Which kind of server this is (the app or a worker node), as the entry that started it said. */
  private readonly kind: KestrelKind;
  /** Deleting sessions, discarding worktrees, Settings → Worktrees (runtime/session-worktrees.ts). */
  private readonly checkouts: SessionWorktrees;
  /** Models, capabilities, slash commands and context use, asked of the agents (runtime/agent-info.ts). */
  private readonly info: AgentInfo;
  /** Each agent account's plan usage as its sessions last reported it, pushed to every window (plan-usage.ts). */
  readonly planUsage: PlanUsageStore;
  /** Importing sessions made outside Kestrel (import/imports.ts): the Import page's routes. */
  readonly imports: Imports;

  constructor(
    private readonly workspace: Workspace,
    private readonly adapters: Partial<Record<Agent, AgentAdapter>>,
    /** Kestrel's data folder. */
    readonly dataDir: string,
    opts: RuntimeOptions = {},
  ) {
    const simulator = opts.simulator ?? new Simulator({ dataDir });
    this.now = opts.now ?? Date.now;
    this.planUsage = new PlanUsageStore(opts.planUsage);
    this.attachments = new AttachmentStore(dataDir);
    this.projectFiles = new ProjectFileStore(dataDir, workspace.projectMaterial, this.now);
    this.accountMaterial = new AccountMaterial({ workspace, files: this.projectFiles, held: () => this.heldProjectFiles });
    this.background = new BackgroundWork(this.now, (id, patch) => this.emitLive(id, patch));
    this.commandsKept = new CommandsKept(opts.commandsKept);
    this.commands = new Commands(
      this.now,
      (id, patch) => this.emitLive(id, patch),
      (id) => {
        // Stored with the conversation, on the same timer.
        const rec = this.records.get(id);
        if (rec) this.upkeep.schedulePersist(id, rec);
      },
      () => this.commandsKept.current(),
    );
    this.commitSigning = new CommitSigning(opts.commitSigning);
    this.crashReports = new CrashReports(opts.crashReports);
    this.openCardsSeed = new Runner({
      name: 'open session cards',
      failure: 'could not restore open session cards',
      registry: workspace.background,
      pass: async () => {
        await seedOpenCards(workspace, id => this.records.has(id));
        workspace.openCardsRead = true;
      },
    });
    this.reviewPrefs = new ReviewPrefs(opts.reviewPrefs);
    this.colours = new ColourPrefs(opts.colours);
    this.reviewing = opts.reviewing ?? null;
    this.reviewAutopilot = new ReviewAutopilot(workspace, opts.reviewRunner ?? execRunner, git,
      (id, text, reviewTarget) => this.reply(id, text, {}, { autopilot: true, reviewTarget }),
      (id, text) => this.notice(id, text, 'info'),
      (id) => this.restoreWorktree(id));
    this.reviewReplies = new ReviewReplies({
      session: async (id) => (await workspace.state()).sessions.find((s) => s.id === id),
      restoreWorktree: (id) => this.restoreWorktree(id),
      messages: (id) => this.records.get(id)?.messages ?? [],
      showCard: (id, card) => this.showCard(id, card),
      notice: (id, text, level) => this.notice(id, text, level),
      settings: () => this.reviewPrefs.current(),
      byNumber: (host) => (host === 'github' ? githubByNumber(opts.reviewRunner) : gitlabByNumber(opts.reviewRunner)),
      posted: (id, result) => this.reviewAutopilot.posted(id, result),
      run: opts.reviewRunner ?? execRunner,
      now: () => this.now(),
      roundReview: (id, args) => this.delegation.handOverRound(id, args),
      diffAnchors: reviewAnchors,
      reviewTarget: (id) => this.records.get(id)?.reviewTarget,
      signOff: async () => {
        const settings = await this.reviewPrefs.current();
        return settings.signOff ? settings.signOffText : null;
      },
      approved: (id, request) => void this.approvalPosted(id, request).catch((error: unknown) => console.error('[kestrel] could not offer to archive the review session', error)),
    });
    this.findingActions = new FindingActions({
      roundCard: (id, cardId) => this.records.get(id)?.reviewCards[cardId],
      messages: (id) => this.records.get(id)?.messages ?? [],
      showCard: (id, card) => this.showCard(id, card),
      persist: (id) => this.saveRecordNow(id),
      // Asking for fixes is a step of the review, on this card as on the review-end card: Autopilot stays on.
      send: async (id, text, fix, ids, feedback, fixIds) => {
        const sent = await (fix || feedback !== undefined ? this.delegation.sendReviewFix(id, text, ids ?? [], feedback, fixIds) : this.reply(id, text, {}, { autopilot: true }));
        await this.delegation.tellFindingsFeedback(id, text);
        return sent;
      },
      submitted: async (id, endId) => { await this.reviewEnds.settleCard(id, endId); },
      findingsChanged: (id, cardId) => this.reviewEnds.findingsChanged(id, cardId),
    });
    this.reviewEnds = new ReviewEndActions({
      messages: (id) => this.records.get(id)?.messages ?? [],
      showCard: (id, card) => this.showCard(id, card),
      persist: (id) => this.saveRecordNow(id),
      // A step of the review the user started, not the user taking the session back: Autopilot stays on (and holds until its turn ends).
      send: async (id, text, ids) => {
        const sent = await this.delegation.sendReviewFix(id, text, ids);
        await this.delegation.tellFindingsFeedback(id, text);
        return sent;
      },
      stateOf: async (id) => (await workspace.state()).sessions.find((s) => s.id === id) ?? null,
      settle: async (id) => workspace.setState(id, 'done', await this.delegation.doneNote(id, false)),
      closed: (id) => this.delegation.reviewOver(id),
      cancelNext: async (id, end) => {
        if (this.delegation.reviewOf(id)?.reviewerId !== end.reviewerId) return;
        const pilot = await this.workspace.autopilot(id);
        if (this.delegation.reviewOf(id)?.reviewerId === end.reviewerId && isWanted(pilot) && pilot.merge) {
          await this.autopilot?.turnOff(id, 'The review was cancelled.', pilot.runId);
        }
      },
      once: (id, cardId, findingIds, work) => this.findingActions.once(id, cardId, findingIds, work),
    });
    this.stopper = new WorkStopper(this.background, this.commands, opts.processes ?? systemProcesses);
    this.steps = new WaitingSteps(workspace, () => this.now());
    this.steps.onOver = () => this.rested();
    this.heldTurns = new HeldTurns({
      read: () => workspace.readSetting(HELD_TURNS_KEY),
      write: (text, session) => workspace.writeSetting(HELD_TURNS_KEY, text, session),
      admit: () => this.admitTurn(),
      // A person asked for it, before the restart: its commands go before the start's own reading of everything.
      deliver: (turn) => forPerson(() => this.beginHeld(turn)),
      stuck: (turn, reason) => void this.heldStuck(turn.sessionId, reason).catch((error: unknown) => console.error('[kestrel] could not say that a held turn waits', turn.sessionId, error)),
      registry: workspace.background,
      now: () => this.now(),
    });
    // What a test waits out with quiesce() (background/registry.ts): the step chains, and each session's bring-up and
    // side effects. Registered, not changed: the serial queues come later.
    workspace.background.register(this.steps);
    this.storeBrowser = workspace.storeBrowser((factory) => this.factoryStoreLocation(factory));
    this.storeEditor = workspace.storeEditor((factory) => this.factoryStoreLocation(factory));
    workspace.background.register({
      name: 'session-chains',
      busy: () => this.sideEffects.size > 0 || [...this.records.values()].some((rec) => rec.launching !== null),
      settled: async () => {
        for (;;) {
          const launching = [...this.records.values()].flatMap((rec) => (rec.launching ? [rec.launching] : []));
          if (this.sideEffects.size === 0 && launching.length === 0) return;
          await Promise.allSettled([...this.sideEffects, ...launching]);
        }
      },
      describe: () => `session-chains (${this.sideEffects.size} side effects under way)`,
    });
    this.elsewhereReports = new ElsewhereReports({
      workspace,
      registry: workspace.background,
      port: () => this.elsewhere,
      held: () => this.held,
      notice: (id, text, level) => this.notice(id, text, level),
      // A design's screenshots go ahead of its report (design-reviews.ts): a file the designer handed over, or one carried here.
      shotBytes: (shot) => designShotBytes(shot, this.attachments),
      here: () => this.elsewhere?.here()?.name ?? 'another computer',
      designsBack: (id, results) => this.designs.giveBack(id, results),
    });
    // A run's lead on another computer (workflows/run-lead.ts): its events held here until that computer answered.
    this.runLeads = new RunLeads({
      workspace,
      registry: workspace.background,
      held: () => this.held,
      cards: { cardsIn: (id) => this.suggestions.cardsIn(id), raise: (home, about, draft) => this.suggestions.raise(home, about, draft), replace: (card) => this.suggestions.replace(card), raiseForStep: (home, about, args) => this.suggestions.raiseForStep(home, about, args) },
      presses: this.stepPresses,
      nudge: () => this.workflowRunner?.nudgeActions(),
      deliver: (session, text) => this.deliverWorkflowResult(session, text),
      reportWorkflow: (session, orchestrator, text) => this.delegation.reportWorkflow(session, orchestrator, text),
    });
    this.delegation = new Delegation(this, workspace, dataDir);
    // Queued parts of a Scope of Work start themselves, in order, when what they wait for clears (scope-of-work/queue.ts).
    this.scopeQueue = new ScopeQueue({
      book: workspace.scopes,
      isHere: async (id) => { const s = (await workspace.state()).sessions.find((x) => x.id === id); return !!s && !s.runsOn && !s.aside; },
      start: (id, part) => this.delegation.startQueued(id, part),
      designHold: async (id) => (await this.designs.buildHold(id))?.title ?? null,
      tell: (id, text) => this.delegation.deliver(id, text),
      registry: workspace.background,
    });
    workspace.onChange(() => this.scopeQueue.soon());
    this.display = new Display(
      {
        directoryOf: (id) => this.directoryOf(id),
        projectPaths: async () => (await workspace.state()).projects.flatMap((p) => p.folders.map((f) => f.path)),
        attachmentsDir: (id) => this.attachments.sessionDir(id),
        showCard: (id, card) => this.showCard(id, card),
        notice: (id, text, level) => this.notice(id, text, level),
        newsFrom: (id) => this.records.get(id)?.turnNewsFrom ?? [],
      },
      dataDir,
    );
    this.artifacts = new ArtifactStore(workspace.artifactDb, dataDir, artifactsKey(dataDir, opts.artifactsKey ?? null), this.now);
    this.artifactUpkeep = new ArtifactUpkeep(this.artifacts, workspace.background);
    this.artifactTools = new ArtifactTools({
      store: this.artifacts,
      session: (id) => this.artifactSession(id),
      fileFor: (id, path) => this.display.fileFor(id, path),
      attachmentsDir: (id) => this.attachments.sessionDir(id),
      hasCard: (id, cardId) => this.records.get(id)?.messages.some((m) => m.id === cardId) ?? false,
      showCard: (id, card) => this.showCard(id, card),
      scopeName: (scope) => this.artifactScopeName(scope),
      namedNow: (scope, name) => this.workflowArtifacts.namedNow(scope, name),
      proposeHeld: (id, record, version) => this.proposeHeldArtifact(id, record, version),
    });
    this.artifacts.onChange((id) => void this.settleHeldCards(id).catch((error: unknown) => console.error('[kestrel] could not settle a held artifact\'s card', error instanceof Error ? error.message : String(error))));
    // A step waiting for what it links to looks again once a send ended.
    this.artifacts.onSent(() => this.workflowRunner?.nudgeActions());
    this.workflowArtifacts = new WorkflowArtifacts({
      store: this.artifacts,
      workflows: async () => (await this.workflows.view()).workflows,
      computer: () => this.computerName,
      factoriesOn: () => this.agentBook.switch.on,
    });
    this.artifactCommands = new ArtifactCommands({
      store: this.artifacts,
      commandOf: (token) => this.workflowRunner.commandOf(token),
      projectScope: async (given) => {
        const state = await this.workspace.state();
        const project = state.projects.find((p) => (given.id ? p.id === given.id : p.name.toLowerCase() === (given.name ?? '').trim().toLowerCase()));
        if (!project) return null;
        const scoped = (await vaultProjects(this.workspace, this.workflows.machine())).find((p) => p.localId === project.id);
        return scoped ? { id: scoped.id, name: project.name } : null;
      },
      factories: async () => (await this.factories.own()).filter((f) => !f.builtIn).map((f) => ({ id: f.id, name: f.name })),
      factoriesOn: () => this.agentBook.switch.on,
      scopeName: (scope) => this.artifactScopeName(scope),
      namedNow: (scope, name) => this.workflowArtifacts.namedNow(scope, name),
      computer: () => this.computerName,
    });
    this.kind = opts.window?.kind ?? 'app';
    const platform = opts.window?.platform ?? hostPlatform();
    this.noWindow = needsWindow(this.kind, opts.window?.name ?? '', platform);
    this.computerName = opts.window?.name ?? '';
    this.browser = this.browserTools(opts, platform);
    this.sim = new SimTools(
      simulator,
      {
        directoryOf: (id) => this.directoryOf(id),
        notice: (id, text, level) => this.notice(id, text, level),
        show: (id, udid) => this.simShows.forEach((l) => l(id, udid)),
      },
      undefined,
      this.noWindow.simulator,
    );
    this.requestComment = opts.requestComment ?? ((cwd, number, body, host) => commentOnPR(cwd, number, body, { commands: host === 'gitlab' ? gitlabCommands : githubCommands }));
    this.suggestions = createSuggestions(this, workspace, {
      ...opts.suggestions,
      // A delegate child's cards about its pull request are shown on the top of its tree, and go once the request is merged or closed (shared/request-cards.ts).
      homeOf: async (id) => {
        const state = await workspace.state();
        return requestCardHome(id, state.links, state.workstreams, (home) => state.sessions.some((s) => s.id === home));
      },
      inRun: async (id) => (await this.runPart(id)) !== null,
      gone: (suggestion) => requestCardGone(suggestion, this.requestStore?.peek(cardSession(suggestion))),
      kinds: [
        jobCard(() => this.jobsForTools(), (id, line) => {
          void this.reply(id, line, {}, { fromAgent: true }).catch(() => this.notice(id, line, 'info'));
        }, this.modelName),
        followupKind(async (session, turn, proposed) => {
          await this.updateFollowup(session, turn, current => {
            if (!current) return proposed;
            if (current.title === proposed.title && current.items.length === proposed.items.length &&
                current.items.every((item, i) => item.text === proposed.items[i]?.text && (item.depth ?? 0) === (proposed.items[i]?.depth ?? 0) && isDeepStrictEqual(item.decision, proposed.items[i]?.decision))) return current;
            throw new Refused('This turn already has a different saved checklist.');
          });
        }),
        reviewKind({
          who: () => this.whoDoesWhat.current(),
          presetWords: this.presetWords,
          reviewerFor: async (id) => (await this.delegation.reviewerFor(id)).reviewer,
          reviewed: (id, ever) => this.reviewUnderWay(id) || (ever && this.delegation.reviewOf(id) !== null),
          lastAskBeforeFixing: async () => !!(await this.completionPrefs.prefs()).askBeforeFixing,
          start: async (id, merge, choice) => {
            const ask = choice ?? !!(await this.completionPrefs.prefs()).askBeforeFixing;
            const result = await this.startReviewWhenIdle(id, merge, ask);
            if (choice !== undefined) await this.completionPrefs.change({ askBeforeFixing: choice });
            return result;
          },
          // One decision for the review and Autopilot (docs/designs/pr-autopilot.md, "Autopilot and a review of the session's own work").
          autopilotOnCard: (id) => this.autopilotOnReviewCard(id),
          requestBase: (id, number) => this.requestBase(id, number),
          turnOnAutopilot: (id, choice, number) => this.autopilotWithReview(id, choice, number),
          // The card's ticks begin as last answered: kept through Settings → Git → Autopilot's own store.
          rememberTicks: (ticks) => this.gitPrefs.setAutopilot(ticks),
          offerAutopilot: (id, number) => this.offerAutopilotLater(id, number),
          stopOffering: async () => void (await this.whoDoesWhat.set({ ...(await this.whoDoesWhat.current()), reviewOffer: false })),
          startAlone: async () => void (await this.whoDoesWhat.set({ ...(await this.whoDoesWhat.current()), reviewAuto: true })),
        }),
        moveKind({
          where: (projectId, folderId) => this.delegation.whereIs(projectId, folderId),
          refusal: async (id) => {
            const session = (await workspace.state()).sessions.find((s) => s.id === id);
            return session ? this.moveRefusal(session) : 'No such session.';
          },
          move: (id, projectId, folderId) => this.delegation.moveNow(id, projectId, folderId),
          failed: (id, where, reason) => this.notice(id, moveFailed(where, reason), 'error'),
        }),
        ticketKind({
          ticketOf: (id) => this.tickets.ticketOf(id),
          ticketNamed: (key) => this.tickets.named(key),
          moveTo: (key, category) => this.tickets.moveTo(key, category),
          moveBack: (key, to) => this.tickets.moveBack(key, to),
          comment: (key, body) => this.tickets.comment(key, body),
          create: (tracker, ticket) => this.tickets.create(tracker, ticket),
          // A card of a run on another computer, whose lead is here (workflows/run-lead.ts): its answer goes there.
          stepAnswered: (run, step) => {
            const pressed = step?.pressed;
            if (!step?.runOn || step.runOn === this.workflows.machine()) return void this.workflowRunner?.nudgeActions();
            if (!pressed || pressed.keepOpen) return;
            const created = typeof pressed.payload?.created === 'string' ? pressed.payload.created : undefined;
            void this.runLeads.answerTicket(step.runOn, { run, attempt: step.attempt, state: pressed.state === 'answered' ? 'answered' : 'denied', line: pressed.line, ...(created ? { created } : {}) })
              .catch((error: unknown) => console.error('[kestrel] could not hold a ticket card\'s answer for its run', run, error));
          },
          // A run on another computer whose record has not reached this one yet: the card is live (that computer takes its
          // cards down when the run leaves the try, as `run.lead` `stale`).
          stepStand: async ({ run, stage, attempt, runOn }) => {
            const held = await workspace.runs.get(run);
            return !held && runOn && runOn !== this.workflows.machine() ? 'live' : ticketCardStand(held, stage, attempt);
          },
          presses: this.stepPresses,
        }),
        knowledgeKind({
          check: async (id, draft) => {
            const checked = await this.knowledge.check(await this.projectOfSession(id), draft);
            return { ...checked, base: (await this.knowledge.base())?.read.manifest.name ?? 'the knowledge base' };
          },
          open: (id, isUpdate, text, reason) => this.knowledge.open(id, isUpdate, text, reason),
          merges: async () => (await this.knowledge.settings()).afterOpen === 'merge',
          merge: (id, opened) => this.knowledge.merge(id, opened),
          never: async () => void (await this.knowledge.setSettings({ proposals: 'never' })),
        }),
        archiveKind({
          answer: async () => (await this.reviewPrefs.current()).afterApproval,
          setAnswer: async (afterApproval) => void (await this.reviewPrefs.set({ afterApproval })),
          // The review's session alone: the card and the stored answer name that session, not what it delegated to.
          archive: async (id) => {
            const failure = await this.archiveSession(id, false, undefined, true);
            if (failure) throw new Refused(failure.reason);
          },
          restore: (id) => workspace.setArchived('session', id, false),
        }),
        proposalKind({
          view: () => this.agentBook.view(),
          adopt: (id, text, folded) => this.agentBook.adopt(id, text, folded),
          create: (raw) => this.agentBook.create(raw),
        }),
        workflowProposalKind({ save: (id, raw, factory) => this.workflows.save(id, raw, factory) }),
        artifactProposalKind({ store: this.artifacts }),
        factoryProposalKind({ create: (raw) => this.factories.create(raw), change: (id, raw) => this.factories.change(id, raw) }),
        lessonKind({
          agent: (id) => this.agentBook.agent(id),
          keep: (agentId, key) => this.agentBook.changeLesson(agentId, key, { keep: true }),
          remove: (agentId, keys) => this.agentBook.removeLessons(agentId, keys),
          quiet: (agentId) => this.agentBook.quiet(agentId),
        }),
        importedFileKind(this.importedKindDeps(workspace)),
        importedProjectKind(this.importedKindDeps(workspace)),
        completeWorkstreamKind(workspace),
        completeSessionsKind(workspace, async () => (await this.completionPrefs.prefs()).unpinOnComplete),
        runChangeKind(this.runChanges()),
        archiveSessionKind({
          // A session another computer runs whose archive is the account's (issue 123): its field set, that computer
          // carries it out (arrange-elsewhere.ts); Undo sets it back the same way.
          archive: async (id, agreed, replacement) => {
            if (await archivesOnAccount(workspace, id)) return archiveElsewhere(workspace, id, true, agreed);
            const failure = await this.archiveSession(id, false, agreed, false, undefined, replacement);
            if (failure) throw new Refused(failure.reason);
          },
          restore: async (id) => ((await archivesOnAccount(workspace, id)) ? archiveElsewhere(workspace, id, false) : workspace.setArchived('session', id, false)),
        }),
        requestKind({
          send: (id, text) => this.reply(id, text, {}, { composed: true }),
          current: async (id) => {
            const lookup = this.requestStore?.peek(id);
            return lookup?.state === 'ready' ? requestAttention(lookup, await this.gitPrefs.attention()) : undefined;
          },
          prefs: () => this.gitPrefs.attention(),
          stopOffering: (reason) => this.gitPrefs.setAttention({ reason, card: 'never' }),
        }),
        autopilotKind({
          prefs: () => this.gitPrefs.autopilot(),
          turnOn: (id, choice, number) => this.autopilotOrThrow().turnOn(id, choice, number),
          stopOffering: () => this.gitPrefs.setAutopilot({ offer: false }),
          asks: async (id) => {
            const session = (await this.workspace.state()).sessions.find((s) => s.id === id);
            return session ? (await this.recordFor(session))?.settings.permission === 'ask' : false;
          },
        }),
        // A Design part's result, looked at before it is built on (design-reviews.ts).
        designKind({
          approve: (card) => this.designs.approve(card),
          answered: (card, answer, note) => this.designs.answered(card, answer, note),
          sendBackReview: (card, text) => this.designs.sendBackReview(card, text),
        }),
        // A verify part's report, looked at before work is called working (verify-reports.ts).
        verifyKind({ answered: (card, answer) => this.verifies.answered(card, answer) }),
        // A workflow's gate: the workflow waits for the user's choice (workflows/gate-kind.ts).
        // Each answer goes through `controlRun`, so a run held on another computer is answered there; a refusal is the
        // card's to report (Matt, 2026-12-20: no control of a run is only for the computer that holds it).
        gateKind({
          answer: async (id, stage, to, answers) => void (await this.controlRun(id, { type: 'answer', stage, ...(to ? { to } : {}), answers })),
          decline: async (id, stage, reason) => void (await this.controlRun(id, { type: 'declined', stage, reason })),
          options: async (id, answers) => void (await this.controlRun(id, { type: 'options', answers })),
          stop: async (id, reason) => void (await this.controlRun(id, { type: 'stop', reason })),
        }),
        // A Factory Card: a card gate's decision, or a stage's report (workflows/card-kind.ts).
        cardKind({
          answer: async (id, stage, to, answers, card) => void (await this.controlRun(id, { type: 'answer', stage, to, answers, card })),
          decline: async (id, stage, reason) => void (await this.controlRun(id, { type: 'declined', stage, reason })),
        }),
        // The foreman's question: what arrived waits on the user (factories/foreman-kind.ts).
        foremanKind({ chosen: (p, r) => this.foreman.chosen(p, r), answered: (p, t) => this.foreman.answered(p, t), declined: (p) => this.foreman.declined(p) }),
        ticketWorkKind({
          attach: (id, key, from) => this.ticketTaken(id, key, from),
          detach: (id, key) => this.tickets.detach(id, key),
          titleOf: async (id) => (await workspace.state()).sessions.find((s) => s.id === id)?.title ?? null,
        }),
      ],
    });
    this.designs = new DesignReviews({
      presetWords: this.presetWords,
      modelName: this.modelName,
      state: () => workspace.state(),
      record: (session) => this.recordFor(session),
      saveRecord: (id) => this.saveRecordNow(id),
      notice: (id, text) => this.notice(id, text, 'warning'),
      // A starter that is not loaded keeps it in its stored detail directly; one loaded keeps it on its record too.
      saveDesignHomes: async (id, homes) => {
        const rec = this.records.get(id);
        if (rec) {
          rec.designHomes = homes;
          await this.saveRecordNow(id);
        } else await this.workspace.setDetail(id, { designHomes: homes });
      },
      attachments: this.attachments,
      suggestions: this.suggestions,
      tellStarter: (to, from, text, cardIn) => this.delegation.tellFeedback(to, from, text, true, cardIn),
      wakeForApproval: (id, designer) => this.delegation.wakeForDesignApproval(id, designer),
      relayNote: async (id, note) => void (await this.relayDesignNote(id, note)),
      relayElsewhere: (id, note, relayId) => this.delegation.relayDesignNoteElsewhere(id, note, relayId),
      browserAddress: (id) => this.browser.addressOf(id),
      noScreen: this.noWindow.browser,
      who: () => this.whoDoesWhat.current(),
      limits: () => workspace.limits.current(),
      stage: {
        is: (id) => this.workflowRunner.isStage(id),
        declined: (id, reason) => this.workflowRunner.declined(id, reason),
        approved: (id, comments) => this.workflowRunner.approvedWith(id, comments),
        turn: async (id, text) => void (await this.reply(id, text, {}, { fromAgent: true })),
      },
    });
    this.verifies = new VerifyReports({
      state: () => workspace.state(),
      record: (session) => this.recordFor(session),
      saveRecord: (id) => this.saveRecordNow(id),
      suggestions: this.suggestions,
      deliver: (to, text, from) => this.delegation.deliver(to, text, from),
      turn: async (id, text) => void (await this.reply(id, text, {}, { fromAgent: true })),
      lastSaid: (id) => reportOf(this.lastAgentText(id)),
      fileFor: (id, path) => this.display.fileFor(id, path),
      directoryOf: (id) => this.directoryOf(id),
      keepPicture: (id, name, bytes) => this.keepPicture(id, name, bytes),
      rounds: () => workspace.reviewRounds.current(),
      verifierName: async (session) => (session.ranBy ? (await this.agentBook.view()).agents.find((a) => a.id === session.ranBy!.id)?.def.name : undefined) ?? AGENT_LABEL[session.agent],
      machine: this.kind === 'node' ? opts.window?.name || null : null,
      learnText: (session) => this.learnTextFor(session, 'verify'),
      countClaims: (verifierId, authorId, round) => this.countClaims(verifierId, authorId, round),
      ended: (report, how) => this.delegation.verifyEnded(report, how),
      stage: {
        is: (id) => this.workflowRunner.isStage(id),
        accepted: (id, summary) => this.workflowRunner.accepted(id, summary),
        declined: (id, reason) => this.workflowRunner.declined(id, reason),
      },
    });
    this.stopReviewOffer = workspace.onRequestLinked((id, link) => {
      void this.handleLinkedRequest(id, link).catch((error: unknown) => console.error('[kestrel] could not offer a PR workflow', error));
      void this.proposeTicketPullRequest(id, link).catch((error: unknown) => console.error('[kestrel] could not propose the ticket’s review', error));
    });
    this.gitPrefs = new GitPrefs(opts.git);
    this.baseRefresh = new BaseRefresh({ enabled: () => this.gitPrefs.startFromLatest(), fetch: opts.baseFetch });
    this.projectEdits = new ProjectEdits(opts.projectEdits);
    this.loadRouting = new LoadRouting({ ...opts.loadRouting, port: () => this.elsewhere ?? null, now: this.now });
    this.completionPrefs = new CompletionPrefsStore(opts.completionPrefs);
    this.imports = new Imports({ workspace, adapters, dataDirs: kestrelDataDirs(dataDir), now: this.now, attachments: this.attachments, projectFiles: this.projectFiles });
    this.knowledge = new Knowledge(async () => (await workspace.state()).projects, { ...opts.knowledge, proposing: opts.knowledge?.proposing ?? { workDir: join(dataDir, 'knowledge') } });
    this.remoteStarts = new RemoteStarts(opts.remoteStarts);
    this.startBase = new StartBase(opts.startBase);
    this.projectEnv = new ProjectEnvPrefs(opts.projectEnv);
    this.mcpServers = opts.mcpServers ?? null;
    this.mcpStatuses = new McpStatuses({ store: () => this.mcpServers, steps: () => this.setupSteps, vaultAgain: () => this.vault?.kick(), ...(opts.mcpProbe ? { probe: opts.mcpProbe } : {}) });
    this.mcpFound = new FoundServers({ store: () => this.mcpServers, projects: async () => (await workspace.state()).projects, keptOff: () => this.elsewhere?.keptOff() ?? [], setup: workspace });
    this.savedActions = new SavedActionsPrefs(opts.savedActions);
    this.gitDefaults = new GitDefaultsPrefs(opts.gitDefaults);
    this.notifications = new NotifyPrefsStore(opts.notifications);
    // The account's clean-up book (worker-nodes.md 17.1): a project is named by its repository there.
    this.cleanupPrefs = new CleanupPrefs({
      book: workspace.cleanup,
      projects: async () => {
        const state = await workspace.state();
        return Promise.all([...state.projects, ...state.archived.projects].filter((p) => !p.away).map(async (p) => ({ id: p.id, repos: await workspace.repos.ofProject(p) })));
      },
    });
    this.mergeCleanup = new MergeCleanup({
      policies: () => this.cleanupPrefs.all(),
      session: async (id) => (await workspace.state()).sessions.find((s) => s.id === id) ?? null,
      checkoutOf: (id) => this.checkoutOf(id),
      runArchiveScript: (id) => this.runArchiveScript(id),
      // Its work is on the host: a reply makes the worktree again (worker-nodes.md 17.3).
      discardWorktree: (id, deleteBranch) => this.discardWorktree(id, deleteBranch, true),
      // The merged session alone, as its clean-up's policy says: the sessions under it are not this merge's to put away.
      archive: (id) => workspace.setArchived('session', id, true, { only: [id] }),
      notice: (id, text) => this.notice(id, text, 'info'),
    });
    this.stopMergeCleanup = workspace.onMerged((id, merged) => void this.cleanUpAfterMerge(id, merged).catch(error => console.error('[kestrel] merge cleanup failed', error)));
    this.whoDoesWhat = new WhoDoesWhatPrefs({ book: workspace.whoDoesWhat, refs: { jobs: workspace.jobs, agents: workspace.agents }, registry: workspace.background });
    this.agentBook = new AgentsService(workspace.agents, undefined, workspace.agentParts);
    // The account's channels (shared/notify-channels.ts): fields of the agents' book, whether or not Factories is on.
    this.channels = new ChannelsService({
      channels: async () => (await this.agentBook.view()).channels,
      checkChannel: (name, channel) => this.agentBook.checkChannel(name, channel),
      setChannel: (name, channel) => this.agentBook.setChannel(name, channel, { owns: true }),
      workflows: async () => workflowsOf(await workspace.workflows.book()),
      onChange: (listener) => {
        workspace.agents.onChange(listener);
        workspace.workflows.onChange(listener);
      },
      vault: () => this.vault,
      transport: fetchTransport,
    });
    this.workflows = new WorkflowsService(workspace.workflows, workspace.runs, async () => {
      const view = await this.agentBook.view();
      // A stage's "Runs on" names one of Who does what's presets (shared/workflow.ts `presetOf`).
      const presets = (await this.whoDoesWhat.current()).presets.map((p) => ({ id: p.id, name: p.name }));
      return { roles: view.roles, agents: view.agents.map((a) => ({ id: a.id, name: a.def.name, role: a.def.role })), presets, channels: view.channels };
    });
    this.factories = new FactoriesService(workspace.factories, this.agentBook, this.workflows, () => this.agentScopes(), undefined, workspace.background);
    this.factories.useArrivals(workspace.arrivals);
    const homes = async () => (await this.factories.homes()).factories;
    this.agentBook.homes = homes;
    this.workflows.homes = homes;
    // Which projects have each agent's notes file (agent-book/notes.ts): looked at again when an agent or a factory
    // changes and when a project's base is fetched, never on a timer of its own.
    this.agentNotes = new AgentNotes({
      agents: () => this.agentBook.view(),
      factories: homes,
      projects: async () => (await workspace.state()).projects,
      folderRepos: (path) => workspace.repos.ofFolder(path),
      save: (answers) => workspace.agentParts.setOwnNotes(answers),
      registry: workspace.background,
    });
    workspace.agents.onChange(() => this.agentNotes.kick());
    workspace.factories.onChange(() => {
      this.agentBook.refresh();
      this.agentNotes.kick();
    });
    this.baseRefresh.onFetched(() => this.agentNotes.kick());
    this.agentNotes.kick();
    this.workflowHost = kestrelWorkflowHost(this, workspace, () => this.workflows.machine(), dataDir);
    this.workflowRunner = new WorkflowRunner(this.workflows, this.workflowHost, workspace.background);
    this.workflowRunner.onStep = () => this.rested();
    this.workflowRunner.factoriesOn = () => this.agentBook.switch.on;
    registerComputers(this.held, () => this.localComputerId());
    const hereName = () => this.elsewhere?.here()?.name ?? 'This computer';
    registerNodeSettingsOps(this.held, { here: hereName, settings: () => this.nodeSettings, updateNow: () => (this.nodeUpdate ? () => this.nodeUpdate!.updateNow() : null) });
    registerRemoteStartOps(this.held, { here: hereName, startChoices: () => this.startChoicesHere, slashCommands: (agent, projectId, folderId) => this.draftSlashCommands(agent, projectId, folderId), keptOff: () => this.elsewhere?.keptOff() ?? [] });
    registerSetupValueOps(this.held, { here: hereName, values: () => this.setupValuesHere() });
    registerMcpServerOps(this.held, { here: hereName, store: () => this.mcpServers, projects: async () => (await workspace.state()).projects, keptOff: () => this.elsewhere?.keptOff() ?? [], vault: () => this.vault, statuses: () => this.mcpStatuses, found: () => this.mcpFound });
    registerHookOps(this.held, { here: hereName, hooks: () => this.factoryHooks ?? null });
    registerProjectOps(this.held, { workspace, scripts: { set: (projectId, scripts) => this.projectScripts.scripts.set(projectId, scripts), all: () => this.projectScripts.scripts.all() }, setupView: (id) => this.projectSetupView(id), files: this.projectFiles, me: () => this.elsewhere?.here()?.id ?? null, computers: () => this.elsewhere?.computers() ?? [], keptOff: () => this.elsewhere?.keptOff() ?? [] , removed: (id) => this.projectRemovedHere?.(id) });
    registerSessionOps(this.held, { runtime: this, workspace, runsOn: async (id) => (await this.delegation.whereRuns(id))?.machine.id ?? null, route: () => this.sessionRoute, here: () => this.elsewhere?.here()?.name ?? 'this computer' });
    registerAttachmentOps(this.held, () => this.attachments);
    registerFollowupOps(this.held, {
      workspace, followups: () => this.followups, runs: () => this.followupRuns, here: hereName, elsewhere: () => this.elsewhere,
      others: () => this.elsewhere?.computers() ?? [], keptOff: () => this.elsewhere?.keptOff() ?? [], projectKeptOff: () => this.connectKeptOff,
      sessionHolder: sessionHolder({ workspace, runsOn: async (id) => (await this.delegation.whereRuns(id))?.machine.id ?? null }),
      mayStart: async () => {
        if (!this.startReceiver) throw new Refused('Kestrel Connect is not running on this computer, so it takes no starts from another device.');
        await this.startReceiver.mayStart();
      },
    });
    registerWorkstreamOps(this.held, { workspace, stop: (id) => this.delegation.stopWorkstream(id), removeSession: (id, sessionId) => this.delegation.removeFromWorkstream(id, sessionId) });
    registerTerminalOps(this.held, () => this.terminalsAcross);
    registerRunOps(this.held, { workspace, machine: () => this.workflows.machine(), runner: this.workflowRunner, takeNote: (request) => this.takeRunNote(request), leads: this.runLeads });
    // Agent tools across computers (delegate-elsewhere/held-ops.ts, remote-starts/held-ops.ts): what reaches a session held here.
    registerDelegateOps(this.held, {
      session: async (id) => { const state = await workspace.state(); return state.sessions.find((s) => s.id === id) ?? state.archived.sessions.find((s) => s.id === id); },
      projectKeptOff: (projectId) => this.connectKeptOff?.(projectId) ?? false,
      delegation: this.delegation,
      releaseRemoteFold: (childId, foldId, side, device) => workspace.releaseRemoteFold(childId, foldId, side, device),
      checkWorkerTurn: (session) => this.checkWorkerTurn(session),
      lessonFacts: (sessionId) => this.lessonFactsHere({ sessionId }),
      saveDraft: async (draftId, file, bytes) => this.attachments.saveDraft(draftId, file, bytes),
    });
    registerStartOps(this.held, () => this.startReceiver, workspace);
    registerListOps(this.held, () => this.listReader);
    registerReviewStartOps(this.held, () => this.reviewStarts);
    // Naming an artifact in a definition holds it from that save on (kestrel-artifacts.md, section 8).
    this.workflows.saved = (factory, def) => this.workflowArtifacts.holdNamed(factory, def);
    // A draft's scripts are saved held and current in the draft's one transaction (kestrel-artifacts.md, section 8).
    this.factories.draftArtifacts = async (tx, factory, artifacts) => {
      const saves = [];
      for (const a of artifacts) {
        try {
          saves.push(await this.artifacts.saveIn(tx, { scope: { kind: 'factory', factory }, name: a.name, bytes: Buffer.from(a.content, 'utf8'), ...(a.description ? { description: a.description } : {}), by: { kind: 'user' }, runnable: true }));
        } catch (error) {
          for (const s of saves) s.discard();
          throw error;
        }
      }
      return saves;
    };
    // The pre-made steps (notify, the ticket steps, request notes, wait, store, followup): workflows/step-actions.ts.
    this.workflowRunner.useActions(new StepActions(stepDeps({
      ws: workspace,
      channels: async () => (await this.agentBook.view()).channels,
      secret: async (channel, project) => {
        const credentials = await this.vault?.credentials(project);
        return credentials ? channelSecretOf(credentials, channel) : undefined;
      },
      raiseForStep: (home, about, args) => this.suggestions.raiseForStep(home, about, args),
      cardsIn: (home) => this.suggestions.cardsIn(home),
      // A run led from another computer asks there (workflows/run-lead.ts).
      leadAway: (run) => { const away = leadElsewhere(run); return away && away.machine !== this.workflows.machine() ? away : null; },
      raiseAway: (away, run, args) => this.runLeads.send(away.machine, { session: away.session, run: run.id, event: 'raise', kind: 'ticket', payload: args }),
      awayState: (run, attempt) => this.runLeads.ticketState(run, attempt),
      openRequest: (sessionId) => this.openRequestOf(sessionId),
      projectKeptOff: (project) => this.connectKeptOff?.(project) ?? false,
      presses: this.stepPresses,
      held: (key) => this.tickets.held(key),
      remember: (ticket) => this.tickets.remember(ticket),
      lastSaved: (run, stage, since) => this.workflowArtifacts.lastSaved(run, stage, since),
      openPage: async () => (await this.connectOpenPage?.()) ?? null,
    })));
    this.workflows.factoriesOn = () => this.agentBook.switch.on;
    this.workflows.knownFactories = async () => (await this.factories.own()).map((f) => ({ id: f.id, name: f.name, projects: f.projects }));
    this.workflows.cardLibrary = (factory) => this.factories.cardLibrary(factory);
    this.workflowRunner.computerNames = () => {
      const here = this.elsewhere?.here();
      return here ? [here.name] : [];
    };
    this.foreman = new Foreman(this, workspace, workspace.background, kestrelToolName);
    this.factoryRequests = new FactoryRequests({
      registry: workspace.background,
      on: () => this.agentBook.switch.on,
      book: () => this.factories.book.book(),
      machine: () => this.workflows.machine(),
      here: () => this.elsewhere?.here() ?? null,
      takesWork: () => this.takesFactoryWork(),
      scopesHere: () => this.agentScopes(),
      workflowTargets: async (factory, project) => (await this.workflows.view()).workflows
        .filter(w => !w.builtIn && w.factory === factory && (!project || w.def.project === 'all' || w.def.project === project))
        .map(w => w.def.on),
      computerWords: (on) => computerWords(on, this.workflows.computers()),
      keptOff: () => this.elsewhere?.keptOff() ?? [],
      others: () => this.elsewhere?.computers() ?? [],
      offers: async () => workspace.accountOffers.view(),
      projects: async () => (await workspace.view()).projects,
      // Through the funnel, asked of the computer chosen to take it (`factory.request`). A late answer leaves whether it
      // was taken unknown (factories/requests.ts keeps its record and expectation); any other refusal says it was not.
      sendTo: async (machine, args) => {
        try {
          await this.held.perform('factory.request', { ...args }, { at: machine });
          return { ok: true };
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          // Not answered (no answer in time, or a link that dropped) leaves it unknown; a resend under the same key is safe.
          return { ok: false, reason, ...(error instanceof NotAnswered ? { late: true as const } : {}) };
        }
      },
      keyKeptOff: async (key) => {
        const keptOff = this.connectKeptOff;
        if (!keptOff) return false;
        for (const p of (await workspace.state()).projects) {
          const keys = p.away ? (p.elsewhere?.repos ?? []) : await workspace.repos.ofProject(p);
          if (keys.includes(key) && keptOff(p.id)) return true;
        }
        return false;
      },
      arrivals: workspace.arrivals,
      runs: this.workflows.runs,
      record: (factory, source, key, text, repository, data, title) => this.foreman.fromFactory(factory, source, key, text, repository, data, title),
      send: (runId, event) => this.workflowRunner.act(runId, event),
      deliver: (sessionId, text, wake) => this.delegation.deliver(sessionId, text, undefined, !wake),
      deliverKept: (sessionId, text, wake) => this.deliverKept(sessionId, text, wake),
      expect: async (sessionId, arrival, factoryName, machine, on) => {
        const expect = { whoId: sessionId, targetId: arrival, targetTitle: factoryName, machine, as: 'factory' as const, at: Date.now() };
        await workspace.updateElsewhere((record) => (on ? withExpect(record, expect) : withoutExpect(record, expect)));
      },
      report: (arrival, to, text) => this.elsewhereReports.send(arrival, { sessionId: to.sessionId, title: '', machine: to.machine, as: to.as }, text),
      sessionTitle: async (id) => (await workspace.state()).sessions.find((x) => x.id === id)?.title ?? null,
      session: (id) => this.requestingSession(id),
      settings: { get: (key) => workspace.readSetting(key), put: (key, value) => workspace.writeSetting(key, value) },
      join: (leadId, ids, name) => workspace.joinRequestWorkstream(leadId, ids, name),
      now: () => Date.now(),
    });
    this.workflowRunner.requests = this.factoryRequests;
    this.factoryDrafts = new FactoryDrafts(this, workspace.factoryDrafts, kestrelToolName, () => this.workflows.machine());
    registerFactoryOps(this.held, { drafts: this.factoryDrafts, foreman: this.foreman, requests: this.factoryRequests });
    registerJobOps(this.held, {
      jobs: () => this.jobActions ?? null,
      // A test run another computer asks for starts a session here, as a start from another device does.
      mayStart: () => this.mayStartFromAfar(),
    });
    this.factories.useDrafts(workspace.factoryDrafts);
    this.keepAwake = new KeepAwake({ ...opts.keepAwake, working: async () => (await workspace.state()).sessions.some((s) => s.state === 'running') });
    // Asked again whenever anything changes: a session starting or ending is such a change.
    this.stopKeepAwake = workspace.onChange(() => void this.keepAwake.refresh().catch(() => undefined));
    this.projectScripts = { scripts: new ProjectScriptsPrefs(opts.projectScripts), run: opts.projectScripts?.run };
    this.openIn = new OpenIn(opts.openIn);
    this.sandboxAllow = new SandboxAllowList({ settings: opts.sandboxAllow?.settings, context: () => folderContext(workspace, dataDir) });
    this.prWriters = (opts.titleProviders ?? []).map((provider) => {
      const write = provider.pullRequestText;
      return write ? { ...provider, pullRequestText: (request, model) => this.withAgentActivity(provider.agent, () => write(request, model)) } : provider;
    });
    this.titler = new Titler(workspace, opts.titleProviders, opts.titleWait, undefined, (id, tags) => this.suggestions.fromTitle(id, tags));
    this.upkeep = new Upkeep(workspace, (id, patch) => this.emitLive(id, patch), (rec, work) => this.queue(rec, work, true), (id) => this.commands.stored(id), (id) => this.records.get(id));
    this.forks = this.makeForks();
    this.asides = new Asides({
      workspace: this.workspace,
      adapterFor: (agent) => this.adapters[agent],
      conversation: async (id) => this.overlay(id) ?? this.workspace.storedDetail(id),
      remove: (id) => this.deleteSession(id),
      restoreWorktree: (id) => this.restoreWorktree(id),
    });
    this.host = this.makeHost();
    this.checkouts = new SessionWorktrees(this.host, async () => (await this.cleanupPrefs.auto()).idleDays, (id, remove) => this.removeSafely(id, remove), (worktree) => this.uncommittedApart(worktree).then((u) => u.others, () => null));
    this.autoCleanup = new AutoCleanup({
      kind: this.kind,
      auto: () => this.cleanupPrefs.auto(),
      facts: (opts) => this.autoFacts(opts),
      remove: async (id) => {
        // Asked again now: the run may have failed or stopped, or its keep time been extended, since the pass's look.
        if ((await this.leadsKeptForRetry(this.now())).has(id) && !(await this.removalAsked(id))) throw new Refused(KEPT_FOR_RETRY);
        await this.checkouts.discardWorktree(id, await this.mergeDeletesBranch(id), true, true);
        this.notice(id, AUTO_REMOVED_NOTICE, 'info');
      },
      freeBytes: () => this.worktreesFreeBytes(),
      now: () => this.now(),
      registry: workspace.background,
    });
    this.diskWatch = new DiskWatch({
      freeBytes: () => this.worktreesFreeBytes(),
      machine: () => opts.window?.name || 'This computer',
      running: () => this.anyRunning,
      urgent: () => this.makeRoom(),
      publish: (notice) => workspace.setDisk(notice),
    }, sizeText);
    this.info = new AgentInfo(this.host, opts.window?.kind ?? 'app', opts.window?.name ?? '', (agent, ask) => this.withAgentProbe(agent, ask));
  }

  /** What the runtime's slices share (runtime/host.ts), built once. */
  private makeHost(): RuntimeHost {
    return {
      admitTurn: (sessionId, agent) => this.admitTurn(sessionId, agent),
      heldTurns: this.heldTurns,
      workspace: this.workspace,
      adapters: this.adapters,
      dataDir: this.dataDir,
      sessionGitEnv: (directory) => sessionGitEnvFor(this.kind, this.dataDir, directory),
      nodeProjects: () => this.nodeProjects,
      turnOver: (id) => void this.nodePush?.turnOver(id),
      nodePushes: async () => (this.nodePush ? this.nodePush.on() : false),
      records: this.records,
      agents: this.agents,
      agentBook: this.agentBook,
      factories: this.factories,
      foreman: this.foreman,
      factoryDrafts: this.factoryDrafts,
      isStage: (id) => this.workflowRunner.isStage(id),
      upkeep: this.upkeep,
      background: this.background,
      commands: this.commands,
      attachments: this.attachments,
      projectFiles: this.projectFiles,
      accountMaterial: this.accountMaterial,
      delegation: this.delegation,
      steps: this.steps,
      display: this.display,
      browser: this.browser,
      titler: this.titler,
      gitPrefs: this.gitPrefs,
      baseRefresh: this.baseRefresh,
      projectEdits: this.projectEdits,
      knowledge: this.knowledge,
      startBase: this.startBase,
      projectScripts: this.projectScripts,
      projectEnv: this.projectEnv,
      mcpServers: this.mcpServers,
      whoDoesWhat: this.whoDoesWhat,
      gitDefaults: this.gitDefaults,
      sandboxAllow: this.sandboxAllow,
      commitSigning: this.commitSigning,
      midTurn: this.midTurnHost,
      onboardingModels: async () => {
        const { available } = await this.agentAvailability();
        return Object.fromEntries(await Promise.all(available.map(async agent => {
          const caps = await this.capabilities(agent).catch(() => null);
          const ids = caps?.fromSdk ? offeredModels(caps.models).map(m => m.id).filter(Boolean) : [];
          return [agent, ids.length ? ids : ['']];
        })));
      },
      modelToSend: (agent, id) => this.modelToSend(agent, id),
      now: () => this.now(),
      mcpAccess: () => this.mcpAccess,
      emitLive: (id, patch) => this.emitLive(id, patch),
      apply: (id, rec, action) => this.apply(id, rec, action),
      queue: (rec, work) => this.queue(rec, work),
      setQueue: (id, rec, queue) => this.setQueue(id, rec, queue),
      notice: (id, text, level) => this.notice(id, text, level),
      onEvent: (id, rec, event) => {
        if (event.type === 'tool' && event.status === 'failed' && event.name === kestrelToolName('foreman_route')) {
          this.foreman.routeFailed(id, event.detail);
        }
        onAgentEvent(this.host, id, rec, event);
      },
      flushQueue: (id) => flushQueue(this.host, id),
      agentTurns: { failed: (agent, event) => this.info.turnFailed(agent, event), succeeded: (agent) => this.info.turnSucceeded(agent) },
      planUsage: this.planUsage,
      approveReview: async (id, target) => {
        try {
          await this.reviewReplies.post(id, target.approvalCard!, { withoutComment: true }, true, target);
          return true;
        } catch (error) {
          this.notice(id, `Review Autopilot could not post the approval. ${error instanceof Error ? error.message : error}`, 'info');
          return false;
        }
      },
      turnComplete: (id) => {
        void this.proposeTicketFinished(id).catch((error: unknown) => console.error('[kestrel] could not propose the ticket’s summary', error));
        void this.startWaitingReview(id);
        void this.offerWaitingArchive(id);
        noteTurnEnd(this, id);
      },
      endRunning: (id) => this.endRunning(id),
      idle: (id) => this.idle(id),
      scratch: () => this.scratch(),
      sessionOrThrow: (id) => this.sessionOrThrow(id),
      recordFor: (session) => this.recordFor(session),
      checkPlainFolderFree: (project, folder, sessions, except) => this.checkPlainFolderFree(project, folder, sessions, except),
      toolHost: (id) => this.toolHost(id),
      optionsFor: async (session, rec, forTurn) => optionsFor(this.host, forTurn === false ? session : await this.restoredForTurn(session, rec), rec, forTurn),
      startOptions: (...args) => startOptions(this.host, ...args),
    };
  }

  /** What forking needs from here (fork.ts); kept here so the rest of the runtime does not change for it. */
  private makeForks(): Forks {
    return new Forks({
      workspace: this.workspace,
      dataDir: this.dataDir,
      adapterFor: (agent) => this.adapters[agent],
      isWorking: (id) => isWorking(this.records.get(id)),
      conversation: async (id) => {
        const live = this.overlay(id);
        return live ? { ...live, slashCommands: this.records.get(id)!.slashCommands } : this.workspace.storedDetail(id);
      },
      directoryOf: (id) => this.directoryOf(id),
      checkPlainFolderFree: (project, folder, sessions) => this.checkPlainFolderFree(project, folder, sessions),
      branchPrefix: () => this.gitPrefs.prefixForNewBranch(),
      sessionFolders: (id) => [this.display.mediaDir(id), this.attachments.sessionDir(id)],
    });
  }

  /** A simulator tool ran for a session: windows showing it bring up the Simulator view on that device. */
  onSimShow(listener: (sessionId: string, udid: string) => void): () => void {
    this.simShows.add(listener);
    return () => this.simShows.delete(listener);
  }

  /** A picture the user took (of the simulator), put into the session's conversation. */
  async showPicture(sessionId: string, image: { mediaType: string; data: string }): Promise<void> {
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    const rec = session ? await this.recordFor(session) : null;
    if (!rec) throw new Refused('No such session.');
    showImage(this.host, sessionId, rec, { type: 'image', id: `user-${randomUUID()}-0`, ...image });
  }

  onLive(listener: (sessionId: string, patch: LivePatch) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Which agents Kestrel has an adapter for. Whether one can start right now is `agentAvailability`. */
  availableAgents(): Agent[] {
    return this.info.agents();
  }

  /** Which agents can start a session now (installed, signed in), and for the others why not. */
  agentAvailability(): Promise<AgentAvailability> {
    return this.info.availability();
  }

  /** The same, as answered within the last minute: for what is worked out again on every change. */
  recentAgentAvailability(): Promise<AgentAvailability> {
    return this.info.recentAvailability();
  }

  /** A worker node's `kestrel node agents` changed these agents: forget what was known of them and ask again (runtime/agent-info.ts). */
  recheckAgents(agents: readonly Agent[]): Promise<AgentAvailability> {
    return this.info.recheck(agents);
  }

  /** How a worker node names itself when it words its agents: Kestrel Connect's computer name, once that is up. */
  nameAgentsBy(read: () => string): void {
    this.info.nameBy(read);
  }

  /** Told when an agent's availability or model list differs from what it answered before (runtime/agent-info.ts). */
  onAgentsChange(listener: () => void): () => void {
    return this.info.onAgentsChange(listener);
  }

  /** The agent's own sign-in, run from Kestrel (agents/sign-in.ts). Refused for an agent Kestrel cannot sign in. */
  agentSignIn(agent: Agent): AgentSignIn {
    const signIn = this.info.signIn(agent);
    return {
      start: async () => {
        const release = this.admitActivity(agent);
        try {
          const started = await signIn.start();
          void signIn.wait().finally(release).catch(() => undefined);
          return started;
        } catch (error) {
          release();
          throw error;
        }
      },
      wait: () => signIn.wait(),
      code: (text) => signIn.code(text),
      cancel: () => signIn.cancel(),
    };
  }

  /** The sessions' tickets (tickets/session.ts), set once the ticket store and sync exist; none until then. */
  private tickets: SessionTickets = NO_SESSION_TICKETS;
  useTickets(tickets: SessionTickets): void {
    this.tickets = tickets;
  }

  /** Work on the session's ticket has started: Kestrel proposes moving it to In progress, unless it is already there or further, or the user said not to ask. Never waits. */
  proposeTicketStarted(sessionId: string): Promise<ToolResult> {
    return this.suggestions.suggest(sessionId, { kind: TICKET_KIND, change: 'in-progress', reason: 'Work on it has started here.' });
  }

  /** A pull request opened from work on a ticket: in the ticket's lead (else here), a comment with its link and In review are proposed, once for that request. */
  private async proposeTicketPullRequest(sessionId: string, link: RequestLink): Promise<void> {
    const proposals = pullRequestProposals(link);
    if (proposals.length === 0) return;
    const at = await this.tickets.situation(sessionId);
    const attached = at && ticketOf(sessionId, at.links, at.workstreams);
    if (!at || !attached) return;
    const target = ticketLead(attached.ticketKey, at.links, at.workstreams, at.liveSessions) ?? sessionId;
    for (const proposal of proposals) await this.suggestions.suggest(target, { kind: TICKET_KIND, ...proposal });
  }

  /** A turn of a ticket's lead ended: when nothing under it is still working and it stopped at pull requests, a comment with its report is proposed, once for the ticket. */
  private async proposeTicketFinished(sessionId: string): Promise<void> {
    const at = await this.tickets.situation(sessionId);
    const attached = at && ticketOf(sessionId, at.links, at.workstreams);
    if (!at || !attached || ticketLead(attached.ticketKey, at.links, at.workstreams, at.liveSessions) !== sessionId) return;
    const ids = new Set([sessionId, ...(at.workstreams.find((w) => w.sessionIds.includes(sessionId))?.sessionIds ?? [])]);
    const state = await this.workspace.state();
    const requests = (await this.workspace.allRequestLinks()).filter((r) => ids.has(r.sessionId)).length;
    const proposal = finishedProposal({ sessions: state.sessions.filter((s) => ids.has(s.id)), requests, report: this.lastAgentText(sessionId) });
    if (proposal) await this.suggestions.suggest(sessionId, { kind: TICKET_KIND, ...proposal });
  }

  /** Where an out-of-process agent reaches a session's Kestrel tools (set once the HTTP server's port and token are known). */
  private mcpAccess: ((sessionId: string) => { url: string; token: string }) | null = null;
  setMcpAccess(access: (sessionId: string) => { url: string; token: string }): void {
    this.mcpAccess = access;
  }

  /**
   * Why "Enable factories" may not be switched off now (shared/factories-switch.ts `switchOffRefusal`): runs of the
   * account's workflows under way, on any computer of the account; null when nothing runs.
   */
  async factoriesSwitchOffRefusal(): Promise<string | null> {
    const running = runsKeepingItOn((await this.workflows.view()).runs, isBuiltInWorkflow);
    return switchOffRefusal(running.map((r) => ({ workflowName: r.workflow.name })));
  }

  /** The Kestrel tools a session is not given: the acting ones while read-only, and Factories' while it is off. */
  omittedTools(permission: PermissionLevel): readonly string[] {
    return [...(permission === 'readonly' ? READ_ONLY_OMITTED : []), ...toolsOffWhen(this.agentBook.switch.on)];
  }

  /** A loaded session's Kestrel tools, for the MCP endpoint (kestrel-mcp.ts). */
  toolsFor(sessionId: string): { host: KestrelToolHost; omit: readonly string[] } | null {
    const rec = this.records.get(sessionId);
    if (!rec) return null;
    return { host: this.toolHost(sessionId), omit: [...new Set([...this.omittedTools(rec.settings.permission), ...(rec.omitTools ?? [])])] };
  }

  /** Everything a watcher needs to start from; loads the session into memory if it is only stored. */
  async snapshot(sessionId: string): Promise<LivePatch | null> {
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    if (!session) return null;
    const backgroundTasks = this.background.list(sessionId);
    // A session with no agent behind it can still show sample background work. The live state the
    // window builds from this stands in for the stored conversation, so that goes along too.
    // The first live patch is incremental. Keep the scripted turns in the watcher's base
    // so the original conversation remains visible when its first reply arrives.
    if (!(await this.recordFor(session))) return session.purpose === 'onboarding' || backgroundTasks.length > 0 ? { ...(await this.storedSnapshot(sessionId, backgroundTasks)), commands: this.commands.list(sessionId) } : null;
    const { messages, files, agentOutput, kestrelTools, kestrelMissing, projectMissing, mcpServers, settings, queue } = this.overlay(sessionId)!;
    const rec = this.records.get(sessionId)!;
    // A session with no command list yet (it last ran before Kestrel kept one, or the list was empty)
    // is asked for one now, without a turn, so "/" works as soon as it is opened.
    this.info.askSlashCommands(session, rec);
    // Opening a session looks at its worktree again: files changed outside a turn (in the terminal,
    // or before a base was recovered for a branch made inside the worktree) show without waiting for one.
    this.upkeep.scheduleRefresh(sessionId, rec);
    return { messages, activeReview: this.activeReview(sessionId), ...(rec.status !== undefined ? { status: rec.status } : {}), files, filesProblem: rec.filesProblem, agentOutput, kestrelTools, kestrelMissing, projectMissing: projectMissing ?? [], mcpServers, settings, queue, subagents: rec.subagents, subagentsAfter: rec.subagentsAfter, backgroundTasks, commands: this.commands.list(sessionId), slashCommands: rec.slashCommands };
  }

  /** What is stored for a session with no agent behind it, with its (sample) background work. */
  private async storedSnapshot(sessionId: string, backgroundTasks: LivePatch['backgroundTasks']): Promise<LivePatch> {
    const stored = await this.workspace.storedDetail(sessionId);
    if (!stored) return { backgroundTasks };
    const { files, agentOutput, kestrelTools } = stored;
    // Sample messages have no ids; a window that watches twice must replace them, not add them again.
    const messages = stored.messages.map((m, i) => (m.id === undefined ? { ...m, id: `stored-${i}` } : m));
    return { messages, files, agentOutput, kestrelTools, kestrelMissing: stored.kestrelMissing ?? [], ...(stored.projectMissing?.length ? { projectMissing: stored.projectMissing } : {}), ...(stored.mcpServers ? { mcpServers: stored.mcpServers } : {}), backgroundTasks };
  }

  /** The in-memory state of a live session, if it has one; newer than what is stored. */
  overlay(sessionId: string): Pick<SessionDetail, 'messages' | 'files' | 'agentOutput' | 'kestrelTools' | 'kestrelMissing' | 'projectMissing' | 'mcpServers' | 'agentSessionId' | 'settings' | 'queue' | 'usage'> | null {
    const rec = this.records.get(sessionId);
    return rec ? { messages: rec.messages, files: rec.files, agentOutput: rec.agentOutput, kestrelTools: rec.kestrelTools, kestrelMissing: rec.kestrelMissing, projectMissing: rec.projectMissing, mcpServers: rec.mcpServers, agentSessionId: rec.agentSessionId, settings: rec.settings, queue: rec.queue, ...(rec.usage ? { usage: rec.usage } : {}) } : null;
  }

  /** Resolves when every queued side effect for the session has run. For tests and shutdown. */
  async idle(sessionId: string): Promise<void> {
    const rec = this.records.get(sessionId);
    if (rec?.launching) await rec.launching;
    while (rec) {
      const chain = rec.chain;
      await chain;
      if (rec.chain === chain) return;
    }
  }

  /** The models an agent offers. Cached once it has answered from the SDK (runtime/agent-info.ts). */
  models(agent: Agent): Promise<ModelList> {
    return this.withAgentProbe(agent, () => this.info.models(agent));
  }

  /** The agent's models with what is known of the ids it no longer lists: for naming and fitting a saved choice. */
  knownModels(agent: Agent): Promise<ModelList> {
    return this.withAgentProbe(agent, () => this.info.knownModels(agent));
  }

  /** The id to start an agent on for a saved one, when its list has the same model under another id. */
  modelToSend(agent: Agent, id: string): string {
    return this.info.modelToSend(agent, id);
  }

  /** What a saved model is called ("Default" for the agent's own), never its id. */
  readonly modelName: ModelNamer = (agent, id) => this.info.modelName(agent, id);

  /** A preset in words for a card or a refusal: its agent, its model by name, its effort. */
  readonly presetWords = (preset: Pick<ModelPreset, 'agent' | 'model' | 'effort' | 'fast'>): string => presetSummary(preset, this.modelName);

  maintenanceModels(agent: Agent): Promise<ModelList> {
    return this.installingCli === agent ? this.info.models(agent, true)
      : this.withAgentProbe(agent, () => this.info.models(agent, true));
  }

  /** The slash commands a new session in this project would offer, for the new-session box (runtime/agent-info.ts). */
  draftSlashCommands(agent: Agent, projectId: string | null, folderId: string | null): Promise<SlashCommand[]> {
    return this.withAgentProbe(agent, () => this.info.draftSlashCommands(agent, projectId, folderId));
  }

  /** What an agent offers for the controls under the message box (agents/types.ts, AgentCapabilities). */
  capabilities(agent: Agent): Promise<AgentCapabilities> {
    return this.withAgentProbe(agent, () => this.info.capabilities(agent));
  }

  /** How full a session's context window is, or null while it cannot be known (runtime/agent-info.ts). */
  contextUsage(sessionId: string): Promise<ContextUsage | null> {
    return this.info.contextUsage(sessionId);
  }

  /** The same with the words shown in its place when it is not known: what the window's ring and a phone show. */
  contextShown(sessionId: string): Promise<ContextShown> {
    return this.info.contextShown(sessionId);
  }

  /** What is known now of a session's context window, asking no agent (the held index). */
  contextKnown(session: Session): ContextShown {
    return this.info.contextKnown(session, this.records.get(session.id) ?? null);
  }

  // ---- projects -----------------------------------------------------------------------

  registerProject(path: string, name?: string): Promise<Project> {
    return registerProject(this.workspace, path, name);
  }

  ensureProject(path: string): Promise<{ project: Project; created: boolean }> {
    return ensureProject(this.workspace, path);
  }

  // ---- sessions ------------------------------------------------------------------------

  /**
   * A new session: its row at once, then its worktree and agent, in the background in a git project
   * (runtime/bring-up.ts). A failure to start the agent elsewhere is thrown.
   */
  /**
   * A restart for an update closes the gate before its last look at whether this computer is idle, so no turn starts
   * between the answer and the server stopping: what would have started one is kept, and begins once Kestrel is back or
   * when this is released (runtime/held-turns.ts). Returns the release, for when it is not idle. The desktop's hold ends
   * by itself after `RESTART_HOLD_MS`, should the shell not restart (app/main.mjs `restartForUpdate`); a worker node's
   * updater, which knows how its restart ended, holds until it says so (`Infinity`).
   */
  holdForRestart(ms = RESTART_HOLD_MS): () => void {
    return this.heldTurns.close(ms);
  }

  private async heldStuck(sessionId: string, reason: string): Promise<void> {
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    if (session && (await this.recordFor(session))) this.notice(sessionId, `The turn kept for the restart has not begun, because Kestrel could not write that down: ${reason} It is tried again every few seconds.`, 'warning');
  }

  /** Begins one turn a restart held. What cannot begin is said in its session, and what the user wrote stays in its queue. */
  private async beginHeld(turn: HeldTurn): Promise<void> {
    const { sessionId } = turn;
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    if (!session) return; // deleted or put away meanwhile
    // Nothing of this server's has opened the session yet: a report, or a word of why it did not begin, needs its record.
    const rec = await this.recordFor(session);
    if (rec && turn.kind === 'start' && (await this.delegation.roundCancelled(sessionId))) {
      // Its workflow was cancelled meanwhile: the first round does not begin, and the clean-up (cancel-cleanup.ts) ends the
      // review. A later round is a message that says which it is, and is looked at as it is sent (turns.ts `standing`).
      rec.unstarted = turn.launch;
      return stopTurn(this.host, sessionId);
    }
    if (turn.kind === 'queue') return deliverHeldQueue(this.host, sessionId, turn.relay === true);
    if (!rec) throw new Error('its record is gone');
    if (turn.kind === 'start') {
      rec.timeoutMinutes ??= turn.launch.settings.dispatchedTimeoutMinutes ?? await this.workspace.sessionTimeoutMinutes();
      const { clone } = turn.launch;
      const { cloner } = this;
      const launch = { ...turn.launch, ...(clone ? { clone: cloner && clone.again ? cloneStart(cloner, clone.again.plan, clone.again.base) : clone } : {}),
        // Whether it is still wanted is a question, which is not stored: asked again right before the agent starts, of what
        // is. Not any more, the start is abandoned as by a Stop, and the clean-up ends the review.
        wanted: async () => {
          if (!(await this.delegation.roundCancelled(sessionId)) && (await turn.launch.wanted?.()) !== false) return true;
          rec.launchAbort?.abort();
          return false;
        } };
      try {
        await checkFolderFree(this.host, session);
      } catch (error) {
        // In use after all: it does not begin beside that, and a reply starts it, first prompt and all.
        rec.unstarted = launch;
        this.host.onEvent(sessionId, rec, { type: 'failed', reason: error instanceof Error ? error.message : String(error), kind: 'other' });
        return;
      }
      return beginHeldLaunch(this.host, sessionId, rec, launch);
    }
    try {
      if (turn.kind === 'wake') {
        if (turn.resume) rec.stopped = false;
        await this.delegation.drainInbox(sessionId, true);
      } else if (turn.kind === 'compact') await compactTurn(this.host, sessionId);
      // Not through `answer`: another window's answer, being refused meanwhile, must not turn this one away.
      else await answerCard(this.host, sessionId, turn.requestId, turn.answer);
    } catch (error) {
      const what = turn.kind === 'compact' ? 'The conversation was not compacted' : turn.kind === 'wake' ? 'The reports waiting for this session were not given to its agent' : 'Your answer was not taken';
      this.notice(sessionId, `${what} after Kestrel restarted: ${error instanceof Error ? error.message : String(error)}`, 'warning');
    }
  }

  /** The sessions opened this server run, by id. */
  liveRecords(): IterableIterator<[string, Live]> {
    return this.records.entries();
  }

  /** What clones a held start's project after a restart (start-server.ts); null where this computer clones none. */
  cloner: Pick<ProjectCloner, 'projectFor'> | null = null;

  /** Side effects of its turns each session still has under way (`queue`), what is only written down apart. */
  private readonly following = new Map<Live, number>();
  private readonly restListeners = new Set<() => void>();

  /** Told when nothing Kestrel does by itself is under way any more: what reads `goingOn` looks again. Returns the undo. */
  onRest(listener: () => void): () => void {
    this.restListeners.add(listener);
    return () => void this.restListeners.delete(listener);
  }

  /** Something `goingOn` counts has ended. */
  rested(): void {
    if (this.following.size > 0 || this.admitting > 0) return;
    for (const listener of this.restListeners) listener();
  }

  /**
   * What Kestrel goes on with by itself though no turn is running: the one reading behind the quit check's `goingOn`
   * (packages/settings, quit-check.ts), which says what counts. `sessions`: by id. `runs`: the workflow steps under way.
   */
  async goingOn(): Promise<{ sessions: ReadonlySet<string>; runs: QuitSession[] }> {
    const sessions = new Set<string>([...this.reviewsStarting, ...this.heldTurns.sessions(), ...this.steps.carriedOut()]);
    for (const id of this.reviewsComing.keys()) sessions.add(id);
    for (const [id, rec] of this.records) if (this.following.has(rec) || rec.claims > 0 || rec.waking || isWorking(rec)) sessions.add(id);
    for (const id of await this.delegation.reviewsGoingOn()) sessions.add(id);
    return { sessions, runs: await this.workflowRunner.goingOn() };
  }

  /** Turns and sessions admitted and not yet working (`admitTurn`), and who waits for there to be none. */
  private admitting = 0;
  private readonly admittedWaiters = new Set<() => void>();
  /** Per worktree (its owning session's id): turns admitted into it and not yet working, and the safe removal holding it. */
  private readonly admittedInto = new Map<string, number>();
  private readonly beingRemoved = new Set<string>();
  /** Restores of removed worktrees under way, by owning session (`restoreWorktree`). */
  private readonly restoring = new Map<string, Promise<import('./runtime/session-worktrees.ts').RestoredFrom | null>>();
  /** Per worktree being removed safely: settles when that removal is done or refused (`holdForWorkflow` waits on it). */
  private readonly removals = new Map<string, Promise<void>>();
  /** Per worktree (its owning session's id): workflow steps under way in it (`holdForWorkflow`). */
  private readonly workflowHolds = new Map<string, number>();

  /** The session whose worktree a session works in: its host's for a guest, else its own. */
  private worktreeOwnerOf(sessionId: string): string {
    return this.records.get(sessionId)?.guest?.hostId ?? sessionId;
  }

  hasCliBackgroundWork(id: string): boolean {
    return this.background.list(id).length > 0 || this.commands.list(id).some((command) => command.status === 'running');
  }

  private installingCli: Agent | undefined;
  private readonly admittingByAgent = new Map<Agent | undefined, number>();

  get cliInstallHeld(): boolean {
    return this.installingCli !== undefined;
  }

  holdForCliInstall(agent: Agent): (() => void) | null {
    if (this.installingCli || this.admittingByAgent.has(agent) || this.admittingByAgent.has(undefined) || this.heldTurns.closed) return null;
    this.installingCli = agent;
    return () => { this.installingCli = undefined; };
  }

  private async withAgentProbe<T>(agent: Agent, work: () => Promise<T>): Promise<T> {
    if (this.installingCli === agent) throw new CliProbeDeferred();
    this.admittingByAgent.set(agent, (this.admittingByAgent.get(agent) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const remaining = (this.admittingByAgent.get(agent) ?? 1) - 1;
      if (remaining) this.admittingByAgent.set(agent, remaining);
      else this.admittingByAgent.delete(agent);
    }
  }

  private async withAgentActivity<T>(agent: Agent, work: () => Promise<T>): Promise<T> {
    const release = this.admitActivity(agent);
    try {
      return await work();
    } finally {
      release();
    }
  }

  /** An agent run for something other than a session's turn (a title, a sign-in): nothing keeps it, so a restart refuses it. */
  private admitActivity(agent: Agent): () => void {
    if (this.heldTurns.closed) throw new Refused(RESTART_HOLD_REFUSAL);
    return this.admitTurn(undefined, agent);
  }

  private admitTurn(sessionId?: string, agent?: Agent): () => void {
    if (this.installingCli && (!agent || agent === this.installingCli)) throw new Refused('Kestrel is installing an update for this CLI. Try again when it finishes.');
    const owner = sessionId ? this.worktreeOwnerOf(sessionId) : null;
    if (owner && this.beingRemoved.has(owner)) throw new Refused(WORKTREE_BEING_REMOVED);
    this.admitting++;
    this.admittingByAgent.set(agent, (this.admittingByAgent.get(agent) ?? 0) + 1);
    if (owner) this.admittedInto.set(owner, (this.admittedInto.get(owner) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.admitting--;
      const forAgent = (this.admittingByAgent.get(agent) ?? 1) - 1;
      if (forAgent) this.admittingByAgent.set(agent, forAgent);
      else this.admittingByAgent.delete(agent);
      if (owner) {
        const left = (this.admittedInto.get(owner) ?? 1) - 1;
        if (left > 0) this.admittedInto.set(owner, left);
        else this.admittedInto.delete(owner);
      }
      if (this.admitting > 0) return;
      for (const waiter of [...this.admittedWaiters]) waiter();
      this.rested();
    };
  }

  /**
   * A removal that must lose nothing (the automatic one, Storage's) holds the worktree from its last look to the stored
   * change: claimed before anything is awaited, refused while a turn into it is being admitted, and while it is held a
   * turn, a compaction or a guest's start there is refused (`admitTurn`). Inside the hold it looks again
   * (`stillSafeToRemove`) and keeps the worktree with that reason.
   */
  private async removeSafely(sessionId: string, remove: () => Promise<void>): Promise<void> {
    if (this.beingRemoved.has(sessionId)) throw new Refused('Kestrel is already removing this worktree.');
    if (this.admittedInto.has(sessionId)) throw new Refused('Kept the worktree: a turn in it is starting.');
    if (this.workflowHolds.has(sessionId)) throw new Refused(`Kept the worktree: ${WORKFLOW_USING_IT}`);
    // Checked out again and still being set up (`restoreWorktree`): whoever asked for it is about to use it.
    if (this.restoring.has(sessionId)) throw new Refused('Kept the worktree: it is being checked out again.');
    this.beingRemoved.add(sessionId);
    let settle = (): void => undefined;
    this.removals.set(sessionId, new Promise<void>((resolve) => { settle = resolve; }));
    try {
      const keep = await this.stillSafeToRemove(sessionId);
      if (keep) throw new Refused(`Kept the worktree: ${keep}`);
      const copies = this.artifactCopies.get(sessionId);
      if (copies) await dropCopies(copies.worktree, copies.copies, savedCopiesOf(await this.artifacts.list()));
      await remove();
    } finally {
      this.artifactCopies.delete(sessionId);
      this.beingRemoved.delete(sessionId);
      this.removals.delete(sessionId);
      settle();
    }
  }

  /**
   * Holds the worktree a workflow's lead works in (its host's for a guest) through one step of a run: its start, a
   * command's launch, the delivery of its result. A safe removal under way is waited out first (an active run keeps
   * the worktree, so it is refused; a run not yet stored then finds the folder as the removal left it), and while the
   * hold lasts a safe removal is refused. Between steps the stored run keeps it (`leadsOfUnfinishedRuns`).
   */
  async holdForWorkflow(leadId: string): Promise<() => void> {
    const owner = (await this.worktreeOwners([leadId])).values().next().value ?? leadId;
    for (let removal = this.removals.get(owner); removal; removal = this.removals.get(owner)) await removal;
    this.workflowHolds.set(owner, (this.workflowHolds.get(owner) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const left = (this.workflowHolds.get(owner) ?? 1) - 1;
      if (left > 0) this.workflowHolds.set(owner, left);
      else this.workflowHolds.delete(owner);
    };
  }

  /**
   * The disk is very low (diskLevelOf urgent): first the local pieces of artifact versions this computer can fetch again
   * from Kestrel Connect (kestrel-artifacts.md, section 9; never what exists only here), then the worktrees whose work is
   * safe elsewhere, each until the disk is above the warn line.
   */
  private async makeRoom(): Promise<CleanupOutcome> {
    const enough = () => (this.worktreesFreeBytes() ?? 0) >= DISK_WARN_BYTES;
    const artifacts = await this.artifacts.dropFetchable({ enough }).catch(() => ({ versions: 0, bytes: 0 }));
    // Room enough already: no worktree is looked at.
    if (artifacts.versions && enough()) return { off: false, removed: [], kept: [], failed: [], freedBytes: artifacts.bytes, artifacts };
    const outcome = await this.autoCleanup.now({ ignoreIdle: true, force: false, untilFree: true });
    return artifacts.versions ? { ...outcome, artifacts } : outcome;
  }

  /** The copies of saved artifacts a safe removal found in a worktree at its last look, by session. */
  private readonly artifactCopies = new Map<string, { worktree: string; copies: string[] }>();

  /** What is not committed in a worktree, with the copies of saved artifacts set apart (artifacts/copies.ts). */
  async uncommittedApart(worktree: string): Promise<Uncommitted> {
    return uncommittedInWorktree(worktree, savedCopiesOf(await this.artifacts.list()));
  }

  /**
   * Resolves true once every turn or session admitted before now shows as working (none is still starting), or false
   * after `ms`. The restart's idle check asks it after taking the hold, so a start that slipped in just before is seen.
   */
  admittedSettled(ms: number): Promise<boolean> {
    if (this.admitting === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const finish = (settled: boolean) => {
        clearTimeout(timer);
        this.admittedWaiters.delete(waiter);
        resolve(settled);
      };
      const waiter = () => finish(true);
      const timer = setTimeout(() => finish(false), ms);
      this.admittedWaiters.add(waiter);
    });
  }

  async start(req: StartRequest): Promise<Session> {
    if (!req.byUser) return startSession(this.host, req);
    const mention = await this.ticketMentioned(null, req.prompt);
    const session = await startSession(this.host, { ...req, ...(mention?.context ? { context: mention.context } : {}) });
    if (mention) await this.suggestions.suggest(session.id, { kind: TICKET_WORK_KIND, ...mention.payload });
    return session;
  }

  private readonly startingReviews = new Map<string, Promise<Session>>();

  /**
   * Start reviewing a request somebody asked the user to review, or give back the review already
   * started (review-requests/start.ts): a session in the request's project, at the request's commit.
   */
  async startReview(request: ReviewRequest, opts: StartReviewOptions = {}): Promise<Session> {
    const pending = this.startingReviews.get(request.key);
    if (pending) opts.progress?.('Waiting for the review to start…');
    const start = () => this.startRequestReview(request, opts);
    // Overlapping clicks, batch starts and automatic starts share one checkout. A refusal of an
    // automatic start still lets an explicit start make its own checks.
    const work = pending ? pending.catch(start) : start();
    this.startingReviews.set(request.key, work);
    try {
      return await work;
    } finally {
      if (this.startingReviews.get(request.key) === work) this.startingReviews.delete(request.key);
    }
  }

  private async startRequestReview(request: ReviewRequest, opts: StartReviewOptions): Promise<Session> {
    const session = await startReview(
      {
        projects: async () => (await this.workspace.state()).projects,
        // Archived ones too: a request has one review session, and one archived after an approval is brought back rather than a second made.
        sessions: async () => {
          const state = await this.workspace.state();
          return [...state.sessions, ...state.archived.sessions];
        },
        originOf: originUrl,
        git,
        byNumber: (host) => (host === 'github' ? githubByNumber() : gitlabByNumber()),
        who: () => this.whoDoesWhat.current(),
        connectedAgents: () => this.availableAgents(),
        planUsage: () => this.planUsage.view(),
        start: ({ effort, fast, ...req }) => this.start({ ...req, ...(effort ? { effort } : {}), ...(fast ? { fast: true } : {}) }),
        ...(this.reviewing ? { reviewing: this.reviewing } : {}),
        announces: async () => (await this.reviewPrefs.current()).announce,
        announceText: async () => (await this.reviewPrefs.current()).announceText,
        permission: async () => (await this.reviewPrefs.current()).permission,
        instructions: async () => (await this.reviewPrefs.current()).instructions,
        notice: (id, text) => this.notice(id, text, 'warning'),
        now: () => this.now(),
      },
      request,
      opts,
    );
    if ((await this.workspace.state()).archived.sessions.some((s) => s.id === session.id)) await this.workspace.setArchived('session', session.id, false);
    return session;
  }

  /**
   * A message for the agent: into the running turn ('delivered'), held for the next one ('queued'),
   * or a new turn ('sent'). A notice is refused while the agent works (runtime/turns.ts).
   */
  async reply(sessionId: string, text: string, change: Partial<SessionSettings> = {}, opts: ReplyOptions = {}): Promise<'sent' | 'delivered' | 'queued'> {
    // A sidebar being made again with another agent takes no message meanwhile, nor is one swapped while asked (asides.ts).
    return this.asides.admit(sessionId, () => this.replyNow(sessionId, text, change, opts));
  }

  /** The session is the user's again: its Autopilot goes off, and a repair its agent was doing for a workflow waits for them. */
  private async userTookOver(sessionId: string): Promise<void> {
    await this.autopilot?.userSpoke(sessionId);
    await this.prWorkflow?.tookOver(sessionId);
  }

  private async replyNow(sessionId: string, text: string, change: Partial<SessionSettings>, opts: ReplyOptions): Promise<'sent' | 'delivered' | 'queued'> {
    if (opts.notice || opts.fromAgent) return reply(this.host, sessionId, text, change, opts);
    // A worktree Kestrel removed because its work was safe elsewhere is made again first (worker-nodes.md 17.3).
    await this.restoreWorktree(sessionId);
    // The user's own message makes the session theirs again (docs/designs/pr-autopilot.md).
    if (!opts.autopilot) await this.userTookOver(sessionId);
    // Only what the user typed takes a ticket up: an Autopilot round or a review card's fix (`autopilot`) is Kestrel's words.
    const mention = isUserReply(opts) && !opts.composed ? await this.ticketMentioned(sessionId, text).catch(() => null) : null;
    // The ticket goes to the agent with the turn this message starts (or the next one, when it joins a running turn).
    const session = mention?.context ? (await this.workspace.state()).sessions.find((s) => s.id === sessionId) : undefined;
    const rec = session && mention?.context ? await this.queueNews(session, mention.context) : null;
    let outcome: Awaited<ReturnType<typeof reply>>;
    try {
      outcome = await reply(this.host, sessionId, text, change, opts);
    } catch (error) {
      // The message was not sent: neither is what it would have brought along, nor is the ticket taken up.
      if (rec) rec.inbox = rec.inbox.filter((t) => t !== mention?.context);
      throw error;
    }
    if (isUserReply(opts) && (await this.workspace.state()).sessions.some((s) => s.id === sessionId && s.markedComplete)) await this.workspace.setSessionComplete(sessionId, false);
    if (mention) await this.suggestions.suggest(sessionId, { kind: TICKET_WORK_KIND, ...mention.payload });
    return outcome;
  }

  /**
   * A design card's note sent back to the designer here (design-reviews.ts): Kestrel's sentence first, as news for the
   * turn, then the note as the user's own message, which counts as their words for a part it starts in turn. The turn
   * is a pass (`relay`): its end reports up and raises the card again. `relayId`: the send-back's id, from another
   * computer that may ask again when this one answered late; the designer gets the note once.
   */
  async relayDesignNote(designerId: string, note: string, relayId?: string): Promise<'sent' | 'delivered' | 'queued'> {
    if (relayId) {
      let outcome: 'sent' | 'delivered' | 'queued' = 'sent';
      await this.remoteStarts.relays.once(relayId, async () => {
        outcome = await this.relayDesignNote(designerId, note);
        return designerId;
      });
      return outcome;
    }
    const session = (await this.workspace.state()).sessions.find((s) => s.id === designerId);
    if (!session) throw new Refused('The designer’s session is no longer here.');
    // Counted here, on the designer's computer, whichever computer the card was answered on (design-reviews.ts `answered`).
    await this.workspace.agentParts.sentBack(designerId);
    await this.queueNews(session, withLearnText(REDRAW_TEXT, await this.learnTextFor(session, 'design')));
    return this.reply(designerId, note, {}, { relay: true });
  }

  /** A note from another session (shared/notes.ts): into the running turn, or held; never a turn of its own. */
  note(sessionId: string, text: string, from: MessageFrom): Promise<NoteOutcome> {
    return note(this.host, sessionId, text, from);
  }

  /**
   * A ticket the user's message names (shared/ticket-mention.ts): what to raise in the conversation,
   * and what the agent is told with the turn. Null when the message names none, or the session keeps its own.
   */
  private async ticketMentioned(sessionId: string | null, text: string): Promise<{ payload: Record<string, unknown>; context: string | null } | null> {
    const at = await this.tickets.situation(sessionId);
    if (!at) return null;
    const verdict = ticketMention(text, at);
    if (verdict.type === 'attach') {
      const brief = await this.tickets.brief(verdict.ticket.key);
      return { payload: { mode: 'attach', key: verdict.ticket.key, ref: verdict.ticket.ref }, context: `The user's message names ticket ${verdict.ticket.ref}; Kestrel has made it this session's ticket. Here it is as the tracker has it.\n\n${brief}` };
    }
    if (verdict.type === 'elsewhere') {
      return { payload: { mode: 'elsewhere', key: verdict.ticket.key, ref: verdict.ticket.ref, session: verdict.sessionId }, context: `The user's message names ticket ${verdict.ticket.ref}, which another session is already working on; it was not attached here.` };
    }
    if (verdict.type === 'several') return { payload: { mode: 'pick', tickets: verdict.tickets.map((t) => ({ key: t.key, ref: t.ref })) }, context: null };
    return null;
  }

  /** A ticket taken up from a message or a pick: attached and tagged; Kestrel proposes In progress, and a pick gives the agent the ticket with its next turn. */
  private async ticketTaken(sessionId: string, key: string, from: 'message' | 'pick'): Promise<Ticket> {
    const ticket = await this.tickets.attach(sessionId, key);
    // Not awaited: both go through this session's suggestions, which are handling the press that called this.
    void (async () => {
      if (from === 'pick') {
        const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
        if (session) await this.queueNews(session, `The user picked ticket ${ticket.ref} as this session's ticket. Here it is as the tracker has it.\n\n${await this.tickets.brief(key)}`);
      }
      // Attaching tagged the session with the key, so a card still asking to add that tag has its answer.
      await this.suggestions.settle(sessionId, 'tag', (p) => { const tag = (p as { tag?: unknown } | null)?.tag; return typeof tag === 'string' && sameTag(tag, ticket.ref); }, `Tagged ${ticket.ref}`);
      await this.proposeTicketStarted(sessionId);
    })().catch((error: unknown) => console.error('[kestrel] could not follow up the ticket', error));
    return ticket;
  }

  /** What the mid-turn messages need from here (runtime/mid-turn.ts). */
  private readonly midTurnHost: MidTurnHost = {
    apply: (id, rec, action) => this.apply(id, rec, action),
    emitLive: (id, patch) => this.emitLive(id, patch),
    setQueue: (id, rec, queue) => this.setQueue(id, rec, queue),
    forAgent: (id, attachments) => this.attachments.forAgent(id, attachments),
  };

  /** Compact the conversation by the agent's own means, as a turn (runtime/turns.ts `compactTurn`). */
  compact(sessionId: string): Promise<void> {
    return compactTurn(this.host, sessionId);
  }

  /** Send what is queued now, as one turn: "Send now" after a stop, a failure or a restart. */
  sendQueued(sessionId: string): Promise<void> {
    return sendQueued(this.host, sessionId);
  }

  /** Drop one queued message before it is sent. */
  removeQueued(sessionId: string, messageId: string, byAsker = false): Promise<void> {
    return dropQueued(this.host, sessionId, messageId, byAsker);
  }

  /**
   * News for a session from one it started. It waits for the session's next turn and is stored
   * with the conversation, so a restart does not lose it; a session not opened in this server
   * run is loaded for it. `wake`: it should start a turn, which the caller asks for (delegation.ts
   * `wakeIfIdle`), and which the next start of Kestrel asks for again if it could not. Null when the session never got an agent, so there is no one to tell.
   * `receipt`: its id, when it may be sent again after a restart: stored with the news, and null for one that is here already
   * (`again`: it says more than the one that is, and is given all the same).
   */
  async queueNews(session: Session, text: string, fromId?: string, card?: ReportCard, wake = false, receipt?: Receipt): Promise<Live | null> {
    const rec = await this.recordFor(session);
    if (!rec || (receipt && !takeReceipt(rec, receipt.id) && !receipt.again)) return null;
    if (wake) rec.wakeOwed = moreOwed(rec.wakeOwed, true);
    rec.inbox = [...rec.inbox, card ? { text } : text];
    if (fromId) rec.newsFrom.push(fromId);
    if (card) this.showReport(session.id, rec, card);
    else this.upkeep.schedulePersist(session.id, rec);
    return rec;
  }

  /**
   * Take in a report for a session here, to be written by the caller, who settles it. Until then no turn reads it and
   * nothing wakes for it. `receipt`: its id, when another computer sent it, which is stored with it, so one sent again is
   * kept once wherever a stop fell. Null when nobody is there to tell.
   */
  async arrive(id: string, { text, card, fromId, receipt, as, archived }: KeptReport): Promise<Arrival | null> {
    const state = await this.workspace.state();
    const live = state.sessions.find((s) => s.id === id);
    const session = live ?? (archived === 'keep' ? state.archived.sessions.find((s) => s.id === id) : undefined);
    const rec = session ? await this.recordFor(session) : null;
    if (!rec) return null;
    const news = !!live && as !== 'record';
    // A launcher the user marked complete is not started again for a workflow's outcome.
    const wakeOwed = !news ? false : as === 'wake' ? true : live.markedComplete ? false : 'workflow';
    const report: ArrivingReport = {
      receipt: receipt ?? randomUUID(),
      news: news ? (card || as === 'workflow' ? { text } : text) : null,
      recorded: news ? null : text,
      fromId: news ? (fromId ?? null) : null,
      wakeOwed,
    };
    rec.arriving = [...rec.arriving, report];
    this.showKept(id, rec, text, card, as, receipt);
    return {
      write: { id, detail: (stored) => ({ ...this.upkeep.detailOf(id, rec), ...waitingNews(rec, [...(stored.receipts ?? []), report.receipt]) }) },
      settle: (kept) => settleArrival(rec, report, kept),
    };
  }

  /** A report written with the session it is for when this resolves; the caller wakes it. Rejects, keeping nothing, when it could not be stored. False when nobody is there to tell. */
  async keepReport(id: string, report: KeptReport): Promise<boolean> {
    const arrival = await this.arrive(id, report);
    if (!arrival) return false;
    try {
      await this.workspace.setDetail(id, {}, undefined, arrival.write.detail);
    } catch (error) {
      arrival.settle(false);
      throw error;
    }
    arrival.settle(true);
    return true;
  }

  /** A report's card in the conversation, once: one sent again after a failed write is already there. */
  private showKept(id: string, rec: Live, text: string, card: ReportCard | undefined, as: KeptReport['as'], receipt?: string): void {
    const shown = card ? { text: card.metadata, delegationReport: card.report } : as === 'workflow' ? { text } : null;
    if (!shown) return;
    const noticeId = `notice-${receipt ?? randomUUID()}`;
    if (!rec.messages.some((m) => m.id === noticeId)) this.apply(id, rec, { type: 'notice', id: noticeId, level: 'info', ...shown });
  }

  /** Show the result even if the launcher cannot take a turn. The structured inbox entry
   * supplies the same text to its next turn without printing it a second time. */
  async deliverWorkflowResult(id: string, text: string, card?: ReportCard): Promise<void> {
    if (await this.keepReport(id, { text, card, as: 'workflow', archived: 'keep' })) await this.delegation.wakeIfIdle(id);
  }

  /**
   * The user's feedback to `fromId`, kept for the session here that started it (Delegation.tellFeedback) and stored when
   * this resolves. `wake`: news for the turn the caller gives it; otherwise, and for an archived session, it goes with the
   * next turn. False when there is no such conversation. Rejects, keeping nothing, when it could not be stored. The same
   * words given twice are two.
   */
  keepFeedback(id: string, fromId: string, text: string, wake: boolean): Promise<boolean> {
    return this.keepReport(id, { text, fromId, as: wake ? 'wake' : 'record', archived: 'keep' });
  }

  async recordCompletion(session: Session, text: string, card?: ReportCard): Promise<void> {
    const rec = await this.recordFor(session);
    if (!rec) return;
    rec.recordedReports.push(text);
    if (card) this.showReport(session.id, rec, card);
    await this.upkeep.persist(session.id, rec);
  }

  /** Write a session's queued news now. One that cannot be written is still held here, and is tried again on the record's timer. */
  async storeNews(id: string, rec: Live): Promise<void> {
    try {
      await this.upkeep.persist(id, rec);
    } catch (error) {
      console.error('[kestrel] could not store a report yet', id, error);
      this.upkeep.schedulePersist(id, rec);
    }
  }

  private showReport(id: string, rec: Live, card: ReportCard): void {
    this.apply(id, rec, { type: 'notice', id: `notice-${randomUUID()}`, text: card.metadata, level: 'info', delegationReport: card.report });
  }

  /** Who asked this session for work and has not been told: each is told once, so the list empties. */
  async takeAskers(session: Session): Promise<string[]> {
    const rec = await this.recordFor(session);
    if (!rec || rec.askers.length === 0) return [];
    const askers = rec.askers;
    rec.askers = [];
    rec.recordAskers = [];
    this.upkeep.schedulePersist(session.id, rec);
    return askers;
  }

  /** Withdraw queued work before yielding to the next turn's queue flush. */
  withdrawQueued(sessionId: string, ids: readonly string[]): void {
    const rec = this.records.get(sessionId);
    if (rec) this.setQueue(sessionId, rec, ids.reduce(removeQueued, rec.queue));
  }

  private setQueue(id: string, rec: Live, queue: SessionQueue): void {
    if (queue === rec.queue) return;
    rec.queue = queue;
    this.emitLive(id, { queue });
    this.upkeep.schedulePersist(id, rec);
  }

  /**
   * What a session's agent ran and read since the user last wrote: its commands in full, and its
   * tool calls as shown. For telling where it has been working (shared/session-move.ts).
   */
  turnWork(sessionId: string): string[] {
    const messages = this.records.get(sessionId)?.messages ?? [];
    const from = messages.findLastIndex((m) => m.author === 'you');
    const calls = messages.slice(from + 1).flatMap((m) => (m.activity ?? []).map((a) => a.text));
    return [...calls, ...this.commands.list(sessionId).map((c) => c.command ?? '')];
  }

  /** The followup's run a session works for, and who decides for it; null for a session of the user's own. */
  async runPart(sessionId: string): Promise<RunPart | null> {
    if (!this.followups) return null;
    const [{ rows }, { links }] = await Promise.all([this.followups.view(), this.workspace.view()]);
    return runPartOf(rows, links, sessionId);
  }

  /** Why a session cannot move itself into a project, or null (runtime/move-project.ts). */
  moveRefusal(session: Session): string | null {
    return moveRefusal(this.host, session, this.records.get(session.id));
  }

  /** Resolve again at acceptance. Only the role crosses the project boundary. */
  async assignmentForMove(session: Session, project: Project, brief?: string, provider?: Agent) {
    const run = this.records.get(session.id)?.roleRun ?? (await this.workspace.storedDetail(session.id))?.roleRun;
    const book = await this.agentBook.inUse();
    const previous = run?.role ?? book.agents.find(a => a.id === session.ranBy?.id)?.def.role;
    const who = await this.whoDoesWhat.current();
    if (!previous && (session.purpose || session.review || session.jobRun || who.suggestOrchestrator === false)) return null;
    const role = book.roles.find(r => r.id === (previous ?? 'orchestrator'));
    if (!role) return null;
    const [keys, homes] = await Promise.all([this.workspace.repos.ofProject(project), this.factories.homes()]);
    const factory = defaultFactoryOf(keys, homes.factories, homes.defaults);
    const choices = sessionAgents({ projectId: project.id, name: project.name, keys }, factory, book.agents, book.roles, who.presets);
    const result = destinationRole(role, choices, who, provider);
    if (!previous && !result.selected) return null;
    const roleRun = sessionRoleRun(result, brief ?? run?.brief ?? this.records.get(session.id)?.messages.find(m => m.author === 'you')?.text ?? '');
    const runner = !result.selected && role.id === 'orchestrator'
      ? lastModel(remembered(await this.workspace.getUiState()), provider)
      : result.runner;
    return { runner, roleRun, ranBy: roleRun.agent };
  }

  /** A session with no project moves into one, keeping its conversation (runtime/move-project.ts). Between turns only. */
  async moveToProject(sessionId: string, project: Project, source: ProjectFolder): Promise<{ directory: string; branch: string | null }> {
    const rec = await this.recordFor(await this.host.sessionOrThrow(sessionId));
    if (!rec) throw new Refused('This session has no conversation to move yet.');
    return claimTurn(this.host, sessionId, rec, async (session) => {
      if (isWorking(rec)) throw new Refused('The session is still working; it moves when its turn has ended.');
      const from = (await this.directoryOf(sessionId)) ?? this.host.scratch();
      return moveToProject(this.host, session, rec, project, source, from, await this.assignmentForMove(session, project, undefined, session.agent));
    });
  }

  /** Kestrel changes a session's model, effort or fast mode while its turn runs; it takes effect with its next turn (runtime/turns.ts). */
  moveSettings(sessionId: string, change: Partial<SessionSettings>): void {
    const rec = this.records.get(sessionId);
    if (rec) moveSettings(this.host, sessionId, rec, change);
  }

  private readonly answering = new Set<string>();

  /** A card may be answered from more than one window, but only one answer may run at a time. */
  async answer(sessionId: string, requestId: string, answer: InputAnswer): Promise<void> {
    const key = JSON.stringify([sessionId, requestId]);
    if (this.answering.has(key)) throw new Refused('This request is already being answered.');
    this.answering.add(key);
    try {
      await answerCard(this.host, sessionId, requestId, answer);
    } finally {
      this.answering.delete(key);
    }
  }

  /** Whether a session is running a turn now (or starting one, or has one a restart holds): what its Stop would stop. */
  isRunning(sessionId: string): boolean {
    return isWorking(this.records.get(sessionId)) || this.heldTurns.has(sessionId) || this.heldTurns.begins(sessionId);
  }

  /** Stop a running turn, or abandon a start still under way (runtime/turns.ts). */
  async stop(sessionId: string, { preserveAutopilot = false } = {}): Promise<void> {
    if (!preserveAutopilot) await this.userTookOver(sessionId);
    // A turn a restart held does not begin, and what the user wrote waits for them. One that was just beginning has, by
    // the time this is answered, and is stopped as any turn is. So does one on its way to the agent with nothing held: it
    // looks at the stops right before it begins (turns.ts `sendAdmitted`).
    const asked = this.records.get(sessionId);
    const onItsWay = !!asked && !isWorking(asked) && (asked.claims > 0 || !!asked.waking);
    const dropped = await this.heldTurns.drop(sessionId).catch(async (error: unknown) => {
      if (isWorking(this.records.get(sessionId))) await stopTurn(this.host, sessionId);
      throw error;
    });
    const rec = this.records.get(sessionId);
    if ((dropped || onItsWay) && !isWorking(rec)) {
      if (rec) this.setQueue(sessionId, rec, afterTurn(rec.queue, 'stopped'));
      if ((await this.sessionOrThrow(sessionId)).state === 'done') return;
    }
    return stopTurn(this.host, sessionId);
  }

  /** Live turns have their own event-driven watchdog. Only reconcile a stale running row here. */
  async checkWorkerTurn(observed: Session): Promise<{ active: boolean }> {
    if (this.isRunning(observed.id)) return { active: true };
    if (observed.state !== 'running') return { active: false };
    const detail = await this.workspace.storedDetail(observed.id);
    const minutes = detail?.settings?.dispatchedTimeoutMinutes ?? await this.workspace.sessionTimeoutMinutes();
    const current = await this.sessionOrThrow(observed.id);
    if (this.isRunning(current.id)) return { active: true };
    if (current.state === 'running' && current.updatedAt === observed.updatedAt && Date.now() - current.updatedAt >= minutes * 60_000) {
      this.notice(current.id, 'The worker found no active agent for this timed-out turn.', 'warning');
      await stopTurn(this.host, current.id);
    }
    return { active: false };
  }

  /** Nothing the agent's process ran is running any more: the background strip empties and the Commands pane marks them stopped. */
  private endRunning(sessionId: string): void {
    this.background.clear(sessionId);
    this.commands.endAll(sessionId, 'stopped');
  }

  /** What one command printed (runtime/commands.ts). */
  async commandOutput(sessionId: string, commandId: string): Promise<CommandOutput> {
    const session = await this.sessionOrThrow(sessionId);
    return this.commands.output(sessionId, commandId, this.records.get(sessionId)?.handle, AGENT_LABEL[session.agent]);
  }

  /**
   * "Retry command" on a command that has ended: the session's agent is told which command to run
   * again (shared/commands.ts, `retryMessage`), as a message from the user. Into the running turn
   * like any other while the agent works. Refused for a command still running, or one no longer listed.
   */
  async retryCommand(sessionId: string, commandId: string): Promise<'sent' | 'delivered' | 'queued'> {
    const session = await this.sessionOrThrow(sessionId);
    await this.recordFor(session);
    const command = this.commands.list(sessionId).find((c) => c.id === commandId);
    if (!command) throw new Refused('That command is not listed for this session any more.');
    if (!canRetry(command)) throw new Refused('That command is still running. Stop it first, or wait for it to end.');
    const output = await this.commands.output(sessionId, commandId, this.records.get(sessionId)?.handle, AGENT_LABEL[session.agent]).catch(() => ({ text: '' }));
    return this.reply(sessionId, retryMessage(command, output.text));
  }

  /** Stop one command: the background work it became (runtime/stop-work.ts); refused with the reason otherwise. */
  async stopCommand(sessionId: string, commandId: string): Promise<void> {
    const session = await this.sessionOrThrow(sessionId);
    await this.stopper.stopCommand({ sessionId, handle: this.records.get(sessionId)?.handle, agentName: AGENT_LABEL[session.agent] }, commandId);
  }

  /** Stop one piece of background work the session's agent left running (runtime/stop-work.ts). */
  async stopBackgroundTask(sessionId: string, taskId: string): Promise<void> {
    const session = await this.sessionOrThrow(sessionId);
    await this.stopper.stop({ sessionId, taskId, handle: this.records.get(sessionId)?.handle, agentName: AGENT_LABEL[session.agent] });
  }

  /**
   * The request a session asked to review, as a review request: who it is by and what it is called
   * are asked of the host (review-requests/convert.ts). Throws `Refused` when the host has no such request.
   */
  async requestToReview(home: RequestHome, number: number, url: string | undefined): Promise<ReviewRequest> {
    const terms = hostTerms(home.host);
    const found = await (home.host === 'github' ? githubByNumber() : gitlabByNumber()).pullRequestByNumber(home.folder.path, number);
    if (found.state === 'unavailable') throw new Refused(`Could not look up ${terms.long} ${terms.sigil}${number}: ${found.reason}`);
    const request = found.state === 'ready' ? found.value : null;
    if (!request) throw new Refused(`${terms.service} has no ${terms.long} ${terms.sigil}${number} in ${home.repository}.`);
    const base = { host: home.host, hostName: home.hostName, repository: home.repository, number, title: request.title, author: request.author ?? '', url: request.url || url || '', updatedAt: this.now() };
    return { ...base, key: reviewRequestKey(base), projectId: home.project.id };
  }

  /** Retarget open tabs before the source session leaves the workspace. */
  followReplacement(sessionId: string, replacementId: string): void {
    this.emitLive(sessionId, { replacedBy: replacementId });
  }

  /** A session gives way to another: every window showing it is told to show that one, then it is deleted. */
  async replaceWith(sessionId: string, replacementId: string): Promise<void> {
    this.followReplacement(sessionId, replacementId);
    await this.deleteSession(sessionId);
  }

  /** The idle checkout has no agent turn, design or verification cards. Never force its removal. */
  /**
   * Deletes a scheduled run's idle workspace and its guests: `deleted`; `busy` when a reply to one of them is being
   * admitted or work is queued, to try again later; `taken` when the lead took a turn of its own, never this cleanup's.
   */
  /**
   * Removes the clean worktree of a session that led a failed scheduled run whose keep time is up; the session, its
   * conversation and its branch stay, and a reply checks the worktree out again. False when something keeps it for now.
   */
  async releaseRunWorktree(sessionId: string): Promise<boolean> {
    try {
      await this.checkouts.discardWorktree(sessionId, false, true, true);
    } catch (error) {
      if (error instanceof Refused) return false;
      throw error;
    }
    this.notice(sessionId, 'Its scheduled run failed and the time to keep its worktree is up, so Kestrel removed the worktree. A reply checks it out again.', 'info');
    return true;
  }

  async deleteScheduledWorkspace(id: string, guests: string[]): Promise<'deleted' | 'busy' | 'taken'> {
    return this.asides.deleteIfIdle([id, ...guests], async () => {
      const live = this.recordOf(id);
      if (live?.queue.items.length) return 'busy' as const;
      if (live && (!live.unstarted || live.agentSessionId)) return 'taken' as const;
      await this.checkouts.deleteSession(id, true);
      return 'deleted' as const;
    });
  }

  /** Delete a session for good, with its worktree; its branch stays when it holds work (runtime/session-worktrees.ts). */
  async deleteSession(sessionId: string): Promise<void> {
    // A design card about it goes first, while its conversation is still here to say so; so does a verify report.
    await this.designs.withdraw([sessionId]).catch((error: unknown) => console.error('[kestrel] could not withdraw design cards', error));
    await this.verifies.withdraw([sessionId]).catch((error: unknown) => console.error('[kestrel] could not withdraw verify cards', error));
    await this.delegation.designsWithdrawn().catch((error: unknown) => console.error('[kestrel] could not carry on a review held for a design', error));
    return this.checkouts.deleteSession(sessionId);
  }

  /** At startup: mark sessions whose worktree folder is gone; says how many (runtime/session-worktrees.ts). */
  markLostWorktrees(): Promise<number> {
    return this.checkouts.markLostWorktrees();
  }

  /**
   * At startup, after the lost worktrees are marked: the automatic removal's pass soon and every six hours, and the disk
   * looked at when a turn starts or ends and when a worktree is made (worker-nodes.md 17.2 and 17.4). A change that may
   * make a worktree removable (an archive, a completion, a turn's end) asks for a pass after the settle time.
   */
  startCleanup(): void {
    this.autoCleanup.start();
    this.artifactUpkeep.start();
    let last = '';
    const offPrefs = this.cleanupPrefs.onChange(() => {
      this.autoCleanup.soon();
      this.workflowRunner.keepTimeChanged();
    });
    const offChanges = this.workspace.onChange(() => void this.workspace.state().then((state) => {
      const all = [...state.sessions, ...state.archived.sessions];
      this.anyRunning = all.some((s) => s.state === 'running');
      // What a pass or a look depends on: who is working, which worktrees exist, what is archived or complete.
      const signature = JSON.stringify([all.filter((s) => s.state === 'running' || s.state === 'attention').map((s) => s.id), all.filter((s) => s.worktreePath).map((s) => s.id), state.archived.sessions.map((s) => s.id), all.filter((s) => s.markedComplete).map((s) => s.id)]);
      if (signature === last) return;
      last = signature;
      void this.diskWatch.check();
      this.autoCleanup.soon();
    }).catch(() => undefined));
    this.stopDiskWatch = () => {
      offPrefs();
      offChanges();
    };
    void this.diskWatch.check();
  }

  /** Free bytes where the worktrees are kept (one `statfs`); null when it cannot be measured. */
  /** Free and total bytes where Kestrel keeps its worktrees, as Settings → Storage shows them; null when it cannot be read. */
  diskSpace(): { free: number; total: number } | null {
    try {
      const dir = join(this.dataDir, 'worktrees');
      const fs = statfsSync(existsSync(dir) ? dir : this.dataDir);
      return { free: fs.bavail * fs.bsize, total: fs.blocks * fs.bsize };
    } catch {
      return null;
    }
  }

  private worktreesFreeBytes(): number | null {
    try {
      const dir = join(this.dataDir, 'worktrees');
      const fs = statfsSync(existsSync(dir) ? dir : this.dataDir);
      return fs.bavail * fs.bsize;
    } catch {
      return null;
    }
  }

  /**
   * What the automatic removal decides from (shared/stale-worktrees.ts `AutoFacts`): this computer's own sessions with a
   * worktree on disk that might go, and for those only what git says (uncommitted files, commits on no remote).
   */
  private async autoFacts(opts: { idleDays: number; ignoreIdle: boolean }): Promise<AutoFacts[]> {
    const state = await this.workspace.state();
    const now = this.now();
    const archived = new Set(state.archived.sessions.map((s) => s.id));
    const all = [...state.sessions, ...state.archived.sessions];
    const busy = (s: { state: string }) => s.state === 'running' || s.state === 'attention';
    const leading = await this.leadsOfUnfinishedRuns();
    const retryable = await this.leadsKeptForRetry(now);
    const policies = await this.cleanupPrefs.all();
    const out: AutoFacts[] = [];
    for (const s of all) {
      if (s.hostId || s.runsOn || !s.worktreePath || !s.branch || s.worktreeDiscarded || !existsSync(s.worktreePath) || busy(s)) continue;
      const base = { state: s.state, merged: s.request === 'merged', complete: Boolean(s.markedComplete), archived: archived.has(s.id), lastActivityAt: activityAt(s) };
      if (!opts.ignoreIdle && staleReason(base, now, opts.idleDays) === null) continue;
      const where = await this.checkoutOf(s.id).catch(() => null);
      const review = this.delegation.reviewOf(s.id);
      out.push({
        ...base,
        sessionId: s.id,
        uncommitted: await this.uncommittedApart(s.worktreePath).then((u) => u.others, () => Number.NaN),
        unpushed: where ? await unpushedCommits(where.checkout, where.branch) : Number.NaN,
        guestWriting: all.some((g) => g.hostId === s.id && busy(g)),
        reviewOpen: Boolean(review && review.status !== 'done'),
        workflowRunning: leading.has(s.id) || this.workflowHolds.has(s.id),
        foreman: s.purpose === 'foreman',
        keptForRetry: retryable.has(s.id),
        mergeRemoves: defersMergeRemoval(policyFor(policies, s.startedIn)),
        mergeUnfinished: s.request === 'merged' && policyFor(policies, s.startedIn).archive && !archived.has(s.id),
        ...(s.ownWorktree ? { unmerged: where ? await unmergedCommits(where.checkout, where.branch, all.find((x) => x.id === s.ownWorktree!.intoId)?.branch ?? null) : Number.NaN } : {}),
      });
    }
    return out;
  }

  /**
   * Whether the automatic removal of a merged session's worktree deletes its local branch too: when its project's merge
   * clean-up asks for both, as the merge itself would have. The removal is safe, so it has no unpushed commits by then.
   */
  private async mergeDeletesBranch(sessionId: string): Promise<boolean> {
    const state = await this.workspace.state();
    const session = [...state.sessions, ...state.archived.sessions].find((s) => s.id === sessionId);
    // Only the removal the merge left for later, once its day is up: a low-disk pass that takes a worktree sooner, or one
    // whose merge archived it (and whose archive script may have failed), keeps the branch.
    if (session?.request !== 'merged' || this.now() - activityAt(session) < RECENTLY_USED_MS) return false;
    const policy = policyFor(await this.cleanupPrefs.all(), session.startedIn);
    return defersMergeRemoval(policy) && policy.deleteBranch;
  }

  /**
   * Asked just before a safe removal, so nothing that happened since the clean-up's look is missed: the reason to keep
   * the worktree (a guest at work in it, a review open, a turn being started, a changed file, a commit not pushed), or
   * null when it still loses nothing.
   */
  private async stillSafeToRemove(sessionId: string): Promise<string | null> {
    const state = await this.workspace.state();
    const all = [...state.sessions, ...state.archived.sessions];
    const busy = (s: { state: string }) => s.state === 'running' || s.state === 'attention';
    if (all.some((s) => s.id === sessionId && busy(s))) return 'its session is working.';
    if (all.some((g) => g.hostId === sessionId && busy(g))) return 'a session is at work in it.';
    const review = this.delegation.reviewOf(sessionId);
    if (review && review.status !== 'done') return 'a review of it is open.';
    if (this.workflowHolds.has(sessionId) || (await this.leadsOfUnfinishedRuns()).has(sessionId)) return WORKFLOW_USING_IT;
    if (all.some((s) => s.id === sessionId && s.purpose === 'foreman')) return 'it is a factory’s foreman, which waits in it for requests.';
    const where = await this.checkoutOf(sessionId).catch(() => null);
    if (!where) return 'Kestrel cannot find its checkout.';
    // A file kept as an artifact is a copy here (kestrel-artifacts.md, section 9): it does not keep the worktree, and the
    // removal deletes it so git's unforced remove finds nothing in the way.
    const apart = await this.uncommittedApart(where.worktree).catch(() => null);
    if (!(apart?.others === 0)) return 'it has files that are not committed.';
    if (apart.copies.length) this.artifactCopies.set(sessionId, { worktree: where.worktree, copies: apart.copies });
    else this.artifactCopies.delete(sessionId);
    const unpushed = await unpushedCommits(where.checkout, where.branch);
    if (!(unpushed === 0)) return 'it has commits that are not pushed.';
    const own = all.find((s) => s.id === sessionId)?.ownWorktree;
    if (own && !((await unmergedCommits(where.checkout, where.branch, all.find((s) => s.id === own.intoId)?.branch ?? null)) === 0)) return 'it has commits that were never merged back.';
    return null;
  }

  /**
   * The worktrees (by owning session) of every workflow run that has not ended or stopped: its commands work in its
   * lead's worktree, which for a guest lead is its host's.
   */
  private async leadsOfUnfinishedRuns(): Promise<Set<string>> {
    const runs = await this.workflows.runs.list();
    return this.worktreeOwners(runs.filter((r) => r.lead && r.state !== 'ended' && r.state !== 'stopped').map((r) => r.lead!));
  }

  /** The sessions whose worktree a scheduled run keeps for Retry stage: a stopped one until somebody acts on it, a failed one for its keep time. */
  private async leadsKeptForRetry(now: number): Promise<Set<string>> {
    const days = failedRunKeepDays(await this.cleanupPrefs.auto());
    const runs = await this.workflows.runs.list();
    return this.worktreeOwners(runs.filter((r) => r.lead && r.input.kind === 'schedule' && (r.state === 'stopped' || keepsForRetry(r, now, days))).map((r) => r.lead!));
  }

  /** Whether the user asked for this session's worktree to go: they marked it complete or archived it, or its merge clean-up removes it. */
  private async removalAsked(sessionId: string): Promise<boolean> {
    const state = await this.workspace.state();
    if (state.archived.sessions.some((s) => s.id === sessionId)) return true;
    const session = state.sessions.find((s) => s.id === sessionId);
    return Boolean(session?.markedComplete) || (session?.request === 'merged' && defersMergeRemoval(policyFor(await this.cleanupPrefs.all(), session.startedIn)));
  }

  /** The sessions owning the worktrees these sessions work in: a guest's host, else the session itself. */
  private async worktreeOwners(ids: readonly string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const state = await this.workspace.state();
    const hostOf = new Map([...state.sessions, ...state.archived.sessions].map((s) => [s.id, s.hostId ?? null]));
    return new Set(ids.map((id) => hostOf.get(id) ?? this.worktreeOwnerOf(id)));
  }

  /** At startup: every project's repository forgets worktrees whose folders are gone. */
  pruneWorktrees(): Promise<void> {
    return this.checkouts.pruneWorktrees();
  }

  /** A session's worktree and the main checkout it was cut from; refused, saying why, when it has none. */
  checkoutOf(sessionId: string): Promise<{ session: Session; checkout: string; worktree: string; branch: string }> {
    return this.checkouts.checkoutOf(sessionId);
  }

  /** Told when a worktree came or went (Settings → Storage elsewhere reads the offers record). Returns the undo. */
  onWorktreesChange(listener: () => void): () => void {
    return this.checkouts.onWorktreesChange(listener);
  }

  /** Every session worktree on disk, with its size and whether it is suggested for cleanup (worktree-cleanup.ts). */
  worktrees(refresh = false): Promise<WorktreeList> {
    return this.checkouts.worktrees(refresh);
  }

  /** Remove several worktrees in one go (shared/stale-worktrees.ts; runtime/worktree-list.ts says which and how). */
  removeWorktrees(which: BulkRemoval | readonly string[]): Promise<{ removed: number; failed: { title: string; reason: string }[] }> {
    return this.checkouts.removeWorktrees(which);
  }

  /**
   * A session whose worktree Kestrel removed gets it back at the same path (runtime/session-worktrees.ts); null when it
   * needs nothing. Two turns asking at once (a reply and a routed request) share one restore, so the second does not find
   * the first one's folder in the way; and one asking while a restore is setting up (the session already shows the path)
   * waits for the setup too. So callers ask every time rather than only when the session says it was removed.
   */
  restoreWorktree(sessionId: string): Promise<import('./runtime/session-worktrees.ts').RestoredFrom | null> {
    const pending = this.restoring.get(sessionId);
    if (pending) return pending;
    const restore = this.checkouts.restoreWorktree(sessionId).finally(() => this.restoring.delete(sessionId));
    this.restoring.set(sessionId, restore);
    return restore;
  }

  /**
   * Every turn, whoever starts it (the user's reply, a factory request given to its foreman, a report or an ask from
   * another session, a queued message), first makes again a worktree Kestrel removed because its work was safe elsewhere
   * (worker-nodes.md 17.3): its own, or its host's for a guest. Only a reply the user typed used to, so anything else
   * found the session unable to continue and waited on the user. The session as it is after the restore.
   */
  private async restoredForTurn(session: Session, rec: Live): Promise<Session> {
    const owner = session.hostId ?? rec.guest?.hostId ?? session.id;
    if (!(await this.restoreWorktree(owner))) return session;
    const state = await this.workspace.state();
    return state.sessions.find((s) => s.id === session.id) ?? state.archived.sessions.find((s) => s.id === session.id) ?? session;
  }

  /** Remove a session's worktree (and its branch when asked), ending its agent; the session stays, marked discarded. */
  discardWorktree(sessionId: string, deleteBranch: boolean, restorable = false): Promise<boolean> {
    return this.checkouts.discardWorktree(sessionId, deleteBranch, restorable);
  }

  /**
   * Archive a session as the user's archive does: its project's archive script first (unless
   * `skipScript`), then the workspace's archive, whose refusal (still working or waiting) is thrown
   * as it is. A failed script stops it: what failed, and the script's output, are returned.
   */
  async archiveSession(sessionId: string, skipScript = false, agreed?: readonly string[], alone = false, changedIds?: string[], replacement?: string): Promise<{ reason: string; output: string } | null> {
    // The sessions under it go with it, by one plan (workspace.ts `archivePlan`): refused while one of them is still at
    // work, each one's archive script first, and the write archives exactly these. `agreed`: the sessions whoever asked
    // was told of; more under it since then is refused, not archived unasked.
    // `alone`: this session and none under it, for an archive that was offered for one session (a review's, after its approval).
    const { ids } = await this.workspace.archivePlan(sessionId, { alone });
    if (agreed && ids.some((id) => !agreed.includes(id))) throw new Refused(MORE_UNDER_IT);
    for (const id of skipScript ? [] : ids) {
      const outcome = await this.runArchiveScript(id);
      const failure = outcome && scriptFailure('archive', outcome);
      if (outcome && failure) return { reason: `${failure} ${id === sessionId ? 'The session was not archived.' : 'Nothing was archived.'}`, output: outcome.tail };
    }
    await this.workspace.setArchived('session', sessionId, true, { only: ids, changedIds, replacement, onArchived: replacement ? () => this.followReplacement(sessionId, replacement) : undefined });
    // A design card about one of them goes: it can no longer be answered there, so it holds nothing back.
    await this.designs.withdraw(ids).catch((error: unknown) => console.error('[kestrel] could not withdraw design cards', error));
    await this.verifies.withdraw(ids).catch((error: unknown) => console.error('[kestrel] could not withdraw verify cards', error));
    await this.delegation.designsWithdrawn().catch((error: unknown) => console.error('[kestrel] could not carry on a review held for a design', error));
    return null;
  }

  /**
   * Before a session is archived: its project's archive script, run in its worktree. Null when there
   * is nothing to run, or the session is still working (archiving is refused for that anyway).
   */
  async runArchiveScript(sessionId: string): Promise<ScriptOutcome | null> {
    const state = await this.workspace.state();
    const session = state.sessions.find((s) => s.id === sessionId);
    if (!session || session.state === 'running' || session.state === 'attention') return null;
    const { env } = await resolveEnv(await this.projectEnv.all(), session.startedIn, state.projects.find((p) => p.id === session.startedIn)?.folders.find((f) => f.id === session.startedFolderId)?.path ?? null);
    return runArchive(this.projectScripts, session, state.projects, env);
  }

  /**
   * Asks every agent that can say for its account's plan usage, once, without a session or a turn
   * (the adapter's `planUsage`), and merges each answer into the one copy (plan-usage.ts). Called when
   * Kestrel starts; after that the copy follows what sessions report. Never rejects.
   */
  async askPlanUsage(): Promise<void> {
    await this.planUsage.loaded;
    await Promise.all(
      (Object.entries(this.adapters) as [Agent, AgentAdapter][]).map(async ([agent, adapter]) => {
        const usage = adapter.planUsage ? await this.withAgentProbe(agent, () => adapter.planUsage!()).catch(() => null) : null;
        if (usage) this.planUsage.note(agent, usage);
      }),
    );
  }

  /** After a restart no agent process exists: running sessions are interrupted, open prompts abandoned. */
  private readonly openCardsSeed: Runner;

  /** Opens the gate this start kept closed for what the last server held (`recoverAfterRestart`). */
  private openHeld: () => void = () => undefined;

  /** Agents can reach this server: what a restart held begins, in the order it came. Resolves when all of it has. */
  async beginHeldTurns(): Promise<void> {
    this.openHeld();
    await this.heldTurns.settled();
  }

  async recoverAfterRestart(): Promise<number> {
    this.openHeld = await this.heldTurns.load();
    const interrupted = await interruptAfterRestart(this.workspace, this.heldTurns.starting());
    void this.openCardsSeed.run(undefined);
    return interrupted;
  }

  /**
   * Raise and withdraw the cards about a pull request that needs the user from the PR store's answers
   * and Settings → Git (pull-requests/attention-watch.ts).
   * Called once, by the server, with the one store. `workflow` false: no pull request workflow runs, so a request an
   * agent opens raises the review card and Autopilot's offer directly, the path the workflow's own review and Autopilot
   * reuse; its tests ask for that.
   */
  watchRequestAttention(store: PullRequestStore, sample = false, watchPipeline?: (sessionId: string, base: string, sha: string) => Promise<void>, workflow = true): AttentionWatch {
    this.requestStore = store;
    this.prWorkflow?.stop();
    this.stopPRWorkflowLookup?.();
    this.prWorkflow = undefined;
    if (!sample && workflow) {
      this.prWorkflow = new PRWorkflow({
        workspace: this.workspace,
        runner: this.workflowRunner,
        publish: async (session, form, branch, how) => {
          const cwd = await this.directoryOf(session.id);
          // The branch itself is pushed, whichever one is checked out by now.
          if (!cwd || !branch) throw new Refused('The session has no checkout or no branch to open a pull request from.');
          const provider = await resolveProvider(await originUrl(cwd), sharedGlabSignIn);
          if (provider.kind === 'none') throw new Refused(provider.reason);
          const commands = provider.kind === 'gitlab' ? gitlabCommands : githubCommands;
          const { url } = await publishPR(cwd, branch, form, { ...how, commands });
          const number = pullRequestNumberOf(url);
          if (number === null) throw new Refused('The host did not return a pull request number.');
          store.due(session.id);
          void store.current(session.id).catch(() => undefined);
          return { number, host: provider.kind };
        },
        // A request action in a run of another workflow (pull-requests/request-actions.ts): the form Create pull request
        // prepares for the lead session's checkout, by the same function, its text written by the same writers.
        branchWorking: (session) => this.isRunning(session.id),
        askToCommit: async (session) => {
          await this.reply(session.id, `${COMMIT_REQUEST} Include the work done by this workflow on the branch.`, {}, { fromAgent: true });
        },
        prepare: async (session) => {
          const cwd = await this.directoryOf(session.id);
          if (!cwd) throw new Refused('The session the run works in has no checkout.');
          const branch = await currentBranch(cwd);
          if (!branch) throw new Refused('The run\'s checkout is not on a branch.');
          const provider = await resolveProvider(await originUrl(cwd), sharedGlabSignIn);
          if (provider.kind === 'none') throw new Refused(provider.reason);
          const commands = provider.kind === 'gitlab' ? gitlabCommands : githubCommands;
          const detail = await this.workspace.storedDetail(session.id);
          const model = this.modelToSend(session.agent, detail?.settings?.model ?? '') || undefined;
          const writers = detail?.workflowLead && !detail.agentSessionId ? [] : this.prWriters;
          if (await uncommittedFiles(cwd)) throw new CommitRequired('The run’s branch has uncommitted changes.');
          const prepared = await preparePR(cwd, branch, true, { commands, writers, agent: session.agent, model, base: (await this.gitDefaults.of(session.startedIn)).baseBranch });
          return { form: { title: prepared.title, body: prepared.body, base: prepared.base }, branch };
        },
        reviewReport: (session, reviewerId) => this.delegation.reviewReportOf(session.id, reviewerId),
        publications: this.runPublications,
        openRequest: async (session) => {
          const cwd = await this.directoryOf(session.id);
          if (!cwd) return null;
          const lookup = await store.current(session.id).catch(() => store.peek(session.id));
          const pr = lookup?.state === 'ready' ? lookup.value.pullRequests.find((p) => p.state === 'open' || p.state === 'draft') : undefined;
          if (!pr) return null;
          const provider = await resolveProvider(await originUrl(cwd), sharedGlabSignIn);
          return provider.kind === 'none' ? null : { number: pr.number, host: provider.kind };
        },
        ready: async (session, url, host, wanted) => {
          const cwd = await this.directoryOf(session.id);
          if (!cwd) throw new Refused('The checkout is unavailable.');
          await assertAllowed(wanted);
          try {
            await markReady(cwd, host, url, wanted);
          } finally {
            // Asked again whatever came of it: an answer that was lost may have been a yes.
            store.due(session.id);
            void store.current(session.id).catch(() => undefined);
          }
        },
        repair: {
          send: (session, text, id) => this.reply(session.id, text, {}, { autopilot: true, autopilotRun: id }),
          busy: (id, round) => this.isRunning(id) || (this.recordOf(id)?.queue.items ?? []).some(item => item.autopilotRun === round),
          minutes: async () => (await this.gitPrefs.autopilot()).roundMinutes,
        },
        requestOf: (id, branch) => {
          const lookup = store.peek(id);
          if (lookup?.state !== 'ready') return undefined;
          const pr = lookup.value.pullRequests.find(item => (item.state === 'open' || item.state === 'draft') && item.headBranch === branch);
          return pr && { number: pr.number, host: lookup.value.host };
        },
        signInAgain: askGlabAgain,
        review: (session, comment, flow) => this.startOwnReview(session.id, { workflow: true, wanted: async () => !(await this.workspace.prWorkflowLists())[session.id]?.some((other) => other.cancelled && other.id === flow.id), comment, askBeforeFixing: flow.choices.askBeforeFixing, mergeAfterReview: flow.choices.merge, ...(flow.choices.unattended ? { unattended: true as const } : {}) }),
        reviewState: async (session, savedReviewer) => {
          const record = await this.recordFor(session);
          const review = this.delegation.reviewOf(session.id);
          const problem = review?.status === 'done' ? record?.messages.find(message => message.id === reviewEndId(review.reviewerId, review.verification ? review.round : undefined))?.reviewEnd?.problem : undefined;
          // A manual review can replace the session's current record. Its predecessor's
          // cards still belong to the workflow and may contain a submitted selection.
          const savedFindings = !!savedReviewer && savedReviewer !== review?.reviewerId &&
            Object.values(record?.reviewCards ?? {}).some(({ roundFindings: card }) =>
              card?.reviewerId === savedReviewer && (card.findings.length > 0 || !!card.submitted));
          return { review, held: this.reviewUnderWay(session.id), problem, savedFindings };
        },
        granted: (grant) => this.grantedNow(grant),
        cancelOwned: async (id, flow) => {
          const session = (await this.workspace.state()).sessions.find(item => item.id === id);
          if (session) await this.recordFor(session);
          const pilot = await this.workspace.autopilot(id);
          const ownedRuns = new Set([flow.autopilotRun, flow.repair?.round?.id]);
          if (pilot && ((flow.id && pilot.workflowId === flow.id) || (flow.autopilotRun && (pilot.runId === flow.autopilotRun || pilot.repairOf === flow.autopilotRun)))) {
            await this.autopilot?.turnOff(id, 'The pull request workflow was cancelled.', pilot.runId);
            ownedRuns.add(pilot.runId);
          }
          const queued = (this.recordOf(id)?.queue.items ?? []).filter(item =>
            (item.autopilotRun && ownedRuns.has(item.autopilotRun)) ||
            (item.reviewRun && item.reviewRun === flow.reviewerId),
          );
          // Leave active review responses in place for stopReview to identify whether the author is
          // working on this review or is still on the unrelated turn a response is queued behind.
          // An earlier try may have ended the review and not the turn of whoever was at work on it.
          if (flow.reviewerId) await this.delegation.stopLeftOver(flow.reviewerId);
          const review = this.delegation.reviewOf(id);
          const activeReview = review?.reviewerId === flow.reviewerId && review?.status !== 'done';
          const withdrawn = queued.filter(item => !item.reviewRun || !activeReview);
          if (withdrawn.length) {
            this.withdrawQueued(id, withdrawn.map(item => item.id));
            await this.saveRecordNow(id);
          }
          const author = this.recordOf(id);
          const hasIndependentPilot = isWanted(pilot) && !ownedRuns.has(pilot.runId);
          if (!hasIndependentPilot && author?.autopilotTurn && ownedRuns.has(author.autopilotTurn) && this.isRunning(id)) {
            await this.stop(id, { preserveAutopilot: true }).catch(error => {
              if (!(error instanceof Refused) || this.isRunning(id)) throw error;
            });
          }
          if (!review || review.reviewerId !== flow.reviewerId) return;
          if (review.status !== 'done') await this.delegation.stopReview(id, review.reviewerId, false);
          else {
            const end = reviewEndId(review.reviewerId, review.verification ? review.round : undefined);
            if (this.recordOf(id)?.messages.some(message => message.id === end && message.reviewEnd?.state === 'open')) {
              await this.reviewEnds.settleCard(id, end);
            }
          }
        },
        cleanupFailed: (id, reason) => this.notice(id, `The pull request workflow was cancelled, but not everything it had under way could be stopped: ${reason} Kestrel goes on trying every few minutes. Stop this session or its review yourself if one is still working.`, 'warning'),
        resumeReview: (session, review, number) => this.delegation.resumeReview(session, review, number),
        closeFailedReview: async (session, review) => {
          await this.reviewEnds.settleCard(session.id, reviewEndId(review.reviewerId, review.verification ? review.round : undefined));
        },
        pullRequest: (id, number) => {
          const lookup = store.peek(id);
          return lookup?.state === 'ready' ? lookup.value.pullRequests.find(pr => pr.number === number) : undefined;
        },
        autopilot: async (id, merge, watch, number, workflowId) => {
          const pilot = await this.autopilotOrThrow().turnOn(id, { merge, watch }, number, undefined, workflowId);
          await this.delegation.adoptVerification(id, number);
          // Taken back while it was being turned on: the change found nothing to turn off then.
          const grant = workflowId ? (await this.workspace.prWorkflowLists())[id]?.find((f) => f.id === workflowId)?.grant : undefined;
          if (grant && !(await this.grantedNow(grant)).autopilot) await this.autopilotOrThrow().turnOff(id, GRANT_TAKEN_BACK, pilot.runId);
          return pilot.runId;
        },
        complete: async (id, connectGuard) => {
          const prefs = await this.completionPrefs.prefs();
          // Started or resumed over Kestrel Connect: only what that device may complete (shared/connect-visibility.ts),
          // checked now, when the step runs; with no Connect here to say what is kept off, it is left to a computer.
          const keptOff = this.connectKeptOff;
          if (connectGuard && !keptOff) throw new Refused(COMPLETE_KEPT_OFF);
          const refusal = connectGuard && keptOff ? (session: Session) => connectCompletionRefusal(session, keptOff) : undefined;
          const { changed, unpinned } = await this.workspace.completeSessions(id, true, { unpin: prefs.unpinOnComplete, refusal });
          const checkedFollowups: CheckedFollowup[] = [];
          if (changed.length && prefs.followupItem === 'always' && this.followups) {
            const completed = new Set(changed);
            for (const row of (await this.followups.view()).rows) {
              if (row.followupArchived) continue;
              for (const [index, item] of row.items.entries()) {
                if (item.checked || !item.launchedSessionId || !completed.has(item.launchedSessionId)) continue;
                try {
                  await this.followups.patch(row, { item: index, checked: true, outline: row.items.map(entry => [entry.text, entry.depth ?? 0]), expectSession: item.launchedSessionId, expectKey: item.key });
                  if (item.launchKey) checkedFollowups.push({ id: row.id, launchKey: item.launchKey, launchedSessionId: item.launchedSessionId });
                } catch (error) {
                  this.notice(id, error instanceof Error ? error.message : String(error), 'warning');
                }
              }
            }
          }
          return { changed, unpinned, askFollowup: prefs.followupItem === 'ask', checkedFollowups };
        },
      });
      this.stopPRWorkflowLookup = store.onChange(() => this.prWorkflow?.nudge());
      this.prWorkflow.nudge();
    }
    this.attentionWatch?.stop();
    this.attentionWatch = new AttentionWatch({
      registry: this.workspace.background,
      sessions: async () => (await this.workspace.state()).sessions,
      lookup: (id) => store.peek(id),
      prefs: () => this.gitPrefs.attention(),
      onChange: (listener) => {
        const offs = [this.workspace.onChange(listener), store.onChange(() => listener()), this.gitPrefs.onAttentionChange(() => listener())];
        return () => offs.forEach((off) => off());
      },
      raise: (id, card) => this.suggestions.suggest(id, { kind: REQUEST_KIND, ...card }),
      withdraw: (id, line) => this.suggestions.settle(id, REQUEST_KIND, (payload) => line(payload) !== null, (payload) => line(payload) ?? ''),
      withdrawGone: (id) => this.suggestions.withdrawGone(id),
      log: (line) => console.error(line),
      workMerged: async (id, merged) => {
        const session = (await this.workspace.state()).sessions.find((s) => s.id === id);
        const repo = await this.directoryOf(id);
        if (!session || !repo || !(await this.recordFor(session))) return undefined;
        return closeMergedFindings({
          cards: (sessionId) => this.records.get(sessionId)?.reviewCards ?? {},
          contains: (commit, head) => this.mergedHistory.contains(repo, commit, head),
          closeEnd: (sessionId, cardId) => this.reviewEnds.settleCard(sessionId, cardId),
          closeRound: (sessionId, cardId) => this.findingActions.close(sessionId, cardId),
        }, id, merged);
      },
      autopilotOn: (id) => this.autopilot?.isOn(id) ?? false,
    });
    this.autopilot?.stop();
    this.autopilot = new Autopilot({
      registry: this.workspace.background,
      sessions: async () => (await this.workspace.state()).sessions,
      lookup: (id) => store.peek(id),
      current: (id) => store.current(id),
      attention: () => this.gitPrefs.attention(),
      prefs: () => this.gitPrefs.autopilot(),
      save: (id, record) => this.workspace.setAutopilot(id, record),
      replace: (id, record, expected) => this.workspace.replaceAutopilot(id, record, expected),
      saveFor: (id, record, workflowId) => this.workspace.setAutopilotFor(id, record, workflowId),
      send: (id, text, runId) => this.reply(id, text, {}, { autopilot: true, autopilotRun: runId }),
      cancelConflictCI: async (id, pr, runId) => {
        if (sample) return 0;
        const found = await mergeContextOf(this.workspace, id, pr.number);
        if (!found) return 0;
        return cancelConflictCI(found.ctx, pr, async () => {
          const pilot = await currentAutopilot(this.workspace, id, runId);
          return pilot?.number === pr.number && pilot.round?.head === pr.headSha && !this.reviewUnderWay(id)
            && (await this.gitPrefs.autopilot()).cancelCiOnConflict;
        });
      },
      // Sample requests are made up: a merge of one could reach a real repository's request of the same number.
      mayMerge: (id, number, head) => this.delegation.mayMerge(id, number, head),
      // A run's Autopilot merges only while its run is at the merge stage: false leaves it to look again later.
      // Asked first, and again right before the host write (a stop or pause during the merge's reads holds it too).
      merge: async (id, pr, runId) => (sample ? Promise.reject(new Error('merging is unavailable for sample pull requests')) : !(await this.runLetsMerge(id, pr.number, runId)) ? false : mergeWhenGreen(this.workspace, store, id, pr.number, pr.headSha, runId, SessionRuntime.runAllowsMerge(pr.number), () => this.mergeGranted(id))),
      notice: (id, text, level) => this.notice(id, text, level),
      madeHere: (session, sha, branch) => commitIsHere(session.worktreePath, sha, branch),
      repairs: async (_id, record) => {
        const run = record.workflowId ? await this.workspace.runs.get(record.workflowId) : null;
        return !!run && (run.state === 'waiting' || run.state === 'running') && !run.closing && run.data.cancelled !== true;
      },
      // It holds while a review of the session's own work is under way: read from the review's own record each time.
      // Read from the session's own record, loaded when this run has not opened it yet: after a restart the hold is
      // what was stored, never "no review" for want of looking.
      reviewing: async (id) => {
        const session = (await this.workspace.state()).sessions.find(s => s.id === id);
        if (session && sessionWorkflows(session).some(flow => !flow.awaitingStart && workflowSteps(flow.choices, flow.existing)[flow.index] === 'review')) return true;
        if (session && !this.records.has(id)) await this.recordFor(session);
        return this.reviewUnderWay(id);
      },
      reviewStuck: (id) => this.reviewStuck(id),
      onChange: (listener) => {
        const offs = [this.workspace.onChange(listener), store.onChange(() => listener()), store.onPipelineChange(() => listener())];
        return () => offs.forEach((off) => off());
      },
      // The target branch's pipeline after a merge (Watch), kept current by the store; the watcher reads what it holds.
      watchPipeline: (id, base, sha) => (watchPipeline ? watchPipeline(id, base, sha) : store.watchPipeline(id, pipelineKey(base, sha), async () => unavailable('Pipelines cannot be asked for here'))),
      pipeline: (id, base, sha) => store.pipeline(id, pipelineKey(base, sha)),
      unwatchPipeline: (id) => store.unwatchPipeline(id),
      watchEnded: (id) => this.cleanUpHeld(id),
    });
    return this.attentionWatch;
  }

  async shutdown(): Promise<void> {
    // From here on nothing starts a turn: what would have is kept for the next start. What is starting is let finish, so
    // it is either stored or seen as cut off, never half made.
    this.heldTurns.end();
    await this.admittedSettled(ADMITTED_WAIT_MS);
    // A report that arrives from here on is stored, and wakes its session at the next start.
    this.delegation.holdWakes(true);
    await this.headless?.shutdown();
    this.stopHeadlessWatch?.();
    await this.openCardsSeed.close();
    await this.reviewAutopilot.stop();
    this.attentionWatch?.stop();
    this.autopilot?.stop();
    this.stopKeepAwake();
    await this.factoryRequests.close();
    this.stopReviewOffer();
    await this.prWorkflow?.stop();
    this.stopPRWorkflowLookup?.();
    this.stopMergeCleanup();
    this.stopDiskWatch();
    this.diskWatch.close();
    await this.autoCleanup.close();
    await this.artifactUpkeep.close();
    this.keepAwake.stop();
    this.knowledge.stop();
    for (const rec of this.records.values()) {
      this.upkeep.cancelTimers(rec);
    }
    await Promise.all([...this.records.values()].map((r) => r.handle?.stop().catch(() => undefined)));
    // Agents that keep a process per session (Codex) end it.
    await Promise.all([...this.records.values()].map((r) => r.handle?.close?.().catch(() => undefined)));
    await Promise.all([...this.records.entries()].map(([id, r]) => this.upkeep.flush(id, r)));
    await this.heldTurns.stored();
  }

  // ---- the browser tools' backend ------------------------------------------------------------

  /**
   * The window's pane in the app (browser-bridge.ts); a headless Chromium on a worker node (headless-browser/), refused
   * while the node has none, with the sentence that names the node and the command to run there.
   */
  private browserTools(opts: RuntimeOptions, platform: Platform): BrowserTools {
    const host = { notice: (id: string, text: string, level: 'error') => this.notice(id, text, level), shotsDir: (id: string) => shotsDirOf(this.dataDir, id) };
    if (this.kind !== 'node') return new BrowserTools(new BrowserBridge(), host, () => this.noWindow.browser);
    const name = opts.window?.name ?? '';
    const setting = new NodeBrowserSetting(opts.nodeBrowser?.settings);
    this.nodeBrowserSetting = setting;
    void setting.current().catch(() => undefined);
    const pin = browserPin(homedir());
    this.nodeBrowserNow = () => locateNodeBrowser({ dataDir: this.dataDir, home: homedir(), setting: setting.known(), platform, arch: process.arch, pin });
    const headless = new HeadlessBrowser({
      program: () => {
        const b = this.nodeBrowserNow!();
        return b.ready ? b.program : { refused: noBrowserRefusal(name, b) };
      },
      name: () => name,
      shotsDir: (id) => shotsDirOf(this.dataDir, id),
    });
    this.headless = headless;
    // A session archived or deleted closes its browser; nothing is read while none is open.
    this.stopHeadlessWatch = this.workspace.onChange(() => {
      if (headless.openSessions().length === 0) return;
      void this.workspace.state().then((state) => headless.keepOnly(new Set(state.sessions.map((s) => s.id)))).catch(() => undefined);
    });
    return new BrowserTools(headless, host, () => {
      const b = this.nodeBrowserNow!();
      return b.ready ? null : noBrowserRefusal(name, b);
    });
  }

  /** Why the browser tools cannot drive a browser here now (a node without one); null when they can. */
  browserRefusal(): string | null {
    const b = this.nodeBrowserNow?.();
    if (b) return b.ready ? null : noBrowserRefusal(this.computerName, b);
    return this.noWindow.browser;
  }

  /** On a worker node: the browser the tools drive now, by the one rule (shared/node-browser-state.ts). Null in the app. */
  nodeBrowser(): NodeBrowser | null {
    return this.nodeBrowserNow?.() ?? null;
  }

  // ---- internals -------------------------------------------------------------------------

  /**
   * A picture outside a session's folder kept with its attachments (a verify report's screenshot from the scratch
   * folder), so its card can show it by reference: its attachment id, or null when it could not be kept.
   */
  private keepPicture(sessionId: string, name: string, bytes: Buffer): string | null {
    try {
      const draftId = randomUUID();
      const kept = this.attachments.saveDraft(draftId, { name }, bytes);
      return this.attachments.claim(sessionId, { draftId, ids: [kept.id] })[0]?.id ?? null;
    } catch {
      return null;
    }
  }

  /** A verify round's claims, counted on the author's part and the verifier's own (agent-book/parts.ts). */
  private async countClaims(verifierId: string, authorId: string, round: import('@kestrel/agent-contract/reviews').VerifyRound): Promise<void> {
    const n = verifyCounts(round.claims);
    await this.workspace.agentParts.claims(verifierId, n.works + n.fails, n.fails);
    if (authorId !== verifierId) await this.workspace.agentParts.claims(authorId, n.works + n.fails, n.fails);
  }

  /** The shared scratch folder sessions without a directory work in, made when first needed. */
  private scratch(): string {
    const folder = join(this.dataDir, 'scratch');
    mkdirSync(folder, { recursive: true });
    return folder;
  }

  private async sessionOrThrow(id: string): Promise<Session> {
    const session = (await this.workspace.state()).sessions.find((s) => s.id === id);
    if (!session) throw new Refused(`No such session: ${id}`);
    return session;
  }

  /** Snapshot the sender's command eligibility for a child whose computer cannot read its ancestors. */
  async delegatesCommandsUnasked(sessionId: string, mode: PermissionLevel | undefined): Promise<boolean> {
    if (!mode || !(await this.sandboxAllow.view()).inherit) return false;
    const starters = await startersOf(this.host, sessionId);
    return leavesSandboxUnasked([mode, ...starters.map((s) => s.mode)], true);
  }

  /** The applied permission, including sessions that have not been opened since restart. */
  async permissionOf(sessionId: string): Promise<PermissionLevel | undefined> {
    const live = this.recordOf(sessionId);
    if (live) return live.settings.permission;
    const stored = await this.workspace.storedDetail(sessionId);
    return this.recordOf(sessionId)?.settings.permission ?? stored?.settings?.permission;
  }

  /** The live record, loaded from storage when the session predates this server run (runtime/bring-up.ts). */
  async recordFor(session: Session): Promise<Live | null> {
    const held = this.records.get(session.id);
    if (held) return held;
    const loaded = await loadRecord(this.host, session);
    // A card whose work was under way when Kestrel last stopped is settled now: nothing is carrying it on.
    if (loaded) this.suggestions.interrupted(session, loaded.messages);
    return loaded;
  }

  /** A plain folder has no worktree, so two editing sessions would trample each other. */
  checkPlainFolderFree(project: Project, folder: ProjectFolder, sessions: readonly Session[], except?: string): void {
    assertPlainFolderFree(project, folder, sessions, (id) => this.records.get(id), except, (id) => this.heldTurns.reserves(id, except));
  }

  /** The folder a pane's scope opens in (scope-folder.ts); for a project, directory `folderId` or its default. */
  async folderOf(scopeKey: string, folderId?: string | null): Promise<string | null> {
    return scopeFolder(scopeKey, {
      sessionFolder: (id) => this.directoryOf(id),
      projectFolder: async (id) => projectDirectory((await this.workspace.state()).projects, id, folderId),
    });
  }

  /** The folder a session works in: the worktree it works in (its host's for a guest), its plain directory, or the shared scratch folder. */
  /** The session's open (or draft) pull request and its checkout, from the PR store; null when none is open. */
  async openRequestOf(sessionId: string): Promise<{ cwd: string; number: number; host: 'github' | 'gitlab' } | null> {
    const store = this.requestStore;
    const cwd = await this.directoryOf(sessionId);
    if (!store || !cwd) return null;
    const lookup = await store.current(sessionId).catch(() => store.peek(sessionId));
    const pr = lookup?.state === 'ready' ? lookup.value.pullRequests.find((p) => p.state === 'open' || p.state === 'draft') : undefined;
    if (!pr) return null;
    const provider = await resolveProvider(await originUrl(cwd), sharedGlabSignIn);
    return provider.kind === 'none' ? null : { cwd, number: pr.number, host: provider.kind };
  }

  async directoryOf(sessionId: string): Promise<string | null> {
    return sessionDirectory(await this.workspace.state(), sessionId, join(this.dataDir, 'scratch'));
  }

  /** Why a scope's folder is not where its work is (a discarded or missing worktree), or null (scope-folder.ts `sessionFolderOf`). */
  async folderNote(scopeKey: string): Promise<string | null> {
    const scope = parseScope(scopeKey);
    if (scope?.kind !== 'session') return null;
    return sessionFolderOf(await this.workspace.state(), scope.id, join(this.dataDir, 'scratch'))?.note ?? null;
  }

  /**
   * Whether a file edit may go ahead (runtime/agent-options.ts): refused, with what to do instead,
   * when the file is inside another session's worktree or another registered project.
   */
  editVerdict(sessionId: string, ownProjectId: string | null, directory: string, action: ToolAction): Promise<Intercept> {
    return editVerdict(this.host, sessionId, ownProjectId, directory, action);
  }

  /** `ticket_read` and `ticket_update`: the session's ticket, read now; a change to it only ever proposed, as a `ticket` suggestion. */
  private ticketTools(sessionId: string): Pick<KestrelToolHost, 'ticketRead' | 'ticketUpdate' | 'ticketList'> {
    return {
      ticketRead: async (args) => {
        try {
          return { text: await this.tickets.read(sessionId, args?.key) };
        } catch (error) {
          return { isError: true, text: error instanceof Error ? error.message : String(error) };
        }
      },
      ticketList: async (args) => {
        try {
          this.agentBook.switch.require();
          return { text: JSON.stringify(await this.tickets.list(args)) };
        } catch (error) {
          return { isError: true, text: error instanceof Error ? error.message : String(error) };
        }
      },
      ticketUpdate: async (args) => {
        if (!args.key) return this.suggestions.suggest(sessionId, { ...args, kind: TICKET_KIND });
        try {
          this.agentBook.switch.require();
          const stage = await this.workflowRunner.storeStageOf(sessionId);
          return await this.suggestions.suggest(stage?.lead ?? sessionId, { ...args, kind: TICKET_KIND, batch: stage?.run ?? sessionId });
        } catch (error) {
          return { isError: true, text: error instanceof Error ? error.message : String(error) };
        }
      },
    };
  }

  /** `followup_read`, `followup_check` and `followup_archive`: the followups this session offered or was started from (followups/agent-tools.ts). */
  private followupTools(sessionId: string): Pick<KestrelToolHost, 'followupRead' | 'followupCheck' | 'followupArchive' | 'followupPlan' | 'followupCombine' | 'followupChange'> {
    const service = () => {
      if (!this.followups) throw new Refused('Followups are not available here.');
      return this.followups;
    };
    return {
      followupPlan: async (args) => this.followupRuns?.plans.propose(sessionId, args) ?? { isError: true, text: PLAN_NOT_ASKED },
      followupChange: async (args) => (this.followupRuns ? proposeChange(sessionId, args, {
        ...this.runChanges(), byUser: (id) => this.recordOf(id)?.turnByUser === true, facts: (row) => this.followupRuns!.plans.facts(row),
        orchestrates: (id) => this.followupRuns!.orchestrator.runOf(id), raise: (id, draft) => this.suggestions.raise(id, id, draft),
      }) : { isError: true, text: CHANGE_NOT_YOURS }),
      followupCombine: async (args) => this.followupRuns?.combiner.tool(sessionId, args) ?? { isError: true, text: COMBINE_NOT_YOURS },
      ...followupTools(sessionId, {
      view: () => service().view(),
      patch: (row, body, allowed) => service().patch(row, body, true, allowed),
      titleOf: async (id) => (await this.workspace.state()).sessions.find((s) => s.id === id)?.title ?? 'This session',
      workOf: async (row) => (row.plan && this.followupRuns ? runWork(row.plan, row, await this.followupRuns.plans.facts(row)) : null),
      }),
    };
  }

  /** Throws while this computer takes no starts from another device. */
  private async mayStartFromAfar(): Promise<void> {
    if (!(await this.remoteStarts.prefs()).allowed) throw new Refused(remoteStartsOff(this.elsewhere?.here()?.name ?? 'this computer'));
  }

  /** What the card of a run's proposed change does (followups/change-kind.ts). */
  private runChanges(): RunChangeDeps {
    const plans = () => {
      if (!this.followupRuns) throw new Refused('Followups are not available here.');
      return this.followupRuns.plans;
    };
    return {
      row: async (id) => plans().row(id), projects: async () => (await this.workspace.view()).projects, check: async (id, change) => plans().check(id, change),
      apply: async (id, change, phone, guard) => plans().ask(id, change, phone ? () => this.mayStartFromAfar() : undefined, guard),
    };
  }

  /** Whether this computer runs a followup's list. */
  async followupsHere(id: string): Promise<boolean> {
    const session = (await this.followups?.view())?.rows.find((row) => row.id === id)?.runSessionId;
    return !session || (await this.followupRuns?.isHere(id, session)) === true;
  }

  /**
   * The sentence a correction carries to a session an agent of the book runs (shared/agent-brief.ts `learnText`), with
   * the three places it may put what it learned worked out for that session: its role's notes file in its repository, whether
   * it may write there, and whether a knowledge base is in use. '' for a session no agent ran.
   */
  async learnTextFor(session: Session | undefined, taughtBy: 'design' | 'finding' | 'verify'): Promise<string> {
    if (!session?.ranBy) return '';
    return learnText(session.ranBy, taughtBy, await this.lessonPlaces(session));
  }

  /** Whether this computer runs the session (archived or not), rather than another computer of the account. */
  private async runsHere(sessionId: string): Promise<boolean> {
    const state = await this.workspace.state();
    return state.sessions.some((s) => s.id === sessionId) || state.archived.sessions.some((s) => s.id === sessionId);
  }

  /**
   * What agent_learn needs that only the computer running the session knows: the note its design was last sent back
   * with, what the user last typed there, and where its agent may put a lesson. The holder's side of agent_learn for a
   * session another computer asks about; refused for a session this computer does not run, never passed on again.
   */
  async lessonFactsHere(args: { sessionId: string }): Promise<LessonFacts> {
    const session = (await this.workspace.state()).sessions.find((s) => s.id === args.sessionId);
    if (!session) throw new Refused('That session is not on this computer.');
    await this.snapshot(session.id);
    const [sentBackNote, places] = await Promise.all([this.designs.sentBackNote(session.id), this.lessonPlaces(session)]);
    return { sentBackNote, typed: lastTypedOf(this.recordOf(session.id)?.messages ?? null), places };
  }

  /** `lessonFactsHere` asked of the computer that runs the session, through the funnel; its answer checked before use. */
  private async lessonFactsThere(sessionId: string): Promise<LessonFacts> {
    const facts = lessonFactsOf(await this.held.perform('session.lessonFacts', { sessionId }));
    if (!facts) throw new Refused(`The computer that runs session ${sessionId} gave no readable answer about what taught it. Record what taught it as a finding or verify (with what), or leave session out.`);
    return facts;
  }

  /** Where a session's agent may put a lesson (shared/agent-brief.ts `LessonPlaces`). */
  async lessonPlaces(session: Session): Promise<LessonPlaces> {
    const view = await this.agentBook.view();
    const agent = session.ranBy ? view.agents.find((a) => a.id === session.ranBy!.id) : undefined;
    const role = agent ? roleNamed(agent.def.role, view.roles) : undefined;
    const project = await this.projectOfSession(session.id);
    const hasRepository = !!project && !project.away && project.folders.some((f) => f.isGit);
    const knowledge = !!(await this.knowledge.settings().catch(() => null))?.projectId;
    return { notesPath: agent && hasRepository ? notesPathOf(agent.def, role?.name ?? agent.def.role) : null, mayWrite: partMayWrite(role?.kind, hasRepository), knowledge };
  }

  /** The project a session works in, or null when it has none. */
  private async projectOfSession(sessionId: string): Promise<Project | null> {
    const state = await this.workspace.state();
    const session = state.sessions.find((s) => s.id === sessionId);
    return state.projects.find((p) => p.id === session?.startedIn) ?? null;
  }

  /** `knowledge_search`, `knowledge_read` and `knowledge_propose`: the knowledge base read as merged; an addition only ever proposed, as a `knowledge` suggestion. */
  /** A factory of the user's an agent names (by id or name), for something made in it: its id; refused for The Nest and one that is not there. */
  async factoryNamed(given: string): Promise<string> {
    const found = await this.factories.named(given);
    if (found.builtIn) throw new Refused(NEST_REFUSAL);
    return found.id;
  }

  async takeRunNote(request: RunNoteRequest): Promise<{ text: string }> {
    this.agentBook.switch.require();
    const problem = noteRefusal(request.note, true, request.run);
    if (problem) throw new Refused(problem);
    if (textHasKey(request.note)) throw new Refused('Remove the key from the note before sending it.');
    await this.workflowRunner.control(request.run, { type: 'run-note', request });
    return { text: 'Recorded on the run. It goes to the current or next session stage and starts no turn.' };
  }

  /** A person's Stop of a run, from any computer of the account, through the funnel (`run.stop`, held/funnel.ts). */
  async stopRun(id: string, reason?: string, now?: boolean): Promise<unknown> {
    return this.held.perform('run.stop', { run: id, reason: reason?.trim().slice(0, 500) || 'Stopped by you.', ...(now ? { now } : {}) });
  }

  /**
   * A person's control of a run (Retry, Skip, Pause, Resume, a gate's answer, its options, Stop), from any computer of the
   * account, through the funnel (`run.control`, `run.stop`). Matt, 2026-12-20: no control of a run is only for the
   * computer that holds it.
   */
  async controlRun(id: string, event: RunEvent): Promise<unknown> {
    if (event.type === 'stop') return this.stopRun(id, event.reason, event.now);
    return this.held.perform('run.control', controlArgsOf(id, event));
  }

  /**
   * `workflow_start` of a workflow that runs only on other computers: started on one of them as a start by hand in the
   * workflow's factory, in the caller's project (Foreman.startByHand, through the funnel's `run.start`).
   */
  private async startWorkflowElsewhere(sessionId: string, workflow: { id: string; factory: string; project: string; name: string }, text: string, options?: Record<string, unknown>): Promise<{ run: string; computer: string }> {
    const project = await this.projectOfSession(sessionId);
    if (!project) throw new Refused('A run works in a project, and this session has none. Move it into the project first.');
    const keys = (await this.agentScopes()).find((s) => s.projectId === project.id)?.keys ?? [];
    const covered = (await this.factories.factory(workflow.factory)).projects;
    const key = workflow.project !== 'all' ? (keys.includes(workflow.project) ? workflow.project : null) : (keys.find((k) => covered.includes(k)) ?? null);
    if (!key) throw new Refused(workflow.project !== 'all' ? `"${workflow.name}" is for the repository ${workflow.project}, and this session's project is not.` : `"${workflow.name}" works in the projects of its factory, and this session's project is not one of them. Add the project to the factory first.`);
    // The session leads the run from here as it would lead one run here (workflows/run-lead.ts): its cards, progress and end
    // report come back to it, with its delegate parent told as for a local run.
    const { orchestrator } = await this.workflowHost.leadOf(sessionId);
    const title = (await this.workspace.state()).sessions.find((s) => s.id === sessionId)?.title.slice(0, 200) ?? '';
    const lead = { session: sessionId, ...(title ? { title } : {}), ...(orchestrator ? { orchestrator } : {}) };
    const arrival = await this.foreman.startByHand(workflow.factory, { project: key, workflow: workflow.name, text, ...(options ? { options } : {}) }, lead);
    const run = arrival.runs.at(-1);
    if (!run) throw new Refused(arrival.reason ?? `"${workflow.name}" could not be started.`);
    const computer = this.elsewhere?.computers().find((c) => c.id === arrival.machine)?.name ?? 'another computer of the account';
    return { run, computer };
  }

  private async runNote(sessionId: string, args: { run: string; note: string }): Promise<ToolResult> {
    try {
      this.agentBook.switch.require();
      const note = args.note.trim();
      const problem = noteRefusal(note, true, args.run);
      if (problem) throw new Refused(problem);
      if (textHasKey(note)) throw new Refused('Remove the key from the note before sending it.');
      const run = await this.workspace.runs.get(args.run);
      if (!run?.inFactory || run.state === 'ended' || run.state === 'stopped') throw new Refused('There is no such run under way in a factory.');
      const sender = (await this.workspace.state()).sessions.find((session) => session.id === sessionId);
      if (!sender || sender.purpose === 'drafting') throw new Refused('This session cannot send a note to a run.');
      // The same factory scope as the store. Passing the run's factory resolves a project in several.
      await this.sessionFactoryStoreScope(sessionId, run.inFactory.id, true);
      const request = { run: run.id, factory: run.inFactory.id, id: crypto.randomUUID(), fromId: sender.id, fromTitle: sender.title.slice(0, 200), note };
      await this.held.perform('run.note', request);
      return { text: 'Recorded on the run. It goes to the current or next session stage and starts no turn.' };
    } catch (error) {
      return { isError: true, text: error instanceof Error ? error.message : String(error) };
    }
  }

  async factoryStoreOperation(raw: unknown, sessionId?: string, writer = 'User'): Promise<unknown> {
    this.agentBook.switch.require();
    const parsed = storeOperation.safeParse(raw);
    if (!parsed.success) throw new Refused(`Invalid factory store request. Check the operation, fields and filters. A field's value is ${STORE_VALUE_WORDS}; remove is a list of field names.`);
    const input = parsed.data;
    const scope = sessionId
      ? await this.sessionFactoryStoreScope(sessionId, input.factory, input.op === 'put' || input.op === 'put-many' || input.op === 'delete')
      : input.factory ? { factory: await this.factoryNamed(input.factory), writer } : null;
    if (!scope) throw new Refused('Name the factory whose store you want to use.');
    return this.workspace.factoryStore.operate(scope.factory, input, scope.writer, await this.factoryStoreLocation(scope.factory));
  }

  private async sessionFactoryStoreScope(sessionId: string, named: string | undefined, writes: boolean): Promise<{ factory: string; writer: string }> {
    const session = (await this.workspace.state()).sessions.find((candidate) => candidate.id === sessionId);
    if (!session) throw new Refused('This session is no longer available.');
    if (session.purpose === 'drafting' && writes) throw new Refused('A drafting session can only read the factory store.');
    const stage = await this.workflowRunner.storeStageOf(sessionId);
    const draft = session.purpose === 'drafting' ? (await this.factoryDrafts.list()).find((record) => record.session === sessionId) : null;
    const fixed = stage?.factory ?? session.foremanOf ?? draft?.factory;
    const writer = stage?.writer ?? `Session ${session.id}`;
    if (fixed) {
      const factory = await this.factoryNamed(fixed);
      if (named && await this.factoryNamed(named) !== factory) throw new Refused('This session only has access to its own factory store.');
      return { factory, writer };
    }
    if (stage || session.purpose === 'drafting' || session.purpose === 'foreman') throw new Refused('This session has no factory store.');
    const project = await this.projectOfSession(sessionId);
    const keys = project ? await this.workspace.repos.ofProject(project) : [];
    const choices = factoriesOfProject(keys, await this.factories.own());
    const chosen = named ? findFactory(named, choices) : choices.length === 1 ? choices[0] : null;
    if (!chosen || chosen.builtIn) throw new Refused(choices.length > 1 && !named ? 'Name which factory store this project belongs to.' : 'This session has no access to that factory store.');
    return { factory: chosen.id, writer };
  }

  async factoryStoreCommand(raw: unknown): Promise<unknown> {
    const args = raw as { input?: unknown; writer?: unknown } | null;
    const writer = typeof args?.writer === 'string' && /^Run [a-zA-Z0-9_-]+ command [a-zA-Z0-9_-]+$/.test(args.writer) ? args.writer : 'Command';
    return this.factoryStoreOperation(args?.input, undefined, writer);
  }

  private async factoryStoreTool(sessionId: string, args: StoreOperation): Promise<ToolResult> {
    try {
      return { text: JSON.stringify(await this.factoryStoreOperation(args, sessionId)) };
    } catch (error) {
      return { isError: true, text: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Every project an agent may be scoped to: its id, name and repository keys (the scopes route, agent_propose). */
  /** Which (session, factory) pairs were told of a request instead of a delegate, so each is told once. */
  private readonly nudgedPairs = new Set<string>();

  /**
   * The nudge for a stage session's `delegate` or `spawn` naming projects (shared/factory-requests.ts `otherFactoryNudge`):
   * one sentence per other factory looking after one of them, once per session and factory.
   */
  async factoryNudges(sessionId: string, projects: readonly string[]): Promise<string[]> {
    if (!this.agentBook.switch.on || projects.length === 0) return [];
    const own = await this.workflowRunner.factoryOfStage(sessionId);
    if (own === undefined) return [];
    const [factories, scopes, state] = await Promise.all([this.factories.own(), this.agentScopes(), this.workspace.state()]);
    const ownKeys = factories.find((f) => f.id === own)?.projects ?? [];
    const lines: string[] = [];
    for (const named of new Set(projects.map((p) => p.trim()))) {
      const project = state.projects.find((p) => p.id === named || p.name.toLowerCase() === named.toLowerCase() || p.folders.some((f) => f.path === named));
      const keys = project ? (scopes.find((s) => s.projectId === project.id)?.keys ?? []) : [];
      if (!project || keys.length === 0 || keys.some((k) => ownKeys.includes(k))) continue;
      const other = factories.find((f) => f.id !== own && f.projects.some((k) => keys.includes(k)));
      if (!other || this.nudgedPairs.has(`${sessionId}|${other.id}`)) continue;
      this.nudgedPairs.add(`${sessionId}|${other.id}`);
      lines.push(otherFactoryNudge(project.name, other.name, 'factory_request'));
    }
    return lines;
  }

  /**
   * An ordinary session as a request to another factory reads it (factories/requests.ts): its title, project and keys,
   * purpose, whether it is archived, and how deep the work it is part of already is: the chain depth of the nearest run
   * whose lead or stage it is or descends from (by the links that started it), so a request from a session a routed
   * run's stage started counts against the same depth bound a stage's own request does.
   */
  private async requestingSession(id: string): Promise<RequestingSession | null> {
    const state = await this.workspace.state();
    const live = state.sessions.find((x) => x.id === id);
    const session = live ?? state.archived.sessions.find((x) => x.id === id);
    if (!session) return null;
    // The project it is in now: one it was moved into once it started (`landedIn`), as a run it starts takes.
    const projectId = session.landedIn ?? session.startedIn ?? null;
    const project = state.projects.find((p) => p.id === projectId) ?? null;
    const keys = project ? (project.away ? (project.elsewhere?.repos ?? []) : await this.workspace.repos.ofProject(project)) : [];
    const runs = await this.workflows.runs.list();
    let depth: number | undefined;
    let inActiveWorkflow = false;
    const seen = new Set<string>();
    for (let at: string | undefined = id; at && !seen.has(at) && seen.size < 32; at = state.links.find((l) => l.childId === at)?.parentId) {
      seen.add(at);
      for (const run of runs) {
        const isStage = Object.values(run.stages).some((stage) => stage.session === at);
        if (run.lead === at || isStage) depth ??= run.input.chain?.depth ?? 0;
        if (isStage && (run.state === 'running' || run.state === 'waiting' || run.state === 'paused')) inActiveWorkflow = true;
      }
    }
    const keptOff = this.connectKeptOff?.(projectId) ?? false;
    return { id, title: session.title, projectName: project?.name ?? null, keys, ...(session.purpose ? { purpose: session.purpose } : {}), archived: !live, depth: depth ?? 0, inActiveWorkflow, keptOff };
  }

  /**
   * A message kept in a session's conversation before this returns (factories/requests.ts delivers a request's outcome
   * this way, and marks it told only after): an archived session gets it recorded for its next turn, with no turn now,
   * there when it is restored; any other is given it as news (`wake`: its next turn) and its record is written at once
   * rather than later. False when there is no such session.
   */
  private async deliverKept(sessionId: string, text: string, wake: boolean): Promise<boolean> {
    const state = await this.workspace.state();
    const live = state.sessions.find((x) => x.id === sessionId);
    const session = live ?? state.archived.sessions.find((x) => x.id === sessionId);
    if (!session) return false;
    if (!live || !wake) {
      await this.recordCompletion(session, text);
      return true;
    }
    // Queued and written on the session found here, with no second look that an archive in between could miss: archived
    // meanwhile, the written news is there for its next turn after it is restored.
    const rec = await this.queueNews(session, text, undefined, undefined, true);
    if (!rec) return false;
    await this.upkeep.persist(sessionId, rec);
    await this.delegation.wakeIfIdle(sessionId);
    return true;
  }

  async agentScopes(): Promise<AgentScope[]> {
    return Promise.all((await this.workspace.state()).projects.map(async (p) => ({ projectId: p.id, name: p.name, keys: p.away ? (p.elsewhere?.repos ?? []) : await this.workspace.repos.ofProject(p) })));
  }

  /** Keep agents whose projects are unregistered in the book, outside the tools' inventory. */
  private async agentsForTools() {
    const [view, scopes] = await Promise.all([this.agentBook.inUse(), this.agentScopes()]);
    return { ...view, agents: view.agents.filter((agent) => agent.def.factory !== null || scopes.some((scope) => projectOwnsAgent(scope, agent))) };
  }

  private knowledgeTools(sessionId: string): Pick<KestrelToolHost, 'knowledgeSearch' | 'knowledgeRead' | 'knowledgePropose' | 'agentList' | 'agentRead' | 'agentLearn' | 'agentPropose'> {
    const answer = async (work: (project: Project | null) => Promise<string>): Promise<ToolResult> => {
      try {
        return { text: await work(await this.projectOfSession(sessionId)) };
      } catch (error) {
        return { isError: true, text: error instanceof Error ? error.message : String(error) };
      }
    };
    return {
      knowledgeSearch: (args) => answer((project) => this.knowledge.search(project, args.query)),
      agentList: () => answer(async () => agentListText(await this.agentsForTools())),
      agentRead: (args) => answer(async () => {
        const view = await this.agentsForTools();
        const wanted = args.agent.trim().toLowerCase();
        const agent = view.agents.find((a) => a.id === args.agent.trim()) ?? view.agents.find((a) => a.def.name.toLowerCase() === wanted);
        if (!agent) throw new Refused(`There is no agent "${args.agent}". agent_list names them.`);
        return agentReadText(agent, view.roles);
      }),
      knowledgeRead: (args) => answer((project) => this.knowledge.read(project, args.id)),
      agentLearn: agentLearnTool(sessionId, {
        projectName: async (session) => (await this.projectOfSession(session.id))?.name ?? null,
        account: () => this.delegation.accountSessions(),
        book: { view: () => this.agentBook.inUse(), learn: (id, request) => this.agentBook.learn(id, request) },
        // What only the session's own computer knows: read here for a session here, else from the computer it runs on.
        places: async (session) => ((await this.runsHere(session.id)) ? this.lessonPlaces(session) : (await this.lessonFactsThere(session.id)).places),
        sentBackNote: async (id) => ((await this.runsHere(id)) ? this.designs.sentBackNote(id) : (await this.lessonFactsThere(id)).sentBackNote),
        lastTyped: async (id) => ((await this.runsHere(id)) ? (await this.lessonFactsHere({ sessionId: id })).typed : (await this.lessonFactsThere(id)).typed),
        suggest: (id, args) => this.suggestions.suggest(id, args),
        act: (id, args) => this.suggestions.act(id, args),
      }),
      knowledgePropose: (args) => this.suggestions.suggest(sessionId, { ...args, kind: KNOWLEDGE_KIND }),
      agentPropose: agentProposeTool(sessionId, {
        view: () => this.agentsForTools(),
        projectId: async () => (await this.projectOfSession(sessionId))?.id,
        factoryAllowed: () => this.agentBook.switch.require(),
        notesExist: async (path) => {
          const project = await this.projectOfSession(sessionId);
          const folder = project?.folders.find((candidate) => candidate.isGit);
          return folder ? onDefaultBranch(folder.path, path).catch(() => null) : null;
        },
        scopes: () => this.agentScopes(),
        factoryNamed: (given) => this.factoryNamed(given),
        // A new agent runs on its role's preset in Who does what, by name; with none, on the agent of the session that proposed it.
        runnerFor: async (role) => {
          const kind = presetRoleOf(role.kind);
          const who = await this.whoDoesWhat.current();
          const preset = role.id === 'orchestrator' ? orchestratorsOf(who)[0] : kind ? rolePreset(who, kind) : null;
          if (preset) return { preset: preset.name };
          const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
          return { agent: session?.agent ?? 'claude', model: '', effort: '' };
        },
        suggest: (id, args) => this.suggestions.suggest(id, args),
      }),
    };
  }

  /** This computer's Set up this computer checklist, handed over once Kestrel Connect has made it (index.ts). */
  private setupSteps: SetupSteps | null = null;

  useSetupSteps(steps: SetupSteps | null): void {
    this.setupSteps = steps;
  }

  /** What Kestrel Connect holds now: whether a project (null: no project) is kept off it, or null while it holds nothing (start-server.ts). */
  useHeldKeptOff(keptOff: () => ((projectId: string | null) => boolean) | null): void {
    this.heldKeptOff = keptOff;
  }

  /** What the imported sessions' two suggestion kinds do it with: the one filing action, and Kestrel Connect's switch. */
  private importedKindDeps(workspace: Workspace): ImportedKindDeps {
    return {
      fileImported: (ids, projectId) => workspace.fileImported(ids, projectId),
      unfileImported: (before) => workspace.unfileImported(before),
      projects: async () => (await workspace.state()).projects,
      createProject: (name) => createProject(workspace, { name, folders: [] }),
      removeProject: (id) => workspace.removeProject(id),
      keptOff: () => this.heldKeptOff(),
    };
  }

  /** `imported_list`, `imported_read`, `imported_file`, `imported_propose_project` (import/sort-tools.ts). */
  private importedTools(sessionId: string): ImportedSortTools {
    return importedSortTools(sessionId, {
      state: () => this.workspace.state(),
      messages: async (id) => (await this.workspace.storedDetail(id))?.messages ?? null,
      importFailures: () => this.workspace.importFailures(),
      act: (id, args) => this.suggestions.act(id, args),
      suggest: (id, args) => this.suggestions.suggest(id, args),
      inReview: async (id) => inSomeoneElsesReview(id, await this.workspace.state()),
    });
  }

  /** Kestrel Connect's reader of other computers' held project files (start-server.ts); null when signed out or absent. */
  useHeldProjectFiles(reader: HeldProjectFiles | null): void {
    this.heldProjectFiles = reader;
  }

  /** A worker node's mirror of the account's projects (start-server.ts): what its agents are told, and what their tools clone. */
  useNodeProjects(mirror: NodeProjectsTools | null): void {
    this.nodeProjects = mirror;
  }

  /** A worker node's push of each session's branch when a turn ends (start-server.ts). */
  useNodePush(pusher: NodePusher | null): void {
    this.nodePush = pusher;
  }

  /**
   * The account's other computers, through Kestrel Connect (delegate-elsewhere/port.ts): where `delegate` and `spawn` may
   * send work, and where a delegated child's report goes back. Null with no account: naming a computer is refused.
   */
  useElsewhere(port: ElsewherePort | null): void {
    this.elsewhere = port;
  }

  /** A worker node's updater (start-server.ts): what its offers record says, and what a start is refused with while it updates. */
  useNodeUpdate(updater: NodeUpdateOps | null): void {
    this.nodeUpdate = updater;
  }

  /** What GET /api/projects/:id/setup answers: the project's setup and the MCP servers it may switch on. */
  async projectSetupView(projectId: string): Promise<unknown> {
    const project = (await this.workspace.state()).projects.find((p) => p.id === projectId);
    if (!project) throw new Refused('No such project');
    return { ...(await this.workspace.projectSetup(project.id)), servers: await switchableHere(this.mcpServers ?? null, projectPath(project), project.id) };
  }

  /** What this computer's New session box offers another device (`session.startChoices`): set by its Connect dispatcher. */
  startChoicesHere: (() => Promise<unknown>) | null = null;

  /** What goes with a project removed from another computer (its page's shells): set by the HTTP server. */
  projectRemovedHere: ((projectId: string) => void) | null = null;

  /** This computer's set-up value request cards (`setup.values`): set by its Connect dispatcher. */
  setupValuesHere: SetupValueOpsDeps['values'] = () => null;

  /** A worker node's settings and Restart, as another computer's page changes them (start-server.ts). */
  useNodeSettings(settings: NodeSettingsOps | null): void {
    this.nodeSettings = settings;
  }

  /** `setup_list`, `setup_run_step`, `setup_run_command` (setup-actions/agent-tools.ts). */
  private setupTools(sessionId: string): Pick<KestrelToolHost, 'setupList' | 'setupRunStep' | 'setupRunCommand'> {
    const platform = hostPlatform();
    return setupToolsFor(sessionId, {
      steps: () => this.setupSteps,
      session: async (id) => (await this.workspace.state()).sessions.find((s) => s.id === id) ?? null,
      mode: (id) => this.recordOf(id)?.settings.permission,
      approve: (id, request) => this.requestApproval(id, request),
      platform,
      home: homedir(),
      run: nodeRunner(platform),
    });
  }

  /** The Kestrel tools one session gets (delegation, display, suggestions, tickets, knowledge, browser, simulator). */
  jobs?: JobsScheduler;
  jobActions?: import('./jobs/service.ts').JobsService;
  vault: VaultSync | null = null;

  private async readVault(sessionId: string, name: string): Promise<ToolResult> {
    const context = async () => {
      const session = (await this.workspace.state()).sessions.find(({ id }) => id === sessionId);
      if (!session || !isWorking(this.records.get(sessionId))) throw new Refused('Vault reads require an active session.');
      return session.startedIn ?? null;
    };
    const project = await context();
    const vault = this.vault;
    if (!vault) throw new Refused('Vault is unavailable here.');
    const prepared = await vault.agentRead(name, project);
    if (prepared.approvalRequired) {
      if (inReplay()) throw new Refused('A Vault read needs a new approval.');
      const allowed = await this.requestApproval(sessionId, {
        id: `vault-read-${randomUUID()}`, kind: 'approval', tool: 'vault_read', title: 'Allow agent to read a Vault secret?',
        detail: `The agent in this session will receive the value of “${name}”.`,
        options: [{ id: 'deny', label: 'Deny', role: 'deny' }, { id: 'allow', label: 'Allow once', role: 'allow' }],
      });
      if (!allowed) throw new Refused('The Vault read was not approved.');
    }
    if (await context() !== project) throw new Refused('The session’s project changed. Ask again.');
    return { text: prepared.read().value };
  }

  private jobsForTools() {
    if (!this.jobActions) throw new Refused('Scheduled jobs are unavailable here.');
    return this.jobActions;
  }

  private async jobTool(session: string, action: Parameters<NonNullable<KestrelToolHost['jobTool']>>[0], args: Record<string, unknown>): Promise<ToolResult> {
    const jobs = this.jobsForTools();
    if (action === 'list') return { text: JSON.stringify({ jobs: (await jobs.view()).map((job) => jobs.describe(job)), availableComputers: jobs.computers().map(({ name }) => name) }) };
    if (action === 'read') return { text: JSON.stringify(jobs.describe(await jobs.read(String(args.id)), true)) };
    if (action === 'preflight') {
      const lines = await jobs.action(String(args.id), 'job.preflight', {}) as { machine: string; lines: unknown }[];
      return { text: JSON.stringify(lines.map(({ machine, lines }) => ({ computer: jobs.nameOf(machine), lines }))) };
    }
    return this.suggestions.suggest(session, { ...args, action, kind: JOB_CARD });
  }

  /** What the artifact tools need to know of a session (artifacts/tools.ts): its project as Vault names it, its factories, its run. */
  private async artifactSession(sessionId: string): Promise<ArtifactSession> {
    const state = await this.workspace.state();
    const session = state.sessions.find((s) => s.id === sessionId);
    if (!session) throw new Refused('This session is no longer available.');
    const project = state.projects.find((p) => p.id === session.startedIn) ?? null;
    const scoped = project ? (await vaultProjects(this.workspace, this.workflows.machine())).find((p) => p.localId === project.id) : undefined;
    const keys = project ? await this.workspace.repos.ofProject(project) : [];
    const stage = await this.workflowRunner.storeStageOf(sessionId);
    const own = (await this.factories.own()).filter((f) => !f.builtIn);
    const factories = stage ? own.filter((f) => f.id === stage.factory) : factoriesOfProject(keys, own).filter((f) => !f.builtIn);
    return {
      sessionId,
      title: session.title,
      agent: session.agent,
      othersReview: inSomeoneElsesReview(sessionId, state),
      readsOnly: isReadOnlyPurpose(session.purpose),
      project: project && scoped ? { id: scoped.id, name: project.name } : null,
      factories: factories.map((f) => ({ id: f.id, name: f.name })),
      stage: stage ? { run: stage.run, stage: stage.stage, factory: stage.factory } : null,
      factoriesOn: this.agentBook.switch.on,
    };
  }

  /**
   * A held artifact's waiting version, saved by a session that is not a stage of a run (section 8): a card in that
   * session's conversation that never blocks, showing the exact change against the version in use.
   */
  private async proposeHeldArtifact(sessionId: string, record: ArtifactRecord, version: ArtifactVersion): Promise<void> {
    const key = artifactNameKey(artifactName(record));
    const workflows = record.scope.kind === 'factory'
      ? (await this.workflows.view()).workflows.filter((w) => w.factory === (record.scope as { factory: string }).factory && namedArtifacts(w.def.stages).has(key)).map((w) => w.def.name)
      : [];
    const proposal = await proposalPayload(this.artifacts, record, version, workflows);
    if (!proposal) return;
    await this.suggestions.suggest(sessionId, { kind: ARTIFACT_PROPOSAL_KIND, proposal });
    const raised = this.heldCards.get(record.id) ?? new Set<string>();
    raised.add(sessionId);
    this.heldCards.set(record.id, raised);
  }

  /** The sessions whose conversation shows a held artifact's card, by artifact: to take it down once it is settled elsewhere. */
  private readonly heldCards = new Map<string, Set<string>>();

  /**
   * A held artifact changed: an open card about a version that no longer waits (the user chose it, or another, in its tab
   * or on another computer) is taken down with the line its answer would have left.
   */
  private async settleHeldCards(artifactId: string): Promise<void> {
    const sessions = this.heldCards.get(artifactId);
    if (!sessions) return;
    const record = await this.artifacts.get(artifactId);
    const current = record ? currentVersion(record)?.id : undefined;
    for (const sessionId of [...sessions]) {
      let open = 0;
      for (const card of await this.suggestions.cardsIn(sessionId).catch(() => [] as Suggestion[])) {
        if (card.kind !== ARTIFACT_PROPOSAL_KIND || card.state !== 'open') continue;
        const p = asProposalPayload(card.payload.proposal);
        if (!p || p.artifactId !== artifactId) continue;
        const waiting = record && keptVersions(record).some((v) => v.id === p.versionId) && current === p.inUseId;
        if (waiting) open += 1;
        else this.suggestions.replace({ ...card, state: current === p.versionId ? 'answered' : 'expired', answeredAt: this.now(), line: proposalAnsweredLine(p, current === p.versionId) });
      }
      if (!open) sessions.delete(sessionId);
    }
    if (!sessions.size) this.heldCards.delete(artifactId);
  }

  /** What the artifact routes read (artifacts/routes.ts). */
  artifactRouteDeps(): ArtifactRoutesDeps {
    return {
      store: this.artifacts,
      workflowArtifacts: this.workflowArtifacts,
      workflow: async (id) => this.workflows.workflow(id).catch(() => null),
      run: async (id) => (await this.workflows.runs.get(id)) ?? null,
      // The account's links: a session another computer runs has its outputs read here too.
      links: async () => (await this.workspace.view()).links,
      factoriesOn: () => this.agentBook.switch.on,
    };
  }

  /**
   * What a phone is told of the artifacts (shared/phone-artifacts.ts `phoneArtifactsOf`): each record with its scope in
   * words, whether it is kept off here, and whether a version is on Kestrel Connect, so the phone can open it there.
   */
  async phoneArtifacts(): Promise<PhoneArtifactFacts[]> {
    const [records, states] = await Promise.all([this.artifacts.list(), this.artifacts.syncStates()]);
    const names = new Map<string, string>();
    const out: PhoneArtifactFacts[] = [];
    for (const record of records) {
      if (isRemoved(record)) continue;
      const key = scopeKey(record.scope);
      if (!names.has(key)) names.set(key, await this.artifactScopeName(record.scope));
      const place = await this.artifacts.place(record);
      const state = states.get(record.id);
      out.push({
        record, scope: names.get(key)!, keptOff: !!place.keptOff,
        onConnect: (versionId) => !!state && state.remote !== null && state.objects[versionId]?.length === record.versions.find((v) => v.id === versionId)?.chunks,
        namedNow: record.scope.kind === 'factory' ? await this.workflowArtifacts.namedNow(record.scope, artifactName(record)) : false,
      });
    }
    return out;
  }

  /** What the Artifacts page's routes read (artifacts/library.ts). */
  artifactLibraryDeps(): ArtifactLibraryDeps {
    return {
      store: this.artifacts,
      scopes: () => this.artifactScopes(),
      nameOf: (scope) => this.artifactScopeName(scope),
      heldView: (record) => this.workflowArtifacts.heldView(record),
      factoriesOn: () => this.agentBook.switch.on,
    };
  }

  /** An artifact as its tab shows it, from a session's strip or the top strip (shared/artifacts.ts `artifactView`). */
  async artifactView(record: ArtifactRecord): Promise<ArtifactView> {
    return artifactViewOf(record, this.artifactLibraryDeps(), await this.artifactScopeName(record.scope), artifactView);
  }

  /**
   * Where the user may add a file, each named as a row names it: the projects not archived (by their account id, with
   * this computer's id when it has the project), the factories while Factories is on, and the account.
   */
  async artifactScopes(): Promise<ArtifactScopeChoice[]> {
    const view = await this.workspace.view();
    const projects = (await vaultProjects(this.workspace, this.workflows.machine())).slice(0, view.projects.length);
    const factories = this.agentBook.switch.on ? (await this.factories.own()).filter((f) => !f.builtIn) : [];
    const seen = new Set<string>();
    const out: ArtifactScopeChoice[] = [];
    for (const p of projects) {
      const key = scopeKey({ kind: 'project', project: p.id });
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, kind: 'project', name: p.name, ...(p.localId ? { projectId: p.localId } : {}) });
    }
    for (const f of factories) out.push({ key: scopeKey({ kind: 'factory', factory: f.id }), kind: 'factory', name: f.name, factoryId: f.id });
    out.push({ key: 'account', kind: 'account', name: 'Account' });
    return out;
  }

  /** How an artifact's scope is named to the user: its project's or factory's name, or "Account". */
  async artifactScopeName(scope: ArtifactScope): Promise<string> {
    if (scope.kind === 'account') return 'Account';
    if (scope.kind === 'factory') return (await this.factories.own()).find((f) => f.id === scope.factory)?.name ?? 'Factory';
    const found = (await vaultProjects(this.workspace, this.workflows.machine())).find((p) => p.id === scope.project);
    return found?.name ?? 'Project';
  }

  private toolHost(sessionId: string): KestrelToolHost {
    const host: KestrelToolHost = { factoriesOn: () => this.agentBook.switch.on, factoryStore: (args) => this.factoryStoreTool(sessionId, args), runNote: (args) => this.runNote(sessionId, args), jobReport: async (report) => {
      if (!await this.jobs?.report(sessionId, report)) throw new Refused('Only an active scheduled job run can report its outcome.');
      return { text: 'The job report was recorded.' };
    }, jobTool: (action, args) => this.jobTool(sessionId, action, args), offerPRWorkflow: args => this.offerPRWorkflow(sessionId, args), ...this.delegation.hostFor(sessionId), verifyReport: (args) => this.verifies.tool(sessionId, args), ...workflowTools(sessionId, { service: this.workflows, runner: this.workflowRunner, suggest: (id, a) => this.suggestions.suggest(id, a), approve: (id, t, l) => this.delegation.approveWorkflow(id, t, l), started: async (id, run) => { const s = (await this.workspace.state()).sessions.find((x) => x.id === id); if (s) await this.foreman.fromSession({ id: s.id, title: s.title }, run); }, factoryNamed: (given) => this.factoryNamed(given), startElsewhere: (id, w, text, options) => this.startWorkflowElsewhere(id, w, text, options) }), ...factoryTools(sessionId, { service: this.factories, known: async () => [...new Set((await this.agentScopes()).flatMap((s) => s.keys))], suggest: (id, a) => this.suggestions.suggest(id, a), foremanSaid: (id) => this.foreman.said(id) }), factoryRequest: (args) => this.workflowRunner.requestFrom(sessionId, { factory: args.factory, words: args.request, title: args.title ?? null, project: args.project ?? null, waits: args.wait === true }).then((sent) => ({ text: factoryRequestReply(sent, args.wait === true) }), (error: unknown) => ({ isError: true, text: error instanceof Error ? error.message : String(error) })), foremanRoute: (args) => this.foreman.route(sessionId, args).then((text) => ({ text }), (error: unknown) => ({ isError: true, text: error instanceof Error ? error.message : String(error) })), factoryDraft: (args) => this.workspace.state().then((st) => this.factoryDrafts.handOver(sessionId, st.sessions.find((x) => x.id === sessionId)?.purpose, args)).then((text) => ({ text }), (error: unknown) => ({ isError: true, text: error instanceof Error ? error.message : String(error) })), ...this.display.hostFor(sessionId), ...this.artifactTools.hostFor(sessionId), ...this.reviewReplies.hostFor(sessionId), ...this.suggestions.hostFor(sessionId), ...this.ticketTools(sessionId), ...this.followupTools(sessionId), ...this.knowledgeTools(sessionId), ...this.setupTools(sessionId), ...this.importedTools(sessionId), ...this.browser.hostFor(sessionId), ...this.sim.hostFor(sessionId) };
    host.vaultRead = (name) => this.readVault(sessionId, name);
    return this.asideGuard(sessionId, host);
  }

  /**
   * A sidebar only talks (shared/asides.ts): every Kestrel tool that starts, changes or sends
   * something is refused there with the reason, for every agent alike, since all reach this one host.
   */
  private asideGuard(sessionId: string, host: KestrelToolHost): KestrelToolHost {
    const guarded = Object.fromEntries(
      Object.entries(host).map(([name, call]) => {
        // `factoriesOn` is a plain answer, not a tool: it stays as it is.
        if (ASIDE_TOOLS.includes(name) || name === 'factoriesOn' || typeof call !== 'function') return [name, call];
        const fn = call as (...args: unknown[]) => Promise<unknown>;
        return [name, async (...args: unknown[]) => ((await this.asides.asideOf(sessionId)) ? { text: ASIDE_TOOL_REFUSAL, isError: true } : fn(...args))];
      }),
    );
    return guarded as unknown as KestrelToolHost;
  }

  /** `kept`: it only writes the session down, so nothing follows from it. */
  private queue(rec: Live, work: () => Promise<unknown>, kept = false): void {
    if (!kept) this.following.set(rec, (this.following.get(rec) ?? 0) + 1);
    const effect: Promise<unknown> = rec.chain
      .then(work)
      .catch((error) => console.error('[kestrel] session side effect failed', error))
      .finally(() => {
        this.sideEffects.delete(effect);
        if (kept) return;
        const left = (this.following.get(rec) ?? 1) - 1;
        if (left > 0) this.following.set(rec, left);
        else {
          this.following.delete(rec);
          this.rested();
        }
      });
    this.sideEffects.add(effect);
    rec.chain = effect;
  }

  /** Run an action through the transcript and send what changed on the live channel. */
  private apply(id: string, rec: Live, action: TranscriptAction): void {
    const { messages, changed, removed } = applyToTranscript(rec.messages, action, clock(), this.now(), new Set([...rec.kestrelRequests.keys(), ...rec.keptSteps]));
    rec.messages = messages;
    if (changed.some(({ input }) => input !== undefined)) {
      this.workspace.setPendingInputs(id, messages.flatMap(({ input }) => input && !input.resolved ? [input.id] : []));
    }
    if (changed.some((m) => m.reviewEnd || m.roundFindings)) rec.reviewCards = reviewCardsOf(messages);
    if (changed.some((m) => m.suggestion || m.next || m.todos || m.reviewEnd || m.roundFindings)) {
      this.workspace.setOpenCards(id, openCardsOf(messages, rec.reviewCards));
    }
    const patch: LivePatch = {};
    if (changed.length) patch.messages = changed;
    // Taken out first, then merged: a message in both lists lands at the end (a review card kept last in its turn).
    if (removed?.length) patch.removedMessages = removed;
    if (action.type !== 'user' && action.type !== 'resolved' && action.type !== 'settled' && action.type !== 'notice' && action.type !== 'note' && action.type !== 'card' && action.type !== 'withdrawn') {
      const line = outputLine(action);
      if (line) {
        rec.agentOutput = appendOutput(rec.agentOutput, line);
        patch.agentOutput = rec.agentOutput;
      }
    }
    this.emitLive(id, patch);
    this.upkeep.schedulePersist(id, rec);
  }

  private emitLive(id: string, patch: LivePatch): void {
    if (Object.keys(patch).length === 0) return;
    for (const l of this.listeners) l(id, patch);
  }

  /** Put a widget, file, next-step or suggestion card into a session's conversation. */
  /** Runs one change of a Scope of Work and shows what it changed of the plan as a card in the orchestrator's conversation (scope-of-work/receipts.ts). */
  scopeReceipt<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    return withScopeReceipt({
      scopes: this.workspace.scopes,
      show: async (id, cardId, receipt) => {
        // An orchestrator not opened this run (a phone's or the window's change after a restart) is loaded first.
        const session = this.records.has(id) ? null : (await this.workspace.state()).sessions.find((s) => s.id === id);
        if (session) await this.recordFor(session);
        if (!this.records.has(id)) return false;
        this.showCard(id, { type: 'card', id: cardId, scope: receipt });
        return true;
      },
      now: () => this.now(),
    }, sessionId, work);
  }

  showCard(sessionId: string, card: Extract<TranscriptAction, { type: 'card' }>): void {
    const rec = this.records.get(sessionId);
    if (!rec) return;
    const posted = card.review?.posted;
    const newlyPosted = posted && !rec.messages.some(m => m.id === card.id && m.review?.posted);
    this.apply(sessionId, rec, card);
    if (newlyPosted) this.queue(rec, async () => {
      await this.upkeep.flush(sessionId, rec, posted.at);
      noteTurnEnd(this, sessionId);
    });
  }

  // ---- used by Delegation ---------------------------------------------------------------------

  /** The in-memory record of a session, if it has one this server run. */
  /**
   * Adds a comment to the session's newest open pull request, from its worktree. Resolves with
   * where it went ("#12"), or null when the session has no open request; throws the host's reason.
   */
  async postToRequest(sessionId: string, body: string): Promise<string | null> {
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    const links = await this.workspace.requestLinks(sessionId);
    const link = [...links].reverse().find((l) => l.state === 'open' || l.state === 'draft') ?? links.at(-1);
    if (!session?.worktreePath || !link) return null;
    await this.requestComment(session.worktreePath, link.number, body, link.host);
    return `${link.host === 'gitlab' ? '!' : '#'}${link.number}`;
  }

  /** Requests opened outside Kestrel can join the workflow from their current host state. */
  /** The requests runs of the account's workflows are publishing now (pull-requests/request-actions.ts). */
  private readonly runPublications = new RunPublications();

  /** Whether the run that turned the session's Autopilot on lets it merge now (`runMayMerge`): checked right before the host is asked. */
  private async runLetsMerge(sessionId: string, number: number, pilotRun?: string): Promise<boolean> {
    const pilot = await this.workspace.autopilot(sessionId);
    // Only for the pilot that is merging (`pilotRun`), still on and still merging: never for one that replaced it.
    if (pilotRun !== undefined && (!isWanted(pilot) || pilot.runId !== pilotRun || pilot.merge !== true)) return false;
    const runId = pilot?.workflowId;
    return !runId || runMayMerge(await this.workflows.runs.get(runId), pilot, number);
  }

  /** The same, judged on the merge's last snapshot (merge-api.ts `finalMergeCheck`), where the pilot was read with the runs. */
  private static runAllowsMerge(number: number): MergeAllowed {
    return (pilot, runs) => !pilot.workflowId || runMayMerge(runs.find((run) => run.id === pilot.workflowId) ?? null, pilot, number);
  }

  private async handleLinkedRequest(id: string, link: RequestLink): Promise<void> {
    // A request a run of the account's workflows opened on its lead's branch is the run's: no card asks the user again.
    if (await this.runPublications.owns(id, link) || runOwnsRequestsOf(await this.workflows.runs.list(), id, link)) return;
    const fromForm = this.formRequests.has(id);
    // A session may run a workflow per request: this request joins only when none of its workflows is about it
    // already, and none is still opening a request of its own (whose request this may be).
    const flows = (await this.workspace.prWorkflowLists())[id] ?? [];
    if (flows.some(workflow => (workflow.number === link.number && (workflow.host === link.host || workflow.host === undefined)) || (workflow.form && !workflow.terminal))) return;
    if (this.prWorkflow && !fromForm && (link.state === 'draft' || link.state === 'open')) {
      const session = (await this.workspace.state()).sessions.find(s => s.id === id);
      if (!session || session.hostId || session.review || isWanted(session.autopilot)) return;
      const who = await this.whoDoesWhat.current();
      const canReview = !!(await this.workflowReviewer(id)).reviewer;
      const offerReview = canReview && !this.delegation.reviewOf(id) && (offersReview(who) || startsReviewAlone(who));
      const autopilot = await this.gitPrefs.autopilot();
      const prefs = await this.completionPrefs.prefs();
      const saved = prefs.prWorkflowSaved;
      // Nothing to offer and nothing saved to run: the request goes on without a workflow, as before the parts.
      if (!offerReview && !autopilot.offer && !autopilot.always && saved.order === null && saved.after === null) return;
      const ci = autopilot.offer || autopilot.always;
      const { choices: plan, asked, startsAlone: auto, route } = workflowPlan(prefs, {
        canReview, reviewOffered: offerReview, existing: link.state,
        settled: (!offerReview || startsReviewAlone(who)) && (!ci || autopilot.always),
      });
      const next = workflowSteps(plan, link.state)[1];
      await this.workspace.setPRWorkflow(id, {
        choices: plan, asked, ...(route && !auto ? { route } : {}), existing: link.state, number: link.number, host: link.host, canReview,
        branch: this.linkedWorkflowBranch(id, link.number),
        awaitingStart: !auto, index: 1, status: 'working', line: next ? PR_STEPS[next] : 'Workflow complete',
      }, null);
      return;
    }
    // Older clients can still submit a form with its own Autopilot choice.
    const formChoice = this.formRequests.get(id) ?? null;
    this.formRequests.delete(id);
    const onReviewCard = await this.offerReview(id, link, fromForm);
    if (!onReviewCard) await this.offerAutopilot(id, link, fromForm, formChoice);
  }

  async workflowReviewer(id: string) {
    const candidate = await this.delegation.reviewerFor(id);
    if (this.reviewUnderWay(id)) return { reviewer: null, reason: 'Finish the current review before starting another.' };
    return candidate;
  }

  private async offerPRWorkflow(id: string, args: { title?: string | undefined; body?: string | undefined; base?: string | undefined; start?: boolean | undefined }, run?: { policy: RunPolicy; grant: RunGrant }): Promise<{ text: string; opened?: true }> {
    const session = (await this.workspace.state()).sessions.find(s => s.id === id);
    if (!this.prWorkflow || !session?.branch || session.hostId || session.review || await this.permissionOf(id) === 'readonly') throw new Refused('A pull request workflow is unavailable for this session.');
    const current = this.workflowOfBranch(id, (await this.workspace.prWorkflowLists())[id], session.branch);
    if (args.start) return this.startOfferedByWords(id, current);
    if (!run && (await this.combining(id))) throw new Refused('This branch brings a followup’s work together. Hand it in with followup_combine and finished: Kestrel looks it over and offers the pull request.');
    const form = validatePRForm({ title: args.title ?? '', body: args.body ?? '', base: args.base ?? '', draft: false });
    if (current?.cancelled) throw new Refused('The previous workflow is still being cancelled.');
    const ended = current ? null : endedByUserAt((await this.workspace.prWorkflowLists())[id], session.branch);
    if (ended !== null && !writtenSince(this.records.get(id)?.messages ?? [], ended)) {
      throw new Refused('The user cancelled the pull request workflow for this branch. Do not offer it again unless they ask for one in a new message. End your turn.');
    }
    if (current) {
      // Handed in again because Kestrel stopped before that was written down.
      if (run && !current.awaitingStart) return { opened: true, text: 'Its pull request workflow is running. End your turn.' };
      if (current.awaitingStart) return { text: 'The workflow card is already waiting for your choice. End your turn.' };
      throw new Refused(workflowInTheWay(current));
    }
    const prefs = await this.completionPrefs.prefs();
    const canReview = !!(await this.workflowReviewer(id)).reviewer;
    const who = await this.whoDoesWhat.current();
    const usual = workflowPlan(prefs, { canReview, reviewOffered: !this.delegation.reviewOf(id) && (offersReview(who) || startsReviewAlone(who)) });
    const { choices, asked, startsAlone: auto, route } = run ? grantedWorkflow(usual, run.policy, canReview) : usual.startsAlone && (await this.inRun(id)) ? { ...usual, asked: undefined, startsAlone: false } : usual;
    const saved = await this.workspace.setPRWorkflow(id, {
      form, branch: session.branch, base: form.base, choices, ...(asked ? { asked } : {}), ...(route && !auto ? { route } : {}), ...(run && auto ? { grant: run.grant } : {}),
      canReview, awaitingStart: !auto, index: 0, status: 'working', line: auto ? PR_STEPS[workflowSteps(choices)[0]!] : 'Choose how to open the pull request.',
    }, null);
    if (!saved) throw new Refused('The pull request workflow changed. Try again.');
    if (auto) return run ? { opened: true, text: 'The branch is complete. Kestrel started the pull request workflow, as the user allowed for this run. End your turn.' } : { text: 'Workflow started with the user’s saved choices. End your turn.' };
    // Only words that reach the agent after this card is offered may start it: what was said before is dropped here.
    const offered = this.workflowOfBranch(id, (await this.workspace.prWorkflowLists())[id], session.branch);
    const rec = this.records.get(id);
    if (rec && offered?.id) {
      rec.userWords = [];
      rec.startableByWords = offered.id;
    }
    return { text: 'Workflow card shown. The user chooses when review and publication happen. End your turn.' };
  }

  /** Whether a session was started to bring a run's work together. */
  private async combining(id: string): Promise<boolean> {
    return ((await this.followups?.view())?.rows ?? []).some((row) => !row.followupArchived && row.plan?.combines?.[id]);
  }

  /** Whether a session is part of a followup's run that has a policy: no pull request of it is opened by saved choices. */
  private async inRun(id: string): Promise<boolean> {
    const rows = (await this.followups?.view())?.rows ?? [];
    return rows.some(({ plan, runSessionId }) => plan?.policy && (runSessionId === id || plan.combines?.[id] || Object.values(plan.orchestrators ?? {}).some((o) => o.id === id) || Object.values(plan.work).some((tries) => tries.some((w) => w.id === id))));
  }

  /**
   * The pull request workflow of a run's combined work (followups/combiner.ts), by what the user granted that run and by
   * nothing else: where they allowed opening it, it starts with exactly the grant's review, Autopilot and merge; otherwise
   * its card waits for a click, whatever their saved choices would start by themselves. Those only fill the card in.
   */
  async offerCombined(id: string, args: { title: string; body: string; base: string }, policy: RunPolicy, grant: RunGrant): Promise<{ opened: boolean; text: string }> {
    const said = await this.offerPRWorkflow(id, args, { policy, grant });
    return { opened: said.opened === true, text: said.text };
  }

  /**
   * The user changed what a run may do. Autopilot it turned on is turned off once taken back. Its workflow is not
   * cancelled, so a review under way ends; it asks for the grant itself before each step that rests on it, and waits
   * there without one (pull-requests/pr-actions.ts), or goes on once it is given again: it looks now.
   */
  async withdrawCombined(id: string, policy: RunPolicy): Promise<void> {
    for (const flow of (await this.workspace.prWorkflowLists())[id] ?? []) {
      if (!flow.grant || !flow.id || !workflowLive(flow)) continue;
      const pilot = await this.workspace.autopilot(id);
      const isIts = isWanted(pilot) && pilot.workflowId === flow.id;
      if (!policy.autopilot && isIts) await this.autopilot?.turnOff(id, GRANT_TAKEN_BACK, pilot.runId);
    }
    this.prWorkflow?.nudge();
  }

  /** What a followup's run may do by itself at this moment: nothing once its plan is gone. */
  private async grantedNow(grant: RunGrant): Promise<Pick<RunPolicy, RunAuthority>> {
    const row = (await this.followups?.view())?.rows.find((r) => r.id === grant.followup);
    return row?.plan ? policyInForce(row.plan) : { open: false, autopilot: false, merge: false };
  }

  private async flowOfPilot(sessionId: string, pilot: { workflowId?: string } | null): Promise<PRWorkflowRecord | undefined> {
    return pilot?.workflowId ? (await this.workspace.prWorkflowLists())[sessionId]?.find((f) => f.id === pilot.workflowId) : undefined;
  }

  /** Whether the user allows the merge at this moment, as far as a followup's run makes it: the last look before the host write. */
  private async mergeGranted(sessionId: string): Promise<boolean> {
    const flow = await this.flowOfPilot(sessionId, await this.workspace.autopilot(sessionId));
    return !flow?.grant || (await this.grantedNow(flow.grant)).merge;
  }

  /** Whether the merge Autopilot is about to make is still the user's wish: one made for a run is by its plan as it is now. */
  async grantLetsMerge(sessionId: string, head: string): Promise<boolean> {
    const pilot = await this.workspace.autopilot(sessionId);
    const flow = await this.flowOfPilot(sessionId, pilot);
    if (!flow?.grant) return true;
    const row = (await this.followups?.view())?.rows.find((r) => r.id === flow.grant!.followup);
    if (row?.plan && policyInForce(row.plan).merge) {
      const stale = await this.followupRuns?.combiner.staleBase(row, sessionId, head);
      if (stale === undefined || stale === null) return stale === null;
      if (stale.stuck) await this.autopilot?.turnOff(sessionId, stale.stuck, pilot!.runId);
      if (stale.ask) await this.reply(sessionId, stale.ask, {}, { autopilot: true, autopilotRun: pilot!.runId });
      return false;
    }
    await this.autopilot?.turnOff(sessionId, GRANT_TAKEN_BACK, pilot!.runId);
    return false;
  }

  /** Where new work starts when it is to hold nothing but its project's base branch; refused where that cannot be found. */
  async startFromBase(projectId: string, repo: string): Promise<WorktreeStart> {
    return (await this.baseRefresh.startOnBase(repo, await this.gitDefaults.of(projectId))).start;
  }

  /**
   * `offer_pr_workflow` with `start`: the user asked in words to start the waiting card. Only what the user typed that
   * reached the agent in this turn counts, once, and only words that ask to start and hold nothing back
   * (shared/typed-start.ts); never the agent's own reading of an earlier message, a queued one or a refused one. It
   * starts by the one function Start on the card calls, with the choices the card offered, so every computer's copy of
   * the card changes the same way; and it completes as a start from another device would (`viaConnect`), since the
   * words may have come from one, so it never reaches further than the card's Start could from there.
   */
  private async startOfferedByWords(id: string, current: PRWorkflowRecord | undefined) {
    if (!current?.awaitingStart || !current.id) throw new Refused('No pull request workflow card is waiting for a choice. Offer one first.');
    const rec = this.records.get(id);
    if (!rec || rec.startableByWords !== current.id || !startAskedIn(rec.userWords, current.id)) {
      throw new Refused('Only the user starts the workflow: their latest message since the card was offered must ask to start the PR workflow, plainly. Otherwise ask them to press Start workflow on the card. End your turn.');
    }
    const { reviewer } = await this.workflowReviewer(id);
    const choices = draftedWorkflow(current.choices, NO_WORKFLOW_DRAFT, { canReview: !!reviewer, ...(current.route ? { route: current.route } : {}) });
    await this.startLinkedPRWorkflow(id, current.number, choices, {}, current.id, true);
    rec.userWords = [];
    rec.startableByWords = undefined;
    return { text: 'Workflow started with the choices the card offered, as Start on the card does. End your turn.' };
  }

  async startPRWorkflow(session: SessionView, form: PRForm, branch: string, choices: PRWorkflowChoices, remember: WorkflowRemember): Promise<void> {
    if (!this.prWorkflow || session.hostId || session.review) throw new Refused('A pull request workflow is unavailable for this session.');
    if (choices.order !== 'skip') {
      const { reviewer, reason } = await this.workflowReviewer(session.id);
      if (!reviewer) throw new Refused(reason);
    }
    const progress = this.workflowOfBranch(session.id, (await this.workspace.prWorkflowLists())[session.id], branch);
    if (progress?.cancelled) throw new Refused('The previous workflow is still being cancelled.');
    if (progress) throw new Refused(workflowInTheWay(progress));
    await this.rememberStart(choices, remember);
    const started = await this.workspace.setPRWorkflow(session.id, {
      choices, form, branch, base: form.base, index: 0, status: 'working', line: PR_STEPS[workflowSteps(choices)[0]!],
    }, null);
    if (!started) throw new Refused('The pull request workflow changed. Try again.');
  }

  async stopOwnReview(id: string, reviewerId: unknown): Promise<void> {
    await this.delegation.stopReview(id, reviewerId, true, undefined, (turn) => void turn.catch((error: unknown) => this.notice(id, `The review is over, but its turn could not be stopped: ${error instanceof Error ? error.message : String(error)}`, 'warning')));
  }

  async cancelPRWorkflow(id: string, workflowId: unknown): Promise<void> {
    if (!this.prWorkflow) throw new Refused('The pull request workflow is unavailable.');
    await this.prWorkflow.cancel(id, workflowId);
  }

  async resumePRWorkflow(id: string, index: unknown, number: unknown, workflowId?: unknown, viaConnect = false): Promise<void> {
    if (!this.prWorkflow) throw new Refused('The pull request workflow is unavailable.');
    await this.prWorkflow.resume(id, index, number, workflowId, viaConnect);
  }

  /** The user's answer on the card: this commit may pass this hook once (`PRWorkflow.skipCheck`). No agent tool calls it. */
  async skipPRCheck(id: string, workflowId: unknown, check: unknown, commit: unknown, viaConnect = false): Promise<void> {
    if (!this.prWorkflow) throw new Refused('The pull request workflow is unavailable.');
    await this.prWorkflow.skipCheck(id, workflowId, check, commit, viaConnect);
  }

  /**
   * The workflow of a session still opening, or running for, a request from `branch`: one branch has one request, so
   * a second is refused while it runs. A workflow for another of the session's requests runs beside it.
   */
  private workflowOfBranch(id: string, flows: readonly PRWorkflowRecord[] | undefined, branch: string | null | undefined): PRWorkflowRecord | undefined {
    return flows?.findLast(flow => workflowLive(flow) && (flow.number === undefined ||
      Boolean(branch && (flow.branch ?? this.linkedWorkflowBranch(id, flow.number)) === branch)));
  }

  private linkedWorkflowBranch(id: string, number: number): string | undefined {
    const lookup = this.requestStore?.peek(id);
    return lookup?.state === 'ready' ? lookup.value.pullRequests.find(pr => pr.number === number)?.headBranch : undefined;
  }

  /** `viaConnect`: asked over Kestrel Connect, so its Mark session complete keeps to what that device may change. */
  async startLinkedPRWorkflow(id: string, number: unknown, raw: unknown, rawRemember: unknown, workflowId?: unknown, viaConnect = false): Promise<void> {
    const remember = readWorkflowRemember(rawRemember);
    if (!remember) throw new Refused('Send each part’s Next time as true or false: route, findings or after.');
    const flow = findWorkflow((await this.workspace.prWorkflowLists())[id], workflowId, number);
    const choices = readPRWorkflow(raw);
    if (!flow?.awaitingStart || flow.number !== number || (flow.number === undefined && workflowId !== flow.id) || !choices) throw new Refused('This pull request workflow is no longer available.');
    if (choices.order !== 'skip') {
      const { reviewer, reason } = await this.workflowReviewer(id);
      if (!reviewer) throw new Refused(reason);
    }
    const next = workflowSteps(choices, flow.existing)[flow.index];
    const started = await this.workspace.setPRWorkflow(id, { ...flow, choices, awaitingStart: false, line: next ? PR_STEPS[next] : 'Workflow complete', ...(viaConnect ? { connectGuard: true as const } : {}) }, flow);
    if (!started) throw new Refused('The pull request workflow changed. Try again.');
    await this.rememberStart(choices, remember);
  }

  /**
   * What a Start keeps: the choices as where asked parts begin next time, the findings answer when it was asked, and
   * each part its Next time says to remember, alone (design/pr-workflow-remember/).
   */
  private async rememberStart(choices: PRWorkflowChoices, remember: WorkflowRemember): Promise<void> {
    const findingsAsked = choices.order !== 'skip' && ((await this.completionPrefs.prefs()).prWorkflowSaved.askBeforeFixing === null || !!remember.findings);
    const parts = savedFromStart(choices, remember);
    await this.completionPrefs.change({
      lastPRWorkflow: choices,
      ...(findingsAsked ? { askBeforeFixing: !!choices.askBeforeFixing } : {}),
      ...(Object.keys(parts).length ? { prWorkflowSaved: parts } : {}),
    });
  }

  async skipLinkedPRWorkflow(id: string, number: unknown, expectedId?: unknown): Promise<string> {
    const flow = findWorkflow((await this.workspace.prWorkflowLists())[id], expectedId, number);
    if (!flow?.awaitingStart || flow.number !== number || (flow.number === undefined && expectedId !== flow.id)) throw new Refused('This pull request workflow is no longer available.');
    const workflowId = flow.id ?? randomUUID();
    const skipped = await this.workspace.setPRWorkflow(id, { ...flow, id: workflowId, awaitingStart: false, terminal: true, skipped: true, endedByUserAt: Date.now() }, flow);
    if (!skipped) throw new Refused('The pull request workflow changed. Try again.');
    return workflowId;
  }

  async restoreLinkedPROffer(id: string, number: unknown, workflowId: unknown): Promise<void> {
    const flow = findWorkflow((await this.workspace.prWorkflowLists())[id], workflowId, number);
    if (!flow?.skipped || flow.number !== number || flow.id !== workflowId) throw new Refused('This pull request workflow is no longer available.');
    const { terminal, skipped, endedByUserAt: _ended, ...offer } = flow;
    if (!(await this.workspace.setPRWorkflow(id, { ...offer, awaitingStart: true }, flow))) throw new Refused('The pull request workflow changed. Try again.');
  }

  private readonly formRequests = new Map<string, AutopilotChoice | null>();

  /**
   * The Create pull request form made a request for this session (pull-requests/create-api.ts). `reviewNext`: the
   * form's "Open PR and start review", whose review the window starts once the request is made; until it has
   * (`startOwnReview`), or for `REVIEW_COMING_MS` at most, Autopilot holds as it does during the review.
   */
  noteFormRequest(sessionId: string, autopilot: AutopilotChoice | null = null, reviewNext = false): void {
    this.formRequests.set(sessionId, autopilot);
    if (!reviewNext) return;
    clearTimeout(this.reviewsComing.get(sessionId)?.timer);
    const timer = setTimeout(() => {
      if (this.reviewsComing.get(sessionId)?.timer !== timer) return;
      this.reviewsComing.delete(sessionId);
      this.rested();
      this.autopilot?.nudge();
      // A turn that ended meanwhile waited for this review to report: it is reported now.
      void this.delegation.reviewDidNotStart(sessionId).catch((error: unknown) => console.error('[kestrel] could not report the turn a review was to follow', error));
    }, REVIEW_COMING_MS);
    timer.unref?.();
    this.reviewsComing.set(sessionId, { timer, merge: !!(autopilot?.on && autopilot.merge) });
  }

  /**
   * A request was linked to a session: when its agent opened it, the user is offered a review (suggestions/review-kind.ts).
   * True when that card was shown asking about Autopilot too, so Autopilot's own card waits for its answer.
   */
  private async offerReview(sessionId: string, link: RequestLink, fromForm: boolean): Promise<boolean> {
    if (fromForm) return false;
    if (link.state !== 'open' && link.state !== 'draft') return false;
    const result = await this.suggestions.suggest(sessionId, { kind: REVIEW_KIND, host: link.host, number: link.number });
    return !result.isError && result.text === SHOWN_TEXT && (await this.autopilotOnReviewCard(sessionId)) !== null;
  }

  /**
   * Whether the review card asks about Autopilot as well, and with what settings: for the session's own request,
   * while Settings → Git → Autopilot offers it and does not turn it on Always, and it is not on for the session already.
   */
  private async autopilotOnReviewCard(sessionId: string): Promise<AutopilotPrefs | null> {
    if (!this.autopilot) return null;
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    if (!session || session.hostId || session.review || isWanted(session.autopilot)) return null;
    const prefs = await this.gitPrefs.autopilot();
    return prefs.offer && !prefs.always ? prefs : null;
  }

  /** Then hand it to Autopilot, ticked on the review card: on now with the card's Merge and Watch, held until the review is over; its own card, if shown, goes. */
  private async autopilotWithReview(sessionId: string, choice: { merge: boolean; watch: boolean }, number: number): Promise<void> {
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    if (!isWanted(session?.autopilot) || session.autopilot.waiting) await this.autopilotOrThrow().turnOn(sessionId, choice, number);
    // Not awaited: this runs inside the review card's press, and the cards of a session take turns.
    void this.suggestions.settle(sessionId, AUTOPILOT_KIND, (payload) => payload.number === number, () => 'Autopilot was turned on with the review').catch((error: unknown) => console.error('[kestrel] could not withdraw the Autopilot offer', error));
  }

  /** Refresh after a fix turn. A lookup already in flight may predate the push. */
  async pushedRequestHead(sessionId: string, number: number): Promise<string | undefined> {
    const store = this.requestStore;
    if (!store) return undefined;
    await store.settled(sessionId);
    store.due(sessionId);
    const lookup = await store.current(sessionId);
    return lookup?.state === 'ready' ? lookup.value.pullRequests.find((pr) => pr.number === number)?.headSha : undefined;
  }

  /** A request's target branch, which names the watch's choice: from the lookup that linked it, once that is in. */
  private async requestBase(sessionId: string, number: number): Promise<string | undefined> {
    const lookup = await this.requestStore?.settled(sessionId).catch(() => undefined);
    return lookup?.state === 'ready' ? lookup.value.pullRequests.find((p) => p.number === number)?.baseBranch : undefined;
  }

  /** The review card was answered without a choice about Autopilot: Autopilot is offered on its own card, as before. */
  private offerAutopilotLater(sessionId: string, number: number): void {
    void (async () => {
      const link = [...(await this.workspace.requestLinks(sessionId))].reverse().find((l) => l.number === number);
      if (link) await this.offerAutopilot(sessionId, link, false, null);
    })().catch((error: unknown) => console.error('[kestrel] could not offer Autopilot', error));
  }

  /**
   * A request was linked to a session: Autopilot is offered on a card (suggestions/autopilot-kind.ts),
   * or turned on at once where the user chose Always in Settings → Git → Autopilot. Not when the Create
   * pull request form already asked, nor for a guest (its host owns the request).
   */
  private async offerAutopilot(sessionId: string, link: RequestLink, fromForm: boolean, formChoice: AutopilotChoice | null): Promise<void> {
    if (link.state !== 'open' && link.state !== 'draft') return;
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    if (!session || session.hostId || session.review) return;
    // The form's answer stands: it was shown the session's own choice to begin with.
    if (formChoice) {
      if (formChoice.on) await this.autopilotOrThrow().turnOn(sessionId, { merge: formChoice.merge, watch: formChoice.watch }, link.number);
      else await this.autopilot?.turnOff(sessionId);
      return;
    }
    // Turned on beforehand (Session Details, the pill): it starts here, and nothing is asked.
    if (isWanted(session.autopilot)) {
      if (session.autopilot.waiting) await this.autopilotOrThrow().turnOn(sessionId, { merge: session.autopilot.merge, watch: session.autopilot.watch }, link.number);
      return;
    }
    const prefs = await this.gitPrefs.autopilot();
    if (prefs.always) {
      await this.autopilotOrThrow().turnOn(sessionId, { merge: prefs.merge, watch: prefs.watch }, link.number);
      return;
    }
    if (!prefs.offer || fromForm) return;
    const base = await this.requestBase(sessionId, link.number);
    await this.suggestions.suggest(sessionId, { kind: AUTOPILOT_KIND, host: link.host, number: link.number, ...(base ? { base } : {}) });
  }

  /** Sessions whose clean-up after a merge waits for Autopilot's watch of the target branch's pipeline: it needs the worktree if that fails. */
  private readonly cleanupsHeld = new Set<string>();

  /** A session's request was merged: cleaned up as its policy says, unless Autopilot is to watch the pipeline the merge started. */
  private async cleanUpAfterMerge(sessionId: string, merged: readonly RequestLink[]): Promise<void> {
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    const review = this.delegation.reviewOf(sessionId);
    if (review && review.status !== 'done') {
      const flows = (await this.workspace.prWorkflowLists())[sessionId] ?? [];
      const request = review.verification?.request;
      const ownsReview = merged.some(link =>
        (request !== undefined && link.number === request) ||
        flows.some(flow => flow.reviewerId === review.reviewerId && flow.number === link.number && flow.host === link.host));
      const current = this.delegation.reviewOf(sessionId);
      if (ownsReview && current?.reviewerId === review.reviewerId && current.status !== 'done') {
        await this.delegation.stopReview(sessionId, review.reviewerId, false, 'The pull request was merged.');
      }
    }
    if (session && !session.hostId && (
      (isWanted(session.autopilot) && session.autopilot.watch) ||
      sessionWorkflows(session).some(flow => !flow.awaitingStart && flow.status !== 'failed' &&
        flow.choices.pipeline && workflowSteps(flow.choices, flow.existing)[flow.index])
    )) {
      this.cleanupsHeld.add(sessionId);
      return;
    }
    await this.mergeCleanup.merged(sessionId);
  }

  /** The watch ended quietly (the pipeline passed, or none ran): the clean-up it held goes ahead. */
  private cleanUpHeld(sessionId: string): void {
    if (this.cleanupsHeld.delete(sessionId)) void this.mergeCleanup.merged(sessionId);
  }

  private autopilotOrThrow(): Autopilot {
    if (!this.autopilot) throw new Refused('Autopilot is not running yet: Kestrel has not started watching pull requests.');
    return this.autopilot;
  }

  /** Review sessions whose approval was posted while they were on a turn or waiting on the user, by the request's name: the archive offer comes when the turn ends. */
  private readonly archivesWaiting = new Map<string, string>();
  /** Whether the user dismissed a review request, by its key (the review request store's); none until index.ts hands it over. */
  private reviewDismissed: (key: string) => boolean = () => false;

  useReviewDismissed(isDismissed: (key: string) => boolean): void {
    this.reviewDismissed = isDismissed;
  }

  /**
   * The user's approval of somebody else's pull request was posted from this review session: its work
   * is done, so archiving it is offered (suggestions/archive-kind.ts), or done at once where the user
   * chose that. Not for a request the user dismissed. A session still on a turn or waiting on the user
   * cannot be archived, so the offer waits for the turn to end.
   */
  async approvalPosted(sessionId: string, request: string): Promise<void> {
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    if (!session?.review || this.reviewDismissed(session.review.key)) return;
    if (session.state === 'running' || session.state === 'attention') {
      this.archivesWaiting.set(sessionId, request);
      return;
    }
    await this.suggestions.suggest(sessionId, { kind: ARCHIVE_KIND, request });
  }

  /** A turn ended: the archive offer that waited for it is made, unless the session still waits on the user. */
  private async offerWaitingArchive(sessionId: string): Promise<void> {
    const request = this.archivesWaiting.get(sessionId);
    if (request === undefined) return;
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    if (session?.state === 'running' || session?.state === 'attention') return;
    this.archivesWaiting.delete(sessionId);
    if (session) await this.approvalPosted(sessionId, request).catch((error: unknown) => console.error('[kestrel] could not offer to archive the review session', error));
  }

  /** Sessions whose review was agreed while they were still on a turn: it starts when that turn ends. */
  private readonly reviewsWaiting = new Map<string, { mergeAfterReview: boolean; askBeforeFixing: boolean }>();
  /** Sessions whose review is being started now: its reviewer is launching, and its record is not written yet. */
  private readonly reviewsStarting = new Set<string>();
  /** Sessions whose review the Create form asked to start right after the request it made (`noteFormRequest`), with the timer that gives up on it. */
  private readonly reviewsComing = new Map<string, { timer: NodeJS.Timeout; merge: boolean }>();

  /**
   * Whether a review of the session's own work is under way: asked for and about to start, waiting for the
   * session's turn to end, starting, or in its rounds (the reviewer reading, or the author answering). Autopilot
   * holds meanwhile (docs/designs/pr-autopilot.md, "Autopilot and a review of the session's own work").
   */
  reviewUnderWay(sessionId: string): boolean {
    return this.reviewAgreed(sessionId) || this.delegation.reviewHolds(sessionId);
  }

  /** A review of the session's own work was agreed and has not started yet: waiting for its turn to end, starting, or coming from the Create form. */
  reviewAgreed(sessionId: string): boolean {
    return this.reviewsWaiting.has(sessionId) || this.reviewsStarting.has(sessionId) || this.reviewsComing.has(sessionId);
  }

  /** That review cannot go on by itself (delegation.ts `reviewStuck`); never while it is only agreed. */
  async reviewStuck(sessionId: string): Promise<boolean> {
    return !this.reviewAgreed(sessionId) && (await this.delegation.reviewStuck(sessionId));
  }

  /** The review of a session's work ended (delegation.ts `endReview`): Autopilot, held meanwhile, looks at once. */
  reviewEnded(_sessionId: string): void {
    this.prWorkflow?.nudge();
    this.autopilot?.nudge();
    this.rested();
  }

  /**
   * Start the review of a session's own work now (delegation.ts `startReview`), from the Create pull request form
   * or a card. While it starts it is under way already (`reviewUnderWay`), so Autopilot never acts in the gap
   * before its record is written.
   */
  async startOwnReview(sessionId: string, opts: Parameters<Delegation['startReview']>[1] = {}): Promise<Review> {
    this.reviewsStarting.add(sessionId);
    const mergeAfterReview = opts.mergeAfterReview || this.reviewsComing.get(sessionId)?.merge;
    clearTimeout(this.reviewsComing.get(sessionId)?.timer);
    this.reviewsComing.delete(sessionId);
    try {
      return await this.delegation.startReview(sessionId, { ...opts, mergeAfterReview: !!mergeAfterReview });
    } catch (error) {
      this.reviewsStarting.delete(sessionId);
      // A turn that ended while it was agreed waited for it to report (delegation.ts `reviewPhaseOf`): it is reported now.
      await this.delegation.reviewDidNotStart(sessionId).catch((failed: unknown) => console.error('[kestrel] could not report the turn a review was to follow', failed));
      throw error;
    } finally {
      this.reviewsStarting.delete(sessionId);
      this.autopilot?.nudge();
      this.rested();
    }
  }

  /**
   * Start the review of a session's work now, or, while it is still on a turn (a review reads
   * finished work), when that turn ends. Throws the reason when nobody can review it.
   */
  private async startReviewWhenIdle(sessionId: string, mergeAfterReview = false, askBeforeFixing = false): Promise<{ reviewer: string; waiting: boolean }> {
    const session = (await this.workspace.state()).sessions.find((s) => s.id === sessionId);
    if (session?.state !== 'running' && session?.state !== 'attention') return { reviewer: (await this.startOwnReview(sessionId, { comment: true, mergeAfterReview, askBeforeFixing })).reviewer, waiting: false };
    const { reviewer, reason } = await this.delegation.reviewerFor(sessionId);
    if (!reviewer) throw new Refused(reason);
    this.reviewsWaiting.set(sessionId, { mergeAfterReview, askBeforeFixing });
    return { reviewer: `${reviewer.name} (${this.presetWords(reviewer)})`, waiting: true };
  }

  /** A turn ended: the review that waited for it starts, or the user is told why it could not. */
  private async startWaitingReview(sessionId: string): Promise<void> {
    if (!this.reviewsWaiting.has(sessionId)) return;
    // Marked starting before the waiting mark goes, so the review is never seen as over in between.
    this.reviewsStarting.add(sessionId);
    const { mergeAfterReview, askBeforeFixing } = this.reviewsWaiting.get(sessionId)!;
    this.reviewsWaiting.delete(sessionId);
    try {
      await this.startOwnReview(sessionId, { comment: true, mergeAfterReview, askBeforeFixing });
    } catch (error) {
      this.notice(sessionId, `The review did not start: ${error instanceof Error ? error.message : String(error)}`, 'warning');
    }
  }

  /**
   * A session's agent asked for a review of its own work (`delegate` with the Review role, in its
   * own worktree). It is the same question as the offer when a pull request is opened, so it is
   * asked once, on that card, and nothing starts before the answer, unless the user chose "Always
   * start reviews". What the agent is told.
   */
  async reviewAsked(sessionId: string): Promise<ToolResult> {
    const open = [...(await this.workspace.requestLinks(sessionId))].reverse().find((l) => l.state === 'open' || l.state === 'draft');
    const result = await this.suggestions.suggest(sessionId, { kind: REVIEW_KIND, asked: true, ...(open ? { host: open.host, number: open.number } : {}) });
    if (result.isError) return result;
    if (this.reviewsWaiting.has(sessionId)) return { text: REVIEW_STARTS };
    return { text: result.text === SHOWN_TEXT ? REVIEW_ASKED : `No review was started. ${result.text}` };
  }

  private activeReview(sessionId: string): LivePatch['activeReview'] {
    const review = this.records.get(sessionId)?.review;
    return review && review.status !== 'done' ? { phase: review.status, ...(review.verification?.head ? { verifyingHead: review.verification.head } : {}), reviewerId: review.reviewerId, round: review.round, rounds: review.rounds } : null;
  }

  /** Store a session's record soon: something kept with it changed (its review, say). */
  saveRecord(sessionId: string): void {
    const rec = this.records.get(sessionId);
    if (rec) {
      this.emitLive(sessionId, { activeReview: this.activeReview(sessionId) });
      this.upkeep.schedulePersist(sessionId, rec);
    }
  }

  /** Write a session's record out now, and wait for it: for a state a restart must find (a review's end). */
  async saveRecordNow(sessionId: string): Promise<void> {
    const rec = this.records.get(sessionId);
    if (rec) {
      this.emitLive(sessionId, { activeReview: this.activeReview(sessionId) });
      await this.upkeep.flush(sessionId, rec);
    }
  }

  /**
   * The worktree was just counted (a sidebar row, the hover card) and has `changed` files. When the
   * list held for the session has another number, it is read again, so the count and the Changes
   * pane never disagree for longer than one look: files changed in the terminal, or by anything
   * that did not report an edit.
   */
  changesCounted(sessionId: string, changed: number): void {
    const rec = this.records.get(sessionId);
    if (rec && rec.files.length !== changed) this.upkeep.scheduleRefresh(sessionId, rec);
  }

  /** What a session's worktree changes against its base, read again now (runtime/upkeep.ts `refreshFiles`): how many files, and why they could not be listed. */
  async changesNow(sessionId: string): Promise<{ files: number; problem: string | null }> {
    const rec = this.records.get(sessionId);
    if (!rec) return { files: 0, problem: null };
    await this.upkeep.refreshFiles(sessionId, rec);
    return { files: rec.files.length, problem: rec.filesProblem };
  }

  private readonly followupListeners = new Set<(saved: { sessionId: string; turn: string; replyId: string | null; followup: Followup }) => void>();

  /** Told each followup once it is saved on its turn (followups/service.ts keeps the list across sessions). */
  onFollowup(listener: (saved: { sessionId: string; turn: string; replyId: string | null; followup: Followup }) => void): () => void {
    this.followupListeners.add(listener);
    return () => this.followupListeners.delete(listener);
  }

  /** Save a user checklist on the turn starter, keeping the source reply in its original place. */
  async updateFollowup(session: Session, turn: string, update: (current: Followup | undefined) => Followup): Promise<Followup> {
    const loaded = await this.recordFor(session);
    const rec = this.records.get(session.id) ?? loaded;
    if (!rec) throw new Refused('This conversation cannot save a followup.');
    const saved = rec.chain.then(async () => {
      const index = rec.messages.findIndex((message) => message.id === turn);
      const previous = rec.messages[index];
      if (this.records.get(session.id) !== rec || !previous) throw new Refused('The source reply is no longer available.');
      const followup = update(previous.followup);
      const message = { ...previous, followup, followupCreatedAt: previous.followupCreatedAt ?? Date.now() };
      rec.messages = rec.messages.map((entry, i) => i === index ? message : entry);
      try {
        await this.upkeep.flush(session.id, rec);
      } catch (error) {
        rec.messages = rec.messages.map((entry) => {
          if (entry.id !== turn || entry.followup !== followup) return entry;
          const { followup: _failed, followupCreatedAt: _at, ...rest } = entry;
          return previous.followup ? { ...rest, followup: previous.followup, followupCreatedAt: previous.followupCreatedAt } : rest;
        });
        throw error;
      }
      const latest = rec.messages.find((entry) => entry.id === turn);
      if (latest) this.emitLive(session.id, { messages: [latest] });
      const span = turnSpans(rec.messages).find(candidate => rec.messages[candidate.start]?.id === turn);
      const replyId = span ? replyIdOf(rec.messages, span) : null;
      for (const listener of this.followupListeners) listener({ sessionId: session.id, turn, replyId, followup });
      return followup;
    });
    rec.chain = saved.catch(() => undefined);
    return saved;
  }

  recordOf(sessionId: string): Live | undefined {
    return this.records.get(sessionId);
  }

  /** Text of the agent's latest message, for "what did it say". */
  lastAgentText(sessionId: string): string {
    return lastAgentTextOf(this.records.get(sessionId)?.messages ?? []);
  }

  /** Text of the agent's latest message in its last turn alone: '' when that turn said nothing. */
  lastTurnText(sessionId: string): string {
    return lastTurnTextOf(this.records.get(sessionId)?.messages ?? []);
  }

  /** A line from Kestrel in a session's conversation: a refusal, news from another session. */
  notice(sessionId: string, text: string, level: 'info' | 'warning' | 'error'): void {
    const rec = this.records.get(sessionId);
    if (rec) this.apply(sessionId, rec, { type: 'notice', id: `notice-${randomUUID()}`, text, level });
  }

  /**
   * Show an approval card in the caller's conversation and wait for the user's choice. Raised by a
   * call that can be made again (a Kestrel tool, a role's fallback), its step is stored first, so the
   * card survives a restart; when that call is being made again after one, the stored answer is
   * given instead of a card (runtime/steps.ts).
   */
  async requestApproval(sessionId: string, request: InputRequest): Promise<boolean> {
    return await this.requestChoice(sessionId, request) === 'allow';
  }

  async requestChoice(sessionId: string, request: InputRequest): Promise<string | null> {
    const rec = this.records.get(sessionId);
    if (!rec && !inReplay()) return null;
    const given = await this.steps.beforeCard(sessionId, { requestId: request.id, tool: request.tool, title: request.title, detail: request.detail });
    if (given !== null) return given;
    if (!rec) return null;
    return new Promise((resolve) => {
      rec.kestrelRequests.set(request.id, resolve);
      this.host.onEvent(sessionId, rec, { type: 'needs-input', request: { ...request, kestrel: true } });
    });
  }

  /** Resolves when the session's running turn ends (done or failed). */
  awaitTurn(sessionId: string): Promise<void> {
    const rec = this.records.get(sessionId);
    return rec ? new Promise((resolve) => rec.turnWaiters.push(resolve)) : Promise.resolve();
  }

  /**
   * Stop each running session in the list, here or on another computer of the account (Matt, 2026-12-20: Stop all
   * reaches every session, wherever it runs): one of this computer's by its own Stop, one elsewhere that the account
   * draws as working through the funnel (`session.stop`), all at once. Quiet about the ones that are not running.
   * Answers how many were stopped: one whose computer could not be reached, or did not answer in time, is not counted.
   */
  async stopSessions(ids: readonly string[]): Promise<number> {
    const view = await this.workspace.view();
    const working = new Set(view.sessions.filter((s) => s.runsOn && (s.state === 'running' || s.state === 'attention')).map((s) => s.id));
    const stops = ids.map((id) => {
      if (isWorking(this.records.get(id))) return this.stop(id).then(() => 1, () => 0);
      if (working.has(id)) return this.held.perform('session.stop', { sessionId: id }).then(() => 1, () => 0);
      return Promise.resolve(0);
    });
    return (await Promise.all(stops)).reduce<number>((n, one) => n + one, 0);
  }

  /**
   * Start the agent for a child session whose row already exists (handoff, delegate, spawn), with
   * the brief as its first message (runtime/bring-up.ts). Failure is returned, not thrown, so the
   * caller's tool can tell its agent plainly.
   */
  launchChild(child: Session, project: Project | null, source: ProjectFolder | null, prompt: string, origin: ChildOrigin, model: string, parentPermission: PermissionLevel | undefined, speed: import('./runtime/bring-up.ts').ChildSpeed = {}, hosted?: import('./runtime/bring-up.ts').Hosted, roleRun: RoleRun | null = null, spawnedBy: string | null = null, carried: CarriedSaid | null = null, parentCompletion?: import('@kestrel/agent-contract').CompletionMode, start?: import('./git.ts').WorktreeStart): Promise<{ ok: true } | { ok: false; reason: string }> {
    return launchChild(this.host, child, project, source, prompt, origin, model, parentPermission, speed, hosted, roleRun, spawnedBy, carried, parentCompletion, start);
  }
}
