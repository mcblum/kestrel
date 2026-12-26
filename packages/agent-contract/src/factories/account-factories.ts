// The factories' book (Factories design, section 16; as built in section 15, "The factory level"): the account's
// factories, one set on every computer, merged per field ("There is always one set of things", CLAUDE.md). A factory is
// the whole thing for a product or an area: its name, what it is for, the projects it covers (by repository key; a
// project may be in several), its context (instructions and files), its foreman, and its settings. Its agents and
// workflows name it in their own books. Each field is a field of its own, so two computers changing different parts of
// one factory both keep their change. The keys:
//
//   fh|<id>             the head: { at, by }; null once deleted
//   fw|<id>             the computer that withdrew it (every project kept off Kestrel Connect, or a key shape in its text)
//   f|<id>|name         its name
//   f|<id>|purpose      what it is for
//   f|<id>|p|<key>      true while the project with this repository key is in it; null once taken out
//   f|<id>|context      its instructions (bounded as a project's are)
//   f|<id>|files        its file list (names, sizes, hashes); the bytes follow the attachments switch
//   f|<id>|foreman      { runner, fallbacks, instructions }: who reads what comes in (its behaviour is a later part)
//   f|<id>|settings     { foremanAsks }: whether the foreman asks before every start, or only when it cannot tell
//   f|<id>|ver          the version of its definition now
//   f|<id>|v|<n>        an earlier version (its name, purpose, context, foreman and settings), the last FACTORY_VERSIONS_KEPT
//   fd|<key>            the factory that is this project's default, or null: at most one per project, by construction
//   f|<id>|i|<input>    one of its inputs (shared/factory-inputs.ts), as JSON text; null once removed
//   f|<id>|c|<template> one of its card templates (shared/factory-card-library.ts), as JSON text; null once removed
//
// A version holds no projects: a project kept off Kestrel Connect is never named off this computer, and a version
// travels whole. A factory whose every project is kept off, or with a key shape in any of its text, stays on its
// computer; one with some kept-off projects travels without naming them (their `p|` and `fd|` fields stay here).
// The Nest is built in (`NEST`), listed with the account's and never in the book. Pure and browser-safe.
import { boundFields, fieldFits, keepFields, sameValue, stampSet, type Fields, type FieldValue } from '../sidebar/arrangement.ts';
import { repositoryKey } from './knowledge.ts';
import { holdsKey } from '../projects/project-material-record.ts';
import { PROJECT_INSTRUCTIONS_MAX } from '../projects/project-instructions.ts';
import { presetRoleOf, type RoleDef } from '../core/roles.ts';
import { MAX_FALLBACKS, orchestratorsOf, presetForRole, type WhoDoesWhat } from '../agents/who-does-what.ts';
import { isSelectableAgent } from '../core/model.ts';
import type { AccountAgent, AgentFile, AgentRunner } from './account-agents.ts';
import { MY_FACTORY_ID, MY_FACTORY_NAME, NEST_ID, NEST_NAME, NEST_REFUSAL } from './factory-ids.ts';
import { inputKeyParts, inputOfField } from './factory-inputs.ts';
import { cardKeyParts, cardOfField } from './factory-card-library.ts';

export { MY_FACTORY_ID, MY_FACTORY_NAME, NEST_ID, NEST_NAME, NEST_REFUSAL };

/** The list and label of each computer's record. `factories` is the workflows' book's list, from before the rename. */
export const FACTORIES_LIST = 'factory-book';
export const factoriesLabel = (machine: string): string => `factory-book|${machine}`;
/** The card `factory_propose` raises (factories/tools.ts). `factory-proposal` is the workflows' card, from before the rename. */
export const FACTORY_PROPOSAL_KIND = 'factory-change';
/** Who made a factory before this computer had an account; adopted as this computer's id once it has one. */
export const LOCAL_FACTORY_MACHINE = 'local';

// ---- bounds (changed only with the doc) -------------------------------------------------------------------------------

export const MAX_FACTORIES = 50;
export const FACTORY_NAME_MAX = 60;
export const FACTORY_PURPOSE_MAX = 500;
/** A factory's context, as a project's instructions are bounded. */
export const FACTORY_CONTEXT_MAX = PROJECT_INSTRUCTIONS_MAX;
export const FOREMAN_INSTRUCTIONS_MAX = 4_000;
export const FACTORY_PROJECTS_MAX = 100;
export const FACTORY_FILES_MAX = 50;
export const FACTORY_VERSIONS_KEPT = 10;
/** Factories named in a standing instruction, one line each. */
export const FACTORIES_LISTED = 8;
/** How much of a factory's purpose a standing instruction's line carries. */
export const FACTORY_LINE_PURPOSE = 160;

export const FOREMAN_ASKS = ['unsure', 'always'] as const;
export type ForemanAsks = (typeof FOREMAN_ASKS)[number];
/** Until the user chooses, the foreman asks only when it cannot tell (section 16). */
export const DEFAULT_FOREMAN_ASKS: ForemanAsks = 'unsure';

// ---- the records -----------------------------------------------------------------------------------------------------

export interface Foreman {
  /** Who runs it: a preset or an agent, model and effort, as an agent's runner; null for the Orchestrate role's preset. */
  runner: AgentRunner | null;
  fallbacks: AgentRunner[];
  instructions: string;
}

export interface FactorySettings {
  foremanAsks: ForemanAsks;
  /**
   * Whether one foreman session is reused across what arrives (the default), compacted before a turn as a reused
   * scheduled job's session is; off, each arrival gets a session of its own (factories/foreman.ts).
   */
  foremanReuses: boolean;
}

/** What a version of a factory holds: everything but its projects and files. */
export interface FactoryText {
  name: string;
  purpose: string;
  context: string;
  foreman: Foreman;
  settings: FactorySettings;
}

export interface FactoryVersion {
  version: number;
  text: FactoryText;
  /** When it was set aside. */
  at: number;
}

export interface FactoryHead {
  at: number;
  by: string;
}

/** A factory as the book holds it, or The Nest. */
export interface AccountFactory extends FactoryText {
  id: string;
  head: FactoryHead;
  /** Its projects, by repository key, sorted. */
  projects: string[];
  files: AgentFile[];
  version: number;
  /** Earlier versions, newest first. */
  versions: FactoryVersion[];
  /** The Nest: built into Kestrel, never in the book. */
  builtIn?: true;
}

export const NO_FOREMAN: Foreman = { runner: null, fallbacks: [], instructions: '' };
export const DEFAULT_SETTINGS: FactorySettings = { foremanAsks: DEFAULT_FOREMAN_ASKS, foremanReuses: true };

/** The built-in factory. It has no projects, agents, foreman or inputs; the built-in workflows are its. */
export const NEST: AccountFactory = {
  id: NEST_ID,
  head: { at: 0, by: 'Kestrel' },
  name: NEST_NAME,
  purpose: 'Built into Kestrel: the workflows every session can use in any project, such as the pull request workflow.',
  context: '',
  foreman: NO_FOREMAN,
  settings: DEFAULT_SETTINGS,
  projects: [],
  files: [],
  version: 1,
  versions: [],
  builtIn: true,
};

const ID = /^[\w-]{1,80}$/;
export const isFactoryId = (id: unknown): id is string => typeof id === 'string' && ID.test(id);
/** Where a factory's head is kept in the book: null once deleted. */
export const factoryHeadKey = (id: string): string => `fh|${id}`;
const headKey = factoryHeadKey;
export const factoryWithdrawalKey = (id: string): string => `fw|${id}`;
const prefix = (id: string): string => `f|${id}|`;
const key = (id: string, part: string): string => `${prefix(id)}${part}`;
const projectKey = (id: string, repo: string): string => `${prefix(id)}p|${repo}`;
const versionKey = (id: string, n: number): string => `${prefix(id)}v|${n}`;
const defaultKey = (repo: string): string => `fd|${repo}`;
/** The parts of a factory that are its text, each a field of its own. */
const TEXT_PARTS = ['name', 'purpose', 'context', 'foreman', 'settings'] as const;
type TextPart = (typeof TEXT_PARTS)[number];

const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const asValue = (value: unknown): FieldValue => value as FieldValue;
/** Whether a text is a repository key as Kestrel makes them (shared/knowledge.ts `repositoryKey`). */
export const isRepositoryKey = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 300 && !value.includes('|') && repositoryKey(`https://${value}`) === value;

/**
 * Why a registered project cannot be chosen for a factory, and what makes it choosable, worded once for New factory and
 * Manage projects (design/new-factory): a factory names its projects by repository key, so a project with no git remote
 * is in no factory.
 */
export const NO_REPOSITORY_WORDS = 'No Git remote. Add a remote to its repository to select it here.';

/** Whether a project, by its repository keys, may be chosen for a factory: by its first key, or not, with the reason. */
export function factoryProjectChoice(keys: readonly string[]): { key: string; reason: null } | { key: null; reason: string } {
  const key = keys.find(isRepositoryKey);
  return key ? { key, reason: null } : { key: null, reason: NO_REPOSITORY_WORDS };
}

// ---- refusals --------------------------------------------------------------------------------------------------------

function runnerProblem(value: unknown, what: string): string | null {
  const v = obj(value);
  if ('preset' in v) return typeof v.preset === 'string' && v.preset.trim() && v.preset.length <= 60 && !('agent' in v) && (v.id === undefined || isFactoryId(v.id)) ? null : `${what}: name a preset, or an agent, model and effort.`;
  if (!isSelectableAgent(v.agent)) return `${what}: choose the agent it runs on.`;
  if (typeof v.model !== 'string' || v.model.length > 200 || typeof v.effort !== 'string' || v.effort.length > 200) return `${what}: its model or effort cannot be read.`;
  return null;
}

/** What may be changed of a factory, as the routes and `factory_propose` take it: any of these, each checked. */
export interface FactoryChange {
  name?: string;
  purpose?: string;
  projects?: string[];
  context?: string;
  foreman?: Foreman;
  settings?: Partial<FactorySettings>;
}

/**
 * Why a factory, or a change to one, cannot be saved; null when it can. Every refusal of a factory's own fields is
 * worded here. `whole`: a new factory, which needs a name. `known`: the repository keys of the account's projects, when
 * known; a project that is none of them is refused by name.
 */
export function factoryProblem(value: unknown, whole: boolean, known: readonly string[] | null = null): string | null {
  const v = obj(value);
  const name = str(v.name);
  const label = name || 'The factory';
  if (whole || 'name' in v) {
    if (!name) return 'Give the factory a name.';
    if (name.length > FACTORY_NAME_MAX) return `A factory's name can be at most ${FACTORY_NAME_MAX} characters.`;
    if (name.toLowerCase() === NEST_NAME.toLowerCase()) return `${NEST_NAME} is the name of the factory built into Kestrel. Give this one another name.`;
  }
  if ('purpose' in v && (typeof v.purpose !== 'string' || v.purpose.length > FACTORY_PURPOSE_MAX)) return `${label}: say what it is for in at most ${FACTORY_PURPOSE_MAX} characters, or leave it empty.`;
  if ('projects' in v) {
    if (!Array.isArray(v.projects) || v.projects.length > FACTORY_PROJECTS_MAX) return `${label}: list at most ${FACTORY_PROJECTS_MAX} projects, by repository.`;
    const bad = v.projects.find((p) => !isRepositoryKey(p));
    if (bad !== undefined) return `${label}: "${String(bad).slice(0, 100)}" is not a project's repository. Name each project by its repository (as list_projects and factory_read give them).`;
    const unknown = known ? v.projects.find((p) => !known.includes(p as string)) : undefined;
    if (unknown !== undefined) return `${label}: no project of the account has the repository "${unknown}". The projects' repositories are: ${known!.slice(0, 30).join(', ') || 'none yet'}.`;
  }
  if ('context' in v && (typeof v.context !== 'string' || v.context.length > FACTORY_CONTEXT_MAX)) return `${label}: its context can be at most ${FACTORY_CONTEXT_MAX.toLocaleString('en-US')} characters${typeof v.context === 'string' ? ` (this is ${v.context.length.toLocaleString('en-US')})` : ''}.`;
  if ('foreman' in v) {
    const f = obj(v.foreman);
    if (f.runner !== null && f.runner !== undefined) {
      const runner = runnerProblem(f.runner, `${label}'s foreman`);
      if (runner) return runner;
    }
    if (f.fallbacks !== undefined && (!Array.isArray(f.fallbacks) || f.fallbacks.length > MAX_FALLBACKS)) return `${label}'s foreman: list at most ${MAX_FALLBACKS} fallbacks.`;
    const fallback = ((f.fallbacks as unknown[] | undefined) ?? []).map((r, i) => runnerProblem(r, `${label}'s foreman, fallback ${i + 1}`)).find((p) => p !== null);
    if (fallback) return fallback;
    if (f.instructions !== undefined && (typeof f.instructions !== 'string' || f.instructions.length > FOREMAN_INSTRUCTIONS_MAX)) return `${label}'s foreman: its instructions can be at most ${FOREMAN_INSTRUCTIONS_MAX.toLocaleString('en-US')} characters.`;
  }
  if ('settings' in v && obj(v.settings).foremanReuses !== undefined && typeof obj(v.settings).foremanReuses !== 'boolean') return `${label}: say whether the foreman's session is reused across what arrives (true or false).`;
  if ('settings' in v && (obj(v.settings).foremanAsks !== undefined || obj(v.settings).foremanReuses === undefined) && !(FOREMAN_ASKS as readonly unknown[]).includes(obj(v.settings).foremanAsks)) return `${label}: say whether the foreman asks before every start ("always") or only when it cannot tell ("unsure").`;
  const text = [name, v.purpose, v.context, obj(v.foreman).instructions].filter((t): t is string => typeof t === 'string');
  if (text.some(holdsKey)) return `${label}: its text looks like it holds a secret (a key or a token). A factory's text never holds secrets: say where the secret is kept instead.`;
  return null;
}

/** Why this id names no factory that may be changed: The Nest never, and one that is not there. Null when it may. */
export function factoryIdProblem(book: Fields, id: string): string | null {
  if (id === NEST_ID) return NEST_REFUSAL;
  return isFactoryId(id) && factoryOf(book, id) ? null : 'There is no such factory.';
}

const cleanRunner = (value: unknown): AgentRunner => {
  const v = obj(value);
  if (!('preset' in v)) return { agent: v.agent as never, model: str(v.model), effort: str(v.effort) };
  return isFactoryId(v.id) ? { preset: str(v.preset), id: v.id } : { preset: str(v.preset) };
};

const cleanForeman = (value: unknown): Foreman => {
  const f = obj(value);
  return {
    runner: f.runner === null || f.runner === undefined ? null : cleanRunner(f.runner),
    fallbacks: Array.isArray(f.fallbacks) ? f.fallbacks.map(cleanRunner) : [],
    instructions: typeof f.instructions === 'string' ? f.instructions.trim() : '',
  };
};

/** A change that passed `factoryProblem`, as stored: trimmed, the projects each once and sorted. */
export function cleanChange(value: unknown): FactoryChange {
  const v = obj(value);
  return {
    ...('name' in v ? { name: str(v.name) } : {}),
    ...('purpose' in v ? { purpose: str(v.purpose) } : {}),
    ...('projects' in v ? { projects: [...new Set(v.projects as string[])].sort() } : {}),
    ...('context' in v ? { context: (v.context as string).trim() } : {}),
    ...('foreman' in v ? { foreman: cleanForeman(v.foreman) } : {}),
    ...('settings' in v ? { settings: settingsChangeOf(obj(v.settings)) } : {}),
  };
}

// ---- reading ---------------------------------------------------------------------------------------------------------

const headOf = (value: unknown): FactoryHead | null => {
  const v = obj(value);
  return finite(v.at) && typeof v.by === 'string' && v.by ? { at: v.at, by: v.by } : null;
};

const settingsOf = (value: unknown): FactorySettings => ({
  foremanAsks: (FOREMAN_ASKS as readonly unknown[]).includes(obj(value).foremanAsks) ? (obj(value).foremanAsks as ForemanAsks) : DEFAULT_FOREMAN_ASKS,
  foremanReuses: obj(value).foremanReuses !== false,
});

/** The settings a change names, each only when given (the rest stay as they are). */
function settingsChangeOf(v: Record<string, unknown>): Partial<FactorySettings> {
  return {
    ...(v.foremanAsks !== undefined ? { foremanAsks: v.foremanAsks as ForemanAsks } : {}),
    ...(typeof v.foremanReuses === 'boolean' ? { foremanReuses: v.foremanReuses } : {}),
  };
}

const filesOf = (value: unknown): AgentFile[] =>
  (Array.isArray(value) ? value : []).flatMap((raw) => {
    const f = obj(raw);
    return typeof f.name === 'string' && f.name && finite(f.size) && f.size >= 0 && typeof f.hash === 'string' ? [{ name: f.name, size: f.size, hash: f.hash }] : [];
  }).slice(0, FACTORY_FILES_MAX);

const textOf = (value: unknown): FactoryText | null => {
  const v = obj(value);
  if (typeof v.name !== 'string' || !v.name) return null;
  return {
    name: v.name.slice(0, FACTORY_NAME_MAX),
    purpose: typeof v.purpose === 'string' ? v.purpose.slice(0, FACTORY_PURPOSE_MAX) : '',
    context: typeof v.context === 'string' ? v.context.slice(0, FACTORY_CONTEXT_MAX) : '',
    foreman: cleanForeman(v.foreman),
    settings: settingsOf(v.settings),
  };
};

/** A version as it is stored: its text as JSON, so the foreman's runners nest no deeper than a field allows. */
const storedText = (t: FactoryText): string => JSON.stringify({ name: t.name, purpose: t.purpose, context: t.context, foreman: t.foreman, settings: t.settings });

const parsedText = (value: unknown): FactoryText | null => {
  if (typeof value !== 'string') return null;
  try {
    return textOf(JSON.parse(value));
  } catch {
    return null;
  }
};

function projectsOf(book: Fields, id: string): string[] {
  const start = `${prefix(id)}p|`;
  return Object.entries(book)
    .flatMap(([k, [, value]]) => (k.startsWith(start) && value === true && isRepositoryKey(k.slice(start.length)) ? [k.slice(start.length)] : []))
    .sort()
    .slice(0, FACTORY_PROJECTS_MAX);
}

function versionsOf(book: Fields, id: string, current: number): FactoryVersion[] {
  const start = `${prefix(id)}v|`;
  return Object.entries(book)
    .flatMap(([k, [at, value]]) => {
      if (!k.startsWith(start)) return [];
      const n = Number(k.slice(start.length));
      const text = parsedText(value);
      return Number.isInteger(n) && n > 0 && n < current && text ? [{ version: n, text, at }] : [];
    })
    .sort((a, b) => b.version - a.version)
    .slice(0, FACTORY_VERSIONS_KEPT);
}

export function factoryOf(book: Fields, id: string): AccountFactory | null {
  if (id === NEST_ID) return null;
  const head = headOf(book[headKey(id)]?.[1]);
  const name = book[key(id, 'name')]?.[1];
  if (!head || typeof name !== 'string' || !name) return null;
  const ver = book[key(id, 'ver')]?.[1];
  const version = Number.isInteger(ver) && (ver as number) > 0 ? (ver as number) : 1;
  const purpose = book[key(id, 'purpose')]?.[1];
  const context = book[key(id, 'context')]?.[1];
  return {
    id,
    head,
    name: name.slice(0, FACTORY_NAME_MAX),
    purpose: typeof purpose === 'string' ? purpose.slice(0, FACTORY_PURPOSE_MAX) : '',
    context: typeof context === 'string' ? context.slice(0, FACTORY_CONTEXT_MAX) : '',
    foreman: cleanForeman(book[key(id, 'foreman')]?.[1]),
    settings: settingsOf(book[key(id, 'settings')]?.[1]),
    projects: projectsOf(book, id),
    files: filesOf(book[key(id, 'files')]?.[1]),
    version,
    versions: versionsOf(book, id, version),
  };
}

/** The account's own factories, newest first (The Nest is not among them: `withNest` lists it). */
export function factoriesOf(book: Fields): AccountFactory[] {
  return Object.keys(book)
    .flatMap((k) => (k.startsWith('fh|') ? (factoryOf(book, k.slice(3)) ?? []) : []))
    .sort((a, b) => b.head.at - a.head.at || a.id.localeCompare(b.id))
    .slice(0, MAX_FACTORIES);
}

/** The account's factories with The Nest after them, as every list shows them. */
export const withNest = (factories: readonly AccountFactory[]): AccountFactory[] => [...factories, NEST];

/** Each project's default mark, by repository key, to a factory that exists and has the project. */
export function defaultsOf(book: Fields, factories: readonly AccountFactory[] = factoriesOf(book)): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, [, value]] of Object.entries(book)) {
    if (!k.startsWith('fd|') || typeof value !== 'string') continue;
    const repo = k.slice(3);
    if (factories.some((f) => f.id === value && f.projects.includes(repo))) out[repo] = value;
  }
  return out;
}

// ---- changing ----------------------------------------------------------------------------------------------------------

const textOfFactory = (f: Pick<AccountFactory, TextPart>): FactoryText => ({ name: f.name, purpose: f.purpose, context: f.context, foreman: f.foreman, settings: f.settings });

/** The book with a new factory: version 1, its projects in it. After `factoryProblem`. */
export function bookWithNewFactory(book: Fields, id: string, head: FactoryHead, change: FactoryChange & { name: string }, now: number): Fields {
  const text: FactoryText = { name: change.name, purpose: change.purpose ?? '', context: change.context ?? '', foreman: change.foreman ?? NO_FOREMAN, settings: { ...DEFAULT_SETTINGS, ...change.settings } };
  return stampSet(book, {
    [headKey(id)]: asValue(head),
    ...Object.fromEntries(TEXT_PARTS.map((part) => [key(id, part), asValue(text[part])])),
    [key(id, 'ver')]: 1,
    ...Object.fromEntries((change.projects ?? []).map((repo) => [projectKey(id, repo), true])),
  }, now);
}

/**
 * The book with a factory changed: each part given set as a field of its own; a change of its text is the next version,
 * the text before kept (the last FACTORY_VERSIONS_KEPT); a project taken out loses its default mark here. The same book
 * when nothing changed.
 */
export function bookWithFactoryChange(book: Fields, id: string, change: FactoryChange, now: number): Fields {
  const current = factoryOf(book, id);
  if (!current) return book;
  const values: Record<string, FieldValue> = {};
  const changed: Partial<FactoryText> = { ...change, ...(change.settings ? { settings: { ...current.settings, ...change.settings } } : {}) } as Partial<FactoryText>;
  const texts = TEXT_PARTS.filter((part) => changed[part] !== undefined && !sameValue(asValue(current[part]), asValue(changed[part])));
  for (const part of texts) values[key(id, part)] = asValue(changed[part]);
  if (texts.length > 0) {
    values[versionKey(id, current.version)] = storedText(textOfFactory(current));
    values[key(id, 'ver')] = current.version + 1;
  }
  if (change.projects) {
    for (const repo of change.projects) if (!current.projects.includes(repo)) values[projectKey(id, repo)] = true;
    for (const repo of current.projects) {
      if (change.projects.includes(repo)) continue;
      values[projectKey(id, repo)] = null;
      if (book[defaultKey(repo)]?.[1] === id) values[defaultKey(repo)] = null;
    }
  }
  if (Object.keys(values).length === 0) return book;
  return keptVersions(stampSet(book, values, now), id);
}

/** The book with a factory's file list (names, sizes, hashes). */
export const bookWithFactoryFiles = (book: Fields, id: string, files: readonly AgentFile[], now: number): Fields =>
  sameValue(book[key(id, 'files')]?.[1], asValue(files)) ? book : stampSet(book, { [key(id, 'files')]: asValue(files.slice(0, FACTORY_FILES_MAX)) }, now);

/** Why this project cannot be given this default (`factory` null: no default); null when it can. */
export function defaultProblem(book: Fields, repo: string, factory: string | null): string | null {
  if (!isRepositoryKey(repo)) return 'Name the project by its repository.';
  if (factory === null) return null;
  if (factory === NEST_ID) return `${NEST_NAME} covers no projects, so it is no project's default.`;
  const f = factoryOf(book, factory);
  if (!f) return 'There is no such factory.';
  return f.projects.includes(repo) ? null : `${f.name} does not cover that project. Add the project to it first.`;
}

/** The book with a project's default factory set (or cleared, `factory` null). The same book when it already is. */
export const bookWithDefault = (book: Fields, repo: string, factory: string | null, now: number): Fields =>
  (book[defaultKey(repo)]?.[1] ?? null) === factory ? book : stampSet(book, { [defaultKey(repo)]: factory }, now);

/** The book without a factory: its fields gone, its head cleared and its default marks with it, so every computer drops it. */
export function bookWithoutFactory(book: Fields, id: string, now: number): Fields {
  const marks = Object.entries(book).filter(([k, [, value]]) => k.startsWith('fd|') && value === id).map(([k]) => [k, null] as const);
  return stampSet(keepFields(book, (k) => !k.startsWith(prefix(id))), { [headKey(id)]: null, ...(book[factoryWithdrawalKey(id)] ? { [factoryWithdrawalKey(id)]: null } : {}), ...Object.fromEntries(marks) }, now);
}

function keptVersions(book: Fields, id: string): Fields {
  const f = factoryOf(book, id);
  const keep = new Set(f ? f.versions.map((v) => versionKey(id, v.version)) : []);
  const start = `${prefix(id)}v|`;
  return keepFields(book, (k) => !k.startsWith(start) || keep.has(k));
}

// ---- which factories a project is in, and its default -------------------------------------------------------------------

/** What the rules below read of a factory: a summary held by a window (factories/service.ts) does as well as the book's. */
export type FactoryCover = Pick<AccountFactory, 'id' | 'projects'> & { builtIn?: true };

/** The account's factories that cover a project (any of its repository keys), in the book's order. */
export const factoriesOfProject = <F extends FactoryCover>(keys: readonly string[], factories: readonly F[]): F[] => factories.filter((f) => !f.builtIn && f.projects.some((p) => keys.includes(p)));

/**
 * A project's default factory, for a delegation outside any run: the one marked its default, else the only factory of
 * the user's that covers it; null when none covers it, or several do and none is marked.
 */
export function defaultFactoryOf(keys: readonly string[], factories: readonly FactoryCover[], defaults: Readonly<Record<string, string>>): string | null {
  const covering = factoriesOfProject(keys, factories);
  const marked = keys.map((k) => defaults[k]).find((id) => id !== undefined && covering.some((f) => f.id === id));
  if (marked) return marked;
  return covering.length === 1 ? covering[0]!.id : null;
}

/**
 * Which factory a part's agent is looked for in: a run's own factory, except The Nest, whose runs (the pull request
 * workflow's) have no agents of their own and go by the project's default as a delegation outside a run does; with no
 * run, the project's default. Null: no factory, so the role's preset.
 */
export const factoryForPart = (run: string | null, projectDefault: string | null): string | null => (run && run !== NEST_ID ? run : projectDefault);

// ---- who does a stage ---------------------------------------------------------------------------------------------------

type Assignment = { source: 'project' | 'factory-project' | 'factory'; agent: AccountAgent } | { source: 'preset'; agent: null };

const presetAssignment: Assignment = { source: 'preset', agent: null };

/** Resolve a role and, for a project override, expose the assignment it replaces. */
export function roleAssignment(role: string, keys: readonly string[], factory: string | null, agents: readonly AccountAgent[], localProject?: string): { current: Assignment; otherwise: Assignment | null } {
  const matches = agents.filter((agent) => agent.def.role === role);
  const owned = matches.find(({ def }) => def.factory === null && keys.includes(def.scope))
    ?? matches.find(({ def }) => def.factory === null && def.scope === localProject);
  const factoryAgents = factory === null ? [] : matches.filter(({ def }) => def.factory === factory);
  const scoped = factoryAgents.find(({ def }) => def.scope !== 'all' && keys.includes(def.scope));
  const wide = factoryAgents.find(({ def }) => def.scope === 'all');
  const fallback: Assignment = scoped ? { source: 'factory-project', agent: scoped } : wide ? { source: 'factory', agent: wide } : presetAssignment;
  return owned ? { current: { source: 'project', agent: owned }, otherwise: fallback } : { current: fallback, otherwise: null };
}

/** Each account role's effective project assignment, including its general choice. */
export function projectRoleAssignments(roles: readonly RoleDef[], keys: readonly string[], factory: string | null, agents: readonly AccountAgent[], localProject: string | undefined, who: WhoDoesWhat) {
  return roles.map((role) => {
    const assigned = roleAssignment(role.id, keys, factory, agents, localProject);
    const presetRole = presetRoleOf(role.kind);
    const preset = role.id === 'orchestrator' ? orchestratorsOf(who)[0] ?? null : presetRole ? presetForRole(who, presetRole) : null;
    return { role, ...assigned, preset };
  });
}

/** The agent assigned to this part. A null result uses the role's general choice. */
export function whoDoes(role: string, keys: readonly string[], factory: string | null, agents: readonly AccountAgent[], localProject?: string): AccountAgent | null {
  return roleAssignment(role, keys, factory, agents, localProject).current.agent;
}

/** Why an agent cannot be in this factory with this scope (it must be a factory of the user's, and its project one of it); null when it can. */
export function agentHomeProblem(def: { name: string; factory: string; scope: string }, factories: readonly AccountFactory[]): string | null {
  if (def.factory === NEST_ID) return `${def.name}: ${NEST_REFUSAL}`;
  const f = factories.find((x) => x.id === def.factory);
  if (!f) return `${def.name}: choose the factory it belongs to${factories.length ? `, one of ${factories.map((x) => x.name).join(', ')}` : '; the account has none yet, so make one first'}.`;
  if (def.scope !== 'all' && !f.projects.includes(def.scope)) return `${def.name}: ${def.scope} is not a project of ${f.name}. Scope it to the whole factory, or to one of its projects${f.projects.length ? ` (${f.projects.slice(0, 20).join(', ')})` : ''}.`;
  return null;
}

/** Why a workflow cannot be in this factory, working in `project` ('all' or a repository key); null when it can. */
export function workflowHomeProblem(name: string, factory: string, project: string, factories: readonly AccountFactory[]): string | null {
  if (factory === NEST_ID) return `${name}: ${NEST_REFUSAL}`;
  const f = factories.find((x) => x.id === factory);
  if (!f) return `${name}: choose the factory it belongs to${factories.length ? `, one of ${factories.map((x) => x.name).join(', ')}` : '; the account has none yet, so make one first'}.`;
  if (project !== 'all' && !f.projects.includes(project)) return `${name}: ${project} is not a project of ${f.name}. Let it work in every project of the factory, or in one of them.`;
  return null;
}

/**
 * The factory something made without naming one goes to: the only factory of the user's; else refused with the reason
 * (none yet, or several to choose from).
 */
export function soleFactory(factories: readonly AccountFactory[], what: string): { id: string } | { refusal: string } {
  if (factories.length === 1) return { id: factories[0]!.id };
  if (factories.length === 0) return { refusal: `${what} belongs to a factory, and the account has none of its own yet. Make a factory first.` };
  return { refusal: `${what} belongs to one factory: say which, one of ${factories.map((f) => `${f.name} (id ${f.id})`).join(', ')}.` };
}

/** A factory named by its id or its name (ignoring case), as an agent or a person names it; The Nest included. */
export function factoryNamed(given: string, factories: readonly AccountFactory[]): AccountFactory | null {
  const all = withNest(factories);
  const wanted = given.trim().toLowerCase();
  return all.find((f) => f.id === given.trim()) ?? all.find((f) => f.name.toLowerCase() === wanted) ?? null;
}

// ---- My factory: what was made before factories ----------------------------------------------------------------------

/**
 * The book with My factory made, when agents or workflows of the user's made before factories (or naming it) exist and
 * it has never been made here or anywhere (no head, not even a tombstone): it covers every project of the account then
 * (`keys`), so an agent for every project still serves every one. The same book otherwise, so it is safe to run again,
 * and on two computers at once: the id is fixed and the fields merge into one factory.
 */
export function adoptionOf(book: Fields, homeless: boolean, keys: readonly string[], head: FactoryHead, now: number): Fields {
  if (!homeless || book[headKey(MY_FACTORY_ID)] !== undefined) return book;
  const projects = [...new Set(keys.filter(isRepositoryKey))].sort().slice(0, FACTORY_PROJECTS_MAX);
  return bookWithNewFactory(book, MY_FACTORY_ID, head, { name: MY_FACTORY_NAME, purpose: 'The agents and workflows made before factories.', projects }, now);
}

// ---- what travels ------------------------------------------------------------------------------------------------------

export interface FactoryPrivacy {
  /** Project ids and repository keys kept off Kestrel Connect. */
  keptOff: readonly string[];
  me: string;
}

const runnerWords = (r: AgentRunner): string => ('preset' in r ? r.preset : `${r.model} ${r.effort}`);

/** Whether a factory stays on this computer: it has projects and every one is kept off, or a key shape in any of its text. */
export function factoryStays(f: AccountFactory, privacy: FactoryPrivacy): boolean {
  if (f.projects.length > 0 && f.projects.every((p) => privacy.keptOff.includes(p))) return true;
  const texts = [f, ...f.versions.map((v) => v.text)].flatMap((t) => [t.name, t.purpose, t.context, t.foreman.instructions, ...[t.foreman.runner, ...t.foreman.fallbacks].flatMap((r) => (r ? [runnerWords(r)] : []))]);
  return [...texts, ...f.files.map((file) => file.name)].some(holdsKey);
}

/** Sharing decisions survive the factory disappearing from another computer's view. */
export function factoryStoreSharing(book: Fields): Map<string, { at: number; withdrawn: boolean; owner?: string }> {
  const decisions = new Map<string, { at: number; withdrawn: boolean; owner?: string }>();
  for (const [key, [at, value]] of Object.entries(book)) {
    const id = key.slice(3);
    if (key.startsWith('fw|') && isFactoryId(id)) decisions.set(id, typeof value === 'string' ? { at, withdrawn: true, owner: value } : { at, withdrawn: false });
  }
  for (const [key, [at, value]] of Object.entries(book)) {
    const id = key.slice(3);
    if (key.startsWith('fh|') && isFactoryId(id) && value === null) decisions.set(id, { at, withdrawn: true });
  }
  return decisions;
}

const factoryIdOf = (k: string): string | undefined => /^(?:fh\||fw\||f\|)([^|]+)/.exec(k)?.[1];

/**
 * The book as this computer keeps it: only the fields of factories that exist (a deleted one's head kept as its
 * tombstone), the versions within their bound, and the default marks. With `privacy`, a factory that stays here is
 * marked withdrawn by this computer, one another computer withdrew is dropped, and one made before there was an
 * account is adopted as this computer's.
 */
export function keptFactories(book: Fields, privacy?: FactoryPrivacy, now = 0): Fields {
  const marks: Record<string, FieldValue> = {};
  const live = new Map<string, AccountFactory>();
  for (const f of factoriesOf(book)) {
    if (privacy) {
      const by = book[factoryWithdrawalKey(f.id)]?.[1];
      if (typeof by === 'string' && by !== privacy.me) continue;
      if (factoryStays(f, privacy)) {
        if (f.head.by !== LOCAL_FACTORY_MACHINE) marks[factoryWithdrawalKey(f.id)] = privacy.me;
      } else if (by === privacy.me) marks[factoryWithdrawalKey(f.id)] = null;
    }
    live.set(f.id, f);
  }
  const bounded = keepFields(book, (k, stamped) => {
    if (k.startsWith('fd|')) return isRepositoryKey(k.slice(3)) && (stamped[1] === null || (typeof stamped[1] === 'string' && live.has(stamped[1])));
    const id = factoryIdOf(k);
    if (!id) return false;
    if (k.startsWith('fw|')) return isFactoryId(id) && (stamped[1] === null || typeof stamped[1] === 'string');
    if (k === headKey(id) && stamped[1] === null) return true;
    const f = live.get(id);
    if (!f) return false;
    if (k === headKey(id) || k === key(id, 'ver') || k === key(id, 'files') || TEXT_PARTS.some((part) => k === key(id, part))) return true;
    if (k.startsWith(`${prefix(id)}p|`)) return isRepositoryKey(k.slice(prefix(id).length + 2)) && (stamped[1] === true || stamped[1] === null);
    if (inputKeyParts(k)) return stamped[1] === null || inputOfField(k, stamped[1]) !== null;
    if (cardKeyParts(k)) return stamped[1] === null || cardOfField(k, stamped[1]) !== null;
    return f.versions.some((v) => versionKey(id, v.version) === k);
  });
  if (!privacy) return bounded;
  const changes: Record<string, FieldValue> = Object.fromEntries(Object.entries(marks).filter(([k, value]) => book[k]?.[1] !== value));
  for (const f of live.values()) {
    if (f.head.by === LOCAL_FACTORY_MACHINE && !factoryStays(f, privacy)) changes[headKey(f.id)] = { at: f.head.at, by: privacy.me };
  }
  return Object.keys(changes).length > 0 ? stampSet(bounded, changes, now) : bounded;
}

/**
 * What of the book may leave this computer: every factory that does not stay here, without its kept-off projects and
 * their default marks.
 */
export function travellingFactories(book: Fields, privacy: FactoryPrivacy): Fields {
  const blocked = new Set(factoriesOf(book).filter((f) => factoryStays(f, privacy) || typeof book[factoryWithdrawalKey(f.id)]?.[1] === 'string').map((f) => f.id));
  for (const [k, stamped] of Object.entries(book)) if (!fieldFits(k, stamped) && factoryIdOf(k)) blocked.add(factoryIdOf(k)!);
  const off = (repo: string): boolean => privacy.keptOff.includes(repo);
  return boundFields(keepFields(keptFactories(book), (k) => {
    if (k.startsWith('fd|')) return !off(k.slice(3));
    if (k.startsWith('fw|')) return true;
    const id = factoryIdOf(k)!;
    if (blocked.has(id)) return false;
    // An input pinned to a kept-off project, or with a key shape in it, stays here (shared/factory-inputs.ts).
    const input = inputKeyParts(k) ? inputOfField(k, book[k]?.[1]) : null;
    if (input && ((input.pin?.project && off(input.pin.project)) || holdsKey(input.name) || holdsKey(JSON.stringify(input.spec)))) return false;
    // A card template with a key shape in it stays here (shared/factory-card-library.ts refuses saving one).
    if (cardKeyParts(k) && typeof book[k]?.[1] === 'string' && holdsKey(book[k]![1] as string)) return false;
    return !(k.startsWith(`${prefix(id)}p|`) && off(k.slice(prefix(id).length + 2)));
  }));
}

/** The account's fields as this computer keeps them: what arrives is held to the same rule as what leaves. */
export const arrivingFactories = (book: Fields, privacy: FactoryPrivacy): Fields => travellingFactories(book, privacy);

// ---- what a session is told ----------------------------------------------------------------------------------------------

/**
 * The standing instruction's lines for a project's factories: one bounded line per factory it is in (at most
 * FACTORIES_LISTED), saying which is its default. Nothing when it is in none.
 */
export function factoryLines(keys: readonly string[], factories: readonly AccountFactory[], defaults: Readonly<Record<string, string>>): string[] {
  const covering = factoriesOfProject(keys, factories);
  if (covering.length === 0) return [];
  const chosen = defaultFactoryOf(keys, factories, defaults);
  const line = (f: AccountFactory): string => {
    const purpose = f.purpose.length > FACTORY_LINE_PURPOSE ? `${f.purpose.slice(0, FACTORY_LINE_PURPOSE - 1)}…` : f.purpose;
    return `- ${f.name} (id ${f.id})${f.id === chosen ? ', this project\'s default' : ''}${purpose ? `: ${purpose.replace(/\s+/g, ' ')}` : ''}`;
  };
  const listed = covering.slice(0, FACTORIES_LISTED).map(line);
  const more = covering.length - listed.length;
  return [...listed, ...(more > 0 ? [`- and ${more} more (factory_list names them)`] : [])];
}

/** The factory a run is in: its own, else (a run from before factories) its workflow's. */
export const runFactoryOf = (run: { inFactory: { id: string } | null; workflow: { id: string } }, workflows: readonly { id: string; factory: string }[]): string | null =>
  run.inFactory?.id ?? workflows.find((w) => w.id === run.workflow.id)?.factory ?? null;
