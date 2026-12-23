// Release lines (docs/designs/release-lines-plan.md, sections B.2 and B.4): the shapes that travel between the server,
// the UI and other computers of the account, the refusals a backport or a push gets, and the argument checks of the
// `release.lines.read`, `release.backport.start` and `release.cut.start` operations. The rules themselves (patterns,
// versions, commits) are `@kestrel/release-lines`; this file only words and checks. Pure.

import { COMMAND_FILES_MAX, cutVersionTextProblem, isLineBranch, refNameProblem, type ReleaseLineConfig } from '@kestrel/release-lines';
import { hostTerms, isHostKind, requestNumber, type HostKind } from '../core/host-terms.ts';

export { readReleaseLineConfig, releaseLineConfigProblem, type ReleaseLineConfig, type CommandSource, type FileFormat, type FileSource, type ReleaseNotesStub, type TagSource, type VersionSource } from '@kestrel/release-lines';

/** A merged request a backport starts from. */
export interface ReleaseRequestRef {
  host: HostKind;
  number: number;
}

/** A commit on a line since its version last changed, with the request it came from when the host says. */
export interface UnreleasedChange {
  sha: string;
  subject: string;
  request?: ReleaseRequestRef;
  /**
   * On the develop line only: the release lines that already have this change, by patch-id (a cherry-pick counts; a
   * merge counts when every commit it brings is there), newest first. A line Kestrel could not tell for is left out.
   */
  onLines?: string[];
}

/** One line as the Releases view shows it: derived on the computer that holds the checkout, never stored. */
export interface ReleaseLineView {
  branch: string;
  major: number;
  minor: number;
  /** What the line says now; null when it says nothing readable (`versionProblem` says why). */
  version: string | null;
  versionProblem: string | null;
  head: string;
  /** Commits since the version last changed (file) or since the newest matching tag (tag); at most `UNRELEASED_MAX`. */
  unreleased: UnreleasedChange[];
  /** How many develop changes this line lacks, by patch-id; 0 on the develop line. */
  lacks: number;
  /** The develop line, listed first. */
  develop: boolean;
  /** The highest release line. */
  newest: boolean;
  /** The project's one release branch, named outright: `major` and `minor` are 0 and say nothing. */
  fixed?: true;
  /** The version is being read by the project's own command; ask again shortly. `versionProblem` says so for older readers. */
  reading?: true;
  /** The files a release of this line changes besides its notes, when its version is in a file: that one, and lock files that repeat it. */
  files?: string[];
}

export const UNRELEASED_MAX = 200;
export const LINES_MAX = 200;
export const SUBJECT_MAX = 1_000;

export const BACKPORT_BUMPS = ['none', 'patch'] as const;
export type BackportBump = (typeof BACKPORT_BUMPS)[number];

/** `release.backport.start`: ship a merged request to a release line. A patch bump is separate unless asked for (B.10, 6). */
export interface BackportRequest {
  projectId: string;
  request: ReleaseRequestRef;
  /** The line's branch. */
  line: string;
  bump: BackportBump;
  /** The session the change was made in, when there is one: the backport becomes its delegate child where it is held (B.10, 5). */
  fromSession?: string;
  /**
   * The develop commit the person shipped from, when they started from a commit row (the Releases tab): the holder
   * checks it is the request's own change before anything is made, since a commit's message may name another request.
   */
  fromCommit?: string;
}

/** `release.cut.start`: open the request that sets a line's next version. */
export interface CutRequest {
  projectId: string;
  /** The line's branch, or the develop branch. */
  line: string;
  version: string;
}

type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
type Args = Record<string, unknown>;
const argsOf = (raw: unknown): Args => (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Args) : {});

const PROJECT_REF_MAX = 600;
const SHA = /^[0-9a-f]{7,64}$/;
const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const SESSION_REF = /^[A-Za-z0-9._:-]{1,200}$/;

const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && !/[\u0000-\u001f]/.test(value);

/** How a refusal names a request: "MR !42", "PR #7". */
const requestName = (ref: ReleaseRequestRef): string => {
  const terms = hostTerms(ref.host);
  return `${terms.short} ${requestNumber(terms, ref.number)}`;
};

// Refusals (B.4, step 1). Each says what is wrong and what to do.
export const releaseLinesOff = 'This project has no release lines. Turn them on in the project\'s Settings tab first.';
export const lineIsDevelop = (branch: string): string => `${branch} is the develop branch, where changes land first; a backport goes to a release line.`;
export const notALine = (branch: string): string => `${branch} is not a release line: it does not match the project's release branch setting. Choose one of the lines on the Releases tab.`;
export const noSuchLine = (branch: string): string => `There is no branch ${branch} in the project's repository. Create the line first, or choose one that exists.`;
export const notMergedIntoDevelop = (ref: ReleaseRequestRef, develop: string): string => `${requestName(ref)} is not merged into ${develop}. Only merged changes are backported: merge it first.`;
export const notTheRequestsCommit = (ref: ReleaseRequestRef, sha: string): string => `The commit ${sha.slice(0, 7)} is not ${requestName(ref)}'s change: its message names ${requestName(ref)}, but the host says that request merged as other commits. Nothing was backported; ship the request from the Pull requests page instead.`;
export const alreadyOnLine = (ref: ReleaseRequestRef, branch: string): string => `${requestName(ref)} is already on ${branch}, so there is nothing to backport.`;
export const tagLinesNoRequest = 'This project\'s version is a Git tag, so a release is a tag and not a request. Create it from Cut release on the project\'s Releases tab.';
export const tagNeedsPerson = 'This project\'s version is a Git tag, and pushing one may publish at once, so only a person creates it. Open Cut release on the project\'s Releases tab.';
export const tagNoBump = 'This project\'s version is a Git tag, so a backport has no version file to bump. Backport without the patch bump, then create the tag from the Releases tab.';
export const notATagProject = 'This project keeps its version in the repository, so a release opens a request. Cut it from the Releases tab.';
export const cutAlreadyOpen = (branch: string, link: string): string => `${branch} already has an open release cut: ${link}. Merge or close it first.`;

/** What the holder found out about a backport before starting it. */
export interface BackportFacts {
  config: ReleaseLineConfig | null;
  /** The develop branch as resolved: the configured one, else the project's base branch, else the host's default. */
  developBranch: string;
  line: string;
  lineExists: boolean;
  mergedIntoDevelop: boolean;
  /** Whether every commit of the change is on the line already, by patch-id. */
  alreadyOnLine: boolean;
  request: ReleaseRequestRef;
}

/** Why a backport cannot start, or null when it can. The checks run in the plan's order. */
export function backportRefusal(f: BackportFacts): string | null {
  if (!f.config?.enabled) return releaseLinesOff;
  if (f.line === f.developBranch) return lineIsDevelop(f.line);
  if (!isLineBranch(f.config.branchPattern, f.line)) return notALine(f.line);
  if (!f.lineExists) return noSuchLine(f.line);
  if (!f.mergedIntoDevelop) return notMergedIntoDevelop(f.request, f.developBranch);
  if (f.alreadyOnLine) return alreadyOnLine(f.request, f.line);
  return null;
}

/**
 * Why Kestrel must not push `branch` (B.4, step 5): with release lines on, every line branch, any branch the pattern
 * matches and the develop branch change only through requests. Null when the push may go ahead.
 */
export function releaseBranchPushRefusal(config: ReleaseLineConfig | null, developBranch: string, branch: string): string | null {
  if (!config?.enabled) return null;
  if (branch === developBranch) return `Kestrel does not push to ${branch}, the develop branch. Open a request instead.`;
  if (isLineBranch(config.branchPattern, branch)) return `Kestrel does not push to ${branch}, a release line. Open a request against it instead.`;
  return null;
}

/** The idempotency key of a backport (B.2): one per project, source request and line. */
export const backportKey = (projectId: string, ref: ReleaseRequestRef, lineBranch: string): string => `backport|${projectId}|${ref.host}#${ref.number}|${lineBranch}`;

/** The backport request's title: `Backport #123 to release/0.4: <original title>`. */
export function backportTitle(ref: ReleaseRequestRef, lineBranch: string, title: string): string {
  const head = `Backport ${requestNumber(hostTerms(ref.host), ref.number)} to ${lineBranch}`;
  return title.trim() ? `${head}: ${title.trim()}` : head;
}

function readRef(value: unknown): ReleaseRequestRef | null {
  const v = argsOf(value);
  return isHostKind(v.host) && Number.isSafeInteger(v.number) && (v.number as number) >= 1 ? { host: v.host, number: v.number as number } : null;
}

const projectIdOf = (a: Args): Checked<string> => (isText(a.projectId, PROJECT_REF_MAX) && a.projectId.length > 0 ? { ok: true, value: a.projectId } : fail('projectId must be a project\'s id.'));

function lineOf(a: Args): Checked<string> {
  if (typeof a.line !== 'string' || !a.line) return fail('line must be the branch of a release line.');
  const problem = refNameProblem(a.line);
  return problem ? fail(problem) : { ok: true, value: a.line };
}

/** The arguments of `release.lines.read`. */
export function checkReleaseLinesRead(raw: unknown): Checked<{ projectId: string }> {
  const projectId = projectIdOf(argsOf(raw));
  return projectId.ok ? { ok: true, value: { projectId: projectId.value } } : projectId;
}

/** The arguments of `release.backport.start`; `bump` is 'none' when left out. */
export function checkBackportStart(raw: unknown): Checked<BackportRequest> {
  const a = argsOf(raw);
  const projectId = projectIdOf(a);
  if (!projectId.ok) return projectId;
  const request = readRef(a.request);
  if (!request) return fail('request must be { host: "github" or "gitlab", number } of a merged request.');
  const line = lineOf(a);
  if (!line.ok) return line;
  const bump = a.bump === undefined ? 'none' : BACKPORT_BUMPS.find(b => b === a.bump);
  if (!bump) return fail('bump must be "none" or "patch".');
  if (a.fromSession !== undefined && !(typeof a.fromSession === 'string' && SESSION_REF.test(a.fromSession))) return fail('fromSession must be a session\'s id.');
  if (a.fromCommit !== undefined && !(typeof a.fromCommit === 'string' && FULL_SHA.test(a.fromCommit))) return fail('fromCommit must be the full id of the develop commit shipped from.');
  const value: BackportRequest = { projectId: projectId.value, request, line: line.value, bump };
  return { ok: true, value: { ...value, ...(typeof a.fromSession === 'string' ? { fromSession: a.fromSession } : {}), ...(typeof a.fromCommit === 'string' ? { fromCommit: a.fromCommit } : {}) } };
}

/** The arguments of `release.cut.start`. */
export function checkCutStart(raw: unknown): Checked<CutRequest> {
  const a = argsOf(raw);
  const projectId = projectIdOf(a);
  if (!projectId.ok) return projectId;
  const line = lineOf(a);
  if (!line.ok) return line;
  if (typeof a.version !== 'string') return fail('version must be the version to cut, such as 1.4.1.');
  const problem = cutVersionTextProblem(a.version);
  if (problem) return fail(problem);
  return { ok: true, value: { projectId: projectId.value, line: line.value, version: a.version } };
}

function readUnreleased(value: unknown): UnreleasedChange | null {
  const v = argsOf(value);
  if (typeof v.sha !== 'string' || !SHA.test(v.sha) || typeof v.subject !== 'string') return null;
  const request = readRef(v.request);
  const change: UnreleasedChange = { sha: v.sha, subject: v.subject.slice(0, SUBJECT_MAX) };
  const onLines = Array.isArray(v.onLines) && v.onLines.length <= LINES_MAX && v.onLines.every((l) => typeof l === 'string' && l.length > 0 && refNameProblem(l) === null) ? { onLines: [...(v.onLines as string[])] } : {};
  return { ...change, ...(request ? { request } : {}), ...onLines };
}

function readView(value: unknown): ReleaseLineView | null {
  const v = argsOf(value);
  const counts = [v.major, v.minor, v.lacks].every(n => Number.isSafeInteger(n) && (n as number) >= 0);
  if (!counts || !isText(v.branch, 300) || !v.branch || typeof v.head !== 'string' || !SHA.test(v.head)) return null;
  if (typeof v.develop !== 'boolean' || typeof v.newest !== 'boolean') return null;
  if (!(v.version === null || isText(v.version, 300)) || !(v.versionProblem === null || isText(v.versionProblem, SUBJECT_MAX))) return null;
  if (!Array.isArray(v.unreleased) || v.unreleased.length > UNRELEASED_MAX) return null;
  const unreleased = v.unreleased.map(readUnreleased);
  if (unreleased.some(c => c === null)) return null;
  return {
    branch: v.branch,
    major: v.major as number,
    minor: v.minor as number,
    version: v.version,
    versionProblem: v.versionProblem,
    head: v.head,
    unreleased: unreleased as UnreleasedChange[],
    lacks: v.lacks as number,
    develop: v.develop,
    newest: v.newest,
    ...(v.fixed === true ? { fixed: true as const } : {}),
    ...(v.reading === true ? { reading: true as const } : {}),
    // Only said beside the version: a list that cannot be read never hides the line.
    ...(Array.isArray(v.files) && v.files.length <= CUT_FILES_MAX && v.files.every(f => isText(f, 1_000)) ? { files: [...(v.files as string[])] } : {}),
  };
}

/** The reply of `release.lines.read` from another computer, rebuilt field by field, or why it cannot be read. */
export function readReleaseLineViews(raw: unknown): Checked<ReleaseLineView[]> {
  if (!Array.isArray(raw) || raw.length > LINES_MAX) return fail('The computer that holds the project sent release lines Kestrel cannot read. Update Kestrel there and try again.');
  const views = raw.map(readView);
  if (views.some(v => v === null)) return fail('The computer that holds the project sent a release line Kestrel cannot read. Update Kestrel there and try again.');
  return { ok: true, value: views as ReleaseLineView[] };
}

// ---- The operations, their confirmation and their replies (B.2; decision B-3) --------------------------------

/** The operations on a project's release lines, each carried to the computer that holds its checkout. */
export const RELEASE_OPS = ['release.lines.read', 'release.activity.read', 'release.backport.start', 'release.cut.start', 'release.line.start', 'release.tag.push', 'release.source.check', 'release.setup.start', 'release.setup.read', 'release.setup.cancel'] as const;
export type ReleaseOp = (typeof RELEASE_OPS)[number];

/**
 * `release.line.start`: create the remote branch of a new release line at a commit of the develop branch (B.6, 4). A
 * branch push to a protected namespace, so the request carries the confirmation the person gave, naming the same branch
 * and commit (decision B-3); without it nothing is created.
 */
export interface LineStartRequest {
  projectId: string;
  line: string;
  sha: string;
  confirmed: { line: string; sha: string };
}

export const lineStartUnconfirmed = 'Starting a release line creates a branch on the project\'s Git host. Confirm the branch and commit first.';

/** The arguments of `release.line.start`. */
export function checkLineStart(raw: unknown): Checked<LineStartRequest> {
  const a = argsOf(raw);
  const projectId = projectIdOf(a);
  if (!projectId.ok) return projectId;
  const line = lineOf(a);
  if (!line.ok) return line;
  if (typeof a.sha !== 'string' || !FULL_SHA.test(a.sha)) return fail('sha must be the full commit id the line starts at.');
  const confirmed = argsOf(a.confirmed);
  if (confirmed.line !== line.value || confirmed.sha !== a.sha) return fail(lineStartUnconfirmed);
  return { ok: true, value: { projectId: projectId.value, line: line.value, sha: a.sha, confirmed: { line: line.value, sha: a.sha } } };
}

/** Where a backport stands: picked cleanly and opening its request, Build resolving a conflict, or its request open. */
export const BACKPORT_STATES = ['opening', 'resolving', 'open', 'failed'] as const;
export type BackportState = (typeof BACKPORT_STATES)[number];

/** The reply of `release.backport.start`: the backport's session, and its request once open. `existing`: an earlier ask made it. */
export interface BackportStarted {
  key: string;
  sessionId: string;
  branch: string;
  state: BackportState;
  request: { url: string; number: number } | null;
  existing: boolean;
  /** Why a `failed` backport stopped (asking again starts it over). */
  reason?: string;
}

/** `Refused.field` of a cut or tag refused for the version itself: the same one would be refused again. */
export const VERSION_FIELD = 'version';

/** The reply of `release.cut.start`: the session the cut was committed in, on its branch, and the files it changed. */
export interface CutStarted {
  sessionId: string;
  branch: string;
  version: string;
  files: string[];
}

/** The most files one cut changes: every version file of a command, and the notes. */
export const CUT_FILES_MAX = COMMAND_FILES_MAX + 1;
/** What a Kestrel from before custom commands reads as a cut's files; more would make it call the whole answer unreadable. */
const FIRST_FILES_MAX = 2;

/** A started cut as another computer is sent it: readable by an older Kestrel, with every file beside for this one. */
export const cutStartedForWire = (cut: CutStarted): CutStarted & { allFiles: string[] } => ({ ...cut, files: cut.files.slice(0, FIRST_FILES_MAX), allFiles: [...cut.files] });

/** The reply of `release.line.start`. `existed`: the branch was already there at that commit, so nothing was created. */
export interface LineStarted {
  line: string;
  sha: string;
  existed: boolean;
}

const unreadable = 'The computer that holds the project answered in a way Kestrel cannot read. Update Kestrel there and try again.';
const isId = (value: unknown): value is string => typeof value === 'string' && SESSION_REF.test(value);
const isBranch = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && refNameProblem(value) === null;
const isHttps = (value: unknown): value is string => typeof value === 'string' && value.length <= 2_000 && /^https:\/\/[^\s]+$/.test(value);

/** The reply of `release.backport.start` from another computer, or why it cannot be read. */
export function readBackportStarted(raw: unknown): Checked<BackportStarted> {
  const v = argsOf(raw);
  const state = BACKPORT_STATES.find(s => s === v.state);
  if (!isText(v.key, 1_000) || !isId(v.sessionId) || !isBranch(v.branch) || !state || typeof v.existing !== 'boolean') return fail(unreadable);
  let request: BackportStarted['request'] = null;
  if (v.request !== null && v.request !== undefined) {
    const r = argsOf(v.request);
    if (!isHttps(r.url) || !Number.isSafeInteger(r.number) || (r.number as number) < 1) return fail(unreadable);
    request = { url: r.url, number: r.number as number };
  }
  const reason = isText(v.reason, SUBJECT_MAX) ? { reason: v.reason } : {};
  return { ok: true, value: { key: v.key, sessionId: v.sessionId, branch: v.branch, state, request, existing: v.existing, ...reason } };
}

/** The reply of `release.cut.start` from another computer, or why it cannot be read. */
export function readCutStarted(raw: unknown): Checked<CutStarted> {
  const v = argsOf(raw);
  const listed = v.allFiles ?? v.files;
  const files = Array.isArray(listed) && listed.length <= CUT_FILES_MAX && listed.every(f => isText(f, 1_000)) ? (listed as string[]) : null;
  if (!isId(v.sessionId) || !isBranch(v.branch) || !isText(v.version, 300) || !files) return fail(unreadable);
  return { ok: true, value: { sessionId: v.sessionId, branch: v.branch, version: v.version, files: [...files] } };
}

/** The reply of `release.line.start` from another computer, or why it cannot be read. */
export function readLineStarted(raw: unknown): Checked<LineStarted> {
  const v = argsOf(raw);
  if (!isBranch(v.line) || typeof v.sha !== 'string' || !FULL_SHA.test(v.sha) || typeof v.existed !== 'boolean') return fail(unreadable);
  return { ok: true, value: { line: v.line, sha: v.sha, existed: v.existed } };
}

// ---- Decision A-6 ------------------------------------------------------------------------------------------------

/**
 * The choices a request starts with: against a release line, "Watch the target branch's pipeline" begins off, so a
 * release job's failure never becomes an agent's round (decision A-6). The person may still turn it on.
 */
export function withReleaseLineWatch<C extends { pipeline: boolean }>(choices: C, baseIsLine: boolean): C {
  return baseIsLine && choices.pipeline ? { ...choices, pipeline: false } : choices;
}

// ---- Backport targets chosen on a pull request workflow before merge (design/release-lines/README.md) -------------

export const TARGETS_MAX = 20;

/** What became of one target line at merge. */
export interface TargetResult {
  state: 'started' | 'skipped' | 'failed';
  /** The backport's branch, or why it was skipped or failed. */
  text: string;
  sessionId?: string;
}

/**
 * The release lines a pull request workflow ships its request to once the host says it merged into the develop branch.
 * `pending` until then; `shipping` while the backports start (written first, so each starts once); `done` with each
 * line's result; `cancelled`, with why, when the request closed unmerged, merged elsewhere or the workflow was cancelled.
 */
export interface BackportTargets {
  lines: string[];
  state: 'pending' | 'shipping' | 'done' | 'cancelled';
  results?: Record<string, TargetResult>;
  reason?: string;
}

/** The lines a person ticked, as kept: each a branch name git takes, each once, at most `TARGETS_MAX`. */
export function readTargetLines(raw: unknown): Checked<string[]> {
  if (!Array.isArray(raw) || raw.length > TARGETS_MAX) return fail(`lines must be a list of at most ${TARGETS_MAX} release lines.`);
  const lines: string[] = [];
  for (const line of raw) {
    if (typeof line !== 'string' || !line) return fail('lines must be release lines\' branches.');
    const problem = refNameProblem(line);
    if (problem) return fail(problem);
    if (!lines.includes(line)) lines.push(line);
  }
  return { ok: true, value: lines };
}

// ---- What a project's backports and cuts came to, from the holder's durable records ---------------------------------

/** The most backports one `release.activity.read` answers, newest first. */
export const ACTIVITY_MAX = 200;

/** Where a backport or cut stands, as the Releases tab shows it after a reload. */
export const ACTIVITY_STATES = ['opening', 'resolving', 'open', 'merged', 'closed', 'failed'] as const;
export type ActivityState = (typeof ACTIVITY_STATES)[number];

/** One backport of one merged change to one line. */
export interface BackportActivity {
  source: ReleaseRequestRef;
  line: string;
  state: ActivityState;
  sessionId: string | null;
  request: { url: string; number: number } | null;
  /** Why a `failed` one stopped. */
  reason?: string;
  /** When it was asked for (ms since the epoch). */
  at: number;
}

/** One line's cut this computer started and still keeps: the open one, or the last one until the line is cut again. */
export interface CutActivity {
  line: string;
  version: string;
  state: Exclude<ActivityState, 'resolving'>;
  sessionId: string;
  request: { url: string; number: number } | null;
  /** Why a `failed` cut stopped (its workflow ended before opening a request). */
  reason?: string;
}

/** The reply of `release.activity.read`. */
export interface ReleaseActivity {
  backports: BackportActivity[];
  cuts: CutActivity[];
}

function readActivityRequest(value: unknown): { url: string; number: number } | null | undefined {
  if (value === null) return null;
  const r = argsOf(value);
  return isHttps(r.url) && Number.isSafeInteger(r.number) && (r.number as number) >= 1 ? { url: r.url, number: r.number as number } : undefined;
}

function readBackportActivity(value: unknown): BackportActivity | null {
  const v = argsOf(value);
  const source = readRef(v.source);
  const state = ACTIVITY_STATES.find((s) => s === v.state);
  const request = readActivityRequest(v.request);
  if (!source || !isBranch(v.line) || !state || request === undefined || !(v.sessionId === null || isId(v.sessionId)) || !Number.isSafeInteger(v.at)) return null;
  return { source, line: v.line, state, sessionId: v.sessionId, request, at: v.at as number, ...(isText(v.reason, SUBJECT_MAX) ? { reason: v.reason } : {}) };
}

function readCutActivity(value: unknown): CutActivity | null {
  const v = argsOf(value);
  const state = ACTIVITY_STATES.find((s) => s === v.state && s !== 'resolving') as CutActivity['state'] | undefined;
  const request = readActivityRequest(v.request);
  if (!isBranch(v.line) || !isText(v.version, 300) || !state || request === undefined || !isId(v.sessionId)) return null;
  return { line: v.line, version: v.version, state, sessionId: v.sessionId, request, ...(isText(v.reason, SUBJECT_MAX) ? { reason: v.reason } : {}) };
}

/** The reply of `release.activity.read`, rebuilt field by field; an entry Kestrel cannot read is dropped, never guessed. */
export function readReleaseActivity(raw: unknown): Checked<ReleaseActivity> {
  const v = argsOf(raw);
  if (!Array.isArray(v.backports) || !Array.isArray(v.cuts) || v.backports.length > ACTIVITY_MAX || v.cuts.length > LINES_MAX) return fail(unreadable);
  return { ok: true, value: { backports: v.backports.map(readBackportActivity).filter((b): b is BackportActivity => b !== null), cuts: v.cuts.map(readCutActivity).filter((c): c is CutActivity => c !== null) } };
}
