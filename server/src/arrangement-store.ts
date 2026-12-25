// This computer's side of the account's arrangement (docs/designs/account-sessions.md, 6.2 "as built";
// shared/arrangement.ts, shared/account-arrangement.ts). The workspace owns it, as it owns `seen`.
//
// - The book: every field of the arrangement this computer knows, each with its stamp, as last merged with the
//   account (`arrangement`, one setting through the `Persistence` facade). It is where the arrangement of a session
//   another computer runs lives here (its group, tags and the title set for it), and what the view draws such a
//   session by; this computer's own sessions and groups are in their tables, and the book says when each field of
//   them last changed. With no account it is never written.
// - This computer's arrangement now (`local`), read from the tables, the sidebar's orders in the window's stored
//   state, and the parts the runtime owns (colours, review requests dismissed, posts hidden from Feed), attached when it starts.
// - Taking the account's arrangement (`take`): one write of the tables, then the orders, colours and dismissals; a
//   window is pushed what changed. Not a change made here, so the sync does not stamp it again.
// - Archives (issue 123): a session's archive is the account's too, but carrying it out is the runtime's (its plan, each
//   archive script first, refused while one under it is working), so the runtime attaches the carrier
//   (`attachArchives`) and the sync asks it (`takeArchives`) inside its pass. Without one nothing is carried out and this
//   computer's archives are neither stamped nor taken. An archive refused is set back on the account by the sync and
//   told to whoever listens (`onArchiveRefused`).
import type { Group } from '@kestrel/agent-contract/core';
import type { Persistence } from './persistence/types.ts';
import { ORDER_FIELDS, type ArrangementPlan, type LocalArrangement, type SidebarOrders } from './shared/account-arrangement.ts';
import { asFields, keepFields, mergeFields, NO_FIELDS, sameStamped, stampSet, type FieldValue, type Fields } from '@kestrel/agent-contract/sidebar';
import { archivedWithOf, type ArchiveAction, type ArchiveRefusal } from '@kestrel/agent-contract/sidebar';
import { archivedInOwnRight, setArchived } from './shared/archive.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { SCRIPT_TIMEOUT_MS } from '@kestrel/setup';
import type { ColourSettings, HiddenPosts } from '@kestrel/navigation';
import type { HiddenChange } from './feed/feed-hidden.ts';
import { sanitizeSidebar, type SidebarPrefs } from '@kestrel/agent-contract/sidebar';
import { readArchived, saveArchived } from './workspace-settings.ts';
import { nameTakenBy } from './project-record.ts';

/** Where the book is kept. */
export const ARRANGEMENT_KEY = 'arrangement';
const UI_STATE_KEY = 'ui-state';

/** A part of the arrangement the runtime owns: what it is now, taking the account's, and being told it changed here. */
export interface ArrangementPart<T, Taken = T> {
  current(): Promise<T>;
  take(next: Taken): Promise<void>;
  onChange(listener: () => void): () => void;
}

/** The sidebar's orders the account shares, out of the window's stored sidebar. */
export function ordersOf(sidebar: SidebarPrefs): SidebarOrders {
  const out: SidebarOrders = { order: sidebar.order };
  for (const key of ['projectOrder', 'tagOrder', 'workstreamOrder', 'menuOrder'] as const) if (sidebar[key]) out[key] = sidebar[key];
  if (sidebar.menuHidden) out.menuHidden = sidebar.menuHidden;
  if (sidebar.sessionOrder) out.sessionOrder = sidebar.sessionOrder;
  return out;
}

/** The window's stored state, read whole; {} when there is none or it cannot be read. */
function uiState(raw: string | null): Record<string, unknown> {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** How this computer carries out the account's archives of its own sessions: the runtime's own archive and restore. */
export interface ArchiveCarrier {
  /**
   * Archives a session as the user's archive does (`SessionRuntime.archiveSession`: its plan, each archive script first,
   * never skipped). A refusal is thrown as `Refused`; a failing archive script is returned, as nobody is there to
   * choose to archive it anyway. `agreed`: the sessions the archive was agreed for; refused when its plan takes more.
   */
  archive(sessionId: string, agreed?: readonly string[]): Promise<{ reason: string } | null>;
  /** Restores a session as the workspace's restore does, with exactly what its archive took along. */
  restore(sessionId: string): Promise<void>;
}

/** An archive this computer could not carry out: the session, its title, and the reason, to be set back on the account. */
export interface ArchiveNotDone {
  id: string;
  title: string;
  reason: string;
  /** A restore that could not be written: not set back, kept as the account's to carry out on the next reading. */
  restore?: true;
}

/** Said when the archive failed for a reason that is not a refusal; the detail goes to the log only. */
export const ARCHIVE_FAILED = 'Kestrel could not archive it there.';
/** Why a restore is among what was not done; never shown: the restore stays the account's and is tried again. */
const RESTORE_FAILED = 'The restore could not be written.';

/**
 * How long the sync's pass waits for one archive the account asked for. Each archive script already ends after
 * `SCRIPT_TIMEOUT_MS.archive` (2 minutes, shared/project-scripts.ts), but a session with several under it runs one per
 * session, and the pass must never be held by them: past this it stops waiting and sets the field back. An archive that
 * finishes afterwards is this computer's own change, stamped by the next comparison as the later one.
 */
export const ARCHIVE_TAKE_LIMIT_MS = SCRIPT_TIMEOUT_MS.archive + 60_000;
export const ARCHIVE_TOO_SLOW = `Archiving it there took longer than ${Math.round(ARCHIVE_TAKE_LIMIT_MS / 60_000)} minutes, so it was not waited for. It shows as archived if it finishes.`;

/** A wait that can be called off; a test gives its own, so no real timer runs. */
export type ArchiveTimer = (ms: number) => { done: Promise<void>; cancel(): void };

const realTimer: ArchiveTimer = (ms) => {
  let handle: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<void>((resolve) => {
    handle = setTimeout(resolve, ms);
    handle.unref?.();
  });
  return { done, cancel: () => clearTimeout(handle) };
};

export class ArrangementStore {
  private colours: ArrangementPart<ColourSettings> | null = null;
  private dismissed: ArrangementPart<readonly string[]> | null = null;
  private feedHidden: ArrangementPart<HiddenPosts, HiddenChange> | null = null;
  private readonly ownListeners = new Set<() => void>();
  private readonly orderListeners = new Set<(orders: SidebarOrders) => void>();
  private archives: ArchiveCarrier | null = null;
  private archiveTimer: ArchiveTimer = realTimer;
  private readonly refusalListeners = new Set<(refusals: readonly ArchiveRefusal[]) => void>();
  private readonly detach: (() => void)[] = [];

  constructor(
    private readonly db: Persistence,
    /** The workspace's own: every window is told, and its view drawn again. */
    private readonly changed: () => void,
    private readonly clock: () => number,
    /** The window's stored state was written: whoever reads it is told. */
    private readonly uiStateWritten: () => void,
  ) {}

  /** The parts the runtime owns, once it has them. A change of either here is a change of the arrangement. */
  attach(parts: { colours?: ArrangementPart<ColourSettings>; dismissed?: ArrangementPart<readonly string[]>; feedHidden?: ArrangementPart<HiddenPosts, HiddenChange> }): void {
    for (const off of this.detach.splice(0)) off();
    this.colours = parts.colours ?? null;
    this.dismissed = parts.dismissed ?? null;
    this.feedHidden = parts.feedHidden ?? null;
    for (const part of [this.colours, this.dismissed, this.feedHidden]) if (part) this.detach.push(part.onChange(() => this.ownChange()));
  }

  /** The runtime's archive and restore, once it has them; null takes them away. `timer`: a test's own wait. */
  attachArchives(carrier: ArchiveCarrier | null, opts: { timer?: ArchiveTimer } = {}): void {
    this.archives = carrier;
    this.archiveTimer = opts.timer ?? realTimer;
  }

  /** Told each archive of this computer's sessions that the account asked for and that could not be done, once it is set back. Returns the undo. */
  onArchiveRefused(listener: (refusals: readonly ArchiveRefusal[]) => void): () => void {
    this.refusalListeners.add(listener);
    return () => void this.refusalListeners.delete(listener);
  }

  /** The sync set these refusals back on the account: whoever listens is told. */
  archiveRefused(refusals: readonly ArchiveRefusal[]): void {
    if (refusals.length === 0) return;
    for (const listener of this.refusalListeners) listener(refusals);
  }

  /**
   * Carries out the account's archives and restores of this computer's sessions, archives first, each only while it is
   * still needed (an archive above took a session along already). The archives not done, with the reason; null when no
   * carrier is attached, and nothing was done.
   */
  async takeArchives(actions: readonly ArchiveAction[]): Promise<ArchiveNotDone[] | null> {
    const carrier = this.archives;
    if (!carrier) return null;
    const notDone: ArchiveNotDone[] = [];
    for (const action of [...actions].sort((a, b) => Number(b.on) - Number(a.on))) {
      const [archived, sessions] = await Promise.all([readArchived(this.db), this.db.listSessions()]);
      const session = sessions.find((s) => s.id === action.id);
      if (!session) continue;
      if (action.on && archived.sessions.includes(action.id)) {
        // Archived already, by an archive above that took it along, and the account archives it in its own right too.
        await this.ownRight(action.id);
        continue;
      }
      if (archived.sessions.includes(action.id) === action.on) continue;
      if (!action.on) {
        // Not lost and not answered with an archive: the sync keeps the restore as the account's and tries again.
        const failed = await carrier.restore(action.id).then(
          () => false,
          (error: unknown) => {
            console.error(`[kestrel] could not restore a session the account restored: ${error instanceof Error ? error.message : String(error)}`);
            return true;
          },
        );
        if (failed) notDone.push({ id: action.id, title: session.title, reason: RESTORE_FAILED, restore: true });
        continue;
      }
      const archiving = carrier.archive(action.id, action.agreed).then(
        (failure) => failure?.reason ?? null,
        (error: unknown) => {
          if (error instanceof Refused) return error.message;
          console.error(`[kestrel] could not archive a session the account archived: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
          return ARCHIVE_FAILED;
        },
      );
      // Bounded: the pass is never held by a slow script; past the limit it is a refusal, set back like any other.
      const limit = this.archiveTimer(ARCHIVE_TAKE_LIMIT_MS);
      const reason = await Promise.race([archiving, limit.done.then(() => ARCHIVE_TOO_SLOW)]);
      limit.cancel();
      if (reason !== null) notDone.push({ id: action.id, title: session.title, reason });
    }
    return notDone;
  }

  /** A session an archive above took along is archived in its own right from now (shared/archive.ts). */
  private async ownRight(sessionId: string): Promise<void> {
    const changed = await this.db.transaction(async (tx) => {
      const before = await readArchived(tx);
      const next = archivedInOwnRight(before, sessionId);
      if (next !== before) await saveArchived(tx, next);
      return next !== before;
    });
    if (changed) this.changed();
  }

  /** Told after a change of the arrangement made here that no table holds: another computer's session arranged, an order, a colour, a dismissal. Returns the undo. */
  onOwnChange(listener: () => void): () => void {
    this.ownListeners.add(listener);
    return () => void this.ownListeners.delete(listener);
  }

  /** Told when the account's orders were taken here, so a window holds them. Returns the undo. */
  onOrders(listener: (orders: SidebarOrders) => void): () => void {
    this.orderListeners.add(listener);
    return () => void this.orderListeners.delete(listener);
  }

  private ownChange(): void {
    for (const listener of this.ownListeners) listener();
  }

  /** The book; null when this computer never knew the account's arrangement. */
  async book(source = this.db): Promise<Fields | null> {
    const raw = await source.getSetting(ARRANGEMENT_KEY);
    if (raw === null) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed === null ? null : asFields(parsed);
    } catch {
      return {};
    }
  }

  /** The book's writes, one at a time: a pass keeping what it worked out never interleaves with a field set here. */
  private bookWrites: Promise<unknown> = Promise.resolve();

  private writeBook<T>(work: () => Promise<T>): Promise<T> {
    const next = this.bookWrites.then(work, work);
    this.bookWrites = next.catch(() => undefined);
    return next;
  }

  /**
   * Keeps the book; the view is drawn again when it changed, as another computer's sessions are drawn by it. `read`:
   * the book as the pass that worked `fields` out read it. What was set here since (`setElsewhere`, while the pass
   * was reading the account) is laid over `fields`, the later stamp winning, so a pass under way never erases it.
   */
  saveBook(fields: Fields | null, read?: Fields | null): Promise<void> {
    return this.writeBook(async () => {
      const raw = await this.db.getSetting(ARRANGEMENT_KEY);
      const latest = read === undefined || raw === null ? null : await this.book();
      const since = latest ? keepFields(latest, (key, stamped) => !sameStamped(read?.[key], stamped)) : NO_FIELDS;
      const json = JSON.stringify(Object.keys(since).length > 0 ? mergeFields([fields ?? {}, since]) : fields);
      if (raw === json) return;
      await this.db.putSetting(ARRANGEMENT_KEY, json);
      this.changed();
    });
  }

  /**
   * Arranges a session another computer runs, here: these fields stamped now. Nothing is asked of that computer; it
   * takes them from the account when it next reads it. Only with an account (a book).
   */
  async setElsewhere(values: Readonly<Record<string, FieldValue>>): Promise<void> {
    await this.fieldTransaction(async (_tx, _book, fields) => { Object.assign(fields, values); });
  }

  /** Commit account fields and associated local writes together, serialized with account sync. */
  async fieldTransaction<T>(work: (tx: Persistence, book: Fields, fields: Record<string, FieldValue>, at: number) => Promise<T>): Promise<T> {
    const fields: Record<string, FieldValue> = {};
    const result = await this.writeBook(() => this.db.transaction(async (tx) => {
      const book = (await this.book(tx)) ?? {};
      const at = this.clock();
      const result = await work(tx, book, fields, at);
      if (Object.keys(fields).length) await tx.putSetting(ARRANGEMENT_KEY, JSON.stringify(stampSet(book, fields, at)));
      return result;
    }));
    if (Object.keys(fields).length) {
      this.changed();
      this.ownChange();
    }
    return result;
  }

  /** The sidebar's orders the account shares, as this computer holds them (a phone draws its sidebar by them). */
  async orders(): Promise<SidebarOrders> {
    return ordersOf(sanitizeSidebar(uiState(await this.db.getSetting(UI_STATE_KEY)).sidebar));
  }

  /** This computer's arrangement now. */
  async local(): Promise<LocalArrangement> {
    const [groups, sessions, tags, archived, raw, colours, dismissed, feedHidden, workstreams, projects] = await Promise.all([this.db.listGroups(), this.db.listSessions(), this.db.listTags(), readArchived(this.db), this.db.getSetting(UI_STATE_KEY), this.colours?.current() ?? null, this.dismissed?.current() ?? null, this.feedHidden?.current() ?? null, this.db.listWorkstreams(), this.db.listProjects()]);
    const tagsOf = new Map<string, string[]>();
    for (const { sessionId, tag } of tags) tagsOf.set(sessionId, [...(tagsOf.get(sessionId) ?? []), tag]);
    const archivedGroups = new Set(archived.groups);
    const archivedProjects = new Set(archived.projects);
    const archivedSessions = new Set(archived.sessions);
    const archivedWith = archivedWithOf(archived.along);
    const state = uiState(raw);
    return {
      groups: groups.map((g) => ({ ...g, projectId: g.projectId ?? null, archived: archivedGroups.has(g.id) })),
      sessions: sessions.map((s) => {
        const top = archivedSessions.has(s.id) ? archivedWith.get(s.id) : undefined;
        return { id: s.id, ...(s.markedComplete ? { markedComplete: true } : {}), groupId: s.groupId, tags: tagsOf.get(s.id) ?? [], title: s.title, createdAt: s.createdAt, archived: archivedSessions.has(s.id), ...(top ? { archivedWith: top } : {}) };
      }),
      takesArchives: this.archives !== null,
      projects: projects.map((p) => ({ id: p.id, name: p.name, archived: archivedProjects.has(p.id) })),
      orders: ordersOf(sanitizeSidebar(state.sidebar)),
      colours,
      dismissed,
      feedHidden,
      workstreams: workstreams.map((w) => ({ id: w.id, name: w.name, objective: w.objective, createdAt: w.createdAt, archived: w.archivedAt != null, sessionIds: w.sessionIds })),
    };
  }

  /** This computer takes the account's arrangement, as `arrangementPlan` worked it out. */
  async take(plan: ArrangementPlan): Promise<void> {
    if (plan.groups.put.length + plan.groups.remove.length + plan.sessions.length + (plan.workstreams?.length ?? 0) + (plan.projects?.length ?? 0) > 0) await this.takeTables(plan);
    if (plan.orders) await this.takeOrders(plan.orders);
    if (plan.colours && this.colours) await this.colours.take(plan.colours);
    if (plan.dismissed && this.dismissed) await this.dismissed.take(plan.dismissed);
    if (plan.feedHidden && this.feedHidden) await this.feedHidden.take(plan.feedHidden);
  }

  private async takeTables(plan: ArrangementPlan): Promise<void> {
    const now = this.clock();
    await this.db.transaction(async (tx) => {
      const groups = new Map((await tx.listGroups()).map((g) => [g.id, g]));
      let archived = await readArchived(tx);
      const before = archived;
      for (const g of plan.groups.put) {
        const here = groups.get(g.id);
        if (!here) {
          const group: Group = { id: g.id, name: g.name, auto: g.auto, createdAt: g.createdAt, projectId: g.projectId };
          await tx.insertGroup(group);
        } else {
          if (here.name !== g.name) await tx.renameGroup(g.id, g.name);
          if ((here.projectId ?? null) !== g.projectId) await tx.setGroupProject(g.id, g.projectId);
        }
        archived = setArchived(archived, 'group', g.id, g.archived);
      }
      for (const id of plan.groups.remove) {
        await tx.deleteGroup(id);
        archived = setArchived(archived, 'group', id, false);
      }
      // A project renamed or archived on another computer of the account. A name another project here has already is
      // left as it is (two projects of one name would be told apart by nothing); the next rename anywhere is taken.
      const projects = plan.projects?.length ? await tx.listProjects() : [];
      for (const change of plan.projects ?? []) {
        const here = projects.find((p) => p.id === change.id);
        if (!here) continue;
        if (change.name && !nameTakenBy(projects, change.name, change.id)) await tx.renameProject(change.id, change.name);
        if (change.archived !== undefined) archived = setArchived(archived, 'project', change.id, change.archived);
      }
      if (archived !== before) await saveArchived(tx, archived);
      const sessions = new Set((await tx.listSessions()).map((s) => s.id));
      for (const change of plan.sessions) {
        if (!sessions.has(change.id)) continue;
        if (change.groupId !== undefined) await tx.setSessionsGroup([change.id], change.groupId, now);
        if (change.tags) await tx.setTags(change.id, change.tags);
        if (change.markedComplete !== undefined) await tx.updateSession(change.id, { markedComplete: change.markedComplete });
        if (change.title) await tx.updateSession(change.id, { title: change.title });
      }
      // A workstream's view, as another computer of the account set it (its name, objective, archive). Archiving it there
      // was checked there against the sessions as drawn (`archiveRefusal`); it archives the grouping only, as here.
      for (const change of plan.workstreams ?? []) {
        await tx.updateWorkstream(change.id, {
          ...(change.name !== undefined ? { name: change.name } : {}),
          ...(change.objective !== undefined ? { objective: change.objective } : {}),
          ...(change.archived !== undefined ? { archivedAt: change.archived ? now : null } : {}),
        });
      }
    });
    this.changed();
  }

  /**
   * Changes the sidebar's orders here (a tag renamed or removed moves its place in the tag order: tag-actions.ts): stored
   * as a window's save would, every window pushed them, and a change of the arrangement made here.
   */
  async setOrders(change: (orders: SidebarOrders) => Partial<SidebarOrders>): Promise<void> {
    const taken = await this.saveOrders((sidebar) => {
      const patch = change(ordersOf(sidebar));
      return Object.keys(patch).length ? patch : null;
    });
    if (taken) this.ownChange();
  }

  /** The window's stored sidebar with the account's orders; every window is pushed them. */
  private async takeOrders(orders: SidebarOrders): Promise<void> {
    await this.saveOrders(() => orders);
  }

  private async saveOrders(change: (sidebar: SidebarPrefs) => Partial<SidebarOrders> | null): Promise<boolean> {
    const taken = await this.db.transaction(async (tx) => {
      const state = uiState(await tx.getSetting(UI_STATE_KEY));
      const sidebar = sanitizeSidebar(state.sidebar);
      const patch = change(sidebar);
      if (!patch) return null;
      const next = sanitizeSidebar({ ...sidebar, ...patch });
      await tx.putSetting(UI_STATE_KEY, JSON.stringify({ ...state, sidebar: next }));
      return ordersOf(next);
    });
    if (!taken) return false;
    this.uiStateWritten();
    for (const listener of this.orderListeners) listener(taken);
    return true;
  }

  /**
   * The sidebar a window sends, with the account's orders kept unless the window says it changed them itself
   * (`ordersChanged`): a window that saves its width a moment after the account's orders arrived does not put its
   * older orders back.
   */
  async sidebarToStore(sent: SidebarPrefs, ordersChanged: boolean, db = this.db): Promise<SidebarPrefs> {
    const raw = await db.getSetting(UI_STATE_KEY);
    if (raw === null) return sent;
    const stored = sanitizeSidebar(uiState(raw).sidebar);
    const kept: Record<string, unknown> = { ...sent };
    const keys = ordersChanged ? ['menuHidden' as const] : [...(Object.keys(ORDER_FIELDS) as (keyof typeof ORDER_FIELDS)[]), 'sessionOrder' as const, 'menuHidden' as const];
    for (const key of keys) {
      if (stored[key] === undefined) delete kept[key];
      else kept[key] = stored[key];
    }
    return sanitizeSidebar(kept);
  }

  /** After the window stored its sidebar: when its orders changed, that is a change of the arrangement made here. */
  ordersStored(changed: boolean): void {
    if (changed) this.ownChange();
  }
}
