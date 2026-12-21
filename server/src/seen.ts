// The one record of what the user has looked at (Matt, 2026-11-22: "If the user sees it on their phone,
// it should be marked as seen everywhere"; 2026-11-26: "the read state should just be the read state for
// every device"). The server holds it; every window and a phone of the account change it through `mark` and
// `markUnread`, and every window is pushed the new copy. What "seen" means is shared/unread.ts; how the
// account's computers' marks merge is shared/account-seen.ts; this only keeps the record.
//
// It is two parts: the marks made on this computer (`own`), which it holds on Kestrel Connect as its record
// (connect/link/seen-sync.ts), and the other computers' records as last read (`others`). What a window is sent
// is all of them merged, per session the later mark.
import { asMarks, mergeMarks, seenOwner, pruneMarks, runClearedKey, scopeSeenKey, seenOfMarks, workflowClosedKey, workflowSeenKey, type SeenMark, type SeenMarks } from '@kestrel/agent-contract/shared/account-seen';
import { activityAt } from '@kestrel/agent-contract/shared/session-order';
import { sanitizeSeen, seenAll, type Seen } from '@kestrel/agent-contract/shared/unread';

/** The setting the marks made here are stored under (since 0.0.33). */
export const SEEN_MARKS_KEY = 'seen-marks';
/** The other computers' records as last read from the account. */
export const SEEN_ACCOUNT_KEY = 'seen-account';
/** How far the account's seen list was read, kept with `SEEN_ACCOUNT_KEY` so a restart does not read every record again. */
export const SEEN_FEED_KEY = 'seen-feed';
/** This computer's marks as last sent, one record per session (seen-sync.ts): only what differs is sent again. */
export const SEEN_SENT_KEY = 'seen-sent';
/** Where the record was kept from 0.0.26 to 0.0.33, without when each mark was made; read once to move it. */
export const SEEN_KEY = 'seen';
const UI_STATE_KEY = 'ui-state';

/** A session as the record reads it (shared/unread.ts `activityAt`). */
type Active = { id: string; updatedAt: number; lastActivityAt?: number };

export interface SeenDeps {
  settings: { getSetting(key: string): Promise<string | null>; putSetting(key: string, value: string): Promise<void> };
  /** The sessions there are now, archived ones and other computers' included. */
  sessions: () => Promise<readonly Active[]>;
  now?: () => number;
}

const parse = (json: string | null): unknown => {
  if (json === null) return undefined;
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
};

/** A record kept without when each mark was made: each counts as made when the session was last active, so any real mark since wins. */
const stamped = (seen: Seen): SeenMarks => Object.fromEntries(Object.entries(seen).map(([id, at]) => [id, [at, at] as const]));

function asOthers(value: unknown): Record<string, SeenMarks> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([machine, marks]) => [machine, asMarks(marks)]));
}

const sameSeen = (a: Seen, b: Seen): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};

/** One session's marks from one computer, as its record says (replacing that session's marks from it). */
export interface SessionMarks {
  machine: string;
  session: string;
  marks: SeenMarks;
}

/** Where the account's seen list was read up to: `old`, the computers still writing only the whole record. */
export interface SeenFeedMark {
  scope: string;
  seq: number;
  at: number;
  members: string[];
  old: string[];
}

/** What this computer last sent as records per session, under the key scope it was sent with. */
export interface SeenSent {
  scope: string;
  marks: SeenMarks;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

function asFeedMark(value: unknown): SeenFeedMark | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.scope !== 'string' || typeof v.seq !== 'number' || typeof v.at !== 'number') return null;
  return { scope: v.scope, seq: v.seq, at: v.at, members: strings(v.members), old: strings(v.old) };
}

function asSent(value: unknown): SeenSent | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  return typeof v.scope === 'string' ? { scope: v.scope, marks: asMarks(v.marks) } : null;
}

/** A computer's marks with those of `sessions` replaced by what their records say. */
function withSessions(before: SeenMarks, updates: readonly SessionMarks[]): SeenMarks {
  const replaced = new Set(updates.map((u) => u.session));
  const kept = Object.entries(before).filter(([id]) => !replaced.has(seenOwner(id)));
  return Object.fromEntries([...kept, ...updates.flatMap((u) => Object.entries(u.marks))]);
}

interface Loaded {
  own: SeenMarks;
  others: Readonly<Record<string, SeenMarks>>;
  seen: Seen;
}

export class SeenStore {
  private loaded: Loaded | null = null;
  /** Writes run one after another, so two marks at once cannot lose either. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<(seen: Seen) => void>();
  private readonly ownListeners = new Set<() => void>();

  constructor(private readonly deps: SeenDeps) {}

  /** The record now, every computer's marks merged. Read once; the first time it is moved from where older versions kept it. */
  async view(): Promise<Seen> {
    return (await this.serial(() => this.load())).seen;
  }

  /** The marks made on this computer: what it holds on the account as its record. */
  async ownMarks(): Promise<SeenMarks> {
    return (await this.serial(() => this.load())).own;
  }

  /** Called with the new record after every change a window would see. */
  onChange(listener: (seen: Seen) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Called after a mark is made here (not when another computer's arrives): this computer's record is to be sent. */
  onOwnChange(listener: () => void): () => void {
    this.ownListeners.add(listener);
    return () => this.ownListeners.delete(listener);
  }

  /** These sessions were looked at: their activity up to now counts as read. Unknown ids are skipped. */
  mark(sessionIds: readonly string[]): Promise<Seen> {
    return this.changeOwn(async (own, seen) => {
      const wanted = new Set(sessionIds);
      const by = this.now();
      const marks: Record<string, SeenMark> = {};
      for (const s of await this.deps.sessions()) {
        const at = activityAt(s);
        if (wanted.has(s.id) && seen[s.id] !== at) marks[s.id] = [at, by];
      }
      return Object.keys(marks).length === 0 ? own : { ...own, ...marks };
    });
  }

  /** Mark a validated workflow revision, without changing the owning session's unread dot. */
  markWorkflow(ref: string, revision: number): Promise<Seen> {
    return this.markWorkflows([{ ref, revision }]);
  }

  /** Publish a bulk acknowledgement as one change, without intermediate sidebar counts. */
  markWorkflows(revisions: readonly { ref: string; revision: number }[]): Promise<Seen> {
    return this.changeOwn(async (own, seen) => {
      const marks: Record<string, SeenMark> = {};
      const by = this.now();
      for (const { ref, revision } of revisions) {
        const key = workflowSeenKey(ref);
        if ((marks[key]?.[0] ?? seen[key] ?? 0) < revision) marks[key] = [revision, by];
      }
      return Object.keys(marks).length ? { ...own, ...marks } : own;
    });
  }

  /** A finished workflow's card put away (`closed`) or shown again, for the whole account (`workflowClosedKey`). */
  markWorkflowClosed(ref: string, closed: boolean): Promise<Seen> {
    const key = workflowClosedKey(ref);
    const at = closed ? 1 : 0;
    return this.changeOwn(async (own, seen) => (seen[key] ?? 0) === at && (closed || key in seen) ? own : { ...own, [key]: [at, this.now()] });
  }

  /**
   * Failed runs cleared from Factory overview's Failed list, each through the failure it showed (`runClearedKey`), or
   * shown again (`cleared: false`, the Undo), for the whole account. One change for all of them.
   */
  markRunsCleared(revisions: readonly { ref: string; revision: number }[], cleared: boolean): Promise<Seen> {
    return this.changeOwn(async (own, seen) => {
      const marks: Record<string, SeenMark> = {};
      const by = this.now();
      for (const { ref, revision } of revisions) {
        const key = runClearedKey(ref);
        const at = cleared ? revision : 0;
        if ((seen[key] ?? 0) !== at) marks[key] = [at, by];
      }
      return Object.keys(marks).length ? { ...own, ...marks } : own;
    });
  }

  /** A Scope of Work looked at as its plan stood at `changedAt`, without changing the session's unread dot. */
  markScope(sessionId: string, changedAt: number): Promise<Seen> {
    const key = scopeSeenKey(sessionId);
    return this.changeOwn(async (own, seen) => (seen[key] ?? 0) >= changedAt ? own : { ...own, [key]: [changedAt, this.now()] });
  }

  /**
   * Marked unread by hand: the sessions' dots come back until they are looked at again, on every computer. Several at
   * once is the Undo of marking several read (a session row's Mark as read). Unknown ids are skipped.
   */
  markUnread(sessionIds: readonly string[]): Promise<Seen> {
    return this.changeOwn(async (own, seen) => {
      const wanted = new Set(sessionIds);
      const by = this.now();
      const marks: Record<string, SeenMark> = {};
      for (const s of await this.deps.sessions()) if (wanted.has(s.id) && seen[s.id] !== 0) marks[s.id] = [0, by];
      return Object.keys(marks).length === 0 ? own : { ...own, ...marks };
    });
  }

  /**
   * The account's other computers' records as read (seen-sync.ts): `records` replaces those machines' marks,
   * and a machine not in `members` (it left the account) is dropped. Windows are told only when what they show changed.
   */
  /**
   * The other computers' marks as read: `records` replaces a computer's marks whole (its whole record), then each of
   * `sessions` replaces that session's marks from its computer. Computers not in `members` go. `feed`, when given, is
   * stored after the marks, so a stop between the two reads some records again rather than skipping any.
   */
  takeAccount(records: Readonly<Record<string, SeenMarks>>, members: readonly string[], sessions: readonly SessionMarks[] = [], feed?: SeenFeedMark): Promise<Seen> {
    return this.serial(async () => {
      const after = await this.apply(await this.load(), (l) => {
        const keep = new Set(members);
        const whole: Record<string, SeenMarks> = Object.fromEntries(Object.entries({ ...l.others, ...records }).filter(([machine]) => keep.has(machine)));
        const byMachine = new Map<string, SessionMarks[]>();
        for (const u of sessions) if (keep.has(u.machine)) byMachine.set(u.machine, [...(byMachine.get(u.machine) ?? []), u]);
        for (const [machine, updates] of byMachine) whole[machine] = withSessions(whole[machine] ?? {}, updates);
        return { ...l, others: whole };
      });
      if (feed) await this.deps.settings.putSetting(SEEN_FEED_KEY, JSON.stringify(feed));
      return after.seen;
    });
  }

  /** The other computers' marks as last read, by computer. */
  async othersMarks(): Promise<Readonly<Record<string, SeenMarks>>> {
    return (await this.serial(() => this.load())).others;
  }

  /** Where the account's seen list was read up to, or null (read it whole). */
  async feedMark(): Promise<SeenFeedMark | null> {
    return asFeedMark(parse(await this.deps.settings.getSetting(SEEN_FEED_KEY)));
  }

  /** This computer's marks as last sent per session, or null. */
  async sent(): Promise<SeenSent | null> {
    return asSent(parse(await this.deps.settings.getSetting(SEEN_SENT_KEY)));
  }

  noteSent(sent: SeenSent): Promise<void> {
    return this.deps.settings.putSetting(SEEN_SENT_KEY, JSON.stringify(sent));
  }

  /** Signed out, or another account: nothing of the account's other computers stays. This computer's own marks do. */
  forgetAccount(): Promise<Seen> {
    return this.serial(async () => {
      await this.deps.settings.putSetting(SEEN_FEED_KEY, 'null');
      await this.deps.settings.putSetting(SEEN_SENT_KEY, 'null');
      return (await this.apply(await this.load(), (l) => (Object.keys(l.others).length === 0 ? l : { ...l, others: {} }))).seen;
    });
  }

  /** Drops obsolete session marks while retaining run acknowledgements (`ids`: every session it knows of, here or on the account). */
  prune(ids: ReadonlySet<string>): Promise<SeenMarks> {
    return this.serial(async () => {
      await this.apply(await this.load(), (l) => {
        const own = pruneMarks(l.own, ids);
        return own === l.own ? l : { ...l, own };
      });
      return (await this.load()).own;
    });
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private changeOwn(next: (own: SeenMarks, seen: Seen) => Promise<SeenMarks>): Promise<Seen> {
    return this.serial(async () => {
      const before = await this.load();
      const own = await next(before.own, before.seen);
      if (own === before.own) return before.seen;
      const after = await this.apply(before, (l) => ({ ...l, own }));
      for (const listener of this.ownListeners) listener();
      return after.seen;
    });
  }

  private change(next: (loaded: Loaded) => Loaded): Promise<Seen> {
    return this.serial(async () => (await this.apply(await this.load(), next)).seen);
  }

  /** Stores what changed, merges again, and tells the windows when the merged record differs. */
  private async apply(before: Loaded, next: (loaded: Loaded) => Loaded): Promise<Loaded> {
    const changed = next(before);
    if (changed === before) return before;
    if (changed.own !== before.own) await this.deps.settings.putSetting(SEEN_MARKS_KEY, JSON.stringify(changed.own));
    if (changed.others !== before.others) await this.deps.settings.putSetting(SEEN_ACCOUNT_KEY, JSON.stringify(changed.others));
    const merged = seenOfMarks(mergeMarks([changed.own, ...Object.values(changed.others)]));
    const same = sameSeen(merged, before.seen);
    this.loaded = { ...changed, seen: same ? before.seen : merged };
    if (!same) for (const listener of this.listeners) listener(this.loaded.seen);
    return this.loaded;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<Loaded> {
    if (this.loaded) return this.loaded;
    const others = asOthers(parse(await this.deps.settings.getSetting(SEEN_ACCOUNT_KEY)));
    const stored = parse(await this.deps.settings.getSetting(SEEN_MARKS_KEY));
    let own: SeenMarks;
    if (stored !== undefined) own = asMarks(stored);
    else {
      own = stamped(await this.migrate());
      await this.deps.settings.putSetting(SEEN_MARKS_KEY, JSON.stringify(own));
    }
    this.loaded = { own, others, seen: seenOfMarks(mergeMarks([own, ...Object.values(others)])) };
    return this.loaded;
  }

  /**
   * The record as an older version kept it: in `seen` (0.0.26 to 0.0.33), else in the window's `ui-state` (moved
   * out of it); with neither, everything that exists counts as looked at, so no dot lights up because the record moved.
   */
  private async migrate(): Promise<Seen> {
    const older = parse(await this.deps.settings.getSetting(SEEN_KEY));
    if (older !== undefined) return sanitizeSeen(older);
    const ui = parse(await this.deps.settings.getSetting(UI_STATE_KEY));
    const fromWindow = typeof ui === 'object' && ui !== null && !Array.isArray(ui) && 'seen' in ui ? (ui as Record<string, unknown>).seen : undefined;
    if (fromWindow === undefined) return seenAll(await this.deps.sessions());
    const { seen: _moved, ...rest } = ui as Record<string, unknown>;
    await this.deps.settings.putSetting(UI_STATE_KEY, JSON.stringify(rest));
    return sanitizeSeen(fromWindow);
  }
}
