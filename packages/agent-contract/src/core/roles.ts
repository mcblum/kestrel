// Roles are open (Factories, docs/designs/factories.md section 2). A role is a name the user gives a kind of work;
// its kind carries the behaviour. There are four kinds, closed: design and build write in their host's worktree,
// review and verify never write. Built-in roles cannot be removed. The user adds roles of any kind
// in the agents' book (`r|<id>`, shared/account-agents.ts).
// Everything Kestrel does differently by role is decided by the kind, through `kindOf`, never by a role's words.
// Pure and browser-safe.
import { ROLE_LABEL, ROLES, ROLE_HELP, roleWord, type Role } from '../agents/who-does-what.ts';

export const ROLE_KINDS = ['design', 'build', 'review', 'verify'] as const;
export type RoleKind = (typeof ROLE_KINDS)[number];
export const KIND_LABEL: Record<RoleKind, string> = { design: 'Design', build: 'Build', review: 'Review', verify: 'Verify' };

/** A role: what `delegate` and `spawn` take by name, and what an agent fills. */
export interface RoleDef {
  id: string;
  name: string;
  kind: RoleKind;
  /** What the role is for, in a line. */
  about: string;
}

/** Orchestration has its own assignment and uses Build's execution rules. */
export const BUILT_IN_ROLES: readonly RoleDef[] = [
  ...ROLES.map((r) => ({ id: r, name: ROLE_LABEL[r], kind: r, about: ROLE_HELP[r] })),
  { id: 'orchestrator', name: 'Orchestrator', kind: 'build', about: 'Coordinate work and start new project sessions' },
];
export const isBuiltInRole = (id: string): id is Role | 'orchestrator' => BUILT_IN_ROLES.some((r) => r.id === id);
export const isRoleKind = (value: unknown): value is RoleKind => (ROLE_KINDS as readonly unknown[]).includes(value);

/** The roles there are: the built-in roles, then the user's, in the order given. */
export const rolesWith = (added: readonly RoleDef[]): RoleDef[] => [...BUILT_IN_ROLES, ...added.filter((r) => !isBuiltInRole(r.id))];

const fold = (s: string): string => s.trim().toLowerCase();

/** The role a name or id stands for (case and surrounding spaces ignored), or null when there is none. */
export function roleNamed(name: string | null | undefined, roles: readonly RoleDef[] = BUILT_IN_ROLES): RoleDef | null {
  if (!name) return null;
  const wanted = fold(name);
  return roles.find((r) => r.id === name) ?? roles.find((r) => fold(r.id) === wanted || fold(r.name) === wanted) ?? null;
}

/** The kind of a role (by id or name), or null when it is no role there is. The one place a role becomes behaviour. */
export const kindOf = (role: string | null | undefined, roles: readonly RoleDef[] = BUILT_IN_ROLES): RoleKind | null => roleNamed(role, roles)?.kind ?? null;

/** Whether work of this kind changes files: design and build do; review and verify only read and run. */
export const kindWrites = (kind: RoleKind): boolean => kind === 'design' || kind === 'build';

/**
 * Whose presets in Who does what a role's part runs on when no agent fills it (`whoDoes` found none): a built-in role
 * its own, a role the user added the built-in role of its kind. Verify has no built-in role, so a verify part with no
 * agent is left to the caller's own agent, as a role with no preset is.
 */
export const presetRoleOf = (kind: RoleKind): Role | null => (kind === 'verify' ? null : kind);

/**
 * A role as a part carries it (a guest, a role's run): its id, and for a role the user added its kind and name, so the
 * part is decided and worded the same after the book changes. An original preset role is its id alone, as records were before
 * roles were opened, so nothing stored then reads differently now.
 */
export interface RolePart {
  role: string;
  kind?: RoleKind;
  name?: string;
}

/** A role as a part carries it. */
export const partOf = (role: RoleDef): RolePart => (isBuiltInRole(role.id) && role.id !== 'orchestrator' ? { role: role.id } : { role: role.id, kind: role.kind, name: role.name });

/** The kind of the role a part was started for: what every check on a part's role reads. */
export const partKind = (part: RolePart): RoleKind => part.kind ?? kindOf(part.role) ?? 'build';

/** What a part's role is called in a sentence. */
export const partLabel = (part: RolePart): string => roleWord(part);

/** Whose presets a part runs on when no agent fills it (`presetRoleOf`). */
export const partPresets = (part: RolePart): Role | null => presetRoleOf(partKind(part));

/** A stored part's role, or null when it cannot be read: a built-in id, or an added role with its kind. */
export function sanitizeRolePart(value: Record<string, unknown>): RolePart | null {
  if (typeof value.role !== 'string' || !value.role) return null;
  if (isBuiltInRole(value.role)) return partOf(roleNamed(value.role)!);
  if (!isRoleKind(value.kind)) return null;
  return { role: value.role, kind: value.kind, ...(typeof value.name === 'string' && value.name ? { name: value.name } : {}) };
}

/** Why a role name is not one there is, naming the roles that are; null when it is. */
export function unknownRoleRefusal(name: string, roles: readonly RoleDef[]): string | null {
  return roleNamed(name, roles) ? null : `Unknown role "${name}". The roles here are: ${roles.map((r) => `${r.name} (${r.kind})`).join(', ')}; or leave role out.`;
}

/**
 * The agent of the account's book that ran a part (shared/account-agents.ts), the version of its instructions it was
 * given, and the factory it was found in (shared/account-factories.ts; absent for a part from before factories).
 */
export interface PartAgent {
  id: string;
  version: number;
  factory?: string;
}

/** A role's work in flight: what was asked and who has been tried, so it can be given to the next. Stored with the session. */
export interface RoleRun extends RolePart {
  /** The task as it was given, without anything Kestrel put before it. */
  brief: string;
  /** Runner ids already tried (preset ids, or an agent's own runners'), this session's own last. */
  tried: string[];
  /** The agent that runs the part, when one fills the role (`whoDoes`); absent when the role's presets do. */
  agent?: PartAgent;
  /** The factory the part was resolved in (a run's, or the project's default); absent with none. */
  factory?: string;
}

/** A stored part's agent, or null when it cannot be read: what a session's row and a role's run both read. */
export const sanitizePartAgent = (value: unknown): PartAgent | null => {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof v.id !== 'string' || !v.id || !Number.isInteger(v.version) || (v.version as number) <= 0) return null;
  return { id: v.id, version: v.version as number, ...(typeof v.factory === 'string' && /^[\w-]{1,80}$/.test(v.factory) ? { factory: v.factory } : {}) };
};

export function sanitizeRoleRun(value: unknown): RoleRun | null {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const part = sanitizeRolePart(v);
  if (!part || typeof v.brief !== 'string' || !Array.isArray(v.tried)) return null;
  const agent = sanitizePartAgent(v.agent);
  const factory = typeof v.factory === 'string' && /^[\w-]{1,80}$/.test(v.factory) ? v.factory : null;
  return { ...part, brief: v.brief, tried: v.tried.filter((id): id is string => typeof id === 'string'), ...(agent ? { agent } : {}), ...(factory ? { factory } : {}) };
}

/** How long a role's name may be, as a tool takes it and as the user writes it. */
export const ROLE_NAME_MAX = 40;
