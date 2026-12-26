// What was seen across the account's computers, the desk's side (docs/designs/account-sessions.md, "What was
// seen, as built"; shared/account-seen.ts has the records and the merge). This computer holds one small sealed record
// per session it has marks of, in the list `seen`; it reads every other computer's into its `SeenStore`, which merges
// them for the windows.
//
// - Writing never blocks a mark: a mark only schedules a pass, which runs after `settleMs` (5 s), so a burst of marks
//   is one write, and a session's record is written at most once per `settleMs`. Only sessions whose marks differ from
//   what was last sent go (kept in the store across restarts). With the link down the pass does nothing, and the next
//   pass after it comes back sends what is owed.
// - The whole record of before (one per computer, `seen|<desk>`) is still read, from computers that write only it.
//   While any computer of the account does, this one writes its whole record too (flagged `split`, which those
//   computers ignore and this version's readers skip); and once, if it had one from before, it rewrites it flagged, so
//   no reader takes it for an older computer. When none is left, only the records per session are written.
// - Reading runs when the link comes up, when the service says `changed`, and when the account's devices change,
//   as the heads' reader does, and before each read of the heads, so a session arrives already seen.
// - Only a computer in the keyring this one accepted counts, and only under the record id its own id makes
//   (account-records.ts). Whose marks they are is what the record says inside: after the account key changed the
//   service names the computer that re-sealed it as its writer. Opening it at all proves the key.
// - Marks of a project kept off Kestrel Connect are never sent; a run may still be shared after its lead is gone.
import type { SessionView } from '@kestrel/agent-contract/core';
import type { SeenStore } from '../../seen.ts';
import { runsToShare } from '../../shared/account-runs.ts';
import { runMarkKeys } from '@kestrel/factories';
import type { Run } from '@kestrel/agent-contract/workflows';
import { isRunMark, asSeenRecord, asSeenSessionRecord, marksBySession, saidAtOf, SEEN_LIST, seenLabel, seenOwner, seenRecordOf, seenSessionLabel, seenSessionRecordOf, type SeenMarks } from '@kestrel/agent-contract/sidebar';
import type { Machine } from '@kestrel/agent-contract/computers';
import { projectOfSession } from '@kestrel/agent-contract/projects';
import type { Workspace } from '../../workspace.ts';
import { tagOf } from '../account-key.ts';
import type { ReadyKey } from './account-keys.ts';
import { feedScope, readAccountRecords } from './account-records.ts';
import { BATCH_OUTCOME_UNKNOWN, HELD_WRITE_BATCH, type HeldApi, type HeldWrite } from './held-api.ts';
import { NO_PROJECT } from './held.ts';
import { sealRecord } from '../account-key.ts';
import type { SessionMarks } from '../../seen.ts';
import { WHOLE_AFTER_MS } from './replica-sync.ts';
import { ServiceRefusal } from './service.ts';
import type { Background } from '../../background/registry.ts';
import { Runner, type Timers } from '../../background/runner.ts';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** How long marks settle before they are sent, and the least time between two writes of one session's record. */
export const SEEN_SETTLE_MS = 5_000;
/** At most this many session records are written (or deleted) in one pass; the rest go in the next, at once. */
const SESSIONS_PER_PASS = HELD_WRITE_BATCH;
/** How long a refused record per session waits before it is tried again. */
const REFUSED_RETRY_MS = 30_000;

/** A record of the list as opened: a computer's whole one, or one session's. */
type SeenRead = { saidAt: number | null } & ({ whole: NonNullable<ReturnType<typeof asSeenRecord>> } | { one: NonNullable<ReturnType<typeof asSeenSessionRecord>> });

/** What of the workspace this reads, so a test can stand in for it. */
export interface SeenSource {
  store: Pick<SeenStore, 'ownMarks' | 'prune' | 'takeAccount' | 'forgetAccount' | 'onOwnChange' | 'feedMark' | 'sent' | 'noteSent' | 'othersMarks'>;
  runs?(): Promise<readonly Run[]>;
  /** This computer's sessions (not archived), the ids of its archived ones, and the ids of the sessions the account's other computers run. */
  sessions(): Promise<{ local: readonly SessionView[]; archived: readonly string[]; remote: readonly string[] }>;
}

export function seenSource(workspace: Workspace): SeenSource {
  return {
    store: workspace.seen,
    runs: () => workspace.runs.list(),
    async sessions() {
      const [state, heads] = await Promise.all([workspace.state(), workspace.account.heads()]);
      return { local: state.sessions, archived: state.archived.sessions.map((s) => s.id), remote: heads.map((h) => h.id) };
    },
  };
}

export interface SeenSyncDeps {
  source: SeenSource;
  /** The service, when the link is up; null otherwise. */
  api(): HeldApi | null;
  key(): ReadyKey | null;
  keyFor(generation: number): Buffer;
  desk(): Machine | null;
  /** The account's other computers that are in the keyring this computer accepted. */
  machines(): Machine[];
  /** Project ids kept off Kestrel Connect; `none` for sessions with no project. */
  keptOff(): readonly string[] | Promise<readonly string[]>;
  /** Whether the other computers' sessions have been read in this run; until then none of their marks is dropped. */
  headsRead(): boolean;
  now?(): number;
  settleMs?: number;
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  registry?: Background | null;
  timers?: Timers;
}

/** Which of this computer's marks may be sent, and which sessions exist at all. Pure. */
export function seenScope(sessions: Awaited<ReturnType<SeenSource['sessions']>>, keptOff: readonly string[]): { shared: Set<string>; known: Set<string> } {
  const off = new Set(keptOff);
  // A sidebar is listed nowhere but at the desk, and an archived session is not on the account: neither is sent.
  const local = sessions.local.filter((s) => !s.aside && !off.has(projectOfSession(s) ?? NO_PROJECT)).map((s) => s.id);
  const shared = new Set([...local, ...sessions.remote]);
  return { shared, known: new Set([...sessions.local.map((s) => s.id), ...sessions.archived, ...sessions.remote]) };
}

export class SeenSync {
  /** One pass at a time; one asked for during one runs after it. */
  private readonly runner: Runner;
  /** The whole record as last sent, by scope: sent again only when it differs. */
  private sent: { scope: string; json: string } | null = null;
  /** When each session's record was last written, in this run: not again within `settleMs`. */
  private readonly writtenAt = new Map<string, number>();
  /** When the whole record was last written, in this run. */
  private wholeAt = -Infinity;
  /** What the last read saw: computers writing only the whole record, and whether this one's own is there. */
  private old: readonly string[] = [];
  /**
   * This computer's own whole record on the service, as last read: flagged, unflagged (from before, or written by an
   * older version this computer went back to), gone, or not known yet. Read from the service, never from a setting,
   * since an older version that writes it knows nothing of the settings this one keeps.
   */
  private ownWhole: 'flagged' | 'unflagged' | 'gone' | 'unknown' = 'unknown';
  /** A service from before the change feed refuses a listed record: not tried again this run. */
  private refused = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: SeenSyncDeps) {
    this.runner = new Runner({
      name: 'seen-sync', answer: 'under-way',
      failure: 'could not share what was seen with the account',
      pass: () => this.pass(),
      registry: deps.registry ?? null,
      ...(deps.timers ? { timers: deps.timers } : {}),
    });
    // Cheap on purpose: a mark only schedules the pass.
    this.unsubscribe = deps.source.store.onOwnChange(() => this.runner.later(this.settleMs()));
  }

  /** Reads and writes now: the link came up, the service said something changed, the account's devices changed. */
  kick(): void {
    void this.runner.run();
  }

  /** One pass, one at a time; a pass asked for during one runs after it. */
  run(): Promise<void> {
    return this.runner.run();
  }

  /** Resolves when nothing is running, queued or waiting to settle. */
  settled(): Promise<void> {
    return this.runner.settled();
  }

  private settleMs(): number {
    return this.deps.settleMs ?? SEEN_SETTLE_MS;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private async pass(): Promise<void> {
    if (this.refused) return;
    const api = this.deps.api();
    const key = this.deps.key();
    const desk = this.deps.desk();
    if (!api || !key || !desk) return;
    const tag = (label: string) => tagOf(key.idKey, label);
    const scope = `${desk.id}|${tag('scope')}`;
    const list = tag(SEEN_LIST);
    try {
      // Something is sealed under a newer key than this computer has: both wait for the key, which starts a pass.
      if (!(await this.read(api, key, desk, feedScope(scope), list, tag))) return;
      await this.write(api, key, desk, scope, list, tag);
    } catch (error) {
      if (!(error instanceof ServiceRefusal && (error.status === 400 || error.status === 404))) throw error;
      this.refused = true;
      console.error(`[kestrel] Kestrel Connect does not take a record of what was seen yet, so each computer keeps its own: ${message(error)}`);
    }
  }

  /** What changed on the account since the last read, taken; false when part of it waits for a newer key, and nothing was. */
  private async read(api: HeldApi, key: ReadyKey, desk: Machine, scope: string, list: string, tag: (label: string) => string): Promise<boolean> {
    const now = this.now();
    const machines = new Map(this.deps.machines().filter((m) => m.id !== desk.id).map((m) => [m.id, m]));
    const members = [...machines.keys()];
    const mark = await this.deps.source.store.feedMark();
    const known = new Set(mark?.members ?? []);
    const joined = members.some((id) => !known.has(id));
    const since = mark && mark.scope === scope && now - mark.at < WHOLE_AFTER_MS && !joined ? mark.seq : 0;
    const feed = await api.changes(list, since);
    const last = new Map(feed.changes.map((c) => [c.id, c]));
    const wholeOf = new Map(members.map((id) => [tag(seenLabel(id)), id]));
    const records: Record<string, SeenMarks> = {};
    const sessions: SessionMarks[] = [];
    const old = new Set(since === 0 ? [] : (mark?.old ?? []).filter((id) => machines.has(id)));
    // A whole read starts every computer from nothing: what its records say is all it has.
    if (since === 0) for (const id of members) records[id] = {};
    // Deleted records per session, by id, with the number of the deletion; and, per computer, the number of the write of
    // the whole record taken from it in this read, which says all it had then.
    const gone = new Map<string, number>();
    const wholeAt = new Map<string, number>();
    // Of those, the ones from computers that write records per session: such a record or its deletion always counts over
    // the whole one, whatever their numbers, which a re-seal by an older version gives anew (and a deletion's not).
    const flagged = new Set<string>();
    for (const c of last.values()) {
      if (!c.deleted) continue;
      // An older computer's whole record deleted: it has no marks.
      const machine = wholeOf.get(c.id);
      if (machine) {
        if (old.has(machine)) {
          records[machine] = {};
          wholeAt.set(machine, c.seq);
          old.delete(machine);
        }
      } else gone.set(c.id, c.seq);
    }
    const ownWhole = tag(seenLabel(desk.id));
    let ownState = since === 0 || last.get(ownWhole)?.deleted ? ('gone' as const) : this.ownWhole;
    // This computer's own records per session are known by their ids, whoever sealed them last, and never read back. Its
    // own whole record is read when it changed: an older version of it may have written it.
    const changed = [...last.values()].filter((c) => !c.deleted);
    const mine = changed.length > 0 ? await this.ownSessionIds(desk, tag) : new Set<string>();
    const toRead: (string | (typeof feed.changes)[number])[] = changed.filter((c) => !mine.has(c.id));
    // Not known yet in this run (a restart reading from where it was, with no change to it): read it once.
    const askOwn = ownState === 'unknown' && !last.has(ownWhole);
    if (askOwn) toRead.push(ownWhole);
    const { accepted, refused, waiting } = await readAccountRecords<SeenRead>(api, toRead, {
      key, keyFor: (generation) => this.deps.keyFor(generation), members: new Set([...members, desk.id]),
      read: (opened, id) => {
        if (id === ownWhole || wholeOf.has(id)) {
          const whole = asSeenRecord(opened);
          return whole && { machine: whole.machineId, label: seenLabel(whole.machineId), value: { saidAt: saidAtOf(opened), whole } };
        }
        const one = asSeenSessionRecord(opened);
        return one && { machine: one.machineId, label: seenSessionLabel(one.machineId, one.session), value: { saidAt: saidAtOf(opened), one } };
      },
    });
    if (waiting) return false;
    // Its own whole record, when it is not one it can read: written over as one from before.
    if (refused.includes(ownWhole)) ownState = 'unflagged';
    const written: (SessionMarks & { seq: number })[] = [];
    for (const { machine: writer, seq, value } of accepted) {
      if (writer === desk.id) {
        if ('whole' in value) ownState = value.whole.split ? 'flagged' : 'unflagged';
        continue;
      }
      // Sealed again since the last read, but said before it: this computer took it then, and what was said or deleted
      // since counts over it. (A whole read has everything there is, and tells them apart by when each was said.)
      if (since > 0 && value.saidAt !== null && value.saidAt <= since) continue;
      // Only this computer's own whole record is asked for without a change to it.
      const at = value.saidAt ?? seq ?? 0;
      if ('whole' in value) {
        const seen = value.whole;
        // A computer that writes records per session: its whole record is for computers from before. The first one seen
        // from a computer that wrote only the whole record is its whole snapshot as it switches (written in full, after its
        // first records per session), so it replaces what its old record said: a session it dropped meanwhile has no
        // record per session to say so. After that its records per session say what changes.
        if (seen.split) {
          if (old.has(writer)) {
            records[writer] = seen.marks;
            wholeAt.set(writer, at);
            flagged.add(writer);
          }
          old.delete(writer);
        } else {
          records[writer] = seen.marks;
          wholeAt.set(writer, at);
          old.add(writer);
        }
        continue;
      }
      written.push({ machine: writer, session: value.one.session, marks: value.one.marks, seq: at });
    }
    // A record per session read with a whole record from the same computer counts only when it is newer: one older is
    // already in what the whole record says (a computer that went back to writing only that, say, and marked it since).
    for (const { seq, ...one } of written) {
      const whole = wholeAt.get(one.machine);
      if (whole === undefined || flagged.has(one.machine) || seq > whole) sessions.push(one);
    }
    // A record per session deleted (its session gone or kept off there): its id is a tag, so it is found among the
    // sessions each computer has marks of, here or in a whole record taken in this same read (a snapshot read together
    // with a later deletion), and that session's marks from that computer go. Applied after the whole records.
    if (gone.size > 0 && since > 0) {
      const others = await this.deps.source.store.othersMarks();
      for (const machine of members) {
        const held = [...Object.keys(others[machine] ?? {}), ...Object.keys(records[machine] ?? {})];
        const whole = wholeAt.get(machine);
        for (const session of new Set(held.map(seenOwner))) {
          const deleted = gone.get(tag(seenSessionLabel(machine, session)));
          // A deletion older than a whole record taken from the same computer in this read is already in what that
          // record says (it went back to writing only that, say, and marked the session again): the record wins.
          if (deleted !== undefined && (whole === undefined || flagged.has(machine) || deleted > whole)) sessions.push({ machine, session, marks: {} });
        }
      }
    }
    this.ownWhole = ownState === 'unknown' && askOwn ? 'gone' : ownState;
    this.old = [...old];
    await this.deps.source.store.takeAccount(records, members, sessions, { scope, seq: feed.next, at: now, members, old: [...old] });
    return true;
  }

  /** The ids of the records per session this computer has written, or is about to. */
  private async ownSessionIds(desk: Machine, tag: (label: string) => string): Promise<Set<string>> {
    const { store } = this.deps.source;
    const [sent, own] = await Promise.all([store.sent(), store.ownMarks()]);
    const sessions = new Set([...Object.keys(sent?.marks ?? {}), ...Object.keys(own)].map(seenOwner));
    return new Set([...sessions].map((session) => tag(seenSessionLabel(desk.id, session))));
  }

  private async write(api: HeldApi, key: ReadyKey, desk: Machine, scope: string, list: string, tag: (label: string) => string): Promise<void> {
    const keptOff = await this.deps.keptOff();
    const { shared, known } = seenScope(await this.deps.source.sessions(), keptOff);
    // Before the heads are read, a session of another computer is not known yet: nothing is dropped.
    const own = this.deps.headsRead() ? await this.deps.source.store.prune(known) : await this.deps.source.store.ownMarks();
    // A scheduled run can outlive its lead. Match the full (lead, run) key against
    // runs we publish or have received from another computer in this account.
    let runKeys = new Set<string>();
    if (Object.keys(own).some(isRunMark) && this.deps.source.runs) {
      const runs = await this.deps.source.runs();
      const peers = new Set(this.deps.machines().map(m => m.id).filter(id => id !== desk.id));
      const received = runs.filter(run => peers.has(run.machine));
      runKeys = runMarkKeys([...runsToShare(runs, { me: desk.id, keptOff }), ...received]);
    }
    const marks: SeenMarks = Object.fromEntries(Object.entries(own).filter(([id]) => isRunMark(id) ? runKeys.has(id) : shared.has(seenOwner(id))));
    const later = await this.writeSessions(api, key, desk, scope, list, tag, marks);
    // Switching over (its whole record on the service unflagged, or not known): while a record per session is owed
    // (held back, refused, or past one pass's batch), that record is left as it is, as older computers read only it and
    // must not lose a mark this one still shares, and a reader switching over takes the flagged one whole. Once
    // switched, the flagged record follows what the records per session say, even while another is owed.
    const switching = this.ownWhole === 'unflagged' || this.ownWhole === 'unknown';
    if (Number.isFinite(later) && switching) {
      this.runner.later(later);
      return;
    }
    const wholeLater = await this.writeWhole(api, key, desk, scope, list, tag);
    const wait = Math.min(later, wholeLater);
    if (Number.isFinite(wait)) this.runner.later(wait);
  }

  /**
   * The records per session that differ from what was last sent: written (at most `SESSIONS_PER_PASS`, none within
   * `settleMs` of its last write), and those of sessions no longer sent deleted. Returns when to come back for the
   * rest (Infinity: nothing owed).
   */
  private async writeSessions(api: HeldApi, key: ReadyKey, desk: Machine, scope: string, list: string, tag: (label: string) => string, marks: SeenMarks): Promise<number> {
    const before = await this.deps.source.store.sent();
    const sent = before?.scope === scope ? before : { scope, marks: {} };
    const now = this.now();
    const wanted = marksBySession(marks);
    const had = marksBySession(sent.marks);
    const same = (a: SeenMarks | undefined, b: SeenMarks | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const owed = [...new Set([...wanted.keys(), ...had.keys()])].filter((session) => !same(wanted.get(session), had.get(session)));
    if (owed.length === 0) return Infinity;
    const settle = this.settleMs();
    // A record to delete (its session gone or kept off) goes at once; a write waits out the session's settle time.
    // Deletions first: they may free the room refused writes are waiting for, and a full batch of writes refused again
    // must never keep a kept-off session's record from going.
    const ready = [
      ...owed.filter((session) => !wanted.has(session)),
      ...owed.filter((session) => wanted.has(session) && now - (this.writtenAt.get(session) ?? -Infinity) >= settle),
    ];
    const batch = ready.slice(0, SESSIONS_PER_PASS);
    const writes: { session: string; write: HeldWrite }[] = [];
    const deletes: string[] = [];
    for (const session of batch) {
      const id = tag(seenSessionLabel(desk.id, session));
      const group = wanted.get(session);
      if (group) writes.push({ session, write: { id, generation: key.generation, session: null, project: null, list, body: sealRecord(key.adk, 'record', id, key.generation, seenSessionRecordOf(desk, session, group)) } });
      else deletes.push(session);
    }
    const done = new Set<string>();
    let owedAgain = false;
    let refusedAgain = false;
    // What was sent, session by session: a session not done keeps what was sent before, so it is owed again.
    const checkpoint = async (): Promise<void> => {
      const next: Record<string, SeenMarks[string]> = {};
      for (const [session, group] of had) if (!done.has(session)) Object.assign(next, group);
      for (const session of done) Object.assign(next, wanted.get(session) ?? {});
      await this.deps.source.store.noteSent({ ...sent, marks: next });
    };
    // Whatever went is noted however the pass leaves (a later call failing included), so the service and `seen-sent`
    // never disagree about a record this computer deleted or wrote.
    try {
      // Deletions go before any write: they may free the room the writes need, and a write request that fails must not
      // keep them from going.
      for (const session of deletes) {
        try {
          await api.deleteRecord(tag(seenSessionLabel(desk.id, session)));
        } catch (error) {
          if (!(error instanceof ServiceRefusal)) throw error;
          // Already gone is done; any other refusal is this record's alone: owed, said, tried again after a while.
          if (error.status !== 404) {
            refusedAgain = true;
            console.error(`[kestrel] Kestrel Connect refused to delete a record of what was seen; it is tried again: ${error.message}`);
            continue;
          }
        }
        done.add(session);
      }
      // What the service holds now is noted before any write goes, so a write request that fails leaves the deletions
      // known: a session made shared again before the next pass is then written again, not taken as still held.
      await checkpoint();
      if (writes.length > 0) {
        const results = await api.writeRecords(writes.map((w) => w.write));
        if (results) {
          // A record refused alone stays owed; when none went, the refusal is the pass's failure.
          const byId = new Map(results.map((r) => [r.id, r]));
          for (const { session, write } of writes) if (byId.has(write.id) && !byId.get(write.id)!.error) done.add(session);
          // Unknown whether it was written: owed, and sent again on the next pass (this computer alone writes it). Refused
          // (the account full, say): owed too, said, and tried again after a while; the rest of the pass still goes.
          if (results.some((r) => r.error?.code === BATCH_OUTCOME_UNKNOWN)) owedAgain = true;
          const refused = results.find((r) => r.error && r.error.code !== BATCH_OUTCOME_UNKNOWN)?.error;
          if (refused) {
            refusedAgain = true;
            console.error(`[kestrel] Kestrel Connect refused a record of what was seen; it is tried again: ${refused.message}`);
          }
        } else {
          // A service from before the batch write: one at a time, each refusal its own record's, as in a batch. A 400 or
          // 404 is a service that takes no record of what was seen at all, which the pass deals with.
          for (const { session, write: { id, ...body } } of writes) {
            try {
              await api.putRecord(id, body);
              done.add(session);
            } catch (error) {
              if (!(error instanceof ServiceRefusal) || error.status === 400 || error.status === 404) throw error;
              refusedAgain = true;
              console.error(`[kestrel] Kestrel Connect refused a record of what was seen; it is tried again: ${error.message}`);
            }
          }
        }
      }
    } finally {
      for (const session of done) this.writtenAt.set(session, now);
      await checkpoint();
    }
    const left = owed.filter((session) => !done.has(session));
    if (left.length === 0) return Infinity;
    if (refusedAgain) return Math.max(settle, REFUSED_RETRY_MS);
    if (owedAgain) return settle;
    // More than one pass's worth: at once; otherwise when the earliest held back may go again.
    if (ready.length > batch.length) return 0;
    return Math.max(0, Math.min(...left.map((session) => (this.writtenAt.get(session) ?? -Infinity) + settle - now)));
  }

  /**
   * The whole record of before: written (flagged `split`) while a computer of the account still writes only that,
   * at most once per `settleMs` and only when it differs; and, flagged, over this computer's own whenever the service
   * holds it unflagged (from before, or written again by an older version this computer went back to).
   */
  private async writeWhole(api: HeldApi, key: ReadyKey, desk: Machine, scope: string, list: string, tag: (label: string) => string): Promise<number> {
    const relabel = this.ownWhole === 'unflagged';
    // What was sent as records per session: on switching, written only once nothing is owed (`write`), so it is every
    // mark this computer shares, the snapshot a reader switching over takes whole; after that, what they say now.
    const sent = await this.deps.source.store.sent();
    const marks: SeenMarks = sent?.scope === scope ? sent.marks : {};
    if (this.old.length === 0 && !relabel) return Infinity;
    const json = JSON.stringify(marks);
    if (!relabel && this.sent?.scope === scope && this.sent.json === json) return Infinity;
    const wait = this.wholeAt + this.settleMs() - this.now();
    if (wait > 0) return wait;
    const id = tag(seenLabel(desk.id));
    await api.putValue(id, { generation: key.generation, session: null, project: null, list }, key, seenRecordOf(desk, marks, true));
    this.wholeAt = this.now();
    this.sent = { scope, json };
    // Every whole record this version writes is flagged.
    this.ownWhole = 'flagged';
    return Infinity;
  }

  /** Signed out, or another account: the other computers' marks go; this computer's own stay. */
  async forget(): Promise<void> {
    await this.runner.passEnded();
    this.sent = null;
    this.old = [];
    this.ownWhole = 'unknown';
    this.writtenAt.clear();
    this.wholeAt = -Infinity;
    await this.deps.source.store.forgetAccount();
  }

  async close(): Promise<void> {
    this.unsubscribe();
    await this.runner.close();
  }
}
