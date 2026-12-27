// Delegating to another computer of the account (Matt, 2026-11-29; docs/designs/worker-nodes.md section 11, "As
// built"): a `delegate` task, or a `spawn`, may name a `machine`. Kestrel, not the agent, makes the caller's work
// reachable first (commit, push, read the SHA), the child starts there through `session.start` carrying the link, the
// branch and the exact commit, and when its turn ends the computer it runs on tells the caller's computer, which
// delivers the report as a local child's is delivered.
//
// Everything decided here is pure: which computer a name means, what the caller's worktree needs before the start,
// the records both computers keep, the lines the agents read and every refusal's words. The carriers
// (server/src/delegate-elsewhere/) only read facts from git and the account and carry the step out.
import { CHILD_FEEDBACK_MAX } from './child-feedback.ts';
import { minuteLabel, DEFAULT_TIMEOUT_MINUTES, validTimeoutMinutes } from '../core/session-timeout.ts';
import { readReportBody, type ReportBody } from './delegation-report.ts';
import { DESIGN_RESULTS_MAX, sanitizeDesignResult, type DesignResult } from '../reviews/design-review.ts';
import type { Link, SessionState } from '../core/model.ts';
import type { Machine } from '../computers/machines.ts';
import { asHeldLeadEvent, asHeldTicketAnswer, asRunTicketArgs, RUN_LEAD_OUTBOX_MAX, type HeldLeadEvent, type HeldTicketAnswer, type RunTicketArgs } from '../workflows/run-lead.ts';
import { partViewElsewhere, sanitizePartElsewhere, sanitizeReportedBranch, withReportedBranch, type PartElsewhere, type PartView, type ReportedBranch } from './own-worktree.ts';

// ---- naming a computer ---------------------------------------------------------------------

/** Letters and digits only, lower case: "Mac mini", "mac-mini" and "MacMini" are one name. */
const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

export type ComputerMatch = { here: true } | { machine: Machine } | { refusal: string };

/** "Mac mini, Worker node 1" */
const namesOf = (machines: readonly Machine[]): string => machines.map((m) => m.name).join(', ');

/**
 * Which computer `given` names, forgivingly: by its name as the account shows it, ignoring case, spaces and
 * punctuation; failing that, the one computer whose name contains it (or is contained in it). This computer's own name
 * means here. Refused, with the list of names, when it matches none or several. `others`: the account's other
 * computers this one can ask; `here`: this computer's name, null with no account.
 */
export function matchComputer(given: string, here: string | null, others: readonly Machine[]): ComputerMatch {
  const wanted = plain(given);
  if (!wanted) return { refusal: `machine is empty. Name one of your account's computers${others.length ? `: ${namesOf(others)}` : ''}, or leave it out to run the work here.` };
  if (here === null) return { refusal: NOT_CONNECTED_HERE };
  if (plain(here) === wanted) return { here: true };
  const exact = others.filter((m) => plain(m.name) === wanted);
  if (exact.length === 1) return { machine: exact[0]! };
  const near = exact.length > 1 ? exact : others.filter((m) => plain(m.name).includes(wanted) || wanted.includes(plain(m.name)));
  if (near.length === 1) return { machine: near[0]! };
  if (near.length > 1) return { refusal: `"${given}" could be ${near.map((m) => m.name).join(' or ')}. Name one of them exactly.` };
  if (others.length === 0) return { refusal: `No other computer of your account can be asked from ${here}, so there is nowhere else to run it. Run it here.` };
  return { refusal: `No computer of your account is called "${given}". Its other computers: ${namesOf(others)}.` };
}

export const NOT_CONNECTED_HERE = 'Kestrel Connect is not connected on this computer, so no other computer can be asked. Run the work here, or tell the user to switch Kestrel Connect on.';

// ---- what the caller's worktree needs before the start --------------------------------------

/** What the plan is decided from, read from the caller's worktree and settings by the carrier. */
export interface CallerFacts {
  /** The task is for the caller's own project: its work goes along. Another project starts from its base there. */
  sameProject: boolean;
  project: string;
  machine: string;
  /** The caller's project is kept off Kestrel Connect. */
  keptOff: boolean;
  /** The caller works in a plain folder, not a git repository. */
  plainFolder: boolean;
  /** The caller has a worktree of its own that still exists. */
  worktree: boolean;
  /** The branch its worktree is on; null when on none. */
  branch: string | null;
  /** The branch `origin`'s HEAD names, and the branch its worktree was cut from: both are base branches. */
  bases: readonly string[];
  origin: boolean;
  /** A merge, rebase, cherry-pick or revert under way in the worktree. */
  underWay: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | null;
  /** Files changed and not committed. */
  dirty: boolean;
}

export type CallerPlan = { kind: 'base' } | { kind: 'push'; branch: string; commit: boolean } | { kind: 'refused'; reason: string };
/** The same rule's answer for a part in a worktree of its own on this computer (`ownBranchPlan`). */
export type OwnPlan = { kind: 'branch'; branch: string; commit: boolean } | { kind: 'refused'; reason: string };

/**
 * What Kestrel does before a task starts on another computer. Another project: nothing; it starts from that project's
 * base there, as the New session box would. The caller's own project: the caller's branch goes to `origin` (committed
 * first when files are changed), never forced and never a base branch, and the child starts at that commit. Each case
 * that cannot be carried out is refused with what to do.
 *
 */
export function callerPlan(f: CallerFacts): CallerPlan {
  if (!f.sameProject) return { kind: 'base' };
  const plan = branchRule(f, false);
  return plan.kind === 'refused' ? plan : { kind: 'push', branch: plan.branch, commit: plan.commit };
}

/**
 * The same rule for a part in a worktree of its own on this computer (shared/own-worktree.ts): nothing is pushed, so
 * being kept off Kestrel Connect and having no `origin` do not matter; the rest holds as it is (commit first when files
 * are changed, then the part starts at that commit).
 */
export const ownBranchPlan = (f: Omit<CallerFacts, 'sameProject' | 'machine' | 'keptOff' | 'origin'>): OwnPlan => branchRule({ ...f, sameProject: true, machine: '', keptOff: false, origin: true }, true);

/** The one rule both answer from: the caller's branch, or why it cannot be used. */
function branchRule(f: CallerFacts, own: boolean): OwnPlan {
  const refused = (reason: string): OwnPlan => ({ kind: 'refused', reason });
  const there = own ? 'a worktree of its own' : f.machine;
  if (!own && f.keptOff) return refused(`${f.project} is kept off Kestrel Connect, so its work does not go to other computers. Do this part here, or tell the user it can only run on ${f.machine} once that is changed on the project's Settings tab.`);
  if (f.plainFolder) return refused(`${f.project} is a plain folder here, not a git repository, so there is no branch to send to ${there}. Do this part here.`);
  if (!f.worktree) return refused(`This session has no worktree of its own, so there is no branch of its work to send to ${there}. Do this part here.`);
  if (!own && !f.origin) return refused(`${f.project} has no \`origin\` here, so ${f.machine} cannot get this session's work. Do this part here, or tell the user to add an \`origin\` and push.`);
  if (f.underWay) return refused(`A ${f.underWay} is under way in this worktree. Finish it or abort it, then delegate again.`);
  if (!f.branch) return refused(own ? 'This worktree is on no branch, so there is no branch for the part to come back to. Check out a branch of your own, then delegate again.' : `This worktree is on no branch, so there is nothing Kestrel can push for ${f.machine}. Check out a branch of your own, then delegate again.`);
  if (f.bases.includes(f.branch)) return refused(own ? `This session is on \`${f.branch}\`, a base branch of ${f.project}, and Kestrel never commits your work onto a base branch to branch a part from it. Work on a branch of your own, or do this part here.` : `This session is on \`${f.branch}\`, a base branch of ${f.project}, and Kestrel never pushes a base branch for another computer. Work on a branch of your own, or do this part here.`);
  return { kind: 'branch', branch: f.branch, commit: f.dirty };
}

/** The commit Kestrel makes of the caller's changed files before pushing: a plain conventional message naming the task. */
export function commitMessage(title: string, machine: string): string {
  const what = title.replace(/\s+/g, ' ').trim().slice(0, 60);
  return `chore: work so far, before "${what}" runs on ${machine.replace(/\s+/g, ' ').trim().slice(0, 40)}`;
}

/** A push `origin` refused: nothing was started. */
export const pushRefused = (branch: string, machine: string, said: string): string =>
  `Could not push \`${branch}\` to \`origin\` for ${machine}: ${said.trim() || 'git did not say why.'} Nothing was started there. Bring the branch up to date with \`origin/${branch}\` and delegate again, or do this part here.`;

/** The worktree left the branch the start was planned, and perhaps approved, for: nothing was committed, pushed or started. */
export const branchChanged = (planned: string, now: string | null, machine: string): string =>
  `This worktree was on \`${planned}\` when this was asked and is on ${now ? `\`${now}\`` : 'no branch'} now, so nothing was committed, pushed or started on ${machine}. Check out the branch you mean, then delegate again.`;

/** Files changed since the start was planned with nothing to commit: committing them was never said, and leaving them out would split the call's parts. */
export const changedSince = (branch: string): string =>
  `Files changed in this worktree after this was asked, when \`${branch}\` had nothing to commit, so nothing was committed, pushed or started. Delegate again to send them too, or commit or undo them first.`;

/** A commit git refused: nothing was pushed or started. */
export const commitRefused = (said: string): string => `Kestrel could not commit this session's changes before sending them: ${said.trim() || 'git did not say why.'} Nothing was pushed or started. Commit them yourself, then delegate again.`;

// ---- the start there -------------------------------------------------------------------------

/** The link a start carries: the session that asked for it, on the computer that sent the request. */
export interface ElsewhereLink {
  /** The starter chain on the sending computer allowed command inheritance at delegation. */
  inheritsCommands?: true;
  completion?: import('../agents/turn-reports.ts').CompletionMode;
  parentId: string;
  parentTitle: string;
  /** The caller's computer, as the account names it: for the child's first line and its report's words. */
  computer: string;
  kind: 'delegate';
  /** How many delegate links are above the caller on its computer: the depth limit counts across computers. */
  depth: number;
}

/** Where a child starts when it carries its caller's work: the branch and the exact commit pushed to `origin`. */
export interface ElsewhereFrom {
  branch: string;
  sha: string;
}

export const SHA = /^[0-9a-f]{40,64}$/;
export const shortSha = (sha: string): string => sha.slice(0, 7);

/** The `[Kestrel]` line before the child's brief: where it starts from and who asked for it. */
export function startLine(link: Pick<ElsewhereLink, 'parentTitle' | 'computer'>, from: ElsewhereFrom | null): string {
  const who = `"${link.parentTitle}" on ${link.computer}`;
  return from
    ? `[Kestrel] You start from \`${from.branch}\` at ${shortSha(from.sha)}, which ${who} pushed to \`origin\` just before starting you; your worktree is a branch of your own cut from that commit. When you finish, commit your work: Kestrel pushes your branch and tells ${who}.`
    : `[Kestrel] ${who} started you from this project's base. When you finish, commit your work: Kestrel pushes your branch and tells ${who}.`;
}

/** The commit a start names is not on that branch on `origin` as the receiving computer fetched it. */
export const notOnBranch = (from: ElsewhereFrom, here: string): string => `${shortSha(from.sha)} is not on \`${from.branch}\` on \`origin\` as ${here} fetched it, so nothing was started. Push it there and delegate again.`;

/** The branch could not be fetched there. */
export const fetchFailed = (branch: string, here: string, said: string): string => `${here} could not fetch \`${branch}\` from \`origin\`: ${said.trim() || 'git did not say why.'} Nothing was started.`;

/** A role the receiving computer has presets for, none of which can run there now. */
export const noRunnerThere = (role: string, first: string, here: string, more: boolean): string =>
  `${role} work on ${here} is set to run on "${first}", but its agent cannot run there now${more ? ', and neither can any of its fallbacks' : ''}. Nothing was started. Do this part here, or tell the user to sign that agent in on ${here}.`;

/** What the tool says of a role task sent to another computer: never a guest there. */
export const notAGuest = (machine: string): string => `It runs on ${machine} in a worktree of its own, not in this session's worktree: it starts from what Kestrel pushed and its own commits come back as a branch.`;

/** Desk only: a phone's start never carries a link, a branch, a role or a title. */
export const DELEGATE_FROM_PHONE = 'Work is delegated to another computer by a session at a desk, not from a phone.';

// ---- the report back -------------------------------------------------------------------------

/** What the report adds when the child made commits: the branch and commit the parent fetches. */
export function branchLine(branch: string, sha: string, pushed: boolean, failed: string | null): string {
  if (failed) return `Its commits are on \`${branch}\` at ${shortSha(sha)} on the computer it ran on, not on \`origin\`: ${failed}`;
  return pushed ? `Its commits are on \`${branch}\` at ${shortSha(sha)} on \`origin\`: fetch that branch and merge it to take them.` : `It made no commits.`;
}

/** Most report text a `session.report` carries: a report (REPORT_MAX) and its lines. */
export const REPORT_TEXT_MAX = 8000;

/** What a phone is told when it asks what one session asks of another (`ask_session`, `send_note`, `wait_for`, `stop_session`). */
export const BETWEEN_SESSIONS_FROM_PHONE = 'What one session asks of another goes between the computers of the account, never from a phone.';

// ---- the records each computer keeps --------------------------------------------------------
//
// Links and waits between sessions are stored with foreign keys to both sessions, so one to a session on another
// computer is not one of them. Each computer keeps its side of every relation across computers in this one record
// (the setting `delegates-elsewhere`, through the Persistence facade), bounded:
//
// - `children`: on a caller's computer, the children it started on other computers.
// - `parents`: on a child's computer, the session on another computer that started it.
// - `listeners`: on the computer a session runs on, the sessions on other computers that asked it for work
//   (`ask_session`) or wait on it (`wait_for`): who is told when its turn ends.
// - `expects`: on the asker's or waiter's computer, what it expects to hear about, so a report is accepted only for a
//   relation this computer made; also a review one of its sessions started of a session there (`review`, issue 141).
// - `outbox`: reports held for another computer until it answered; one path for a parent, an asker and a waiter.
// - `delivered`: the report ids delivered here, so a report sent again is delivered once.

/**
 * Who a report is for, as `turnReports` says it (shared/turn-reports.ts); `review`: the session that asked for a review
 * of the work of a session on another computer by naming it (issue 141), told once how the review ended. The computer
 * the reviewed session runs on knows that asker from the review's own record (`Review.askedFrom`), not a listener.
 */
export type ReportAs = 'parent' | 'asker' | 'waiter' | 'review' | 'factory' | 'factory-note' | 'feedback';
/**
 * `factory`: how a request a session here sent to another factory ended (shared/factory-requests.ts), said once by the
 * computer that took it, about its arrival; `factory-note`: what it says before that (routed to a run, or waiting on the
 * user), which leaves the expectation in place for the end.
 * `feedback`: what the user told a session about its work, for the session that started it (child-feedback.ts). It is no
 * turn's end, so it settles nothing, and it may come from the computer that holds the card rather than the child's.
 */
export const REPORT_AS: readonly ReportAs[] = ['parent', 'asker', 'waiter', 'review', 'factory', 'factory-note', 'feedback'];
/** The longest text of a report: the user's own words may run longer than what a turn's end says. */
export const reportTextMax = (as: unknown): number => (as === 'feedback' ? CHILD_FEEDBACK_MAX : REPORT_TEXT_MAX);

export const lostWorkerNote = (name: string, minutes = DEFAULT_TIMEOUT_MINUTES) => `No response from ${name} for ${minuteLabel(minutes)}. Kestrel will check the turn when the worker reconnects.`;

/** On the caller's computer: a child it started on another computer. */
export interface ChildElsewhere {
  /** The last unreachable running revision, retained across a restart for a guarded stop. */
  timeoutMinutes?: number;
  timedOutActivityAt?: number;
  foldId?: string;
  childId: string;
  parentId: string;
  machine: Machine;
  title: string;
  project: string;
  startedAt: number;
  /** The workstream it joined here, when the split made or joined one; drawn in it from this record. */
  workstreamId?: string;
  /** The last report's text, for `session_status`. */
  lastReport?: string;
  /**
   * A Design or Build part for the caller's own project (shared/own-worktree.ts): where it branched from, its branch
   * and head from its last report, how the last `merge_part` went. Absent on every other child.
   */
  part?: PartElsewhere;
}

/** On the child's computer: the session on another computer that started it. */
export interface ParentElsewhere {
  /** The starter chain on the sending computer allowed command inheritance at delegation. */
  inheritsCommands?: true;
  foldId?: string;
  completion?: import('../agents/turn-reports.ts').CompletionMode;
  childId: string;
  parentId: string;
  parentTitle: string;
  machine: Machine;
  depth: number;
}

/** On the computer `targetId` runs on: a session on another computer to tell when its turn ends. */
export interface ListenerElsewhere {
  targetId: string;
  whoId: string;
  whoTitle: string;
  machine: Machine;
  as: 'asker' | 'waiter';
  /** What the waiter waits for. */
  reason?: string;
  /** Which wait this is (`ExpectElsewhere.waitId`): only its own cancellation ends it. Absent from an older Kestrel. */
  waitId?: string;
  at: number;
}

/** On the asker's or waiter's computer: a session on another computer this one asked, waits on, or asked a review of. */
export interface ExpectElsewhere {
  whoId: string;
  targetId: string;
  targetTitle: string;
  machine: Machine;
  as: 'asker' | 'waiter' | 'review' | 'fold' | 'factory';
  reason?: string;
  /** For a wait: the workstream it is shown in. */
  workstreamId?: string;
  /** For a wait: the last removal of that workstream known when it was declared (`Workstream.removals`); a later one of either session ended it. */
  removalsSeen?: number;
  /** For a wait: its own id, kept on both computers, so a cancellation that arrives late never ends a newer wait between the same two. Absent where the other computer's Kestrel knows none. */
  waitId?: string;
  /** For an asker: the ids of its requests to that session still to be reported on (`withAsk`); absent where the request carried none. */
  asks?: string[];
  at: number;
}

/** A request to another factory answered once: who asked, about which arrival, of which computer. */
export interface AnsweredFactory {
  targetId: string;
  whoId: string;
  machineId: string;
}
export const ANSWERED_FACTORY_MAX = 200;

/** A report held for a session on another computer until that computer answered. */
export interface HeldReport {
  reportBody?: ReportBody;
  completion?: import('../agents/turn-reports.ts').CompletionMode;
  id: string;
  /** The session the report is about (here). */
  fromId: string;
  /** The session it is for, and the computer that session runs on. */
  toId: string;
  machine: Machine;
  as: ReportAs;
  text: string;
  /** To an asker: the ids of its requests this report settles (done in the turn it reports, or removed from the queue). */
  asks?: string[];
  /** The wait of that session's that ended with this report, whichever way it is told (`ExpectElsewhere.waitId`). */
  waitId?: string;
  at: number;
  /** What Design parts drew, riding up with it (design-reviews.ts); their screenshots are files on this computer, sent ahead. */
  design?: DesignResult[];
  /** To a parent: the child's branch and commit when its turn ended, and whether they are on `origin`. */
  branch?: ReportedBranch;
  /** The session here whose conversation says so when that computer refuses it, when that is not `fromId`. */
  noticeIn?: string;
}

export interface FoldRelease {
  machine: string;
  childId: string;
  foldId: string;
  side: 'parent' | 'child';
}

export function holdFoldRelease(record: ElsewhereRecord, release: FoldRelease): ElsewhereRecord {
  return { ...record, releases: [...(record.releases ?? []).filter((r) => r.foldId !== release.foldId), release] };
}

/** A session taken out of a workstream by hand. */
export interface LeftWorkstream {
  workstreamId: string;
  sessionId: string;
  /** It runs on another computer, whose heads say it; without this it is this computer's own, named only while published. */
  away?: true;
}

/** A session's last removal from a workstream held here, kept past Undo (`Workstream.removals`). */
export interface RemovedFromWorkstream extends LeftWorkstream {
  n: number;
}

export interface ElsewhereRecord {
  releases?: FoldRelease[];
  children: ChildElsewhere[];
  /** Sessions taken out of a workstream held here that its tables do not hold (`Workspace.removeFromWorkstream`). Newest last, bounded. */
  left?: LeftWorkstream[];
  /** The last removal of each session, whether or not it was put back. Newest last, bounded. */
  removals?: RemovedFromWorkstream[];
  parents: ParentElsewhere[];
  listeners: ListenerElsewhere[];
  expects: ExpectElsewhere[];
  /**
   * Requests to another factory already answered with a final outcome (`as` factory), by arrival, asker and the computer
   * that took them: a later outcome of the same request (its run reopened by Retry stage) is still accepted from that
   * computer, and its generation decides whether it is new (factories/requests.ts `accept`). Newest last, bounded.
   */
  answeredFactory?: AnsweredFactory[];
  outbox: HeldReport[];
  delivered: string[];
  /** On a run's computer: events of runs for their leads on other computers, held until answered (shared/run-lead.ts). */
  leadOutbox?: HeldLeadEvent[];
  /** On a lead's computer: the `run.lead` keys carried out here, so one sent again is carried out once. */
  leadDelivered?: string[];
  /** On a lead's computer: ticket step cards' answers held for the run's computer until answered (`run.ticket`). */
  ticketOutbox?: HeldTicketAnswer[];
  /** On a run's computer: ticket step cards' answers from the lead's computer, read by the step as its card. */
  ticketAnswers?: RunTicketArgs[];
}

export const NO_ELSEWHERE: ElsewhereRecord = { children: [], parents: [], listeners: [], expects: [], outbox: [], delivered: [] };
/** Entries kept per list, oldest dropped first; report ids remembered; reports held. */
export const ELSEWHERE_MAX = 500;
const DELIVERED_MAX = 500;
const OUTBOX_MAX = 200;
/**
 * The held reports, written or read back: of the ordinary ones the newest `OUTBOX_MAX`, and all of the user's own words
 * (`feedback`), which neither go for being old nor take an ordinary report's place.
 */
function boundOutbox(outbox: readonly HeldReport[]): HeldReport[] {
  const kept = new Set(outbox.filter((x) => x.as !== 'feedback').slice(-OUTBOX_MAX));
  return outbox.filter((x) => x.as === 'feedback' || kept.has(x));
}

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max = 500): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
const machineOf = (v: unknown): Machine | null => {
  const r = obj(v);
  const id = r && str(r.id, 200);
  return r && id ? { id, name: str(r.name, 200) ?? 'another computer' } : null;
};
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.flatMap((x) => (obj(x) ? [obj(x)!] : [])) : []);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const relation = (v: unknown): 'asker' | 'waiter' | null => (v === 'asker' || v === 'waiter' ? v : null);
const expected = (v: unknown): ExpectElsewhere['as'] | null => (v === 'fold' || v === 'review' || v === 'factory' ? v : relation(v));
const optional = <K extends string>(key: K, v: unknown, max = 500): { [k in K]?: string } => (str(v, max) ? ({ [key]: v } as { [k in K]: string }) : {});

const partOf = (v: unknown): { part?: PartElsewhere } => { const part = sanitizePartElsewhere(v); return part ? { part } : {}; };

/** The stored record as read back; anything that cannot be read is left out. */
export function asElsewhereRecord(raw: unknown): ElsewhereRecord {
  const r = obj(raw);
  if (!r) return NO_ELSEWHERE;
  const children = list(r.children).flatMap((o): ChildElsewhere[] => {
    const childId = str(o.childId, 200);
    const parentId = str(o.parentId, 200);
    const machine = machineOf(o.machine);
    if (!childId || !parentId || !machine) return [];
    return [{ childId, parentId, machine, ...optional('foldId', o.foldId, 200), title: str(o.title) ?? 'Session', project: str(o.project) ?? '', startedAt: num(o.startedAt), ...(validTimeoutMinutes(o.timeoutMinutes) ? { timeoutMinutes: o.timeoutMinutes } : {}), ...(num(o.timedOutActivityAt) ? { timedOutActivityAt: num(o.timedOutActivityAt) } : {}), ...optional('workstreamId', o.workstreamId, 200), ...(typeof o.lastReport === 'string' ? { lastReport: o.lastReport.slice(0, REPORT_TEXT_MAX) } : {}), ...partOf(o.part) }];
  });
  const parents = list(r.parents).flatMap((o): ParentElsewhere[] => {
    const childId = str(o.childId, 200);
    const parentId = str(o.parentId, 200);
    const machine = machineOf(o.machine);
    if (!childId || !parentId || !machine) return [];
    return [{ childId, parentId, ...(o.inheritsCommands === true ? { inheritsCommands: true as const } : {}), ...optional('foldId', o.foldId, 200), parentTitle: str(o.parentTitle) ?? 'Session', machine, ...(o.completion === 'record' ? { completion: 'record' as const } : {}), depth: typeof o.depth === 'number' && Number.isInteger(o.depth) && o.depth >= 0 ? Math.min(o.depth, 20) : 0 }];
  });
  const listeners = list(r.listeners).flatMap((o): ListenerElsewhere[] => {
    const targetId = str(o.targetId, 200);
    const whoId = str(o.whoId, 200);
    const machine = machineOf(o.machine);
    const as = relation(o.as);
    if (!targetId || !whoId || !machine || !as) return [];
    return [{ targetId, whoId, whoTitle: str(o.whoTitle) ?? 'Session', machine, as, ...optional('reason', o.reason), ...optional('waitId', o.waitId, 200), at: num(o.at) }];
  });
  const expects = list(r.expects).flatMap((o): ExpectElsewhere[] => {
    const whoId = str(o.whoId, 200);
    const targetId = str(o.targetId, 200);
    const machine = machineOf(o.machine);
    const as = expected(o.as);
    if (!whoId || !targetId || !machine || !as) return [];
    if (as === 'fold' && num(o.at) < Date.now() - 5 * 60_000) return [];
    return [{ whoId, targetId, targetTitle: str(o.targetTitle) ?? 'Session', machine, as, ...optional('reason', o.reason), ...optional('workstreamId', o.workstreamId, 200), ...(num(o.removalsSeen) > 0 ? { removalsSeen: num(o.removalsSeen) } : {}), ...optional('waitId', o.waitId, 200), ...(as === 'asker' && idsOf(o.asks).length ? { asks: idsOf(o.asks) } : {}), at: num(o.at) }];
  });
  const outbox = list(r.outbox).flatMap((o): HeldReport[] => {
    const id = str(o.id, 200);
    const fromId = str(o.fromId, 200);
    const toId = str(o.toId, 200);
    const machine = machineOf(o.machine);
    const as = REPORT_AS.find((x) => x === o.as);
    if (!id || !fromId || !toId || !machine || !as || typeof o.text !== 'string') return [];
    const design = (Array.isArray(o.design) ? o.design : []).map(sanitizeDesignResult).filter((d): d is DesignResult => d !== null).slice(0, DESIGN_RESULTS_MAX);
    const text = o.text.slice(0, reportTextMax(as));
    const noticeIn = str(o.noticeIn, 200);
    const body = readReportBody(o.reportBody, o.text);
    const reportBody = body && o.text.length > text.length ? { ...body, truncated: true } : body;
    const branch = sanitizeReportedBranch(o.branch);
    return [{ id, fromId, toId, machine, as, text, ...(noticeIn ? { noticeIn } : {}), ...(branch ? { branch } : {}), ...(reportBody ? { reportBody } : {}), ...(o.completion === 'record' ? { completion: 'record' as const } : {}), ...(idsOf(o.asks).length ? { asks: idsOf(o.asks) } : {}), ...optional('waitId', o.waitId, 200), at: num(o.at), ...(design.length ? { design } : {}) }];
  });
  const delivered = (Array.isArray(r.delivered) ? r.delivered : []).filter((d): d is string => typeof d === 'string').slice(-DELIVERED_MAX);
  const releases = list(r.releases).flatMap((v): FoldRelease[] => {
    const machine = str(v.machine, 200), childId = str(v.childId, 200), foldId = str(v.foldId, 200);
    return machine && childId && foldId && (v.side === 'parent' || v.side === 'child') ? [{ machine, childId, foldId, side: v.side }] : [];
  });
  const leadOutbox = (Array.isArray(r.leadOutbox) ? r.leadOutbox : []).map(asHeldLeadEvent).filter((e): e is HeldLeadEvent => e !== null).slice(-RUN_LEAD_OUTBOX_MAX);
  const ticketOutbox = (Array.isArray(r.ticketOutbox) ? r.ticketOutbox : []).map(asHeldTicketAnswer).filter((e): e is HeldTicketAnswer => e !== null).slice(-RUN_LEAD_OUTBOX_MAX);
  const ticketAnswers = (Array.isArray(r.ticketAnswers) ? r.ticketAnswers : []).map(asRunTicketArgs).filter((e): e is RunTicketArgs => e !== null).slice(-RUN_LEAD_OUTBOX_MAX);
  const answeredFactory = list(r.answeredFactory).flatMap((o): AnsweredFactory[] =>
    typeof o.targetId === 'string' && typeof o.whoId === 'string' && typeof o.machineId === 'string' && o.targetId.length <= 200 && o.whoId.length <= 200 && o.machineId.length <= 200
      ? [{ targetId: o.targetId, whoId: o.whoId, machineId: o.machineId }] : []).slice(-ANSWERED_FACTORY_MAX);
  const leadDelivered = (Array.isArray(r.leadDelivered) ? r.leadDelivered : []).filter((d): d is string => typeof d === 'string' && d.length <= 200).slice(-DELIVERED_MAX);
  const left = list(r.left).flatMap((o): LeftWorkstream[] => {
    const workstreamId = str(o.workstreamId, 200), sessionId = str(o.sessionId, 200);
    return workstreamId && sessionId ? [{ workstreamId, sessionId, ...(o.away === true ? { away: true as const } : {}) }] : [];
  }).slice(-ELSEWHERE_MAX);
  const removals = list(r.removals).flatMap((o): RemovedFromWorkstream[] => {
    const workstreamId = str(o.workstreamId, 200), sessionId = str(o.sessionId, 200), n = num(o.n);
    return workstreamId && sessionId && n > 0 ? [{ workstreamId, sessionId, ...(o.away === true ? { away: true as const } : {}), n }] : [];
  }).slice(-ELSEWHERE_MAX);
  return { ...(releases.length ? { releases } : {}), ...(left.length ? { left } : {}), ...(removals.length ? { removals } : {}), ...(leadOutbox.length ? { leadOutbox } : {}), ...(leadDelivered.length ? { leadDelivered } : {}), ...(answeredFactory.length ? { answeredFactory } : {}), ...(ticketOutbox.length ? { ticketOutbox } : {}), ...(ticketAnswers.length ? { ticketAnswers } : {}), children: children.slice(-ELSEWHERE_MAX), parents: parents.slice(-ELSEWHERE_MAX), listeners: listeners.slice(-ELSEWHERE_MAX), expects: expects.slice(-ELSEWHERE_MAX), outbox: boundOutbox(outbox), delivered };
}

/** What its last report said of its branch: a merge that was under way when that came leaves it. */
const reportedOf = (part: PartElsewhere | undefined): Partial<PartElsewhere> => (part?.head ? { head: part.head, ...(part.branch ? { branch: part.branch } : {}), ...(part.pushed !== undefined ? { pushed: part.pushed } : {}) } : {});

/** `record` with a part's record changed (how a merge went); the same record when there is no such part. */
export const withPartElsewhere = (record: ElsewhereRecord, childId: string, part: PartElsewhere): ElsewhereRecord | null =>
  record.children.some((c) => c.childId === childId && c.part) ? { ...record, children: record.children.map((c) => (c.childId === childId ? { ...c, part: { ...part, ...reportedOf(c.part) } } : c)) } : null;

/**
 * The sessions as a window draws them, each part on another computer with where it stands (`part`, by `partState`
 * through `partViewElsewhere`): its state from its head, its branch from its last report, that computer's name. The
 * same array when there is no such part in sight.
 */
export function withPartsElsewhere<S extends { id: string; state: SessionState; part?: PartView }>(sessions: readonly S[], record: ElsewhereRecord): readonly S[] {
  const parts = new Map(record.children.flatMap((c) => (c.part ? [[c.childId, c] as const] : [])));
  if (parts.size === 0 || !sessions.some((s) => parts.has(s.id))) return sessions;
  return sessions.map((s) => {
    const c = parts.get(s.id);
    const part = c?.part ? partViewElsewhere(s.state, c.part, c.machine.name) : undefined;
    return part ? { ...s, part } : s;
  });
}

/** `record` with a child added (replacing one of the same id), the oldest dropped past `ELSEWHERE_MAX`. */
export const withChild = (record: ElsewhereRecord, child: ChildElsewhere): ElsewhereRecord => ({ ...record, children: [...record.children.filter((c) => c.childId !== child.childId), child].slice(-ELSEWHERE_MAX) });
export const withParent = (record: ElsewhereRecord, parent: ParentElsewhere): ElsewhereRecord => ({ ...record, parents: [...record.parents.filter((p) => p.childId !== parent.childId), parent].slice(-ELSEWHERE_MAX) });
export const withoutChild = (record: ElsewhereRecord, childId: string): ElsewhereRecord => ({ ...record, children: record.children.filter((c) => c.childId !== childId) });
export const withoutParent = (record: ElsewhereRecord, childId: string): ElsewhereRecord => ({ ...record, parents: record.parents.filter((p) => p.childId !== childId) });

const sameListener = (a: Pick<ListenerElsewhere, 'targetId' | 'whoId' | 'as'>, b: Pick<ListenerElsewhere, 'targetId' | 'whoId' | 'as'>) => a.targetId === b.targetId && a.whoId === b.whoId && a.as === b.as;
const sameExpect = (a: Pick<ExpectElsewhere, 'targetId' | 'whoId' | 'as'>, b: Pick<ExpectElsewhere, 'targetId' | 'whoId' | 'as'>) => a.targetId === b.targetId && a.whoId === b.whoId && a.as === b.as;

/** A session elsewhere to tell about `targetId` (replacing the same relation), the oldest dropped past the limit. */
export const withListener = (record: ElsewhereRecord, l: ListenerElsewhere): ElsewhereRecord => ({ ...record, listeners: [...record.listeners.filter((x) => !sameListener(x, l)), l].slice(-ELSEWHERE_MAX) });
export const withoutListener = (record: ElsewhereRecord, l: Pick<ListenerElsewhere, 'targetId' | 'whoId' | 'as'>): ElsewhereRecord => ({ ...record, listeners: record.listeners.filter((x) => !sameListener(x, l)) });
export const withExpect = (record: ElsewhereRecord, e: ExpectElsewhere): ElsewhereRecord => ({ ...record, expects: [...record.expects.filter((x) => !sameExpect(x, e)), e].slice(-ELSEWHERE_MAX) });
export const withoutExpect = (record: ElsewhereRecord, e: Pick<ExpectElsewhere, 'targetId' | 'whoId' | 'as'>): ElsewhereRecord => ({ ...record, expects: record.expects.filter((x) => !sameExpect(x, e)) });

/** How many request ids one report or expectation may name. */
export const ASKS_MAX = 50;
/** Request ids as stored or sent: strings, bounded. */
export const idsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200).slice(0, ASKS_MAX) : []);

/**
 * One more request to a session on another computer whose report is expected, by its id. Requests to the same session
 * are kept apart, not merged: a turn there may do one of them or several, and its report names those it settles
 * (`withoutAsks`), so a report for one request never uses up the expectation of another, and one turn that did several
 * leaves none behind. With no id (a computer that carries none) there is one expectation, as before.
 */
export function withAsk(record: ElsewhereRecord, e: ExpectElsewhere, askId?: string): ElsewhereRecord {
  const had = record.expects.find((x) => sameExpect(x, e));
  const asks = [...(had?.asks ?? []), ...(askId ? [askId] : [])].slice(-ASKS_MAX);
  const { asks: _was, ...rest } = e;
  return withExpect(record, asks.length ? { ...rest, asks } : rest);
}
/** The requests `settled` are no longer expected; with none named, or none listed, the whole expectation goes. */
export function withoutAsks(record: ElsewhereRecord, e: Pick<ExpectElsewhere, 'targetId' | 'whoId' | 'as'>, settled?: readonly string[]): ElsewhereRecord {
  const had = record.expects.find((x) => sameExpect(x, e));
  if (!had) return record;
  if (!settled?.length || !had.asks?.length) return withoutExpect(record, e);
  const left = had.asks.filter((id) => !settled.includes(id));
  return left.length ? withExpect(record, { ...had, asks: left }) : withoutExpect(record, e);
}

/** A report held for another computer, until it answered. */
export const withHeld = (record: ElsewhereRecord, report: HeldReport): ElsewhereRecord => ({ ...record, outbox: boundOutbox([...record.outbox.filter((x) => x.id !== report.id), report]) });
export const withoutHeld = (record: ElsewhereRecord, reportId: string): ElsewhereRecord => ({ ...record, outbox: record.outbox.filter((x) => x.id !== reportId) });
/** An event for a run's lead on another computer, held until answered, after those held before it. */
export const withLeadEvent = (record: ElsewhereRecord, event: HeldLeadEvent): ElsewhereRecord => ({ ...record, leadOutbox: [...(record.leadOutbox ?? []).filter((x) => x.args.key !== event.args.key), event].slice(-RUN_LEAD_OUTBOX_MAX) });
export const withoutLeadEvent = (record: ElsewhereRecord, key: string): ElsewhereRecord => ({ ...record, leadOutbox: (record.leadOutbox ?? []).filter((x) => x.args.key !== key) });
/** A ticket card's answer held for the run's computer, and taken off once answered. */
export const withTicketAnswerHeld = (record: ElsewhereRecord, held: HeldTicketAnswer): ElsewhereRecord => ({ ...record, ticketOutbox: [...(record.ticketOutbox ?? []).filter((x) => x.args.key !== held.args.key), held].slice(-RUN_LEAD_OUTBOX_MAX) });
export const withoutTicketAnswerHeld = (record: ElsewhereRecord, key: string): ElsewhereRecord => ({ ...record, ticketOutbox: (record.ticketOutbox ?? []).filter((x) => x.args.key !== key) });
/** A ticket card's answer taken on the run's computer, the first for its try kept. */
export const withTicketAnswer = (record: ElsewhereRecord, answer: RunTicketArgs): ElsewhereRecord =>
  (record.ticketAnswers ?? []).some((x) => x.key === answer.key || (x.run === answer.run && x.attempt === answer.attempt)) ? record : { ...record, ticketAnswers: [...(record.ticketAnswers ?? []), answer].slice(-RUN_LEAD_OUTBOX_MAX) };
/** A key carried out here, remembered so the same key sent again is carried out once. */
export const withLeadDelivered = (record: ElsewhereRecord, key: string): ElsewhereRecord => ({ ...record, leadDelivered: [...(record.leadDelivered ?? []).filter((d) => d !== key), key].slice(-DELIVERED_MAX) });

/** What a `session.report` from `device` is, by what this computer made: who it goes to, or why it is refused. */
export type ReportVerdict = { deliver: true; record: ElsewhereRecord } | { deliver: false; already: true } | { deliver: false; refusal: string };

/** The words for a report no relation here asked for. */
export const NOBODY_TO_TELL = 'No session here started, asked or waits on that session, so there is nobody here to tell.';

/**
 * Whether a report from `device` about `fromId` for `toId` is one this computer asked for: a child it started there
 * (`parent`), a session there one of its sessions asked for work (`asker`), waits on (`waiter`) or asked a review of
 * (`review`). Each report id is
 * delivered once; an ask or a wait is answered once, so its expectation goes with it. A report that was held may arrive
 * after its wait was cleared and a new one declared between the two: it answers only the wait it names (`waitId`), and a
 * report told in another role (its parent, an asker) settles the wait it names too. The record after, when it goes.
 */
export function reportVerdict(record: ElsewhereRecord, device: string, a: { reportId: string; fromId: string; toId: string; as: ReportAs; text: string; asks?: readonly string[]; waitId?: string; branch?: ReportedBranch }): ReportVerdict {
  if (record.delivered.includes(a.reportId)) return { deliver: false, already: true };
  // Its branch and head are kept with a part this computer started there, whoever here the report is for, so `merge_part`
  // fetches exactly that commit (shared/own-worktree.ts). It is a fact of the part: who may merge it stays as it was.
  const branched = (c: ChildElsewhere): ChildElsewhere => (a.branch && c.part && c.childId === a.fromId && c.machine.id === device ? { ...c, part: withReportedBranch(c.part, a.branch) } : c);
  const waitNamed = (e: ExpectElsewhere) => a.waitId !== undefined && e.as === 'waiter' && e.waitId === a.waitId && e.targetId === a.fromId && e.whoId === a.toId && e.machine.id === device;
  const done = (next: ElsewhereRecord): ReportVerdict => ({ deliver: true, record: { ...next, children: a.branch ? next.children.map(branched) : next.children, ...(next.expects.some(waitNamed) ? { expects: next.expects.filter((e) => !waitNamed(e)) } : {}), delivered: [...next.delivered, a.reportId].slice(-DELIVERED_MAX) } });
  if (a.as === 'parent') {
    const child = record.children.find((c) => c.childId === a.fromId && c.parentId === a.toId && c.machine.id === device);
    if (!child) {
      // The running child can finish between its computer writing the fold and the acknowledgement arriving here.
      const approved = record.expects.some((e) => e.as === 'fold' && e.targetId === a.fromId && e.whoId === a.toId && e.machine.id === device);
      return approved ? done(record) : { deliver: false, refusal: NOBODY_TO_TELL };
    }
    return done({ ...record, children: record.children.map((c) => (c === child ? { ...c, lastReport: a.text } : c)) });
  }
  // Whether that session started the other is checked before this (Delegation.feedbackFromElsewhere): it may be a link here.
  if (a.as === 'feedback') return done(record);
  const as = a.as === 'factory-note' ? 'factory' : a.as;
  const expect = record.expects.find((e) => e.as === as && e.targetId === a.fromId && e.whoId === a.toId && e.machine.id === device && (as !== 'waiter' || e.waitId === a.waitId));
  if (!expect) {
    // A request answered before, from the computer that took it: a later outcome of it (Retry stage) is still accepted.
    const answered = as === 'factory' && (record.answeredFactory ?? []).some((x) => x.targetId === a.fromId && x.whoId === a.toId && x.machineId === device);
    return answered ? done(record) : { deliver: false, refusal: NOBODY_TO_TELL };
  }
  // A request's notes come before its end, which alone answers it. One of several requests to a session answered: the rest are still expected.
  if (a.as === 'factory') return done(withAnsweredFactory(withoutExpect(record, expect), { targetId: expect.targetId, whoId: expect.whoId, machineId: device }));
  return done(a.as === 'factory-note' ? record : a.as === 'asker' ? withoutAsks(record, expect, a.asks) : withoutExpect(record, expect));
}

const withAnsweredFactory = (record: ElsewhereRecord, x: AnsweredFactory): ElsewhereRecord => ({
  ...record,
  answeredFactory: [...(record.answeredFactory ?? []).filter((y) => !(y.targetId === x.targetId && y.whoId === x.whoId && y.machineId === x.machineId)), x].slice(-ANSWERED_FACTORY_MAX),
});

/** The id the link to a session on another computer is known by in this computer's links: never a stored link's. */
export const ELSEWHERE_LINK = 'elsewhere|';
export const isElsewhereLink = (link: Pick<Link, 'id'>): boolean => link.id.startsWith(ELSEWHERE_LINK);

/**
 * The links to parents on other computers, for this computer's sessions that have them (`own`): each child is drawn,
 * filed and confined as a delegate child, and its head names its parent.
 */
export function parentLinks(record: ElsewhereRecord, own: ReadonlySet<string>): Link[] {
  return record.parents.filter((p) => own.has(p.childId)).map((p) => ({ id: p.foldId ? `${ELSEWHERE_LINK}fold|${p.foldId}` : `${ELSEWHERE_LINK}${p.childId}`, parentId: p.parentId, childId: p.childId, kind: 'delegate' }));
}

/** The links to this computer's children on other computers: for who may note, stop or archive whom, never stored or filed. */
export function childLinks(record: ElsewhereRecord): Link[] {
  return record.children.map((c): Link => ({ id: `${ELSEWHERE_LINK}child|${c.childId}`, parentId: c.parentId, childId: c.childId, kind: 'delegate' }));
}

/** A session taken out of a workstream, and whether it runs on another computer. */
export interface Leaving {
  sessionId: string;
  away: boolean;
}

/**
 * `leaving` taken out of the workstream: the first by hand, the others with it, as they are drawn in it only through it.
 * The waits across computers that name one of them end: those declared here come off the record and are answered
 * (`ended`), and a session of the workstream elsewhere that waits on one here is no longer told. A wait declared on
 * another computer is that one's to end, by the removal's number.
 */
export function withRemoval(record: ElsewhereRecord, workstream: { id: string; sessionIds: readonly string[] }, leaving: readonly [Leaving, ...Leaving[]]): { record: ElsewhereRecord; ended: ExpectElsewhere[] } {
  const workstreamId = workstream.id;
  const out = new Set(leaving.map((l) => l.sessionId));
  const members = new Set([...workstream.sessionIds, ...out]);
  const entry = (l: Leaving): LeftWorkstream => ({ workstreamId, sessionId: l.sessionId, ...(l.away ? { away: true } : {}) });
  const others = <T extends LeftWorkstream>(entries: readonly T[] | undefined, gone: (id: string) => boolean): T[] => (entries ?? []).filter((x) => !(x.workstreamId === workstreamId && gone(x.sessionId)));
  const n = Math.max(0, ...(record.removals ?? []).filter((x) => x.workstreamId === workstreamId).map((x) => x.n)) + 1;
  const ended = record.expects.filter((e) => e.as === 'waiter' && e.workstreamId === workstreamId && (out.has(e.whoId) || out.has(e.targetId)));
  return {
    ended,
    record: {
      ...record,
      left: [...others(record.left, (id) => id === leaving[0].sessionId), entry(leaving[0])].slice(-ELSEWHERE_MAX),
      removals: [...others(record.removals, (id) => out.has(id)), ...leaving.map((l) => ({ ...entry(l), n }))].slice(-ELSEWHERE_MAX),
      expects: record.expects.filter((e) => !ended.includes(e)),
      listeners: record.listeners.filter((l) => !(l.as === 'waiter' && members.has(l.whoId) && members.has(l.targetId) && (out.has(l.whoId) || out.has(l.targetId)))),
    },
  };
}

/** `sessionId` put back in the workstream. That it was taken out once stays said (`removals`): the waits ended then do not return. */
export function withPutBack(record: ElsewhereRecord, workstreamId: string, sessionId: string): ElsewhereRecord {
  return { ...record, left: (record.left ?? []).filter((x) => !(x.workstreamId === workstreamId && x.sessionId === sessionId)) };
}

/** Nothing said of a workstream that is gone. */
export function withoutWorkstream(record: ElsewhereRecord, workstreamId: string): ElsewhereRecord {
  const others = <T extends LeftWorkstream>(entries: readonly T[] | undefined): T[] => (entries ?? []).filter((x) => x.workstreamId !== workstreamId);
  return { ...record, left: others(record.left), removals: others(record.removals) };
}

/** The sessions of other computers this computer's heads may name in a workstream: its parts there, and those taken out of one. */
export function namedElsewhere(record: ElsewhereRecord): Set<string> {
  return new Set([...record.children.map((c) => c.childId), ...[...(record.left ?? []), ...(record.removals ?? [])].flatMap((x) => (x.away ? [x.sessionId] : []))]);
}

/** Each workstream with the children on other computers that joined it, after its own sessions, and those taken out of it. */
export function withChildrenElsewhere<W extends { id: string; sessionIds: string[] }>(workstreams: readonly W[], record: ElsewhereRecord): W[] {
  if (!record.children.some((c) => c.workstreamId) && !record.left?.length && !record.removals?.length) return [...workstreams];
  return workstreams.map((w) => {
    const left = (record.left ?? []).filter((x) => x.workstreamId === w.id).map((x) => x.sessionId);
    const added = record.children.filter((c) => c.workstreamId === w.id && !w.sessionIds.includes(c.childId) && !left.includes(c.childId)).map((c) => c.childId);
    const removals = (record.removals ?? []).filter((x) => x.workstreamId === w.id).map(({ sessionId, n }) => ({ sessionId, n }));
    if (added.length === 0 && left.length === 0 && removals.length === 0) return w;
    return { ...w, sessionIds: [...w.sessionIds, ...added], ...(left.length > 0 ? { left } : {}), ...(removals.length > 0 ? { removals } : {}) };
  });
}

/** The waits on sessions on other computers that sessions here declared, as the workstream page shows waits. */
export function waitsElsewhere(record: ElsewhereRecord): { workstreamId: string; waiterId: string; targetId: string; reason: string; createdAt: number }[] {
  return record.expects.flatMap((e) => (e.as === 'waiter' && e.workstreamId ? [{ workstreamId: e.workstreamId, waiterId: e.whoId, targetId: e.targetId, reason: e.reason ?? '', createdAt: e.at }] : []));
}

/**
 * What the delegation limits are counted over, across computers: this computer's sessions and links, its children on
 * other computers (live while their head says so), and above a child whose parent is elsewhere as many levels as that
 * parent had there.
 */
export function limitsOver<S extends { id: string; state: SessionState }>(sessions: readonly S[], links: readonly Link[], record: ElsewhereRecord, headState: (id: string) => SessionState | null): { sessions: (S | { id: string; state: SessionState })[]; links: Link[] } {
  const own = new Set(sessions.map((s) => s.id));
  const children = record.children.filter((c) => !own.has(c.childId));
  const up = record.parents.filter((p) => own.has(p.childId)).flatMap((p) => {
    const chain: Link[] = [{ id: `${ELSEWHERE_LINK}${p.childId}`, parentId: p.parentId, childId: p.childId, kind: 'delegate' }];
    let below = p.parentId;
    for (let i = 0; i < p.depth; i++) {
      const above = `${ELSEWHERE_LINK}up|${p.parentId}|${i}`;
      chain.push({ id: `${above}|link`, parentId: above, childId: below, kind: 'delegate' });
      below = above;
    }
    return chain;
  });
  return {
    sessions: [...sessions, ...children.map((c) => ({ id: c.childId, state: headState(c.childId) ?? 'done' }))],
    links: [...links, ...children.filter((c) => !links.some((l) => l.childId === c.childId)).map((c): Link => ({ id: `${ELSEWHERE_LINK}child|${c.childId}`, parentId: c.parentId, childId: c.childId, kind: 'delegate' })), ...up],
  };
}

// ---- stopping a session ----------------------------------------------------------------------

/** Longest reason a `stop_session` carries: one line the user reads. */
export const STOP_REASON_MAX = 200;

/** Why `stop_session` refuses before anything is stopped, or null when it may go. `scope`: `archiveScope`'s answer. */
export function stopRefusal(a: { reason: string; scope: 'self' | 'started' | 'workstream' | 'ask'; title: string; running: boolean }): string | null {
  if (a.scope === 'self') return 'That is this session. To stop, end your turn.';
  if (a.scope === 'ask') return `"${a.title}" is not one of your sessions (you did not start it, and it is not in a workstream you lead), so you cannot stop it. Tell the user; they can stop it themselves.`;
  if (!a.reason) return 'Say in a few words why it is stopped (reason): the user reads it in that session.';
  if (a.reason.length > STOP_REASON_MAX) return `The reason is ${a.reason.length} characters; keep it to ${STOP_REASON_MAX}.`;
  if (!a.running) return `"${a.title}" is not running a turn, so there is nothing to stop.`;
  return null;
}

/** The line in the stopped session's conversation: who stopped it, and why. */
export const stoppedLine = (byTitle: string, reason: string): string => `Stopped by the session "${byTitle}": ${reason}`;

/** How a report says the turn was stopped by a session (`stop_session`), not finished: by whom and why. */
export const stoppedPhrase = (byTitle: string, reason: string): string => `was stopped by the session "${byTitle}" (${reason})`;

/** What the stopper is told. */
export const stoppedTold = (title: string, id: string, machine: string | null): string =>
  `Stopped "${title}" (${id})${machine ? ` on ${machine}` : ''}: its turn ended, as the user's Stop ends one, and its conversation says you stopped it and why. Nothing under it was stopped. Send it work with ask_session to carry on.`;

// ---- across computers, in words ------------------------------------------------------------

/** A tool that reaches a session on another computer, as its words name it. */
export type AcrossTool = 'ask_session' | 'send_note' | 'wait_for' | 'stop_session' | 'restore_session' | 'compact_session' | 'session_commands' | 'take_back_messages' | 'delegate';

/**
 * A session id that neither this computer nor the account's view knows. It can be a mistyped id, but it can also be a
 * real session on a computer that has not published its head here yet, or in a project kept off Kestrel Connect, so
 * the words say both and what to do in each case. `hint` says where the ids come from for the tool.
 */
export const unknownSession = (id: string, hint = 'session_status lists your sessions'): string =>
  `No session ${id} is known on this computer or in the account's view. Check the id (${hint}). If it is right, the session may run on a computer that has not published it here yet, or in a project kept off Kestrel Connect: try again once that computer is connected, or ask the user.`;

/**
 * move_to_project naming a project only another computer of the account has: a session's agent and conversation run on
 * the computer that holds it and cannot move to another (a technical limit, not a rule), so the move is refused and the
 * task goes there by handoff, which starts a session on that computer.
 */
export const movedOnlyByHandoff = (project: string, machine: string): string =>
  `${project} is on ${machine}, not on this computer. This session's agent and conversation run here and cannot move to another computer, so it cannot be moved into that project. Hand the task over with handoff (project "${project}"): Kestrel starts a session for it on ${machine}, and with archive_self the user is asked whether to archive this one.`;

/** session_status for a session the account knows that is not the caller's (`statusScope`). */
export const notYourStatus = (id: string): string =>
  `${id} is not one of your sessions. session_status reports the sessions under you (started with handoff or delegate, on any computer of the account) and those of a workstream you lead.`;

/** A session on another computer this one cannot ask now: the tool is refused, nothing is queued. */
export const notReached = (tool: AcrossTool, title: string, machine: string, said: string): string =>
  `"${title}" runs on ${machine}, which did not take ${tool}: ${said} Nothing was sent or kept to send later. Try again later, or tell the user.`;

/**
 * That computer's Kestrel does not know what the tool asks of it (it answered as it does for an operation not on its
 * list, `unknownThere`): it is older, and must be updated first. Nothing was done there.
 */
export const olderThere = (tool: AcrossTool, title: string, machine: string): string =>
  `"${title}" runs on ${machine}, whose Kestrel is older than this computer's and cannot take ${tool} for a session there. Nothing was sent or done there. Tell the user Kestrel on ${machine} must be updated first.`;
