// One live post of the feed: what happened, what is asked, and the answer, in the card shell the conversation uses. Its
// words come from the session's own conversation (navigation feed-content.ts), read only when the post is near the
// screen. Answered, it leaves the feed; its receipt is HandledPost.tsx.
import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { SessionView, Suggestion } from '@kestrel/agent-contract/core';
import type { FeedPost as Post, PostContent } from '@kestrel/navigation';
import { CANCEL_REQUEST, EMPTY_DRAFT, offersCancel, type Draft } from '../components/cardAnswers.ts';
import { NextAbout } from '../components/Cards.tsx';
import { QuestionBlock } from '../components/Decisions.tsx';
import { DelegationRequest, isDelegationRequest } from '../components/DelegationRequest.tsx';
import { DESIGN_CANCEL, DISMISS_NEXT_STEP, FINDINGS_CANCEL } from '../cardCancels.ts';
import { PageCards, TranscriptCards, type CardEnd } from '../components/InlineCard.tsx';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { RunWords } from '../components/RunRef.tsx';
import { useSessionMessages } from '../components/MirroredCards.tsx';
import { KindCard } from '../components/SuggestionCard.tsx';
import { actions, useApp, useCardSubmission } from '../store.ts';
import { followCard } from './cardFollow.ts';
import { feedActions, openPost, type Told } from './feedActions.ts';
import { feedPlace, usePostError } from './feedMemory.ts';
import { hidePost, showPost } from './hiddenPosts.ts';
import { PlanText, PostBody, usePostContent } from './PostBody.tsx';
import { usePostMenu } from './postMenu.tsx';
import { MarkReadButton, ReadMark } from './postRead.tsx';
import { usePostUnread } from './useFeed.ts';
import { isQuestion, PostAnswer, replyWays } from './PostAnswer.tsx';
import { Expander, PostMeta, PostSource, ReplyBox, ReplyLink } from './PostParts.tsx';
import { PostReview, useDesignCard, usePostFocus, useReviewOpen } from './PostReview.tsx';

const NEAR_PX = '800px';
/** A plan this long is folded until it is asked for: its commands stay near its headline. */
const PLAN_FOLD_CHARS = 900;
const PLAN_FOLD_LINES = 12;

/** Whether the post is, or has been, near the screen: only then is its conversation read. */
function useNear(key: string) {
  const ref = useRef<HTMLElement>(null);
  const [near, setNear] = useState(() => feedPlace.near.has(key) || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !ref.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      feedPlace.near.add(key);
      setNear(true);
    }, { rootMargin: `${NEAR_PX} 0px` });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [key, near]);
  return { ref, near };
}

/** One of the sets of posts opened, kept while the page is away. */
function useKept(set: Set<string>, key: string): readonly [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => set.has(key));
  return [on, (value) => {
    if (value) set.add(key);
    else set.delete(key);
    setOn(value);
  }];
}

/** The card Kestrel raised about the request a post is of, with its own commands (Fix, Not now), wherever it is held. */
function useRequestCard(post: Post): Suggestion | undefined {
  const about = post.type === 'waiting' && post.source.type === 'request' ? post.sessionId : null;
  const holder = useApp((s) => (about === null ? undefined : s.workspace?.sessions.find((x) => x.openCards?.suggestions?.some((c) => c.kind === 'pull-request' && (c.about ?? x.id) === about))));
  const messages = useSessionMessages(holder ?? { id: about ?? '' }, !!holder);
  return messages?.findLast((m) => m.suggestion?.kind === 'pull-request' && m.suggestion.state === 'open' && (m.suggestion.about ?? m.suggestion.sessionId) === about)?.suggestion;
}

const isLongPlan = (text: string): boolean => text.length > PLAN_FOLD_CHARS || text.split('\n').length > PLAN_FOLD_LINES;

function Questions({ content, picks, onPick }: { content: PostContent; picks: readonly Draft[]; onPick: (picks: readonly Draft[]) => void }) {
  const questions = content.input?.questions ?? [];
  return <>{questions.map((q, i) => (
    <QuestionBlock key={q.question} q={q} alone={questions.length === 1} draft={picks[i] ?? EMPTY_DRAFT} disabled={false} onEnter={() => undefined}
      onChange={(d) => onPick(questions.map((_, j) => (j === i ? d : picks[j] ?? EMPTY_DRAFT)))} />
  ))}</>;
}

/** Picks made in a post, kept to the choices the question still offers: a renewed card may ask differently. */
function usePicks(post: Post, content: PostContent) {
  const [held, setHeld] = useState<readonly Draft[]>(() => feedPlace.picks.get(post.key) ?? []);
  const questions = content.input?.questions;
  const picks = useMemo(() => (questions ?? []).map((q, i) => {
    const d = held[i] ?? EMPTY_DRAFT;
    return { ...d, picked: d.picked.filter((label) => q.options.some((o) => o.label === label)) };
  }), [questions, held]);
  return [picks, (next: readonly Draft[]) => {
    feedPlace.picks.set(post.key, next);
    setHeld(next);
  }] as const;
}

/** The Factories' and request cards, each its own component: content and commands, without a second frame. */
function WholeCard({ post, told, suggestion, end, beside }: { post: Post; told: Told; suggestion: Suggestion; end: { current: CardEnd | null }; /** The post's own command, in the card's row. */ beside?: ReactNode }) {
  const pressed = useCardSubmission(suggestion.sessionId, 'suggestion', suggestion.id) !== undefined;
  useEffect(() => {
    if (pressed) followCard(post, told, suggestion);
  }, [pressed, post, told, suggestion]);
  return <PageCards bare end={end} beside={beside}><KindCard sessionId={suggestion.sessionId} suggestion={suggestion} waiting={0} /></PageCards>;
}

/** The cancel of the card a post is of, where the post draws none of its own (`KindCard` does), or null where the card has none. */
function cardEndOf(post: Post, content: PostContent, design: Suggestion | undefined): CardEnd | null {
  if (post.type === 'result') return null;
  const { source } = post;
  const { input, ending, round, at } = content;
  if (input) return offersCancel(input) && !isDelegationRequest(input) ? { ...CANCEL_REQUEST, run: () => void feedActions.cancel(post, input) } : null;
  if (source.type === 'next' && content.next) return { ...DISMISS_NEXT_STEP, run: () => void feedActions.dismissNext(post, source.messageId) };
  if (design) return { ...DESIGN_CANCEL, run: () => void feedActions.cancelDesign(post, design.sessionId, design.id) };
  if (source.type !== 'review') return null;
  if (round && at) return { ...FINDINGS_CANCEL, run: () => void feedActions.cancelFindings(post, at) };
  return ending ? { ...FINDINGS_CANCEL, run: () => void feedActions.cancelReview(post, ending.id, ending.end) } : null;
}

/** That cancel, for the post's footer, and the one its menu offers: the same, or the one of the card drawn in it. */
function useCardEnd(post: Post, content: PostContent, answering: boolean): { own: CardEnd | null; drawn: RefObject<CardEnd | null>; ofMenu: () => CardEnd | null } {
  const design = useDesignCard(content);
  const drawn = useRef<CardEnd | null>(null);
  const own = answering ? cardEndOf(post, content, design) : null;
  return { own, drawn, ofMenu: () => drawn.current ?? own };
}

const hideEffect = (post: Post, hidden: boolean): string => (hidden ? 'Show this post in Feed again'
  : `Hide from Feed. ${post.type === 'result' ? 'The result stays unread.' : 'Nothing is answered: it still waits.'}`);

function LivePost({ post, session, hidden, away }: { post: Post; session: SessionView; hidden: boolean; away: boolean }) {
  const { ref, near } = useNear(post.key);
  const { content, reading, failure, read } = usePostContent(post, session, near);
  const design = useDesignCard(content);
  const [reviewing, setReviewing] = useReviewOpen(post.key);
  usePostFocus(ref, post.key, reviewing, away);
  const told = useMemo<Told>(() => ({ kind: content.kind, headline: content.headline }), [content.kind, content.headline]);
  const error = usePostError(post.key);
  const [expanded, setExpanded] = useKept(feedPlace.expanded, post.key);
  const [replying, setReplying] = useKept(feedPlace.replying, post.key);
  const [picks, setPicks] = usePicks(post, content);
  const requestCard = useRequestCard(post);
  const behind = useId();
  const { input, suggestion } = content;
  const plan = input?.markdown ? input.detail : null;
  const longPlan = plan !== null && isLongPlan(plan);
  const planShown = !longPlan || expanded;
  const delegation = input && isDelegationRequest(input) ? input : null;
  const whole = requestCard ?? (suggestion && content.kind !== 'design' ? suggestion : null);
  const ways = replyWays(post, told, content);
  // A question with nothing to pick is answered in words: its box is open as it is on the card.
  const opened = useRef(false);
  const reply = () => {
    opened.current = true;
    setReplying(true);
  };
  const inWords = post.type === 'waiting' && post.source.type === 'waiting' && read && !input;
  const wordsOnly = inWords || !!input && isQuestion(input) && !!ways && input.options.length === 0 && !input.questions?.some((q) => q.options.length > 0);
  const box = !!ways && (replying || wordsOnly);
  const answering = near && !reading;
  const { own, drawn, ofMenu } = useCardEnd(post, content, answering);
  const unread = usePostUnread(post);
  const markRead = () => {
    // The command goes with the mark while the post stays: the card keeps the focus for it.
    const card = ref.current?.querySelector<HTMLElement>('.feed-card');
    if (post.type === 'waiting' && document.activeElement?.closest('.feed-read')) card?.focus({ preventScroll: true });
    void feedActions.markRead(post);
  };
  const menu = usePostMenu({
    headline: content.headline, sessionId: session.id, unread, end: ofMenu,
    open: () => openPost(post, session.id, content.at, false),
    read: (on) => (on ? markRead() : void feedActions.markUnread(post)),
    hide: { hidden, effect: hideEffect(post, hidden), press: () => void (hidden ? showPost(post) : hidePost(post)) },
  });
  // A request's card has a row of commands of its own: Reply stands in it, not on a second one under it.
  const replyLink = ways && !box && answering ? <ReplyLink onClick={reply} /> : null;
  const lead = <span className="feed-lead">
    {own && <button type="button" className="link-button feed-link" title={own.effect} onClick={own.run}>{own.label}</button>}
    {!requestCard && replyLink}
    {(content.details || (longPlan && expanded)) && <Expander open={expanded} more="More context" controls={behind} onClick={() => setExpanded(!expanded)} />}
  </span>;
  const answer = post.type === 'waiting' && answering && !box && !whole && !delegation && (
    <PostAnswer post={post} told={told} content={content} session={session} picks={picks} planShown={planShown} onShowPlan={() => setExpanded(true)} onReview={() => setReviewing(true)} />
  );
  return (
    <article ref={ref} className={`feed-post ${unread ? 'feed-unread' : 'feed-was-read'}`} data-post={post.key} hidden={away} onContextMenu={menu.onContextMenu}>
      {/* Before the card, so a review that closes gives the focus back while the card is still there to keep it. */}
      {reviewing && !away && <PostReview post={post} told={told} content={content} design={design} close={() => setReviewing(false)} />}
      <InteractionCard title={content.headline} heading={<RunWords text={content.headline} />} minimizable={false} busy={reading} className="feed-card"
        label={<PostSource post={post} session={session} at={content.at} />}
        headerAction={<><span className="feed-state"><PostMeta at={post.at} kind={content.kind} unread={unread} /><ReadMark unread={unread} /></span>{menu.control}</>}
        footerLead={lead} footer={<>{unread && <MarkReadButton onRead={markRead} />}{answer && <div className="interaction-card-actions">{answer}</div>}</>}>
        <PostBody post={post} content={content} session={session} near={near} quiet={!!requestCard} onReview={() => setReviewing(true)}>
          {plan !== null && <PlanText text={plan} headline={content.headline} sessionId={session.id} open={planShown} />}
          {isQuestion(input) && !box && <Questions content={content} picks={picks} onPick={setPicks} />}
          <div id={behind} hidden={!expanded || !content.details}>{expanded && content.details && <div className="feed-details prose"><Markdown text={content.details} sessionId={session.id} runs /></div>}</div>
          {delegation && <PageCards bare end={drawn}><DelegationRequest key={delegation.id} card={delegation} disabled={false} onAnswer={(a) => void (a.cancelled ? feedActions.cancel(post, delegation, 'Delegation cancelled')
            : feedActions.answer(post, told, delegation, a, a.optionId === 'allow' ? 'Started' : delegation.options.find((o) => o.id === a.optionId)?.label ?? 'Answered'))} /></PageCards>}
          {content.next && <NextAbout about={content.next.about} />}
          {whole && <WholeCard key={whole.id} post={post} told={told} suggestion={whole} end={drawn} beside={requestCard && replyLink} />}
          {reading && <p className="feed-quiet" role="status">Loading…</p>}
          {failure && <p className="qrow-error" role="alert">This session’s conversation could not be read. <button type="button" className="link-button" onClick={() => actions.loadDetail(session.id, true, true)}>Try again</button></p>}
          {error && <p className="qrow-error" role="alert">{error}</p>}
          {box && ways && <ReplyBox post={post} label={ways.label} sendLabel={ways.sendLabel} onSend={ways.send} opened={opened.current} onCancel={wordsOnly ? undefined : () => setReplying(false)} />}
        </PostBody>
      </InteractionCard>
    </article>
  );
}

/** One whose session has left this workspace shows nothing. */
export const FeedPost = memo(function FeedPost({ post, hidden = false, away = false }: { post: Post; /** Shown among the hidden posts. */ hidden?: boolean; /** Pressed, and its work on its way: drawn out of sight. */ away?: boolean }) {
  const session = useApp((s) => s.sessionsById.get(post.sessionId));
  if (!session) return null;
  return <TranscriptCards scope={`feed:${post.key}`}><LivePost key={post.key} post={post} session={session} hidden={hidden} away={away} /></TranscriptCards>;
});
