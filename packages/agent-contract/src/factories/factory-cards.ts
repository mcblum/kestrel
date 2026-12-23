// Factory Cards (docs/designs/factory-cards.md): declarative report and decision cards a factory defines for its
// workflows. A template is a closed layout of native blocks and the slots a stage fills; nothing in it runs. This module
// is the one place a template is read (`parseTemplate`), a stage's data is checked against it (`checkCardData`), and
// the blocks a card draws are resolved (`resolveCard`). Every refusal names its place. The card's wire payload is built
// here too (`cardPayloadOf`), for the window and a phone alike. Pure and browser-safe.
import { holdsKey } from '../projects/project-material-record.ts';
import { digestOf } from '../core/sha256.ts';

// ---- bounds (changed only with the doc) ---------------------------------------------------------------------------------

export const CARD_TEMPLATES_MAX = 24;
export const CARD_SLOTS_MAX = 24;
export const CARD_BLOCKS_MAX = 40;
export const CARD_TITLE_MAX = 120;
export const CARD_SUMMARY_MAX = 300;
export const CARD_LABEL_MAX = 80;
export const CARD_STRING_MAX = 4_000;
export const CARD_VALUE_MAX = 200;
export const CARD_COLUMNS_MAX = 12;
export const CARD_ROWS_MAX = 200;
export const CARD_LIST_MAX = 200;
export const CARD_METRICS_MAX = 24;
export const CARD_EVIDENCE_MAX = 40;
export const CARD_DIFF_FILES_MAX = 20;
export const CARD_DIFF_LINES_MAX = 400;
export const CARD_CHART_BARS_MAX = 24;
export const CARD_RISK_TEXT_MAX = 1_000;
/** A stage's card data as JSON. */
export const CARD_DATA_MAX = 128 * 1024;
/** A card's whole payload as JSON, which no client is ever sent more than. */
export const CARD_PAYLOAD_MAX = 256 * 1024;
/**
 * A card's drawn blocks as JSON. A template may draw one slot in several blocks, so data within `CARD_DATA_MAX` can draw
 * more than that; data that would draw past this is refused when reported, so a card is never cut short after the fact.
 * The rest of the payload (title, decisions, a form of at most `FORM_FIELDS_MAX` bounded fields) fits in what is left.
 */
export const CARD_DRAWN_MAX = 192 * 1024;
export const CARD_NOTE_MAX = 2_000;
export const CARD_EXPIRES_MINUTES_MAX = 7 * 24 * 60;
/** The wire version of a card's payload (`v`). */
export const CARD_WIRE_VERSION = 1;
/** The suggestion kind a card is raised as. */
export const CARD_KIND = 'factory-card';

export const SLOT_KINDS = ['text', 'value', 'digest', 'time', 'number', 'list', 'metrics', 'table', 'risk', 'evidence', 'diff', 'chart'] as const;
export type SlotKind = (typeof SLOT_KINDS)[number];
export const BLOCK_TYPES = ['heading', 'text', 'fact', 'scope', 'metrics', 'table', 'risk', 'evidence', 'diff', 'chart'] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];
/** What a phone draws; a card with any other block (or a form) is answered at the desk. */
export const PHONE_CARD_BLOCKS: readonly BlockType[] = ['heading', 'text', 'fact', 'scope', 'metrics', 'table', 'risk', 'evidence'];
export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];
export const DECISION_ROLES = ['approve', 'revise', 'decline'] as const;
export type DecisionRole = (typeof DECISION_ROLES)[number];
export const NOTE_RULES = ['none', 'optional', 'required'] as const;
export type NoteRule = (typeof NOTE_RULES)[number];

/** Which block types read which slot kinds. */
const READS: Record<BlockType, readonly SlotKind[]> = {
  heading: ['text', 'value'],
  text: ['text', 'value'],
  fact: ['value', 'digest', 'time', 'number'],
  scope: ['list'],
  metrics: ['metrics'],
  table: ['table'],
  risk: ['risk'],
  evidence: ['evidence'],
  diff: ['diff'],
  chart: ['chart'],
};

// ---- shapes -------------------------------------------------------------------------------------------------------------

export interface CardSlot {
  kind: SlotKind;
  label: string;
  required?: true;
  /** text: longest; number: highest. */
  max?: number;
  /** number: lowest. */
  min?: number;
  /** list, metrics, evidence: most items; table: most rows. */
  maxItems?: number;
  /** table: its columns, fixed by the template. */
  columns?: string[];
  /** chart: its unit, fixed by the template. */
  unit?: string;
}

export interface ScopeItem { label: string; detail?: string }
export interface MetricItem { label: string; value: string; detail?: string }
export interface EvidenceItem { label: string; text: string; source?: string }
export interface DiffFile { path: string; patch: string }
export interface ChartBar { label: string; value: number }
export interface RiskValue { level: RiskLevel; text: string }

/** A block as the template writes it: static words, or `from` one slot. */
export interface BlockDef {
  type: BlockType;
  from?: string;
  title?: string;
  text?: string;
  label?: string;
  level?: RiskLevel;
  items?: (ScopeItem | MetricItem | EvidenceItem)[];
  columns?: string[];
  rows?: string[][];
}

export interface CardTemplate {
  title: string;
  summary?: string;
  slots: Record<string, CardSlot>;
  blocks: BlockDef[];
  /** The slot (kind digest) that is this card's plan reference. */
  plan?: string;
  /** The slot (kind time) that says when what it shows stops holding. */
  expires?: string;
}

export type SlotValue = string | number | ScopeItem[] | MetricItem[] | EvidenceItem[] | string[][] | RiskValue | { files: DiffFile[] } | ChartBar[];
export type CardData = Record<string, SlotValue>;

/** A block as a card draws it: plain data, no slot reference. */
export type CardBlock =
  | { type: 'heading'; text: string }
  | { type: 'text'; text: string }
  | { type: 'fact'; label: string; text: string }
  | { type: 'scope'; title?: string; items: ScopeItem[] }
  | { type: 'metrics'; title?: string; items: MetricItem[] }
  | { type: 'table'; title?: string; columns: string[]; rows: string[][] }
  | { type: 'risk'; level: RiskLevel; text: string }
  | { type: 'evidence'; title?: string; items: EvidenceItem[] }
  | { type: 'diff'; files: DiffFile[] }
  | { type: 'chart'; title?: string; unit?: string; bars: ChartBar[] };

/** A decision as the gate's way defines it. */
export interface WayDecision {
  role: DecisionRole;
  note: NoteRule;
}

/** A decision as a card offers it. */
export interface CardDecision {
  id: string;
  label: string;
  role: DecisionRole;
  note: NoteRule;
  primary?: true;
}

type Read<T> = { ok: true; value: T } | { ok: false; problem: string; path: string };

class CardProblem extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.path = path;
  }
}
const fail = (path: string, what: string): never => {
  throw new CardProblem(path, what);
};
const attempt = <T>(read: () => T): Read<T> => {
  try {
    return { ok: true, value: read() };
  } catch (error) {
    if (error instanceof CardProblem) return { ok: false, problem: error.message, path: error.path };
    throw error;
  }
};

const ID = /^[A-Za-z][\w-]{0,39}$/;
export const isCardId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Text as every client draws it: line breaks made one kind, and control characters (but line break and tab) and the
 * bidirectional overrides and isolates taken out, as the phone does, so the desk and a phone show the same words.
 */
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
export const plainText = (text: string): string => text.replace(/\r\n?/g, '\n').replace(CONTROLS, '');

function str(value: unknown, path: string, max: number, required = true): string {
  if (value === undefined || value === null) {
    if (required) fail(path, 'it is missing.');
    return '';
  }
  if (typeof value !== 'string') fail(path, 'write it as text.');
  const text = plainText(value as string);
  if (required && text.trim().length === 0) fail(path, 'it is empty.');
  if (text.length > max) fail(path, `at most ${max} characters (it has ${text.length}).`);
  if (holdsKey(text)) fail(path, 'it looks like it holds a secret (a key or a token). A card never shows one: name where it is kept instead.');
  return text;
}
const optStr = (value: unknown, path: string, max: number): string | undefined => {
  if (value === undefined || value === null) return undefined;
  const text = str(value, path, max, false);
  return text.length > 0 ? text : undefined;
};
function list(value: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(value)) fail(path, 'write it as a list.');
  if ((value as unknown[]).length > max) fail(path, `at most ${max} (it has ${(value as unknown[]).length}).`);
  return value as unknown[];
}
function whole(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) fail(path, `a whole number from ${min} to ${max}.`);
  return value as number;
}
function onlyKeys(value: Record<string, unknown>, path: string, allowed: readonly string[]): void {
  const extra = Object.keys(value).find((k) => !allowed.includes(k));
  if (extra) fail(`${path}.${extra}`, `a card does not take "${extra}" here. It takes: ${allowed.join(', ')}.`);
}

// ---- items, shared by a template's static blocks and a stage's data -------------------------------------------------

const scopeItems = (value: unknown, path: string, max: number): ScopeItem[] =>
  list(value, path, max).map((raw, i) => {
    const at = `${path}[${i}]`;
    if (!obj(raw)) return fail(at, 'write it as { "label", "detail" }.');
    onlyKeys(raw, at, ['label', 'detail']);
    const detail = optStr(raw.detail, `${at}.detail`, CARD_STRING_MAX);
    return { label: str(raw.label, `${at}.label`, CARD_STRING_MAX), ...(detail ? { detail } : {}) };
  });
const metricItems = (value: unknown, path: string, max: number): MetricItem[] =>
  list(value, path, max).map((raw, i) => {
    const at = `${path}[${i}]`;
    if (!obj(raw)) return fail(at, 'write it as { "label", "value", "detail" }.');
    onlyKeys(raw, at, ['label', 'value', 'detail']);
    const detail = optStr(raw.detail, `${at}.detail`, CARD_STRING_MAX);
    return { label: str(raw.label, `${at}.label`, CARD_LABEL_MAX), value: str(raw.value, `${at}.value`, CARD_VALUE_MAX), ...(detail ? { detail } : {}) };
  });
const evidenceItems = (value: unknown, path: string, max: number): EvidenceItem[] =>
  list(value, path, max).map((raw, i) => {
    const at = `${path}[${i}]`;
    if (!obj(raw)) return fail(at, 'write it as { "label", "text", "source" }.');
    onlyKeys(raw, at, ['label', 'text', 'source']);
    const source = optStr(raw.source, `${at}.source`, CARD_VALUE_MAX);
    return { label: str(raw.label, `${at}.label`, CARD_LABEL_MAX), text: str(raw.text, `${at}.text`, CARD_STRING_MAX), ...(source ? { source } : {}) };
  });
function rows(value: unknown, path: string, max: number, columns: number): string[][] {
  return list(value, path, max).map((row, i) => {
    const cells = list(row, `${path}[${i}]`, columns);
    if (cells.length !== columns) fail(`${path}[${i}]`, `a row has one cell per column (${columns}); it has ${cells.length}.`);
    return cells.map((c, j) => str(typeof c === 'number' ? String(c) : c, `${path}[${i}][${j}]`, CARD_STRING_MAX, false));
  });
}
function columnsOf(value: unknown, path: string): string[] {
  const cols = list(value, path, CARD_COLUMNS_MAX).map((c, i) => str(c, `${path}[${i}]`, CARD_LABEL_MAX));
  if (cols.length === 0) fail(path, 'a table has at least one column.');
  return cols;
}
function riskOf(value: unknown, path: string): RiskValue {
  if (!obj(value)) return fail(path, 'write it as { "level", "text" }.');
  onlyKeys(value, path, ['level', 'text']);
  if (!(RISK_LEVELS as readonly unknown[]).includes(value.level)) fail(`${path}.level`, `one of ${RISK_LEVELS.join(', ')}.`);
  return { level: value.level as RiskLevel, text: str(value.text, `${path}.text`, CARD_RISK_TEXT_MAX) };
}
function diffOf(value: unknown, path: string): { files: DiffFile[] } {
  if (!obj(value)) return fail(path, 'write it as { "files": [{ "path", "patch" }] }.');
  onlyKeys(value, path, ['files']);
  const files = list(value.files, `${path}.files`, CARD_DIFF_FILES_MAX).map((raw, i) => {
    const at = `${path}.files[${i}]`;
    if (!obj(raw)) return fail(at, 'write it as { "path", "patch" }.');
    onlyKeys(raw, at, ['path', 'patch']);
    const patch = str(raw.patch, `${at}.patch`, CARD_STRING_MAX * 8);
    const lines = patch.split('\n').length;
    if (lines > CARD_DIFF_LINES_MAX) fail(`${at}.patch`, `at most ${CARD_DIFF_LINES_MAX} lines (it has ${lines}).`);
    return { path: str(raw.path, `${at}.path`, CARD_VALUE_MAX), patch };
  });
  return { files };
}
const chartOf = (value: unknown, path: string, max: number): ChartBar[] =>
  list(value, path, max).map((raw, i) => {
    const at = `${path}[${i}]`;
    if (!obj(raw)) return fail(at, 'write it as { "label", "value" }.');
    onlyKeys(raw, at, ['label', 'value']);
    if (typeof raw.value !== 'number' || !Number.isFinite(raw.value)) fail(`${at}.value`, 'a finite number.');
    return { label: str(raw.label, `${at}.label`, CARD_LABEL_MAX), value: raw.value as number };
  });

const DIGEST = /^sha256:[0-9a-f]{64}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

// ---- templates ----------------------------------------------------------------------------------------------------------

const SLOT_KEYS = ['kind', 'label', 'required', 'max', 'min', 'maxItems', 'columns', 'unit'];
const ITEM_DEFAULTS: Partial<Record<SlotKind, number>> = { list: CARD_LIST_MAX, metrics: CARD_METRICS_MAX, evidence: CARD_EVIDENCE_MAX, table: CARD_ROWS_MAX, chart: CARD_CHART_BARS_MAX };

function readSlot(value: unknown, path: string): CardSlot {
  if (!obj(value)) return fail(path, 'write it as { "kind", "label" }.');
  onlyKeys(value, path, SLOT_KEYS);
  if (!(SLOT_KINDS as readonly unknown[]).includes(value.kind)) fail(`${path}.kind`, `one of ${SLOT_KINDS.join(', ')}.`);
  const kind = value.kind as SlotKind;
  const slot: CardSlot = { kind, label: str(value.label, `${path}.label`, CARD_LABEL_MAX) };
  if (value.required !== undefined && typeof value.required !== 'boolean') fail(`${path}.required`, 'true or false.');
  if (value.required === true) slot.required = true;
  const only = (key: string, kinds: readonly SlotKind[]) => {
    if (value[key] !== undefined && !kinds.includes(kind)) fail(`${path}.${key}`, `only a ${kinds.join(' or ')} slot takes "${key}".`);
  };
  only('max', ['text', 'number']);
  only('min', ['number']);
  only('maxItems', ['list', 'metrics', 'evidence', 'table', 'chart']);
  only('columns', ['table']);
  only('unit', ['chart']);
  if (kind === 'text' && value.max !== undefined) slot.max = whole(value.max, `${path}.max`, 1, CARD_STRING_MAX);
  if (kind === 'number') {
    for (const key of ['min', 'max'] as const) {
      if (value[key] === undefined) continue;
      if (typeof value[key] !== 'number' || !Number.isFinite(value[key])) fail(`${path}.${key}`, 'a finite number.');
      slot[key] = value[key] as number;
    }
    if (slot.min !== undefined && slot.max !== undefined && slot.min > slot.max) fail(`${path}.min`, 'it is above max.');
  }
  const itemsMax = ITEM_DEFAULTS[kind];
  if (itemsMax !== undefined && value.maxItems !== undefined) slot.maxItems = whole(value.maxItems, `${path}.maxItems`, 1, itemsMax);
  if (kind === 'table') {
    if (value.columns === undefined) fail(`${path}.columns`, 'a table slot names its columns.');
    slot.columns = columnsOf(value.columns, `${path}.columns`);
  }
  if (kind === 'chart' && value.unit !== undefined) slot.unit = str(value.unit, `${path}.unit`, 20);
  return slot;
}

const BLOCK_KEYS = ['type', 'from', 'title', 'text', 'label', 'level', 'items', 'columns', 'rows'];

function readBlock(value: unknown, path: string, slots: Record<string, CardSlot>): BlockDef {
  if (!obj(value)) return fail(path, 'write it as { "type", … }.');
  onlyKeys(value, path, BLOCK_KEYS);
  if (!(BLOCK_TYPES as readonly unknown[]).includes(value.type)) fail(`${path}.type`, `one of ${BLOCK_TYPES.join(', ')}.`);
  const type = value.type as BlockType;
  const title = optStr(value.title, `${path}.title`, CARD_LABEL_MAX);
  const titled = title && (type === 'scope' || type === 'metrics' || type === 'table' || type === 'evidence' || type === 'chart') ? { title } : {};
  if (title && !('title' in titled)) fail(`${path}.title`, `a ${type} block has no title.`);
  if (value.from !== undefined) {
    const from = str(value.from, `${path}.from`, 40);
    const slot = slots[from];
    if (!slot) return fail(`${path}.from`, `there is no slot "${from}". The slots are: ${Object.keys(slots).join(', ') || 'none'}.`);
    if (!READS[type].includes(slot.kind)) fail(`${path}.from`, `a ${type} block reads a ${READS[type].join(' or ')} slot; "${from}" is ${slot.kind}.`);
    const statics = ['text', 'level', 'items', 'columns', 'rows'].filter((k) => value[k] !== undefined);
    if (statics.length > 0) fail(`${path}.${statics[0]}`, 'a block that reads a slot takes its content from the slot only.');
    const label = type === 'fact' ? { label: str(value.label ?? slot.label, `${path}.label`, CARD_LABEL_MAX) } : {};
    if (type !== 'fact' && value.label !== undefined) fail(`${path}.label`, 'only a fact block has a label.');
    return { type, from, ...titled, ...label };
  }
  switch (type) {
    case 'heading':
    case 'text':
      return { type, text: str(value.text, `${path}.text`, type === 'heading' ? CARD_LABEL_MAX * 2 : CARD_STRING_MAX) };
    case 'fact':
      return { type, label: str(value.label, `${path}.label`, CARD_LABEL_MAX), text: str(value.text, `${path}.text`, CARD_VALUE_MAX) };
    case 'scope':
      return { type, ...titled, items: scopeItems(value.items, `${path}.items`, CARD_LIST_MAX) };
    case 'metrics':
      return { type, ...titled, items: metricItems(value.items, `${path}.items`, CARD_METRICS_MAX) };
    case 'evidence':
      return { type, ...titled, items: evidenceItems(value.items, `${path}.items`, CARD_EVIDENCE_MAX) };
    case 'table': {
      const columns = columnsOf(value.columns, `${path}.columns`);
      return { type, ...titled, columns, rows: rows(value.rows ?? [], `${path}.rows`, CARD_ROWS_MAX, columns.length) };
    }
    case 'risk': {
      const risk = riskOf({ level: value.level, text: value.text }, path);
      return { type, level: risk.level, text: risk.text };
    }
    case 'diff':
    case 'chart':
      return fail(`${path}.from`, `a ${type} block shows a stage's data: name its slot with "from".`);
  }
}

function readTemplateBody(value: unknown, path: string): CardTemplate {
  if (!obj(value)) return fail(path, 'write the template as { "title", "slots", "blocks" }.');
  onlyKeys(value, path, ['title', 'summary', 'slots', 'blocks', 'plan', 'expires']);
  const title = str(value.title, `${path}.title`, CARD_TITLE_MAX);
  const summary = optStr(value.summary, `${path}.summary`, CARD_SUMMARY_MAX);
  const rawSlots = value.slots ?? {};
  if (!obj(rawSlots)) return fail(`${path}.slots`, 'write the slots as an object, each id with its slot.');
  const ids = Object.keys(rawSlots);
  if (ids.length > CARD_SLOTS_MAX) fail(`${path}.slots`, `at most ${CARD_SLOTS_MAX} slots (it has ${ids.length}).`);
  const slots: Record<string, CardSlot> = {};
  for (const id of ids) {
    if (!ID.test(id)) fail(`${path}.slots.${id}`, 'a slot id is a letter, then up to 39 letters, digits, - or _.');
    slots[id] = readSlot(rawSlots[id], `${path}.slots.${id}`);
  }
  const blocks = list(value.blocks, `${path}.blocks`, CARD_BLOCKS_MAX).map((b, i) => readBlock(b, `${path}.blocks[${i}]`, slots));
  if (blocks.length === 0) fail(`${path}.blocks`, 'a card shows at least one block.');
  const named = (key: 'plan' | 'expires', kind: SlotKind): string | undefined => {
    if (value[key] === undefined || value[key] === null) return undefined;
    const id = str(value[key], `${path}.${key}`, 40);
    if (slots[id]?.kind !== kind) fail(`${path}.${key}`, `name a slot of kind ${kind}.`);
    return id;
  };
  const plan = named('plan', 'digest');
  const expires = named('expires', 'time');
  return { title, ...(summary ? { summary } : {}), slots, blocks, ...(plan ? { plan } : {}), ...(expires ? { expires } : {}) };
}

/** A template read and checked, or the problem naming its place. */
export function parseTemplate(value: unknown, path = 'template'): Read<CardTemplate> {
  return attempt(() => readTemplate(value, path));
}

/** A template's own size bound, as JSON: what a factory's library holds and a workflow copies. */
export const CARD_TEMPLATE_SIZE_MAX = 64 * 1024;

function readTemplate(value: unknown, path: string): CardTemplate {
  let size = 0;
  try {
    size = JSON.stringify(value)?.length ?? 0;
  } catch {
    fail(path, 'a template is plain JSON.');
  }
  if (size > CARD_TEMPLATE_SIZE_MAX) fail(path, `a template is at most ${CARD_TEMPLATE_SIZE_MAX} characters as JSON (this one is ${size}).`);
  return readTemplateBody(value, path);
}

/** A set of templates (a workflow's `cards`, a factory's library), each id checked. */
export function parseTemplates(value: unknown, path = 'cards'): Read<Record<string, CardTemplate>> {
  return attempt(() => {
    if (!obj(value)) return fail(path, 'write the card templates as an object, each id with its template.');
    const ids = Object.keys(value);
    if (ids.length > CARD_TEMPLATES_MAX) fail(path, `at most ${CARD_TEMPLATES_MAX} card templates (it has ${ids.length}).`);
    const out: Record<string, CardTemplate> = {};
    for (const id of ids) {
      if (!ID.test(id)) fail(`${path}.${id}`, 'a template id is a letter, then up to 39 letters, digits, - or _.');
      out[id] = readTemplate(value[id], `${path}.${id}`);
    }
    return out;
  });
}

/** A template's digest: what a snapshot names the version it drew by. */
export const templateDigest = (template: CardTemplate): string => digestOf(template);

// ---- a stage's data ------------------------------------------------------------------------------------------------------

function readValue(slot: CardSlot, value: unknown, path: string): SlotValue {
  switch (slot.kind) {
    case 'text':
      return str(value, path, slot.max ?? CARD_STRING_MAX);
    case 'value':
      return str(value, path, CARD_VALUE_MAX);
    case 'digest': {
      const text = str(value, path, 80);
      if (!DIGEST.test(text)) fail(path, 'write it as "sha256:" followed by 64 lowercase hex characters.');
      return text;
    }
    case 'time': {
      const text = str(value, path, 40);
      if (!ISO_TIME.test(text) || Number.isNaN(Date.parse(text))) fail(path, 'write it as an ISO 8601 date and time with its zone, like 2026-12-15T18:00:00Z.');
      return text;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail(path, 'a finite number.');
      if (slot.min !== undefined && value < slot.min) fail(path, `at least ${slot.min}.`);
      if (slot.max !== undefined && value > slot.max) fail(path, `at most ${slot.max}.`);
      return value;
    }
    case 'list':
      return scopeItems(value, path, slot.maxItems ?? CARD_LIST_MAX);
    case 'metrics':
      return metricItems(value, path, slot.maxItems ?? CARD_METRICS_MAX);
    case 'evidence':
      return evidenceItems(value, path, slot.maxItems ?? CARD_EVIDENCE_MAX);
    case 'table':
      return rows(value, path, slot.maxItems ?? CARD_ROWS_MAX, slot.columns!.length);
    case 'risk':
      return riskOf(value, path);
    case 'diff':
      return diffOf(value, path);
    case 'chart':
      return chartOf(value, path, slot.maxItems ?? CARD_CHART_BARS_MAX);
  }
}

/**
 * A stage's card data checked against its template: an unknown slot, a wrong kind, a missing required slot, a value over
 * its bound, a key shape or data over `CARD_DATA_MAX` is refused naming the place. Nothing is ever cut short.
 */
export function checkCardData(template: CardTemplate, value: unknown, path = 'card'): Read<CardData> {
  return attempt(() => {
    if (!obj(value)) return fail(path, `give the card's data as an object, each slot's id with its value. The slots are: ${slotList(template)}.`);
    const size = JSON.stringify(value).length;
    if (size > CARD_DATA_MAX) fail(path, `at most ${CARD_DATA_MAX} characters as JSON (it has ${size}). Report less; a card is never cut short.`);
    const unknown = Object.keys(value).find((k) => !(k in template.slots));
    if (unknown) fail(`${path}.${unknown}`, `there is no slot "${unknown}". The slots are: ${slotList(template)}.`);
    const data: CardData = {};
    for (const [id, slot] of Object.entries(template.slots)) {
      const given = value[id];
      if (given === undefined || given === null) {
        if (slot.required) fail(`${path}.${id}`, `"${slot.label}" is required.`);
        continue;
      }
      data[id] = readValue(slot, given, `${path}.${id}`);
    }
    const drawn = JSON.stringify(blocksOf(template, data)).length;
    if (drawn > CARD_DRAWN_MAX) fail(path, `the card would draw ${drawn} characters, more than ${CARD_DRAWN_MAX} (its template shows some slots more than once). Report less; a card is never cut short.`);
    return data;
  });
}

const slotList = (t: CardTemplate): string => Object.entries(t.slots).map(([id, s]) => `${id} (${s.kind}${s.required ? ', required' : ''})`).join(', ') || 'none';

/** What a stage is told its card must carry: one line per slot, for its opening. */
export function cardSlotsText(template: CardTemplate): string[] {
  return Object.entries(template.slots).map(([id, s]) => {
    const shape = s.kind === 'table' ? `rows of ${s.columns!.length} strings: ${s.columns!.join(' | ')}` : SHAPE_WORDS[s.kind];
    return `- "${id}" (${s.label})${s.required ? ', required' : ''}: ${shape}`;
  });
}
const SHAPE_WORDS: Record<SlotKind, string> = {
  text: 'plain text',
  value: 'a short string',
  digest: '"sha256:" and 64 lowercase hex characters',
  time: 'an ISO 8601 date-time with zone',
  number: 'a number',
  list: '[{ label, detail? }]',
  metrics: '[{ label, value (a preformatted string), detail? }]',
  table: 'rows',
  risk: '{ level: low|medium|high|critical, text }',
  evidence: '[{ label, text, source? }] (source is plain text, never a link)',
  diff: '{ files: [{ path, patch }] } (unified patch text)',
  chart: '[{ label, value (a number) }]',
};

/** The digest of a stage's checked data: what an approval holds for. */
export const dataDigest = (data: CardData): string => digestOf(data);

// ---- resolving a card ---------------------------------------------------------------------------------------------------

export interface ResolvedCard {
  blocks: CardBlock[];
  complete: boolean;
  /** Why it is not complete, in words. */
  incomplete?: string;
  plan: string | null;
  /** When what it shows stops holding (the data's `expires` slot), ms; null when it does not say. */
  expiresAt: number | null;
}

function blockOf(def: BlockDef, slot: CardSlot | undefined, value: SlotValue): CardBlock | null {
  const titled = def.title ? { title: def.title } : {};
  switch (def.type) {
    case 'heading':
    case 'text':
      return { type: def.type, text: String(value) };
    case 'fact':
      return { type: 'fact', label: def.label ?? slot?.label ?? '', text: String(value) };
    case 'scope':
      return { type: 'scope', ...titled, items: value as ScopeItem[] };
    case 'metrics':
      return { type: 'metrics', ...titled, items: value as MetricItem[] };
    case 'evidence':
      return { type: 'evidence', ...titled, items: value as EvidenceItem[] };
    case 'table':
      return { type: 'table', ...titled, columns: slot?.columns ?? [], rows: value as string[][] };
    case 'risk':
      return { type: 'risk', ...(value as RiskValue) };
    case 'diff':
      return { type: 'diff', files: (value as { files: DiffFile[] }).files };
    case 'chart':
      return { type: 'chart', ...titled, ...(slot?.unit ? { unit: slot.unit } : {}), bars: value as ChartBar[] };
  }
}

function staticBlock(def: BlockDef): CardBlock {
  const titled = def.title ? { title: def.title } : {};
  switch (def.type) {
    case 'heading':
    case 'text':
      return { type: def.type, text: def.text ?? '' };
    case 'fact':
      return { type: 'fact', label: def.label ?? '', text: def.text ?? '' };
    case 'scope':
      return { type: 'scope', ...titled, items: (def.items ?? []) as ScopeItem[] };
    case 'metrics':
      return { type: 'metrics', ...titled, items: (def.items ?? []) as MetricItem[] };
    case 'evidence':
      return { type: 'evidence', ...titled, items: (def.items ?? []) as EvidenceItem[] };
    case 'table':
      return { type: 'table', ...titled, columns: def.columns ?? [], rows: def.rows ?? [] };
    case 'risk':
      return { type: 'risk', level: def.level ?? 'low', text: def.text ?? '' };
    default:
      return { type: 'text', text: '' };
  }
}

/**
 * The blocks a card draws from its template and a stage's data (null: none was reported). Data is checked again here, so
 * a card is complete only when it holds everything its template requires; a block whose optional slot is empty is left
 * out. Never truncates.
 */
/** The blocks a template draws of data already checked against it. */
function blocksOf(template: CardTemplate, values: CardData): CardBlock[] {
  const blocks: CardBlock[] = [];
  for (const def of template.blocks) {
    if (!def.from) {
      blocks.push(staticBlock(def));
      continue;
    }
    const value = values[def.from];
    if (value === undefined) continue;
    const block = blockOf(def, template.slots[def.from], value);
    if (block) blocks.push(block);
  }
  return blocks;
}

export function resolveCard(template: CardTemplate, data: unknown): ResolvedCard {
  const checked = data === null || data === undefined ? null : checkCardData(template, data);
  const values: CardData = checked?.ok ? checked.value : {};
  const blocks = blocksOf(template, values);
  const plan = template.plan && typeof values[template.plan] === 'string' ? (values[template.plan] as string) : null;
  const expiresText = template.expires ? values[template.expires] : undefined;
  const expiresAt = typeof expiresText === 'string' ? Date.parse(expiresText) : null;
  const incomplete = checked === null ? 'The stage it shows reported no card data.' : !checked.ok ? `The stage's card data does not check: ${checked.problem}` : null;
  return { blocks, complete: incomplete === null, ...(incomplete ? { incomplete } : {}), plan, expiresAt: expiresAt !== null && Number.isFinite(expiresAt) ? expiresAt : null };
}

/** Why a phone must not answer a card (a block or a form it does not draw), or null. */
export function cardAtDesk(blocks: readonly CardBlock[], hasForm: boolean): string | null {
  if (hasForm) return 'Answer it at the desk: it asks you to fill in a form a phone cannot show yet.';
  const other = blocks.find((b) => !PHONE_CARD_BLOCKS.includes(b.type));
  return other ? `Answer it at the desk: it shows a ${other.type} a phone cannot draw yet.` : null;
}

// ---- way decisions -------------------------------------------------------------------------------------------------------

/** A way's `decision` read from a definition. */
export function parseDecision(value: unknown, path: string): Read<WayDecision> {
  return attempt(() => {
    if (!obj(value)) return fail(path, 'write it as { "role": "approve" | "revise" | "decline", "note": "none" | "optional" | "required" }.');
    onlyKeys(value, path, ['role', 'note']);
    if (!(DECISION_ROLES as readonly unknown[]).includes(value.role)) fail(`${path}.role`, `one of ${DECISION_ROLES.join(', ')}.`);
    if (value.note !== undefined && !(NOTE_RULES as readonly unknown[]).includes(value.note)) fail(`${path}.note`, `one of ${NOTE_RULES.join(', ')}.`);
    const role = value.role as DecisionRole;
    return { role, note: (value.note as NoteRule | undefined) ?? (role === 'approve' ? 'none' : 'optional') };
  });
}

/** A note given with a decision, checked against its rule; the note kept, or the refusal. */
export function checkNote(rule: NoteRule, text: string | undefined, label: string): { ok: true; note: string | null } | { ok: false; problem: string } {
  const note = (text ?? '').trim();
  if (rule === 'required' && note.length === 0) return { ok: false, problem: `"${label}" needs a note: say why.` };
  if (rule === 'none' && note.length > 0) return { ok: false, problem: `"${label}" takes no note.` };
  if (note.length > CARD_NOTE_MAX) return { ok: false, problem: `A note is at most ${CARD_NOTE_MAX} characters (it has ${note.length}).` };
  if (holdsKey(note)) return { ok: false, problem: 'The note looks like it holds a secret (a key or a token). Leave it out.' };
  return { ok: true, note: note.length > 0 ? note : null };
}

// ---- drawn blocks given inline (a composed card, docs/designs/factory-cards.md section 8) -------------------------------

const DRAWN_KEYS: Record<BlockType, readonly string[]> = {
  heading: ['type', 'text'],
  text: ['type', 'text'],
  fact: ['type', 'label', 'text'],
  scope: ['type', 'title', 'items'],
  metrics: ['type', 'title', 'items'],
  table: ['type', 'title', 'columns', 'rows'],
  risk: ['type', 'level', 'text'],
  evidence: ['type', 'title', 'items'],
  diff: ['type', 'files'],
  chart: ['type', 'title', 'unit', 'bars'],
};

/**
 * One block as a card draws it, given whole by a stage (inert data in the wire's own shape, never a slot reference): its
 * type one of `allowed`, its keys only those its type has, every string plain text within the same bounds a template's
 * block and a slot's value have. Refused naming the place; never cut short.
 */
export function readDrawnBlock(value: unknown, path: string, allowed: readonly BlockType[]): CardBlock {
  if (!obj(value)) return fail(path, 'write it as { "type", … }.');
  if (!(BLOCK_TYPES as readonly unknown[]).includes(value.type)) fail(`${path}.type`, `one of ${allowed.join(', ')}.`);
  const type = value.type as BlockType;
  if (!allowed.includes(type)) fail(`${path}.type`, `this card does not take a ${type} block. It takes: ${allowed.join(', ')}.`);
  onlyKeys(value, path, DRAWN_KEYS[type]);
  const title = optStr(value.title, `${path}.title`, CARD_LABEL_MAX);
  const titled = title ? { title } : {};
  switch (type) {
    case 'heading':
    case 'text':
      return { type, text: str(value.text, `${path}.text`, type === 'heading' ? CARD_LABEL_MAX * 2 : CARD_STRING_MAX) };
    case 'fact':
      return { type, label: str(value.label, `${path}.label`, CARD_LABEL_MAX), text: str(value.text, `${path}.text`, CARD_VALUE_MAX) };
    case 'scope':
      return { type, ...titled, items: scopeItems(value.items, `${path}.items`, CARD_LIST_MAX) };
    case 'metrics':
      return { type, ...titled, items: metricItems(value.items, `${path}.items`, CARD_METRICS_MAX) };
    case 'evidence':
      return { type, ...titled, items: evidenceItems(value.items, `${path}.items`, CARD_EVIDENCE_MAX) };
    case 'table': {
      const columns = columnsOf(value.columns, `${path}.columns`);
      return { type, ...titled, columns, rows: rows(value.rows ?? [], `${path}.rows`, CARD_ROWS_MAX, columns.length) };
    }
    case 'risk':
      return { type, ...riskOf({ level: value.level, text: value.text }, path) };
    case 'diff':
      return { type, files: diffOf({ files: value.files }, path).files };
    case 'chart': {
      const unit = optStr(value.unit, `${path}.unit`, 20);
      return { type, ...titled, ...(unit ? { unit } : {}), bars: chartOf(value.bars, `${path}.bars`, CARD_CHART_BARS_MAX) };
    }
  }
}

/** The checks a composed card's own fields use, shared so every string follows one rule (factory-card-compose.ts). */
export const cardReads = {
  attempt,
  fail,
  obj,
  onlyKeys,
  list,
  text: str,
  optText: optStr,
  evidence: evidenceItems,
  isDigest: (v: string): boolean => DIGEST.test(v),
  isTime: (v: string): boolean => ISO_TIME.test(v) && !Number.isNaN(Date.parse(v)),
};
export type CardRead<T> = Read<T>;
