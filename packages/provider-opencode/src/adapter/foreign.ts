// OpenCode's sessions that Kestrel did not start, for importing (docs/designs/import.md, section 3):
// listed and read through the SDK on a short-lived `opencode serve`, which is always ended. The list
// is `experimental.session.list`, the SDK's one list across projects (`session.list` lists one
// project's), asked by a client bound to no folder, since a client's folder filters it. Each message
// goes through the live mapper and the one import rule (shared/imported-conversation.ts). Read only.
import { hostPlatform } from '@kestrel/agent-host/host';
import { Refused } from '@kestrel/agent-contract/refused';
import type { Platform } from '@kestrel/agent-contract/shared/platform';
import { isKestrelOwn, newestFirst, type ForeignSession, type KestrelOwn } from '@kestrel/agent-contract/shared/foreign-sessions';
import { END_OF_IMPORT, importedEvents, opencodeUserText, userAction } from '@kestrel/agent-contract/shared/imported-conversation';
import type { TranscriptAction } from '@kestrel/agent-contract/transcript-action';
import { FOREIGN_READ_MS, readEachWithin, type AgentForeign } from '@kestrel/agent-contract';
import { call, clientFor, type OpencodeClient } from './client.ts';
import { withServer } from './connect.ts';
import { OpencodeMapper } from './map.ts';
import { OpencodeUnavailable, type Launch } from './process.ts';

type Env = Record<string, string | undefined>;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const PAGE_SIZE = 500;

export const OPENCODE_NOT_INSTALLED_TO_LIST = 'OpenCode is not installed on this computer, so Kestrel cannot list its sessions. If you use OpenCode here, install it and open this page again.';
/** Said after the reason when macOS ended OpenCode as it started: what it does to a program whose code signature is broken. */
export const KILLED_AT_START_HINT = 'macOS stopped OpenCode as it started, which it does to a program whose code signature is broken. Reinstalling OpenCode usually mends it.';

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The reason the page shows when OpenCode could not be asked. Pure. */
export function cannotAsk(error: unknown, what: string, platform: Platform): Refused {
  if (error instanceof Refused) return error;
  if (error instanceof OpencodeUnavailable && error.kind === 'missing') return new Refused(OPENCODE_NOT_INSTALLED_TO_LIST);
  const words = reason(error);
  const killed = platform === 'mac' && /stopped while starting \(SIGKILL\)/.test(words);
  return new Refused(`Kestrel could not ${what}: ${words}${killed ? `\n\n${KILLED_AT_START_HINT}` : ''}`);
}

/** One listed session as a found one, or null for a sub-agent's (it has a parent). Pure. */
export function opencodeForeignSession(session: Obj): ForeignSession | null {
  const id = str(session.id);
  if (!id || str(session.parentID)) return null;
  const time = isObj(session.time) ? session.time : {};
  const ms = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  const updatedAt = ms(time.updated, 0);
  return {
    id,
    title: str(session.title).trim() || 'Untitled session',
    folder: str(session.directory) || null,
    createdAt: ms(time.created, updatedAt),
    updatedAt,
    ...(typeof time.archived === 'number' ? { archived: true as const } : {}),
    origin: 'OpenCode',
  };
}

/** Every root session, archived ones too, newest first, page by page (`cursor`: updated before). */
async function allSessions(client: OpencodeClient): Promise<Obj[]> {
  const found = new Map<string, Obj>();
  let cursor: number | undefined;
  for (;;) {
    const page = list(await call('list its sessions', client.experimental.session.list({ roots: true, archived: true, limit: PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) }))).filter(isObj);
    const before = found.size;
    for (const session of page) found.set(str(session.id), session);
    const last = page.at(-1);
    const updated = isObj(last?.time) ? last.time.updated : undefined;
    // A full page may end inside a run of equal times: the next asks from just after it, and ids already held are skipped.
    if (page.length < PAGE_SIZE || found.size === before || typeof updated !== 'number') return [...found.values()];
    cursor = updated + 1;
  }
}

/** A session's messages (`session.messages`: `{info, parts}` each) as the import keeps them. Pure. */
export function opencodeConversation(sessionID: string, messages: unknown, cwd: string): TranscriptAction[] {
  const mapper = new OpencodeMapper(sessionID, cwd);
  const actions: TranscriptAction[] = [];
  for (const message of list(messages).filter(isObj)) {
    const info = isObj(message.info) ? message.info : {};
    mapper.map({ type: 'message.updated', properties: { info } });
    if (info.role === 'user') {
      const typed = userAction(str(info.id), opencodeUserText(message.parts));
      if (typed) actions.push(typed);
      continue;
    }
    for (const part of list(message.parts).filter(isObj)) actions.push(...importedEvents(mapper.map({ type: 'message.part.updated', properties: { part } })));
  }
  return [...actions, END_OF_IMPORT];
}

/** `probeDirectory` is where the throwaway server runs (it reads no project there). */
export function opencodeForeign(launch: Launch, env: Env, probeDirectory: string, platform: Platform = hostPlatform(), readLimitMs = FOREIGN_READ_MS): AgentForeign {
  const asking = async <T>(what: string, work: (client: OpencodeClient) => Promise<T>): Promise<T> => {
    try {
      return await withServer(launch, env, probeDirectory, (_scoped, server) => work(clientFor(server)));
    } catch (error) {
      throw cannotAsk(error, what, platform);
    }
  };
  return {
    list: (own: KestrelOwn) =>
      asking("list OpenCode's sessions on this computer", async (client) =>
        (await allSessions(client))
          .map(opencodeForeignSession)
          .filter((s): s is ForeignSession => s !== null && !isKestrelOwn({ id: s.id, folder: s.folder }, own))
          .sort(newestFirst),
      ),
    read: (id: string) => asking('read this OpenCode session', (client) => readSession(client, id)),
    has: (id: string) => asking('ask OpenCode for this session', async (client) => isObj(await call<unknown>('find the session', client.session.get({ sessionID: id })).catch(() => null))),
    readMany: (ids, each) =>
      asking("read OpenCode's sessions", (client) => readEachWithin(ids, each, (id) => readSession(client, id), 'OpenCode', readLimitMs)),
  };
}

/** One session's conversation, on a server already started. */
async function readSession(client: OpencodeClient, id: string): Promise<TranscriptAction[]> {
  const session = await call<unknown>('find the session', client.session.get({ sessionID: id })).catch(() => null);
  if (!isObj(session)) throw new Refused('OpenCode no longer has this session on this computer.');
  const messages = await call<unknown>('read the conversation', client.session.messages({ sessionID: id }));
  return opencodeConversation(id, messages, str(session.directory));
}
