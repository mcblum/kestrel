// Claude Desktop's Code tab keeps the same Claude Code transcripts as the terminal, plus one metadata
// file per session (`claude-code-sessions/<account>/<org>/local_<id>.json`), joined to the transcript
// by `cliSessionId`. That file is Desktop's own format, not an interface (docs/designs/import.md,
// section 2): it is read for the title, starred and archived only, each optional, and a file that is
// missing or does not parse adds nothing. Read only.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Platform } from '@kestrel/agent-contract/shared/platform';

type Env = Record<string, string | undefined>;

/** What Desktop adds to a session the SDK lists. Its presence says the session is Claude Desktop's. */
export interface DesktopMeta {
  title?: string;
  archived?: true;
  starred?: true;
}

/** Desktop's sessions by Claude Code session id. */
export type DesktopIndex = ReadonlyMap<string, DesktopMeta>;

/** Where Claude Desktop keeps its Code tab's session files on each platform (Electron's user data folder). */
export function desktopSessionsDir(platform: Platform, home: string, env: Env): string {
  if (platform === 'windows') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Claude', 'claude-code-sessions');
  if (platform === 'linux') return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Claude', 'claude-code-sessions');
  return join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
}

/** One metadata file's contribution, or null when it names no Claude Code session. Pure. */
export function desktopMetaOf(file: unknown): [string, DesktopMeta] | null {
  if (typeof file !== 'object' || file === null) return null;
  const f = file as Record<string, unknown>;
  if (typeof f.cliSessionId !== 'string' || !f.cliSessionId) return null;
  const title = typeof f.title === 'string' ? f.title.trim() : '';
  return [f.cliSessionId, { ...(title ? { title } : {}), ...(f.isArchived === true ? { archived: true as const } : {}), ...(f.isStarred === true ? { starred: true as const } : {}) }];
}

const SESSION_FILE = /^local_.+\.json$/;

async function entries(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

async function metaFile(path: string): Promise<[string, DesktopMeta] | null> {
  try {
    return desktopMetaOf(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    return null;
  }
}

/** Every Desktop session file under `dir` (`<account>/<org>/local_*.json`). An empty index when there is none. */
export async function readDesktopIndex(dir: string): Promise<DesktopIndex> {
  const files: string[] = [];
  for (const account of await entries(dir))
    for (const org of await entries(join(dir, account))) for (const name of await entries(join(dir, account, org))) if (SESSION_FILE.test(name)) files.push(join(dir, account, org, name));
  const found = await Promise.all(files.map(metaFile));
  return new Map(found.filter((entry): entry is [string, DesktopMeta] => entry !== null));
}
