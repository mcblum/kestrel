// This computer's side of the account's arrangement (docs/designs/account-sessions.md, 6.2 "as built";
// shared/arrangement.ts, shared/account-arrangement.ts). The workspace owns it, as it owns `seen`.
//
// - The book: every field of the arrangement this computer knows, each with its stamp, as last merged with the
//   account (`arrangement`, one setting through the `Persistence` facade). It is where the arrangement of a session
//   another computer runs lives here (its group, tags and the title set for it), and what the view draws such a
//   session by; this computer's own sessions and groups are in their tables, and the book says when each field of
//   them last changed. With no account it is never written.
// - This computer's arrangement now (`local`), read from the tables, the sidebar's orders in the window's stored
//   state, and the parts the runtime owns (colours, review requests dismissed), attached when it starts.
// - Taking the account's arrangement (`take`): one write of the tables, then the orders, colours and dismissals; a
//   window is pushed what changed. Not a change made here, so the sync does not stamp it again.
import type { Group } from './model.ts';
import type { Persistence } from './persistence/types.ts';
import { ORDER_FIELDS, type ArrangementPlan, type LocalArrangement, type SidebarOrders } from './shared/account-arrangement.ts';
import { asFields, keepFields, mergeFields, NO_FIELDS, sameStamped, stampSet, type FieldValue, type Fields } from './shared/arrangement.ts';
import { setArchived } from './shared/archive.ts';
import type { ColourSettings } from './shared/colours.ts';
import { sanitizeSidebar, type SidebarPrefs } from './shared/sidebar.ts';
import { readArchived, saveArchived } from './workspace-settings.ts';

/** Where the book is kept. */
export const ARRANGEMENT_KEY = 'arrangement';
const UI_STATE_KEY = 'ui-state';

/** A part of the arrangement the runtime owns: what it is now, taking the account's, and being told it changed here. */
export interface ArrangementPart<T> {
  current(): Promise<T>;
  take(next: T): Promise<void>;
  onChange(listener: () => void): () => void;
}

/** The sidebar's orders the account shares, out of the window's stored sidebar. */
export function ordersOf(sidebar: SidebarPrefs): SidebarOrders {
  const out: SidebarOrders = { order: sidebar.order };
  for (const key of ['projectOrder', 'tagOrder', 'workstreamOrder', 'menuOrder'] as const) if (sidebar[key]) out[key] = sidebar[key];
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

export class ArrangementStore {
  private colours: ArrangementPart<ColourSettings> | null = null;
  private dismissed: ArrangementPart<readonly string[]> | null = null;
  private readonly ownListeners = new Set<() => void>();
  private readonly orderListeners = new Set<(orders: SidebarOrders) => void>();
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
  attach(parts: { colours?: ArrangementPart<ColourSettings>; dismissed?: ArrangementPart<readonly string[]> }): void {
    for (const off of this.detach.splice(0)) off();
    this.colours = parts.colours ?? null;
    this.dismissed = parts.dismissed ?? null;
    for (const part of [this.colours, this.dismissed]) if (part) this.detach.push(part.onChange(() => this.ownChange()));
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
  async book(): Promise<Fields | null> {
    const raw = await this.db.getSetting(ARRANGEMENT_KEY);
    if (raw === null) return null;
    try {
      return asFields(JSON.parse(raw));
    } catch {
      return {};
    }
  }

  /** The book's writes, one at a time: a pass keeping what it worked out never interleaves with a field set here. */
  private bookWrites: Promise<unknown> = Promise.resolve();

  private writeBook(work: () => Promise<void>): Promise<void> {
    const next = this.bookWrites.then(work, work);
    this.bookWrites = next.catch(() => undefined);
    return next;
  }

  /**
   * Keeps the book; the view is drawn again when it changed, as another computer's sessions are drawn by it. `read`:
   * the book as the pass that worked `fields` out read it. What was set here since (`setElsewhere`, while the pass
   * was reading the account) is laid over `fields`, the later stamp winning, so a pass under way never erases it.
   */
  saveBook(fields: Fields, read?: Fields | null): Promise<void> {
    return this.writeBook(async () => {
      const raw = await this.db.getSetting(ARRANGEMENT_KEY);
      const latest = read === undefined || raw === null ? null : await this.book();
      const since = latest ? keepFields(latest, (key, stamped) => !sameStamped(read?.[key], stamped)) : NO_FIELDS;
      const json = JSON.stringify(Object.keys(since).length > 0 ? mergeFields([fields, since]) : fields);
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
    await this.writeBook(async () => {
      const book = (await this.book()) ?? {};
      const json = JSON.stringify(stampSet(book, values, this.clock()));
      await this.db.putSetting(ARRANGEMENT_KEY, json);
      this.changed();
    });
    this.ownChange();
  }

  /** The sidebar's orders the account shares, as this computer holds them (a phone draws its sidebar by them). */
  async orders(): Promise<SidebarOrders> {
    return ordersOf(sanitizeSidebar(uiState(await this.db.getSetting(UI_STATE_KEY)).sidebar));
  }

  /** This computer's arrangement now. */
  async local(): Promise<LocalArrangement> {
    const [groups, sessions, tags, archived, raw, colours, dismissed] = await Promise.all([this.db.listGroups(), this.db.listSessions(), this.db.listTags(), readArchived(this.db), this.db.getSetting(UI_STATE_KEY), this.colours?.current() ?? null, this.dismissed?.current() ?? null]);
    const tagsOf = new Map<string, string[]>();
    for (const { sessionId, tag } of tags) tagsOf.set(sessionId, [...(tagsOf.get(sessionId) ?? []), tag]);
    const archivedGroups = new Set(archived.groups);
    const state = uiState(raw);
    return {
      groups: groups.map((g) => ({ ...g, projectId: g.projectId ?? null, archived: archivedGroups.has(g.id) })),
      sessions: sessions.map((s) => ({ id: s.id, groupId: s.groupId, tags: tagsOf.get(s.id) ?? [], title: s.title, createdAt: s.createdAt })),
      orders: ordersOf(sanitizeSidebar(state.sidebar)),
      colours,
      dismissed,
    };
  }

  /** This computer takes the account's arrangement, as `arrangementPlan` worked it out. */
  async take(plan: ArrangementPlan): Promise<void> {
    if (plan.groups.put.length + plan.groups.remove.length + plan.sessions.length > 0) await this.takeTables(plan);
    if (plan.orders) await this.takeOrders(plan.orders);
    if (plan.colours && this.colours) await this.colours.take(plan.colours);
    if (plan.dismissed && this.dismissed) await this.dismissed.take(plan.dismissed);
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
      if (archived !== before) await saveArchived(tx, archived);
      const sessions = new Set((await tx.listSessions()).map((s) => s.id));
      for (const change of plan.sessions) {
        if (!sessions.has(change.id)) continue;
        if (change.groupId !== undefined) await tx.setSessionsGroup([change.id], change.groupId, now);
        if (change.tags) await tx.setTags(change.id, change.tags);
        if (change.title) await tx.updateSession(change.id, { title: change.title });
      }
    });
    this.changed();
  }

  /**
   * Changes the sidebar's orders here (a tag renamed or removed moves its place in the tag order: tag-actions.ts): stored
   * as a window's save would, every window pushed them, and a change of the arrangement made here.
   */
  async setOrders(change: (orders: SidebarOrders) => Partial<SidebarOrders>): Promise<void> {
    const before = await this.orders();
    const patch = change(before);
    if (Object.keys(patch).length === 0) return;
    await this.takeOrders({ ...before, ...patch });
    this.ownChange();
  }

  /** The window's stored sidebar with the account's orders; every window is pushed them. */
  private async takeOrders(orders: SidebarOrders): Promise<void> {
    const state = uiState(await this.db.getSetting(UI_STATE_KEY));
    const sidebar = sanitizeSidebar({ ...sanitizeSidebar(state.sidebar), ...orders });
    await this.db.putSetting(UI_STATE_KEY, JSON.stringify({ ...state, sidebar }));
    this.uiStateWritten();
    const taken = ordersOf(sidebar);
    for (const listener of this.orderListeners) listener(taken);
  }

  /**
   * The sidebar a window sends, with the account's orders kept unless the window says it changed them itself
   * (`ordersChanged`): a window that saves its width a moment after the account's orders arrived does not put its
   * older orders back.
   */
  async sidebarToStore(sent: SidebarPrefs, ordersChanged: boolean): Promise<SidebarPrefs> {
    if (ordersChanged) return sent;
    const raw = await this.db.getSetting(UI_STATE_KEY);
    if (raw === null) return sent;
    const stored = sanitizeSidebar(uiState(raw).sidebar);
    const kept: Record<string, unknown> = { ...sent };
    for (const key of [...(Object.keys(ORDER_FIELDS) as (keyof typeof ORDER_FIELDS)[]), 'sessionOrder' as const]) {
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
