// The Scope of Work column as the user left it ("User-chosen UI state always persists", CLAUDE.md): per account, whether
// the window's column is open, and per session which of its rows are open. Closed until the user opens it (Matt,
// 2026-12-17): a change of the plan never opens it, it says so in the conversation and on the button instead. Once open
// it stays open from session to session until the user closes it, as the followups column does, and shows the scope of
// the session in front or of the one a part belongs to (Matt, 2026-12-20). Pure, but for the one localStorage entry it
// is kept in; the store holds it (store.ts `scopeColumn`).
import type { Link } from '@kestrel/agent-contract/model';
import { accountStorageKey } from '../account-storage.ts';

export interface ScopeColumnState {
  /** The user's choice for the window's column. */
  open: boolean;
  /** The rows open per session id (queued parts by part id, started ones by session id). */
  rows: Readonly<Record<string, readonly string[]>>;
}

/** As many sessions' open rows as are kept: the oldest go first. */
export const SCOPE_COLUMN_KEPT = 200;

export const NO_SCOPE_COLUMN: ScopeColumnState = { open: false, rows: {} };

const KEY = accountStorageKey('kestrel.scope-column');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A saved entry read back, anything malformed left out. An entry from before 2026-12-20 kept a choice per session: closed. */
export function asScopeColumn(saved: unknown): ScopeColumnState {
  if (!isRecord(saved)) return NO_SCOPE_COLUMN;
  const open = saved.open === true;
  const rows = isRecord(saved.rows) ? Object.fromEntries(Object.entries(saved.rows).flatMap(([k, v]) => (Array.isArray(v) ? [[k, v.filter((x): x is string => typeof x === 'string')]] : []))) : {};
  return { open, rows };
}

export function readScopeColumn(): ScopeColumnState {
  try {
    return asScopeColumn(JSON.parse(window.localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return NO_SCOPE_COLUMN;
  }
}

export function saveScopeColumn(state: ScopeColumnState): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(state));
  } catch { /* The choice stays for this window. */ }
}

/** Keep the newest `SCOPE_COLUMN_KEPT` keys of a record (insertion order is the order they were last set in). */
function bounded<T>(record: Readonly<Record<string, T>>, key: string, value: T | undefined): Record<string, T> {
  const { [key]: _old, ...rest } = record;
  const next = value === undefined ? rest : { ...rest, [key]: value };
  const keys = Object.keys(next);
  return keys.length <= SCOPE_COLUMN_KEPT ? next : Object.fromEntries(keys.slice(-SCOPE_COLUMN_KEPT).map((k) => [k, next[k]!]));
}

export const withScopeColumnOpen = (state: ScopeColumnState, open: boolean): ScopeColumnState => ({ ...state, open });

/**
 * Whose Scope of Work the column shows for the session in front: its own when it has one, else that of the nearest
 * session that delegated it (a part's lead, or the lead's lead); null when none has one.
 */
export function scopeOwner(sessionId: string, links: readonly Link[], hasScope: (id: string) => boolean): string | null {
  const parentOf = new Map(links.filter((l) => l.kind === 'delegate').map((l) => [l.childId, l.parentId]));
  const visited = new Set<string>();
  for (let id: string | undefined = sessionId; id && !visited.has(id); id = parentOf.get(id)) {
    if (hasScope(id)) return id;
    visited.add(id);
  }
  return null;
}

/** A row opened or closed; a session with no open rows keeps no entry. */
export function withScopeRow(state: ScopeColumnState, sessionId: string, rowId: string, open: boolean): ScopeColumnState {
  const now = (state.rows[sessionId] ?? []).filter((id) => id !== rowId);
  const next = open ? [...now, rowId] : now;
  return { ...state, rows: bounded(state.rows, sessionId, next.length ? next : undefined) };
}
