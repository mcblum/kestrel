// The posts hidden from the feed, as this window draws them: the server's record (store `feedHidden`, pushed whole) with
// what was pressed here laid over it until the server has taken it, so a post leaves at the click and is back, with the
// reason said, when it was refused. Hiding answers, reads and ends nothing (navigation feed-hidden.ts).
import { useMemo, useSyncExternalStore } from 'react';
import { HIDE_BATCH, hideMarks, withMarks, type FeedPost, type HiddenPosts, type HideMark } from '@kestrel/navigation';
import { act, applyFeedHidden, appStore, call, useApp } from '../store.ts';
import { toasts } from '../toasts.ts';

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

export async function hidePost(post: FeedPost): Promise<void> {
  const marks = hideMarks(post);
  const said = toasts.show('Hidden from Feed', () => void change(marks, false));
  if (!(await change(marks, true))) toasts.dismiss(said);
}

export const showPost = (post: FeedPost): Promise<boolean> => change(hideMarks(post), false);
