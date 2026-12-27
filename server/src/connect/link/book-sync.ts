// A book of stamped fields across the account's computers, the desk's side ("There is always one set of things",
// CLAUDE.md): the followups (followups-sync.ts) and Bearings' settings and corrections (bearings-sync.ts). The part
// says what of its book travels, how what arrives is named here, and what is dropped; this carries it.
//
// - This computer holds one sealed record, `<label>|<its id>` in the part's list: its book as it stands, less what stays
//   here. It reads every other computer's, merges them with its own per field (the later stamp winning), keeps the
//   result as its book and sends it on; so every computer comes to hold the same fields, and a computer that leaves
//   takes nothing with it.
// - A change here is stamped when it is made (field-book.ts), so an edit made offline carries the time it was made and
//   is sent when the link is up. With no account nothing is read or written.
// - Reading runs when the link comes up, when the service says `changed`, and when the account's devices change; a
//   change here schedules a pass: almost at once after a quiet time, and at most one each `settleMs`, so a burst is few writes.
// - Only a computer in the keyring this one accepted counts, and only under the record id its own id makes
//   (account-records.ts). Opening it at all proves the key.
import { asFields, mergeFields, sameFields, type FieldValue, type Fields } from '@kestrel/agent-contract/sidebar';
import type { Machine } from '@kestrel/agent-contract/computers';
import type { Background } from '../../background/registry.ts';
import { Runner, type Timers } from '../../background/runner.ts';
import { breathe, MANY_FIELDS } from '../../background/breathe.ts';
import { Passes } from '../../background/passes.ts';
import type { FieldBook } from '../../field-book.ts';
import { tagOf } from '../account-key.ts';
import type { ReadyKey } from './account-keys.ts';
import { readAccountRecords } from './account-records.ts';
import type { HeldApi } from './held-api.ts';
import { SETTLE_MS } from './held.ts';
import { WHOLE_AFTER_MS } from './replica-sync.ts';
import { ServiceRefusal } from './service.ts';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A computer's record as it is sealed: its book and the computer, nothing else. */
export interface FieldRecord {
  v: 1;
  kind: string;
  machine: { id: string; name: string };
  fields: Fields;
}

export const fieldRecordOf = (kind: string, machine: { id: string; name: string }, fields: Fields): FieldRecord => ({ v: 1, kind, machine: { id: machine.id, name: machine.name }, fields });

/** A record of this kind as opened, or null when it is not one. Which machine may write it, and under which id, are the caller's to check. */
export function asFieldRecord(kind: string, raw: unknown): { machineId: string; fields: Fields } | null {
  const r = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const machine = r && typeof r.machine === 'object' && r.machine !== null ? (r.machine as Record<string, unknown>) : null;
  const machineId = machine && typeof machine.id === 'string' && machine.id.length > 0 && machine.id.length < 200 ? machine.id : null;
  if (!r || r.kind !== kind || !machineId) return null;
  return { machineId, fields: asFields(r.fields) };
}

/** One part of the account kept as a book: where it is kept, and what of it travels. `C`: what a pass works out once. */
export interface BookPart<C> {
  /** The background runner's name, and what its failures say it could not share. */
  name: string;
  what: string;
  /** The list every computer's record is in, before tagging; a record's label and kind. */
  list: string;
  label(machineId: string): string;
  kind: string;
  book: Pick<FieldBook, 'book' | 'saveBook' | 'onOwnChange'>;
  /** Worked out once a pass: how this computer's things are named on the account. */
  context(desk: Machine, keptOff: readonly string[]): Promise<C>;
  /** What of the book may leave this computer, as the account names it. */
  outgoing(book: Fields, context: C): Fields;
  /** The account's fields as this computer keeps them. */
  incoming(fields: Fields, context: C): Fields;
  /**
   * The book as this computer keeps it after a merge: without what no longer exists (`known`: every session there is;
   * null before the account's are read), and with whatever the part decides from the pass's `context` at `now`.
   * `read`: all the account's changes were read, opened and merged in this pass. A pass that only sends what changed here has not
   * heard what the other computers said since, so a part must not then drop or replace what one of them may have changed.
   */
  kept(book: Fields, known: ReadonlySet<string> | null, context: C, now: number, read: boolean): Fields;
  /** Every session that exists: this computer's, archived ones included, and the other computers' heads. */
  sessions(): Promise<ReadonlySet<string>>;
}

export interface BookSyncDeps {
  /** The service, when the link is up; null otherwise. */
  api(): HeldApi | null;
  key(): ReadyKey | null;
  keyFor(generation: number): Buffer;
  desk(): Machine | null;
  /** The account's other computers that are in the keyring this computer accepted. */
  machines(): Machine[];
  /** Project ids kept off Kestrel Connect; `none` for sessions with no project. */
  keptOff(): readonly string[] | Promise<readonly string[]>;
  /** Whether the other computers' sessions have been read in this run; until then nothing of theirs is dropped. */
  headsRead(): boolean;
  now?(): number;
  settleMs?: number;
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  registry?: Background | null;
  timers?: Timers;
}

export class BookSync<C> {
  /** One pass at a time; one asked for during one runs after it. Its argument: the account is read too, not only what changed here. */
  private readonly runner: Runner<boolean>;
  /** What was last sent, by scope: sent again only when it differs. */
  private sent: { scope: string; fields: Fields } | null = null;
  /** Where the feed was read up to, in this run only: the first pass reads every record. */
  private mark: { scope: string; seq: number; at: number; members: string[] } | null = null;
  /** A service that refuses the record: not tried again this run. */
  private refused = false;
  private readonly passes = new Passes();
  private readonly unsubscribe: () => void;

  constructor(private readonly part: BookPart<C>, private readonly deps: BookSyncDeps) {
    this.runner = new Runner<boolean>({
      name: part.name, answer: 'under-way',
      failure: `could not share ${part.what} with the account`,
      pass: (read) => this.pass(read),
      merge: (a, b) => a || b,
      registry: deps.registry ?? null,
      ...(deps.timers ? { timers: deps.timers } : {}),
    });
    // Cheap on purpose: a change here only schedules the pass.
    this.unsubscribe = part.book.onOwnChange(() => this.runner.later(this.deps.settleMs ?? this.runner.promptly(SETTLE_MS), false));
  }

  /** Reads and writes now: the link came up, the service said something changed, the account's devices changed. */
  kick(): void {
    void this.runner.run(true);
  }

  /** Sends after the settle time: something the part sends changed that is not in the book (a computer's own spend). */
  soon(): void {
    this.runner.later(this.deps.settleMs ?? this.runner.promptly(SETTLE_MS), false);
  }

  /** One pass, one at a time; a pass asked for during one runs after it. */
  run(read = true): Promise<void> {
    return this.runner.run(read);
  }

  /** Reads and writes now; true only when all of it, begun after this call, went through. One refused earlier is tried again. */
  fresh(): Promise<boolean> {
    this.refused = false;
    return this.passes.fresh(() => this.run());
  }

  /** Resolves when nothing is running, queued or waiting to settle. */
  settled(): Promise<void> {
    return this.runner.settled();
  }

  private async pass(read: boolean): Promise<void> {
    if (this.refused) return;
    const api = this.deps.api();
    const key = this.deps.key();
    const desk = this.deps.desk();
    // No account, or offline: what changed here is in the book already, stamped when it was made.
    if (!api || !key || !desk) return;
    const { part } = this;
    const wentThrough = this.passes.begin();
    const tag = (label: string) => tagOf(key.idKey, label);
    const scope = `${desk.id}|${tag('scope')}`;
    const list = tag(part.list);
    const context = await part.context(desk, await this.deps.keptOff());
    const stored = await part.book.book();
    try {
      const mustRead = read || this.sent?.scope !== scope;
      const { records, mark, complete } = mustRead ? await this.read(api, key, desk, scope, list, tag) : { records: [], mark: null, complete: true };
      // Each step below goes through the whole book: others get a turn between them when it is a long one (background/breathe.ts).
      const long = [stored, ...records].reduce((n, fields) => n + Object.keys(fields).length, 0) >= MANY_FIELDS;
      if (long) await breathe();
      const known = this.deps.headsRead() ? await part.sessions() : null;
      const merged = part.kept(records.length > 0 ? mergeFields([stored, part.incoming(mergeFields(records), context)]) : stored, known, context, this.deps.now?.() ?? Date.now(), mustRead && complete);
      if (long) await breathe();
      if (!sameFields(merged, stored)) await part.book.saveBook(merged, stored);
      if (long) await breathe();
      // Only once what was read is saved: a save that failed, or a record not opened yet, is read again.
      if (mark && complete) this.mark = mark;
      await this.write(api, key, desk, scope, list, tag, part.outgoing(merged, context));
      if (mustRead && complete) wentThrough();
    } catch (error) {
      if (!(error instanceof ServiceRefusal && (error.status === 400 || error.status === 404))) throw error;
      this.refused = true;
      console.error(`[kestrel] Kestrel Connect does not take a record of ${part.what} yet, so each computer keeps its own: ${message(error)}`);
    }
  }

  /** Whether the record last sent holds exactly this value for a field: what was trimmed from it is not on the account. */
  hasSent(key: string, value: FieldValue): boolean {
    const sent = this.sent?.fields[key];
    return sent !== undefined && sameFields({ [key]: sent }, { [key]: [sent[0], value] });
  }

  /**
   * Every computer's record changed since the last read (every one on a whole read, this computer's own too), as opened,
   * with where the feed then stood and whether every record could be opened. The caller keeps the mark.
   */
  private async read(api: HeldApi, key: ReadyKey, desk: Machine, scope: string, list: string, tag: (label: string) => string): Promise<{ records: Fields[]; mark: NonNullable<BookSync<C>['mark']>; complete: boolean }> {
    const now = this.deps.now?.() ?? Date.now();
    const members = [...this.deps.machines().filter((m) => m.id !== desk.id).map((m) => m.id), desk.id];
    const known = new Set(this.mark?.members ?? []);
    const joined = members.some((id) => !known.has(id));
    const since = this.mark && this.mark.scope === scope && now - this.mark.at < WHOLE_AFTER_MS && !joined ? this.mark.seq : 0;
    const feed = await api.changes(list, since);
    const last = new Map(feed.changes.map((c) => [c.id, c]));
    const byRecord = new Map(members.map((id) => [tag(this.part.label(id)), id]));
    // This computer's own record is read on a whole read only: after a reinstall it is how its book comes back.
    const written = [...last.values()].filter((c) => !c.deleted && byRecord.has(c.id) && (since === 0 || byRecord.get(c.id) !== desk.id));
    const { accepted, unopened } = await readAccountRecords(api, written, {
      key, keyFor: (generation) => this.deps.keyFor(generation), members: new Set(members),
      read: (opened) => {
        const record = asFieldRecord(this.part.kind, opened);
        return record && { machine: record.machineId, label: this.part.label(record.machineId), value: record.fields };
      },
    });
    // One this computer's key does not open (yet: the key may have just changed) is left out, and read again.
    const complete = unopened.length === 0;
    return { records: accepted.map((r) => r.value), mark: { scope, seq: feed.next, at: now, members }, complete };
  }

  private async write(api: HeldApi, key: ReadyKey, desk: Machine, scope: string, list: string, tag: (label: string) => string, fields: Fields): Promise<void> {
    if (this.sent?.scope === scope && sameFields(this.sent.fields, fields)) return;
    // Nothing at all: there is nothing to say, and no record is made for it.
    if (!this.sent && Object.keys(fields).length === 0) return;
    const id = tag(this.part.label(desk.id));
    await api.putValue(id, { generation: key.generation, session: null, project: null, list }, key, fieldRecordOf(this.part.kind, desk, fields));
    this.sent = { scope, fields };
  }

  /** Signed out, or another account: what was sent and read is forgotten; this computer's book stays. */
  async forget(): Promise<void> {
    await this.runner.passEnded();
    this.sent = null;
    this.mark = null;
    this.refused = false;
  }

  async close(): Promise<void> {
    this.unsubscribe();
    await this.runner.close();
  }
}
