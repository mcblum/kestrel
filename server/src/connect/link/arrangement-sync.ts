// The account's arrangement across its computers, the desk's side (docs/designs/account-sessions.md, 6.2 "as built";
// Matt, 2026-11-29: "one account, one view"). shared/arrangement.ts has the record and the merge,
// shared/account-arrangement.ts what of this computer travels and how the account's comes back, and
// arrangement-store.ts where this computer keeps it. Pins are fields of it like the rest (shared/account-pins.ts).
//
// - This computer holds one sealed record, `arrangement|<its id>` in the list `arrangement`: every field it knows,
//   each stamped with when it last changed. It reads every other computer's, merges them with its own, takes the result
//   into its tables, its windows' orders, its colours and its dismissals, and keeps it as its own; so every window and
//   phone of every computer comes to show the same arrangement.
// - A change here is found by comparing what this computer has with what it last knew (`stampChanges`), after
//   `settleMs`, whether or not the link is up, so an edit made offline carries the time it was made. A session or group
//   the book has never seen is stamped by when it was made, not when it was found (`setAtOf`), so a change another
//   computer made to it since wins. Only a change
//   found sends the record; reading runs when the link comes up, when the service says `changed`, and when the
//   account's devices change. With no account nothing is read, stamped or written.
// - Only a computer in the keyring this one accepted counts, and only under the record id its own id makes
//   (account-records.ts). Opening it at all proves the key.
// - What is kept off Kestrel Connect never travels (`sendable`, `accountNames`), and a field of a session that is
//   nowhere is dropped once the other computers' sessions have been read in this run.
// - A session's archive is a field too (issue 123, shared/account-archive.ts). The account's archives and restores of
//   this computer's sessions are carried out inside the pass, after the merge and before the book is kept
//   (`takeArchives`), so no comparison runs between the account's intent arriving and it being carried out; one that
//   cannot be done is set back (`setBack`) and the set-back saved and sent in the same pass.
import type { SessionView } from '@kestrel/agent-contract/core';
import { archiveActions, archivedField, archiveSetAt, keepArchivedValues, type ArchiveAction, type ArchiveRefusal } from '@kestrel/agent-contract/sidebar';
import { asSetBack, keepSetBacks, setBack } from '@kestrel/agent-contract/sidebar';
import { accountNames, arrangementPlan, emptyPlan, fieldsOfLocal, ownsField, sendable, setAtOf, withoutGone, type AccountNames, type ArrangementPlaces, type LocalArrangement } from '../../shared/account-arrangement.ts';
import { fieldsOfPins, isPinField, pinsOfFields, renamePins, samePins, withShared, type PinsState } from '../../shared/account-pins.ts';
import { ARRANGEMENT_LIST, BEFORE_THE_ACCOUNT, arrangementLabel, arrangementRecordOf, asArrangementRecord, boundFields, keepFields, mergeFields, sameFields, stampChanges, type Fields } from '@kestrel/agent-contract/sidebar';
import type { Machine } from '@kestrel/agent-contract/computers';
import { projectOfSession } from '@kestrel/agent-contract/projects';
import type { Background } from '../../background/registry.ts';
import { Runner, type Timers } from '../../background/runner.ts';
import type { Workspace } from '../../workspace.ts';
import { tagOf } from '../account-key.ts';
import type { ReadyKey } from './account-keys.ts';
import { readAccountRecords } from './account-records.ts';
import type { HeldApi } from './held-api.ts';
import { SETTLE_MS } from './held.ts';
import { WHOLE_AFTER_MS } from './replica-sync.ts';
import { ServiceRefusal } from './service.ts';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Where this computer keeps the arrangement, and what it is now. A test stands in for the parts it needs. */
export interface ArrangementHome {
  book(): Promise<Fields | null>;
  /** `read`: the book as the pass read it; what was set here since is laid over `fields`, never erased. */
  saveBook(fields: Fields | null, read?: Fields | null): Promise<void>;
  local(): Promise<LocalArrangement>;
  take(plan: ReturnType<typeof arrangementPlan>): Promise<void>;
  onOwnChange(listener: () => void): () => void;
  /** Carries out archives and restores of this computer's sessions (arrangement-store.ts); the archives not done, or null when nothing here can. */
  takeArchives?(actions: readonly ArchiveAction[]): Promise<{ id: string; title: string; reason: string; restore?: true }[] | null>;
  /** Told the archives set back in a pass. */
  archiveRefused?(refusals: readonly ArchiveRefusal[]): void;
}

/** What of the workspace this reads and writes, so a test can stand in for it. */
export interface ArrangementSource {
  pins: Pick<Workspace, 'pinsState' | 'takePins' | 'onPinsChange'>;
  home: ArrangementHome;
  /** Told after every change of this computer's workspace: a group made, a session moved, tagged or renamed. */
  onChange(listener: () => void): () => void;
  places(): Promise<ArrangementPlaces>;
  /** Every session that exists: this computer's, archived ones included, and the other computers' heads. */
  sessions(): Promise<ReadonlySet<string>>;
}

export function arrangementSource(workspace: Workspace): ArrangementSource {
  return {
    pins: workspace,
    home: workspace.arrangement,
    onChange: (listener) => workspace.onChange(listener),
    async places() {
      const state = await workspace.state();
      const all: SessionView[] = [...state.sessions, ...state.archived.sessions];
      const sessions = all.map((s) => ({ id: s.id, project: projectOfSession(s), aside: Boolean(s.aside) }));
      const own = [...state.projects, ...state.archived.projects].filter((p) => !p.away);
      const projects = await Promise.all(own.map(async (p) => ({ id: p.id, repos: await workspace.repos.ofProject(p) })));
      const groups = [...state.groups, ...state.archived.groups].map((g) => ({ id: g.id, projectId: g.projectId ?? null }));
      return { sessions, projects, groups };
    },
    async sessions() {
      const [state, heads] = await Promise.all([workspace.state(), workspace.account.heads()]);
      return new Set([...state.sessions, ...state.archived.sessions].map((s) => s.id).concat(heads.map((h) => h.id)));
    },
  };
}

/** An archive not done, as its set-back says it on the account. */
function refusalOf(notDone: { id: string; title: string }, fields: Fields): ArchiveRefusal {
  const [at, value] = fields[archivedField(notDone.id)]!;
  const back = asSetBack(value)!;
  return { sessionId: notDone.id, title: notDone.title, reason: back.refused, by: back.by, at };
}

/** This computer's pins as they travel: renamed to the account's names, without what stays here. */
export const travellingPins = (state: PinsState, names: AccountNames): PinsState => renamePins(state, names.pin);

/** This computer's pins once the account's pin fields are taken in; null when nothing changes here. Pure. */
export function pinsAfter(own: PinsState, merged: Fields, names: AccountNames): PinsState | null {
  const shared = renamePins(pinsOfFields(merged), (ref) => names.pinIn(ref));
  const local = withShared(own, shared, (ref) => names.pin(ref) === null);
  return samePins(local, own) ? null : local;
}

export interface ArrangementSyncDeps {
  source: ArrangementSource;
  /** The service, when the link is up; null otherwise. */
  api(): HeldApi | null;
  key(): ReadyKey | null;
  keyFor(generation: number): Buffer;
  desk(): Machine | null;
  /** The account's other computers that are in the keyring this computer accepted. */
  machines(): Machine[];
  /** Project ids kept off Kestrel Connect; `none` for sessions with no project. */
  keptOff(): readonly string[] | Promise<readonly string[]>;
  /** Whether the other computers' sessions have been read in this run; until then none of their fields is dropped. */
  headsRead(): boolean;
  now?(): number;
  settleMs?: number;
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  registry?: Background | null;
  timers?: Timers;
  /** Calls `run` after `ms`, and returns how to call it off; a test gives its own, so no real timer runs. */
  later?(ms: number, run: () => void): () => void;
}

/** How long after a restore could not be written it is tried again, and how many times in a row. */
export const RESTORE_RETRY_MS = 30_000;
export const RESTORE_RETRIES_MAX = 5;

const realLater = (ms: number, run: () => void): (() => void) => {
  const handle = setTimeout(run, ms);
  handle.unref?.();
  return () => clearTimeout(handle);
};

export class ArrangementSync {
  /** One pass at a time; one asked for during one runs after it. Its argument: the account is read too, not only what changed here. */
  private readonly runner: Runner<boolean>;
  /** What was last sent, by scope: sent again only when it differs. */
  private sent: { scope: string; fields: Fields } | null = null;
  /** Where the feed was read up to, in this run only: the first pass reads every record. */
  private mark: { scope: string; seq: number; at: number; members: string[] } | null = null;
  /** A service from before the change feed refuses a listed record: not tried again this run. */
  private refused = false;
  /** A restore the account asked for could not be written here: the next pass reads the account whole and tries again. */
  private rereadOwed = false;
  private retries = 0;
  private cancelRetry: (() => void) | null = null;
  private readonly offs: (() => void)[];

  constructor(private readonly deps: ArrangementSyncDeps) {
    this.runner = new Runner<boolean>({
      name: 'arrangement-sync', answer: 'under-way',
      failure: 'could not share the arrangement with the account',
      // As each pass ends, failed or not: a restore still owed asks for its own next pass.
      pass: async (read) => {
        try {
          await this.pass(read);
        } finally {
          this.retryOwed();
        }
      },
      merge: (a, b) => a || b,
      registry: deps.registry ?? null,
      ...(deps.timers ? { timers: deps.timers } : {}),
    });
    // Cheap on purpose: a change here only schedules the comparison. One taken from the account is not stamped again.
    const schedule = () => this.runner.later(this.deps.settleMs ?? this.runner.promptly(SETTLE_MS), false);
    this.offs = [deps.source.onChange(schedule), deps.source.home.onOwnChange(schedule), deps.source.pins.onPinsChange((own) => own && schedule())];
  }

  /** Reads and writes now: the link came up, the service said something changed, the account's devices changed. */
  kick(): void {
    void this.runner.run(true);
  }

  /**
   * A restore the account asked for is still owed (it could not be written, or the account could not be read since):
   * tried again after `RESTORE_RETRY_MS`, at most `RESTORE_RETRIES_MAX` times in a row, with nothing else to prompt a
   * pass on an idle computer. Past that it waits for the next reading of the account. Called as each pass ends. Its
   * timer is a try again, not work owed, so quiesce() does not wait for it (as a runner's `retry` timer).
   */
  private retryOwed(): void {
    if (!this.rereadOwed) {
      this.retries = 0;
      return;
    }
    if (this.runner.closed || this.cancelRetry || this.retries >= RESTORE_RETRIES_MAX) return;
    this.retries += 1;
    this.cancelRetry = (this.deps.later ?? realLater)(RESTORE_RETRY_MS, () => {
      this.cancelRetry = null;
      void this.runner.run(true);
    });
  }

  /** One pass, one at a time; a pass asked for during one runs after it. `read`: the account is read too, not only what changed here. */
  run(read = true): Promise<void> {
    return this.runner.run(read);
  }

  /** Resolves when nothing is running, queued or waiting to settle (`flush` first not to wait out the settle time). */
  settled(): Promise<void> {
    return this.runner.settled();
  }

  /** Resolves when no pass is running or queued; a comparison waiting to settle is left waiting. */
  idle(): Promise<void> {
    return this.runner.idle();
  }

  /** Runs a comparison that waits to settle now. */
  flush(): void {
    this.runner.flush();
  }

  private async pass(read: boolean): Promise<void> {
    const key = this.deps.key();
    const desk = this.deps.desk();
    // No account: nothing is stamped, read or written.
    if (!key || !desk) return;
    const { home } = this.deps.source;
    const names = accountNames(await this.deps.source.places(), desk.id, await this.deps.keptOff());
    const [stored, local] = await Promise.all([home.book(), home.local()]);
    // A set-back already says this computer has not archived it: compared as it is, never stamped over with a clear.
    // And an archive this computer has had since before it took the account's archives is stamped as from before the
    // account (`archiveSetAt`), so a Restore set meanwhile on another device is not beaten by an archive older than it.
    const current = keepArchivedValues(keepSetBacks(fieldsOfLocal(local, names), stored), stored);
    const book = stampChanges(stored ?? {}, current, (k) => ownsField(k, local, names), this.now(), archiveSetAt(stored, BEFORE_THE_ACCOUNT, setAtOf(local, stored)));
    const api = this.refused ? null : this.deps.api();
    const tag = (label: string) => tagOf(key.idKey, label);
    const scope = `${desk.id}|${tag('scope')}`;
    const list = tag(ARRANGEMENT_LIST);
    const own = await this.deps.source.pins.pinsState();
    const ownPins = fieldsOfPins(travellingPins(own, names));
    // Offline: what changed here is kept, stamped when it was found, to be sent when the link is up.
    if (!api) {
      if (book !== stored) await home.saveBook(book, stored);
      return;
    }
    const mustRead = read || this.rereadOwed || this.sent?.scope !== scope;
    // Nothing new here (another computer's session arranged here is in the book already) and no reason to read.
    if (!mustRead && book === stored && sameFields(this.sent!.fields, keepFields(mergeFields([book, ownPins]), (k, s) => sendable(k, s, names)))) return;
    try {
      // A restore not written last time is still the account's: every record is read again, so it is tried again.
      if (this.rereadOwed) this.mark = null;
      const { records, waiting } = mustRead ? await this.read(api, key, desk, scope, list, tag, stored === null) : { records: [], waiting: false };
      // This computer has no book, and the account's (its own old record among them) is not all readable yet: it starts
      // none from what it has here, which would count as its book from then on. Read again once the key is here.
      if (waiting && stored === null) return;
      // Only once the account was read: a read that failed leaves the restore owed.
      this.rereadOwed = false;
      const known = this.deps.headsRead() ? await this.deps.source.sessions() : null;
      const incoming = mergeFields(records);
      // Before this account has a book, its records take priority over local defaults even at the same stamp.
      const baseline = stored === null ? keepFields(book, (field) => !(field in incoming)) : book;
      const combined = boundFields(withoutGone(mergeFields([baseline, ownPins, incoming]), known));
      // Taken first, then kept as what this computer knows: stopped between the two, the next comparison finds the
      // tables as the account has them and stamps nothing new, where the other way round it would clear a group.
      const accounts = keepFields(combined, (k) => !isPinField(k));
      const plan = arrangementPlan(accounts, local, names);
      if (!emptyPlan(plan)) await home.take(plan);
      // The archives that could not be done are set back, stamped now, before anything is kept or sent.
      const all = await this.takeArchives(plan.archives, accounts, names);
      const notDone = all.filter((r) => !r.restore);
      const unrestored = new Set(all.filter((r) => r.restore).map((r) => archivedField(r.id)));
      const now = this.now();
      const setBacks = notDone.reduce((fields, r) => setBack(fields, archivedField(r.id), r.reason, desk.name, now), combined);
      // A restore that could not be written is neither kept nor answered: this computer goes on holding what it has (the
      // archive, as its book had it), so the next comparison stamps nothing, and the account is read whole again next
      // time, where the restore still stands and is tried again.
      const merged = unrestored.size > 0 ? { ...keepFields(setBacks, (k) => !unrestored.has(k)), ...Object.fromEntries([...unrestored].flatMap((k) => (book[k] ? [[k, book[k]]] : []))) } : setBacks;
      if (unrestored.size > 0) this.rereadOwed = true;
      const arranged = all.length > 0 ? keepFields(merged, (k) => !isPinField(k)) : accounts;
      if (stored === null || !sameFields(arranged, stored)) await home.saveBook(arranged, stored);
      if (notDone.length > 0) home.archiveRefused?.(notDone.map((r) => refusalOf(r, merged)));
      const pins = pinsAfter(own, merged, names);
      if (pins) await this.deps.source.pins.takePins(pins);
      await this.write(api, key, desk, scope, list, tag, keepFields(merged, (k, s) => sendable(k, s, names)));
    } catch (error) {
      if (!(error instanceof ServiceRefusal && (error.status === 400 || error.status === 404))) throw error;
      this.refused = true;
      await home.saveBook(book, stored);
      console.error(`[kestrel] Kestrel Connect does not take a record of the arrangement yet, so each computer keeps its own: ${message(error)}`);
    }
  }

  /**
   * The account's archives and restores of this computer's sessions, carried out (`home.takeArchives`); the archives
   * not done. An archive takes the sessions under it by its own plan, and one of them the account draws restored (a
   * Restore of it alone, later) is then restored: so once more, restores only.
   */
  private async takeArchives(actions: readonly ArchiveAction[], arranged: Fields, names: AccountNames): Promise<{ id: string; title: string; reason: string; restore?: true }[]> {
    const { home } = this.deps.source;
    if (actions.length === 0 || !home.takeArchives) return [];
    const notDone = (await home.takeArchives(actions)) ?? [];
    if (!actions.some((a) => a.on)) return notDone;
    const local = await home.local();
    const restores = archiveActions(arranged, local.sessions, names.sessionStays).filter((a) => !a.on);
    const again = restores.length > 0 ? ((await home.takeArchives(restores)) ?? []) : [];
    return [...notDone, ...again.filter((r) => r.restore)];
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** The other computers' records changed since the last read (every one on a whole read), as opened; `waiting`: some need a newer key. */
  private async read(api: HeldApi, key: ReadyKey, desk: Machine, scope: string, list: string, tag: (label: string) => string, includeOwn: boolean): Promise<{ records: Fields[]; waiting: boolean }> {
    const now = this.now();
    const members = this.deps.machines().filter((m) => m.id !== desk.id).map((m) => m.id);
    if (includeOwn) members.push(desk.id);
    const known = new Set(this.mark?.members ?? []);
    const joined = members.some((id) => !known.has(id));
    const since = this.mark && this.mark.scope === scope && now - this.mark.at < WHOLE_AFTER_MS && !joined ? this.mark.seq : 0;
    const feed = await api.changes(list, since);
    const last = new Map(feed.changes.map((c) => [c.id, c]));
    const byRecord = new Map(members.map((id) => [tag(arrangementLabel(id)), id]));
    const written = [...last.values()].filter((c) => !c.deleted && byRecord.has(c.id));
    const { accepted, waiting } = await readAccountRecords(api, written, {
      key, keyFor: (generation) => this.deps.keyFor(generation), members: new Set(members),
      read: (opened) => {
        const record = asArrangementRecord(opened);
        return record && { machine: record.machineId, label: arrangementLabel(record.machineId), value: record.fields };
      },
    });
    // One sealed under a newer key than this computer has is read again once the key is here.
    if (!waiting) this.mark = { scope, seq: feed.next, at: now, members: members.filter((id) => id !== desk.id) };
    return { records: accepted.map((r) => r.value), waiting };
  }

  private async write(api: HeldApi, key: ReadyKey, desk: Machine, scope: string, list: string, tag: (label: string) => string, fields: Fields): Promise<void> {
    if (this.sent?.scope === scope && sameFields(this.sent.fields, fields)) return;
    // Nothing arranged at all: there is nothing to say, and no record is made for it.
    if (!this.sent && Object.keys(fields).length === 0) return;
    const id = tag(arrangementLabel(desk.id));
    await api.putValue(id, { generation: key.generation, session: null, project: null, list }, key, arrangementRecordOf(desk, fields));
    this.sent = { scope, fields };
  }

  /** Discard the remote book. Changes already applied to this computer's tables are local state. */
  async forget(): Promise<void> {
    await this.runner.passEnded();
    this.sent = null;
    this.mark = null;
    this.rereadOwed = false;
    this.refused = false;
    await this.deps.source.home.saveBook(null);
  }

  async close(): Promise<void> {
    for (const off of this.offs) off();
    this.cancelRetry?.();
    this.cancelRetry = null;
    await this.runner.close();
  }
}
