// What an answer to an agent's card says, in the one shape the server reads: shared by the card in the conversation
// (Decisions.tsx) and a post of the feed (feed/PostAnswer.tsx), so an answer is the same wherever it is given.
import type { CardQuestion, InputCard } from '@kestrel/agent-contract/core';
import type { CardAnswer } from '../store.ts';
import type { CardCancelProps } from './InteractionCard.tsx';

/** What one question has so far: the picked labels and a typed answer. */
export interface Draft {
  picked: readonly string[];
  other: string;
}
export const EMPTY_DRAFT: Draft = { picked: [], other: '' };

/** The answer a draft gives: the labels joined, with a typed answer taking the place of a single choice. */
export function answerOf(q: CardQuestion, d: Draft): string {
  const other = d.other.trim();
  if (!q.multi) return other || d.picked[0] || '';
  return [...d.picked, ...(other ? [other] : [])].join(', ');
}

/** One of a question's choices. */
export const choiceAnswer = (question: CardQuestion, label: string): CardAnswer => {
  const index = question.options.findIndex((o) => o.label === label);
  return { ...(index >= 0 ? { optionId: String(index) } : {}), answers: { [question.question]: label } };
};

/** Words of the user's own: the answer to the card's one question when it names it. */
export const typedAnswer = (question: CardQuestion | undefined, text: string): CardAnswer => ({ text: text.trim(), ...(question ? { answers: { [question.question]: text.trim() } } : {}) });

/** Every question of a card answered from its drafts; null while one still waits. */
export function draftedAnswer(questions: readonly CardQuestion[], drafts: readonly Draft[]): CardAnswer | null {
  const answers = questions.map((q, i) => answerOf(q, drafts[i] ?? EMPTY_DRAFT));
  if (answers.some((a) => a === '')) return null;
  if (questions.length === 1 && !questions[0]!.multi && !drafts[0]?.other.trim()) return choiceAnswer(questions[0]!, answers[0]!);
  return { answers: Object.fromEntries(questions.map((q, i) => [q.question, answers[i]!])) };
}

/** Calls an agent's request off without answering it. */
export const CANCEL_REQUEST: CardCancelProps = { label: 'Cancel request', effect: 'Declines the agent’s request without answering it.' };
export const CANCELLED: CardAnswer = { cancelled: true };

/** Whether the card offers Cancel request: not where one of its own options already says it (a start_review card's Decline). */
export const offersCancel = (card: Pick<InputCard, 'tool'>): boolean => card.tool !== 'start_review';
