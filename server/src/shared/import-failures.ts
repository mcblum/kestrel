// The sessions an import could not read, kept after it ends (docs/designs/import.md, sections 4 and 8):
// the last few imports' failures, local and claude.ai alike, so a later step can hand them to an agent.
// Kept through the persistence facade by the workspace (`Workspace.keepImportFailures`, `importFailures`);
// this file is the record's shape and its bounds. Pure.
import type { Agent } from '@kestrel/agent-contract/model';
import type { ForeignOrigin } from '@kestrel/agent-contract/shared/foreign-sessions';

/** How many imports' failures are kept: an import with none keeps nothing. */
export const FAILED_IMPORTS_KEPT = 5;
/** Most failures kept of one import. */
export const FAILURES_PER_IMPORT = 500;
const TITLE_MAX = 300;
const REASON_MAX = 600;
const ID_MAX = 200;

/** One session that could not be read: what it was, where from, when, and why. */
export interface ImportFailure {
  importId: string;
  title: string;
  origin: ForeignOrigin;
  agent: Agent;
  /** The source's own id for it. */
  id: string;
  /** When it failed, ms since 1970. */
  at: number;
  reason: string;
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * The record after an import's failures are added: theirs first, then the earlier imports', as many
 * imports as are kept, each bounded. An import's failures added again replace its earlier ones.
 */
export function withFailures(kept: readonly ImportFailure[], importId: string, failures: readonly Omit<ImportFailure, 'importId'>[]): ImportFailure[] {
  const fresh = failures.slice(0, FAILURES_PER_IMPORT).map((f) => ({ importId, title: clip(f.title, TITLE_MAX), origin: f.origin, agent: f.agent, id: clip(f.id, ID_MAX), at: f.at, reason: clip(f.reason, REASON_MAX) }));
  const others = kept.filter((f) => f.importId !== importId);
  const imports = [...new Set(others.map((f) => f.importId))].slice(0, FAILED_IMPORTS_KEPT - (fresh.length > 0 ? 1 : 0));
  return [...fresh, ...others.filter((f) => imports.includes(f.importId))];
}

/** The stored record read back; anything that is not one is dropped. */
export function readFailures(raw: string | null): ImportFailure[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((f): f is ImportFailure => typeof f === 'object' && f !== null && typeof f.importId === 'string' && typeof f.title === 'string' && typeof f.origin === 'string' && typeof f.agent === 'string' && typeof f.id === 'string' && typeof f.at === 'number' && typeof f.reason === 'string');
  } catch {
    return [];
  }
}
