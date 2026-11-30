// A jump asked of a conversation that is open now (Show in thread on a review finding; issue 138): the session's page
// listens while it is on screen and scrolls its list to the message, by id, wherever that row is (the list draws only
// the rows near the screen; MessageList.tsx `scrollToMessage`). A session being opened instead is asked through
// `messageFocus` (store.ts), which its page reads once as it lands. View state, not server data.

/** Scroll to message `at`, then bring the element `focus` (a selector inside it) to the middle; false when `at` is not in the list. */
export type JumpListener = (at: string, focus?: string) => boolean;

const listeners = new Map<string, JumpListener>();

/** The open page of `sessionId` takes its jumps; the function returned stops it. */
export function listenForJumps(sessionId: string, listener: JumpListener): () => void {
  listeners.set(sessionId, listener);
  return () => {
    if (listeners.get(sessionId) === listener) listeners.delete(sessionId);
  };
}

/** Ask the open page of `sessionId` to scroll to its message `at`. False when no page of it is open or `at` is not there. */
export function jumpTo(sessionId: string, at: string, focus?: string): boolean {
  return listeners.get(sessionId)?.(at, focus) ?? false;
}

/** The selector of one finding on one review card (`data-card` on the card, `data-finding` on the finding). */
export function findingSelector(card: string, finding: string, escape: (s: string) => string = CSS.escape): string {
  return `[data-card="${escape(card)}"] [data-finding="${escape(finding)}"]`;
}
