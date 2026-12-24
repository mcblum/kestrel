// What a window asks the seen record to mark as its tabs come in front (Matt, 2026-12-23: "the lead is supposed to
// report"). Opening a session reads it and what is under it (`readOnOpen`), once per session and activity. A session
// marked unread on purpose, in this window or from another device, while a tab stays in front stays unread until a tab
// is opened again: the window never writes a read mark over an unread one the user just asked for. The window's tab
// store holds one of these and sends what `next` returns; this only decides.
import type { Seen } from '@kestrel/agent-contract/core';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import { nextToAsk, readOnOpen, settledLooks, type ReadAlongInput } from './read-along.ts';

/** What to ask the record to mark, and the keys to give back to `failed` if the request fails. */
export interface LooksToAsk { ids: string[]; keys: string[] }

const NOTHING: LooksToAsk = { ids: [], keys: [] };

export class OpenLooks {
  /** The looks asked for and not yet taken by the record. */
  private readonly asked = new Set<string>();
  /** Sessions held unread: by hand here (null, until another tab is in front), or from elsewhere (as it stood then, until it does something more). */
  private readonly held = new Map<string, number | null>();
  private front: string | null = null;
  /** The tab in front has changed and has not been looked at yet. */
  private opening = false;
  /** The record as it was when last asked, to tell a mark just made from one that was there. */
  private seen: Seen | null = null;

  /**
   * The next request's worth for the session in front. Call it whenever the tabs, the workspace or the seen record
   * change, and when the window gets the focus; `focused` false asks for nothing.
   */
  next(front: string | null, focused: boolean, input: ReadAlongInput, seen: Seen): LooksToAsk {
    for (const key of settledLooks(this.asked, input.sessions, seen)) this.asked.delete(key);
    if (front !== this.front) {
      this.front = front;
      this.opening = true;
      this.held.clear();
    }
    const before = this.seen;
    this.seen = seen;
    if (front === null) return NOTHING;
    const byId = new Map(input.sessions.map((s) => [s.id, s]));
    const activity = (id: string): number | undefined => { const session = byId.get(id); return session && activityAt(session); };
    // Something more happened in a session held from elsewhere: that is new, and read like any other.
    for (const [id, at] of this.held) if (at !== null && activity(id) !== at) this.held.delete(id);
    let ids = readOnOpen(front, input, seen, new Set(this.held.keys()));
    if (!this.opening) {
      // Just marked unread on purpose (the record now says 0) with this tab already in front, focused or not.
      const marked = ids.filter((id) => seen[id] === 0 && before?.[id] !== 0);
      for (const id of marked) this.held.set(id, activity(id)!);
      if (marked.length > 0) ids = readOnOpen(front, input, seen, new Set(this.held.keys()));
    }
    if (!focused) return NOTHING;
    this.opening = false;
    const next = nextToAsk(ids, input.sessions, this.asked);
    for (const key of next.keys) this.asked.add(key);
    return next;
  }

  /** A request did not go through: its looks are asked for again. */
  failed(keys: readonly string[]): void {
    for (const key of keys) this.asked.delete(key);
  }

  /** Marked by hand in this window: unread, it stays so until another tab is in front; read, it is held no longer. */
  markedByHand(sessionId: string, unread: boolean): void {
    for (const key of this.asked) if (key.startsWith(`${sessionId}:`)) this.asked.delete(key);
    if (unread) this.held.set(sessionId, null);
    else this.held.delete(sessionId);
  }
}
