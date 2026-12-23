// The repository's own notes for an agent (Factories, docs/designs/factories.md section 16, "The repo's own notes"; Matt,
// 2026-12-11: "Perhaps they list the specifics under `agents/design.md` in each iOS repo or something"). An agent that
// serves several projects keeps what is particular to each in that repository: `agents/<role>.md` by default, or the
// path its definition names. Kestrel never reads the file into a standing instruction; when it is there at the commit
// the session starts from, the agent's block says to read it first, by its path alone.
//
// Which projects have notes is shown on the agent's page: each computer answers for the projects it has, at their
// default branch as last fetched (agent-book/notes.ts), and its answers travel in the per-computer record the agents'
// parts use (`agent-parts|<machine>`, shared/agent-parts.ts) as fields `n|<machine>|<agent>`, so a project only another
// computer has is answered there. A project no computer that answered has says so rather than "no". Pure and
// browser-safe.
import type { FieldValue, Fields } from '../sidebar/arrangement.ts';

/** The longest notes path an agent's definition may name. */
export const NOTES_PATH_MAX = 200;
/** The folder the default notes path is in. */
export const NOTES_DIR = 'agents';

/** A role's name as a file name: lowercased, spaces as dashes, nothing that could leave the folder. */
export function notesSlug(roleName: string): string {
  const slug = roleName.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]+/gu, '').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'agent';
}

/** Where a role's notes are by default: `agents/design.md`, `agents/qa.md`, `agents/ios-designer.md`. */
export const defaultNotesPath = (roleName: string): string => `${NOTES_DIR}/${notesSlug(roleName)}.md`;

/** Why a notes path cannot be used; null when it can. It stays inside the repository: relative, no `..`, bounded. */
export function notesPathProblem(path: unknown): string | null {
  if (typeof path !== 'string' || !path.trim()) return 'Name the notes file by its path in the repository, such as agents/design.md, or leave it empty for the default.';
  const p = path.trim();
  if (p.length > NOTES_PATH_MAX) return `A notes path can be at most ${NOTES_PATH_MAX} characters.`;
  if (p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:/.test(p) || p.startsWith('~')) return `The notes path "${p}" is not inside the repository: give it relative to the repository's top, such as agents/design.md.`;
  const parts = p.split(/[\\/]/);
  if (parts.some((s) => s === '..')) return `The notes path "${p}" leaves the repository: it may not contain "..".`;
  if (parts.some((s) => s === '' || s === '.') || p.endsWith('/')) return `The notes path "${p}" is not a file path: name one file, such as agents/design.md.`;
  if (parts[0] === '.git') return `The notes path "${p}" is inside git's own folder: name a file of the repository.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f:*?"<>|]/.test(p)) return `The notes path "${p}" has characters a file path cannot have.`;
  return null;
}

/** An agent's notes path: the one its definition names, else its role's default. */
export const notesPathOf = (def: { notes?: string | null }, roleName: string): string => (def.notes ? def.notes : defaultNotesPath(roleName));

/** The one line the agent's block carries when the notes file is there: its path, never its contents. */
export const notesLine = (path: string): string =>
  `Before you start, read ${path} in this repository: it holds what is particular to this project for this role, and it comes before the general instructions below where they differ.`;

// ---- which projects have notes, across the account -------------------------------------------------------------------

/** One computer's answer for one project: whether the notes file is on its default branch as last fetched. */
export interface NotesAnswer {
  /** The project's id on that computer (what a kept-off project is known by there). */
  project: string;
  has: boolean;
  path?: string;
}

/** One computer's answers for one agent, by repository key. */
export type AgentNotesAnswers = Record<string, NotesAnswer>;

/** This computer's answers for every agent it answered for, by agent id. */
export type NotesAnswers = Record<string, AgentNotesAnswers>;

/** A project an agent serves, as its page shows it: whether it has notes there, and which computer said so. */
export interface AgentNotesRow {
  /** The project, by repository key. */
  repo: string;
  /** `yes` or `no` as a computer that has the project answered; `unknown` when no computer that answered has it. */
  state: 'yes' | 'no' | 'unknown';
  /** The computer that answered, by id; null for this one, or when no computer answered. */
  machine: string | null;
  /** The path looked for. */
  path: string;
}

const NOTES_KEY = 'n|';
const ID = /^[\w-]{1,80}$/;
/** Projects answered for per agent and computer: an agent serves at most its factory's projects. */
export const NOTES_REPOS_MAX = 100;

export const notesKey = (machine: string, agent: string): string => `${NOTES_KEY}${machine}|${agent}`;
export const isNotesKey = (key: string): boolean => key.startsWith(NOTES_KEY);

/** The field's value: short names, `{ <repo>: { p, h } }`. */
const notesValue = (answers: AgentNotesAnswers): FieldValue =>
  Object.fromEntries(Object.entries(answers).slice(0, NOTES_REPOS_MAX).map(([repo, a]) => [repo, { p: a.project, h: a.has, ...(a.path ? { path: a.path } : {}) }])) as unknown as FieldValue;

/** A notes field back as its computer, agent and answers, or null when it cannot be read. */
export function notesOfField(key: string, value: unknown): { machine: string; agent: string; answers: AgentNotesAnswers } | null {
  if (!isNotesKey(key)) return null;
  const [machine, agent, ...rest] = key.slice(NOTES_KEY.length).split('|');
  if (!machine || machine.length > 200 || !agent || !ID.test(agent) || rest.length > 0) return null;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const answers: AgentNotesAnswers = {};
  for (const [repo, raw] of Object.entries(value as Record<string, unknown>).slice(0, NOTES_REPOS_MAX)) {
    const v = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
    if (!v || !repo || repo.length > 300 || typeof v.p !== 'string' || typeof v.h !== 'boolean') continue;
    answers[repo] = { project: v.p, has: v.h, ...(typeof v.path === 'string' ? { path: v.path } : {}) };
  }
  return { machine, agent, answers };
}

/** The notes fields of a record, readable ones only. */
export function notesFieldsOf(fields: Fields): Fields {
  return Object.fromEntries(Object.entries(fields).filter(([key, [, value]]) => notesOfField(key, value) !== null));
}

/**
 * This computer's answers as fields `n|<machine>|<agent>`, stamped `now` where they changed and kept as they were where
 * they did not; its fields for an agent it no longer answers for are left out. Another computer's are untouched.
 */
export function withOwnNotes(fields: Fields, machine: string, answers: NotesAnswers, now: number): Fields {
  const mine = `${NOTES_KEY}${machine}|`;
  const others = Object.fromEntries(Object.entries(fields).filter(([key]) => !key.startsWith(mine)));
  const own = Object.fromEntries(Object.entries(answers).filter(([agent]) => ID.test(agent)).map(([agent, a]) => {
    const key = notesKey(machine, agent);
    const value = notesValue(a);
    const before = fields[key];
    return [key, before && JSON.stringify(before[1]) === JSON.stringify(value) ? before : ([now, value] as const)];
  }));
  return { ...others, ...own };
}

/**
 * What of the notes fields leaves this computer: its own (written as `local` before it had an account, then named by its
 * id), less the answers for a project kept off Kestrel Connect, which name nothing of it.
 */
export function travellingNotes(fields: Fields, me: string, local: string, keptOff: readonly string[]): Fields {
  return Object.fromEntries(Object.entries(fields).flatMap(([key, [at, value]]) => {
    const read = notesOfField(key, value);
    if (!read || (read.machine !== me && read.machine !== local)) return [];
    const answers = Object.fromEntries(Object.entries(read.answers).filter(([repo, a]) => !repo.startsWith('local:') && !keptOff.includes(a.project)));
    return [[notesKey(me, read.agent), [at, notesValue(answers)] as const]];
  }));
}

/**
 * The rows an agent's page shows: for each project it serves (by repository key), this computer's answer first, else
 * the first other computer's that says yes, else one that says no; with none, unknown.
 */
export function notesRowsOf(agent: string, repos: readonly string[], path: string, fields: Fields, me: string, local: string): AgentNotesRow[] {
  const answered = Object.entries(fields).flatMap(([key, [, value]]) => {
    const read = notesOfField(key, value);
    return read && read.agent === agent ? [read] : [];
  });
  const own = answered.filter((r) => r.machine === me || r.machine === local);
  const others = answered.filter((r) => r.machine !== me && r.machine !== local).sort((a, b) => a.machine.localeCompare(b.machine));
  return repos.map((repo) => {
    const applicable = (answer: NotesAnswer | undefined) => answer && (!answer.path || answer.path === path);
    const here = own.find((r) => applicable(r.answers[repo]));
    if (here) return { repo, state: here.answers[repo]!.has ? 'yes' : 'no', machine: null, path };
    const there = others.find((r) => applicable(r.answers[repo]) && r.answers[repo]?.has) ?? others.find((r) => applicable(r.answers[repo]));
    if (there) return { repo, state: there.answers[repo]!.has ? 'yes' : 'no', machine: there.machine, path };
    return { repo, state: 'unknown', machine: null, path };
  });
}

/** The projects an agent serves, by repository key: its one project, else every project of its factory. */
export function agentRepos(agent: { def: { scope: string; factory: string | null } }, factories: readonly { id: string; projects: readonly string[] }[]): string[] {
  if (agent.def.scope !== 'all') return [agent.def.scope];
  return [...(factories.find((f) => f.id === agent.def.factory)?.projects ?? [])].slice(0, NOTES_REPOS_MAX);
}

/** A row in words, as the page and a tool say it. */
export function notesRowText(row: AgentNotesRow, machineName: (id: string) => string): string {
  if (row.state === 'unknown') return `${row.repo}: not on any computer that answered, so whether it has ${row.path} is not known`;
  const where = row.machine ? ` (on ${machineName(row.machine)})` : '';
  return row.state === 'yes' ? `${row.repo}: has ${row.path}${where}` : `${row.repo}: no ${row.path}${where}`;
}
