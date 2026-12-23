// The wire payload of a Factory Card (docs/designs/factory-cards.md, section 5), built once here for the window, the
// server's card and a phone alike, from the run's own frozen template and the snapshot or report it holds. Nothing an
// agent wrote shapes it but checked slot values. Pure and browser-safe.
import { cardAtDesk, CARD_KIND, CARD_PAYLOAD_MAX, CARD_WIRE_VERSION, type CardBlock, type CardDecision } from './factory-cards.ts';
import { currentCardOf, decisionsNow, type CardSnapshot } from './factory-card-run.ts';
import { digestOf } from '../core/sha256.ts';
import { cardSourceOf, cardViewOf, drawnBlocks, gateSourceOf } from './factory-card-view.ts';
import type { Field } from '../workflows/workflow-fields.ts';
import type { Run } from '../workflows/workflow-run.ts';

export { CARD_KIND };

export interface CardPayload {
  v: typeof CARD_WIRE_VERSION;
  mode: 'decision' | 'report';
  revision: string;
  complete: boolean;
  incomplete?: string;
  runId: string;
  workflow: string;
  stage: string;
  stageName: string;
  visit: number;
  raise: number;
  title: string;
  summary?: string;
  plan: { label: string; digest: string } | null;
  expiresAt: string | null;
  decisions: CardDecision[];
  blocks: CardBlock[];
  atDesk?: string;
  withheld?: string;
  form?: Field[];
}

export const WITHHELD_WORDS = 'Kept off Kestrel Connect: open it at the desk.';
/** The refusal when another device acts on a card it was sent withheld. */
export const CARD_KEPT_OFF = 'This card is about a project kept off Kestrel Connect, so it is answered only at the desk where its run is.';

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

/** A card gate's payload from its current snapshot; null when the gate has none. */
export function decisionPayloadOf(run: Pick<Run, 'id' | 'def' | 'cards'>, stage: string, now: number): CardPayload | null {
  const whole = wholeDecisionPayload(run, stage, now);
  return whole && bounded(whole);
}

/** The words a card gate's snapshot carries when its whole payload would not fit. */
export const CARD_TOO_LARGE = 'This card is too large to show whole, so it cannot be approved. Send it back for a smaller report, or decline it.';

/**
 * Whether a card gate's payload from this snapshot goes whole, with every decision it offers: the run's step asks before it
 * keeps a snapshot (shared/workflow-run.ts `raised`), so a card that would be cut short never offers an approval, and what
 * is drawn, what is offered and what is accepted are the same.
 */
export function decisionPayloadFits(run: Pick<Run, 'id' | 'def' | 'cards'>, stage: string, now: number): boolean {
  const whole = wholeDecisionPayload(run, stage, now);
  return !whole || JSON.stringify(whole).length <= CARD_PAYLOAD_MAX;
}

function wholeDecisionPayload(run: Pick<Run, 'id' | 'def' | 'cards'>, stage: string, now: number): CardPayload | null {
  const snapshot: CardSnapshot | undefined = run.cards?.[stage];
  const def = run.def.stages[stage];
  const view = def?.card ? cardViewOf(gateSourceOf(run.def, stage), snapshot?.data ?? null) : null;
  if (!snapshot || !def || !view) return null;
  // Everything drawn comes from the snapshot: the data it froze, and for a composed card what it offered and recommended.
  const blocks = drawnBlocks(view, { decisions: snapshot.decisions, recommended: snapshot.recommended ?? [], ...(snapshot.operations ? { operations: snapshot.operations } : {}) });
  const atDesk = cardAtDesk(blocks, !!def.form);
  return {
    v: CARD_WIRE_VERSION,
    mode: 'decision',
    revision: snapshot.revision,
    complete: snapshot.complete,
    ...(snapshot.incomplete ? { incomplete: snapshot.incomplete } : {}),
    runId: run.id,
    workflow: run.def.name,
    stage,
    stageName: def.name,
    visit: snapshot.visit,
    raise: snapshot.raise,
    title: view.title,
    ...(view.summary ? { summary: view.summary } : {}),
    plan: snapshot.plan ? { label: view.planLabel, digest: snapshot.plan } : null,
    expiresAt: iso(snapshot.expiresAt),
    decisions: decisionsNow(snapshot, now),
    blocks,
    ...(atDesk ? { atDesk } : {}),
    ...(def.form ? { form: def.form } : {}),
  };
}

/** A session stage's report card from what it reported this visit; null when it reported none. */
export function reportPayloadOf(run: Pick<Run, 'id' | 'def' | 'stages'>, stage: string): CardPayload | null {
  const def = run.def.stages[stage];
  const record = currentCardOf(run, stage);
  const view = def && record ? cardViewOf(cardSourceOf(run.def, stage), record.data) : null;
  if (!def || !view || !record) return null;
  const resolved = view.resolved;
  const blocks = drawnBlocks(view, null);
  const atDesk = cardAtDesk(blocks, false);
  return bounded({
    v: CARD_WIRE_VERSION,
    mode: 'report',
    revision: digestOf({ run: run.id, stage, runs: record.runs, data: record.digest }),
    complete: resolved.complete,
    ...(resolved.incomplete ? { incomplete: resolved.incomplete } : {}),
    runId: run.id,
    workflow: run.def.name,
    stage,
    stageName: def.name,
    visit: record.runs,
    raise: 0,
    title: view.title,
    ...(view.summary ? { summary: view.summary } : {}),
    plan: resolved.plan ? { label: view.planLabel, digest: resolved.plan } : null,
    expiresAt: iso(resolved.expiresAt),
    decisions: [],
    blocks,
    ...(atDesk ? { atDesk } : {}),
  });
}

/**
 * A payload no client is sent past its bound: one that would be (it cannot be: reported data that would draw past
 * `CARD_DRAWN_MAX` is refused, and the snapshot then offers no approval) goes with no blocks, said so, and only the
 * ways that do not approve, so it can still be sent back or declined.
 */
function bounded(payload: CardPayload): CardPayload {
  if (JSON.stringify(payload).length <= CARD_PAYLOAD_MAX) return payload;
  return { ...payload, blocks: [], decisions: payload.decisions.filter((d) => d.role !== 'approve'), complete: false, incomplete: payload.incomplete ?? CARD_TOO_LARGE };
}

/** The title another device is shown of a card it is sent withheld: a composed card's own title is the stage's data. */
export const WITHHELD_TITLE = 'Factory Card';

/**
 * What another device is sent of a card in a project kept off Kestrel Connect: built from an explicit list of what names
 * the card (its run, workflow, stage and revision), so nothing a stage reported (title, summary, expiry, plan, blocks,
 * decisions) goes with it, whichever kind of card it is.
 */
export const withheldPayload = (payload: CardPayload): CardPayload => ({
  v: payload.v,
  mode: payload.mode,
  revision: payload.revision,
  complete: false,
  incomplete: WITHHELD_WORDS,
  runId: payload.runId,
  workflow: payload.workflow,
  stage: payload.stage,
  stageName: payload.stageName,
  visit: payload.visit,
  raise: payload.raise,
  title: WITHHELD_TITLE,
  plan: null,
  expiresAt: null,
  decisions: [],
  blocks: [],
  withheld: WITHHELD_WORDS,
  ...(payload.form ? { form: [] } : {}),
});

/**
 * A card's suggestion as another device is sent it withheld: its payload withheld, and its title and its answered line
 * (which repeat the card's title or a decision) replaced, so the suggestion carries nothing the payload does not.
 */
export function withheldSuggestion<S extends { title: string; line?: string; payload?: unknown }>(suggestion: S, card: CardPayload): S {
  return { ...suggestion, title: WITHHELD_TITLE, payload: { ...withheldPayload(card) }, ...(suggestion.line !== undefined ? { line: WITHHELD_WORDS } : {}) };
}

/**
 * Messages as they may leave this computer: every Factory Card about a run whose cards stay at the desk (its project is
 * kept off Kestrel Connect, or the run is not known here) replaced by `withheldSuggestion`, whichever conversation holds
 * it. The one rule for live delivery and held uploads alike (docs/designs/factory-cards.md, section 4).
 */
export async function withheldCardMessages<M extends { suggestion?: { kind: string; title: string; line?: string; payload: Record<string, unknown> } }>(messages: readonly M[], runKeptOff: (runId: string) => Promise<boolean>): Promise<M[]> {
  const offRuns = new Map<string, boolean>();
  const out: M[] = [];
  for (const message of messages) {
    const suggestion = message.suggestion;
    const card = suggestion?.kind === CARD_KIND ? asCardPayload(suggestion.payload) : null;
    if (!card || !suggestion) {
      out.push(message);
      continue;
    }
    if (!offRuns.has(card.runId)) offRuns.set(card.runId, await runKeptOff(card.runId));
    out.push(offRuns.get(card.runId) ? { ...message, suggestion: withheldSuggestion(suggestion, card) } : message);
  }
  return out;
}

/** Whether a decision card asks what the run waits on now: its gate, at the snapshot it holds now. */
export function factoryCardAsksNow(payload: CardPayload | null, run: Pick<Run, 'id' | 'at' | 'state' | 'cards'>): boolean {
  return !!payload && payload.mode === 'decision' && payload.runId === run.id && run.state === 'waiting' && run.at === payload.stage && run.cards?.[payload.stage]?.revision === payload.revision;
}

/** A payload read back from a stored card, by its kind; null when it is not one. */
export function asCardPayload(raw: Record<string, unknown>): CardPayload | null {
  if (raw.v !== CARD_WIRE_VERSION || (raw.mode !== 'decision' && raw.mode !== 'report') || typeof raw.runId !== 'string' || typeof raw.stage !== 'string' || typeof raw.revision !== 'string' || !Array.isArray(raw.blocks) || !Array.isArray(raw.decisions)) return null;
  return raw as unknown as CardPayload;
}
