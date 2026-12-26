// Posts that left the feed at a press and are still in the server's rows: answered, ended or read here, with the work on
// its way or just taken. It says only that a post is out of the list, never what became of it: an answer has a receipt
// (feedMemory.ts), anything else has none. Kept by this window alone, since the rows say it soon after.
import { useSyncExternalStore } from 'react';
import { occurrenceOf, type FeedPost } from '@kestrel/navigation';

type Occurrence = Pick<FeedPost, 'key' | 'rev'>;
export interface Leaving {
  /** When it was pressed, then when it was taken. */
  at: number;
  /** The work is on its way: the post stays drawn, out of sight, so a refusal finds everything in it as it was. */
  sending: boolean;
  /** The session of a post that waited: until the work is done it is no result either, whatever its row says by then. */
  sessionId?: string;
}

let left: ReadonlyMap<string, Leaving> = new Map();
const listeners = new Set<() => void>();

function change<T extends Occurrence>(posts: readonly T[], entryOf: ((post: T) => Leaving) | null): void {
  const next = new Map(left);
  for (const post of posts) {
    if (entryOf) next.set(occurrenceOf(post), entryOf(post));
    else next.delete(occurrenceOf(post));
  }
  left = next;
  for (const listener of listeners) listener();
}

export const leaving = {
  go: (posts: readonly FeedPost[]): void => change(posts, (post) => ({ at: Date.now(), sending: true, ...(post.type === 'waiting' ? { sessionId: post.sessionId } : {}) })),
  taken: (posts: readonly Occurrence[]): void => change(posts, () => ({ at: Date.now(), sending: false })),
  back: (posts: readonly Occurrence[]): void => change(posts, null),
  /** The rows no longer have these: the same occurrence is shown if they ever do again (marked unread somewhere else). */
  settle(listed: ReadonlySet<string>): void {
    const over = [...left].filter(([id, entry]) => !entry.sending && !listed.has(id));
    if (over.length === 0) return;
    const gone = new Set(over.map(([id]) => id));
    left = new Map([...left].filter(([id]) => !gone.has(id)));
    for (const listener of listeners) listener();
  },
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useLeaving = (): ReadonlyMap<string, Leaving> => useSyncExternalStore(subscribe, () => left);
