import { InteractionCard } from './InteractionCard.tsx';
// An agent waiting on you: an approval, a plan to accept, or questions to answer.
import { useState } from 'react';
import { Check } from 'lucide-react';
import type { CardQuestion, InputCard } from '@kestrel/server/model';
import { isAnsweredApproval } from '@kestrel/server/conversation-folds';
import { CardOptions } from './CardOptions.tsx';
import { DelegationRequest, isDelegationRequest } from './DelegationRequest.tsx';
import { ApprovalRun } from './ApprovalRun.tsx';
import { Markdown } from './Markdown.tsx';
import { SandboxOfferNote } from './SandboxAllowSetting.tsx';
import { actions, useCardSubmission, type CardAnswer } from '../store.ts';

type Decision = {
  send: (answer: CardAnswer) => void;
  submission: ReturnType<typeof useCardSubmission>;
};

function SubmissionStatus({ submission }: Pick<Decision, 'submission'>) {
  return submission && <div role="status">{submission.sent ? 'Sent' : 'Sending…'}</div>;
}

/**
 * An answered (or abandoned) question or plan: what was asked and what was chosen, as plain text.
 * A plan stays one click away. Answered approvals are one compact line instead (ApprovalRun.tsx).
 */
function Resolved({ card, sessionId }: { card: InputCard; sessionId: string }) {
  return (
    <div className="decision-box resolved">
      <p className="resolved-answer interaction-outcome">{card.resolved}</p>
      {card.markdown && card.detail && (
        <details className="plan-fold">
          <summary>Show plan</summary>
          <div className="plan-body prose">
            <Markdown text={card.detail} sessionId={sessionId} />
          </div>
        </details>
      )}
    </div>
  );
}

const PLAN_KICKER = 'Plan ready';

/** A plan to read and accept, rendered as markdown. */
function PlanCard({ card, sessionId, send, submission }: { card: InputCard; sessionId: string } & Decision) {
  return (
    <div className="decision-box plan-card" role="group" aria-label={card.title || PLAN_KICKER} data-pending-card>
      <div className="plan-body prose">
        <Markdown text={card.detail} sessionId={sessionId} />
      </div>
      <CardOptions card={card} disabled={!!submission} pendingId={submission?.optionId ?? null} onPick={(optionId, confirm) => send({ optionId, ...confirm })} />
      <SubmissionStatus submission={submission} />
    </div>
  );
}

/**
 * An agent's question, as it wrote it: Markdown (its bold, lists and code), with a single line break kept as a
 * break. A short one reads as the card's title; a long one (a recommendation with its pros and cons) is paragraphs.
 */
function QuestionText({ text }: { text: string }) {
  return <div className="decision-title decision-question prose interaction-heading"><Markdown text={text} /></div>;
}

/** A choice shown as a row: its label, what it means, and a mark when it is picked. */
function ChoiceRow({ label, description, picked, disabled, onClick }: { label: string; description?: string; picked?: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`choice-row${picked ? ' picked' : ''}`} aria-pressed={picked} disabled={disabled} onClick={onClick}>
      {picked !== undefined && <span className="choice-mark">{picked && <Check aria-hidden />}</span>}
      <span className="choice-text">
        <span className="choice-label">{label}</span>
        {description && <span className="choice-desc">{description}</span>}
      </span>
    </button>
  );
}

/** One question with one answer: a click on a row answers it. Typing another answer is still possible. */
function SingleQuestion({ card, question, send, submission }: { card: InputCard; question: CardQuestion } & Decision) {
  const [text, setText] = useState('');
  const typed = () => text.trim() && send({ text: text.trim(), answers: { [question.question]: text.trim() } });
  return (
    <InteractionCard title={question.question} heading={<QuestionText text={question.question} />} label="Needs input"
      exitLabel="Cancel request" busy={!!submission} onExit={() => send({ cancelled: true })}
      footer={<div className="interaction-card-reply">
        <input aria-label="Type another answer" placeholder="Write another answer…" value={text} disabled={!!submission} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && typed()} />
        <button type="button" className="secondary-button" disabled={!!submission || !text.trim()} onClick={typed}>Send</button>
      </div>}>
      <div className="decision-box" role="group" aria-label={card.title} data-pending-card>
        {question.header && <div className="question-header">{question.header}</div>}
        {question.options.length > 0 && <div className="choice-list">
          {question.options.map((o, i) => (
            <ChoiceRow key={o.label} label={o.label} description={o.description} disabled={!!submission} onClick={() => send({ optionId: String(i), answers: { [question.question]: o.label } })} />
          ))}
        </div>}
        <SubmissionStatus submission={submission} />
      </div>
    </InteractionCard>
  );
}

/** What one question has so far: the picked labels and a typed answer. */
interface Draft {
  picked: readonly string[];
  other: string;
}
const EMPTY: Draft = { picked: [], other: '' };

/** The answer a draft gives: the labels joined, with a typed answer taking the place of a single choice. */
function answerOf(q: CardQuestion, d: Draft): string {
  const other = d.other.trim();
  if (!q.multi) return other || d.picked[0] || '';
  return [...d.picked, ...(other ? [other] : [])].join(', ');
}

function pick(q: CardQuestion, d: Draft, label: string): Draft {
  if (!q.multi) return { picked: [label], other: '' };
  return { ...d, picked: d.picked.includes(label) ? d.picked.filter((l) => l !== label) : [...d.picked, label] };
}

/** One question inside a form: its rows behave like radio buttons or check boxes. */
function QuestionBlock({ q, draft, disabled, onChange, onEnter }: { q: CardQuestion; draft: Draft; disabled: boolean; onChange: (d: Draft) => void; onEnter: () => void }) {
  return (
    <div className="question-block" role="group" aria-label={q.question}>
      {q.header && <div className="question-header">{q.header}</div>}
      <QuestionText text={q.question} />
      {q.multi && <div className="question-hint">Pick any that apply</div>}
      {q.options.length > 0 && <div className={`choice-list ${q.multi ? 'multi' : 'single'}`}>
        {q.options.map((o) => (
          <ChoiceRow key={o.label} label={o.label} description={o.description} disabled={disabled} picked={draft.picked.includes(o.label)} onClick={() => onChange(pick(q, draft, o.label))} />
        ))}
      </div>}
      <input className="question-other" aria-label={`Other answer to: ${q.question}`} placeholder="Other…" value={draft.other} disabled={disabled} onChange={(e) => onChange(q.multi ? { ...draft, other: e.target.value } : { picked: [], other: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && onEnter()} />
    </div>
  );
}

/** Several questions, or any with several answers: pick, then submit once. */
function QuestionForm({ card, questions, send, submission }: { card: InputCard; questions: readonly CardQuestion[] } & Decision) {
  const [drafts, setDrafts] = useState<readonly Draft[]>(() => questions.map(() => EMPTY));
  const answers = questions.map((q, i) => answerOf(q, drafts[i] ?? EMPTY));
  const complete = answers.every((a) => a !== '');
  const submit = () => complete && send({ answers: Object.fromEntries(questions.map((q, i) => [q.question, answers[i]!])) });
  const change = (i: number, d: Draft) => setDrafts(drafts.map((old, j) => (j === i ? d : old)));
  return (
    <div className="decision-box question-form" role="group" aria-label={card.title} data-pending-card>
      <strong>{questions.length === 1 ? 'Your call' : `${questions.length} questions`}</strong>
      {questions.map((q, i) => (
        <QuestionBlock key={q.question} q={q} draft={drafts[i] ?? EMPTY} disabled={!!submission} onChange={(d) => change(i, d)} onEnter={submit} />
      ))}
      <div className="decision-options explicit">
        <button className="primary" disabled={!!submission || !complete} onClick={submit}>
          Submit
        </button>
      </div>
      <SubmissionStatus submission={submission} />
    </div>
  );
}

/** A card that is not a plan and has no structured questions: today's approval or question box. */
function PlainCard({ card, send, submission }: { card: InputCard } & Decision) {
  const [text, setText] = useState('');
  return (
    <div className="decision-box" role="group" aria-label={card.title} data-pending-card>
      {card.detail && <pre className="decision-detail">{card.detail}</pre>}
      <CardOptions card={card} variant="plain" disabled={!!submission} pendingId={submission?.optionId ?? null} onPick={(optionId, confirm) => send({ optionId, ...confirm })} />
      {card.sandboxOffer && <SandboxOfferNote />}
      {card.kind === 'question' && (
        <div className="decision-free">
          <input aria-label="Type another answer" placeholder="Or type another answer" value={text} disabled={!!submission} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && text.trim() && send({ text: text.trim() })} />
        </div>
      )}
      <SubmissionStatus submission={submission} />
    </div>
  );
}

/** Picks the card's shape: resolved, plan, one simple question, a question form, or plain. */
export function InputCardView({ card, sessionId }: { card: InputCard; sessionId: string }) {
  const submission = useCardSubmission(sessionId, 'input', card.id);
  const send: Decision['send'] = (answer) => void actions.answer(sessionId, card.id, answer);
  if (isAnsweredApproval(card)) return <ApprovalRun cards={[card]} />;
  if (card.resolved) return <InteractionCard title={card.title} acknowledge><Resolved card={card} sessionId={sessionId} /></InteractionCard>;
  if (isDelegationRequest(card)) return <>
    <DelegationRequest key={card.id} card={card} disabled={!!submission} onAnswer={send} />
    <SubmissionStatus submission={submission} />
  </>;
  const questions = card.questions ?? [];
  const props = { card, send, submission };
  if (!card.markdown && questions.length === 1 && !questions[0]!.multi) return <SingleQuestion key={card.id} {...props} question={questions[0]!} />;
  const content = card.markdown ? <PlanCard {...props} sessionId={sessionId} />
    : questions.length > 0 ? <QuestionForm {...props} questions={questions} />
    : <PlainCard {...props} />;
  return <InteractionCard key={card.id} title={card.title || PLAN_KICKER} label={card.markdown ? (card.title === PLAN_KICKER ? undefined : PLAN_KICKER) : card.kind === 'approval' ? 'Approval needed' : 'Needs input'} exitLabel="Cancel request" busy={!!submission}
    acknowledge={card.options.length === 0 && (!!card.markdown || (questions.length === 0 && card.kind !== 'question'))}
    onExit={() => send({ cancelled: true })}>{content}</InteractionCard>;
}
