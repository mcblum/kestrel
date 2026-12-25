// What this window remembers of the feed: the posts handled here, as receipts, and the next steps opened and not yet
// answered. Kept for the account in this browser, so a reload or Back finds the feed as it was left. A receipt never
// decides that something is done: the server's row does (navigation feed.ts), and a receipt whose post still waits after
// `RECEIPT_TRUST_MS` gives way to it. Errors and what is open are the page's own and are not stored.
import { useMemo, useSyncExternalStore } from 'react';
import { occurrenceOf, type FeedKind, type FeedPost } from '@kestrel/navigation';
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
  /** Out of the feed itself since it was caught up: found under Review handled posts. */
  past?: true;
}

const RECEIPTS = 'feed.receipts';
const KEPT = 'feed.kept-next-steps';
const RECEIPTS_MAX = 40;
const KEPT_MAX = 100;
const RECEIPT_AGE_MS = 24 * 60 * 60_000;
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
  saveReceipts([...receiptsNow().filter((r) => !ids.has(occurrenceOf(r.post)) && now - r.handledAt < RECEIPT_AGE_MS), ...receipts]);
}
export const addReceipt = (receipt: Receipt): void => addReceipts([receipt]);

export function removeReceipts(posts: readonly Pick<FeedPost, 'key' | 'rev'>[]): void {
  const ids = new Set(posts.map(occurrenceOf));
  saveReceipts(receiptsNow().filter((r) => !ids.has(occurrenceOf(r.post))));
}
export const removeReceipt = (post: Pick<FeedPost, 'key' | 'rev'>): void => removeReceipts([post]);

/** The feed is caught up: what was handled leaves it for Review handled posts. */
export function retireReceipts(): void {
  const list = receiptsNow();
  if (list.some((r) => !r.past)) saveReceipts(list.map((r) => ({ ...r, past: true as const })));
}

export function useReceipts(): readonly Receipt[] {
  const raw = useCardSetting(RECEIPTS, '[]');
  return useMemo(() => parseList(raw, isReceipt), [raw]);
}

const isText = (v: unknown): v is string => typeof v === 'string';

/** A next step was opened from the feed: reading it is not answering it, so its post stays. */
export function keepNextStep(rev: string): void {
  const list = parseList(readCardSetting(KEPT, '[]'), isText);
  if (!list.includes(rev)) saveCardSetting(KEPT, JSON.stringify([...list, rev].slice(-KEPT_MAX)));
}

/** It was marked read: the question goes with its session's unread mark, as one never opened does. */
export function releaseNextStep(rev: string): void {
  const list = parseList(readCardSetting(KEPT, '[]'), isText);
  if (list.includes(rev)) saveCardSetting(KEPT, JSON.stringify(list.filter((r) => r !== rev)));
}

export function useKeptNextSteps(): ReadonlySet<string> {
  const raw = useCardSetting(KEPT, '[]');
  return useMemo(() => new Set(parseList(raw, isText)), [raw]);
}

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
  /** The post answered just now, for the focus: its receipt takes it. */
  answered: null as string | null,
  /** Posts that have been near the screen: their conversations are held already, so they are drawn whole at once. */
  near: new Set<string>(),
  /** What is picked in a post's questions, by post: a refusal or a tab left and come back to finds it. */
  picks: new Map<string, readonly Draft[]>(),
  pages: { waiting: 1, results: 1 },
  /** The hidden posts are shown at the end of the feed. */
  showingHidden: false,
};
