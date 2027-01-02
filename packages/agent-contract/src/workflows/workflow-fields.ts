// Fields (Factories design, section 15, "Options at start, conditions and gates that ask"): one small closed vocabulary
// for the options a workflow is started with and the forms its gates ask. A field has an id, a label, optional help and
// a kind: `choice` (one of a short list of named values), `choices` (several of them), `toggle`, `text` (bounded, one
// line or several) and `number` (with bounds); each may have a default and may be required. `parseForm` reads a list of
// them or says what is wrong with the place in the definition; `checkAnswers` checks what someone answered against them
// (unknown ids, wrong kinds and missing required ones refused, naming the field) and fills the defaults. Pure and
// browser-safe.
import { holdsKey } from '../projects/project-material-record.ts';

// ---- bounds (changed only with the doc) ---------------------------------------------------------------------------------

/** Fields in one form (a workflow's options, or one gate's). */
export const FORM_FIELDS_MAX = 12;
/** Named values of one `choice` or `choices` field. */
export const FIELD_VALUES_MAX = 10;
/** A field's label, a value's label and a value's id. */
export const FIELD_LABEL_MAX = 80;
export const FIELD_HELP_MAX = 300;
/** A `text` answer of several lines, at most (a field may set less with `max`). */
export const FIELD_TEXT_MAX = 2_000;
/** A `text` answer of one line, at most. */
export const FIELD_LINE_MAX = 200;
/** A `number` field's bounds may not reach past these. */
export const FIELD_NUMBER_LIMIT = 1_000_000_000;

export const FIELD_KINDS = ['choice', 'choices', 'toggle', 'text', 'number'] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export interface FieldValue {
  /** What the answer is kept as: any one line of text ("4.1"), only ever compared whole and never named in a reference. */
  id: string;
  label: string;
  /** One line under the value on a card (design/workflow-inputs): what choosing it does. */
  help?: string;
}

export type AnswerValue = string | string[] | boolean | number;
export type Answers = Record<string, AnswerValue>;

export interface Field {
  id: string;
  label: string;
  help?: string;
  kind: FieldKind;
  /** A `choice` or `choices` field's named values, in order. */
  values?: FieldValue[];
  /** A `text` field: several lines. */
  multiline?: true;
  /** A `text` field: its longest answer; a `number` field: its highest. */
  max?: number;
  /** A `number` field: its lowest. */
  min?: number;
  /** A `number` field: whole numbers only. */
  whole?: true;
  default?: AnswerValue;
  required?: true;
}

const FIELD_ID = /^[A-Za-z][\w-]{0,39}$/;
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export type FormRead = { ok: true; fields: Field[] } | { ok: false; problem: string };

class Problem extends Error {}
const fail = (where: string, what: string): never => {
  throw new Problem(`${where}: ${what}`);
};

function words(value: unknown, where: string, max: number, required: boolean): string {
  if (value !== undefined && value !== null && typeof value !== 'string') fail(where, 'write it as text.');
  const t = typeof value === 'string' ? value.trim() : '';
  if (required && !t) fail(where, 'it is missing.');
  if (t.length > max) fail(where, `at most ${max} characters (it has ${t.length}).`);
  if (holdsKey(t)) fail(where, 'it looks like it holds a secret (a key or a token). A workflow never holds one.');
  return t;
}

function readValues(raw: unknown, where: string): FieldValue[] {
  if (!Array.isArray(raw) || raw.length < 2) return fail(where, 'list at least two values to choose from, each { "id", "label" }.');
  if (raw.length > FIELD_VALUES_MAX) return fail(where, `at most ${FIELD_VALUES_MAX} values.`);
  const seen = new Set<string>();
  return raw.map((v, i) => {
    const at = `${where}[${i}]`;
    const given = obj(v) ? v.id : v;
    if (typeof given === 'number') return fail(`${at}.id`, 'write it as text, in quotes ("4.0"): a number loses its zeros.');
    const id = words(given, `${at}.id`, FIELD_LABEL_MAX, true);
    if (/\p{Cc}/u.test(id)) fail(`${at}.id`, 'one line of text.');
    if (seen.has(id)) fail(`${at}.id`, `"${id}" is listed twice.`);
    seen.add(id);
    const help = obj(v) ? words(v.help, `${at}.help`, FIELD_HELP_MAX, false) : '';
    return { id, label: words(obj(v) ? (v.label ?? id) : id, `${at}.label`, FIELD_LABEL_MAX, true), ...(help ? { help } : {}) };
  });
}

function numberIn(value: unknown, where: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > FIELD_NUMBER_LIMIT) return fail(where, `a number between -${FIELD_NUMBER_LIMIT} and ${FIELD_NUMBER_LIMIT}.`);
  return value;
}

function readField(raw: unknown, where: string): Field {
  if (!obj(raw)) return fail(where, 'write the field as { "id", "label", "kind" }.');
  if (typeof raw.id !== 'string' || !FIELD_ID.test(raw.id)) return fail(`${where}.id`, 'a field\'s id is a letter then up to 39 letters, digits, - or _.');
  const kind = raw.kind;
  if (!(FIELD_KINDS as readonly unknown[]).includes(kind)) return fail(`${where}.kind`, `one of ${FIELD_KINDS.join(', ')}.`);
  const field: Field = { id: raw.id, label: words(raw.label ?? raw.id, `${where}.label`, FIELD_LABEL_MAX, true), kind: kind as FieldKind };
  const help = words(raw.help, `${where}.help`, FIELD_HELP_MAX, false);
  if (help) field.help = help;
  if (kind === 'choice' || kind === 'choices') field.values = readValues(raw.values, `${where}.values`);
  else if (raw.values !== undefined) fail(`${where}.values`, 'only a choice or choices field has values.');
  if (kind === 'text') {
    if (raw.multiline !== undefined && typeof raw.multiline !== 'boolean') fail(`${where}.multiline`, 'write true or false.');
    if (raw.multiline === true) field.multiline = true;
    const ceiling = field.multiline ? FIELD_TEXT_MAX : FIELD_LINE_MAX;
    const max = numberIn(raw.max, `${where}.max`);
    if (max !== undefined && (!Number.isInteger(max) || max < 1 || max > ceiling)) fail(`${where}.max`, `a whole number from 1 to ${ceiling}.${field.multiline ? '' : ` For up to ${FIELD_TEXT_MAX} characters, set "multiline": true.`}`);
    field.max = max ?? ceiling;
  }
  if (kind === 'number') {
    const min = numberIn(raw.min, `${where}.min`);
    const max = numberIn(raw.max, `${where}.max`);
    if (min === undefined || max === undefined) fail(where, 'a number field says its bounds: "min" and "max".');
    if (min! > max!) fail(`${where}.min`, 'it is above "max".');
    field.min = min;
    field.max = max;
    if (raw.whole !== undefined && typeof raw.whole !== 'boolean') fail(`${where}.whole`, 'write true or false.');
    if (raw.whole === true) field.whole = true;
  }
  if (kind !== 'text' && kind !== 'number' && (raw.max !== undefined || raw.min !== undefined)) fail(where, 'only a text or number field has bounds.');
  if (raw.required !== undefined && typeof raw.required !== 'boolean') fail(`${where}.required`, 'write true or false.');
  if (raw.required === true) field.required = true;
  if (raw.default !== undefined && raw.default !== null) {
    const problem = valueProblem(field, raw.default);
    if (problem) fail(`${where}.default`, problem);
    field.default = cleanValue(field, raw.default);
  }
  return field;
}

/** A form read: its fields in order, or the problem with its place (`where` is the form's own, "options" or "stages.x.form"). */
export function parseForm(raw: unknown, where: string): FormRead {
  try {
    if (!Array.isArray(raw)) return fail(where, 'list the fields: [{ "id", "label", "kind" }, …].');
    if (raw.length === 0) return fail(where, 'a form has at least one field; leave it out when there is none.');
    if (raw.length > FORM_FIELDS_MAX) return fail(where, `at most ${FORM_FIELDS_MAX} fields (it has ${raw.length}).`);
    const seen = new Set<string>();
    const fields = raw.map((f, i) => {
      const field = readField(f, `${where}[${i}]`);
      if (seen.has(field.id)) fail(`${where}[${i}].id`, `"${field.id}" is the id of another field here.`);
      seen.add(field.id);
      return field;
    });
    return { ok: true, fields };
  } catch (error) {
    if (error instanceof Problem) return { ok: false, problem: error.message };
    throw error;
  }
}

// ---- answers ----------------------------------------------------------------------------------------------------------

/** Why a value cannot be this field's answer, in words naming nothing but the value; null when it can. */
export function valueProblem(field: Field, value: unknown): string | null {
  switch (field.kind) {
    case 'toggle':
      return typeof value === 'boolean' ? null : 'answer true or false.';
    case 'choice':
      return typeof value === 'string' && field.values!.some((v) => v.id === value) ? null : `one of ${field.values!.map((v) => `"${v.id}"`).join(', ')}.`;
    case 'choices':
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !field.values!.some((x) => x.id === v))) return `a list of some of ${field.values!.map((v) => `"${v.id}"`).join(', ')}.`;
      return new Set(value).size === value.length ? null : 'a value is listed twice.';
    case 'text': {
      if (typeof value !== 'string') return 'answer with text.';
      const t = value.trim();
      if (t.length > field.max!) return `at most ${field.max} characters (it has ${t.length}).`;
      if (!field.multiline && /[\r\n]/.test(t)) return 'one line.';
      return holdsKey(t) ? 'it looks like it holds a secret (a key or a token), which a run never keeps.' : null;
    }
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'answer with a number.';
      if (field.whole && !Number.isInteger(value)) return 'a whole number.';
      return value < field.min! || value > field.max! ? `a number from ${field.min} to ${field.max}.` : null;
  }
}

/** A value that passed `valueProblem`, as it is kept: text trimmed, choices in the field's order. */
function cleanValue(field: Field, value: unknown): AnswerValue {
  if (field.kind === 'text') return (value as string).trim();
  if (field.kind === 'choices') return field.values!.map((v) => v.id).filter((id) => (value as string[]).includes(id));
  return value as AnswerValue;
}

/** Whether a value counts as an answer: given, and not empty text or an empty list. */
export const isAnswered = (value: AnswerValue | undefined | null): boolean =>
  value !== undefined && value !== null && !(typeof value === 'string' && value.trim() === '') && !(Array.isArray(value) && value.length === 0);

/** What an answers object itself holds for an id: a field may be called "constructor", which every object inherits. */
export const givenFor = <T>(answers: Readonly<Record<string, T>> | undefined, id: string): T | undefined => (answers && Object.hasOwn(answers, id) ? answers[id] : undefined);

/** A field's answer when nobody gave one: its default, a toggle's false, or nothing. */
export const defaultOf = (field: Field): AnswerValue | undefined => field.default ?? (field.kind === 'toggle' ? false : undefined);

/** A field id as an answers object names it. */
const ANSWER_KEY_MAX = 40;
/**
 * The most a form's answers can take as JSON on the wire, in bytes: every field at its longest text answer (a `choices`
 * answer is shorter), each character at its widest (`\u0001`, six bytes; three-byte UTF-8 is narrower), with room for
 * the quotes and separators. A request that carries answers reads at least this much.
 */
export const ANSWERS_JSON_BYTES_MAX = FORM_FIELDS_MAX * (ANSWER_KEY_MAX + FIELD_TEXT_MAX + 8) * 6;
/** The longest note an answer with a form carries (a card's note is less; a design note, sent the same way, is this). */
const ANSWER_NOTE_ROOM = 4_000;
/**
 * How large a request that answers with a form may be, in bytes: its answers and its note at their bounds and at their
 * widest on the wire, and room for the rest (stage, button, revision). The general 64 KiB a request takes is less than a
 * valid form can need. Every route that takes such an answer reads up to this: a suggestion's answer (a Factory Card in
 * the conversation) and a run's gate answer (the run page).
 */
export const FORM_ANSWER_BODY_BYTES = ANSWERS_JSON_BYTES_MAX + ANSWER_NOTE_ROOM * 6 + 16 * 1024;

/**
 * Whether a value is shaped as a form's answers, each within its field kind's bound (at most `FORM_FIELDS_MAX` of them):
 * what a request may carry at the boundary. What each answer may be for its field is `checkAnswers`'s to say.
 */
export function isAnswersShape(value: unknown): value is Record<string, AnswerValue> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > FORM_FIELDS_MAX) return false;
  return entries.every(([key, v]) => key.length > 0 && key.length <= ANSWER_KEY_MAX && (
    typeof v === 'boolean' ||
    (typeof v === 'number' && Number.isFinite(v)) ||
    (typeof v === 'string' && v.length <= FIELD_TEXT_MAX) ||
    (Array.isArray(v) && v.length <= FIELD_VALUES_MAX && v.every((x) => typeof x === 'string' && x.length <= FIELD_LABEL_MAX))
  ));
}

export type AnswersRead = { ok: true; answers: Answers } | { ok: false; problem: string };

/**
 * What someone answered, checked against a form: an id that is no field's, or a value of the wrong kind, is refused
 * naming the field; so is a required field left unanswered, unless `partial` (answers given so far, the rest asked for
 * later). Defaults fill what was not answered. `who` words the refusal ("The options", "The gate's answers").
 */
export function checkAnswers(fields: readonly Field[], raw: unknown, who = 'The answers', partial = false): AnswersRead {
  if (raw !== undefined && raw !== null && !obj(raw)) return { ok: false, problem: `${who}: give them as an object, each field's id with its answer.` };
  const given = (raw ?? {}) as Record<string, unknown>;
  const answers: Answers = {};
  for (const [id, value] of Object.entries(given)) {
    const field = fields.find((f) => f.id === id);
    // A name is repeated only when it reads as a field's: anything else is whatever was sent, a key or a whole text.
    if (!field) return { ok: false, problem: `${who}: there is no field ${FIELD_ID.test(id) && !holdsKey(id) ? `"${id}"` : 'by one of the names given'}.${fields.length ? ` The fields are: ${fields.map((f) => `"${f.id}" (${f.label})`).join(', ')}.` : ' There are none.'}` };
    if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '' && field.kind === 'text')) continue;
    const problem = valueProblem(field, value);
    if (problem) return { ok: false, problem: `${who}: "${field.label}" (${id}): ${problem}` };
    answers[id] = cleanValue(field, value);
  }
  for (const field of fields) {
    if (isAnswered(givenFor(answers, field.id))) continue;
    const fallback = defaultOf(field);
    if (fallback !== undefined) answers[field.id] = fallback;
    else delete answers[field.id];
  }
  if (!partial) {
    const missing = unanswered(fields, answers);
    if (missing.length > 0) return { ok: false, problem: `${who}: ${missing.map((f) => `"${f.label}" (${f.id})`).join(', ')} ${missing.length === 1 ? 'is' : 'are'} required.` };
  }
  return { ok: true, answers };
}

/** The required fields that have no answer and no default among what was given. */
export function unanswered(fields: readonly Field[], given: Readonly<Record<string, unknown>>): Field[] {
  return fields.filter((f) => f.required && !isAnswered(givenFor(given, f.id) as AnswerValue | undefined) && defaultOf(f) === undefined);
}

/** Answers read back (a stored run, another computer's): each one the form takes is kept, any other dropped. */
export function keptAnswers(fields: readonly Field[], raw: unknown): Answers {
  if (!obj(raw)) return {};
  const out: Answers = {};
  for (const field of fields) {
    const value = givenFor(raw, field.id);
    if (value !== undefined && value !== null && valueProblem(field, value) === null) out[field.id] = cleanValue(field, value);
  }
  return out;
}

/**
 * Answers kept where no form is at hand to read them by (a route the foreman chose, an input's pin): plain values only,
 * at most FORM_FIELDS_MAX of them, text and lists bounded. They are checked against the form when the run starts.
 */
export function looseAnswers(raw: unknown): Answers {
  if (!obj(raw)) return {};
  const out: Answers = {};
  for (const [id, v] of Object.entries(raw).slice(0, FORM_FIELDS_MAX)) {
    if (!FIELD_ID.test(id)) continue;
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[id] = v;
    else if (typeof v === 'string' && !holdsKey(v)) out[id] = v.slice(0, FIELD_TEXT_MAX);
    else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) out[id] = (v as string[]).slice(0, FIELD_VALUES_MAX).map((x) => x.slice(0, FIELD_LABEL_MAX));
  }
  return out;
}

/** An answer in words: a value's label, on or off, a list of labels, the text or the number; "not answered" for none. */
export function answerWords(field: Field, value: AnswerValue | undefined): string {
  if (!isAnswered(value ?? null)) return 'not answered';
  const label = (id: string) => field.values?.find((v) => v.id === id)?.label ?? id;
  if (field.kind === 'toggle') return value ? 'on' : 'off';
  if (field.kind === 'choice') return label(String(value));
  if (field.kind === 'choices') return (value as string[]).map(label).join(', ');
  return String(value);
}

/**
 * The fields a session stage's outcome is recorded as on its run (section 15): `outcome` (done, approved at its design
 * card, passed or accepted at its verify card, failed), `sentBack` (how many times the user sent its work back on its
 * card) and `failures` (a verify stage's failed claims), so a later condition can use what the person did there.
 */
export const OUTCOME_VALUES = ['done', 'approved', 'passed', 'accepted', 'failed'] as const;
export type StageOutcome = (typeof OUTCOME_VALUES)[number];
export const STAGE_OUTCOME_FIELDS: readonly Field[] = [
  { id: 'outcome', label: 'outcome', kind: 'choice', values: [{ id: 'done', label: 'done' }, { id: 'approved', label: 'approved' }, { id: 'passed', label: 'passed' }, { id: 'accepted', label: 'accepted with failures' }, { id: 'failed', label: 'failed' }] },
  { id: 'sentBack', label: 'times sent back', kind: 'number', min: 0, max: 1_000, whole: true },
  { id: 'failures', label: 'failed claims', kind: 'number', min: 0, max: 1_000, whole: true },
  { id: 'drawings', label: 'drawings', kind: 'number', min: 0, max: 1_000, whole: true },
  { id: 'revisedDrawings', label: 'drawings revised', kind: 'number', min: 0, max: 1_000, whole: true },
];

/** Answers as labelled lines (`Label: words`), for a stage's opening and a run's page; cut at `max` characters in all. */
export function answersLines(fields: readonly Field[], answers: Readonly<Answers>, max: number): string[] {
  const lines: string[] = [];
  let used = 0;
  for (const field of fields) {
    const value = givenFor(answers, field.id);
    if (!isAnswered(value)) continue;
    const line = `${field.label}: ${answerWords(field, value)}`;
    if (used + line.length > max) {
      lines.push('… (more answers left out)');
      break;
    }
    lines.push(line);
    used += line.length;
  }
  return lines;
}
