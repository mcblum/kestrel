// Claude Code's sessions that Kestrel did not start, for importing (docs/designs/import.md, section 3):
// listed and read through the Agent SDK (`listSessions`, `getSessionInfo`, `getSessionMessages`),
// never by opening the transcripts. Claude Desktop's metadata files add a title, starred and archived
// (desktop-sessions.ts). The conversation goes through the live mapper and the one import rule
// (shared/imported-conversation.ts). Read only.
import { getSessionInfo, getSessionMessages, listSessions, type SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import { homedir } from 'node:os';
import { hostPlatform } from '@kestrel/agent-host/host';
import { Refused } from '@kestrel/agent-contract/refused';
import { isKestrelOwn, newestFirst, type ForeignSession, type KestrelOwn } from '@kestrel/agent-contract/shared/foreign-sessions';
import { claudeCompactSummary, claudeUserText, compactedAction, END_OF_IMPORT, importedEvents, userAction, type ClaudeLine } from '@kestrel/agent-contract/shared/imported-conversation';
import type { TranscriptAction } from '@kestrel/agent-contract/transcript-action';
import { foreignReadRefusal, type AgentForeign, type ForeignRead } from '@kestrel/agent-contract';
import { desktopSessionsDir, readDesktopIndex, type DesktopIndex, type DesktopMeta } from './desktop-sessions.ts';
import { ClaudeMapper, type SdkLike } from './map.ts';

/** The SDK calls the import uses; tests pass made-up ones. */
export interface ClaudeStore {
  listSessions: typeof listSessions;
  getSessionInfo: typeof getSessionInfo;
  getSessionMessages: typeof getSessionMessages;
}

const SDK_STORE: ClaudeStore = { listSessions, getSessionInfo, getSessionMessages };

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One SDK entry as a found session, with Desktop's additions when Desktop has a file for it. Pure. */
export function claudeForeignSession(info: SDKSessionInfo, desktop: DesktopMeta | undefined): ForeignSession {
  const title = desktop?.title || info.customTitle || info.summary || info.firstPrompt || 'Untitled session';
  return {
    id: info.sessionId,
    title: title.trim(),
    folder: info.cwd || null,
    ...(info.gitBranch ? { branch: info.gitBranch } : {}),
    createdAt: info.createdAt ?? info.lastModified,
    updatedAt: info.lastModified,
    ...(desktop?.archived ? { archived: true as const } : {}),
    ...(desktop?.starred ? { starred: true as const } : {}),
    origin: desktop ? 'Claude Desktop' : 'Claude Code',
  };
}

/**
 * A conversation's lines (the SDK's `SessionMessage`s) as the import keeps them. Pure. For a compacted
 * session the SDK gives only what came after the last compaction, opened by the line that carries Claude's
 * summary: that line becomes the compaction's marker, with the summary folded under it.
 */
export function claudeConversation(lines: readonly ClaudeLine[], cwd: string): TranscriptAction[] {
  const mapper = new ClaudeMapper(cwd);
  const actions: TranscriptAction[] = [];
  for (const line of lines) {
    // A sub-agent's own lines are its transcript, which is not imported; its tool call and result are the main conversation's.
    if (line.parent_tool_use_id) continue;
    const id = String(line.uuid ?? '');
    const summary = claudeCompactSummary(line);
    if (summary) {
      actions.push(compactedAction(id, 'claude', summary));
      continue;
    }
    const typed = userAction(id, claudeUserText(line));
    if (typed) actions.push(typed);
    else actions.push(...importedEvents(mapper.map(line as SdkLike)));
  }
  return [...actions, END_OF_IMPORT];
}

/**
 * `desktop` reads Claude Desktop's index; a failure there lists every session as Claude Code's. Only
 * what a person made is listed (`includeProgrammatic: false`, the SDK's own view for a session
 * picker): Kestrel's sessions and side questions, and other programs' SDK sessions, are left out.
 */
export function claudeForeign(store: ClaudeStore = SDK_STORE, desktop: () => Promise<DesktopIndex> = () => readDesktopIndex(desktopSessionsDir(hostPlatform(), homedir(), process.env))): AgentForeign {
  return {
    async list(own: KestrelOwn) {
      let infos: SDKSessionInfo[];
      try {
        infos = await store.listSessions({ includeProgrammatic: false });
      } catch (error) {
        throw new Refused(`Kestrel could not list Claude Code's sessions on this computer: ${reason(error)}`);
      }
      const index = await desktop().catch((): DesktopIndex => new Map());
      return infos
        .map((info) => claudeForeignSession(info, index.get(info.sessionId)))
        .filter((s) => !isKestrelOwn({ id: s.id, folder: s.folder }, own))
        .sort(newestFirst);
    },
    read: (id: string) => readOne(id),
    async has(id: string) {
      try {
        return Boolean(await store.getSessionInfo(id));
      } catch (error) {
        throw new Refused(`Kestrel could not ask Claude Code for this session: ${reason(error)}`);
      }
    },
    async readMany(ids, each) {
      // No server to start: the SDK reads each transcript where it is.
      for (const id of ids) {
        const read = await readOne(id).then((actions): ForeignRead => ({ actions }), foreignReadRefusal);
        if (!(await each(id, read))) return;
      }
    },
  };
  /** One session's conversation, through the SDK. */
  async function readOne(id: string): Promise<TranscriptAction[]> {
    let lines: ClaudeLine[];
    let cwd: string;
    try {
      const info = await store.getSessionInfo(id);
      if (!info) throw new Refused('Claude Code no longer has this session on this computer.');
      cwd = info.cwd || homedir();
      lines = await store.getSessionMessages(id, info.cwd ? { dir: info.cwd } : {});
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new Refused(`Kestrel could not read this Claude Code session: ${reason(error)}`);
    }
    return claudeConversation(lines, cwd);
  }
}
