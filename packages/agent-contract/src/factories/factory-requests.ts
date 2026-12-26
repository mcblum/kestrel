// A run asking another factory for something and, if it chooses, waiting for the outcome (Matt, 2026-12-12: "So the
// Products factory starts working on something, sees it needs a new DNS entry ... would that now start in the products
// factory and then send a request to the infrastructure factory?" Yes; Factories design, section 15, "A request to
// another factory"). Three ways in, one mechanism: a stage `{ "factory": <id or name> }` in a definition, the tool
// `factory_request` from a session that is a stage of a run (asked for that run), or the same tool from any other session
// (asked for that session, with its own bound and record; "a request from an ordinary session" below). Either way the request becomes an arrival of the target
// factory (source `factory`, naming the run, stage and session it came from), given to that factory's foreman like
// anything unpinned, and decided entirely by that factory's own rules. The outcome comes back once.
//
// This module holds the bounds, the words (each worded once), what an arrival's request came from, the one rule for
// what its outcome is, and the outcome's shape as it crosses between computers. Pure and browser-safe.
import type { ArrivalRecord } from '../sessions/arrivals.ts';
import { REQUEST_ARRIVAL_KEPT_MS } from '../sessions/request-receipts.ts';
import type { ArrivalValue } from '../workflows/workflow-input.ts';
import { CHAIN_DEPTH_MAX } from '../workflows/workflow-chain.ts';

/** Requests one run may send to other factories, over its whole life (both ways in counted together). */
export const REQUESTS_PER_RUN = 5;
/** Requests one ordinary session (no stage of a run) may send to other factories, over its whole life. */
export const REQUESTS_PER_SESSION = 5;
/** Of those, how many may still be open (not yet told how they ended) at once. */
export const OPEN_REQUESTS_PER_SESSION = 2;

// ---- a request from an ordinary session -----------------------------------------------------------------------------
//
// A session that is no stage of a run asks too (the request "from a session"): the arrival's origin names no run, so its
// `run` is the session's own key, `session:<id>`, which every computer from before reads as a run it does not have and
// tells by `session.report` all the same. The sender's side keeps what it sent in one durable record per session.

const SESSION_ORIGIN = 'session:';
/** The origin key of a request an ordinary session sent. */
export const sessionOriginRun = (sessionId: string): string => `${SESSION_ORIGIN}${sessionId}`;
/** The session an origin key names, when it is a session's, else null. */
export const sessionOfOrigin = (run: string): string | null => (run.startsWith(SESSION_ORIGIN) && run.length > SESSION_ORIGIN.length ? run.slice(SESSION_ORIGIN.length) : null);

/** What an ordinary session keeps of a request it sent: the arrival, where it went, and whether it was told how it ended. */
export interface SessionSent {
  arrival: string;
  factory: string;
  factoryName: string;
  waits: boolean;
  machine: string;
  at: number;
  /** The key it was sent under, and what was asked: asked again with the same words, it is resent under the same key. */
  key?: string;
  words?: string;
  project?: string;
  /** The taking computer did not answer in time: it may or may not have taken it (its report is still accepted). */
  uncertain?: boolean;
  /** The final outcome as the session is to be told it, kept before it is delivered (so it survives a crash or restart). */
  outcome?: string;
  /** Delivered into the session's conversation: never told twice. */
  told?: boolean;
  /** The generation of the outcome kept or told (`requestGen`); absent is 0. A later generation is a new outcome. */
  gen?: number;
  /** What it was sent for, when Kestrel sent it for the session (a box of a followup's plan, by its try): found again by it, and its outcome wakes no turn. */
  ref?: string;
  /** How it ended, beside the words. */
  result?: RequestResult;
  /** It waits on the user, and why; gone once it is routed or over. */
  asked?: string;
}

/** A session's record, checked: anything malformed is left out. Bounded by REQUESTS_PER_SESSION. */
export function sessionSentOf(raw: unknown): SessionSent[] {
  if (!Array.isArray(raw)) return [];
  const out: SessionSent[] = [];
  for (const v of raw.slice(0, REQUESTS_PER_SESSION)) {
    if (typeof v !== 'object' || v === null) continue;
    const r = v as Record<string, unknown>;
    if (typeof r.arrival !== 'string' || typeof r.factory !== 'string' || typeof r.machine !== 'string') continue;
    const str = (k: string, max: number) => (typeof r[k] === 'string' ? { [k]: (r[k] as string).slice(0, max) } : {});
    out.push({
      arrival: r.arrival, factory: r.factory, factoryName: String(r.factoryName ?? '').slice(0, 80), waits: r.waits === true, machine: r.machine, at: typeof r.at === 'number' ? r.at : 0,
      ...str('key', 200), ...str('words', REQUEST_TEXT_MAX), ...str('project', 200), ...str('outcome', REQUEST_SUMMARY_MAX + 200), ...str('ref', 200), ...str('asked', 600),
      ...(REQUEST_RESULTS.includes(r.result as RequestResult) ? { result: r.result } : {}),
      ...(r.uncertain === true ? { uncertain: true } : {}), ...(r.told === true ? { told: true } : {}), ...genOf(r.gen),
    } as SessionSent);
  }
  return out;
}

/** The settings key listing the sessions holding an outcome not yet delivered (looked at on start and every pass). */
export const SESSION_PENDING_KEY = 'factory-requests|pending';

/** The settings key of a session's record (through the persistence facade). */
export const sessionSentKey = (sessionId: string): string => `factory-requests|${sessionId}`;

/** A missing reply stops using a waiting slot after one day. A late outcome still arrives. */
export const SESSION_REQUEST_WAIT_MS = 24 * 60 * 60 * 1000;

/**
 * How long a request whose outcome is unknown may be resent under its key: a day from when it was first sent. After that
 * it is never resent (it may have been done). The computer that took it keeps its arrival, which is the receipt of its
 * key, at least twice as long whatever the factory's bound (`REQUEST_ARRIVAL_KEPT_MS` in shared/arrivals.ts), so a resend
 * inside the window always finds it. The arrival is inserted once, in one transaction (`Foreman.fromFactory`): there is
 * no second write a stop or a failure could leave undone.
 */
export const RESEND_WINDOW_MS = SESSION_REQUEST_WAIT_MS;
export const RECEIPT_KEEP_MS = REQUEST_ARRIVAL_KEPT_MS;

/** Why a request whose outcome is unknown can no longer be resent. */
export const resendExpiredRefusal = (factoryName: string): string =>
  `This request went to the factory "${factoryName}" more than a day ago with no answer, so it is not resent: it may have been done there. Ask the user whether to send it again as a new request (with other words, it is one).`;

/** Why an ordinary session may not send another request now (one it would wait for, with `waits`), or null. */
export function sessionRequestProblem(sent: readonly SessionSent[], waits: boolean, now: number): string | null {
  if (sent.length >= REQUESTS_PER_SESSION) return `This session already sent ${REQUESTS_PER_SESSION} requests to other factories, the most one session may. Carry on with what you have, or ask the user.`;
  if (waits && sent.filter((s) => s.waits && !s.told && now - s.at < SESSION_REQUEST_WAIT_MS).length >= OPEN_REQUESTS_PER_SESSION) return `This session already waits on ${OPEN_REQUESTS_PER_SESSION} requests to other factories. Wait for one to come back before you ask again.`;
  return null;
}
/** How much of the routed runs' ends the outcome carries back. */
export const REQUEST_SUMMARY_MAX = 1_500;
/** How much of the request itself (the words handed over) the tool takes. */
export const REQUEST_TEXT_MAX = 4_000;

/** What came of a request, as the sender is told it. */
export type RequestResult = 'done' | 'failed' | 'declined';
export const REQUEST_RESULTS: readonly RequestResult[] = ['done', 'failed', 'declined'];

/** The outcome, once: the result, a bounded summary, and the runs it went to. */
export interface RequestOutcome {
  result: RequestResult;
  summary: string;
  runs: string[];
}

// ---- where a request came from, kept in the arrival's data -----------------------------------------------------------

/**
 * What the arrival of a request keeps of where it came from (in its `data`, which travels with it): the sending run, its
 * stage (none for one asked mid-work by a session), the session that asked (the stage's, or the run's lead for a stage
 * that asks), the computer they are on, whether the sender waits, the chain's depth so far, and once told, how it ended.
 */
export interface RequestOrigin {
  run: string;
  workflowName: string;
  /** The stage that is the request; null when a stage's session asked mid-work. */
  stage: string | null;
  /** The session the outcome goes to. */
  session: string;
  machine: string;
  waits: boolean;
  /** How deep the routed runs are: the sending run's depth plus one. */
  depth: number;
}

const D = {
  run: 'fromRun', workflowName: 'fromWorkflow', stage: 'fromStage', session: 'fromSession', machine: 'fromMachine', waits: 'waits', depth: 'depth', told: 'told', toldAsked: 'toldAsked',
} as const;

export const originData = (o: RequestOrigin): Record<string, ArrivalValue> => ({
  [D.run]: o.run, [D.workflowName]: o.workflowName.slice(0, 80), [D.stage]: o.stage ?? '', [D.session]: o.session, [D.machine]: o.machine, [D.waits]: o.waits, [D.depth]: o.depth,
});

/** The origin of an arrival that is a request from another factory's run, or null for anything else. */
export function originOf(a: Pick<ArrivalRecord, 'source' | 'data'>): RequestOrigin | null {
  if (a.source.kind !== 'factory') return null;
  const d = a.data;
  const s = (k: string): string => (typeof d[k] === 'string' ? (d[k] as string) : '');
  if (!s(D.run) || !s(D.session) || !s(D.machine)) return null;
  const depth = typeof d[D.depth] === 'number' ? Math.max(1, Math.trunc(d[D.depth] as number)) : 1;
  return { run: s(D.run), workflowName: s(D.workflowName), stage: s(D.stage) || null, session: s(D.session), machine: s(D.machine), waits: d[D.waits] === true, depth };
}

/** A kept generation read back: a whole number of at least 1, else nothing (generation 0). */
const genOf = (v: unknown): { gen?: number } => (typeof v === 'number' && Number.isFinite(v) && v >= 1 ? { gen: Math.floor(v) } : {});

/**
 * Whether the sender was told how it ended, and of which generation (`requestGen`), or that it waits on the user: each said
 * once. `told` holds `true` for generation 0 (as before generations) or the generation's number.
 */
export const toldOf = (a: Pick<ArrivalRecord, 'data'>): { told: boolean; toldGen: number; toldAsked: boolean } => {
  const t = a.data[D.told];
  const toldGen = t === true ? 0 : genOf(t).gen ?? -1;
  return { told: toldGen >= 0, toldGen, toldAsked: a.data[D.toldAsked] === true };
};
export const withTold = (data: Record<string, ArrivalValue>, which: 'told' | 'toldAsked', gen = 0): Record<string, ArrivalValue> => ({ ...data, [D[which]]: which === 'told' && gen >= 1 ? gen : true });

/**
 * Which outcome of a request this is: how many times the runs it went to were reopened by Retry stage after ending as
 * failed. Each reopening ends with a new outcome, told to the sender again (user decision 2026-12-20).
 */
export const requestGen = (a: Pick<ArrivalRecord, 'runs'>, runs: readonly Pick<RunEnd, 'id' | 'reopened'>[]): number =>
  a.runs.reduce((n, id) => n + (runs.find((r) => r.id === id)?.reopened ?? 0), 0);

// ---- what came of it: the one rule --------------------------------------------------------------------------------------

/** A run as the outcome rule reads it. */
export interface RunEnd {
  id: string;
  name: string;
  state: 'running' | 'waiting' | 'paused' | 'stopped' | 'ended';
  reason: string | null;
  /** Ended by a way that ends it as failed (shared/workflow-run.ts `endedFailed`). */
  endedAs?: 'failed';
  /** Its last stage's summary, when it gave one. */
  summary: string;
  /** How many times Retry stage reopened it after it ended as failed (shared/workflow-run.ts `reopened`). */
  reopened?: number;
}

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * How a request stands, by its arrival and the runs it went to: over (`outcome`), waiting on the user (`asked`, said once,
 * not an end), or still under way (null). Declined by the foreman or the user: declined. Nothing could be started: failed.
 * Routed: over only when every run it started is over; done when every one ended, failed when any stopped or ended as
 * failed.
 */
export function requestStand(a: Pick<ArrivalRecord, 'decision' | 'reason' | 'runs'>, runs: readonly RunEnd[]): { outcome: RequestOutcome } | { asked: string } | null {
  if (a.decision === 'declined') return { outcome: { result: 'declined', summary: clip(a.reason ?? 'Declined, with no reason given.', REQUEST_SUMMARY_MAX), runs: [] } };
  if (a.decision === 'failed') return { outcome: { result: 'failed', summary: clip(a.reason ?? 'Nothing could be started.', REQUEST_SUMMARY_MAX), runs: [] } };
  if (a.decision === 'asked') return { asked: a.reason ?? 'Its foreman asks the user.' };
  if (a.decision !== 'routed' && a.decision !== 'pinned') return null;
  const mine = a.runs.map((id) => runs.find((r) => r.id === id) ?? null);
  if (mine.length === 0 || mine.some((r) => r === null || (r.state !== 'ended' && r.state !== 'stopped'))) return null;
  const over = mine as RunEnd[];
  const stopped = over.filter((r) => r.state === 'stopped' || r.endedAs === 'failed');
  const lines = over.map((r) => `"${r.name}" ${r.state === 'ended' ? r.endedAs === 'failed' ? 'ended as failed' : 'finished' : `stopped: ${r.reason ?? 'no reason was given.'}`}${r.summary ? ` ${r.summary}` : ''}`);
  return { outcome: { result: stopped.length > 0 ? 'failed' : 'done', summary: clip(lines.join(' '), REQUEST_SUMMARY_MAX), runs: over.map((r) => r.id) } };
}

// ---- the words, each once ---------------------------------------------------------------------------------------------

/** What the target factory's foreman reads first: the request as data, and where it came from. */
export const requestText = (words: string, from: { workflowName: string; run: string; factoryName: string }): string =>
  `${words.trim()}\n\nAsked by the run "${from.workflowName}" (${from.run}) of the factory "${from.factoryName}".`;

/** The same for a request from an ordinary session: the session and its project, never a run. */
export const sessionRequestText = (words: string, from: { title: string; session: string; projectName: string | null }): string =>
  `${words.trim()}\n\nAsked by the session "${from.title.slice(0, 80)}" (${from.session})${from.projectName ? ` in the project ${from.projectName.slice(0, 80)}` : ''}.`;

/** Where a request from an ordinary session came from, as the arrival names it. */
export const sessionRequestLabel = (title: string | null): string => (title === null ? 'a session of a project kept off Kestrel Connect' : `the session "${title.slice(0, 60)}"`);

/** What a request says of a session whose project is kept off Kestrel Connect: neither its title nor its project. */
export const keptOffSessionText = (words: string): string => `${words.trim()}\n\nAsked by a session of a project kept off Kestrel Connect.`;

/** What `factory_request` answers when the taking computer did not answer in time: nothing is known either way. */
export const requestUncertainAnswer = (factoryName: string, machineName: string, original: { waits: boolean; project: string | null }): string =>
  `${machineName} did not answer, so it is not known whether the factory "${factoryName}" took your request. ${original.waits ? 'If it did, its outcome still comes back to you.' : 'It was sent without wait, so you are told nothing more either way.'} To try again within a day without asking twice, call factory_request again with exactly the same factory and words${original.project ? ` and project ${original.project}` : ''}: it is resent under the same key${original.waits ? '' : ', still without wait'}.`;

/** Where the request came from, as the arrival names it. */
export const requestLabel = (o: Pick<RequestOrigin, 'run' | 'workflowName' | 'stage'>, stageName: string | null, sessionTitle: string | null): string =>
  `${o.stage ? `the stage "${(stageName ?? o.stage).slice(0, 60)}"` : `the session "${(sessionTitle ?? 'a stage').slice(0, 60)}"`} of the run "${o.workflowName.slice(0, 60)}" (${o.run})`;

/** The line a run shows while it waits on another factory. */
export const requestWaitLine = (factoryName: string, run: string | null): string =>
  run ? `Waiting for the factory "${factoryName}" to finish its run.` : `Waiting for the factory "${factoryName}" to take the request.`;

/** What a sender is told when the other factory's foreman leaves the request to the user: waiting on them, not over. */
export const requestAskedLine = (factoryName: string, why: string): string =>
  `The factory "${factoryName}" has not taken your request yet: it waits on the user (${why.slice(0, 300)}). You are told again when it is decided.`;

/** What a session that asked is told when it is over: one message, which starts its next turn. */
export function requestOutcomeText(factoryName: string, o: RequestOutcome): string {
  const head = o.result === 'done' ? `The factory "${factoryName}" finished your request.` : o.result === 'declined' ? `The factory "${factoryName}" declined your request.` : `The factory "${factoryName}" could not do your request.`;
  return `${head} ${o.summary}`.trim();
}

/** A request stage's summary when it passes or fails, and a run's history line. */
export const requestStageLine = (factoryName: string, o: RequestOutcome): string => requestOutcomeText(factoryName, o);

/**
 * A later outcome of a request (its run there reopened by Retry stage and ended again) for a calling run that has already
 * left the stage that asked, or ended: said to that run's session for its information; no stage of the run is moved by it.
 */
export const requestLaterOutcomeText = (factoryName: string, o: RequestOutcome): string =>
  `A later outcome of a request this run sent (its work there was tried again): ${requestOutcomeText(factoryName, o)} This run has moved on since, so nothing in it changed.`;

/** The outcome of a request a stage sent before it asked again (Retry stage there): told for information, never acted on. */
export const requestEarlierOutcomeText = (factoryName: string, o: RequestOutcome): string =>
  `The outcome of an earlier request this run sent, from a stage that has asked again since: ${requestOutcomeText(factoryName, o)} The stage waits for its newer request, so nothing in the run changed.`;

/** What a request that is not waited for leaves in the run: it carries on and is told nothing more. */
export const requestHandedLine = (factoryName: string): string => `Asked the factory "${factoryName}"; this run does not wait for it.`;

/** What `factory_request` answers the session that sent it. */
export const requestToolAnswer = (factoryName: string, machineName: string, waits: boolean, fromSession = false): string =>
  waits
    ? `Asked the factory "${factoryName}" (taken on ${machineName}). End your turn now: ${fromSession ? 'the' : 'the run waits, and the'} outcome comes back to you as a message that starts your next turn.`
    : `Asked the factory "${factoryName}" (taken on ${machineName}). Carry on: you are told nothing more about it.`;

/**
 * What `factory_request` answers, from what sending came to: the words for an unknown outcome when there are any, else the
 * answer for the request as it was taken (its own wait mode: a resend keeps the first send's, whatever the call asked).
 */
export const factoryRequestReply = (sent: { factoryName: string; machine: { name: string }; run: unknown; uncertain?: string; waits?: boolean }, askedWait: boolean): string =>
  sent.uncertain ?? requestToolAnswer(sent.factoryName, sent.machine.name, sent.waits ?? askedWait, sent.run === null);

// Refusals, each worded once.
export const NEST_TAKES_NO_REQUESTS = 'The Nest takes no requests: nothing arrives there. Ask one of your own factories.';
export const OWN_FACTORY_REFUSAL = 'That is this run\'s own factory: start one of its workflows with a workflow stage instead.';
export const notAFactoryRefusal = (named: string, others: readonly string[]): string =>
  others.length > 0 ? `There is no other factory "${named}". The account's other factories are: ${others.join(', ')}.` : `There is no other factory "${named}": the account has no other factory to ask.`;
export const tooManyRequests = (): string => `This run already sent ${REQUESTS_PER_RUN} requests to other factories, the most one run may. Finish this work with what you have, or start a new run.`;
export const requestTooDeep = (): string =>
  `This request would start work ${CHAIN_DEPTH_MAX + 1} runs deep: runs started by other runs, across factories too, go at most ${CHAIN_DEPTH_MAX} deep. Two factories asking each other in a circle stop here.`;
export const keptOffRefusal = (project: string): string => `${project} is kept off Kestrel Connect, so it is never named to another factory.`;
export const KEY_REFUSAL = 'The request looks like it holds a secret (a key or a token). Never send one: name where it is kept instead.';
/** A session that is a stage of a run that is not running now (waiting, paused): it asks when its run is under way again. */
export const stageNotRunningRefusal = 'This session is not the active stage of its workflow run. Ask from the current stage while the run is under way.';
/** Sessions with a purpose of their own (a foreman, a draft, set-up, teaching) never ask another factory. */
export const purposeRefusal = (purpose: string): string => `A ${purpose} session does not send requests to other factories: it ${purpose === 'foreman' ? 'routes with foreman_route' : 'hands over through its own tool'}.`;
/** A session put away (archived) sends nothing. */
export const ARCHIVED_SESSION_REFUSAL = 'This session is archived, so it sends no requests. Restore it first.';
/** The factory that looks after the session's own project is not "another" factory. */
export const ownProjectFactoryRefusal = (factoryName: string): string =>
  `The factory "${factoryName}" looks after this session's own project: start one of its workflows with workflow_start instead.`;
export const projectNotThereRefusal = (project: string, factoryName: string): string => `${project} is not a project of the factory "${factoryName}".`;
export const noComputerRefusal = (factoryName: string): string =>
  `No computer of the account that takes factory work has a project of the factory "${factoryName}", so nobody can take the request. Clone one of its projects on a computer that takes factory work, or ask in its own factory page.`;

// ---- the nudge and the standing sentence --------------------------------------------------------------------------------

/** What a stage session is told once per target factory when it delegates into a project another factory looks after. */
export const otherFactoryNudge = (projectName: string, factoryName: string, tool: string): string =>
  `Note: ${projectName} is looked after by the factory "${factoryName}". A request to it (${tool}) goes through that factory's own workflow, agents and gates; delegating directly does not. Your call went ahead as you asked; choose which you want next time.`;

/** The one sentence a stage session's standing instruction carries (agents/instruction.ts). */
export const stageRequestLine = (tool: string): string =>
  `When this work needs something from a project another factory looks after (factory_read lists the factories and their projects), ask that factory with ${tool} rather than delegating into its project: the request goes through that factory's own workflow, agents and gates, and with wait true the outcome comes back to you as a message.`;

// ---- the outcome as it crosses between computers ----------------------------------------------------------------------

/** The outcome or the waiting note as the text of a `session.report` (`as` factory or factory-note). */
export interface CarriedOutcome {
  arrival: string;
  factoryName: string;
  run: string;
  stage: string | null;
  outcome?: RequestOutcome;
  asked?: string;
  /** The run it was routed to, once known: the link on the sending run's page. */
  routed?: string;
  /** Which outcome this is (`requestGen`); absent is 0. */
  gen?: number;
}

export const carriedText = (c: CarriedOutcome): string => JSON.stringify(c);

export function carriedOf(text: string): CarriedOutcome | null {
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    if (typeof v.arrival !== 'string' || typeof v.run !== 'string' || typeof v.factoryName !== 'string') return null;
    const o = v.outcome as Record<string, unknown> | undefined;
    const outcome = o && REQUEST_RESULTS.includes(o.result as RequestResult)
      ? { result: o.result as RequestResult, summary: clip(String(o.summary ?? ''), REQUEST_SUMMARY_MAX), runs: Array.isArray(o.runs) ? o.runs.filter((x): x is string => typeof x === 'string').slice(0, 16) : [] }
      : undefined;
    return { arrival: v.arrival, factoryName: v.factoryName.slice(0, 80), run: v.run, stage: typeof v.stage === 'string' ? v.stage : null, ...(outcome ? { outcome } : {}), ...(typeof v.asked === 'string' ? { asked: v.asked.slice(0, 600) } : {}), ...(typeof v.routed === 'string' ? { routed: v.routed.slice(0, 80) } : {}), ...genOf(v.gen) };
  } catch {
    return null;
  }
}
