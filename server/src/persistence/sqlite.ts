import type { StoredStoreItem } from '../shared/factory-store-replica.ts';
import { canonicalStoreJson, storeRecordBytes, type StoreCollectedSummary, type StoreCollection, type StoreRecord, type StoreQuery, type StoreCountQuery, type StoreUsage } from '@kestrel/agent-contract/factories';
import { indexedFollowups } from '../followups/indexed.ts';
import { sanitizePartAgent } from '@kestrel/agent-contract/core';
import { sanitizeOwnWorktree } from '@kestrel/agent-contract/delegation';
import type { FollowupEntry } from '@kestrel/factories';
// SQLite provider, on Node's built-in driver (no native module to build).
// Statements are prepared once and reused; WAL keeps readers from blocking the writer.
import { asReviewMark, type ReviewMark } from '@kestrel/agent-contract/reviews';
import { sanitizeAside, type AsideOf } from '@kestrel/agent-contract/sessions';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { Checkpoints, type CheckpointDeps } from './checkpoints.ts';
import type { Agent, Group, Link, LinkKind, Pin, PinKind, Project, ProjectFolder, RequestLink, Session, SessionRequestLink, SessionWait, TagRow, Workstream } from '@kestrel/agent-contract/core';
import type { PullRequestState } from '@kestrel/agent-contract/core';
import type { HostKind } from '@kestrel/agent-contract/core';
import { isPullRequestState } from '../shared/request-state.ts';
import type { PinRef } from '@kestrel/agent-contract/sidebar';
import type { AccountChunk, AccountHead } from '@kestrel/agent-contract/computers';
import type { ProjectInstructions } from '@kestrel/agent-contract/projects';
import type { ProjectFileRow } from '@kestrel/agent-contract/projects';
import { HISTORY_CLASSIFICATION_ATTEMPTS, needsClassification, type MomentMark, type SessionMoments } from '@kestrel/bearings';
import type { SpendRow } from '@kestrel/bearings';
import type { AgentPart } from '@kestrel/factories';
import { asRun, runJson, type Run } from '@kestrel/agent-contract/workflows';
import { asArrival, type ArrivalRecord } from '@kestrel/agent-contract/sessions';
import { asArtifactRecord, type ArtifactRecord } from '@kestrel/agent-contract/artifacts';
import { createLocalPersistence } from './local.ts';
import { foldersByProject, migrateFolders, SETTLE_DEFAULT, SYNC_LEGACY_PATH } from './sqlite-folders.ts';
import { runOfText } from '../shared/account-runs.ts';
import { owesWake } from '../shared/wake-owed.ts';
import type { LocalDriver, Persistence, SessionPatch, StoredDetail, WorkstreamPatch } from './types.ts';

/** Sorts after every character a key holds: the end of a prefix's range. */
const LAST_CHARACTER = '\u{10FFFF}';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, is_git INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, auto INTEGER NOT NULL, created_at INTEGER NOT NULL, project_id TEXT);
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, agent TEXT NOT NULL, state TEXT NOT NULL, note TEXT NOT NULL,
    started_in TEXT REFERENCES projects(id), landed_in TEXT REFERENCES projects(id),
    worktree_path TEXT, branch TEXT, worktree_discarded INTEGER NOT NULL DEFAULT 0,
    group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS sessions_group ON sessions(group_id);
  CREATE INDEX IF NOT EXISTS sessions_state ON sessions(state);
  CREATE TABLE IF NOT EXISTS links (
    id TEXT PRIMARY KEY,
    parent_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    child_id TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
    kind TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS links_parent ON links(parent_id);
  CREATE TABLE IF NOT EXISTS session_detail (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, json TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS agent_session_ids (id TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS session_tags (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    position INTEGER NOT NULL, tag TEXT NOT NULL,
    PRIMARY KEY (session_id, position));
  CREATE TABLE IF NOT EXISTS workstreams (id TEXT PRIMARY KEY, name TEXT NOT NULL, objective TEXT NOT NULL, created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS workstream_sessions (
    workstream_id TEXT NOT NULL REFERENCES workstreams(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    PRIMARY KEY (workstream_id, session_id));
  CREATE TABLE IF NOT EXISTS session_waits (
    workstream_id TEXT NOT NULL REFERENCES workstreams(id) ON DELETE CASCADE,
    waiter_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    reason TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (waiter_id, target_id));
  CREATE TABLE IF NOT EXISTS pins (kind TEXT NOT NULL, id TEXT NOT NULL, pinned_at INTEGER NOT NULL, position INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (kind, id));
  CREATE TABLE IF NOT EXISTS session_requests (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    host TEXT NOT NULL, number INTEGER NOT NULL, url TEXT NOT NULL, branch TEXT NOT NULL, linked_at INTEGER NOT NULL,
    state TEXT,
    PRIMARY KEY (session_id, host, number));
  CREATE TABLE IF NOT EXISTS account_sessions (id TEXT PRIMARY KEY, machine_id TEXT NOT NULL, created_at INTEGER NOT NULL, json TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS account_sessions_machine ON account_sessions(machine_id);
  CREATE TABLE IF NOT EXISTS account_details (
    session_id TEXT NOT NULL REFERENCES account_sessions(id) ON DELETE CASCADE,
    n INTEGER NOT NULL, json TEXT NOT NULL,
    PRIMARY KEY (session_id, n));
  CREATE TABLE IF NOT EXISTS account_records (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS project_instructions (project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, text TEXT NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS project_files (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, media_type TEXT NOT NULL,
    added_at INTEGER NOT NULL, sha256 TEXT NOT NULL, removed_at INTEGER, add_key TEXT,
    PRIMARY KEY (project_id, id));
  CREATE TABLE IF NOT EXISTS bearings_moments (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    mark TEXT, through INTEGER NOT NULL, newest INTEGER NOT NULL, json TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS bearings_moments_newest ON bearings_moments(newest);
  CREATE TABLE IF NOT EXISTS bearings_spend (day TEXT NOT NULL, kind TEXT NOT NULL, agent TEXT NOT NULL, model TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (day, kind, agent, model));
  CREATE TABLE IF NOT EXISTS bearings_settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS agent_parts (
    session_id TEXT PRIMARY KEY, machine TEXT NOT NULL, agent_id TEXT NOT NULL, version INTEGER NOT NULL, project_id TEXT,
    at INTEGER NOT NULL, done INTEGER NOT NULL, sent_back INTEGER NOT NULL, findings INTEGER NOT NULL, rounds INTEGER NOT NULL,
    fallback INTEGER NOT NULL, tokens INTEGER NOT NULL, claims_tried INTEGER NOT NULL DEFAULT 0, claims_failed INTEGER NOT NULL DEFAULT 0, done_at INTEGER);
  CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, machine TEXT NOT NULL, workflow_id TEXT NOT NULL, state TEXT NOT NULL, updated_at INTEGER NOT NULL, json TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS runs_updated ON runs(updated_at);
  CREATE TABLE IF NOT EXISTS arrivals (id TEXT PRIMARY KEY, factory_id TEXT NOT NULL, machine TEXT NOT NULL, decision TEXT NOT NULL, at INTEGER NOT NULL, updated_at INTEGER NOT NULL, json TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS arrivals_factory_at ON arrivals(factory_id, at);
  CREATE TABLE IF NOT EXISTS artifacts (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, json TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS artifact_keys (version_id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, wrapped TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS artifact_sync (id TEXT PRIMARY KEY, json TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS factory_store (
    factory TEXT NOT NULL, collection TEXT NOT NULL, id TEXT NOT NULL,
    changed_at INTEGER NOT NULL, bytes INTEGER NOT NULL, json TEXT NOT NULL,
    PRIMARY KEY (factory, collection, id)
  );
  CREATE INDEX IF NOT EXISTS factory_store_changed ON factory_store(factory, collection, changed_at, id);
  CREATE INDEX IF NOT EXISTS factory_store_collected ON factory_store(factory, collection, json_extract(json, '$.fields.arrivalInput'), json_extract(json, '$.fields.arrivedAt'))
    WHERE json_type(json, '$.fields.arrivalInput') = 'text' AND json_type(json, '$.fields.arrivedAt') = 'integer';
  CREATE TABLE IF NOT EXISTS factory_store_items (
    factory TEXT NOT NULL, collection TEXT NOT NULL, id TEXT NOT NULL,
    pending INTEGER NOT NULL, json TEXT NOT NULL,
    PRIMARY KEY (factory, collection, id)
  );
  CREATE INDEX IF NOT EXISTS factory_store_pending ON factory_store_items(factory, collection, id) WHERE pending = 1;
  CREATE INDEX IF NOT EXISTS factory_store_remote_id ON factory_store_items(factory, json_extract(json, '$.remoteId'));

  CREATE TABLE IF NOT EXISTS factory_store_usage (
    factory TEXT NOT NULL, collection TEXT NOT NULL, records INTEGER NOT NULL, bytes INTEGER NOT NULL,
    PRIMARY KEY (factory, collection)
  );
  CREATE TRIGGER IF NOT EXISTS factory_store_insert AFTER INSERT ON factory_store BEGIN
    INSERT INTO factory_store_usage (factory, collection, records, bytes)
      VALUES (new.factory, new.collection, 1, new.bytes)
      ON CONFLICT(factory, collection) DO UPDATE SET records = records + 1, bytes = bytes + new.bytes;
  END;
  CREATE TRIGGER IF NOT EXISTS factory_store_update AFTER UPDATE OF bytes ON factory_store BEGIN
    UPDATE factory_store_usage SET bytes = bytes - old.bytes + new.bytes
      WHERE factory = old.factory AND collection = old.collection;
  END;
  CREATE TRIGGER IF NOT EXISTS factory_store_delete AFTER DELETE ON factory_store BEGIN
    UPDATE factory_store_usage SET records = records - 1, bytes = bytes - old.bytes
      WHERE factory = old.factory AND collection = old.collection;
    DELETE FROM factory_store_usage WHERE factory = old.factory AND collection = old.collection AND records = 0;
  END;
`;
// New tables are added to SCHEMA with IF NOT EXISTS, so a store written before them opens with them empty.

/**
 * A store written before the rename (Factories design, section 16) kept runs in `workflows`, with the definition's id in
 * `factory_id`: moved into `runs` once and the old table dropped. Safe to run again: with no old table it does nothing,
 * and a row already in `runs` is kept.
 */
export function moveRunsTable(db: DatabaseSync): void {
  if (!hasTable(db, 'workflows')) return;
  const columns = db.prepare('PRAGMA table_info(workflows)').all() as { name: string }[];
  if (!columns.some((column) => column.name === 'factory_id')) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`INSERT OR IGNORE INTO runs (id, machine, workflow_id, state, updated_at, json)
      SELECT id, machine, factory_id, state, updated_at, json FROM workflows;
      DROP INDEX IF EXISTS workflows_updated;
      DROP TABLE workflows;`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Which sessions have news that should start a turn (shared/wake-owed.ts), asked at every start without reading each conversation. Filled once from what is stored. */
function addWakeOwedColumn(db: DatabaseSync): void {
  if (db.prepare('PRAGMA table_info(session_detail)').all().some((column) => column.name === 'wake_owed')) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('ALTER TABLE session_detail ADD COLUMN wake_owed INTEGER');
    const update = db.prepare('UPDATE session_detail SET wake_owed = 1 WHERE session_id = ?');
    const owed = db.prepare(`SELECT session_id, json FROM session_detail WHERE instr(json, '"inbox":[') > 0 AND instr(json, '"inbox":[]') = 0`)
      .all().filter((row) => owesWake(JSON.parse(String(row.json)) as StoredDetail));
    for (const row of owed) update.run(row.session_id!);
    db.exec('CREATE INDEX session_wakes_owed ON session_detail(session_id) WHERE wake_owed = 1');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** A store written before verify claims were counted (Factories, section 15) gains their two columns, at 0. */
function addVerifyClaimColumns(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(agent_parts)').all() as { name: string }[];
  if (!columns.some((column) => column.name === 'claims_tried')) db.exec('ALTER TABLE agent_parts ADD COLUMN claims_tried INTEGER NOT NULL DEFAULT 0');
  if (!columns.some((column) => column.name === 'claims_failed')) db.exec('ALTER TABLE agent_parts ADD COLUMN claims_failed INTEGER NOT NULL DEFAULT 0');
  // When a part was first done (Results, from 2026-12-17): null for one done before.
  if (!columns.some((column) => column.name === 'done_at')) db.exec('ALTER TABLE agent_parts ADD COLUMN done_at INTEGER');
}

/** A store written before a project file kept the add that made it (`ProjectFileRow.addKey`) gains the column, empty. */
function addProjectFileAddKey(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(project_files)').all() as { name: string }[];
  if (!columns.some((column) => column.name === 'add_key')) db.exec('ALTER TABLE project_files ADD COLUMN add_key TEXT');
}

/** Index eligible history once on upgrade. Subsequent moment writes maintain membership. */
function addBearingsHistoryIndex(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(bearings_moments)').all() as { name: string }[];
  if (!columns.some((column) => column.name === 'review_posted_at')) {
    db.exec('ALTER TABLE bearings_moments ADD COLUMN review_posted_at INTEGER');
  }
  if (!columns.some((column) => column.name === 'history_pending')) {
    db.exec('ALTER TABLE bearings_moments ADD COLUMN history_pending INTEGER NOT NULL DEFAULT 0');
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'bearings_activity_pending'").get()) {
    db.exec(`
      BEGIN;
      UPDATE bearings_moments SET history_pending = EXISTS (
        SELECT 1 FROM json_each(bearings_moments.json, '$.moments') AS moment
        WHERE (coalesce(moment.value ->> '$.activityGrouped', 0) = 0 OR moment.value ->> '$.completed' IS NULL)
          AND coalesce(moment.value ->> '$.activityGroupingAttempts', 0) < ${HISTORY_CLASSIFICATION_ATTEMPTS}
      );
      DROP INDEX IF EXISTS bearings_history_pending;
      DROP INDEX IF EXISTS bearings_grouping_pending;
      CREATE INDEX bearings_activity_pending ON bearings_moments(session_id) WHERE history_pending = 1;
      COMMIT;
    `);
  }
}

/** Every agent conversation id a session held, read without parsing the conversations (the Import page asks each time it opens). */
const hasTable = (db: DatabaseSync, name: string): boolean => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;

/** Stores written before the ids were kept apart: filled once from the stored conversations. */
function fillAgentSessionIds(db: DatabaseSync): void {
  db.exec("INSERT OR IGNORE INTO agent_session_ids (id) SELECT json_extract(json, '$.agentSessionId') FROM session_detail WHERE json_type(json, '$.agentSessionId') = 'text'");
}

/**
 * Stores written before pins could be reordered have no position column: add it and number the
 * pins in the order they were pinned, which is the order they were shown in.
 */
function addPinPositions(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(pins)').all() as { name: string }[];
  if (columns.some((c) => c.name === 'position')) return;
  db.exec(`
    ALTER TABLE pins ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
    UPDATE pins SET position = (SELECT count(*) FROM pins AS p WHERE p.pinned_at < pins.pinned_at OR (p.pinned_at = pins.pinned_at AND p.rowid < pins.rowid));
  `);
}

/** Stores written before a workstream could be complete or archived: add the columns (active, not archived). */
function addWorkstreamStateColumns(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(workstreams)').all() as { name: string }[];
  if (!columns.some((c) => c.name === 'status')) db.exec("ALTER TABLE workstreams ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  if (!columns.some((c) => c.name === 'archived_at')) db.exec('ALTER TABLE workstreams ADD COLUMN archived_at INTEGER');
}

/** Stores written before groups could belong to a project: add the column, empty (the Sessions list). */
function addGroupProjectColumn(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(groups)').all() as { name: string }[];
  if (!columns.some((c) => c.name === 'project_id')) db.exec('ALTER TABLE groups ADD COLUMN project_id TEXT');
}

/**
 * Stores written before sessions kept their own activity time: add the column, and give a session
 * without one its last update as one. Left empty it would be read as `updatedAt`, so a later move or
 * rename would count as activity and turn the dot green.
 */
function addActivityColumn(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  if (!columns.some((c) => c.name === 'last_activity_at')) db.exec('ALTER TABLE sessions ADD COLUMN last_activity_at INTEGER');
  db.exec('UPDATE sessions SET last_activity_at = updated_at WHERE last_activity_at IS NULL');
}

/** Freeze the best known completion date once, so later filing or resuming cannot move it. */
function addCompletionColumn(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  if (columns.some((c) => c.name === 'completed_at')) return;
  db.exec('ALTER TABLE sessions ADD COLUMN completed_at INTEGER');
  db.exec("UPDATE sessions SET completed_at = last_activity_at WHERE state = 'done' AND note NOT LIKE 'Stopped%' AND note NOT LIKE 'Handed off%'");
}

/**
 * Stores written before "Stopped" was a status of its own: add the column, and derive it once from the
 * note the runtime wrote for a stopped turn ("Stopped"). From then on it is set with the state, never read from the note.
 */
function addStoppedColumn(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  if (columns.some((c) => c.name === 'stopped')) return;
  db.exec('ALTER TABLE sessions ADD COLUMN stopped INTEGER NOT NULL DEFAULT 0');
  db.exec("UPDATE sessions SET stopped = 1 WHERE state = 'done' AND note LIKE 'Stopped%'");
}

/** Stores written before a turn's origin was kept (Session.turnByUser): every turn counts as not the user's. */
function addTurnByUserColumn(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  if (!columns.some((c) => c.name === 'turn_by_user')) db.exec('ALTER TABLE sessions ADD COLUMN turn_by_user INTEGER NOT NULL DEFAULT 0');
}

/** Stores written before review sessions (Session.review): add the column, empty (no session is a review). */
function addReviewColumn(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  if (!columns.some((c) => c.name === 'review')) db.exec('ALTER TABLE sessions ADD COLUMN review TEXT');
}

/** Stores written before sidebars (Session.aside): add the column, empty (no session is one). */
function addAsideColumn(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  if (!columns.some((c) => c.name === 'aside')) db.exec('ALTER TABLE sessions ADD COLUMN aside TEXT');
}

/**
 * Stores written before guests were marked on their row (Session.hostId): add the column, and fill it
 * from each guest's stored detail, where the host was kept until then.
 */
function addHostColumn(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  if (columns.some((c) => c.name === 'host_id')) return;
  db.exec('ALTER TABLE sessions ADD COLUMN host_id TEXT');
  db.exec("UPDATE sessions SET host_id = (SELECT json_extract(d.json, '$.guest.hostId') FROM session_detail d WHERE d.session_id = sessions.id) WHERE EXISTS (SELECT 1 FROM session_detail d WHERE d.session_id = sessions.id AND json_type(d.json, '$.guest.hostId') = 'text')");
}

/**
 * Stores written before an agent's sessions were marked on their row (Session.ranBy): add the column, and fill it from
 * each session's stored role run, where the agent was kept until then.
 */
function addRanByColumn(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  if (columns.some((c) => c.name === 'ran_by')) return;
  db.exec('ALTER TABLE sessions ADD COLUMN ran_by TEXT');
  db.exec("UPDATE sessions SET ran_by = (SELECT json_extract(d.json, '$.roleRun.agent') FROM session_detail d WHERE d.session_id = sessions.id) WHERE EXISTS (SELECT 1 FROM session_detail d WHERE d.session_id = sessions.id AND json_type(d.json, '$.roleRun.agent') = 'object')");
}

/** Add optional metadata columns to stores written before they were used. */
function addRunMetadataColumns(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  if (!columns.some((c) => c.name === 'job_run')) db.exec('ALTER TABLE sessions ADD COLUMN job_run TEXT');
  if (!columns.some((c) => c.name === 'purpose')) db.exec('ALTER TABLE sessions ADD COLUMN purpose TEXT');
  if (!columns.some((c) => c.name === 'worktree_removed')) db.exec('ALTER TABLE sessions ADD COLUMN worktree_removed TEXT');
  if (!columns.some((c) => c.name === 'own_worktree')) db.exec('ALTER TABLE sessions ADD COLUMN own_worktree TEXT');
}

/**
 * Stores written before imported sessions (Session.importedFrom): add the columns, empty. One session
 * per agent and source id, so importing again can never make a second (docs/designs/import.md, section 5).
 */
function addImportColumns(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  for (const [name, type] of [['imported_origin', 'TEXT'], ['imported_id', 'TEXT'], ['imported_at', 'INTEGER'], ['import_id', 'TEXT'], ['import_continued_at', 'INTEGER'], ['import_filed_at', 'INTEGER'], ['imported_folder', 'TEXT'], ['imported_branch', 'TEXT'], ['imported_starred', 'INTEGER'], ['import_compaction_checked', 'INTEGER']] as const)
    if (!columns.some((c) => c.name === name)) db.exec(`ALTER TABLE sessions ADD COLUMN ${name} ${type}`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS sessions_imported ON sessions(agent, imported_id) WHERE imported_id IS NOT NULL');
  db.exec('CREATE INDEX IF NOT EXISTS sessions_import ON sessions(import_id) WHERE import_id IS NOT NULL');
}

/** A stored import mark, or none when the row was not imported. */
/** The agent that ran a session, from its column; nothing where it cannot be read. */
function ranByOf(raw: unknown): Pick<Session, 'ranBy'> {
  if (typeof raw !== 'string') return {};
  try {
    const ranBy = sanitizePartAgent(JSON.parse(raw));
    return ranBy ? { ranBy } : {};
  } catch {
    return {};
  }
}

/** A part's own-worktree record, from its column; nothing where it cannot be read. */
function ownWorktreeOf(raw: unknown): Pick<Session, 'ownWorktree'> {
  if (typeof raw !== 'string') return {};
  try {
    const own = sanitizeOwnWorktree(JSON.parse(raw));
    return own ? { ownWorktree: own } : {};
  } catch {
    return {};
  }
}

function importedFromOf(r: any): Pick<Session, 'importedFrom'> {
  if (typeof r.imported_id !== 'string' || !r.imported_id || typeof r.import_id !== 'string') return {};
  const source = {
    ...(typeof r.imported_folder === 'string' ? { folder: r.imported_folder } : {}),
    ...(typeof r.imported_branch === 'string' && r.imported_branch ? { branch: r.imported_branch } : {}),
    ...(r.imported_starred ? { starred: true as const } : {}),
  };
  return { importedFrom: { origin: r.imported_origin, id: r.imported_id, ...source, at: r.imported_at ?? 0, importId: r.import_id, ...(typeof r.import_continued_at === 'number' ? { continuedAt: r.import_continued_at } : {}), ...(typeof r.import_filed_at === 'number' ? { filedAt: r.import_filed_at } : {}), ...(typeof r.import_compaction_checked === 'number' ? { compactionChecked: r.import_compaction_checked } : {}) } };
}

/** A stored sidebar mark (JSON), or null when there is none or it is not one. */
function asideOf(raw: unknown): AsideOf | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return sanitizeAside(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** A stored review mark (JSON), or null when there is none or it is not one. */
function reviewOf(raw: unknown): ReviewMark | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return asReviewMark(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Stores written before links kept their request's state: add the column, empty (read as unknown). */
function addRequestStateColumn(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(session_requests)').all() as { name: string }[];
  if (!columns.some((c) => c.name === 'state')) db.exec('ALTER TABLE session_requests ADD COLUMN state TEXT');
}

/** A stored link row as a RequestLink; a state that is not one of ours reads as unknown. */
function requestLinkOf(r: any): RequestLink {
  const link: RequestLink = { host: r.host, number: r.number, url: r.url, branch: r.branch, linkedAt: r.linked_at };
  return isPullRequestState(r.state) ? { ...link, state: r.state } : link;
}

const PATCH_COLUMNS: Record<keyof SessionPatch, string> = {
  agent: 'agent',
  purpose: 'purpose',
  title: 'title',
  state: 'state',
  note: 'note',
  startedIn: 'started_in',
  startedFolderId: 'started_folder_id',
  landedIn: 'landed_in',
  worktreePath: 'worktree_path',
  branch: 'branch',
  worktreeDiscarded: 'worktree_discarded',
  groupId: 'group_id',
  updatedAt: 'updated_at',
  lastActivityAt: 'last_activity_at',
  completedAt: 'completed_at',
  markedComplete: 'marked_complete',
  stopped: 'stopped',
  turnByUser: 'turn_by_user',
  review: 'review',
  jobRun: 'job_run',
  ranBy: 'ran_by',
  worktreeRemoved: 'worktree_removed',
  ownWorktree: 'own_worktree',
  importContinuedAt: 'import_continued_at',
  importFiledAt: 'import_filed_at',
  importCompactionChecked: 'import_compaction_checked',
};

class SqliteDriver implements LocalDriver {
  private db: DatabaseSync;
  private statements = new Map<string, StatementSync>();
  private checkpoints: Checkpoints | null = null;

  constructor(path: string, private readonly checkpointDeps?: CheckpointDeps) {
    this.db = new DatabaseSync(path);
    // No busy timeout: SQLite would wait on this thread, maybe for something only this thread can end. The facade waits (local.ts).
    this.db.exec('PRAGMA foreign_keys = ON;');
    // A stored value as `canonicalStoreJson` writes it, so an equals filter on an object ignores the order of its keys.
    this.db.function('canonical_json', { deterministic: true }, (text) => (typeof text === 'string' ? canonicalStoreJson(JSON.parse(text)) : null));
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    const hadAgentIds = hasTable(this.db, 'agent_session_ids');
    this.db.exec(SCHEMA);
    if (!hadAgentIds) fillAgentSessionIds(this.db);
    addPinPositions(this.db);
    addActivityColumn(this.db);
    addCompletionColumn(this.db);
    if (!this.db.prepare('PRAGMA table_info(sessions)').all().some((column) => column.name === 'marked_complete')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN marked_complete INTEGER NOT NULL DEFAULT 0');
    }
    addStoppedColumn(this.db);
    addTurnByUserColumn(this.db);
    addReviewColumn(this.db);
    addAsideColumn(this.db);
    addHostColumn(this.db);
    addRunMetadataColumns(this.db);
    addRanByColumn(this.db);
    addImportColumns(this.db);
    addGroupProjectColumn(this.db);
    addWorkstreamStateColumns(this.db);
    addRequestStateColumn(this.db);
    addBearingsHistoryIndex(this.db);
    addVerifyClaimColumns(this.db);
    addProjectFileAddKey(this.db);
    moveRunsTable(this.db);
    if (!this.db.prepare('PRAGMA table_info(session_detail)').all().some(column => column.name === 'followups')) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec('ALTER TABLE session_detail ADD COLUMN followups TEXT');
        const update = this.db.prepare('UPDATE session_detail SET followups = ? WHERE session_id = ?');
        const rows = this.db.prepare(`SELECT session_id, json FROM session_detail WHERE instr(json, '"followup":') > 0`);
        for (const row of rows.iterate()) {
          const entries = indexedFollowups(String(row.session_id), JSON.parse(String(row.json)).messages);
          if (entries.length) update.run(JSON.stringify(entries), row.session_id!);
        }
        this.db.exec('CREATE INDEX session_followups ON session_detail(session_id) WHERE followups IS NOT NULL');
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
    addWakeOwedColumn(this.db);
    migrateFolders(this.db);
    // Older stores may have a groups.allow_auto column (a removed per-folder setting): it is left in place and never read or written.
  }

  private sql(text: string): StatementSync {
    let statement = this.statements.get(text);
    if (!statement) {
      statement = this.db.prepare(text);
      this.statements.set(text, statement);
    }
    return statement;
  }

  isEmpty() {
    const row = this.sql('SELECT (SELECT count(*) FROM projects) + (SELECT count(*) FROM sessions) AS n').get() as { n: number };
    return row.n === 0;
  }

  listProjects(): Project[] {
    const folders = foldersByProject(this.sql('SELECT id, project_id, path, is_git FROM project_folders ORDER BY project_id, position, rowid').all() as any[]);
    return (this.sql('SELECT id, name, default_folder_id FROM projects ORDER BY rowid').all() as any[]).map((r) => ({ id: r.id, name: r.name, folders: folders.get(r.id) ?? [], defaultFolderId: r.default_folder_id ?? null }));
  }
  /** After any change to a project's folders: a default unset or gone becomes the first, and the legacy columns follow it. */
  private settle(projectId: string) {
    this.sql(SETTLE_DEFAULT).run(projectId);
    this.sql(SYNC_LEGACY_PATH).run(projectId);
  }
  insertProject(p: Project) {
    this.sql("INSERT INTO projects (id, name, path, is_git) VALUES (?, ?, '', 0)").run(p.id, p.name);
    p.folders.forEach((f, i) => this.sql('INSERT INTO project_folders (id, project_id, path, is_git, position) VALUES (?, ?, ?, ?, ?)').run(f.id, p.id, f.path, f.isGit ? 1 : 0, i));
    this.sql('UPDATE projects SET default_folder_id = ? WHERE id = ?').run(p.defaultFolderId ?? null, p.id);
    this.settle(p.id);
  }
  insertFolder(projectId: string, f: ProjectFolder) {
    this.sql('INSERT INTO project_folders (id, project_id, path, is_git, position) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM project_folders WHERE project_id = ?))').run(f.id, projectId, f.path, f.isGit ? 1 : 0, projectId);
    this.settle(projectId);
  }
  deleteFolder(projectId: string, folderId: string) {
    const gone = this.sql('DELETE FROM project_folders WHERE project_id = ? AND id = ?').run(projectId, folderId).changes > 0;
    this.settle(projectId);
    return gone;
  }
  setFolderOrder(projectId: string, ids: readonly string[]) {
    const update = this.sql('UPDATE project_folders SET position = ? WHERE project_id = ? AND id = ?');
    ids.forEach((id, i) => update.run(i, projectId, id));
    this.settle(projectId);
  }
  setFolderPath(projectId: string, folderId: string, path: string, isGit: boolean) {
    const found = this.sql('UPDATE project_folders SET path = ?, is_git = ? WHERE project_id = ? AND id = ?').run(path, isGit ? 1 : 0, projectId, folderId).changes > 0;
    this.settle(projectId);
    return found;
  }
  setDefaultFolder(projectId: string, folderId: string) {
    this.sql('UPDATE projects SET default_folder_id = ? WHERE id = ? AND EXISTS (SELECT 1 FROM project_folders WHERE project_id = ? AND id = ?)').run(folderId, projectId, projectId, folderId);
    this.settle(projectId);
  }

  deleteProject(id: string) {
    return this.sql('DELETE FROM projects WHERE id = ?').run(id).changes > 0;
  }
  renameProject(id: string, name: string) {
    return this.sql('UPDATE projects SET name = ? WHERE id = ?').run(name, id).changes > 0;
  }
  projectInstructions(projectId: string): ProjectInstructions | null {
    const row = this.sql('SELECT text, updated_at FROM project_instructions WHERE project_id = ?').get(projectId) as { text: string; updated_at: number } | undefined;
    return row ? { text: row.text, updatedAt: row.updated_at } : null;
  }
  setProjectInstructions(projectId: string, value: ProjectInstructions | null) {
    if (!value) return void this.sql('DELETE FROM project_instructions WHERE project_id = ?').run(projectId);
    this.sql('INSERT INTO project_instructions (project_id, text, updated_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM projects WHERE id = ?) ON CONFLICT(project_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at').run(projectId, value.text, value.updatedAt, projectId);
  }
  listProjectFiles(projectId: string): ProjectFileRow[] {
    return (this.sql('SELECT * FROM project_files WHERE project_id = ? ORDER BY added_at, rowid').all(projectId) as any[]).map((r) => ({ id: r.id, name: r.name, size: r.size, mediaType: r.media_type, addedAt: r.added_at, sha256: r.sha256, ...(typeof r.removed_at === 'number' ? { removedAt: r.removed_at } : {}), ...(typeof r.add_key === 'string' ? { addKey: r.add_key } : {}) }));
  }
  putProjectFile(projectId: string, f: ProjectFileRow) {
    this.sql('INSERT INTO project_files (project_id, id, name, size, media_type, added_at, sha256, removed_at, add_key) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM projects WHERE id = ?) ON CONFLICT(project_id, id) DO UPDATE SET name = excluded.name, size = excluded.size, media_type = excluded.media_type, added_at = excluded.added_at, sha256 = excluded.sha256, removed_at = excluded.removed_at, add_key = excluded.add_key').run(projectId, f.id, f.name, f.size, f.mediaType, f.addedAt, f.sha256, f.removedAt ?? null, f.addKey ?? null, projectId);
  }
  deleteProjectFile(projectId: string, id: string) {
    return this.sql('DELETE FROM project_files WHERE project_id = ? AND id = ?').run(projectId, id).changes > 0;
  }
  /** Links and the stored conversation go with it (ON DELETE CASCADE). */
  deleteSession(id: string) {
    this.sql('DELETE FROM agent_parts WHERE session_id = ?').run(id);
    return this.sql('DELETE FROM sessions WHERE id = ?').run(id).changes > 0;
  }
  getSetting(key: string) {
    return (this.sql('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }
  deleteSetting(key: string) {
    this.sql('DELETE FROM settings WHERE key = ?').run(key);
  }
  putSetting(key: string, value: string) {
    this.sql('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  listGroups(): Group[] {
    return (this.sql('SELECT * FROM groups ORDER BY created_at, rowid').all() as any[]).map((r) => ({ id: r.id, name: r.name, auto: !!r.auto, createdAt: r.created_at, projectId: r.project_id ?? null }));
  }
  insertGroup(g: Group) {
    this.sql('INSERT INTO groups (id, name, auto, created_at, project_id) VALUES (?, ?, ?, ?, ?)').run(g.id, g.name, g.auto ? 1 : 0, g.createdAt, g.projectId ?? null);
  }
  renameGroup(id: string, name: string) {
    return this.sql('UPDATE groups SET name = ? WHERE id = ?').run(name, id).changes > 0;
  }
  setGroupProject(id: string, projectId: string | null) {
    return this.sql('UPDATE groups SET project_id = ? WHERE id = ?').run(projectId, id).changes > 0;
  }
  deleteGroup(id: string) {
    this.sql('DELETE FROM groups WHERE id = ?').run(id);
  }

  listSessions(): Session[] {
    return (this.sql('SELECT * FROM sessions ORDER BY created_at, rowid').all() as any[]).map(rowToSession);
  }
  getSession(id: string) {
    const row = this.sql('SELECT * FROM sessions WHERE id = ?').get(id);
    return row ? rowToSession(row) : null;
  }
  insertSession(s: Session) {
    this.sql(
      'INSERT INTO sessions (id, title, agent, state, note, started_in, started_folder_id, landed_in, worktree_path, branch, worktree_discarded, group_id, created_at, updated_at, last_activity_at, completed_at, marked_complete, stopped, turn_by_user, review, aside, host_id, purpose, imported_origin, imported_id, imported_at, import_id, import_continued_at, import_filed_at, imported_folder, imported_branch, imported_starred, import_compaction_checked, job_run, ran_by, worktree_removed, own_worktree) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(s.id, s.title, s.agent, s.state, s.note, s.startedIn, s.startedFolderId ?? null, s.landedIn, s.worktreePath, s.branch, s.worktreeDiscarded ? 1 : 0, s.groupId, s.createdAt, s.updatedAt, s.lastActivityAt ?? null, s.completedAt ?? null, s.markedComplete ? 1 : 0, s.stopped ? 1 : 0, s.turnByUser ? 1 : 0, s.review ? JSON.stringify(s.review) : null, s.aside ? JSON.stringify(s.aside) : null, s.hostId ?? null, s.purpose === 'teach' ? `teach:${s.teaches ?? ''}` : s.purpose === 'foreman' ? `foreman:${s.foremanOf ?? ''}` : (s.purpose ?? null), s.importedFrom?.origin ?? null, s.importedFrom?.id ?? null, s.importedFrom?.at ?? null, s.importedFrom?.importId ?? null, s.importedFrom?.continuedAt ?? null, s.importedFrom?.filedAt ?? null, s.importedFrom?.folder ?? null, s.importedFrom?.branch ?? null, s.importedFrom?.starred ? 1 : null, s.importedFrom?.compactionChecked ?? null, s.jobRun ? JSON.stringify(s.jobRun) : null, s.ranBy ? JSON.stringify(s.ranBy) : null, s.worktreeRemoved ?? null, s.ownWorktree ? JSON.stringify(s.ownWorktree) : null);
  }
  updateSession(id: string, patch: SessionPatch) {
    const keys = (Object.keys(patch) as (keyof SessionPatch)[]).filter((k) => patch[k] !== undefined);
    if (keys.length === 0) return this.getSession(id) !== null;
    const values = keys.map((k) => k === 'review' || k === 'jobRun' || k === 'ranBy' || k === 'ownWorktree' ? (patch[k] === null ? null : JSON.stringify(patch[k])) : (typeof patch[k] === 'boolean' ? (patch[k] ? 1 : 0) : (patch[k] as string | number | null)));
    // Column names come from the fixed map above, never from input.
    const text = `UPDATE sessions SET ${keys.map((k) => `${PATCH_COLUMNS[k]} = ?`).join(', ')} WHERE id = ?`;
    return this.sql(text).run(...values, id).changes > 0;
  }
  setSessionsGroup(ids: readonly string[], groupId: string | null, updatedAt: number) {
    const statement = this.sql('UPDATE sessions SET group_id = ?, updated_at = ? WHERE id = ?');
    for (const id of ids) statement.run(groupId, updatedAt, id);
  }
  markRunningInterrupted() {
    return Number(this.sql("UPDATE sessions SET state = 'interrupted' WHERE state = 'running'").run().changes);
  }
  importedSession(agent: Agent, sourceId: string) {
    const row = this.sql('SELECT * FROM sessions WHERE agent = ? AND imported_id = ?').get(agent, sourceId);
    return row ? rowToSession(row) : null;
  }
  listAgentSessionIds() {
    return (this.sql('SELECT id FROM agent_session_ids').all() as { id: string }[]).map((r) => r.id);
  }
  rememberAgentSessionId(id: string) {
    this.sql('INSERT OR IGNORE INTO agent_session_ids (id) VALUES (?)').run(id);
  }

  listLinks(): Link[] {
    return (this.sql('SELECT * FROM links ORDER BY rowid').all() as any[]).map((r) => ({ id: r.id, parentId: r.parent_id, childId: r.child_id, kind: r.kind as LinkKind }));
  }
  deleteLink(id: string) {
    this.sql('DELETE FROM links WHERE id = ?').run(id);
  }
  insertLink(l: Link) {
    this.sql('INSERT INTO links (id, parent_id, child_id, kind) VALUES (?, ?, ?, ?)').run(l.id, l.parentId, l.childId, l.kind);
  }

  listTags(): TagRow[] {
    return (this.sql('SELECT session_id, tag FROM session_tags ORDER BY session_id, position').all() as any[]).map((r) => ({ sessionId: r.session_id, tag: r.tag }));
  }
  tagsOf(sessionId: string): string[] {
    return (this.sql('SELECT tag FROM session_tags WHERE session_id = ? ORDER BY position').all(sessionId) as any[]).map((r) => r.tag);
  }
  setTags(sessionId: string, tags: readonly string[]) {
    this.sql('DELETE FROM session_tags WHERE session_id = ?').run(sessionId);
    const insert = this.sql('INSERT INTO session_tags (session_id, position, tag) VALUES (?, ?, ?)');
    tags.forEach((tag, i) => insert.run(sessionId, i, tag));
  }

  listWorkstreams(): Workstream[] {
    const members = new Map<string, string[]>();
    for (const r of this.sql('SELECT workstream_id, session_id FROM workstream_sessions ORDER BY workstream_id, position').all() as any[]) members.set(r.workstream_id, [...(members.get(r.workstream_id) ?? []), r.session_id]);
    return (this.sql('SELECT * FROM workstreams ORDER BY created_at, rowid').all() as any[]).map((r) => ({ id: r.id, name: r.name, objective: r.objective, createdAt: r.created_at, sessionIds: members.get(r.id) ?? [], status: r.status === 'complete' ? 'complete' : 'active', archivedAt: typeof r.archived_at === 'number' ? r.archived_at : null }));
  }
  insertWorkstream(w: Workstream) {
    this.sql('INSERT INTO workstreams (id, name, objective, created_at, status, archived_at) VALUES (?, ?, ?, ?, ?, ?)').run(w.id, w.name, w.objective, w.createdAt, w.status ?? 'active', w.archivedAt ?? null);
    this.setWorkstreamSessions(w.id, w.sessionIds);
  }
  updateWorkstream(id: string, patch: WorkstreamPatch) {
    const found = this.sql('SELECT 1 FROM workstreams WHERE id = ?').get(id) !== undefined;
    if (patch.name !== undefined) this.sql('UPDATE workstreams SET name = ? WHERE id = ?').run(patch.name, id);
    if (patch.objective !== undefined) this.sql('UPDATE workstreams SET objective = ? WHERE id = ?').run(patch.objective, id);
    if (patch.status !== undefined) this.sql('UPDATE workstreams SET status = ? WHERE id = ?').run(patch.status, id);
    if (patch.archivedAt !== undefined) this.sql('UPDATE workstreams SET archived_at = ? WHERE id = ?').run(patch.archivedAt, id);
    return found;
  }
  setWorkstreamSessions(id: string, sessionIds: readonly string[]) {
    this.sql('DELETE FROM workstream_sessions WHERE workstream_id = ?').run(id);
    const insert = this.sql('INSERT INTO workstream_sessions (workstream_id, session_id, position) VALUES (?, ?, ?)');
    sessionIds.forEach((sessionId, i) => insert.run(id, sessionId, i));
  }
  deleteWorkstream(id: string) {
    this.sql('DELETE FROM workstreams WHERE id = ?').run(id);
  }
  listWaits(): SessionWait[] {
    return (this.sql('SELECT * FROM session_waits ORDER BY created_at, rowid').all() as any[]).map((r) => ({ workstreamId: r.workstream_id, waiterId: r.waiter_id, targetId: r.target_id, reason: r.reason, createdAt: r.created_at }));
  }
  putWait(w: SessionWait) {
    this.sql('INSERT INTO session_waits (workstream_id, waiter_id, target_id, reason, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(waiter_id, target_id) DO UPDATE SET workstream_id = excluded.workstream_id, reason = excluded.reason, created_at = excluded.created_at').run(w.workstreamId, w.waiterId, w.targetId, w.reason, w.createdAt);
  }
  deleteWait(waiterId: string, targetId: string) {
    return this.sql('DELETE FROM session_waits WHERE waiter_id = ? AND target_id = ?').run(waiterId, targetId).changes > 0;
  }
  deleteWaitsOf(sessionId: string) {
    this.sql('DELETE FROM session_waits WHERE waiter_id = ? OR target_id = ?').run(sessionId, sessionId);
  }

  listPins(): Pin[] {
    return (this.sql('SELECT kind, id, pinned_at FROM pins ORDER BY position, pinned_at, rowid').all() as any[]).map((r) => ({ kind: r.kind as PinKind, id: r.id, pinnedAt: r.pinned_at }));
  }
  putPin(p: Pin) {
    this.sql('INSERT INTO pins (kind, id, pinned_at, position) VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM pins)) ON CONFLICT(kind, id) DO NOTHING').run(p.kind, p.id, p.pinnedAt);
  }
  setPinOrder(order: readonly PinRef[]) {
    const update = this.sql('UPDATE pins SET position = ? WHERE kind = ? AND id = ?');
    order.forEach((pin, i) => update.run(i, pin.kind, pin.id));
  }
  deletePin(kind: PinKind, id: string) {
    return this.sql('DELETE FROM pins WHERE kind = ? AND id = ?').run(kind, id).changes > 0;
  }

  listFollowups(): FollowupEntry[] {
    const rows = this.sql('SELECT followups FROM session_detail WHERE followups IS NOT NULL').all();
    return rows.flatMap(row => JSON.parse(String(row.followups)) as FollowupEntry[]);
  }
  listWakesOwed(): string[] {
    return this.sql('SELECT session_id FROM session_detail WHERE wake_owed = 1').all().map((row) => String(row.session_id));
  }
  getDetail(sessionId: string): StoredDetail | null {
    const row = this.sql('SELECT json FROM session_detail WHERE session_id = ?').get(sessionId) as { json: string } | undefined;
    return row ? (JSON.parse(row.json) as StoredDetail) : null;
  }
  putDetail(sessionId: string, detail: StoredDetail) {
    const entries = indexedFollowups(sessionId, detail.messages);
    this.sql('INSERT INTO session_detail (session_id, json, followups, wake_owed) VALUES (?, ?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET json = excluded.json, followups = excluded.followups, wake_owed = excluded.wake_owed').run(sessionId, JSON.stringify(detail), entries.length ? JSON.stringify(entries) : null, owesWake(detail) ? 1 : null);
    if (typeof detail.agentSessionId === 'string') this.rememberAgentSessionId(detail.agentSessionId);
  }

  listRequestLinks(sessionId: string): RequestLink[] {
    return (this.sql('SELECT host, number, url, branch, linked_at, state FROM session_requests WHERE session_id = ? ORDER BY rowid').all(sessionId) as any[]).map(requestLinkOf);
  }
  listAllRequestLinks(): SessionRequestLink[] {
    return (this.sql('SELECT session_id, host, number, url, branch, linked_at, state FROM session_requests ORDER BY rowid').all() as any[]).map((r) => ({ ...requestLinkOf(r), sessionId: r.session_id }));
  }
  insertRequestLink(sessionId: string, l: RequestLink) {
    const insert = 'INSERT INTO session_requests (session_id, host, number, url, branch, linked_at, state) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(session_id, host, number) DO NOTHING';
    return this.sql(insert).run(sessionId, l.host, l.number, l.url, l.branch, l.linkedAt, l.state ?? null).changes > 0;
  }
  setRequestState(sessionId: string, host: HostKind, number: number, state: PullRequestState) {
    const update = 'UPDATE session_requests SET state = ? WHERE session_id = ? AND host = ? AND number = ? AND state IS NOT ?';
    return this.sql(update).run(state, sessionId, host, number, state).changes > 0;
  }

  // The replica's rows hold what the sync already checked (shared/machines.ts), as JSON.
  /**
   * The heads, parsed once and kept until one of them is written: every account update reads them, and there can be
   * thousands. Only this driver writes the table. A rollback forgets them, as what was kept may hold what it undid.
   */
  private heads: Map<string, AccountHead> | null = null;
  private keptHeads(): Map<string, AccountHead> {
    this.heads ??= new Map((this.sql('SELECT id, json FROM account_sessions ORDER BY created_at, rowid').all() as { id: string; json: string }[]).map((r) => [r.id, JSON.parse(r.json) as AccountHead]));
    return this.heads;
  }
  listAccountSessions(): AccountHead[] {
    return [...this.keptHeads().values()];
  }
  getAccountSession(id: string): AccountHead | null {
    return this.keptHeads().get(id) ?? null;
  }
  putAccountSessions(heads: readonly AccountHead[]) {
    const put = this.sql('INSERT INTO account_sessions (id, machine_id, created_at, json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET machine_id = excluded.machine_id, created_at = excluded.created_at, json = excluded.json');
    for (const head of heads) {
      const json = JSON.stringify(head);
      put.run(head.id, head.runsOn, head.createdAt, json);
      // One already listed keeps its place, so it is replaced where it is; a new or re-dated one is ordered by the next read.
      if (this.heads?.get(head.id)?.createdAt === head.createdAt) this.heads.set(head.id, JSON.parse(json) as AccountHead);
      else this.heads = null;
    }
  }
  /** Their chunks go with them (ON DELETE CASCADE). */
  deleteAccountSessions(ids: readonly string[]) {
    const gone = this.sql('DELETE FROM account_sessions WHERE id = ?');
    for (const id of ids) {
      gone.run(id);
      this.heads?.delete(id);
    }
  }
  listAccountDetails(sessionId: string, from: number, to: number): AccountChunk[] {
    const rows = this.sql('SELECT n, json FROM account_details WHERE session_id = ? AND n >= ? AND n < ? ORDER BY n').all(sessionId, from, to) as { n: number; json: string }[];
    return rows.map((r) => ({ n: r.n, messages: JSON.parse(r.json) as AccountChunk['messages'] }));
  }
  putAccountDetails(sessionId: string, chunks: readonly AccountChunk[]) {
    const put = this.sql('INSERT INTO account_details (session_id, n, json) VALUES (?, ?, ?) ON CONFLICT(session_id, n) DO UPDATE SET json = excluded.json');
    for (const chunk of chunks) put.run(sessionId, chunk.n, JSON.stringify(chunk.messages));
  }
  deleteAccountDetails(sessionId: string, from: number) {
    this.sql('DELETE FROM account_details WHERE session_id = ? AND n >= ?').run(sessionId, from);
  }
  listAccountRecords(prefix = '') {
    // A range on the primary key, so only the rows asked for are read.
    return this.sql('SELECT key, value FROM account_records WHERE key >= ? AND key < ? ORDER BY key').all(prefix, prefix + LAST_CHARACTER) as { key: string; value: string }[];
  }
  getAccountRecord(key: string) {
    const row = this.sql('SELECT value FROM account_records WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }
  putAccountRecord(key: string, value: string) {
    this.sql('INSERT INTO account_records (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }
  deleteAccountRecord(key: string) {
    this.sql('DELETE FROM account_records WHERE key = ?').run(key);
  }

  getMoments(sessionId: string): SessionMoments | null {
    const row = this.sql('SELECT json FROM bearings_moments WHERE session_id = ?').get(sessionId) as { json: string } | undefined;
    return row ? (JSON.parse(row.json) as SessionMoments) : null;
  }
  /** Stored only while the session is there; it goes with the session (ON DELETE CASCADE). */
  putMoments(sessionId: string, record: SessionMoments) {
    const newest = record.moments.reduce((n, m) => Math.max(n, m.at), record.through);
    return (
      this.sql('INSERT INTO bearings_moments (session_id, mark, through, newest, json, history_pending) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ?) ON CONFLICT(session_id) DO UPDATE SET mark = excluded.mark, through = excluded.through, newest = excluded.newest, json = excluded.json, history_pending = excluded.history_pending')
        .run(sessionId, record.mark, record.through, newest, JSON.stringify(record), Number(record.moments.some(needsClassification)), sessionId).changes > 0
    );
  }
  listMoments(limit: number) {
    return (this.sql('SELECT session_id, json FROM bearings_moments ORDER BY newest DESC, session_id LIMIT ?').all(limit) as { session_id: string; json: string }[]).map((r) => ({ sessionId: r.session_id, record: JSON.parse(r.json) as SessionMoments }));
  }
  listUnclassifiedSessionIds(): string[] {
    return (this.sql('SELECT session_id FROM bearings_moments WHERE history_pending = 1 ORDER BY session_id').all() as { session_id: string }[]).map((r) => r.session_id);
  }
  noteReviewPost(sessionId: string, at: number): void {
    // A concurrent reading may replace the moments, but only another post advances this watermark.
    this.sql(`INSERT INTO bearings_moments (session_id, mark, through, newest, json, review_posted_at)
      VALUES (?, NULL, 0, 0, '{"mark":null,"through":0,"moments":[]}', ?)
      ON CONFLICT(session_id) DO UPDATE SET review_posted_at =
        max(excluded.review_posted_at, through + 1, coalesce(review_posted_at, 0) + 1)`).run(sessionId, at);
  }
  listMomentMarks(): MomentMark[] {
    return (this.sql('SELECT session_id, mark, through, review_posted_at FROM bearings_moments ORDER BY session_id').all() as { session_id: string; mark: string | null; through: number; review_posted_at: number | null }[]).map((r) => ({ sessionId: r.session_id, mark: r.mark, through: r.through, ...(r.review_posted_at === null ? {} : { reviewPostedAt: r.review_posted_at }) }));
  }
  listSpend(fromDay: string): SpendRow[] {
    return (this.sql('SELECT day, kind, agent, model, json FROM bearings_spend WHERE day >= ? ORDER BY day, kind, agent, model').all(fromDay) as any[]).map((r) => ({ ...JSON.parse(r.json), day: r.day, kind: r.kind, agent: r.agent, model: r.model }));
  }
  putSpend(row: SpendRow) {
    const { day, kind, agent, model, ...totals } = row;
    this.sql('INSERT INTO bearings_spend (day, kind, agent, model, json) VALUES (?, ?, ?, ?, ?) ON CONFLICT(day, kind, agent, model) DO UPDATE SET json = excluded.json').run(day, kind, agent, model, JSON.stringify(totals));
  }
  deleteSpendBefore(day: string) {
    this.sql('DELETE FROM bearings_spend WHERE day < ?').run(day);
  }
  getBearingsSettings() {
    return (this.sql('SELECT value FROM bearings_settings WHERE id = 1').get() as { value: string } | undefined)?.value ?? null;
  }
  putBearingsSettings(value: string) {
    this.sql('INSERT INTO bearings_settings (id, value) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value').run(value);
  }

  listAgentParts(): AgentPart[] {
    return (this.sql('SELECT * FROM agent_parts ORDER BY at DESC, session_id').all() as any[]).map(rowToPart);
  }
  getAgentPart(sessionId: string): AgentPart | null {
    const row = this.sql('SELECT * FROM agent_parts WHERE session_id = ?').get(sessionId);
    return row ? rowToPart(row) : null;
  }
  putAgentPart(p: AgentPart) {
    this.sql(`INSERT INTO agent_parts (session_id, machine, agent_id, version, project_id, at, done, sent_back, findings, rounds, fallback, tokens, claims_tried, claims_failed, done_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET machine = excluded.machine, agent_id = excluded.agent_id, version = excluded.version, project_id = excluded.project_id,
        at = excluded.at, done = excluded.done, sent_back = excluded.sent_back, findings = excluded.findings, rounds = excluded.rounds, fallback = excluded.fallback, tokens = excluded.tokens,
        claims_tried = excluded.claims_tried, claims_failed = excluded.claims_failed, done_at = excluded.done_at`)
      .run(p.session, p.machine, p.agent, p.version, p.project, p.at, p.done ? 1 : 0, p.sentBack, p.findings, p.rounds, p.fallback, p.tokens, p.claimsTried, p.claimsFailed, p.doneAt ?? null);
  }
  deleteAgentParts(sessionIds: readonly string[]) {
    for (const id of sessionIds) this.sql('DELETE FROM agent_parts WHERE session_id = ?').run(id);
  }

  listRuns(): Run[] {
    // Shared and frozen (runOfText): one to be changed is read with `getRun`.
    return (this.sql('SELECT json FROM runs ORDER BY updated_at DESC, id').all() as { json: string }[]).flatMap((r) => runOfText(r.json) ?? []);
  }
  getRun(id: string): Run | null {
    const row = this.sql('SELECT json FROM runs WHERE id = ?').get(id) as { json: string } | undefined;
    return row ? runOfJson(row.json) : null;
  }
  putRun(w: Run) {
    this.sql(`INSERT INTO runs (id, machine, workflow_id, state, updated_at, json) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET machine = excluded.machine, workflow_id = excluded.workflow_id, state = excluded.state, updated_at = excluded.updated_at, json = excluded.json`)
      .run(w.id, w.machine, w.workflow.id, w.state, w.updatedAt, JSON.stringify(runJson(w)));
  }
  deleteRuns(ids: readonly string[]) {
    for (const id of ids) this.sql('DELETE FROM runs WHERE id = ?').run(id);
  }

  listArrivals(): ArrivalRecord[] {
    return (this.sql('SELECT json FROM arrivals ORDER BY at DESC, id').all() as { json: string }[]).flatMap((r) => arrivalOfJson(r.json) ?? []);
  }
  getArrival(id: string): ArrivalRecord | null {
    const row = this.sql('SELECT json FROM arrivals WHERE id = ?').get(id) as { json: string } | undefined;
    return row ? arrivalOfJson(row.json) : null;
  }
  putArrival(a: ArrivalRecord) {
    this.sql(`INSERT INTO arrivals (id, factory_id, machine, decision, at, updated_at, json) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET factory_id = excluded.factory_id, machine = excluded.machine, decision = excluded.decision, at = excluded.at, updated_at = excluded.updated_at, json = excluded.json`)
      .run(a.id, a.factory, a.machine, a.decision, a.at, a.updatedAt, JSON.stringify(a));
  }
  deleteArrivals(ids: readonly string[]) {
    for (const id of ids) this.sql('DELETE FROM arrivals WHERE id = ?').run(id);
  }

  listArtifacts(): ArtifactRecord[] {
    return (this.sql('SELECT json FROM artifacts ORDER BY created_at DESC, id').all() as { json: string }[]).flatMap((r) => artifactOfJson(r.json) ?? []);
  }
  getArtifact(id: string): ArtifactRecord | null {
    const row = this.sql('SELECT json FROM artifacts WHERE id = ?').get(id) as { json: string } | undefined;
    return row ? artifactOfJson(row.json) : null;
  }
  putArtifact(a: ArtifactRecord) {
    this.sql('INSERT INTO artifacts (id, created_at, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET created_at = excluded.created_at, json = excluded.json')
      .run(a.id, a.createdAt, JSON.stringify(a));
  }
  artifactKey(versionId: string): string | null {
    return (this.sql('SELECT wrapped FROM artifact_keys WHERE version_id = ?').get(versionId) as { wrapped: string } | undefined)?.wrapped ?? null;
  }
  putArtifactKey(artifactId: string, versionId: string, wrapped: string) {
    this.sql('INSERT INTO artifact_keys (version_id, artifact_id, wrapped) VALUES (?, ?, ?) ON CONFLICT(version_id) DO UPDATE SET artifact_id = excluded.artifact_id, wrapped = excluded.wrapped').run(versionId, artifactId, wrapped);
  }
  deleteArtifactKeys(versionIds: readonly string[]) {
    for (const id of versionIds) this.sql('DELETE FROM artifact_keys WHERE version_id = ?').run(id);
  }
  artifactSyncStates(): { id: string; json: string }[] {
    return this.sql('SELECT id, json FROM artifact_sync ORDER BY id').all() as { id: string; json: string }[];
  }
  putArtifactSyncState(id: string, json: string) {
    this.sql('INSERT INTO artifact_sync (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json').run(id, json);
  }
  deleteArtifact(id: string) {
    this.sql('DELETE FROM artifacts WHERE id = ?').run(id);
    this.sql('DELETE FROM artifact_keys WHERE artifact_id = ?').run(id);
    this.sql('DELETE FROM artifact_sync WHERE id = ?').run(id);
  }

  storeCollections(factory: string): StoreCollection[] {
    return this.sql(`SELECT u.collection AS name, u.records AS count,
      (SELECT changed_at FROM factory_store WHERE factory = u.factory AND collection = u.collection ORDER BY changed_at DESC LIMIT 1) AS changedAt
      FROM factory_store_usage u WHERE u.factory = ? ORDER BY u.collection`).all(factory) as unknown as StoreCollection[];
  }

  storeCollected(factory: string): StoreCollectedSummary[] {
    return this.sql(`SELECT collection, json_extract(json, '$.fields.arrivalInput') AS input,
      COUNT(*) AS count, MAX(json_extract(json, '$.fields.arrivedAt')) AS lastAt FROM factory_store
      WHERE factory = ? AND json_type(json, '$.fields.arrivalInput') = 'text' AND json_type(json, '$.fields.arrivedAt') = 'integer'
      GROUP BY collection, input`).all(factory) as unknown as StoreCollectedSummary[];
  }

  private storeWhere(factory: string, collection: string, query: StoreCountQuery): { where: string; args: (string | number)[] } {
    const where = ['factory = ?', 'collection = ?'];
    const args: (string | number)[] = [factory, collection];
    if (query.changedSince !== undefined) {
      where.push('changed_at > ?');
      args.push(query.changedSince);
    }
    if (query.filter) {
      args.push('$.fields.' + JSON.stringify(query.filter.field));
      if ('equals' in query.filter) {
        // Only a list or an object can be written in more than one way; a plain value stays inside SQLite.
        const nested = typeof query.filter.equals === 'object' && query.filter.equals !== null;
        where.push(nested ? 'canonical_json(json -> ?) = ?' : 'json(json -> ?) = json(?)');
        args.push(canonicalStoreJson(query.filter.equals));
      } else {
        where.push(query.filter.set ? 'json_type(json, ?) IS NOT NULL' : 'json_type(json, ?) IS NULL');
      }
    }
    return { where: where.join(' AND '), args };
  }

  storeCount(factory: string, collection: string, query: StoreCountQuery): number {
    const { where, args } = this.storeWhere(factory, collection, query);
    return Number((this.sql(`SELECT COUNT(*) AS count FROM factory_store WHERE ${where}`).get(...args) as { count: number }).count);
  }

  storeRecords(factory: string, collection: string, query: StoreQuery): StoreRecord[] {
    const { where, args } = this.storeWhere(factory, collection, query);
    const sort = query.sort ? 'json_extract(json, ?)' : 'changed_at';
    if (query.sort) args.push('$.fields.' + JSON.stringify(query.sort));
    const direction = query.descending ? 'DESC' : 'ASC';
    const rows = this.sql(`SELECT json FROM factory_store WHERE ${where} ORDER BY ${sort} COLLATE BINARY ${direction}, id ${direction} LIMIT ? OFFSET ?`)
      .all(...args, query.limit, query.offset) as { json: string }[];
    return rows.map((row) => JSON.parse(row.json) as StoreRecord);
  }

  storeScan(factory: string, collection: string, after: string, limit: { records: number; bytes: number }): StoreRecord[] {
    const records: StoreRecord[] = [];
    let bytes = 0;
    for (const row of this.sql('SELECT bytes, json FROM factory_store WHERE factory = ? AND collection = ? AND id > ? ORDER BY id LIMIT ?').iterate(factory, collection, after, limit.records)) {
      bytes += Number(row.bytes);
      if (records.length && bytes > limit.bytes) break;
      records.push(JSON.parse(String(row.json)) as StoreRecord);
    }
    return records;
  }

  storeMade(factory: string, collection: string): Pick<StoreRecord, 'id' | 'madeAt'>[] {
    return this.sql(`SELECT id, json_extract(json, '$.madeAt') AS madeAt FROM factory_store WHERE factory = ? AND collection = ?`)
      .all(factory, collection) as unknown as Pick<StoreRecord, 'id' | 'madeAt'>[];
  }

  storeRecord(factory: string, collection: string, id: string): StoreRecord | null {
    const row = this.sql('SELECT json FROM factory_store WHERE factory = ? AND collection = ? AND id = ?').get(factory, collection, id) as { json: string } | undefined;
    return row ? JSON.parse(row.json) as StoreRecord : null;
  }

  storeUsage(factory: string, collection: string): StoreUsage {
    return this.sql(`SELECT COUNT(*) AS collections, COALESCE(SUM(records) FILTER (WHERE collection = ?), 0) AS collectionRecords,
      COALESCE(SUM(records), 0) AS records, COALESCE(SUM(bytes), 0) AS bytes FROM factory_store_usage WHERE factory = ?`).get(collection, factory) as unknown as StoreUsage;
  }

  putStoreRecord(factory: string, collection: string, record: StoreRecord): void {
    this.sql(`INSERT INTO factory_store (factory, collection, id, changed_at, bytes, json) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(factory, collection, id) DO UPDATE SET changed_at = excluded.changed_at, bytes = excluded.bytes, json = excluded.json`)
      .run(factory, collection, record.id, record.changedAt, storeRecordBytes(record), JSON.stringify(record));
  }

  deleteStoreRecords(factory: string, collection: string, id?: string): number {
    const result = id === undefined
      ? this.sql('DELETE FROM factory_store WHERE factory = ? AND collection = ?').run(factory, collection)
      : this.sql('DELETE FROM factory_store WHERE factory = ? AND collection = ? AND id = ?').run(factory, collection, id);
    return Number(result.changes);
  }

  storeItem(factory: string, collection: string, id: string): StoredStoreItem | null {
    const row = this.sql('SELECT json FROM factory_store_items WHERE factory = ? AND collection = ? AND id = ?').get(factory, collection, id) as { json: string } | undefined;
    return row ? JSON.parse(row.json) as StoredStoreItem : null;
  }

  storeItemByRemoteId(factory: string, remoteId: string): StoredStoreItem | null {
    const row = this.sql("SELECT json FROM factory_store_items WHERE factory = ? AND json_extract(json, '$.remoteId') = ?")
      .get(factory, remoteId) as { json: string } | undefined;
    return row ? JSON.parse(row.json) as StoredStoreItem : null;
  }

  deleteStoreItem(factory: string, collection: string, id: string): void {
    this.sql('DELETE FROM factory_store_items WHERE factory = ? AND collection = ? AND id = ?').run(factory, collection, id);
  }

  pruneStoreReplica(factory: string, scan: number): void {
    const missing = "factory = ? AND pending = 0 AND json_extract(json, '$.remoteId') IS NOT NULL AND json_extract(json, '$.seenAtScan') IS NOT ?";
    this.sql(`DELETE FROM factory_store WHERE factory = ? AND (collection, id) IN
      (SELECT collection, id FROM factory_store_items WHERE ${missing})`).run(factory, factory, scan);
    this.sql(`DELETE FROM factory_store_items WHERE ${missing}`).run(factory, scan);
  }

  queueLiveStoreItems(factory: string): void {
    this.sql(`UPDATE factory_store_items SET pending = 1, json = json_set(json, '$.pending', json('true'), '$.reason', NULL)
      WHERE factory = ? AND (collection, id) IN (SELECT collection, id FROM factory_store WHERE factory = ?)`).run(factory, factory);
  }

  storePendingStatus(factory: string, collection: string, ids: readonly string[]): { id: string; reason: string | null }[] {
    if (ids.length === 0) return [];
    return this.sql(`SELECT id, json_extract(json, '$.reason') AS reason
      FROM factory_store_items WHERE factory = ? AND collection = ? AND (pending = 1 OR json_extract(json, '$.reason') IS NOT NULL)
      AND id IN (SELECT value FROM json_each(?))`).all(factory, collection, JSON.stringify(ids)) as unknown as { id: string; reason: string | null }[];
  }

  putStoreItem(item: StoredStoreItem): void {
    this.sql(`INSERT INTO factory_store_items (factory, collection, id, pending, json) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(factory, collection, id) DO UPDATE SET pending = excluded.pending, json = excluded.json`)
      .run(item.factory, item.collection, item.id, Number(item.pending), JSON.stringify(item));
  }

  pendingStoreItems(factory: string, limit: number, after?: { collection: string; id: string }): StoredStoreItem[] {
    const rows = after
      ? this.sql(`SELECT json FROM factory_store_items WHERE factory = ? AND pending = 1 AND
          (collection, id) > (?, ?) ORDER BY collection, id LIMIT ?`).all(factory, after.collection, after.id, limit)
      : this.sql('SELECT json FROM factory_store_items WHERE factory = ? AND pending = 1 ORDER BY collection, id LIMIT ?').all(factory, limit);
    return rows.map((row) => JSON.parse(row.json as string) as StoredStoreItem);
  }

  useQueue(alone: <T>(work: () => Promise<T>) => Promise<T>) {
    // Null for a store in memory.
    const path = this.db.location();
    if (path === null) return;
    // Until its thread is ready, and whenever that fails, SQLite's own checkpoint (each 1000 pages, its default) is on.
    const automatic = (on: boolean) => this.db.exec(`PRAGMA wal_autocheckpoint = ${on ? 1000 : 0}`);
    this.checkpoints = new Checkpoints({ path, alone, automatic }, this.checkpointDeps);
    this.checkpoints.start();
  }

  begin() {
    this.db.exec('BEGIN IMMEDIATE');
  }
  commit() {
    this.db.exec('COMMIT');
  }
  rollback() {
    this.heads = null;
    // Some failures (a full disk) end the transaction by themselves.
    if (this.db.isTransaction) this.db.exec('ROLLBACK');
  }
  whole<T>(call: () => T): T {
    // Takes the write lock only when the call writes, so a read costs no more than its own look.
    this.db.exec('BEGIN');
    try {
      const result = call();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.rollback();
      throw error;
    }
  }
  refusedForNow(error: unknown): boolean {
    // SQLITE_BUSY, whichever kind.
    return error instanceof Error && 'errcode' in error && (Number(error.errcode) & 0xff) === 5;
  }
  async close() {
    this.statements.clear();
    this.db.close();
    await this.checkpoints?.close();
  }
}

/** A session's purpose as its column holds it: `setup`, `teach:<agent id>` for a session teaching an agent, `foreman:<factory id>` for a factory's foreman. */
function purposeOf(raw: unknown): Pick<Session, 'purpose' | 'teaches' | 'foremanOf'> {
  if (raw === 'onboarding' || raw === 'onboarding-live') return { purpose: raw };
  if (raw === 'setup') return { purpose: 'setup' };
  if (raw === 'scheduled-workspace') return { purpose: raw };
  if (raw === 'drafting') return { purpose: 'drafting' };
  if (typeof raw === 'string' && raw.startsWith('foreman:') && raw.length > 8) return { purpose: 'foreman', foremanOf: raw.slice(8) };
  if (typeof raw === 'string' && raw.startsWith('teach:') && raw.length > 6) return { purpose: 'teach', teaches: raw.slice(6) };
  return {};
}

function artifactOfJson(json: string): ArtifactRecord | null {
  try {
    return asArtifactRecord(JSON.parse(json));
  } catch {
    return null;
  }
}

function arrivalOfJson(json: string): ArrivalRecord | null {
  try {
    return asArrival(JSON.parse(json));
  } catch {
    return null;
  }
}

function runOfJson(json: string): Run | null {
  try {
    return asRun(JSON.parse(json));
  } catch {
    return null;
  }
}

function rowToPart(r: any): AgentPart {
  return { session: r.session_id, machine: r.machine, agent: r.agent_id, version: r.version, project: r.project_id ?? null, at: r.at, done: r.done === 1, sentBack: r.sent_back, findings: r.findings, rounds: r.rounds, fallback: r.fallback, tokens: r.tokens, claimsTried: r.claims_tried ?? 0, claimsFailed: r.claims_failed ?? 0, ...(typeof r.done_at === 'number' ? { doneAt: r.done_at } : {}) };
}

function rowToSession(r: any): Session {
  const review = reviewOf(r.review);
  const aside = asideOf(r.aside);
  return {
    id: r.id,
    title: r.title,
    agent: r.agent,
    state: r.state,
    note: r.note,
    startedIn: r.started_in,
    startedFolderId: r.started_folder_id ?? null,
    landedIn: r.landed_in,
    worktreePath: r.worktree_path,
    branch: r.branch,
    worktreeDiscarded: !!r.worktree_discarded,
    groupId: r.group_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    ...(typeof r.completed_at === 'number' ? { completedAt: r.completed_at } : {}),
    ...(typeof r.last_activity_at === 'number' ? { lastActivityAt: r.last_activity_at } : {}),
    ...(r.stopped ? { stopped: true } : {}),
    ...(r.marked_complete ? { markedComplete: true } : {}),
    ...(r.turn_by_user ? { turnByUser: true } : {}),
    ...(review ? { review } : {}),
    ...(aside ? { aside } : {}),
    ...(typeof r.host_id === 'string' && r.host_id ? { hostId: r.host_id } : {}),
    ...(r.job_run ? { jobRun: JSON.parse(r.job_run) as Session['jobRun'] } : {}),
    ...ranByOf(r.ran_by),
    ...ownWorktreeOf(r.own_worktree),
    ...purposeOf(r.purpose),
    ...(typeof r.worktree_removed === 'string' && r.worktree_removed ? { worktreeRemoved: r.worktree_removed } : {}),
    ...importedFromOf(r),
  };
}

export function sqlitePersistence(path = ':memory:', checkpoints?: CheckpointDeps): Persistence {
  return createLocalPersistence(new SqliteDriver(path, checkpoints));
}
