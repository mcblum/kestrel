// One way to read a stage's Factory Card, whichever kind it is (docs/designs/factory-cards.md, sections 2 and 8): a
// template's card (slots the stage fills, a layout the factory defined) or a composed one (native blocks the stage gives
// whole when it reports). The report check, the run's record, the snapshot, the payload and the opening all ask here, so
// both kinds follow one set of rules. Pure and browser-safe.
import { cardSlotsText, checkCardData, resolveCard, templateDigest, type CardData, type CardDecision, type CardBlock, type CardRead, type ResolvedCard } from './factory-cards.ts';
import { checkComposedCard, composedBlocks, composedDecisions, requireWords, resolveComposed, CARD_ACTIONS_MAX, type AuthorizedWay, type ComposedCard, type ComposeRule, type Recommendation } from './factory-card-compose.ts';
import { digestOf } from '../core/sha256.ts';
import type { StageTo, Workflow } from '../workflows/workflow.ts';

/** A stage's checked card data as the run keeps it: a template's slot values, or a composed card. */
export type StoredCard = CardData | ComposedCard;

/** How a stage reports its card: by a template, by composing it, or not at all. */
export type CardSource = { kind: 'template'; id: string; template: NonNullable<Workflow['cards']>[string] | undefined } | { kind: 'compose'; rule: ComposeRule; name: string };

/** How the session stage `id` reports its card, or null when it reports none (a gate never reports one). */
export function cardSourceOf(def: Pick<Workflow, 'stages' | 'cards'>, id: string): CardSource | null {
  const card = def.stages[id]?.card;
  if (!card || card.from !== undefined) return null;
  if (card.compose) return { kind: 'compose', rule: card.compose, name: def.stages[id]!.name };
  return card.template ? { kind: 'template', id: card.template, template: def.cards?.[card.template] } : null;
}

/** The source a gate shows: the stage named by its `from`. */
export function gateSourceOf(def: Pick<Workflow, 'stages' | 'cards'>, gate: string): CardSource | null {
  const from = def.stages[gate]?.card?.from;
  return from ? cardSourceOf(def, from) : null;
}

/** A stage's reported card checked by its kind; null when the stage reports no card. */
export function checkStageCard(def: Pick<Workflow, 'stages' | 'cards'>, id: string, raw: unknown): CardRead<StoredCard> | null {
  const source = cardSourceOf(def, id);
  if (!source) return null;
  if (source.kind === 'compose') return checkComposedCard(source.rule, raw);
  if (!source.template) return { ok: false, problem: `The workflow has no card template "${source.id}".`, path: 'card' };
  return checkCardData(source.template, raw);
}

/** What a card shows of a source's data: its title, summary, resolved blocks, plan and expiry. */
export interface CardView {
  title: string;
  summary?: string;
  planLabel: string;
  resolved: ResolvedCard;
  /** The composed card, when the source composes one and it checks. */
  composed: ComposedCard | null;
  /** What names the layout a snapshot drew: the template's digest, or the compose rule's. */
  layout: { template: string; digest: string };
}

/** The view of a source's data (null: it reported none); null when the source has no card to show. */
export function cardViewOf(source: CardSource | null, data: unknown): CardView | null {
  if (!source) return null;
  if (source.kind === 'template') {
    const t = source.template;
    if (!t) return null;
    return { title: t.title, ...(t.summary ? { summary: t.summary } : {}), planLabel: t.plan ? t.slots[t.plan]?.label ?? 'Plan' : 'Plan', resolved: resolveCard(t, data), composed: null, layout: { template: source.id, digest: templateDigest(t) } };
  }
  const { resolved, card } = resolveComposed(source.rule, data);
  return { title: card?.title ?? source.name, ...(card?.summary ? { summary: card.summary } : {}), planLabel: 'Plan', resolved, composed: card, layout: { template: '', digest: digestOf({ compose: source.rule }) } };
}

/** The gate's open ways as the operations they authorize. */
export function authorizedWays(open: readonly StageTo[]): AuthorizedWay[] {
  return open.filter((t) => t.decision).map((t) => ({ stage: t.stage, when: t.when, operation: t.decision!.operation ?? t.stage, role: t.decision!.role, note: t.decision!.note, ...(t.decision!.require ? { require: t.decision!.require } : {}) }));
}

/** What a card gate offers now: its decisions, what is only recommended, and which operation each decision carries out. */
export interface GateOffer {
  decisions: CardDecision[];
  recommended: Recommendation[];
  /** For a composed card: decision id → the operation it carries out. */
  operations?: Record<string, string>;
}

const decisionId = (stage: string): string => `to:${stage}`;

/** The decisions a gate offers over its open ways for this view; approval only while `complete`. */
export function gateOfferOf(view: CardView | null, open: readonly StageTo[], complete: boolean): GateOffer {
  if (view && view.layout.template === '') {
    const ways = authorizedWays(open);
    const { decisions, recommended } = composedDecisions(ways, view.composed, complete);
    const operations = Object.fromEntries(decisions.map((d) => [d.id, ways.find((w) => decisionId(w.stage) === d.id)!.operation]));
    return { decisions, recommended, operations };
  }
  const decisions = open
    .filter((t) => t.decision && (complete || t.decision.role !== 'approve'))
    .map((t, i) => ({ id: decisionId(t.stage), label: t.when || t.stage, role: t.decision!.role, note: t.decision!.note, ...(i === 0 ? { primary: true as const } : {}) }));
  return { decisions, recommended: [] };
}

/** Every block a card draws: a template's resolved blocks, or a composed card's with what Kestrel shows of its proposals. */
export function drawnBlocks(view: CardView, offer: Pick<GateOffer, 'decisions' | 'recommended' | 'operations'> | null): CardBlock[] {
  if (!view.composed) return view.resolved.blocks;
  // A report card has no gate: everything it proposes is a recommendation.
  const recommended = offer ? offer.recommended : (view.composed.actions ?? []).map((a) => ({ label: a.label, rationale: a.rationale }));
  // operation → the caption of the button that carries it out.
  const offered = new Map(Object.entries(offer?.operations ?? {}).map(([id, operation]) => [operation, offer!.decisions.find((d) => d.id === id)?.label ?? operation]));
  return composedBlocks(view.composed, offered, recommended);
}

/**
 * What a composed card's report is told back: for each gate it feeds, what that gate will not offer of its proposals and
 * why (an operation it does not authorize, or minima the card does not meet). Words only; the report is kept as it is.
 */
export function composedReportNotes(def: Pick<Workflow, 'stages' | 'cards'>, id: string, card: StoredCard): string[] {
  const source = cardSourceOf(def, id);
  if (source?.kind !== 'compose') return [];
  const view = cardViewOf(source, card);
  if (!view?.composed) return [];
  return Object.entries(def.stages)
    .filter(([, s]) => s.card?.from === id)
    .flatMap(([, gate]) => gateOfferOf(view, gate.to, true).recommended.map((r) => `"${gate.name}" will show "${r.label}" only as a recommendation. ${r.why ?? ''}`));
}

/** What a stage that reports a card is told it must carry in stage_report's `card`. */
export function stageCardWords(def: Pick<Workflow, 'stages' | 'cards'>, id: string): string[] {
  const source = cardSourceOf(def, id);
  if (!source) return [];
  if (source.kind === 'template') {
    if (!source.template) return [];
    return ['', `This stage reports the card "${source.template.title}": give stage_report a "card" object with these slots (plain text only; nothing in it is run, linked or styled, and a value over its bound is refused, never cut short):`, ...cardSlotsText(source.template)];
  }
  const rule = source.rule;
  const types = rule.blocks ?? ['heading', 'text', 'fact', 'scope', 'metrics', 'table', 'risk', 'evidence', 'diff', 'chart'];
  const gates = Object.entries(def.stages).filter(([, s]) => s.card?.from === id);
  return [
    '',
    'This stage composes its own card from what it found: give stage_report a "card" object { "title", "summary"?, "plan"? ("sha256:" and 64 lowercase hex), "expires"? (ISO 8601 with zone), "blocks": [ … ], "actions"?: [ … ] }. Lay it out as the findings call for; plain text only, nothing in it is run, linked or styled, and a value over its bound is refused, never cut short.',
    `Blocks, in the order to show them (at most ${rule.maxBlocks ?? 38}; these types: ${types.join(', ')}):`,
    ...BLOCK_SHAPES.filter(([t]) => types.includes(t as never)).map(([, shape]) => `- ${shape}`),
    `Actions (at most ${CARD_ACTIONS_MAX}): { "operation", "label" (your words for the button), "rationale", "evidence"?: [{ label, text, source? }] }. Propose only what the findings call for; each operation once.`,
    ...gates.flatMap(([gateId, gate]) => [
      `The gate "${gate.name}" (${gateId}) authorizes these operations; it offers a proposal as a decision only for one of them, and shows anything else as a recommendation with no control:`,
      ...authorizedWays(gate.to).map((w) => `- "${w.operation}" (${w.role}${w.role === 'approve' ? '; offered only when you propose it' : '; always offered'})${requireWords(w.require).length > 0 ? `: needs ${requireWords(w.require).join(', ')}` : ''}`),
    ]),
  ];
}

const BLOCK_SHAPES: readonly [string, string][] = [
  ['heading', '{ "type": "heading", "text" }'],
  ['text', '{ "type": "text", "text" }'],
  ['fact', '{ "type": "fact", "label", "text" }'],
  ['scope', '{ "type": "scope", "title"?, "items": [{ label, detail? }] }'],
  ['metrics', '{ "type": "metrics", "title"?, "items": [{ label, value (a preformatted string), detail? }] }'],
  ['table', '{ "type": "table", "title"?, "columns": [..], "rows": [[one string per column], ..] }'],
  ['risk', '{ "type": "risk", "level": low|medium|high|critical, "text" }'],
  ['evidence', '{ "type": "evidence", "title"?, "items": [{ label, text, source? (plain text, never a link) }] }'],
  ['diff', '{ "type": "diff", "files": [{ path, patch (unified) }] }'],
  ['chart', '{ "type": "chart", "title"?, "unit"?, "bars": [{ label, value (a number) }] }'],
];
