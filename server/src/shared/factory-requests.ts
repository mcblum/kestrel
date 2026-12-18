// A run asking another factory for something and, if it chooses, waiting for the outcome (Matt, 2026-12-12: "So the
// Products factory starts working on something, sees it needs a new DNS entry ... would that now start in the products
// factory and then send a request to the infrastructure factory?" Yes; Factories design, section 15, "A request to
// another factory"). Two ways in, one mechanism: a stage `{ "factory": <id or name> }` in a definition, or the tool
// `factory_request` from a session that is a stage of a run. Either way the request becomes an arrival of the target
// factory (source `factory`, naming the run, stage and session it came from), given to that factory's foreman like
// anything unpinned, and decided entirely by that factory's own rules. The outcome comes back once.
//
// This module holds the bounds, the words (each worded once), what an arrival's request came from, the one rule for
// what its outcome is, and the outcome's shape as it crosses between computers. Pure and browser-safe.
import type { ArrivalRecord } from './arrivals.ts';
import type { ArrivalValue } from './workflow-input.ts';
import { CHAIN_DEPTH_MAX } from './workflow-chain.ts';

/** Requests one run may send to other factories, over its whole life (both ways in counted together). */
export const REQUESTS_PER_RUN = 5;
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

/** Whether the sender was told how it ended, or that it waits on the user: each said once. */
export const toldOf = (a: Pick<ArrivalRecord, 'data'>): { told: boolean; toldAsked: boolean } => ({ told: a.data[D.told] === true, toldAsked: a.data[D.toldAsked] === true });
export const withTold = (data: Record<string, ArrivalValue>, which: 'told' | 'toldAsked'): Record<string, ArrivalValue> => ({ ...data, [D[which]]: true });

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

/** What a request that is not waited for leaves in the run: it carries on and is told nothing more. */
export const requestHandedLine = (factoryName: string): string => `Asked the factory "${factoryName}"; this run does not wait for it.`;

/** What `factory_request` answers the session that sent it. */
export const requestToolAnswer = (factoryName: string, machineName: string, waits: boolean): string =>
  waits
    ? `Asked the factory "${factoryName}" (taken on ${machineName}). End your turn now: the run waits, and the outcome comes back to you as a message that starts your next turn.`
    : `Asked the factory "${factoryName}" (taken on ${machineName}). Carry on: you are told nothing more about it.`;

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
export const notAStageRefusal = 'factory_request is only for a session that is a stage of a run (a workflow\'s stage). Anywhere else, delegate as usual.';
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
    return { arrival: v.arrival, factoryName: v.factoryName.slice(0, 80), run: v.run, stage: typeof v.stage === 'string' ? v.stage : null, ...(outcome ? { outcome } : {}), ...(typeof v.asked === 'string' ? { asked: v.asked.slice(0, 600) } : {}), ...(typeof v.routed === 'string' ? { routed: v.routed.slice(0, 80) } : {}) };
  } catch {
    return null;
  }
}
