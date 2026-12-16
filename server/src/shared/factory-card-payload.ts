// The wire payload of a Factory Card (docs/designs/factory-cards.md, section 5), built once here for the window, the
// server's card and a phone alike, from the run's own frozen template and the snapshot or report it holds. Nothing an
// agent wrote shapes it but checked slot values. Pure and browser-safe.
import { cardAtDesk, resolveCard, CARD_KIND, CARD_PAYLOAD_MAX, CARD_WIRE_VERSION, type CardBlock, type CardDecision } from './factory-cards.ts';
import { currentCardOf, decisionsNow, type CardSnapshot } from './factory-card-run.ts';
import { digestOf } from './sha256.ts';
import type { Field } from './workflow-fields.ts';
import type { Run } from './workflow-run.ts';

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
  const template = def?.card ? run.def.cards?.[def.card.template] : undefined;
  if (!snapshot || !def || !template) return null;
  const resolved = resolveCard(template, snapshot.data);
  const atDesk = cardAtDesk(resolved.blocks, !!def.form);
  const planLabel = template.plan ? template.slots[template.plan]?.label ?? 'Plan' : 'Plan';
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
    title: template.title,
    ...(template.summary ? { summary: template.summary } : {}),
    plan: snapshot.plan ? { label: planLabel, digest: snapshot.plan } : null,
    expiresAt: iso(snapshot.expiresAt),
    decisions: decisionsNow(snapshot, now),
    blocks: resolved.blocks,
    ...(atDesk ? { atDesk } : {}),
    ...(def.form ? { form: def.form } : {}),
  };
}

/** A session stage's report card from what it reported this visit; null when it reported none. */
export function reportPayloadOf(run: Pick<Run, 'id' | 'def' | 'stages'>, stage: string): CardPayload | null {
  const def = run.def.stages[stage];
  const template = def?.card && !def.card.from ? run.def.cards?.[def.card.template] : undefined;
  const record = currentCardOf(run, stage);
  if (!def || !template || !record) return null;
  const resolved = resolveCard(template, record.data);
  const atDesk = cardAtDesk(resolved.blocks, false);
  const planLabel = template.plan ? template.slots[template.plan]?.label ?? 'Plan' : 'Plan';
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
    title: template.title,
    ...(template.summary ? { summary: template.summary } : {}),
    plan: resolved.plan ? { label: planLabel, digest: resolved.plan } : null,
    expiresAt: iso(resolved.expiresAt),
    decisions: [],
    blocks: resolved.blocks,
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

/** What a phone is sent of a card in a project kept off Kestrel Connect: nothing of its content, and no decision. */
export const withheldPayload = (payload: CardPayload): CardPayload => ({ ...payload, blocks: [], decisions: [], complete: false, plan: null, withheld: WITHHELD_WORDS, incomplete: WITHHELD_WORDS, ...(payload.form ? { form: [] } : {}) });

/** Whether a decision card asks what the run waits on now: its gate, at the snapshot it holds now. */
export function factoryCardAsksNow(payload: CardPayload | null, run: Pick<Run, 'id' | 'at' | 'state' | 'cards'>): boolean {
  return !!payload && payload.mode === 'decision' && payload.runId === run.id && run.state === 'waiting' && run.at === payload.stage && run.cards?.[payload.stage]?.revision === payload.revision;
}

/** A payload read back from a stored card, by its kind; null when it is not one. */
export function asCardPayload(raw: Record<string, unknown>): CardPayload | null {
  if (raw.v !== CARD_WIRE_VERSION || (raw.mode !== 'decision' && raw.mode !== 'report') || typeof raw.runId !== 'string' || typeof raw.stage !== 'string' || typeof raw.revision !== 'string' || !Array.isArray(raw.blocks) || !Array.isArray(raw.decisions)) return null;
  return raw as unknown as CardPayload;
}
