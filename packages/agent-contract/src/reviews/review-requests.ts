// Pull and merge requests somebody asked the user to review: what the server finds on each host
// (review-requests/) and pushes, and what the sidebar's CODE REVIEWS section lists. Only a request
// made of the user by name counts, never one made of a team they are in. Pure and browser-safe.
import { hostTerms, isHostKind, type HostKind } from '../core/host-terms.ts';
import { asOthersReviews, hasApproval, othersSaid, type OthersReviews } from './others-said.ts';
import { stickyPermission, type PermissionLevel } from '../core/permissions.ts';
import { sessionDot, type Seen } from '../core/unread.ts';
import { checkFindings, type Finding } from './findings.ts';
import { agoText } from '../core/when.ts';

/** A request as a host reports it, before Kestrel knows which project it belongs to. */
export interface FoundReviewRequest {
  host: HostKind;
  /** The server's name: "github.com", or a GitLab server's. */
  hostName: string;
  /** "owner/name" on GitHub, the full path ("group/sub/name") on GitLab. */
  repository: string;
  number: number;
  title: string;
  /** The author's login; empty when the host did not say. */
  author: string;
  url: string;
  /** When it last changed, in milliseconds; 0 when the host did not say. */
  updatedAt: number;
  /** When the request was opened, in milliseconds; absent when the host did not say. */
  openedAt?: number;
  /** Its description, when it has one. */
  body?: string;
  /** Who asked the user to review it, when the host says (review-requests/requester.ts). */
  requestedBy?: string;
  /** What other reviewers have said (approvals, changes asked for, the host's satisfied), when the host was asked (review-requests/others.ts). */
  others?: OthersReviews;
}

export interface ReviewRequest extends FoundReviewRequest {
  /** What names it everywhere: in the store, in a page's path, as a row's key. */
  key: string;
  /** The registered project whose remote is this repository, or null when there is none. */
  projectId: string | null;
  /** Why Kestrel could not start a review of it on its own, when it tried and was refused. */
  notStarted?: string;
  /** Current preparation step or failure from a selected review start. */
  startStatus?: string;
}

/** A host that could not be asked, with why. Its last answer, if it gave one, is still listed. */
export interface ReviewRequestProblem {
  hostName: string;
  reason: string;
}

/** Everything the server holds, as it is pushed. */
export interface ReviewRequestsView {
  /** Requests restored when polling started. They retain their unread status without triggering a new alert. */
  alreadyWaiting?: string[];
  /** The requests that wait on the user: every one a host lists, minus the ones the user dismissed and the ones set aside (`approved`). */
  requests: ReviewRequest[];
  /**
   * The requests set aside because somebody else already approved them and the user started no
   * review (`isSetAside`): not waiting, never unread, never started on their own. One comes back by
   * itself when its approval is withdrawn or a review of it starts.
   */
  approved: ReviewRequest[];
  /** The keys of the waiting requests the user has not looked at yet: new ones, until they are opened or marked read. */
  unread: string[];
  /** The requests a host still lists that the user dismissed, most recently changed first. Nothing is done with them until they are restored. */
  dismissed: ReviewRequest[];
  problems: ReviewRequestProblem[];
  /** The order the user dragged the CODE REVIEWS rows into, as request keys; used when sessions are in a custom order. */
  order: string[];
}

export const NO_REVIEW_REQUESTS: ReviewRequestsView = { requests: [], approved: [], unread: [], dismissed: [], problems: [], order: [] };

/**
 * The one rule for a request that is set aside (Matt, 2026-12-11): somebody else has already
 * approved it (`hasApproval`) and no session reviews it (`reviewed`: the keys of the requests a
 * review session was started for, on any computer of the account). It is out of the waiting list
 * and never unread. Starting a review of it, or the approval being withdrawn, brings it back; a
 * request the user dismissed is dismissed, not set aside. Pure.
 */
export const isSetAside = (request: Pick<ReviewRequest, 'key' | 'others'>, reviewed: ReadonlySet<string>): boolean => hasApproval(request) && !reviewed.has(request.key);

/** How many dismissed keys, and how many read ones, are kept; past it the oldest are forgotten. */
export const MAX_DISMISSED = 5000;

/**
 * A kept list of keys (the dismissed ones, the read ones) after `keys` are added (`on`) or taken
 * out. A key keeps the place it was first added at; past MAX_DISMISSED the oldest go. Pure.
 */
export function withDismissed(held: readonly string[], keys: readonly string[], on: boolean): string[] {
  const changing = new Set(keys);
  const next = on ? [...new Set([...held, ...keys])] : held.filter((key) => !changing.has(key));
  return next.slice(Math.max(0, next.length - MAX_DISMISSED));
}

/** Stored dismissed keys, checked: whatever is not a list of keys reads as none dismissed. */
export function asDismissedKeys(raw: unknown): string[] {
  return Array.isArray(raw) ? withDismissed([], raw.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 300), true) : [];
}

/**
 * The rows a capped list draws: every row `always` keeps (a review session, the row that is open),
 * and the first `limit` of the others. `hidden` is how many were left out. Pure.
 */
export function withinLimit<T>(rows: readonly T[], limit: number, always: (row: T) => boolean): { shown: T[]; hidden: number } {
  let taken = 0;
  const shown = rows.filter((row) => always(row) || taken++ < limit);
  return { shown, hidden: rows.length - shown.length };
}

/** One name for a request: the host, the repository and its number. */
export const reviewRequestKey = (r: Pick<FoundReviewRequest, 'hostName' | 'repository' | 'number'>): string => `${r.hostName}/${r.repository}/${r.number}`.toLowerCase();

/** How a repository is matched to a project's remote: host and path, whatever the case. */
export const repositoryKey = (hostName: string, repository: string): string => `${hostName}/${repository}`.toLowerCase();

/** "#12" on GitHub, "!12" on GitLab. */
export const requestNumberLabel = (r: Pick<FoundReviewRequest, 'host' | 'number'>): string => `${hostTerms(r.host).sigil}${r.number}`;

/** The repository's own name, without its owner or group. */
export const repositoryName = (repository: string): string => repository.slice(repository.lastIndexOf('/') + 1);

/** Most recently changed first; the key settles a tie so the order never flickers. */
export function orderReviewRequests<T extends Pick<ReviewRequest, 'updatedAt' | 'key'>>(requests: readonly T[]): T[] {
  return [...requests].sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
}

const isString = (v: unknown): v is string => typeof v === 'string';

/** Who the row names: whoever asked for the review, else (the host did not say) the request's author. */
export const askedBy = (request: Pick<FoundReviewRequest, 'requestedBy' | 'author'>): string => request.requestedBy || request.author;

/** A review row's second line: "Storefront #412 · priya". The project's name when it is one, else the repository's. */
export function reviewRowDetail(request: Pick<FoundReviewRequest, 'host' | 'number' | 'repository' | 'requestedBy' | 'author'>, projectName?: string | null, { place = true }: { place?: boolean } = {}): string {
  // `place: false` under its own project, which already says where (Matt, 2026-11-22).
  const where = place ? `${projectName || repositoryName(request.repository)} ${requestNumberLabel(request)}` : requestNumberLabel(request);
  return [where, askedBy(request)].filter(Boolean).join(' · ');
}

/** How long ago the request was opened ("4 days ago"); empty when the host did not say. */
export const openedText = (request: Pick<FoundReviewRequest, 'openedAt'>, now: number): string => (request.openedAt ? agoText(request.openedAt, now) : '');

/** What a request row's status mark says. A row with a review session shows that session's own dot instead. */
export interface RequestStatus {
  /**
   * `idle`: nothing has happened yet. `unread`: new, not looked at yet. `needs-you`: Kestrel tried
   * to start it and could not. `approved`: the host says it has every approval it needs, drawn as
   * the grey tick (`othersSaid`), never green.
   */
  tone: 'idle' | 'unread' | 'needs-you' | 'approved';
  label: string;
}

export function requestStatus(request: Pick<ReviewRequest, 'notStarted' | 'others'>, unread = false): RequestStatus {
  if (request.notStarted) return { tone: 'needs-you', label: `Could not start on its own: ${request.notStarted}` };
  if (unread) return { tone: 'unread', label: 'New: you have not opened it yet' };
  return othersSaid(request).kind === 'satisfied' ? { tone: 'approved', label: 'Approved: it has every approval it needs' } : { tone: 'idle', label: 'No review started' };
}

/**
 * The CODE REVIEWS rows in the order they are drawn. Sorted by most recent they are as pushed
 * (most recently changed first). In a custom order they follow `order`; a request not in it yet
 * is new, and goes first.
 */
export function inSidebarOrder<T extends Pick<ReviewRequest, 'key'>>(requests: readonly T[], order: readonly string[], custom: boolean): T[] {
  if (!custom || order.length === 0) return [...requests];
  const place = new Map(order.map((key, i) => [key, i]));
  const placed = requests.filter((r) => place.has(r.key)).sort((a, b) => place.get(a.key)! - place.get(b.key)!);
  return [...requests.filter((r) => !place.has(r.key)), ...placed];
}

/** `keys` with `moving` put before or after `target`. Pure. */
export function placeReview(keys: readonly string[], moving: string, target: string, after: boolean): string[] {
  const rest = keys.filter((key) => key !== moving);
  const at = rest.indexOf(target);
  if (at < 0) return [...rest, moving];
  return [...rest.slice(0, at + (after ? 1 : 0)), moving, ...rest.slice(at + (after ? 1 : 0))];
}

/** A stored or sent order, checked: a list of keys, each once; anything else is null. */
export function asReviewOrder(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > 1000 || !raw.every((k) => isString(k) && k.length > 0 && k.length <= 300)) return null;
  return [...new Set(raw as string[])];
}

function isReviewRequest(value: unknown): value is ReviewRequest {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    isHostKind(r.host) &&
    [r.key, r.hostName, r.repository, r.title, r.author, r.url].every(isString) &&
    typeof r.number === 'number' &&
    typeof r.updatedAt === 'number' &&
    (r.projectId === null || isString(r.projectId)) &&
    (r.openedAt === undefined || typeof r.openedAt === 'number') &&
    (r.body === undefined || isString(r.body)) &&
    (r.notStarted === undefined || isString(r.notStarted)) &&
    (r.startStatus === undefined || isString(r.startStatus)) &&
    (r.requestedBy === undefined || isString(r.requestedBy))
  );
}

/** A request with its `others` checked: a malformed one is dropped rather than losing the whole request. */
function checkedOthers(request: ReviewRequest): ReviewRequest {
  if (request.others === undefined) return request;
  const others = asOthersReviews(request.others);
  if (others) return { ...request, others };
  const { others: _dropped, ...rest } = request;
  return rest;
}

function isProblem(value: unknown): value is ReviewRequestProblem {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  return isString(p.hostName) && isString(p.reason);
}

/** What a server pushed, checked: anything that is not a view (an older server) reads as nothing. */
export function asReviewRequestsView(raw: unknown): ReviewRequestsView {
  if (typeof raw !== 'object' || raw === null) return NO_REVIEW_REQUESTS;
  const v = raw as { requests?: unknown; problems?: unknown; dismissed?: unknown; approved?: unknown };
  if (!Array.isArray(v.requests) || !Array.isArray(v.problems)) return NO_REVIEW_REQUESTS;
  const dismissed = Array.isArray(v.dismissed) ? v.dismissed.filter(isReviewRequest).map(checkedOthers) : [];
  const approved = Array.isArray(v.approved) ? v.approved.filter(isReviewRequest).map(checkedOthers) : [];
  const order = Array.isArray((raw as { order?: unknown }).order) ? ((raw as { order: unknown[] }).order.filter(isString) as string[]) : [];
  const unread = Array.isArray((raw as { unread?: unknown }).unread) ? ((raw as { unread: unknown[] }).unread.filter(isString) as string[]) : [];
  const alreadyWaiting = asDismissedKeys((raw as ReviewRequestsView).alreadyWaiting);
  return { ...(alreadyWaiting.length ? { alreadyWaiting } : {}), requests: v.requests.filter(isReviewRequest).map(checkedOthers), approved, unread, dismissed, problems: v.problems.filter(isProblem), order };
}

/** The posted review that an Autopilot decision applies to. */
export interface ReviewFollowUp {
  cardId: string;
  sha: string;
  summary: string;
  findings: Finding[];
}

function asFollowUp(raw: ReviewFollowUp | undefined): ReviewFollowUp | undefined {
  if (!raw || typeof raw.cardId !== 'string' || typeof raw.sha !== 'string' || typeof raw.summary !== 'string') return;
  if (!Array.isArray(raw.findings)) return;
  const ids = raw.findings.map(f => f?.id);
  if (!ids.every(id => typeof id === 'string' && /^f[1-9]\d*$/.test(id)) || new Set(ids).size !== ids.length) return;
  const checked = checkFindings(raw.findings, ids);
  if ('findings' in checked) return { cardId: raw.cardId, sha: raw.sha, summary: raw.summary, findings: checked.findings };
}

/**
 * What makes a session a review of somebody else's request: which request, and the commit of it
 * the session's worktree was made at. A watch follows later revisions of that same request.
 */
export interface ReviewMark {
  author?: string;
  /** One activation and the last head and discussion fingerprint dispatched for it. */
  watch?: { id: string; cursor: string; attempts?: number[]; approveNextReview?: true; approval?: ReviewFollowUp };
  offer?: ReviewFollowUp;
  /** Latest posted change request, retained when its offer is dismissed. */
  lastRequestedChanges?: ReviewFollowUp;
  base?: string;
  /** The request's key (`reviewRequestKey`). */
  key: string;
  host: HostKind;
  number: number;
  /** The commit at the request's head when the review started: what was reviewed. */
  sha: string;
  url: string;
}

/** A stored mark, checked: anything that is not one reads as no mark. */
export function asReviewMark(raw: unknown): ReviewMark | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const m = raw as Record<string, unknown>;
  if (!isHostKind(m.host) || ![m.key, m.sha, m.url].every(isString) || typeof m.number !== 'number') return null;
  const watch = m.watch as ReviewMark['watch'];
  const offer = asFollowUp(m.offer as ReviewFollowUp | undefined);
  const approval = asFollowUp(watch?.approval);
  const lastRequestedChanges = offer ?? approval ?? asFollowUp(m.lastRequestedChanges as ReviewFollowUp | undefined);
  return {
    ...(lastRequestedChanges ? { lastRequestedChanges } : {}),
    ...(offer ? { offer } : {}),
    ...(typeof m.author === 'string' && m.author ? { author: m.author } : {}),
    ...(typeof m.base === 'string' ? { base: m.base } : {}),
    key: m.key as string, host: m.host, number: m.number, sha: m.sha as string, url: m.url as string,
    ...(typeof watch?.id === 'string' && typeof watch.cursor === 'string' ? { watch: { id: watch.id, cursor: watch.cursor, ...(approval ? { approval } : watch.approveNextReview === true ? { approveNextReview: true } : {}), ...(Array.isArray(watch.attempts) ? { attempts: watch.attempts.filter(Number.isFinite) } : {}) } } : {}),
  };
}

/**
 * The mode a review session starts in (Matt, 2026-11-21): Auto. A review reads a change and writes
 * nothing, and a session that stops to ask before every `git diff` and every file it opens is not
 * one anybody can leave to it. What it must not do on its own (post to the host) is not a
 * permission: it goes through `post_review`, whatever the mode.
 */
export const REVIEW_PERMISSION: PermissionLevel = 'auto';

/**
 * The modes a review may be set to start in (Settings → Code reviews → Code reviews permissions
 * mode): Auto, Manual or Accept edits. Not Plan, which is for work that will then be done, and not
 * Bypass, which is confirmed for one session at a time and never a standing setting.
 */
export const REVIEW_PERMISSIONS: readonly PermissionLevel[] = ['auto', 'ask', 'edits'];
export const isReviewPermission = (value: unknown): value is PermissionLevel => REVIEW_PERMISSIONS.includes(value as PermissionLevel);

/** A one-start checkbox override; otherwise use the current review setting. */
export function reviewStartPermission(configured: PermissionLevel, autoPermissions?: boolean): PermissionLevel {
  if (autoPermissions === undefined) return stickyPermission(configured);
  if (autoPermissions) return 'auto';
  return configured === 'readonly' || configured === 'plan' ? configured : 'ask';
}

/** "Review: <the request's title>": what a review session is called. */
export const reviewSessionTitle = (requestTitle: string): string => `Review: ${requestTitle}`;

/**
 * The sessions drawn under CODE REVIEWS: each one reviewing a request that still waits on the user.
 * Once the request is reviewed, merged, closed or taken back, its session is an ordinary one again
 * and goes back to its project. Pure.
 */
export function reviewingIds(sessions: readonly { id: string; review?: Pick<ReviewMark, 'key'> }[], requests: readonly Pick<ReviewRequest, 'key'>[]): Set<string> {
  const waiting = new Set(requests.map((r) => r.key));
  return new Set(sessions.filter((s) => s.review && waiting.has(s.review.key)).map((s) => s.id));
}

/** What `needsALook` reads of a session: the request it reviews, and what its row's dot goes by. */
export type ReviewingSession = Parameters<typeof sessionDot>[0] & { review?: Pick<ReviewMark, 'key'> };

/** The waiting requests with something for the user, by what a row's dot would say of each: waiting on an answer (yellow), or new to look at (green). */
export interface ReviewLooks {
  needsYou: Set<string>;
  unread: Set<string>;
}

/**
 * The waiting requests with something for the user to look at, by key, each once and under one
 * heading: `needsYou` when its review session waits on an answer (the yellow dot), else `unread` when
 * it was not opened yet or its review session has new output (the green dot). The session's own dot
 * decides (unread.ts), so the Code reviews row counts by the colours its rows are marked in. Pure.
 */
export function reviewLooks(view: Pick<ReviewRequestsView, 'requests' | 'unread'>, sessions: readonly ReviewingSession[], seen: Seen | null): ReviewLooks {
  const waiting = new Set(view.requests.map((r) => r.key));
  const unread = new Set(view.unread.filter((key) => waiting.has(key)));
  const needsYou = new Set<string>();
  for (const session of sessions) {
    if (!session.review || !waiting.has(session.review.key)) continue;
    const dot = sessionDot(session, seen);
    if (dot === 'needs-you') needsYou.add(session.review.key);
    if (dot === 'unread') unread.add(session.review.key);
  }
  for (const key of needsYou) unread.delete(key);
  return { needsYou, unread };
}

/**
 * The waiting requests with something for the user to look at, by key, each once: the ones not
 * opened yet (`unread`), and the ones whose review session has new output or waits on an answer
 * (the session's own dot: unread.ts). So a review that finishes a turn shows up again, by the one
 * rule every session row's dot follows (`reviewLooks`). Pure.
 */
export function needsALook(view: Pick<ReviewRequestsView, 'requests' | 'unread'>, sessions: readonly ReviewingSession[], seen: Seen | null): Set<string> {
  const { needsYou, unread } = reviewLooks(view, sessions, seen);
  return new Set([...unread, ...needsYou]);
}
