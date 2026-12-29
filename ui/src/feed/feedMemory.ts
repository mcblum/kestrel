// What this window remembers of the feed: the posts answered here, as receipts. Kept for the account in this
// browser, so a reload or Back finds the feed as it was left. A receipt never
// decides that something is done: the server's row does (navigation feed.ts), and a receipt whose post still waits after
// `RECEIPT_TRUST_MS` gives way to it. Errors and what is open are the page's own and are not stored.
import { useMemo, useSyncExternalStore } from 'react';
import { asFeedOrder, occurrenceOf, type FeedKind, type FeedOrder, type FeedPost } from '@kestrel/navigation';
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import type { Draft } from '../components/cardAnswers.ts';
import { readCardSetting, saveCardSetting, useCardSetting } from '../cardMinimized.ts';

export interface Receipt {
  post: FeedPost;
  kind: FeedKind;
  headline: string;
  /** What was done: "Allow once", "You replied · Yes, both". */
  text: string;
  handledAt: number;
  /** The card it was answered on, until its own line, which says what became of it, is `text`. */
  card?: { sessionId: string; id: string };
  /** An answer or a decision, so it is a handled post. A receipt an earlier version stored does not say (`isAnswer`). */
  answered?: true;
}

const RECEIPTS = 'feed.receipts';
const RECEIPTS_MAX = 40;
export const RECEIPT_AGE_MS = 24 * 60 * 60_000;
/** How long a receipt is taken at its word while the row still says the post waits: the answer is on its way. */
export const RECEIPT_TRUST_MS = 60_000;

const isReceipt = (v: unknown): v is Receipt => {
  const r = v as Partial<Receipt> | null;
  return typeof r === 'object' && r !== null && typeof r.text === 'string' && typeof r.headline === 'string' && typeof r.kind === 'string' && typeof r.handledAt === 'number'
    && (r.card === undefined || (typeof r.card?.sessionId === 'string' && typeof r.card.id === 'string'))
    && typeof r.post?.key === 'string' && typeof r.post.rev === 'string' && typeof r.post.sessionId === 'string' && typeof r.post.at === 'number'
    && (r.post.type === 'result' ? Array.isArray(r.post.sessionIds) : r.post.type === 'waiting' && typeof r.post.source === 'object');
};

function parseList<T>(raw: string, is: (v: unknown) => v is T): T[] {
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list.filter(is) : [];
  } catch {
    return [];
  }
}

const receiptsNow = (): Receipt[] => parseList(readCardSetting(RECEIPTS, '[]'), isReceipt);
const saveReceipts = (list: readonly Receipt[]): void => saveCardSetting(RECEIPTS, JSON.stringify(list.slice(-RECEIPTS_MAX)));

export function addReceipts(receipts: readonly Receipt[]): void {
  const ids = new Set(receipts.map((r) => occurrenceOf(r.post)));
  const now = Date.now();
  saveReceipts([...receiptsNow().filter((r) => isAnswer(r) && !ids.has(occurrenceOf(r.post)) && now - r.handledAt < RECEIPT_AGE_MS), ...receipts]);
}
export const addReceipt = (receipt: Receipt): void => addReceipts([receipt]);

/** The words an earlier version's receipt had for what is no answer: a read, a dismissal, a cancel. */
const NO_ANSWER: ReadonlySet<string> = new Set(['Read', 'Dismissed', 'Cancelled', 'Declined', 'Acknowledged', 'Request cancelled', 'Review cancelled', 'Design review cancelled']);
/** What such a receipt says, in the feed's own words, only of an answer. */
const SAID = /^(You replied|Asked the agent to) /;

/** Whether a receipt is of an answer or a decision. One that does not say is believed only where its words can mean nothing else. */
export function isAnswer({ post, text, answered }: Receipt): boolean {
  if (answered) return true;
  if (SAID.test(text)) return true;
  if (NO_ANSWER.has(text) || post.type === 'result') return false;
  // A card that ended by its own handler left its own line, which may be of a cancel as well.
  return post.source.type === 'input' || post.source.type === 'next' || post.source.type === 'review' || (post.source.type === 'suggestion' && post.source.kind === DESIGN_KIND);
}

export function useReceipts(): readonly Receipt[] {
  const raw = useCardSetting(RECEIPTS, '[]');
  return useMemo(() => parseList(raw, isReceipt), [raw]);
}

// ---- the order of the posts, kept for the account in this browser -------------------------------------------------------

const ORDER = 'feed.order';
export const useFeedOrder = (): FeedOrder => asFeedOrder(useCardSetting(ORDER, ''));
export const saveFeedOrder = (order: FeedOrder): void => saveCardSetting(ORDER, order);

// ---- why an answer was not taken, by post ------------------------------------------------------------------------------

let errors: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();

export function setPostError(key: string, reason: string | null): void {
  if ((errors.get(key) ?? null) === reason) return;
  const next = new Map(errors);
  if (reason) next.set(key, reason);
  else next.delete(key);
  errors = next;
  for (const listener of listeners) listener();
}

export const usePostError = (key: string): string | null => useSyncExternalStore((listener) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}, () => errors.get(key) ?? null);

// ---- a read mark pressed here, until the server's record has it ---------------------------------------------------------

let readPressed: ReadonlyMap<string, boolean> = new Map();

/** `unread`: how the post is drawn while its mark is on its way; null once it has arrived or was refused. */
export function pressRead(key: string, unread: boolean | null): void {
  const next = new Map(readPressed);
  if (unread === null) next.delete(key);
  else next.set(key, unread);
  readPressed = next;
  for (const listener of listeners) listener();
}

export const useReadPressed = (key: string): boolean | undefined => useSyncExternalStore((listener) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}, () => readPressed.get(key));

// ---- the user's place, kept while the page is away (a tab in the background is not drawn) ------------------------------

export const feedPlace = {
  /** The post at the top of the window and how far above it the window was, and the same as a plain scroll position. */
  anchor: null as { key: string; offset: number; top: number } | null,
  /** The post whose session was opened, for the focus. */
  opened: null as string | null,
  expanded: new Set<string>(),
  replying: new Set<string>(),
  /** Posts whose review is open over the feed. */
  reviewing: new Set<string>(),
  /** The post an Undo is bringing back, for the focus. */
  restored: null as string | null,
  /** Posts that have been near the screen: their conversations are held already, so they are drawn whole at once. */
  near: new Set<string>(),
  /** What is picked in a post's questions, by post: a refusal or a tab left and come back to finds it. */
  picks: new Map<string, readonly Draft[]>(),
  /** How many pages of results are drawn. */
  pages: 1,
  /** Which posts are shown after the end of the feed. */
  showing: null as 'handled' | 'hidden' | null,
};
