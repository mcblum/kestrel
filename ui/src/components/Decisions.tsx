import { InteractionCard, type InteractionCardProps } from './InteractionCard.tsx';
// An agent waiting on you: an approval, a plan to accept, or questions to answer.
import { useState } from 'react';
import { Check, CircleHelp, ClipboardList, ShieldCheck } from 'lucide-react';
import { CardRow, useInlineCards } from './InlineCard.tsx';
import type { CardQuestion, InputCard } from '@kestrel/agent-contract/model';
import { isAnsweredApproval } from '@kestrel/server/conversation-folds';
import { questionReplies } from '@kestrel/server/question-replies';
import { QuestionPairs, QuestionsAnswered } from './QuestionsAnswered.tsx';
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

/** In the transcript an answered question or plan is a receipt: one row with what was asked and the saved answer, the plan behind it. */
function ResolvedRow({ card, sessionId }: { card: InputCard; sessionId: string }) {
  return (
    <CardRow foldKey={card.id} icon={<Check aria-hidden />} label={`${card.title || PLAN_KICKER}: ${card.resolved}. Show the plan`}
      summary={<>{card.markdown && (card.title || PLAN_KICKER) === PLAN_KICKER ? null : <span className="card-row-type">{card.markdown ? 'Plan' : card.kind === 'approval' ? 'Approval' : 'Answered'} </span>}{card.title || PLAN_KICKER} · <span className="interaction-outcome">{card.resolved}</span></>}>
      {card.markdown && card.detail ? <div className="plan-body prose"><Markdown text={card.detail} sessionId={sessionId} /></div> : null}
    </CardRow>
  );
}

/** A plan to read and accept, rendered as markdown. */
function PlanCard({ card, sessionId, send, submission }: { card: InputCard; sessionId: string } & Decision) {
  return (
    <div className="decision-box plan-card" role="group" aria-label={card.title || PLAN_KICKER} data-pending-card>
      <div className="plan-body prose">
        <Markdown text={card.detail} sessionId={sessionId} />
      </div>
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
    <InteractionCard compact="wrap" title={question.question} heading={<QuestionText text={question.question} />} icon={<CircleHelp />} label={<><CircleHelp aria-hidden />Needs input</>} foldKey={card.id}
      status={{ text: 'Awaiting answer', waiting: true }} cancel={{ label: 'Cancel request', effect: 'Declines the agent’s request without answering it.' }} busy={!!submission} onExit={() => send({ cancelled: true })}
      // The typed answer, then the shell's Cancel, then Submit: Submit stays last when the footer wraps.
      footerLead={<div className="interaction-card-reply">
        <input aria-label="Type another answer" placeholder="Write another answer…" value={text} disabled={!!submission} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && typed()} />
      </div>}
      footer={<div className="interaction-card-actions">
        <button type="button" className="primary-button" disabled={!!submission || !text.trim()} onClick={typed}>Submit</button>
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
function QuestionForm({ card, questions, send, submission, shell }: { card: InputCard; questions: readonly CardQuestion[]; shell: InteractionCardProps } & Decision) {
  const [drafts, setDrafts] = useState<readonly Draft[]>(() => questions.map(() => EMPTY));
  const answers = questions.map((q, i) => answerOf(q, drafts[i] ?? EMPTY));
  const complete = answers.every((a) => a !== '');
  const submit = () => complete && send({ answers: Object.fromEntries(questions.map((q, i) => [q.question, answers[i]!])) });
  const change = (i: number, d: Draft) => setDrafts(drafts.map((old, j) => (j === i ? d : old)));
  // The questions are the body; the submit is the card's affirmative command, after its cancel.
  return (
    <InteractionCard {...shell}
      footer={<div className="interaction-card-actions">
        <button type="button" className="primary-button" disabled={!!submission || !complete} onClick={submit}>Submit</button>
      </div>}>
      <div className="decision-box question-form" role="group" aria-label={card.title} data-pending-card>
        {questions.map((q, i) => (
          <QuestionBlock key={q.question} q={q} draft={drafts[i] ?? EMPTY} disabled={!!submission} onChange={(d) => change(i, d)} onEnter={submit} />
        ))}
        <SubmissionStatus submission={submission} />
      </div>
    </InteractionCard>
  );
}

/** A card that is not a plan and has no structured questions: today's approval or question box. */
function PlainCard({ card, send, submission }: { card: InputCard } & Decision) {
  const [text, setText] = useState('');
  return (
    <div className="decision-box" role="group" aria-label={card.title} data-pending-card>
      {card.detail && <pre className="decision-detail">{card.detail}</pre>}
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
  const inline = useInlineCards();
  if (isAnsweredApproval(card)) return <ApprovalRun cards={[card]} />;
  // An answered question card pairs each question with its saved reply; a cancelled or unanswered one keeps its row.
  const replies = card.resolved ? questionReplies(card) : null;
  if (replies) return inline ? <QuestionsAnswered cardId={card.id} replies={replies} sessionId={sessionId} />
    : <InteractionCard compact icon={<CircleHelp />} title={replies.length === 1 ? 'Question & answer' : 'Questions & answers'} acknowledge><QuestionPairs cardId={card.id} replies={replies} sessionId={sessionId} /></InteractionCard>;
  if (card.resolved) return inline ? <ResolvedRow card={card} sessionId={sessionId} /> : <InteractionCard compact="wrap" icon={<Check />} title={card.title} acknowledge><Resolved card={card} sessionId={sessionId} /></InteractionCard>;
  if (isDelegationRequest(card)) return <>
    <DelegationRequest key={card.id} card={card} disabled={!!submission} onAnswer={send} />
    <SubmissionStatus submission={submission} />
  </>;
  const questions = card.questions ?? [];
  const props = { card, send, submission };
  if (!card.markdown && questions.length === 1 && !questions[0]!.multi) return <SingleQuestion key={card.id} {...props} question={questions[0]!} />;
  const content = card.markdown ? <PlanCard {...props} sessionId={sessionId} /> : <PlainCard {...props} />;
  const Icon = card.markdown ? ClipboardList : card.kind === 'approval' ? ShieldCheck : CircleHelp;
  const kind = card.markdown ? (card.title === PLAN_KICKER && !inline ? undefined : inline ? 'Plan' : PLAN_KICKER) : card.kind === 'approval' ? 'Approval needed' : 'Needs input';
  const open = card.options.length > 0 || questions.length > 0 || card.kind === 'question';
  const shell: InteractionCardProps = {
    compact: 'wrap', title: card.title || PLAN_KICKER, foldKey: card.id, icon: <Icon />, label: kind && (inline ? <><Icon aria-hidden />{kind}</> : kind),
    busy: !!submission, onExit: () => send({ cancelled: true }),
    // Waiting on an answer, the red × is the card's one Cancel at the footer's bottom left too (design/card-cancel/).
    ...(open && card.tool !== 'start_review' ? { cancel: { label: 'Cancel request', effect: 'Declines the agent’s request without answering it.' } } : { exitLabel: 'Cancel request' }),
    // Making a session a review: its Decline is the cancel, so the footer offers it once.
    exitButton: card.tool !== 'start_review',
    acknowledge: card.options.length === 0 && (!!card.markdown || (questions.length === 0 && card.kind !== 'question')),
    status: open ? { text: submission ? (submission.sent ? 'Sent' : 'Sending…') : card.markdown ? 'Awaiting review' : 'Awaiting answer', waiting: !submission } : undefined,
  };
  if (!card.markdown && questions.length > 0) return <QuestionForm key={card.id} {...props} questions={questions} shell={shell} />;
  // The card's own options are its commands: in the footer, after its cancel, the affirmative last.
  const options = card.options.length > 0 && <CardOptions card={card} variant={card.markdown ? 'explicit' : 'plain'} buttons disabled={!!submission} pendingId={submission?.optionId ?? null} onPick={(optionId, confirm) => send({ optionId, ...confirm })} />;
  return <InteractionCard key={card.id} {...shell} footer={options}>{content}</InteractionCard>;
}
