// "Try it before it is called done" (Factories, design section 5; Settings → Factories): whether a Build part's finished
// turn is followed by a verify part before its report goes up as done. One pure rule, here, says which part, which agent
// and when not: never while the setting is off, never for a part that is not of kind build, never for a part that changed
// no file, never twice for the same state of its worktree, and never with no verify agent for the project. A verify
// part that cannot run does not hold the report back: the rule says why it was not tried, and the report says so.
import type { AgentRun } from '@kestrel/agent-contract/shared/account-agents';
import type { RoleKind } from '@kestrel/agent-contract/shared/roles';

/** A verify agent of the account's book that applies to the part's project. */
export interface TryFirstAgent {
  /** The agent's id in the book. */
  id: string;
  name: string;
  /** The role it fills, by id: the role the verify part is started with. */
  role: string;
  run: AgentRun | null;
}

export interface TryFirstInputs {
  /** The account's setting. */
  on: boolean;
  /** The kind of the part whose turn ended; null for a session that is no part. */
  kind: RoleKind | null;
  /** Whether the part's turn ended done (not failed, not stopped, not waiting). */
  done: boolean;
  /** Whether the part changed a file. */
  changed: boolean;
  /** The worktree's state as tried: its commit and what is not committed; null when it cannot be read. */
  state: string | null;
  /** The states already tried for this part. */
  tried: readonly string[];
  /** The project's verify agent, the first by the book's order; null when it has none. */
  verifier: TryFirstAgent | null;
  /** Why that agent cannot run here now (not connected, signed out, out of usage); null when it can. */
  cannotRun: string | null;
  /** Why this computer has no browser to try it in (a node without one); null when it has. */
  noBrowser: string | null;
  /** Why this computer cannot run a simulator (not a Mac with Xcode); null when it can. */
  noSimulator: string | null;
}

export type TryFirstStep =
  | { type: 'none' }
  | { type: 'start'; agent: TryFirstAgent; state: string }
  | { type: 'not-tried'; reason: string; state: string | null };

/** Whether what the agent's `run` opens is an app in a simulator rather than a page: an address that is not http(s). */
export function needsSimulator(run: AgentRun | null): boolean {
  const url = run?.url.trim() ?? '';
  return url !== '' && !/^https?:\/\//i.test(url);
}

/** Whether what the agent's `run` opens is a page in a browser. */
export const needsBrowser = (run: AgentRun | null): boolean => /^https?:\/\//i.test(run?.url.trim() ?? '');

/** The one rule. */
export function tryFirstStep(i: TryFirstInputs): TryFirstStep {
  if (!i.on || i.kind !== 'build' || !i.done || !i.changed || !i.verifier) return { type: 'none' };
  if (i.state !== null && i.tried.includes(i.state)) return { type: 'none' };
  const reason = i.cannotRun ?? (needsSimulator(i.verifier.run) ? i.noSimulator : null) ?? (needsBrowser(i.verifier.run) ? i.noBrowser : null);
  if (reason) return { type: 'not-tried', reason, state: i.state };
  if (i.state === null) return { type: 'not-tried', reason: 'Kestrel could not read the state of its worktree.', state: null };
  return { type: 'start', agent: i.verifier, state: i.state };
}

/** The line the Build part's report carries when it was not tried. */
export const notTriedLine = (agent: string, reason: string): string => `Not tried by ${agent}: ${reason}`;

/**
 * What a Build part keeps about being tried, with its record through the facade, so a restart finds it: the verify part
 * trying it while its report waits (`held`: who, their agent's name and what its turn ended with), the states of its
 * worktree already tried, and the line its next report carries.
 */
export interface TryFirstRecord {
  held: { verifierId: string; agent: string; detail: string } | null;
  tried: string[];
  line: string | null;
}

export const NO_TRY_FIRST: TryFirstRecord = { held: null, tried: [], line: null };
/** States of one Build part kept: the newest. */
const TRIED_KEPT = 50;
const TEXT_MAX = 4_000;

/** A stored record as read back: anything unreadable is left out. */
export function asTryFirstRecord(raw: unknown): TryFirstRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const h = r.held && typeof r.held === 'object' ? (r.held as Record<string, unknown>) : null;
  const held = h && typeof h.verifierId === 'string' && h.verifierId && typeof h.agent === 'string' && typeof h.detail === 'string' ? { verifierId: h.verifierId, agent: h.agent.slice(0, TEXT_MAX), detail: h.detail.slice(0, TEXT_MAX) } : null;
  const tried = Array.isArray(r.tried) ? r.tried.filter((t): t is string => typeof t === 'string').slice(-TRIED_KEPT) : [];
  const line = typeof r.line === 'string' && r.line ? r.line.slice(0, TEXT_MAX) : null;
  return held || tried.length || line ? { held, tried, line } : null;
}
