// What a press in a post does. Nothing here answers a card in a way of its own: every one goes through the action the
// card itself uses, at the session that holds it, wherever that runs. The post becomes its receipt at the click; the
// work follows, and a refusal brings the post back with the reason on it and what was typed still there.
import type { InputCard } from '@kestrel/agent-contract/core';
import type { ReviewEnd } from '@kestrel/agent-contract/reviews';
import { fixMessage, REASON_ACTION, type ReasonDetail, type RequestAttention } from '@kestrel/agent-contract/sessions';
import { markdownToText } from '@kestrel/conversation';
import { counted, nextStepRev, postContent, type PostContent, type FeedKind, type FeedPost } from '@kestrel/navigation';
import { excerpt } from '../waitingAsk.ts';
import { openSession } from '../route.ts';
import { actions, appStore, drafts, focusRequests, markSeen, messageFocus, reportRefusal, submitCard, type CardAnswer } from '../store.ts';
import { CANCELLED } from '../components/cardAnswers.ts';
import { cancelRoundFindings, reviewEndActions } from '../reviewLinks.ts';
import { cancelDesign, DESIGN_CANCELLED } from '../components/DesignReview.tsx';
import { toasts } from '../toasts.ts';
import { addReceipt, addReceipts, feedPlace, keepNextStep, pressRead, releaseNextStep, removeReceipt, removeReceipts, setPostError, type Receipt } from './feedMemory.ts';

export interface Told { kind: FeedKind; headline: string }

const toldOf = (content: PostContent): Told => ({ kind: content.kind, headline: content.headline });

type Result = Extract<FeedPost, { type: 'result' }>;
/** What a post read here says it came to. */
export const READ = 'Read';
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

/** The post was answered by a process of its own (the findings review): only its receipt is left to show. */
export function settled(post: FeedPost, told: Told, text: string): void {
  setPostError(post.key, null);
  feedPlace.answered = post.key;
  addReceipt({ post, kind: told.kind, headline: told.headline, text, handledAt: Date.now() });
  forget(post);
}

/**
 * Show the receipt, do the work, and take the receipt back with the reason when it was refused. The work gives the
 * reason itself, or, as an action that reports to the window's error line does, undefined when refused and what it got
 * when not.
 */
export async function handle(post: FeedPost, told: Told, text: string, work: () => Promise<unknown>): Promise<boolean> {
  setPostError(post.key, null);
  feedPlace.answered = post.key;
  addReceipt({ post, kind: told.kind, headline: told.headline, text, handledAt: Date.now() });
  let refused: string | null;
  try {
    const result = await work();
    refused = typeof result === 'string' ? result : result === undefined ? reasonShown() : null;
  } catch (error) {
    refused = error instanceof Error ? error.message : NOT_SENT;
  }
  if (refused) {
    removeReceipt(post);
    setPostError(post.key, refused);
    return false;
  }
  forget(post);
  return true;
}

const replied = (text: string, as = 'You replied'): string => `${as} · ${excerpt(text, 120)}`;
const send = async (sessionId: string, text: string): Promise<string | null> => ((await actions.reply(sessionId, text)) === false ? reasonShown() : null);

export const feedActions = {
  /** One of a card's own choices, or answers to its questions. */
  answer: (post: FeedPost, told: Told, card: InputCard, answer: CardAnswer, text: string) => handle(post, told, text, async () => {
    const refused = await actions.answerHere(post.sessionId, card.id, answer);
    // Its row may hold another card still: read again, so that one is there to answer.
    actions.loadDetail(post.sessionId, true);
    return refused;
  }),

  /** The request called off, as its card's Cancel request does. */
  cancel: (post: FeedPost, told: Told, card: InputCard) => feedActions.answer(post, told, card, CANCELLED, 'Request cancelled'),

  /** Own words on a card that asks to be allowed: it is declined, and the agent is told why. */
  decline: (post: FeedPost, told: Told, card: InputCard, text: string) => handle(post, told, replied(text, card.markdown ? 'Revision requested' : 'Denied'), async () => {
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
  next: (post: FeedPost, told: Told, messageId: string, text: string) => handle(post, told, replied(text), async () => {
    const accepted = await submitCard(post.sessionId, 'next', messageId, text, () => actions.reply(post.sessionId, text), (result) => result === true);
    return accepted ? null : reasonShown();
  }),
  /** Closed without an answer. The session was read by reading its question, so it does not come back as a result. */
  dismissNext: (post: FeedPost, told: Told, messageId: string) => handle(post, told, 'Dismissed', async () => {
    if (!(await actions.cancelNextStep(post.sessionId, messageId))) return reasonShown();
    await actions.markSessionsSeen([post.sessionId], true);
    return null;
  }),

  reply: (post: FeedPost, told: Told, text: string) => handle(post, told, replied(text), () => send(post.sessionId, text)),

  /** What a request's own card does when it has none here (put away, or no longer offered): the same message to the session. */
  fixRequest: (post: FeedPost, told: Told, request: RequestAttention, reason: ReasonDetail) => handle(post, told, `Asked the agent to ${REASON_ACTION[reason.reason].asked}`, () => send(post.sessionId, fixMessage(request, reason))),

  /** A review that ended without its findings: there is only closing it. */
  cancelReview: (post: FeedPost, told: Told, cardId: string, end: ReviewEnd) => handle(post, told, 'Review cancelled', async () => ((await reviewEndActions.cancel(post.sessionId, cardId, end)) ? null : reasonShown())),

  /** The findings called off without opening them, as Cancel review on their card does. */
  cancelFindings: (post: FeedPost, told: Told, cardId: string) => handle(post, told, 'Review cancelled', async () => ((await cancelRoundFindings(post.sessionId, cardId)) ? null : reasonShown())),
  /** The design review called off without opening it, by its card's own cancel. */
  cancelDesign: (post: FeedPost, told: Told, sessionId: string, id: string) => handle(post, told, DESIGN_CANCELLED, () => cancelDesign(sessionId, id)),

  /** A failed run put to rest: settled as stopped, as Stop on its menu does, and read. */
  acknowledge: (post: FeedPost, told: Told) => handle(post, told, 'Acknowledged', async () => {
    if (!(await actions.stop(post.sessionId))) return reasonShown();
    await actions.markSessionsSeen([post.sessionId], true);
    return null;
  }),

  read: (post: Result, told: Told) => handle(post, told, READ, async () => ((await actions.markSessionsSeen(post.sessionIds, true)) ? null : reasonShown())),

  /** Mark as read on a post that waits: it stays, without its new mark, but a next step ends with its session's unread. */
  async markRead(post: FeedPost, told: Told): Promise<void> {
    if (post.type === 'result') return void (await feedActions.read(post, told));
    if (post.source.type !== 'next') return mark(post, true);
    releaseNextStep(nextStepRev(post.sessionId, post.source.messageId));
    await handle(post, told, READ, async () => ((await actions.markSessionsSeen([post.sessionId], true)) ? null : reasonShown()));
  },
  markUnread: (post: FeedPost): Promise<void> => mark(post, false),

  /** Mark as unread on a post handled here: one that was only read is live again. */
  async unread(receipt: Receipt): Promise<void> {
    const { post } = receipt;
    if (!(await actions.markSessionsSeen(sessionsOf(post), false))) return;
    if (post.type === 'result' || receipt.text === READ) removeReceipt(post);
  },

  /** Every result read at once, with one Undo. Refused part of the way, the results not read come back and the Undo is for the sessions that were. */
  async readAll(posts: readonly Result[]): Promise<void> {
    const ids = posts.flatMap((p) => p.sessionIds);
    const handledAt = Date.now();
    const { sessionsById, details } = appStore.get();
    addReceipts(posts.flatMap((post) => {
      const session = sessionsById.get(post.sessionId);
      return session ? [{ post, ...toldOf(postContent(post, details.get(session.id)?.messages, session, markdownToText)), text: READ, handledAt }] : [];
    }));
    const { done, marked } = await markSeen(ids, true);
    if (!done) {
      const read = new Set(marked);
      removeReceipts(posts.filter((p) => !p.sessionIds.every((id) => read.has(id))));
    }
    if (marked.length === 0) return;
    toasts.show(`Marked ${done ? counted(posts.length, 'result') : counted(marked.length, 'session')} as read`, async () => {
      const unread = new Set((await markSeen(marked, false)).marked);
      removeReceipts(posts.filter((p) => p.sessionIds.some((id) => unread.has(id))));
    });
  },
};

/** The mark shows at the press; refused, it is as it was, and why is on the window's error line. */
async function mark(post: FeedPost, read: boolean): Promise<void> {
  pressRead(post.key, !read);
  await actions.markSessionsSeen(sessionsOf(post), read);
  pressRead(post.key, null);
}

/** Open a session from a post, at the card or message the post is about. */
export function openPost(post: FeedPost, told: Told, sessionId: string, at: string | undefined, newTab: boolean): void {
  if (at) messageFocus.set(sessionId, at);
  // A card drawn at the conversation's foot has no row to go to: the waiting card is landed on instead.
  if (post.type === 'waiting' && post.source.type !== 'request') focusRequests.add(sessionId);
  if (post.type === 'waiting' && post.source.type === 'next') keepNextStep(nextStepRev(post.sessionId, post.source.messageId));
  // Opening a finished session reads it, as everywhere: its post says so where it was.
  if (post.type === 'result' && post.sessionIds.length === 1) addReceipt({ post, ...told, text: READ, handledAt: Date.now() });
  feedPlace.opened = post.key;
  openSession(sessionId, newTab);
}
