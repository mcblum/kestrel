// The workflows' book (Factories design, section 6): the account's workflow definitions, one set on every computer,
// merged per field ("There is always one set of things", CLAUDE.md). A book of its own beside the agents' book, carried
// in the same sync pass (connect/link/agents-sync.ts), because what stays here differs: an agent stays whole when any
// of its text has a key shape, a workflow likewise, but a workflow is also named by the runs every computer reads and
// is checked against the agents' book only when it runs, so keeping it apart leaves the agents' rules untouched. The keys:
//
//   xh|<id>        the head: { at, by }; null once deleted
//   xw|<id>        the computer that withdrew it (its project is kept off Kestrel Connect, or its text has a key shape)
//   x|<id>|def     its definition now: { version, text }, the text being `workflowText`'s canonical JSON
//   x|<id>|v|<n>   an earlier version: { version, text }, the last WORKFLOW_VERSIONS_KEPT
//   x|<id>|factory the factory it belongs to (shared/account-factories.ts); none, for one written before factories, is
//                  read as My factory. Kept apart from the definition, so moving it makes no version.
//   fi|<kind>      whether an input kind starts workflows (Settings → Factories → Inputs; shared/workflow-input.ts)
//
// The definition is kept as its canonical text rather than as an object because a field's value nests at most four
// levels (shared/arrangement.ts), and a workflow's stages nest deeper; the text is also what a version is compared and
// shown by. With no account the same book is used and nothing is sent. Pure and browser-safe.
import { keepFields, stampSet, boundFields, fieldFits, type Fields, type FieldValue } from '@kestrel/agent-contract/sidebar';
import { workflowText, parseWorkflow, STORED, type Workflow, type WorkflowInput } from '@kestrel/agent-contract/workflows';
import { computersById, type AccountComputers } from '@kestrel/agent-contract/computers';
import { holdsKey } from '@kestrel/agent-contract/projects';
import { MY_FACTORY_ID } from '@kestrel/agent-contract/factories';
import { INPUTS_OFF, isSwitchedKind, SWITCHED_INPUT_KINDS, type InputSwitches, type SwitchedInputKind } from '@kestrel/agent-contract/workflows';

export const WORKFLOWS_LIST = 'factories';
export const workflowsLabel = (machine: string): string => `factories|${machine}`;
/** The card `workflow_propose` raises (workflows/propose.ts). */
export const WORKFLOW_PROPOSAL_KIND = 'factory-proposal';
/** Who made a workflow before this computer had an account; adopted as this computer's id once it has one. */
export const LOCAL_WORKFLOW_MACHINE = 'local';

/** Earlier versions of a definition kept (as an agent's instructions are). */
export const WORKFLOW_VERSIONS_KEPT = 10;
/** Factories in the book. */
export const MAX_WORKFLOWS = 100;

export interface WorkflowHead {
  at: number;
  by: string;
}

export interface WorkflowVersion {
  version: number;
  workflow: Workflow;
  /** When it was saved: the stamp of the write that made it. */
  at: number;
}

/** A workflow as the book holds it. */
export interface AccountWorkflow {
  id: string;
  head: WorkflowHead;
  /** Its definition now, and its version. */
  def: Workflow;
  version: number;
  at: number;
  /** Earlier versions, newest first, at most WORKFLOW_VERSIONS_KEPT. */
  versions: WorkflowVersion[];
  /** The factory it belongs to, by id. */
  factory: string;
}

const ID = /^[\w-]{1,80}$/;
export const isWorkflowId = (id: unknown): id is string => typeof id === 'string' && ID.test(id);
const headKey = (id: string): string => `xh|${id}`;
export const workflowWithdrawalKey = (id: string): string => `xw|${id}`;
const prefix = (id: string): string => `x|${id}|`;
const defKey = (id: string): string => `${prefix(id)}def`;
const versionKey = (id: string, n: number): string => `${prefix(id)}v|${n}`;
const factoryKey = (id: string): string => `${prefix(id)}factory`;

const obj = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** A stored `{ version, text }` read back: the definition, or null when it cannot be read. */
function versionOf(value: unknown, at: number): WorkflowVersion | null {
  const v = obj(value);
  if (!v || !Number.isInteger(v.version) || (v.version as number) < 1 || typeof v.text !== 'string') return null;
  const parsed = parseWorkflow(v.text, STORED);
  return parsed.ok ? { version: v.version as number, workflow: parsed.workflow, at } : null;
}

const headOf = (value: unknown): WorkflowHead | null => {
  const v = obj(value);
  return v && typeof v.at === 'number' && typeof v.by === 'string' ? { at: v.at, by: v.by } : null;
};

export function workflowOf(book: Fields, id: string): AccountWorkflow | null {
  const head = headOf(book[headKey(id)]?.[1]);
  const current = book[defKey(id)];
  const now = current ? versionOf(current[1], current[0]) : null;
  if (!head || !now) return null;
  const versions = Object.entries(book)
    .filter(([key]) => key.startsWith(`${prefix(id)}v|`))
    .flatMap(([, [at, value]]) => versionOf(value, at) ?? [])
    .filter((v) => v.version < now.version)
    .sort((a, b) => b.version - a.version)
    .slice(0, WORKFLOW_VERSIONS_KEPT);
  const factory = book[factoryKey(id)]?.[1];
  return { id, head, def: now.workflow, version: now.version, at: now.at, versions, factory: typeof factory === 'string' && ID.test(factory) ? factory : MY_FACTORY_ID };
}

/** Every workflow, newest first. */
export function workflowsOf(book: Fields): AccountWorkflow[] {
  return Object.keys(book)
    .filter((key) => key.startsWith('xh|'))
    .flatMap((key) => workflowOf(book, key.slice(3)) ?? [])
    .sort((a, b) => b.head.at - a.head.at || a.id.localeCompare(b.id));
}

/** One of a workflow's versions, the current or a kept earlier one. */
export function workflowVersion(f: AccountWorkflow, version: number): Workflow | null {
  return f.version === version ? f.def : (f.versions.find((v) => v.version === version)?.workflow ?? null);
}

/**
 * A definition saved: a new workflow (version 1) in `factory`, or the next version of one, the one before kept. The same
 * book when the canonical text did not change.
 */
export function bookWithWorkflow(book: Fields, id: string, head: WorkflowHead, def: Workflow, now: number, factory: string = MY_FACTORY_ID): Fields {
  const existing = workflowOf(book, id);
  const text = workflowText(def);
  if (!existing) return stampSet(book, { [headKey(id)]: { at: head.at, by: head.by }, [defKey(id)]: { version: 1, text }, [factoryKey(id)]: factory }, now);
  if (workflowText(existing.def) === text) return book;
  const before: FieldValue = { version: existing.version, text: workflowText(existing.def) };
  const drop = existing.versions.slice(WORKFLOW_VERSIONS_KEPT - 1).map((v) => versionKey(id, v.version));
  const trimmed = drop.length > 0 ? keepFields(book, (key) => !drop.includes(key)) : book;
  return stampSet(trimmed, { [versionKey(id, existing.version)]: before, [defKey(id)]: { version: existing.version + 1, text } }, now);
}

/**
 * The inputs a workflow's current definition still names from before they moved to its factory (a session's left out),
 * by workflow: what factories/service.ts moves once (shared/factory-inputs.ts `movedInputs`).
 */
export function legacyInputsOf(book: Fields): { workflow: AccountWorkflow; inputs: WorkflowInput[] }[] {
  return workflowsOf(book).flatMap((w) => {
    const v = obj(book[defKey(w.id)]?.[1]);
    const parsed = typeof v?.text === 'string' ? parseWorkflow(v.text, STORED) : null;
    return parsed?.ok && parsed.legacyInputs.length > 0 ? [{ workflow: w, inputs: parsed.legacyInputs }] : [];
  });
}

/** The book with a workflow's definition written again without the inputs it named, at the same version (nothing else changed). */
export function bookWithoutLegacyInputs(book: Fields, id: string, now: number): Fields {
  const w = workflowOf(book, id);
  const v = obj(book[defKey(id)]?.[1]);
  if (!w || !v || v.text === workflowText(w.def)) return book;
  return stampSet(book, { [defKey(id)]: { version: w.version, text: workflowText(w.def) } }, now);
}

/**
 * The book with every definition that names a computer by its display name, the kept earlier versions too, naming it by
 * its id: at the same version, nothing else of the text touched. Only from the account's list as really read, and a name
 * that means no computer, or more than one, stays. The stamp is one after the write it carries on, not the time now, so
 * several computers doing it write the same and any real edit made since wins. The same book when there is nothing to move.
 */
export function bookWithComputersById(book: Fields, account: AccountComputers): Fields {
  if (account.state !== 'read') return book;
  const moved = Object.entries(book).flatMap(([key, [, value]]): [string, FieldValue][] => {
    const v = /^x\|[^|]+\|(?:def|v\|\d+)$/.test(key) ? obj(value) : null;
    const text = typeof v?.text === 'string' ? textWithComputersById(v.text, account) : null;
    return v && text !== null ? [[key, { version: v.version as number, text }]] : [];
  });
  return moved.length > 0 ? stampSet(book, Object.fromEntries(moved), 0) : book;
}

function textWithComputersById(text: string, account: AccountComputers): string | null {
  let def: Record<string, unknown> | null;
  try {
    def = obj(JSON.parse(text));
  } catch {
    return null;
  }
  if (!def || !Array.isArray(def.on) || !def.on.every((ref) => typeof ref === 'string')) return null;
  const on = def.on as string[];
  const ids = computersById(on, account);
  return ids.length === on.length && ids.every((id, n) => id === on[n]) ? null : JSON.stringify({ ...def, on: ids }, null, 2);
}

export function bookWithoutWorkflow(book: Fields, id: string, now: number): Fields {
  return stampSet(keepFields(book, (key) => !key.startsWith(prefix(id))), { [headKey(id)]: null, ...(book[workflowWithdrawalKey(id)] ? { [workflowWithdrawalKey(id)]: null } : {}) }, now);
}

// ---- what travels ------------------------------------------------------------------------------------------------------

export interface WorkflowPrivacy {
  /** Project ids and repository keys kept off Kestrel Connect. */
  keptOff: readonly string[];
  me: string;
}

/** Whether a workflow stays on this computer: for a project kept off Kestrel Connect, or a key shape in any version. */
export function workflowStays(f: AccountWorkflow, privacy: WorkflowPrivacy): boolean {
  if (f.def.project !== 'all' && privacy.keptOff.includes(f.def.project)) return true;
  return [f.def, ...f.versions.map((v) => v.workflow)].some((d) => holdsKey(workflowText(d)));
}

const workflowIdOf = (key: string): string | undefined => /^(?:xh\||xw\||x\|)([^|]+)/.exec(key)?.[1];

/**
 * The book as this computer keeps it: only the fields of workflows that exist (a deleted one's head kept as its
 * tombstone) and its versions within their bound. With `privacy`, a workflow that stays here is marked withdrawn by this
 * computer, one another computer withdrew is dropped, and one made before there was an account is adopted as this
 * computer's.
 */
export function keptWorkflows(book: Fields, privacy?: WorkflowPrivacy, now = 0): Fields {
  const marks: Record<string, FieldValue> = {};
  const live = new Map<string, AccountWorkflow>();
  for (const f of workflowsOf(book)) {
    if (privacy) {
      const by = book[workflowWithdrawalKey(f.id)]?.[1];
      if (typeof by === 'string' && by !== privacy.me) continue;
      if (workflowStays(f, privacy)) marks[workflowWithdrawalKey(f.id)] = privacy.me;
      else if (by === privacy.me) marks[workflowWithdrawalKey(f.id)] = null;
    }
    live.set(f.id, f);
  }
  const bounded = keepFields(book, (key, stamped) => {
    if (key.startsWith(SWITCH)) return isSwitchedKind(key.slice(SWITCH.length)) && (stamped[1] === null || typeof stamped[1] === 'boolean');
    const id = workflowIdOf(key);
    if (!id) return false;
    if (key.startsWith('xw|')) return live.has(id) && (stamped[1] === null || typeof stamped[1] === 'string');
    if (key === headKey(id) && stamped[1] === null) return true;
    const f = live.get(id);
    if (!f) return false;
    if (key === headKey(id) || key === defKey(id)) return true;
    if (key === factoryKey(id)) return typeof stamped[1] === 'string';
    return f.versions.some((v) => versionKey(id, v.version) === key);
  });
  if (!privacy) return bounded;
  const changes: Record<string, FieldValue> = Object.fromEntries(Object.entries(marks).filter(([key, value]) => book[key]?.[1] !== value));
  for (const f of live.values()) {
    if (f.head.by === LOCAL_WORKFLOW_MACHINE && !workflowStays(f, privacy)) changes[headKey(f.id)] = { at: f.head.at, by: privacy.me };
  }
  return Object.keys(changes).length > 0 ? stampSet(bounded, changes, now) : bounded;
}

/** What of the book may leave this computer: every workflow that does not stay here. */
export function travellingWorkflows(book: Fields, privacy: WorkflowPrivacy): Fields {
  const blocked = new Set(workflowsOf(book).filter((f) => workflowStays(f, privacy) || typeof book[workflowWithdrawalKey(f.id)]?.[1] === 'string').map((f) => f.id));
  for (const [key, stamped] of Object.entries(book)) if (!fieldFits(key, stamped) && workflowIdOf(key)) blocked.add(workflowIdOf(key)!);
  return boundFields(keepFields(keptWorkflows(book), (key) => key.startsWith('xw|') || !blocked.has(workflowIdOf(key)!)));
}

/** The account's fields as this computer keeps them: what arrives is held to the same rule as what leaves. */
export const arrivingWorkflows = (book: Fields, privacy: WorkflowPrivacy): Fields => travellingWorkflows(book, privacy);

// ---- the inputs' switches (Settings → Factories → Inputs) ----------------------------------------------------------------

const SWITCH = 'fi|';

/** Which input kinds start workflows: each off until switched on. The account's, as the rest of the book is. */
export function inputSwitchesOf(book: Fields): InputSwitches {
  return Object.fromEntries(SWITCHED_INPUT_KINDS.map((kind) => [kind, book[`${SWITCH}${kind}`]?.[1] === true])) as InputSwitches;
}

export function bookWithInputSwitch(book: Fields, kind: SwitchedInputKind, on: boolean, now: number): Fields {
  return inputSwitchesOf(book)[kind] === on && book[`${SWITCH}${kind}`] ? book : stampSet(book, { [`${SWITCH}${kind}`]: on }, now);
}

export { INPUTS_OFF };
