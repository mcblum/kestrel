// What is drawn at the end of a conversation rather than where it was sent, and what is not.
// Three rules, all pure:
//   - A next step the agent left (its recap, question and reply buttons) belongs at the end of the
//     turn. The agent may call the tool and then go on writing, which left the box in the middle of
//     the turn with text after it (Matt, 2026-11-18). While it is still open it is drawn after the
//     last message, once the turn has ended; once answered it stays where it was sent, spent.
//   - An open design review appears at the foot as soon as it is published. Answered cards stay in the transcript.
//   - A session this one started is marked where it was started (`ChatMessage.started`). Sessions
//     started before that mark existed have none: those are listed at the end only while they
//     still need watching, so finished work does not sit under the conversation for good.
import type { ChatMessage, Link, SessionState } from '../core/model.ts';

import { DESIGN_KIND } from '../reviews/design-review.ts';
import { VERIFY_KIND } from '../reviews/verify-report.ts';

type WithDesign = Pick<ChatMessage, 'suggestion'>;
/** An open design card, or an open verify report (shared/verify-report.ts): both drawn at the foot until answered. */
export const isOpenDesignReview = (message: WithDesign): boolean =>
  (message.suggestion?.kind === DESIGN_KIND || message.suggestion?.kind === VERIFY_KIND) && message.suggestion.state === 'open';

type WithNext = Pick<ChatMessage, 'next'> & Partial<Pick<ChatMessage, 'author' | 'sentAt' | 'turnEndedAt' | 'midTurn' | 'id'>>;

/** A next step that still waits for an answer: not spent, and with replies to pick from. */
export const isOpenNextStep = (m: WithNext): boolean => Boolean(m.next && !m.next.done && m.next.replies.length > 0);

/**
 * The index of the message whose open next step is drawn at the end of the conversation, or null.
 * Wait for the question's own turn to end. A later background turn or a delayed
 * working flag must not retract a question the reader can already answer.
 */
export function nextStepAtEnd(messages: readonly WithNext[], working: boolean, displayed?: string): number | null {
  let laterTurn = false;
  // A typed reply spends every earlier question, even when a partial snapshot still
  // has the original card. Never bring one back as the working footer comes and goes.
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.author === 'you' || message.next?.done) break;
    if (isOpenNextStep(message)) {
      if (!working || laterTurn || (displayed && displayed === message.id)) return i;
      for (let start = i - 1; start >= 0; start--) {
        const m = messages[start]!;
        if (!m.midTurn && (m.author === 'you' || m.sentAt !== undefined)) return m.turnEndedAt !== undefined ? i : null;
      }
      return null;
    }
    if (!message.midTurn && message.sentAt !== undefined) laterTurn = true;
  }
  return null;
}

/** Whether the message is drawn in the transcript instead of at the conversation foot. */
export const drawnInPlace = (message: WithNext & WithDesign): boolean => !message.next?.cancelled && !isOpenNextStep(message) && !isOpenDesignReview(message);

/** The sessions marked in the conversation where they were started. */
export const markedStarts = (messages: readonly Pick<ChatMessage, 'started'>[]): Set<string> => new Set(messages.flatMap((m) => (m.started ? [m.started.sessionId] : [])));

/**
 * The links listed at the end of a session's conversation: the sessions it started that have no
 * mark in the conversation (they predate it) and are not finished. `stateOf` gives a session's
 * state, or undefined when it is gone.
 */
export function linksAtEnd<L extends Pick<Link, 'parentId' | 'childId'> & Partial<Pick<Link, 'kind'>>>(links: readonly L[], sessionId: string, marked: ReadonlySet<string>, stateOf: (id: string) => SessionState | undefined): L[] {
  return links.filter((l) => {
    // A fork was made by the user, not started by this session's agent: it is not listed here.
    if (l.parentId !== sessionId || marked.has(l.childId) || l.kind === 'fork') return false;
    const state = stateOf(l.childId);
    return state !== undefined && state !== 'done';
  });
}
