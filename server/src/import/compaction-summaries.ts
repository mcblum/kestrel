// A compacted conversation, imported (docs/designs/import.md, section 3, "A compacted conversation"; Matt,
// 2026-11-29). For a session Claude compacted, the SDK gives only what came after the last compaction, opened
// by Claude's summary of what came before. The import keeps that summary as a Markdown file of the session (in
// its attachments folder, as a claude.ai chat's pasted text is kept; never in a project or a worktree), and the
// conversation begins with the compaction's marker, which opens the file in a tab. The marker's message carries
// the file as an attachment, so Kestrel Connect holds it as any file of a session.
//
// Sessions imported before this existed get the marker once, when they are opened (`CompactionMarkers`): the
// source is read again through the agent's own interface, as the import reads it, never by opening a transcript.
import { CLAUDE_AI_ORIGIN } from '@kestrel/agent-contract/shared/claude-ai-export';
import { summaryMarkdown, summaryTitle } from '@kestrel/agent-contract/shared/imported-conversation';
import type { AgentAdapter } from '@kestrel/agent-contract';
import type { AttachmentStore } from '../attachments/store.ts';
import type { Agent, ChatMessage } from '@kestrel/agent-contract/model';
import type { Attachment } from '@kestrel/agent-contract/shared/attachments';
import { applyToTranscript, type TranscriptAction } from '../transcript.ts';
import type { Workspace } from '../workspace.ts';

/** The agents whose interface gives a compacted conversation cut at its last compaction, with a summary: only Claude (Codex and OpenCode give the whole conversation; design section 3). */
export const CUT_AT_COMPACTION: ReadonlySet<Agent> = new Set(['claude']);

/** What the log says of an error: its code or kind only. Its message may name a folder or quote a conversation. */
const logCode = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[\w-]{1,40}$/.test(code) ? code : error instanceof Error ? error.name : typeof error;
};

/** The actions with each compaction's summary kept as a file of `sessionId`, and those files by the marker's id. */
export interface KeptSummaries {
  actions: TranscriptAction[];
  files: Map<string, Attachment>;
}

/**
 * Keeps each compaction's summary (`summaryText` on its marker) as a Markdown file of the session and puts the
 * file on the marker; the text never goes into the stored conversation. With no attachment store, or a file
 * that cannot be written, the marker stays without one and says nothing it cannot open.
 */
export function keepSummaries(actions: readonly TranscriptAction[], sessionId: string, title: string, attachments: AttachmentStore | undefined): KeptSummaries {
  const files = new Map<string, Attachment>();
  const draftId = `summary-${sessionId}`;
  const saved = actions.flatMap((action) => {
    if (action.type !== 'card' || !action.compacted || !action.summaryText || !attachments) return [];
    try {
      return [[action.id, attachments.saveDraft(draftId, { name: `${summaryTitle(title)}.md`, mediaType: 'text/markdown' }, Buffer.from(summaryMarkdown(title, action.summaryText), 'utf8'))] as const];
    } catch (error) {
      console.error(`[kestrel] a compaction's summary was not kept: ${logCode(error)}`);
      return [];
    }
  });
  if (saved.length > 0 && attachments) {
    try {
      attachments.claim(sessionId, { draftId, ids: saved.map(([, a]) => a.id) });
      for (const [cardId, attachment] of saved) files.set(cardId, attachment);
    } catch (error) {
      attachments.removeDraft(draftId);
      console.error(`[kestrel] a compaction's summary was not kept: ${logCode(error)}`);
    }
  }
  const out = actions.map((action): TranscriptAction => {
    if (action.type !== 'card' || !action.compacted) return action;
    const { summaryText: _text, ...card } = action;
    const compacted = action.compacted;
    const file = files.get(action.id);
    const stored = file && attachments?.file(sessionId, file.id);
    return stored ? { ...card, compacted: { ...compacted, summary: { path: stored.path, name: file.name, bytes: file.size } } } : card;
  });
  return { actions: out, files };
}

/** The stored messages with each compaction's summary file on its marker's message, as an attachment (held on Kestrel Connect as one). Pure. */
export function withSummaryFiles(messages: readonly ChatMessage[], files: ReadonlyMap<string, Attachment>): ChatMessage[] {
  if (files.size === 0) return [...messages];
  return messages.map((m) => {
    const file = m.id ? files.get(m.id) : undefined;
    return file && m.compacted ? { ...m, attachments: [file] } : m;
  });
}

/** The marker messages of a fresh reading of a source, ready to put at the top of a stored conversation; built as the import builds them. */
function markerMessages(actions: readonly TranscriptAction[], files: ReadonlyMap<string, Attachment>): ChatMessage[] {
  const markers = actions.filter((a) => a.type === 'card' && a.compacted);
  return withSummaryFiles(markers.reduce<ChatMessage[]>((messages, action) => applyToTranscript(messages, action, '').messages, []), files);
}

export interface CompactionMarkersDeps {
  workspace: Workspace;
  adapters: Partial<Record<Agent, AgentAdapter>>;
  attachments?: AttachmentStore;
  now: () => number;
}

/**
 * The marker for a session imported before markers existed (Matt, 2026-11-29: Matt's trial had 13 compacted
 * sessions with none). Looked at once per session, when it is opened, and remembered on its `importedFrom`
 * (`compactionChecked`), whatever is found; a source that could not be asked is asked again the next time.
 */
export class CompactionMarkers {
  private readonly asking = new Set<string>();

  constructor(private readonly deps: CompactionMarkersDeps) {}

  /** Whether `check` would look at this session: imported from an agent that cuts at a compaction, and not looked at yet. */
  static wanted(session: { agent: Agent; importedFrom?: { origin: string; compactionChecked?: number } }): boolean {
    const from = session.importedFrom;
    return Boolean(from && from.compactionChecked === undefined && from.origin !== CLAUDE_AI_ORIGIN && CUT_AT_COMPACTION.has(session.agent));
  }

  /** Looks once, in the background: never rejects, and a second call while one runs does nothing. */
  async check(sessionId: string): Promise<void> {
    if (this.asking.has(sessionId)) return;
    this.asking.add(sessionId);
    try {
      await this.look(sessionId);
    } catch (error) {
      console.error(`[kestrel] whether an imported session was compacted is not known yet: ${logCode(error)}`);
    } finally {
      this.asking.delete(sessionId);
    }
  }

  private async look(sessionId: string): Promise<void> {
    const { workspace, adapters, attachments, now } = this.deps;
    const state = await workspace.state();
    const session = [...state.sessions, ...state.archived.sessions].find((s) => s.id === sessionId);
    if (!session || !CompactionMarkers.wanted(session)) return;
    const foreign = adapters[session.agent]?.foreign;
    if (!foreign) return;
    const sourceId = session.importedFrom!.id;
    // Gone from the source since: there is nothing to look at, now or later.
    if (!(await foreign.has(sourceId))) return void (await workspace.addCompactionMarkers(sessionId, [], now()));
    const actions = await foreign.read(sourceId);
    const first = actions.findIndex((a) => a.type === 'card' && a.compacted);
    const stored = await workspace.storedDetail(sessionId);
    // Compacted again since the import: this summary is of a later cut than the one the stored conversation begins at.
    const next = first < 0 ? undefined : actions.slice(first).find((a): a is Extract<TranscriptAction, { type: 'user' }> => a.type === 'user');
    const placed = first >= 0 && (!next || (stored?.messages ?? []).some((m) => m.id === next.id));
    if (!placed) return void (await workspace.addCompactionMarkers(sessionId, [], now()));
    const kept = keepSummaries(actions, sessionId, session.title, attachments);
    const added = await workspace.addCompactionMarkers(sessionId, markerMessages(kept.actions, kept.files), now());
    if (!added) for (const file of kept.files.values()) attachments?.removeFile(sessionId, file.id);
  }
}
