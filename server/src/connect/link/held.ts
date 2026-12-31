import { localJobCard } from '@kestrel/agent-contract/core';
import { withheldCardMessages } from '@kestrel/agent-contract/factories';
import { scopeReceiptsTravelling } from '@kestrel/agent-contract/delegation';
import { parentsIn, shownOverConnect } from '../../shared/connect-visibility.ts';
// Held conversations, the desk's side (design doc kestrel-connect.md, section 7; the contract is
// "Phase 3 as built, part C, and phase 5 as built"). The desk stays the source of truth and keeps an
// encrypted copy on the service so a phone can read while this computer is asleep, and takes the
// messages a phone left for it while it was.
//
// - It reads the conversation through the workspace (Persistence under it) and the runtime's live
//   overlay, as GET /api/sessions/:id does. It is not a Persistence provider and writes nothing there.
// - It never blocks a turn and never runs on the broadcast path: the workspace's change and the live
//   patches only mark what is owed and set a timer; the work runs later, one pass at a time.
// - One second after a turn settles, at most every five seconds while one streams; only chunks whose
//   content changed are sent. What is owed survives a restart (held-queue.ts).
import { heldLists, heldPullRequests } from '../../shared/connect-lists.ts';
import type { ConnectLists } from '../lists.ts';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { ChatMessage, Link, SessionSettings, SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { Refused } from '@kestrel/agent-contract/core';
import { ASIDE_REFUSAL } from '@kestrel/agent-contract/connect';
import type { ContextShown, SessionRuntime } from '../../runtime.ts';
import type { ContextUsage } from '@kestrel/agent-contract';
import type { Attachment } from '@kestrel/agent-contract/sessions';
import { sniffImage } from '../../attachments/naming.ts';
import type { ConnectHeld } from '@kestrel/agent-contract/connect';
import { projectOfSession } from '@kestrel/agent-contract/projects';
import { awaitsContinuing, ownedByFollowup, sendOrder } from '@kestrel/agent-contract/sessions';
import { lacksCardKinds, namesOthers, openCardsOf, recoverFindingRelays } from '@kestrel/agent-contract/sessions';
import { asOpenCards, HEAD_MARKS_MAX, headKindOf, heldImportOf, headLabel, HEADS_LIST } from '@kestrel/agent-contract/computers';
import { headLinkOf, headWorkstreamOf, hiddenParentOf, namedElsewhere } from '@kestrel/agent-contract/delegation';
import type { Workspace } from '../../workspace.ts';
import { withoutKeyedFollowups } from '../../shared/account-followups.ts';
import { openRecord, tagOf } from '../account-key.ts';
import type { ReadyKey } from './account-keys.ts';
import type { HeldApi, HeldUsage } from './held-api.ts';
import { EMPTY_QUEUE, HELD_CARDS, HELD_REDACTION, type Delivery, type HeldSession, type QueueState, type QueueStore } from './held-queue.ts';
import type { ProjectMaterialNow, ProjectUploader } from './project-sync.ts';
import { ServiceRefusal } from './service.ts';
import type { Background } from '../../background/registry.ts';
import { realTimers, Runner, type Timers } from '../../background/runner.ts';

export const CHUNK_MESSAGES = 50;
export const SETTLE_MS = 1_000;
export const STREAM_MS = 5_000;
/**
 * The records only a phone reads (the index and the reviews, tickets and pull-requests records) are written when they
 * change and at most this often, plus at once when the app quits or the computer goes to sleep (`flushPhone`), so the
 * phone's copy is at most this old (2026-12-20, decision 4 of the sealed fan-out design: the index, 100s of KB, was
 * rewritten on every pass while only the phone reads it).
 */
export const PHONE_RECORDS_MS = 30_000;
/** How long quitting waits for the phone's records to be written before it goes on without them. */
export const PHONE_FLUSH_MS = 3_000;
/** How many passes a flush of the phone's records runs within its wait before it gives up. */
const FLUSH_TRIES = 3;
export const RETRY_MS = 30_000;
/** While a pass runs, its progress is written to the queue file at most this often (and once as the pass ends). */
export const PROGRESS_SAVE_MS = 10_000;
/** How often, at most, a window hears a new count of conversations still to send while a pass sends them. */
export const TO_SEND_TOLD_MS = 1_000;
/** Attachments and pictures larger than this are not held. */
export const HELD_FILE_MAX_BYTES = 20 * 1024 * 1024;
const DELIVERIES_KEPT = 50;
const TAKEN_KEPT = 500;
/** Stands for "no project" in the kept-off list and in tags. */
export const NO_PROJECT = 'none';

const attachmentLabel = (deskId: string, sessionId: string, id: string): string => `attachment|${deskId}|${sessionId}|${id}`;

/** What the user chose (Settings → Connections → Kestrel Connect). */
export interface HeldPrefs {
  /** Project ids kept off Kestrel Connect; `none` for sessions with no project. */
  keptOff: string[];
  /** Hold attachments and tools' pictures (D5); off by default. */
  attachments: boolean;
}

export const DEFAULT_HELD_PREFS: HeldPrefs = { keptOff: [], attachments: false };

/** What of the workspace and runtime this reads, so a test can stand in for them. */
export interface HeldSource {
  state(): Promise<WorkspaceState>;
  messages(sessionId: string): Promise<ChatMessage[] | null>;
  /** The project of a workflow run, for the Factory Cards a conversation holds; null when the run is not known here (its cards are then withheld). */
  runProject?(runId: string): Promise<{ project: string | null } | null>;
  /** A session's model, effort, fast mode and mode as they are now, for its head (issue 79); none when left out. */
  settings?(sessionId: string): Promise<SessionSettings | null>;
  attachment(sessionId: string, id: string): { path: string; type: string; name: string } | null;
  media(sessionId: string, name: string): { path: string; type: string } | null;
  onChange(listener: () => void): () => void;
  onLive(listener: (sessionId: string, streaming: boolean) => void): () => void;
  /** A session's context window was measured again (its live channel's `context`). */
  onContext(listener: () => void): () => void;
  /** How full a session's context window is as known now, asking no agent (`SessionRuntime.contextKnown`). */
  context(session: SessionView): ContextShown;
  /** Sends a waiting message into its session as the user's, as `session.reply` does. */
  reply(sessionId: string, text: string, files: { name: string; mediaType: string; data: Buffer }[], draftId: string): Promise<void>;
  /** The Code reviews and Tickets lists, as a phone reads them (`connect/lists.ts`). */
  lists: ConnectLists;
  /** Who took each archived session along: session id -> the top session whose archive took it (shared/archive.ts); none when left out. */
  archivedWith?(): Promise<ReadonlyMap<string, string>>;
  /** Every link between sessions, also those the state leaves out as one of the two is out of sight; the state's when left out. */
  everyLink?(): Promise<readonly Link[]>;
  /** The sessions of other computers a workstream's heads name too (`namedElsewhere`); none when left out. */
  childrenElsewhere?(): Promise<ReadonlySet<string>>;
  /** The repository keys of a project (repo-keys.ts), for its sessions' heads; none when left out. */
  repos?(projectId: string): Promise<string[]>;
  /** Each git folder's `origin` key by path (repo-keys.ts), for the project's record; none when left out. */
  origins?(projectId: string): Promise<ReadonlyMap<string, string | null>>;
  /** A project's instructions, files and which of them have a key shape in them, for its record (issue 92); none when left out. */
  projectMaterial?(projectId: string): Promise<ProjectMaterialNow>;
  /** A project file's bytes, held only while attachments are. */
  projectFile?(projectId: string, fileId: string): Promise<Buffer | null>;
}

export function heldSource(workspace: Workspace, runtime: SessionRuntime, lists: ConnectLists): HeldSource {
  return {
    lists,
    state: () => workspace.state(),
    archivedWith: () => workspace.archivedWith(),
    everyLink: () => workspace.everyLink(),
    childrenElsewhere: async () => namedElsewhere(await workspace.elsewhere()),
    async messages(sessionId) {
      const overlay = runtime.overlay(sessionId);
      if (overlay) return overlay.messages;
      const stored = await workspace.detail(sessionId);
      return stored ? recoverFindingRelays(stored.messages) : null;
    },
    async runProject(runId) {
      const run = await runtime.workflows.runs.get(runId).catch(() => null);
      return run ? { project: run.project } : null;
    },
    async settings(sessionId) {
      const overlay = runtime.overlay(sessionId);
      if (overlay) return overlay.settings ?? null;
      return (await workspace.detail(sessionId))?.settings ?? null;
    },
    attachment(sessionId, id) {
      const found = runtime.attachments.file(sessionId, id);
      return found && { path: found.path, type: found.attachment.mediaType, name: found.attachment.name };
    },
    media: (sessionId, name) => runtime.display.mediaFile(sessionId, name),
    // A project's instructions and files are not in the workspace state: their own change marks a pass too.
    onChange: (listener) => {
      const offs = [workspace.onChange(listener), workspace.projectMaterial.onChange(() => listener())];
      return () => offs.forEach((off) => off());
    },
    async projectMaterial(projectId) {
      const files = await workspace.projectMaterial.files(projectId);
      return { instructions: await workspace.projectMaterial.stored(projectId), files, withheld: await runtime.projectFiles.withheld(projectId, files) };
    },
    projectFile: (projectId, fileId) => runtime.projectFiles.bytes(projectId, fileId),
    // A change of model or mode is said in the session's head too (issue 79), so it is read again then.
    onLive: (listener) => runtime.onLive((sessionId, patch) => {
      if (patch.messages || patch.removedMessages || patch.settings) listener(sessionId, true);
    }),
    async repos(projectId) {
      const project = (await workspace.state()).projects.find((p) => p.id === projectId);
      return project ? workspace.repos.ofProject(project) : [];
    },
    async origins(projectId) {
      const project = (await workspace.state()).projects.find((p) => p.id === projectId);
      return project ? workspace.repos.originsOf(project) : new Map();
    },
    onContext: (listener) => runtime.onLive((_sessionId, patch) => {
      if (patch.context) listener();
    }),
    context: (session) => runtime.contextKnown(session),
    async reply(sessionId, text, files, draftId) {
      const ids = files.map((f) => runtime.attachments.saveDraft(draftId, { name: f.name, mediaType: f.mediaType }, f.data).id);
      // Sent before now: it may answer the session, never start a workflow card offered since (`held`).
      await runtime.reply(sessionId, text, {}, { held: true, ...(ids.length > 0 ? { draft: { draftId, ids } } : {}) });
    },
  };
}

export interface HeldDeps {
  source: HeldSource;
  /** The service, when the link is up; null otherwise. */
  api(): HeldApi | null;
  key(): ReadyKey | null;
  keyFor(generation: number): Buffer;
  /** The account key changed under the uploader: read it again. */
  resync(): Promise<void>;
  desk(): { id: string; name: string } | null;
  prefs(projectIds?: readonly string[]): HeldPrefs;
  queue: QueueStore;
  changed(): void;
  /** How a delivery refusal names this computer. */
  here: string;
  now?(): number;
  settleMs?: number;
  streamMs?: number;
  /** At most how often the phone's records are written: `PHONE_RECORDS_MS` in the app; left out, on every pass that changed them. */
  phoneMs?: number;
  /** Writes this computer's project records (project-sync.ts); none in tests of conversations alone. */
  projects?: ProjectUploader;
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  registry?: Background | null;
  timers?: Timers;
}

/** One held session as the index and its head say it. */
interface HeldEntry {
  id: string;
  project: { id: string; name: string } | null;
  /** A sidebar's mark (`heldWanted`): its head goes under a kind of its own, and no phone is told of it. */
  aside?: unknown;
  [field: string]: unknown;
}
interface HeldEntries {
  sessions: HeldEntry[];
  contexts: Record<string, ContextUsage>;
}

const hash = (text: string) => createHash('sha256').update(text).digest('base64url').slice(0, 22);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const activity = (s: SessionView) => Math.max(s.updatedAt, s.lastActivityAt ?? 0);
/** How many characters of a chunk's hash its head carries as its mark. */
const MARK_CHARS = 8;
/**
 * A head's chunk marks (shared/machines.ts `AccountHead.marks`): the start of each chunk's hash as it was sent, so another
 * computer reads again a chunk changed in place. None for a session not held yet or with too many chunks.
 */
const marksOf = (held: HeldSession | undefined): { marks?: string[] } => (held && held.chunks.length <= HEAD_MARKS_MAX && held.chunks.length === Math.ceil(held.count / CHUNK_MESSAGES) ? { marks: held.chunks.map((h) => h.slice(0, MARK_CHARS)) } : {});

/** A session whose project was kept off while it was being sent: its upload stops there (`sendOwed`). */
class KeptOffNow extends Error {}

/**
 * The sessions held on Kestrel Connect: none of a project kept off, nor a private job's run. A sidebar is held with its
 * parent (Matt, 2026-12-20: a sidebar of a session on another computer works as one here), so the account's other
 * desktops draw it in its pane and read it as any session there; its head goes under a kind of its own
 * (`ASIDE_HEAD_KIND`) and it is left out of the index and lists a phone reads (`phoneHeld`), so a phone never sees one.
 */
const heldWanted = (state: WorkspaceState, keptOff: ReadonlySet<string>): SessionView[] => {
  const shown = (s: SessionView) => !s.jobRun?.private && !keptOff.has(projectOfSession(s) ?? NO_PROJECT);
  const parents = new Map(state.sessions.filter((s) => !s.aside && shown(s)).map((s) => [s.id, s]));
  return state.sessions.flatMap((s) => {
    if (!s.aside) return parents.has(s.id) ? [s] : [];
    // One about a saved followup has no parent session: it is held by its own project, with the followup named as its host.
    if (ownedByFollowup(s.aside)) return s.aside.stays || !shown(s) ? [] : [{ ...s, hostId: s.aside.sessionId }];
    const parent = parents.get(s.aside.sessionId);
    return parent ? [inParentsProject(s, parent)] : [];
  });
};

/**
 * A sidebar as it is held: in its parent's project (where the parent landed, which may not be where both started), so
 * every check of what is kept off and every record's project tag is the parent's, and switching that project off takes
 * the sidebar with it at once.
 */
function inParentsProject(aside: SessionView, parent: SessionView): SessionView {
  const project = projectOfSession(parent);
  return { ...aside, startedIn: parent.startedIn, landedIn: parent.landedIn, filing: { ...aside.filing, projectId: project } };
}

/** What a phone reads of what is held: no sidebar (a desk feature: "panes are never offered to a phone"). */
const phoneHeld = <T extends { aside?: unknown }>(sessions: readonly T[]): T[] => sessions.filter((s) => !s.aside);

/** The files a conversation names: attachments by id, pictures by file name. */
function filesOf(messages: readonly ChatMessage[]): { attachments: Attachment[]; images: string[] } {
  const attachments = new Map<string, Attachment>();
  const images = new Set<string>();
  for (const m of messages) {
    for (const a of m.attachments ?? []) attachments.set(a.id, a);
    for (const name of m.images ?? []) images.add(name);
  }
  return { attachments: [...attachments.values()], images: [...images] };
}

export class HeldConversations {
  private q: QueueState = EMPTY_QUEUE;
  private readonly loaded: Promise<void>;
  private readonly dirty = new Set<string>();
  /** One pass at a time; one asked for during one runs a settle time after it. */
  private readonly runner: Runner;
  private delivering: Promise<void> | null = null;
  private lastRunAt = 0;
  /** When each of the phone's records (the index, each list) was last written, in this run. */
  private readonly phoneAt = new Map<string, number>();
  /**
   * Asks to write the phone's records whatever their last write (quitting, going to sleep), counted; `phoneServed` is
   * the last ask a pass that started after it answered in full, and `passAsked` the asks the pass under way answers.
   */
  private phoneAsked = 0;
  private phoneServed = 0;
  private passAsked = 0;
  /** A phone record differs from what was sent and waits for its time. */
  private phoneOwed = new Set<string>();
  private problem: string | null = null;
  private usage: HeldUsage | null = null;
  private lastUploadAt: number | null = null;
  /** Conversations still to send when last counted (`sendOwed`). */
  private toSend = 0;
  private toSendToldAt = -Infinity;
  /** The service refused a head as a request it does not know (it predates the change feed): not tried again this run. */
  private headsRefused = false;
  private reconcileProjectPrefs = false;
  /** Raised by every change of what is kept off: an upload that began under an older one is read again (`sendOwed`). */
  private sharingChanges = 0;
  /** Progress of the pass under way that the queue file does not have yet (`progress`), and when the file was last written or the pass began. */
  private unsaved = false;
  private savedAt = -Infinity;
  private readonly unsubscribe: (() => void)[];

  constructor(private readonly deps: HeldDeps) {
    this.runner = new Runner({
      name: 'held-conversations',
      failure: 'could not hold conversations on Kestrel Connect',
      pass: async () => {
        // A pass's progress is first written `PROGRESS_SAVE_MS` into it, not at its first record.
        this.savedAt = this.now();
        try {
          await this.pass();
        } finally {
          this.lastRunAt = this.now();
          if (this.unsaved) await this.save();
        }
      },
      onError: (error) => this.failed(error),
      againAfter: () => this.settleMs(),
      registry: deps.registry ?? null,
      timers: { ...(deps.timers ?? realTimers), now: () => this.now() },
    });
    this.loaded = deps.queue.read().then(async (q) => {
      this.q = q;
      for (const id of q.dirty) this.dirty.add(id);
      // Held under an older redaction: every held conversation is read again once, and that is written down with the new
      // version in one write, so a restart before the pass still owes it. Only a chunk that differs is sent.
      if ((q.redaction ?? 0) < HELD_REDACTION) {
        for (const id of Object.keys(q.held)) this.dirty.add(id);
        this.q = { ...this.q, redaction: HELD_REDACTION };
        await this.save();
      }
    });
    this.unsubscribe = [
      // Cheap on purpose: these run as the workspace broadcasts and as an agent streams.
      deps.source.onChange(() => this.schedule(this.deps.settleMs ?? this.runner.promptly(SETTLE_MS))),
      deps.source.onLive((sessionId) => {
        this.dirty.add(sessionId);
        this.unsaved = true;
        this.schedule(Math.max(this.lastRunAt + this.streamMs() - this.now(), this.settleMs()));
      }),
      // A new measurement changes only the index; the pass sends it when it differs.
      deps.source.onContext(() => this.schedule(this.settleMs())),
      // A list changed: the pass sends its record when what it holds differs.
      deps.source.lists.onChange(() => this.schedule(this.settleMs())),
    ];
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private settleMs(): number {
    return this.deps.settleMs ?? SETTLE_MS;
  }

  private streamMs(): number {
    return this.deps.streamMs ?? STREAM_MS;
  }

  /**
   * Whether the phone's record `kind`, which differs from what was sent, may be written now. When not, it is owed and a
   * pass comes back when its time is up (a retry's timer: nothing waits on it as owed work).
   */
  private phoneDue(kind: string): boolean {
    const wait = this.passAsked > this.phoneServed ? 0 : (this.phoneAt.get(kind) ?? -Infinity) + (this.deps.phoneMs ?? 0) - this.now();
    if (wait <= 0) return true;
    this.phoneOwed.add(kind);
    this.runner.later(wait, undefined, { retry: true });
    return false;
  }

  private phoneWritten(kind: string): void {
    this.phoneAt.set(kind, this.now());
    this.phoneOwed.delete(kind);
  }

  /**
   * The app is quitting or the computer is going to sleep: the phone's records that wait for their time are written now,
   * and so is a change still settling before its pass (which may change them), waited for at most `waitMs`, so the
   * phone's copy while this computer is away is the latest. With nothing owed and nothing settling, nothing is sent.
   */
  async flushPhone(waitMs = PHONE_FLUSH_MS): Promise<void> {
    if (this.phoneOwed.size === 0 && !this.runner.busy()) return;
    const ask = ++this.phoneAsked;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const late = new Promise<void>((resolve) => (timer = setTimeout(() => ((timedOut = true), resolve()), waitMs)));
    try {
      // A pass under way started before the ask and does not answer it: it ends, then one is run now that does. A pass
      // that cannot reach the service answers nothing; it is tried a few times within the wait, then left.
      for (let tries = 0; tries < FLUSH_TRIES && this.phoneServed < ask && !timedOut; tries++) {
        await Promise.race([this.runner.passEnded(), late]);
        if (this.phoneServed >= ask || timedOut) break;
        this.runner.later(0);
        this.runner.flush();
        await Promise.race([this.runner.passEnded(), late]);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  view(): ConnectHeld {
    return { ...this.deps.prefs(), problem: this.problem, usage: this.usage, lastUploadAt: this.lastUploadAt, toSend: this.toSend };
  }

  /** Runs a pass soon: the link came up, the key opened, a setting changed. */
  kick(delay = 0): void {
    this.schedule(delay);
  }

  /** A pass after `delay`; while one waits, the earlier time wins. */
  private schedule(delay: number): void {
    this.runner.later(delay);
  }

  /** One pass, one at a time; a pass asked for during one runs a settle time after it. */
  run(): Promise<void> {
    return this.runner.run();
  }

  /** Resolves when nothing is running or waiting to run (a retry after a failure does not count). */
  settled(): Promise<void> {
    return this.runner.settled();
  }

  /** Runs now what waits to settle. */
  flush(): void {
    this.runner.flush();
  }

  private failed(error: unknown): void {
    if (error instanceof ServiceRefusal && error.code === 'key-changed') {
      void this.deps.resync().then(
        () => this.schedule(0),
        (resync: unknown) => console.error(`[kestrel] could not read the account key again: ${message(resync)}`),
      );
      return;
    }
    this.problem = error instanceof ServiceRefusal ? error.message : `Kestrel Connect could not be reached to hold conversations; trying again. (${message(error)})`;
    this.deps.changed();
    // A full account waits for something to change; anything else is tried again.
    if (!(error instanceof ServiceRefusal && error.code === 'held-full')) this.runner.later(RETRY_MS, undefined, { retry: true });
  }

  /** The settings changed: what is now kept off, or no longer held, is deleted from the service. */
  async prefsChanged(before: HeldPrefs, after: HeldPrefs): Promise<void> {
    const newlyOff = after.keptOff.filter((p) => !before.keptOff.includes(p));
    const newlyOn = before.keptOff.filter((p) => !after.keptOff.includes(p));
    // Before anything waits: an upload under way now finishes under the old preferences and is owed again.
    if (newlyOff.length > 0 || newlyOn.length > 0) this.sharingChanges++;
    await this.loaded;
    this.q = { ...this.q, deleteProjects: [...new Set([...this.q.deleteProjects, ...newlyOff])] };
    if (before.attachments && !after.attachments) {
      const files = Object.values(this.q.held).flatMap((h) => h.files);
      const held = Object.fromEntries(Object.entries(this.q.held).map(([id, h]) => [id, { ...h, files: [] }]));
      this.q = { ...this.q, held, deleteRecords: [...new Set([...this.q.deleteRecords, ...files])] };
    }
    if (!before.attachments && after.attachments) for (const id of Object.keys(this.q.held)) this.dirty.add(id);
    // Dropped from `held` so a project switched back on is sent again in full.
    const held = Object.fromEntries(Object.entries(this.q.held).filter(([, h]) => !newlyOff.some((p) => h.project === this.projectTag(p))));
    // Their heads went from the service with the project's records: sent again with the rest.
    this.q = { ...this.q, held, heads: Object.fromEntries(Object.entries(this.q.heads).filter(([id]) => id in held)) };
    // A conversation of another project can hold a Factory Card of a run in one switched (a chained run): every held one
    // is read again, and only a chunk whose redaction changed is sent (docs/designs/factory-cards.md, section 4).
    if (newlyOff.length > 0 || newlyOn.length > 0) for (const id of Object.keys(held)) this.dirty.add(id);
    await this.save();
    this.kick();
  }

  private projectTag(projectId: string): string {
    const key = this.deps.key();
    const desk = this.deps.desk();
    return key && desk ? tagOf(key.idKey, `project|${desk.id}|${projectId}`) : '';
  }

  private async save(): Promise<void> {
    this.q = { ...this.q, dirty: [...this.dirty] };
    this.unsaved = false;
    this.savedAt = this.now();
    await this.deps.queue.write(this.q);
  }

  /**
   * What a pass got done is noted, and written at most every `PROGRESS_SAVE_MS` while the pass runs and once as it
   * ends: the queue is one file written whole, and a pass that wrote it after every record rewrote it several times
   * every few seconds while an agent streamed. What a crash loses of it is sent or deleted again, and both are safe to
   * repeat. What must not be lost (a message taken, a deletion newly owed) is written at once with `save`.
   */
  private async progress(): Promise<void> {
    this.unsaved = true;
    if (this.now() - this.savedAt >= PROGRESS_SAVE_MS) await this.save();
  }

  private async pass(): Promise<void> {
    // The asks to write the phone's records now made before this pass began are the ones it answers.
    this.passAsked = this.phoneAsked;
    await this.loaded;
    const api = this.deps.api();
    const key = this.deps.key();
    const desk = this.deps.desk();
    if (!api || !key || !desk) return;
    const tag = (label: string) => tagOf(key.idKey, label);
    const scope = `${desk.id}|${tag('scope')}`;
    if (this.q.scope !== scope) this.q = { ...EMPTY_QUEUE, scope, taken: this.q.taken, deliveries: this.q.deliveries, contexts: this.q.contexts, listHashes: {} };

    const state = await this.deps.source.state();
    const projectIds = [...state.projects, ...(state.archived.projects ?? [])].map(({ id }) => id);
    const prefs = this.deps.prefs(projectIds);
    if (this.reconcileProjectPrefs) {
      this.q = { ...this.q, deleteProjects: [...new Set([...this.q.deleteProjects, ...prefs.keptOff])] };
      this.reconcileProjectPrefs = false;
    }
    await this.deletions(api, desk.id, tag);
    // Projects first, so another computer lists a project before its sessions arrive.
    const source = this.deps.source;
    await this.deps.projects?.pass({
      api,
      key,
      keyFor: (generation) => this.deps.keyFor(generation),
      desk,
      projects: state.projects,
      keptOff: prefs.keptOff,
      repos: (id) => source.repos?.(id) ?? Promise.resolve([]),
      origins: (id) => source.origins?.(id) ?? Promise.resolve(new Map()),
      ...(source.projectMaterial ? { material: (id: string) => source.projectMaterial!(id) } : {}),
      ...(source.projectFile ? { fileBytes: (projectId: string, fileId: string) => source.projectFile!(projectId, fileId) } : {}),
      attachments: prefs.attachments,
      // Read again before each record and file: a switch saved during a long pass stops what it now forbids.
      prefsNow: () => this.deps.prefs(projectIds),
      // A project file's bytes go as an attachment does: this pass's write, its usage and its limits.
      put: (id, value, project, list) => this.put(api, key, id, value, null, project, list),
    });
    const keptOff = new Set(prefs.keptOff);
    const want = heldWanted(state, keptOff);
    const wanted = new Set(want.map((s) => s.id));
    // An archived session keeps only its head, marked archived, so every device lists it under Archived and can
    // restore it from there (account-sessions.md, "A session on another computer drawn as one here, as built").
    const archived = state.archived.sessions.filter((s) => !s.aside && !s.jobRun?.private && !keptOff.has(projectOfSession(s) ?? NO_PROJECT));
    const archivedIds = new Set(archived.map((s) => s.id));
    for (const id of Object.keys(this.q.held)) {
      if (wanted.has(id)) continue;
      // Deleted, archived, or kept off: its records go.
      await api.deleteRecords({ session: tag(`session|${desk.id}|${id}`) });
      const { [id]: _gone, ...rest } = this.q.held;
      const { [id]: _head, ...heads } = this.q.heads;
      this.q = { ...this.q, held: rest, heads };
      this.dirty.delete(id);
      await this.progress();
    }
    // A head held for an archived session that is now gone (deleted, or its project kept off): it goes too.
    for (const id of Object.keys(this.q.heads)) {
      if (wanted.has(id) || archivedIds.has(id) || id in this.q.held) continue;
      await api.deleteRecords({ session: tag(`session|${desk.id}|${id}`) });
      const { [id]: _head, ...heads } = this.q.heads;
      this.q = { ...this.q, heads };
      await this.progress();
    }
    await this.sendOwed(api, key, desk.id, tag);
    // Sending can take long (a large import): what follows is by the preferences as they are now.
    const nowOff = new Set(this.deps.prefs(projectIds).keptOff);
    const wantNow = want.filter((s) => !nowOff.has(projectOfSession(s) ?? NO_PROJECT));
    const archivedNow = archived.filter((s) => !nowOff.has(projectOfSession(s) ?? NO_PROJECT));
    // A head names another session (the one that started it, its workstream's) only when that session's head is published too.
    const published = new Set([...wantNow, ...archivedNow].map((s) => s.id));
    // A workstream's parts on other computers are published by those computers, so they are named as well.
    const elsewhere = (await this.deps.source.childrenElsewhere?.()) ?? new Set<string>();
    const entries = await this.entries(state, wantNow, published, elsewhere);
    // One archived along with another says which, when that one is published too, so a Restore of it from another device draws them back together.
    const withTop = (await this.deps.source.archivedWith?.()) ?? new Map<string, string>();
    // Out of sight with an archived group or project, whether or not it is archived itself too (workspace-derive.ts).
    const groupsOff = new Set((state.archived.groups ?? []).map((g) => g.id));
    const projectsOff = new Set((state.archived.projects ?? []).map((p) => p.id));
    const inContainer = new Set(archivedNow.filter((s) => (s.groupId != null && groupsOff.has(s.groupId)) || projectsOff.has(s.filing?.projectId ?? s.startedIn ?? '')).map((s) => s.id));
    const archivedHeads = (await this.entries(state, archivedNow, published, elsewhere)).sessions.map(({ contextNote: _note, marks: _marks, openCards: _cards, pendingInputIds: _inputs, lastReply: _reply, ...head }) => {
      const top = withTop.get(head.id);
      // Out of sight with its archived project or group only: said, so a field of the session never draws it back elsewhere.
      const withContainer = inContainer.has(head.id);
      return { ...head, context: null, messages: 0, chunks: 0, archived: true as const, ...(top && published.has(top) ? { archivedWith: top } : {}), ...(withContainer ? { archivedWithContainer: true as const } : {}) };
    });
    await this.uploadHeadsAndIndex(api, key, desk, [...entries.sessions, ...archivedHeads], entries, tag);
    await this.uploadLists(api, key, desk.id, state, wantNow, [...nowOff], tag);
    // Asked to write the phone's records now, and every one that was owed went.
    if (this.phoneOwed.size === 0) this.phoneServed = Math.max(this.phoneServed, this.passAsked);
    this.problem = null;
    this.deps.changed();
  }

  /** Whether a session's conversation is still to be sent: never held, changed since, or marked by a live change. */
  private owes(session: SessionView): boolean {
    const before = this.q.held[session.id];
    // Held before heads carried the model and mode: read once more for them (the chunks are sent only where they differ).
    const settingsKnown = before?.settings !== undefined || !this.deps.source.settings;
    // Upgrade only conversations that have a card to show, once, using the same filtering as their chunks.
    if (session.openCards && before?.openCards === undefined) return true;
    // Sent before a card's reference said its kind: sent once more, so another computer knows which cards wait.
    if (lacksCardKinds(session.openCards, before?.openCards)) return true;
    if (namesOthers(session.openCards) && (before?.cards ?? 0) < HELD_CARDS) return true;
    return !(before && before.stamp === activity(session) && !this.dirty.has(session.id) && settingsKnown);
  }

  /**
   * Every owed conversation, one at a time, in the one order (`sendOrder`): live sessions first, then
   * imported ones newest first (docs/designs/import.md, section 9a). What is next is chosen again after
   * each, from the state as it is then, so a live session's change during an import of many goes ahead
   * of the imported ones still owed. A live session changed again after it was sent in this pass goes
   * again once the streaming interval has passed, as it would between passes; an imported one is sent
   * once a pass.
   */
  private async sendOwed(api: HeldApi, key: ReadyKey, deskId: string, tag: (label: string) => string): Promise<void> {
    const sentAt = new Map<string, number>();
    const due = (s: SessionView): boolean => {
      const at = sentAt.get(s.id);
      return at === undefined || (!awaitsContinuing(s) && this.now() - at >= this.streamMs());
    };
    for (;;) {
      // The preferences are read again before each session: a switch saved during the pass holds from the next one.
      const state = await this.deps.source.state();
      const ids = [...state.projects, ...(state.archived.projects ?? [])].map(({ id }) => id);
      const keptOff = new Set(this.deps.prefs(ids).keptOff);
      const owed = heldWanted(state, keptOff).filter((s) => this.owes(s));
      this.noteToSend(owed.length);
      const session = owed.filter(due).sort(sendOrder)[0];
      if (!session) return;
      sentAt.set(session.id, this.now());
      const before = this.q.held[session.id];
      this.dirty.delete(session.id);
      const sharingAt = this.sharingChanges;
      let after: HeldSession;
      try {
        after = await this.uploadSession(api, key, deskId, session, before, tag);
      } catch (error) {
        // Kept off while it was sent: what went is deleted with the project's records; nothing of it is kept as held.
        if (error instanceof KeptOffNow) continue;
        // Not all of it went: it stays owed (its held entry still has the stamp, so nothing else would say so), and that
        // is written down. A change raised meanwhile marked it too; marking it again loses nothing.
        this.dirty.add(session.id);
        this.unsaved = true;
        throw error;
      }
      // Switched off while it was sent: what it sent goes, and is not kept as held (`prefsChanged` cleared the rest).
      if (after.files.length > 0 && !this.deps.prefs().attachments) {
        this.q = { ...this.q, deleteRecords: [...new Set([...this.q.deleteRecords, ...after.files])] };
        after = { ...after, files: [] };
        this.q = { ...this.q, held: { ...this.q.held, [session.id]: after } };
        if (this.sharingChanges !== sharingAt) this.dirty.add(session.id);
        // A deletion newly owed is never left to the next write.
        await this.save();
        continue;
      }
      this.q = { ...this.q, held: { ...this.q.held, [session.id]: after } };
      // What is kept off changed while it was read and sent (a chained run's project, under a lead still held): what went
      // may carry a card it may no longer, so it stays owed, written down with the progress, for the pass the change asked for.
      if (this.sharingChanges !== sharingAt) this.dirty.add(session.id);
      await this.progress();
    }
  }

  /** How many conversations are still to send, for Settings → Connections: windows hear of a new count at most once a second, and at the end of a pass. */
  private noteToSend(count: number): void {
    if (count === this.toSend) return;
    this.toSend = count;
    const now = this.now();
    if (now - this.toSendToldAt < TO_SEND_TOLD_MS) return;
    this.toSendToldAt = now;
    this.deps.changed();
  }

  private async deletions(api: HeldApi, deskId: string, tag: (label: string) => string): Promise<void> {
    for (const project of this.q.deleteProjects) {
      await api.deleteRecords({ project: tag(`project|${deskId}|${project}`) });
      this.q = { ...this.q, deleteProjects: this.q.deleteProjects.filter((p) => p !== project) };
      await this.progress();
    }
    for (const id of this.q.deleteRecords) {
      await api.deleteRecord(id).catch((error: unknown) => {
        if (!(error instanceof ServiceRefusal && error.status === 404)) throw error;
      });
      this.q = { ...this.q, deleteRecords: this.q.deleteRecords.filter((r) => r !== id) };
      await this.progress();
    }
  }

  private async put(api: HeldApi, key: ReadyKey, id: string, value: unknown, session: string | null, project: string | null, list: string | null = null): Promise<boolean> {
    try {
      const put = await api.putValue(id, { generation: key.generation, session, project, ...(list ? { list } : {}) }, key, value);
      if (!put.written) return true;
      this.usage = put.usage ?? this.usage;
      this.lastUploadAt = this.now();
      return true;
    } catch (error) {
      // One record too big is skipped (and said); anything else ends the pass.
      if (error instanceof ServiceRefusal && error.code === 'record-too-big') {
        this.problem = error.message;
        return false;
      }
      throw error;
    }
  }

  /** Throws `KeptOffNow` when the session's project is kept off as the preferences are now. */
  private stillHeld(session: SessionView): void {
    if (this.deps.prefs([projectOfSession(session) ?? NO_PROJECT]).keptOff.includes(projectOfSession(session) ?? NO_PROJECT)) throw new KeptOffNow();
  }

  /** The sessions held on Kestrel Connect (`shownOverConnect`, by the projects kept off now), archived ones included. */
  private async sharedIds(): Promise<Set<string>> {
    const state = await this.deps.source.state();
    const keptOff = (project: string | null) => this.deps.prefs([project ?? NO_PROJECT]).keptOff.includes(project ?? NO_PROJECT);
    const parentOf = parentsIn(state);
    return new Set([...state.sessions, ...state.archived.sessions].filter((s) => shownOverConnect(s, keptOff, parentOf)).map((s) => s.id));
  }

  /** Whether a run's cards stay at the desk, as the dispatcher's rule: its project kept off now, or the run not known here. */
  private async runKeptOff(runId: string): Promise<boolean> {
    const run = (await this.deps.source.runProject?.(runId).catch(() => null)) ?? null;
    if (!run) return true;
    const project = run.project ?? NO_PROJECT;
    return this.deps.prefs([project]).keptOff.includes(project);
  }

  private async uploadSession(api: HeldApi, key: ReadyKey, deskId: string, session: SessionView, before: HeldSession | undefined, tag: (label: string) => string): Promise<HeldSession> {
    const shown = ((await this.deps.source.messages(session.id)) ?? []).filter((message) => !localJobCard(message.suggestion));
    // A card about a run in a project kept off (a chained run can be, under an on lead) is sealed with nothing of its content.
    const shared = shown.some((m) => m.scope) ? await this.sharedIds() : new Set<string>();
    const messages = await withheldCardMessages(scopeReceiptsTravelling(withoutKeyedFollowups(shown), (id) => shared.has(id)), (runId) => this.runKeptOff(runId));
    const sessionTag = tag(`session|${deskId}|${session.id}`);
    const project = tag(`project|${deskId}|${projectOfSession(session) ?? NO_PROJECT}`);
    const moved = before !== undefined && before.project !== project;
    const chunks: string[] = [];
    for (let n = 0; n * CHUNK_MESSAGES < messages.length; n++) {
      const body = { v: 1, kind: 'chunk', sessionId: session.id, n, messages: messages.slice(n * CHUNK_MESSAGES, (n + 1) * CHUNK_MESSAGES) };
      const h = hash(JSON.stringify(body));
      chunks.push(h);
      if (!moved && before?.chunks[n] === h) continue;
      this.stillHeld(session);
      await this.put(api, key, tag(`chunk|${deskId}|${session.id}|${n}`), body, sessionTag, project);
    }
    for (let n = chunks.length; n < (before?.chunks.length ?? 0); n++) {
      await api.deleteRecord(tag(`chunk|${deskId}|${session.id}|${n}`)).catch(() => undefined);
    }
    const files = this.deps.prefs().attachments ? await this.uploadFiles(api, key, deskId, session, messages, moved ? [] : (before?.files ?? []), sessionTag, project, tag) : [];
    const dropped = (before?.files ?? []).filter((f) => !files.includes(f));
    for (const id of dropped) await api.deleteRecord(id).catch(() => undefined);
    const settings = this.deps.source.settings ? await this.deps.source.settings(session.id) : undefined;
    return { project, chunks, files, stamp: activity(session), count: messages.length, openCards: openCardsOf(messages) ?? null, cards: HELD_CARDS, ...(settings !== undefined ? { settings } : {}) };
  }

  /** Read an attachment published by another desk. Its upload settings govern which records exist. */
  async readAttachment(deskId: string, sessionId: string, attachmentId: string): Promise<{ type: string; bytes: Buffer } | null> {
    const api = this.deps.api();
    const key = this.deps.key();
    if (!api || !key) return null;
    const id = tagOf(key.idKey, attachmentLabel(deskId, sessionId, attachmentId));
    const session = tagOf(key.idKey, `session|${deskId}|${sessionId}`);
    try {
      const records = await api.readRecords([id]);
      if (!this.deps.api() || !this.deps.key()?.idKey.equals(key.idKey)) return null;
      const record = records.find((r) => r.id === id && r.session === session);
      if (!record?.body) return null;
      const value = openRecord(this.deps.keyFor(record.generation), record.body, 'record', id, record.generation) as Record<string, unknown> | null;
      if (value?.v !== 1 || value.kind !== 'attachment' || value.sessionId !== sessionId || value.id !== attachmentId || typeof value.data !== 'string') return null;
      if (value.data.length > 4 * Math.ceil(HELD_FILE_MAX_BYTES / 3)) return null;
      const bytes = Buffer.from(value.data, 'base64');
      if (bytes.length > HELD_FILE_MAX_BYTES || bytes.toString('base64') !== value.data) return null;
      return { type: sniffImage(bytes) ?? 'application/octet-stream', bytes };
    } catch {
      // An unavailable service or a record this account cannot open leaves the live route's failure in place.
      return null;
    }
  }

  private async uploadFiles(api: HeldApi, key: ReadyKey, deskId: string, session: SessionView, messages: readonly ChatMessage[], sent: readonly string[], sessionTag: string, project: string, tag: (label: string) => string): Promise<string[]> {
    const sessionId = session.id;
    const { attachments, images } = filesOf(messages);
    const out: string[] = [];
    // Read again before each file is sent: attachments switched off, or the project kept off, stops the rest.
    const mayGo = (): boolean => {
      this.stillHeld(session);
      return this.deps.prefs().attachments;
    };
    for (const a of attachments) {
      const id = tag(attachmentLabel(deskId, sessionId, a.id));
      if (sent.includes(id)) {
        out.push(id);
        continue;
      }
      const file = this.deps.source.attachment(sessionId, a.id);
      const data = file && (await readSmall(file.path));
      if (!file || !data) continue;
      if (!mayGo()) return out;
      if (await this.put(api, key, id, { v: 1, kind: 'attachment', sessionId, id: a.id, name: file.name, type: file.type, data: data.toString('base64') }, sessionTag, project)) out.push(id);
    }
    for (const name of images) {
      const id = tag(`media|${deskId}|${sessionId}|${name}`);
      if (sent.includes(id)) {
        out.push(id);
        continue;
      }
      const file = this.deps.source.media(sessionId, name);
      const data = file && (await readSmall(file.path));
      if (!file || !data) continue;
      if (!mayGo()) return out;
      if (await this.put(api, key, id, { v: 1, kind: 'media', sessionId, name, type: file.type, data: data.toString('base64') }, sessionTag, project)) out.push(id);
    }
    return out;
  }

  /** What is said of each held session, to the index and to its head alike, and the measurements carried. */
  private async entries(state: WorkspaceState, want: readonly SessionView[], published: ReadonlySet<string>, elsewhere: ReadonlySet<string>): Promise<HeldEntries> {
    const workstreams = [...state.workstreams, ...state.archivedWorkstreams];
    const projects = new Map(state.projects.map((p) => [p.id, p.name]));
    const everyLink = (await this.deps.source.everyLink?.()) ?? state.links;
    const contexts: Record<string, ContextUsage> = {};
    const repos = new Map<string, string[]>();
    for (const id of new Set(want.flatMap((s) => projectOfSession(s) ?? []))) repos.set(id, (await this.deps.source.repos?.(id)) ?? []);
    const sessions = want.map((s) => {
      const projectId = projectOfSession(s);
      const held = this.q.held[s.id];
      const count = held?.count ?? 0;
      const openCards = asOpenCards(held?.openCards, published);
      return { id: s.id, title: s.title, agent: s.agent, state: s.state, note: s.note, project: projectId ? { id: projectId, name: projects.get(projectId) ?? '' } : null, ...(s.hostId ? { hostId: s.hostId } : {}), ...(s.aside ? { aside: s.aside } : {}), ...(s.importedFrom ? { importedFrom: heldImportOf(s.importedFrom) } : {}), ...(s.jobRun ? { jobRun: s.jobRun } : {}), ...(s.ranBy ? { ranBy: s.ranBy } : {}), ...(s.review && s.worktreePath && !s.worktreeDiscarded ? { review: s.review } : {}), repos: projectId ? (repos.get(projectId) ?? []) : [], filing: s.filing.status, branch: s.branch, request: s.request, ...(s.stopped ? { stopped: true } : {}), ...(s.completedAt !== undefined ? { completedAt: s.completedAt } : {}), createdAt: s.createdAt, updatedAt: s.updatedAt, lastActivityAt: s.lastActivityAt ?? s.updatedAt, messages: count, chunks: Math.ceil(count / CHUNK_MESSAGES), ...marksOf(held),
        ...(s.purpose === 'onboarding' || s.purpose === 'onboarding-live' ? { guide: s.purpose } : {}),
        ...(s.purpose === 'scheduled-workspace' ? { scheduledWorkspace: true as const } : {}),
        ...(openCards ? { openCards } : {}),
        ...(s.pendingInputIds?.length ? { pendingInputIds: s.pendingInputIds } : {}),
        // From the session's row, not the queue's file, which holds no conversation text.
        ...(s.lastReply ? { lastReply: s.lastReply } : {}),
        ...(s.requestRef ? { requestRef: s.requestRef } : {}),
        ...(held?.settings ? { settings: held.settings } : {}), ...this.treeOf(s.id, state, everyLink, workstreams, published, elsewhere), ...this.contextOf(s, contexts) };
    });
    return { sessions, contexts };
  }

  /** How a session was started and the workstream it is in, for its head only (issue 83): what another computer draws its tree and workstream from. */
  private treeOf(sessionId: string, state: WorkspaceState, everyLink: readonly Link[], workstreams: WorkspaceState['workstreams'], published: ReadonlySet<string>, elsewhere: ReadonlySet<string>): { link?: object; hiddenParent?: string; workstream?: object } {
    const link = headLinkOf(sessionId, state.links, published);
    const workstream = headWorkstreamOf(sessionId, workstreams, published, elsewhere);
    const hiddenParent = link ? null : hiddenParentOf(sessionId, everyLink, published);
    return { ...(link ? { link } : hiddenParent ? { hiddenParent } : {}), ...(workstream ? { workstream } : {}) };
  }

  /**
   * The heads that changed and the index, in one call when there is more than one to write (`putValues`, the batch
   * route), so a busy pass is one request rather than one per session; a service without the batch route is written to
   * one record at a time, as before.
   */
  private async uploadHeadsAndIndex(api: HeldApi, key: ReadyKey, desk: { id: string; name: string }, sessions: HeldEntries['sessions'], entries: HeldEntries, tag: (label: string) => string): Promise<void> {
    const list = tag(HEADS_LIST);
    const heads = this.headsRefused ? [] : sessions.flatMap((session) => {
      const content = { v: 1, kind: headKindOf(session), machine: desk, session };
      const h = hash(JSON.stringify(content));
      const project = session.project?.id ?? NO_PROJECT;
      // Kept off since the heads were listed: not sent.
      if (this.q.heads[session.id] === h || this.deps.prefs([project]).keptOff.includes(project)) return [];
      return [{ session: session.id, h, id: tag(headLabel(session.id)), place: { generation: key.generation, session: tag(`session|${desk.id}|${session.id}`), project: tag(`project|${desk.id}|${project}`), list }, value: content }];
    });
    const index = this.indexContent(desk, entries);
    const indexOwed = index.h !== this.q.indexHash && this.phoneDue('index');
    const writes = [...heads, ...(indexOwed ? [{ id: tag(`index|${desk.id}`), place: { generation: key.generation, session: null, project: null }, value: { ...index.content, asOf: this.now() } }] : [])];
    const results = writes.length > 1 ? await api.putValues(writes, key) : null;
    if (!results) {
      await this.uploadHeads(api, key, desk, sessions, tag);
      await this.uploadIndex(api, key, desk, entries, tag);
      return;
    }
    let heldHeads = this.q.heads;
    let indexHash = this.q.indexHash;
    let refused = false;
    for (const write of writes) {
      const result = results.get(write.id);
      if (result instanceof ServiceRefusal) {
        // One record too big is skipped (and said), as a PUT of it alone; any other refusal is met as a PUT of it alone
        // would be (below), so a service that does not take listed heads is found out exactly as before.
        if (result.code === 'record-too-big') this.problem = result.message;
        else refused = true;
        continue;
      }
      if (result) this.lastUploadAt = this.now();
      const head = heads.find((h) => h.id === write.id);
      if (head) heldHeads = { ...heldHeads, [head.session]: head.h };
      else {
        indexHash = index.h;
        this.phoneWritten('index');
      }
    }
    this.q = { ...this.q, heads: heldHeads, indexHash, ...(indexHash === index.h ? { contexts: entries.contexts } : {}) };
    await this.progress();
    if (!refused) return;
    // What was refused is put one at a time (what went is skipped by its hash), and its refusal handled as there.
    await this.uploadHeads(api, key, desk, sessions, tag);
    await this.uploadIndex(api, key, desk, entries, tag);
  }

  /**
   * One sealed head per session, in the list every device of the account reads the change feed of
   * (account-sessions.md, section 5.2): written when what it says changed, so a change costs one small
   * record and the other devices hear of it at once. It carries the session's and the project's tags,
   * so it goes with them when the session is deleted or its project is kept off.
   */
  private async uploadHeads(api: HeldApi, key: ReadyKey, desk: { id: string; name: string }, sessions: HeldEntries['sessions'], tag: (label: string) => string): Promise<void> {
    // A service from before the change feed refuses a record with a list: heads wait for it, and the rest of the
    // pass (the index a phone reads) goes on as it did.
    if (this.headsRefused) return;
    const list = tag(HEADS_LIST);
    for (const session of sessions) {
      const content = { v: 1, kind: headKindOf(session), machine: desk, session };
      const h = hash(JSON.stringify(content));
      if (this.q.heads[session.id] === h) continue;
      // Kept off since the heads were listed: not sent.
      if (this.deps.prefs([session.project?.id ?? NO_PROJECT]).keptOff.includes(session.project?.id ?? NO_PROJECT)) continue;
      const project = tag(`project|${desk.id}|${session.project?.id ?? NO_PROJECT}`);
      let sent: boolean;
      try {
        sent = await this.put(api, key, tag(headLabel(session.id)), content, tag(`session|${desk.id}|${session.id}`), project, list);
      } catch (error) {
        if (!(error instanceof ServiceRefusal && error.status === 400)) throw error;
        this.headsRefused = true;
        console.error(`[kestrel] Kestrel Connect does not take session heads yet, so other computers will not list this one's sessions: ${message(error)}`);
        return;
      }
      if (!sent) continue;
      this.q = { ...this.q, heads: { ...this.q.heads, [session.id]: h } };
      await this.progress();
    }
  }

  /** The whole list in one record, which the iPhone app reads until it reads heads. */
  private indexContent(desk: { id: string; name: string }, { sessions }: HeldEntries): { content: object; h: string } {
    // The model and mode, the link and the workstream are for the other computers' heads only: the index a phone reads is as it was.
    const content = { v: 1, kind: 'index', desk, sessions: phoneHeld(sessions).map(({ settings: _settings, link: _link, hiddenParent: _hiddenParent, workstream: _workstream, marks: _marks, openCards: _cards, pendingInputIds: _inputs, lastReply: _reply, requestRef: _ref, ...entry }) => entry), deliveries: this.q.deliveries };
    return { content, h: hash(JSON.stringify(content)) };
  }

  private async uploadIndex(api: HeldApi, key: ReadyKey, desk: { id: string; name: string }, entries: HeldEntries, tag: (label: string) => string): Promise<void> {
    const { contexts } = entries;
    const { content, h } = this.indexContent(desk, entries);
    if (h === this.q.indexHash || !this.phoneDue('index')) return;
    await this.put(api, key, tag(`index|${desk.id}`), { ...content, asOf: this.now() }, null, null);
    this.phoneWritten('index');
    this.q = { ...this.q, indexHash: h, contexts };
    await this.progress();
  }

  /**
   * The Code reviews and Tickets lists as a phone reads them, for when this computer is away: one record each,
   * replaced when what it holds changes. Nothing of a project kept off, and no ticket pages (`heldLists`).
   */
  private async uploadLists(api: HeldApi, key: ReadyKey, deskId: string, state: WorkspaceState, want: readonly SessionView[], keptOff: readonly string[], tag: (label: string) => string): Promise<void> {
    const projectOf = new Map([...state.sessions, ...state.archived.sessions].map((s) => [s.id, projectOfSession(s) ?? NO_PROJECT]));
    const lists = this.deps.source.lists;
    const held = {
      ...heldLists(await lists.reviews(), lists.tickets(), keptOff, (id) => projectOf.get(id) ?? null),
      // Only the sessions the index holds: no kept-off project, no archived session, no sidebar.
      'pull-requests': heldPullRequests(await lists.pullRequests(), new Set(phoneHeld(want).map((s) => s.id))),
    };
    for (const kind of ['reviews', 'tickets', 'pull-requests'] as const) {
      const content = { v: 1, kind, desk: deskId, [kind === 'pull-requests' ? 'pullRequests' : kind]: held[kind] };
      const h = hash(JSON.stringify(content));
      if (h === this.q.listHashes[kind] || !this.phoneDue(kind)) continue;
      const sent = await this.put(api, key, tag(`${kind}|${deskId}`), { ...content, asOf: this.now() }, null, null);
      this.phoneWritten(kind);
      if (!sent) continue;
      this.q = { ...this.q, listHashes: { ...this.q.listHashes, [kind]: h } };
      await this.progress();
    }
  }

  /**
   * A session's context window for the index: what is known now, else the last measurement sent (the desk
   * restarted, and Codex and OpenCode cannot be asked until their next turn), else the words in its place.
   * Each one carried is noted in `kept`, which becomes what the queue file keeps.
   */
  private contextOf(session: SessionView, kept: Record<string, ContextUsage>): { context: ContextUsage | null; contextNote?: string } {
    const now = this.deps.source.context(session);
    const context = now.context ?? this.q.contexts[session.id] ?? null;
    if (context) {
      kept[session.id] = context;
      return { context };
    }
    return { context: null, contextNote: now.contextNote };
  }

  // ---- messages that waited for this computer ------------------------------------------------

  /** Takes the messages a phone left while this computer was away, each into its session once. */
  deliverWaiting(): Promise<void> {
    this.delivering ??= this.deliver()
      .catch((error: unknown) => console.error(`[kestrel] could not take waiting Kestrel Connect messages: ${message(error)}`))
      .finally(() => (this.delivering = null));
    return this.delivering;
  }

  private async deliver(): Promise<void> {
    await this.loaded;
    const api = this.deps.api();
    if (!api || !this.deps.key()) return;
    const inbox = await api.inbox();
    for (const waiting of inbox.messages) {
      if (!this.q.taken.includes(waiting.id)) {
        // Noted as taken before it is sent, so a crash between the two never sends it twice.
        this.q = { ...this.q, taken: [...this.q.taken, waiting.id].slice(-TAKEN_KEPT) };
        await this.save();
        const delivery = await this.deliverOne(waiting);
        this.q = { ...this.q, deliveries: [...this.q.deliveries, delivery].slice(-DELIVERIES_KEPT) };
        await this.save();
      }
      await api.deleteMessage(waiting.id).catch(() => undefined);
    }
    if (inbox.messages.length > 0) this.kick();
    // The service answers a page at a time: take the next once this one is done.
    if (inbox.more) await this.deliver();
  }

  private async deliverOne(waiting: { id: string; generation: number; body: string }): Promise<Delivery> {
    const at = this.now();
    try {
      const body = openRecord(this.deps.keyFor(waiting.generation), waiting.body, 'message', waiting.id, waiting.generation) as Record<string, unknown>;
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      const text = typeof body.text === 'string' ? body.text : '';
      const files = Array.isArray(body.attachments) ? body.attachments.flatMap((a: Record<string, unknown>) => (typeof a?.name === 'string' && typeof a.mediaType === 'string' && typeof a.data === 'string' ? [{ name: a.name, mediaType: a.mediaType, data: Buffer.from(a.data, 'base64') }] : [])) : [];
      const state = await this.deps.source.state();
      const session = state.sessions.find((s) => s.id === sessionId) ?? state.archived.sessions.find((s) => s.id === sessionId);
      if (!session) throw new Refused('That session is no longer in Kestrel.');
      // Left by a phone, which is never shown a sidebar.
      if (session.aside) throw new Refused(ASIDE_REFUSAL);
      const project = projectOfSession(session) ?? NO_PROJECT;
      if (this.deps.prefs([project]).keptOff.includes(project)) throw new Refused('That session is kept off Kestrel Connect.');
      if (!text.trim() && files.length === 0) throw new Refused('The message was empty.');
      await this.deps.source.reply(sessionId, text, files, `held-${createHash('sha256').update(waiting.id).digest('hex').slice(0, 32)}`);
      return { id: waiting.id, ok: true, at };
    } catch (error) {
      return { id: waiting.id, ok: false, reason: error instanceof Refused ? error.message : `The message could not be read on ${this.deps.here}.`, at };
    }
  }

  /** A returning device may have pending removals from before its upload queue was cleared. */
  reconcileSharing(): void {
    this.reconcileProjectPrefs = true;
  }

  async forget(): Promise<void> {
    await this.loaded;
    await this.runner.passEnded();
    await this.delivering;
    this.q = EMPTY_QUEUE;
    this.reconcileProjectPrefs = false;
    this.dirty.clear();
    this.usage = null;
    this.problem = null;
    this.lastUploadAt = null;
    this.toSend = 0;
    this.toSendToldAt = -Infinity;
    this.headsRefused = false;
    await this.save();
  }

  async close(): Promise<void> {
    for (const off of this.unsubscribe) off();
    await this.runner.close();
    await this.delivering;
    if (this.unsaved) await this.save();
  }
}

async function readSmall(path: string): Promise<Buffer | null> {
  try {
    if ((await stat(path)).size > HELD_FILE_MAX_BYTES) return null;
    return await readFile(path);
  } catch {
    return null;
  }
}
