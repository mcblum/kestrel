// The posts hidden from Kestrel Feed, and the next steps kept there though read (navigation feed-hidden.ts has what a
// mark is and when it ends). A part of the
// account's arrangement, as dismissed review requests are (arrangement-store.ts): hidden on one computer, hidden on all.
//
// Kept small: a mark whose occurrence is over is dropped when the marks are read for the account or changed here, and
// only by the computer its session runs on, which alone knows. Nothing is polled for it.
import { HIDDEN_MAX, hiddenSession, isKeepMark, sanitizeHidden, stillThere, withMarks, type FeedSession, type HiddenPosts, type HideMark } from '@kestrel/navigation';
import { Refused, type Seen } from '@kestrel/agent-contract/core';

export const FEED_HIDDEN_KEY = 'feed-hidden';

export interface FeedHiddenDeps {
  settings: { getSetting(key: string): Promise<string | null>; putSetting(key: string, value: string): Promise<void> };
  /** The sessions this computer runs, archived ones included. */
  own: () => Promise<readonly FeedSession[]>;
  seen: () => Promise<Seen>;
  /** Every session's open cards have been read since this start: before that a row without cards says nothing. */
  cardsRead: () => boolean;
}

/** What the account changes here: only what differs, so a post hidden while it was read is not lost. */
export interface HiddenChange { put: HideMark[]; drop: HideMark[] }

const parse = (raw: string | null): HiddenPosts => {
  try {
    return raw ? sanitizeHidden(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
};

/** Each kind has its own bound, so many hidden posts never keep a next step from being read, nor the other way round. */
function refusePast(wanted: HiddenPosts, marks: readonly HideMark[]): void {
  const ids = Object.keys(wanted);
  const kept = ids.filter(isKeepMark).length;
  if (kept > HIDDEN_MAX && marks.some((m) => isKeepMark(m.id))) throw new Refused(`${HIDDEN_MAX} next steps that were read are still open in Feed. Answer or dismiss some of them first.`);
  if (ids.length - kept > HIDDEN_MAX && marks.some((m) => !isKeepMark(m.id))) throw new Refused(`${HIDDEN_MAX} posts are hidden from Feed already. Show some of them in Feed first.`);
}

export class FeedHidden {
  private held: HiddenPosts | null = null;
  /** One at a time, so two changes at once cannot lose either. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly shown = new Set<(hidden: HiddenPosts) => void>();
  private readonly own = new Set<() => void>();

  constructor(private readonly deps: FeedHiddenDeps) {}

  view(): Promise<HiddenPosts> {
    return this.serial(() => this.load());
  }

  /** Hide or show posts here, or keep next steps and let them go. */
  async set(marks: readonly HideMark[], on: boolean): Promise<HiddenPosts> {
    const { before, next } = await this.serial(async () => {
      const held = await this.load();
      const wanted = withMarks(await this.live(held), marks, on);
      if (on) refusePast(wanted, marks);
      return { before: held, next: await this.save(wanted) };
    });
    if (next !== before) for (const listener of this.own) listener();
    return next;
  }

  /** These sessions were deleted here: nothing else would end their marks where there is no account. */
  async forget(sessionIds: readonly string[]): Promise<void> {
    const gone = new Set(sessionIds);
    await this.serial(async () => this.save(Object.fromEntries(Object.entries(await this.load()).filter(([id]) => !gone.has(hiddenSession(id))))));
  }

  /** The marks as the account is told them: those over are dropped first. */
  current(): Promise<HiddenPosts> {
    return this.serial(async () => this.save(await this.live(await this.load())));
  }

  /** The account's changes: not one made here, so the sync does not stamp it again. */
  async take(change: HiddenChange): Promise<void> {
    await this.serial(async () => this.save(withMarks(withMarks(await this.load(), change.drop, false), change.put, true)));
  }

  /** A change made here, for the account. */
  onChange(listener: () => void): () => void {
    this.own.add(listener);
    return () => void this.own.delete(listener);
  }

  /** Any change, for the windows. */
  onShown(listener: (hidden: HiddenPosts) => void): () => void {
    this.shown.add(listener);
    return () => void this.shown.delete(listener);
  }

  private async load(): Promise<HiddenPosts> {
    return (this.held ??= parse(await this.deps.settings.getSetting(FEED_HIDDEN_KEY)));
  }

  /** What is still there of the marks this computer can speak for; the same object when all of it is. */
  private async live(held: HiddenPosts): Promise<HiddenPosts> {
    const entries = Object.entries(held);
    if (entries.length === 0) return held;
    const cardsRead = this.deps.cardsRead();
    const [sessions, seen] = await Promise.all([this.deps.own(), this.deps.seen()]);
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const kept = entries.filter(([id, rev]) => {
      const session = byId.get(hiddenSession(id));
      return !session || stillThere(id, rev, session, seen, cardsRead);
    });
    return kept.length === entries.length ? held : Object.fromEntries(kept);
  }

  private async save(next: HiddenPosts): Promise<HiddenPosts> {
    const held = this.held ?? {};
    const ids = Object.keys(next);
    if (ids.length === Object.keys(held).length && ids.every((id) => held[id] === next[id])) return held;
    await this.deps.settings.putSetting(FEED_HIDDEN_KEY, JSON.stringify(next));
    this.held = next;
    for (const listener of this.shown) listener(next);
    return next;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
