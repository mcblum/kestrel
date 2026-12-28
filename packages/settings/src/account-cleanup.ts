// What Kestrel cleans up by itself, for the whole account (worker-nodes.md 17.1; "There is always one set of things",
// CLAUDE.md). Pure and browser-safe.
//
// The merge clean-up policy (shared/cleanup-policy.ts) and the automatic removal of worktrees (17.2) are stamped fields
// in one book (shared/arrangement.ts's `Fields`, merged per field, the later stamp winning), kept by every computer
// (cleanup/book.ts) and, with an account, carried by connect/link/book-sync.ts as one sealed record per computer:
//
//   p|<scope>|archive          the merge policy's switches, per scope; null on all three: a project's own policy
//   p|<scope>|removeWorktree   was cleared and it follows `*` again
//   p|<scope>|deleteBranch
//   auto|node                  worker nodes remove safe worktrees after a merge and on a low disk; unset means on
//   auto|desktop               desktops do; unset means off
//   idle                       clean worktrees nobody uses are removed, on every computer; unset means on, unless a switch
//                              above was turned off by hand before this one existed
//   idleDays                   after how many idle days (1 to 90; unset means 7)
//   failedRuns                 a scheduled run that failed loses its worktree after `failedRunDays`; unset means on, off
//                              keeps it until somebody removes it
//   failedRunDays              how many days a scheduled run that failed keeps its worktree for Retry stage (0 to 90; unset
//                              means 7); a workflow's own `keepFailedRunDays` goes first
//
// A scope is `*` (every project), a project by the name every computer knows it by (`account|<repository key>`,
// shared/account-projects.ts), or a plain folder's project id, which is this computer's own and never travels.
import { awayIdOfRepo } from '@kestrel/agent-contract/connect';
import type { Fields, FieldValue } from '@kestrel/agent-contract/sidebar';
import { GLOBAL_POLICY, type CleanupPolicy, type PolicyByScope } from './cleanup-policy.ts';
import type { KestrelKind } from '@kestrel/agent-contract/core';
import { FAILED_RUN_DAYS_DEFAULT, failedRunDaysProblem } from '@kestrel/agent-contract/workflows';

/** The list every computer's record is in, before tagging. */
export const CLEANUP_LIST = 'cleanup';
/** What a computer's record is filed under, before tagging. */
export const cleanupLabel = (machineId: string): string => `cleanup|${machineId}`;

const SWITCHES = ['archive', 'removeWorktree', 'deleteBranch'] as const;
const POLICY = 'p|';
export const policyField = (scope: string, name: keyof CleanupPolicy): string => `${POLICY}${scope}|${name}`;
export const AUTO_FIELD: Readonly<Record<KestrelKind, string>> = { node: 'auto|node', app: 'auto|desktop' };
export const IDLE_FIELD = 'idle';
export const IDLE_DAYS_FIELD = 'idleDays';
export const FAILED_RUNS_FIELD = 'failedRuns';
export const FAILED_RUN_DAYS_FIELD = 'failedRunDays';

/** Idle days before a safe worktree is removed by itself (Matt, 2026-12-11: "7 days to start ... adjustable"). */
export const IDLE_DAYS_DEFAULT = 7;
export const IDLE_DAYS_MIN = 1;
export const IDLE_DAYS_MAX = 90;

/** The automatic removal's settings as the book says them, defaults filled in. */
export interface AutoRemoval {
  /** After a merge and on a low disk, on worker nodes (unset: on). */
  node: boolean;
  /** The same on desktops (unset: off). */
  desktop: boolean;
  /** Clean worktrees nobody used for `idleDays` are removed, on every computer (Matt, 2026-12-28: on unless switched off). */
  idle: boolean;
  idleDays: number;
  /** A failed scheduled run's worktree is removed after `failedRunDays`; off keeps it until somebody removes it. */
  failedRuns: boolean;
  /** Days a scheduled run that failed keeps its worktree, unless its workflow says otherwise; 0 keeps none. */
  failedRunDays: number;
}

export const DEFAULT_AUTO_REMOVAL: AutoRemoval = { node: true, desktop: false, idle: true, idleDays: IDLE_DAYS_DEFAULT, failedRuns: true, failedRunDays: FAILED_RUN_DAYS_DEFAULT };

/** How long the account keeps a failed scheduled run's worktree, in days; `Infinity` until somebody removes it. */
export const failedRunKeepDays = (auto: AutoRemoval): number => (auto.failedRuns ? auto.failedRunDays : Infinity);

/** Whether this kind of computer removes safe worktrees after a merge and on a low disk. */
export const autoRemovalOn = (auto: AutoRemoval, kind: KestrelKind): boolean => (kind === 'node' ? auto.node : auto.desktop);

/** Why this cannot be a number of idle days, or null when it can. */
export function idleDaysProblem(value: unknown): string | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= IDLE_DAYS_MIN && value <= IDLE_DAYS_MAX ? null : `Choose a whole number of days from ${IDLE_DAYS_MIN} to ${IDLE_DAYS_MAX}.`;
}

/** The scope and switch a policy field names; null for any other field. */
function policyKey(key: string): { scope: string; name: keyof CleanupPolicy } | null {
  if (!key.startsWith(POLICY)) return null;
  const cut = key.lastIndexOf('|');
  const name = key.slice(cut + 1);
  const scope = key.slice(POLICY.length, cut);
  return scope.length > 0 && (SWITCHES as readonly string[]).includes(name) ? { scope, name: name as keyof CleanupPolicy } : null;
}

/** Every scope's policy the book holds, by the book's scope names. A scope whose three fields are all cleared has none. */
export function policiesOfBook(book: Fields): Record<string, CleanupPolicy> {
  const found = new Map<string, Partial<Record<keyof CleanupPolicy, boolean>>>();
  for (const [key, [, value]] of Object.entries(book)) {
    const at = policyKey(key);
    if (!at || value === null) continue;
    found.set(at.scope, { ...found.get(at.scope), [at.name]: value === true });
  }
  const out: Record<string, CleanupPolicy> = {};
  for (const [scope, v] of found) {
    const removeWorktree = v.removeWorktree === true;
    out[scope] = { archive: v.archive === true, removeWorktree, deleteBranch: removeWorktree && v.deleteBranch === true };
  }
  return out;
}

/** The fields that set one scope's policy; null clears it (a project then follows `*` again). */
export function fieldsOfPolicy(scope: string, policy: CleanupPolicy | null): Record<string, FieldValue> {
  return Object.fromEntries(SWITCHES.map((name) => [policyField(scope, name), policy ? policy[name] : null]));
}

/** The automatic removal's settings, defaults filled in for what is unset or not understood. */
export function autoOfBook(book: Fields): AutoRemoval {
  const flag = (key: string, fallback: boolean) => (typeof book[key]?.[1] === 'boolean' ? (book[key]![1] as boolean) : fallback);
  const days = book[IDLE_DAYS_FIELD]?.[1];
  // Somebody who had turned the removal off by hand is not opted into the idle one, which was part of it.
  const refused = [AUTO_FIELD.node, AUTO_FIELD.app].some((key) => book[key]?.[1] === false);
  const failedDays = book[FAILED_RUN_DAYS_FIELD]?.[1];
  return {
    node: flag(AUTO_FIELD.node, DEFAULT_AUTO_REMOVAL.node),
    desktop: flag(AUTO_FIELD.app, DEFAULT_AUTO_REMOVAL.desktop),
    idle: flag(IDLE_FIELD, !refused),
    idleDays: idleDaysProblem(days) === null ? (days as number) : IDLE_DAYS_DEFAULT,
    failedRuns: flag(FAILED_RUNS_FIELD, DEFAULT_AUTO_REMOVAL.failedRuns),
    failedRunDays: failedRunDaysProblem(failedDays) === null ? (failedDays as number) : FAILED_RUN_DAYS_DEFAULT,
  };
}

/** The scope a project's own policy is kept under: its first repository's account name, or (a plain folder) its id. */
export const bookScopeOf = (project: { id: string; repos: readonly string[] }): string => (project.repos[0] ? awayIdOfRepo(project.repos[0]) : project.id);

/**
 * The book's policies as this computer's projects have them: `*`, each project of `projects` whose scope has one, and
 * a policy kept under a plain project id (this computer's own) as it is. A policy of a repository this computer has no
 * project for is left out.
 */
export function localPolicies(book: Fields, projects: readonly { id: string; repos: readonly string[] }[]): PolicyByScope {
  const byScope = policiesOfBook(book);
  const out: Record<string, CleanupPolicy> = {};
  for (const [scope, policy] of Object.entries(byScope)) if (!scope.startsWith('account|')) out[scope] = policy;
  for (const project of projects) {
    const policy = byScope[bookScopeOf(project)];
    if (policy) out[project.id] = policy;
  }
  return out;
}

/** Whether a scope may leave this computer: `*`, or a project by its account name that is not kept off. */
const scopeTravels = (scope: string, keptOff: ReadonlySet<string>): boolean => scope === GLOBAL_POLICY || (scope.startsWith('account|') && !keptOff.has(scope));

/** The automatic removal's own fields. */
const AUTO_KEYS: ReadonlySet<string> = new Set([AUTO_FIELD.node, AUTO_FIELD.app, IDLE_FIELD, IDLE_DAYS_FIELD, FAILED_RUNS_FIELD, FAILED_RUN_DAYS_FIELD]);

/** Whether a field is one of the book's at all, and may travel. `keptOff`: account names of projects kept off Kestrel Connect. */
function travels(key: string, keptOff: ReadonlySet<string>): boolean {
  if (AUTO_KEYS.has(key)) return true;
  const at = policyKey(key);
  return at !== null && scopeTravels(at.scope, keptOff);
}

/** What of the book leaves this computer: never a plain folder's policy, nor one of a project kept off. */
export function travelling(book: Fields, keptOff: ReadonlySet<string>): Fields {
  return Object.fromEntries(Object.entries(book).filter(([key]) => travels(key, keptOff)));
}

/** What of the account's fields this computer takes in: only the book's own fields, by account names. */
export function arriving(fields: Fields): Fields {
  return travelling(fields, new Set());
}

/**
 * What a computer's local `cleanup-policy` setting (from before the policy was the account's) writes into its book:
 * nothing unless it turns something on, so a computer with the defaults never overwrites switches set elsewhere.
 * `scopeOf`: a local project id's book scope, or null for a project that is gone.
 */
export function migrationOf(local: PolicyByScope, scopeOf: (projectId: string) => string | null): Record<string, FieldValue> {
  const on = Object.values(local).some((p) => p.archive || p.removeWorktree || p.deleteBranch);
  if (!on) return {};
  const out: Record<string, FieldValue> = {};
  for (const [scope, policy] of Object.entries(local)) {
    const named = scope === GLOBAL_POLICY ? GLOBAL_POLICY : scopeOf(scope);
    if (named) Object.assign(out, fieldsOfPolicy(named, policy));
  }
  return out;
}
