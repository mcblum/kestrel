// The agents' book (Factories, docs/designs/factories.md section 3): the account's named agents and the roles the user
// added, one set on every computer, merged per field ("There is always one set of things", CLAUDE.md). An agent
// fills one role for a project it belongs to, or for its factory (all projects or one repository key). Definitions
// written before factories are read as in My factory. Each agent has instructions, completion criteria and files.
// Who does a part is `whoDoes` in
// account-factories.ts. The book's keys:
//
//   ah|<id>          the head: { at, by }; null once deleted
//   aw|<id>          the computer that withdrew it (its project is kept off Kestrel Connect, or its text has a key shape)
//   a|<id>|def       its definition (`AgentDefinition`)
//   a|<id>|text      its instructions and their version number
//   a|<id>|v|<n>     an earlier version's instructions, the last AGENT_VERSIONS_KEPT
//   a|<id>|f         its file list (names, sizes, hashes); the bytes are a later part
//   a|<id>|l|<key>   one lesson (`AgentLesson`, design section 4); null once removed
//   a|<id>|learn     its own learning mode, when it differs from the account's
//   a|<id>|quiet     true once the user chose "Don't ask again for this agent" on a lesson card
//   learn            the account's learning mode ("Ask first" or "Keep, and prune"); Settings → Factories
//   r|<id>           a role the user added: { name, kind, about }; null once removed
//
// An agent scoped to a project kept off Kestrel Connect, or with a key shape anywhere in its text, stays on the computer
// it is on, as a job does (shared/account-jobs.ts). With no account the same book is used and nothing is sent.
// Pure and browser-safe.
import { isSelectableAgent, type Agent } from '../core/model.ts';
import { boundFields, fieldFits, keepFields, sameValue, stampSet, type Fields, type FieldValue } from '../sidebar/arrangement.ts';
import { repositoryKey } from './knowledge.ts';
import { holdsKey } from '../projects/project-material-record.ts';
import { isBuiltInRole, isRoleKind, presetRoleOf, ROLE_NAME_MAX, roleNamed, rolesWith, type RoleDef, type RoleKind } from '../core/roles.ts';
import { MAX_FALLBACKS, type ModelPreset, type WhoDoesWhat } from '../agents/who-does-what.ts';
import { MY_FACTORY_ID, NEST_ID, NEST_REFUSAL } from './factory-ids.ts';
import { notesPathProblem } from '../sessions/agent-notes.ts';
import { isChannelKey, keepsChannel } from './notify-channels.ts';

export const AGENTS_LIST = 'agents';
/** The card `agent_propose` raises (agent-book/propose.ts): a new agent, or a new version of one's instructions. */
export const AGENT_PROPOSAL_KIND = 'agent-proposal';
export const agentsLabel = (machine: string): string => `agents|${machine}`;
/** Who made an agent before this computer had an account; adopted as this computer's id once it has one. */
export const LOCAL_AGENT_MACHINE = 'local';

// ---- bounds (design section 14; changed only with the doc) -----------------------------------------------------------

/** An agent's instructions (a project's are 8,000). */
export const AGENT_INSTRUCTIONS_MAX = 12_000;
/** Earlier versions of an agent's instructions kept. */
export const AGENT_VERSIONS_KEPT = 10;
/** Lessons an agent may have, and how long one may be. */
export const LESSONS_MAX = 40;
export const LESSON_MAX = 300;
/** Roles listed in a standing instruction. */
export const ROLES_LISTED = 12;
/** Agents in the book, and roles the user may add. */
export const MAX_AGENTS = 100;
export const MAX_ADDED_ROLES = 40;
export const AGENT_NAME_MAX = 60;
/** What done means for the agent. */
export const AGENT_DONE_MAX = 2_000;
export const ROLE_ABOUT_MAX = 200;
/** Files listed for an agent, as a project's are bounded in a standing instruction. */
export const AGENT_FILES_MAX = 50;
export const AGENT_SERVERS_MAX = 20;
export const AGENT_RUN_FIELD_MAX = 2_000;

export const LEARNING_MODES = ['ask', 'keep'] as const;
export type LearningMode = (typeof LEARNING_MODES)[number];
/** Until the user chooses, lessons are asked about first. */
export const DEFAULT_LEARNING: LearningMode = 'ask';
/** The user's own words kept with a lesson (a design's send-back note, what they said in the session). */
export const LESSON_NOTE_MAX = 2_000;

/** What taught a lesson (design section 4): only something that happened. */
export const LESSON_SOURCES = ['design', 'finding', 'verify', 'user'] as const;
export type LessonSource = (typeof LESSON_SOURCES)[number];
/** What taught a lesson, as the card and the agent's page say it. One wording for both. */
export const LESSON_FROM_LABEL: Record<LessonSource, string> = { design: 'Design sent back', finding: 'Finding fixed', verify: 'QA claim failed', user: 'User correction' };

// ---- the records -----------------------------------------------------------------------------------------------------

/**
 * Who runs an agent's work: a preset, or an agent, model and effort, as a job's definition names it. A preset is named by
 * its id, the account's since Who does what is (shared/account-who.ts), and its name, for the words; a runner written
 * before has the name alone and is found by it, ignoring case.
 */
export type AgentRunner = { preset: string; id?: string } | { agent: Agent; model: string; effort: string };

/** How the thing an agent works on is run, for a verify agent: the command, what says it is ready, and where it is. */
export interface AgentRun {
  command: string;
  ready: string;
  url: string;
}

export interface AgentDefinition {
  name: string;
  /** The role it fills, by id: a built-in role, or one the user added (`r|<id>`). */
  role: string;
  /** The factory it belongs to by id, or null when the project owns the agent. */
  factory: string | null;
  /** Repository key or local project key for a project-owned agent. Factory agents use all or a repository key. */
  scope: 'all' | string;
  runner: AgentRunner;
  /** Who its work goes to when its runner cannot run, in order. */
  fallbacks: AgentRunner[];
  /** MCP servers it is given, by name. */
  servers: string[];
  /** What done means for its work. */
  done: string;
  run: AgentRun | null;
  /**
   * Where its notes are in each repository it works in (shared/agent-notes.ts), when not its role's default
   * `agents/<role>.md`: a path inside the repository. Absent for the default.
   */
  notes?: string;
}

/** A definition as a page or a tool sends it: with no factory, the one it is in, else the only factory of the user's. */
export type AgentDraft = Omit<AgentDefinition, 'factory'> & { factory?: string | null };

export interface AgentText {
  text: string;
  version: number;
  /**
   * When this version was saved, where the book still says: the stamp of the write that made it (the current text's own,
   * or the one that set the version before it aside). Unknown for the oldest kept version once the one before is gone.
   */
  at?: number;
}

export interface AgentFile {
  name: string;
  size: number;
  hash: string;
}

export interface LessonFrom {
  kind: LessonSource;
  /** The user's words verbatim (a design sent back, the user saying so), or the finding or claim that taught it; '' for none. */
  note: string;
}

/**
 * Where a lesson went (design section 16, "Where a lesson goes"): into the agent's own lessons (the default); written
 * into a repository's notes file, which the lesson only records; or proposed to the knowledge base, likewise. A lesson
 * that went elsewhere is a pointer: it is never put in the agent's block and does not count toward LESSONS_MAX.
 */
export type LessonWhere = { kind: 'agent' } | { kind: 'notes'; project: string; path: string } | { kind: 'knowledge' };
export const LESSON_WHERE_KINDS = ['agent', 'notes', 'knowledge'] as const;
/** Lessons that only record where a habit went, kept per agent (the newest), apart from LESSONS_MAX. */
export const LESSON_POINTERS_MAX = 40;
const LESSON_WHERE_FIELD_MAX = 200;

/** Whether a lesson is the agent's own (given to it from then on), not a pointer to where it went. */
export const isOwnLesson = (l: { where?: LessonWhere }): boolean => !l.where || l.where.kind === 'agent';

/** Where a lesson goes, in one line: the lesson card and the line for one kept at once say it this way. */
export function lessonWhereText(where: LessonWhere | undefined, agentName: string): string {
  if (!where || where.kind === 'agent') return `Goes to ${agentName}'s lessons, given to it in every project from then on.`;
  if (where.kind === 'notes') return `Written into ${where.path} in ${where.project}, reviewed with the work; kept here only as a record of where it went.`;
  return 'Proposed to the knowledge base; kept here only as a record of where it went.';
}

/** Why a lesson's destination cannot be recorded; null when it can. */
export function lessonWhereProblem(where: unknown): string | null {
  if (where === undefined) return null;
  const w = obj(where);
  if (!(LESSON_WHERE_KINDS as readonly unknown[]).includes(w.kind)) return 'Say where the lesson went in `where`: agent, notes or knowledge.';
  if (w.kind !== 'notes') return null;
  if (typeof w.project !== 'string' || !w.project.trim() || w.project.length > LESSON_WHERE_FIELD_MAX) return 'Name the project whose notes file you wrote the habit into.';
  const path = notesPathProblem(w.path);
  return path;
}

const whereOf = (value: unknown): LessonWhere | undefined => {
  const w = obj(value);
  if (w.kind === 'knowledge') return { kind: 'knowledge' };
  if (w.kind === 'notes' && typeof w.project === 'string' && w.project && typeof w.path === 'string' && !notesPathProblem(w.path)) return { kind: 'notes', project: w.project.slice(0, LESSON_WHERE_FIELD_MAX), path: w.path };
  return undefined;
};

/** One lesson as the book holds it (`a|<id>|l|<key>`). */
export interface AgentLesson {
  key: string;
  /** One sentence, at most LESSON_MAX characters. */
  text: string;
  from: LessonFrom;
  /** The session it came from, or null. */
  session: string | null;
  /** When it was learned. */
  at: number;
  /** The version of the agent's instructions it was learned under. */
  version: number;
  /** Proposed waits on the user (Ask first); kept is given to the agent from then on. */
  state: 'proposed' | 'kept';
  /** For a kept one: whether the user has seen it (a lesson kept by "Keep, and prune" is new until then). */
  seen: boolean;
  /** Where it went, when not into the agent's own lessons (`LessonWhere`). */
  where?: LessonWhere;
}

export interface AgentHead {
  at: number;
  by: string;
}

/** An agent as the book holds it. */
export interface AccountAgent {
  id: string;
  head: AgentHead;
  def: AgentDefinition;
  /** Its instructions now, and their version. */
  text: AgentText;
  /** Earlier versions, newest first, at most AGENT_VERSIONS_KEPT. */
  versions: AgentText[];
  files: AgentFile[];
  /** Its own learning mode, or null for the account's. */
  learn: LearningMode | null;
  /** Its lessons, newest first: at most LESSONS_MAX of its own and LESSON_POINTERS_MAX pointers to where others went. */
  lessons: AgentLesson[];
  /** The user chose "Don't ask again for this agent": in Ask first, nothing it learns is proposed. */
  quiet: boolean;
}

const headKey = (id: string): string => `ah|${id}`;
export const agentWithdrawalKey = (id: string): string => `aw|${id}`;
const prefix = (id: string): string => `a|${id}|`;
const defKey = (id: string): string => `${prefix(id)}def`;
const textKey = (id: string): string => `${prefix(id)}text`;
const versionKey = (id: string, n: number): string => `${prefix(id)}v|${n}`;
const filesKey = (id: string): string => `${prefix(id)}f`;
const learnKey = (id: string): string => `${prefix(id)}learn`;
const lessonPrefix = (id: string): string => `${prefix(id)}l|`;
const lessonKey = (id: string, key: string): string => `${lessonPrefix(id)}${key}`;
const quietKey = (id: string): string => `${prefix(id)}quiet`;
const ACCOUNT_LEARN = 'learn';
/** "Try it before it is called done" (Settings → Factories; design section 5): the account's, off unless set true. */
const ACCOUNT_TRY_FIRST = 'tryFirst';
/** "Enable factories" (Settings → Experimental; Factories design, section 15, "Factories behind a switch"): off unless set true. */
const ACCOUNT_FACTORIES = 'factories';
/** The book's keys that are the account's settings, not an agent's or a role's. */
const ACCOUNT_KEYS: readonly string[] = [ACCOUNT_LEARN, ACCOUNT_TRY_FIRST, ACCOUNT_FACTORIES];
const roleKey = (id: string): string => `r|${id}`;

const ID = /^[\w-]{1,80}$/;
const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const asValue = (value: unknown): FieldValue => value as FieldValue;
export const isAgentId = (id: string): boolean => ID.test(id);

// ---- refusals --------------------------------------------------------------------------------------------------------

function runnerProblem(value: unknown, what: string): string | null {
  const v = obj(value);
  if ('preset' in v) return nonempty(v.preset) && (v.preset as string).length <= 60 && !('agent' in v) && (v.id === undefined || (typeof v.id === 'string' && ID.test(v.id))) ? null : `${what}: name a preset, or an agent, model and effort.`;
  if (!isSelectableAgent(v.agent)) return `${what}: choose the agent it runs on.`;
  if (typeof v.model !== 'string' || v.model.length > 200 || typeof v.effort !== 'string' || v.effort.length > 200) return `${what}: its model or effort cannot be read.`;
  return null;
}

/** Why a definition cannot be saved, given the roles there are; null when it can. Every refusal is worded here. */
export function agentDefinitionProblem(value: unknown, roles: readonly RoleDef[]): string | null {
  const v = obj(value);
  const name = str(v.name);
  if (!name) return 'Give the agent a name.';
  if (name.length > AGENT_NAME_MAX) return `An agent's name can be at most ${AGENT_NAME_MAX} characters.`;
  if (typeof v.role !== 'string' || !roleNamed(v.role, roles)) return `${name}: choose the role it fills, one of ${roles.map((r) => r.name).join(', ')}.`;
  if (v.factory === null) {
    if (typeof v.scope !== 'string' || (!isLocalAgentProject(v.scope) && repositoryKey(`https://${v.scope}`) !== v.scope)) return `${name}: choose the project that owns this agent.`;
  } else {
    if (v.factory !== undefined && (typeof v.factory !== 'string' || !ID.test(v.factory))) return `${name}: choose the factory it belongs to.`;
    if (v.factory === NEST_ID) return `${name}: ${NEST_REFUSAL}`;
    if (v.scope !== 'all' && (typeof v.scope !== 'string' || repositoryKey(`https://${v.scope}`) !== v.scope)) return `${name}: choose its whole factory, or one project of it by its repository.`;
  }
  const runner = runnerProblem(v.runner, name);
  if (runner) return runner;
  if (!Array.isArray(v.fallbacks) || v.fallbacks.length > MAX_FALLBACKS) return `${name}: list at most ${MAX_FALLBACKS} fallbacks.`;
  const fallback = v.fallbacks.map((f, i) => runnerProblem(f, `${name}, fallback ${i + 1}`)).find((p) => p !== null);
  if (fallback) return fallback;
  if (!Array.isArray(v.servers) || v.servers.length > AGENT_SERVERS_MAX || !v.servers.every((s) => nonempty(s) && (s as string).length <= 100)) return `${name}: list at most ${AGENT_SERVERS_MAX} MCP servers by name.`;
  if (typeof v.done !== 'string' || v.done.length > AGENT_DONE_MAX) return `${name}: say what done means in at most ${AGENT_DONE_MAX} characters, or leave it empty.`;
  if (v.run !== null) {
    const run = obj(v.run);
    if (![run.command, run.ready, run.url].every((f) => typeof f === 'string' && f.length <= AGENT_RUN_FIELD_MAX)) return `${name}: how it is run needs a command, what says it is ready and where it is, each at most ${AGENT_RUN_FIELD_MAX} characters; or none.`;
  }
  if (v.notes !== undefined && v.notes !== null && v.notes !== '') {
    const notes = notesPathProblem(v.notes);
    if (notes) return `${name}: ${notes}`;
  }
  return null;
}

/** Why these instructions cannot be saved; null when they can. */
export function instructionsProblem(text: unknown): string | null {
  if (typeof text !== 'string') return 'Send the instructions as text; empty for none.';
  return text.length > AGENT_INSTRUCTIONS_MAX ? `An agent's instructions can be at most ${AGENT_INSTRUCTIONS_MAX.toLocaleString('en-US')} characters (these are ${text.length.toLocaleString('en-US')}).` : null;
}

/** Why a role cannot be added (`roles`: those there are, built-in included); null when it can. */
export function roleProblem(value: unknown, roles: readonly RoleDef[]): string | null {
  const v = obj(value);
  const name = str(v.name);
  if (!name) return 'Give the role a name.';
  if (name.length > ROLE_NAME_MAX) return `A role's name can be at most ${ROLE_NAME_MAX} characters.`;
  if (!isRoleKind(v.kind)) return `${name}: choose its kind: design, build, review or verify.`;
  if (v.about !== undefined && (typeof v.about !== 'string' || v.about.length > ROLE_ABOUT_MAX)) return `${name}: say what it is for in at most ${ROLE_ABOUT_MAX} characters.`;
  if (roleNamed(name, roles)) return `There is already a role called "${roleNamed(name, roles)!.name}". Give this one another name.`;
  if (roles.filter((role) => !isBuiltInRole(role.id)).length >= MAX_ADDED_ROLES) return `There can be at most ${MAX_ADDED_ROLES} roles of your own.`;
  return null;
}

/** Why a role cannot be removed, or null when it can: a built-in role never, and not while an agent fills it. */
export function roleRemovalProblem(id: string, book: Fields): string | null {
  if (isBuiltInRole(id)) return 'Design, Build, Review and Orchestrator are built in and cannot be removed.';
  const role = addedRolesOf(book).find((r) => r.id === id);
  if (!role) return 'There is no such role.';
  const filling = agentsOf(book).filter((a) => a.def.role === id);
  return filling.length > 0 ? `${role.name} is filled by ${filling.map((a) => `"${a.def.name}"`).join(', ')}. Give ${filling.length === 1 ? 'that agent' : 'those agents'} another role or delete ${filling.length === 1 ? 'it' : 'them'} first.` : null;
}

// ---- reading -----------------------------------------------------------------------------------------------------------

const cleanRunner = (value: unknown): AgentRunner => {
  const v = obj(value);
  if (!('preset' in v)) return { agent: v.agent as Agent, model: str(v.model), effort: str(v.effort) };
  return typeof v.id === 'string' && ID.test(v.id) ? { preset: str(v.preset), id: v.id } : { preset: str(v.preset) };
};

/** A definition that passed `agentDefinitionProblem`, as stored: trimmed, the role by its id. */
export function cleanDefinition(value: unknown, roles: readonly RoleDef[]): AgentDefinition {
  const v = obj(value);
  const run = v.run === null || v.run === undefined ? null : obj(v.run);
  return {
    name: str(v.name),
    role: roleNamed(v.role as string, roles)!.id,
    factory: v.factory === null ? null : typeof v.factory === 'string' && ID.test(v.factory) ? v.factory : MY_FACTORY_ID,
    scope: v.scope as string,
    runner: cleanRunner(v.runner),
    fallbacks: (v.fallbacks as unknown[]).map(cleanRunner),
    servers: [...new Set((v.servers as string[]).map((s) => s.trim()))],
    done: (v.done as string).trim(),
    run: run ? { command: str(run.command), ready: str(run.ready), url: str(run.url) } : null,
    ...(typeof v.notes === 'string' && v.notes.trim() ? { notes: v.notes.trim() } : {}),
  };
}

const textOf = (value: unknown): AgentText | null => {
  const v = obj(value);
  return typeof v.text === 'string' && v.text.length <= AGENT_INSTRUCTIONS_MAX && Number.isInteger(v.version) && (v.version as number) > 0 ? { text: v.text, version: v.version as number } : null;
};

const filesOf = (value: unknown): AgentFile[] =>
  (Array.isArray(value) ? value : []).flatMap((raw) => {
    const f = obj(raw);
    return nonempty(f.name) && finite(f.size) && f.size >= 0 && typeof f.hash === 'string' ? [{ name: f.name, size: f.size, hash: f.hash }] : [];
  }).slice(0, AGENT_FILES_MAX);

/** When version `n` was saved: the write that set version n - 1 aside made it; version 1 was made with the agent. */
function savedAt(book: Fields, id: string, n: number, made: number | undefined): number | undefined {
  if (n === 1) return made;
  return book[versionKey(id, n - 1)]?.[0];
}

function versionsOf(book: Fields, id: string, current: number, made?: number): AgentText[] {
  const start = `${prefix(id)}v|`;
  return Object.entries(book)
    .flatMap(([key, [, value]]) => {
      if (!key.startsWith(start) || typeof value !== 'string') return [];
      const n = Number(key.slice(start.length));
      if (!Number.isInteger(n) || n <= 0 || n >= current) return [];
      const at = savedAt(book, id, n, made);
      return [{ text: value, version: n, ...(at !== undefined ? { at } : {}) }];
    })
    .sort((a, b) => b.version - a.version)
    .slice(0, AGENT_VERSIONS_KEPT);
}

/** The roles the user added, in the order they were added (by when each was first set), less those removed. */
export function addedRolesOf(book: Fields): RoleDef[] {
  return Object.entries(book)
    .flatMap(([key, [at, value]]) => {
      if (!key.startsWith('r|') || value === null) return [];
      const id = key.slice(2);
      const v = obj(value);
      if (!ID.test(id) || isBuiltInRole(id) || !nonempty(v.name) || !isRoleKind(v.kind)) return [];
      return [{ at, role: { id, name: (v.name as string).slice(0, ROLE_NAME_MAX), kind: v.kind as RoleKind, about: typeof v.about === 'string' ? v.about.slice(0, ROLE_ABOUT_MAX) : '' } }];
    })
    .sort((a, b) => a.at - b.at || a.role.id.localeCompare(b.role.id))
    .slice(0, MAX_ADDED_ROLES)
    .map((r) => r.role);
}

/** Every role there is: the built-in three, then the user's. */
export const rolesOf = (book: Fields): RoleDef[] => rolesWith(addedRolesOf(book));

export function agentOf(book: Fields, id: string, roles: readonly RoleDef[] = rolesOf(book)): AccountAgent | null {
  const head = book[headKey(id)]?.[1] as unknown as AgentHead | null | undefined;
  if (!head || !finite(head.at) || !nonempty(head.by)) return null;
  const def = book[defKey(id)]?.[1];
  const text = textOf(book[textKey(id)]?.[1]);
  if (!text || agentDefinitionProblem(def, roles)) return null;
  const learn = book[learnKey(id)]?.[1];
  return {
    id,
    head: { at: head.at, by: head.by },
    def: cleanDefinition(def, roles),
    text: { ...text, at: book[textKey(id)]![0] },
    versions: versionsOf(book, id, text.version, head.at),
    files: filesOf(book[filesKey(id)]?.[1]),
    learn: isLearningMode(learn) ? learn : null,
    lessons: lessonsOf(book, id),
    quiet: book[quietKey(id)]?.[1] === true,
  };
}

/** The agents in the book, newest first. */
export function agentsOf(book: Fields): AccountAgent[] {
  const roles = rolesOf(book);
  return Object.keys(book)
    .flatMap((key) => (key.startsWith('ah|') ? (agentOf(book, key.slice(3), roles) ?? []) : []))
    .sort((a, b) => b.head.at - a.head.at || a.id.localeCompare(b.id))
    .slice(0, MAX_AGENTS);
}

// ---- changing ----------------------------------------------------------------------------------------------------------

/** The book with a new agent: its definition, and its instructions as version 1. */
export function bookWithNewAgent(book: Fields, id: string, head: AgentHead, def: AgentDefinition, text: string, now: number): Fields {
  return stampSet(book, { [headKey(id)]: asValue(head), [defKey(id)]: asValue(def), [textKey(id)]: asValue({ text, version: 1 }) }, now);
}

/** The book with an agent's definition changed; the same book when nothing changed. */
export function bookWithDefinition(book: Fields, id: string, def: AgentDefinition, now: number): Fields {
  return sameValue(book[defKey(id)]?.[1], asValue(def)) ? book : stampSet(book, { [defKey(id)]: asValue(def) }, now);
}

/**
 * The book with new instructions: the next version, the text before it kept as an earlier version (the last
 * AGENT_VERSIONS_KEPT; older ones fall away in `kept`). The same book when the text did not change.
 */
export function bookWithInstructions(book: Fields, id: string, text: string, now: number): Fields {
  const current = textOf(book[textKey(id)]?.[1]);
  if (!current || current.text === text) return book;
  const next = current.version + 1;
  return keptVersions(stampSet(book, { [versionKey(id, current.version)]: current.text, [textKey(id)]: asValue({ text, version: next }) }, now));
}

/** Why an earlier version cannot be restored, or null when it can. */
export function restoreProblem(book: Fields, id: string, version: number): string | null {
  const agent = agentOf(book, id);
  if (!agent) return 'There is no such agent.';
  if (version === agent.text.version) return `Version ${version} is the one in use.`;
  return agent.versions.some((v) => v.version === version) ? null : `Version ${version} is not kept: the last ${AGENT_VERSIONS_KEPT} versions are.`;
}

/** The book with an earlier version's text made the next version; the one in use is kept as an earlier version. */
export function bookWithRestored(book: Fields, id: string, version: number, now: number): Fields {
  const earlier = agentOf(book, id)?.versions.find((v) => v.version === version);
  return earlier ? bookWithInstructions(book, id, earlier.text, now) : book;
}

/** The book without an agent: its fields gone and its head cleared, so every computer drops it. */
export function bookWithoutAgent(book: Fields, id: string, now: number): Fields {
  return stampSet(keepFields(book, (key) => !key.startsWith(prefix(id))), { [headKey(id)]: null, ...(book[agentWithdrawalKey(id)] ? { [agentWithdrawalKey(id)]: null } : {}) }, now);
}

export function bookWithRole(book: Fields, id: string, role: Pick<RoleDef, 'name' | 'kind' | 'about'>, now: number): Fields {
  return stampSet(book, { [roleKey(id)]: { name: role.name.trim(), kind: role.kind, about: role.about.trim() } }, now);
}

export const bookWithoutRole = (book: Fields, id: string, now: number): Fields => stampSet(book, { [roleKey(id)]: null }, now);

/** A new role as the user gives it, after `roleProblem`. */
export const cleanRole = (value: unknown): Pick<RoleDef, 'name' | 'kind' | 'about'> => {
  const v = obj(value);
  return { name: str(v.name), kind: v.kind as RoleKind, about: str(v.about) };
};

// ---- lessons (design section 4) ----------------------------------------------------------------------------------------

export const isLearningMode = (value: unknown): value is LearningMode => (LEARNING_MODES as readonly unknown[]).includes(value);
export const isLessonKey = (key: unknown): key is string => typeof key === 'string' && ID.test(key);

/** The account's learning mode (Settings → Factories). */
export function learningOf(book: Fields): LearningMode {
  const mode = book[ACCOUNT_LEARN]?.[1];
  return isLearningMode(mode) ? mode : DEFAULT_LEARNING;
}

/** Whether a Build part's finished work is tried by a verify part before it is reported done: off unless switched on. */
export const tryFirstOf = (book: Fields): boolean => book[ACCOUNT_TRY_FIRST]?.[1] === true;

/** The book with "Try it before it is called done" switched on or off. */
export const bookWithTryFirst = (book: Fields, on: boolean, now: number): Fields => (tryFirstOf(book) === on && book[ACCOUNT_TRY_FIRST] ? book : stampSet(book, { [ACCOUNT_TRY_FIRST]: on }, now));

/**
 * Whether Factories is switched on for the account (Settings → Experimental → Enable factories): the one rule every place
 * asks, the window and the server alike. Off unless set true, including for a book that has never had the field.
 */
export const factoriesOn = (book: Fields): boolean => book[ACCOUNT_FACTORIES]?.[1] === true;

/** The book with "Enable factories" switched on or off. */
export const bookWithFactories = (book: Fields, on: boolean, now: number): Fields => (factoriesOn(book) === on && book[ACCOUNT_FACTORIES] ? book : stampSet(book, { [ACCOUNT_FACTORIES]: on }, now));

/** How an agent learns: its own mode, else the account's. */
export const agentLearning = (agent: Pick<AccountAgent, 'learn'>, account: LearningMode): LearningMode => agent.learn ?? account;

/**
 * Whether a text is more than one sentence: a line break, or a sentence's end followed by another that starts with a
 * capital letter or a digit ("e.g. this" and "v1.2" stay one).
 */
export const moreThanOneSentence = (text: string): boolean => /\n/.test(text.trim()) || /[.!?]["'”’)\]]*\s+["'“‘(]?[A-Z0-9]/.test(text.trim());

/** Why a lesson's text cannot be kept; null when it can. Every refusal of a lesson's words is worded here. */
export function lessonTextProblem(text: unknown): string | null {
  if (typeof text !== 'string' || !text.trim()) return 'Say the lesson in one sentence.';
  const t = text.trim();
  if (t.length > LESSON_MAX) return `A lesson can be at most ${LESSON_MAX} characters (this one is ${t.length}). Say it in one shorter sentence.`;
  if (moreThanOneSentence(t)) return 'A lesson is one sentence. Say the one thing to do differently, or record each lesson separately.';
  if (holdsKey(t)) return 'That lesson looks like it holds a secret (a key or a token). Lessons never hold secrets: say it without the value.';
  return null;
}

/** Why a lesson cannot be recorded (its words, what taught it); null when it can. */
export function lessonProblem(value: unknown): string | null {
  const v = obj(value);
  const text = lessonTextProblem(v.text);
  if (text) return text;
  const from = obj(v.from);
  if (!(LESSON_SOURCES as readonly unknown[]).includes(from.kind)) return 'Say what taught the lesson: a design sent back, a review finding that was fixed, a check that failed, or the user saying so.';
  if (from.note !== undefined && (typeof from.note !== 'string' || from.note.length > LESSON_NOTE_MAX)) return `What taught it can be at most ${LESSON_NOTE_MAX.toLocaleString('en-US')} characters.`;
  if (typeof from.note === 'string' && holdsKey(from.note)) return 'What taught that lesson looks like it holds a secret (a key or a token), so it cannot be kept with it.';
  return lessonWhereProblem(v.where);
}

/** Why one more lesson cannot be added to this agent (the list is full); null when it can. */
export function lessonsFullProblem(agent: Pick<AccountAgent, 'lessons' | 'def'>, where?: LessonWhere): string | null {
  if (where && !isOwnLesson({ where })) return null;
  return agent.lessons.filter(isOwnLesson).length >= LESSONS_MAX
    ? `${agent.def.name} has ${LESSONS_MAX} lessons, the most an agent may have. Nothing was recorded. The user can fold its lessons into its instructions from the agent's page, which empties the list.`
    : null;
}

function lessonOf(key: string, at: number, value: unknown): AgentLesson | null {
  const v = obj(value);
  const from = obj(v.from);
  if (typeof v.text !== 'string' || !v.text.trim() || v.text.length > LESSON_MAX) return null;
  if (!(LESSON_SOURCES as readonly unknown[]).includes(from.kind)) return null;
  const state = v.state === 'kept' ? 'kept' : v.state === 'proposed' ? 'proposed' : null;
  if (!state) return null;
  return {
    key,
    text: v.text,
    from: { kind: from.kind as LessonSource, note: typeof from.note === 'string' ? from.note.slice(0, LESSON_NOTE_MAX) : '' },
    session: typeof v.session === 'string' && v.session ? v.session : null,
    at: finite(v.at) ? v.at : at,
    version: Number.isInteger(v.version) && (v.version as number) > 0 ? (v.version as number) : 1,
    state,
    seen: state === 'kept' && v.seen === true,
    ...(whereOf(v.where) ? { where: whereOf(v.where)! } : {}),
  };
}

/** An agent's lessons, newest first: at most LESSONS_MAX of its own and LESSON_POINTERS_MAX pointers; a removed one is gone. */
export function lessonsOf(book: Fields, id: string): AgentLesson[] {
  const start = lessonPrefix(id);
  const all = Object.entries(book)
    .flatMap(([key, [at, value]]) => {
      if (!key.startsWith(start) || value === null) return [];
      const lesson = lessonOf(key.slice(start.length), at, value);
      return lesson ? [lesson] : [];
    })
    .sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
  const own = all.filter(isOwnLesson).slice(0, LESSONS_MAX);
  const pointers = all.filter((l) => !isOwnLesson(l)).slice(0, LESSON_POINTERS_MAX);
  return all.filter((l) => own.includes(l) || pointers.includes(l));
}

const storedLesson = (l: Omit<AgentLesson, 'key'>): FieldValue => asValue({ text: l.text, from: { kind: l.from.kind, note: l.from.note }, session: l.session, at: l.at, version: l.version, state: l.state, seen: l.state === 'kept' && l.seen, ...(l.where && !isOwnLesson(l) ? { where: l.where } : {}) });

/** A new lesson as recorded: proposed (Ask first) or kept and not yet seen (Keep, and prune). After `lessonProblem`. */
export function newLesson(raw: { text: string; from: { kind: LessonSource; note?: string }; where?: LessonWhere }, mode: LearningMode, session: string | null, version: number, now: number): Omit<AgentLesson, 'key'> {
  const where = raw.where ? whereOf(raw.where) : undefined;
  return { text: raw.text.trim(), from: { kind: raw.from.kind, note: (raw.from.note ?? '').trim() }, session, at: now, version, state: mode === 'ask' ? 'proposed' : 'kept', seen: false, ...(where && !isOwnLesson({ where }) ? { where } : {}) };
}

/** The book with a lesson set (new, or put back as it was by an Undo). */
export function bookWithLesson(book: Fields, id: string, key: string, lesson: Omit<AgentLesson, 'key'>, now: number): Fields {
  return stampSet(book, { [lessonKey(id, key)]: storedLesson(lesson) }, now);
}

/** What the user may change of a lesson: keep a proposed one, mark a kept one seen, or reword it. */
export interface LessonChange {
  keep?: true;
  seen?: true;
  text?: string;
}

/** Why this change cannot be made; null when it can. */
export function lessonChangeProblem(book: Fields, id: string, key: string, change: LessonChange): string | null {
  const lesson = lessonsOf(book, id).find((l) => l.key === key);
  if (!lesson) return 'That lesson is not there any more.';
  if (change.text !== undefined) return lessonTextProblem(change.text);
  return null;
}

/** The book with one lesson changed; the same book when nothing changed. Keeping or rewording counts as the user having seen it. */
export function bookWithLessonChanged(book: Fields, id: string, key: string, change: LessonChange, now: number): Fields {
  const lesson = lessonsOf(book, id).find((l) => l.key === key);
  if (!lesson) return book;
  const next: AgentLesson = { ...lesson, ...(change.text !== undefined ? { text: change.text.trim() } : {}), ...(change.keep ? { state: 'kept' as const } : {}), seen: lesson.seen || Boolean(change.keep || change.seen || change.text !== undefined) };
  return sameValue(storedLesson(next), storedLesson(lesson)) ? book : bookWithLesson(book, id, key, next, now);
}

/** The book without these lessons (each a tombstone), and the lessons as they were, for Undo. */
export function bookWithoutLessons(book: Fields, id: string, keys: readonly string[], now: number): { book: Fields; removed: AgentLesson[] } {
  const removed = lessonsOf(book, id).filter((l) => keys.includes(l.key));
  if (removed.length === 0) return { book, removed };
  return { book: stampSet(book, Object.fromEntries(removed.map((l) => [lessonKey(id, l.key), null])), now), removed };
}

/** The book with the account's learning mode. */
export const bookWithLearning = (book: Fields, mode: LearningMode, now: number): Fields => (learningOf(book) === mode && book[ACCOUNT_LEARN] ? book : stampSet(book, { [ACCOUNT_LEARN]: mode }, now));

/** The book with an agent's own learning mode (null: the account's). Choosing one asks about its lessons again. */
export function bookWithAgentLearning(book: Fields, id: string, mode: LearningMode | null, now: number): Fields {
  return stampSet(book, { [learnKey(id)]: mode, ...(book[quietKey(id)]?.[1] === true ? { [quietKey(id)]: null } : {}) }, now);
}

/** The book with an agent's lessons no longer asked about (Don't ask again for this agent). */
export const bookWithQuiet = (book: Fields, id: string, now: number): Fields => stampSet(book, { [quietKey(id)]: true }, now);

/** What of an agent's lessons waits on the user: proposed ones to answer, and kept ones not yet seen. */
export interface PendingLessons {
  proposed: number;
  fresh: number;
}

/** One rule for every place that says lessons wait: the agent row, Lessons to review, the page's filter and dots. */
export function pendingLessons(agent: Pick<AccountAgent, 'lessons'>): PendingLessons {
  let proposed = 0;
  let fresh = 0;
  for (const l of agent.lessons) {
    if (l.state === 'proposed') proposed++;
    else if (!l.seen) fresh++;
  }
  return { proposed, fresh };
}

/** Whether a lesson waits on the user (proposed, or kept and not yet seen). */
export const lessonWaits = (l: Pick<AgentLesson, 'state' | 'seen'>): boolean => l.state === 'proposed' || !l.seen;

/** The agent row's line about its lessons, or '' when none waits (idle draws nothing). */
export function pendingLessonsText(p: PendingLessons): string {
  const parts = [p.proposed ? `${p.proposed} ${p.proposed === 1 ? 'lesson' : 'lessons'} to review` : '', p.fresh ? `${p.fresh} new ${p.fresh === 1 ? 'lesson' : 'lessons'}` : ''];
  return parts.filter(Boolean).join(' · ');
}

// ---- what travels ------------------------------------------------------------------------------------------------------

export interface AgentPrivacy {
  /** Project ids and repository keys kept off Kestrel Connect. */
  keptOff: readonly string[];
  /** This computer's id. */
  me: string;
}

const lessonTexts = (book: Fields, id: string): string[] =>
  Object.entries(book).flatMap(([key, [, value]]) => (key.startsWith(lessonPrefix(id)) ? [JSON.stringify(value ?? '')] : []));

/** Stable identity for a project without a repository key, on its own computer. */
export const localAgentProject = (id: string): string => `local:${id}`;
export const isLocalAgentProject = (key: string): boolean => /^local:[a-zA-Z0-9_-]{1,128}$/.test(key);

/** Whether an agent stays on this computer: scoped to a project kept off Kestrel Connect, or a key shape in any of its text. */
export function agentStays(agent: AccountAgent, privacy: AgentPrivacy, book: Fields): boolean {
  if (agent.def.factory === null && isLocalAgentProject(agent.def.scope)) return true;
  if (agent.def.scope !== 'all' && privacy.keptOff.includes(agent.def.scope)) return true;
  const runners = [agent.def.runner, ...agent.def.fallbacks].map((r) => ('preset' in r ? r.preset : `${r.model} ${r.effort}`));
  const run = agent.def.run ? [agent.def.run.command, agent.def.run.ready, agent.def.run.url] : [];
  return [agent.def.name, agent.def.done, agent.text.text, ...agent.versions.map((v) => v.text), ...runners, ...run, ...agent.def.servers, ...agent.files.map((f) => f.name), ...lessonTexts(book, agent.id)].some(holdsKey);
}

function agentIdOf(key: string): string | undefined {
  if (ACCOUNT_KEYS.includes(key)) return undefined;
  return /^(?:ah\||aw\||a\|)([^|]+)/.exec(key)?.[1];
}

/** Earlier versions beyond the last AGENT_VERSIONS_KEPT, and any at or past the version in use, fall away. */
function keptVersions(book: Fields): Fields {
  const drop = new Set<string>();
  for (const key of Object.keys(book)) {
    if (!key.startsWith('ah|')) continue;
    const id = key.slice(3);
    const current = textOf(book[textKey(id)]?.[1]);
    const keep = new Set(current ? versionsOf(book, id, current.version).map((v) => versionKey(id, v.version)) : []);
    for (const k of Object.keys(book)) if (k.startsWith(`${prefix(id)}v|`) && !keep.has(k)) drop.add(k);
  }
  return drop.size > 0 ? keepFields(book, (key) => !drop.has(key)) : book;
}

/**
 * An agent's lessons beyond LESSONS_MAX (the newest kept) and any that cannot be read fall away; a removed one's
 * tombstone stays, so a computer that still has it does not bring it back (the record's own bound limits tombstones).
 */
function keptLessons(book: Fields, id: string): Set<string> {
  const entries = Object.entries(book).filter(([key]) => key.startsWith(lessonPrefix(id)));
  const live = new Set(lessonsOf(book, id).map((l) => lessonKey(id, l.key)));
  return new Set(entries.filter(([key, [, value]]) => value === null || live.has(key)).map(([key]) => key));
}

/**
 * The book as this computer keeps it: only the fields of agents that exist (a deleted one's head kept as its tombstone),
 * the versions and lessons within their bounds, and the roles. With `privacy`, an agent that stays here is marked
 * withdrawn by this computer, one another computer withdrew is dropped, and one made before there was an account is
 * adopted as this computer's.
 */
export function kept(book: Fields, _known?: ReadonlySet<string> | null, privacy?: AgentPrivacy, now = 0): Fields {
  const marks: Record<string, FieldValue> = {};
  const agents = agentsOf(book).filter((agent) => {
    if (!privacy) return true;
    const key = agentWithdrawalKey(agent.id);
    const by = book[key]?.[1];
    if (typeof by === 'string' && by !== privacy.me) return false;
    if (agentStays(agent, privacy, book)) {
      if (agent.head.by !== LOCAL_AGENT_MACHINE) marks[key] = privacy.me;
      return true;
    }
    if (by === privacy.me) marks[key] = null;
    return true;
  });
  const live = new Map(agents.map((agent) => [agent.id, keptLessons(book, agent.id)]));
  const bounded = keptVersions(keepFields(book, (key, stamped) => {
    if (key.startsWith('r|')) return ID.test(key.slice(2)) && !isBuiltInRole(key.slice(2));
    if (key === ACCOUNT_LEARN) return isLearningMode(stamped[1]);
    if (key === ACCOUNT_TRY_FIRST || key === ACCOUNT_FACTORIES) return typeof stamped[1] === 'boolean';
    if (isChannelKey(key)) return keepsChannel(stamped[1]);
    if (key.startsWith('aw|')) return stamped[1] === null || typeof stamped[1] === 'string';
    const id = agentIdOf(key);
    if (!id) return false;
    if (key === headKey(id) && stamped[1] === null) return true;
    const lessons = live.get(id);
    if (!lessons) return false;
    if (key.startsWith(lessonPrefix(id))) return lessons.has(key);
    return key === headKey(id) || key === defKey(id) || key === textKey(id) || key === filesKey(id) || key === learnKey(id) || key === quietKey(id) || key.startsWith(`${prefix(id)}v|`);
  }));
  if (!privacy) return bounded;
  const adopted = Object.fromEntries(Object.entries(marks).filter(([key, value]) => book[key]?.[1] !== value));
  for (const agent of agentsOf(bounded)) {
    if (agent.head.by === LOCAL_AGENT_MACHINE && !agentStays(agent, privacy, bounded)) adopted[headKey(agent.id)] = asValue({ ...agent.head, by: privacy.me });
  }
  return Object.keys(adopted).length > 0 ? stampSet(bounded, adopted, now) : bounded;
}

/** What of the book may leave this computer: every agent that does not stay here, and the roles without a key shape. */
export function travelling(book: Fields, privacy: AgentPrivacy): Fields {
  const blocked = new Set(agentsOf(book).filter((agent) => agentStays(agent, privacy, book)).map((agent) => agent.id));
  for (const [key, value] of Object.entries(book)) if (!fieldFits(key, value) && agentIdOf(key)) blocked.add(agentIdOf(key)!);
  return boundFields(keepFields(kept(book), (key, [, value]) => {
    if (key.startsWith('r|')) return value === null || !holdsKey(JSON.stringify(value));
    if (ACCOUNT_KEYS.includes(key)) return true;
    // A notify channel holds names only; its secret is in Vault (shared/notify-channels.ts).
    if (isChannelKey(key)) return value === null || !holdsKey(JSON.stringify(value));
    const id = agentIdOf(key)!;
    if (key.startsWith('aw|')) return true;
    return !blocked.has(id) && typeof book[agentWithdrawalKey(id)]?.[1] !== 'string';
  }));
}

/** The account's fields as this computer keeps them: what arrives is held to the same rule as what leaves. */
export const arriving = (book: Fields, privacy: AgentPrivacy): Fields => travelling(book, privacy);

// ---- who runs an agent's part ---------------------------------------------------------------------------------------

/**
 * An agent's runner as a preset the routing path takes (`nextRunner`, the pass-on, smart routing): a named preset from the
 * presets there are (null when it is gone), or the agent, model and effort it names, under an id of its own.
 */
export function runnerPreset(runner: AgentRunner, presets: readonly ModelPreset[], agent: Pick<AccountAgent, 'id' | 'def'>, index: number): ModelPreset | null {
  if ('preset' in runner) {
    if (runner.id !== undefined) return presets.find((p) => p.id === runner.id) ?? null;
    const wanted = runner.preset.toLowerCase();
    return presets.find((p) => p.name.toLowerCase() === wanted) ?? null;
  }
  return { id: `agent:${agent.id}:${index}`, name: index === 0 ? agent.def.name : `${agent.def.name}, fallback ${index}`, agent: runner.agent, model: runner.model, effort: runner.effort, fast: false };
}

/**
 * A runner pointed at the preset it now is: one naming a preset folded into another (`moved`, shared/account-who.ts
 * `movedOf`) names the one kept, by id and its name now; one written before ids were the account's (a name alone) is
 * given the id of the preset of that name. Anything else is returned as it is (the same object).
 */
export function pointedRunner(runner: AgentRunner, moved: ReadonlyMap<string, string>, presets: readonly ModelPreset[]): AgentRunner {
  if (!('preset' in runner)) return runner;
  const id = runner.id !== undefined ? (moved.get(runner.id) ?? runner.id) : presets.find((p) => p.name.toLowerCase() === runner.preset.toLowerCase())?.id;
  const preset = id !== undefined ? presets.find((p) => p.id === id) : undefined;
  if (!preset || (runner.id === preset.id && runner.preset === preset.name)) return runner;
  return { preset: preset.name, id: preset.id };
}

/** Everyone an agent's work may go to, first choice first, each once; a named preset that is gone is left out. */
export function agentRunners(agent: Pick<AccountAgent, 'id' | 'def'>, presets: readonly ModelPreset[]): ModelPreset[] {
  const runners = [agent.def.runner, ...agent.def.fallbacks].map((r, i) => runnerPreset(r, presets, agent, i)).filter((p): p is ModelPreset => p !== null);
  return runners.filter((p, i) => runners.findIndex((q) => q.id === p.id) === i);
}

/** The preset a new agent for a role starts on: the role's own in Who does what, else the first there is; null with none. */
export function startingRunner(who: Pick<WhoDoesWhat, 'presets' | 'roles' | 'orchestrate' | 'orchestrators'>, role: Pick<RoleDef, 'kind'> & { id?: string } | undefined | null): AgentRunner | null {
  const presetRole = role ? presetRoleOf(role.kind) : null;
  const id = role?.id === 'orchestrator' ? who.orchestrators?.[0] ?? who.orchestrate : presetRole ? who.roles[presetRole] : null;
  const preset = who.presets.find((p) => p.id === id) ?? who.presets[0];
  return preset ? { preset: preset.name, id: preset.id } : null;
}
