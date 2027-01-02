// handoff, delegate, spawn, add_project, session_status, complete_workstream and wait_for: what Kestrel's tools do, and how a session
// that delegates hears back. The tool handlers (agents/claude/tools.ts) only translate; the
// rules are here. Everything an agent is told is plain text; a refusal never throws at it.
import { withLearnText } from '@kestrel/agent-host/shared/agent-brief';
import type { ApprovedDesign } from './design-reviews.ts';
import { OWN_LOCATION, partElsewhereReportLine, type ReportedBranch, ownStartLine, ownWorktreeRefusal, WORKTREE_CHOICES, worktreeValueRefusal, type OwnWorktree, type WorktreeChoice } from '@kestrel/agent-contract/delegation';
import { MERGE_TOOL, OwnWorktreeParts } from './own-worktree/parts.ts';
import { Inflight } from './background/inflight.ts';
import { ownStart } from './delegate-elsewhere/carry.ts';
import { noWorktreeTail } from '@kestrel/code-review';
import { reviewComment, sameAgentNote, clipSummary, findingsText, handOverAgainText, guestFor, guestIntro, guestWrites, handBackText, nextRoundText, reviewBrief, reviewEndNotice, verdictOf, writerRefusal, reviewOutcome, reviewPhase, reviewReport, sanitizeReview, type Guest, type Review, type ReviewPhase } from '@kestrel/factories';
import { designAnsweredText, lookText, roleOpening, unsignedLine, userSaidPart, verifyBrief, withRoleOpening, designApprovedForStageText } from '@kestrel/factories';
import { triedLine, verifyFailedNote, verifyLookText, type VerifyReport } from '@kestrel/agent-contract/reviews';
import { NO_TRY_FIRST, notTriedLine, tryFirstStep, type TryFirstRecord } from './shared/try-first.ts';
import type { VerifyEnd } from './verify-reports.ts';
import { DESIGN_RESULTS_MAX, type DesignResult } from '@kestrel/agent-contract/reviews';
import { sanitizeUserSaid, userSaidOf, userSaidText, type UserSaid } from '@kestrel/agent-contract/sessions';
import type { CarriedSaid } from './runtime/bring-up.ts';
import { isWanted, NO_PUSH_GRACE_MS } from '@kestrel/agent-contract/reviews';
import { workflowSteps } from '@kestrel/agent-contract/reviews';
import type { PRWorkflowRecord } from './pull-requests/workflow.ts';
import { headCommit, originUrl, worktreeState } from './git.ts';
import { hostTerms, Refused } from '@kestrel/agent-contract/core';
import { ALREADY_A_REVIEW, CONVERT_DECLINED, convertAsk, START_REVIEW_OPTIONS, converted, noProjectFor, NOT_A_REQUEST, NOT_FIRST_MESSAGE, parseRequestRef, requestHome, awayProjectOf, type RequestRef } from './review-requests/convert.ts';
import { routedNotice, routedRunners, stagePresetFor, type RoutedRunners } from '@kestrel/settings';
import { independentReviewers, cannotRunNow, checksDesigns, fallbackAsk, fallbackNotice, fallbackTold, modeOfRole, nextRunner, noFallbackLeft, noReviewerReason, NOT_CONNECTED, orchestrateMove, orchestrateNotice, orchestratorsOf, pickReviewer, presetForRole, reviewAuthors, reviewersOf, ROLE_LABEL, ROLES, runnable, runnersOf, takeoverIntro, whenUnavailable, type Author, type Writer, type ModelPreset, type Role, type WhoDoesWhat } from '@kestrel/agent-contract';
import { agentRunners, localAgentProject } from '@kestrel/agent-contract/factories';
import { defaultFactoryOf, factoryForPart, whoDoes } from '@kestrel/agent-contract/factories';
import { NO_AGENTS } from './agent-book/service.ts';
import type { AgentsView } from '@kestrel/factories';
import { BUILT_IN_ROLES, kindOf, kindWrites, partKind, partLabel, partOf, partPresets, roleNamed, unknownRoleRefusal, type PartAgent, type RoleDef, type RolePart, type RoleRun } from '@kestrel/agent-contract/core';
import { HANDOFF_ARCHIVE_DECLINED, handedOffReason, handoffArchiveAsk, handoffIsLeads, MOVE_ASKED_OF_LEAD, MOVE_DECLINED, MOVE_NOT_YOURS, moveApproved, moveAsk, moveAskedOfLead, movedByLead, movedNotice, movedQuietly, movedTold, moveFailed, projectWorkedIn } from './shared/session-move.ts';
import { ALREADY_ARCHIVED, ARCHIVE_DECLINED, ARCHIVE_REASON_MAX, ARCHIVE_SESSION_KIND, archivedTold, archiveScope, statusScope, archiveSessionAsk, archiveBatchAsk, type ArchiveTarget, NOT_STOPPED, notArchivedSelf, selfArchiveLater } from '@kestrel/navigation';
import { MOVE_KIND } from './suggestions/move-kind.ts';
import { inboxText, legacyReport, REPORT_BODY_PREFIX, REPORT_CUT, REPORT_MAX, reportCard, type ReportBody, type ReportCard } from '@kestrel/agent-contract/delegation';
import { createHash, randomUUID } from 'node:crypto';
import { addedChange, behindText, queuedAnswer, queuedNextLine, queuedRouteGone, queuedStartLine, scopeText, scopeView, startedLine, type QueuedPart } from '@kestrel/agent-contract/delegation';
import { SCOPE_ACTIONS } from '@kestrel/agent-host/shared/scope-tool';

import type { StageDoes } from '@kestrel/agent-contract/workflows';
import { basename, isAbsolute, join } from 'node:path';
import type { AgentHandle, InputRequest, KestrelToolHost, ToolResult } from '@kestrel/agent-contract';
import { limitMessage } from './limits.ts';
import { effortLabel, UNREAD_MODEL } from '@kestrel/agent-contract';
import { AGENT_LABEL, statusOf, type DelegationRoute, isSelectableAgent, type Agent, type Project, type ProjectFolder, type Link, type Session, type SessionState } from '@kestrel/agent-contract/core';
import type { Arrival, Receipt, SessionRuntime } from './runtime.ts';
import type { Live } from './runtime/record.ts';
import type { MessageFrom } from '@kestrel/agent-contract/sessions';
import { expandHome, inspectFolder, projectWithFolder, realDirectory, registerProject, uniqueProjectName } from './runtime/projects.ts';
import { defaultFolder, folderName, projectPath } from '@kestrel/agent-contract/projects';
import { isWorking, lastAgentTextOf } from './runtime/record.ts';
import { freshFindings, idNumber } from '@kestrel/agent-contract/reviews';
import { summaryProblem, verdictProblem, type ReviewVerdict } from '@kestrel/agent-contract/reviews';
import { shouldFlush, type SessionQueue } from '@kestrel/agent-contract/sessions';
import { fixAllMessage, highestNumber, newFindings, newOpenNotes, markRepeatedFixes, carryForward, checkEarlier, earlierUnknown, owedFindings, passedOverText, isReviewEndNote, reviewEndId, reviewEndNote, undecidedFindings, roundFindingsText, roundNews, roundNotice, roundVerdict, unstructuredFinding, type EarlyEnd, type ReviewEnd, type ReviewedBy, type RoundFindings } from '@kestrel/agent-contract/reviews';
import type { PermissionLevel } from '@kestrel/agent-contract/core';
import { matchProject, type Match } from './shared/projects.ts';
import type { ChildSpeed } from './runtime/bring-up.ts';
import { agentModels } from './remote-starts/offers.ts';
import { askedRun, boundFeedback, defaultComputer, modelNamed, namedRun, type AskedRun, findingsFeedbackText, type ElsewhereFrom } from '@kestrel/agent-contract/delegation';
import { type ExpectElsewhere, ALREADY_COMPLETE, completeRefusal, isComplete, lastRemoval, RESTORED_NOTICE, stillCompleteNotice, isOpenWork, workstreamNotice, workstreamOf } from '@kestrel/agent-contract/delegation';
import { checkWait, waitsOnTarget } from '@kestrel/agent-contract/sessions';
import { mayNote, noteRefusal, noteSent, noteText, type NoteOutcome } from '@kestrel/agent-contract/sessions';
import { carriedOf as requestCarriedOf } from '@kestrel/agent-contract/factories';
import { stoppedLine, stoppedPhrase, stoppedTold, stopRefusal, holdFoldRelease, withExpect, withPartElsewhere, withoutExpect, waitsElsewhere, unknownSession, notYourStatus, movedOnlyByHandoff, type ReportAs } from '@kestrel/agent-contract/delegation';
import type { Ability, Machine } from '@kestrel/agent-contract/computers';
import { parentHears, reviewOverReports, turnReports, waitsEnd, type ReportRole, type CompletionMode, ASSIGNMENT_GUIDANCE } from '@kestrel/agent-contract';
import { depthOf, foldIdOf, isWorkflowLink, rootOf, isFoldLink, startLinkOf, subtreeIds } from '@kestrel/agent-contract/core';
import { changesUnknown, namedSession, namedTaskProblem, notThatSessionsProject, nothingToReview, notTheirSessionToReview, notYourSessionToReview, reviewAlreadyUnderWay, reviewAskedReport, reviewStartedTold, writerAtWork } from './shared/review-of-session.ts';
import { archivesOnAccount } from './arrange-elsewhere.ts';
import { activityAt, archivedOnAccountTold, notOnAccount } from '@kestrel/agent-contract/sidebar';
import { titleFrom } from './title.ts';
import { checkAgentTitle, checkAgentTitles } from '@kestrel/agent-host/shared/agent-title';
import type { Workspace } from './workspace.ts';
import { SessionControls } from './session-controls.ts';
import { ReviewedCommits } from './pull-requests/reviewed-commit.ts';
import { ElsewhereDelegation, routedWords, type RemoteResult, type RemoteTask, type StatusRow } from './delegate-elsewhere/delegate.ts';
import type { RoutedLoad } from './load-routing/route.ts';
import { notStartedNotice, pushedNotice, sentNotice, stayedNotice } from './delegate-elsewhere/route.ts';
import { asStep, inReplay, replaying, type Replay } from './runtime/steps.ts';
import { isStepTool, stepNews, type StepCall, type StepTool, type WaitingStep } from '@kestrel/settings';

/** How each step's tool is called again, with the arguments the agent gave it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const STEP_CALLS: Record<StepTool, (tools: DelegationTools, args: any) => Promise<ToolResult>> = {
  add_project: (t, a) => t.addProject(a),
  handoff: (t, a) => t.handoff(a),
  move_to_project: (t, a) => t.moveToProject(a),
  start_review: (t, a) => t.startReview(a),
  delegate: (t, a) => t.delegate(a),
  spawn: (t, a) => t.spawn(a),
  fold_session: (t, a) => t.foldSession(a),
  ask_session: (t, a) => t.askSession(a),
};

/** A step taken up after a restart that no longer asks for anything: why nothing was done. */
const NO_LONGER_ASKS = 'This no longer asks for your approval, so nothing was done on the old answer.';

import { COMPLETE_ITEM } from './followups/words.ts';
import { PLAN_PERMISSION } from './followups/plan-permission.ts';
import { planHolds } from './followups/plans.ts';
import { recordScopeChanges } from './scope-of-work/recorded.ts';

export type ChildOrigin = 'handoff' | 'delegate' | 'spawn';
/** The tools this file answers; the display tools come from `display.ts`. */
export type DelegationTools = Pick<KestrelToolHost, 'listProjects' | 'addProject' | 'handoff' | 'moveToProject' | 'startReview' | 'delegate' | 'spawn' | 'sessionStatus' | 'askSession' | 'sendNote' | 'completeSessions' | 'completeWorkstream' | 'waitFor' | 'archiveSession' | 'foldSession' | 'stopSession' | 'scopeOfWork' | 'mergePart' | 'renameSession' | 'restoreSession' | 'compactSession' | 'sessionCommands' | 'takeBackMessages'>;
/**
 * How much of a session's last message another session is told. It was 400 characters, which cut
 * every real report short: the asker then asked for a shorter one, again and again (2026-11-18).
 */
export { REPORT_MAX };

/** A session's last message as told to another session: whole when it fits, and saying so when it does not. */
export function reportOf(text: string): string {
  if (text.length <= REPORT_MAX) return text;
  return `${text.slice(0, REPORT_MAX)}${REPORT_CUT}`;
}

/** How a failed turn's detail starts (runtime/events.ts). */
const FAILED = 'failed: ';
/** What `heldFor` holds while an author's answer waits for a design's sign-off. */
const DESIGN_HOLD = 'design';
/** Why feedback could not be kept for the session that started the one it was given to. */
const NO_CONVERSATION = 'it has no conversation any more.';
/** Said in a session whose agent could not be started to hear a report. */
const wakeFailed = (reason: string): string => `A report arrived for this session, but its agent could not be started: ${reason.replace(/[.\s]+$/, '')}. The report is kept and goes to the agent with your next message.`;
const endIdOf = (review: Review): string => reviewEndId(review.reviewerId, review.verification ? review.round : undefined);
/** How a review ends when it was cut short before it reached a conclusion, and why (`Review.ended`). */
interface CutShort { early: EarlyEnd; why: string }
const REPEAT_HOLD = 'A requested fix is still open. Automatic merge waits for verification.';
/**
 * A requested fix that is not this session's to make is passed on, never dropped: to the session that owns the work, or
 * to the user in plain words when there is none.
 */
const FIX_ELSEWHERE = 'A fix that belongs in another project is not made here and is not unavailable: give it to the session that owns that work with ask_session, or start one there with delegate, and when it reports back say which session made the fix and in which commit. Only when a fix cannot be made by you or by any session you can reach, explain why, say exactly what the user has to do, and put FIX UNAVAILABLE on its own line.';
/** What a session is told when the user removed the work it asked another session for before that work started. */
/**
 * One part of a fix given to another session, still to be reported on: a child the author started (`parent`, settled by
 * its report), or one request it asked of a session (`asker`, settled by the report or cancellation that names the
 * request's id; `asker-untracked` on a computer that names none, where any report of a turn the author asked for has to do).
 */
interface Given { sessionId: string; how: 'parent' | 'asker' | 'asker-untracked' }
export const removedWorkText = (title: string, id: string): string => `[Kestrel] The user removed the work you asked "${title}" (${id}) to do from its queue before it started: it will not be done there. If it is still needed, ask the user how they want it done.`;
/** What the reviewer is told when the author answered a requested fix without a new commit here. */
const NO_COMMIT_CHECK = 'The author made no new commit here. Where it reports that a requested fix was made in another project by another session, weigh that report on its merits: "withdrawn" when the finding no longer applies to this work, "open" with what is still needed here when it does.';
const PUSH_REVIEW_FIX = `Commit and push the fix to this request’s branch. Report the commit and tests for the reviewer. ${FIX_ELSEWHERE}`;
/** The same, for a PR workflow whose review comes before its request is opened: there is no branch to push to yet. */
const COMMIT_REVIEW_FIX = `Commit the fix. Report the commit and tests for the reviewer. ${FIX_ELSEWHERE}`;
/** What the reviewer is told when the author committed something and said a requested fix cannot be made. */
const UNAVAILABLE_CHECK = 'The author says at least one requested fix cannot be made (FIX UNAVAILABLE in its report). Check each requested finding against the committed tree on its own: "fixed" for those the commit really fixes, "open" for those it does not, with the author’s reason in the note.';
/** Why the findings card is back after the author said a requested fix cannot be made, naming what is still open. */
const unavailableText = (ids: readonly string[]): string => {
  const names = ids.map((id) => `Finding ${idNumber(id)}`);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return `The author said it cannot fix ${list}. Its last message says why.`;
};
const fixReportText = (verification: NonNullable<Review['verification']>): string => (verification.request === undefined ? COMMIT_REVIEW_FIX : PUSH_REVIEW_FIX);
/** The modes in which delegate and spawn start sessions without an approval card. */
const NO_CARD_LEVELS: readonly PermissionLevel[] = ['auto', 'bypass'];
const SUMMARY_ASK = (project: string) =>
  `Matt wants to move this work to the project "${project}". Reply with ONLY a self-contained summary for the agent that will continue there: the goal, what you found or did so far, and what is left. No preamble, no tool calls.`;

/** A `delegate` task as the agent gives it: `session` names the session whose work a review task reads (issue 140), and then project and brief may be left out. */
type DelegateTask = Omit<Brief, 'project' | 'brief'> & { project?: string; brief?: string; session?: string };
const REVIEW_TAKES_NONE = 'A review of a session\'s work runs on the reviewers the user set in Who does what: leave model and effort out. Tell the user; they can change the reviewers in Settings → Models & roles.';
const CONTINUE_HERE = 'Nothing was delegated. Continue the requested work in this session. Do not propose another delegation for this work.';
const DELEGATION_DECLINED = 'The user declined the delegation. No sessions were started. Do not propose it again.';

type Brief = AskedRun & { completion?: CompletionMode; project: string; folder?: string; brief: string; agent?: string; /** What the part is, as the user reads it in the sidebar (shared/agent-title.ts); the brief titles it when absent. */ title?: string; /** design, build or review: the agent and model the user chose for that kind of work (shared/who-does-what.ts). */ role?: string; /** Another computer of the account to run it on, by name (shared/delegate-elsewhere.ts); this one when absent. */ machine?: string; /** What the computer it runs on must have (computers/abilities.ts). */ needs?: readonly Ability[]; /** `own`: a role part in the caller's own project works in a worktree of its own, branched from the caller's commit (shared/own-worktree.ts); a guest in the caller's worktree when absent. */ worktree?: string; /** A workflow's agent stage: this agent of the account's book runs it, whatever else fills its role. */ agentId?: string; /** A run's stage: the run's factory, which its agent is looked for in (shared/account-factories.ts `factoryForPart`). */ factory?: string | null; /** A run's stage: the Who does what preset its "Runs on" names, used first when it can run (shared/workflow.ts `WorkflowStage.preset`). */ stagePreset?: string };
/** What a task runs on: the agent, and the model, effort and fast mode when a role's preset names them. */
type Runner = { agent: Agent; preset: ModelPreset | null; /** The role the task was given for (shared/roles.ts), resolved from its name. */ role: RolePart | null; /** The agent of the account's book that fills the role (`whoDoes`), the version of its instructions and its factory. */ agentOf?: PartAgent & { name: string }; /** The factory the part was resolved in (`factoryForPart`); absent with none. */ factory?: string; /** The user set this role to start only after they approve. */ ask: boolean; /** The role's first choice, when it cannot run and the work goes to a later one. */ passed?: ModelPreset | null; /** The role's presets tried so far, the one used last. */ tried?: string[]; /** Routing by remaining usage put this preset before the user's top choice. */ moved?: RoutedRunners['moved']; /** The user's own choice for this part (a followup's plan), before any other. */ picked?: PickedRun };
/** The model, effort and fast mode the user chose, or has as their default, for a part Kestrel starts itself. */
export interface PickedRun { model: string; effort?: string; fast?: boolean; /** The account's preset these are, which another computer reads by its id. */ presetId?: string; /** Named in the call because the user asked for it (`askedRun`): the session never goes to another model or effort. */ named?: true }
/** A stage's "Runs on" preset first, then the runners it would have had, each once: those are what it falls back to. */
const stageFirst = (staged: ModelPreset, runners: readonly ModelPreset[]): RoutedRunners => ({ runners: [staged, ...runners.filter((p) => p.id !== staged.id)], top: staged });
/** A task that runs in its caller's worktree, as its guest (shared/worktree-guests.ts). */
type Hosted = { guest: Guest; host: Session } | null;
type Target = { project: Project; folder: ProjectFolder | null };

/** "Docs", or "Docs · web" for one directory of a project with several. */
const targetName = ({ project, folder }: Target) => (folder && project.folders.length > 1 ? `${project.name} · ${folderName(folder)}` : project.name);

/** What list_projects tells an agent about a project. */
const projectInfo = (p: Project) => ({ name: p.name, path: projectPath(p), isGit: defaultFolder(p)?.isGit ?? false, folders: p.folders.map((f) => ({ name: folderName(f), path: f.path, isGit: f.isGit })) });

/** The title an agent gave a session it starts, checked (shared/agent-title.ts); null when it gave none. Refused with the reason. */
function titleGiven(given: string | undefined): string | null {
  const checked = checkAgentTitle(given);
  if ('refusal' in checked) throw new Refused(checked.refusal);
  return checked.title;
}

/** What the approval card says runs a task: the agent, and the role's preset when there is one. */
const runnerText = (r: Runner, words: (preset: Pick<ModelPreset, 'agent' | 'model' | 'effort' | 'fast'>) => string): string => (r.picked?.named ? `${r.role ? `${partLabel(r.role)}: ` : ''}${words({ agent: r.agent, model: r.picked.model, effort: r.picked.effort ?? '', fast: r.picked.fast === true })}, as asked for` : r.preset && r.role ? `${partLabel(r.role)}: ${r.agentOf && r.agentOf.name !== r.preset.name ? `${r.agentOf.name} on ` : ''}${r.preset.name} (${words(r.preset)})${r.passed ? `, because "${r.passed.name}" ${NOT_CONNECTED}` : ''}` : r.agent);
/** The role's part a child is started for, kept with it so the part can go to the role's next choice. */
// With no preset for the role, still a role's part (a Design part is known as one), with nothing tried to fall back from.
// Nor with a model or effort named for it: that part never goes to another preset.
const roleRunOf = (r: Runner, brief: string): RoleRun | null => (r.role ? { ...r.role, brief, tried: r.preset && !r.picked?.named ? (r.tried ?? [r.preset.id]) : [], ...(r.agentOf ? { agent: { id: r.agentOf.id, version: r.agentOf.version, ...(r.agentOf.factory ? { factory: r.agentOf.factory } : {}) } } : {}), ...(r.factory ? { factory: r.factory } : {}) } : null);
/** What a queued part keeps of what was asked for it: only what was named, by id. */
const queuedAsked = (asked: AskedRun, picked: PickedRun): AskedRun => ({ ...(asked.model ? { model: picked.model } : {}), ...(asked.effort && picked.effort ? { effort: picked.effort } : {}) });
/** The agent of the book that runs a part, as its session row records it (Session.ranBy). */
const ranByOf = (r: Pick<Runner, 'agentOf'>): { ranBy?: PartAgent } => (r.agentOf ? { ranBy: { id: r.agentOf.id, version: r.agentOf.version, ...(r.agentOf.factory ? { factory: r.agentOf.factory } : {}) } } : {});
/** Where a part's agent is looked for: the project's repository keys and the factory (`placeOf`). */
type Place = { keys: readonly string[]; factory: string | null; localProject?: string };
const NO_PLACE: Place = { keys: [], factory: null };
/** What a session is sent when it carries on with the same part on another model. */
const CARRY_ON = '[Kestrel] The model you were running on could not go on, so you are now on another one. Carry on with the part you were given from where you stopped: look at what you already changed first.';
/** The user's words a child is given: its starter's snapshot, held in `from`'s attachments folder, shown to a Design part only. */
const carriedOf = (said: UserSaid, from: string, role: RolePart | null | undefined): CarriedSaid => ({ said, from, show: role ? partKind(role) === 'design' : false });
/** A delegated task's first message: a guest's intro or its role's opening, the user's words for a Design part, then its brief. */
const firstMessage = (t: { role: RolePart | null; brief: string; hosted: Hosted }, said: UserSaid, own?: { callerTitle: string; from: OwnWorktree['from'] }): string =>
  t.hosted ? withRoleOpening(partKind(t.hosted.guest), t.brief, said, guestIntro(t.hosted.guest, t.hosted.host.title)) : withRoleOpening(t.role ? partKind(t.role) : null, own ? `${ownStartLine(own.callerTitle, own.from)}\n\n${t.brief}` : t.brief, said);
/** Why one session did not start, out of what `delegate` answers its caller. */
function startProblem(answer: string): string {
  try {
    const [row] = JSON.parse(answer.slice(answer.indexOf(' [{') + 1)) as { error?: string }[];
    if (row?.error) return row.error;
  } catch { /* It is plain words. */ }
  return answer;
}
/** The effort and fast mode a role's preset names; nothing without one. */
const speedOf = (r: Pick<Runner, 'picked' | 'preset'>): ChildSpeed => (r.picked ? { ...(r.picked.named ? { named: true as const } : {}), ...(r.picked.effort ? { effort: r.picked.effort } : {}), ...(r.picked.fast ? { fast: true } : {}) } : r.preset ? { effort: r.preset.effort, fast: r.preset.fast } : {});

/** A queued part asked to start that still waits: not a refusal (`queuePlan`). */
class StillWaiting extends Error {}

export class Delegation {
  /** The last state of each child its parent was told about: one message per state change. */
  private readonly told = new Map<string, string>();
  /** Sessions stopped by another session (`stop_session`) whose stop has not ended yet: who stopped each and why. */
  private readonly stoppedBy = new Map<string, StoppedBy>();
  /** How many times each session has asked each other session since the user last wrote to it (`asker>target`). */
  private readonly askCount = new Map<string, number>();
  /** What each review round started on, so its card names the commit it read. Live only. */
  private readonly reviewedCommits = new ReviewedCommits();
  /** What the user approved for a session that can only be done once its turn has ended: moving it into a project, or archiving it after a handoff. Live only. */
  /** Sessions whose agent has asked the user about moving: Kestrel does not ask them again itself. Live only. */
  private readonly moveAsked = new Set<string>();
  /** Build parts whose held report is going up now: it is not tried again on the way. Live only: it lasts one call. */
  private readonly releasing = new Set<string>();
  private readonly afterTurn = new Map<string, { move: Target & { folder: ProjectFolder } } | { archive: { reason: string; replacement?: string } } | { replacedBy: string }>();

  /**
   * `Workspace.delegate`, and a workstream it made is given its colour (Matt, 2026-11-22;
   * `nextWorkstreamColour`). The colour is only a look: failing to store it does not fail the work.
   */
  private async delegateIn(...args: Parameters<Workspace['delegate']>): ReturnType<Workspace['delegate']> {
    const result = await this.ws.delegate(...args);
    if (result.created && result.workstream) {
      const live = (await this.ws.state()).workstreams.map((w) => w.id);
      await this.rt.colours.autoColourWorkstream(result.workstream.id, live).catch((error) => console.error('[kestrel] could not colour the workstream', result.workstream?.id, error));
    }
    return result;
  }

  constructor(
    private readonly rt: SessionRuntime,
    private readonly ws: Workspace,
    /** Kestrel's own data folder (worktrees, scratch, media): never a project. */
    private readonly dataDir: string,
  ) {}

  /** Workstreams held on other computers being made active again after a message here. */
  private reopeningCache: Inflight | null = null;
  private get reopening(): Inflight {
    return (this.reopeningCache ??= new Inflight('workstreams reopening elsewhere', this.ws.background));
  }
  /** Other computers being told that waits on their sessions ended. */
  private endingWaitsCache: Inflight | null = null;
  private get endingWaits(): Inflight {
    return (this.endingWaitsCache ??= new Inflight('waits ending elsewhere', this.ws.background));
  }
  private awayCache: ElsewhereDelegation | null = null;
  /** Work on the account's other computers (delegate-elsewhere/): the tasks that name a `machine`, and reports across. */
  private get away(): ElsewhereDelegation {
    return (this.awayCache ??= new ElsewhereDelegation(this.rt, this.ws, (callerId, sessions) => this.otherWriterIn(callerId, sessions)));
  }

  private partsCache: OwnWorktreeParts | null = null;
  /** Parts in worktrees of their own (own-worktree/parts.ts): their start, their turns' ends and `merge_part`. */
  private get parts(): OwnWorktreeParts {
    return (this.partsCache ??= new OwnWorktreeParts({
      sessions: async () => { const state = await this.ws.state(); return [...state.sessions, ...state.archived.sessions]; },
      relations: () => this.away.relations(),
      working: (id) => this.rt.isRunning(id),
      writerIn: (hostId, sessions) => this.writerIn(hostId, sessions),
      worktreeOwnerOf: (id) => this.rt.recordOf(id)?.guest?.hostId ?? id,
      setOwnWorktree: (id, own) => this.ws.setOwnWorktree(id, own),
      elsewhere: () => this.ws.elsewhere(),
      setPartElsewhere: async (childId, part) => { await this.ws.updateElsewhere((r) => withPartElsewhere(r, childId, part)); },
      accountSession: async (id) => {
        const [view, { links }] = await Promise.all([this.ws.view(), this.away.relations()]);
        const head = view.sessions.find((s) => s.id === id) ?? view.archived.sessions.find((s) => s.id === id);
        const where = await this.away.whereRuns(id);
        if (!head || !where) return null;
        const starterId = startLinkOf(id, links)?.parentId ?? null;
        const starter = starterId ? ([...view.sessions, ...view.archived.sessions].find((s) => s.id === starterId) ?? null) : null;
        return { title: head.title, machine: where.machine.name, starter: starterId ? { id: starterId, title: starter?.title ?? 'Session' } : null };
      },
      headState: async (id) => { const view = await this.ws.view(); return (view.sessions.find((s) => s.id === id) ?? view.archived.sessions.find((s) => s.id === id))?.state ?? null; },
      scratch: () => join(this.dataDir, 'scratch', 'merge-trials'),
      now: () => Date.now(),
    }));
  }

  private controlsCache: SessionControls | null = null;
  /** rename_session, restore_session, compact_session, session_commands, take_back_messages (session-controls.ts). */
  get controls(): SessionControls {
    if (this.controlsCache) return this.controlsCache;
    const controls = new SessionControls(this.rt, this.ws, this.away);
    // Requests taken back from a queue on another computer will never report: those that were part of a fix are no
    // longer owed (one here goes through `workRemoved`). A computer that names none: what was asked there untracked.
    controls.takenBackThere = (callerId, targetId, asks) => {
      for (const [key, g] of [...(this.given.get(callerId) ?? [])]) {
        if (g.sessionId === targetId && (g.how === 'asker-untracked' ? asks === undefined : g.how === 'asker' && !!asks?.includes(key))) this.notGiven(callerId, key);
      }
    };
    return (this.controlsCache = controls);
  }

  /** The tools one session is given. Every call runs as that session. */
  hostFor(callerId: string): DelegationTools {
    return {
      listProjects: async () => {
        const projects = (await this.ws.state()).projects;
        const { computers, elsewhere } = await this.away.computersOf(projects);
        return [...projects.map((p) => ({ ...projectInfo(p), ...(computers.has(p.id) ? { computers: computers.get(p.id)! } : {}) })), ...((await this.rt.nodeProjects?.rows()) ?? []), ...elsewhere];
      },
      addProject: (a) => this.guard(callerId, 'add_project', () => this.addProject(callerId, a), a),
      handoff: (a) => this.guard(callerId, 'handoff', () => this.handoff(callerId, a), a),
      moveToProject: (a) => this.guard(callerId, 'move_to_project', () => this.moveToProject(callerId, a), a),
      startReview: (a) => this.guard(callerId, 'start_review', () => this.convertToReview(callerId, a), a),
      delegate: (a) => this.guard(callerId, 'delegate', () => this.rt.scopeReceipt(callerId, () => this.delegateOrFollowup(callerId, a.tasks ?? [], { name: a.name, objective: a.objective })), a).then((r) => this.nudged(callerId, (a.tasks ?? []).map((t) => t.project), r)),
      spawn: (a) => this.guard(callerId, 'spawn', () => this.spawn(callerId, a), a).then((r) => this.nudged(callerId, [a.project], r)),
      sessionStatus: (a) => this.guard(callerId, 'session_status', async () => {
        const status = await this.sessionStatus(callerId, a.id);
        const items = !a.id && await this.rt.followupRuns?.itemsFor(callerId);
        return items ? { ...status, text: `${status.text}\nCurrent followup items: ${JSON.stringify(items)}` } : status;
      }),
      askSession: (a) => this.guard(callerId, 'ask_session', () => this.askSession(callerId, a), a),
      sendNote: (a) => this.guard(callerId, 'send_note', () => this.sendNote(callerId, a)),
      completeSessions: (a) => this.guard(callerId, 'complete_sessions', async () => {
        const line = await this.rt.suggestions.act(callerId, { kind: 'complete-sessions', sessions: a.sessions });
        const changed = line.undo?.changed ?? [];
        return { text: JSON.stringify({ changed }) };
      }),
      completeWorkstream: () => this.guard(callerId, 'complete_workstream', () => this.completeWorkstream(callerId)),
      waitFor: (a) => this.guard(callerId, 'wait_for', () => this.waitFor(callerId, a)),
      archiveSession: (a) => this.guard(callerId, 'archive_session', () => this.archiveSession(callerId, a)),
      foldSession: (a) => this.guard(callerId, 'fold_session', () => this.foldSession(callerId, a.session), a),
      stopSession: (a) => this.guard(callerId, 'stop_session', () => this.stopSession(callerId, a)),
      scopeOfWork: (a) => this.guard(callerId, 'scope_of_work', () => this.rt.scopeReceipt(callerId, () => this.scopeOfWork(callerId, a))),
      mergePart: (a) => this.guard(callerId, 'merge_part', async () => ({ text: await this.parts.merge(callerId, (a.session ?? '').trim()) }), a),
      renameSession: (a) => this.guard(callerId, 'rename_session', async () => this.controls.rename(await this.session(callerId), a)),
      restoreSession: (a) => this.guard(callerId, 'restore_session', async () => this.controls.restore(await this.session(callerId), a)),
      compactSession: (a) => this.guard(callerId, 'compact_session', async () => this.controls.compact(await this.session(callerId), a)),
      sessionCommands: (a) => this.guard(callerId, 'session_commands', async () => this.controls.commands(await this.session(callerId), a)),
      takeBackMessages: (a) => this.guard(callerId, 'take_back_messages', async () => {
        return this.controls.takeBack(await this.session(callerId), a);
      }),
    };
  }

  /**
   * A refusal goes to the agent as the tool result and shows in the conversation. A tool that may
   * wait on one of Kestrel's own cards runs as a step (`args`: what the agent gave it), so the card
   * can be taken up after a restart by making the same call again (`resumeStep`).
   */
  /**
   * A stage session that delegated or spawned into a project another factory looks after is told, once per session and
   * factory, that a request goes through that factory's own workflow (section 15, "A request to another factory"). Never
   * a refusal; projects in no factory and the caller's own factory's are untouched.
   */
  private async nudged(callerId: string, projects: readonly (string | undefined)[], result: ToolResult): Promise<ToolResult> {
    if (result.isError) return result;
    const lines = await this.rt.factoryNudges(callerId, projects.filter((p): p is string => !!p)).catch(() => []);
    return lines.length > 0 ? { ...result, text: [result.text, ...lines].join('\n') } : result;
  }

  private async guard(callerId: string, tool: string, work: () => Promise<ToolResult>, args?: unknown): Promise<ToolResult> {
    try {
      return await (isStepTool(tool) ? asStep(this.rt.steps, callerId, { kind: 'tool', tool, args: args ?? {} }, work) : work());
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      this.rt.notice(callerId, `Kestrel refused ${tool}: ${error.message}`, 'error');
      return { text: error.message, isError: true };
    }
  }

  /**
   * One of Kestrel's own steps, answered after a restart (runtime/turns.ts `answerCard`): taken up by
   * making the call again with today's state, so every check runs again, and its approval is given
   * the stored answer only when it asks the same thing as the card did. The agent hears the outcome
   * with its next turn. What was refused, or null when it was done (or declined).
   */
  async resumeStep(sessionId: string, step: WaitingStep, choice: string | null): Promise<string | null> {
    const approved = choice !== null && choice !== 'deny' && choice !== 'continue-here';
    const replay: Replay = { card: step.card, choice: choice ?? 'deny', reached: false, changed: null };
    if (step.call.kind === 'fallback') return this.resumeFallback(sessionId, step.call, replay);
    const caller = await this.session(sessionId);
    if (!approved) {
      if (choice === 'continue-here') {
        await this.rt.queueNews(caller, `[Kestrel] ${CONTINUE_HERE}`);
        return null;
      }
      await this.rt.queueNews(caller, stepNews(step.card, { approved: false, refusal: null, result: null }));
      return null;
    }
    const tools = this.hostFor(sessionId);
    const call = STEP_CALLS[step.call.tool];
    const result = await replaying(sessionId, replay, () => call(tools, step.call.kind === 'tool' ? step.call.args : {}));
    const refusal = replay.changed ?? (result.isError ? result.text : replay.reached ? null : `${NO_LONGER_ASKS} ${result.text}`);
    await this.rt.queueNews(caller, stepNews(step.card, { approved, refusal, result: refusal ? null : result.text }));
    return refusal;
  }

  /** A role's fallback, answered after a restart: `passOn` again, for the child as it is now. */
  private async resumeFallback(parentId: string, call: Extract<StepCall, { kind: 'fallback' }>, replay: Replay): Promise<string | null> {
    const state = await this.ws.state();
    const child = state.sessions.find((s) => s.id === call.childId);
    if (!child) return 'The session that could not go on is gone.';
    await this.rt.recordFor(child);
    try {
      const passed = await replaying(parentId, replay, () => this.passOn(child, call.reason, state));
      if (replay.changed) return replay.changed;
      if (passed === true && replay.reached) return null;
      return typeof passed === 'string' ? passed : NO_LONGER_ASKS.trim();
    } catch (error) {
      if (error instanceof Refused) return error.message;
      throw error;
    }
  }

  // ---- resolving what the agent named ------------------------------------------------------

  private async session(id: string): Promise<Session> {
    const s = (await this.ws.state()).sessions.find((x) => x.id === id);
    if (!s) throw new Refused(`No such session: ${id}`);
    return s;
  }

  private async targetFor(name: string, folder?: string): Promise<Target> {
    const found = await this.matchOrClone(name, folder);
    if ('error' in found) throw new Refused(found.error);
    return found;
  }

  /**
   * `match` against this computer's projects; on a worker node, a project of the account it has not cloned is
   * checked and cloned first (project-clone/mirror.ts `cloneNamed`, the one cloner the dispatcher uses), then matched
   * as a project it has (worker-nodes.md 9.3). A refusal to clone is thrown in 9.1's words.
   */
  private async matchOrClone(given: string, folder?: string): Promise<Match<Project>> {
    const found = this.match(given, (await this.ws.state()).projects, folder);
    const mirror = this.rt.nodeProjects;
    if (!('error' in found) || !mirror) return found;
    const cloned = await mirror.cloneNamed(given);
    return cloned ? matchProject(cloned.name, [cloned], folder) : found;
  }

  /** Like `matchProject`, but a folder that exists on disk is named as one that can be added. */
  private match(given: string, projects: readonly Project[], folder?: string): Match<Project> {
    const found = matchProject(given, projects, folder);
    if (!('error' in found)) return found;
    // Only an absolute path counts: a bare name must not be looked up in the server's own cwd.
    const path = expandHome(given.trim());
    const dir = isAbsolute(path) ? realDirectory(path) : null;
    if (!dir) return found;
    // `~/Code/x` or a symlinked path to a registered project is that project.
    const same = projectWithFolder(projects, dir);
    if (same) return matchProject(dir, [same], folder);
    return { error: `${dir} is a folder on this computer but not a Kestrel project yet. Call add_project with that path first, then try again.` };
  }

  private agentFor(caller: Session, given?: string): Agent {
    if (given === undefined || given === '') return caller.agent;
    if (!isSelectableAgent(given)) throw new Refused(`Unknown agent "${given}". Use one of: ${this.rt.availableAgents().join(', ')}.`);
    if (!this.rt.availableAgents().includes(given as Agent)) throw new Refused(`${given} is not connected yet. Available: ${this.rt.availableAgents().join(', ')}.`);
    return given as Agent;
  }

  /**
   * Who runs a task. With a role the user gave a preset, that preset's agent, whichever agent the
   * caller is and whatever `agent` says; a role with no preset is left to `agent`, else the caller's.
   */
  private runnerFor(caller: Session, task: Brief, who: WhoDoesWhat | null, canChooseModel: boolean, book: AgentsView = NO_AGENTS, place: Place = NO_PLACE): Runner {
    const runner = this.runnerIn(caller, task, who, canChooseModel, book, place);
    return runner.role && place.factory ? { ...runner, factory: place.factory } : runner;
  }

  private runnerIn(caller: Session, task: Brief, who: WhoDoesWhat | null, canChooseModel: boolean, book: AgentsView, place: Place): Runner {
    if (!task.role) return { agent: this.agentFor(caller, task.agent), preset: null, role: null, ask: false };
    const def = this.roleOf(task.role, book.roles);
    const part = partOf(def);
    // Whose presets the part runs on: its own (a built-in role), its kind's (an added role), or none (verify).
    const role = partPresets(part);
    const ask = who !== null && role !== null && modeOfRole(who, role) === 'ask';
    // An agent of the part's factory fills the role for this project, or for the whole factory (section 16): its runners, through the same path.
    const named = task.agentId ? (book.agents.find((a) => a.id === task.agentId) ?? null) : null;
    if (task.agentId && !named) throw new Refused('That agent is no longer in the account\'s book. Tell the user; the workflow names it.');
    const filled = named ?? whoDoes(def.id, place.keys, place.factory, book.agents, place.localProject);
    // A workflow stage's "Runs on" preset goes first when it can run; otherwise the order is today's, untouched.
    const staged = stagePresetFor(who, task.stagePreset, this.rt.availableAgents(), this.rt.planUsage.view(), Date.now());
    if (filled) {
      const runners = agentRunners(filled, who?.presets ?? []);
      const routed = staged ? stageFirst(staged, runners) : who && role ? this.routed(who, role, runners) : { runners, top: runners[0] };
      if (!routed.top) throw new Refused(`${partLabel(part)} work goes to the agent "${filled.def.name}", and none of the presets it names exists here. Tell the user; they can change its runner on its page.`);
      return { ...this.pick(caller, part, routed, ask, who, canChooseModel, `the agent "${filled.def.name}"`), agentOf: { id: filled.id, version: filled.text.version, name: filled.def.name, factory: filled.def.factory ?? undefined } };
    }
    if (staged) return this.pick(caller, part, stageFirst(staged, who && role ? runnersOf(who, role) : []), ask, who, canChooseModel, `${partLabel(part)} work`);
    if (!role) return { agent: this.agentFor(caller, task.agent), preset: null, role: part, ask: false };
    // The role's presets in the order to try them: the user's, or by remaining usage where they switched that on.
    const routed = who ? this.routed(who, role) : { runners: [] };
    if (!who || !routed.top) return { agent: this.agentFor(caller, task.agent), preset: null, role: part, ask };
    return this.pick(caller, part, routed, ask, who, canChooseModel, `${partLabel(part)} work`);
  }

  /**
   * Of a part's runners in the order to try them, the first whose agent can run now; a later one is said on the card, and
   * asked for unless the user chose otherwise. `whose`: who the work is set to, for the refusal when none can run.
   */
  private pick(caller: Session, part: RolePart, routed: RoutedRunners, ask: boolean, who: WhoDoesWhat | null, canChooseModel: boolean, whose: string): Runner {
    const runners = routed.runners;
    // The user's own top choice: what a refusal names, and what was passed over when it cannot run, however usage ordered the rest.
    const first = routed.top!;
    const preset = nextRunner(runners, [], this.rt.availableAgents());
    if (!preset && ask && canChooseModel) return { agent: caller.agent, preset: null, role: part, ask, passed: first };
    if (!preset) throw new Refused(`${whose} is set to run on "${first.name}" (${this.rt.presetWords(first)}), but ${AGENT_LABEL[first.agent]} is not connected${runners.length > 1 ? ', and neither is any of its fallbacks' : ''}. Tell the user; they can connect it or change ${whose.startsWith('the agent') ? 'the agent\'s runner on its page' : 'the role in Settings → Models & roles → Who does what'}.`);
    // Passed over only when it cannot run: a top choice that can, and that usage put second, was routed, not passed.
    const passed = this.rt.availableAgents().includes(first.agent) ? null : first;
    return { agent: preset.agent, preset, role: part, ask: ask || (passed !== null && who !== null && whenUnavailable(who) === 'ask'), passed, tried: runners.slice(0, runners.indexOf(preset) + 1).map((p) => p.id), ...(routed.moved && !passed && preset.id === runners[0]!.id ? { moved: routed.moved } : {}) };
  }

  /**
   * Where a part in this project is resolved (shared/account-factories.ts): the project's repository keys, and the
   * factory its agent is looked for in, the run's (`run`) or, outside a run, the project's default factory.
   */
  private async placeOf(project: Project, run: string | null | undefined): Promise<Place> {
    const keys = project.away ? (project.elsewhere?.repos ?? []) : await this.ws.repos.ofProject(project);
    const homes = await this.rt.factories.homes();
    return { keys, ...(!project.away ? { localProject: localAgentProject(project.id) } : {}), factory: factoryForPart(run ?? null, defaultFactoryOf(keys, homes.factories, homes.defaults)) };
  }

  /** The role a task names, from the roles there are; refused with their names when it is none of them. */
  private roleOf(name: string, roles: readonly RoleDef[]): RoleDef {
    const found = roleNamed(name, roles);
    if (!found) throw new Refused(unknownRoleRefusal(name, roles)!);
    return found;
  }

  /** A role's presets in the order to try them now (shared/smart-routing.ts), from the one copy of each agent's plan usage. */
  private routed(who: WhoDoesWhat, role: Role, among?: readonly ModelPreset[]): RoutedRunners {
    return routedRunners(who, role, this.rt.planUsage.view(), this.rt.availableAgents(), Date.now(), among);
  }

  /** The guest that holds a host's worktree, if any: writing now, or part way and waiting there on the user's answer (`asking`). */
  private writerIn(hostId: string, sessions: readonly Session[]): ({ title: string; id: string; asking: boolean } & RolePart) | null {
    const writer = sessions.find((s) => {
      const rec = this.rt.recordOf(s.id);
      return rec?.guest?.hostId === hostId && rec.guest.writes && (s.state === 'running' || (s.state === 'attention' && rec.pendingInput.size > 0));
    });
    const guest = writer ? this.rt.recordOf(writer.id)!.guest! : null;
    return writer && guest ? { title: writer.title, id: writer.id, asking: writer.state === 'attention', role: guest.role, ...(guest.kind ? { kind: guest.kind } : {}), ...(guest.name ? { name: guest.name } : {}) } : null;
  }

  /** The session other than `callerId` writing in the worktree `callerId` works in (its own, or its host's), if any. */
  private otherWriterIn(callerId: string, sessions: readonly Session[]): { title: string } | null {
    const writer = this.writerIn(this.rt.recordOf(callerId)?.guest?.hostId ?? callerId, sessions);
    return writer && writer.id !== callerId ? writer : null;
  }

  /** A start on this computer that its load does not show yet (load-routing/service.ts). */
  private countHere(): void {
    const here = this.rt.elsewhere?.here();
    if (here) this.rt.loadRouting.sent(here.id);
  }

  /** How work sent to another computer went: a start counts there, and one placed by load is said to the user, who was not asked. */
  private wentAway(callerId: string, task: RemoteTask, r: RemoteResult): void {
    if (r.started) this.rt.loadRouting.sent(task.machine.id);
    if (task.routedAt === undefined) return;
    if (r.started) this.rt.notice(callerId, sentNotice(r.title, { name: r.on, load: task.routedAt }), 'info');
    else this.rt.notice(callerId, notStartedNotice(r.title, r.on, r.error ?? 'it gave no reason.'), 'warning');
  }

  /**
   * Why an author's turn ending is not yet its answer to a round of findings, or null: a Design or Build part is at
   * work in its worktree, or waits there on the user (a permission or question of its own), or a design it had drawn
   * waits for the user's "Looks right" before Build may start (the design gate's own rule). Each ends with a turn of
   * the author's (the hand-back, the answer), and a part that failed or was stopped holds nothing.
   */
  private async fixUnderWay(hostId: string): Promise<{ key: string; until: string } | null> {
    const sessions = (await this.ws.state()).sessions;
    const writer = this.writerIn(hostId, sessions);
    if (writer && !writer.asking) return { key: `at-work:${writer.id}`, until: `"${writer.title}" has finished in this worktree` };
    if (writer) return { key: `asking:${writer.id}`, until: `"${writer.title}", which waits for your answer, has finished in this worktree` };
    // A session the author gave part of the fix to on this turn (a fix that belongs in another project is made there)
    // has not reported back: the author hears when it does, and that turn's end is the answer. Owed until its report
    // has been delivered (`heardFrom`), here or on another computer: a session is a session, wherever it runs. Never
    // read from that session's state, which says done before its report has arrived. What will never report is taken
    // off where that is decided (`notGiven`: not started, taken back, removed from its queue); here, only a session
    // no computer of the account has any more.
    const owed = this.given.get(hostId);
    for (const [key, { sessionId: id }] of [...(owed ?? [])]) {
      const here = sessions.find((s) => s.id === id);
      if (here && this.rt.recordOf(id)?.guest?.hostId === hostId) continue; // a part in this worktree: the rules above
      const away = here ? null : await this.away.whereRuns(id);
      if (here || away) return { key: `given:${id}`, until: `"${here?.title ?? away!.title}"${away ? ` on ${away.machine.name}` : ''} has finished the fix it was given` };
      owed!.delete(key);
    }
    // Only a design drawn by a part the author started for this answer: any other is no part of the fix.
    if (await this.rt.designs.holdAmong(hostId, this.fixParts.get(hostId) ?? new Map())) return { key: DESIGN_HOLD, until: 'the design that waits for your answer has been signed off and built on' };
    return null;
  }

  /**
   * Design cards were withdrawn (their designers archived or deleted). An author whose answer waited for one has no
   * sign-off left to wake it, so it is woken here: it carries on with the findings itself, and that turn's end is
   * looked at as any other. Nothing is done while something else still holds the answer, or the author is at work.
   */
  async designsWithdrawn(): Promise<void> {
    this.rt.scopeQueue.soon();
    for (const [authorId, key] of [...this.heldFor]) {
      if (key !== DESIGN_HOLD) continue;
      const rec = this.rt.recordOf(authorId);
      const review = rec?.review;
      if (!rec || review?.status !== 'answering') {
        this.heldFor.delete(authorId);
        continue;
      }
      if (rec.handle?.busy() || (await this.fixUnderWay(authorId))) continue;
      this.heldFor.delete(authorId);
      const text = `[Kestrel] The design this session was waiting on was withdrawn: its designer's session is no longer here. Carry on with ${review.reviewer}'s findings yourself now, then say what you did with each, by its number.`;
      await this.pass(authorId, () => this.rt.reply(authorId, text, {}, { fromAgent: true, reviewRun: review.reviewerId }))
        .catch((error: unknown) => this.endReview(authorId, 'findings', { early: 'failed', why: `The design it waited on was withdrawn, and the session could not be told: ${error instanceof Error ? error.message : String(error)}` }, false));
    }
  }

  /** The model a task's child starts on: its role's preset's, else the caller's when it runs the same agent. */
  private modelOf(callerId: string, caller: Session, runner: Runner): string {
    if (runner.picked) return runner.picked.model;
    return runner.preset ? runner.preset.model : this.modelFor(callerId, caller, runner.agent);
  }

  /**
   * What the user asked a session to run on, as its agent here offers it (`namedRun`), for `delegate`, `spawn` and
   * `handoff` alike. Refused with what can be named, and with the agent that has the model when another one does.
   */
  private async pickedFor(agent: Agent, asked: AskedRun, usual: { model?: string; effort?: string; fast?: boolean }, role: RolePart | null = null): Promise<PickedRun> {
    const [known] = await agentModels(this.rt, agent);
    try {
      return { ...namedRun(agent, known, asked, usual, this.rt.elsewhere?.here()?.name ?? 'this computer'), named: true };
    } catch (error) {
      if (!(error instanceof Refused) || !asked.model || modelNamed(known?.models ?? [], asked.model) !== undefined) throw error;
      const other = (await agentModels(this.rt)).find((a) => a.agent !== agent && a.available && modelNamed(a.models, asked.model!) !== undefined);
      if (!other) throw error;
      throw new Refused(`${error.message} ${AGENT_LABEL[other.agent]} offers it: name agent "${other.agent}"${role ? ` and leave role out, if the user agrees: ${partLabel(role)} work is set to run on ${AGENT_LABEL[agent]}` : ''}.`);
    }
  }

  /** Each task with a model or effort named for it, resolved on it; every problem refused at once. */
  private async pickAsked(callerId: string, caller: Session, resolved: readonly Runner[], tasks: readonly AskedRun[]): Promise<void> {
    const problems: string[] = [];
    for (const [i, t] of resolved.entries()) {
      const asked = askedRun(tasks[i]);
      if (!asked) continue;
      try {
        // None of the role's presets can run: the card would only offer other models.
        if (t.passed && !t.preset) throw new Refused(`${t.role ? partLabel(t.role) : 'This'} work is set to run on "${t.passed.name}" (${this.rt.presetWords(t.passed)}), but ${AGENT_LABEL[t.passed.agent]} is not connected, so it cannot run as asked. Nothing was started. Tell the user.`);
        t.picked = await this.pickedFor(t.agent, asked, { model: this.modelOf(callerId, caller, t), effort: t.preset?.effort, fast: t.preset?.fast }, t.role);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        problems.push(error.message);
      }
    }
    if (problems.length > 0) throw new Refused([...new Set(problems)].join(' '));
  }

  /** A child inherits the caller's model only when it runs the same agent. */
  private modelFor(callerId: string, caller: Session, agent: Agent): string {
    return agent === caller.agent ? (this.rt.recordOf(callerId)?.settings.model ?? '') : '';
  }

  /** A caller in Auto or Bypass mode may start sessions without a card; every other mode asks. */
  private async startsWithoutCard(callerId: string): Promise<boolean> {
    const level = await this.rt.permissionOf(callerId);
    return level !== undefined && NO_CARD_LEVELS.includes(level);
  }

  private async approve(caller: Session, tool: 'fold_session' | 'delegate' | 'spawn' | 'ask_session' | 'handoff' | 'move_to_project' | 'start_review' | 'archive_session' | 'workflow_start', title: string, lines: string[], allow = 'Start', always = false): Promise<boolean> {
    // `always`: a role the user set to start only after they approve asks whatever the caller's mode.
    // A step taken up after a restart always goes through its card, to be compared with what was approved.
    if (!always && !inReplay() && (await this.startsWithoutCard(caller.id))) return true;
    const request: InputRequest = {
      id: `${tool}-${randomUUID()}`,
      kind: 'approval',
      tool,
      title,
      detail: lines.join('\n'),
      options: [
        { id: 'allow', label: allow, role: 'allow' },
        { id: 'deny', label: 'Decline', role: 'deny' },
      ],
    };
    return this.rt.requestApproval(caller.id, request);
  }

  /** `workflow_start` asks as `delegate` does: on a card unless the caller runs in Auto or Bypass (workflows/tools.ts). */
  async approveWorkflow(callerId: string, title: string, lines: string[]): Promise<boolean> {
    return this.approve(await this.session(callerId), 'workflow_start', title, lines);
  }

  // ---- the tools --------------------------------------------------------------------------

  /**
   * move_to_project: a session with no project asks to move itself into one, keeping its
   * conversation (Matt, 2026-11-20). The user is asked, except for a session of a followup's run: its orchestrator
   * decides, and makes the move by the same tool with the session's id. The move is made when this turn
   * ends (`finishTurn`), since an agent cannot change folders while it runs.
   */
  private async moveToProject(callerId: string, a: { project: string; folder?: string; reason?: string; session?: string }): Promise<ToolResult> {
    const named = a.session?.trim();
    const isForPart = named !== undefined && named !== '' && named !== callerId;
    const part = await this.rt.runPart(isForPart ? named : callerId);
    if (isForPart && !part?.leads.includes(callerId)) throw new Refused(MOVE_NOT_YOURS);
    const caller = await this.session(isForPart ? named : callerId);
    const refusal = this.rt.moveRefusal(caller);
    if (refusal) throw new Refused(refusal);
    // A project only another computer has: this session's agent and conversation run here and cannot change computer
    // (a technical limit, design doc "A session gets to where its work belongs"); the task itself can, by handoff.
    const away = await this.handoffComputer({ project: a.project, folder: a.folder, summary: '' }).catch(() => null);
    if (away) throw new Refused(movedOnlyByHandoff(a.project, away.name));
    const target = await this.targetFor(a.project, a.folder);
    const folder = target.folder ?? defaultFolder(target.project);
    if (!folder) throw new Refused(`${target.project.name} has no folder to work in yet. Tell the user; they can add one on the project's Settings tab.`);
    if (!folder.isGit) this.rt.checkPlainFolderFree(target.project, folder, (await this.ws.state()).sessions);
    const where = targetName({ project: target.project, folder });
    if (isForPart) {
      this.scheduleMove(caller.id, target.project, folder);
      return { text: movedByLead(caller.title, where) };
    }
    // Asked by the agent: Kestrel does not ask again itself.
    this.moveAsked.add(callerId);
    const lead = part && (await this.decidingLead(part.leads));
    if (lead) {
      const text = moveAskedOfLead(caller.title, callerId, part.row.title, where, target.project.name, target.project.folders.length > 1 ? folder.path : null, a.reason ?? '');
      if (await this.rt.keepReport(lead, { text, fromId: callerId, receipt: `move-ask-${randomUUID()}`, as: 'wake', archived: 'drop' })) {
        await this.wakeIfIdle(lead);
        return { text: MOVE_ASKED_OF_LEAD };
      }
    }
    const { title, detail } = moveAsk(where, a.reason ?? '');
    if (!(await this.approve(caller, 'move_to_project', title, [detail], 'Move it', true))) return { text: MOVE_DECLINED };
    return { text: this.scheduleMove(callerId, target.project, folder) };
  }

  /** The first of a run's orchestrators that can decide now: here, and not stopped or failed. None: the user is asked. */
  private async decidingLead(leads: readonly string[]): Promise<string | null> {
    const { sessions } = await this.ws.state();
    return leads.find((id) => sessions.some((s) => s.id === id && !['failed', 'stopped', 'interrupted'].includes(statusOf(s)))) ?? null;
  }

  private scheduleMove(callerId: string, project: Project, folder: ProjectFolder): string {
    this.setAfterTurn(callerId, { move: { project, folder } });
    return moveApproved(targetName({ project, folder }), folder.isGit);
  }

  /**
   * Something the user approved is done when the caller's turn ends. When that turn is already over
   * (the card was answered after it: runtime/turns.ts `answerAfterTurn`), it is done now.
   */
  private setAfterTurn(callerId: string, pending: NonNullable<ReturnType<Delegation['afterTurn']['get']>>): void {
    this.afterTurn.set(callerId, pending);
    const rec = this.rt.recordOf(callerId);
    if (rec?.handle?.busy() || rec?.launching) return;
    void this.session(callerId)
      .then((session) => this.finishTurn(session))
      .catch((error: unknown) => this.rt.notice(callerId, `Kestrel could not do what you approved: ${error instanceof Error ? error.message : String(error)}`, 'error'));
  }

  /** What the user approved for after this turn (`afterTurn`): done now that it has ended. True when the session's turn end is not news for anyone else. */
  private async finishTurn(session: Session): Promise<boolean> {
    const pending = this.afterTurn.get(session.id);
    if (!pending) return false;
    this.afterTurn.delete(session.id);
    if ('replacedBy' in pending) {
      // The review session it asked for is running: this one gives way to it (review-requests/convert.ts).
      await this.rt.replaceWith(session.id, pending.replacedBy);
      return true;
    }
    if ('archive' in pending) {
      // The one way a session is archived at the end of its own turn: `handoff` with `archive_self`, and `archive_session` for itself.
      try {
        await this.archiveNow(session.id, session, pending.archive.reason, undefined, pending.archive.replacement);
      } catch (error) {
        this.rt.notice(session.id, notArchivedSelf(error instanceof Error ? error.message : String(error)), 'warning');
      }
      return false;
    }
    const where = targetName(pending.move);
    try {
      await this.moveNow(session.id, pending.move.project.id, pending.move.folder.id, true);
      return true;
    } catch (error) {
      this.rt.notice(session.id, moveFailed(where, error instanceof Error ? error.message : String(error)), 'error');
      return false;
    }
  }

  /**
   * Move a session with no project into a folder of a project now (it is between turns) and say so.
   * `wake`: the session asked for the move to carry on with its work there, so it is woken in the
   * new folder. Moved by the user (Kestrel's offer), it has nothing to carry on with: it is told with
   * its next turn, not woken to answer a notice. What the user reads once it has moved.
   */
  async moveNow(sessionId: string, projectId: string, folderId: string, wake = false): Promise<string> {
    const project = (await this.ws.state()).projects.find((p) => p.id === projectId);
    const folder = project?.folders.find((f) => f.id === folderId);
    if (!project || !folder) throw new Refused('That project or folder is no longer registered.');
    const where = targetName({ project, folder });
    const moved = await this.rt.moveToProject(sessionId, project, folder);
    const line = movedNotice(where, moved.branch);
    this.rt.notice(sessionId, line, 'info');
    if (wake) await this.rt.reply(sessionId, movedTold(where, moved.directory, moved.branch), {}, { fromAgent: true });
    else {
      const session = (await this.ws.state()).sessions.find((s) => s.id === sessionId);
      if (session) await this.rt.queueNews(session, movedQuietly(where, moved.directory, moved.branch));
    }
    return line;
  }

  /** "Docs · web" for a project and folder by id; null when they are not registered. */
  async whereIs(projectId: unknown, folderId: unknown): Promise<string | null> {
    const project = (await this.ws.state()).projects.find((p) => p.id === projectId);
    const folder = project?.folders.find((f) => f.id === folderId);
    return project && folder ? targetName({ project, folder }) : null;
  }

  /**
   * A session with no project finished a turn in which everything its agent ran and read was in
   * one registered project: Kestrel offers the move itself (suggestions/move-kind.ts), once in a
   * session, so the offer does not depend on the agent thinking to ask. Not when the agent asked
   * in this turn, and not for a session that cannot move.
   */
  private async offerMove(session: Session): Promise<void> {
    if (session.startedIn || this.moveAsked.has(session.id) || this.rt.moveRefusal(session)) return;
    const worked = projectWorkedIn(this.rt.turnWork(session.id), (await this.ws.state()).projects);
    if (worked) await this.rt.suggestions.suggest(session.id, { kind: MOVE_KIND, project: worked.project.id, folder: worked.folder.id });
  }

  /**
   * start_review: the user's first message asked for a review of a pull request. They are asked
   * whether to make this a review session; on a yes one is started for that request and this
   * session is removed when its turn ends (review-requests/convert.ts). Refused, with what to do
   * instead, when the request is in no registered project or the conversation is already under way.
   */
  private async convertToReview(callerId: string, a: { pull_request: string }): Promise<ToolResult> {
    const caller = await this.session(callerId);
    if (caller.review) throw new Refused(ALREADY_A_REVIEW);
    const said = (this.rt.recordOf(callerId)?.messages ?? []).filter((m) => m.author === 'you' && !m.notice).length;
    if (said > 1) throw new Refused(NOT_FIRST_MESSAGE);
    const ref = parseRequestRef(a.pull_request ?? '');
    if (!ref) throw new Refused(NOT_A_REQUEST);
    const home = await requestHome(ref, (await this.ws.state()).projects, caller.startedIn, originUrl);
    const named = ref.repository ? `${ref.repository} #${ref.number}` : `#${ref.number}`;
    if (!home) return this.convertToReviewAway(callerId, caller, ref, named);
    const request = await this.rt.requestToReview(home, ref.number, ref.url);
    const terms = hostTerms(request.host);
    const ask = convertAsk(`${terms.long} ${terms.sigil}${request.number} in ${request.repository} ("${request.title}")`, home.project.name);
    const choice = await this.rt.requestChoice(callerId, {
      id: `start_review-${randomUUID()}`, kind: 'approval', tool: 'start_review', title: ask.title, detail: ask.detail,
      options: START_REVIEW_OPTIONS,
    });
    if (choice !== 'allow' && choice !== 'manual' && choice !== 'auto') return { text: CONVERT_DECLINED };
    const review = await this.rt.startReview(request, choice === 'allow' ? undefined : { autoPermissions: choice === 'auto' });
    this.setAfterTurn(callerId, { replacedBy: review.id });
    return { text: converted(review.title, review.id) };
  }

  /**
   * start_review for a request in a project only another computer of the account holds: the same question, and on a
   * yes that computer starts the review (`reviews.start` with the link, through the funnel) and it takes this
   * session's place. Refused as before when no computer of the account has the repository.
   */
  private async convertToReviewAway(callerId: string, caller: Session, ref: RequestRef, named: string): Promise<ToolResult> {
    const project = ref.repository && ref.url ? awayProjectOf(ref, (await this.ws.view()).projects) : null;
    if (!project) throw new Refused(noProjectFor(named));
    const machine = await this.awayComputer(project);
    if (!machine) throw new Refused(`${named} is in ${project.name}, on another computer of the account that is not connected now, so it cannot be a review session yet. Tell the user, and offer to review it here as plain text.`);
    const ask = convertAsk(named, `${project.name} on ${machine.name}`);
    const choice = await this.rt.requestChoice(callerId, {
      id: `start_review-${randomUUID()}`, kind: 'approval', tool: 'start_review', title: ask.title, detail: ask.detail,
      options: START_REVIEW_OPTIONS,
    });
    if (choice !== 'allow' && choice !== 'manual' && choice !== 'auto') return { text: CONVERT_DECLINED };
    const answer = await this.rt.held.attempt('reviews.start', { pullRequest: ref.url!, ...(choice === 'allow' ? {} : { autoPermissions: choice === 'auto' }) }, { at: machine.id });
    if (!answer.ok) return { isError: true, text: answer.reached ? `${machine.name} did not start the review: ${answer.reason}` : `${machine.name} did not answer, so the review may or may not have started there: ${answer.reason} Look at the code reviews before asking again.` };
    const { sessionId } = answer.result as { sessionId: string };
    this.setAfterTurn(callerId, { replacedBy: sessionId });
    return { text: converted(`${named} on ${machine.name}`, sessionId) };
  }

  private async handoff(callerId: string, a: AskedRun & { project: string; folder?: string; summary: string; agent?: string; archive_self?: boolean; title?: string; machine?: string }): Promise<ToolResult> {
    const caller = await this.session(callerId);
    const named = titleGiven(a.title);
    // A project another computer of the account holds (named by `machine`, or held only there): the task moves there.
    const away = await this.handoffComputer(a);
    if (away) return this.handoffAway(callerId, caller, a, away, named);
    const agent = this.agentFor(caller, a.agent);
    const target = await this.targetFor(a.project, a.folder);
    const { project, folder } = target;
    const summary = (a.summary ?? '').trim();
    if (!summary) throw new Refused('handoff needs a summary: everything the new session must know, since it sees nothing else of this conversation.');
    const editing = ((await this.rt.permissionOf(callerId)) ?? 'ask') !== 'readonly';
    const callerFolder = (await this.ws.state()).sessions.find((s) => s.id === callerId)?.folderId ?? null;
    if (editing && project.id === caller.startedIn && (folder?.id ?? null) === callerFolder) throw new Refused(`You are already working in ${targetName(target)}. Do this work yourself; hand off only when it belongs in a different project or directory.`);
    if (await this.rt.runPart(callerId)) return { text: handoffIsLeads(targetName(target)) };
    if (folder) this.rt.checkPlainFolderFree(project, folder, (await this.ws.state()).sessions);
    const assignment = a.agent ? null : await this.rt.assignmentForMove(caller, project, summary);
    const runs = assignment?.runner?.agent ?? agent;
    const usual = { ...assignment?.runner, model: assignment?.runner?.model ?? this.modelFor(callerId, caller, agent) };
    const asked = askedRun(a);
    const picked = asked ? await this.pickedFor(runs, asked, usual) : null;
    // In the wrong project altogether: the user is asked whether to hand it off and archive this session.
    if (a.archive_self) {
      const ask = handoffArchiveAsk(targetName(target), caller.title);
      if (!(await this.approve(caller, 'handoff', ask.title, [ask.detail], 'Hand off and archive', true))) return { text: HANDOFF_ARCHIVE_DECLINED };
    }
    const child = await this.ws.handoff(callerId, { projectId: project.id, folderId: folder?.id ?? null, summary, agent: runs, ranBy: assignment?.ranBy, title: named ?? titleFrom(summary), markParentDone: false });
    this.noteStarted(callerId, child.id, 'handoff');
    const launched = await this.rt.launchChild(child, project, folder, summary, 'handoff', picked?.model ?? usual.model, await this.rt.permissionOf(callerId), picked ? speedOf({ picked, preset: null }) : assignment?.runner ?? {}, undefined, assignment ? { ...assignment.roleRun, ...(picked ? { tried: [] } : {}) } : null, null, carriedOf(await this.userSaidFor(callerId), callerId, null));
    if (!launched.ok) return { isError: true, text: `The handoff session was created (${child.id}) but could not start: ${launched.reason}` };
    if (a.archive_self) {
      this.setAfterTurn(callerId, { archive: { reason: handedOffReason(targetName(target)), replacement: child.id } });
    }
    return { text: `Handed off to ${targetName(target)}: session "${child.title}" (${child.id}) is now working on it in its own worktree. That session owns this work now. Stop working on it here: make no further changes for it, tell the user in one sentence where it went, and end your turn.` };
  }

  /**
   * The computer a handoff goes to when it is not this one: the one `machine` names, else, for a project this computer
   * does not have and another of the account does, the first of those that can take a session (`defaultComputer`, the
   * New session box's own choice). Null for this computer (then `targetFor` matches, clones on a worker node, or says why).
   */
  private async handoffComputer(a: { project: string; folder?: string; summary: string; machine?: string }): Promise<Machine | null> {
    if (a.machine?.trim()) return this.away.place([{ project: a.project, brief: a.summary, machine: a.machine }])[0] ?? null;
    if (!('error' in this.match(a.project, (await this.ws.state()).projects, a.folder)) || this.rt.nodeProjects) return null;
    const found = matchProject(a.project, (await this.ws.view()).projects);
    if ('error' in found || !found.project.away) return null;
    const port = this.rt.elsewhere;
    if (!port) throw new Refused(`${found.project.name} is on another computer of the account, and Kestrel Connect is not connected on this computer, so the task cannot move there now. Try again when it is connected, or tell the user.`);
    return this.awayComputer(found.project);
  }

  /** The computer of the account a project only other computers hold is started on: New session's default for it. */
  private async awayComputer(project: Project): Promise<Machine | null> {
    const offers = await this.ws.accountOffers.view();
    const id = defaultComputer(project, (m) => (offers[m]?.offers ? { state: 'ready', choices: offers[m]!.offers! } : { state: 'asking' }));
    return this.rt.elsewhere?.computers().find((m) => m.id === id) ?? null;
  }

  /**
   * `handoff` to a project on another computer of the account: the session starts there through the same start a
   * `spawn` with `machine` makes, from its project's base there, with the summary as its first message. As a handoff
   * here, the caller is finished with the task and hears nothing back (a session on another computer is not linked by
   * a stored link: a handoff carries no report, so none is needed), and `archive_self` asks the user the same question.
   */
  private async handoffAway(callerId: string, caller: Session, a: AskedRun & { project: string; folder?: string; summary: string; agent?: string; archive_self?: boolean }, machine: Machine, named: string | null): Promise<ToolResult> {
    const summary = (a.summary ?? '').trim();
    if (!summary) throw new Refused('handoff needs a summary: everything the new session must know, since it sees nothing else of this conversation.');
    const [task] = await this.away.resolve(caller, [{ task: { project: a.project, folder: a.folder, brief: summary, agent: a.agent, model: a.model, effort: a.effort }, machine }], undefined, true);
    const plain = { ...task!, plan: { kind: 'base' as const }, wasGuest: false };
    const where = `${plain.project.name} on ${machine.name}`;
    if (await this.rt.runPart(callerId)) return { text: handoffIsLeads(where) };
    if (a.archive_self) {
      const ask = handoffArchiveAsk(where, caller.title);
      if (!(await this.approve(caller, 'handoff', ask.title, [ask.detail], 'Hand off and archive', true))) return { text: HANDOFF_ARCHIVE_DECLINED };
    }
    const r = await this.away.spawn(callerId, caller, plain, named, await this.userSaidFor(callerId));
    if (!r.started) return { isError: true, text: `${machine.name} did not start the handoff session: ${r.error}` };
    if (a.archive_self) this.setAfterTurn(callerId, { archive: { reason: handedOffReason(where), replacement: r.id } });
    return { text: `Handed off to ${where}: session "${r.title}" (${r.id}) is now working on it in its own worktree there. That session owns this work now. Stop working on it here: make no further changes for it, tell the user in one sentence where it went, and end your turn.` };
  }

  private async delegateOrFollowup(callerId: string, tasks: DelegateTask[], named: { name?: string; objective?: string }): Promise<ToolResult> {
    const runs = this.rt.followupRuns;
    // A run with a plan: Kestrel starts the plan's own work, and anything else is delegated as from any session.
    const plan = await runs?.planLedBy(callerId);
    if (plan) {
      const refusal = planHolds(plan, tasks);
      if (refusal) throw new Refused(refusal);
      return this.delegate(callerId, tasks, named);
    }
    const run = await runs?.shouldConstrain(callerId);
    if (!runs || !run) return this.delegate(callerId, tasks, named);
    if (tasks.length !== 1) throw new Refused('Assign one followup item per delegate call.');
    const task = tasks[0]!;
    return runs.assign(run, task.brief, async work => {
      const linked = (id: string) => runs.link(callerId, id, task.brief!);
      const title = titleGiven(task.title) ?? 'Followup item';
      const asked = askedRun(task);
      if (!work.project) return this.delegateScratch(callerId, work.id, title, work.brief, linked, work.validate, undefined, asked);
      const machine = work.machine ? this.rt.elsewhere?.computers().find(computer => computer.id === work.machine) : undefined;
      if (work.machine && !machine) throw new Refused('The selected worker computer is unavailable. Use Check worker computer on the followup to choose an available computer.');
      return this.delegate(callerId, [{
        project: work.project, folder: work.machine ? undefined : work.folder, machine: work.machine,
        agent: work.agent, title, brief: work.brief, ...asked,
      }], named, { id: work.id, linked, validate: work.validate, machine, projectId: work.projectId! });
    });
  }

  /**
   * Whether a session of a followup's plan has to wait before it can start under `parentId`: the limit on live sessions,
   * or a plain folder another session edits. The reason, or null when there is room now.
   */
  async planRoom(parentId: string, project: Project | null, folderPath?: string): Promise<string | null> {
    try {
      await this.ws.checkLimits(parentId, 1, { depth: false });
      const folder = project && !project.away ? (project.folders.find((f) => f.path === folderPath) ?? defaultFolder(project)) : null;
      if (project && folder) this.rt.checkPlainFolderFree(project, folder, (await this.ws.state()).sessions);
      return null;
    } catch (error) {
      if (error instanceof Refused) return error.message;
      throw error;
    }
  }

  /**
   * Who does Build work in a project, first choice first: the runners of the agent that fills the role there, else the
   * role's presets. Empty when the user gave Build to nobody.
   */
  async buildRunners(project: Project | null): Promise<ModelPreset[]> {
    const [who, book, place] = await Promise.all([this.rt.whoDoesWhat.current(), this.rt.agentBook.inUse(), project ? this.placeOf(project, null) : NO_PLACE]);
    const filled = whoDoes('build', place.keys, place.factory, book.agents, place.localProject);
    return this.routed(who, 'build', filled ? agentRunners(filled, who.presets) : undefined).runners;
  }

  /**
   * One box of a followup's plan started as a session of the run (followups/plan-engine.ts), through `delegate`'s own
   * start: its limits and its parent are any child's. The user confirmed it on the plan, so no card asks again, and it
   * runs in Auto like an item's own Start session: its parent only reviewed the list, so its mode says nothing of the
   * work, and in Ask every step would stop at its first command. Throws the reason it did not start.
   */
  async startPlanned(parentId: string, w: { id: string; title: string; brief: string; project: Project | null; folder?: string; machine: import('@kestrel/agent-contract/computers').Machine | null; /** With `machine`: the project’s folder there, by its id there, in place of its default. */ folderThere?: string; agent: Agent; picked: PickedRun; /** From the project’s base branch as its remote has it, whatever its checkout is on. */ fromBase?: true; linked: (id: string) => Promise<void>; validate: () => Promise<void> }): Promise<void> {
    const result = w.project
      ? await this.delegate(parentId, [{ project: w.project.name, ...(w.machine ? { machine: w.machine.name } : w.folder ? { folder: w.folder } : {}), agent: w.agent, title: w.title, brief: w.brief, completion: 'record' }], {}, { id: w.id, linked: w.linked, validate: w.validate, projectId: w.project.id, ...(w.machine ? { machine: w.machine, ...(w.folderThere ? { folderThere: w.folderThere } : {}) } : {}), confirmed: true, parentPermission: PLAN_PERMISSION, picked: w.picked, ...(w.fromBase ? { fromBase: true as const } : {}) })
      : await this.delegateScratch(parentId, w.id, w.title, w.brief, w.linked, w.validate, { agent: w.agent, picked: w.picked });
    if (result.isError) throw new Refused(startProblem(result.text));
  }

  private async delegateScratch(callerId: string, id: string, title: string, brief: string, linked: (id: string) => Promise<void>, validate: () => Promise<void>, confirmed?: { agent: Agent; picked: PickedRun }, asked: AskedRun | null = null): Promise<ToolResult> {
    const caller = await this.session(callerId);
    const picked = confirmed?.picked ?? (asked ? await this.pickedFor(caller.agent, asked, { model: this.modelFor(callerId, caller, caller.agent) }) : null);
    await this.ws.checkLimits(callerId, 1, { depth: true });
    if (!confirmed && (inReplay() || !(await this.startsWithoutCard(callerId)))) {
      const choice = await this.rt.requestChoice(callerId, {
        id: `delegate-${randomUUID()}`, kind: 'approval', tool: 'delegate', title: `Start “${title}”?`, detail: brief,
        options: [{ id: 'allow', label: 'Start', role: 'allow' }, { id: 'deny', label: 'Decline', role: 'deny' }],
      });
      if (choice !== 'allow') return { text: DELEGATION_DECLINED };
    }
    await validate();
    const { children: [child] } = await this.delegateIn(callerId, [{ id, projectId: null, brief, title, ...(confirmed ? { agent: confirmed.agent } : {}) }]);
    await linked(id);
    this.noteStarted(callerId, id, 'delegate');
    recordScopeChanges(callerId, [addedChange(title, id)]);
    const result = await this.rt.launchChild(child!, null, null, brief, 'delegate', picked ? picked.model : this.modelFor(callerId, caller, caller.agent), confirmed ? PLAN_PERMISSION : await this.rt.permissionOf(callerId), picked ? speedOf({ picked, preset: null }) : {}, undefined, null, null, null, confirmed ? 'record' : undefined);
    return result.ok ? { text: `Started “${title}” (${id}). Its reports will reach you automatically.` } : { isError: true, text: result.reason };
  }

  private async delegate(callerId: string, given: DelegateTask[], named: { name?: string; objective?: string } = {}, assignment?: { id: string; linked: (id: string) => Promise<void>; machine?: import('@kestrel/agent-contract/computers').Machine; folderThere?: string; projectId: string; validate: () => Promise<void>; /** The user confirmed this very start on the plan of a followup: no card asks again. */ confirmed?: true; /** The mode its child's comes from, in place of the caller's. */ parentPermission?: PermissionLevel; picked?: PickedRun; fromBase?: true }, fromQueue?: QueuedPart): Promise<ToolResult> {
    const caller = await this.session(callerId);
    if (given.length === 0) throw new Refused(limitMessage.noTasks());
    // A review task naming a session reads that session's work (issue 140): started at once, or the card for its own.
    const reviewOf = given.find((t) => namedSession(t));
    if (reviewOf) return this.reviewNamed(callerId, given, reviewOf);
    const tasks = given as Brief[];
    // A design sent back too often is not drawn again (issue 145): before anything is asked. Build waiting for "Looks
    // right" is refused too, unless it is a part for the caller's own project: that is queued in its Scope of Work below.
    const roleDefs = tasks.some((t) => t.role) ? (await this.rt.agentBook.inUse()).roles : BUILT_IN_ROLES;
    await this.designRefusal(callerId, tasks.filter((t) => kindOf(t.role, roleDefs) !== 'build').map((t) => t.role), roleDefs);
    const buildHold = tasks.some((t) => kindOf(t.role, roleDefs) === 'build') ? await this.rt.designs.buildHold(callerId) : null;
    const limits = await this.ws.limits.current();
    if (tasks.length > limits.maxChildrenPerDelegate) throw new Refused(limitMessage.tooManyTasks(limits, tasks.length));
    const checked = checkAgentTitles(tasks.map((t) => t.title));
    if ('refusal' in checked) throw new Refused(checked.refusal);
    // A part on another computer always has a worktree of its own there: `worktree` is checked for a value here and for
    // what it means where the task is resolved (delegate-elsewhere/delegate.ts; shared/own-worktree.ts).
    for (const t of tasks) if (t.machine?.trim() && t.worktree !== undefined && !WORKTREE_CHOICES.includes(t.worktree as WorktreeChoice)) throw new Refused(worktreeValueRefusal(t.worktree));
    // A task that names another computer goes there (delegate-elsewhere/); the rest start here, as always.
    const byName = assignment ? [assignment.machine ?? null] : this.away.place(tasks);
    // Load-based routing (Settings → Workflow) places the tasks that name no computer. Not a followup's item or a part
    // from the queue, whose place the user approved, nor work that is this worktree's or directory's alone.
    const home = caller.landedIn ?? caller.startedIn;
    const stays = await Promise.all(tasks.map(async (t, i) => assignment !== undefined || fromQueue !== undefined || byName[i] !== null || !!t.machine?.trim() || !!t.folder?.trim() || t.worktree === 'guest'
      || (buildHold !== null && kindOf(t.role, roleDefs) === 'build') || (kindOf(t.role, roleDefs) === 'review' && (await this.isProject(t.project, home)))));
    const routed = await this.away.route(caller, tasks, stays);
    const placed = byName.map((m, i) => m ?? routed[i]!.machine);
    await this.away.checkNeeds(tasks, placed);
    const hereAt = tasks.flatMap((_, i) => (placed[i] ? [] : [i]));
    const awayAt = tasks.flatMap((_, i) => (placed[i] ? [i] : []));
    if (buildHold && (assignment || awayAt.some((i) => kindOf(tasks[i]!.role, roleDefs) === 'build'))) throw new Refused(buildHold.refusal);
    const allResolved = await this.resolveTasks(caller, hereAt.map((i) => tasks[i]!), true, assignment?.projectId, false);
    if (allResolved.some((t, i) => t.hosted && partKind(t.hosted.guest) === 'review' && askedRun(tasks[hereAt[i]!]))) throw new Refused(REVIEW_TAKES_NONE);
    // What the user asked for, before anything is shown or started.
    await this.pickAsked(callerId, caller, allResolved, hereAt.map((i) => tasks[i]!));
    const remote = awayAt.length > 0 ? await this.away.resolve(caller, awayAt.map((i) => ({ task: tasks[i]!, machine: placed[i]! })), assignment?.projectId, assignment?.fromBase === true) : [];
    awayAt.forEach((i, n) => { if (routed[i]!.load) remote[n]!.routedAt = routed[i]!.load; });
    const allTitles = hereAt.map((i) => checked.titles[i] ?? null);
    const awayTitles = awayAt.map((i) => checked.titles[i] ?? null);
    // A review of the work in this worktree is the user's to start: it goes to the one question
    // (suggestions/review-kind.ts), and never starts beside it.
    const ownReview = allResolved.find((t) => t.hosted && partKind(t.hosted.guest) === 'review');
    if (ownReview && tasks.length > 1) throw new Refused('A review of this session\'s work is asked for on its own: call delegate again with only that task, after the others.');
    if (ownReview) return this.rt.reviewAsked(ownReview.hosted!.host.id);
    // Queue, don't refuse (the Scope of Work): a part for the caller's own project that cannot start now waits in order.
    const plan = await this.queuePlan(callerId, allResolved, allTitles, buildHold, !assignment, fromQueue);
    if (fromQueue && plan.queue.length > 0) throw new StillWaiting(plan.queue[0]!.behind);
    const queuedTasks = plan.queue.map((q) => ({ ...q, task: tasks[hereAt[q.index]!]!, resolved: allResolved[q.index]! }));
    const resolved = allResolved.filter((_, i) => !plan.queue.some((q) => q.index === i));
    const titles = allTitles.filter((_, i) => !plan.queue.some((q) => q.index === i));
    if (resolved.length + remote.length > 0) await this.ws.checkLimits(callerId, resolved.length + remote.length, { depth: true });
    // Parts in worktrees of their own branch from the caller's commit: whether that can be done is said before any card.
    const ownHost = resolved.some((t) => t.own) ? await this.ownHostOf(callerId) : null;
    if (ownHost) await this.parts.check(ownHost.host, ownHost.project, callerId, (await this.ws.state()).sessions);
    const lines = [...resolved.map((t, i) => `• ${titles[i] ? `${titles[i]} · ` : ''}${targetName(t)} · ${runnerText(t, this.rt.presetWords)}${t.hosted ? ' · in this session\'s worktree' : t.own ? ' · in a worktree of its own, from this session\'s commit' : ''}\n  ${t.brief}`), ...remote.map((t, i) => this.away.line(t, awayTitles[i] ?? null)), ...queuedTasks.map((q) => `• ${q.title} · ${targetName(q.resolved)} · ${runnerText(q.resolved, this.rt.presetWords)} · queued in the Scope of Work, ${q.behind}\n  ${q.resolved.brief}`)];
    const who = tasks.some((t) => t.role) ? await this.rt.whoDoesWhat.current() : null;
    const inAskMode = (role: RolePart | Role | null) => { const presets = role === null ? null : typeof role === 'string' ? role : partPresets(role); return who !== null && presets !== null && modeOfRole(who, presets) === 'ask'; };
    const title = `Start ${tasks.length} session${tasks.length === 1 ? '' : 's'}`;
    const mayStay = [...resolved, ...remote].every((task) => task.project.id === caller.startedIn)
      && resolved.every((task) => (task.folder?.id ?? null) === (caller.startedFolderId ?? null));
    // A queued part is approved on this card too: its role's Ask me first is asked now, and what is chosen is kept on
    // the part (`presetId`), because the queue starts it later with no card.
    const queuedResolved = queuedTasks.map((q) => q.resolved);
    const chosenPreset = new Map<number, string>();
    const chooseModel = who !== null && [...resolved, ...remote, ...queuedResolved].some((task) => inAskMode(task.role));
    // A part started from the queue was approved when it was queued: it asks nothing again.
    if (assignment?.picked) for (const task of allResolved) task.picked = assignment.picked;
    if (assignment?.folderThere) for (const task of remote) task.folderThere = assignment.folderThere;
    if (assignment?.picked?.model) for (const task of remote) task.model = assignment.picked.model;
    if (assignment?.picked?.presetId) for (const task of remote) task.presetId = assignment.picked.presetId;
    // Not a preset of the account (an agent's own runner): that computer cannot look it up, so the whole choice goes.
    else if (assignment?.picked?.effort !== undefined) for (const task of remote) task.settings = { effort: assignment.picked.effort, fast: assignment.picked.fast === true };
    if (!fromQueue && !assignment?.confirmed && (chooseModel || [...resolved, ...queuedResolved].some((task) => task.ask) || inReplay() || !(await this.startsWithoutCard(callerId)))) {
      const presets = chooseModel ? who.presets.filter((preset) =>
        ![...resolved, ...queuedResolved].some((task) => inAskMode(task.role)) || this.rt.availableAgents().includes(preset.agent)) : [];
      const defaultAvailable = [...resolved, ...queuedResolved].every((task) => !inAskMode(task.role) || !task.passed || task.preset !== null);
      const options: InputRequest['options'] = [
        ...(defaultAvailable ? [{ id: 'allow', label: chooseModel ? 'Use configured routing' : 'Start', role: 'allow' as const }] : []),
        ...presets.map((preset) => ({ id: `model-${preset.id}`, label: `Delegate to ${preset.name}`, role: 'choice' as const })),
        { id: mayStay ? 'continue-here' : 'deny', label: mayStay ? 'Continue in this session' : 'Decline', role: mayStay ? 'choice' : 'deny' },
      ];
      const models = presets.map((preset) => `• ${preset.name} · ${this.rt.presetWords(preset)}`);
      const detail = (chooseModel
        ? [...lines, '', 'Choose a model preset for the tasks set to Ask me first.', ...models]
        : lines).join('\n');
      const presetRoutes = Object.fromEntries(presets.map((preset) => [
        `model-${preset.id}`, { provider: AGENT_LABEL[preset.agent], model: this.rt.modelName(preset.agent, preset.model), effort: effortLabel(preset.effort) || 'Default' },
      ]));
      const routesFor = (role: RolePart | Role | null, fallback: DelegationRoute) => ({
        allow: fallback, ...(inAskMode(role) ? presetRoutes : {}),
      });
      const delegationTasks = [
        ...resolved.map((task, i) => ({
          title: titles[i] || 'New session', brief: task.brief, project: targetName(task),
          routes: routesFor(task.role, { provider: AGENT_LABEL[task.agent], model: this.rt.modelName(task.agent, this.modelOf(callerId, caller, task)), effort: effortLabel(speedOf(task).effort ?? '') || 'Default' }),
          ...(task.hosted ? { location: "This session’s worktree" } : task.own ? { location: OWN_LOCATION } : {}),
        })),
        ...queuedTasks.map((q) => ({
          title: q.title, brief: q.resolved.brief, project: targetName(q.resolved),
          routes: routesFor(q.resolved.role, { provider: AGENT_LABEL[q.resolved.agent], model: this.rt.modelName(q.resolved.agent, this.modelOf(callerId, caller, q.resolved)), effort: effortLabel(speedOf(q.resolved).effort ?? '') || 'Default' }),
          location: `Queued, ${q.behind}`,
        })),
        ...remote.map((task, i) => ({
          title: awayTitles[i] || 'New session', brief: task.brief, project: task.project.name,
          routes: routesFor(task.role, { provider: task.role ? 'Set on ' + task.machine.name : AGENT_LABEL[task.agent], model: task.asked?.model ?? 'Set on ' + task.machine.name, effort: task.asked?.effort ?? 'Set on ' + task.machine.name }),
          location: task.machine.name + routedWords(task) + (task.plan.kind === 'push' ? ` from ${task.plan.branch}${task.plan.commit ? ' (changed files committed first)' : ''}` : ''),
        })),
      ];
      const choice = await this.rt.requestChoice(callerId, { delegationTasks, id: `delegate-${randomUUID()}`, kind: 'approval', tool: 'delegate', title, detail, options });
      if (choice === 'continue-here') return { text: CONTINUE_HERE };
      if (choice === null || choice === 'deny') return { text: DELEGATION_DECLINED };
      const preset = presets.find((candidate) => choice === `model-${candidate.id}`);
      if (!options.some((option) => option.id === choice)) throw new Refused('That choice is no longer available for this delegation.');
      if (preset) {
        for (const task of [...resolved, ...queuedResolved].filter((task) => inAskMode(task.role))) {
          if (!this.rt.availableAgents().includes(preset.agent)) throw new Refused(`${preset.name} cannot run here because its agent is unavailable.`);
          Object.assign(task, { agent: preset.agent, preset, passed: null, tried: [preset.id], picked: undefined });
        }
        // Kept on each queued part it was chosen for: the queue starts it on that preset, or says it cannot.
        for (const q of queuedTasks) if (inAskMode(q.resolved.role)) chosenPreset.set(q.index, preset.id);
        for (const task of remote.filter((task) => inAskMode(task.role))) {
          Object.assign(task, { agent: preset.agent, presetId: preset.id, asked: undefined });
        }
      }
    }
    // A queued part starts on the preset the user chose for it when it was queued, or not at all: a preset that is gone
    // or whose agent cannot run is a refusal its row says, never a quiet start on another model.
    if (fromQueue?.presetId) {
      const preset = (await this.rt.whoDoesWhat.current()).presets.find((candidate) => candidate.id === fromQueue.presetId);
      if (!preset || !this.rt.availableAgents().includes(preset.agent)) throw new Refused(queuedRouteGone(fromQueue.title));
      for (const task of resolved) Object.assign(task, { agent: preset.agent, preset, passed: null, tried: [preset.id] });
    }
    if (assignment) await assignment.validate();
    // The caller's branch committed and pushed before anything new can write in its worktree, a queued part included. Said
    // at once when load sent the work, since nothing asked for it first and the start there may still fail.
    const sent = await this.away.send(callerId, caller, remote, awayTitles, (branch, committed) => {
      if (remote.some((t) => t.routedAt !== undefined && t.plan.kind === 'push' && t.plan.branch === branch)) this.rt.notice(callerId, pushedNotice(branch, committed), 'info');
    });
    // Parts here start from the commit that went, and nothing more is committed for them.
    const pushedFrom = [...sent.values()].flatMap((s) => ('from' in s ? [s.from] : []))[0] ?? null;
    // Queued once approved: Kestrel starts each itself when what it waits for clears (scope-of-work/queue.ts).
    const queuedReport: { title: string; id: string; behind: string }[] = [];
    for (const q of queuedTasks) {
      const part: QueuedPart = { id: randomUUID(), title: q.title, role: q.task.role ?? '', brief: q.resolved.brief, project: q.task.project, at: Date.now(), ...(q.task.folder ? { folder: q.task.folder } : {}), ...(q.resolved.own ? { worktree: 'own' as const } : {}), ...(q.task.completion ? { completion: q.task.completion } : {}), ...(q.design ? { design: q.design } : {}), ...(chosenPreset.has(q.index) ? { presetId: chosenPreset.get(q.index)! } : q.resolved.picked?.named ? queuedAsked(askedRun(q.task)!, q.resolved.picked) : {}) };
      await this.ws.scopes.queue(callerId, part);
      queuedReport.push({ title: part.title, id: part.id, behind: q.behind });
    }
    // The user's words as the caller has them now: every child of this call is given the same snapshot (shared/user-said.ts).
    const said = await this.userSaidFor(callerId);
    const here = resolved.length > 0 ? await this.startHere(callerId, caller, resolved, titles, named, said, pushedFrom, assignment, fromQueue) : { report: [] as object[], workstream: null, guestWrites: false };
    const away = remote.length > 0 ? await this.away.start(callerId, caller, remote, awayTitles, named, sent, (t, r) => { if (r.started) this.noteStarted(callerId, r.id, 'delegate'); this.wentAway(callerId, t, r); }, said, assignment) : { results: [] as RemoteResult[], workstream: null };
    // One that is queued is said to wait, and behind what; it runs nowhere yet.
    const waits = new Set(queuedTasks.map((q) => hereAt[q.index]!));
    const keptHere = tasks.flatMap((t, i) => (routed[i]!.stayed && !waits.has(i) ? [stayedNotice(checked.titles[i] ?? titleFrom(t.brief), routed[i]!.stayed!)] : []));
    for (const line of keptHere) this.rt.notice(callerId, line, 'info');
    if (!fromQueue) recordScopeChanges(callerId, away.results.filter((r) => r.started).map((r) => addedChange(r.title, r.id)));
    // The user sees, where they are, that the work now has one place to follow it. Nothing moved.
    if (away.workstream && !here.workstream) this.rt.notice(callerId, workstreamNotice(away.workstream.name, away.workstream.created, away.results.filter((r) => r.started).map((r) => `${r.project} · ${r.title} · on ${r.on}`)), 'info');
    await this.lead(callerId, caller);
    const workstream = here.workstream ?? away.workstream;
    const startedAway = away.results.filter((r) => r.started);
    const elsewhere = startedAway.length > 0 ? ` ${startedAway.length === 1 ? 'One runs' : `${startedAway.length} run`} on another computer (${[...new Set(startedAway.map((r) => r.on))].join(', ')}): its report reaches you automatically, with the branch and commit of its work.` : '';
    const count = here.report.length + startedAway.length;
    if (count === 0 && queuedReport.length > 0) return { text: queuedAnswer(queuedReport) };
    const queuedText = queuedReport.length > 0 ? ` ${queuedAnswer(queuedReport)}` : '';
    return {
      ...(count === 0 ? { isError: true } : {}),
      text: `Started ${count} session${count === 1 ? '' : 's'}; you are their orchestrator. You will receive a message when each finishes, fails or needs the user. Do not make their changes yourself. Use session_status for progress.${workstream ? '' : ' No workstream is attached to this delegation. Rely on the automatic report and end your turn once you have no independent work left.'}${here.guestWrites ? ' One of them is working in THIS worktree: change no file here until it hands back, and end your turn once you have nothing else to do; you are woken when it does.' : ''}${elsewhere}${workstream ? ` ${workstream.created ? 'They and you are now listed together for the user in the workstream' : 'They were added to the workstream'} "${workstream.name}"; no session was moved.` : ''}${queuedText}${keptHere.map((line) => ` ${line}`).join('')} ${JSON.stringify([...here.report, ...away.results])}`,
    };
  }

  /**
   * A `delegate` task with role "review" naming a session (issue 140; Matt, 2026-11-30: "If it's going to directly start
   * it, too, it doesn't need to pop the card up, it can be a direct command"). One of the caller's own sessions
   * (`archiveScope`, as `stop_session`): its review starts now, with no card, through the one start the user's uses
   * (`startOwnReview`), and the caller hears once how it ended (`tell`, `askedBy`). Naming itself, or the host it works
   * in, is asking for a review of its own work: that stays the user's card. Every refusal says why. A session on
   * another computer of the account is checked here by the same rule and started there by `session.reviewBy`, which
   * runs `startNamedReview` on that computer (issue 141; Matt, 2026-11-30: "I do think we need to treat a session as a
   * session, even if it's across workstations.").
   */
  private async reviewNamed(callerId: string, tasks: readonly DelegateTask[], task: DelegateTask): Promise<ToolResult> {
    const problem = namedTaskProblem(tasks, task) ?? (askedRun(task) ? REVIEW_TAKES_NONE : null);
    if (problem) throw new Refused(problem);
    const targetId = namedSession(task)!;
    const hostId = this.rt.recordOf(callerId)?.guest?.hostId ?? callerId;
    if (targetId === callerId || targetId === hostId) return this.delegate(callerId, [await this.ownReviewTask(hostId, task)]);
    const away = await this.away.whereRuns(targetId);
    const target = away ?? (await this.ws.state()).sessions.find((s) => s.id === targetId);
    if (!target) throw new Refused(unknownSession(targetId));
    const { links, workstreams } = await this.away.relations();
    if (archiveScope(callerId, targetId, links, workstreams) === 'ask') throw new Refused(notYourSessionToReview(target.title));
    if (away) {
      if (task.project?.trim()) await this.checkHeadsProject(away, task.project);
      const caller = await this.session(callerId);
      const review = await this.away.review(caller, away);
      return { text: reviewStartedTold({ title: away.title, id: away.id, reviewer: review.reviewer, rounds: review.rounds, machine: away.machine.name }) };
    }
    const here = target as Session;
    if (task.project?.trim()) await this.checkSessionsProject(here, task.project, task.folder);
    const review = await this.startNamedReview(here, { sessionId: callerId });
    return { text: reviewStartedTold({ title: here.title, id: here.id, reviewer: review.reviewer, rounds: review.rounds }) };
  }

  /**
   * The review of `target`'s work asked for by naming it, once whether the asker may was checked (`archiveScope`): what
   * there is to read checked, then the one start the user's uses, with this computer's reviewers, Who does what, Review
   * rounds and the rule on who wrote the work. `from`: the asker's computer, when it is not this one (issue 141).
   */
  private async startNamedReview(target: Session, asker: { sessionId: string; from?: { title: string; machine: Machine } }): Promise<Review> {
    await this.checkSomethingToReview(target);
    return this.rt.startOwnReview(target.id, { askedBy: asker.sessionId, ...(asker.from ? { askedFrom: asker.from } : {}) });
  }

  /**
   * `session.reviewBy` from the computer of a session there (connect/dispatcher.ts; issue 141): a review of the work of
   * the session here, asked for by naming it. Checked again here that it is the asker's own (`archiveScope` over this
   * computer's relations, which hold a parent on another computer), then started as one asked here; the asker hears
   * once how it ended, carried to its computer (`session.report` as `review`). Every refusal is said there as its reason.
   */
  async reviewFrom(device: string, a: { sessionId: string; by: { sessionId: string; title: string } }): Promise<{ reviewer: string; rounds: number }> {
    const target = await this.session(a.sessionId);
    const { links, workstreams } = await this.away.relations();
    const scope = archiveScope(a.by.sessionId, target.id, links, workstreams);
    if (scope !== 'started' && scope !== 'workstream') throw new Refused(notTheirSessionToReview(target.title, a.by.title));
    const review = await this.startNamedReview(target, { sessionId: a.by.sessionId, from: { title: a.by.title, machine: this.away.machineOf(device) } });
    return { reviewer: review.reviewer, rounds: review.rounds };
  }

  /** `project`, when a review task naming a session on another computer gives it, must be that session's (as the account names projects). */
  private async checkHeadsProject(away: { id: string; title: string }, project: string): Promise<void> {
    const view = await this.ws.view();
    const head = view.sessions.find((s) => s.id === away.id) ?? view.archived.sessions.find((s) => s.id === away.id);
    const found = matchProject(project, view.projects);
    const own = head ? (head.landedIn ?? head.startedIn) : null;
    if ('project' in found && own !== null && found.project.id === own) return;
    throw new Refused(notThatSessionsProject(away.title, view.projects.find((p) => p.id === own)?.name ?? 'another project'));
  }

  /** A review task naming the caller itself (or its host) as the task it always was: its own project, and a brief when none was given. */
  private async ownReviewTask(hostId: string, task: DelegateTask): Promise<Brief> {
    const { session: _own, ...rest } = task;
    const state = await this.ws.state();
    const host = state.sessions.find((s) => s.id === hostId);
    const project = state.projects.find((p) => p.id === host?.startedIn);
    if (!rest.project?.trim() && (!host || !project)) throw new Refused('This session has no project, so it has no work of its own to review.');
    const folder = project?.folders.find((f) => f.id === host?.folderId);
    const where = rest.project?.trim() ? { project: rest.project } : { project: project!.name, ...(folder ? { folder: folder.path } : {}) };
    return { ...rest, ...where, brief: rest.brief?.trim() || `Review: ${host?.title ?? 'this work'}` };
  }

  /** `project` (and `folder`), when a review task naming a session gives them, must be that session's. */
  private async checkSessionsProject(target: Session, project: string, folder?: string): Promise<void> {
    const found = await this.targetFor(project, folder);
    const state = await this.ws.state();
    const folderId = state.sessions.find((s) => s.id === target.id)?.folderId ?? null;
    if (found.project.id === target.startedIn && (!folder || (found.folder?.id ?? null) === folderId)) return;
    const own = state.projects.find((p) => p.id === target.startedIn)?.name ?? 'no project';
    throw new Refused(notThatSessionsProject(target.title, own));
  }

  /**
   * A review named by another session needs something to read: what its worktree changes against its base, committed
   * or not, read again now. A review already under way is refused here; what `startReview` refuses (no worktree, still
   * working, a writing guest at work, no reviewer) it says itself.
   */
  private async checkSomethingToReview(target: Session): Promise<void> {
    const rec = await this.rt.recordFor(target);
    if (this.rt.reviewAgreed(target.id) || (rec?.review && rec.review.status !== 'done')) throw new Refused(reviewAlreadyUnderWay(target.title, target.id));
    const sessions = (await this.ws.state()).sessions;
    if (!rec || !target.worktreePath || target.worktreeDiscarded || target.state === 'running' || target.state === 'attention' || this.writerIn(target.id, sessions)) return;
    const changes = await this.rt.changesNow(target.id);
    if (changes.files === 0) throw new Refused(changes.problem ? changesUnknown(target.title, changes.problem) : nothingToReview(target.title, target.id));
  }

  /** The session whose worktree a caller's own-worktree parts branch from (its host when it is a guest), and its project's name. */
  private async ownHostOf(callerId: string): Promise<{ host: Session; project: string }> {
    const state = await this.ws.state();
    const hostId = this.rt.recordOf(callerId)?.guest?.hostId ?? callerId;
    const host = state.sessions.find((s) => s.id === hostId);
    if (!host) throw new Refused(`No such session: ${hostId}`);
    return { host, project: state.projects.find((p) => p.id === host.startedIn)?.name ?? 'This project' };
  }

  /** The tasks of a `delegate` that start on this computer, started; what the tool answer says of them. */
  private async startHere(callerId: string, caller: Session, resolved: Awaited<ReturnType<Delegation['resolveTasks']>>, titles: readonly (string | null)[], named: { name?: string; objective?: string }, said: UserSaid, pushedFrom: ElsewhereFrom | null, assignment?: { id: string; linked: (id: string) => Promise<void>; parentPermission?: PermissionLevel; workflow?: true; fromBase?: true }, fromQueue?: QueuedPart): Promise<{ report: object[]; workstream: { name: string; created: boolean } | null; guestWrites: boolean }> {
    // Found before anything is made: work that must be from the base is refused where there is none.
    const bases = await Promise.all(resolved.map(async (t) => (assignment?.fromBase && t.folder?.isGit ? this.rt.startFromBase(t.project.id, t.folder.path) : undefined)));
    // Parts in worktrees of their own: the caller's changed files committed once, on its branch, and all start from that
    // commit: the one pushed for this call's parts elsewhere (`pushedFrom`), when there are any.
    const ownAt = resolved.findIndex((t) => t.own);
    const ownHost = ownAt >= 0 ? await this.ownHostOf(callerId) : null;
    const from = ownHost ? pushedFrom ?? await this.parts.branch(ownHost.host, ownHost.project, callerId, titles[ownAt] ?? titleFrom(resolved[ownAt]!.brief)) : null;
    const ownOf = (t: { own?: true }): OwnWorktree | null => (t.own && ownHost && from ? { intoId: ownHost.host.id, from } : null);
    const { children, workstream, created } = await this.delegateIn(callerId, resolved.map((t, i) => ({ ...(assignment ? { id: assignment.id } : {}), projectId: t.project.id, folderId: t.folder?.id ?? null, brief: t.brief, agent: t.agent, title: titles[i] ?? titleFrom(t.brief), ...(t.hosted ? { hostId: t.hosted.guest.hostId } : {}), ...(ownOf(t) ? { ownWorktree: ownOf(t)! } : {}), ...ranByOf(t) })), named, assignment?.workflow ? 'workflow' : 'delegate');
    // The user sees, where they are, that the work now has one place to follow it. Nothing moved.
    if (workstream) this.rt.notice(callerId, workstreamNotice(workstream.name, created, children.map((c, i) => `${targetName(resolved[i]!)} · ${c.title}`)), 'info');
    if (assignment) await assignment.linked(children[0]!.id);
    for (const child of children) this.noteStarted(callerId, child.id, 'delegate');
    // A part started directly is this call's change of the plan; one started from the queue was planned when it was queued.
    if (!fromQueue) recordScopeChanges(callerId, children.map((c) => addedChange(c.title, c.id)));
    // The Scope of Work keeps the role each part was started for (the child's row does not); a queued part goes once its child exists.
    await Promise.all(children.map(async (child, i) => {
      const role = resolved[i]!.role;
      if (fromQueue) return this.ws.scopes.started(callerId, { id: fromQueue.id, role: role ? partLabel(role) : fromQueue.role }, child.id);
      if (role) return this.ws.scopes.role(callerId, child.id, partLabel(role));
    })).catch((error: unknown) => console.error('[kestrel] could not note a part in the Scope of Work', error instanceof Error ? error.message : error));
    // A stage under a lead an input started runs in Auto whatever the lead's mode (a read-only first stage included).
    const permission = assignment?.parentPermission ?? (await this.rt.permissionOf(callerId));
    const results = await Promise.all(children.map(async (child, i) => {
      const own = ownOf(resolved[i]!);
      return this.rt.launchChild(child, resolved[i]!.project, resolved[i]!.folder, firstMessage(resolved[i]!, said, own ? { callerTitle: caller.title, from: own.from } : undefined), 'delegate', this.modelOf(callerId, caller, resolved[i]!), permission, speedOf(resolved[i]!), resolved[i]!.hosted ?? undefined, roleRunOf(resolved[i]!, resolved[i]!.brief), null, carriedOf(said, callerId, resolved[i]!.role), resolved[i]!.completion, own ? ownStart(own.from) : bases[i]);
    }));
    for (const t of resolved) if (t.passed && t.preset && t.role) this.rt.notice(callerId, fallbackNotice(t.role, t.passed, NOT_CONNECTED, t.preset, false, this.rt.modelName), 'warning');
    for (const t of resolved) if (t.moved && t.preset && t.role) this.rt.notice(callerId, routedNotice(t.role, t.preset, t.moved, this.rt.modelName), 'info');
    // One that never started will never report: an answer to findings does not wait for it.
    children.forEach((c, i) => { if (results[i]!.ok) this.countHere(); else this.notGiven(callerId, c.id); });
    const report = children.map((c, i) => ({ id: c.id, title: c.title, project: targetName(resolved[i]!), agent: c.agent, ...(ownOf(resolved[i]!) ? { worktree: 'own', from: { branch: from!.branch, commit: from!.sha } } : {}), ...(results[i]!.ok ? { started: true } : { started: false, error: (results[i] as { reason: string }).reason }) }));
    return { report, workstream: workstream ? { name: workstream.name, created } : null, guestWrites: resolved.some((t) => t.hosted?.guest.writes) };
  }

  private async foldSession(callerId: string, childId: string, userUndo = false): Promise<ToolResult> {
    const caller = await this.session(callerId);
    const where = await this.away.whereRuns(childId);
    const view = await this.ws.view();
    const child = view.sessions.find((s) => s.id === childId);
    if (!child || child.aside) throw new Refused('Choose an existing independent session.');
    const links = view.links;
    const incoming = links.find((l) => l.childId === childId);
    if (incoming && !(where && isFoldLink(incoming) && incoming.parentId === callerId)) throw new Refused('This session already has a parent.');
    if (subtreeIds(childId, links).includes(callerId)) throw new Refused('Folding would create a cycle.');
    const here = this.rt.elsewhere?.here()?.name ?? 'this computer';
    if (where && this.rt.elsewhere?.keptOff().includes(caller.landedIn ?? caller.startedIn ?? '')) throw new Refused('The parent project is kept off Kestrel Connect.');
    if (!userUndo && !(await this.approve(caller, 'fold_session', `Fold “${child.title}” under “${caller.title}”?`, [`Child: ${child.title} (${childId}) on ${where?.machine.name ?? here}. Parent: ${caller.title} (${callerId}) on ${here}. The parent will receive reports and can control the child. To undo, choose Detach from parent in the child’s menu.`], 'Fold session', true))) return { text: 'The user declined the fold.' };
    if (where) {
      const plan = await this.ws.view();
      const limits = await this.ws.limits.current();
      const below = subtreeIds(childId, plan.links);
      const level = depthOf(callerId, plan.links) + 1;
      const tree = new Set([...subtreeIds(rootOf(callerId, plan.links), plan.links), ...below]);
      const live = plan.sessions.filter((s) => tree.has(s.id) && isOpenWork(s)).length;
      if (live > limits.maxLiveSessionsPerTree) throw new Refused(limitMessage.tooManyLive(limits, live));
      const subtreeDepth = depthOf(childId, plan.links);
      if (below.some((id) => level + depthOf(id, plan.links) - subtreeDepth > limits.maxDepth)) throw new Refused(limitMessage.tooDeep(limits));
      const expect = { as: 'fold' as const, targetId: childId, targetTitle: child.title, whoId: callerId, machine: where.machine, at: Date.now() };
      await this.ws.updateElsewhere((record) => withExpect(record, expect));
      const answer = await this.rt.held.attempt('session.fold', { fromId: callerId, fromTitle: caller.title, toId: childId, foldId: randomUUID(), level });
      if (!answer.ok) {
        if (!answer.late) await this.ws.updateElsewhere((record) => withoutExpect(record, expect));
        if (answer.late) throw new Refused(`${where.machine.name} has not confirmed the fold. Retry fold_session to finish linking the two computers.`);
        throw new Refused(answer.reason);
      }
      const ack = answer.result as { foldId: string; live: number; height: number } | null;
      if (!ack || typeof ack.foldId !== 'string' || !Number.isSafeInteger(ack.live) || ack.live < 0 || !Number.isSafeInteger(ack.height) || ack.height < 0) {
        await this.ws.updateElsewhere((record) => withoutExpect(record, expect));
        throw new Refused('The other computer did not confirm the fold.');
      }
      const { foldId } = ack;
      const projectId = child.landedIn ?? child.startedIn ?? '';
      try {
        await this.ws.delegateElsewhere(callerId, [{ childId, foldId, machine: where.machine, projectId, project: view.projects.find((p) => p.id === projectId)?.name ?? '', title: child.title, startedAt: Date.now() }], {}, ack);
      } catch (error) {
        try {
          await this.ws.updateElsewhere((record) => holdFoldRelease(record, { machine: where.machine.id, childId, foldId, side: 'child' }));
          await this.rt.elsewhereReports.flush();
        } catch (cleanupError) {
          console.error('[kestrel] could not release an unconfirmed fold', cleanupError);
        }
        throw error;
      } finally {
        await this.ws.updateElsewhere((record) => withoutExpect(record, expect));
      }
      return { text: `Folded “${child.title}” on ${where.machine.name} under “${caller.title}”.` };
    }
    await this.rt.recordFor(child);
    await this.ws.foldSession(callerId, childId);
    this.told.delete(childId);
    this.rt.notice(childId, `“${caller.title}” is now this session’s parent.`, 'info');
    return { text: `Folded “${child.title}” under “${caller.title}”.` };
  }


  async refold(parentId: string, childId: string, foldId: string, parentMachine?: string): Promise<void> {
    await this.rt.elsewhereReports.flush();
    if ((await this.ws.elsewhere()).releases?.some((r) => r.childId === childId)) throw new Refused('The other computer must reconnect before the fold can be restored.');
    if (parentMachine && parentMachine !== this.rt.elsewhere?.here()?.id) {
      await this.rt.held.perform('session.refold', { parentId, childId, foldId }, { at: parentMachine });
      return;
    }
    await this.ws.checkDetached(parentId, childId, foldId);
    await this.foldSession(parentId, childId, true);
  }

  async detachFold(childId: string, linkId: string): Promise<{ parentId: string; parentMachine?: string }> {
    const record = await this.ws.elsewhere();
    const foldId = foldIdOf({ id: linkId });
    if (!foldId) throw new Refused('Choose a folded session.');
    const parent = record.parents.find((p) => p.childId === childId && p.foldId === foldId);
    const child = record.children.find((c) => c.childId === childId && c.foldId === foldId);
    if (!parent && !child) {
      const where = await this.away.whereRuns(childId);
      if (where) {
        return await this.rt.held.perform('session.detachFold', { childId, foldId, side: 'owner' }, { at: where.machine.id }) as { parentId: string; parentMachine?: string };
      }
      const link = (await this.ws.state()).links.find((l) => l.id === linkId && l.childId === childId);
      if (!link) throw new Refused('This fold is no longer present.');
      await this.ws.detachFold(childId, linkId);
      return { parentId: link.parentId, parentMachine: this.rt.elsewhere?.here()?.id };
    }
    const remote = (parent ?? child)!;
    await this.ws.releaseRemoteFold(childId, foldId, parent ? 'child' : 'parent');
    void this.rt.elsewhereReports.flush();
    return { parentId: remote.parentId, parentMachine: parent?.machine.id ?? this.rt.elsewhere?.here()?.id };
  }

  async foldFrom(device: string, args: { fromId: string; fromTitle: string; toId: string; level: number; foldId: string }) {
    const child = await this.session(args.toId);
    const machine = this.away.machineOf(device);
    await this.rt.recordFor(child);
    const confirmed = await this.ws.acceptRemoteFold({ childId: child.id, parentId: args.fromId, parentTitle: args.fromTitle, machine, depth: args.level - 1, foldId: args.foldId });
    if (confirmed.foldId === args.foldId) {
      this.told.delete(child.id);
      this.rt.notice(child.id, `“${args.fromTitle}” on ${machine.name} is now this session’s parent.`, 'info');
    }
    return confirmed;
  }

  private async spawn(callerId: string, a: Brief): Promise<ToolResult> {
    const caller = await this.session(callerId);
    await this.designRefusal(callerId, [a.role], a.role ? (await this.rt.agentBook.inUse()).roles : BUILT_IN_ROLES);
    const named = titleGiven(a.title);
    const [byName] = this.away.place([a]);
    const [routed] = await this.away.route(caller, [a], [!!a.machine?.trim() || !!a.folder?.trim()], true);
    const machine = byName ?? routed!.machine;
    await this.away.checkNeeds([a], [machine]);
    if (machine) return this.spawnAway(callerId, caller, a, machine, named, routed!.load);
    const resolved = await this.resolveTasks(caller, [a]);
    await this.pickAsked(callerId, caller, resolved, [a]);
    const [task] = resolved;
    await this.ws.checkLimits(callerId, 1, { depth: false });
    if (!(await this.approve(caller, 'spawn', 'Start a new session', [`• ${named ? `${named} · ` : ''}${targetName(task!)} · ${runnerText(task!, this.rt.presetWords)}\n  ${task!.brief}`]))) return { text: 'The user declined. Nothing was started.' };
    const child = await this.ws.spawn(callerId, { projectId: task!.project.id, folderId: task!.folder?.id ?? null, title: named ?? titleFrom(task!.brief), agent: task!.agent, ...ranByOf(task!) });
    this.noteStarted(callerId, child.id, 'spawn');
    const said = await this.userSaidFor(callerId);
    const launched = await this.rt.launchChild(child, task!.project, task!.folder, withRoleOpening(task!.role ? partKind(task!.role) : null, task!.brief, said), 'spawn', this.modelOf(callerId, caller, task!), await this.rt.permissionOf(callerId), speedOf(task!), undefined, roleRunOf(task!, task!.brief), callerId, carriedOf(said, callerId, task!.role));
    if (!launched.ok) return { isError: true, text: `The session was created (${child.id}) but could not start: ${launched.reason}` };
    this.countHere();
    return { text: `Started a separate session "${child.title}" (${child.id}) in ${targetName(task!)}. It is not linked to you and you will not hear back from it.` };
  }

  /** A `spawn` naming another computer: an unrelated session there, from its project's base; nothing of this worktree goes with it. */
  private async spawnAway(callerId: string, caller: Session, a: Brief, machine: NonNullable<ReturnType<ElsewhereDelegation['place']>[number]>, named: string | null, routedAt?: RoutedLoad): Promise<ToolResult> {
    const [task] = await this.away.resolve(caller, [{ task: a, machine }], undefined, true);
    // An unrelated task: it starts from the base there, whatever this worktree holds.
    const plain = { ...task!, plan: { kind: 'base' as const }, wasGuest: false, ...(routedAt === undefined ? {} : { routedAt }) };
    await this.ws.checkLimits(callerId, 1, { depth: false });
    const who = plain.role ? await this.rt.whoDoesWhat.current() : null;
    if (!(await this.approve(caller, 'spawn', 'Start a new session', [this.away.line(plain, named)], 'Start', this.away.asks([plain], who)))) return { text: 'The user declined. Nothing was started.' };
    const r = await this.away.spawn(callerId, caller, plain, named, await this.userSaidFor(callerId));
    this.wentAway(callerId, plain, r);
    if (!r.started) return { isError: true, text: `${machine.name} did not start it: ${r.error}` };
    return { text: `Started a separate session "${r.title}" (${r.id}) in ${r.project} on ${r.on}. It is not linked to you and you will not hear back from it.` };
  }

  /**
   * Work for a session that already exists, done in its own worktree: the way a file in another
   * session's worktree gets changed. The message is that session's next turn (after the one it is
   * on, when it is busy), and the caller is told when that turn ends. Approved like a spawn.
   */
  private async askSession(callerId: string, a: { session: string; message: string; completion?: CompletionMode }): Promise<ToolResult> {
    const caller = await this.session(callerId);
    const message = (a.message ?? '').trim();
    if (!message) throw new Refused('Say what the session should do: message is empty.');
    if (a.session === callerId) throw new Refused('That is this session. Make the change yourself.');
    // A session on another computer of the account is asked there, by the same rules (delegate-elsewhere/).
    const away = await this.away.whereRuns(a.session);
    if (away) {
      const { pair, asks } = await this.asksOf(callerId, away);
      if (!(await this.approve(caller, 'ask_session', `Ask “${away.title}” on ${away.machine.name} to do this`, [message], 'Send'))) return { text: 'The user declined. Nothing was sent. Ask what they would like instead.' };
      // Counted before it is sent, under its own id: its turn there may end, and its report arrive, before the ask is answered here.
      const askId = randomUUID();
      this.gave(callerId, askId, away.id, 'asker');
      // A computer that names no request in its reports: the next report of a turn this session asked for has to do.
      // Switched before the request is sent that way, since that report may arrive before the send is answered.
      const untracked = (): void => {
        const counted = this.given.get(callerId)?.get(askId);
        if (counted) this.given.get(callerId)!.set(askId, { ...counted, how: 'asker-untracked' });
      };
      const { queued } = await this.away.askSession(caller, away, message, a.completion, askId, untracked).catch((error: unknown) => {
        this.notGiven(callerId, askId);
        throw error;
      });
      this.askCount.set(pair, asks + 1);
      return { text: askSent(away.title, away.id, queued, away.machine.name, a.completion) };
    }
    const target = (await this.ws.state()).sessions.find((s) => s.id === a.session);
    if (!target) throw new Refused(unknownSession(a.session ?? '', 'use the id from the refusal that named it, or from session_status'));
    const { pair, asks } = await this.asksOf(callerId, target);
    if (!(await this.approve(caller, 'ask_session', `Ask “${target.title}” to do this`, [message], 'Send'))) return { text: 'The user declined. Nothing was sent. Ask what they would like instead.' };
    // Asked while answering a round of findings: this session's work is part of that answer from the turn that takes
    // the message (`onWorkStarted`), not from now. Taken back while it waited in the queue, it never is.
    // The message itself carries that it is for the fix: another message of this session's to the same one does not.
    const forReview = this.answersFindings(callerId) ? this.rt.recordOf(callerId)?.review?.reviewerId : undefined;
    const askId = randomUUID();
    // Counted before it is sent, under its own id: taken back or removed, it is that request that is no longer owed.
    if (forReview) this.gave(callerId, askId, target.id, 'asker');
    const outcome = await this.workFor(target, { sessionId: callerId, title: caller.title }, message, a.completion, forReview, askId).catch((error: unknown) => {
      this.notGiven(callerId, askId);
      throw error;
    });
    this.askCount.set(pair, asks + 1);
    return { text: askSent(target.title, target.id, outcome === 'queued', null, a.completion) };
  }

  /**
   * A session whose worktree Kestrel removed because its work was safe elsewhere gets it back at the same path first
   * (`restoreWorktree`, worker-nodes.md 17.3), so work for it goes ahead instead of being refused; throws `Refused` with
   * the reason when it cannot be made again. The session as it is then.
   */
  private async withWorktree<S extends Session>(session: S): Promise<S> {
    // Asked every time: a restore under way has already cleared `worktreeRemoved` while its setup runs.
    if (!(await this.rt.restoreWorktree(session.id)) && !session.worktreeRemoved) return session;
    const state = await this.ws.state();
    // The same record as read from the same state, after the restore: its shape is the caller's.
    const now = state.sessions.find((s) => s.id === session.id) ?? state.archived.sessions.find((s) => s.id === session.id);
    return (now as S | undefined) ?? session;
  }

  /**
   * Work from another session as a turn of `target`'s, after the one it is on when it is busy; the asker is kept with
   * the turn when it starts, so it still hears after a restart. The asker may be on another computer.
   */
  private async workFor(asked: Session, from: { sessionId: string; title: string }, message: string, completion?: CompletionMode, forReview?: string, askId?: string): Promise<'sent' | 'queued'> {
    // A worktree Kestrel removed because its work is safe elsewhere is checked out again first (worker-nodes.md 17.3), so
    // the work is not refused; when that cannot be done the reason says why.
    const target = await this.withWorktree(asked);
    if (target.worktreeDiscarded) throw new Refused(`The worktree of "${target.title}" was removed, so it can do no more work. Delegate to its project instead.`);
    const outcome = await this.rt.reply(target.id, askText(from.title, from.sessionId, message), {}, { fromAgent: true, from: { ...from, body: message, kind: 'work', ...(completion ? { completion } : {}), ...(forReview ? { forReview } : {}), ...(askId ? { askId } : {}) } });
    // Accepted: stored before the asker is answered, not on the record's timer. One that waits in the queue is in the
    // stored queue; one that started is in the stored turn (runtime/turns.ts), so a crash from here on loses neither.
    if (outcome === 'queued') await this.rt.saveRecordNow(target.id);
    return outcome === 'queued' ? 'queued' : 'sent';
  }

  /** `session.ask` from the computer of a session there (connect/dispatcher.ts): its work, as a turn here; it is told when that turn ends. */
  async askFrom(device: string, a: { fromId: string; fromTitle: string; toId: string; message: string; completion?: CompletionMode; askId?: string }): Promise<{ queued: boolean }> {
    const target = await this.session(a.toId);
    const machine = this.away.machineOf(device);
    await this.away.listen({ targetId: target.id, whoId: a.fromId, whoTitle: a.fromTitle, machine, as: 'asker' });
    try {
      return { queued: (await this.workFor(target, { sessionId: a.fromId, title: a.fromTitle }, a.message, a.completion, undefined, a.askId)) === 'queued' };
    } catch (error) {
      await this.away.unlisten({ targetId: target.id, whoId: a.fromId, as: 'asker' });
      throw error;
    }
  }

  /** `session.note` from the computer of a session there: into this session's running turn, or held for its next. */
  async noteFrom(device: string, a: { fromId: string; fromTitle: string; toId: string; note: string }): Promise<{ outcome: NoteOutcome }> {
    const target = await this.session(a.toId);
    const body = a.note.trim();
    if (!body) throw new Refused('The note is empty.');
    if (body === COMPLETE_ITEM && await this.rt.followupRuns?.shouldConstrain(target.id)) {
      await this.rt.followupRuns!.complete(target.id, a.fromId, a.fromTitle, device);
    }
    return { outcome: await this.rt.note(target.id, noteText(a.fromTitle, a.fromId, body), { sessionId: a.fromId, title: a.fromTitle, body, kind: 'note' }) };
  }

  /** `session.wait` from the computer of a session there: told when this session finishes; `clear` ends that wait (`waitId`), never a newer one. */
  async waitFrom(device: string, a: { fromId: string; fromTitle: string; toId: string; reason?: string; clear?: boolean; waitId?: string }): Promise<{ waiting: boolean }> {
    const target = await this.session(a.toId);
    if (a.clear) {
      await this.away.unlisten({ targetId: target.id, whoId: a.fromId, as: 'waiter', ...(a.waitId ? { waitId: a.waitId } : {}) });
      return { waiting: false };
    }
    if (!isOpenWork(target)) throw new Refused(`“${target.title}” (${target.id}) has already finished, so there is nothing to wait for. Its last message: ${(await this.lastReport(target.id)) || '(none)'}`);
    await this.away.listen({ targetId: target.id, whoId: a.fromId, whoTitle: a.fromTitle, machine: this.away.machineOf(device), as: 'waiter', ...(a.reason ? { reason: a.reason } : {}), ...(a.waitId ? { waitId: a.waitId } : {}) });
    return { waiting: true };
  }

  /**
   * Two agents must not keep each other busy: after a few asks (work and notes alike) the user decides
   * what happens next. The pair's key and how many it has used; refused at the limit.
   */
  private async asksOf(callerId: string, target: Pick<Session, 'id' | 'title'>): Promise<{ pair: string; asks: number }> {
    const { maxMessagesPerSessionPair } = await this.ws.limits.current();
    const pair = `${callerId}>${target.id}`;
    const asks = this.askCount.get(pair) ?? 0;
    if (asks >= maxMessagesPerSessionPair) throw new Refused(`You have sent "${target.title}" ${asks} messages since the user last wrote to you. The limit is ${maxMessagesPerSessionPair}. Do not send it more. Tell the user what you have and what you still need from that session; they can open it or reply to you.`);
    return { pair, asks };
  }

  /**
   * A note for another session (shared/notes.ts): information it needs while it works. Only between
   * sessions of one workstream, or a session and one it started by a link. No card: it changes no
   * file and starts no turn. It goes into the receiver's running turn, or waits for its next one.
   */
  private async sendNote(callerId: string, a: { session: string; note: string }): Promise<ToolResult> {
    const caller = await this.session(callerId);
    const body = (a.note ?? '').trim();
    const away = await this.away.whereRuns(a.session);
    if (away) {
      // Who may note whom is the same rule across computers: the view's workstreams and links, with this computer's children there.
      const refusal = noteRefusal(body, mayNote(await this.away.relations(), callerId, away.id), away.title);
      if (refusal) throw new Refused(refusal);
      if (body === COMPLETE_ITEM) {
        await this.away.note(caller, away, body);
        return { text: 'The completion reached the orchestrator.' };
      }
      const { pair, asks } = await this.asksOf(callerId, away);
      const outcome = await this.away.note(caller, away, body);
      this.askCount.set(pair, asks + 1);
      return { text: noteSent(outcome, away.title, away.id) };
    }
    const state = await this.ws.state();
    const target = state.sessions.find((s) => s.id === a.session);
    if (!target) throw new Refused(unknownSession(a.session ?? '', 'use an id from session_status or from the workstream'));
    if (target.id === callerId) throw new Refused('That is this session. There is no one to tell.');
    const refusal = noteRefusal(body, mayNote(state, callerId, target.id), target.title);
    if (refusal) throw new Refused(refusal);
    if (body === COMPLETE_ITEM && await this.rt.followupRuns?.shouldConstrain(target.id)) {
      await this.rt.followupRuns!.complete(target.id, caller.id, caller.title, null);
    }
    const { pair, asks } = await this.asksOf(callerId, target);
    const outcome = await this.rt.note(target.id, noteText(caller.title, callerId, body), { sessionId: callerId, title: caller.title, body, kind: 'note' });
    this.askCount.set(pair, asks + 1);
    return { text: noteSent(outcome, target.title, target.id) };
  }

  /** Register a folder the agent found on disk, once the user says yes. */
  private async addProject(callerId: string, a: { path: string; name?: string }): Promise<ToolResult> {
    const caller = await this.session(callerId);
    const isPart = (await this.rt.runPart(callerId)) !== null;
    // Where a session of a followup's run works is its orchestrator's decision.
    const canMove = !isPart && !this.rt.moveRefusal(caller);
    const projects = (await this.ws.state()).projects;
    const found = await inspectFolder(a.path ?? '', { dataDir: this.dataDir, projects });
    if (found.kind === 'registered') return { text: `Already a project: ${found.project.name}` };
    const name = uniqueProjectName(a.name?.trim().slice(0, 80) || basename(found.path), found.path, projects);
    const request: InputRequest = {
      id: `add_project-${randomUUID()}`,
      kind: 'approval',
      tool: 'add_project',
      title: `Add ${name} as a project?`,
      detail: [found.path, found.isGit ? 'Git repository' : 'Plain folder, no git'].join('\n'),
      options: [
        ...(canMove ? [{ id: 'add-and-move', label: 'Add and move this session', role: 'allow' as const }] : []),
        { id: 'allow', label: canMove ? 'Add project only' : 'Add project', role: canMove ? 'choice' : 'allow' },
        { id: 'deny', label: 'Not now', role: 'deny' },
      ],
    };
    const choice = await this.rt.requestChoice(callerId, request);
    if (choice !== 'allow' && !(canMove && choice === 'add-and-move')) return { text: 'The user chose not to add it.' };
    // The same registration the UI's "Add project" uses; it checks the folder again.
    const project = await registerProject(this.ws, found.path, name);
    const added = [found.note, `Added ${project.name} (${projectPath(project) ?? found.path}).`].filter(Boolean).join(' ');
    if (canMove) this.moveAsked.add(callerId);
    if (choice === 'add-and-move') {
      const move = this.scheduleMove(callerId, project, defaultFolder(project)!);
      return { text: `${added} ${move}` };
    }
    if (isPart) return { text: `${added} If this work belongs there, call move_to_project when this session has no project: the orchestrator of the run decides.` };
    return { text: `${added} ${canMove ? 'The user chose to keep this session here. Delegate part of the work to the new project, or offer to hand off the whole task if it belongs there.' : 'If the whole task belongs in that project, offer to hand it off there. For a part of the work, use delegate.'}` };
  }

  /** Whether a task asked for a worktree of its own (`worktree: "own"`), refused with the reason when it cannot have one. */
  private ownAsked(t: Pick<Brief, 'worktree'>, f: { role: RolePart | null; sameProject: boolean; project: string; plainFolder: boolean; worktree: boolean }): boolean {
    if (t.worktree === undefined || t.worktree === 'guest') return false;
    if (!WORKTREE_CHOICES.includes(t.worktree as WorktreeChoice)) throw new Refused(worktreeValueRefusal(t.worktree));
    const refusal = ownWorktreeRefusal({ ...f, role: f.role !== null, writes: f.role !== null && kindWrites(partKind(f.role)) });
    if (refusal) throw new Refused(refusal);
    return true;
  }

  /** Match every task's project and agent at once, so the agent can fix all its mistakes in one retry. */
  /** Whether a task's project, as the agent named it, is `id`. */
  private async isProject(given: string | undefined, id: string | null): Promise<boolean> {
    const found = matchProject(given ?? '', (await this.ws.state()).projects);
    return !('error' in found) && found.project.id === id;
  }

  private async resolveTasks(caller: Session, tasks: Brief[], canChooseModel = false, projectId?: string, oneWriter = true) {
    const projects = (await this.ws.state()).projects;
    const problems: string[] = [];
    const who = tasks.some((t) => t.role) ? await this.rt.whoDoesWhat.current() : null;
    // The roles there are and the agents that fill them (the account's book), read once for the call.
    const book = tasks.some((t) => t.role) ? await this.rt.agentBook.inUse() : NO_AGENTS;
    const out: (Target & { brief: string; hosted: Hosted; completion?: CompletionMode; /** It works in a worktree of its own (shared/own-worktree.ts). */ own?: true } & Runner)[] = [];
    // A task with a role, for the caller's own project and directory, runs in the caller's worktree (its host's, when the caller is a guest itself).
    const state0 = await this.ws.state();
    const hostId = this.rt.recordOf(caller.id)?.guest?.hostId ?? caller.id;
    const host = state0.sessions.find((s) => s.id === hostId);
    const hostFolder = host?.folderId ?? null;
    for (const t of tasks) {
      const matched = projectId ? projects.filter(project => project.id === projectId) : null;
      const found = await (matched ? Promise.resolve(matchProject(t.project, matched, t.folder)) : this.matchOrClone(t.project ?? '', t.folder)).catch((error: unknown) => {
        if (error instanceof Refused) return { error: error.message };
        throw error;
      });
      const brief = (t.brief ?? '').trim();
      if ('error' in found) problems.push(found.error);
      else if (!brief) problems.push(`The brief for ${found.project.name} is empty.`);
      else {
        try {
          const runner = this.runnerFor(caller, t, who, canChooseModel, book, t.role ? await this.placeOf(found.project, t.factory) : NO_PLACE);
          // A factory's foreman reads only: what its runs' stages make goes in worktrees of their own, never as its guests.
          const hasWorktree = host !== undefined && host.purpose !== 'foreman' && host.worktreePath !== null && !host.worktreeDiscarded;
          const sameProject = host !== undefined && found.project.id === host.startedIn && (found.folder?.id ?? null) === hostFolder;
          const own = this.ownAsked(t, { role: runner.role, sameProject, project: found.project.name, plainFolder: !!found.folder && !found.folder.isGit, worktree: hasWorktree });
          const here = !own && runner.role !== null && hasWorktree && sameProject;
          out.push({ project: found.project, folder: found.folder, brief, completion: t.completion, ...runner, hosted: here ? { guest: guestFor(host!.id, runner.role!), host: host! } : null, ...(own ? { own: true as const } : {}) });
        } catch (error) {
          problems.push((error as Error).message);
        }
      }
    }
    if (problems.length) throw new Refused(problems.join(' '));
    // `delegate` queues a writer that cannot start now (`queuePlan`); every other caller is refused.
    const writer = oneWriter ? writerRefusal(this.writerIn(hostId, state0.sessions), out.filter((t) => t.hosted?.guest.writes).length) : null;
    if (writer) throw new Refused(writer);
    const sessions = (await this.ws.state()).sessions;
    for (const t of out) if (t.folder) this.rt.checkPlainFolderFree(t.project, t.folder, sessions);
    const plain = out.flatMap((t) => (t.folder && !t.folder.isGit ? [t.folder.id] : []));
    if (new Set(plain).size !== plain.length) throw new Refused('Two tasks target the same plain (non-git) folder, which allows one editing session at a time. Combine them into one task.');
    return out;
  }

  /**
   * Which of a `delegate` call's tasks start now and which wait in the caller's Scope of Work (shared/scope-of-work.ts):
   * a writing part in the shared worktree waits while another holds the writing turn, or another is already queued
   * there (order is kept), or the design gate holds Build back; a part in a worktree of its own waits only on the
   * design gate. Two writers in one call: the first starts, the next waits behind it. `queueable` false (a followup's
   * item): nothing is queued and the old refusals stand. `fromQueue`: the part starting now is not behind itself.
   */
  private async queuePlan(callerId: string, resolved: Awaited<ReturnType<Delegation['resolveTasks']>>, titles: readonly (string | null)[], buildHold: { title: string; refusal: string } | null, queueable: boolean, fromQueue?: QueuedPart): Promise<{ queue: { index: number; title: string; behind: string; design: string | null }[] }> {
    const hostId = this.rt.recordOf(callerId)?.guest?.hostId ?? callerId;
    const state = await this.ws.state();
    const writer = this.writerIn(hostId, state.sessions);
    const waiting = fromQueue ? [] : (await this.ws.scopes.scope(callerId)).queued.filter((p) => p.worktree !== 'own');
    let after: string | null = waiting.at(-1)?.title ?? null;
    let turnTaken = writer !== null;
    const queue: { index: number; title: string; behind: string; design: string | null }[] = [];
    resolved.forEach((t, index) => {
      const title = titles[index] ?? titleFrom(t.brief);
      const held = buildHold !== null && t.role !== null && partKind(t.role) === 'build';
      const ownProject = !!t.hosted || !!t.own;
      if (held && (!queueable || !ownProject)) throw new Refused(buildHold.refusal);
      if (!queueable) {
        const busy = t.hosted?.guest.writes ? writerRefusal(writer, resolved.filter((r) => r.hosted?.guest.writes).length) : null;
        if (busy) throw new Refused(busy);
        return;
      }
      const design = held ? buildHold.title : null;
      if (t.own) {
        if (design) queue.push({ index, title, behind: behindText({ design }), design });
        return;
      }
      if (!t.hosted?.guest.writes) return;
      if (design || turnTaken || after) {
        queue.push({ index, title, behind: behindText({ after: after ?? writer?.title ?? null, design: design ?? undefined }), design });
        after = title;
        return;
      }
      turnTaken = true;
    });
    return { queue };
  }

  /**
   * Starts one queued part of `orchestratorId`'s Scope of Work through `delegate`'s own start, every check run again
   * now (scope-of-work/queue.ts calls it, only on the computer the orchestrator runs on). Started; still waiting (what
   * it waits for, unchanged otherwise); or refused with the reason, which the part's row then says.
   */
  async startQueued(orchestratorId: string, part: QueuedPart): Promise<{ started: string } | { waiting: string } | { refused: string }> {
    const task: DelegateTask = { project: part.project, brief: part.brief, role: part.role, title: part.title, ...(part.folder ? { folder: part.folder } : {}), ...(part.worktree ? { worktree: part.worktree } : {}), ...(part.completion ? { completion: part.completion } : {}), ...(part.model ? { model: part.model } : {}), ...(part.effort ? { effort: part.effort } : {}) };
    try {
      const result = await this.delegate(orchestratorId, [task], {}, undefined, part);
      if (result.isError) return { refused: result.text.replace(/\s*\[.*$/s, '') || 'It did not start.' };
      this.rt.notice(orchestratorId, startedLine(part.title), 'info');
      return { started: part.id };
    } catch (error) {
      if (error instanceof StillWaiting) return { waiting: error.message };
      if (error instanceof Refused) return { refused: error.message };
      throw error;
    }
  }

  /** The orchestrator's scope_of_work tool: read its scope, reorder or remove its queued parts, set the out-of-scope lines. */
  private async scopeOfWork(callerId: string, a: { action?: string; part?: string; parts?: string[]; by?: number; lines?: string[] }): Promise<ToolResult> {
    const action = a.action ?? 'read';
    const scopes = this.ws.scopes;
    if (action === 'move') {
      if (!a.part || (a.by !== -1 && a.by !== 1)) throw new Refused('move needs part (a queued part\'s id) and by: -1 for earlier, 1 for later.');
      await scopes.move(callerId, a.part, a.by);
    } else if (action === 'remove') {
      const ids = a.parts ?? (a.part ? [a.part] : []);
      if (ids.length === 0) throw new Refused('remove needs part or parts: the ids of queued parts.');
      await scopes.remove(callerId, ids);
    } else if (action === 'out_of_scope') {
      await scopes.outOfScope(callerId, a.lines ?? []);
    } else if (action !== 'read') {
      throw new Refused(`action is one of ${SCOPE_ACTIONS.join(', ')}; "${action}" is none of them.`);
    }
    // The view, not this computer's state alone: a part on another computer is listed with where it stands.
    const state = await this.ws.view();
    return { text: scopeText(scopeView(callerId, await scopes.scope(callerId), { sessions: state.sessions, links: state.links })) };
  }

  /**
   * session_status: the caller's sessions over the account (`statusScope`: everything under it by a link and every
   * session of a workstream it leads, on any computer; Matt, 2026-12-20). A session here is read here (`statusHere`);
   * one another computer runs, from its head in the view and this computer's record of a child it started there.
   */
  private async sessionStatus(callerId: string, id?: string): Promise<ToolResult> {
    const [view, { links, workstreams }] = await Promise.all([this.ws.view(), this.away.relations()]);
    const mine = statusScope(callerId, links, workstreams);
    if (id !== undefined && !mine.includes(id)) {
      const known = id === callerId || view.sessions.some((s) => s.id === id) || view.archived.sessions.some((s) => s.id === id);
      throw new Refused(known ? notYourStatus(id) : unknownSession(id));
    }
    const wanted = id !== undefined ? [id] : mine;
    if (wanted.length === 0) return { text: 'You have not started any sessions.' };
    const here = new Map((await this.statusHere({ sessionIds: wanted })).map((r) => [r.id, r]));
    // Together: each row of another computer's session waits at most a few seconds for that computer (`statusRow`).
    const rows = (await Promise.all(wanted.map((sid) => here.get(sid) ?? this.away.statusRow(sid)))).filter((row): row is StatusRow => row !== null);
    return { text: JSON.stringify(rows) };
  }

  /** Where a session this computer does not hold runs, as this computer knows it (delegate-elsewhere/ `whereRuns`). */
  whereRuns(id: string): ReturnType<ElsewhereDelegation['whereRuns']> {
    return this.away.whereRuns(id);
  }

  /**
   * The account's sessions and the links between them, for a tool that decides scope on the account and not on this
   * computer alone (agent_learn): the view's, with the children this computer started on other computers.
   */
  async accountSessions(): Promise<{ sessions: readonly Session[]; links: readonly Link[] }> {
    const [view, { links }] = await Promise.all([this.ws.view(), this.away.relations()]);
    return { sessions: view.sessions, links };
  }

  /**
   * The `session_status` rows of the sessions among `sessionIds` that this computer runs, with what only it knows (the
   * files changed, its last message); any other id is left out, never looked for elsewhere. The holder's side of a
   * status asked from another computer of the account.
   */
  async statusHere(args: { sessionIds: readonly string[] }): Promise<StatusRow[]> {
    const state = await this.ws.state();
    return args.sessionIds.flatMap((sid) => {
      const s = state.sessions.find((x) => x.id === sid);
      if (!s) return [];
      const files = this.rt.recordOf(sid)?.files.length;
      return [{ id: s.id, title: s.title, project: state.projects.find((p) => p.id === (s.landedIn ?? s.startedIn))?.name ?? null, agent: s.agent, state: s.state, note: s.note, filesChanged: files ?? null, lastMessage: reportOf(this.rt.lastAgentText(sid)) }];
    });
  }

  /** The workstream a session is in, archived or not. */
  /**
   * wait_for: the caller waits on another session of its workstream (or, with `clear`, stops). It
   * records the wait and returns; the caller hears through `onChildState` when the target finishes.
   */
  private async waitFor(callerId: string, a: { session?: string; reason?: string; clear?: boolean }): Promise<ToolResult> {
    const targetId = a.session?.trim();
    if (!targetId) throw new Refused('Name the session to wait on: session is its id (session_status, or the workstream Kestrel told you about, lists them).');
    if (a.clear) {
      if (!(await this.ws.dropWait(callerId, targetId)) && !(await this.away.clearWait(callerId, targetId))) throw new Refused(`You are not waiting on ${targetId}, so there is nothing to clear. Only the session that declared a wait can clear it, and it ends by itself when that session finishes.`);
      return { text: `You are no longer waiting on ${targetId}.` };
    }
    const away = await this.away.whereRuns(targetId);
    if (away) return this.waitThere(callerId, away, a.reason ?? '');
    const state = await this.ws.state();
    const workstreams = [...state.workstreams, ...state.archivedWorkstreams];
    const check = checkWait({ waiterId: callerId, targetId, reason: a.reason ?? '', workstreams, sessions: state.sessions, waits: await this.ws.listWaits() });
    if (!check.ok) throw new Refused(check.finished ? `${check.reason} Its last message: ${(await this.lastReport(targetId)) || '(none)'}` : check.reason);
    await this.ws.putWait({ workstreamId: check.workstreamId, waiterId: callerId, targetId, reason: check.reason });
    const title = state.sessions.find((s) => s.id === targetId)?.title ?? targetId;
    return { text: `Recorded: you are waiting on “${title}” (${targetId}) for ${check.reason}. The user sees it on the workstream page. You will be told when it finishes, with its last message. Do not poll: end your turn now, or carry on with what you can do without it.` };
  }

  /** `wait_for` on a session on another computer: the same check, over the view (its workstreams and heads), then recorded on both. */
  private async waitThere(callerId: string, target: { id: string; title: string; machine: Machine }, reason: string): Promise<ToolResult> {
    const [caller, view, record] = await Promise.all([this.session(callerId), this.ws.view(), this.ws.elsewhere()]);
    const workstreams = [...view.workstreams, ...view.archivedWorkstreams];
    const check = checkWait({ waiterId: callerId, targetId: target.id, reason, workstreams, sessions: view.sessions, waits: [...(await this.ws.listWaits()), ...waitsElsewhere(record)] });
    if (!check.ok) throw new Refused(check.reason);
    await this.away.wait(caller, target, check.reason, check.workstreamId, lastRemoval(workstreams.find((w) => w.id === check.workstreamId)));
    return { text: `Recorded: you are waiting on “${target.title}” (${target.id}) on ${target.machine.name} for ${check.reason}. The user sees it on the workstream page. You will be told when it finishes, with its last message. Do not poll: end your turn now, or carry on with what you can do without it.` };
  }

  /**
   * A session taken out of a workstream held here (`Workspace.removeFromWorkstream`), and the computers its waits listen on
   * told, in the background: one that is away must not hold up the removal.
   */
  async removeFromWorkstream(id: string, sessionId: string): Promise<{ index: number }> {
    const { index, ended } = await this.ws.removeFromWorkstream(id, sessionId);
    this.tellEnded(ended);
    return { index };
  }

  /** Another computer's records were read: the waits declared here that a removal there ended (`Workspace.endWaitsTakenOut`). */
  async endWaitsTakenOut(): Promise<void> {
    this.tellEnded(await this.ws.endWaitsTakenOut());
  }

  private tellEnded(ended: readonly ExpectElsewhere[]): void {
    for (const wait of ended) this.endingWaits.track(this.away.waitEnded(wait), 'could not end a wait on another computer');
  }

  /**
   * The user sent a new message in a session (`Workspace.resumeWorkstreamOf`). A complete workstream held on another
   * computer is made active there, in the background: a computer that is away must not hold up the message. `say` puts a
   * line in the session, once what it says is so.
   */
  async resumeWorkstreamOf(sessionId: string, say: (text: string, level: 'info' | 'warning') => void): Promise<void> {
    const view = await this.ws.view();
    const drawn = workstreamOf([...view.workstreams, ...view.archivedWorkstreams], sessionId);
    const restored = await this.ws.resumeWorkstreamOf(sessionId);
    if (!drawn?.heldOn || !isComplete(drawn)) {
      if (restored) say(RESTORED_NOTICE, 'info');
      return;
    }
    const reopen = async () => {
      const answer = await this.rt.held.attempt('workstream.setStatus', { workstreamId: drawn.id, status: 'active' });
      if (!answer.ok) say(stillCompleteNotice(drawn.name, restored, answer.reason), 'warning');
      else if (restored) say(RESTORED_NOTICE, 'info');
    };
    this.reopening.track(reopen(), 'could not make a workstream on another computer active again');
  }

  /**
   * The lead says the whole task is finished. The status change is the menu's Mark complete
   * (`setWorkstreamStatus`); who may call it, and when, is `completeRefusal`. Nothing is archived,
   * moved or stopped.
   */
  private async completeWorkstream(callerId: string): Promise<ToolResult> {
    // The workstream and its sessions both as the account draws them: a part on another computer still working, or what
    // that part started there, holds it open too (Matt, 2026-12-20).
    const view = await this.ws.view();
    const workstream = workstreamOf([...view.workstreams, ...view.archivedWorkstreams], callerId);
    const refusal = completeRefusal(workstream, callerId, view.sessions);
    if (refusal !== null || !workstream) throw new Refused(refusal ?? 'This session is not in a workstream.');
    if (isComplete(workstream)) return { text: ALREADY_COMPLETE(workstream.name) };
    const result = await this.rt.suggestions.act(callerId, { kind: 'complete-workstream', id: workstream.id, name: workstream.name });
    return { text: result.line ?? ALREADY_COMPLETE(workstream.name) };
  }

  /** Plan the entire selection before asking. Never expand a confirmed subtree at execution time. */
  private async archiveSession(callerId: string, a: Parameters<KestrelToolHost['archiveSession']>[0]): Promise<ToolResult> {
    const caller = await this.session(callerId);
    const reason = (a.reason ?? '').trim().slice(0, ARCHIVE_REASON_MAX);
    if (a.sessions !== undefined && a.session !== undefined) throw new Refused('Pass session or sessions, never both.');
    const ids = [...new Set((a.sessions ?? [a.session ?? callerId]).map(id => id.trim()))];
    if (!ids.length || ids.includes('')) throw new Refused('Provide at least one nonempty session ID.');
    if (a.sessions && ids.includes(callerId)) throw new Refused('Archive this session separately when its turn ends.');

    const state = await this.ws.state();
    const plans: ArchiveTarget[] = [];
    for (const id of ids) {
      if (state.archived.sessions.some(s => s.id === id)) throw new Refused(ALREADY_ARCHIVED);
      const local = state.sessions.find(s => s.id === id);
      if (local) {
        const plan = await this.ws.archivePlan(id, { refuse: false });
        const along = plan.ids.filter(each => each !== id);
        const scope = archiveScope(callerId, id, plan.links, [...state.workstreams, ...state.archivedWorkstreams], along);
        plans.push({ id, title: local.title, createdAt: local.createdAt, machine: null, scope, along, under: along.map(each => plan.titles.get(each) ?? each) });
      } else {
        const away = await this.away.whereRuns(id);
        if (!away) throw new Refused(unknownSession(id));
        if (!(await archivesOnAccount(this.ws, id))) throw new Refused(notOnAccount(away.title, away.machine.name));
        const view = await this.ws.view();
        if (view.archived.sessions.some(s => s.id === id)) throw new Refused(ALREADY_ARCHIVED);
        const titles = new Map(view.sessions.map(s => [s.id, s.title]));
        const along = subtreeIds(id, view.links).filter(each => each !== id && titles.has(each));
        const { links, workstreams } = await this.away.relations();
        const scope = archiveScope(callerId, id, links, workstreams, along);
        plans.push({ id, title: away.title, createdAt: view.sessions.find(s => s.id === id)?.createdAt, machine: away.machine.name, scope, along, under: along.map(each => titles.get(each) ?? each) });
      }
    }
    const included = new Set(plans.flatMap(plan => plan.along));
    if (included.has(callerId)) throw new Refused('That archive would include this session. Archive it separately.');
    const roots = plans.filter(plan => !included.has(plan.id));
    const first = roots[0];
    if (!first) throw new Refused('No independent session could be archived. Check the selection.');
    if (first.scope === 'self') {
      this.setAfterTurn(callerId, { archive: { reason } });
      return { text: selfArchiveLater };
    }
    if (roots.some(plan => plan.scope === 'ask')) {
      const ask = roots.length === 1
        ? archiveSessionAsk(first.title, reason, first.under)
        : archiveBatchAsk(roots, reason);
      if (!(await this.approve(caller, 'archive_session', ask.title, [ask.detail], 'Archive', true))) {
        return { text: roots.length === 1 ? ARCHIVE_DECLINED : 'The user declined the batch. Nothing was archived.' };
      }
    }
    const results = [];
    let failed = false;
    for (const plan of roots) {
      try {
        await this.archiveNow(callerId, plan, reason, plan.along);
        if (roots.length === 1) return { text: plan.machine ? archivedOnAccountTold(plan.title, plan.id, plan.machine) : archivedTold(plan.title, plan.id) };
        results.push(`Archived “${plan.title}” (${plan.id})${plan.machine ? ' on the account for ' + plan.machine : ''}.`);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        if (roots.length === 1) throw new Refused(`${error.message} ${NOT_STOPPED}`);
        failed = true;
        results.push(`Could not archive “${plan.title}” (${plan.id}). ${error.message}`);
      }
    }
    results.push('Every archive has Undo. Nothing was stopped or deleted.');
    return { text: results.join('\n'), ...(failed ? { isError: true } : {}) };
  }

  /** Archive `target` through the user's one archive, leaving the line with Undo in `whereId`'s conversation. Throws `Refused` with the archive's own reason. */
  private async archiveNow(whereId: string, target: Pick<Session, 'id' | 'title'>, reason: string, along?: readonly string[], replacement?: string): Promise<void> {
    await this.rt.suggestions.act(whereId, { kind: ARCHIVE_SESSION_KIND, target: target.id, title: target.title, reason, ...(replacement ? { replacement } : {}), ...(along ? { along: [...along] } : {}) });
  }

  /**
   * stop_session (Matt, 2026-11-29: "in the event that a user likes to interact with an orchestrator like I do, it's
   * nice to be able to do everything there"): stop a session's running turn as the user's Stop does. Its own sessions
   * only, by the rule `archive_session` uses (`archiveScope`: those it started, those of a workstream it leads); any
   * other is refused, with no card. Across computers, the `session.stop` the window sends. Nothing under it is stopped.
   */
  private async stopSession(callerId: string, a: { session?: string; reason?: string }): Promise<ToolResult> {
    const caller = await this.session(callerId);
    const targetId = (a.session ?? '').trim();
    if (!targetId) throw new Refused('Name the session to stop: session is its id (session_status lists the sessions you started).');
    const reason = (a.reason ?? '').trim();
    const away = await this.away.whereRuns(targetId);
    const target = away ?? (await this.ws.state()).sessions.find((s) => s.id === targetId);
    if (!target) throw new Refused(unknownSession(targetId));
    const { links, workstreams } = await this.away.relations();
    const scope = archiveScope(callerId, targetId, links, workstreams);
    // Running is the other computer's to say: its own Stop refuses when nothing runs.
    const refusal = stopRefusal({ reason, scope, title: target.title, running: away ? true : this.rt.isRunning(targetId) });
    if (refusal) throw new Refused(refusal);
    if (away) await this.away.stop(caller, away, reason);
    else await this.stopFor(targetId, { sessionId: callerId, title: caller.title }, reason);
    return { text: stoppedTold(target.title, target.id, away?.machine.name ?? null) };
  }

  /**
   * A session stopped by another session (`stop_session`, here or from another computer): the user's Stop, with a line
   * in its conversation saying who and why, and its report to whoever it tells saying it was stopped (`onStopped`).
   */
  async stopFor(sessionId: string, by: { sessionId: string; title: string; device?: string }, reason: string): Promise<void> {
    const target = await this.session(sessionId);
    if (!this.rt.isRunning(sessionId)) throw new Refused(`"${target.title}" is not running a turn, so there is nothing to stop.`);
    this.stoppedBy.set(sessionId, { sessionId: by.sessionId, title: by.title, reason });
    this.rt.notice(sessionId, stoppedLine(by.title, reason), 'warning');
    await this.rt.stop(sessionId);
  }

  /**
   * A turn was stopped (runtime/events.ts). Stopped by the user, nobody is told, as before; stopped by a session
   * (`stop_session`), whoever the turn was news for hears that it was stopped, by whom and why, but not the stopper.
   */
  async onStopped(id: string, timeout?: string): Promise<void> {
    // A review it was a step of (its reviewer, or its author answering) ends there: nobody is left to carry it on.
    await this.reviewCutShort(id, 'stopped');
    const by = this.stoppedBy.get(id) ?? (timeout ? { sessionId: id, title: 'Kestrel', reason: timeout } : null);
    if (!by) return;
    this.stoppedBy.delete(id);
    const state0 = await this.ws.state();
    const child = state0.sessions.find((s) => s.id === id);
    if (child) await this.tell(child, 'done', '', state0, by);
  }

  // ---- hearing back ----------------------------------------------------------------------

  /** The user wrote to a session: reset its allowance for work requests and notes. */
  onUserMessage(id: string): void {
    for (const key of [...this.askCount.keys()]) if (key.startsWith(`${id}>`)) this.askCount.delete(key);
  }

  /** A session is running again (the user replied or answered): its next state change is news. */
  onSessionRunning(id: string): void {
    this.told.delete(id);
    // A workflow's stage waiting on the user: its answer is this turn, and the workflow runs again.
    this.rt.workflowRunner?.turnStarted(id);
  }

  /** Awaited before a turn's prompt reaches the agent: a reviewer's round is of the checkout as it is now (pull-requests/reviewed-commit.ts). */
  async beforePrompt(id: string): Promise<void> {
    const guest = this.rt.recordOf(id)?.guest;
    if (!guest || partKind(guest) !== 'review') return;
    const review = this.rt.recordOf(guest.hostId)?.review;
    // The first round's review is recorded only once its reviewer has started.
    const round = review?.reviewerId === id ? review.round : 1;
    await this.reviewedCommits.start(id, round, await this.worktreeOf(guest.hostId));
  }

  private async worktreeOf(id: string): Promise<string | null | undefined> {
    return (await this.ws.state()).sessions.find((s) => s.id === id)?.worktreePath;
  }

  /** What the note says when a session finishes a turn. */
  async doneNote(id: string, stopped: boolean): Promise<string> {
    if (stopped) return 'Stopped';
    // A verify report with a failure is news the user is told of (`notificationsOf`).
    const handed = this.rt.verifies.pendingFailures(id);
    const failed = handed ? verifyFailedNote({ claims: handed }) : null;
    if (failed) return failed;
    const handedOff = (await this.ws.state()).links.some((l) => l.parentId === id && l.kind === 'handoff');
    return handedOff ? 'Handed off' : 'Finished · waiting for your next message';
  }

  /**
   * A session finished a turn, failed or needs the user: tell whoever this turn is news for, once
   * each (`turnReports`): who asked for it (`ask_session`), its delegate parent (once per state
   * change, and not for a turn the user started there, `parentHears`), and whoever waited on it
   * (`wait_for`, only once it has finished). An idle session told is woken; a busy one hears it with its next turn.
   * While a review of the session's own work is under way its turns are steps of the review: its parent and waiters
   * hear once, when the review is over (`reviewPhase`, `reviewOver`).
   */
  async onChildState(childId: string, state: Extract<SessionState, 'done' | 'attention'>, detail: string): Promise<void> {
    const state0 = await this.ws.state();
    const child = state0.sessions.find((s) => s.id === childId);
    if (!child) return;
    // A stage of a workflow's workflow: its runner takes the turn from here (workflows/runner.ts), and the lead hears how
    // the workflow ends, not each stage. A turn waiting on the user is theirs, as any other's.
    const failed = state === 'attention' && detail.startsWith(FAILED) ? detail.slice(FAILED.length) : null;
    // A stage that built what a verify stage's failed claims were sent back to: the verifier tries again (its next round).
    if (state === 'done' && this.rt.workflowRunner?.isStage(childId) && (await this.rt.verifies.authorEnded(child).catch(() => false))) return;
    // A factory's foreman: its turn is a step of routing what arrived (factories/foreman.ts), never news for anyone.
    if ((state === 'done' || failed !== null) && this.rt.foreman?.turnEnded(childId, failed)) return;
    // A session drafting a factory: its turn's end makes its draft ready to review, or says there is none (factories/drafts.ts).
    if (state === 'done' || failed !== null) this.rt.factoryDrafts?.turnEnded(childId, failed);
    if ((state === 'done' || failed !== null) && this.rt.workflowRunner?.turnEnded(childId, failed)) return;
    // A card of a stage's own waits on the user mid-turn: its workflow waits on the user too, its time not counted.
    if (state === 'attention' && this.rt.workflowRunner?.isStage(childId)) return this.rt.workflowRunner.askingNow(childId, detail);
    // Read before the step below moves the review on: the turn that answered a round was a step of it.
    const phase = this.reviewPhaseOf(childId, state0);
    // A review is run by Kestrel: its reviewer's finish, and its author's answer, are steps of it (below).
    if (await this.reviewStep(child, state)) return;
    // A verify part waited for this turn (its failed claims were sent here): it tries again, and the turn is a step of it.
    if (state === 'done' && (await this.rt.verifies.authorEnded(child).catch((error: unknown) => (console.error('[kestrel] could not try the claims again', childId, error), false)))) return;
    // What the user approved for after this turn: the session moves into a project, or is archived.
    if (state === 'done' && (await this.finishTurn(child))) return;
    if (state === 'done') await this.offerMove(child).catch(() => undefined);
    // A role's part that cannot go on where it is goes to the role's next choice, when there is one.
    const passed = state === 'attention' && detail.startsWith(FAILED) ? await this.passOn(child, detail.slice(FAILED.length), state0) : null;
    if (passed === true) return;
    // A failed turn that was a step of a review (its reviewer's, or its author's answer) ends that review there.
    if (state === 'attention' && detail.startsWith(FAILED)) await this.reviewCutShort(childId, 'failed');
    return this.tell(child, state, passed ? `${detail}. ${passed}` : detail, state0, undefined, phase);
  }

  /**
   * Tell whoever a session's turn is news for (`onChildState`). `phase`: where a review of its own work stood when
   * the turn ended. Under way, only who asked for the turn hears; over, its parent and waiters hear how the review
   * ended with it, once (`reviewOverReports`). `turn`: false when no turn ended (`reviewOver` from an idle session).
   */
  private async tell(child: Session, state: 'done' | 'attention', detail: string, state0: Awaited<ReturnType<Workspace['state']>>, stopped?: StoppedBy, phase: ReviewPhase = 'none', turn = true): Promise<void> {
    const childId = child.id;
    // Stopped by another session: said as that, whatever a review of its work was doing.
    const inReview = !stopped && phase === 'under-way';
    const over = !stopped && phase === 'over' && state === 'done';
    // A verify part's turn: its report goes on its card; with none, it is asked once to hand one over and nobody hears yet.
    const verified = state === 'done' && !stopped && turn && !over ? await this.rt.verifies.turnEnded(child).catch((error: unknown) => (console.error('[kestrel] could not raise the verify card', childId, error), null)) : null;
    if (verified === 'asked') return;
    // A part Kestrel started to try a Build part's work (`tryFirst`) reports through its card, not as a turn; one that
    // failed, or handed over no report when asked, lets the Build part's report go up saying it was not tried.
    const holding = await this.heldBy(childId);
    if (holding && verified) return;
    if (holding && !stopped) return this.releaseBuild(holding.buildId, notTriedLine(holding.agent, state === 'done' ? 'it handed over no report.' : `its turn ended: ${detail}.`));
    // A Build part's finished work is tried first when the user asked for that (Settings → Factories): its report waits.
    const trying = state === 'done' && !stopped && turn && !over && !verified && !this.releasing.delete(childId) ? await this.tryFirst(child, detail, state0).catch((error: unknown) => (console.error('[kestrel] could not start trying the work', childId, error), null)) : null;
    if (trying === 'held') return;
    const rec = this.rt.recordOf(childId);
    const triedLine = rec?.tryFirst?.line ?? null;
    if (triedLine) this.setTryFirst(childId, { line: null });
    // A part in a worktree of its own: its head is kept, and its report names the branch and commit to merge (shared/own-worktree.ts).
    const ownLine = turn && child.ownWorktree ? await this.parts.turnEnded(child).catch((error: unknown) => (console.error('[kestrel] could not read the part\'s branch', childId, error), null)) : null;
    const recordAskers = new Set(rec?.recordAskers);
    const askers = turn ? await this.rt.takeAskers(child) : [];
    // The requests done in this turn, by who asked: the report to each names its own, and settles those and no other.
    const done = turn ? (rec?.asks ?? []) : [];
    if (turn && rec) rec.asks = [];
    const settledFor = (who: string): string[] => done.filter((x) => x.who === who).map((x) => x.id);
    // Waits from sessions on other computers end as this computer's own do: when it finished.
    const waitsAway = waitsEnd({ inReview }) ? await this.away.takeWaiters(childId, over || !isOpenWork(child)) : [];
    const waits = waitsEnd({ inReview }) ? [...(await this.endWaits(child, over)), ...waitsAway] : [];
    const parent = over ? this.reviewParent(childId, state0) : this.parentToTell(childId, state, state0, inReview);
    const reasons = new Map(waits.map((w) => [w.waiterId, w.reason]));
    const answer = this.rt.lastAgentText(childId);
    const said = reportOf(answer);
    const where = state0.projects.find((p) => p.id === (child.landedIn ?? child.startedIn))?.name ?? 'no project';
    const outcome = over ? this.reviewOutcomeOf(childId) : '';
    // The session that asked for the review by naming this one hears how it ended with the rest, once (issue 140).
    const askedBy = over ? (this.rt.recordOf(childId)?.review?.askedBy ?? null) : null;
    const waiters = waits.map((w) => w.waiterId);
    const parentCompletion = rec?.parentCompletion ?? (await this.ws.elsewhere()).parents.find((p) => p.childId === childId)?.completion;
    const own = new Set(state0.sessions.map((s) => s.id));
    // A Design part's turn: what it drew goes on its card (or up with the report), and whoever it reports to is told to look (issue 145).
    const design = state === 'done' && !stopped && turn && !over ? await this.rt.designs.turnEnded(child, this.rt.recordOf(childId)?.turnByUser === true).catch((error: unknown) => (console.error('[kestrel] could not raise the design card', childId, error), null)) : null;
    const gated = design ? checksDesigns(await this.rt.whoDoesWhat.current()) : false;
    const receiptFor = over ? this.reviewReceipt(childId) : () => undefined;
    const reports = over && !turn ? reviewOverReports({ parent, waiters, askedBy }) : turnReports({ askers: askedBy ? [askedBy, ...askers] : askers, parent, waiters });
    // Each session is told once, in its most specific role: the one that delegated this work is told as an asker or a
    // waiter when it asked for the turn or waited on it. What it is owed as the one it reports to goes by who it is.
    const starter = state0.links.find((l) => l.childId === childId && l.kind === 'delegate')?.parentId ?? null;
    const waitingUp = await this.rt.designs.waitingUp(childId);
    // Who a design goes to: the session that started its designer, else the one this session reports to; never another asker.
    const drewFor = design?.result.starterId ?? waitingUp.find((d) => d.designerId === childId)?.starterId;
    const heir = [drewFor, starter].find((id) => id && id !== stopped?.sessionId && reports.some((r) => r.to === id)) ?? null;
    /** The reports for other computers, each true once it is stored here to be sent. */
    const kept: Promise<boolean>[] = [];
    /** Who gets a turn from this report: an answer held for this session is looked at when that turn ends. */
    const woken = new Set<string>();
    for (const r of reports) {
      // The session that stopped it knows: its tool said so. An answer to findings that waited on it has heard.
      if (stopped && r.to === stopped.sessionId) {
        this.heardFrom(r.to, childId, r.as, settledFor(r.to));
        continue;
      }
      const text = reportText(r.as, child, { state, detail, said, where, waitReason: reasons.get(r.to) ?? '', stopped, outcome, reviewAsked: r.to === askedBy });
      // A session on another computer hears the same words, carried there (delegate-elsewhere/reports.ts): its parent,
      // or a session there that asked this one for work or waits on it.
      // A review asked for from another computer (issue 141): its asker hears there, as `review`, by the same held reports.
      const askedFrom = r.to === askedBy ? (this.rt.recordOf(childId)?.review?.askedFrom ?? null) : null;
      const waited = waitsAway.find((x) => x.waiterId === r.to)?.to;
      const recipient = askedFrom ? { sessionId: r.to, title: askedFrom.title, machine: askedFrom.machine, as: 'review' as const } : r.as === 'waiter' && waited ? waited : await this.away.recipient(childId, r.to, r.as, own);
      // Told once, in one role: its wait ends with that report whichever role it is.
      const away = recipient && waited?.waitId ? { ...recipient, waitId: waited.waitId } : recipient;
      // Its starter, whichever role it is told in: to look at a design it drew, or that one below it is not signed off yet.
      // One on another computer is told to look there, where the screenshots arrive with this report (`reportFromElsewhere`).
      const isStarter = r.to === starter;
      const look = design && r.to === heir ? (away ? '' : lookText(design.result, design.home, gated)) : !isStarter || design ? '' : verified ? verifyLookText(verified.round, verified.home) : await this.rt.designs.unsignedFor(childId);
      const carries = r.to === heir && waitingUp.length > 0;
      const guest = rec?.guest;
      const actionable = over || look || design || carries || verified || reasons.has(r.to) || (guest?.writes && r.to === parent);
      const record = state === 'done' && !stopped && !actionable &&
        (r.as === 'asker' ? recordAskers.has(r.to) : r.as === 'parent' && parentCompletion === 'record');
      // A local writing guest hands back to its host with the worktree and routing details, a turn its host asked for too.
      const handBack = !away && r.to === parent && state === 'done' && !stopped && guest?.writes && !over ? handBackText({ title: child.title, id: child.id, ...guest, runner: await this.runnerName(child, guest) }, said, partKind(guest) === 'design' ? await this.buildRunner() : null, 'your delegate tool') : null;
      // Parts queued behind it in the shared worktree start on their own (scope-of-work/queue.ts): the host leaves them be.
      const queuedNext = handBack ? (await this.ws.scopes.scope(r.to)).queued.filter((p) => p.worktree !== 'own').map((p) => p.title) : [];
      const told = handBack && queuedNext.length ? `${handBack} ${queuedNextLine(queuedNext)}` : handBack ?? text;
      const outgoing = [told, isStarter ? triedLine : null, r.to === parent ? ownLine : null, look || null].filter(Boolean).join('\n');
      const body = r.to === parent ? bodyOf(child.title, told, answer, said) : undefined;
      if (away) {
        const hold = (carried: DesignResult[]) => this.away.reportTo(child, away, outgoing, carried, record, body, r.as === 'asker' ? settledFor(r.to) : [], receiptFor(r.to));
        kept.push((carries ? this.rt.designs.sendUp(childId, hold, DESIGN_RESULTS_MAX).finally(() => this.sayDesignsWaiting(childId)) : hold([])).then(() => true, (error: unknown) => (console.error('[kestrel] could not hold the report for the other computer', childId, error), false)));
        continue;
      }
      // What waits to go up goes on with the session told, before it is: its own next report carries it further.
      if (carries) {
        await this.rt.designs.sendUp(childId, (results) => this.rt.designs.received(results, r.to)).catch((error: unknown) => console.error('[kestrel] could not pass a design on up', childId, error));
        await this.sayDesignsWaiting(childId);
      }
      // With the report in its hands (`deliver`), an answer to review findings that waited on this session is no longer owed it.
      await this.deliver(r.to, outgoing, child.id, record, body ? reportCard(child.id, outgoing, body) : undefined, { as: r.as, asks: settledFor(r.to) }, over ? { id: receiptFor(r.to)!, again: turn } : undefined);
      if (!record) woken.add(r.to);
    }
    // Nobody who could take them heard of this turn: they wait on this session, and that is said.
    if (turn && waitingUp.length > 0 && !heir) await this.sayDesignsWaiting(childId);
    // An asker on another computer with more of its work still queued here is told of that turn too: its relation stays.
    await this.away.askersTold(childId, askers.filter((who) => !rec?.queue.items.some((m) => m.from?.sessionId === who && m.from.kind === 'work')));
    if (over) this.reviewTold(childId, kept);
    // An answer to review findings waited on this session (a part in the author's worktree, or one it gave the fix to),
    // and its author gets no turn from this one: look again now.
    for (const [hostId, key] of turn ? [...this.heldFor] : []) {
      if (!key.endsWith(`:${childId}`) || woken.has(hostId)) continue;
      await this.heldReleased(hostId).catch((error: unknown) => console.error('[kestrel] could not look again at a held review', hostId, error));
    }
  }

  private sayDesignsWaiting(sessionId: string): Promise<void> {
    return this.rt.designs.sayWaiting(sessionId).catch((error: unknown) => console.error('[kestrel] could not say that design screenshots wait', sessionId, error));
  }

  /**
   * The Build part a verify part was started to try, while its report waits; null otherwise. Read from the two stored
   * records (the verify part's `verifies`, the Build part's `tryFirst`), so a restart finds it.
   */
  private async heldBy(verifierId: string): Promise<{ buildId: string; agent: string } | null> {
    const buildId = this.rt.recordOf(verifierId)?.verifies;
    if (!buildId) return null;
    const held = (await this.buildRecord(buildId))?.tryFirst?.held;
    return held && held.verifierId === verifierId ? { buildId, agent: held.agent } : null;
  }

  /** A Build part's record, loaded from storage when it is not live (after a restart). */
  private async buildRecord(buildId: string) {
    const live = this.rt.recordOf(buildId);
    if (live) return live;
    const session = (await this.ws.state()).sessions.find((s) => s.id === buildId);
    return session ? this.rt.recordFor(session) : null;
  }

  /** Change what a Build part keeps about being tried, and store it. */
  private setTryFirst(buildId: string, change: Partial<TryFirstRecord>): void {
    const rec = this.rt.recordOf(buildId);
    if (!rec) return;
    const next = { ...(rec.tryFirst ?? NO_TRY_FIRST), ...change };
    rec.tryFirst = next.held || next.tried.length || next.line ? next : null;
    this.rt.saveRecord(buildId);
  }

  /**
   * "Try it before it is called done" (design section 5): a Build part's turn ended done. When the rule says so
   * (`tryFirstStep`), the project's verify agent is started as a read-only guest in the same worktree, given the
   * part's brief and report, and the part's report waits for its card ('held'). When it cannot run, the report goes up
   * now saying why it was not tried. Nothing for any other part.
   */
  private async tryFirst(child: Session, detail: string, state0: Awaited<ReturnType<Workspace['state']>>): Promise<'held' | null> {
    const rec = this.rt.recordOf(child.id);
    const part = rec?.guest ?? rec?.roleRun ?? null;
    if (!rec || !part || partKind(part) !== 'build') return null;
    const book = await this.rt.agentBook.inUse();
    if (!book.tryFirst) return null;
    const project = state0.projects.find((p) => p.id === child.startedIn);
    const hostId = rec.guest?.hostId ?? child.id;
    const host = state0.sessions.find((s) => s.id === hostId);
    if (!project || !host) return null;
    const place = await this.placeOf(project, rec.roleRun?.factory ?? child.ranBy?.factory ?? null);
    const agent = book.roles.filter((r) => r.kind === 'verify').map((r) => whoDoes(r.id, place.keys, place.factory, book.agents, place.localProject)).find((a) => a !== null) ?? null;
    if (!agent && !this.rt.agentBook.switch.on) return null;
    const runners = agent ? agentRunners(agent, (await this.rt.whoDoesWhat.current()).presets) : [];
    const available = this.rt.availableAgents();
    const first = runners[0];
    const cannotRun = !agent ? null : !first ? `none of the presets it names exists here.` : runners.some((p) => available.includes(p.agent)) ? null : `${AGENT_LABEL[first.agent]} is not connected.`;
    const path = host.worktreePath && !host.worktreeDiscarded ? host.worktreePath : null;
    const state = path ? await worktreeState(path).catch(() => null) : null;
    const step = tryFirstStep({
      on: true, kind: 'build', done: true, changed: rec.wroteAt !== null, state, tried: rec.tryFirst?.tried ?? [],
      verifier: agent ? { id: agent.id, name: agent.def.name, role: agent.def.role, run: agent.def.run } : null,
      cannotRun, noBrowser: this.rt.browserRefusal(), noSimulator: this.rt.noWindow.simulator,
    });
    if (step.type === 'none') return null;
    if (step.state) this.setTryFirst(child.id, { tried: [...(rec.tryFirst?.tried ?? []), step.state] });
    if (step.type === 'not-tried') {
      this.setTryFirst(child.id, { line: notTriedLine(agent?.def.name ?? 'the verify agent', step.reason) });
      return null;
    }
    const folder = project.folders.find((f) => f.id === host.folderId);
    const brief = verifyBrief(rec.roleRun?.brief ?? '', reportOf(this.rt.lastAgentText(child.id)));
    try {
      const resolved = await this.resolveTasks(child, [{ project: project.name, ...(folder ? { folder: folder.path } : {}), brief, role: step.agent.role }], false, project.id);
      const started = await this.startHere(child.id, child, resolved, [`Try: ${child.title}`], {}, { messages: [], left: 0 }, null);
      const result = started.report[0] as { id: string; started: boolean; error?: string };
      if (!result.started) throw new Refused(result.error ?? 'it could not start.');
      // Its report is about the Build part's work: failed claims go to it, and it is counted against it.
      const verifier = this.rt.recordOf(result.id);
      if (verifier) {
        verifier.verifies = child.id;
        this.rt.saveRecord(result.id);
      }
      this.setTryFirst(child.id, { held: { verifierId: result.id, agent: step.agent.name, detail } });
      this.rt.notice(child.id, `${step.agent.name} is trying this work before it is reported as done, in this worktree, without changing it.`, 'info');
      return 'held';
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      this.setTryFirst(child.id, { line: notTriedLine(step.agent.name, error.message) });
      return null;
    }
  }

  /** A held Build part's report goes up now, saying how trying it ended. */
  private async releaseBuild(buildId: string, line: string): Promise<void> {
    const held = (await this.buildRecord(buildId))?.tryFirst?.held;
    const state0 = await this.ws.state();
    const build = state0.sessions.find((s) => s.id === buildId);
    if (!held || !build) return;
    this.setTryFirst(buildId, { held: null, line });
    this.releasing.add(buildId);
    await this.tell(build, 'done', held.detail, state0);
  }

  /** A verify card was accepted or declined (verify-reports.ts): a Build part waiting for it reports, saying how it ended. */
  async verifyEnded(report: VerifyReport, how: VerifyEnd): Promise<void> {
    const held = (await this.buildRecord(report.authorId))?.tryFirst?.held;
    if (!held || held.verifierId !== report.verifierId) return;
    await this.releaseBuild(report.authorId, triedLine(report, how));
  }

  /**
   * Where the review of `sessionId`'s own work stands for those who hear of its turns (`reviewPhase`). A review
   * whose reviewer is no longer at work (stopped, failed, gone) strands nobody: it reads as none.
   */
  private reviewPhaseOf(sessionId: string, state0: Awaited<ReturnType<Workspace['state']>>): ReviewPhase {
    // Agreed and about to start (it waited for this very turn to end, say): the turn is already a step of it. Its
    // report is owed once it starts, and sent as usual if it does not (`reviewDidNotStart`).
    if (this.rt.reviewAgreed(sessionId)) return 'under-way';
    const rec = this.rt.recordOf(sessionId);
    const review = rec?.review;
    if (!rec || !review) return 'none';
    const reviewer = state0.sessions.find((s) => s.id === review.reviewerId);
    const atWork = reviewer?.state === 'running' || (reviewer?.state === 'attention' && (this.rt.recordOf(reviewer.id)?.pendingInput.size ?? 0) > 0);
    const phase = reviewPhase(review, rec.messages, atWork);
    // Over, but a fix the user asked for still waits to go as the author's next turn when this one ends (its agent
    // took nothing mid-turn): that turn is a step of the review, so its parent and waiters hear once it has ended, not
    // before the author has even been given the findings. Only that message counts: anything else queued (a peer's
    // note kept for the next turn, say) starts no turn and holds nothing back.
    if (phase === 'over' && this.telling.has(sessionId)) return 'none';
    return phase === 'over' && this.fixWaits(sessionId, rec.queue) ? 'under-way' : phase;
  }

  /** Fixes asked for that were queued behind the author's running turn, by author: the queued messages' ids. */
  private readonly queuedFixes = new Map<string, Set<string>>();

  async sendReviewFix(authorId: string, text: string, ids: string[], feedback?: string, fixIds: readonly string[] = []): Promise<'sent' | 'delivered' | 'queued'> {
    const rec = this.rt.recordOf(authorId);
    const pilot = await this.ws.autopilot(authorId);
    const previous = rec?.review;
    // Asked for while an earlier fix is still being verified: it joins that verification, so the reviewer checks it
    // too and the review cannot end with it unseen. Changed in place: the answering step holds this very record.
    const joined = !!previous?.verification && previous.status !== 'done' && ids.length > 0;
    if (previous?.verification && joined) {
      const under = previous.verification;
      previous.verification = { ...under, ids: [...new Set([...under.ids, ...ids])], ...(feedback ? { feedback: [under.feedback, feedback].filter(Boolean).join('\n\n') } : {}) };
      await this.rt.saveRecordNow(authorId);
      text += `\n\n${fixReportText(previous.verification)}`;
    }
    // A PR workflow on its review step has no Autopilot yet (it starts at Watch CI): what the user asks to be fixed is
    // verified by the reviewer all the same, so the step is not over, and nothing after it starts, until it signs off.
    const flow = isWanted(pilot) || previous?.status !== 'done' ? undefined : await this.workflowReview(authorId, previous.reviewerId);
    const roundsLeft = previous && previous.round < previous.rounds;
    const verify = rec && previous?.status === 'done' && ((previous.askBeforeFixing && roundsLeft) || (isWanted(pilot) ? pilot.merge || feedback !== undefined : !!flow));
    // At the limit, a user's explicit choice on a repeat starts a new verification budget.
    // Mixed submissions also include IDs touched only by comments or answers.
    const requestedFixes = feedback === undefined ? ids : fixIds.filter(id => ids.includes(id));
    const retryAtLimit = !roundsLeft && this.lastRound(authorId)?.repeated?.some(id => requestedFixes.includes(id));
    const continuing = !retryAtLimit && isWanted(pilot) && previous?.verification && previous.verification.request === pilot.number && previous.verification.runId === pilot.runId;
    if (verify && continuing && previous.round >= previous.rounds) {
      await this.rt.autopilot?.turnOff(authorId, 'the review round limit was reached');
    } else if (verify) {
      const { pending, verdict, ...review } = previous;
      // Parts are counted for this fix only once it has been sent (below): what a turn it waits behind starts is not for it.
      this.fixParts.delete(authorId);
      this.forgetGiven(authorId);
      // Where the work stands now: an answer that moved it committed something, even one that says a fix cannot be made.
      const asked = (await this.ws.state()).sessions.find((s) => s.id === authorId);
      const base = asked?.worktreePath ? await headCommit(asked.worktreePath).catch(() => '') : '';
      rec.review = {
        ...review,
        status: 'answering',
        rounds: continuing || (review.askBeforeFixing && roundsLeft) ? review.rounds : review.round + await this.ws.reviewRounds.current(),
        verification: isWanted(pilot)
          ? { ...(pilot.runId ? { runId: pilot.runId } : {}), request: pilot.number, ids, head: '', ...(base ? { base } : {}) }
          : { ...(flow?.number !== undefined ? { request: flow.number } : {}), ids, head: '', ...(base ? { base } : {}) },
      };
      if (feedback !== undefined) {
        const session = (await this.ws.state()).sessions.find((s) => s.id === authorId);
        const head = session?.worktreePath ? await headCommit(session.worktreePath).catch(() => '') : '';
        if (!head) {
          await this.endReview(authorId, 'findings', { early: 'failed', why: 'The review worktree could not be read.' }, false);
          return 'sent';
        }
        // A workflow's draft is what the reviewer answers for: its answer is read against the commit on the request,
        // never one that is only here. Refused before anything changes, so the user can push and answer again.
        if (flow?.number !== undefined && (await this.rt.pushedRequestHead(authorId, flow.number)) !== head) {
          rec.review = previous;
          throw new Refused('The pull request does not have this session’s latest commit, so the reviewer cannot answer for it yet. Push the branch, then send your answers again.');
        }
        // The fixes asked for explicitly are kept apart: once the reviewer has read the answers, they go to the author.
        const verification = { ...rec.review.verification!, head, feedback, interpreting: true as const, ...(requestedFixes.length ? { fixIds: requestedFixes } : {}) };
        // Interpreting the decision is separate from the configured rounds for checking a fix.
        rec.review = { ...rec.review, status: 'reviewing', round: review.round + 1, rounds: rec.review.rounds + 1, verification };
        await this.rt.saveRecordNow(authorId);
        const passedOver = passedOverText(this.lastRound(authorId), ids);
        const prompt = `The user responded to your findings:\n\n${text}\n\nRead the committed tree at ${head}; changes that are not committed do not count.\n\nApply their answers and comments to your review. Hand over with post_review. Withdraw findings resolved by clarification. Mark findings needing edits open and specify the change for the author to make. If their response means a finding cannot be resolved, explain why and put FIX UNAVAILABLE on its own line in the summary.${requestedFixes.length ? `\n\nThe user asked for these findings to be fixed: ${requestedFixes.join(', ')}. Keep them open, with the change the author should make, unless their response withdraws them; Kestrel sends them to the author once you hand over.` : ''}${passedOver && `\n\n${passedOver}`}`;
        try {
          await this.askReviewer(authorId, prompt);
        } catch (error) {
          rec.review = previous;
          await this.rt.saveRecordNow(authorId);
          throw error;
        }
        const end = rec.messages.find((m) => m.id === endIdOf(previous) && m.reviewEnd?.state === 'open');
        if (end?.id) await this.rt.reviewEnds.settleCard(authorId, end.id);
        return 'sent';
      }
      await this.rt.saveRecordNow(authorId);
      text += `\n\n${fixReportText(rec.review.verification!)}`;
    }
    try {
      const reviewRun = rec?.review?.status === 'answering' ? rec.review.reviewerId : undefined;
      const outcome = await this.rt.reply(authorId, text, {}, { autopilot: true, reviewRun });
      // Queued behind the author's running turn (not held for a restart, where it is the next turn): that turn's end is not the answer, so the reviewer waits for this one.
      if ((verify || joined) && rec?.review?.status === 'answering' && outcome === 'queued' && !this.rt.heldTurns.has(authorId)) this.answerQueued.add(authorId);
      if (verify && !joined && rec?.review?.status === 'answering') {
        this.fixParts.set(authorId, new Map());
        this.forgetGiven(authorId);
      }
      this.fixSent(authorId, text, outcome);
      return outcome;
    } catch (error) {
      if (verify && rec.review?.status === 'answering') {
        rec.review = previous;
        await this.rt.saveRecordNow(authorId);
      }
      throw error;
    }
  }

  /** The PR workflow of `authorId` when it is on its review step and `reviewerId` is that step's reviewer. */
  private async workflowReview(authorId: string, reviewerId: string): Promise<PRWorkflowRecord | undefined> {
    const flow = (await this.ws.prWorkflowLists())[authorId]?.find(candidate => candidate.reviewerId === reviewerId);
    if (!flow || flow.terminal || flow.awaitingStart) return undefined;
    return workflowSteps(flow.choices, flow.existing)[flow.index] === 'review' ? flow : undefined;
  }

  /** A fix asked for (review-end.ts, finding-actions.ts) was sent to `authorId` as `text`: remembered when it had to wait in the queue. */
  fixSent(authorId: string, text: string, outcome: 'sent' | 'delivered' | 'queued'): void {
    if (outcome !== 'queued') return;
    const item = this.rt.recordOf(authorId)?.queue.items.findLast((m) => !m.fromAgent && m.text === text);
    if (item) this.queuedFixes.set(authorId, new Set([...(this.queuedFixes.get(authorId) ?? []), item.id]));
  }

  /** Whether a queued fix of `authorId` is still in its queue and will go by itself when the turn ends. Forgets those that left the queue. */
  private fixWaits(authorId: string, queue: SessionQueue): boolean {
    const ids = this.queuedFixes.get(authorId);
    if (!ids) return false;
    const waiting = queue.items.filter((m) => ids.has(m.id)).map((m) => m.id);
    if (waiting.length === 0) this.queuedFixes.delete(authorId);
    else this.queuedFixes.set(authorId, new Set(waiting));
    return waiting.length > 0 && shouldFlush(queue, 'complete');
  }

  /** How the finished review of `sessionId`'s work by `reviewerId` stands, with the findings it left (`reviewReport`); '' when the session's review is another one or none is over. */
  reviewReportOf(sessionId: string, reviewerId: string): string {
    const review = this.reviewOf(sessionId);
    const round = this.lastRound(sessionId);
    if (review?.reviewerId !== reviewerId || (round && round.reviewerId !== reviewerId)) return '';
    return reviewReport(review, round?.findings ?? []);
  }

  /** How the review of `authorId`'s work ended, in the words of its one report (`reviewOutcome`). */
  private reviewOutcomeOf(authorId: string): string {
    const review = this.rt.recordOf(authorId)?.review;
    if (!review) return '';
    // Why it ended early is on its review-end card alone.
    const problem = this.rt.recordOf(authorId)?.reviewCards[endIdOf(review)]?.reviewEnd?.problem;
    const outcome = reviewOutcome(review, this.lastRound(authorId)?.findings ?? [], problem);
    // Told while its card waits for the user (it ended early): what an earlier round found is theirs to decide first.
    return review.ended?.early && this.endCardUndecided(authorId) > 0 ? `${outcome} The user is asked about those findings; a new review can start once they have decided.` : outcome;
  }

  /**
   * The id of the one report of how this review ended, by who it is for: the same after a restart that fell between
   * telling them and storing that they were told (`recoverReviews`), so they are not told twice.
   */
  private reviewReceipt(authorId: string): (to: string) => string {
    const reviewerId = this.rt.recordOf(authorId)?.review?.reviewerId ?? '';
    return (to) => `review-over-${createHash('sha256').update(`${authorId} ${reviewerId} ${to}`).digest('hex').slice(0, 32)}`;
  }

  /** The reviews whose report is on its way to being stored for another computer, by author: told, though still owed until it is. */
  private readonly telling = new Map<string, Promise<void>>();

  /**
   * The reports of how a review ended were given. It stays owed until each for another computer is stored here to be sent
   * (`kept`: its branch may have to be pushed first), so a stop before that finds it owed. Nobody waits for that but the
   * next review, whose record takes the place of this one's. One that could not be stored stays owed.
   */
  private reviewTold(authorId: string, kept: readonly Promise<boolean>[]): void {
    const reviewerId = this.rt.recordOf(authorId)?.review?.reviewerId;
    if (!reviewerId) return;
    if (kept.length === 0) return this.reviewReported(authorId, reviewerId);
    const telling = Promise.all(kept).then((all) => {
      this.telling.delete(authorId);
      if (all.every(Boolean)) this.reviewReported(authorId, reviewerId);
    });
    this.telling.set(authorId, telling);
  }

  /** The one report of how a review ended was given or stored to be sent: nothing more is owed for it. */
  private reviewReported(authorId: string, reviewerId: string): void {
    const rec = this.rt.recordOf(authorId);
    if (!rec?.review?.reportOwed || rec.review.reviewerId !== reviewerId) return;
    const { reportOwed: _sent, ...review } = rec.review;
    rec.review = review;
    this.rt.saveRecord(authorId);
  }

  /**
   * The review of `authorId`'s work may be over (it ended, or its review-end card was closed): when it is and the
   * author is not working, its parent and waiters hear how it ended now. A working author's turn end says it.
   */
  async reviewOver(authorId: string): Promise<void> {
    this.reviewDecided(authorId);
    const state0 = await this.ws.state();
    const author = state0.sessions.find((s) => s.id === authorId);
    if (!author || author.state === 'running' || isWorking(this.rt.recordOf(authorId))) return;
    if (this.reviewPhaseOf(authorId, state0) !== 'over') return;
    await this.tell(author, 'done', '', state0, undefined, 'over', false);
  }

  /**
   * A session started for a role failed in a way that says its model cannot run now
   * (`cannotRunNow`): the part goes to the role's next choice. True when it was passed on, or the
   * user is being asked (then they hear either way); a sentence to add to the failure report when
   * there was nobody else; null when this is not such a failure.
   */
  private async passOn(child: Session, reason: string, state0: Awaited<ReturnType<Workspace['state']>>): Promise<true | string | null> {
    const run = this.rt.recordOf(child.id)?.roleRun;
    const link = state0.links.find((l) => l.childId === child.id && l.kind === 'delegate');
    if (!run || !link || !cannotRunNow(reason)) return null;
    const who = await this.rt.whoDoesWhat.current();
    const runners = await this.partRunners(who, run);
    const from = runners.find((p) => p.id === run.tried.at(-1)) ?? who.presets.find((p) => p.id === run.tried.at(-1));
    if (!from) return null;
    const to = nextRunner(runners, run.tried, this.rt.availableAgents());
    if (!to) return noFallbackLeft(run, runners);
    const why = `stopped with "${reason.slice(0, 120)}"`;
    const go = async (): Promise<void> => {
      const newId = await this.giveTo(child, link.parentId, run, from, to);
      // The scorecard's "parts on fallback" (agent-book/parts.ts): the part that could not run where it was given.
      await this.ws.agentParts.passedOn(child.id);
      this.rt.notice(link.parentId, fallbackNotice(run, from, why, to, newId === null, this.rt.modelName), 'warning');
      const parent = (await this.ws.state()).sessions.find((s) => s.id === link.parentId);
      // Queued, not sent: the parent is not woken just to be told to keep waiting.
      if (parent) await this.rt.queueNews(parent, `[Kestrel] ${fallbackTold(run, child.title, from, why, to, newId, this.rt.modelName)}`);
    };
    const failed = (error: unknown) => this.tell(child, 'attention', `${FAILED}${reason}. Kestrel could not give the part to "${to.name}": ${error instanceof Error ? error.message : String(error)}`, state0);
    const replay = inReplay();
    if (whenUnavailable(who) === 'auto' && !replay) {
      await go().catch(failed);
      return true;
    }
    // Asked where the work was handed out. Not awaited: the failed session's own events must not wait on the user.
    const { title, body } = fallbackAsk(run, from, why, to, this.rt.modelName);
    const request: InputRequest = { id: `fallback-${randomUUID()}`, kind: 'approval', tool: 'delegate', title, detail: body, options: [{ id: 'allow', label: `Use ${to.name}`, role: 'allow' }, { id: 'deny', label: 'Not now', role: 'deny' }] };
    // A step, so a restart before the answer keeps the card; taken up again by `resumeStep`.
    const asked = asStep(this.rt.steps, link.parentId, { kind: 'fallback', childId: child.id, reason }, async () => {
      // A child can resume and fail before anyone has opened its parent's conversation this run.
      const parent = state0.sessions.find((s) => s.id === link.parentId);
      if (parent && !replay) await this.rt.recordFor(parent);
      if (await this.rt.requestApproval(link.parentId, request)) await go().catch(failed);
      else await this.tell(child, 'attention', `${FAILED}${reason}. The user chose not to use "${to.name}" for it`, state0);
    });
    // Taken up after a restart, the answer is awaited, and a card that changed refuses (`Refused`).
    if (replay) await asked;
    else void asked.catch(failed);
    return true;
  }

  /**
   * Give a role's part to another preset. On the same agent the same session carries on, on the
   * new model, with its conversation and its worktree; on another agent a new session takes the
   * brief (a guest in the same worktree when the first was one). The new session's id, or null
   * when it is the same session.
   */
  private async giveTo(child: Session, parentId: string, run: RoleRun, from: ModelPreset, to: ModelPreset): Promise<string | null> {
    const rec = this.rt.recordOf(child.id);
    const tried = [...run.tried, to.id];
    if (to.agent === child.agent && rec) {
      rec.roleRun = { ...run, tried };
      await this.rt.reply(child.id, CARRY_ON, { model: to.model, effort: to.effort, fast: to.fast }, { fromAgent: true });
      return null;
    }
    const state = await this.ws.state();
    const project = state.projects.find((p) => p.id === child.startedIn);
    if (!project) throw new Refused('The session that failed has no project.');
    const folder = project.folders.find((f) => f.id === (state.sessions.find((x) => x.id === child.id)?.folderId ?? child.startedFolderId)) ?? null;
    const guest = rec?.guest ?? null;
    const host = guest ? state.sessions.find((s) => s.id === guest.hostId) : undefined;
    if (guest && !host) throw new Refused('The session whose worktree it worked in is gone.');
    const link = startLinkOf(child.id, state.links);
    const workflow = !!link && isWorkflowLink(link);
    await this.ws.checkLimits(parentId, 1, { depth: !workflow });
    const { children } = await this.delegateIn(parentId, [{ projectId: project.id, folderId: folder?.id ?? null, brief: run.brief, agent: to.agent, title: child.title, ...(guest && host ? { hostId: host.id } : {}), ...(run.agent ? { ranBy: run.agent } : {}) }], {}, workflow ? 'workflow' : 'delegate');
    const next = children[0]!;
    this.noteStarted(parentId, next.id, 'delegate');
    // The part's own snapshot of the user's words goes on with it, unchanged (shared/user-said.ts).
    const said = rec ? rec.userSaid : sanitizeUserSaid((await this.ws.storedDetail(child.id))?.userSaid);
    const prompt = [guest && host ? guestIntro(guest, host.title) : roleOpening(partKind(run)), userSaidPart(partKind(run), said), takeoverIntro(from, guest !== null, this.rt.modelName), run.brief].filter(Boolean).join('\n\n');
    const launched = await this.rt.launchChild(next, project, folder, prompt, 'delegate', to.model, await this.rt.permissionOf(parentId), { effort: to.effort, fast: to.fast }, guest && host ? { guest, host } : undefined, { ...run, tried }, null, said ? carriedOf(said, child.id, run) : null, rec?.parentCompletion);
    if (!launched.ok) throw new Refused(launched.reason);
    return next.id;
  }

  /**
   * A session started other sessions, so it leads: it moves to the Orchestrate preset from its
   * next turn when that is on its own agent, and is told once why not when it is on another (a
   * session keeps its agent). A guest or a session started for a role keeps what it was given, and
   * so does a session whose model the user picked themselves.
   */
  private async lead(callerId: string, caller: Session): Promise<void> {
    const rec = this.rt.recordOf(callerId);
    if (!rec || rec.orchestrateTold || rec.guest || rec.roleRun || rec.modelChosen) return;
    const { move, preset } = orchestrateMove(orchestratorsOf(await this.rt.whoDoesWhat.current()), { agent: caller.agent, model: rec.settings.model, effort: rec.settings.effort, fast: rec.settings.fast });
    if (!preset || move === 'none' || move === 'already') return;
    rec.orchestrateTold = true;
    if (move === 'move') this.rt.moveSettings(callerId, { model: preset.model, effort: preset.effort, fast: preset.fast });
    this.rt.notice(callerId, orchestrateNotice(preset, move, caller.agent, this.rt.modelName), 'info');
  }

  /**
   * Everyone a part's work may go to, first choice first: the runners of the agent that ran it, while the book still has
   * it; else its role's presets (by kind, `partPresets`).
   */
  private async partRunners(who: WhoDoesWhat, run: RoleRun): Promise<ModelPreset[]> {
    const agent = run.agent ? (await this.rt.agentBook.inUse()).agents.find((a) => a.id === run.agent!.id) : undefined;
    if (agent) return agentRunners(agent, who.presets);
    if (run.role === 'orchestrator') return orchestratorsOf(who);
    const presets = partPresets(run);
    return presets ? runnersOf(who, presets) : [];
  }

  /** Who does a role, in words: its preset's name and what it is, else the session's own agent. */
  private async runnerName(session: Pick<Session, 'agent'>, role: RolePart): Promise<string> {
    const presets = partPresets(role);
    const preset = presets ? presetForRole(await this.rt.whoDoesWhat.current(), presets) : null;
    return preset && preset.agent === session.agent ? `${preset.name} (${this.rt.presetWords(preset)})` : AGENT_LABEL[session.agent];
  }

  /** A reviewer in parts, its model by the name it has now: a card read later, or on another computer, needs no list to say it. */
  private reviewedBy(preset: ModelPreset): ReviewedBy {
    const model = preset.model ? this.rt.modelName(preset.agent, preset.model) : 'Default model';
    return { agent: preset.agent, ...(model === UNREAD_MODEL ? {} : { model }) };
  }

  /** Who Build work is given to, when the user gave it to someone; null leaves what is left to the host. */
  private async buildRunner(): Promise<string | null> {
    const preset = presetForRole(await this.rt.whoDoesWhat.current(), 'build');
    return preset ? `"${preset.name}" (${this.rt.presetWords(preset)})` : null;
  }

  // ---- review (shared/worktree-guests.ts) --------------------------------------------------

  /** Authors whose answer to a round of findings is still queued behind a turn they were already on: that turn's end is not the answer. */
  private readonly answerQueued = new Set<string>();
  /** Authors whose answer waits for work still under way in their worktree (`fixUnderWay`), by what it waits for: said once each. */
  private readonly heldFor = new Map<string, string>();
  /**
   * The sessions each author gave work to while on the turn that answers the round of findings it is on, with when:
   * one it started (`noteStarted`, from 0) or an existing one it asked (`askSession`, from the ask). A design one of
   * them draws from then on is part of that answer. One given work on a turn the findings still wait behind is not.
   * In memory: a review in its rounds does not outlive a restart (`recoverReviews`).
   */
  private readonly fixParts = new Map<string, Map<string, number>>();

  /**
   * What each author gave out of a fix on the turn that answers its findings and has not heard back on, one entry per
   * assignment: a child it started (by the child's id) or one request it asked of a session (by the request's own id,
   * so two fixes asked of the same session are two entries), on this computer or another. Its answer is not over until
   * every one is settled (`fixUnderWay`), each by the report or cancellation that is its own.
   */
  private readonly given = new Map<string, Map<string, Given>>();
  /** Reports that reached an author answering findings before the work they are for was counted (`gave`): `<from>|<as>`. */
  private readonly early = new Map<string, Set<string>>();
  /** Authors that gave part of a fix to another session on the answer they are on: a fix may have been made outside their worktree. */
  private readonly passedOn = new Set<string>();

  /** A new answer to findings begins, or the review is over: nothing given out before counts. */
  private forgetGiven(authorId: string): void {
    this.given.delete(authorId);
    this.early.delete(authorId);
    this.passedOn.delete(authorId);
  }

  /**
   * `authorId` gave `sessionId` work under `key` (the child's id, or the request's) that reports back to it as `how`:
   * part of its answer when it is on that turn. A child started on another computer is only known once it has
   * started, and may have reported by then: that report was kept (`heardFrom`), and nothing more is owed.
   */
  private gave(authorId: string, key: string, sessionId: string, how: Given['how']): void {
    if (!this.answersFindings(authorId) || !this.fixParts.has(authorId)) return;
    this.passedOn.add(authorId);
    if (how === 'parent' && this.early.get(authorId)?.delete(`${sessionId}|parent`)) return;
    this.given.set(authorId, new Map(this.given.get(authorId)).set(key, { sessionId, how }));
  }

  /** The assignment `key` of `authorId`'s never reached its session or was taken back: no report will come for it. */
  private notGiven(authorId: string, key: string): void {
    this.given.get(authorId)?.delete(key);
  }

  /**
   * `fromId` reported to `authorId` as `as`: what that report settles is no longer owed. A child's report settles the
   * child. A turn the author asked for settles the requests it names (`asks`: those done in that turn, or the one
   * removed from the queue) and no other: an earlier request to that session, or the first of two fixes asked of it,
   * leaves the rest owed. A report that names none (a computer that carries no ids) settles what was asked there
   * untracked. True when something an answer waited on was settled.
   */
  private heardFrom(authorId: string, fromId: string, as: string, asks: readonly string[] = []): boolean {
    const owed = this.given.get(authorId);
    let settled = false;
    for (const [key, g] of [...(owed ?? [])]) {
      if (g.sessionId !== fromId) continue;
      const done = g.how === 'parent' ? as === 'parent' : as === 'asker' && (g.how === 'asker-untracked' || asks.includes(key));
      if (!done) continue;
      owed!.delete(key);
      settled = true;
    }
    // Not counted yet (a child there that reported before its start was answered here): kept for `gave`.
    if (!settled && as === 'parent' && this.answersFindings(authorId) && this.fixParts.has(authorId)) this.early.set(authorId, new Set(this.early.get(authorId)).add(`${fromId}|${as}`));
    return settled;
  }

  /**
   * Work `from` asked of `target` was taken out of its queue before it started (runtime/turns.ts `dropQueued`): by the
   * asker itself (`take_back_messages`), or by the user in that session's window. Nothing will be reported for it, so
   * an answer to review findings no longer waits on it; and when the user removed it, the asker is told, here or on
   * its computer, as it is told of a turn's end. Not while more of its work is still queued or under way there.
   */
  async workRemoved(target: Session, from: MessageFrom, byAsker: boolean): Promise<void> {
    const rec = this.rt.recordOf(target.id);
    const settled = from.askId ? [from.askId] : [];
    // The asker took it back itself: it knows, and that request is no longer owed at once.
    if (byAsker) {
      if (from.askId) this.notGiven(from.sessionId, from.askId);
      return;
    }
    // Whether a turn the asker asked for is still to be reported: its other requests, queued or being done.
    const workToCome = !!rec?.askers.includes(from.sessionId) || !!rec?.queue.items.some((m) => m.from?.sessionId === from.sessionId && m.from.kind === 'work');
    // A request with no id (queued before requests had one) cannot be told from the asker's others: said only when nothing else is to come.
    if (!from.askId && workToCome) return;
    // The user removed it: the asker is told which request, whatever else of its is under way there, and it stays
    // owed until then (`deliver` settles it once the news is queued), so a turn of the asker's that ends meanwhile
    // is not taken as its answer to the findings.
    const text = removedWorkText(target.title, target.id);
    const own = new Set((await this.ws.state()).sessions.map((s) => s.id));
    const away = await this.away.recipient(target.id, from.sessionId, 'asker', own);
    if (away) {
      // No turn ended: nothing of its branch is pushed or said.
      await this.rt.elsewhereReports.send(target.id, away, text, [], false, undefined, settled);
      // Its relation goes unless a turn it asked for is still to be reported.
      return workToCome ? undefined : this.away.askersTold(target.id, [from.sessionId]);
    }
    await this.deliver(from.sessionId, text, target.id, false, undefined, { as: 'asker', asks: settled });
  }

  /** Whether `authorId` is on the turn that answers a round of findings: not while the findings still wait behind another turn. */
  private answersFindings(authorId: string): boolean {
    return this.rt.recordOf(authorId)?.review?.status === 'answering' && !this.answerQueued.has(authorId);
  }

  /** `partId` was given work by `authorId` at `since` (0: started for it): part of its answer when it is on that turn. */
  private fixPart(authorId: string, partId: string, since: number): void {
    if (!this.answersFindings(authorId)) return;
    const parts = this.fixParts.get(authorId);
    // Kept from the first time: a part started for the fix and asked again later still counts from its start.
    if (parts && !parts.has(partId)) parts.set(partId, since);
  }

  /**
   * A work message enters a turn of `sessionId`'s own now (runtime/turns.ts). When that message was asked for as part
   * of an answer to review findings (`forReview`, carried on the message), the session counts as part of that answer
   * from this moment: what it handed back from a turn it was already on, a request taken back before it got here, and
   * any other message of the same sender hold nothing. Only for the review still being answered.
   */
  onWorkStarted(sessionId: string, from: Pick<MessageFrom, 'sessionId' | 'forReview'>): void {
    if (!from.forReview) return;
    const review = this.rt.recordOf(from.sessionId)?.review;
    const parts = this.fixParts.get(from.sessionId);
    if (review?.status === 'answering' && review.reviewerId === from.forReview && parts && !parts.has(sessionId)) parts.set(sessionId, Date.now());
  }
  private readonly queuedRoundMessage = new Map<string, string>();
  /** Authors whose review is being closed now (`endReview`): its last card, its comment and its end card are on their way. */
  private readonly ending = new Set<string>();
  /** Authors whose review is being passed on now (to the reviewer, or its findings to the author): nobody is at work for a moment. */
  private readonly passing = new Map<string, Promise<unknown>>();

  /**
   * Whether the review of `sessionId`'s own work is still the one answering for it: in its rounds, being closed, or
   * ended with findings the user has not decided on yet (its review-end card is open). Autopilot holds meanwhile
   * (`SessionRuntime.reviewUnderWay`), so it never acts between the last round and the card that shows what it found.
   */
  reviewHolds(sessionId: string): boolean {
    if (this.ending.has(sessionId)) return true;
    const rec = this.rt.recordOf(sessionId);
    const review = rec?.review;
    if (!rec || !review) return false;
    if (review.status !== 'done' || review.pending) return true;
    return this.endCardOpen(sessionId);
  }

  /**
   * A PR workflow turned Autopilot on for `number` (its Watch CI step): what its review step verified, before there
   * was a run or, reviewing first, a request, is that run's now. So `mayMerge` holds a merge to the verified commit,
   * and a later push or CI repair is looked at again, exactly as for a fix verified under Autopilot.
   */
  async adoptVerification(sessionId: string, number: number): Promise<void> {
    const rec = this.rt.recordOf(sessionId);
    const verification = rec?.review?.verification;
    if (!rec?.review || !verification || verification.runId !== undefined || (verification.request !== undefined && verification.request !== number)) return;
    const pilot = await this.ws.autopilot(sessionId);
    if (!isWanted(pilot) || !pilot.runId || pilot.number !== number) return;
    rec.review = { ...rec.review, verification: { ...verification, runId: pilot.runId, request: number } };
    await this.rt.saveRecordNow(sessionId);
  }

  /** Resume at verification, keeping the reviewer's history and the user's selection.
   * Resume authorizes a check of the committed work, never another automatic fix. */
  async resumeReview(session: Pick<Session, 'id' | 'worktreePath'>, review: Review, number?: number): Promise<void> {
    const rec = this.rt.recordOf(session.id);
    const previous = this.lastRound(session.id);
    if (!rec || rec.review !== review || !previous || previous.reviewerId !== review.reviewerId) {
      throw new Refused('The saved review round is unavailable.');
    }
    const check = review.verification;
    if (check?.request !== undefined && check.request !== number) throw new Refused('The review belongs to another pull request.');
    const head = session.worktreePath && await headCommit(session.worktreePath).catch(() => '');
    if (!head) throw new Refused('The review commit could not be read.');
    if (number !== undefined && await this.rt.pushedRequestHead(session.id, number) !== head) {
      throw new Refused('Push the current commit before resuming verification.');
    }
    if (head === check?.head && previous.round === review.round && previous.earlier?.some(e => e.status === 'open' && check.ids.includes(e.id))) {
      throw new Refused('This commit was already checked. Request a fix or commit a change before resuming.');
    }
    if (rec.review !== review || this.rt.reviewUnderWay(session.id)) return;
    const ids = check?.ids ?? previous.findings.filter(f => !f.dismissed && (!previous.submitted || f.fixAsked)).map(f => f.id);
    // The failed round's closed receipt must not become the result of this check.
    const round = review.round + 1;
    const { pending, verdict, handed, said, asked, ...saved } = review;
    const next: Review = { ...saved, status: 'reviewing', round, rounds: round,
      verification: { ...check, ids, head, request: number } };
    rec.review = next;
    await this.rt.saveRecordNow(session.id);
    if (rec.review !== next) return;
    const prompt = [
      `Resume the workflow review at commit ${head}. Verify the committed work for ${ids.join(', ') || 'the previous review'}. Do not repeat submitted findings.`,
      nextRoundText(next, reportOf(this.rt.lastAgentText(session.id))),
      check?.feedback, passedOverText(previous, ids),
    ].filter(Boolean).join('\n\n');
    await this.askReviewer(session.id, prompt)
      .catch(() => this.interruptReview(session.id, 'failed', 'The reviewer could not resume verification.'));
  }

  /** Check the reviewed commit again at merge time. CI repairs can move the request after sign-off. */
  async mayMerge(sessionId: string, number: number, head: string): Promise<boolean> {
    if (!(await this.rt.grantLetsMerge(sessionId, head))) return false;
    if (this.rt.reviewUnderWay(sessionId)) return false;
    // A workflow review's sign-off is the run's from its first look, whether or not Watch CI got to say so first.
    await this.adoptVerification(sessionId, number);
    const rec = this.rt.recordOf(sessionId);
    const review = rec?.review;
    const verification = review?.verification;
    if (!review || !verification || verification.request !== number) return true;
    const pilot = await this.ws.autopilot(sessionId);
    if (!isWanted(pilot)) return false;
    if (rec.review !== review || this.rt.reviewUnderWay(sessionId)) return false;
    // A repeat suppresses another delivery, but it is still an open fix. A new run
    // or verification of a different selection must not count as sign-off.
    if (this.unresolvedRepeat(sessionId, review.reviewerId)) {
      await this.rt.autopilot?.turnOff(sessionId, REPEAT_HOLD, pilot.runId);
      return false;
    }
    if (verification.runId !== pilot.runId) return true;
    if (head && head === verification.head) return true;
    const session = (await this.ws.state()).sessions.find((s) => s.id === sessionId);
    const localHead = session?.worktreePath ? await headCommit(session.worktreePath).catch(() => '') : '';
    if (!head || !localHead || localHead !== head) {
      const pushed = await this.rt.pushedRequestHead(sessionId, number);
      if (pushed && pushed !== head) return false; // The refreshed request gets a new Autopilot look.
      const why = !localHead ? 'the fix worktree could not be read' : !pushed ? 'the request commit could not be confirmed' : 'the verified fix is not on the request branch';
      await this.rt.autopilot?.turnOff(sessionId, why);
      return false;
    }
    if (review.round >= review.rounds) {
      await this.rt.autopilot?.turnOff(sessionId, 'the request changed after review and the review round limit was reached');
      return false;
    }
    // A host refresh can report a manual merge while we check the new head.
    const links = await this.ws.requestLinks(sessionId);
    if (rec.review !== review || links.some(link => link.number === number && link.state === 'merged')) return false;
    const next = { ...review, status: 'reviewing' as const, round: review.round + 1, verification: { ...verification, head } };
    rec.review = next;
    await this.rt.saveRecordNow(sessionId);
    if (rec.review !== next) return false;
    await this.askReviewer(sessionId, nextRoundText(next, `The request now points to ${head}. Verify the fix on this commit before it merges.`))
      .catch(() => this.endReview(sessionId, 'findings', { early: 'failed', why: 'The reviewer could not verify the updated request.' }, false));
    return false;
  }

  /** Whether the review-end card of `sessionId`'s review is in its conversation and still open. */
  private endCardOpen(sessionId: string): boolean {
    const rec = this.rt.recordOf(sessionId);
    return !!rec?.review && rec.messages.find((m) => m.id === endIdOf(rec.review!))?.reviewEnd?.state === 'open';
  }

  /** How many findings the open review-end card of `sessionId`'s review still asks the user about; 0 with no open card. */
  private endCardUndecided(sessionId: string): number {
    const rec = this.rt.recordOf(sessionId);
    const end = rec?.review ? rec.messages.find((m) => m.id === endIdOf(rec.review!))?.reviewEnd : undefined;
    return rec && end?.state === 'open' ? undecidedFindings(rec.messages, end).length : 0;
  }

  /** The user decided on what the review found (its review-end card closed): it is no longer pending. */
  private reviewDecided(sessionId: string): void {
    const rec = this.rt.recordOf(sessionId);
    if (!rec?.review?.pending || this.ending.has(sessionId)) return;
    const end = rec.messages.find((m) => m.id === endIdOf(rec.review!))?.reviewEnd;
    if (end?.state !== 'closed') return;
    const { pending: _decided, ...review } = rec.review;
    rec.review = review;
    this.rt.saveRecord(sessionId);
    this.rt.reviewEnded(sessionId);
  }

  /** A workflow can resume an interrupted verification. Keep its submission closed
   * and record the interruption at the workflow step instead of asking twice. */
  private async interruptReview(id: string, early: EarlyEnd, why: string): Promise<void> {
    const review = this.rt.recordOf(id)?.review;
    const last = this.lastRound(id);
    const submitted = last?.submitted || last?.findings.some(f => f.fixAsked && !f.pendingRelay);
    const resumable = review?.verification && submitted && await this.workflowReview(id, review.reviewerId);
    if (this.rt.recordOf(id)?.review !== review) return;
    await this.endReview(id, 'findings', { early, why }, false, resumable ? { stopAutopilot: true } : undefined);
  }

  /**
   * A review cannot go on because whoever its next step waited on was stopped or failed: `sessionId` is its
   * reviewer while it read, or its author while it answered a round. The review ends there, with the reason on the
   * card that stays, so the user decides what is next; nothing is left marked as under way with nobody at work.
   * Nothing is posted to the pull request for a review that did not finish.
   */
  private async reviewCutShort(sessionId: string, how: 'stopped' | 'failed'): Promise<void> {
    const own = this.rt.recordOf(sessionId);
    if (own?.review?.status === 'answering' && !this.answerQueued.has(sessionId)) {
      return this.interruptReview(sessionId, how, how === 'stopped' ? 'This session was stopped while it answered the findings, so the review ended there.' : 'This session\'s turn answering the findings failed, so the review ended there.');
    }
    const guest = own?.guest;
    if (!guest || partKind(guest) !== 'review') return;
    const review = this.rt.recordOf(guest.hostId)?.review;
    if (!review || review.reviewerId !== sessionId || review.status !== 'reviewing') return;
    await this.interruptReview(guest.hostId, how, `${review.reviewer} ${how === 'stopped' ? 'was stopped' : 'failed'} before it finished, so the review ended there.`);
  }

  /**
   * After a restart nothing carries a review on (its reviewer and its author have no turn): one found in its rounds
   * is ended with the reason, unless its next step was only held for the restart, and one that had ended with findings but whose review-end card was never written
   * gets that card now. Reads only the sessions a reviewer worked for (`hostId` on the rows).
   */
  async recoverReviews(): Promise<void> {
    const state = await this.ws.state();
    const all = [...state.sessions, ...state.archived.sessions];
    const hosts = new Set(all.flatMap((s) => (s.hostId ? [s.hostId] : [])));
    for (const id of hosts) {
      const session = state.sessions.find((s) => s.id === id);
      if (!session) continue;
      const stored = sanitizeReview((await this.ws.storedDetail(id))?.review);
      // One that is over may have nothing left to decide, but whoever asked may still be owed its report.
      const owed = !!stored?.reportOwed;
      if (!stored || (stored.status === 'done' && !stored.pending && !owed)) continue;
      const rec = await this.rt.recordFor(session);
      if (!rec?.review) continue;
      // Its next step was held for the restart and begins now (runtime/held-turns.ts): the review goes on.
      const next = rec.review.status === 'reviewing' ? rec.review.reviewerId : id;
      if (rec.review.status !== 'done' && this.rt.heldTurns.has(next)) continue;
      if (rec.review.status !== 'done') await this.interruptReview(id, 'interrupted', 'Kestrel restarted before the review finished, so it ended there.');
      else if (rec.review.pending && !rec.messages.some((m) => m.id === endIdOf(rec.review!) && m.reviewEnd)) await this.endReview(id, 'findings', rec.review.ended?.early ? { early: rec.review.ended.early, why: rec.review.ended.why } : 'Kestrel restarted while the review was being closed.', false);
      // Told as soon as it is over (`reviewOver`): a restart in between, or a version that waited for the card, still owes it.
      else if (rec.review.reportOwed) await this.reviewOver(id);
      else this.reviewDecided(id);
    }
  }

  /**
   * Whether that review cannot go on by itself: whoever its next step waits on (the reviewer while it reads, the
   * author while it answers) is gone, was stopped or interrupted, or failed. Nothing will end it, so Autopilot
   * stops and says so rather than wait for ever (`StepInput.reviewStuck`); the user can carry the review on.
   */
  async reviewStuck(sessionId: string): Promise<boolean> {
    const review = this.rt.recordOf(sessionId)?.review;
    if (!review || review.status === 'done' || this.ending.has(sessionId) || this.passing.has(sessionId)) return false;
    const whoId = review.status === 'reviewing' ? review.reviewerId : sessionId;
    const who = (await this.ws.state()).sessions.find((s) => s.id === whoId);
    if (!who) return true;
    if (who.state === 'running' || this.passing.has(sessionId)) return false;
    if (who.state === 'attention') return (this.rt.recordOf(whoId)?.pendingInput.size ?? 0) === 0;
    return who.state === 'interrupted' || who.stopped === true;
  }

  /**
   * The reviews Kestrel goes on with by itself: in their rounds or being closed, by the author's id. Not one that waits
   * for the user (a design that has to be signed off first, an ended one whose findings are theirs to decide), and not
   * one nothing will carry on (`reviewStuck`): neither may hold a restart back for ever.
   */
  async reviewsGoingOn(): Promise<string[]> {
    const going = new Set([...this.ending, ...this.passing.keys()]);
    for (const [id, rec] of this.rt.liveRecords()) {
      if (!rec.review || rec.review.status === 'done' || going.has(id)) continue;
      const held = this.heldFor.get(id);
      if (held === DESIGN_HOLD || held?.startsWith('asking:')) continue;
      if (!(await this.reviewStuck(id))) going.add(id);
    }
    return [...going];
  }

  /** Whether the pull request workflow `reviewerId` reviews `authorId`'s work for was cancelled, and its clean-up is still to end that review. */
  private async reviewCancelled(authorId: string, reviewerId: string): Promise<boolean> {
    return (await this.ws.prWorkflowLists())[authorId]?.some((flow) => flow.cancelled && flow.reviewerId === reviewerId) ?? false;
  }

  /** Whether `sessionId` is the reviewer of such a review: a round held for a restart does not begin after the cancel. */
  async roundCancelled(sessionId: string): Promise<boolean> {
    const guest = this.rt.recordOf(sessionId)?.guest;
    return !!guest && partKind(guest) === 'review' && this.reviewCancelled(guest.hostId, sessionId);
  }

  /** Pass the review of `authorId`'s work on: while `send` is on its way nobody is at work, and that is not being stuck. */
  private async pass<T>(authorId: string, send: () => Promise<T>): Promise<T | undefined> {
    const reviewerId = this.rt.recordOf(authorId)?.review?.reviewerId;
    const pending = Promise.resolve().then(async () => {
      // The workflow that asked for the review was cancelled: its clean-up ends the review, and no round starts before it.
      if (reviewerId && (await this.reviewCancelled(authorId, reviewerId))) return undefined;
      return send();
    });
    this.passing.set(authorId, pending);
    try {
      return await pending;
    } finally {
      if (this.passing.get(authorId) === pending) this.passing.delete(authorId);
    }
  }

  /** Pass the review of `authorId`'s work to its reviewer for the round it is on. The message says which, so it goes only while that round stands (runtime/turns.ts `standing`). */
  private askReviewer(authorId: string, text: string): Promise<unknown> {
    const { reviewerId, round } = this.rt.recordOf(authorId)!.review!;
    return this.pass(authorId, () => this.rt.reply(reviewerId, text, {}, { fromAgent: true, roundOf: { authorId, round } }));
  }

  /**
   * A review that was agreed for `sessionId` did not start after all: the turn whose end waited for it
   * (`reviewPhaseOf`) is reported now, as it would have been.
   */
  async reviewDidNotStart(sessionId: string): Promise<void> {
    const state0 = await this.ws.state();
    const child = state0.sessions.find((s) => s.id === sessionId);
    if (!child || child.state !== 'done' || (this.rt.recordOf(sessionId)?.review?.reportOwed && !this.telling.has(sessionId))) return;
    await this.tell(child, 'done', '', state0);
  }

  /**
   * Start a review of a session's work by the Review role's agent, in that session's worktree,
   * reading only. Asked for by the user (the Create pull request form), so it needs no card.
   */
  async startReview(authorId: string, opts: { workflow?: true; /** Whether it is still wanted: asked before the reviewer is made, and again right before its agent starts. */ wanted?: () => Promise<boolean>; unattended?: true; comment?: boolean; askBeforeFixing?: boolean; mergeAfterReview?: boolean; askedBy?: string; askedFrom?: { title: string; machine: Machine } } = {}): Promise<Review> {
    const state = await this.ws.state();
    const author = state.sessions.find((s) => s.id === authorId);
    if (!author) throw new Refused('No such session.');
    // Its record is read from storage when this Kestrel has not opened it yet (after a restart).
    const rec = await this.rt.recordFor(author);
    if (!rec) throw new Refused(`"${author.title}" never got as far as running an agent, so there is no work of its to review.`);
    if (rec.review && rec.review.status !== 'done') throw new Refused(`${rec.review.reviewer} is already reviewing this work.`);
    const withTree = await this.withWorktree(author);
    if (!withTree.worktreePath || withTree.worktreeDiscarded) throw new Refused(`A review reads a session's worktree, and this session has none.${noWorktreeTail(withTree)}`);
    // Needing the user only for the last review's card: one that asks about no finding does not stand in a new review's way, which replaces it.
    const endCard = rec.review && author.state !== 'running' && this.endCardOpen(authorId) ? endIdOf(rec.review) : null;
    const undecided = this.endCardUndecided(authorId);
    const onlyCard = !!endCard && isReviewEndNote(author.note) && rec.pendingInput.size === 0;
    if (author.state === 'attention' && onlyCard && undecided > 0) throw new Refused(`The last review of "${author.title}" left ${undecided === 1 ? 'a finding' : `${undecided} findings`} the user has not decided on. Ask for the review once they have.`);
    if (author.state === 'running' || (author.state === 'attention' && !onlyCard)) throw new Refused(`"${author.title}" is still working. Ask for the review when it has finished.`);
    const writer = this.writerIn(authorId, state.sessions);
    if (writer) throw new Refused(writerAtWork(author.title, writer));
    const { reviewer: preset, reason } = await this.reviewerFor(authorId);
    if (!preset) throw new Refused(reason);
    const project = state.projects.find((p) => p.id === author.startedIn);
    if (!project) throw new Refused('A review needs the session\'s project, and this session has none.');
    const folder = project.folders.find((f) => f.id === author.folderId) ?? null;
    await this.ws.checkLimits(authorId, 1, { depth: !opts.workflow });
    const reviewer = `${preset.name} (${this.rt.presetWords(preset)})`;
    // The rounds in force when it starts (Settings → Workflow → Review rounds); kept on the record, so a change later
    // leaves it as it began. Read before the reviewer is launched: nothing may wait between its launch and the record.
    const rounds = await this.ws.reviewRounds.current();
    const cancelled = async () => !!opts.wanted && !(await opts.wanted());
    const CANCELLED = 'The review was cancelled before it started.';
    if (await cancelled()) throw new Refused(CANCELLED);
    const replaced = undecided === 0 ? endCard : null;
    // Whoever still waits to hear how the last one ended hears it now: from here on its record is the new one's.
    await this.telling.get(authorId);
    if ((replaced || rec.review?.ended?.early) && rec.review?.reportOwed) {
      await this.tell(author, 'done', '', state, undefined, 'over', false);
      await this.telling.get(authorId);
    }
    // Another may have been started while that was stored.
    if (rec.review && rec.review.status !== 'done') throw new Refused(`${rec.review.reviewer} is already reviewing this work.`);
    const { children } = await this.delegateIn(authorId, [{ projectId: project.id, folderId: folder?.id ?? null, brief: `Review: ${author.title}`, agent: preset.agent, title: `Review: ${author.title}`, hostId: authorId }], {}, opts.workflow ? 'workflow' : 'delegate');
    const child = children[0]!;
    // Cancelled while its row was made or its agent prepared: no agent started, and the empty session goes.
    const retired = async () => {
      // Its row was made as one starting, and one at work is not removed.
      await this.ws.setState(child.id, 'done', '').then(() => this.rt.deleteSession(child.id)).catch((error: unknown) => console.error('[kestrel] could not remove a reviewer that never started', error));
      return new Refused(CANCELLED);
    };
    if (await cancelled()) throw await retired();
    this.noteStarted(authorId, child.id, 'delegate');
    const guest: Guest = { hostId: authorId, role: 'review', writes: false };
    // The reviewer runs its commands without a card each (it cannot change a file): Auto, whatever the author's mode.
    const reports = rec.messages.filter((m) => m.author === 'agent' && !m.notice && m.text);
    const latest = reports.at(-1);
    const context = reports.filter((m) => m === latest || /test|type.?check|vitest|pytest|specs? passed/i.test(m.text)).slice(-4);
    const brief = reviewBrief(rec.base, context.map((m) => reportOf(m.text)).join('\n\n'));
    const launched = await this.rt.launchChild(child, project, folder, `${guestIntro({ role: 'review' }, author.title)}\n\n${brief}`, 'delegate', preset.model, 'auto', { effort: preset.effort, fast: preset.fast }, { guest, host: withTree, ...(opts.wanted ? { wanted: opts.wanted } : {}) });
    if (!launched.ok && (await cancelled())) throw await retired();
    if (!launched.ok) throw new Refused(`The review could not start: ${launched.reason}`);
    rec.review = { reviewerId: child.id, reviewer, reviewedBy: this.reviewedBy(preset), round: 1, rounds, status: 'reviewing', ...(opts.askBeforeFixing ? { askBeforeFixing: true as const } : {}), ...(opts.mergeAfterReview || (isWanted(author.autopilot) && author.autopilot.merge) ? { mergeAfterReview: true as const } : {}), ...(opts.comment ? { comment: true } : {}), ...(opts.unattended ? { unattended: true as const } : {}), reportOwed: true, ...(opts.askedBy ? { askedBy: opts.askedBy, ...(opts.askedFrom ? { askedFrom: opts.askedFrom } : {}) } : {}) };
    this.rt.saveRecord(authorId);
    // The new review is there: the last one's card, which asked about no finding, leaves, and the session no longer needs the user for it.
    if (replaced) await this.rt.reviewEnds.settleCard(authorId, replaced).catch((error: unknown) => console.error('[kestrel] could not put away the last review’s card', authorId, error));
    this.rt.notice(authorId, `${reviewer} is reviewing this work, in this worktree, without changing it (round 1 of ${rounds}).${preset.agent === author.agent ? ` ${sameAgentNote(reviewer, AGENT_LABEL[preset.agent])}` : ''}`, 'info');
    return rec.review;
  }

  /**
   * Who would review a session's work, or why nobody can: `pickReviewer` over every reviewer the user
   * set whose agent can run (`runnable`, the role fallback's rule), in their order, for the authors of
   * the work (`authorsOf`).
   */
  async reviewerFor(authorId: string): Promise<{ reviewer: ModelPreset | null; reason: string }> {
    const wrote = await this.authorsOf(authorId);
    if (!wrote) return { reviewer: null, reason: 'No such session.' };
    const who = await this.rt.whoDoesWhat.current();
    const all = reviewersOf(who);
    // Who wrote the work decides who may review first; remaining usage orders only the reviewers that independent.
    const independent = independentReviewers(runnable(all, this.rt.availableAgents()), wrote);
    const reviewer = pickReviewer(routedRunners(who, 'review', this.rt.planUsage.view(), this.rt.availableAgents(), Date.now(), independent).runners, wrote);
    if (reviewer) return { reviewer, reason: '' };
    // Somebody could have reviewed, were its agent connected: say that, not that everyone wrote it.
    const waiting = pickReviewer(all, wrote);
    return { reviewer: null, reason: waiting ? `Review would go to "${waiting.name}" (${this.rt.presetWords(waiting)}), but ${AGENT_LABEL[waiting.agent]} is not connected.` : noReviewerReason(all, wrote, this.rt.modelName) };
  }

  /**
   * Who wrote the work in a session's worktree, most recent first (shared/who-does-what.ts
   * `reviewAuthors`): the session and the guests working there that were seen changing files in it
   * (`wroteAt`); the session itself when none was. Null when there is no such session.
   */
  private async authorsOf(sessionId: string): Promise<Author[] | null> {
    const state = await this.ws.state();
    const own = state.sessions.find((s) => s.id === sessionId);
    if (!own) return null;
    const writer = async (session: Session): Promise<Writer & { guestOf: string | null }> => {
      const rec = await this.rt.recordFor(session);
      return { agent: session.agent, model: rec?.settings.model ?? '', wroteAt: rec?.wroteAt ?? null, guestOf: rec?.guest?.hostId ?? null };
    };
    // A guest of this worktree is somewhere under it: a guest's own role part works in its host's worktree too.
    const under = subtreeIds(sessionId, state.links).filter((id) => id !== sessionId).flatMap((id) => state.sessions.filter((s) => s.id === id));
    const guests = (await Promise.all(under.map(writer))).filter((w) => w.guestOf === sessionId);
    return reviewAuthors(await writer(own), guests);
  }

  /**
   * The red stoplight ends this review and keeps an automatic merge from proceeding on a cancelled review.
   * `turnStopping`: given the stop of whoever was on its turn, which can take the agent's whole grace, rather than waited
   * for: this then resolves once the review is stored as over.
   */
  async stopReview(authorId: string, reviewerId: unknown, stopAutopilot = true, reason = 'The user stopped the review.', turnStopping?: (turn: Promise<unknown>) => void): Promise<void> {
    const rec = this.rt.recordOf(authorId);
    const review = rec?.review;
    if (!review || review.reviewerId !== reviewerId || review.status === 'done') throw new Refused('This review has ended.');
    const pending = this.passing.get(authorId);
    if (pending) await pending.catch(() => undefined);
    const current = rec.review;
    if (!current || current.reviewerId !== reviewerId) throw new Refused('This review has ended.');
    if (current.status === 'done') return;
    const participant = current.status === 'reviewing' ? current.reviewerId : authorId;
    const queued = current.status === 'answering' && (this.answerQueued.has(authorId) || rec.queue.items.some(item => item.reviewRun === reviewerId));
    // End the rounds before interrupting their participant, so its stopped event cannot start another round.
    const queuedId = this.queuedRoundMessage.get(authorId);
    const pendingMessages = rec.queue.items.filter(item => item.reviewRun === reviewerId || item.id === queuedId || this.queuedFixes.get(authorId)?.has(item.id));
    if (queued) {
      const card = this.lastRound(authorId);
      if (card) rec.inbox = rec.inbox.filter(text => text !== roundNews(card));
    }
    this.rt.withdrawQueued(authorId, pendingMessages.map(item => item.id));
    const ending = this.endReview(authorId, 'findings', { early: 'stopped', why: reason }, false, { stopAutopilot });
    const turn = !queued && this.rt.isRunning(participant) && this.rt.stop(participant, { preserveAutopilot: true }).catch(error => {
      if (error instanceof Refused && !this.rt.isRunning(participant)) return;
      this.leftOver.set(current.reviewerId, participant);
      throw error;
    });
    if (turn && turnStopping) turnStopping(turn);
    await Promise.all([ending, !turnStopping && turn]);
  }

  /** Whoever was on its turn in a review that ended, by reviewer, when that turn could not be stopped. A restart ends every turn. */
  private readonly leftOver = new Map<string, string>();

  /** Tries again to stop the turn the end of `reviewerId`'s review left running. A turn begun since is not it. */
  async stopLeftOver(reviewerId: string): Promise<void> {
    const participant = this.leftOver.get(reviewerId);
    if (!participant) return;
    // Still marked stopped (a turn that begins clears it): the turn that was asked to stop is the one at work.
    if (this.rt.recordOf(participant)?.stopped && this.rt.isRunning(participant)) await this.rt.stop(participant, { preserveAutopilot: true });
    this.leftOver.delete(reviewerId);
  }

  /** Where the review of a session's work stands; null when there has been none. */
  reviewOf(sessionId: string): Review | null {
    return this.rt.recordOf(sessionId)?.review ?? null;
  }

  /**
   * `post_review` from the reviewer of a session's own work: the round's findings, kept until its
   * turn ends (`reviewStep`), when they go to the author as a card. Null when `reviewerId` is not
   * reviewing a session's work, so the tool says what it is for instead.
   */
  async handOverRound(reviewerId: string, args: { verdict?: unknown; summary?: unknown; findings?: unknown; earlier?: unknown }): Promise<ToolResult | null> {
    const guest = this.rt.recordOf(reviewerId)?.guest;
    if (!guest || partKind(guest) !== 'review') return null;
    // The commit this round read, asked before the review is read: the review can move on meanwhile, and then it is not this round's.
    const round = this.rt.recordOf(guest.hostId)?.review?.round;
    const commit = round === undefined ? undefined : await this.reviewedCommits.of(reviewerId, round, await this.worktreeOf(guest.hostId));
    const author = this.rt.recordOf(guest.hostId);
    if (!author?.review || author.review.reviewerId !== reviewerId) return null;
    const reviewed = author.review.round === round ? commit : undefined;
    if (author.review.status !== 'reviewing') throw new Refused('This round of the review is over: there is nothing to hand findings over to now.');
    const problem = verdictProblem(args.verdict) ?? summaryProblem(args.summary, true);
    if (problem) throw new Refused(problem);
    const checked = freshFindings(args.findings);
    if ('problem' in checked) throw new Refused(checked.problem);
    // From the second round, every finding of the round before is accounted for: the open ones are carried forward, the same findings.
    const previous = this.lastRound(guest.hostId);
    // After the user decided on the round before, only what they asked for is owed: what they passed over is not raised again.
    // A reviewer that names a passed-over one all the same is not refused: its word on it is left out.
    const owed = owedFindings(previous, author.review.verification?.ids);
    const passedOver = new Set((previous?.findings ?? []).filter((f) => !owed.includes(f)).map((f) => f.id));
    const said = Array.isArray(args.earlier) ? args.earlier.filter((e: unknown) => !passedOver.has((e as { id?: unknown } | null)?.id as string)) : args.earlier;
    const early = checkEarlier(said, owed);
    if ('problem' in early) throw new Refused(early.problem);
    const history = this.reviewRounds(guest.hostId, reviewerId);
    const fresh = newFindings(history, checked.findings);
    const findings = carryForward(previous, early.earlier, fresh, highestNumber(history));
    const handed = { verdict: roundVerdict(args.verdict as ReviewVerdict, findings), summary: (args.summary as string).trim(), findings, ...(early.earlier.length > 0 ? { earlier: early.earlier } : {}), ...(reviewed ? { reviewed } : {}) };
    author.review = { ...author.review, handed };
    this.rt.saveRecord(guest.hostId);
    const n = findings.length;
    const carried = findings.length - fresh.length;
    return { text: `Handed over: ${n} finding${n === 1 ? '' : 's'}${carried > 0 ? ` (${carried} still open from the round before)` : ''} for round ${author.review.round} of ${author.review.rounds}${handed.verdict === 'clean' ? ', nothing that must change' : ''}. Kestrel shows them to the user and gives them to the author when your turn ends. End your turn now and write nothing more.` };
  }

  /** The findings card of the last round of the review of `authorId`'s work, as it is now (the user may have dismissed some), or null. */
  private lastRound(authorId: string): RoundFindings | null {
    const rec = this.rt.recordOf(authorId);
    const id = rec?.review?.lastCard;
    return (id && rec?.reviewCards[id]?.roundFindings) || null;
  }

  private unresolvedRepeat(authorId: string, reviewerId: string): boolean {
    const cards = this.rt.recordOf(authorId)?.reviewCards ?? {};
    const resolved = new Map<string, number>();
    let continuedThrough = 0;
    // Snapshots may arrive out of order. Only decisions at or after a repeat cover it.
    for (const { reviewEnd: end, roundFindings: round } of Object.values(cards)) {
      if (end?.reviewerId === reviewerId && end.state === 'closed' && end.continued) {
        continuedThrough = Math.max(continuedThrough, end.rounds);
      }
      if (round?.reviewerId !== reviewerId) continue;
      const settle = (id: string) => resolved.set(id, Math.max(resolved.get(id) ?? 0, round.round));
      for (const f of round.findings) if (f.dismissed) settle(f.id);
      for (const e of round.earlier ?? []) if (e.status === 'fixed' || e.status === 'withdrawn') settle(e.id);
    }
    return this.reviewRounds(authorId, reviewerId).some(card => card.round > continuedThrough &&
      card.repeated?.some(id => card.round > (resolved.get(id) ?? 0)));
  }

  private reviewRounds(authorId: string, reviewerId: string): RoundFindings[] {
    const cards = this.rt.recordOf(authorId)?.reviewCards ?? {};
    return Object.values(cards).flatMap(m => m.roundFindings?.reviewerId === reviewerId ? [m.roundFindings] : []);
  }

  /** The id of a session's latest message from its agent: where "Open the review" lands. */
  private lastAgentMessage(sessionId: string): string | undefined {
    return this.rt.recordOf(sessionId)?.messages.findLast((m) => m.author === 'agent' && m.id && m.text && !m.notice)?.id;
  }

  /**
   * One step of a review, when `session`'s turn ending is one: the reviewer finished a round (its
   * findings go to the author, or the review ends), or the author finished answering (the reviewer
   * looks again). True when the turn was a review's and needs no other report.
   */
  private async reviewStep(session: Session, state: 'done' | 'attention'): Promise<boolean> {
    const own = this.rt.recordOf(session.id);
    // The author finished answering a round of findings: the reviewer looks again.
    if (own?.review?.status === 'answering' && state === 'done') {
      if (this.answerQueued.delete(session.id)) return false; // it was busy when the findings came: this end is not the answer
      return this.answerEnded(session, own);
    }
    const guest = own?.guest;
    if (!guest || partKind(guest) !== 'review' || state !== 'done') return false;
    return this.roundEnded(session, guest);
  }

  /**
   * The author's turn answering a round of findings has ended, or what held its answer back has (`heldReleased`):
   * the reviewer looks again, unless work for the fix is still under way. True when it needs no other report.
   */
  private async answerEnded(session: Session, own: Live): Promise<boolean> {
    if (own.review?.status !== 'answering') return false;
    {
      // A Design or Build part is still writing in this worktree (the fixes may be its work, or it kept the author from
      // writing): this end is not the answer either. The author is told when it finishes, and that turn's end is.
      // The same while that part waits on the user (a permission, a question), and while a design it drew waits for
      // "Looks right" before it is built on: the turn the author gets when each is settled is looked at again here.
      const hold = await this.fixUnderWay(session.id);
      if (hold) {
        if (this.heldFor.get(session.id) !== hold.key) this.rt.notice(session.id, `${own.review.reviewer} looks again once ${hold.until}.`, 'info');
        this.heldFor.set(session.id, hold.key);
        return false;
      }
      this.heldFor.delete(session.id);
      if (own.review?.status !== 'answering') return false;
      // News reached it while it was on this turn (the report of a session it gave the fix to, say) and is its next
      // turn (`drainInbox`): it has not read it, so this end is not the answer. That turn's end is.
      if (own.inbox.length > 0) return false;
      let before: string | undefined;
      if (own.review.verification) {
        const report = this.rt.lastAgentText(session.id);
        const unavailable = /^FIX UNAVAILABLE\b/im.test(report);
        const answeringReview = own.review;
        const head = session.worktreePath ? await headCommit(session.worktreePath).catch(() => '') : '';
        if (own.review !== answeringReview) return true;
        // "Cannot be made" with nothing committed leaves nothing to verify. With a commit since the fix was asked for,
        // part of what was asked may be done (several findings, one of them out of the author's reach): the reviewer
        // checks that commit, so what is fixed leaves the card and only what is really open comes back.
        before = own.review.verification.head || own.review.verification.base;
        // The same when it gave part of the fix to another session: that fix is in no commit here, and the reviewer weighs its report.
        const nothingToCheck = !head || !before || (head === before && !this.passedOn.has(session.id));
        if (!session.worktreePath || (unavailable && nothingToCheck)) {
          await this.endReview(session.id, 'findings', 'The author could not provide a committed fix for verification.', false);
          return true;
        }
        if (!head) {
          await this.endReview(session.id, 'findings', 'The fix commit could not be read.', false);
          return true;
        }
        const answering = own.review;
        const request = own.review.verification.request;
        const deadline = Date.now() + NO_PUSH_GRACE_MS;
        let pushed: string | undefined = request === undefined ? head : undefined;
        while (request !== undefined) {
          pushed = await this.rt.pushedRequestHead(session.id, request);
          if (own.review !== answering) return true;
          const remaining = deadline - Date.now();
          if (pushed === head || remaining <= 0) break;
          await new Promise((resolve) => setTimeout(resolve, Math.min(5000, remaining)));
        }
        if (pushed !== head) {
          await this.endReview(session.id, 'findings', pushed ? 'The fix commit has not been pushed to the request branch.' : 'The pushed fix commit could not be confirmed.', false);
          return true;
        }
        const { unavailable: _before, ...verification } = own.review.verification;
        own.review.verification = { ...verification, head, ...(unavailable ? { unavailable: true as const } : {}) };
      }
      const review = { ...own.review, round: own.review.round + 1, status: 'reviewing' as const };
      own.review = review;
      this.rt.saveRecord(session.id);
      let prompt = nextRoundText(review, reportOf(this.rt.lastAgentText(session.id)));
      if (review.verification?.feedback) prompt += `\n\nUser feedback to verify against:\n${review.verification.feedback}`;
      if (review.verification) prompt += `\n\nVerify the committed tree at ${review.verification.head}. Mark each requested fix as open if it exists only in uncommitted changes.`;
      if (review.verification && review.verification.head === before) prompt += `\n\n${NO_COMMIT_CHECK}`;
      if (review.verification?.unavailable) prompt += `\n\n${UNAVAILABLE_CHECK}`;
      const passedOver = passedOverText(this.lastRound(session.id), review.verification?.ids);
      if (passedOver) prompt += `\n\n${passedOver}`;
      await this.askReviewer(session.id, prompt).catch((error: unknown) => this.endReview(session.id, 'findings', { early: 'failed', why: `It could not look again: ${error instanceof Error ? error.message : String(error)}` }));
      return false; // who asked for its turn still hears of it; its parent and waiters hear when the review is over (`tell`)
    }
  }

  /**
   * A part that held an author's answer back finished a turn its host is not told of (one the user started in it):
   * no turn of the author's follows, so what is held is looked at again here. The author's answer stands as it gave it.
   */
  private async heldReleased(hostId: string): Promise<void> {
    const own = this.rt.recordOf(hostId);
    const host = (await this.ws.state()).sessions.find((s) => s.id === hostId);
    if (!own || !host || own.review?.status !== 'answering' || own.handle?.busy() || host.state === 'running') return;
    await this.answerEnded(host, own);
  }

  /** The reviewer finished a round: its findings go to the author, or the review ends. True when the turn needs no other report. */
  private async roundEnded(session: Session, guest: Guest): Promise<boolean> {
    const author = this.rt.recordOf(guest.hostId);
    if (!author?.review || author.review.reviewerId !== session.id || author.review.status !== 'reviewing') return false;
    // This turn's words alone: one that said nothing must not be read as saying what a round before it did.
    const now = reportOf(this.rt.lastTurnText(session.id)).trim();
    const { handed, said: stored, ...review } = author.review;
    const saidBefore = review.asked === review.round ? stored?.trim() : undefined;
    const said = now || saidBefore || '';
    // Findings only in text are not taken: the reviewer is asked once to hand them over (Matt, 2026-11-24: what the user sees are findings).
    if (!handed && (review.verification || verdictOf(said) === 'findings') && review.asked !== review.round) {
      author.review = { ...review, asked: review.round, said };
      this.rt.saveRecord(guest.hostId);
      await this.askReviewer(guest.hostId, handOverAgainText(review)).catch((error: unknown) => this.endReview(guest.hostId, 'findings', { early: 'failed', why: `It could not be asked for its findings: ${error instanceof Error ? error.message : String(error)}` }));
      return true;
    }
    // Asked twice and nothing handed over nor written: there is no finding to show, and nothing was concluded.
    if (!handed && review.asked === review.round && !said) {
      await this.endReview(guest.hostId, 'findings', { early: 'failed', why: `${review.reviewer} handed over no review and wrote nothing, though it was asked again.` }, false);
      return true;
    }
    const result = this.roundCard(session.id, review, handed, review.asked === review.round ? (saidBefore || said) : null);
    const history = this.reviewRounds(guest.hostId, session.id);
    const newNotes = result && newOpenNotes(result, history);
    const card = result && newNotes && review.verification && !review.verification.interpreting
      ? markRepeatedFixes(result, history, newNotes) : result;
    const verdict = card ? card.verdict : verdictOf(said);
    const cardId = `round-findings-${session.id}-${review.round}`;
    const shown = card && (card.findings.length > 0 || card.summary || card.earlier?.length);
    author.review = { ...review, summary: clipSummary(card ? roundFindingsText(card) : said), ...(shown ? { lastCard: cardId } : {}) };
    if (card && shown) this.rt.showCard(guest.hostId, { type: 'card', id: cardId, roundFindings: { ...card, endedAt: activityAt(session) }, at: Date.now() });
    const verification = review.verification;
    if (verification?.feedback !== undefined && /^FIX UNAVAILABLE\s*$/im.test(handed?.summary ?? said)) {
      await this.endReview(guest.hostId, 'findings', handed?.summary || said, false);
      return true;
    }
    const reopened = card?.findings.filter((f) => verification?.ids.includes(f.id) || (verification?.interpreting && !card.earlier?.some((e) => e.id === f.id))) ?? [];
    // A mixed submission: the fixes the user asked for explicitly go to the author with the feedback, whatever else the
    // reviewer opened while reading the answers (those wait for the user, as after answers alone). Only those, so the
    // scope of what was asked for is kept; one the reviewer withdrew on reading the answers is not sent.
    const explicit = verification?.interpreting ? verification.fixIds : undefined;
    const asked = explicit?.length ? reopened.filter((f) => explicit.includes(f.id) && !f.dismissed) : [];
    const explicitFixes = asked.length > 0;
    const requestedOpen = explicit?.length ? asked : reopened;
    if (verification?.interpreting) {
      const { interpreting, fixIds: _asked, ...checked } = verification;
      author.review.verification = { ...checked, ids: requestedOpen.map((f) => f.id) };
    }
    // The author said a fix cannot be made: what the reviewer still holds open is the user's to decide, with the
    // reason. Asking the author again would only get the same answer.
    if (handed && verification?.unavailable && requestedOpen.length) {
      await this.endReview(guest.hostId, 'findings', unavailableText(requestedOpen.map((f) => f.id)), false);
      return true;
    }
    // A completed check with unchanged findings waits for a user decision, even
    // at the round limit. It is not a failed check that should shut down Autopilot.
    if (handed && requestedOpen.length && requestedOpen.every(f => card?.repeated?.includes(f.id))) {
      await this.endReview(guest.hostId, 'findings', '', false);
      return true;
    }
    if (review.verification && (!handed || (requestedOpen.length > 0 && review.round >= review.rounds))) {
      await this.endReview(guest.hostId, 'findings', handed ? 'The requested fixes are still open at the review round limit.' : { early: 'failed', why: 'The reviewer could not verify the requested fixes.' }, false);
      return true;
    }
    // Keep the full record for the reviewer and final decision. Only new work wakes the author.
    const fresh = card?.findings.filter(f => !f.dismissed && (!f.since || newNotes?.has(f.id)));
    const retry = verification && !verification.interpreting
      ? requestedOpen.filter(f => newNotes?.has(f.id))
      : requestedOpen;
    if (requestedOpen.length && !retry.length) {
      await this.endReview(guest.hostId, 'findings', 'The reviewer repeated the same findings without new evidence.', false);
      return true;
    }
    if (review.askBeforeFixing && !explicitFixes && card?.findings.some(f => !f.dismissed) && (!verification || requestedOpen.length > 0)) {
      await this.endReview(guest.hostId, verdict, '', !verification);
      return true;
    }
    const finished = verification ? requestedOpen.length === 0
      : verdict === 'clean' || review.round >= review.rounds || (review.round > 1 && fresh?.length === 0);
    if (finished) {
      await this.endReview(guest.hostId, verdict);
      return true;
    }
    author.review = { ...author.review, status: 'answering' };
    this.fixParts.set(guest.hostId, new Map());
    this.forgetGiven(guest.hostId);
    // An explicit fix request below already gives the author the selected findings and their context.
    if (card && fresh && !verification) {
      const news = fresh.length === card.findings.length ? card : {
        ...card, findings: fresh, summary: '',
        earlier: card.earlier?.filter(e => e.status !== 'open' || newNotes?.has(e.id)),
      };
      author.inbox = [...author.inbox, roundNews(news)];
    }
    this.rt.saveRecord(guest.hostId);
    if (author.handle?.busy()) this.answerQueued.add(guest.hostId);
    // The turn that answers the findings is about this review: what it asks the user links here.
    author.newsFrom.push(session.id);
    // Sent as a turn of its own, not as news for its next turn: the author is woken even when this
    // Kestrel has no agent process for it yet (after a restart), and a busy author gets it next.
    const answering = author.review;
    let message = card ? roundNotice(card) : findingsText(answering, said);
    if (review.verification) {
      const fixes = retry.map((finding) => ({ finding, number: idNumber(finding.id) }));
      message = [review.verification.feedback, fixAllMessage(fixes, review.reviewer, card?.earlier), fixReportText(review.verification)].filter(Boolean).join('\n\n');
    }
    // The scorecard's findings handed to the part (agent-book/parts.ts): those it is asked to answer, one for findings only in text.
    await this.ws.agentParts.findings(guest.hostId, review.verification ? retry.length : fresh?.length ?? 1);
    // A correction to a session an agent of the book runs says, once, that it may learn from it (shared/agent-brief.ts).
    message = withLearnText(message, await this.rt.learnTextFor((await this.ws.state()).sessions.find((s) => s.id === guest.hostId), 'finding'));
    await this.pass(guest.hostId, async () => {
      if (await this.rt.reply(guest.hostId, message, {}, { fromAgent: true, reviewRun: answering.reviewerId }) === 'queued') {
        const item = author.queue.items.findLast(item => item.fromAgent && item.text === message);
        if (item) this.queuedRoundMessage.set(guest.hostId, item.id);
      }
    }).catch((error: unknown) => this.endReview(guest.hostId, 'findings', { early: 'failed', why: `The session could not be given the findings: ${error instanceof Error ? error.message : String(error)}` }));
    return true;
  }

  /**
   * A round's card: what the reviewer handed over, or, when it was asked to and still answered only
   * in text (`textOnly`), its words as one unstructured finding beside the round before's findings,
   * carried forward since nobody said they were fixed. Null when nothing was handed over or owed.
   */
  private roundCard(reviewerId: string, review: Review, handed: Review['handed'], textOnly: string | null): RoundFindings | null {
    const head = { reviewer: review.reviewer, ...(review.reviewedBy ? { reviewedBy: review.reviewedBy } : {}), reviewerId, round: review.round, rounds: review.rounds, ...(this.lastAgentMessage(reviewerId) ? { at: this.lastAgentMessage(reviewerId)! } : {}) };
    if (handed) return { ...head, verdict: handed.verdict, summary: handed.summary, findings: handed.findings, ...(handed.earlier?.length ? { earlier: handed.earlier } : {}), ...(handed.reviewed ? { reviewed: handed.reviewed } : {}) };
    if (textOnly === null) return null;
    const previous = this.lastRound(this.rt.recordOf(reviewerId)!.guest!.hostId);
    const unknown = earlierUnknown(owedFindings(previous, review.verification?.ids));
    const hostId = this.rt.recordOf(reviewerId)!.guest!.hostId;
    const carried = carryForward(previous, unknown.map((e) => ({ ...e, status: 'open' as const })), []);
    const history = this.reviewRounds(hostId, reviewerId);
    const fresh = newFindings(history, [unstructuredFinding(textOnly, review.reviewer, previous, highestNumber(history))]);
    return { ...head, verdict: 'findings', summary: '', findings: [...carried, ...fresh], ...(unknown.length > 0 ? { earlier: unknown } : {}) };
  }

  /**
   * The review is over. Clean: a line says so. With findings: a card that stays above the message box
   * until the user carries on, and the session needs the user until they act (Matt, 2026-11-24: a
   * warning line scrolls away). Findings warn; they never block.
   */
  private async endReview(authorId: string, verdict: 'clean' | 'findings', ending: string | CutShort = '', post = true, cancelled?: { stopAutopilot: boolean }): Promise<void> {
    const ended = this.rt.recordOf(authorId)?.review;
    if (!ended) return;
    // The scorecard's rounds used on the part's work (agent-book/parts.ts), once, as the review ends.
    if (!this.ending.has(authorId)) await this.ws.agentParts.rounds(authorId, ended.round);
    // Held until what it found is in front of the user: Autopilot looks only once this is done (`reviewHolds`).
    this.ending.add(authorId);
    try {
      await this.closeReview(authorId, verdict, ending, post, cancelled);
    } finally {
      this.ending.delete(authorId);
      // The user may have answered the card while the host was posting the review.
      this.reviewDecided(authorId);
      // Autopilot held while it went on: it looks now rather than at its next interval.
      this.rt.reviewEnded(authorId);
    }
  }

  private async closeReview(authorId: string, verdict: 'clean' | 'findings', ending: string | CutShort, post: boolean, cancelled?: { stopAutopilot: boolean }): Promise<void> {
    const { why: problem, early } = typeof ending === 'string' ? { why: ending, early: undefined } : ending;
    const rec = this.rt.recordOf(authorId);
    if (!rec?.review) return;
    // With findings, "the user has not decided" is stored in the same write as "done", and written out before
    // anything slow (the comment on the request): a restart from here on still holds Autopilot and still owes the card.
    if (!cancelled && rec.review.verification && this.unresolvedRepeat(authorId, rec.review.reviewerId)) {
      // A partial submission can leave a repeat undecided. Keep the workflow pending.
      verdict = 'findings';
    }
    // A run of the account's workflows asks nobody about findings that do not block (`Review.unattended`).
    const askAboutAdvisories = rec.review.verification || (!rec.review.unattended && (rec.review.askBeforeFixing || rec.review.mergeAfterReview));
    const needsDecision = verdict === 'findings' || (askAboutAdvisories && this.lastRound(authorId)?.findings.some((f) => !f.dismissed && !f.fixAsked));
    rec.review = { ...rec.review, status: 'done', verdict, ended: problem ? { why: problem, ...(early ? { early } : {}) } : undefined, pending: needsDecision && !cancelled ? true : undefined };
    this.answerQueued.delete(authorId);
    this.heldFor.delete(authorId);
    this.fixParts.delete(authorId);
      this.forgetGiven(authorId);
    this.queuedRoundMessage.delete(authorId);
    // A round that still waits behind the reviewer's other work is not asked for any more.
    const { reviewerId: readerId } = rec.review;
    this.rt.withdrawQueued(readerId, (this.rt.recordOf(readerId)?.queue.items ?? []).filter((item) => item.roundOf?.authorId === authorId).map((item) => item.id));
    if (cancelled) {
      // Publish the closed receipt before clearing activeReview on the wire. No findings decision
      // or user-attention state is created for an interrupted round.
      const { reviewer, reviewerId, round, lastCard } = rec.review;
      this.rt.showCard(authorId, { type: 'card', id: endIdOf(rec.review), reviewEnd: {
        reviewer, reviewerId, rounds: round, card: lastCard, at: this.lastAgentMessage(reviewerId),
        state: 'closed', problem, ...(early ? { early } : {}),
      } });
      await this.rt.saveRecordNow(authorId);
      if (cancelled.stopAutopilot) await this.rt.autopilot?.turnOff(authorId, problem);
      return this.reviewOver(authorId);
    }
    await this.rt.saveRecordNow(authorId);
    if (problem && rec.review.verification) {
      const pilot = await this.ws.autopilot(authorId);
      if (isWanted(pilot) && rec.review.verification.runId === pilot.runId) await this.rt.autopilot?.turnOff(authorId, problem);
    }
    // The last round's findings are the findings: its card is drawn in full from now on.
    const last = rec.review.lastCard ? rec.messages.find((m) => m.id === rec.review!.lastCard) ?? rec.reviewCards[rec.review.lastCard] : undefined;
    // A fix that could not be verified (the author made no committed or pushed fix): the findings it was for are open
    // again, not "Fix requested", so the card says what went wrong and the user can ask for the fix again.
    const failed = problem && rec.review.verification ? new Set(rec.review.verification.ids) : null;
    const reopened = last?.roundFindings && failed ? last.roundFindings.findings.map((f) => {
      if (!failed.has(f.id) || !f.fixAsked) return f;
      const { fixAsked: _asked, pendingRelay: _relay, ...open } = f;
      return open;
    }) : undefined;
    const changed = !!reopened && reopened.some((f, i) => f !== last!.roundFindings!.findings[i]);
    if (last?.roundFindings && (!last.roundFindings.final || changed)) this.rt.showCard(authorId, { type: 'card', id: (last.id ?? rec.review.lastCard)!, roundFindings: { ...last.roundFindings, ...(changed ? { findings: reopened! } : {}), final: true }, ...(last.at !== undefined ? { at: last.at } : {}) });
    if (needsDecision) {
      // The card first, and stored, then the comment: what it found is in front of the user before anything else.
      const { reviewer, reviewerId, round, lastCard } = rec.review;
      const at = this.lastAgentMessage(reviewerId);
      const end: ReviewEnd = { reviewer, reviewerId, rounds: round, ...(lastCard ? { card: lastCard } : {}), ...(at ? { at } : {}), state: 'open', ...(problem ? { problem } : {}), ...(early ? { early } : {}) };
      this.rt.showCard(authorId, { type: 'card', id: endIdOf(rec.review), reviewEnd: end });
      await this.rt.saveRecordNow(authorId);
      const now = (await this.ws.state()).sessions.find((s) => s.id === authorId);
      if (now && now.state !== 'running' && now.state !== 'attention') await this.ws.setState(authorId, 'attention', reviewEndNote(early, undecidedFindings(rec.messages, end).length), { activity: true });
    }
    // Posted to the pull request when that was asked for; a failure to post is said, and changes nothing else.
    const posted = post && rec.review.comment ? await this.rt.postToRequest(authorId, reviewComment(rec.review)).then((where) => (where ? `Posted to ${where}.` : ''), (error: unknown) => `It could not be posted to the pull request: ${error instanceof Error ? error.message : String(error)}`) : '';
    if (!needsDecision) {
      this.rt.notice(authorId, [reviewEndNotice(rec.review), problem, posted].filter(Boolean).join(' '), 'info');
      // Nothing left for the user to decide: the author's parent and waiters hear now, or when its turn ends.
      return this.reviewOver(authorId);
    }
    if (posted) this.rt.notice(authorId, posted, 'info');
    // It concluded nothing: whoever asked for it hears so now, and does not wait for the user to put the card away.
    if (early) await this.reviewOver(authorId);
  }

  /**
   * A role's part started by the user, from the message box ("Send to Design"): the brief is what
   * they typed, and it runs as a guest in this session's worktree, as a `delegate` with that role
   * would. No card: the user asked. Refused, with why, when the role has no agent, the session has
   * no worktree or is still working, or another session is writing here.
   */
  /**
   * A workflow's role or agent stage (workflows/runner.ts): a session started as `delegate` starts one, with no card, a
   * delegate child of the workflow's lead, in the lead's project and folder (in its worktree, as a guest, where a role
   * part for the caller's own project goes), filed and confined by the rules every child has, in the lead's mode by
   * `childPermission`. `started` is told its id before its first turn can end. Refused with the reason.
   */
  async startStage(leadId: string, stage: { does: StageDoes; brief: string; title: string; auto?: boolean; factory?: string | null; project?: string | null; preset?: string }, started: (id: string) => void): Promise<string> {
    const lead = await this.session(leadId);
    const state0 = await this.ws.state();
    // A run the foreman routed works in the project it chose, not the foreman's (factories/foreman.ts).
    const project = state0.projects.find((p) => p.id === (stage.project ?? lead.startedIn));
    if (!project) throw new Refused('The session the workflow started from has no project.');
    const folder = project.id === lead.startedIn ? project.folders.find((f) => f.id === lead.startedFolderId) : undefined;
    const book = await this.rt.agentBook.inUse();
    let role: string | undefined;
    let agentId: string | undefined;
    const does = stage.does;
    if ('agent' in does) {
      const agent = book.agents.find((a) => a.id === does.agent);
      if (!agent) throw new Refused('The agent the stage names is no longer in the account\'s book.');
      role = agent.def.role;
      agentId = agent.id;
    } else if ('role' in does) role = does.role;
    else throw new Refused('Only a role or agent stage is a session.');
    await this.designRefusal(leadId, [role], book.roles);
    const resolved = await this.resolveTasks(lead, [{ project: project.name, ...(folder ? { folder: folder.path } : {}), brief: stage.brief, role, ...(agentId ? { agentId } : {}), factory: stage.factory ?? null, ...(stage.preset ? { stagePreset: stage.preset } : {}) }], false, project.id);
    await this.ws.checkLimits(leadId, 1, { depth: false });
    const id = randomUUID();
    started(id);
    const title = checkAgentTitles([stage.title.slice(0, 60)]);
    const result = await this.startHere(leadId, lead, resolved, ['titles' in title ? (title.titles[0] ?? null) : null], {}, { messages: [], left: 0 }, null, { id, workflow: true, linked: async () => undefined, ...(stage.auto ? { parentPermission: 'auto' as const } : {}) });
    const first = result.report[0] as { id: string; started: boolean; error?: string } | undefined;
    if (!first?.started) throw new Refused(first?.error ?? 'it could not start.');
    return first.id;
  }

  /**
   * The first stage of a workflow an input started (workflows/inputs/): a session of its own in the project, with no
   * parent, run by the role's or agent's runner as `delegate` would choose it, in Auto, or read-only where the stage says
   * so; never Bypass and never a mode that waits on an approval (Factories design, section 6). It is the workflow's lead.
   * Refused with the reason.
   */
  async startInputLead(projectId: string, stage: { does: StageDoes; brief: string; title: string; readOnly: boolean; factory?: string | null; preset?: string }, started: (id: string) => void): Promise<string> {
    const state = await this.ws.state();
    const project = state.projects.find((p) => p.id === projectId);
    if (!project) throw new Refused('The project the workflow works in is not on this computer.');
    const book = await this.rt.agentBook.inUse();
    const does = stage.does;
    const named = 'agent' in does ? book.agents.find((a) => a.id === does.agent) : null;
    if ('agent' in does && !named) throw new Refused('The agent the stage names is no longer in the account\'s book.');
    const role = named ? named.def.role : 'role' in does ? does.role : null;
    if (!role) throw new Refused('Only a role or agent stage is a session.');
    // Nobody started it: the runner is the role's (or the agent's), and with none, the first connected agent's own choice.
    const caller = { agent: this.rt.availableAgents()[0] ?? 'claude' } as Session;
    const runner = this.runnerFor(caller, { project: project.name, brief: stage.brief, role, ...(named ? { agentId: named.id } : {}), ...(stage.preset ? { stagePreset: stage.preset } : {}) }, await this.rt.whoDoesWhat.current(), false, book, await this.placeOf(project, stage.factory ?? null));
    const id = randomUUID();
    started(id);
    // It is the role's part as a delegated one is (a design stage raises its card, a verify stage hands over claims).
    const roleRun = roleRunOf(runner, stage.brief);
    const session = await this.rt.start({ id, ...ranByOf(runner), agent: runner.agent, projectId: project.id, prompt: stage.brief, model: runner.preset?.model ?? '', permission: stage.readOnly ? 'readonly' : 'auto', ...speedOf(runner), title: stage.title.slice(0, 60), ...(roleRun ? { roleRun } : {}) });
    return session.id;
  }

  async startRole(hostId: string, role: Role, brief: string): Promise<Session> {
    const text = brief.trim();
    if (!text) throw new Refused(`Say what the ${ROLE_LABEL[role]} part is first.`);
    if (role === 'review') throw new Refused('A review is started from the Create pull request form.');
    const state = await this.ws.state();
    const found = state.sessions.find((s) => s.id === hostId);
    if (!found) throw new Refused('No such session.');
    const host = await this.withWorktree(found);
    if (!host.worktreePath || host.worktreeDiscarded) throw new Refused(`${ROLE_LABEL[role]} work is done in a session's worktree, and this session has none.${noWorktreeTail(host)}`);
    if (host.state === 'running' || host.state === 'attention') throw new Refused(`"${host.title}" is still working, and one session writes in a worktree at a time. Send it when this session has finished.`);
    const routed = this.routed(await this.rt.whoDoesWhat.current(), role);
    const runners = routed.runners;
    const first = routed.top;
    if (!first) throw new Refused(`No agent is set for ${ROLE_LABEL[role]}. Choose one in Settings → Models & roles → Who does what.`);
    // The user asked for it here, so the next choice is used without another card, and said.
    const preset = nextRunner(runners, [], this.rt.availableAgents());
    if (!preset) throw new Refused(`${ROLE_LABEL[role]} is set to "${first.name}" (${this.rt.presetWords(first)}), but ${AGENT_LABEL[first.agent]} is not connected${runners.length > 1 ? ', and neither is any of its fallbacks' : ''}.`);
    if (!this.rt.availableAgents().includes(first.agent)) this.rt.notice(hostId, fallbackNotice(role, first, NOT_CONNECTED, preset, false, this.rt.modelName), 'warning');
    else if (routed.moved && preset.id === runners[0]!.id) this.rt.notice(hostId, routedNotice(role, preset, routed.moved, this.rt.modelName), 'info');
    const busy = writerRefusal(this.writerIn(hostId, state.sessions), 1);
    if (busy) throw new Refused(busy);
    const project = state.projects.find((p) => p.id === host.startedIn);
    if (!project) throw new Refused('This session has no project.');
    const folder = project.folders.find((f) => f.id === host.folderId) ?? null;
    await this.ws.checkLimits(hostId, 1, { depth: true });
    const { children } = await this.delegateIn(hostId, [{ projectId: project.id, folderId: folder?.id ?? null, brief: text, agent: preset.agent, title: titleFrom(text), hostId }]);
    const child = children[0]!;
    this.noteStarted(hostId, child.id, 'delegate');
    // What the user typed here is theirs, the newest of their words: a Design part has it there, with no other brief.
    const said = await this.userSaidFor(hostId, text);
    const prompt = role === 'design' ? [guestIntro({ role }, host.title), userSaidText(said, false)].join('\n\n') : `${guestIntro({ role }, host.title)}\n\n${text}`;
    const permission = await this.rt.permissionOf(hostId);
    const launched = await this.rt.launchChild(child, project, folder, prompt, 'delegate', preset.model, permission, { effort: preset.effort, fast: preset.fast }, { guest: guestFor(hostId, { role }), host }, { role, brief: text, tried: runners.slice(0, runners.indexOf(preset) + 1).map((p) => p.id) }, null, carriedOf(said, hostId, { role }));
    if (!launched.ok) throw new Refused(`The ${ROLE_LABEL[role]} session could not start: ${launched.reason}`);
    return child;
  }

  /** The delegate parent to tell about this state of its child, or null: none, a turn the user started or one of a review under way, or already told. */
  private parentToTell(childId: string, state: 'done' | 'attention', state0: Awaited<ReturnType<Workspace['state']>>, inReview = false): string | null {
    const link = state0.links.find((l) => l.childId === childId && l.kind === 'delegate');
    if (!link || !parentHears({ byUser: !isFoldLink(link) && this.rt.recordOf(childId)?.turnByUser === true, inReview })) return null;
    if (this.told.get(childId) === state) return null;
    this.told.set(childId, state);
    return link.parentId;
  }

  /** The delegate parent to tell that the review of its child's work is over, whoever started the turn it ended with: owed once (`reviewPhase`). */
  private reviewParent(childId: string, state0: Awaited<ReturnType<Workspace['state']>>): string | null {
    const link = state0.links.find((l) => l.childId === childId && l.kind === 'delegate');
    if (!link) return null;
    this.told.set(childId, 'done');
    return link.parentId;
  }

  /** A session finished: every wait on it ends. Waiting on the user is not finished, so those stay. The waits that ended. */
  private async endWaits(target: Session, reviewOver = false): Promise<{ waiterId: string; reason: string }[]> {
    // A review that ended early leaves its card for the user, but whoever waited hears of it now.
    if (!reviewOver && isOpenWork(target)) return [];
    const waits = waitsOnTarget(await this.ws.listWaits(), target.id);
    const ended: { waiterId: string; reason: string }[] = [];
    // Dropping is the once-only guard: a second report of the same finish finds nothing to drop.
    for (const wait of waits) if (await this.ws.dropWait(wait.waiterId, target.id)) ended.push({ waiterId: wait.waiterId, reason: wait.reason });
    return ended;
  }

  /**
   * Mark in the caller's conversation where it started another session: a row there, with that
   * session's state and a way to open it. It stays where it happened and scrolls away with the
   * rest; nothing is kept at the end of the conversation once the work is done.
   */
  private noteStarted(callerId: string, childId: string, kind: ChildOrigin): void {
    // Started on the turn that answers a round of findings: its work is part of that answer (`fixUnderWay`).
    this.fixPart(callerId, childId, 0);
    if (kind === 'delegate') this.gave(callerId, childId, childId, 'parent');
    this.rt.showCard(callerId, { type: 'card', id: `started-${childId}`, started: { sessionId: childId, kind } });
  }

  /**
   * `session.report` from the computer a child of a session here runs on (connect/dispatcher.ts): delivered as a child's
   * report on this computer is, once per report id; refused unless this computer started that child there.
   */
  reportFromElsewhere(device: string, a: { reportId: string; fromId: string; toId: string; as: ReportAs; text: string; design?: unknown[]; draftId?: string; completion?: CompletionMode; reportBody?: ReportBody; asks?: string[]; waitId?: string; branch?: ReportedBranch }): Promise<{ delivered: boolean; retry?: true }> {
    if (a.as === 'feedback') return this.feedbackFromElsewhere(device, a);
    // What a Design part drew rides with it (design-reviews.ts): its cards are raised, or it goes on up, before the report
    // counts as delivered, so a card that could not be kept is asked for again, never lost with the report marked done.
    // How a request to another factory went: its outcome is kept for the session that asked before the report counts as
    // delivered (factories/requests.ts `accept`), so a failure after this never loses it.
    const factoryCarried = a.as === 'factory' ? requestCarriedOf(a.text) : null;
    if (factoryCarried) return this.away.receive(device, a, async (_toId, text) => {
      const carried = requestCarriedOf(text);
      // Kept already (`accept`, before the report was consumed): a delivery that fails now is tried again from there.
      if (carried) await this.rt.factoryRequests.received(carried, true).catch((error: unknown) => {
        console.error('[kestrel] could not deliver a request outcome now; it is kept and tried again', error);
        this.rt.factoryRequests.kick();
      });
    }, () => this.rt.factoryRequests.accept(factoryCarried, true));
    if (a.as === 'factory' || a.as === 'factory-note') return this.away.receive(device, a, async (_toId, text) => {
      // How a request to another factory went (factories/requests.ts): its run or session is told by the requests' rule.
      const carried = requestCarriedOf(text);
      if (carried) await this.rt.factoryRequests.received(carried, a.as === 'factory');
    });
    return this.away.receive(device, a, async (toId, _text, fromId, kept) => {
      this.designsKept.delete(a.reportId);
      if (kept?.arrival && !(a.as === 'parent' && a.reportBody?.workflow)) this.heardFrom(toId, fromId, a.as, a.asks ?? []);
      if (!kept?.record) return this.wakeIfIdle(toId);
      // An answer to review findings waited on this session's fix: with no turn from this report, it is looked at now.
      if (this.heldFor.get(toId)?.endsWith(`:${fromId}`)) await this.heldReleased(toId).catch((error: unknown) => console.error('[kestrel] could not look again at a held review', toId, error));
    }, () => this.takeFromElsewhere(a), (kept) => kept.arrival);
  }

  /**
   * The designs that came with a report not marked delivered yet, by its id: their pictures are taken and their cards
   * raised once, so a report asked for again says of them what the first try did.
   */
  private readonly designsKept = new Map<string, ReturnType<SessionRuntime['designs']['received']>>();

  private designsWith(a: { reportId: string; toId: string; design?: unknown[]; draftId?: string }): ReturnType<SessionRuntime['designs']['received']> {
    if (!a.design?.length) return Promise.resolve([]);
    const before = this.designsKept.get(a.reportId);
    if (before) return before;
    const results = this.away.designReceived(a, a.toId);
    const raised = results.length > 0 ? this.rt.designs.received(results, a.toId) : Promise.resolve([]);
    this.designsKept.set(a.reportId, raised);
    raised.catch(() => this.designsKept.delete(a.reportId));
    return raised;
  }

  /**
   * A report from another computer, taken in for the session it is for (`SessionRuntime.arrive`), which is written as it is
   * marked delivered: one that could not be is asked for again.
   */
  private async takeFromElsewhere(a: { reportId: string; fromId: string; toId: string; as: ReportAs; text: string; design?: unknown[]; draftId?: string; completion?: CompletionMode; reportBody?: ReportBody; asks?: string[]; branch?: ReportedBranch }): Promise<{ record: boolean; arrival: Arrival | null }> {
    const { reportId: receipt, fromId, toId, text } = a;
    const raised = await this.designsWith(a);
    const card = a.reportBody ? reportCard(fromId, text, a.reportBody) : legacyReport({ author: 'agent', notice: 'info', text });
    if (a.as === 'parent' && a.reportBody?.workflow) {
      return { record: false, arrival: await this.rt.arrive(toId, { text, card, receipt, as: 'workflow', archived: 'keep' }) };
    }
    // The session a Design part reports to is told to look here, at its copies of the screenshots.
    const gated = checksDesigns(await this.rt.whoDoesWhat.current());
    const looks = raised.filter((d) => d.result.designerId === fromId).map((d) => lookText(this.shotsHere(d.result, toId), d.home, gated));
    // Designs from further down came up with it: their cards are new, so not signed off.
    const below = unsignedLine(raised.filter((d) => d.result.designerId !== fromId).map((d) => d.result.title));
    if (below) looks.push(below);
    // A part on another computer (shared/own-worktree.ts): its parent is told it comes back by merge_part.
    if (a.branch && (await this.ws.elsewhere()).children.some((c) => c.childId === fromId && c.parentId === toId && c.part)) looks.push(partElsewhereReportLine(MERGE_TOOL));
    const shown = card && looks.length ? { ...card, metadata: [card.metadata, ...looks].join('\n') } : card;
    // A pass carried up that raised no card (signed off, nothing new) is nothing to act on: it wakes nobody.
    const record = a.completion === 'record' && raised.length === 0;
    return { record, arrival: await this.rt.arrive(toId, { text: [text, ...looks].join('\n'), card: shown, fromId, receipt, as: record ? 'record' : 'wake', archived: 'drop' }) };
  }

  /** A result whose screenshots were carried into `sessionId`'s attachments, named by where each is on this computer. */
  private shotsHere(result: DesignResult, sessionId: string): DesignResult {
    const shots = result.shots.map((s) => {
      const file = s.kind === 'attachment' ? this.rt.attachments.file(sessionId, s.ref) : null;
      return file ? { ...s, kind: 'raw' as const, ref: file.path } : s;
    });
    return { ...result, shots };
  }

  /** A design card's note for a designer on another computer (design-reviews.ts): null when sent, else why not. */
  relayDesignNoteElsewhere(designerId: string, note: string, relayId: string): Promise<string | null> {
    return this.away.relayDesignNote(designerId, note, relayId);
  }

  /**
   * What the user told `childId` about its work, for the session that started it, on whichever computer that runs. It is
   * stored when this resolves: with that session here (an archived one has it once restored), or held for its computer
   * until that one has kept it. `wake`: news it acts on, as a report is; otherwise, and always for a workflow's stage
   * (its lead hears how the run ends), it waits for the session's next turn and starts none. `noticeIn`: the session
   * here that says so if the other computer refuses it. Null when kept, else why not.
   */
  async tellFeedback(starterId: string, childId: string, text: string, wake: boolean, noticeIn: string): Promise<string | null> {
    const away = await this.away.whereRuns(starterId);
    if (away) {
      await this.rt.elsewhereReports.holdFeedback(childId, away, boundFeedback(text), wake, noticeIn);
      return null;
    }
    const wakes = wake && !this.rt.workflowRunner.isStage(childId);
    if (!(await this.rt.keepFeedback(starterId, childId, boundFeedback(text), wakes))) return NO_CONVERSATION;
    if (wakes) await this.wakeIfIdle(starterId);
    return null;
  }

  /**
   * Held feedback from another computer: refused unless a session here started that child, and kept with that session
   * before the report counts as delivered, so one that could not be stored is asked for again.
   */
  private async feedbackFromElsewhere(device: string, a: { reportId: string; fromId: string; toId: string; as: ReportAs; text: string; completion?: CompletionMode }): Promise<{ delivered: boolean; retry?: true }> {
    if (!(await this.startedBy(a.toId, a.fromId))) throw new Refused('That session did not start the session this feedback is about.');
    const wakes = a.completion !== 'record' && !this.rt.workflowRunner.isStage(a.fromId);
    return this.away.receive(device, a, async (toId, _text, _fromId, kept) => {
      if (!kept) throw new Refused(NO_CONVERSATION);
      if (wakes) await this.wakeIfIdle(toId);
    }, () => this.rt.arrive(a.toId, { text: a.text, fromId: a.fromId, receipt: a.reportId, as: wakes ? 'wake' : 'record', archived: 'keep' }), (arrival) => arrival);
  }

  /** Whether `starterId` delegated `childId`, here or on another computer. */
  private async startedBy(starterId: string, childId: string): Promise<boolean> {
    const link = await this.ws.storedStartLink(childId);
    return (link?.kind === 'delegate' && link.parentId === starterId) || this.away.isChildElsewhere(starterId, childId);
  }

  /** The user's feedback on review findings in `childId`, already sent there, told to the session that started it, if any. Never rejects. */
  async tellFindingsFeedback(childId: string, sent: string): Promise<void> {
    try {
      const state = await this.ws.state();
      const child = state.sessions.find((s) => s.id === childId);
      if (!child) return;
      const link = await this.ws.storedStartLink(childId);
      const parentId = link ? (link.kind === 'delegate' ? link.parentId : null) : (await this.ws.elsewhere()).parents.find((p) => p.childId === childId)?.parentId;
      if (!parentId) return;
      const why = await this.tellFeedback(parentId, childId, findingsFeedbackText(child, sent), false, childId);
      if (why) this.rt.notice(childId, `Your feedback reached this session, but the session that started it could not be told: ${why}`, 'warning');
    } catch (error) {
      console.error('[kestrel] could not tell the parent of the user’s feedback on findings', childId, error);
    }
  }

  /** Approval gives the starter a turn even if its agent process has not been opened since restart. */
  async wakeForDesignApproval(starterId: string, designer: ApprovedDesign): Promise<string | undefined> {
    const away = await this.away.whereRuns(starterId);
    return away ? this.away.approveDesign(away, designer) : this.receiveDesignApproval(starterId, designer);
  }

  /** A desk can relay approval only to the session that delegated the design. */
  async receiveDesignApprovalFromElsewhere(starterId: string, designer: ApprovedDesign): Promise<string | undefined> {
    if (!(await this.startedBy(starterId, designer.id))) {
      throw new Refused('That session did not delegate this design.');
    }
    // A workflow's design stage here: the designer is told and its run moves, as a stage approved on its own computer is.
    // Comments given with the approval go to the run first, for the stage after it, and never to the designer.
    if (this.rt.workflowRunner.isStage(designer.id)) {
      if (designer.comments) await this.rt.workflowRunner.approvedWith(designer.id, designer.comments);
      await this.rt.reply(designer.id, designApprovedForStageText, {}, { fromAgent: true });
      return undefined;
    }
    return this.receiveDesignApproval(starterId, designer);
  }

  private async receiveDesignApproval(starterId: string, designer: ApprovedDesign): Promise<string | undefined> {
    const starter = await this.session(starterId);
    // Parts queued behind this design start on their own now (scope-of-work/queue.ts): the orchestrator is told, so it does not ask for them again.
    const queued = (await this.ws.scopes.scope(starterId)).queued.filter((p) => p.design);
    const startsNow = queued.length > 0 ? ` ${queuedStartLine(queued.map((p) => p.title))}` : '';
    const rec = await this.rt.queueNews(starter, designAnsweredText('approved', designer) + startsNow, designer.id, undefined, true);
    this.rt.scopeQueue.soon();
    if (!rec) throw new Refused('That session has no conversation to resume.');
    // Approval is an explicit user action. It can resume a stopped orchestrator while its queued messages stay held.
    rec.stopped = false;
    return this.drainInbox(starterId, true);
  }

  /** Why a part of this role from `callerId` is refused by the design gate or the pass limit (shared/design-gate.ts), or null. */
  private async designRefusal(callerId: string, names: readonly (string | null | undefined)[], roles: readonly RoleDef[] = BUILT_IN_ROLES): Promise<void> {
    for (const kind of new Set(names.map((name) => kindOf(name, roles)))) {
      const why = kind === 'build' || kind === 'design' ? await this.rt.designs.refusal(callerId, kind) : null;
      if (why) throw new Refused(why);
    }
  }

  /**
   * `heard`: what the report is to `parentId` (its child's, or a turn it asked for, with the requests of its that
   * turn did). An answer to review findings that
   * waited on it (`fixUnderWay`) is no longer owed it from the moment the report is in the session's hands, and before
   * the turn that reads it can start: that turn's end, however soon, finds nothing owed, and one that ends before the
   * report arrived still waits. `receipt`: its id, when it may be sent again: one that was given already is not given twice.
   */
  async deliver(parentId: string, text: string, fromId?: string, record = false, card?: ReportCard, heard?: { as: string; asks?: readonly string[] }, receipt?: Receipt): Promise<void> {
    const parent = (await this.ws.state()).sessions.find((s) => s.id === parentId);
    if (!parent) return;
    if (record) {
      await this.rt.recordCompletion(parent, text, card);
      if (fromId && heard) this.heardFrom(parentId, fromId, heard.as, heard.asks);
      return;
    }
    const rec = await this.rt.queueNews(parent, text, fromId, card, true, receipt);
    if (fromId && heard) this.heardFrom(parentId, fromId, heard.as, heard.asks);
    if (!rec) return;
    // Written now, not on the record's timer: a stop from here on finds it at the next start, and wakes for it then.
    await this.rt.storeNews(parentId, rec);
    await this.wakeIfIdle(parentId);
  }

  /** A workflow outcome is independent of the turn that launched it. The worker can be
   * offline or silent when it finishes. Use the existing parent relationship and outbox
   * without pushing a branch or settling a separate request for the worker's turn. */
  async reportWorkflow(starter: string, parent: string, result: string): Promise<void> {
    const state = await this.ws.state();
    const link = state.links.find(l => l.childId === starter && l.kind === 'delegate');
    if (link?.parentId !== parent || isWorkflowLink(link)) return;
    const session = state.sessions.find(s => s.id === starter) ?? state.archived.sessions.find(s => s.id === starter);
    if (!session) return;
    const said = reportOf(result);
    const text = `[Kestrel] Workflow result from "${session.title}" (${starter}).${REPORT_BODY_PREFIX}${said}`;
    const body: ReportBody = {
      title: session.title, workflow: true, start: text.length - said.length,
      length: Math.min(result.length, REPORT_MAX), ...(result.length > REPORT_MAX ? { truncated: true } : {}),
    };
    const own = new Set(state.sessions.map(s => s.id));
    const away = await this.away.recipient(starter, parent, 'parent', own);
    if (away) return this.rt.elsewhereReports.send(starter, away, text, [], false, body);
    await this.rt.deliverWorkflowResult(parent, text, reportCard(starter, text, body));
  }

  /** Wakes wait: Kestrel is starting (no agent can reach its tools yet) or stopping. What arrives meanwhile is queued. */
  private wakesHeld = false;
  private closing = false;

  /** `closing`: Kestrel is stopping, so they are not released again. */
  holdWakes(closing = false): void {
    this.wakesHeld = true;
    this.closing ||= closing;
  }

  /** Kestrel is ready for agents: the sessions whose reports were queued before it stopped, or while it started, are woken once each. */
  async releaseWakes(): Promise<void> {
    await this.rt.workflowRunner.learnStages().catch((error: unknown) => console.error('[kestrel] could not read which sessions are stages', error));
    if (this.closing) return;
    this.wakesHeld = false;
    const owed = new Set(await this.ws.wakesOwed());
    for (const session of (await this.ws.state()).sessions) {
      if (!owed.has(session.id) || session.state !== 'done' || session.stopped) continue;
      try {
        if (await this.rt.recordFor(session)) await this.wakeIfIdle(session.id);
      } catch (error) {
        console.error('[kestrel] could not wake', session.id, error);
      }
    }
  }

  /**
   * The one rule of when Kestrel may start a turn in a session for news it was sent: it finished, nothing is running or
   * about to run in it, and it waits on nobody. An agent process is not needed: after a restart there is none until the
   * first turn, and the turn starts it. One the user stopped, or whose turn a restart cut off, waits for the user.
   * `resume`: the user's own approval, which starts a stopped one too. A workflow's stage with no process is its run's
   * to go on with (WorkflowRunner.boot); only a workflow's outcome (`WakeOwed`) wakes one.
   */
  private mayWake(rec: Live, session: Session, { resume = false } = {}): boolean {
    if (session.state !== 'done' || rec.stopped || rec.waking || rec.claims > 0 || isWorking(rec)) return false;
    if (rec.pendingInput.size > 0 || rec.keptSteps.size > 0) return false;
    if (resume) return true;
    if (this.wakesHeld || session.stopped) return false;
    return rec.handle !== null || (rec.agentSessionId !== null && (rec.wakeOwed === 'workflow' || !this.rt.workflowRunner.isStage(session.id)));
  }

  /** Gives a session the reports queued for it when it may be woken (`mayWake`); otherwise it hears on its next turn. */
  async wakeIfIdle(parentId: string): Promise<void> {
    if (this.rt.recordOf(parentId)?.wakeOwed) await this.drainInbox(parentId);
  }

  /** Give an idle session the news that queued up while it was busy. One turn for all of it. */
  async drainInbox(parentId: string, resume = false): Promise<string | undefined> {
    const rec = this.rt.recordOf(parentId);
    if (!rec) {
      if (resume) throw new Refused('That session has no conversation to resume.');
      return;
    }
    if (rec.inbox.length === 0) return;
    const parent = (await this.ws.state()).sessions.find((s) => s.id === parentId);
    if (rec.inbox.length === 0) return;
    if (!parent) {
      if (resume) throw new Refused('That session is no longer open.');
      return;
    }
    if (!this.mayWake(rec, parent, { resume })) {
      if (!resume) return;
      return rec.pendingInput.size > 0 || rec.keptSteps.size > 0
        ? 'The orchestrator is waiting for an answer and will receive the approval on its next turn.'
        : 'The orchestrator will receive the approval on its next turn.';
    }
    try {
      await this.wake(parentId, rec);
    } catch (error) {
      if (resume) throw error;
      console.error('[kestrel] could not wake', parentId, error);
      // Refused because a turn began meanwhile: that turn's end gives it the news.
      if (isWorking(rec)) return;
      this.rt.notice(parentId, wakeFailed(error instanceof Error ? error.message : String(error)), 'error');
      await this.rt.storeNews(parentId, rec);
    }
  }

  /** Start the turn, with whatever is in the inbox when it begins. `rec.waking` is set before anything is awaited. */
  private async wake(sessionId: string, rec: Live): Promise<void> {
    const turn = this.rt.reply(sessionId, rec.inbox.map(inboxText).join('\n'), {}, { notice: true, inbox: true });
    rec.waking = turn.then(() => undefined, () => undefined);
    try {
      await turn;
    } finally {
      rec.waking = null;
    }
  }

  // ---- stopping and moving ---------------------------------------------------------------

  /** Stopping a workstream stops every session it points at, and what those started. */
  async stopWorkstream(workstreamId: string): Promise<number> {
    const [state, view] = await Promise.all([this.ws.state(), this.ws.view()]);
    const workstream = state.workstreams.find((w) => w.id === workstreamId);
    if (!workstream) throw new Refused('No such workstream.');
    // Its sessions and what they started on every computer, as the account draws them (Matt, 2026-12-20).
    const ids = new Set<string>();
    for (const sessionId of workstream.sessionIds) for (const id of subtreeIds(sessionId, view.links)) ids.add(id);
    return this.rt.stopSessions([...ids]);
  }

  /** Stopping a folder stops every session in its tree, on whichever computer of the account each runs. */
  async stopGroup(groupId: string): Promise<number> {
    const view = await this.ws.view();
    const ids = new Set<string>();
    for (const s of view.sessions) if (s.groupId === groupId) for (const id of subtreeIds(s.id, view.links)) ids.add(id);
    return this.rt.stopSessions([...ids]);
  }

  /** Ask the agent to write the summary for a manual move. Null when it cannot be asked. */
  async draftSummary(sessionId: string, projectName: string): Promise<string | null> {
    try {
      if (!(await this.rt.snapshot(sessionId))) return null;
      if (isWorking(this.rt.recordOf(sessionId))) throw new Refused('The session is still working. Stop it first, or write the summary yourself.');
      const finished = this.rt.awaitTurn(sessionId);
      await this.rt.reply(sessionId, SUMMARY_ASK(projectName), {}, { notice: true });
      await finished;
      return this.rt.lastAgentText(sessionId) || null;
    } catch (error) {
      if (error instanceof Refused && /still working/.test(error.message)) throw error;
      return null;
    }
  }

  /** A session's last message as another session is told it (`reportOf`), from its record or, with no agent this run, from storage. */
  /**
   * The user's words a session started by `starterId` now is given (shared/user-said.ts): what the starter was given, then
   * what the user typed in its conversation up to now, and `typedNow` when the user typed the start itself (a form).
   */
  private async userSaidFor(starterId: string, typedNow?: string): Promise<UserSaid> {
    const rec = this.rt.recordOf(starterId);
    const stored = rec ? null : await this.ws.storedDetail(starterId);
    const given = rec ? rec.userSaid : sanitizeUserSaid(stored?.userSaid);
    const messages = rec ? rec.messages : (stored?.messages ?? []);
    return userSaidOf(given, typedNow ? [...messages, { author: 'you', text: typedNow }] : messages);
  }

  private async lastReport(sessionId: string): Promise<string> {
    await this.rt.snapshot(sessionId);
    // A session with no agent behind it this run (sample data, one never reopened) has its conversation stored only.
    const said = this.rt.lastAgentText(sessionId) || lastAgentTextOf((await this.ws.storedDetail(sessionId))?.messages ?? []);
    return reportOf(said);
  }

  /** "Move to project": the same operation as the handoff tool, started by Matt. */
  /** `groupId`: a group in that project (or the Sessions list) for the new session; absent, it follows the usual rule. */
  async manualMove(sessionId: string, projectId: string, summary: string, groupId?: string | null): Promise<Session> {
    const session = await this.session(sessionId);
    const state = await this.ws.state();
    const project = state.projects.find((p) => p.id === projectId);
    if (!project) throw new Refused('No such project.');
    const text = summary.trim();
    if (!text) throw new Refused('Write a summary for the new session first.');
    if (isWorking(this.rt.recordOf(sessionId))) throw new Refused('The session is still working. Stop it first.');
    if (project.id === (session.landedIn ?? session.startedIn)) throw new Refused(`This session is already in ${project.name}.`);
    const folder = defaultFolder(project);
    if (folder) this.rt.checkPlainFolderFree(project, folder, state.sessions);
    const assignment = await this.rt.assignmentForMove(session, project, text);
    const child = await this.ws.handoff(sessionId, { projectId, agent: assignment?.runner?.agent, ranBy: assignment?.ranBy, folderId: folder?.id ?? null, summary: text, title: titleFrom(text), markParentDone: true, ...(groupId === undefined ? {} : { groupId }) });
    this.noteStarted(sessionId, child.id, 'handoff');
    // The user typed the summary: it is the newest of their words the new session carries.
    const launched = await this.rt.launchChild(child, project, folder, text, 'handoff', assignment?.runner?.model ?? this.rt.recordOf(sessionId)?.settings.model ?? '', await this.rt.permissionOf(sessionId), assignment?.runner ?? {}, undefined, assignment?.roleRun ?? null, null, carriedOf(await this.userSaidFor(sessionId, text), sessionId, null));
    this.rt.notice(sessionId, `You moved this work to "${child.title}" in ${project.name}.`, 'info');
    if (!launched.ok) throw new Refused(`The new session was created but could not start: ${launched.reason}`);
    return child;
  }
}

/** What a session is told about another's turn, by why it is told (`turnReports`). */
/** Who stopped a session with `stop_session`, and why. */
interface StoppedBy {
  sessionId: string;
  title: string;
  reason: string;
}

/** What `ask_session` tells the caller once the work is sent. */
function askSent(title: string, id: string, queued: boolean, machine: string | null, completion?: CompletionMode): string {
  const report = completion === 'record' ? 'A successful completion is recorded for your next turn.' : 'You will be told when it finishes that turn.';
  return `Sent to "${title}" (${id})${machine ? ` on ${machine}` : ''}${queued ? '; it is busy and gets the message when its turn ends' : ''}. It makes the change in its own worktree. ${report} Do not make the change yourself.`;
}

/** What the session asked is given: work from a peer, in its own worktree. */
const askText = (fromTitle: string, fromId: string, message: string): string => `[Kestrel] The session "${fromTitle}" (${fromId}) asks you to do this in your worktree, since only you change it:\n\n${ASSIGNMENT_GUIDANCE}\n\n${message}`;

function bodyOf(title: string, envelope: string, answer: string, said: string): ReportBody | undefined {
  if (!said) return;
  const marker = envelope.indexOf(REPORT_BODY_PREFIX + said);
  if (marker < 0) return;
  return { title, start: marker + REPORT_BODY_PREFIX.length, length: Math.min(answer.length, REPORT_MAX), ...(answer.length > REPORT_MAX ? { truncated: true } : {}) };
}

/** `outcome`: how a review of its work ended, when this is the one report of that (`reviewOutcome`). */
/** `reviewAsked`: told as the session that asked for the review of its work (`askedBy`). */
export function reportText(as: ReportRole, child: Session, t: { state: 'done' | 'attention'; detail: string; said: string; where: string; waitReason: string; stopped?: StoppedBy; outcome?: string; reviewAsked?: boolean }): string {
  const name = `"${child.title}" (${child.id})`;
  const last = t.said ? `${REPORT_BODY_PREFIX}${t.said}` : '';
  if (t.stopped) {
    const by = stoppedPhrase(t.stopped.title, t.stopped.reason);
    if (as === 'waiter') return `[Kestrel] The session ${name}, which you were waiting on (${t.waitReason}), ${by}.${last}`;
    if (as === 'asker') return `[Kestrel] The session ${name} that you asked ${by} before it finished.${last}`;
    return `[Kestrel] Your delegated session ${name} in ${t.where} ${by}.${last}`;
  }
  if (as === 'asker' && t.reviewAsked && t.outcome) return reviewAskedReport(name, t.outcome, last);
  const needs = `needs attention (${t.detail}). The user has to act on it; you cannot answer for it.`;
  const ended = t.outcome ? `, and ${t.outcome}` : '.';
  if (as === 'waiter') return `[Kestrel] The session ${name}, which you were waiting on (${t.waitReason}), finished${ended}${last}`;
  if (as === 'asker') return t.state === 'done' ? `[Kestrel] The session ${name} finished the turn you asked it for${ended}${last}` : `[Kestrel] The session ${name} that you asked ${needs}`;
  return t.state === 'done' ? `[Kestrel] Your delegated session ${name} in ${t.where} finished${ended}${last}` : `[Kestrel] Your delegated session ${name} in ${t.where} ${needs}`;
}
