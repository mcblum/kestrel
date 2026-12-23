// What a conversation found outside Kestrel becomes (docs/designs/import.md, section 3, "What a
// conversation becomes"): the one rule for all three agents. Each adapter's `foreign.read` puts the
// agent's own history through that adapter's live mapper, unchanged, and through this file:
//
// - the agent's events keep only what a live session's stored conversation keeps (its text, tool
//   calls with their results, pictures, the task list, a failure); progress lines, thinking, a
//   sub-agent's own output, background work and fork points are not stored;
// - the user's messages are supplied here, because the mappers make none (Kestrel writes its own as
//   the user sends one), and only what the user typed counts: the blocks Claude Code wraps in tags that
//   are not the user's are taken out and what is around them kept, a paste is kept, a slash command is
//   shown as the command and a `!` shell line as typed;
// - a compaction becomes its marker, with the agent's summary for the import to keep as a file;
// - it ends settled: nothing is left streaming or running.
// Pure: no I/O.
import type { AgentEvent } from '../agents/types.ts';
import type { Agent } from '../core/model.ts';
import type { TranscriptAction } from '../core/transcript-action.ts';
import { chatPath, type ClaudeBlock, type ClaudeChat, type ClaudeMessage } from './claude-ai-export.ts';

/** The agent events an imported conversation keeps, as a live session's transcript would show them. */
const KEPT: ReadonlySet<AgentEvent['type']> = new Set(['message', 'tool', 'image', 'todos', 'task', 'failed']);

/** The agent's events, as the import keeps them: finished text, and nothing that only showed progress. */
export function importedEvents(events: readonly AgentEvent[]): TranscriptAction[] {
  return events.filter((e) => KEPT.has(e.type)).map((e) => (e.type === 'message' && !e.done ? { ...e, done: true } : e));
}

/** A message the user typed, as the transcript takes it; null when there is nothing they typed. */
export function userAction(id: string, text: string | null): TranscriptAction | null {
  const typed = text?.trim() ?? '';
  return typed === '' ? null : { type: 'user', id, text: typed };
}

/** The last action of every import: nothing streams or runs after it. */
export const END_OF_IMPORT: TranscriptAction = { type: 'settled' };

// ---- Claude -------------------------------------------------------------------------------

/**
 * Blocks Claude Code wraps in tags that are not what the user typed: reminders, hook and command output,
 * a `!` line's output, task notifications, messages from other sessions and agents, the IDE's context, and
 * the tools list of a compaction's summary. Removed wherever they sit in a block; what the user typed around
 * them stays (measured 2026-11-29: a reminder and the user's text in one block, as the first message of a
 * session). A tag not named here may be the user's own text and is kept.
 */
const NOT_THE_USERS = [
  'system-reminder',
  'local-command-stdout',
  'local-command-stderr',
  'local-command-caveat',
  'command-message',
  'command-name',
  'command-args',
  'bash-input',
  'bash-stdout',
  'bash-stderr',
  'user-prompt-submit-hook',
  'task-notification',
  'cross-session-message',
  'agent-message',
  'side-sessions-event',
  'ide_opened_file',
  'ide_selection',
  'tools-used-before-summary',
] as const;
const NOT_THE_USERS_BLOCK = new RegExp(`<(${NOT_THE_USERS.join('|')})(?:\\s[^>]*)?>[\\s\\S]*?</\\1>`, 'g');
/** What the user pasted, as Claude Desktop marks it: the closing tag repeats the id. Kept, unwrapped, as a live session shows a paste. */
const PASTED = /<pasted_content(?:\s[^>]*)?>([\s\S]*?)<\/pasted_content(?:\s[^>]*)?>/g;
/** Lines Claude Code writes as the user's that the user did not type (an interrupt, a compacted conversation's summary). */
const NOT_TYPED = [/^\[Request interrupted by user[^\]]*\]$/, /^This session is being continued from a previous conversation/];

const tagged = (text: string, tag: string): string | null => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)?.[1]?.trim() ?? null;

/** A block with the blocks that are not the user's taken out and pasted text unwrapped; '' when nothing of the user's is left. Pure. */
export function withoutTags(text: string): string {
  return text
    .replace(NOT_THE_USERS_BLOCK, '')
    .replace(PASTED, (_whole, pasted: string) => `\n\n${pasted.trim()}\n\n`)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** What one text block shows: a slash command as the command, a `!` shell line as typed, otherwise what the user typed and pasted in it. */
function blockText(text: string): string | null {
  const command = tagged(text, 'command-name');
  if (command) {
    const args = tagged(text, 'command-args');
    return `${command.startsWith('/') ? command : `/${command}`}${args ? ` ${args}` : ''}`;
  }
  const shell = tagged(text, 'bash-input');
  if (shell) return `!${shell}`;
  const typed = withoutTags(text);
  return typed && !NOT_TYPED.some((re) => re.test(typed)) ? typed : null;
}

/** The few fields of a Claude transcript line (the SDK's `SessionMessage`) this rule reads. */
export interface ClaudeLine {
  type: string;
  uuid?: unknown;
  message?: unknown;
  parent_tool_use_id?: string | null;
  /** Lines Claude Code adds itself (a caveat, a skill's text); present on the SDK's lines, not in its types. */
  is_meta?: unknown;
  /** The summary that opens a compacted conversation; as `is_meta`. */
  isCompactSummary?: unknown;
  /** Who a line came from (`{ kind: 'human' }`, a task notification, a peer); as `is_meta`, and absent on older lines. */
  origin?: unknown;
}

/** A line that came from somewhere other than the person: a task notification, another session or agent. */
const notFromThePerson = (line: ClaudeLine): boolean => {
  const kind = (line.origin as { kind?: unknown } | null | undefined)?.kind;
  return typeof kind === 'string' && kind !== 'human';
};

/** The text blocks of a line's message, a plain string counting as one. */
function textBlocks(line: ClaudeLine): { blocks: unknown[]; texts: string[] } {
  const content = (line.message as { content?: unknown } | null | undefined)?.content;
  const blocks: unknown[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
  const texts = blocks.flatMap((b) => {
    const block = b as { type?: unknown; text?: unknown };
    return block?.type === 'text' && typeof block.text === 'string' ? [block.text] : [];
  });
  return { blocks, texts };
}

/**
 * What the user typed in a Claude "user" line, or null when the line is not the user speaking: tool
 * results, a sub-agent's lines, lines Claude Code wrote itself or that came from elsewhere, and what is
 * left of a block once the blocks that are not the user's are taken out (`withoutTags`). A slash command
 * shows as the command and a `!` shell line as typed; pasted text is kept.
 */
export function claudeUserText(line: ClaudeLine): string | null {
  if (line.type !== 'user' || line.parent_tool_use_id || line.is_meta === true || line.isCompactSummary === true || notFromThePerson(line)) return null;
  const { blocks, texts } = textBlocks(line);
  if (blocks.some((b) => (b as { type?: unknown })?.type === 'tool_result')) return null;
  const shown = texts.flatMap((text) => blockText(text) ?? []);
  return shown.length ? shown.join('\n\n') : null;
}

/** Longest a compaction's summary is kept; the rest is cut, and the marker says so. */
export const COMPACT_SUMMARY_MAX = 60_000;

/**
 * Claude's summary of a compacted conversation, from the line that carries it (`isCompactSummary`), with
 * the tagged blocks that are not part of it taken out; null for any other line. Pure.
 */
export function claudeCompactSummary(line: ClaudeLine): { summary: string; cut: boolean } | null {
  if (line.type !== 'user' || line.isCompactSummary !== true) return null;
  const text = textBlocks(line).texts.map(withoutTags).filter(Boolean).join('\n\n');
  return text.length > COMPACT_SUMMARY_MAX ? { summary: `${text.slice(0, COMPACT_SUMMARY_MAX)}…`, cut: true } : { summary: text, cut: false };
}

/** The id of a compaction's marker in a conversation: one per compaction, by the summary line's id. */
export const compactedCardId = (lineId: string): string => `compacted-${lineId}`;

/** The marker of a compaction (design section 3, "A compacted conversation"): a card, as the import card is, with the summary for the import to keep as a file. */
export function compactedAction(lineId: string, agent: Agent, summary: { summary: string; cut: boolean }): TranscriptAction {
  return { type: 'card', id: compactedCardId(lineId), compacted: { agent, ...(summary.cut ? { cut: true as const } : {}) }, ...(summary.summary ? { summaryText: summary.summary } : {}) };
}

/** The title of a compaction's summary file: its first line, and what the file is called. */
export const summaryTitle = (sessionTitle: string): string => `Summary before compaction: ${sessionTitle}`;

/** A compaction's summary as the Markdown file the import keeps: a heading naming the session, then the summary as the agent wrote it. Pure. */
export function summaryMarkdown(sessionTitle: string, summary: string): string {
  return `# ${summaryTitle(sessionTitle).replace(/\s+/g, ' ')}\n\n${summary.trim()}\n`;
}

// ---- Codex --------------------------------------------------------------------------------

/** What the user typed in a Codex `userMessage` item: its text inputs (pictures, skills and mentions are not text). */
export function codexUserText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const texts = content.flatMap((c) => {
    const input = c as { type?: unknown; text?: unknown };
    return input?.type === 'text' && typeof input.text === 'string' && input.text.trim() ? [input.text.trim()] : [];
  });
  return texts.length ? texts.join('\n\n') : null;
}

// ---- OpenCode -----------------------------------------------------------------------------

/** What the user typed in an OpenCode user message: its text parts, less the ones OpenCode added itself (`synthetic`). */
export function opencodeUserText(parts: unknown): string | null {
  if (!Array.isArray(parts)) return null;
  const texts = parts.flatMap((p) => {
    const part = p as { type?: unknown; text?: unknown; synthetic?: unknown; ignored?: unknown };
    return part?.type === 'text' && part.synthetic !== true && part.ignored !== true && typeof part.text === 'string' && part.text.trim() ? [part.text.trim()] : [];
  });
  return texts.length ? texts.join('\n\n') : null;
}

// ---- claude.ai ----------------------------------------------------------------------------
// A chat from the account's export (docs/designs/import.md, section 8; the format is
// shared/claude-ai-export.ts). There is no agent mapper: the export's blocks are drawn here, by the same
// actions a live session's are. From the root, the child made last at each branch; text blocks drawn;
// `tool_use` with its `tool_result` as one finished tool call (its name, the line claude.ai showed, the
// result's text); thinking, token budgets and injected prompt blocks left out. Every message keeps its time.

/** What the export did not carry of a chat, counted for its card: pictures and uploads have no bytes in it, and the versions a branch left out. */
export interface NotCarried {
  pictures: number;
  files: number;
  versions: number;
}

/** An action with the time it happened, ms since 1970. */
export interface TimedAction {
  action: TranscriptAction;
  at: number;
}

/** A chat as the import brings it in: its actions in order, what was not carried, and the pasted text of each of the user's messages, kept as files of the session. */
export interface ChatImport {
  actions: TimedAction[];
  notCarried: NotCarried;
  /** By the id of the user action they go on. */
  pasted: { actionId: string; name: string; text: string }[];
}

/** Longest a tool call's result is kept, as for a live one. */
const RESULT_MAX = 20_000;

const typedText = (blocks: readonly ClaudeBlock[]): string => blocks.flatMap((b) => (b.type === 'text' && b.text.trim() ? [b.text.trim()] : [])).join('\n\n');

/** The tool calls and text of one of Claude's messages, in order: consecutive text is one message, and each call is shown with its result. */
function assistantActions(m: ClaudeMessage): TranscriptAction[] {
  const out: TranscriptAction[] = [];
  const results = new Map(m.content.flatMap((b) => (b.type === 'tool_result' ? [[b.toolUseId, b] as const] : [])));
  let text: string[] = [];
  let part = 0;
  const flush = () => {
    if (text.length) out.push({ type: 'message', id: `${m.id}-${part++}`, text: text.join('\n\n'), delta: '', done: true });
    text = [];
  };
  m.content.forEach((b, i) => {
    if (b.type === 'text' && b.text.trim()) text.push(b.text.trim());
    if (b.type !== 'tool_use') return;
    flush();
    const result = results.get(b.id);
    const detail = result?.text ? (result.text.length > RESULT_MAX ? `${result.text.slice(0, RESULT_MAX)}…` : result.text) : undefined;
    out.push({ type: 'tool', id: `${m.id}-tool-${b.id || i}`, name: b.name, summary: b.message || b.name, status: result?.isError ? 'failed' : 'finished', ...(detail ? { detail } : {}) });
  });
  flush();
  return out;
}

/** What a claude.ai chat becomes (design section 8). */
export function claudeChatImport(chat: ClaudeChat): ChatImport {
  const { path, leftOut } = chatPath(chat.messages);
  const actions: TimedAction[] = [];
  const pasted: ChatImport['pasted'] = [];
  const notCarried: NotCarried = { pictures: 0, files: 0, versions: leftOut };
  for (const m of path) {
    const uploaded = new Set(m.uploads.map((u) => u.id));
    notCarried.files += m.uploads.length;
    notCarried.pictures += m.content.filter((b) => b.type === 'image' && !(b.fileId && uploaded.has(b.fileId))).length;
    if (m.sender === 'assistant') {
      actions.push(...assistantActions(m).map((action) => ({ action, at: m.createdAt })));
      continue;
    }
    const id = `user-${m.id}`;
    // Pasted text alone is still the user's message: it is named by its files.
    const typed = typedText(m.content) || m.pasted.map((p) => p.name).join(', ');
    const action = userAction(id, typed);
    if (!action) continue;
    actions.push({ action, at: m.createdAt });
    pasted.push(...m.pasted.map((p) => ({ actionId: id, name: p.name, text: p.text })));
  }
  return { actions: [...actions, { action: END_OF_IMPORT, at: chat.updatedAt }], notCarried, pasted };
}
