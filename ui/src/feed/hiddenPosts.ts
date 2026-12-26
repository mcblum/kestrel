// The posts hidden from the feed, as this window draws them: the server's record (store `feedHidden`, pushed whole) with
// what was pressed here laid over it until the server has taken it, so a post leaves at the click and is back, with the
// reason said, when it was refused. The next steps kept there though read are marks of
// the same record. Hiding answers, reads and ends nothing (navigation feed-hidden.ts).
import { useMemo, useSyncExternalStore } from 'react';
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import { HIDE_BATCH, hideMarks, isKept, keepMark, withMarks, type FeedPost, type HiddenPosts, type HideMark } from '@kestrel/navigation';
import { act, applyFeedHidden, appStore, call, useApp } from '../store.ts';
import { toasts } from '../toasts.ts';
import { feedPlace, setPostError } from './feedMemory.ts';
import { postName } from './postName.ts';

interface Pressed { marks: readonly HideMark[]; on: boolean }

let pressed: readonly Pressed[] = [];
/** One request at a time: a hide and its Undo reach the server in the order they were pressed. */
let sending: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();
const setPressed = (next: readonly Pressed[]): void => {
  pressed = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function useHiddenPosts(): HiddenPosts {
  const held = useApp((s) => s.feedHidden);
  const over = useSyncExternalStore(subscribe, () => pressed);
  return useMemo(() => over.reduce((hidden, p) => withMarks(hidden, p.marks, p.on), held), [held, over]);
}

/** Whether the server took them. */
async function send({ marks, on }: Pressed): Promise<boolean> {
  for (let i = 0; i < marks.length; i += HIDE_BATCH) {
    const batch = marks.slice(i, i + HIDE_BATCH);
    const taken = await act(() => call('/api/feed/hidden', { method: 'PUT', body: JSON.stringify({ marks: batch, hidden: on }) }));
    if (!taken) return false;
    // Only what was asked for: a push may have brought a later change of something else already.
    applyFeedHidden(withMarks(appStore.get().feedHidden, batch, on));
  }
  return true;
}

async function change(marks: readonly HideMark[], on: boolean): Promise<boolean> {
  const press: Pressed = { marks, on };
  setPressed([...pressed, press]);
  const sent = sending.then(() => send(press));
  sending = sent.catch(() => false);
  const done = await sent;
  setPressed(pressed.filter((p) => p !== press));
  return done;
}

/**
 * Keeps a next step's post while its session is read: for every computer, so it is asked for before the read is. `letGo`
 * takes back only a mark made here: null when it was kept already.
 */
export async function keepNextStep(post: FeedPost): Promise<{ taken: boolean; letGo: (() => Promise<boolean>) | null }> {
  if (post.type !== 'waiting' || post.source.type !== 'next' || isKept(post.sessionId, post.source.messageId, appStore.get().feedHidden)) return { taken: true, letGo: null };
  const marks = [keepMark(post.sessionId, post.source.messageId)];
  return { taken: await change(marks, true), letGo: () => change(marks, false) };
}

/** The toast that offers to show a post again, until it is shown some other way. */
const offered = new Map<string, number>();

/** What hiding leaves as it was, in a word: nothing about the post itself changes. */
export const stillSo = (post: FeedPost): string => (post.type === 'result' ? 'Still unread.'
  : post.source.type === 'review' || (post.source.type === 'suggestion' && post.source.kind === DESIGN_KIND) ? 'Review still open.' : 'Still waiting.');

export async function hidePost(post: FeedPost): Promise<void> {
  setPostError(post.key, null);
  const said = toasts.show(`${postName(post, appStore.get())} hidden. ${stillSo(post)}`, () => showPost(post));
  offered.set(post.key, said);
  if (await change(hideMarks(post), true)) return;
  toasts.dismiss(said);
  setPostError(post.key, appStore.get().error);
}

export async function showPost(post: FeedPost): Promise<void> {
  const said = offered.get(post.key);
  if (said !== undefined) toasts.dismiss(said);
  offered.delete(post.key);
  setPostError(post.key, null);
  feedPlace.restored = post.key;
  if (await change(hideMarks(post), false)) return;
  feedPlace.restored = null;
  setPostError(post.key, appStore.get().error);
}
