// What a post can be answered with, by what it is about: the card's own choices, never a set of the feed's. What has a
// review of its own (a design, a review's findings) gives the one button that opens that review over the feed.
import type { InputCard, NextStep, SessionView } from '@kestrel/agent-contract/core';
import { REASON_ACTION, type ReasonDetail, type RequestAttention } from '@kestrel/agent-contract/sessions';
import type { FeedPost, PostContent } from '@kestrel/navigation';
import type { ReactNode } from 'react';
import { isDelegationRequest } from '../components/DelegationRequest.tsx';
import { CardOptions } from '../components/CardOptions.tsx';
import { answerOf, draftedAnswer, EMPTY_DRAFT, typedAnswer, type Draft } from '../components/cardAnswers.ts';
import { NextReplies, useNextStepReply } from '../components/Cards.tsx';
import { actions, useCardSubmission } from '../store.ts';
import { feedActions, type Told } from './feedActions.ts';

/** What the reply box of a post does with the words; null when the card takes none. */
export interface ReplyWays { label: string; sendLabel: string; send: (text: string) => void }

export const isQuestion = (card: InputCard | undefined): boolean => !!card && card.kind === 'question' && !card.markdown;

export function replyWays(post: FeedPost, told: Told, content: PostContent): ReplyWays | null {
  const { input, next } = content;
  const plain: ReplyWays = { label: 'Reply', sendLabel: 'Send reply', send: (text) => void feedActions.reply(post, told, text) };
  if (post.type === 'result') return plain;
  const { source } = post;
  if (source.type === 'failed' || source.type === 'request' || source.type === 'review') return plain;
  if (source.type === 'next' && next) return { label: 'Reply', sendLabel: 'Send reply', send: (text) => void feedActions.next(post, told, source.messageId, text) };
  if (input) {
    if (isDelegationRequest(input)) return null;
    if (isQuestion(input)) {
      // Several questions, or one that takes several answers, have their own field for other words, as on the card.
      const questions = input.questions ?? [];
      if (questions.length > 1 || questions[0]?.multi) return null;
      return { label: 'Your answer', sendLabel: 'Send reply', send: (text) => void feedActions.answer(post, told, input, typedAnswer(questions[0], text), `You replied · ${text}`) };
    }
    if (!input.options.some((o) => o.role === 'deny')) return null;
    return input.markdown
      ? { label: 'What should change in the plan?', sendLabel: 'Request revision', send: (text) => void feedActions.decline(post, told, input, text) }
      : { label: 'Why not, or what to do instead', sendLabel: 'Deny and reply', send: (text) => void feedActions.decline(post, told, input, text) };
  }
  // It waits on something it asked in words, on no card: an answer is its next message.
  return source.type === 'waiting' || source.type === 'input' ? plain : null;
}

interface AnswerProps {
  post: FeedPost;
  told: Told;
  content: PostContent;
  session: SessionView;
  picks: readonly Draft[];
  /** The plan is on screen whole: it is approved only once it could be read. */
  planShown: boolean;
  onShowPlan: () => void;
  /** Opens the post's review over the feed. */
  onReview: () => void;
}

function InputAnswer({ post, told, content, card, picks, planShown, onShowPlan }: AnswerProps & { card: InputCard }) {
  const submission = useCardSubmission(post.sessionId, 'input', card.id);
  const busy = !!submission;
  const questions = card.questions ?? [];
  if (isQuestion(card) && questions.length > 0) {
    if (questions.length === 1 && questions[0]!.options.length === 0) return null;
    const answer = draftedAnswer(questions, picks);
    const send = () => {
      if (answer) void feedActions.answer(post, told, card, answer, `You answered · ${questions.map((q, i) => answerOf(q, picks[i] ?? EMPTY_DRAFT)).join(' · ')}`);
    };
    return <button type="button" className="primary-button" disabled={busy || !answer} onClick={send}>{questions.length > 1 ? 'Send answers' : 'Send answer'}</button>;
  }
  const pick = (optionId: string, confirm: { confirmed?: true }) => {
    const option = card.options.find((o) => o.id === optionId);
    void feedActions.answer(post, told, card, { optionId, ...confirm }, option?.label ?? 'Answered');
  };
  // A plan is not approved unread: until all of it is on screen its one command is to show it.
  if (content.kind === 'plan' && !planShown) {
    const deny = card.options.find((o) => o.role === 'deny');
    return <>
      {deny && <button type="button" className="secondary-button" disabled={busy} onClick={() => pick(deny.id, {})}>{deny.label}</button>}
      <button type="button" className="primary-button" onClick={onShowPlan}>Read the plan</button>
    </>;
  }
  return card.options.length > 0 ? <CardOptions card={card} buttons variant={card.markdown ? 'explicit' : 'plain'} disabled={busy} pendingId={submission?.optionId ?? null} onPick={pick} /> : null;
}

/** What a request needs, handed to the agent as its own card would (that card was put away, or is no longer offered). */
function RequestAnswer({ post, told, attention }: { post: FeedPost; told: Told; attention: RequestAttention }) {
  const web = /^https?:\/\//.test(attention.url);
  const [first, ...others] = attention.reasons;
  const button = (reason: ReasonDetail, className: string) => (
    <button type="button" key={reason.reason} className={className} onClick={() => void feedActions.fixRequest(post, told, attention, reason)}>{REASON_ACTION[reason.reason].button}</button>);
  return <>
    {web && <a className="secondary-button" href={attention.url} target="_blank" rel="noreferrer">Open pull request</a>}
    {others.map((reason) => button(reason, 'secondary-button'))}
    {first && button(first, 'primary-button')}
  </>;
}

function NextAnswer({ post, told, messageId, next }: { post: FeedPost; told: Told; messageId: string; next: NextStep }) {
  const state = useNextStepReply(post.sessionId, messageId, next);
  return <NextReplies next={next} state={state} onReply={(reply) => void feedActions.next(post, told, messageId, reply)} />;
}

/** The commands at the right of a post's last row. */
export function PostAnswer(props: AnswerProps): ReactNode {
  const { post, told, content, session, onReview } = props;
  const { input, next, suggestion, round, ending } = content;
  if (post.type === 'result') return <button type="button" className="primary-button" onClick={() => void feedActions.read(post, told)}>Done</button>;
  const { source } = post;
  if (source.type === 'failed') return <button type="button" className="secondary-button" onClick={() => void feedActions.acknowledge(post, told)}>Acknowledge</button>;
  if (source.type === 'request') return <RequestAnswer post={post} told={told} attention={source.attention} />;
  if (source.type === 'review' && round) return <button type="button" className="primary-button" onClick={onReview}>Review findings</button>;
  // It ended without its findings: as on its card, there is only closing it.
  if (source.type === 'review' && ending) return <button type="button" className="secondary-button" onClick={() => void feedActions.cancelReview(post, told, ending.id, ending.end)}>Cancel review</button>;
  if (source.type === 'next' && next) return <NextAnswer post={post} told={told} messageId={source.messageId} next={next} />;
  if (input) return isDelegationRequest(input) ? null : <InputAnswer {...props} card={input} />;
  if (content.kind === 'design' && suggestion) return <button type="button" className="primary-button" onClick={onReview}>Review design</button>;
  // The row names a card the conversation held here does not have yet.
  return suggestion || source.type === 'waiting' ? null : <button type="button" className="secondary-button" onClick={() => actions.loadDetail(session.id, true, true)}>Check again</button>;
}
