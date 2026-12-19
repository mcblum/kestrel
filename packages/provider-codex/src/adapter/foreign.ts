// Codex's threads that Kestrel did not start, for importing (docs/designs/import.md, section 3):
// `thread/list` and `thread/read` on a short-lived `codex app-server`, which is always ended. No
// thread is started, resumed or forked, and no sign-in is needed to read what is on this computer.
// Each item goes through the live mapper and the one import rule (shared/imported-conversation.ts).
import { Refused } from '@kestrel/agent-contract/refused';
import { isKestrelOwn, newestFirst, type ForeignSession, type KestrelOwn } from '@kestrel/agent-contract/shared/foreign-sessions';
import { codexUserText, END_OF_IMPORT, importedEvents, userAction } from '@kestrel/agent-contract/shared/imported-conversation';
import type { TranscriptAction } from '@kestrel/agent-contract/transcript-action';
import { FOREIGN_READ_MS, readEachWithin, type AgentForeign } from '@kestrel/agent-contract';
import { initialize } from './connect.ts';
import { CodexMapper } from './map.ts';
import { CodexUnavailable, type AppServer, type Launch } from './process.ts';
import type { RpcConnection } from './rpc.ts';

type Env = Record<string, string | undefined>;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Every kind of thread Codex records (codex-cli 0.167.2's ThreadSourceKind): the default is the interactive ones only. */
export const ALL_SOURCE_KINDS = ['cli', 'vscode', 'exec', 'appServer', 'subAgent', 'subAgentReview', 'subAgentCompact', 'subAgentThreadSpawn', 'subAgentOther', 'unknown'] as const;
const PAGE_SIZE = 100;
/** The `originator` Codex's desktop app records. */
const DESKTOP_ORIGINATOR = 'Codex Desktop';

export const CODEX_NOT_INSTALLED_TO_LIST = 'Codex is not installed on this computer, so Kestrel cannot list its sessions. If you use Codex here, install the Codex CLI (`npm install -g @openai/codex`) and open this page again.';

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Runs `work` on a throwaway app-server and always ends it. Rejects with `Refused` and a reason for the page. */
async function withAppServer<T>(launch: Launch, env: Env, version: string, what: string, work: (rpc: RpcConnection) => Promise<T>): Promise<T> {
  let server: AppServer | null = null;
  let exited: string | null = null;
  try {
    server = launch({ env, handlers: { notification: () => undefined, request: (r) => server?.rpc.fail(r.id, { code: -32601, message: 'Kestrel is only reading sessions.' }) }, onExit: (info) => (exited = info.stderr || (info.signal ? `ended by ${info.signal}` : `exit code ${info.code}`)) });
    await initialize(server.rpc, version);
    return await work(server.rpc);
  } catch (error) {
    if (error instanceof Refused) throw error;
    if (error instanceof CodexUnavailable && error.kind === 'missing') throw new Refused(CODEX_NOT_INSTALLED_TO_LIST);
    throw new Refused(`Kestrel could not ${what}: ${reason(error)}${exited ? ` (${exited})` : ''}`);
  } finally {
    server?.kill();
  }
}

/** One `thread/list` entry as a found session, or null for a sub-agent's own thread. Pure. */
export function codexForeignSession(thread: Obj, archived: boolean): (ForeignSession & { originator: string | null }) | null {
  const id = str(thread.id);
  if (!id || str(thread.parentThreadId) || thread.ephemeral === true) return null;
  const git = isObj(thread.gitInfo) ? thread.gitInfo : {};
  const seconds = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v * 1000 : fallback);
  const updatedAt = seconds(thread.updatedAt, 0);
  const originator = typeof thread.originator === 'string' ? thread.originator : null;
  return {
    id,
    title: (str(thread.name) || str(thread.preview) || 'Untitled session').trim(),
    folder: str(thread.cwd) || null,
    ...(str(git.branch) ? { branch: str(git.branch) } : {}),
    createdAt: seconds(thread.createdAt, updatedAt),
    updatedAt,
    ...(archived ? { archived: true as const } : {}),
    origin: originator === DESKTOP_ORIGINATOR ? 'Codex Desktop' : 'Codex',
    originator,
  };
}

/** Every thread, archived or not, page by page. */
async function allThreads(rpc: RpcConnection, archived: boolean): Promise<Obj[]> {
  const threads: Obj[] = [];
  let cursor: string | null = null;
  do {
    const page: unknown = await rpc.request('thread/list', { cursor, limit: PAGE_SIZE, sourceKinds: ALL_SOURCE_KINDS, archived });
    if (!isObj(page)) throw new Error('Codex answered thread/list with something Kestrel cannot read.');
    threads.push(...list(page.data).filter(isObj));
    cursor = str(page.nextCursor) || null;
  } while (cursor);
  return threads;
}

/** A thread's turns (`thread/read` with `includeTurns`) as the import keeps them. Pure. */
export function codexConversation(turns: unknown, cwd: string): TranscriptAction[] {
  const mapper = new CodexMapper(cwd);
  const actions: TranscriptAction[] = [];
  for (const turn of list(turns).filter(isObj))
    for (const item of list(turn.items).filter(isObj)) {
      if (item.type === 'userMessage') {
        const typed = userAction(str(item.id), codexUserText(item.content));
        if (typed) actions.push(typed);
        continue;
      }
      // A stored item is finished: it is started and completed at once, as the live stream would have.
      actions.push(...importedEvents([...mapper.map('item/started', { item }), ...mapper.map('item/completed', { item })]));
    }
  return [...actions, END_OF_IMPORT];
}

export function codexForeign(launch: Launch, env: Env, version: string, readLimitMs = FOREIGN_READ_MS): AgentForeign {
  return {
    list: (own: KestrelOwn) =>
      withAppServer(launch, env, version, "list Codex's sessions on this computer", async (rpc) => {
        const found = new Map<string, ForeignSession>();
        for (const archived of [false, true])
          for (const thread of await allThreads(rpc, archived)) {
            const session = codexForeignSession(thread, archived);
            if (!session || found.has(session.id) || isKestrelOwn({ id: session.id, folder: session.folder, originator: session.originator }, own)) continue;
            const { originator: _originator, ...rest } = session;
            found.set(session.id, rest);
          }
        return [...found.values()].sort(newestFirst);
      }),
    read: (id: string) => withAppServer(launch, env, version, 'read this Codex session', (rpc) => readThread(rpc, id)),
    // Codex answers an unknown thread with an error of its own: the server answered, so the thread is not there.
    has: (id: string) =>
      withAppServer(launch, env, version, 'ask Codex for this session', async (rpc) => {
        const answer: unknown = await rpc.request('thread/read', { threadId: id, includeTurns: false }).catch(() => null);
        return isObj(answer) && isObj(answer.thread);
      }),
    readMany: (ids, each) =>
      withAppServer(launch, env, version, "read Codex's sessions", (rpc) => readEachWithin(ids, each, (id) => readThread(rpc, id), 'Codex', readLimitMs)),
  };
}

/** One thread's conversation, on an app-server already started. */
async function readThread(rpc: RpcConnection, id: string): Promise<TranscriptAction[]> {
  const answer: unknown = await rpc.request('thread/read', { threadId: id, includeTurns: true });
  const thread = isObj(answer) && isObj(answer.thread) ? answer.thread : null;
  if (!thread) throw new Refused('Codex no longer has this session on this computer.');
  return codexConversation(thread.turns, str(thread.cwd));
}
