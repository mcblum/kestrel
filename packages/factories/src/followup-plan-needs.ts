// What a followup's run needs from the user, for each step, each track and the run: worked out from the plan, the list
// and what the sessions of the account hold open, never stored. The server and the window ask it here, so they never
// disagree. A checked item hides nothing: a step that is done and whose worker still asks something is listed too. What
// an agent only wrote is never judged to be a question; the end of its reply goes along, to be read. Pure.
import { statusOf, type CombineAside, type Followup, type FollowupPlan, type PlanCombine, type PlanWork, type RequestRef, type SessionView } from '@kestrel/agent-contract/core';
import { projectOfSession } from '@kestrel/agent-contract/projects';
import { sessionWorkflows, workflowFinished, type PRWorkflowProgress } from '@kestrel/agent-contract/reviews';
import { asksOf, type LastReply, type SessionAsk } from '@kestrel/agent-contract/sessions';
import { combineStand, isCombineChecked } from './followup-run-combine.ts';
import { RUN_CHANGE_KIND } from './followup-run-changes.ts';
import { hasStepsToStart } from './followup-run-unasked.ts';
import { itemsWork, runWork, type ItemWork, type RunWork } from './followup-run-work.ts';
import { ARRIVING_MS, boxStand, heldBy, itemsToStart, layoutOf, workNote, workStand, type LaidBox, type PlanFacts, type PlanSession } from './followup-plan.ts';

/** What a session has for the user, beside where it stands. */
export interface SessionHas {
  asks: readonly SessionAsk[];
  /** The end of what it last said; null when it said nothing, or its computer has an older Kestrel. */
  reply: LastReply | null;
  project: string | null;
  /** The branch its work is on; null when it has none. */
  branch: string | null;
  requests: readonly SessionRequest[];
}

/**
 * Where a pull request, or the workflow that opens it, stands. `start`: its workflow card waits to be started. `input`,
 * `failed`: the workflow stopped at the user, or broke. `working`: the workflow goes on. The rest is the request's own state.
 */
export type RequestStage = 'start' | 'input' | 'failed' | 'working' | 'open' | 'draft' | 'merged' | 'closed';

export interface SessionRequest {
  stage: RequestStage;
  /** Its workflow, by id, to open the card; null for a request with none. */
  workflow: string | null;
  number: number | null;
  title: string | null;
  url: string | null;
  /** What the workflow says of itself while it waits or failed. */
  line: string | null;
}

/** Whose work a request carries: one step's worker's, in a track; or the whole run's. */
export type RequestScope = { kind: 'run' } | { kind: 'track'; track: string };

/** A pull request of the run, with whose work it is and the project (its repository) it is in. */
export interface RunRequest extends SessionRequest {
  scope: RequestScope;
  project: string | null;
  session: string;
  step: string | null;
  items: string[];
}

interface NeedAt {
  /** The track and step it is about, by id; null for the run's own session, and for an item given out before the plan. */
  track: string | null;
  step: string | null;
  /** The items it is about, by key. */
  items: string[];
  /** The session to open; null when there is none. */
  session: string | null;
}

export type RunNeed = NeedAt & (
  /** A request or a card waits for an answer. `done`: every item it was given is checked already. */
  | { kind: 'asks'; ask: SessionAsk; done: boolean; reply: LastReply | null }
  /** A factory that was asked waits for an answer, in `arrival` when it is known. */
  | { kind: 'factory'; asks: string; arrival: string | null }
  /** Its turn, or its request, ended and items are still open: `reply` says what it ended with. */
  | { kind: 'open'; reply: LastReply | null }
  | { kind: 'stopped'; why: string }
  /** Work that is the user's own, and can be done now. */
  | { kind: 'yours' }
  | { kind: 'request'; request: RunRequest }
  /** Finished work that could not be brought together, or whose session stopped short of it. */
  | { kind: 'combine'; combine: string; stand: 'blocked' | 'stopped'; why: string | null; blocked: CombineAside[]; reply: LastReply | null }
);

export interface StepNeeds {
  needs: RunNeed[];
  /** The end of what its latest session last said, once its turn is over: shown also when nothing is asked. */
  reply: { session: string; said: LastReply } | null;
}

export interface RunNeeds {
  /** Everything, the run's own first, then as the plan is read. */
  needs: RunNeed[];
  /** What belongs to no step. */
  run: RunNeed[];
  /** By the track's id; every track has an entry. */
  tracks: Record<string, RunNeed[]>;
  /** By the step's (box's) id; every step has an entry. */
  steps: Record<string, StepNeeds>;
  /** Every pull request of the run, those that need nothing now among them. */
  requests: RunRequest[];
  /** Where the finished work is, by project and scope, and what the orchestrator did with it. */
  work: RunWork[];
  /** What became of each item, by key. */
  items: Record<string, ItemWork>;
}

const stageOf = (flow: PRWorkflowProgress, state: SessionView['request'] | undefined): RequestStage => {
  if (flow.awaitingStart) return 'start';
  if (flow.mergedAt !== undefined || state === 'merged') return 'merged';
  if (state === 'closed') return 'closed';
  if (workflowFinished(flow)) return state ?? 'open';
  return flow.status === 'working' ? 'working' : flow.status === 'failed' ? 'failed' : 'input';
};

type RequestSession = Pick<SessionView, 'request' | 'requestRef' | 'prWorkflow' | 'prWorkflows'>;

/** A session's workflows, and its newest request when none of them opened it. */
function requestsOf(s: RequestSession): SessionRequest[] {
  const ref: RequestRef | undefined = s.requestRef;
  const flows = sessionWorkflows(s);
  const isNewest = (flow: PRWorkflowProgress): boolean => flow.number !== undefined && (ref ? flow.number === ref.number : flow === flows.at(-1));
  const out = flows.map((flow): SessionRequest => {
    const stage = stageOf(flow, isNewest(flow) ? s.request ?? undefined : undefined);
    return {
      stage, workflow: flow.id ?? null, number: flow.number ?? null, title: flow.title ?? null, url: ref && flow.number === ref.number ? ref.url : null,
      line: stage === 'input' || stage === 'failed' ? flow.line.trim() || null : null,
    };
  });
  if (!s.request || flows.some(isNewest)) return out;
  return [...out, { stage: s.request, workflow: null, number: ref?.number ?? null, title: null, url: ref?.url ?? null, line: null }];
}

/**
 * What a session asks of the run's user: also a change of the run it proposed, by the open card that every computer's
 * summary of a session names. A session that says no more than that it waits, waits on that card.
 */
function runAsks(s: SessionView): SessionAsk[] {
  const proposed = (s.openCards?.suggestions ?? []).filter((c) => c.kind === RUN_CHANGE_KIND).map((c): SessionAsk => ({ type: 'card', id: c.id, card: RUN_CHANGE_KIND }));
  const asks = asksOf(s);
  return proposed.length ? [...asks.filter((a) => a.type !== 'waiting'), ...proposed] : asks;
}

/** A session of the account as a plan reads it, on whichever computer it runs. */
export function planSessionOf(s: SessionView, archived: boolean): PlanSession {
  // One put away asks nothing any more; its pull request is still there.
  return { status: statusOf(s), archived, has: { asks: archived ? [] : runAsks(s), reply: s.lastReply ?? null, project: projectOfSession(s), branch: s.branch ?? null, requests: requestsOf(s) } };
}

const NEEDS_USER: readonly RequestStage[] = ['start', 'input', 'failed', 'open'];

/** One session's part of the run: where it is in the plan, and the items it was given. */
interface Part extends NeedAt {
  session: string;
}

interface Found {
  needs: RunNeed[];
  requests: RunRequest[];
}

/** What a session holds open for the user: its requests and cards, and its pull requests. */
function heldOpen(part: Part, done: boolean, facts: PlanFacts): Found {
  const has = facts.sessionOf(part.session)?.has;
  if (!has) return { needs: [], requests: [] };
  const scope: RequestScope = part.track === null ? { kind: 'run' } : { kind: 'track', track: part.track };
  const requests = has.requests.map((r): RunRequest => ({ ...r, scope, project: has.project, session: part.session, step: part.step, items: part.items }));
  return {
    needs: [
      ...has.asks.map((ask): RunNeed => ({ ...part, kind: 'asks', ask, done, reply: has.reply })),
      ...requests.filter((r) => NEEDS_USER.includes(r.stage)).map((request): RunNeed => ({ ...part, kind: 'request', request })),
    ],
    requests,
  };
}

/** What a session at work on open items needs: what it asks, or that it stopped or ended its turn with them open. */
function atWork(work: PlanWork, part: Part, facts: PlanFacts, checking = false): Found {
  const all = heldOpen(part, false, facts);
  // A question it only left as its turn ended is the orchestrator's first; a request it waits on is the user's at once.
  const held = checking ? { ...all, needs: all.needs.filter((n) => n.kind !== 'asks' || n.ask.type !== 'next') } : all;
  const asks = held.needs.some((n) => n.kind === 'asks');
  const at = workStand(work, facts);
  const reply = facts.sessionOf(part.session)?.has?.reply ?? null;
  const own: RunNeed[] = at === 'stopped' ? [{ ...part, kind: 'stopped', why: workNote(work, facts) ?? 'Its session was stopped.' }]
    // What it asks says why its turn ended with them open.
    : asks || (checking && at === 'idle') ? [] : at === 'idle' ? [{ ...part, kind: 'open', reply }]
      : at === 'needs' ? [{ ...part, kind: 'asks', ask: { type: 'waiting' }, done: false, reply }] : [];
  return { needs: [...own, ...held.needs], requests: held.requests };
}

/** What a request to a factory needs. */
function asked(work: PlanWork, at: NeedAt, facts: PlanFacts): RunNeed[] {
  switch (workStand(work, facts)) {
    case 'needs': return [{ ...at, kind: 'factory', asks: work.asked!, arrival: work.arrival ?? null }];
    case 'stopped': return [{ ...at, kind: 'stopped', why: workNote(work, facts) ?? 'The request failed.' }];
    case 'idle': return [{ ...at, kind: 'open', reply: null }];
    default: return [];
  }
}

/** What the sessions items were given to one by one need: each once, with all of its items. */
function byOwn(items: readonly { key: string; session: string }[], at: Pick<NeedAt, 'track' | 'step'>, facts: PlanFacts): Found[] {
  return [...new Set(items.map((i) => i.session))].map((session) => {
    const keys = items.filter((i) => i.session === session).map((i) => i.key);
    return atWork({ id: session, kind: 'session', items: keys, at: 0, state: 'started' }, { ...at, items: keys, session }, facts);
  });
}

const joined = (all: readonly Found[]): Found => ({ needs: all.flatMap((f) => f.needs), requests: all.flatMap((f) => f.requests) });

function stepFound(box: LaidBox, isYours: boolean, facts: PlanFacts): Found {
  const at = { track: box.track, step: box.id };
  const given = (keys: readonly string[]) => box.items.filter((i) => keys.includes(i.key));
  const tries = box.work.filter((w) => !w.over).map((work): Found => {
    const items = given(work.items);
    // Those a later try took over, or that the user gave to a session of their own, are not this one's any more.
    const open = items.filter((i) => !i.checked && !i.own && heldBy(box.work, i.key) === work).map((i) => i.key);
    const here = { ...at, items: open.length ? open : items.map((i) => i.key) };
    const holds = open.length > 0;
    if (work.kind === 'request') return { needs: holds || workStand(work, facts) === 'needs' ? asked(work, { ...here, session: null }, facts) : [], requests: [] };
    const part = { ...here, session: work.id };
    return holds ? atWork(work, part, facts, box.checking === true && work === box.open) : heldOpen(part, open.length === 0, facts);
  });
  const own = byOwn(box.items.flatMap((i) => (i.own?.session ? [{ key: i.key, session: i.own.session }] : [])), at, facts);
  const yours: RunNeed[] = isYours ? [{ ...at, items: itemsToStart(box).map((i) => i.key), session: null, kind: 'yours' }] : [];
  return joined([...tries, ...own, { needs: yours, requests: [] }]);
}

/** What the step's latest session said last, once its turn is over. */
function replyOf(box: LaidBox, facts: PlanFacts): StepNeeds['reply'] {
  const session = box.items.find((i) => i.own?.session)?.own?.session ?? [...box.work].reverse().find((w) => w.kind === 'session' && !w.over)?.id;
  const known = session ? facts.sessionOf(session) : null;
  return known?.has?.reply && known.status !== 'working' ? { session: session!, said: known.has.reply } : null;
}

/** What bringing work together needs: what its session asks, its pull request, and what stopped it. */
function combineFound(plan: FollowupPlan, list: Followup, combine: PlanCombine, facts: PlanFacts): Found {
  const { stand } = combineStand(combine, facts);
  if (stand === 'gone' || stand === 'nothing') return { needs: [], requests: [] };
  const part = { track: combine.track, step: null, items: [...new Set((combine.parts.length ? combine.parts : combine.blocked ?? []).flatMap((p) => p.items))], session: combine.id };
  const held = heldOpen(part, false, facts);
  if (isCombineChecked(plan, list, combine, facts)) return { ...held, needs: held.needs.filter((n) => n.kind !== 'asks' || n.ask.type !== 'next') };
  if (stand !== 'blocked' && stand !== 'stopped') return held;
  // One blocked before it began has no session to open.
  const session = combine.parts.length ? combine.id : null;
  return { requests: held.requests, needs: [{ ...part, session, kind: 'combine', combine: combine.id, stand, why: combine.why ?? null, blocked: combine.blocked ?? [], reply: facts.sessionOf(combine.id)?.has?.reply ?? null }, ...held.needs] };
}

/** Why nothing more of a run starts: its session is every step's parent, and it was put away. Null while it is there. */
function heldWhy(plan: FollowupPlan, list: Followup, facts: PlanFacts): string | null {
  const session = facts.sessionOf(list.runSessionId!);
  if (session && !session.archived) return session.status === 'failed' ? 'The session that runs this list failed.' : null;
  // It may not be listed here yet.
  if ((!session && facts.now - plan.at < ARRIVING_MS) || !hasStepsToStart(plan, list, facts)) return null;
  return `The session that runs this list was ${session ? 'archived' : 'deleted'}, so no more steps start.`;
}

/** What a run needs from the user now. `list` is the followup's row: its items, and the session that orchestrates the run. */
export function needsOf(plan: FollowupPlan, list: Followup, facts: PlanFacts): RunNeeds {
  const layout = layoutOf(plan, list, facts);
  const lead = list.runSessionId;
  const own = lead ? heldOpen({ track: null, step: null, items: [], session: lead }, false, facts) : { needs: [], requests: [] };
  const why = lead && plan.state === 'ready' ? heldWhy(plan, list, facts) : null;
  const failed: RunNeed[] = why ? [{ track: null, step: null, items: [], session: facts.sessionOf(lead!) ? lead! : null, kind: 'stopped', why }] : [];
  const outside = byOwn(layout.outside.flatMap((i) => (i.session ? [{ key: i.key, session: i.session }] : [])), { track: null, step: null }, facts);
  // A track's own orchestrator asks for its track.
  const leads = Object.entries(plan.orchestrators ?? {}).filter(([track, o]) => o.state === 'started' && layout.tracks.some((t) => t.id === track))
    .map(([track, o]) => ({ track, ...heldOpen({ track, step: null, items: [], session: o.id }, false, facts) }));
  const together = Object.values(plan.combines ?? {}).sort((a, b) => a.at - b.at).map((c) => ({ track: layout.tracks.some((t) => t.id === c.track) ? c.track : null, ...combineFound(plan, list, c, facts) }));
  const run = joined([{ needs: failed, requests: [] }, own, ...together.filter((c) => c.track === null), ...outside]);
  const ofTrack = (id: string): Found => joined([...leads, ...together].filter((c) => c.track === id));
  const found = layout.tracks.map((track) => ({ track, steps: track.boxes.map((box) => {
    const isYours = box.by === 'you' && !box.open && itemsToStart(box).length > 0 && boxStand(layout, box, facts).stand === 'needs';
    return { box, ...stepFound(box, isYours, facts) };
  }) }));
  const steps = found.flatMap((t) => t.steps);
  return {
    needs: [...run.needs, ...found.flatMap((t) => [...ofTrack(t.track.id).needs, ...t.steps.flatMap((s) => s.needs)])], run: run.needs,
    tracks: Object.fromEntries(found.map((t) => [t.track.id, [...ofTrack(t.track.id).needs, ...t.steps.flatMap((s) => s.needs)]])),
    steps: Object.fromEntries(steps.map((s) => [s.box.id, { needs: s.needs, reply: replyOf(s.box, facts) }])),
    requests: [...run.requests, ...found.flatMap((t) => [...ofTrack(t.track.id).requests, ...t.steps.flatMap((s) => s.requests)])],
    work: runWork(plan, list, facts), items: itemsWork(plan, list, facts),
  };
}
