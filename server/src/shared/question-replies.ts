// What was answered to each question of an answered question card, for its receipt in the transcript
// (design/transcript-cards/answered). Read from what was saved and nothing else: the card's `answers` where it
// has them, or, for a card answered before they were kept, its saved line `Question → Answer; Question → Answer`
// read against the card's own questions. What cannot be read from either is left empty, never guessed.
import type { CardQuestion, InputCard } from '@kestrel/agent-contract/model';

/** One question and its saved reply; `null` when nothing saved says what it was. */
export interface QuestionReply {
  question: CardQuestion;
  reply: string | null;
}

type Answered = Pick<InputCard, 'questions' | 'resolved' | 'answers' | 'markdown'>;

const ARROW = ' → ';
const BETWEEN = '; ';

/**
 * Each question with its saved reply, in the card's order, or `null` when the card is not an answered question
 * card (still open, cancelled, closed unanswered, a plan or an approval): those keep their own receipt.
 */
export function questionReplies(card: Answered): QuestionReply[] | null {
  const questions = card.questions ?? [];
  if (!card.resolved || card.markdown || questions.length === 0) return null;
  const replies = card.answers ? fromAnswers(questions, card.answers) : fromLabel(questions, card.resolved);
  return replies.some((r) => r.reply !== null) ? replies : null;
}

function fromAnswers(questions: readonly CardQuestion[], answers: Readonly<Record<string, string>>): QuestionReply[] {
  return questions.map((question) => {
    const reply = Object.hasOwn(answers, question.question) ? answers[question.question]! : null;
    return { question, reply };
  });
}

/**
 * The saved line of an older card (`answersLabel` in runtime/record.ts), read only where each question's own
 * text starts its part, in order. A line cut short keeps the part it has, as saved (it ends with "…").
 */
function fromLabel(questions: readonly CardQuestion[], label: string): QuestionReply[] {
  let at = 0;
  let lost = false;
  return questions.map((question, i) => {
    const head = `${question.question}${ARROW}`;
    if (lost || !label.startsWith(head, at)) {
      lost = true;
      return { question, reply: null };
    }
    const start = at + head.length;
    const next = questions[i + 1];
    const end = next ? label.indexOf(`${BETWEEN}${next.question}${ARROW}`, start) : label.length;
    const stop = end >= 0 ? end : next ? cutInHead(label, start, `${BETWEEN}${next.question}${ARROW}`) : label.length;
    at = stop + BETWEEN.length;
    if (end < 0) lost = true;
    return { question, reply: label.slice(start, stop) };
  });
}

const CUT = '…';

/** Where a line cut short inside the next question's own head ends the reply before it, or the line's end. */
function cutInHead(label: string, from: number, head: string): number {
  if (!label.endsWith(CUT)) return label.length;
  const kept = label.slice(0, -CUT.length);
  for (let i = Math.max(from, kept.length - head.length); i < kept.length; i++) {
    if (head.startsWith(kept.slice(i))) return i;
  }
  return label.length;
}

/** The first paragraph of a question, and whether there is more to read after it. */
export function questionLead(text: string): { lead: string; rest: string } {
  const trimmed = text.trim();
  const split = trimmed.search(/\n\s*\n/);
  if (split < 0) return { lead: trimmed, rest: '' };
  return { lead: trimmed.slice(0, split).trim(), rest: trimmed.slice(split).trim() };
}
