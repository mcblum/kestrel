// An answered question card in the transcript: "Questions & answers" (design/transcript-cards/answered). The whole
// header folds it, remembered per session and message; each question is an outlined prompt with its saved reply
// as plain text under it, divided from the next. A long question shows its first paragraph, the rest one click
// away. Replies come from what was saved (shared/question-replies.ts), never guessed.
import { useId } from 'react';
import { ChevronDown, CircleCheck, CircleHelp } from 'lucide-react';
import { questionLead, type QuestionReply } from '@kestrel/server/question-replies';
import { useResultFocus, useTranscriptFold } from './InlineCard.tsx';
import { Markdown } from './Markdown.tsx';
import '../styles/questions-answered.css';

const NO_REPLY = 'No saved reply';

function headingOf(count: number): string {
  return count === 1 ? 'Question & answer' : 'Questions & answers';
}

function QuestionPrompt({ text, foldKey, sessionId }: { text: string; foldKey: string; sessionId: string }) {
  const { lead, rest } = questionLead(text);
  const [short, setShort] = useTranscriptFold(foldKey, true);
  const more = useId();
  return (
    <dt className="qa-prompt">
      <CircleHelp aria-hidden />
      <div className="qa-question">
        <span className="visually-hidden">Question. </span>
        <div className="prose"><Markdown text={lead} sessionId={sessionId} /></div>
        {rest && <div className="prose qa-more" id={more} hidden={short}><Markdown text={rest} sessionId={sessionId} /></div>}
        {rest && <button type="button" className="qa-read" aria-expanded={!short} aria-controls={more} onClick={() => setShort(!short)}>{short ? 'Read full question' : 'Show less'}</button>}
      </div>
    </dt>
  );
}

/** The questions as outlined prompts, each with its saved reply under it. */
export function QuestionPairs({ cardId, replies, sessionId }: { cardId: string; replies: readonly QuestionReply[]; sessionId: string }) {
  return (
    <dl className="qa-pairs">
      {replies.map(({ question, reply }, i) => (
        <div className="qa-pair" key={`${i}:${question.question}`}>
          <QuestionPrompt text={question.question} foldKey={`${cardId}:question:${i}`} sessionId={sessionId} />
          <dd className={`qa-reply${reply === null ? ' qa-missing' : ''}`}><span className="visually-hidden">Reply. </span>{reply ?? NO_REPLY}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The receipt in the transcript: one header that folds it, then the pairs. */
export function QuestionsAnswered({ cardId, replies, sessionId }: { cardId: string; replies: readonly QuestionReply[]; sessionId: string }) {
  const [folded, setFolded] = useTranscriptFold(`${cardId}:answers`, false);
  const root = useResultFocus();
  const body = useId();
  const heading = headingOf(replies.length);
  return (
    <section ref={root} tabIndex={-1} className="interaction-card interaction-card-inline qa-receipt" aria-label={heading}>
      <button type="button" className="qa-head" aria-expanded={!folded} aria-controls={body} onClick={() => setFolded(!folded)}>
        <CircleCheck aria-hidden />
        <span className="qa-title">{heading}</span>
        <span className="qa-count">{replies.length === 1 ? '1 question' : `${replies.length} questions`}</span>
        <ChevronDown className="qa-chevron" aria-hidden />
      </button>
      <div id={body} hidden={folded}>
        <QuestionPairs cardId={cardId} replies={replies} sessionId={sessionId} />
      </div>
    </section>
  );
}
