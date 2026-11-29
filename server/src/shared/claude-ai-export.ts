// claude.ai's data export, the two parts Kestrel reads (docs/designs/import.md, section 8;
// docs/spike-results.md, "The claude.ai export"): the format in one place. `conversations-*.zip` holds one
// `conversations.json`, a list of chats; `projects-*.zip` holds `projects/<uuid>.json`, one Project each.
// What is read from them is untrusted: every value is checked here, at the boundary, and anything that is
// not what the export holds is refused with what was expected. Also the shapes the Import page lists and
// sends back. Pure and browser-safe: reading the zips is server/src/import/claude-ai-zip.ts.

/** The `parent_message_uuid` of a chat's first message. */
export const ROOT_PARENT = '00000000-0000-4000-8000-000000000000';

/** The name of the one entry a conversations zip holds. */
export const CONVERSATIONS_ENTRY = 'conversations.json';
/** A Project's entry in a projects zip: `projects/<uuid>.json`. */
export const PROJECT_ENTRY = /^projects\/([0-9A-Za-z-]{1,64})\.json$/;
/** The two zips of the export Kestrel reads, by the names claude.ai gives them (several parts: -000, -001). */
export const EXPORT_ZIP = /^(conversations|projects)-\d{3}\.zip$/;

/** Most chats, messages in a chat and blocks in a message read: past these the export is not one Kestrel reads. */
export const CHATS_MAX = 50_000;
export const MESSAGES_MAX = 20_000;
export const BLOCKS_MAX = 5_000;
/** Most Projects, and documents in one. */
export const PROJECTS_MAX = 2_000;
export const DOCS_MAX = 2_000;
/** Longest a title, an id or a file name is taken as; longer is clipped. */
const TITLE_MAX = 500;
const ID_MAX = 100;
const NAME_MAX = 300;

/** What claude.ai calls the app a chat came from: the import card says "Imported from Claude to Kestrel". */
export const CLAUDE_AI_ORIGIN = 'Claude' as const;

/** What the page says a file must be when it is not one of these. */
export const EXPECTED_FILES = "Pick the export's conversations-000.zip and projects-000.zip (and any -001, -002 parts), or the folder they are in.";

export interface ClaudeTextBlock { type: 'text'; text: string }
export interface ClaudeToolUse { type: 'tool_use'; id: string; name: string; message: string; input: unknown }
export interface ClaudeToolResult { type: 'tool_result'; toolUseId: string; name: string; text: string; isError: boolean }
export interface ClaudeImageBlock { type: 'image'; fileId: string | null }
/** A block an import leaves out (`thinking`, `token_budget`, `injected_prompt_block`, and any it does not know). */
export interface ClaudeOtherBlock { type: 'other'; kind: string }
export type ClaudeBlock = ClaudeTextBlock | ClaudeToolUse | ClaudeToolResult | ClaudeImageBlock | ClaudeOtherBlock;

/** Pasted text: the one kind of attachment the export carries the content of. */
export interface ClaudePasted { name: string; text: string }
/** An uploaded file: its name and id, never its bytes. */
export interface ClaudeUpload { id: string; name: string }

export interface ClaudeMessage {
  id: string;
  sender: 'human' | 'assistant';
  /** ms since 1970. */
  createdAt: number;
  /** The message it answers or follows; null for a first message. */
  parent: string | null;
  content: ClaudeBlock[];
  pasted: ClaudePasted[];
  uploads: ClaudeUpload[];
}

export interface ClaudeChat {
  id: string;
  title: string;
  summary: string;
  createdAt: number;
  updatedAt: number;
  messages: ClaudeMessage[];
}

export interface ClaudeDoc {
  name: string;
  content: string;
  createdAt: number;
}

export interface ClaudeProject {
  id: string;
  name: string;
  description: string;
  /** `prompt_template`: the Project's instructions. */
  instructions: string;
  docs: ClaudeDoc[];
  /** Claude's own "How to use Claude": never offered. */
  starter: boolean;
  createdAt: number;
  updatedAt: number;
}

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = Infinity): string | null => (typeof v === 'string' ? (v.length > max ? v.slice(0, max) : v) : null);
const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');

/** An export's time (ISO 8601, with or without a zone, micro-seconds allowed) as ms since 1970, or null. */
export function exportTime(v: unknown): number | null {
  if (typeof v !== 'string' || v.length > 64) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

/** A tool result's text: its text items, and the text of knowledge items; pictures and other kinds have none. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.flatMap((item) => {
    if (!isObject(item)) return [];
    if (typeof item.text === 'string') return [item.text];
    return [];
  }).join('\n');
}

function blockOf(raw: unknown): ClaudeBlock {
  if (!isObject(raw)) return { type: 'other', kind: 'unknown' };
  switch (raw.type) {
    case 'text': return { type: 'text', text: textOf(raw.text) };
    case 'tool_use': return { type: 'tool_use', id: str(raw.id, ID_MAX) ?? '', name: str(raw.name, NAME_MAX) ?? 'tool', message: str(raw.message, TITLE_MAX) ?? '', input: raw.input };
    case 'tool_result': return { type: 'tool_result', toolUseId: str(raw.tool_use_id, ID_MAX) ?? '', name: str(raw.name, NAME_MAX) ?? '', text: resultText(raw.content), isError: raw.is_error === true };
    case 'image': return { type: 'image', fileId: str(raw.file_uuid, ID_MAX) };
    default: return { type: 'other', kind: str(raw.type, 60) ?? 'unknown' };
  }
}

function messageOf(raw: unknown): ClaudeMessage | string {
  if (!isObject(raw)) return 'a message is not an object';
  const id = str(raw.uuid, ID_MAX);
  if (!id) return 'a message has no uuid';
  if (raw.sender !== 'human' && raw.sender !== 'assistant') return `message ${id} has no sender (human or assistant)`;
  const createdAt = exportTime(raw.created_at);
  if (createdAt === null) return `message ${id} has no time`;
  const parent = str(raw.parent_message_uuid, ID_MAX);
  const blocks = Array.isArray(raw.content) ? raw.content : [];
  if (blocks.length > BLOCKS_MAX) return `message ${id} has more than ${BLOCKS_MAX} parts`;
  // `text` is the text blocks joined, and not always (spike results): `content` is what is drawn; `text` only when there is no content.
  const content = blocks.length > 0 ? blocks.map(blockOf) : typeof raw.text === 'string' && raw.text ? [{ type: 'text' as const, text: raw.text }] : [];
  const pasted = (Array.isArray(raw.attachments) ? raw.attachments : []).flatMap((a): ClaudePasted[] => (isObject(a) && typeof a.extracted_content === 'string' && a.extracted_content ? [{ name: str(a.file_name, NAME_MAX) || 'pasted.txt', text: a.extracted_content }] : []));
  const uploads = (Array.isArray(raw.files) ? raw.files : []).flatMap((f): ClaudeUpload[] => (isObject(f) ? [{ id: str(f.file_uuid, ID_MAX) ?? '', name: str(f.file_name, NAME_MAX) ?? 'file' }] : []));
  return { id, sender: raw.sender, createdAt, parent: parent && parent !== ROOT_PARENT ? parent : null, content, pasted, uploads };
}

/** One chat of `conversations.json`, checked: the chat, or why it is not one (it is then listed as not read). */
export function parseChat(raw: unknown): ClaudeChat | { id: string; title: string; reason: string } {
  const r = isObject(raw) ? raw : {};
  const id = str(r.uuid, ID_MAX) ?? '';
  const title = str(r.name, TITLE_MAX)?.trim() ?? '';
  const fail = (reason: string) => ({ id, title, reason });
  if (!isObject(raw)) return fail('A chat in conversations.json is not an object.');
  if (!id) return fail('A chat in conversations.json has no uuid.');
  const createdAt = exportTime(r.created_at);
  if (createdAt === null) return fail(`The chat ${id} has no time it was made.`);
  const updatedAt = exportTime(r.updated_at) ?? createdAt;
  if (!Array.isArray(r.chat_messages)) return fail(`The chat ${id} has no list of messages.`);
  if (r.chat_messages.length > MESSAGES_MAX) return fail(`The chat ${id} has more than ${MESSAGES_MAX.toLocaleString('en-US')} messages.`);
  const messages: ClaudeMessage[] = [];
  for (const m of r.chat_messages) {
    const message = messageOf(m);
    if (typeof message === 'string') return fail(`The chat ${id} could not be read: ${message}.`);
    messages.push(message);
  }
  return { id, title, summary: str(r.summary, 2_000) ?? '', createdAt, updatedAt: Math.max(createdAt, updatedAt), messages };
}

/** `conversations.json`, checked: its chats and the ones that could not be read, or why the file is not one. */
export function parseConversations(raw: unknown): { chats: ClaudeChat[]; unread: { id: string; title: string; reason: string }[] } | { refused: string } {
  if (!Array.isArray(raw)) return { refused: 'conversations.json is not a list of chats.' };
  if (raw.length > CHATS_MAX) return { refused: `conversations.json has more than ${CHATS_MAX.toLocaleString('en-US')} chats.` };
  const chats: ClaudeChat[] = [];
  const unread: { id: string; title: string; reason: string }[] = [];
  for (const entry of raw) {
    const chat = parseChat(entry);
    if ('reason' in chat) unread.push(chat);
    else chats.push(chat);
  }
  return { chats, unread };
}

/** One `projects/<uuid>.json`, checked: the Project, or why it is not one. */
export function parseProject(raw: unknown, entry: string): ClaudeProject | { refused: string } {
  if (!isObject(raw)) return { refused: `${entry} is not a Project.` };
  const id = str(raw.uuid, ID_MAX);
  const name = str(raw.name, TITLE_MAX)?.trim();
  if (!id || !name) return { refused: `${entry} is not a Project: it has no uuid or name.` };
  const docs = Array.isArray(raw.docs) ? raw.docs : [];
  if (docs.length > DOCS_MAX) return { refused: `The Project ${name} has more than ${DOCS_MAX} documents.` };
  const createdAt = exportTime(raw.created_at) ?? 0;
  return {
    id,
    name,
    description: str(raw.description, 4_000) ?? '',
    instructions: textOf(raw.prompt_template),
    docs: docs.flatMap((d): ClaudeDoc[] => (isObject(d) && typeof d.content === 'string' && typeof d.filename === 'string' && d.filename.trim() ? [{ name: d.filename.trim().slice(0, NAME_MAX), content: d.content, createdAt: exportTime(d.created_at) ?? createdAt }] : [])),
    starter: raw.is_starter_project === true,
    createdAt,
    updatedAt: exportTime(raw.updated_at) ?? createdAt,
  };
}

/** The Projects offered for import: all but Claude's starter project. */
export const offeredProjects = (projects: readonly ClaudeProject[]): ClaudeProject[] => projects.filter((p) => !p.starter);

/**
 * The messages a chat shows, in order: from the first, at each message the child made last (edits and
 * retries are branches, and the export does not mark which was showing; design section 8), and how many
 * versions were left out: one for each other child at each step.
 */
export function chatPath(messages: readonly ClaudeMessage[]): { path: ClaudeMessage[]; leftOut: number } {
  const ids = new Set(messages.map((m) => m.id));
  const children = new Map<string | null, ClaudeMessage[]>();
  messages.forEach((m) => {
    const parent = m.parent !== null && ids.has(m.parent) ? m.parent : null;
    children.set(parent, [...(children.get(parent) ?? []), m]);
  });
  const latest = (list: readonly ClaudeMessage[]): ClaudeMessage => list.reduce((best, m) => (m.createdAt >= best.createdAt ? m : best));
  const path: ClaudeMessage[] = [];
  let leftOut = 0;
  let at: string | null = null;
  const seen = new Set<string>();
  for (;;) {
    const next = children.get(at);
    if (!next || next.length === 0) break;
    const chosen = latest(next);
    if (seen.has(chosen.id)) break;
    seen.add(chosen.id);
    leftOut += next.length - 1;
    path.push(chosen);
    at = chosen.id;
  }
  return { path, leftOut };
}

// ---- What the Import page lists and sends -----------------------------------------------------

/** One chat as the Found tab lists it. */
export interface ClaudeChatListed {
  id: string;
  title: string;
  summary: string;
  createdAt: number;
  updatedAt: number;
  messages: number;
  /** The Kestrel session it was imported as, or null. */
  importedAs: string | null;
}

/** One document as the step shows it: no content. */
export interface ClaudeDocListed {
  name: string;
  size: number;
  sha256: string;
}

/** One Project as the Found tab lists it, with what the step needs to show its merge (shared/claude-project-merge.ts). */
export interface ClaudeProjectListed {
  id: string;
  name: string;
  description: string;
  instructions: string;
  docs: ClaudeDocListed[];
  createdAt: number;
  updatedAt: number;
}

/** `GET /api/import/claude-ai?path=…`: what the picked zips hold, and each file that was not read, with why. */
export interface ClaudeExportAnswer {
  /** The zips read, by path. */
  files: string[];
  chats: ClaudeChatListed[];
  projects: ClaudeProjectListed[];
  /** Files refused, and chats that could not be read. */
  refused: { file: string; reason: string }[];
}

/** Where a selected Claude Project goes: a new project (null) or a registered one. */
export interface ClaudeProjectChoice {
  id: string;
  into: string | null;
}

/** What the page sends to import from the export: the zips, read again in place, and what was selected. */
export interface ClaudeSelection {
  paths: string[];
  chats: string[];
  projects: ClaudeProjectChoice[];
}

/** Most zips picked at once. */
export const PATHS_MAX = 50;
const PATH_MAX = 4096;
/** The most bytes of JSON the picked paths may take together: what keeps the import's last request under the cap (shared/import-parts.ts). */
export const PATHS_BYTES_MAX = 16 * 1024;

const ids = (v: unknown, max: number): string[] | null => (Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= ID_MAX) ? [...new Set(v as string[])] : null);

/** The picked paths, checked: absolute, at most PATHS_MAX, or why not. */
export function parsePaths(raw: unknown): { paths: string[] } | { reason: string } {
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0 || list.length > PATHS_MAX) return { reason: `Pick between 1 and ${PATHS_MAX} files of the export.` };
  if (!list.every((p) => typeof p === 'string' && p.length > 0 && p.length <= PATH_MAX && (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\')))) return { reason: 'The export is read where it is on this computer: send the full path of each file.' };
  if (new TextEncoder().encode(JSON.stringify(list)).length > PATHS_BYTES_MAX) return { reason: 'The picked files’ names are too long to send together. Pick the folder the export is in, or fewer files.' };
  return { paths: [...new Set(list as string[])] };
}

/** The page's selection from the export, checked, or why it is not one. */
export function parseClaudeSelection(raw: unknown): { claude: ClaudeSelection } | { reason: string } {
  const r = isObject(raw) ? raw : {};
  const paths = parsePaths(r.paths);
  if ('reason' in paths) return paths;
  const chats = ids(r.chats ?? [], CHATS_MAX);
  if (!chats) return { reason: 'One of the chats to import is not one Kestrel listed. Pick the export again.' };
  const rawProjects = Array.isArray(r.projects) ? r.projects : r.projects === undefined ? [] : null;
  if (!rawProjects || rawProjects.length > PROJECTS_MAX) return { reason: 'One of the Projects to import is not one Kestrel listed. Pick the export again.' };
  const projects: ClaudeProjectChoice[] = [];
  for (const p of rawProjects) {
    const id = isObject(p) ? str(p.id, ID_MAX) : null;
    const into = isObject(p) ? p.into : undefined;
    if (!id || (into !== null && (typeof into !== 'string' || !into || into.length > ID_MAX))) return { reason: 'Say for each Claude Project whether it becomes a new project or which project it goes into.' };
    if (!projects.some((q) => q.id === id)) projects.push({ id, into: into as string | null });
  }
  if (chats.length === 0 && projects.length === 0) return { reason: 'Choose at least one chat or Project to import.' };
  return { claude: { paths: paths.paths, chats, projects } };
}
