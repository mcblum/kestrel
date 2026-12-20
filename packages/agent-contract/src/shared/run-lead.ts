// A run's lead on another computer (docs/designs/factories.md section 18, Matt, 2026-12-20): a session that started a
// workflow which runs on another computer leads that run exactly as it would lead one here. The run's computer sends
// what a local lead is given (a gate or card raised in its conversation, cards taken down, the progress and end
// report with its wake) as `run.lead`, through the one funnel, to the computer that holds the lead. That computer
// carries it out with the code a local lead uses. Held in an outbox on the run's computer until answered, and sent
// again under the same key, so each event is carried out once.

/**
 * What a run sends its lead: raise a card, take the run's cards down, take down its ticket step cards of a try it left
 * (`stale`, keeping the try `live` names), or tell it (a report, with its wake).
 */
export const RUN_LEAD_EVENTS = ['raise', 'close', 'stale', 'tell'] as const;
export type RunLeadEventKind = (typeof RUN_LEAD_EVENTS)[number];

/** The cards a run raises in its lead's conversation: a gate (and the options card), a Factory Card and a ticket step's card. */
export const RUN_LEAD_CARD_KINDS = ['factory-gate', 'factory-card', 'ticket'] as const;
export type RunLeadCardKind = (typeof RUN_LEAD_CARD_KINDS)[number];

/** A card's payload as it is carried, in characters of JSON. */
export const RUN_LEAD_PAYLOAD_MAX = 64_000;
/** A report's words, as a lead is told them. */
export const RUN_LEAD_TEXT_MAX = 20_000;
/** A line a card is taken down with. */
export const RUN_LEAD_LINE_MAX = 500;
/** Events held for leads on other computers, oldest dropped first. */
export const RUN_LEAD_OUTBOX_MAX = 500;

/**
 * One event of a run for its lead. `key` names it once: the lead's computer carries out each key once, so sending it
 * again after no answer is safe. `raise`: `kind` and `payload`, `again` when the run's earlier ask cards go first.
 * `close`: `line`. `tell`: `text`, and `orchestrator` when the lead's delegate parent is told too.
 */
export interface RunLeadArgs {
  session: string;
  run: string;
  key: string;
  event: RunLeadEventKind;
  kind?: RunLeadCardKind;
  payload?: Record<string, unknown>;
  again?: boolean;
  line?: string;
  /** `stale`: the try of a ticket step the run is at now (`stage:runs:tries`); empty when it is at none. */
  live?: string;
  text?: string;
  orchestrator?: string;
}

/** What an event of one kind must carry, beyond the checks of each field: null when it is whole. */
export function runLeadProblem(a: Pick<RunLeadArgs, 'event' | 'kind' | 'payload' | 'line' | 'text'>): string | null {
  if (a.event === 'raise') {
    if (!a.kind || !a.payload) return 'A raised card carries its kind and payload.';
    if (JSON.stringify(a.payload).length > RUN_LEAD_PAYLOAD_MAX) return `A card's payload is at most ${RUN_LEAD_PAYLOAD_MAX} characters.`;
    // A ticket step's card names its run, stage and try as the step raises it (workflows/step-host.ts).
    if (a.kind === 'ticket' ? typeof a.payload.run !== 'string' || typeof a.payload.stage !== 'string' || typeof a.payload.attempt !== 'string' : a.payload.runId === undefined) return 'A raised card names its run.';
  }
  if ((a.event === 'close' || a.event === 'stale') && a.line === undefined) return 'Taking cards down carries the line they go with.';
  if (a.event === 'tell' && a.text === undefined) return 'Telling the lead carries what it is told.';
  return null;
}

/** On the run's computer: an event held for a lead on another computer until that computer answered. */
export interface HeldLeadEvent {
  /** The computer that holds the lead, as the run recorded it (`RunInput.leadOn`): every resend goes there. */
  machine: string;
  args: RunLeadArgs;
  at: number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const short = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** A held event as stored, read back; null when it cannot be read. */
export function asHeldLeadEvent(raw: unknown): HeldLeadEvent | null {
  if (!isObject(raw) || !short(raw.machine) || !isObject(raw.args)) return null;
  const a = raw.args;
  const event = RUN_LEAD_EVENTS.find((e) => e === a.event);
  if (!short(a.session) || !short(a.run) || !short(a.key) || !event) return null;
  const kind = RUN_LEAD_CARD_KINDS.find((k) => k === a.kind);
  const args: RunLeadArgs = {
    session: a.session, run: a.run, key: a.key, event,
    ...(kind ? { kind } : {}),
    ...(isObject(a.payload) ? { payload: a.payload } : {}),
    ...(a.again === true ? { again: true } : {}),
    ...(typeof a.line === 'string' ? { line: a.line.slice(0, RUN_LEAD_LINE_MAX) } : {}),
    ...(typeof a.live === 'string' ? { live: a.live.slice(0, 200) } : {}),
    ...(typeof a.text === 'string' ? { text: a.text.slice(0, RUN_LEAD_TEXT_MAX) } : {}),
    ...(short(a.orchestrator) ? { orchestrator: a.orchestrator } : {}),
  };
  if (runLeadProblem(args)) return null;
  return { machine: raw.machine, args, at: typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0 };
}

/** How a ticket step's card on the lead's computer was answered, for the run's computer (`run.ticket`). */
export const RUN_TICKET_STATES = ['answered', 'denied'] as const;
export type RunTicketState = (typeof RUN_TICKET_STATES)[number];

/**
 * A ticket step's card answered on the lead's computer, or carried out or refused at once when it was raised there (a
 * standing answer), sent to the run's computer, which the step reads as it reads a card of its own. `key` names it once.
 */
export interface RunTicketArgs {
  run: string;
  key: string;
  attempt: string;
  state: RunTicketState;
  line: string;
  /** A ticket the answer created, by its key. */
  created?: string;
}

/** On the lead's computer: an answer held for the run's computer until it answered. */
export interface HeldTicketAnswer {
  machine: string;
  args: RunTicketArgs;
  at: number;
}

/** A ticket answer as stored, read back; null when it cannot be read. */
export function asRunTicketArgs(raw: unknown): RunTicketArgs | null {
  if (!isObject(raw) || !short(raw.run) || !short(raw.key) || !short(raw.attempt) || typeof raw.line !== 'string') return null;
  const state = RUN_TICKET_STATES.find((s) => s === raw.state);
  if (!state) return null;
  return { run: raw.run, key: raw.key, attempt: raw.attempt, state, line: raw.line.slice(0, RUN_LEAD_LINE_MAX), ...(short(raw.created, 300) ? { created: raw.created } : {}) };
}

export function asHeldTicketAnswer(raw: unknown): HeldTicketAnswer | null {
  if (!isObject(raw) || !short(raw.machine)) return null;
  const args = asRunTicketArgs(raw.args);
  return args ? { machine: raw.machine, args, at: typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0 } : null;
}
