import { STORE_NAME_PROBLEM, storeName } from './factory-store-names.ts';
// A factory's inputs (Factories design, section 16: "Essentially {n} inputs, a foreman who routes, many workflows, human
// gates"; as built in section 15, "Inputs at the factory, named addresses and arrivals"). What starts work belongs to the
// factory, not to a workflow: a schedule, a ticket, a pull request or an incoming hook, each a field of the factories'
// book of its own, so two computers changing two inputs both keep their change and removing one never touches another:
//
//   f|<factory>|i|<input>   the input as JSON text: { name, on, pin, collect, spec, at }; null once removed
//
// An input may name a workflow (and a project) of its factory outright (its `pin`): then what arrives through it goes
// there and the foreman is not asked. A collection stores what arrives. Otherwise the foreman routes it. The Nest takes no inputs. A hook is an input
// like any other: a factory has as many as it likes, each with its own short name, address, secret, signature check,
// de-duplication field and switch (workflows/inputs/hooks-service.ts makes them). Every refusal is worded here. Pure and
// browser-safe.
import type { Fields, FieldValue } from '../sidebar/arrangement.ts';
import { stampSet } from '../sidebar/arrangement.ts';
import { holdsKey } from '../projects/project-material-record.ts';
import { NEST_ID, NEST_NAME } from './factory-ids.ts';
import { inputWhat, readInput, type HookInput, type PullRequestInput, type ScheduleInput, type SwitchedInputKind, type TicketInput, type InputSwitches, inputOffReason, isSwitchedKind } from '../workflows/workflow-input.ts';
import type { WorkflowInput } from '../workflows/workflow.ts';
import { checkAnswers, looseAnswers, type Answers, type Field } from '../workflows/workflow-fields.ts';

/** What one input of a factory is, in its kind's shape (shared/workflow-input.ts `readInput`). */
export type FactoryInputSpec = ScheduleInput | TicketInput | PullRequestInput | HookInput;

/** Where an input always sends what arrives: a workflow of its factory, and the project (null: the workflow's own, or the one the arrival names). */
export interface InputPin {
  workflow: string;
  project: string | null;
  /** Its saved answers to the workflow's options, which every run it starts is started with. */
  options?: Answers;
}

export interface FactoryInput {
  /** Its id in the book, made here; not a secret. */
  id: string;
  factory: string;
  /** The short name the user gave it, unique within the factory ("GlitchTip", "Support form"). */
  name: string;
  /** Its own switch, beside the kind's in Settings → Factories → Inputs. */
  on: boolean;
  pin: InputPin | null;
  collect?: string;
  spec: FactoryInputSpec;
  /** When it was made. */
  at: number;
}

// ---- bounds (changed only with the doc) -------------------------------------------------------------------------------

/** Inputs in one factory, every kind together. */
export const FACTORY_INPUTS_MAX = 40;
export const INPUT_NAME_MAX = 40;
const INPUT_ID = /^[A-Za-z0-9_-]{4,40}$/;
export const isInputId = (id: unknown): id is string => typeof id === 'string' && INPUT_ID.test(id);

const prefixOf = (factory: string): string => `f|${factory}|i|`;
export const inputKey = (factory: string, id: string): string => `${prefixOf(factory)}${id}`;
/** The factory and input ids of a key in the book, or null when it is no input's. */
export const inputKeyParts = (key: string): { factory: string; id: string } | null => {
  const m = /^f\|([^|]+)\|i\|([^|]+)$/.exec(key);
  return m && isInputId(m[2]) ? { factory: m[1]!, id: m[2]! } : null;
};

const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** The spec read in its kind's shape: a session or Slack is no input of a factory. Throws with the reason. */
function specOf(raw: unknown): FactoryInputSpec {
  const v = obj(raw);
  if (!isSwitchedKind(v.kind)) throw new Error(`say what kind of input it is: one of schedule, ticket, pull-request or hook.`);
  return readInput(v as WorkflowInput, 'the input') as FactoryInputSpec;
}

/** A pin as it is stored, whatever was sent: a workflow named, an empty or missing project as null; null when it names no workflow. */
export const pinOf = (raw: unknown): InputPin | null => {
  const v = obj(raw);
  const options = looseAnswers(v.options);
  return typeof v.workflow === 'string' && v.workflow ? { workflow: v.workflow, project: typeof v.project === 'string' && v.project ? v.project : null, ...(Object.keys(options).length ? { options } : {}) } : null;
};

/** A stored input read back, or null when it cannot be read. */
export function inputOfField(key: string, value: unknown, at = 0): FactoryInput | null {
  const parts = inputKeyParts(key);
  if (!parts || typeof value !== 'string') return null;
  try {
    const v = obj(JSON.parse(value));
    if (typeof v.name !== 'string' || !v.name) return null;
    return { id: parts.id, factory: parts.factory, name: v.name.slice(0, INPUT_NAME_MAX), on: v.on !== false, pin: pinOf(v.pin), ...(typeof v.collect === 'string' && storeName(v.collect) ? { collect: v.collect } : {}), spec: specOf(v.spec), at: typeof v.at === 'number' ? v.at : at };
  } catch {
    return null;
  }
}

/** A factory's inputs, the oldest first. */
export function factoryInputsOf(book: Fields, factory: string): FactoryInput[] {
  const start = prefixOf(factory);
  return Object.entries(book)
    .flatMap(([k, [at, value]]) => (k.startsWith(start) ? (inputOfField(k, value, at) ?? []) : []))
    .sort((a, b) => a.at - b.at || a.name.localeCompare(b.name))
    .slice(0, FACTORY_INPUTS_MAX);
}

/** Every factory's inputs. */
export function allFactoryInputs(book: Fields): FactoryInput[] {
  const factories = new Set(Object.keys(book).flatMap((k) => (k.startsWith('fh|') && book[k]?.[1] ? [k.slice(3)] : [])));
  return [...factories].flatMap((f) => factoryInputsOf(book, f));
}

/** The text an input is stored as. */
export const storedInput = (i: Pick<FactoryInput, 'name' | 'on' | 'pin' | 'collect' | 'spec' | 'at'>): string => JSON.stringify({ name: i.name, on: i.on, pin: i.pin, collect: i.collect, spec: i.spec, at: i.at });

export const bookWithInput = (book: Fields, input: FactoryInput, now: number): Fields => {
  const text = storedInput(input);
  return book[inputKey(input.factory, input.id)]?.[1] === text ? book : stampSet(book, { [inputKey(input.factory, input.id)]: text }, now);
};

export const bookWithoutInput = (book: Fields, factory: string, id: string, now: number): Fields =>
  book[inputKey(factory, id)]?.[1] === undefined || book[inputKey(factory, id)]?.[1] === null ? book : stampSet(book, { [inputKey(factory, id)]: null as FieldValue }, now);

// ---- refusals ----------------------------------------------------------------------------------------------------------

/** What an input is checked against: its factory and the workflows there are. */
export interface InputContext {
  factory: { id: string; name: string; projects: readonly string[]; builtIn?: true } | null;
  /** The factory's other inputs (a twin name is refused). */
  others: readonly Pick<FactoryInput, 'id' | 'name'>[];
  /** Every workflow, with the factory it is in, its project ('all' or a repository key) and its options. */
  workflows: readonly { id: string; name: string; factory: string; project: string; options?: readonly Field[] }[];
}

export const NEST_TAKES_NO_INPUTS = `${NEST_NAME} takes no inputs: what arrives goes to a factory of yours, whose foreman routes it. Give the input to one of your factories.`;

/** Why a name cannot be an input's in this factory; null when it can. */
export function inputNameProblem(name: unknown, others: InputContext['others'], self: string | null = null): string | null {
  if (typeof name !== 'string' || !name.trim()) return 'Give the input a short name, such as the service that sends to it.';
  const n = name.trim();
  if (n.length > INPUT_NAME_MAX) return `An input's name can be at most ${INPUT_NAME_MAX} characters.`;
  if (/[\n\r|]/.test(n)) return 'An input\'s name is one line, without "|".';
  if (holdsKey(n)) return 'That name looks like it holds a secret (a key or a token). Name the input after what sends to it instead.';
  const twin = others.find((o) => o.id !== self && o.name.toLowerCase() === n.toLowerCase());
  return twin ? `This factory already has an input called "${twin.name}". Give this one another name.` : null;
}

/** Why a pin cannot be this input's; null when it can (or there is none). */
export function pinProblem(pin: InputPin | null, ctx: InputContext): string | null {
  if (!pin || !ctx.factory) return null;
  const f = ctx.factory;
  const w = ctx.workflows.find((x) => x.id === pin.workflow) ?? ctx.workflows.find((x) => x.name.toLowerCase() === pin.workflow.toLowerCase());
  const mine = ctx.workflows.filter((x) => x.factory === f.id);
  if (!w || w.factory !== f.id) return `${pin.workflow} is not a workflow of ${f.name}. Send it to one of ${mine.map((x) => x.name).join(', ') || 'its workflows (it has none yet)'}, or to the foreman.`;
  if (pin.project !== null && !f.projects.includes(pin.project)) return `${pin.project} is not a project of ${f.name}. Choose one of ${f.projects.join(', ') || 'its projects (it has none yet)'}.`;
  if (pin.project !== null && w.project !== 'all' && w.project !== pin.project) return `${w.name} works only in ${w.project}, so an input sending to it cannot name ${pin.project}.`;
  // The saved answers are checked against the workflow's options now; a required one left out is asked of the person.
  const options = pin.options;
  if (options !== undefined) {
    const read = checkAnswers(w.options ?? [], options, `The answers ${w.name} is started with`, true);
    if (!read.ok) return read.problem;
  }
  return null;
}

/**
 * Why an input, as the routes and the migration give it, cannot be saved in this factory; null when it can. `raw`:
 * { name, on?, pin?, spec }.
 */
export function factoryInputProblem(raw: unknown, ctx: InputContext, self: string | null = null): string | null {
  if (!ctx.factory) return 'There is no such factory.';
  if (ctx.factory.builtIn || ctx.factory.id === NEST_ID) return NEST_TAKES_NO_INPUTS;
  const v = obj(raw);
  const name = inputNameProblem(v.name, ctx.others, self);
  if (name) return name;
  if (self === null && ctx.others.length >= FACTORY_INPUTS_MAX) return `A factory can have at most ${FACTORY_INPUTS_MAX} inputs.`;
  if (v.on !== undefined && typeof v.on !== 'boolean') return 'Say whether the input is on: true or false.';
  try {
    specOf(v.spec);
  } catch (error) {
    return `The input "${String(v.name).trim()}": ${(error as Error).message}`;
  }
  if (holdsKey(JSON.stringify(v.spec ?? null))) return 'The input looks like it holds a secret (a key or a token). Secrets are kept in Settings, never in an input.';
  if (v.pin !== undefined && v.pin !== null && !pinOf(v.pin)) return 'Name the workflow it always goes to, or leave the pin out to send it to the foreman.';
  if (v.collect !== undefined && v.collect !== null) {
    if (typeof v.collect !== 'string' || !storeName(v.collect)) return STORE_NAME_PROBLEM;
    if (holdsKey(v.collect)) return 'The collection name looks like a key.';
    if (v.pin !== undefined && v.pin !== null) return 'Choose a collection or a workflow for the input.';
  }
  return pinProblem(pinOf(v.pin), ctx);
}

/** An input that passed `factoryInputProblem`, as it is stored. The pin names the workflow by id. */
export function cleanInput(raw: unknown, ids: { id: string; factory: string; at: number }, workflows: InputContext['workflows']): FactoryInput {
  const v = obj(raw);
  const pin = pinOf(v.pin);
  const w = pin ? (workflows.find((x) => x.id === pin.workflow) ?? workflows.find((x) => x.name.toLowerCase() === pin.workflow.toLowerCase())) : undefined;
  return { ...ids, name: (v.name as string).trim(), on: v.on !== false, pin: pin && w ? { workflow: w.id, project: pin.project, ...(pin.options ? { options: pin.options } : {}) } : null, ...(typeof v.collect === 'string' ? { collect: v.collect } : {}), spec: specOf(v.spec) };
}

// ---- where what arrived goes -------------------------------------------------------------------------------------------

/**
 * Where an input pins what arrived through it: the workflow, and the project (the pin's; else the workflow's own; else the
 * one the arrival is about, when the factory has it). Null when it is not pinned, or the pin cannot say a project: the
 * foreman is asked then.
 */
export function pinnedRoute(input: Pick<FactoryInput, 'pin'>, arrivalRepository: string | null, workflow: { project: string } | null, factoryProjects: readonly string[]): { workflow: string; project: string; options?: Answers } | null {
  if (!input.pin || !workflow) return null;
  const project = input.pin.project ?? (workflow.project !== 'all' ? workflow.project : arrivalRepository && factoryProjects.includes(arrivalRepository) ? arrivalRepository : null);
  return project ? { workflow: input.pin.workflow, project, ...(input.pin.options ? { options: input.pin.options } : {}) } : null;
}

/**
 * The project a pin sends work to whatever arrives: its own, else the one its workflow is tied to; null when the
 * workflow is for every project and the arrival says which. The one rule for "is this pinned to a kept-off project".
 */
export function pinnedProject(pin: InputPin, workflowProject: string | null): string | null {
  return pin.project || (workflowProject && workflowProject !== 'all' ? workflowProject : null);
}

/** Why an input starts nothing now (its own switch, or its kind's), or null. */
export function factoryInputOff(input: Pick<FactoryInput, 'on' | 'spec' | 'name'>, switches: InputSwitches): string | null {
  if (!input.on) return `"${input.name}" is switched off.`;
  return inputOffReason(input.spec.kind as SwitchedInputKind, switches);
}

/**
 * An input as words, for `factory_read`, the factory's page and a phone: its name, what it takes, and where it goes.
 * Never a hook's address, id or secret.
 */
export function inputWords(input: FactoryInput, workflowName: (id: string) => string | null): string {
  const what = inputWhat(input.spec).replace(/^An incoming hook.*$/, 'An incoming address');
  const signed = input.spec.kind === 'hook' && input.spec.signature ? ', signed by the sender' : '';
  const where = input.pin ? `always goes to ${workflowName(input.pin.workflow) ?? 'a workflow that is gone'}${input.pin.project ? ` in ${input.pin.project}` : ''}` : input.collect ? `collects into ${input.collect}` : 'goes to the foreman';
  return `${input.name}: ${what}${signed}; ${where}${input.on ? '' : ' (switched off)'}.`;
}

// ---- moving the inputs written in a workflow's definition before factories had them --------------------------------------

/** A workflow whose stored definition still names inputs, as the migration reads it. */
export interface LegacyInputs {
  workflow: { id: string; name: string; factory: string; project: string };
  inputs: readonly WorkflowInput[];
}

const KIND_NAMES: Record<SwitchedInputKind, string> = { schedule: 'schedule', ticket: 'tickets', 'pull-request': 'review requests', hook: 'address' };

/**
 * The inputs a workflow's definition carried, as inputs of its factory pinned to it (and to its project, when it has
 * one). The ids come from the workflow and the input's place, so moving them again, or on two computers at once, makes
 * the same inputs; one already there is left as it is. A session's input is no input of a factory: every workflow can be
 * started from a session. Pure.
 */
export function movedInputs(legacy: LegacyInputs, existing: readonly FactoryInput[], at: number): FactoryInput[] {
  const out: FactoryInput[] = [];
  const names = existing.filter((e) => e.factory === legacy.workflow.factory).map((e) => ({ id: e.id, name: e.name }));
  legacy.inputs.forEach((raw, n) => {
    if (!isSwitchedKind(raw.kind)) return;
    const id = `w-${legacy.workflow.id}-${n}`.slice(0, 40).replace(/[^A-Za-z0-9_-]/g, '-');
    if (existing.some((e) => e.factory === legacy.workflow.factory && e.id === id)) return;
    let spec: FactoryInputSpec;
    try {
      spec = specOf(raw);
    } catch {
      return;
    }
    const base = `${legacy.workflow.name} ${KIND_NAMES[raw.kind]}`.slice(0, INPUT_NAME_MAX).trim();
    let name = base;
    for (let k = 2; names.some((o) => o.name.toLowerCase() === name.toLowerCase()); k++) name = `${base.slice(0, INPUT_NAME_MAX - 3)} ${k}`;
    names.push({ id, name });
    out.push({ id, factory: legacy.workflow.factory, name, on: true, pin: { workflow: legacy.workflow.id, project: legacy.workflow.project === 'all' ? null : legacy.workflow.project }, spec, at });
  });
  return out;
}
