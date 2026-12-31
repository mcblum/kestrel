// Acting on a session another computer of the account runs (account-sessions.md, section 9.2; Matt, 2026-12-20: "one
// account, one view"). The window calls the same routes for a session here or there; for one there, http.ts hands the
// route to this module, which maps it to the matching operation of the closed list (`CONNECT_OPS`) and carries it out
// through the funnel (@kestrel/held: `perform`), which finds the computer that holds the session and runs the same
// handler there. Its refusal comes back with its reason; an answer that never came is unknown, said as such (issue 53),
// and the window keeps what was typed.
import { randomUUID } from 'node:crypto';
import { NotAnswered, type HeldFunnel } from '@kestrel/held';
import { draftRefs } from '../attachments/api.ts';
import type { AttachmentStore } from '../attachments/store.ts';
import type { RemoteAnswer } from '../connect/link/remote-sessions.ts';
import { decodedSegment } from '../request-fields.ts';
import { checkRequest, heldOf, SESSION_SECTIONS, type ConnectOp, type SessionSection } from '@kestrel/agent-contract/connect';
import { AT } from '@kestrel/agent-contract/core';
import { notCarriedRefusal, refusedThere, unreachableRefusal, type Machine } from '@kestrel/agent-contract/computers';
import { tooLargeToBring } from '../shared/remote-carry.ts';
import { Refused } from '@kestrel/agent-contract/core';
import type { ElsewherePlacement } from '../arrange-elsewhere.ts';
import { asideTitle, ownedByFollowup, sanitizeAside } from '@kestrel/agent-contract/sessions';
import { isSelectableAgent } from '@kestrel/agent-contract/core';
import type { AccountHead } from '@kestrel/agent-contract/computers';
import { FOLLOWUP_TIMEOUT_MS } from '../followups/ask-time.ts';

/** One operation asked of the computer that holds what it names, answered as the other computer answered it. */
export type Ask = (op: ConnectOp, args: Record<string, unknown>) => Promise<RemoteAnswer>;

export interface RemoteActionDeps {
  /** The funnel's `perform`: the only way an operation on a held item is carried out (@kestrel/held). */
  perform: HeldFunnel['perform'];
  /** This computer's drafts, whose files a reply carries there; null where there are none. */
  drafts: Pick<AttachmentStore, 'draftFiles' | 'removeDraft'> | null;
  /** A session that computer just made from this one (a fork): listed here at once, until its own head arrives. */
  listed?: (machine: Machine, fromSessionId: string, made: Body) => Promise<void>;
  /**
   * A sidebar that computer just made of this session: drawn in its pane here at once, until its own head arrives;
   * `replaced`, the one it made again with another agent, which that computer said it deleted.
   */
  /**
   * Draws a sidebar `machine` made at this window's word; answers the sidebar of that parent and key this computer knows
   * is current when it is not the one made (a newer one replaced it there meanwhile), or null when it is.
   */
  listedAside?: (machine: Machine, parentId: string, made: Body, replaced: string | null) => Promise<Body | null>;
  /** A project as the window lists it, as the computer that runs the session knows it (`projectOn`); null when it has none. */
  projectThere?: (projectId: string, machine: string) => Promise<{ id: string; name: string } | null>;
  /** Where the new session of a Move to project is put in the view (arrange-elsewhere.ts `placeElsewhere`). */
  placed?: ElsewherePlacement;
  /** The encrypted account copy, available for an attachment read when its computer cannot be reached. */
  heldAttachment?: (machine: string, sessionId: string, attachmentId: string) => Promise<{ type: string; bytes: Buffer } | null>;
}

/**
 * The funnel as an `Ask` for a session `machine` runs: an operation on the session finds its holder itself; one asked
 * of a chosen computer (a draft's file, `by: AT`) goes to `machine`. A refusal keeps its reason; no answer is unknown.
 */
export function funnelAsk(perform: HeldFunnel['perform'], machine: Pick<Machine, 'id'>, timeoutMs?: number): Ask {
  return async (op, args) => {
    try {
      const opts = { ...(heldOf(op)?.by === AT ? { at: machine.id } : {}), ...(timeoutMs ? { timeoutMs } : {}) };
      return { ok: true, result: await perform(op, args as never, Object.keys(opts).length ? opts : undefined) };
    } catch (error) {
      if (error instanceof NotAnswered) return { ok: false, reached: false, reason: error.message, ...(error.late ? { late: true as const } : {}) };
      if (error instanceof Refused) return { ok: false, reached: true, reason: error.message };
      throw error;
    }
  };
}

/**
 * The funnel's `attempt` as an `Ask` of `machine`, for a caller that names the computer (a start, its choices, the
 * pictures it carries; `by: AT`): its refusal, its answer or that it was not reached, as the transport words them.
 */
export function attemptAsk(attempt: HeldFunnel['attempt'], machine: Pick<Machine, 'id'>): Ask {
  return async (op, args) => {
    const answer = await attempt(op, args as never, { at: machine.id });
    return answer.ok ? { ok: true, result: answer.result } : { ok: false, reached: answer.reached, reason: answer.reason, ...(answer.late ? { late: true as const } : {}) };
  };
}

export type ActionAnswer = { status: number; body?: unknown };
/** A route's answer for a session there: a JSON body, or a file's bytes (a document tab, a picture in a message). */
export type RemoteRouteAnswer = ActionAnswer | { status: 200; type: string; bytes: Buffer };

export type Body = Record<string, unknown>;

/** One route as the operation it maps to: its arguments from the request, and its answer in the route's own shape. */
interface Mapped {
  op: ConnectOp;
  args: Body;
  /** The local route's answer from the operation's result; 204 when the route answers nothing. */
  shape: (result: unknown, machine: Machine) => RemoteRouteAnswer;
}

/** What one route is asked with: its method, path parts, query, and its body read once. */
interface Asked {
  parts: readonly string[];
  method: string;
  url: URL;
  body: Body;
  sessionId: string;
}

const field = (result: unknown, name: string): unknown => (typeof result === 'object' && result !== null ? (result as Body)[name] : undefined);
const asIs = (result: unknown): ActionAnswer => ({ status: 200, body: result });
const created = (result: unknown): ActionAnswer => ({ status: 201, body: result });
const nothing = (): ActionAnswer => ({ status: 204 });
/** A file's bytes as that computer sent them, or that it was too large to bring over, naming where it is. */
const bytes = (result: unknown, machine: Machine): RemoteRouteAnswer => {
  const type = field(result, 'type');
  const data = field(result, 'data');
  if (typeof type === 'string' && typeof data === 'string') return { status: 200, type, bytes: Buffer.from(data, 'base64') };
  if (typeof field(result, 'tooLarge') === 'number') return { status: 413, body: { error: tooLargeToBring('That file', machine.name) } };
  return { status: 502, body: { error: `${machine.name} answered with something that is not a file.` } };
};
/** Only what was given: a field left out stays out, as the route reads it. */
const given = (body: Body, names: readonly string[]): Body => Object.fromEntries(names.filter((n) => body[n] !== undefined).map((n) => [n, body[n]]));
/** A query value, when it is there. */
const query = (url: URL, name: string): Body => (url.searchParams.has(name) ? { [name]: url.searchParams.get(name) ?? '' } : {});

/** The routes with an item after what they act on (`commands/:id/stop`, `suggestions/:id/answer`). */
function itemRoute({ parts, method, body, sessionId }: Asked): Mapped | null {
  const [what, sub, action] = [parts[3], parts[4], parts[5]];
  if (!sub) return null;
  const item = decodedSegment(sub);
  if (what === 'suggestions' && method === 'POST') {
    const suggestionId = item;
    if (action === 'answer') return { op: 'suggestion.answer', args: { sessionId, suggestionId, ...given(body, ['button', 'picks', 'toggles', 'text', 'revision', 'answers']) }, shape: asIs };
    if (action === 'dismiss') return { op: 'suggestion.dismiss', args: { sessionId, suggestionId }, shape: asIs };
    if (action === 'undo') return { op: 'suggestion.undo', args: { sessionId, suggestionId }, shape: asIs };
  }
  if (what === 'background-tasks' && action === 'stop' && method === 'POST') return { op: 'background.stop', args: { sessionId, taskId: item }, shape: nothing };
  if (what === 'commands' && action === 'output' && method === 'GET') return { op: 'command.output', args: { sessionId, commandId: item }, shape: asIs };
  if (what === 'commands' && action === 'retry' && method === 'POST') return { op: 'command.retry', args: { sessionId, commandId: item }, shape: asIs };
  if (what === 'commands' && action === 'stop' && method === 'POST') return { op: 'command.stop', args: { sessionId, commandId: item }, shape: nothing };
  return null;
}

/** The reads of the session's page beside its conversation. */
function readRoute({ parts, url, sessionId }: Asked): Mapped | null {
  const what = parts[3]!;
  if (SESSION_SECTIONS.includes(what as SessionSection)) return { op: 'session.details', args: { sessionId, section: what, ...(url.searchParams.get('refresh') === '1' ? { refresh: true } : {}) }, shape: asIs };
  const path = { path: url.searchParams.get('path') ?? '' };
  switch (what) {
    case 'context':
      return { op: 'session.context', args: { sessionId }, shape: asIs };
    case 'files':
      return { op: 'session.files', args: { sessionId, ...path, ...query(url, 'folder') }, shape: asIs };
    case 'file':
      return { op: 'session.file', args: { sessionId, ...path, ...query(url, 'folder') }, shape: asIs };
    case 'document':
      return { op: 'session.document', args: { sessionId, ...path }, shape: bytes };
    case 'document-place':
      return { op: 'session.documentPlace', args: { sessionId, ...path }, shape: asIs };
    case 'raw':
      return { op: 'session.raw', args: { sessionId, ...path }, shape: bytes };
    case 'file-copy':
      return { op: 'session.fileCopy', args: { sessionId, ...path }, shape: bytes };
    case 'diff':
      return { op: 'session.diff', args: { sessionId, ...path }, shape: asIs };
    case 'review':
      return { op: 'session.reviewOf', args: { sessionId }, shape: asIs };
    default:
      return null;
  }
}

/** The actions of the conversation and the page: a button the window shows, as the route takes it. */
function actionRoute({ parts, body, sessionId }: Asked): Mapped | null {
  switch (parts[3]) {
    case 'answer':
      return { op: 'session.answer', args: { sessionId, ...given(body, ['requestId', 'optionId', 'text', 'answers', 'confirmed', 'cancelled']) }, shape: nothing };
    case 'stop':
      return { op: 'session.stop', args: { sessionId }, shape: nothing };
    case 'compact':
      return { op: 'session.compact', args: { sessionId }, shape: asIs };
    case 'autopilot':
      return { op: 'autopilot.set', args: { sessionId, ...given(body, ['on', 'merge', 'watch']) }, shape: asIs };
    case 'review-autopilot':
      return { op: 'review.watch', args: { sessionId, ...given(body, ['on', 'cardId', 'autoApprove']) }, shape: asIs };
    case 'review-reply':
      return { op: 'review.post', args: { sessionId, ...given(body, ['cardId', 'verdict', 'summary', 'findings', 'withoutComment', 'close']) }, shape: (result) => ({ status: 200, body: field(result, 'review') }) };
    case 'findings':
      return { op: 'findings.act', args: { sessionId, ...given(body, ['cardId', 'findingId', 'findingIds', 'action', 'text', 'answers', 'comments']) }, shape: asIs };
    case 'review-end':
      return { op: 'reviewEnd.act', args: { sessionId, ...given(body, ['cardId', 'action', 'findingIds']) }, shape: asIs };
    case 'role':
      return { op: 'session.role', args: { sessionId, ...given(body, ['role', 'brief']) }, shape: asIs };
    case 'review':
      return { op: 'session.review', args: { sessionId, comment: body.comment === true }, shape: asIs };
    case 'fork':
      return { op: 'session.fork', args: { sessionId, ...given(body, ['turn']) }, shape: created };
    case 'asides':
      return { op: 'session.aside', args: { sessionId, ...given(body, ['at', 'key', 'subject', 'agent']) }, shape: asIs };
    case 'pr-workflow':
      if (body.action === 'cancel') return { op: 'pr.cancelWorkflow', args: { sessionId, ...given(body, ['workflowId']) }, shape: nothing };
      if (body.action === 'resume') return { op: 'pr.resumeWorkflow', args: { sessionId, ...given(body, ['index', 'number', 'workflowId']) }, shape: nothing };
      if (body.action === 'skipCheck') return { op: 'pr.skipCheck', args: { sessionId, ...given(body, ['workflowId', 'check', 'commit']) }, shape: nothing };
      if (typeof body.skip === 'boolean') return { op: 'pr.skipWorkflow', args: { sessionId, skip: body.skip, ...given(body, ['number', 'workflowId']) }, shape: body.skip ? asIs : nothing };
      return { op: 'pr.startWorkflow', args: { sessionId, ...given(body, ['number', 'workflow', 'remember', 'workflowId']) }, shape: nothing };
    case 'pr-prepare':
      return { op: 'pr.prepare', args: { sessionId, generated: body.generated === true }, shape: asIs };
    case 'pr-create':
      return { op: 'pr.create', args: { sessionId, ...given(body, ['title', 'body', 'base', 'draft', 'autopilot']) }, shape: asIs };
    case 'pr-merge-preview':
      return { op: 'pr.mergePreview', args: { sessionId, ...given(body, ['number']) }, shape: asIs };
    case 'pr-merge':
      return { op: 'pr.merge', args: { sessionId, ...given(body, ['number', 'sha', 'base', 'method']) }, shape: asIs };
    default:
      return null;
  }
}

/** The operation a session route maps to, or null when the list has none for it. */
export function mapRoute(asked: Asked): Mapped | null {
  const { parts, method, body, sessionId } = asked;
  // Its title, tags, group and archive are the account's arrangement (arrange-elsewhere.ts), taken before this.
  if (parts.length === 3 && method === 'DELETE') return { op: 'session.delete', args: { sessionId }, shape: nothing };
  if (parts[3] === 'review' && parts[4] === 'stop' && parts.length === 5 && method === 'POST') return { op: 'session.stopReview', args: { sessionId, ...given(body, ['reviewerId']) }, shape: nothing };
  if (parts.length === 6) return itemRoute(asked);
  // A tool's picture in the conversation, from the session's media folder there.
  if (parts.length === 5 && parts[3] === 'media' && parts[4] && method === 'GET') return { op: 'media.read', args: { sessionId, name: decodedSegment(parts[4]) }, shape: bytes };
  if (parts.length === 5 && parts[3] === 'attachments' && parts[4] && method === 'GET') {
    return { op: 'attachment.read', args: { sessionId, attachmentId: decodedSegment(parts[4]) }, shape: bytes };
  }
  // A followup checklist made from a finished reply, where the session runs; it joins the account's followups.
  if (parts.length === 5 && parts[3] === 'followup' && parts[4] && method === 'POST') return { op: 'session.followup', args: { sessionId, turn: decodedSegment(parts[4]) }, shape: asIs };
  if (parts.length === 5 && parts[3] === 'queue' && parts[4]) {
    if (method === 'POST' && parts[4] === 'send') return { op: 'queue.send', args: { sessionId }, shape: nothing };
    if (method === 'DELETE') return { op: 'queue.remove', args: { sessionId, messageId: decodedSegment(parts[4]) }, shape: nothing };
  }
  if (parts.length !== 4) return null;
  if (method === 'GET') return readRoute(asked);
  return method === 'POST' ? actionRoute(asked) : null;
}

/**
 * How a failed remote action is answered to the window: the computer's own reason (409), or that it could not be
 * reached (503). Never without words: a refusal with an empty reason says that it refused (`refusedThere`).
 */
export function failedRemoteAction(answer: Extract<RemoteAnswer, { ok: false }>, machineName: string): ActionAnswer {
  // Asked, and no answer came in time: unknown, never said as not done (the funnel's words say so).
  if (!answer.reached && answer.late) return { status: 504, body: { error: answer.reason } };
  return answer.reached ? { status: 409, body: { error: refusedThere(machineName, answer.reason) } } : { status: 503, body: { error: unreachableRefusal(machineName, answer.reason) } };
}

/** Asks one operation, checked first against the list as the other computer will check it. */
export async function asked(machine: Pick<Machine, 'id' | 'name'>, op: ConnectOp, args: Body, ask: Ask): Promise<{ ok: true; result: unknown } | { ok: false; answer: ActionAnswer }> {
  const checked = checkRequest({ op, args });
  if (!checked.ok) return { ok: false, answer: { status: 400, body: { error: checked.reason } } };
  const answer = await ask(op, args);
  return answer.ok ? answer : { ok: false, answer: failedRemoteAction(answer, machine.name) };
}

/**
 * The files of this computer's draft, sent to a draft of `machine`'s: the draft there and their ids, or the answer that
 * refuses them. A picture goes as a phone's photo does (`session.attach`); with `anyFile`, any other file the message
 * box takes goes too (`session.attachFile`, a desktop's). A start elsewhere carries pictures only.
 */
export async function sendFiles(machine: Machine, body: Body, drafts: RemoteActionDeps['drafts'], ask: Ask, anyFile = false): Promise<{ ok: true; attached: { draftId: string; attachments: string[] } | null } | { ok: false; answer: ActionAnswer }> {
  const refs = draftRefs(body);
  const files = refs ? (drafts ?? noDrafts()).draftFiles(refs) : [];
  const notPicture = anyFile ? undefined : files.find((f) => f.attachment.kind !== 'image');
  if (notPicture) return { ok: false, answer: { status: 409, body: { error: `Only pictures can go with a message to a session on ${machine.name}. ${notPicture.attachment.name} is not one.` } } };
  if (files.length === 0) return { ok: true, attached: null };
  const draftId = randomUUID();
  const ids: string[] = [];
  for (const { attachment, bytes: data } of files) {
    const op = attachment.kind === 'image' ? 'session.attach' : 'session.attachFile';
    const sent = await asked(machine, op, { draftId, name: attachment.name, mediaType: attachment.mediaType, data: data.toString('base64') }, ask);
    if (!sent.ok) return sent;
    const id = field(sent.result, 'id');
    if (typeof id !== 'string') return { ok: false, answer: { status: 502, body: { error: `${machine.name} did not say where it kept ${attachment.name}.` } } };
    ids.push(id);
  }
  return { ok: true, attached: { draftId, attachments: ids } };
}

/** As `sendFiles`, pictures only: what a start on another computer carries. */
export const sendPictures = (machine: Machine, body: Body, drafts: RemoteActionDeps['drafts'], ask: Ask) => sendFiles(machine, body, drafts, ask);

/**
 * A reply, with its files and the model, effort, fast mode or mode that ride on it, as the window's own reply carries
 * them: each file of this computer's draft is sent there first (`sendFiles`), then the message names them
 * (`session.reply`). Bypass is refused here before anything is sent, and there again. The draft here is dropped only
 * once the message went, so a refused or unreached reply keeps its files in the box.
 */
async function reply(machine: Machine, sessionId: string, body: Body, deps: RemoteActionDeps): Promise<ActionAnswer> {
  // The first reply to an imported chat or onboarding guide can choose its agent.
  const change = given(body, ['model', 'permission', 'effort', 'fast', 'agent', 'confirmUsage']);
  const checked = checkRequest({ op: 'session.reply', args: { sessionId, text: typeof body.text === 'string' && body.text.trim() ? body.text : 'x', ...change } });
  if (!checked.ok) return { status: 400, body: { error: checked.reason } };
  const ask = funnelAsk(deps.perform, machine);
  const files = await sendFiles(machine, body, deps.drafts, ask, true);
  if (!files.ok) return files.answer;
  const text = typeof body.text === 'string' && body.text.trim() ? body.text : '';
  const went = await asked(machine, 'session.reply', { sessionId, text, ...(files.attached ?? {}), ...change }, ask);
  if (!went.ok) return went.answer;
  const refs = draftRefs(body);
  if (refs) deps.drafts?.removeDraft(refs.draftId);
  return { status: 200, body: { outcome: field(went.result, 'outcome') } };
}

/**
 * How long a sidebar may take to be made there: the agent's own SDK copies the conversation (a fork), which can take
 * longer than an ordinary request's deadline.
 */
export const ASIDE_OPEN_TIMEOUT_MS = 2 * 60_000;

/** How long a whole file may take to come over: up to `FILE_CARRY_MAX` bytes on a slow link. */
export const FILE_COPY_TIMEOUT_MS = 60_000;

/**
 * How long a card's answer may take there: a design sent back waits, in turn, for the designer's own computer, asked
 * twice (delegate-elsewhere/delegate.ts `relayDesignNote`).
 */
export const CARD_ANSWER_TIMEOUT_MS = 90_000;

/** Operations whose work there outlasts an ordinary request's deadline, and how long each is waited for. */
const SLOW_OPS: Partial<Record<ConnectOp, number>> = { 'session.followup': FOLLOWUP_TIMEOUT_MS, 'session.aside': ASIDE_OPEN_TIMEOUT_MS, 'session.fileCopy': FILE_COPY_TIMEOUT_MS, 'suggestion.answer': CARD_ANSWER_TIMEOUT_MS };

/** How long the summary for a move may take there: a whole turn of its agent. */
export const DRAFT_SUMMARY_TIMEOUT_MS = 5 * 60_000;

/**
 * Move to another project, for a session there: the project the window chose, as that computer knows it, then its
 * agent's summary (`session.draftSummary`, waited for as a turn) or the move (`session.moveToProject`), both there.
 */
async function moveRoute(machine: Machine, sessionId: string, what: 'draft-summary' | 'move-to-project', body: Body, deps: RemoteActionDeps): Promise<ActionAnswer> {
  const chosen = typeof body.projectId === 'string' ? await deps.projectThere?.(body.projectId, machine.id) : null;
  if (!chosen) return { status: 400, body: { error: `projectId must be a project ${machine.name} has.` } };
  if (what === 'draft-summary') {
    const done = await asked(machine, 'session.draftSummary', { sessionId, projectName: chosen.name }, funnelAsk(deps.perform, machine, DRAFT_SUMMARY_TIMEOUT_MS));
    return done.ok ? asIs(done.result) : done.answer;
  }
  // The group chosen in the window (or null, the Sessions list): one of the view's, checked before anything is asked.
  const groupId = body.groupId === undefined ? undefined : body.groupId;
  if (groupId !== undefined && groupId !== null && typeof groupId !== 'string') return { status: 400, body: { error: 'groupId must be a group’s id, or null.' } };
  if (groupId !== undefined && deps.placed) {
    const refusal = await deps.placed.refusal(body.projectId as string, groupId);
    if (refusal) return { status: 409, body: { error: refusal } };
  }
  const done = await asked(machine, 'session.moveToProject', { sessionId, projectId: chosen.id, summary: typeof body.summary === 'string' ? body.summary : '' }, funnelAsk(deps.perform, machine));
  if (!done.ok) return done.answer;
  const made = (done.result as { id?: unknown } | null)?.id;
  if (groupId !== undefined && deps.placed && typeof made === 'string') {
    // The move is done there; a group that could not be set leaves the session where that computer put it.
    await deps.placed.put(made, groupId).catch((error: unknown) => console.error('[kestrel] could not put the moved session in its group', error));
  }
  return created(done.result);
}

function noDrafts(): never {
  throw new Refused('Files cannot be attached here: Kestrel has no agent runtime running.');
}

/**
 * Answers `/api/sessions/:id/...` for a session that runs on `machine`: carried out there through its operation by
 * the funnel, or refused saying it is not carried yet when the list has none. Reading its conversation is the route's own (remote-conversation.ts).
 */
export async function remoteActionRoute(parts: readonly string[], method: string, readBody: () => Promise<Body>, sessionId: string, machine: Machine, deps: RemoteActionDeps, url: URL = new URL('http://kestrel/')): Promise<RemoteRouteAnswer> {
  const body = method === 'GET' || method === 'DELETE' ? {} : await readBody();
  if (method === 'POST' && parts.length === 4 && parts[3] === 'reply') return reply(machine, sessionId, body, deps);
  if (method === 'POST' && parts.length === 4 && (parts[3] === 'draft-summary' || parts[3] === 'move-to-project')) return moveRoute(machine, sessionId, parts[3], body, deps);
  const mapped = mapRoute({ parts, method, url, body, sessionId });
  if (!mapped) return { status: 409, body: { error: notCarriedRefusal(machine.name) } };
  const done = await asked(machine, mapped.op, mapped.args, funnelAsk(deps.perform, machine, SLOW_OPS[mapped.op]));
  if (!done.ok) {
    if (done.answer.status === 503 && mapped.op === 'attachment.read' && typeof mapped.args.attachmentId === 'string') {
      const held = await deps.heldAttachment?.(machine.id, sessionId, mapped.args.attachmentId);
      if (held) return { status: 200, ...held };
    }
    return done.answer;
  }
  const answer = mapped.shape(done.result, machine);
  if (mapped.op === 'session.fork' && 'body' in answer && deps.listed) await deps.listed(machine, sessionId, (answer.body ?? {}) as Body);
  const aside = mapped.op === 'session.aside' && 'body' in answer ? field(answer.body, 'session') : undefined;
  const replaced = mapped.op === 'session.aside' && 'body' in answer ? field(answer.body, 'replaced') : undefined;
  if (!aside || typeof aside !== 'object' || !deps.listedAside || !('body' in answer)) return answer;
  // Answered late, after a newer sidebar of the same point replaced this one there: the window opens the current one.
  const current = await deps.listedAside(machine, sessionId, aside as Body, typeof replaced === 'string' && replaced ? replaced : null);
  if (!current) return answer;
  const { replaced: _replaced, ...rest } = (answer.body ?? {}) as Body;
  return { ...answer, body: { ...rest, session: current } };
}

/**
 * The head a sidebar that `machine` just made of `parent` is drawn from here until that computer's own arrives: the
 * parent's place, the sidebar's own id, title, agent and mark, nothing of a conversation yet. Null when what came back
 * is not a sidebar of that parent.
 */
export function asideHeadFrom(parent: AccountHead, made: Body, now: number): AccountHead | null {
  const aside = sanitizeAside(made.aside);
  const id = typeof made.id === 'string' && made.id ? made.id : null;
  // Made again from a followup's own sidebar: it stands where that one stood.
  const owner = parent.aside && ownedByFollowup(parent.aside) ? parent.aside.sessionId : parent.id;
  if (!id || !aside || aside.sessionId !== owner || !isSelectableAgent(made.agent)) return null;
  const { link: _link, workstream: _workstream, openCards: _cards, pendingInputIds: _inputs, lastReply: _reply, requestRef: _ref, marks: _marks, settings: _settings, review: _review, archived: _archived, archivedWith: _with, archivedWithContainer: _container, stopped: _stopped, completedAt: _completed, jobRun: _run, ranBy: _ranBy, scheduledWorkspace: _scheduled, guide: _guide, ...place } = parent;
  const createdAt = typeof made.createdAt === 'number' ? made.createdAt : now;
  return {
    ...place,
    id,
    title: typeof made.title === 'string' && made.title ? made.title.slice(0, 200) : asideTitle(aside),
    agent: made.agent,
    state: 'done',
    note: '',
    hostId: owner,
    aside,
    filing: 'hidden',
    request: null,
    createdAt,
    updatedAt: createdAt,
    lastActivityAt: createdAt,
    messages: 0,
    chunks: 0,
  };
}
