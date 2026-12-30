// Sessions that run on another computer of the account (docs/designs/account-sessions.md, sections 5.2
// and 9.1). A head is what one machine says about one of its sessions; this computer keeps the heads of
// the others in its replica and draws them beside its own. What another machine sends is read through
// the parsers here and nowhere else: it is sealed under the account key, but it is still outside data.
import type { Agent, ChangedFile, ChatMessage, FilingStatus, ImportedFrom, LivePatch, RequestRef, SessionQueue, SessionSettings, SessionState } from '../core/model.ts';
import { asHeadLink, asHeadWorkstream, type HeadLink, type HeadWorkstream } from '../delegation/account-workstreams.ts';
import { asReviewMark, type ReviewMark } from '../reviews/review-requests.ts';
import { isPermissionLevel } from '../core/permissions.ts';
import type { PullRequestState } from '../core/details.ts';
import { asLastReply, type LastReply } from '../sessions/last-reply.ts';
import { SETTLED_MAX, type OpenCards } from '../sessions/open-cards.ts';
import { ASIDE_KEY_MAX, sanitizeAside, SUBJECT_NAME_MAX, SUBJECT_SUMMARY_MAX, type AsideOf } from '../sessions/asides.ts';

const AGENTS: readonly Agent[] = ['claude', 'codex', 'opencode'];
const STATES: readonly SessionState[] = ['running', 'attention', 'done', 'interrupted'];
const FILINGS: readonly FilingStatus[] = ['landed', 'pending', 'started', 'unscoped', 'hidden'];
const REQUESTS: readonly PullRequestState[] = ['draft', 'open', 'merged', 'closed'];

/** A computer of the account, as the others name it. */
export interface Machine {
  id: string;
  name: string;
}

/** One session of another machine: the entry of that machine's held index, with where it runs. */
export interface AccountHead {
  /** Keep a scheduled checkout off the sidebar while the run owns it. */
  scheduledWorkspace?: true;
  /** The viewing computer must request consent before the first live reply. */
  guide?: 'onboarding' | 'onboarding-live';
  jobRun?: import('../core/model.ts').JobRunMark;
  /** The agent of the book that ran it (Session.ranBy). */
  ranBy?: import('../core/roles.ts').PartAgent;
  id: string;
  /** The machine it runs on (its device id in the account). */
  runsOn: string;
  title: string;
  agent: Agent;
  state: SessionState;
  note: string;
  /** References only. The cards and the actions on them belong to the session's conversation. */
  openCards?: OpenCards;
  pendingInputIds?: readonly string[];
  /** The end of its last turn's reply, of a session another session started. Absent from an older machine's head. */
  lastReply?: LastReply;
  /** Its project on that machine: that machine's id for it, and its name. Null for a session with no project. */
  project: { id: string; name: string } | null;
  /** Set on a guest: the session whose worktree it works in. */
  hostId?: string;
  /**
   * Set on a sidebar (shared/asides.ts): where it comes from. It travels only in a record of its own kind
   * (`ASIDE_HEAD_KIND`), which a computer from before sidebars travelled leaves out, so no older computer lists one.
   * Every list leaves it out here as it does a sidebar of this computer's (filing.ts `listedNowhere`).
   */
  aside?: AsideOf;
  /** Set on an imported session: what its machine holds of where it came from. Absent from an older machine's head. */
  importedFrom?: HeldImport;
  review?: ReviewMark;
  /** The repositories its project is, as every computer names them (repo-keys.ts); empty for a plain folder. */
  repos: string[];
  /** How its machine filed it, from the git evidence only that machine has. */
  filing: FilingStatus;
  branch: string | null;
  /** The last-seen state of its newest pull request, or null. */
  request: PullRequestState | null;
  /** That request, to name and open it. Absent from an older machine's head. */
  requestRef?: RequestRef;
  stopped?: boolean;
  completedAt?: number;
  /**
   * Archived on its machine (Matt, 2026-11-27: "Archive should be allowed from anywhere"): every device lists it under
   * Archived, not in the sidebar, and can restore it. Its conversation is no longer held; only this head is.
   */
  archived?: true;
  /**
   * Archived along with another session (issue 123): the top session whose archive took it (shared/archive.ts, `along`),
   * when that session's head is published too. Absent for one archived in its own right, and from an older machine's
   * head; then its own `archived` decides how it is drawn.
   */
  archivedWith?: string;
  /**
   * Set on an archived head whose session is out of sight there with its project or group, which is archived (whether
   * or not it is archived itself too). No field of the session brings it back into sight (shared/account-archive.ts). Absent from an
   * older machine's head.
   */
  archivedWithContainer?: true;
  createdAt: number;
  updatedAt: number;
  lastActivityAt: number;
  /** How many messages its conversation has, and in how many chunks they are held. */
  messages: number;
  chunks: number;
  /**
   * Per chunk, a short mark of what it holds (the start of the hash its machine sent it under), so a chunk changed in
   * place (a card settled, findings edited) is read again though the counts and the activity time stay as they were:
   * `lastActivityAt` keeps meaning activity, which a settled card is not. Absent from an older machine's head, and for a
   * conversation of more than `HEAD_MARKS_MAX` chunks; then only the last chunk and new ones are read again.
   */
  marks?: string[];
  /**
   * Its model, effort, fast mode and mode as its machine last said them (issue 79): a window here shows them from the
   * account's copy at once, whether or not that machine can be reached now. Absent from an older machine's head.
   */
  settings?: SessionSettings;
  /** The session that started it and how, when that session's head is published too (issue 83). Absent from an older machine's head. */
  link?: HeadLink;
  /** The session that delegated to it, when `link` is absent because one of the two is out of sight there (`hiddenParentOf`). */
  hiddenParent?: string;
  /** The workstream it is in, as its machine holds it (shared/account-workstreams.ts). */
  workstream?: HeadWorkstream;
}

/** A head as its machine holds it on the service: one sealed record per session, saying which machine wrote it. */
export interface HeadRecord {
  machine: Machine;
  head: AccountHead;
}

/** What a head's record is filed under, before tagging: its id, and the list every head is in. */
export const headLabel = (sessionId: string): string => `head|${sessionId}`;
/**
 * The kind of a sidebar's head record (Matt, 2026-12-20: a sidebar of a session on another computer works as one here).
 * Not `head`: a computer from before sidebars travelled opens only that kind, so it never lists a sidebar as a session.
 */
export const ASIDE_HEAD_KIND = 'aside-head';
/** The kind a head is sent under: a sidebar's its own (`ASIDE_HEAD_KIND`), every other session's `head`. */
export const headKindOf = (head: { aside?: unknown }): string => (head.aside ? ASIDE_HEAD_KIND : 'head');
export const HEADS_LIST = 'heads';

/** One held chunk of a conversation: its place and its messages. */
export interface AccountChunk {
  n: number;
  messages: ChatMessage[];
}

/** Where a session runs, as every route and view asks it. */
export type Whereabouts = { here: true } | { here: false; machine: Machine; online: boolean };

const obj = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const headId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200;
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

const CARD_KIND_NAME = /^[a-z][a-z-]{0,39}$/;

/** Keep only card references. A placed suggestion must never fall back to acting on the holder. */
export function asOpenCards(raw: unknown, published?: ReadonlySet<string>): OpenCards | undefined {
  const cards = obj(raw);
  if (!cards) return;
  const visible = (id: unknown): id is string => headId(id) && (!published || published.has(id));
  const idsIn = (raw: unknown) => {
    const also = Array.isArray(raw) ? raw.filter(visible) : [];
    return also.length ? { also } : {};
  };
  const suggestions = Array.isArray(cards.suggestions) ? cards.suggestions.flatMap(value => {
    const s = obj(value);
    if (!s || !headId(s.id) || (s.about !== undefined && !visible(s.about))) return [];
    return [{ id: s.id, ...(s.about ? { about: s.about } : {}), ...(typeof s.kind === 'string' && CARD_KIND_NAME.test(s.kind) ? { kind: s.kind } : {}), ...idsIn(s.also) }];
  }) : [];
  const settled = Array.isArray(cards.settled) ? cards.settled.flatMap(value => {
    const s = obj(value);
    return s && visible(s.about) && count(s.through) !== null ? [{ about: s.about, through: s.through as number }] : [];
  }).slice(0, SETTLED_MAX) : [];
  const reviews = Array.isArray(cards.reviews) ? cards.reviews.flatMap(value => {
    const r = obj(value);
    if (!r || !visible(r.reviewerId) || (r.cardId !== undefined && !headId(r.cardId))) return [];
    if (r.endMark !== undefined && (typeof r.endMark !== 'string' || !r.endMark || r.endMark.length > 800)) return [];
    if (!r.cardId && !r.endMark) return [];
    return [{ reviewerId: r.reviewerId, ...(r.cardId ? { cardId: r.cardId } : {}), ...(r.endMark ? { endMark: r.endMark } : {}) }];
  }) : [];
  const next = headId(cards.next) ? cards.next : undefined;
  const todos = headId(cards.todos) ? cards.todos : undefined;
  if (!suggestions.length && !reviews.length && !next && !todos && !settled.length) return;
  return {
    ...(suggestions.length ? { suggestions } : {}), ...(reviews.length ? { reviews } : {}),
    ...(next ? { next } : {}), ...(todos ? { todos } : {}), ...(settled.length ? { settled } : {}),
  };
}

/** What the held copy says of an import, by the names a `Session` has them under; never its folder, branch or ids at the source. */
export type HeldImport = Pick<ImportedFrom, 'at' | 'continuedAt' | 'filedAt'> & { origin: string };

export const heldImportOf = ({ origin, at, continuedAt, filedAt }: ImportedFrom): HeldImport => ({
  origin, at, ...(continuedAt !== undefined ? { continuedAt } : {}), ...(filedAt !== undefined ? { filedAt } : {}),
});

function asHeldImport(raw: unknown): HeldImport | null {
  const r = obj(raw);
  const origin = r && text(r.origin);
  const at = r && count(r.at);
  if (!origin || at === null) return null;
  const continuedAt = count(r!.continuedAt);
  const filedAt = count(r!.filedAt);
  return { origin, at, ...(continuedAt !== null ? { continuedAt } : {}), ...(filedAt !== null ? { filedAt } : {}) };
}

/** A request's address as sent: a web page, nothing else a click could open. */
function asRequestRef(raw: unknown): RequestRef | null {
  const r = obj(raw);
  const url = r && text(r.url);
  if (!r || !url || url.length > 2000 || !/^https?:\/\//i.test(url) || !Number.isInteger(r.number) || (r.number as number) < 1 || (r.host !== 'github' && r.host !== 'gitlab')) return null;
  return { host: r.host, number: r.number as number, url };
}

function asHead(raw: unknown, runsOn: string): AccountHead | null {
  const r = obj(raw);
  if (!r) return null;
  const id = text(r.id);
  const title = text(r.title);
  const createdAt = count(r.createdAt);
  const updatedAt = count(r.updatedAt);
  if (!id || title === null || createdAt === null || updatedAt === null) return null;
  if (!AGENTS.includes(r.agent as Agent) || !STATES.includes(r.state as SessionState)) return null;
  const p = obj(r.project);
  const projectId = p && text(p.id);
  const hostId = text(r.hostId);
  const importedFrom = asHeldImport(r.importedFrom);
  const jobRun = obj(r.jobRun);
  const job = text(jobRun?.job);
  const occurrence = text(jobRun?.occurrence);
  const review = asReviewMark(r.review);
  const openCards = r.archived === true ? undefined : asOpenCards(r.openCards);
  const pendingInputIds = r.archived !== true && Array.isArray(r.pendingInputIds) ? r.pendingInputIds.filter(headId) : [];
  const lastReply = r.archived === true ? null : asLastReply(r.lastReply);
  const requestRef = asRequestRef(r.requestRef);
  const ran = obj(r.ranBy);
  const ranId = text(ran?.id);
  const ranVersion = ran && Number.isInteger(ran.version) && (ran.version as number) > 0 ? (ran.version as number) : null;
  return {
    id,
    runsOn,
    title,
    agent: r.agent as Agent,
    state: r.state as SessionState,
    note: text(r.note) ?? '',
    ...(openCards ? { openCards } : {}),
    ...(pendingInputIds.length ? { pendingInputIds } : {}),
    ...(lastReply ? { lastReply } : {}),
    project: p && projectId ? { id: projectId, name: text(p.name) ?? '' } : null,
    ...(r.guide === 'onboarding' || r.guide === 'onboarding-live' ? { guide: r.guide } : {}),
    ...(r.scheduledWorkspace === true ? { scheduledWorkspace: true as const } : {}),
    ...(job && occurrence ? { jobRun: { job, occurrence } } : {}),
    ...(ranId && ranVersion !== null ? { ranBy: { id: ranId, version: ranVersion } } : {}),
    ...(hostId ? { hostId } : {}),
    ...(importedFrom ? { importedFrom } : {}),
    ...(review ? { review } : {}),
    repos: Array.isArray(r.repos) ? r.repos.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 300).slice(0, 20) : [],
    // A head from before filing travelled: where it says its project is.
    filing: FILINGS.includes(r.filing as FilingStatus) ? (r.filing as FilingStatus) : p && projectId ? 'started' : 'unscoped',
    branch: text(r.branch) || null,
    request: REQUESTS.includes(r.request as PullRequestState) ? (r.request as PullRequestState) : null,
    ...(requestRef ? { requestRef } : {}),
    ...(r.stopped === true ? { stopped: true } : {}),
    ...(count(r.completedAt) !== null ? { completedAt: r.completedAt as number } : {}),
    ...(r.archived === true ? { archived: true as const } : {}),
    ...(r.archived === true && headId(r.archivedWith) ? { archivedWith: r.archivedWith as string } : {}),
    ...(r.archived === true && r.archivedWithContainer === true ? { archivedWithContainer: true as const } : {}),
    createdAt,
    updatedAt,
    lastActivityAt: count(r.lastActivityAt) ?? updatedAt,
    messages: count(r.messages) ?? 0,
    chunks: count(r.chunks) ?? 0,
    ...marksOf(r.marks, count(r.chunks) ?? 0),
    ...(asSessionSettings(r.settings) ? { settings: asSessionSettings(r.settings)! } : {}),
    ...linkAndWorkstream(r),
  };
}

/** At most this many chunks carry a mark in a head (20,000 messages); a longer conversation's head carries none. */
export const HEAD_MARKS_MAX = 400;
const MARK = /^[\w-]{1,16}$/;

/** A head's chunk marks as sent, or nothing when they are not one short mark per chunk. */
function marksOf(raw: unknown, chunks: number): Pick<AccountHead, 'marks'> {
  if (!Array.isArray(raw) || raw.length !== chunks || chunks > HEAD_MARKS_MAX || !raw.every((m) => typeof m === 'string' && MARK.test(m))) return {};
  return { marks: raw as string[] };
}

function linkAndWorkstream(r: Record<string, unknown>): Pick<AccountHead, 'link' | 'hiddenParent' | 'workstream'> {
  const link = asHeadLink(r.link);
  const workstream = asHeadWorkstream(r.workstream);
  return { ...(link ? { link } : headId(r.hiddenParent) ? { hiddenParent: r.hiddenParent } : {}), ...(workstream ? { workstream } : {}) };
}

/** A sidebar's mark as another machine sent it, each part within what a sidebar of this one may hold; or null. */
function asAsideMark(raw: unknown): AsideOf | null {
  const aside = sanitizeAside(raw);
  if (!aside || !headId(aside.sessionId) || !headId(aside.at) || !aside.key || aside.key.length > ASIDE_KEY_MAX) return null;
  if ((aside.name?.length ?? 0) > SUBJECT_NAME_MAX || aside.summary.length > SUBJECT_SUMMARY_MAX) return null;
  return aside;
}

/**
 * A head's record as opened, or null when it is not one. Which machine may say it runs the session, and
 * which record id it must be under, are the caller's to check.
 */
export function asHeadRecord(raw: unknown): HeadRecord | null {
  const r = obj(raw);
  const machine = r && obj(r.machine);
  const id = machine && text(machine.id);
  if (!r || !machine || !id || (r.kind !== 'head' && r.kind !== ASIDE_HEAD_KIND)) return null;
  const head = asHead(r.session, id);
  if (!head) return null;
  const named = { id, name: text(machine.name) || 'Another computer' };
  // A sidebar's mark is taken only from a record of its kind, whose parent it names as its host; any other head has none.
  if (r.kind === 'head') return { machine: named, head };
  const aside = asAsideMark(obj(r.session)?.aside);
  if (!aside || aside.sessionId !== head.hostId || head.archived) return null;
  return { machine: named, head: { ...head, aside } };
}

/** A held chunk as opened, or null when it is not chunk `n` of that session. */
export function asAccountChunk(raw: unknown, sessionId: string, n: number): AccountChunk | null {
  const r = obj(raw);
  if (!r || r.kind !== 'chunk' || r.sessionId !== sessionId || r.n !== n || !Array.isArray(r.messages)) return null;
  return { n, messages: asMessages(r.messages) };
}

/** The messages of a list another machine sent: anything that is not one is left out. */
function asMessages(raw: readonly unknown[]): ChatMessage[] {
  return raw.filter((m): m is ChatMessage => {
    const message = obj(m);
    return message !== null && (message.author === 'you' || message.author === 'agent') && typeof message.text === 'string' && (message.id === undefined || typeof message.id === 'string');
  });
}

/** One page of a conversation as another machine answered `session.read` (shared/transcript-page.ts). */
export interface RemotePage {
  messages: ChatMessage[];
  before: string | null;
  total: number;
}

/** A `session.read` answer as opened, or null when it is not one. */
export function asRemotePage(raw: unknown): RemotePage | null {
  const r = obj(raw);
  if (!r || !Array.isArray(r.messages) || (r.before !== null && typeof r.before !== 'string') || count(r.total) === null) return null;
  return { messages: asMessages(r.messages), before: r.before as string | null, total: r.total as number };
}

/**
 * What of another machine's live patch is shown here: the conversation and what the agent is doing now, and what the
 * page draws beside it (account-sessions.md, "A session on another computer drawn as one here"): the model and mode,
 * the queue, how full the context window is, the changed files as carried, the commands, background work, helpers and
 * slash commands. Each part is taken only in the shape it must have; anything else is left out. Null when nothing is left.
 */
export function asRemotePatch(raw: unknown): LivePatch | null {
  const r = obj(raw);
  if (!r) return null;
  const removed = Array.isArray(r.removedMessages) ? r.removedMessages.filter((id): id is string => typeof id === 'string') : [];
  const list = <K extends keyof LivePatch>(key: K): Partial<LivePatch> => (Array.isArray(r[key]) ? { [key]: (r[key] as unknown[]).filter((x) => obj(x) !== null) } : {});
  const out: LivePatch = {
    ...(Array.isArray(r.messages) ? { messages: asMessages(r.messages) } : {}),
    ...(removed.length > 0 ? { removedMessages: removed } : {}),
    ...(typeof r.status === 'string' ? { status: r.status } : {}),
    ...(asSessionSettings(r.settings) ? { settings: asSessionSettings(r.settings)! } : {}),
    ...(asQueue(r.queue) ? { queue: asQueue(r.queue)! } : {}),
    ...(r.context === null || obj(r.context) ? { context: r.context as LivePatch['context'] } : {}),
    ...(Array.isArray(r.files) ? { files: asFiles(r.files) } : {}),
    ...(r.filesProblem === null || typeof r.filesProblem === 'string' ? { filesProblem: r.filesProblem } : {}),
    ...(r.subagentsAfter === null || typeof r.subagentsAfter === 'string' ? { subagentsAfter: r.subagentsAfter } : {}),
    ...(r.kestrelTools === 'connected' || r.kestrelTools === 'missing' || r.kestrelTools === 'unknown' ? { kestrelTools: r.kestrelTools } : {}),
    ...(Array.isArray(r.kestrelMissing) ? { kestrelMissing: r.kestrelMissing.filter((x): x is string => typeof x === 'string') } : {}),
    ...(Array.isArray(r.projectMissing) ? { projectMissing: r.projectMissing.filter((x): x is string => typeof x === 'string' && x.length <= 1000).slice(0, 20) } : {}),
    ...list('subagents'),
    ...list('backgroundTasks'),
    ...list('commands'),
    ...list('slashCommands'),
    ...list('mcpServers'),
  };
  return Object.keys(out).length > 0 ? out : null;
}

/** A session's model and mode as another machine sent them (a head, a live patch, the held queue's own file), or null. */
export function asSessionSettings(raw: unknown): SessionSettings | null {
  const r = obj(raw);
  if (!r || typeof r.model !== 'string' || !isPermissionLevel(r.permission)) return null;
  return { model: r.model, permission: r.permission, ...(typeof r.effort === 'string' ? { effort: r.effort } : {}), ...(typeof r.fast === 'boolean' ? { fast: r.fast } : {}) };
}

/** The held messages as another machine sent them, or null. */
function asQueue(raw: unknown): SessionQueue | null {
  const r = obj(raw);
  if (!r || !Array.isArray(r.items) || typeof r.held !== 'boolean') return null;
  return { ...r, items: r.items.filter((x) => obj(x) !== null), held: r.held } as SessionQueue;
}

/** The changed files as another machine carried them: each with a path, a status and its diff (or what was held back). */
function asFiles(raw: readonly unknown[]): ChangedFile[] {
  return raw.flatMap((f) => {
    const o = obj(f);
    if (!o || typeof o.path !== 'string' || (o.status !== 'M' && o.status !== 'A' && o.status !== 'D') || typeof o.diff !== 'string') return [];
    return [{ path: o.path, status: o.status, diff: o.diff, ...(typeof o.heldBack === 'number' ? { heldBack: o.heldBack } : {}) }];
  });
}

/** Why a route Kestrel does not carry to another computer yet is refused for a session that computer runs. */
export function notCarriedRefusal(machineName: string): string {
  return `Kestrel does not carry this to a session ${machineName} runs yet. Update Kestrel on both computers.`;
}

/**
 * Another machine's refusal as it is shown: its own words, or, when it gave none, that it refused (item 81: an empty
 * reason once reached the window as an empty toast). Every refusal of a remote action is worded through this.
 */
export function refusedThere(machineName: string, reason: unknown): string {
  const said = typeof reason === 'string' ? reason.trim() : '';
  return said || `${machineName} refused that without saying why. Look at Kestrel there.`;
}

/**
 * Why an action on a session on another machine was not done: that machine could not be reached ("Mac mini cannot
 * be reached."), with why the link said so. Nothing is held for later (that is issue 53).
 */
export function unreachableRefusal(machineName: string, why: string): string {
  const reason = why.trim();
  return `${machineName} cannot be reached, so nothing was done there.${reason ? ` ${reason}` : ''} Try again when it is back.`;
}

/** Why something read from a session's own machine is not shown: that machine could not be reached. Nothing is held for later. */
export function notReachedRead(what: string, machineName: string): string {
  return `${machineName} cannot be reached, so ${what} cannot be shown now. Try again when it is back.`;
}

/** Why a session's model and mode cannot be changed from here now: its machine could not be reached (issue 79). */
export function notReachedSettings(machineName: string): string {
  return `${machineName} cannot be reached, so this session's model and mode cannot be changed from here now. Try again when it is back.`;
}

/**
 * What of a head says its conversation changed: kept with the chunks fetched, and compared before fetching again. Its
 * chunk marks are part of it, so a message changed in place counts; a head without them (an older machine) compares
 * as it always did.
 */
export function conversationStamp(head: Pick<AccountHead, 'lastActivityAt' | 'messages' | 'chunks' | 'marks'>): string {
  return `${head.lastActivityAt}|${head.messages}|${head.chunks}${head.marks ? `|${head.marks.join('.')}` : ''}`;
}

/** The chunk marks a kept stamp was made with (`conversationStamp`); null when it has none. */
function stampMarks(stamp: string): string[] | null {
  const marks = stamp.split('|')[3];
  return marks === undefined ? null : marks === '' ? [] : marks.split('.');
}

/**
 * Which chunks of a conversation to read again, given what is kept of it (the stamp and chunk count it was stored with;
 * null when nothing is): every chunk whose mark differs, and the new ones, when both sides have marks. Without them,
 * as before: messages are added at the end, so the last kept chunk (it may have been part full or still streaming)
 * and the new ones.
 */
export function chunksToRead(kept: { stamp: string; chunks: number } | null, head: Pick<AccountHead, 'chunks' | 'marks'>): number[] {
  const all = Array.from({ length: head.chunks }, (_, n) => n);
  if (!kept || !kept.stamp || kept.chunks > head.chunks) return all;
  const before = stampMarks(kept.stamp);
  const marks = head.marks;
  if (marks && before) return all.filter((n) => n >= before.length || before[n] !== marks[n]);
  // Kept before heads carried marks: nothing says an earlier chunk is still as kept (a card settled in place since),
  // and the stamp stored after this read vouches for every chunk, so all of it is read this once.
  if (marks) return all;
  return all.filter((n) => n >= Math.max(0, kept.chunks - 1));
}

/** The machine of that id among those known, or a stand-in that says only that it is another computer. */
export function whereIsMachine(id: string, machines: readonly Machine[]): Machine {
  return machines.find((m) => m.id === id) ?? { id, name: 'another computer' };
}

/**
 * The panes drawn from the screen of the computer a session runs on, which is why they are not drawn on another one:
 * the browser pane is that computer's own browser window, which its agent drives, and the simulator is that computer's
 * own simulator. Neither has a picture another computer can be given (the one technical exception to "one account, one
 * view" for panes; docs/designs/kestrel.md, "A terminal of a session on another computer"). A session's terminal is
 * not one of them: it opens from any desk of the account (server/src/terminals/across/).
 */
export type OwnScreenPane = 'browser' | 'simulator';
const OWN_SCREEN_PANE: Record<OwnScreenPane, string> = { browser: 'The browser pane', simulator: 'The simulator' };

/** Why such a pane is not drawn here: "The browser pane is Mac mini’s own screen, which its agent drives, so it is not drawn on this one." */
export const paneOnItsOwnScreen = (pane: OwnScreenPane, machine: string): string => `${OWN_SCREEN_PANE[pane]} is ${machine}’s own screen, which its agent drives, so it is not drawn on this one.`;

/**
 * Where a session runs: here, or on another machine of the account, online or not. A session with no
 * `runsOn` is this computer's own.
 */
export function whereIs(session: { runsOn?: string }, machines: readonly Machine[], online: ReadonlySet<string>): Whereabouts {
  if (!session.runsOn) return { here: true };
  const machine = whereIsMachine(session.runsOn, machines);
  return { here: false, machine, online: online.has(machine.id) };
}

/**
 * The line at the top of a remote conversation whose copy here is behind and whose machine was asked for the rest and
 * did not answer: "Mac mini did not answer. Shown as of 14:02; anything newer is still on Mac mini." The time is
 * when this computer last read the conversation from the account; a day other than today is named. Never "asleep":
 * whether a machine is asleep is not known here (presence is a later stage).
 */
export function notAnsweredText(machineName: string, asOf: number | null, now: number = Date.now()): string {
  const said = `${machineName} did not answer.`;
  const rest = `anything newer is still on ${machineName}.`;
  if (asOf === null) return `${said} Anything newer than what is shown is still on ${machineName}.`;
  const at = new Date(asOf);
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const today = at.toDateString() === new Date(now).toDateString();
  return `${said} Shown as of ${today ? time : `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`}; ${rest}`;
}
