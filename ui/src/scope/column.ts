// The Scope of Work column as the user left it ("User-chosen UI state always persists", CLAUDE.md): per account, per
// session, whether its column is open, and which of its rows are open. Closed until the user opens it (Matt, 2026-12-17,
// design/scope-of-work/updates.md): a change of the plan never opens it, it says so in the conversation and on the
// header button instead. Pure, but for the one localStorage entry it is kept in; the store holds it (store.ts `scopeColumn`).
import { accountStorageKey } from '../account-storage.ts';

export interface ScopeColumnState {
  /** The user's choice per session id: true open, false closed. */
  open: Readonly<Record<string, boolean>>;
  /** The rows open per session id (queued parts by part id, started ones by session id). */
  rows: Readonly<Record<string, readonly string[]>>;
}

/** As many sessions' choices as are kept: the oldest go first. */
export const SCOPE_COLUMN_KEPT = 200;

export const NO_SCOPE_COLUMN: ScopeColumnState = { open: {}, rows: {} };

const KEY = accountStorageKey('kestrel.scope-column');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A saved entry read back, anything malformed left out. */
export function asScopeColumn(saved: unknown): ScopeColumnState {
  if (!isRecord(saved)) return NO_SCOPE_COLUMN;
  const open = isRecord(saved.open) ? Object.fromEntries(Object.entries(saved.open).filter(([, v]) => typeof v === 'boolean')) as Record<string, boolean> : {};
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

/** Whether a session's column is open: the user's choice, else closed; never while the session has no scope. */
export const scopeColumnOpen = (state: ScopeColumnState, sessionId: string, hasScope: boolean): boolean => hasScope && (state.open[sessionId] ?? false);

export const withScopeColumnOpen = (state: ScopeColumnState, sessionId: string, open: boolean): ScopeColumnState => ({ ...state, open: bounded(state.open, sessionId, open) });

/** A row opened or closed; a session with no open rows keeps no entry. */
export function withScopeRow(state: ScopeColumnState, sessionId: string, rowId: string, open: boolean): ScopeColumnState {
  const now = (state.rows[sessionId] ?? []).filter((id) => id !== rowId);
  const next = open ? [...now, rowId] : now;
  return { ...state, rows: bounded(state.rows, sessionId, next.length ? next : undefined) };
}
