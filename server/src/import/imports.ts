// Importing sessions made outside Kestrel (docs/designs/import.md, sections 3 to 5 and 9a): what is
// found on this computer, and an import of a selection, done as the user waits. Each session is read
// through its agent's `foreign` capability, one agent server for the whole batch, its conversation
// built once, and brought in by the workspace in one transaction of its own. The run reports a count,
// can be stopped part-way (the ones already in stay), and Undo removes exactly what it brought in.
// No background runner: a run lives only while it is under way, and its record after, in memory.
import { randomUUID } from 'node:crypto';
import type { AgentAdapter } from '@kestrel/agent-contract';
import type { AttachmentStore } from '../attachments/store.ts';
import type { ProjectFileStore } from '../project-material/files.ts';
import { CLAUDE_AI_ORIGIN, type ClaudeExportAnswer, type ClaudeSelection } from '@kestrel/agent-contract/shared/claude-ai-export';
import type { ImportFailure } from '../shared/import-failures.ts';
import { AGENT_LABEL, type Agent, type ChatMessage, type ImportedCard, type Session } from '@kestrel/agent-contract/model';
import type { StoredDetail } from '../persistence/types.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { newestFirst, type ForeignOrigin, type ForeignSession, type KestrelOwn } from '@kestrel/agent-contract/shared/foreign-sessions';
import { placeOf, projectOfPlace, type FolderFacts } from '../shared/import-place.ts';
import { IMPORT_MAX, type FiledBefore, type FoundAnswer, type FoundSession, type ImportRun, type SessionRef } from '../shared/import-runs.ts';
import { applyToTranscript, type TranscriptAction } from '../transcript.ts';
import type { Workspace } from '../workspace.ts';
import { addChat, addProject, exportAnswer, undoProject, type ProjectBrought } from './claude-ai.ts';
import { readClaudeExport, type ClaudeExport } from './claude-ai-zip.ts';
import { factsOfAll, folderFacts, type FactsReader } from './folders.ts';
import { SelectionParts } from './parts.ts';
import { CompactionMarkers, keepSummaries, withSummaryFiles } from './compaction-summaries.ts';

/** How many finished runs are kept, so Undo can still name one. */
const RUNS_KEPT = 10;
/** The most found sessions kept from the last listing (the newest), which an import names by agent and id. */
export const FOUND_KEPT_MAX = 20_000;
/** How many filings are kept for their toast's Undo. */
export const FILINGS_KEPT = 20;
/**
 * The most imported sessions marked read at once. Each mark reads the whole workspace view (just invalidated by the
 * import's own write), stores the whole record and pushes it to the windows, so one mark per session made a bulk
 * import quadratic: 2,000 sessions took 3.9 s against 0.34 s with no marking (issue 143). By the hundred it is linear.
 */
export const MARK_READ_BATCH = 100;
/** The longest an imported session waits to be marked read when they come in slowly: a real import still marks each about as it arrives. */
export const MARK_READ_WITHIN_MS = 250;

/** A session as an agent listed it: what an import of it needs. */
type ListedSession = ForeignSession & { agent: Agent };

/** The app a session of an agent came from when the listing no longer says: for a failure's line. */
const DEFAULT_ORIGIN: Record<Agent, ForeignOrigin> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };

export interface ImportsDeps {
  workspace: Workspace;
  adapters: Partial<Record<Agent, AgentAdapter>>;
  /** Kestrel's data folders (data-dir.ts, `kestrelDataDirs`). */
  dataDirs: readonly string[];
  now?: () => number;
  /** How a folder's facts are read; git by default. */
  facts?: FactsReader;
  /** Where a claude.ai chat's pasted text is kept, as files of the session. */
  attachments?: AttachmentStore;
  /** Where a Claude Project's documents go: the project's files. */
  projectFiles?: ProjectFileStore;
  /** How the export's zips are read (claude-ai-zip.ts by default). */
  readExport?: (paths: readonly string[]) => Promise<ClaudeExport>;
}

/** What Undo of an import answers: what it removed, what it kept, and the projects whose instructions it left because they were edited since. */
export interface UndoAnswer {
  removed: number;
  kept: number;
  instructionsKept: string[];
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** What the log says of an error: its code or kind only. Its message may name a folder or quote a conversation. */
const logCode = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[\w-]{1,40}$/.test(code) ? code : error instanceof Error ? error.name : typeof error;
};
const sourceKey = (agent: Agent, id: string): string => `${agent}\u0000${id}`;
const latestFirst = (a: Pick<ListedSession, 'updatedAt'>, b: Pick<ListedSession, 'updatedAt'>): number => b.updatedAt - a.updatedAt;

/**
 * The sessions of one run waiting to be marked read (`MARK_READ_BATCH`, `MARK_READ_WITHIN_MS`): marked together
 * when there are enough or the oldest has waited long enough, checked as each comes in, and the rest when the run
 * ends. A mark that fails is logged; the sessions are in, only left unread, never counted as failed.
 */
class ReadMarks {
  private ids: string[] = [];
  private since = 0;

  constructor(
    private readonly mark: (ids: readonly string[]) => Promise<unknown>,
    private readonly now: () => number,
  ) {}

  async add(sessionId: string): Promise<void> {
    const at = this.now();
    if (this.ids.length === 0) this.since = at;
    this.ids = [...this.ids, sessionId];
    if (this.ids.length >= MARK_READ_BATCH || at - this.since >= MARK_READ_WITHIN_MS) await this.flush();
  }

  async flush(): Promise<void> {
    if (this.ids.length === 0) return;
    const ids = this.ids;
    this.ids = [];
    await this.mark(ids).catch((error: unknown) => console.error(`[kestrel] imported sessions were not marked read: ${logCode(error)}`));
  }
}

/** The id of the import card in an imported conversation: one per session. */
export const IMPORTED_CARD_ID = 'imported';

/**
 * A conversation as the import stores it: built once from what the adapter read, with no times and no
 * fork points, and the import card last (`card` in `applyToTranscript`; design section 5, "The card"),
 * the same for every agent.
 */
export function importedMessages(actions: readonly TranscriptAction[], card: ImportedCard): ChatMessage[] {
  return [...actions, { type: 'card' as const, id: IMPORTED_CARD_ID, imported: card }].reduce<ChatMessage[]>((messages, action) => applyToTranscript(messages, action, '').messages, []);
}

export class Imports {
  private readonly records = new Map<string, ImportRun>();
  private readonly stopping = new Set<string>();
  private readonly finished = new Map<string, Promise<ImportRun>>();
  private readonly listeners = new Set<(runs: ImportRun[]) => void>();
  /** What each run's Claude Projects brought, for its Undo; in memory, like the runs. */
  private readonly brought = new Map<string, ProjectBrought[]>();
  /** The last listing (`found`), newest first and bounded, by agent and source id: what an import's names are looked up in. */
  private listed = new Map<string, ListedSession>();
  /** What each filing changed, for its toast's Undo, by the id the filing answered; the newest few. */
  private readonly filings = new Map<string, FiledBefore[]>();
  /** The parts of long selections, until the request that names them. */
  readonly parts: SelectionParts;
  /** The compaction markers of sessions imported before there were any, added once each when opened. */
  readonly compactions: CompactionMarkers;

  constructor(private readonly deps: ImportsDeps) {
    this.parts = new SelectionParts(() => this.now());
    this.compactions = new CompactionMarkers({ workspace: deps.workspace, adapters: deps.adapters, ...(deps.attachments ? { attachments: deps.attachments } : {}), now: () => this.now() });
  }

  /** A session was opened (its conversation read by a window or a phone): an imported one not yet looked at for a compaction is, in the background, once. */
  opened(session: Pick<Session, 'id' | 'agent' | 'importedFrom'>): void {
    if (CompactionMarkers.wanted(session)) void this.compactions.check(session.id);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Every run kept, newest first: pushed whole to the windows when one changes. */
  runs(): ImportRun[] {
    return [...this.records.values()].reverse();
  }

  run(id: string): ImportRun | null {
    return this.records.get(id) ?? null;
  }

  onChange(listener: (runs: ImportRun[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private put(run: ImportRun): ImportRun {
    this.records.set(run.id, run);
    while (this.records.size > RUNS_KEPT) {
      const oldest = [...this.records.values()].find((r) => r.state !== 'running');
      if (!oldest) break;
      this.records.delete(oldest.id);
    }
    const all = this.runs();
    for (const listener of this.listeners) listener(all);
    return run;
  }

  /** What the agents' own stores know as Kestrel's: every `agentSessionId`, and the data folders. */
  private async own(): Promise<KestrelOwn> {
    return { agentSessionIds: new Set(await this.deps.workspace.knownAgentSessionIds()), dataDirs: this.deps.dataDirs };
  }

  /** The source sessions already brought in, by agent and source id: the Kestrel session each became. */
  private async importedAs(): Promise<Map<string, string>> {
    const state = await this.deps.workspace.state();
    const all = [...state.sessions, ...state.archived.sessions];
    return new Map(all.flatMap((s) => (s.importedFrom ? [[sourceKey(s.agent, s.importedFrom.id), s.id] as const] : [])));
  }

  /** Each folder's facts, and the projects' folders' too, for the one rule of where a session goes. */
  private async places(folders: readonly (string | null)[]): Promise<(folder: string | null) => FoundSession['place']> {
    const projects = (await this.deps.workspace.state()).projects;
    const facts = await factsOfAll([...folders.filter((f): f is string => f !== null), ...projects.flatMap((p) => p.folders.map((f) => f.path))], this.deps.facts ?? folderFacts);
    const factsOf = (path: string): FolderFacts | undefined => facts.get(path);
    return (folder) => placeOf(folder === null ? null : (factsOf(folder) ?? null), projects, factsOf);
  }

  /** One agent's sessions on this computer that Kestrel did not start; refused with why when it cannot be asked. */
  private async listAgent(agent: Agent, own: KestrelOwn): Promise<ListedSession[]> {
    const foreign = this.deps.adapters[agent]?.foreign;
    if (!foreign) throw new Refused(`Kestrel cannot list ${AGENT_LABEL[agent]}'s sessions on this computer.`);
    return (await foreign.list(own)).map((session) => ({ ...session, agent }));
  }

  /** Keeps a listing for the imports that name its sessions: the newest `FOUND_KEPT_MAX`, replacing what was kept of `agents`. */
  private keep(listed: readonly ListedSession[], agents: ReadonlySet<Agent>): void {
    const others = [...this.listed.values()].filter((s) => !agents.has(s.agent));
    this.listed = new Map([...others, ...listed].sort(latestFirst).slice(0, FOUND_KEPT_MAX).map((s) => [sourceKey(s.agent, s.id), s]));
  }

  /** How many found sessions are kept: for tests. */
  keptCount(): number {
    return this.listed.size;
  }

  /** Every agent's sessions on this computer that Kestrel did not start, newest first, each with where it would go. Kept, so an import can name them. */
  async found(): Promise<FoundAnswer> {
    const own = await this.own();
    const refused: FoundAnswer['refused'] = [];
    const listed: ListedSession[] = [];
    const agents = (Object.entries(this.deps.adapters) as [Agent, AgentAdapter | undefined][]).flatMap(([agent, adapter]) => (adapter ? [agent] : []));
    for (const agent of agents) {
      try {
        listed.push(...(await this.listAgent(agent, own)));
      } catch (error) {
        refused.push({ agent, reason: reason(error) });
      }
    }
    // Replaced whole on each listing: an agent that could not be asked now keeps nothing.
    this.listed = new Map();
    this.keep(listed, new Set(agents));
    const [place, importedAs] = await Promise.all([this.places(listed.map((s) => s.folder)), this.importedAs()]);
    const sessions = listed.map((s) => ({ ...s, place: place(s.folder), importedAs: importedAs.get(sourceKey(s.agent, s.id)) ?? null })).sort(newestFirst);
    return { sessions, refused };
  }

  /**
   * The named sessions, from the kept listing. One not in it (the server restarted, the listing is old) makes
   * its agent be listed once more, once per agent for the whole import; one still not found fails alone, with why.
   */
  private async resolve(runId: string, refs: readonly SessionRef[]): Promise<ListedSession[]> {
    const out: ListedSession[] = [];
    const missing = new Map<Agent, string[]>();
    for (const ref of refs) {
      const kept = this.listed.get(sourceKey(ref.agent, ref.id));
      if (kept) out.push(kept);
      else missing.set(ref.agent, [...(missing.get(ref.agent) ?? []), ref.id]);
    }
    if (missing.size === 0) return out;
    const own = await this.own();
    for (const [agent, ids] of missing) {
      const notFound = (id: string, why: string) => this.fail(runId, { agent, origin: DEFAULT_ORIGIN[agent], id, title: `${AGENT_LABEL[agent]} session ${id}` }, why);
      let listed: ListedSession[];
      try {
        listed = await this.listAgent(agent, own);
      } catch (error) {
        for (const id of ids) notFound(id, reason(error));
        continue;
      }
      this.keep(listed, new Set([agent]));
      const byId = new Map(listed.map((s) => [s.id, s]));
      for (const id of ids) {
        const s = byId.get(id);
        if (s) out.push(s);
        else notFound(id, `${AGENT_LABEL[agent]} no longer lists this session on this computer. Open the Import page again to see what is there now.`);
      }
    }
    return out;
  }

  /** Keeps what a filing changed, for its toast's Undo: the id that Undo names. */
  keepFiling(before: FiledBefore[]): string {
    const id = randomUUID();
    this.filings.set(id, before);
    while (this.filings.size > FILINGS_KEPT) this.filings.delete(this.filings.keys().next().value!);
    return id;
  }

  /** What the filing `id` changed, given up once its Undo uses it. */
  takeFiling(id: string): FiledBefore[] {
    const before = this.filings.get(id);
    if (!before) throw new Refused('Kestrel no longer knows where those sessions were before they were moved (it may have restarted). Move them back from the Imported tab.');
    this.filings.delete(id);
    return before;
  }

  /** Puts a taken filing back, when its Undo was refused, so it can be tried again. */
  restoreFiling(id: string, before: FiledBefore[]): void {
    this.filings.set(id, before);
  }

  /**
   * Starts importing `selection` (each session named by its agent and source id, found in the kept listing)
   * and answers at once with the run; its count changes as each comes in (`onChange`). One import at a time.
   */
  start(selection: readonly SessionRef[], claude?: ClaudeSelection): ImportRun {
    const fromExport = claude ? claude.chats.length + claude.projects.length : 0;
    if (selection.length + fromExport === 0) throw new Refused('Choose at least one session to import.');
    if (selection.length + fromExport > IMPORT_MAX) throw new Refused(`At most ${IMPORT_MAX} sessions can be imported at once.`);
    if (claude?.projects.length && !this.deps.projectFiles) throw new Refused('Claude Projects cannot be imported here: this computer keeps no project files.');
    if ([...this.records.values()].some((r) => r.state === 'running')) throw new Refused('An import is already under way. Wait for it to finish, or stop it.');
    const run = this.put({ id: randomUUID(), state: 'running', total: selection.length + fromExport, imported: 0, skipped: 0, failed: [], sessionIds: [], projects: [], startedAt: this.now(), endedAt: null });
    this.finished.set(run.id, this.execute(run.id, selection, claude));
    return run;
  }

  /** The sessions already imported from claude.ai, by chat id. */
  private async chatsImported(): Promise<Map<string, string>> {
    const key = sourceKey('claude', '');
    return new Map([...(await this.importedAs())].flatMap(([k, id]) => (k.startsWith(key) ? [[k.slice(key.length), id] as const] : [])));
  }

  private readExport(paths: readonly string[]): Promise<ClaudeExport> {
    return (this.deps.readExport ?? readClaudeExport)(paths);
  }

  /** What the picked zips of claude.ai's export hold (design section 8), read in place and not kept. */
  async claudeExport(paths: readonly string[]): Promise<ClaudeExportAnswer> {
    const [read, imported] = await Promise.all([this.readExport(paths), this.chatsImported()]);
    return exportAnswer(read, imported);
  }

  /** Resolves with the run once it has ended. */
  async settled(id: string): Promise<ImportRun> {
    const done = this.finished.get(id);
    if (!done) throw new Refused('No such import.');
    return done;
  }

  /** Stops the import after the session it is bringing in now; the ones already in stay, and Undo still takes them back. */
  stop(id: string): ImportRun {
    const run = this.records.get(id);
    if (!run) throw new Refused('No such import.');
    if (run.state === 'running') this.stopping.add(id);
    return run;
  }

  /**
   * Undo: removes exactly the sessions this import brought in and their stored conversations. Kestrel
   * Connect deletes what it held of them on its next pass. One still importing is stopped first.
   */
  async undo(id: string): Promise<UndoAnswer> {
    const run = this.records.get(id);
    if (run?.state === 'running') {
      this.stop(id);
      await this.settled(id);
    }
    const { removed, kept } = await this.deps.workspace.removeImport(id);
    for (const sessionId of removed) this.deps.attachments?.removeSession(sessionId);
    // What its Claude Projects brought, newest first; a project it made is kept (Matt, 2026-11-28).
    const instructionsKept: string[] = [];
    const projectFiles = this.deps.projectFiles;
    for (const brought of [...(this.brought.get(id) ?? [])].reverse()) {
      if (projectFiles && (await undoProject({ workspace: this.deps.workspace, projectFiles }, brought)).instructionsKept) instructionsKept.push(brought.name);
    }
    this.brought.delete(id);
    const after = this.records.get(id);
    if (after) this.put({ ...after, state: 'undone' });
    return { removed: removed.length, kept: kept.length, instructionsKept };
  }

  private change(id: string, change: (run: ImportRun) => ImportRun): void {
    const run = this.records.get(id);
    if (run) this.put(change(run));
  }

  private fail(runId: string, s: Pick<ListedSession, 'agent' | 'id' | 'title' | 'origin'>, why: string): void {
    this.change(runId, (r) => ({ ...r, failed: [...r.failed, { agent: s.agent, origin: s.origin, id: s.id, title: s.title, reason: why, at: this.now() }] }));
  }

  private async execute(id: string, selection: readonly SessionRef[], claude?: ClaudeSelection): Promise<ImportRun> {
    const marks = new ReadMarks((ids) => this.deps.workspace.seen.mark(ids), () => this.now());
    try {
      if (selection.length > 0) await this.executeLocal(id, await this.resolve(id, selection), marks);
      if (claude && !this.stopping.has(id)) await this.executeClaude(id, claude, marks);
    } catch (error) {
      console.error(`[kestrel] an import ended early: ${logCode(error)}`);
    }
    // However the run ended, every session it brought in is read before it settles.
    await marks.flush();
    const stopped = this.stopping.delete(id);
    this.change(id, (r) => ({ ...r, state: r.state === 'running' ? (stopped ? 'stopped' : 'done') : r.state, endedAt: this.now() }));
    const ended = this.records.get(id)!;
    // What could not be read is kept with the last few imports' (shared/import-failures.ts).
    await this.deps.workspace.keepImportFailures(id, ended.failed.map((f): Omit<ImportFailure, 'importId'> => f)).catch((error: unknown) => console.error(`[kestrel] the import's failures were not kept: ${logCode(error)}`));
    return ended;
  }

  /** The sessions found on this computer, one agent server per agent for the batch. */
  private async executeLocal(id: string, selection: readonly ListedSession[], marks: ReadMarks): Promise<void> {
    const place = await this.places(selection.map((s) => s.folder));
    const importedAs = await this.importedAs();
    const fail = (s: ListedSession, why: string) => this.fail(id, s, why);
    // Newest first, so an import stopped part-way has brought in the most recent.
    const ordered = [...selection].sort(latestFirst);
    for (const agent of [...new Set(ordered.map((s) => s.agent))]) {
      if (this.stopping.has(id)) break;
      const mine = ordered.filter((s) => s.agent === agent);
      const already = mine.filter((s) => importedAs.has(sourceKey(agent, s.id)));
      if (already.length > 0) this.change(id, (r) => ({ ...r, skipped: r.skipped + already.length }));
      const pending = new Map(mine.filter((s) => !importedAs.has(sourceKey(agent, s.id))).map((s) => [s.id, s]));
      const foreign = this.deps.adapters[agent]?.foreign;
      if (!foreign) {
        for (const s of pending.values()) fail(s, `Kestrel cannot read ${AGENT_LABEL[agent]}'s sessions on this computer.`);
        continue;
      }
      const tried = new Set<string>();
      try {
        await foreign.readMany([...pending.keys()], async (sourceId, answer) => {
          const selected = pending.get(sourceId)!;
          tried.add(sourceId);
          if ('refused' in answer) fail(selected, answer.refused);
          else await this.bringIn(id, selected, answer.actions, place(selected.folder), marks).catch((error: unknown) => fail(selected, reason(error)));
          return !this.stopping.has(id);
        });
      } catch (error) {
        // The agent could not be asked at all: every one of its sessions not tried yet says why.
        for (const s of pending.values()) if (!tried.has(s.id)) fail(s, reason(error));
      }
    }
  }

  /**
   * From claude.ai's export, read again in place (design sections 7 and 8): the Projects first, each into
   * a new project or merged into the one chosen, then the chats, newest first, each an imported session of
   * agent `claude` with no project. The same count, Stop, uniqueness and Undo as any import.
   */
  private async executeClaude(id: string, claude: ClaudeSelection, marks: ReadMarks): Promise<void> {
    const chatAs = (chatId: string, title: string) => ({ agent: 'claude' as const, origin: CLAUDE_AI_ORIGIN, id: chatId, title });
    let read: ClaudeExport;
    try {
      read = await this.readExport(claude.paths);
    } catch (error) {
      for (const c of claude.chats) this.fail(id, chatAs(c, 'Chat'), reason(error));
      for (const p of claude.projects) this.fail(id, chatAs(p.id, 'Claude Project'), reason(error));
      return;
    }
    const projects = new Map(read.projects.filter((p) => !p.starter).map((p) => [p.id, p]));
    const projectFiles = this.deps.projectFiles;
    for (const choice of claude.projects) {
      if (this.stopping.has(id)) return;
      const project = projects.get(choice.id);
      if (!project || !projectFiles) {
        this.fail(id, chatAs(choice.id, project?.name ?? 'Claude Project'), 'That Claude Project is not in the picked export any more. Pick the export again.');
        continue;
      }
      try {
        const { brought, notAdded } = await addProject({ workspace: this.deps.workspace, projectFiles }, project, choice.into);
        this.brought.set(id, [...(this.brought.get(id) ?? []), brought]);
        this.change(id, (r) => ({ ...r, projects: [...r.projects, { projectId: brought.projectId, name: brought.name, made: brought.made, notAdded }] }));
      } catch (error) {
        this.fail(id, chatAs(project.id, project.name), reason(error));
      }
    }
    const chats = new Map(read.chats.map((c) => [c.id, c]));
    const imported = await this.chatsImported();
    const wanted = claude.chats.map((c) => chats.get(c) ?? c).sort((a, b) => (typeof b === 'string' ? 0 : b.updatedAt) - (typeof a === 'string' ? 0 : a.updatedAt));
    for (const chat of wanted) {
      if (this.stopping.has(id)) return;
      if (typeof chat === 'string') {
        this.fail(id, chatAs(chat, 'Chat'), 'That chat is not in the picked export any more. Pick the export again.');
        continue;
      }
      if (imported.has(chat.id)) {
        this.change(id, (r) => ({ ...r, skipped: r.skipped + 1 }));
        continue;
      }
      try {
        const session = await addChat({ workspace: this.deps.workspace, ...(this.deps.attachments ? { attachments: this.deps.attachments } : {}) }, id, chat, this.now());
        if (!session) {
          this.change(id, (r) => ({ ...r, skipped: r.skipped + 1 }));
          continue;
        }
        await marks.add(session.id);
        this.change(id, (r) => ({ ...r, imported: r.imported + 1, sessionIds: [...r.sessionIds, session.id] }));
      } catch (error) {
        this.fail(id, chatAs(chat.id, chat.title || 'Chat'), reason(error));
      }
    }
  }

  /**
   * One session in, in one transaction, read and as the user left it. Skipped when it was imported meanwhile.
   * A compaction's summary is kept as a file of the session first (compaction-summaries.ts), and removed again
   * when the session does not come in.
   */
  private async bringIn(runId: string, s: ListedSession, actions: readonly TranscriptAction[], place: FoundSession['place'], marks: ReadMarks): Promise<void> {
    const where = projectOfPlace(place);
    const at = this.now();
    const id = randomUUID();
    const createdAt = Math.min(s.createdAt, s.updatedAt);
    const card: ImportedCard = { origin: s.origin, importedAt: at, startedAt: createdAt, ...(s.folder !== null ? { folder: s.folder } : {}), ...(s.branch ? { branch: s.branch } : {}) };
    const kept = keepSummaries(actions, id, s.title, this.deps.attachments);
    const detail: StoredDetail = { messages: withSummaryFiles(importedMessages(kept.actions, card), kept.files), files: [], agentOutput: '', kestrelTools: 'unknown' };
    let session: Session | null;
    try {
      session = await this.deps.workspace.addImported({
        id,
        agent: s.agent,
        title: s.title,
        startedIn: where?.projectId ?? null,
        startedFolderId: where?.folderId ?? null,
        createdAt,
        lastActivityAt: s.updatedAt,
        // The read was the agent's whole answer, so whether it was compacted is known now.
        importedFrom: { origin: s.origin, id: s.id, ...(s.folder !== null ? { folder: s.folder } : {}), ...(s.branch ? { branch: s.branch } : {}), ...(s.starred ? { starred: true as const } : {}), at, importId: runId, compactionChecked: at },
        archived: s.archived === true,
        detail,
      });
    } catch (error) {
      if (kept.files.size > 0) this.deps.attachments?.removeSession(id);
      throw error;
    }
    if (!session) {
      if (kept.files.size > 0) this.deps.attachments?.removeSession(id);
      this.change(runId, (r) => ({ ...r, skipped: r.skipped + 1 }));
      return;
    }
    // Read, as the user left it; marked with others of the run (`ReadMarks`).
    await marks.add(session.id);
    this.change(runId, (r) => ({ ...r, imported: r.imported + 1, sessionIds: [...r.sessionIds, session.id] }));
  }
}
