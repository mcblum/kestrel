// The pre-made steps a workflow stage may do (Matt, 2026-12-17; Factories design, section 15, "Pre-made steps"): tell
// someone (notify), change a ticket (propose-ticket-move, ticket-comment, create-ticket), note something on the run's
// pull request (request-comment, request-label), wait, write or read the factory's store (store), and keep one followup
// up to date from a collection of that store (followup). Each is an
// action (WORKFLOW_ACTIONS in shared/workflow.ts) with its parameters beside it in `does`, so the engine treats it as
// every action: Kestrel carries it out, its pass goes by the pass way, a failure is a retry and then the fail way, a
// skip passes it. The model decides only what is said; the engine writes outside the worktree, waits and counts.
//
// One way for an action's text to use what the run already has, for all five: `{{ref}}` in the text, where ref is a
// condition's reference (an option's id, a gate's field as "stage.field", a session stage's "stage.outcome", a created
// ticket's "stage.key", a value read from the store as "stage.field"), a stage's last summary as "stage.summary", the link
// that opens what a stage saved in Kestrel as "stage.artifactUrl", or "run.id" and "run.workflow". Each reference is checked when the definition is read; each value is cut to
// TEXT_VALUE_MAX characters when the text is made, and what it brings is data, never an instruction. Pure and
// browser-safe.
import { holdsKey } from '../projects/project-material-record.ts';
import { FIELD_TEXT_MAX, givenFor, type AnswerValue, type Answers, type Field } from './workflow-fields.ts';

// ---- bounds (Factories design, section 15; changed only with the doc) ----------------------------------------------------

/** The longest value one `{{ref}}` brings into a text; a field of several lines brings all of its FIELD_TEXT_MAX into a message's body. */
export const TEXT_VALUE_MAX = 1_000;
/** References in one text. */
export const TEXT_REFS_MAX = 20;
/** What a notify stage sends. */
export const NOTIFY_TEXT_MAX = 4_000;
/** A created ticket's title. */
export const TICKET_TITLE_MAX = 256;
/** A ticket comment or a created ticket's description (the comment card's own bound, shared/ticket-changes.ts). */
export const TICKET_TEXT_MAX = 4_000;
/** A comment on the run's pull request. */
export const REQUEST_COMMENT_MAX = 4_000;
/** A label added to the run's pull request. */
export const REQUEST_LABEL_MAX = 50;
/** Comments and labels one run puts on its pull request, together. */
export const REQUEST_NOTES_PER_RUN = 10;
/** The longest a wait stage waits: thirty days. */
export const WAIT_MINUTES_MAX = 30 * 24 * 60;
/** Fields one store stage writes, and fields it reads. */
export const STORE_STAGE_FIELDS_MAX = 12;
/** A followup step's title, as any followup's. */
export const FOLLOWUP_TITLE_MAX = 100;
/** Items one followup step reports: more is refused, since a longer list is not worked through one by one. */
export const FOLLOWUP_STEP_ITEMS_MAX = 100;
/** An item's text and its context, as any followup item's. */
export const FOLLOWUP_ITEM_TEXT_MAX = 500;
export const FOLLOWUP_ITEM_CONTEXT_MAX = 1_000;
/** A channel's name. */
export const CHANNEL_NAME_MAX = 60;

/** The channel kind whose notify step may say more than its text (factories/notify-channels.ts `CHANNEL_KINDS`). */
export const PAGER_KIND = 'pagerduty';
/** What a notify step may do on a PagerDuty channel: open (or join) an alert, the default, or resolve it. */
export const PAGER_EVENTS = ['trigger', 'resolve'] as const;
export type PagerEvent = (typeof PAGER_EVENTS)[number];
/** How bad a triggered alert is, in PagerDuty's own words, worst first. */
export const PAGER_SEVERITIES = ['critical', 'error', 'warning', 'info'] as const;
export type PagerSeverity = (typeof PAGER_SEVERITIES)[number];
export const PAGER_DEFAULT_SEVERITY: PagerSeverity = 'error';
/** The longest dedup key PagerDuty takes. */
export const DEDUP_KEY_MAX = 255;
/** A notify step's parameters that only a PagerDuty channel takes. */
export const PAGER_FIELDS = ['event', 'severity', 'dedupKey'] as const;

/** The steps, as `does.action` names them (they are part of WORKFLOW_ACTIONS). */
export const STEP_ACTIONS = ['notify', 'propose-ticket-move', 'ticket-comment', 'create-ticket', 'request-comment', 'request-label', 'wait', 'store', 'followup'] as const;
export type StepAction = (typeof STEP_ACTIONS)[number];
export const isStepAction = (value: unknown): value is StepAction => (STEP_ACTIONS as readonly unknown[]).includes(value);

/** Each step in words, for its row and its page. */
export const STEP_LABEL: Record<StepAction, string> = {
  notify: 'Notify',
  'propose-ticket-move': 'Move ticket',
  'ticket-comment': 'Comment on ticket',
  'create-ticket': 'Create ticket',
  'request-comment': 'Comment on pull request',
  'request-label': 'Label pull request',
  wait: 'Wait',
  store: 'Store',
  followup: 'Update followup',
};

/** The moves a ticket step may propose: never to done (shared/ticket-changes.ts). */
export const TICKET_MOVES = ['in-progress', 'in-review'] as const;
export type TicketMoveTo = (typeof TICKET_MOVES)[number];

/** The trackers a ticket may be created in, by the ticket sources' ids (shared/tickets.ts `TICKET_SOURCE_IDS`). */
export const CREATE_SOURCES = ['gitlab', 'github', 'jira', 'linear'] as const;
export type CreateSource = (typeof CREATE_SOURCES)[number];

/** A step's parameters, beside `action` in the stage's `does`; only the ones its action takes. */
export interface StepParams {
  /** notify: the channel's name (Settings → Notifications → Account channels), or "Kestrel" for Kestrel's own notification. */
  channel?: string;
  /** notify, on a PagerDuty channel: trigger (the default) or resolve, which needs `dedupKey`. */
  event?: PagerEvent;
  /** notify, triggering on a PagerDuty channel: `PAGER_DEFAULT_SEVERITY` when left out. */
  severity?: PagerSeverity;
  /** notify, on a PagerDuty channel: which alert it is (may use `{{ref}}`); the run and stage's own when left out. */
  dedupKey?: string;
  /** propose-ticket-move: where to. */
  to?: TicketMoveTo;
  /** propose-ticket-move, ticket-comment: which ticket (its key, or a `{{ref}}`); the run's own when left out. */
  ticket?: string;
  /** create-ticket: the tracker. */
  source?: CreateSource;
  /** create-ticket: where in it: a GitLab project path, a GitHub "owner/repo", a Jira project key, a Linear team key. */
  in?: string;
  /** create-ticket: the title (may use `{{ref}}`); the stage's prompt is its description. followup: its title, as written. */
  title?: string;
  /** request-label: the label (may use `{{ref}}`). */
  label?: string;
  /** wait: how long. */
  minutes?: number;
  /** wait: until a local time, "HH:MM" (its next occurrence) or "YYYY-MM-DDTHH:MM", in `zone`. */
  until?: string;
  zone?: string;
  /** followup: which followup of the factory it keeps. The same key is always the same one, so it takes no `{{ref}}`. */
  key?: string;
  /** store: the collection, and the record's id (may use `{{ref}}`). followup: the collection its items are read from. */
  collection?: string;
  id?: string;
  /** store: fields to write, each a text that may use `{{ref}}`. */
  write?: Record<string, string>;
  /** store: fields to read into the run, each then a field conditions and later texts name as "stage.field". */
  read?: string[];
}

/** Which parameters each step takes, which it needs, and whether its prompt is the text it sends (then required). */
const SHAPES: Record<StepAction, { keys: readonly (keyof StepParams)[]; text: boolean }> = {
  notify: { keys: ['channel', ...PAGER_FIELDS], text: true },
  'propose-ticket-move': { keys: ['to', 'ticket'], text: false },
  'ticket-comment': { keys: ['ticket'], text: true },
  'create-ticket': { keys: ['source', 'in', 'title'], text: true },
  'request-comment': { keys: [], text: true },
  'request-label': { keys: ['label'], text: false },
  wait: { keys: ['minutes', 'until', 'zone'], text: false },
  store: { keys: ['collection', 'id', 'write', 'read'], text: false },
  followup: { keys: ['key', 'title', 'collection'], text: false },
};

/** Whether a step's prompt is the text it sends (and so is required). */
export const stepSendsPrompt = (action: string): boolean => isStepAction(action) && SHAPES[action].text;

/** The step a stage's `does` is, with its parameters, or null for any other stage. */
export function stepOf(does: unknown): ({ action: StepAction } & StepParams) | null {
  if (typeof does !== 'object' || does === null || !('action' in does)) return null;
  return isStepAction((does as { action: unknown }).action) ? (does as { action: StepAction } & StepParams) : null;
}

// ---- reading the parameters --------------------------------------------------------------------------------------------

const obj = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const FIELD = /^[a-zA-Z0-9_-]{1,64}$/;
const LOCAL_TIME = /^(?:(\d{4})-(\d{2})-(\d{2})T)?(\d{2}):(\d{2})$/;

export class StepProblem extends Error {
  readonly where: string;
  constructor(where: string, what: string) {
    super(`${where}: ${what}`);
    this.where = where;
  }
}
const fail = (where: string, what: string): never => {
  throw new StepProblem(where, what);
};

function words(value: unknown, where: string, max: number, required = true): string | undefined {
  if (value === undefined || value === null) return required ? fail(where, 'it is missing.') : undefined;
  if (typeof value !== 'string') return fail(where, 'write it as text.');
  const t = value.trim();
  if (required && !t) fail(where, 'it is missing.');
  if (t.length > max) fail(where, `at most ${max} characters (it has ${t.length}).`);
  if (holdsKey(t)) fail(where, 'it looks like it holds a secret (a key or a token). A workflow never holds one: name where it is kept instead.');
  return t || undefined;
}

/** Whether a time zone is one this computer knows by name. */
export function knownZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return zone.length > 0 && zone.length <= 64;
  } catch {
    return false;
  }
}

/**
 * A step's parameters read from its `does` (where: `stages.<id>.does`), checked one by one; a parameter it does not take
 * is refused naming it. `nest`: the definition is The Nest's, which has no store.
 */
export function readStepParams(action: StepAction, raw: Record<string, unknown>, where: string, nest = false): StepParams {
  const shape = SHAPES[action];
  const extra = Object.keys(raw).find((k) => k !== 'action' && !(shape.keys as readonly string[]).includes(k));
  if (extra) fail(`${where}.${extra}`, `"${action}" takes ${shape.keys.length ? shape.keys.map((k) => `"${k}"`).join(', ') : 'nothing but its prompt'}.`);
  switch (action) {
    case 'notify':
      return readNotify(raw, where);
    case 'propose-ticket-move': {
      if (!(TICKET_MOVES as readonly unknown[]).includes(raw.to)) fail(`${where}.to`, 'write "in-progress" or "in-review". A workflow never moves a ticket to done.');
      const ticket = words(raw.ticket, `${where}.ticket`, 300, false);
      return { to: raw.to as TicketMoveTo, ...(ticket ? { ticket } : {}) };
    }
    case 'ticket-comment': {
      const ticket = words(raw.ticket, `${where}.ticket`, 300, false);
      return ticket ? { ticket } : {};
    }
    case 'create-ticket': {
      if (!(CREATE_SOURCES as readonly unknown[]).includes(raw.source)) fail(`${where}.source`, `one of ${CREATE_SOURCES.map((s) => `"${s}"`).join(', ')}.`);
      return { source: raw.source as CreateSource, in: words(raw.in, `${where}.in`, 300)!, title: words(raw.title, `${where}.title`, TICKET_TITLE_MAX)! };
    }
    case 'request-comment':
      return {};
    case 'request-label':
      return { label: words(raw.label, `${where}.label`, REQUEST_LABEL_MAX)! };
    case 'wait':
      return readWait(raw, where);
    case 'store':
      if (nest) fail(where, 'The Nest has no store: a store stage belongs to a workflow of one of your factories.');
      return readStore(raw, where);
    case 'followup':
      if (nest) fail(where, 'The Nest has no store: a followup stage belongs to a workflow of one of your factories.');
      return readFollowup(raw, where);
  }
}

function readFollowup(raw: Record<string, unknown>, where: string): StepParams {
  const key = words(raw.key, `${where}.key`, 64)!;
  if (!FIELD.test(key)) fail(`${where}.key`, 'a followup key is letters, digits, - or _, the same for every run (no {{ref}}): it says which followup is updated.');
  const title = words(raw.title, `${where}.title`, FOLLOWUP_TITLE_MAX)!;
  if (/\{\{|\p{Cc}/u.test(title)) fail(`${where}.title`, 'write the title as one line, the same for every run (no {{ref}}).');
  const collection = words(raw.collection, `${where}.collection`, 64)!;
  if (!FIELD.test(collection)) fail(`${where}.collection`, 'a collection name is letters, digits, - or _.');
  return { key, title, collection };
}

function readNotify(raw: Record<string, unknown>, where: string): StepParams {
  const channel = words(raw.channel, `${where}.channel`, CHANNEL_NAME_MAX)!;
  if (raw.event !== undefined && !(PAGER_EVENTS as readonly unknown[]).includes(raw.event)) fail(`${where}.event`, 'write "trigger" (the default) or "resolve".');
  if (raw.severity !== undefined && !(PAGER_SEVERITIES as readonly unknown[]).includes(raw.severity)) fail(`${where}.severity`, `one of ${PAGER_SEVERITIES.map((s) => `"${s}"`).join(', ')} ("${PAGER_DEFAULT_SEVERITY}" when left out).`);
  const dedupKey = words(raw.dedupKey, `${where}.dedupKey`, DEDUP_KEY_MAX, false);
  if (raw.event === 'resolve') {
    if (!dedupKey) fail(`${where}.dedupKey`, 'a resolve names the alert it resolves: write the dedup key its trigger used.');
    if (raw.severity !== undefined) fail(`${where}.severity`, 'a severity goes with "trigger": a resolve has none.');
  }
  return {
    channel,
    ...(raw.event !== undefined ? { event: raw.event as PagerEvent } : {}),
    ...(raw.severity !== undefined ? { severity: raw.severity as PagerSeverity } : {}),
    ...(dedupKey ? { dedupKey } : {}),
  };
}

/** The parameters of a notify step that only a PagerDuty channel takes, as it names them. */
export const pagerFieldsOf = (step: StepParams): (typeof PAGER_FIELDS)[number][] => PAGER_FIELDS.filter((key) => step[key] !== undefined);

/** Why a notify step's PagerDuty parameters do not go with the channel it names. */
export const pagerFieldsRefusal = (fields: readonly string[], channel: string): string =>
  `${fields.map((f) => `"${f}"`).join(', ')} ${fields.length === 1 ? 'goes' : 'go'} only with a PagerDuty channel, and "${channel}" is not one. Leave ${fields.length === 1 ? 'it' : 'them'} out, or name a PagerDuty channel.`;

/**
 * The PagerDuty parameter a notify step may not have, for the channel it names among those there are; null when they go
 * together. One naming no channel there is passes here: it may be set up later, and sending checks it again.
 */
export function notifyChannelProblem(step: StepParams, channels: readonly { name: string; kind: string }[]): { field: string; problem: string } | null {
  const fields = pagerFieldsOf(step);
  const name = (step.channel ?? '').trim().toLowerCase();
  const kind = name === 'kestrel' ? 'kestrel' : channels.find((c) => c.name.trim().toLowerCase() === name)?.kind;
  if (fields.length === 0 || kind === undefined || kind === PAGER_KIND) return null;
  return { field: fields[0]!, problem: pagerFieldsRefusal(fields, step.channel!) };
}

function readWait(raw: Record<string, unknown>, where: string): StepParams {
  if ((raw.minutes === undefined) === (raw.until === undefined)) fail(where, 'a wait says "minutes", or "until" with "zone": one of them.');
  if (raw.minutes !== undefined) {
    if (raw.zone !== undefined) fail(`${where}.zone`, 'a zone goes with "until".');
    if (typeof raw.minutes !== 'number' || !Number.isInteger(raw.minutes) || raw.minutes < 1 || raw.minutes > WAIT_MINUTES_MAX) fail(`${where}.minutes`, `a whole number from 1 to ${WAIT_MINUTES_MAX} (thirty days).`);
    return { minutes: raw.minutes as number };
  }
  const until = words(raw.until, `${where}.until`, 16)!;
  const m = LOCAL_TIME.exec(until);
  if (!m || Number(m[4]) > 23 || Number(m[5]) > 59 || (m[1] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[3]) < 1 || Number(m[3]) > 31))) fail(`${where}.until`, 'write a local time as "HH:MM" (its next occurrence) or "YYYY-MM-DDTHH:MM".');
  const zone = words(raw.zone, `${where}.zone`, 64)!;
  if (!knownZone(zone)) fail(`${where}.zone`, `"${zone}" is not a time zone this computer knows: name one such as "America/Chicago".`);
  return { until, zone };
}

function readStore(raw: Record<string, unknown>, where: string): StepParams {
  const collection = words(raw.collection, `${where}.collection`, 64)!;
  if (!FIELD.test(collection)) fail(`${where}.collection`, 'a collection name is letters, digits, - or _.');
  const id = words(raw.id, `${where}.id`, 300)!;
  if (!/\{\{/.test(id) && !FIELD.test(id)) fail(`${where}.id`, 'a record id is letters, digits, - or _ (or a {{ref}}).');
  let write: Record<string, string> | undefined;
  if (raw.write !== undefined && raw.write !== null) {
    if (!obj(raw.write)) fail(`${where}.write`, 'give the fields to write as an object, each field\'s name with its text.');
    const entries = Object.entries(raw.write as Record<string, unknown>);
    if (entries.length === 0 || entries.length > STORE_STAGE_FIELDS_MAX) fail(`${where}.write`, `from 1 to ${STORE_STAGE_FIELDS_MAX} fields.`);
    write = {};
    for (const [name, value] of entries) {
      if (!FIELD.test(name)) fail(`${where}.write.${name}`, 'a field name is letters, digits, - or _.');
      write[name] = words(value, `${where}.write.${name}`, 2_000, false) ?? '';
    }
  }
  let read: string[] | undefined;
  if (raw.read !== undefined && raw.read !== null) {
    if (!Array.isArray(raw.read) || raw.read.length === 0 || raw.read.length > STORE_STAGE_FIELDS_MAX) fail(`${where}.read`, `list from 1 to ${STORE_STAGE_FIELDS_MAX} field names.`);
    read = (raw.read as unknown[]).map((name, i) => {
      if (typeof name !== 'string' || !/^[A-Za-z][\w-]{0,39}$/.test(name) || name === 'summary') fail(`${where}.read[${i}]`, 'a field name is a letter, then up to 39 letters, digits, - or _ (and not "summary").');
      return name as string;
    });
    if (new Set(read).size !== read.length) fail(`${where}.read`, 'a field is named twice.');
  }
  if (!write && !read) fail(where, 'a store stage writes fields ("write"), reads them ("read"), or both.');
  return { collection, id, ...(write ? { write } : {}), ...(read ? { read } : {}) };
}

// ---- what a step answers -------------------------------------------------------------------------------------------------

/**
 * The fields a step records on the run when it passes, under its stage id, which conditions and later texts name: a
 * created ticket's `key`, and each field a store stage reads. None for the other steps.
 */
export function stepFields(does: unknown): Field[] {
  const step = stepOf(does);
  if (!step) return [];
  if (step.action === 'create-ticket') return [{ id: 'key', label: 'Ticket created', kind: 'text' } as Field];
  if (step.action === 'store') return (step.read ?? []).map((id) => ({ id, label: `Stored ${id}`, kind: 'text' }) as Field);
  return [];
}

// ---- texts and their references --------------------------------------------------------------------------------------------

const REF = /\{\{\s*([A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)?)\s*\}\}/g;
/** What `run.<name>` means in every text, whatever a stage is called (`valueOf`). */
const RUN_REFS = ['run.id', 'run.workflow'] as const;
/** Whether a reference names the run itself, which no stage's value may then be called. */
export const isRunRef = (ref: string): boolean => (RUN_REFS as readonly string[]).includes(ref);
/** "stage.artifactUrl": the link that opens, in Kestrel, the last artifact version that stage saved in this run. */
const ARTIFACT_URL = 'artifactUrl';

/** The references a text names, in order. */
export const refsIn = (text: string): string[] => [...text.matchAll(REF)].map((m) => m[1]!);

/**
 * Why a text's references cannot be used, or null: each must be `run.id`, `run.workflow`, a stage's `summary`, the
 * `artifactUrl` of a stage that can save an artifact (`savers`), or a field of the definition (`scope`), which a field of
 * the same name wins; at most TEXT_REFS_MAX of them; and a `{{` that is not a reference is refused.
 */
export function textRefsProblem(text: string, stages: ReadonlySet<string>, scope: ReadonlyMap<string, unknown>, savers: ReadonlySet<string> = stages): string | null {
  const refs = refsIn(text);
  if (refs.length > TEXT_REFS_MAX) return `at most ${TEXT_REFS_MAX} references in one text.`;
  if (text.replace(REF, '').includes('{{')) return 'a reference is written {{name}}: an option\'s id, "stage.field", "stage.summary", "stage.artifactUrl", "run.id" or "run.workflow".';
  for (const ref of refs) {
    if (isRunRef(ref) || scope.has(ref)) continue;
    const [stage, part] = ref.split('.');
    if (part === 'summary' && stage && stages.has(stage)) continue;
    if (part === ARTIFACT_URL && stage && stages.has(stage)) {
      if (savers.has(stage)) continue;
      return `"{{${ref}}}" links to an artifact, and "${stage}" cannot save one. Name a stage an agent, a role or a command carries out.`;
    }
    if (stage === 'this') return `"{{${ref}}}" names the stage a step belongs to, so only a step after a stage may use it.`;
    return `there is nothing called "{{${ref}}}" here. Name an option's id, "stage.field" of a gate's form or a stage's outcome, "stage.summary", "stage.artifactUrl", "run.id" or "run.workflow".`;
  }
  return null;
}

/** What a text is made from at run time. */
export interface TextSource {
  id: string;
  workflowName: string;
  /** The run's answers by reference (shared/workflow-run.ts `flatAnswers`). */
  answers: Readonly<Record<string, AnswerValue | undefined>>;
  /** Every field the definition declares, answered or not (`fieldScopeOf`): one named `artifactUrl` is that field, never a link. */
  declared: ReadonlySet<string>;
  /** The fields of several lines among them (`severalLineRefs`), which a message's body takes whole. */
  severalLines?: ReadonlySet<string>;
  /** Each stage's last summary. */
  summaries: Readonly<Record<string, string>>;
  /** The link to what each stage saved, for the stages a text asks it of (`artifactUrlStages`). */
  artifactUrls?: Readonly<Record<string, string>>;
}

const valueWords = (v: AnswerValue | undefined): string => (v === undefined ? '' : Array.isArray(v) ? v.join(', ') : String(v));
const clipped = (s: string, max = TEXT_VALUE_MAX): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** The references in a scope to text fields of several lines. */
export const severalLineRefs = (scope: ReadonlyMap<string, Field>): Set<string> => new Set([...scope].filter(([, f]) => f.kind === 'text' && f.multiline).map(([ref]) => ref));

/** A piece of a filled text: the author's own words, or what a reference brought in. */
export interface FilledPart {
  text: string;
  filled: boolean;
  /** An address: cut short, it opens nothing, so it is brought in whole or not at all. */
  whole?: true;
}

/** Whether a reference is a stage's `artifactUrl` rather than a field that happens to have that name. */
const isArtifactUrl = (ref: string, { declared }: Pick<TextSource, 'declared'>): boolean => ref.endsWith(`.${ARTIFACT_URL}`) && !declared.has(ref);

/** The stages whose `artifactUrl` these texts use, each once. */
export const artifactUrlStages = (texts: readonly string[], from: Pick<TextSource, 'declared'>): string[] =>
  [...new Set(texts.flatMap(refsIn).filter((ref) => isArtifactUrl(ref, from)).map((ref) => ref.split('.')[0]!))];

function valueOf(ref: string, from: TextSource, body: boolean): string {
  if (ref === 'run.id') return from.id;
  if (ref === 'run.workflow') return clipped(from.workflowName);
  const [stage, part] = ref.split('.');
  if (stage && isArtifactUrl(ref, from)) return givenFor(from.artifactUrls, stage) ?? '';
  if (part === 'summary' && stage && !(ref in from.answers)) return clipped(givenFor(from.summaries, stage) ?? '');
  return clipped(valueWords(givenFor(from.answers, ref)), body && from.severalLines?.has(ref) ? FIELD_TEXT_MAX : TEXT_VALUE_MAX);
}

/**
 * A text with its references filled in, as its pieces in order, for a destination that writes the two differently.
 * `body`: it is what a message, a comment or a description says, so a field of several lines comes in whole.
 */
export function filledParts(text: string, from: TextSource, body = false): FilledPart[] {
  const parts: FilledPart[] = [];
  let at = 0;
  for (const m of text.matchAll(REF)) {
    parts.push({ text: text.slice(at, m.index), filled: false }, { text: valueOf(m[1]!, from, body), filled: true, ...(isArtifactUrl(m[1]!, from) ? { whole: true as const } : {}) });
    at = m.index + m[0].length;
  }
  return [...parts, { text: text.slice(at), filled: false }];
}

/** A text with its references filled in, each value cut to TEXT_VALUE_MAX; one with no value is left empty. */
export const filledText = (text: string, from: TextSource): string => filledParts(text, from).map((p) => p.text).join('');

/** Where a filled-in value stands: the author's own words `before` and `after` it (no filled value among them; of those after it, only what the message keeps), and all `written` so far. */
export interface ValuePlace {
  before: string;
  after: string;
  /** `after` with each later value that brings something in as one plain word, so the marks around it are not read as joined. */
  later: string;
  written: string;
}
/** How a destination writes a filled-in value, given where it stands. */
export type WriteValue = (value: string, place: ValuePlace) => string;

/** The pieces as one text, trimmed and cut to `max` as read, and only then each filled piece written by `as` (an escape is never cut). */
export function writtenParts(parts: readonly FilledPart[], max: number, as: WriteValue = (value) => value): string {
  const whole = parts.map((p) => p.text).join('');
  const start = whole.length - whole.trimStart().length;
  const long = whole.trim().length > max;
  const end = long ? start + max - 1 : whole.trimEnd().length;
  let at = 0;
  const authored = (some: readonly FilledPart[]): string => some.map((p) => (p.filled ? '' : p.text)).join('');
  const kept = parts.map((p): FilledPart => {
    const from = at;
    at += p.text.length;
    return { ...p, text: p.text.slice(Math.max(0, start - from), Math.max(0, end - from)) };
  });
  const later = (some: readonly FilledPart[]): string => some.map((p) => (!p.filled ? p.text : p.text.trim() ? 'x' : p.text && ' ')).join('');
  // `after` is of the pieces as cut: a mark cut off closes nothing, so a value must not be written as if it did.
  const out = kept.reduce((written, p, i) => written + (p.filled ? as(p.text, { before: authored(parts.slice(0, i)), after: authored(kept.slice(i + 1)), later: later(kept.slice(i + 1)), written }) : p.text), '');
  return `${out}${long ? '…' : ''}`;
}

/** Where the link the author wrote around an address ends (`<address|its name>`, all of it or it is no link), else where the address does. */
function linkEnd(parts: readonly FilledPart[], index: number, end: number): number {
  const before = parts.slice(0, index).map((p) => (p.filled ? '' : p.text)).join('');
  if (!/<[^<>\n]*$/.test(before)) return end;
  let at = end;
  for (const p of parts.slice(index + 1)) {
    const close = p.filled ? -1 : p.text.indexOf('>');
    if (close >= 0) return at + close + 1;
    at += p.text.length;
  }
  return end;
}

/** Whether cutting these pieces to `max` (as `writtenParts` does) would cut an address, or the link written around it, short or leave it out. */
export function cutsWhole(parts: readonly FilledPart[], max: number): boolean {
  const whole = parts.map((p) => p.text).join('');
  if (whole.trim().length <= max) return false;
  const end = whole.length - whole.trimStart().length + max - 1;
  let at = 0;
  return parts.some((p, i) => {
    at += p.text.length;
    return p.whole === true && linkEnd(parts, i, at) > end;
  });
}

/** The texts of a step that may hold references, by where they are in the definition (for the check when it is read). */
export function stepTexts(does: unknown, prompt: string, where: string): { where: string; text: string }[] {
  const step = stepOf(does);
  if (!step) return [];
  const out: { where: string; text: string }[] = [];
  if (SHAPES[step.action].text && prompt) out.push({ where: `${where}.prompt`, text: prompt });
  for (const key of ['ticket', 'title', 'label', 'id', 'dedupKey'] as const) if (typeof step[key] === 'string') out.push({ where: `${where}.does.${key}`, text: step[key]! });
  for (const [name, value] of Object.entries(step.write ?? {})) out.push({ where: `${where}.does.write.${name}`, text: value });
  return out;
}

/** The references of a text that bring nothing in, in order: a key made with one would be some other thing's key. */
export const emptyRefsIn = (text: string, from: TextSource): string[] => refsIn(text).filter((ref) => !filledText(`{{${ref}}}`, from).trim());

/** Why a filled text may not leave the computer, or null: it brought in something with a key shape. */
export const filledTextProblem = (text: string): string | null => (holdsKey(text) ? 'What it would send looks like it holds a secret (a key or a token), so it was not sent.' : null);

// ---- waiting -------------------------------------------------------------------------------------------------------------

/**
 * When a wait stage entered at `now` resumes, or why it cannot: `minutes` from now; or the local time `until` in `zone`
 * (its next occurrence after now for "HH:MM"), within WAIT_MINUTES_MAX. `zoned` turns a wall-clock minute into the
 * instant (shared/job-schedule.ts `zonedMinute`), null when that minute does not exist there.
 */
export function waitUntil(step: Pick<StepParams, 'minutes' | 'until' | 'zone'>, now: number, zoned: (wall: number, zone: string) => number | null, localMinute: (at: number, zone: string) => number): { at: number } | { problem: string } {
  const MINUTE = 60_000;
  if (step.minutes !== undefined) return { at: now + step.minutes * MINUTE };
  const m = LOCAL_TIME.exec(step.until ?? '');
  const zone = step.zone ?? '';
  if (!m || !knownZone(zone)) return { problem: `"${step.until ?? ''}" in "${zone}" is not a time this computer can read.` };
  let at: number | null;
  if (m[1] !== undefined) {
    at = zoned(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])), zone);
    if (at === null) return { problem: `${step.until} does not happen in ${zone} (the clocks change then).` };
    if (at <= now) return { problem: `${step.until} in ${zone} has passed.` };
  } else {
    const today = localMinute(now, zone);
    const day = new Date(today);
    at = null;
    for (let add = 0; add <= 2 && at === null; add++) {
      const wall = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + add, Number(m[4]), Number(m[5]));
      const candidate = zoned(wall, zone);
      if (candidate !== null && candidate > now) at = candidate;
    }
    if (at === null) return { problem: `${step.until} does not come round in ${zone}.` };
  }
  if (at - now > WAIT_MINUTES_MAX * MINUTE) return { problem: `${step.until} in ${zone} is more than thirty days away, the longest a stage waits.` };
  return { at };
}

/** How a wait reads on the run's page and its row: "Waits until 9:00, Tue 22 Dec (America/Chicago)". */
export function waitLine(at: number, zone: string | undefined): string {
  const when = new Intl.DateTimeFormat('en-GB', { timeZone: zone ?? 'UTC', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  return `Waits until ${when}${zone ? ` (${zone})` : ' UTC'}.`;
}

// ---- words -----------------------------------------------------------------------------------------------------------------

/** The steps as an agent is told them, worded once, as part of the format (shared/workflow.ts `WORKFLOW_FORMAT_WORDS`). */
export const STEP_ACTION_WORDS = `Pre-made steps are actions with their parameters beside "action" in does, carried out by Kestrel itself (the stage's prompt is the text sent where a step sends one; a text may use {{ref}}: an option's id, "stage.field" of a gate's form, a stage's "stage.outcome", "stage.summary" for what a stage last said, "stage.artifactUrl" for an https link that opens in Kestrel, for a person signed in to the account, exactly the version of the artifact that stage saved last in this run (the step fails, sending nothing, when it saved none, so never ask the stage for the link in its summary), a created ticket's "stage.key", a stored field read as "stage.field", "run.id" or "run.workflow"): notify, {"action": "notify", "channel": "<a channel set up in Settings → Notifications → Account channels, or Kestrel>"}, tells the user (Kestrel’s own notification, Slack, Microsoft Teams, email, PagerDuty or a webhook), and on a PagerDuty channel only it may add "event": "trigger" (the default) or "resolve", "severity": ${PAGER_SEVERITIES.map((s) => `"${s}"`).join(' | ')} ("${PAGER_DEFAULT_SEVERITY}" when left out; not with a resolve) and "dedupKey": "<text, may use {{ref}}>", which says which alert it is, so separate runs about one incident share one alert and a later step or run can resolve it (a resolve needs it; left out, a trigger's alert is the run and stage's own, "kestrel/{{run.id}}/<stage id>"); propose-ticket-move, {"action": "propose-ticket-move", "to": "in-progress" or "in-review", "ticket": "<key; the run's own ticket when left out>"}, ticket-comment, {"action": "ticket-comment", "ticket"?}, and create-ticket, {"action": "create-ticket", "source": "gitlab" | "github" | "jira" | "linear", "in": "<project path, owner/repo, project key or team key>", "title": "<title>"} (its prompt is the description; the key is kept as "stage.key"), each asked on the user's ticket card (Allow, Allow always, Deny, Don't ask again) while the run waits, Deny taking the fail way, never moving a ticket to done, reassigning or editing one; request-comment and request-label, {"action": "request-label", "label": "<label>"}, on the run's own open pull request, at most ${REQUEST_NOTES_PER_RUN} per run; wait, {"action": "wait", "minutes": <1 to ${WAIT_MINUTES_MAX}>} or {"action": "wait", "until": "HH:MM" or "YYYY-MM-DDTHH:MM", "zone": "<time zone>"}, its time not counted, at most thirty days; store, {"action": "store", "collection": "<name>", "id": "<record id>", "write"?: {"<field>": "<text>"}, "read"?: ["<field>"]}, writes the factory's store and reads fields into the run once, as "stage.field" for later conditions and texts; followup, {"action": "followup", "key": "<name>", "title": "<title>", "collection": "<name>"}, keeps one followup (a checklist the user works through) up to date for this factory: the first run with something to list creates it and every later run with the same key updates it, so a recurring run never makes a second one. Each record of the collection is one item: its id is the item's lasting identity, its "text" field its title (plain text, at most ${FOLLOWUP_ITEM_TEXT_MAX} characters; write a few words the user can scan, about 60 characters), and optionally "context", the evidence and detail under it (at most ${FOLLOWUP_ITEM_CONTEXT_MAX}; the user opens it under the title, may add notes of their own that no run changes, and whoever does the item gets all three) and "again" (any value that changes only when the thing happened again, such as when it last started). A record whose issue needs the user to choose between actions also has "decision", an object (not text): {"topic"?: "<a few words>", "options": [{"id", "label", "detail"?}]} with 2 to 6 options; its "text" is then the question, "context" the evidence, each "label" an action and "detail" its consequence. Keep the options’ ids and words the same while the issue is the same, since a change asks the user again, put changing numbers in "context", and never mark one as chosen. At most ${FOLLOWUP_STEP_ITEMS_MAX} records. Have an earlier stage write the records that hold now and delete the ones that no longer do: a deleted record's item is checked off, and what the user checked, edited, moved or removed stays as they left it until the record comes back or its "again" changes.`;

/** A step's answers as the run keeps them: only the fields it records, as text. */
export function stepAnswers(does: unknown, given: Answers | undefined): Answers {
  if (!given) return {};
  const out: Answers = {};
  for (const f of stepFields(does)) {
    const v = givenFor(given, f.id);
    if (typeof v === 'string') out[f.id] = v.slice(0, 2_000);
    else if (typeof v === 'number' || typeof v === 'boolean') out[f.id] = String(v);
    else if (Array.isArray(v)) out[f.id] = v.join(', ').slice(0, 2_000);
  }
  return out;
}

/** The line on a ticket card whose run has left the try that raised it (skipped, tried again, stopped). */
export const STEP_CARD_GONE = 'The workflow moved on from this step, so nothing was changed.';
/** Why a ticket card of a paused run is not answered yet. */
export const STEP_CARD_PAUSED = 'The run is paused. Resume it, then answer.';
