// The replica: this computer's copy of what the account's other machines say about their sessions
// (docs/designs/account-sessions.md, section 9.1). It is local data behind `Persistence`, in tables of
// its own, written only by the sync (connect/link/replica-sync.ts) and read by `Workspace.state()` and
// by whoever opens a remote conversation. A batch is one transaction and one `changed()`.
//
// Nothing here is a session of this computer: these rows are never in `sessions`, so the runtime, the
// bring-up code and every adapter never see them.
import type { ChatMessage } from '@kestrel/agent-contract/core';
import type { Persistence } from './persistence/types.ts';
import type { AccountChunk, AccountHead, HeadRecord, Machine } from '@kestrel/agent-contract/computers';

const MACHINE = 'machine|';
const DETAIL = 'detail|';
const FEED = 'feed|heads';
/** How many sessions seen to go are remembered (`AccountReplica.gone`). */
const GONE_KEPT = 500;

/** What is kept of a machine: who it is. */
export type MachineCard = Machine;

/** Where the reading of the change feed stands: the number read up to, when, and for which key and device. */
export interface FeedMark {
  seq: number;
  at: number;
  scope: string;
  /** The machines whose heads were being read. One that joins later has heads from before this number. */
  members: string[];
}

/** One reading of the change feed, to be stored whole or not at all. */
export interface ReplicaBatch {
  /** The receiving device, used to break ties between independently seeded guides. */
  here?: string;
  heads: readonly HeadRecord[];
  /** Sessions whose heads were deleted. */
  gone: readonly string[];
  /** The account's other machines now: any other machine's rows are dropped. */
  members: readonly string[];
  /** The heads given are all there are. */
  whole: boolean;
  mark: FeedMark | null;
}

/** What is kept about a conversation's stored chunks: the head's stamp they were fetched at, and how many. */
export interface DetailMark {
  stamp: string;
  chunks: number;
  /** When this computer last read the conversation whole from the account (ms), shown as "as of" while its machine cannot be reached. */
  readAt?: number;
}

function parsed<T>(value: string): T | null {
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

/** The machine cards among the replica's records, by name. */
export function machineCards(records: readonly { key: string; value: string }[]): MachineCard[] {
  return records
    .filter((r) => r.key.startsWith(MACHINE))
    .flatMap((r) => parsed<MachineCard>(r.value) ?? [])
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Whether `head` is a sidebar that `other`, a newer sidebar of the same parent and key on the same computer, replaced:
 * that computer keeps one per parent and key (asides.ts), so the one it made later is the one there. Later by the order
 * it gave them (`AsideOf.order`, a count that never repeats), never by a clock; one without an order (made before
 * sidebars carried it) is older than one with. Two with none are both kept: neither is known to be the older.
 */
function supersededBy(head: AccountHead, other: AccountHead): boolean {
  if (!head.aside || !other.aside || head.id === other.id || head.runsOn !== other.runsOn) return false;
  if (head.aside.sessionId !== other.aside.sessionId || head.aside.key !== other.aside.key) return false;
  return (head.aside.order ?? 0) < (other.aside.order ?? 0);
}

export class AccountReplica {
  // Recheck a persisted replica on the first pass after upgrade. Later passes only need
  // reconciliation when a guide arrives, not for every unrelated update to the account.
  private checkedGuidesFor?: string;
  private readonly headListeners = new Set<(heads: readonly AccountHead[]) => void>();
  /**
   * Sessions this computer is starting on another computer whose head is still the one it made (`started`), and whose
   * start is not answered yet (`answered`). In memory: such a head outlasts a whole reading of the feed, which cannot
   * have that computer's head yet, and one whose start failed is taken back (`withdraw`). Once answered, or after a
   * restart, it is an ordinary head, replaced by that computer's and dropped by a whole reading without it, as before.
   */
  private readonly provisional = new Set<string>();
  /** Told when a start's provisional mark ends: made there (answered, or its own head arrived), or taken back. */
  private readonly madeListeners = new Set<(sessionId: string, made: boolean) => void>();
  /**
   * Sessions this computer saw go (replaced there, or deleted in the feed), newest last and at most `GONE_KEPT`: a head
   * made here from a late answer (`started`) never brings one back. In memory: after a restart a late answer is gone too.
   */
  private readonly gone = new Set<string>();
  /** Those waiting, per session, for its start to be made there or taken back (`made`). */
  private readonly waiting = new Map<string, ((made: boolean) => void)[]>();

  constructor(
    private readonly db: Persistence,
    private readonly changed: (unpinned?: boolean) => void,
    private readonly reconcileGuides?: (tx: Persistence, here: string, heads: readonly AccountHead[]) => Promise<'removed' | 'unpinned' | undefined>,
  ) {}

  /** Told of the heads a reading of the change feed wrote or changed, once it is stored (a worker node's mirror fetches their projects, project-clone/mirror.ts). Returns the undo. */
  onHeads(listener: (heads: readonly AccountHead[]) => void): () => void {
    this.headListeners.add(listener);
    return () => void this.headListeners.delete(listener);
  }

  /** The other machines this computer holds sessions of. */
  async machines(): Promise<MachineCard[]> {
    return machineCards(await this.db.listAccountRecords());
  }

  /** Every head held. */
  heads(): Promise<AccountHead[]> {
    return this.db.listAccountSessions();
  }

  async head(sessionId: string): Promise<AccountHead | null> {
    return (await this.db.listAccountSessions()).find((h) => h.id === sessionId) ?? null;
  }

  /** Where this computer's reading of the change feed stands, or null when it has not read it. */
  async feedMark(): Promise<FeedMark | null> {
    const record = (await this.db.listAccountRecords()).find((r) => r.key === FEED);
    return record ? parsed<FeedMark>(record.value) : null;
  }

  /**
   * Takes what was read of the change feed: heads written, sessions deleted, and where the feed now
   * stands. `whole` says the heads given are every head there is, so any other is dropped. Every
   * machine not in `members` (removed from the account) is dropped with its sessions. One transaction;
   * the workspace is told once, and only when something it draws differs. Answers whether anything did.
   */
  async apply(batch: ReplicaBatch): Promise<boolean> {
    let unpinned = false;
    let written: AccountHead[] = [];
    // The heads this write deleted, once it committed: a start among them was taken back with its head.
    let dropped: string[] = [];
    let staled: string[] = [];
    // The provisional marks this write clears, given back if it does not commit: the stored row is then still the one
    // made here, and a withdrawal must still find it its own.
    const cleared: string[] = [];
    const giveBack = () => {
      for (const id of cleared.splice(0)) this.provisional.add(id);
    };
    const differs = await this.db.transaction(async (tx) => {
     try {
      const [stored, records] = await Promise.all([tx.listAccountSessions(), tx.listAccountRecords()]);
      const before = new Map(stored.map((h) => [h.id, h]));
      const cards = new Map(machineCards(records).map((c) => [c.id, c]));
      const keep = new Set(batch.members);
      const puts: AccountHead[] = [];
      const given = new Set<string>();
      let any = false;

      for (const { machine, head } of batch.heads) {
        if (!keep.has(machine.id)) continue;
        const was = before.get(head.id);
        // A session belongs to the machine that first said it runs it: another machine never takes it over.
        if (was && was.runsOn !== head.runsOn) continue;
        given.add(head.id);
        // That computer's own head is here: the one made for the start is an ordinary head from this write on, so a
        // withdrawal queued behind this transaction finds nothing of its own to take back.
        if (this.provisional.delete(head.id)) cleared.push(head.id);
        if (!was || JSON.stringify(was) !== JSON.stringify(head)) puts.push(head);
        const card = cards.get(machine.id);
        if (!card || card.name !== machine.name) {
          cards.set(machine.id, machine);
          await tx.putAccountRecord(MACHINE + machine.id, JSON.stringify(machine satisfies MachineCard));
          any = true;
        }
      }
      for (const card of cards.values()) {
        if (keep.has(card.id)) continue;
        await tx.deleteAccountRecord(MACHINE + card.id);
        any = true;
      }
      // A computer holds one sidebar per parent and key: of two here, only the newest is listed, whichever the feed or a
      // late answer brought first (an upload need not keep the order the sidebars were made in).
      const gone = new Set(batch.gone.filter((id) => before.has(id) && !given.has(id)));
      // A head this computer made for a start not answered yet is not dropped by a whole reading: that computer has not uploaded it yet.
      for (const was of stored) if (!keep.has(was.runsOn) || (batch.whole && !given.has(was.id) && !this.provisional.has(was.id))) gone.add(was.id);
      // Only what stays counts as newer: a head this write drops replaces nothing.
      const asides = [...stored.filter((h) => h.aside && !given.has(h.id) && !gone.has(h.id)), ...batch.heads.map((h) => h.head).filter((h) => h.aside && given.has(h.id))];
      const stale = new Set(asides.filter((h) => asides.some((other) => supersededBy(h, other))).map((h) => h.id));
      if (stale.size > 0) puts.splice(0, puts.length, ...puts.filter((h) => !stale.has(h.id)));
      staled = [...stale];
      for (const id of stale) if (before.has(id)) gone.add(id);

      if (puts.length > 0) await tx.putAccountSessions(puts);
      written = puts;
      if (gone.size > 0) {
        await tx.deleteAccountSessions([...gone]);
        for (const id of gone) await tx.deleteAccountRecord(DETAIL + id);
      }
      dropped = [...gone];
      const checkGuides = (batch.here !== this.checkedGuidesFor && stored.some(h => h.guide)) ||
        puts.some(h => h.guide && !before.get(h.id)?.guide);
      if (checkGuides && this.reconcileGuides && batch.here) {
        const result = await this.reconcileGuides(tx, batch.here, await tx.listAccountSessions());
        if (result) any = true;
        unpinned = result === 'unpinned';
      }
      if (batch.mark) await tx.putAccountRecord(FEED, JSON.stringify(batch.mark));
      return any || puts.length + gone.size > 0;
     } catch (error) {
      // Before the transaction ends, so a write waiting its turn behind this one sees the marks as they were.
      giveBack();
      throw error;
     }
    }).catch((error: unknown) => {
      // The commit itself failed.
      giveBack();
      throw error;
    });
    this.checkedGuidesFor = batch.here;
    // That computer's own head replaced the one made here: it is an ordinary head from now on. Only a head this write
    // took (its machine a member, and the one that runs the session) says so: one it passed over makes nothing.
    const made = [...cleared];
    // A head made for a start that this write deleted (the id gone, its computer out of the account, signed out): the
    // start is taken back with it, so nothing waits on a session that is no longer listed.
    // Deleted in the feed: a late answer does not list it again.
    const given = new Set(batch.heads.map((h) => h.head.id));
    this.remember([...batch.gone.filter((id) => !given.has(id)), ...staled]);
    const gone = dropped.filter((id) => this.provisional.delete(id));
    if (differs) this.changed(unpinned);
    if (written.length > 0) for (const listener of this.headListeners) listener(written);
    this.settle(made, true);
    this.settle(gone, false);
    return differs;
  }

  /**
   * A session this computer is starting on another computer (remote-start.ts): its head as made here, from the
   * moment Enter is pressed under the id this computer made (Matt, 2026-11-28, Option A), and again as the start's
   * answer says, until that computer's own head arrives through the feed and replaces it. Never over a head that
   * computer uploaded.
   */
  async started(machine: MachineCard, head: AccountHead): Promise<void> {
    const differs = await this.db.transaction(async (tx) => {
      if (this.gone.has(head.id)) return false;
      const [stored, records] = await Promise.all([tx.listAccountSessions(), tx.listAccountRecords()]);
      // A late answer for a sidebar a newer one of the same parent and key has replaced there: not listed again.
      if (stored.some((other) => supersededBy(head, other))) return false;
      const held = stored.find((h) => h.id === head.id);
      if (held && !this.provisional.has(head.id)) return false;
      if (held && JSON.stringify(held) === JSON.stringify(head)) return false;
      if (!machineCards(records).some((c) => c.id === machine.id)) await tx.putAccountRecord(MACHINE + machine.id, JSON.stringify({ id: machine.id, name: machine.name } satisfies MachineCard));
      await tx.putAccountSessions([head]);
      this.provisional.add(head.id);
      return true;
    });
    if (differs) this.changed();
  }

  /**
   * A start that was refused, or not answered: the head made for it here is taken back, so a failed start never leaves
   * a session listed. A head that computer uploaded meanwhile (the start did happen) stays.
   */
  async withdraw(sessionId: string): Promise<void> {
    // Decided inside the write, in turn with the feed's own (`apply`): a head that computer uploaded while this waited stays.
    let released = false;
    try {
      const taken = await this.db.transaction(async (tx) => {
        if (!this.provisional.delete(sessionId)) return false;
        released = true;
        await tx.deleteAccountSessions([sessionId]);
        await tx.deleteAccountRecord(DETAIL + sessionId);
        return true;
      });
      if (taken) this.changed();
    } finally {
      // Taken back: whatever waited on it asks nothing.
      if (released) this.settle([sessionId], false);
    }
  }

  /**
   * Heads the computer that runs them said it replaced (a sidebar made again with another agent, asides.ts): dropped here
   * at once, with their kept conversation. A head of one it had published goes from the feed as well; this covers one
   * that never reached the feed, which no reading would take away.
   */
  async replaced(machine: string, sessionIds: readonly string[]): Promise<void> {
    if (sessionIds.length === 0) return;
    const taken = await this.db.transaction(async (tx) => {
      const gone = (await tx.listAccountSessions()).filter((h) => h.runsOn === machine && sessionIds.includes(h.id)).map((h) => h.id);
      if (gone.length === 0) return false;
      await tx.deleteAccountSessions(gone);
      for (const id of gone) await tx.deleteAccountRecord(DETAIL + id);
      for (const id of gone) this.provisional.delete(id);
      return true;
    });
    // Remembered whether or not it was listed here yet: its answer may still be on its way.
    this.remember(sessionIds);
    if (taken) this.changed();
  }

  /** Sessions seen to go, so a late answer does not list one again (`gone`). */
  private remember(ids: readonly string[]): void {
    for (const id of ids) {
      this.gone.delete(id);
      this.gone.add(id);
    }
    for (const id of this.gone) {
      if (this.gone.size <= GONE_KEPT) break;
      this.gone.delete(id);
    }
  }

  /** The start was answered: the head made for it is an ordinary head from now on (see `provisional`). */
  answered(sessionId: string): void {
    if (this.provisional.delete(sessionId)) this.settle([sessionId], true);
  }

  /**
   * The one rule for "still being made there": the head held for `sessionId` is one this computer made for a start
   * not answered yet. While it is, nothing is asked of that computer about the session (issue 126): it has not made
   * it, and would answer that it does not exist.
   */
  isProvisional(sessionId: string): boolean {
    return this.provisional.has(sessionId);
  }

  /**
   * Resolves once `sessionId` is no longer being made there (`isProvisional`): true when it was made (the start was
   * answered, or that computer's own head arrived), false when the start was taken back. At once for any other session.
   */
  made(sessionId: string): Promise<boolean> {
    if (!this.provisional.has(sessionId)) return Promise.resolve(true);
    return new Promise((resolve) => this.waiting.set(sessionId, [...(this.waiting.get(sessionId) ?? []), resolve]));
  }

  /** Told when a start's provisional mark ends, as `made` resolves. Returns the undo. */
  onMade(listener: (sessionId: string, made: boolean) => void): () => void {
    this.madeListeners.add(listener);
    return () => void this.madeListeners.delete(listener);
  }

  private settle(sessionIds: readonly string[], made: boolean): void {
    for (const id of sessionIds) {
      const waiters = this.waiting.get(id) ?? [];
      this.waiting.delete(id);
      for (const resolve of waiters) resolve(made);
      for (const listener of this.madeListeners) listener(id, made);
    }
  }

  /** Signed out: nothing of the account stays. */
  async clear(): Promise<void> {
    await this.apply({ heads: [], gone: [], members: [], whole: true, mark: null });
    await this.db.deleteAccountRecord(FEED);
  }

  async detailMark(sessionId: string): Promise<DetailMark | null> {
    const record = (await this.db.listAccountRecords()).find((r) => r.key === DETAIL + sessionId);
    return record ? parsed<DetailMark>(record.value) : null;
  }

  /** Every conversation's detail mark, by session id: one read, for deciding which are behind. */
  async detailMarks(): Promise<Map<string, DetailMark>> {
    const marks = new Map<string, DetailMark>();
    for (const r of await this.db.listAccountRecords()) {
      const mark = r.key.startsWith(DETAIL) ? parsed<DetailMark>(r.value) : null;
      if (mark) marks.set(r.key.slice(DETAIL.length), mark);
    }
    return marks;
  }

  /**
   * Stores chunks fetched for a conversation that has `total` of them at the head's `stamp`; chunks
   * past the end are dropped. An empty stamp says the read was not whole: every chunk is read again next time. Nothing is kept for a session the replica has no head of.
   */
  async putChunks(sessionId: string, chunks: readonly AccountChunk[], total: number, stamp: string, at?: number): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (!(await tx.listAccountSessions()).some((h) => h.id === sessionId)) return;
      const before = (await tx.listAccountRecords()).find((r) => r.key === DETAIL + sessionId);
      const readAt = stamp && at !== undefined ? at : (before && parsed<DetailMark>(before.value)?.readAt);
      await tx.putAccountDetails(sessionId, chunks);
      await tx.deleteAccountDetails(sessionId, total);
      await tx.putAccountRecord(DETAIL + sessionId, JSON.stringify({ stamp, chunks: stamp ? total : 0, ...(readAt !== undefined ? { readAt } : {}) } satisfies DetailMark));
    });
  }

  /** The kept copy was found current against the account's feed at `at`: that is when it was last read. */
  async markRead(sessionId: string, at: number): Promise<void> {
    const mark = await this.detailMark(sessionId);
    if (!mark?.stamp || (mark.readAt ?? 0) >= at) return;
    await this.db.putAccountRecord(DETAIL + sessionId, JSON.stringify({ ...mark, readAt: at } satisfies DetailMark));
  }

  /** The stored messages of chunks `from` up to `to` (all of them by default), in order. */
  async messages(sessionId: string, from = 0, to = Number.MAX_SAFE_INTEGER): Promise<ChatMessage[]> {
    return (await this.db.listAccountDetails(sessionId, from, to)).flatMap((c) => c.messages);
  }
}
