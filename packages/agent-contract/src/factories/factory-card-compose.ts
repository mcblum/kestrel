// A composed Factory Card (docs/designs/factory-cards.md, section 8): a stage builds its card when it reports, as a bounded,
// ordered list of the native blocks every client already draws, given whole as inert data, with no template defined
// beforehand. It may propose what should be done (an action: the operation it names, a label, why, and the evidence),
// and the gate fed by it offers a proposal as a decision only where the trusted workflow authorizes that operation on one
// of its ways, with that way's role, note rule, route and minima; anything else is shown as a recommendation and has no
// control. Nothing in it runs, links or styles. This module reads a stage's `compose` rule and a way's `require`, checks
// the composed data, and decides what a gate offers. Pure and browser-safe.
import {
  BLOCK_TYPES,
  CARD_BLOCKS_MAX,
  CARD_DATA_MAX,
  CARD_DRAWN_MAX,
  CARD_LABEL_MAX,
  CARD_RISK_TEXT_MAX,
  CARD_SUMMARY_MAX,
  CARD_TITLE_MAX,
  CARD_EVIDENCE_MAX,
  cardReads as r,
  isCardId,
  readDrawnBlock,
  type BlockType,
  type CardBlock,
  type CardDecision,
  type CardRead,
  type EvidenceItem,
  type ResolvedCard,
} from './factory-cards.ts';

/** The most actions a composed card proposes. */
export const CARD_ACTIONS_MAX = 8;
/** A proposed action's rationale. */
export const CARD_RATIONALE_MAX = CARD_RISK_TEXT_MAX;
/** Evidence one action carries. */
export const CARD_ACTION_EVIDENCE_MAX = 20;
/**
 * The blocks Kestrel itself adds to a composed card to show its proposals: the list of what is offered, the list of what is
 * only recommended, and one evidence block per action that carries evidence. A stage's own blocks leave room for them.
 */
const OWN_BLOCKS = 2;

/** The titles of the blocks Kestrel adds; a stage's own block may not take one, so what is offered is never imitated. */
export const PROPOSED_TITLE = 'Proposed actions';
export const RECOMMENDED_TITLE = 'Recommended, not offered here';
const WHY_BOUND = 'x'.repeat(400);
const RESERVED_TITLES = [PROPOSED_TITLE, RECOMMENDED_TITLE].map((t) => t.toLowerCase());

/** A stage's rule for the card it composes: which block types it may use (all when not said), and how many. */
export interface ComposeRule {
  blocks?: BlockType[];
  maxBlocks?: number;
}

/** What one operation needs on the card before a decision for it is offered, wherever on the card it is shown. */
export interface CardRequire {
  /** A plan digest (the card's `plan`). */
  plan?: true;
  /** A stated expiry (the card's `expires`). */
  expires?: true;
  /** Evidence items in all: the card's evidence blocks and the action's own. */
  evidence?: number;
  /** Blocks of a type, at least so many. */
  blocks?: Partial<Record<BlockType, number>>;
}

export interface ProposedAction {
  /** The operation it asks for, by id: a way of the gate offers it only when the workflow authorizes that id there. */
  operation: string;
  label: string;
  rationale: string;
  evidence?: EvidenceItem[];
}

/** A composed card's data, as `stage_report`'s `card` gives it and the run keeps it. */
export interface ComposedCard {
  title: string;
  summary?: string;
  plan?: string;
  expires?: string;
  blocks: CardBlock[];
  actions?: ProposedAction[];
}

/** A proposal the gate does not offer, with why, shown on the card as a recommendation. */
export interface Recommendation {
  label: string;
  rationale: string;
  /** Why it has no control here; none on a report card, which offers nothing. */
  why?: string;
}

const allowedOf = (rule: ComposeRule): readonly BlockType[] => rule.blocks ?? BLOCK_TYPES;
const maxOf = (rule: ComposeRule): number => Math.min(rule.maxBlocks ?? CARD_BLOCKS_MAX - OWN_BLOCKS, CARD_BLOCKS_MAX - OWN_BLOCKS);

// ---- the workflow's side --------------------------------------------------------------------------------------------------

/** A stage's `compose`: true, or { blocks?, maxBlocks? }. */
export function parseCompose(value: unknown, path: string): CardRead<ComposeRule> {
  return r.attempt(() => {
    if (value === true) return {};
    if (!r.obj(value)) return r.fail(path, 'write true, or { "blocks": [types], "maxBlocks" }.');
    r.onlyKeys(value, path, ['blocks', 'maxBlocks']);
    const rule: ComposeRule = {};
    if (value.blocks !== undefined) {
      const types = r.list(value.blocks, `${path}.blocks`, BLOCK_TYPES.length);
      if (types.length === 0) r.fail(`${path}.blocks`, 'name at least one block type, or leave it out for all.');
      types.forEach((t, i) => {
        if (!(BLOCK_TYPES as readonly unknown[]).includes(t)) r.fail(`${path}.blocks[${i}]`, `one of ${BLOCK_TYPES.join(', ')}.`);
      });
      rule.blocks = [...new Set(types as BlockType[])];
    }
    if (value.maxBlocks !== undefined) {
      const top = CARD_BLOCKS_MAX - OWN_BLOCKS;
      if (typeof value.maxBlocks !== 'number' || !Number.isInteger(value.maxBlocks) || value.maxBlocks < 1 || value.maxBlocks > top) r.fail(`${path}.maxBlocks`, `a whole number from 1 to ${top}.`);
      rule.maxBlocks = value.maxBlocks as number;
    }
    return rule;
  });
}

/** A way's `require`: what its operation needs before it is offered. */
export function parseRequire(value: unknown, path: string): CardRead<CardRequire> {
  return r.attempt(() => {
    if (!r.obj(value)) return r.fail(path, 'write it as { "plan"?: true, "expires"?: true, "evidence"?: n, "blocks"?: { <type>: n } }.');
    r.onlyKeys(value, path, ['plan', 'expires', 'evidence', 'blocks']);
    const out: CardRequire = {};
    for (const key of ['plan', 'expires'] as const) {
      if (value[key] === undefined || value[key] === false) continue;
      if (value[key] !== true) r.fail(`${path}.${key}`, 'write true, or leave it out.');
      out[key] = true;
    }
    const count = (v: unknown, at: string, max: number): number => {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) r.fail(at, `a whole number from 1 to ${max}.`);
      return v as number;
    };
    if (value.evidence !== undefined) out.evidence = count(value.evidence, `${path}.evidence`, CARD_EVIDENCE_MAX * 4);
    if (value.blocks !== undefined) {
      if (!r.obj(value.blocks)) r.fail(`${path}.blocks`, 'write it as { <block type>: how many }.');
      const blocks: Partial<Record<BlockType, number>> = {};
      for (const [type, n] of Object.entries(value.blocks as Record<string, unknown>)) {
        if (!(BLOCK_TYPES as readonly string[]).includes(type)) r.fail(`${path}.blocks.${type}`, `one of ${BLOCK_TYPES.join(', ')}.`);
        blocks[type as BlockType] = count(n, `${path}.blocks.${type}`, CARD_BLOCKS_MAX);
      }
      if (Object.keys(blocks).length > 0) out.blocks = blocks;
    }
    return out;
  });
}

/** What a requirement asks, in words: for a stage's opening and a recommendation's reason. */
export function requireWords(req: CardRequire | undefined): string[] {
  if (!req) return [];
  return [
    ...(req.plan ? ['a plan digest ("plan")'] : []),
    ...(req.expires ? ['an expiry ("expires")'] : []),
    ...(req.evidence ? [`at least ${req.evidence} evidence item${req.evidence === 1 ? '' : 's'} (on the card or the action)`] : []),
    ...Object.entries(req.blocks ?? {}).map(([type, n]) => `at least ${n} ${type} block${n === 1 ? '' : 's'}`),
  ];
}

// ---- the stage's side ------------------------------------------------------------------------------------------------------

function readAction(value: unknown, path: string): ProposedAction {
  if (!r.obj(value)) return r.fail(path, 'write it as { "operation", "label", "rationale", "evidence"? }.');
  r.onlyKeys(value, path, ['operation', 'label', 'rationale', 'evidence']);
  // The same secret check as every string on a card: an id-shaped token is refused, never stored or shown.
  const operation = r.text(value.operation, `${path}.operation`, 40);
  if (!isCardId(operation)) r.fail(`${path}.operation`, 'an operation id: a letter, then up to 39 letters, digits, - or _.');
  const evidence = value.evidence === undefined || value.evidence === null ? [] : r.evidence(value.evidence, `${path}.evidence`, CARD_ACTION_EVIDENCE_MAX);
  return {
    operation,
    label: r.text(value.label, `${path}.label`, CARD_LABEL_MAX),
    rationale: r.text(value.rationale, `${path}.rationale`, CARD_RATIONALE_MAX),
    ...(evidence.length > 0 ? { evidence } : {}),
  };
}

function readComposed(rule: ComposeRule, value: unknown, path: string): ComposedCard {
  if (!r.obj(value)) return r.fail(path, 'give the card as { "title", "summary"?, "plan"?, "expires"?, "blocks": [ … ], "actions"?: [ … ] }.');
  const size = JSON.stringify(value).length;
  if (size > CARD_DATA_MAX) r.fail(path, `at most ${CARD_DATA_MAX} characters as JSON (it has ${size}). Report less; a card is never cut short.`);
  r.onlyKeys(value, path, ['title', 'summary', 'plan', 'expires', 'blocks', 'actions']);
  const title = r.text(value.title, `${path}.title`, CARD_TITLE_MAX);
  const summary = r.optText(value.summary, `${path}.summary`, CARD_SUMMARY_MAX);
  const plan = r.optText(value.plan, `${path}.plan`, 80);
  if (plan && !r.isDigest(plan)) r.fail(`${path}.plan`, 'write it as "sha256:" followed by 64 lowercase hex characters.');
  const expires = r.optText(value.expires, `${path}.expires`, 40);
  if (expires && !r.isTime(expires)) r.fail(`${path}.expires`, 'write it as an ISO 8601 date and time with its zone, like 2026-12-15T18:00:00Z.');
  const max = maxOf(rule);
  const blocks = r.list(value.blocks, `${path}.blocks`, max).map((b, i) => readDrawnBlock(b, `${path}.blocks[${i}]`, allowedOf(rule)));
  if (blocks.length === 0) r.fail(`${path}.blocks`, 'a card shows at least one block.');
  blocks.forEach((b, i) => {
    if ('title' in b && b.title && RESERVED_TITLES.includes(b.title.trim().toLowerCase())) r.fail(`${path}.blocks[${i}].title`, `"${b.title}" is the title of what Kestrel itself shows of the proposals: give the block another.`);
  });
  const actions = value.actions === undefined || value.actions === null ? [] : r.list(value.actions, `${path}.actions`, CARD_ACTIONS_MAX).map((a, i) => readAction(a, `${path}.actions[${i}]`));
  const twice = actions.findIndex((a, i) => actions.findIndex((b) => b.operation === a.operation) !== i);
  if (twice >= 0) r.fail(`${path}.actions[${twice}].operation`, `"${actions[twice]!.operation}" is proposed twice: propose each operation once.`);
  const withEvidence = actions.filter((a) => a.evidence).length;
  if (blocks.length + OWN_BLOCKS + withEvidence > CARD_BLOCKS_MAX) r.fail(`${path}.blocks`, `with its actions' evidence the card would show more than ${CARD_BLOCKS_MAX} blocks: show fewer.`);
  const card: ComposedCard = { title, ...(summary ? { summary } : {}), ...(plan ? { plan } : {}), ...(expires ? { expires } : {}), blocks, ...(actions.length > 0 ? { actions } : {}) };
  // The most it can draw: every proposal listed with the longest reason Kestrel gives.
  const drawn = JSON.stringify(composedBlocks(card, new Map(), actions.map((a) => ({ label: a.label, rationale: a.rationale, why: WHY_BOUND })))).length;
  if (drawn > CARD_DRAWN_MAX) r.fail(path, `the card would draw ${drawn} characters, more than ${CARD_DRAWN_MAX}. Report less; a card is never cut short.`);
  return card;
}

/** A composed card checked against its stage's rule; refused naming the place, never cut short. */
export function checkComposedCard(rule: ComposeRule, value: unknown, path = 'card'): CardRead<ComposedCard> {
  return r.attempt(() => readComposed(rule, value, path));
}

/** A composed card resolved: its own blocks, its plan and its expiry; complete only when it checks. */
export function resolveComposed(rule: ComposeRule, data: unknown): { resolved: ResolvedCard; card: ComposedCard | null } {
  if (data === null || data === undefined) return { card: null, resolved: { blocks: [], complete: false, incomplete: 'The stage it shows reported no card.', plan: null, expiresAt: null } };
  const checked = checkComposedCard(rule, data);
  if (!checked.ok) return { card: null, resolved: { blocks: [], complete: false, incomplete: `The stage's card does not check: ${checked.problem}`, plan: null, expiresAt: null } };
  const card = checked.value;
  const expiresAt = card.expires ? Date.parse(card.expires) : null;
  return { card, resolved: { blocks: card.blocks, complete: true, plan: card.plan ?? null, expiresAt: expiresAt !== null && Number.isFinite(expiresAt) ? expiresAt : null } };
}

// ---- what a gate offers -----------------------------------------------------------------------------------------------------

/** A gate's way as it offers an operation: its decision, the stage it goes to and its label. */
export interface AuthorizedWay {
  stage: string;
  when: string;
  operation: string;
  role: CardDecision['role'];
  note: CardDecision['note'];
  require?: CardRequire;
}

/** What a card lacks of a requirement, in words, or null. */
export function requireProblem(req: CardRequire | undefined, card: ComposedCard, action: ProposedAction | undefined): string | null {
  if (!req) return null;
  const missing: string[] = [];
  if (req.plan && !card.plan) missing.push('a plan digest');
  if (req.expires && !card.expires) missing.push('an expiry');
  if (req.evidence) {
    const items = card.blocks.reduce((n, b) => n + (b.type === 'evidence' ? b.items.length : 0), 0) + (action?.evidence?.length ?? 0);
    if (items < req.evidence) missing.push(`${req.evidence} evidence item${req.evidence === 1 ? '' : 's'} (it has ${items})`);
  }
  for (const [type, n] of Object.entries(req.blocks ?? {})) {
    const has = card.blocks.filter((b) => b.type === type).length;
    if (has < n!) missing.push(`${n} ${type} block${n === 1 ? '' : 's'} (it has ${has})`);
  }
  return missing.length > 0 ? `It needs ${missing.join(', ')}.` : null;
}

const decisionId = (stage: string): string => `to:${stage}`;

/**
 * The decisions a composed card offers over the gate's open ways, and the proposals it shows only as recommendations. A
 * way that approves is offered only when the stage proposed its operation, the card is complete and the operation's
 * minima are met; a way that does not approve is always offered (so a card can always be sent back or declined). Every
 * control carries its way's own `when`, never the stage's words, so no proposal can make one button look like another;
 * the stage's label and rationale show among the proposals, naming the button. A proposal no open way authorizes is a
 * recommendation with no control. Routing, role and note rule are always the way's.
 */
export function composedDecisions(open: readonly AuthorizedWay[], card: ComposedCard | null, complete: boolean): { decisions: CardDecision[]; recommended: Recommendation[] } {
  const actions = card?.actions ?? [];
  const recommended: Recommendation[] = [];
  const chosen: { way: AuthorizedWay; label: string }[] = [];
  for (const action of actions) {
    const way = open.find((w) => w.operation === action.operation);
    if (!way) {
      recommended.push({ label: action.label, rationale: action.rationale, why: `This workflow does not authorize "${action.operation}" here.` });
      continue;
    }
    if (way.role === 'approve') {
      const short = !complete || !card ? 'The card is incomplete.' : requireProblem(way.require, card, action);
      if (short) {
        recommended.push({ label: action.label, rationale: action.rationale, why: `Not offered: ${short}` });
        continue;
      }
    }
    chosen.push({ way, label: way.when || way.stage });
  }
  for (const way of open) if (way.role !== 'approve' && !chosen.some((c) => c.way.stage === way.stage)) chosen.push({ way, label: way.when || way.stage });
  const decisions = chosen.map(({ way, label }, i) => ({ id: decisionId(way.stage), label, role: way.role, note: way.note, ...(i === 0 ? { primary: true as const } : {}) }));
  return { decisions, recommended };
}

/**
 * Every block a composed card draws, in order: the stage's own, then what Kestrel shows of its proposals (the offered ones
 * with their rationale, the evidence each carries, and the recommendations with why they are not offered). All are the
 * native blocks of wire version 1, so every client that draws a card draws these.
 */
export function composedBlocks(card: ComposedCard, offered: ReadonlyMap<string, string>, recommended: readonly Recommendation[]): CardBlock[] {
  const actions = card.actions ?? [];
  // Each offered proposal names the workflow's button that carries it out. A Map, so an operation id an agent chose
  // ("constructor", "toString") can never match something a plain object inherits.
  const proposed = actions.flatMap((a) => {
    const caption = offered.get(a.operation);
    return caption === undefined ? [] : [{ label: a.label, detail: `${a.rationale} (Button: "${caption}")` }];
  });
  return [
    ...card.blocks,
    ...(proposed.length > 0 ? [{ type: 'scope' as const, title: PROPOSED_TITLE, items: proposed }] : []),
    ...actions.filter((a) => a.evidence).map((a) => ({ type: 'evidence' as const, title: a.label, items: a.evidence! })),
    ...(recommended.length > 0 ? [{ type: 'scope' as const, title: RECOMMENDED_TITLE, items: recommended.map((r) => ({ label: r.label, detail: r.why ? `${r.rationale} (${r.why})` : r.rationale })) }] : []),
  ];
}
