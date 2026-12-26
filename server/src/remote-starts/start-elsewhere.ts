// New session on another computer of the account (issue 52; account-sessions.md, "Starting a session on another
// computer, as built"). The window's New session box sends `POST /api/sessions` with `machine` naming the computer;
// http.ts hands it here, and it is asked of that computer as `session.start`, the operation a phone uses (A8), over
// the caller's sealed channel. That computer checks it as its own box's start is checked, with its switch, and
// answers with the new session's id or its refusal, which is shown in its words.
//
// The session's id is made here, by the window, and sent as the start id (Matt, 2026-11-28, Option A): that computer
// makes the session with exactly that id. So the session is put in this computer's replica under it before anything is
// asked (a provisional head), and its row and page are the real session from the first moment; the head that computer
// uploads replaces it. A start that is refused, or not answered after the retry, takes the head back, so a failed start
// never leaves a session listed (if it did start there after all, its own head lists it when it arrives). A computer
// from before answers with an id of its own: the head made here is taken back and one put under that id instead.
import { randomUUID } from 'node:crypto';
import type { HeldFunnel } from '@kestrel/held';
import { draftRefs } from '../attachments/api.ts';
import type { Agent, Project } from '@kestrel/agent-contract/core';
import { asked, attemptAsk, failedRemoteAction, sendPictures, type ActionAnswer, type Body, type RemoteActionDeps } from '../sessions/remote-actions.ts';
import { BYPASS_FROM_ELSEWHERE, checkRequest, type ConnectOp } from '@kestrel/agent-contract/connect';
import type { RemoteAnswer } from '../connect/link/remote-sessions.ts';
import type { AccountHead, Machine } from '@kestrel/agent-contract/computers';
import { asStartChoices, cloneOn, doesNotHave, projectOn, startMayHaveHappened, type RemoteStartChoices } from '@kestrel/agent-contract/delegation';

/**
 * How long a start on another computer is waited for. Not the 5 s of a call (CALL_TIMEOUT_MS): that computer answers
 * once it has accepted the start and made the session's row, and before that it may have to wake an agent to check
 * the model (a worker node's first start is cold) and, for a project it clones, ask the git host whether its key may
 * read each repository (`LS_REMOTE_TIMEOUT_MS`). The clone itself and the agent's start come after the answer.
 */
export const START_TIMEOUT_MS = 60_000;
/** A start that got no answer in time is asked once more, with the same id, before anything is said (item 81). */
export const START_TRIES = 2;

/** The account's other computers a session may start on; each is asked through the funnel (@kestrel/held). */
export interface StartComputers {
  list: () => Machine[];
}

export interface RemoteStartDeps extends Pick<RemoteActionDeps, 'drafts'> {
  /** The funnel a start is asked through (@kestrel/held, `session.start` by name). */
  held: Pick<HeldFunnel, 'attempt'>;
  timeoutMinutes?: number;
  /** The projects as the window lists them (`Workspace.view()`), to find the project's id on that computer. */
  projects: readonly Project[];
  /** A project of this computer's repository keys (repo-keys.ts), for the provisional head. */
  reposOf: (project: Project) => Promise<string[]>;
  /** Puts the provisional head in the replica (`AccountReplica.started`). */
  started: (machine: Machine, head: AccountHead) => Promise<void>;
  /** Takes it back after a start that failed (`AccountReplica.withdraw`); a head that computer uploaded stays. */
  withdraw: (sessionId: string) => Promise<void>;
  /** The start was answered: the head is an ordinary one from now on (`AccountReplica.answered`). */
  answered: (sessionId: string) => void;
  now: () => number;
  /** What that computer published that it offers (its `offers` record), or null: where a project it can clone is found. */
  offersOf?: (machine: Machine) => Promise<RemoteStartChoices | null>;
  /** How long each try waits: `START_TIMEOUT_MS` unless a test makes it shorter. */
  startTimeoutMs?: number;
}

/**
 * The start id: the window's, when it sent one (the same for every Enter on one draft, so a second Enter after "did
 * not answer in time" cannot start a second session), else one made here.
 */
const startIdOf = (body: Body): string => (typeof body.startId === 'string' && checkRequest({ op: 'session.start', args: { text: 'x', startId: body.startId } }).ok ? body.startId : randomUUID());

/**
 * Fields a computer on an older Kestrel does not take and starts without: to it an empty model is always Default, and the
 * effort and fast mode are the ones it remembers for the agent.
 */
const NOT_IN_OLDER = ['timeoutMinutes', 'modelPicked', 'effort', 'fast'] as const;

/**
 * `session.start` asked of `machine`, waited for as long as a start takes, and asked again with the same id when no
 * answer came in time: that computer answers a repeat with the session the first made. When the last try is late
 * too, it may have started there, and the words say so.
 */
export async function askStart(machine: Machine, args: Body, deps: Pick<RemoteStartDeps, 'held' | 'startTimeoutMs'>): Promise<{ ok: true; result: unknown } | { ok: false; answer: ActionAnswer }> {
  const checked = checkRequest({ op: 'session.start', args });
  if (!checked.ok) return { ok: false, answer: { status: 400, body: { error: checked.reason } } };
  for (let tries = 1; ; tries++) {
    // Asked of that computer by name, through the funnel (@kestrel/held): the only way a start reaches it.
    const answer = await deps.held.attempt('session.start', args as never, { at: machine.id, timeoutMs: deps.startTimeoutMs ?? START_TIMEOUT_MS });
    if (answer.ok) return answer;
    // Older receivers reject unknown fields before creating a session.
    const unknown = answer.reached ? NOT_IN_OLDER.find((field) => args[field] !== undefined && answer.reason === `session.start takes no ${field}.`) : undefined;
    if (unknown) return askStart(machine, Object.fromEntries(Object.entries(args).filter(([field]) => field !== unknown)), deps);
    if (!answer.late) return { ok: false, answer: failedRemoteAction(answer, machine.name) };
    if (tries >= START_TRIES) return { ok: false, answer: { status: 504, body: { error: startMayHaveHappened(machine.name) } } };
  }
}

/** The title shown until that computer's head arrives: what it answered, else the message's first line. */
const TITLE_MAX = 80;
function provisionalTitle(answered: unknown, text: string): string {
  if (typeof answered === 'string' && answered.trim()) return answered;
  const line = text.split('\n').find((l) => l.trim())?.trim() ?? '';
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line || 'New session';
}

const refused = (status: number, error: string): ActionAnswer => ({ status, body: { error } });

/** Why a body cannot start a session on `machine` before anything is asked of it, or null. */
function bodyRefusal(body: Body, machine: Machine): string | null {
  if (body.permission === 'bypass') return BYPASS_FROM_ELSEWHERE;
  if (body.permission !== 'ask' && body.permission !== 'auto') return `A session on ${machine.name} starts in Manual or Auto from here.`;
  if (body.purpose !== undefined) return `Set up this computer's agent runs on the computer it sets up.`;
  return null;
}

/**
 * Before pictures are sent there, what that computer already says it would refuse (`session.startChoices`): its
 * switch is off, or it cannot start the agent asked for. No operation takes back a picture sent for a start it then
 * refuses, so a start it is known to refuse sends none. Asked only when there are pictures to send.
 */
async function knownRefusal(machine: Machine, body: Body, deps: Pick<RemoteStartDeps, 'held'>): Promise<ActionAnswer | null> {
  // Asked of that computer by name, through the funnel (@kestrel/held).
  const choices = await asked(machine, 'session.startChoices', {}, attemptAsk(deps.held.attempt.bind(deps.held), machine));
  if (!choices.ok) return choices.answer;
  const there = asStartChoices(choices.result);
  if (!there) return null;
  if (!there.allowed) return refused(409, there.refusal ?? `Starting sessions on ${machine.name} from other devices is off in its Settings.`);
  const missing = there.missing.find((m) => m.agent === body.agent);
  return missing ? refused(409, missing.reason) : null;
}

/**
 * Starts a session on `machine` from the New session box's body (`prompt`, `agent`, `model`, `permission`,
 * `projectId` as listed here, and the draft's pictures). The answer is the route's own: 201 with the session's id
 * and where it runs, or the refusal with its reason (409 from there, 503 when it cannot be reached).
 */
export async function remoteStartRoute(body: Body, machine: Machine, deps: RemoteStartDeps): Promise<ActionAnswer> {
  const wrong = bodyRefusal(body, machine);
  if (wrong) return refused(409, wrong);
  const project = typeof body.projectId === 'string' && body.projectId ? deps.projects.find((p) => p.id === body.projectId) : null;
  if (project === undefined) return refused(409, 'That project is not listed here any more.');
  const has = project ? projectOn(project, machine.id) : null;
  // A project it does not have but has said it would clone when a session starts there (a worker node, item 64).
  const clone = has === undefined && project && deps.offersOf ? cloneOn(project, await deps.offersOf(machine)) : undefined;
  const theirs = has !== undefined ? has : clone?.id;
  if (theirs === undefined) return refused(409, doesNotHave(machine.name, project!.name));

  const text = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt : '';
  const startId = startIdOf(body);
  const head = await provisionalHead(machine, project ?? null, theirs, body, text, deps);
  // Listed at once under the id that computer will make it with: the row and the page are there before it answers.
  await deps.started(machine, { ...head, id: startId });
  let answer: StartOutcome;
  try {
    answer = await startThere(machine, body, text, theirs, startId, deps);
  } catch (error) {
    await deps.withdraw(startId);
    throw error;
  }
  if (answer.sessionId === startId) {
    // Its title and note as that computer answered, until its own head arrives.
    await deps.started(machine, { ...head, ...answer.shown, id: startId });
    deps.answered(startId);
    return answer.answer;
  }
  // Refused, not answered, or a computer from before that made an id of its own.
  await deps.withdraw(startId);
  if (answer.sessionId) {
    await deps.started(machine, { ...head, ...answer.shown, id: answer.sessionId });
    deps.answered(answer.sessionId);
  }
  return answer.answer;
}

/** The head drawn for a start until that computer's own arrives: what the body says, and the project as listed here. */
async function provisionalHead(machine: Machine, project: Project | null, theirs: string | null, body: Body, text: string, deps: RemoteStartDeps): Promise<Omit<AccountHead, 'id'>> {
  const now = deps.now();
  const repos = project ? (project.away ? (project.elsewhere?.repos ?? []) : await deps.reposOf(project)) : [];
  return {
    runsOn: machine.id,
    title: provisionalTitle(undefined, text),
    agent: body.agent === 'codex' || body.agent === 'opencode' ? body.agent : 'claude',
    state: 'running',
    note: '',
    project: project && theirs ? { id: theirs, name: project.name } : null,
    repos,
    filing: project ? 'started' : 'unscoped',
    branch: null,
    request: null,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    messages: 0,
    chunks: 0,
  };
}

/** How a start went: the route's answer, the session it made (none when it did not), and what its row shows from the answer. */
interface StartOutcome {
  answer: ActionAnswer;
  sessionId: string | null;
  shown: Partial<Pick<AccountHead, 'title' | 'agent' | 'note'>>;
}

/** The pictures sent, then `session.start` asked of `machine`, with `startId` as the session's id there. */
async function startThere(machine: Machine, body: Body, text: string, theirs: string | null, startId: string, deps: RemoteStartDeps): Promise<StartOutcome> {
  const failed = (answer: ActionAnswer): StartOutcome => ({ answer, sessionId: null, shown: {} });
  if (draftRefs(body)) {
    const known = await knownRefusal(machine, body, deps);
    if (known) return failed(known);
  }
  // A picture goes to that computer's draft as a phone's photo does, asked of it by name through the funnel.
  const pictures = await sendPictures(machine, body, deps.drafts, attemptAsk(deps.held.attempt.bind(deps.held), machine));
  if (!pictures.ok) return failed(pictures.answer);
  const presetId = typeof body.presetId === 'string' && body.presetId ? body.presetId : null;
  const args: Body = {
    text,
    ...(theirs !== null ? { projectId: theirs } : {}),
    // A preset of that computer's brings its own agent and model.
    ...(body.agent !== undefined && !presetId ? { agent: body.agent } : {}),
    ...(body.agent !== undefined && !presetId && typeof body.model === 'string' ? { model: body.model } : {}),
    // The window keeps the model saved there by its id (`startsOn`), so an empty one is the Default the user sees and means.
    ...(body.agent !== undefined && !presetId && body.model === '' ? { modelPicked: true } : {}),
    mode: body.permission,
    // Its folder, preset and starting branch as that computer offered them (`session.startChoices`): its own ids.
    ...(typeof body.folderId === 'string' && body.folderId ? { folderId: body.folderId } : {}),
    ...(presetId ? { presetId } : {}),
    ...(body.localWork !== undefined ? { localWork: body.localWork } : {}),
    ...(typeof body.startBranch === 'string' && body.startBranch ? { base: body.startBranch } : {}),
    ...(deps.timeoutMinutes !== undefined ? { timeoutMinutes: deps.timeoutMinutes } : {}),
    ...(pictures.attached ?? {}),
    startId,
  };
  const went = await askStart(machine, args, deps);
  if (!went.ok) return failed(went.answer);
  const result = (typeof went.result === 'object' && went.result !== null ? went.result : {}) as Body;
  if (result.localWork && typeof result.localWork === 'object' && body.localWork !== undefined) {
    return failed({ status: 200, body: { localWork: { ...result.localWork, machine: machine.id, machineName: machine.name } } });
  }
  const sessionId = result.sessionId;
  if (typeof sessionId !== 'string' || !sessionId) return failed(refused(502, `${machine.name} started the session but did not say which it is.`));
  const refs = draftRefs(body);
  if (refs) deps.drafts?.removeDraft(refs.draftId);
  const agent: Agent | undefined = result.agent === 'claude' || result.agent === 'codex' || result.agent === 'opencode' ? result.agent : undefined;
  const shown: StartOutcome['shown'] = {
    title: provisionalTitle(result.title, text),
    ...(agent ? { agent } : {}),
    // What its row says while it starts there ("Cloning acme/shop…"), until its own head arrives.
    ...(typeof result.note === 'string' ? { note: result.note } : {}),
  };
  return { answer: { status: 201, body: { id: sessionId, runsOn: machine.id } }, sessionId, shown };
}

