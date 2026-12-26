// What a press in a post does. Nothing here answers a card in a way of its own: every one goes through the action the
// card itself uses, at the session that holds it, wherever that runs. The post leaves at the click (leaving.ts); the work
// follows, and a refusal brings the post back with the reason on it and what was typed still there. Only an answer or a
// decision leaves a receipt: reading, hiding, dismissing and cancelling do not.
import type { InputCard } from '@kestrel/agent-contract/core';
import type { ReviewEnd } from '@kestrel/agent-contract/reviews';
import { fixMessage, REASON_ACTION, type ReasonDetail, type RequestAttention } from '@kestrel/agent-contract/sessions';
import { counted, type FeedKind, type FeedPost } from '@kestrel/navigation';
import { excerpt } from '../waitingAsk.ts';
import { openSession } from '../route.ts';
import { actions, appStore, drafts, focusRequests, markSeen, messageFocus, reportRefusal, submitCard, type CardAnswer } from '../store.ts';
import { CANCELLED } from '../components/cardAnswers.ts';
import { cancelRoundFindings, reviewEndActions } from '../reviewLinks.ts';
import { cancelDesign, DESIGN_CANCELLED } from '../components/DesignReview.tsx';
import { toasts } from '../toasts.ts';
import { addReceipt, feedPlace, pressRead, setPostError, type Receipt } from './feedMemory.ts';
import { keepNextStep } from './hiddenPosts.ts';
import { leaving } from './leaving.ts';
import { postName } from './postName.ts';

export interface Told { kind: FeedKind; headline: string }

type Result = Extract<FeedPost, { type: 'result' }>;
/** The sessions a post's read mark is about. */
const sessionsOf = (post: FeedPost): readonly string[] => (post.type === 'result' ? post.sessionIds : [post.sessionId]);

const NOT_SENT = 'Kestrel could not do that. Nothing was sent.';

/** The text typed in a post, by what the post is about: a renewed card finds it again. */
export const feedDraftId = (post: Pick<FeedPost, 'key'>): string => `feed:${post.key}`;

/** The work's own refusal, for actions that report it to the window's error line and answer with nothing. */
const reasonShown = (): string => appStore.get().error ?? NOT_SENT;

/** What a post kept while it waited goes with its answer. */
function forget(post: FeedPost): void {
  drafts.set(feedDraftId(post), '');
  feedPlace.replying.delete(post.key);
  feedPlace.picks.delete(post.key);
  feedPlace.reviewing.delete(post.key);
}

/** An answer or a decision was taken: its receipt is what Review handled posts has. */
function record(post: FeedPost, told: Told, text: string, card?: Receipt['card']): void {
  addReceipt({ post, kind: told.kind, headline: told.headline, text, handledAt: Date.now(), answered: true, ...(card ? { card } : {}) });
}
const say = (post: FeedPost, text: string): void => void toasts.show(`${postName(post, appStore.get())} · ${text}`);

/** The post is taken care of: out of the feed, with what was kept for it. */
function done(post: FeedPost, text: string): void {
  leaving.taken([post]);
  forget(post);
  say(post, text);
}

/** The post is back, with why. What was typed and picked in it is still there. */
export function refusedBack(post: FeedPost, reason = reasonShown()): void {
  leaving.back([post]);
  setPostError(post.key, reason);
}

/** What became of a card that answered by its own handlers (cardFollow.ts). */
export function cardAnswered(post: FeedPost, told: Told, text: string, card: Receipt['card']): void {
  record(post, told, text, card);
  done(post, text);
}
export const cardEnded = (post: FeedPost): void => done(post, 'Cancelled');

/** The post was answered, or its review cancelled, by a process of its own (the findings review). */
export function settled(post: FeedPost, told: Told, text: string, cancelled = false): void {
  setPostError(post.key, null);
  if (!cancelled) record(post, told, text);
  done(post, text);
}

/**
 * The post leaves at the press, and the work follows; refused, it is back with the reason. The work gives the reason
 * itself, or, as an action that reports to the window's error line does, undefined when refused and what it got when not.
 */
async function press(post: FeedPost, work: () => Promise<unknown>): Promise<boolean> {
  setPostError(post.key, null);
  leaving.go([post]);
  let refused: string | null;
  try {
    const result = await work();
    refused = typeof result === 'string' ? result : result === undefined ? reasonShown() : null;
  } catch (error) {
    refused = error instanceof Error ? error.message : NOT_SENT;
  }
  if (refused) refusedBack(post, refused);
  return !refused;
}

/** An answer or a decision: once taken, the post is among the handled ones. */
export async function answered(post: FeedPost, told: Told, text: string, work: () => Promise<unknown>): Promise<void> {
  if (!(await press(post, work))) return;
  record(post, told, text);
  done(post, text);
}

/** Dismissed, cancelled or put to rest: nothing was answered, so the post leaves no receipt. `text` may wait for what the work came to. */
export async function ended(post: FeedPost, text: string | (() => string), work: () => Promise<unknown>): Promise<void> {
  if (await press(post, work)) done(post, typeof text === 'string' ? text : text());
}

/** Results read at the press, with one Undo for those that were. Refused part of the way, the rest come back. */
async function readResults(posts: readonly Result[], said: string): Promise<void> {
  for (const post of posts) setPostError(post.key, null);
  leaving.go(posts);
  const work = markSeen(posts.flatMap((p) => p.sessionIds), true);
  let undone = false;
  const undo = async () => {
    undone = true;
    const { marked } = await work;
    const firstOf = (ids: readonly string[]) => posts.find((p) => p.sessionIds.some((id) => ids.includes(id)))?.key ?? null;
    // Before the request: the server's own word can bring the post back ahead of its answer.
    feedPlace.restored = firstOf(marked);
    const given = (await markSeen(marked, false)).marked;
    const back = new Set(given);
    const shown = posts.filter((p) => p.sessionIds.some((id) => back.has(id)));
    if (feedPlace.restored) feedPlace.restored = firstOf(given);
    leaving.back(shown);
  };
  const toast = toasts.show(said, undo);
  const { done: all, marked } = await work;
  const read = new Set(marked);
  const isRead = (post: Result) => !!all || post.sessionIds.every((id) => read.has(id));
  leaving.taken(posts.filter(isRead));
  const refused = posts.filter((p) => !isRead(p));
  if (refused.length === 0) return;
  leaving.back(refused);
  if (posts.length === 1) setPostError(posts[0]!.key, reasonShown());
  toasts.dismiss(toast);
  if (marked.length > 0 && !undone) toasts.show(`${counted(marked.length, 'session')} marked as read`, undo);
}

const replied = (text: string, as = 'You replied'): string => `${as} · ${excerpt(text, 120)}`;
const send = async (sessionId: string, text: string): Promise<string | null> => ((await actions.reply(sessionId, text)) === false ? reasonShown() : null);

/** One answer to the card a session waits on. */
async function sendAnswer(post: FeedPost, card: InputCard, answer: CardAnswer): Promise<string | null> {
  const refused = await actions.answerHere(post.sessionId, card.id, answer);
  // Its row may hold another card still: read again, so that one is there to answer.
  actions.loadDetail(post.sessionId, true);
  return refused;
}

export const feedActions = {
  /** One of a card's own choices, or answers to its questions. */
  answer: (post: FeedPost, told: Told, card: InputCard, answer: CardAnswer, text: string) => answered(post, told, text, () => sendAnswer(post, card, answer)),

  /** The request called off, as its card's Cancel request does. */
  cancel: (post: FeedPost, card: InputCard, text = 'Request cancelled') => ended(post, text, () => sendAnswer(post, card, CANCELLED)),

  /** Own words on a card that asks to be allowed: it is declined, and the agent is told why. */
  decline: (post: FeedPost, told: Told, card: InputCard, text: string) => answered(post, told, replied(text, card.markdown ? 'Revision requested' : 'Denied'), async () => {
    const optionId = card.options.find((o) => o.role === 'deny')?.id;
    const refused = await actions.answerHere(post.sessionId, card.id, card.kestrel ? { optionId } : { optionId, text });
    if (refused || !card.kestrel) return refused;
    // Kestrel's own card takes a choice only: the words follow as a message. The card is declined by now, so words that
    // could not be sent are left in the session's message box, after anything already written there, rather than on a
    // post that no longer waits.
    const unsent = await send(post.sessionId, text);
    if (unsent) {
      const written = drafts.get(post.sessionId);
      drafts.set(post.sessionId, written.trim() ? `${written}\n\n${text}` : text);
      reportRefusal(`Declined, but your reply was not sent. It is in the session’s message box. ${unsent}`);
    }
    return null;
  }),

  /** A next step's reply button, or words of the user's own. */
  next: (post: FeedPost, told: Told, messageId: string, text: string) => answered(post, told, replied(text), async () => {
    const accepted = await submitCard(post.sessionId, 'next', messageId, text, () => actions.reply(post.sessionId, text), (result) => result === true);
    return accepted ? null : reasonShown();
  }),
  /** Closed without an answer. The session was read by reading its question, so it does not come back as a result. */
  dismissNext: (post: FeedPost, messageId: string) => {
    let read = false;
    return ended(post, () => (read ? 'Next step dismissed. Session marked as read.' : 'Next step dismissed.'), async () => {
      if (!(await actions.cancelNextStep(post.sessionId, messageId))) return reasonShown();
      read = !!(await actions.markSessionsSeen([post.sessionId], true));
      return null;
    });
  },

  reply: (post: FeedPost, told: Told, text: string) => answered(post, told, replied(text), () => send(post.sessionId, text)),

  /** What a request's own card does when it has none here (put away, or no longer offered): the same message to the session. */
  fixRequest: (post: FeedPost, told: Told, request: RequestAttention, reason: ReasonDetail) => answered(post, told, `Asked the agent to ${REASON_ACTION[reason.reason].asked}`, () => send(post.sessionId, fixMessage(request, reason))),

  /** A review that ended without its findings: there is only closing it. */
  cancelReview: (post: FeedPost, cardId: string, end: ReviewEnd) => ended(post, 'Review cancelled', async () => ((await reviewEndActions.cancel(post.sessionId, cardId, end)) ? null : reasonShown())),

  /** The findings called off without opening them, as Cancel review on their card does. */
  cancelFindings: (post: FeedPost, cardId: string) => ended(post, 'Review cancelled', async () => ((await cancelRoundFindings(post.sessionId, cardId)) ? null : reasonShown())),
  /** The design review called off without opening it, by its card's own cancel. */
  cancelDesign: (post: FeedPost, sessionId: string, id: string) => ended(post, DESIGN_CANCELLED, () => cancelDesign(sessionId, id)),

  /** A failed run put to rest: settled as stopped, as Stop on its menu does, and read. */
  acknowledge: (post: FeedPost) => ended(post, 'Acknowledged', async () => {
    if (!(await actions.stop(post.sessionId))) return reasonShown();
    await actions.markSessionsSeen([post.sessionId], true);
    return null;
  }),

  /**
   * Mark as read. A result leaves, with Undo. Anything that waits stays until it is answered, hidden or ended, and only
   * looks read: a next step too, whose question would otherwise go with its session's unread mark.
   */
  async markRead(post: FeedPost): Promise<void> {
    if (post.type === 'result') return readResults([post], `${postName(post, appStore.get())} marked as read`);
    await mark(post, true);
  },
  markUnread: (post: FeedPost): Promise<boolean> => mark(post, false),

  /** Every result in the feed read at once, those of pages not drawn too. */
  readAll: (posts: readonly Result[]): Promise<void> => readResults(posts, `${counted(posts.length, 'result')} marked as read`),
};

/** The mark shows at the press; refused, it is as it was, and why is on the post and the window's error line. */
async function mark(post: FeedPost, read: boolean): Promise<boolean> {
  setPostError(post.key, null);
  pressRead(post.key, !read);
  // Kept first, and not read when it cannot be: a next step read without its mark goes from the feed everywhere.
  const kept = read ? await keepNextStep(post) : null;
  const taken = kept?.taken !== false && !!(await actions.markSessionsSeen(sessionsOf(post), read));
  const reason = taken ? null : reasonShown();
  if (!taken && kept?.taken) await kept.letGo?.();
  pressRead(post.key, null);
  if (reason) setPostError(post.key, reason);
  return taken;
}

/** Open a session from a post, at the card or message the post is about. */
export function openPost(post: FeedPost, sessionId: string, at: string | undefined, newTab: boolean): void {
  if (at) messageFocus.set(sessionId, at);
  // A card drawn at the conversation's foot has no row to go to: the waiting card is landed on instead.
  if (post.type === 'waiting' && post.source.type !== 'request') focusRequests.add(sessionId);
  // Asked for before the session is on the screen, and so before it is read there.
  void keepNextStep(post);
  feedPlace.opened = post.key;
  openSession(sessionId, newTab);
}
