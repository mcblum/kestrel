// Bearings across the account's computers (docs/designs/bearings.md, section 5; Matt, 2026-12-06: "The same should be
// true for Bearings. There's just always one set of things."). Two parts:
//
// - The book (bearings/book.ts, shared/account-bearings.ts): the settings (the lead among them), the user's corrections,
//   and what each computer spent, as one record per computer merged per field like the followups' (book-sync.ts). A
//   computer's spend is sent from its own tally and never taken back from the account; old days are left out.
// - The moments: one sealed record per session, `moments|<session id>` in the list `bearings-moments`, written only by
//   the lead (the computer the settings name), filed under the session and its project so it goes with the session's
//   other held records and with a project kept off. Every computer reads the list's change feed and keeps a record
//   that has read further than what it has (moments-store.ts, `takeIn`), from any computer of the keyring under its own
//   name, so a former lead's records are kept until the new lead has read further. A record holding a key shape, or
//   over the size a record may be, is not sent.
import type { Workspace } from '../../workspace.ts';
import type { SessionMoments } from '../../shared/bearings.ts';
import type { Machine } from '@kestrel/agent-contract/shared/machines';
import type { SpendRow } from '@kestrel/agent-host/shared/bearings-spend';
import { lastDays } from '@kestrel/agent-host/shared/bearings-spend';
import { BEARINGS_LIST, bearingsLabel, settingsOfBook, SPEND_DAYS_KEPT, withOwnSpend, withoutOldSpend, withoutOwnSpend } from '../../shared/account-bearings.ts';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';
import { projectOfSession } from '@kestrel/agent-contract/shared/project-groups';
import { Runner } from '../../background/runner.ts';
import type { BearingsBook } from '../../bearings/book.ts';
import type { MomentsStore } from '../../bearings/moments-store.ts';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import { BookSync, type BookPart, type BookSyncDeps } from './book-sync.ts';
import { NO_PROJECT, SETTLE_MS } from './held.ts';
import type { HeldApi } from './held-api.ts';
import { WHOLE_AFTER_MS } from './replica-sync.ts';
import type { ReadyKey } from './account-keys.ts';
import { ServiceRefusal } from './service.ts';

/** The list every moments record is in, before tagging; a session's record, before tagging. */
export const MOMENTS_LIST = 'bearings-moments';
export const momentsLabel = (sessionId: string): string => `moments|${sessionId}`;
/** A record larger than this is not sent (the service's own bound is larger). */
export const MOMENTS_RECORD_MAX = 256 * 1024;

/** Where a session is: the computer it runs on (null: this one), its project there, and whether it may travel. */
export interface SessionPlace {
  machine: string | null;
  project: string | null;
  stays: boolean;
}

/** What of the workspace this reads, so a test can stand in for it. */
export interface BearingsAcrossSource {
  book: Pick<BearingsBook, 'book' | 'saveBook' | 'onOwnChange' | 'onChange' | 'sentMoments' | 'keepSentMoments'>;
  moments: Pick<MomentsStore, 'listMoments' | 'takeIn' | 'onChange' | 'keepOnly'>;
  spend(fromDay: string): Promise<SpendRow[]>;
  /** Every session of the account this computer knows, and where each is. */
  places(keptOff: readonly string[]): Promise<Map<string, SessionPlace>>;
  now?(): number;
}

export async function bearingsPlaces(workspace: Workspace, keptOff: readonly string[]): Promise<Map<string, SessionPlace>> {
  const [state, heads] = await Promise.all([workspace.state(), workspace.account.heads()]);
  const out = new Map<string, SessionPlace>();
  for (const s of [...state.sessions, ...state.archived.sessions]) {
    const project = projectOfSession(s);
    out.set(s.id, { machine: null, project, stays: Boolean(s.aside) || keptOff.includes(project ?? NO_PROJECT) });
  }
  for (const h of heads) if (!out.has(h.id)) out.set(h.id, { machine: h.runsOn, project: h.project?.id ?? null, stays: false });
  return out;
}

export function bearingsAcrossSource(workspace: Workspace): BearingsAcrossSource {
  return {
    book: workspace.bearings,
    moments: workspace.bearingsMoments,
    spend: (from) => workspace.bearingsMoments.listSpend(from),
    places: (keptOff) => bearingsPlaces(workspace, keptOff),
  };
}

interface BookContext {
  me: string;
  oldestDay: string;
  own: SpendRow[];
}

export function bearingsPart(source: BearingsAcrossSource): BookPart<BookContext> {
  return {
    name: 'bearings-sync',
    what: 'Bearings’ settings',
    list: BEARINGS_LIST,
    label: bearingsLabel,
    kind: 'bearings',
    book: source.book,
    context: async (desk) => {
      const oldestDay = lastDays(source.now?.() ?? Date.now(), SPEND_DAYS_KEPT).at(-1)!;
      return { me: desk.id, oldestDay, own: await source.spend(oldestDay) };
    },
    outgoing: (book, c) => withOwnSpend(withoutOldSpend(book, c.oldestDay), c.me, c.own),
    incoming: (fields, c) => withoutOldSpend(withoutOwnSpend(fields, c.me), c.oldestDay),
    kept: (book) => book,
    sessions: async () => new Set<string>(),
  };
}

/** A moments record as it is sealed. */
interface MomentsRecord {
  v: 1;
  kind: 'moments';
  machine: { id: string };
  session: string;
  record: SessionMoments;
}

function asMomentsRecord(raw: unknown): MomentsRecord | null {
  const r = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (!r || r.kind !== 'moments' || typeof r.session !== 'string') return null;
  const machine = r.machine as { id?: unknown } | undefined;
  const record = r.record as SessionMoments | undefined;
  if (typeof machine?.id !== 'string' || !record || typeof record.through !== 'number' || !Array.isArray(record.moments)) return null;
  return r as unknown as MomentsRecord;
}

const digest = (record: SessionMoments): string => {
  const json = JSON.stringify(record);
  let h = 0;
  for (let i = 0; i < json.length; i++) h = (Math.imul(h, 31) + json.charCodeAt(i)) | 0;
  return `${record.through}|${json.length}|${h}`;
};

export class MomentsSync {
  private readonly runner: Runner<boolean>;
  private mark: { scope: string; seq: number; at: number; members: string[] } | null = null;
  private sent: { scope: string; digests: Record<string, string> } | null = null;
  private refused = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly source: BearingsAcrossSource, private readonly deps: BookSyncDeps) {
    this.runner = new Runner<boolean>({
      name: 'bearings-moments-sync', answer: 'under-way', failure: 'could not share Bearings’ moments with the account',
      pass: (read) => this.pass(read), merge: (a, b) => a || b, registry: deps.registry ?? null,
      ...(deps.timers ? { timers: deps.timers } : {}),
    });
    // Moments read here: sent after the settle time, one write a burst.
    this.unsubscribe = source.moments.onChange((_id, _record, from) => {
      if (from === 'here') this.runner.later(deps.settleMs ?? SETTLE_MS, false);
    });
  }

  kick(): void {
    void this.runner.run(true);
  }

  run(read = true): Promise<void> {
    return this.runner.run(read);
  }

  /** Writes after the settle time, reading nothing. */
  soon(): void {
    this.runner.later(this.deps.settleMs ?? SETTLE_MS, false);
  }

  settled(): Promise<void> {
    return this.runner.settled();
  }

  private async pass(read: boolean): Promise<void> {
    if (this.refused) return;
    const api = this.deps.api();
    const key = this.deps.key();
    const desk = this.deps.desk();
    if (!api || !key || !desk) return;
    const tag = (label: string) => tagOf(key.idKey, label);
    const scope = `${desk.id}|${tag('scope')}`;
    const list = tag(MOMENTS_LIST);
    try {
      const places = await this.source.places(await this.deps.keptOff());
      // Another computer's session that is no longer the account's: its moments go too.
      if (this.deps.headsRead()) await this.source.moments.keepOnly(new Set(places.keys()));
      if (read || this.mark?.scope !== scope) await this.read(api, desk, scope, list, tag, places);
      // Only the lead writes.
      if (settingsOfBook(await this.source.book.book()).lead === desk.id) await this.write(api, key, desk, scope, list, tag, places);
    } catch (error) {
      if (!(error instanceof ServiceRefusal && (error.status === 400 || error.status === 404))) throw error;
      this.refused = true;
      console.error(`[kestrel] Kestrel Connect does not take Bearings’ moments yet, so each computer keeps its own: ${error.message}`);
    }
  }

  private async read(api: HeldApi, desk: Machine, scope: string, list: string, tag: (label: string) => string, places: Map<string, SessionPlace>): Promise<void> {
    const now = this.deps.now?.() ?? Date.now();
    const members = [...this.deps.machines().filter((m) => m.id !== desk.id).map((m) => m.id), desk.id];
    const known = new Set(this.mark?.members ?? []);
    const joined = members.some((id) => !known.has(id));
    const since = this.mark && this.mark.scope === scope && now - this.mark.at < WHOLE_AFTER_MS && !joined ? this.mark.seq : 0;
    const feed = await api.changes(list, since);
    const byRecord = new Map([...places.keys()].map((id) => [tag(momentsLabel(id)), id]));
    const memberSet = new Set(members);
    const last = new Map(feed.changes.map((c) => [c.id, c]));
    // Only a computer of the keyring, about a session this computer knows; its own writes only on a whole read (after a reinstall).
    const wanted = [...last.values()].filter((c) => !c.deleted && byRecord.has(c.id) && c.writer !== null && memberSet.has(c.writer) && (since === 0 || c.writer !== desk.id));
    for (let i = 0; i < wanted.length; i += 50) {
      for (const record of await api.readRecords(wanted.slice(i, i + 50).map((c) => c.id))) {
        if (!record.body) continue;
        try {
          const opened = asMomentsRecord(openRecord(this.deps.keyFor(record.generation), record.body, 'record', record.id, record.generation));
          const writer = last.get(record.id)?.writer;
          if (!opened || opened.machine.id !== writer || byRecord.get(record.id) !== opened.session) continue;
          await this.source.moments.takeIn(opened.session, opened.record);
        } catch {
          // Not something this account's key opens: left out.
        }
      }
    }
    this.mark = { scope, seq: feed.next, at: now, members };
  }

  private async sentDigests(scope: string): Promise<Record<string, string>> {
    if (this.sent?.scope === scope) return this.sent.digests;
    let digests: Record<string, string> = {};
    try {
      const raw = JSON.parse((await this.source.book.sentMoments()) ?? 'null') as { scope?: unknown; digests?: unknown } | null;
      if (raw && raw.scope === scope && typeof raw.digests === 'object' && raw.digests !== null) digests = raw.digests as Record<string, string>;
    } catch {
      // Unreadable: everything is sent once more.
    }
    this.sent = { scope, digests };
    return digests;
  }

  private async write(api: HeldApi, key: ReadyKey, desk: Machine, scope: string, list: string, tag: (label: string) => string, places: Map<string, SessionPlace>): Promise<void> {
    const before = await this.sentDigests(scope);
    const after: Record<string, string> = {};
    let changed = false;
    for (const { sessionId, record } of await this.source.moments.listMoments(Number.MAX_SAFE_INTEGER)) {
      const place = places.get(sessionId);
      if (!place || place.stays) continue;
      const d = digest(record);
      after[sessionId] = d;
      if (before[sessionId] === d) continue;
      const json = JSON.stringify(record);
      if (json.length > MOMENTS_RECORD_MAX || holdsKey(json)) continue;
      const owner = place.machine ?? desk.id;
      const id = tag(momentsLabel(sessionId));
      const body: MomentsRecord = { v: 1, kind: 'moments', machine: { id: desk.id }, session: sessionId, record };
      try {
        await api.putRecord(id, {
          generation: key.generation,
          session: tag(`session|${owner}|${sessionId}`),
          project: tag(`project|${owner}|${place.project ?? NO_PROJECT}`),
          list,
          body: sealRecord(key.adk, 'record', id, key.generation, body),
        });
      } catch (error) {
        if (error instanceof ServiceRefusal && error.code === 'record-too-big') continue;
        throw error;
      }
      changed = true;
    }
    if (!changed && Object.keys(after).length === Object.keys(before).length) return;
    this.sent = { scope, digests: after };
    await this.source.book.keepSentMoments(JSON.stringify(this.sent));
  }

  async forget(): Promise<void> {
    await this.runner.passEnded();
    this.mark = null;
    this.sent = null;
    this.refused = false;
  }

  async close(): Promise<void> {
    this.unsubscribe();
    await this.runner.close();
  }
}

/** Both parts, as connect.ts starts, kicks, forgets and closes them. */
export class BearingsAcross {
  readonly book: BookSync<BookContext>;
  readonly moments: MomentsSync;
  private readonly unsubscribe: () => void;

  constructor(deps: BookSyncDeps & { source: BearingsAcrossSource }) {
    this.book = new BookSync(bearingsPart(deps.source), deps);
    this.moments = new MomentsSync(deps.source, deps);
    // The book changed (the lead may be this computer now): the moments are looked at again, and sent if this is the lead.
    const unbook = deps.source.book.onChange(() => this.moments.soon());
    // Moments read here mean asks were spent: this computer's spend is sent too.
    const unmoments = deps.source.moments.onChange((_id, _record, from) => {
      if (from === 'here') this.book.soon();
    });
    this.unsubscribe = () => {
      unbook();
      unmoments();
    };
  }

  kick(): void {
    this.book.kick();
    this.moments.kick();
  }

  async settled(): Promise<void> {
    await this.book.settled();
    await this.moments.settled();
  }

  async forget(): Promise<void> {
    await Promise.all([this.book.forget(), this.moments.forget()]);
  }

  async close(): Promise<void> {
    this.unsubscribe();
    await Promise.all([this.book.close(), this.moments.close()]);
  }
}
