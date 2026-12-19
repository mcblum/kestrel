// Reading one session (docs/designs/bearings.md, section 6): its stored messages past the mark are cut into spans,
// each span is one ask, each answer is checked (shared/bearings.ts), what passes is merged with the moments it had
// (ids kept, capped at moments a session), and the mark moves to the last message read. A failed ask leaves the
// mark where it was and records the agent's reason; it is tried again only with the next pass. An answer that cannot be
// read keeps nothing and leaves the mark where it was, once, ending this session's reading for the pass: the next pass
// asks about the same stretch again, and if that answer cannot be read either the stretch is passed over (the mark
// moves on) and counted in the tally. How many times the stretch was tried is kept in the session's record. Asks are
// made one at a time, and before each one the caller's gate may hold back (the day's limit, the plan).
import type { ChatMessage } from '@kestrel/agent-contract/model';
import type { Persistence } from '../persistence/types.ts';
import type { SideAsk } from '@kestrel/agent-host/agents/side-ask';
import { SideAskFailed } from '@kestrel/agent-host/agents/side-ask';
import { firstInScope, firstPastMark, objectiveOf, mergeMoments, readingPlan, readInstruction, readMoments, triesOf, UNREADABLE_TRIES, type Moment, type SessionMoments, type SpanHeader } from '../shared/bearings.ts';
import { ASKS_A_SESSION_A_PASS, type BearingsLimits } from '@kestrel/agent-host/shared/bearings-limits';
import { objectiveCatalog } from './objectives.ts';
import type { AskSpent } from '@kestrel/agent-host/shared/bearings-spend';

/** How long one reading ask may take. */
export const READ_TIMEOUT_MS = 180_000;

export interface SessionToRead {
  id: string;
  /** Its latest activity: what its reading covers once every message past the mark is read. */
  activity: number;
  /** The project as the account names it, for its moments. */
  project: string | null;
  header: SpanHeader;
}

export interface ReaderDeps {
  db: Pick<Persistence, 'getMoments' | 'putMoments'>;
  /** The session's stored conversation, or null when there is none. */
  messages(sessionId: string): Promise<readonly ChatMessage[] | null>;
  ask: SideAsk;
  model: string;
  effort?: string;
  objectives?: readonly (string | undefined)[];
  stored?(record: SessionMoments): void;
  limits: BearingsLimits;
  /** The scope: a session never read starts at its first turn at or after it. */
  since: number;
  now(): number;
  timeoutMs?: number;
  /** Asked before each ask: null to go on, or why not now. */
  gate(): Promise<string | null>;
  /** Every ask made, counted in the tally. */
  spent(ask: AskSpent): Promise<void>;
}

export type ReadOutcome =
  | { kind: 'read'; asks: number; moments: number; complete: boolean }
  | { kind: 'held'; asks: number; moments: number; reason: string }
  /** An answer could not be read, the first time about its stretch: asked again by the next pass. */
  | { kind: 'unreadable'; asks: number; moments: number; reason: string }
  | { kind: 'failed'; asks: number; moments: number; reason: string };

/** Reads what is past one session's mark, within this pass's bounds, and stores what it found. */
export async function readSession(session: SessionToRead, deps: ReaderDeps): Promise<ReadOutcome> {
  const before: SessionMoments = (await deps.db.getMoments(session.id)) ?? { mark: null, through: 0, moments: [] };
  const messages = (await deps.messages(session.id)) ?? [];
  const from = before.mark === null ? firstInScope(messages, deps.since) : firstPastMark(messages, before.mark);
  // Reserve space for known headings even when the conversation fills the span.
  const knownHeadings = objectiveCatalog(deps.objectives ?? [], Math.floor(deps.limits.charsAnAsk / 4));
  const plan = readingPlan(messages, from, session.header, { chars: deps.limits.charsAnAsk - knownHeadings.length, asks: ASKS_A_SESSION_A_PASS });
  const fallback = objectiveOf(session.header.workstream) ?? (session.header.project === 'no project' ? undefined : objectiveOf(session.header.project));
  const instruction = readInstruction(deps.limits.momentsAnAsk);
  let mark = before.mark;
  // Answers about the stretch past `mark` that could not be read; it starts again whenever the mark moves.
  let tries = triesOf(before);
  let fresh: Moment[] = [];
  let asks = 0;
  let stopped: ReadOutcome | null = null;
  for (const [i, span] of plan.spans.entries()) {
    const held = await deps.gate();
    if (held) {
      stopped = { kind: 'held', asks, moments: fresh.length, reason: held };
      break;
    }
    asks += 1;
    try {
      const catalog = objectiveCatalog(
        [...fresh.filter((moment) => moment.activityGrouped).map((moment) => moment.objective), ...(deps.objectives ?? [])],
        Math.min(10_000, deps.limits.charsAnAsk - span.input.length),
      );
      const answer = await deps.ask.ask({ instruction, input: catalog + span.input, model: deps.model, effort: deps.effort, timeoutMs: deps.timeoutMs ?? READ_TIMEOUT_MS });
      const result = readMoments(answer.text, { sessionId: session.id, project: session.project, messages, span, limit: deps.limits.momentsAnAsk, fallbackAt: session.activity });
      const passedOver = result.invalid !== null && tries >= UNREADABLE_TRIES;
      await deps.spent({ kind: 'read', agent: deps.ask.agent, model: deps.model, tokens: answer.tokens, failed: false, moments: result.moments.length, ...(passedOver ? { passedOver } : {}) });
      if (result.invalid !== null && !passedOver) {
        tries += 1;
        stopped = { kind: 'unreadable', asks, moments: fresh.length, reason: result.invalid };
        break;
      }
      fresh = [...fresh, ...result.moments.map((m) => !m.objective && fallback ? { ...m, objective: fallback } : m)];
      mark = i === plan.spans.length - 1 ? plan.last : span.keys.at(-1)!.key;
      tries = 0;
    } catch (error) {
      const failure = error instanceof SideAskFailed ? error : new SideAskFailed(error instanceof Error ? error.message : String(error));
      if (!failure.refused) await deps.spent({ kind: 'read', agent: deps.ask.agent, model: deps.model, tokens: failure.tokens, failed: true, moments: 0 });
      else asks -= 1;
      stopped = { kind: 'failed', asks, moments: fresh.length, reason: failure.message };
      break;
    }
  }
  // Nothing readable past the mark: the messages passed over count as read.
  if (plan.spans.length === 0 && plan.last !== null && plan.last !== mark) {
    mark = plan.last;
    tries = 0;
  }
  const done = stopped === null && plan.complete;
  const record: SessionMoments = {
    mark,
    through: done ? session.activity : before.through,
    moments: mergeMoments(before.moments, fresh, deps.limits.momentsASession),
    ...(stopped?.kind === 'failed' ? { failed: { at: deps.now(), agent: deps.ask.agent, reason: stopped.reason } } : {}),
    ...(tries > 0 ? { tries } : {}),
  };
  if (await deps.db.putMoments(session.id, record)) deps.stored?.(record);
  return stopped ?? { kind: 'read', asks, moments: fresh.length, complete: plan.complete };
}
