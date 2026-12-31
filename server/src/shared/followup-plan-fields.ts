// The plan of a followup's run as fields of the followups' book (shared/account-followups.ts has the book; agent-contract
// core/followup-plan.ts the shape). Every part is a field of its own under the followup, so two computers changing two
// parts of one plan both win, and an item, having one field for its place, is never in two boxes:
//
//   f|<id>|plan                   { state, at, why? }
//   f|<id>|p:t:<track>            a track's place
//   f|<id>|p:l:<track>            a track's name, apart from its place: a Kestrel from before names reads the place as a number
//   f|<id>|p:b:<box>              a box, less its id
//   f|<id>|p:i:<item key>         { box, at }: the item's one place
//   f|<id>|p:s:<item key>         off, on or go
//   f|<id>|p:n:<item key>         what it waits for, with the reasons: apart from its place, so a move never loses one
//   f|<id>|p:q:<item key>         for a decision, the choice it is in the plan with
//   f|<id>|p:d:<item key>         the day it may start
//   f|<id>|p:w:<box>              the tries at a box: which session or request did it, on which computer
//   f|<id>|p:c:all                the computers its sessions may run on, by id
//   f|<id>|p:h:<box>              why none of a box's computers takes it now
//   f|<id>|p:r:policy             what the run's orchestrator may do
//   f|<id>|p:r:text               how the user wants the run to go, kept as it was
//   f|<id>|p:g:<session>          finished work brought together by that session
//   f|<id>|p:o:<track>            the orchestrator a track has of its own
//   f|<id>|p:k:<session>          the orchestrator's check-ins on that session
//   f|<id>|p:m:<item key>:<attempt>  { id, at, session? }: one start of it by the user, which holds it (written apart from the plan)
//
// The last part never holds a `|`, which is how a Kestrel from before plans files a field under its followup
// (`followupOfField`): it carries these along, sends them on and drops them with the followup, without knowing them.
// Pure.
import { PLAN_DOERS, RUN_AUTHORITIES, type RunInstructions, type RunPolicy, type RunSettings, type ByHand, type CombineAside, type CombinePart, type FollowupPlan, type PlanBox, type PlanCheck, type PlanCombine, type PlanNeed, type PlanPick, type PlanState, type PlanWork, type TrackOrchestrator } from '@kestrel/agent-contract/core';
import { stampSet, type FieldValue, type Fields } from '@kestrel/agent-contract/sidebar';
import { isSelectableAgent } from '@kestrel/agent-contract/core';

const planField = (id: string): string => `f|${id}|plan`;
const partPrefix = (id: string): string => `f|${id}|p:`;
type Part = 't' | 'l' | 'b' | 'i' | 's' | 'n' | 'd' | 'w' | 'c' | 'h' | 'm' | 'r' | 'g' | 'o' | 'k' | 'q';
/** The one key of a part that is the whole plan's. */
const ALL = 'all';
const POLICY = 'policy';
const TEXT = 'text';
const partField = (id: string, part: Part, key: string): string => `${partPrefix(id)}${part}:${encodeURIComponent(key)}`;

const object = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

const STATES: readonly unknown[] = ['reviewing', 'failed', 'cancelled', 'ready'] satisfies PlanState[];
const PICKS: readonly unknown[] = ['off', 'on', 'go'] satisfies PlanPick[];
const WORK_STATES: readonly unknown[] = ['starting', 'started', 'refused', 'done', 'failed'] satisfies PlanWork['state'][];

function asBox(id: string, raw: unknown): PlanBox | null {
  const o = object(raw);
  if (!o || typeof o.track !== 'string' || typeof o.at !== 'number' || typeof o.name !== 'string' || !(PLAN_DOERS as readonly unknown[]).includes(o.by)) return null;
  const skip = strings(o.skip);
  return {
    id, track: o.track, at: o.at, name: o.name, by: o.by as PlanBox['by'], project: typeof o.project === 'string' ? o.project : null,
    ...(strings(o.machines).length ? { machines: strings(o.machines) } : {}), ...(isSelectableAgent(o.agent) ? { agent: o.agent } : {}),
    ...(typeof o.model === 'string' ? { model: o.model } : {}), ...(typeof o.factory === 'string' ? { factory: o.factory } : {}), ...(skip.length ? { skip } : {}),
  };
}

const asNeeds = (raw: unknown): PlanNeed[] => (Array.isArray(raw) ? raw : []).flatMap((r) => {
  const o = object(r);
  return o && typeof o.key === 'string' ? [{ key: o.key, why: typeof o.why === 'string' ? o.why : '', ...(o.waived === true ? { waived: true as const } : {}) }] : [];
});

const asWork = (raw: unknown): PlanWork[] => (Array.isArray(raw) ? raw : []).flatMap((r) => {
  const o = object(r);
  if (!o || typeof o.id !== 'string' || (o.kind !== 'session' && o.kind !== 'request') || typeof o.at !== 'number' || !WORK_STATES.includes(o.state)) return [];
  return [{
    id: o.id, kind: o.kind, items: strings(o.items), at: o.at, state: o.state as PlanWork['state'],
    ...(typeof o.machine === 'string' ? { machine: o.machine } : {}), ...(typeof o.why === 'string' ? { why: o.why } : {}), ...(typeof o.asked === 'string' ? { asked: o.asked } : {}), ...(typeof o.arrival === 'string' ? { arrival: o.arrival } : {}), ...(o.over === true ? { over: true as const } : {}), ...(o.troubleshoot === true ? { troubleshoot: true as const } : {}),
  }];
});

/** A grant is read strictly: a part of it that cannot be read is not granted. */
function asSettings(o: Record<string, unknown>): RunSettings {
  const [open, autopilot] = [o.open === true, o.open === true && o.autopilot === true];
  return { orchestrators: o.orchestrators === 'track' ? 'track' : 'run', combine: o.combine === 'track' ? 'track' : 'repository', review: o.review === true, open, autopilot, merge: autopilot && o.merge === true };
}

function asPolicy(raw: unknown): RunPolicy | null {
  const o = object(raw);
  if (!o) return null;
  const read = object(o.read);
  const because = Object.fromEntries(Object.entries(object(o.because) ?? {}).filter(([k, v]) => (RUN_AUTHORITIES as readonly string[]).includes(k) && typeof v === 'string')) as RunPolicy['because'];
  return {
    ...asSettings(o), ...(read ? { read: asSettings(read) } : {}), ...(o.configured === true ? { configured: true as const } : {}),
    ...(because && Object.keys(because).length ? { because } : {}), ...(strings(o.notes).length ? { notes: strings(o.notes) } : {}), ...(typeof o.granted === 'number' ? { granted: o.granted } : {}),
  };
}

const LEAD_STATES: readonly unknown[] = ['starting', 'started', 'refused'] satisfies TrackOrchestrator['state'][];
const asLead = (raw: unknown): TrackOrchestrator | null => {
  const o = object(raw);
  return typeof o?.id === 'string' && typeof o.at === 'number' && LEAD_STATES.includes(o.state) ? { id: o.id, at: o.at, state: o.state as TrackOrchestrator['state'], ...(typeof o.why === 'string' ? { why: o.why } : {}) } : null;
};
const CHECK_STATES: readonly unknown[] = ['watched', 'asked', 'over'] satisfies PlanCheck['state'][];
const asCheck = (raw: unknown): PlanCheck | null => {
  const o = object(raw);
  return typeof o?.n === 'number' && typeof o.left === 'number' && CHECK_STATES.includes(o.state) ? { n: o.n, left: o.left, state: o.state as PlanCheck['state'] } : null;
};
const asInstructions = (raw: unknown): RunInstructions | null => {
  const o = object(raw);
  return typeof o?.text === 'string' ? { text: o.text, from: o.from === 'run' || o.from === 'default' ? o.from : 'built-in' } : null;
};

const rows = <T>(value: unknown, read: (o: Record<string, unknown>) => T | null): T[] => (Array.isArray(value) ? value : []).flatMap((v) => { const o = object(v); const row = o && read(o); return row ? [row] : []; });
const asPart = (o: Record<string, unknown>): CombinePart | null =>
  typeof o.session === 'string' && typeof o.branch === 'string' && typeof o.sha === 'string' ? { session: o.session, items: strings(o.items), branch: o.branch, sha: o.sha, ...(strings(o.did).length ? { did: strings(o.did) } : {}) } : null;
const asAside = (o: Record<string, unknown>): CombineAside | null => (typeof o.session === 'string' ? { session: o.session, items: strings(o.items), why: typeof o.why === 'string' ? o.why : '', ...(o.settled === true ? { settled: true as const } : {}) } : null);
const COMBINE_STATES: readonly unknown[] = ['starting', 'combining', 'blocked', 'offered', 'nothing'] satisfies PlanCombine['state'][];

function asCombine(id: string, raw: unknown): PlanCombine | null {
  const o = object(raw);
  if (!o || typeof o.project !== 'string' || typeof o.at !== 'number' || !COMBINE_STATES.includes(o.state)) return null;
  const blocked = rows(o.blocked, asAside);
  return {
    id, project: o.project, track: typeof o.track === 'string' ? o.track : null, by: o.by === 'user' || o.by === 'kestrel' ? o.by : 'orchestrator', at: o.at, state: o.state as PlanCombine['state'],
    ...(typeof o.machine === 'string' ? { machine: o.machine } : {}), parts: rows(o.parts, asPart), left: rows(o.left, asAside), ...(blocked.length ? { blocked } : {}),
    ...(typeof o.why === 'string' ? { why: o.why } : {}), ...(o.opened === true ? { opened: true as const } : {}),
  };
}

/** The followup and part a field of a plan is; null for any other field. */
function planPart(key: string): { id: string; part: Part; key: string } | null {
  if (!key.startsWith('f|')) return null;
  const end = key.lastIndexOf('|');
  const m = /^p:([tlbisndwchmrgokq]):(.+)$/.exec(key.slice(end + 1));
  if (!m) return null;
  try {
    return { id: key.slice(2, end), part: m[1] as Part, key: decodeURIComponent(m[2]!) };
  } catch {
    return null;
  }
}

/** Every followup's plan, read in one pass over the book. */
export function plansOf(book: Fields): Map<string, FollowupPlan> {
  const out = new Map<string, FollowupPlan>();
  for (const [key, stamped] of Object.entries(book)) {
    if (!key.startsWith('f|') || !key.endsWith('|plan')) continue;
    const head = object(stamped[1]);
    if (!head || !STATES.includes(head.state)) continue;
    out.set(key.slice(2, -'|plan'.length), { state: head.state as PlanState, at: typeof head.at === 'number' ? head.at : 0, ...(typeof head.why === 'string' ? { why: head.why } : {}), tracks: {}, boxes: {}, places: {}, picks: {}, needs: {}, dates: {}, work: {} });
  }
  if (!out.size) return out;
  for (const [key, [, value]] of Object.entries(book)) {
    const part = value === null ? null : planPart(key);
    const plan = part && out.get(part.id);
    if (!part || !plan) continue;
    if (part.part === 't') { if (typeof value === 'number') plan.tracks[part.key] = value; }
    else if (part.part === 'l') { if (typeof value === 'string' && value) plan.names = { ...plan.names, [part.key]: value }; }
    else if (part.part === 'b') { const box = asBox(part.key, value); if (box) plan.boxes[part.key] = box; }
    else if (part.part === 'i') { const o = object(value); if (o && typeof o.box === 'string' && typeof o.at === 'number') plan.places[part.key] = { box: o.box, at: o.at }; }
    else if (part.part === 's') { if (PICKS.includes(value)) plan.picks[part.key] = value as PlanPick; }
    else if (part.part === 'n') plan.needs[part.key] = asNeeds(value);
    else if (part.part === 'd') { if (typeof value === 'string') plan.dates[part.key] = value; }
    else if (part.part === 'q') { if (typeof value === 'string') plan.chose = { ...plan.chose, [part.key]: value }; }
    else if (part.part === 'c') { const computers = strings(value); if (part.key === ALL && computers.length) plan.computers = computers; }
    else if (part.part === 'h') { if (typeof value === 'string') plan.holds = { ...plan.holds, [part.key]: value }; }
    else if (part.part === 'm') { const [hold, item] = [asByHand(value), heldItem(part.key)]; if (hold && item !== null) plan.byHand = { ...plan.byHand, [item]: [...(plan.byHand?.[item] ?? []), hold] }; }
    else if (part.part === 'g') { const combine = asCombine(part.key, value); if (combine) plan.combines = { ...plan.combines, [part.key]: combine }; }
    else if (part.part === 'o') { const lead = asLead(value); if (lead) plan.orchestrators = { ...plan.orchestrators, [part.key]: lead }; }
    else if (part.part === 'k') { const check = asCheck(value); if (check) plan.checks = { ...plan.checks, [part.key]: check }; }
    else if (part.part === 'r' && part.key === TEXT) { const said = asInstructions(value); if (said) plan.instructions = said; }
    else if (part.part === 'r') { const policy = part.key === POLICY ? asPolicy(value) : null; if (policy) plan.policy = policy; }
    else plan.work[part.key] = asWork(value);
  }
  return out;
}

export const planOf = (book: Fields, id: string): FollowupPlan | null => (book[planField(id)] ? plansOf(book).get(id) ?? null : null);

const boxValue = ({ id: _id, ...box }: PlanBox): FieldValue => ({ ...box, ...(box.skip ? { skip: [...box.skip] } : {}), ...(box.machines ? { machines: [...box.machines] } : {}) }) as FieldValue;

function fieldsOfPlan(id: string, plan: FollowupPlan | null): Record<string, FieldValue> {
  if (!plan) return {};
  const out: Record<string, FieldValue> = { [planField(id)]: { state: plan.state, at: plan.at, ...(plan.why ? { why: plan.why } : {}) } };
  for (const [key, at] of Object.entries(plan.tracks)) out[partField(id, 't', key)] = at;
  for (const [key, name] of Object.entries(plan.names ?? {})) out[partField(id, 'l', key)] = name;
  for (const [key, box] of Object.entries(plan.boxes)) out[partField(id, 'b', key)] = boxValue(box);
  for (const [key, place] of Object.entries(plan.places)) out[partField(id, 'i', key)] = { box: place.box, at: place.at };
  for (const [key, pick] of Object.entries(plan.picks)) out[partField(id, 's', key)] = pick;
  for (const [key, needs] of Object.entries(plan.needs)) if (needs.length) out[partField(id, 'n', key)] = needs.map((n) => ({ ...n }));
  for (const [key, mark] of Object.entries(plan.chose ?? {})) out[partField(id, 'q', key)] = mark;
  for (const [key, day] of Object.entries(plan.dates)) out[partField(id, 'd', key)] = day;
  for (const [key, work] of Object.entries(plan.work)) if (work.length) out[partField(id, 'w', key)] = work.map((w) => ({ ...w, items: [...w.items] }));
  if (plan.computers?.length) out[partField(id, 'c', ALL)] = [...plan.computers];
  for (const [key, why] of Object.entries(plan.holds ?? {})) out[partField(id, 'h', key)] = why;
  for (const [key, lead] of Object.entries(plan.orchestrators ?? {})) out[partField(id, 'o', key)] = { ...lead };
  for (const [key, check] of Object.entries(plan.checks ?? {})) out[partField(id, 'k', key)] = { ...check };
  if (plan.instructions) out[partField(id, 'r', TEXT)] = { ...plan.instructions };
  if (plan.policy) out[partField(id, 'r', POLICY)] = { ...plan.policy } as FieldValue;
  for (const [key, { id: _id, ...combine }] of Object.entries(plan.combines ?? {})) out[partField(id, 'g', key)] = { ...combine } as unknown as FieldValue;
  return out;
}

const same = (a: FieldValue | undefined, b: FieldValue | undefined): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The book with a followup's plan changed from `before` to `after`, only the parts that differ stamped. */
export function bookWithPlan(book: Fields, id: string, before: FollowupPlan | null, after: FollowupPlan | null, now: number): Fields {
  const [was, is] = [fieldsOfPlan(id, before), fieldsOfPlan(id, after)];
  const values: Record<string, FieldValue> = {};
  for (const [key, value] of Object.entries(is)) if (!same(was[key], value)) values[key] = value;
  for (const key of Object.keys(was)) if (!(key in is)) values[key] = null;
  return Object.keys(values).length ? stampSet(book, values, now) : book;
}

function asByHand(value: unknown): ByHand | null {
  const o = object(value);
  return o && typeof o.id === 'string' && typeof o.at === 'number' ? { id: o.id, at: o.at, ...(typeof o.session === 'string' ? { session: o.session } : {}) } : null;
}

/** An attempt's own field: two computers that hold one item before either hears of the other keep both holds. */
const heldKey = (item: string, attempt: string): string => `${encodeURIComponent(item)}:${encodeURIComponent(attempt)}`;
function heldItem(key: string): string | null {
  const end = key.indexOf(':');
  try {
    return end < 0 ? null : decodeURIComponent(key.slice(0, end));
  } catch {
    return null;
  }
}
export const byHandField = (id: string, item: string, attempt: string): string => partField(id, 'm', heldKey(item, attempt));
export const byHandValue = (hold: ByHand): FieldValue => ({ ...hold });

/** The user's own starts that were given an item, whether or not the followup has a plan yet. */
export function byHandsOf(book: Fields, id: string, item: string): ByHand[] {
  const prefix = byHandField(id, item, '');
  return Object.entries(book).flatMap(([key, [, value]]) => (key.startsWith(prefix) ? asByHand(value) ?? [] : []));
}

/** The book with an item held by an attempt, or (null) no longer by that one. */
export function bookWithByHand(book: Fields, id: string, item: string, attempt: string, hold: ByHand | null, now: number): Fields {
  const field = byHandField(id, item, attempt);
  return !hold && !asByHand(book[field]?.[1]) ? book : stampSet(book, { [field]: hold && byHandValue(hold) }, now);
}

/** The parts that name a project, which each computer has an id of its own for. */
const NAMES_PROJECT: readonly Part[] = ['b', 'g'];

/** The projects a followup's plan does work in, as this computer names them. */
export function planProjects(book: Fields): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [key, [, value]] of Object.entries(book)) {
    const part = value === null ? null : planPart(key);
    const project = part && NAMES_PROJECT.includes(part.part) ? object(value)?.project : null;
    if (part && typeof project === 'string') out.set(part.id, (out.get(part.id) ?? new Set()).add(project));
  }
  return out;
}

/** The boxes' and combinations' fields with each project named by `name`; only the ones that change. */
export function planProjectsRenamed(book: Fields, name: (project: string) => string | null): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const [key, [, value]] of Object.entries(book)) {
    const part = value === null ? null : planPart(key);
    const box = part && NAMES_PROJECT.includes(part.part) ? object(value) : null;
    if (typeof box?.project !== 'string') continue;
    const project = name(box.project);
    if (project !== box.project) out[key] = { ...box, project } as FieldValue;
  }
  return out;
}
