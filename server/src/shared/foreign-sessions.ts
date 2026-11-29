// Sessions an agent has on this computer that Kestrel did not start (docs/designs/import.md, sections
// 2 and 3): what each adapter's `foreign.list()` answers, and the one rule that says a session is
// Kestrel's own and is never offered for import. Pure: the adapters gather, this decides.

/** Where a found session came from, in the app's own name (the Import page and the import card say it). */
/** `Claude` is claude.ai, read from the account's export (shared/claude-ai-export.ts), not from an agent's store. */
export type ForeignOrigin = 'Claude Code' | 'Claude Desktop' | 'Codex' | 'Codex Desktop' | 'OpenCode' | 'Claude';

/** One session found in an agent's own store. Times are milliseconds since 1970. */
export interface ForeignSession {
  /** The agent's own id for it: `read(id)` takes it, and continuing forks it. */
  id: string;
  title: string;
  /** The folder it worked in, or null when the agent does not say. */
  folder: string | null;
  branch?: string;
  createdAt: number;
  updatedAt: number;
  archived?: true;
  starred?: true;
  origin: ForeignOrigin;
}

/** What tells Kestrel's own sessions apart, handed to `list()` by whoever asks (the Import page's route). */
export interface KestrelOwn {
  /** Every session's `agentSessionId`, archived ones included. */
  agentSessionIds: ReadonlySet<string>;
  /** Kestrel's data folders (worktrees, scratch): the installed app's and a development build's. */
  dataDirs: readonly string[];
}

/** What a candidate offers the rule: its id, its folder, and for Codex who made it (`originator`). */
export interface OwnCandidate {
  id: string;
  folder: string | null;
  originator?: string | null;
}

/** The `originator` Codex records for a thread Kestrel's app-server client made (clientInfo.name). */
export const KESTREL_ORIGINATOR = 'kestrel';

/** A folder without its trailing separators, `\\` read as `/`, so the three platforms compare alike. */
const plain = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '');

/** Whether `folder` is `dir` or inside it, by whole path segments (`/data/kestrel-x` is not inside `/data/kestrel`). */
export function isInside(folder: string, dir: string): boolean {
  const f = plain(folder);
  const d = plain(dir);
  return d !== '' && (f === d || f.startsWith(`${d}/`));
}

/**
 * The one rule (design section 2): a session is Kestrel's own when its id is some session's
 * `agentSessionId`, when its folder is under one of Kestrel's data folders, or when Codex recorded
 * Kestrel as its originator.
 */
export function isKestrelOwn(candidate: OwnCandidate, own: KestrelOwn): boolean {
  if (own.agentSessionIds.has(candidate.id)) return true;
  if (candidate.originator === KESTREL_ORIGINATOR) return true;
  const folder = candidate.folder;
  return folder !== null && own.dataDirs.some((dir) => isInside(folder, dir));
}

/** Newest first, by when it was last active: the order the Import page lists them in. */
export const newestFirst = (a: ForeignSession, b: ForeignSession): number => b.updatedAt - a.updatedAt;
