// One post of the feed: what happened, what is asked, and the answer, in the card shell the conversation uses. Its words
// come from the session's own conversation (navigation feed-content.ts), read only when the post is near the screen.
// Handled, it is its receipt in the same place, with the post still there to read.
import { CircleCheck } from 'lucide-react';
import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { SessionView, Suggestion } from '@kestrel/agent-contract/core';
import { postContent, type FeedPost as Post, type PostContent } from '@kestrel/navigation';
import { markdownToText } from '@kestrel/conversation';
import { CANCEL_REQUEST, EMPTY_DRAFT, offersCancel, type Draft } from '../components/cardAnswers.ts';
import { DISMISS_NEXT, NextAbout } from '../components/Cards.tsx';
import { QuestionBlock } from '../components/Decisions.tsx';
import { DelegationRequest, isDelegationRequest } from '../components/DelegationRequest.tsx';
import { DESIGN_CANCEL, FINDINGS_CANCEL } from '../cardCancels.ts';
import { PageCards, TranscriptCards, type CardEnd } from '../components/InlineCard.tsx';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { useSessionMessages } from '../components/MirroredCards.tsx';
import { SandboxOfferNote } from '../components/SandboxAllowSetting.tsx';
import { KindCard } from '../components/SuggestionCard.tsx';
import { CommandDetail } from '../pages/ApprovalDecision.tsx';
import { actions, useApp, useCardSubmission } from '../store.ts';
import { feedActions, openPost, READ, type Told } from './feedActions.ts';
import { addReceipt, feedPlace, usePostError, type Receipt } from './feedMemory.ts';
import { hidePost, showPost } from './hiddenPosts.ts';
import { usePostMenu } from './postMenu.tsx';
import { usePostUnread } from './useFeed.ts';
import { isQuestion, PostAnswer, replyWays } from './PostAnswer.tsx';
import { Expander, filePictures, PostMeta, PostPictures, PostPieces, PostSource, ReplyBox, ReplyLink } from './PostParts.tsx';
import { DesignPictures, PostReview, useDesignCard, usePostFocus, useReviewOpen } from './PostReview.tsx';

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

/** What the post says, and whether its session has been read yet. */
function usePostContent(post: Post, session: SessionView, near: boolean) {
  const messages = useSessionMessages(session, near);
  const failure = useApp((s) => (near && !messages ? s.detailFailures.get(session.id) : undefined));
  const content = useMemo(() => postContent(post, messages, session, markdownToText), [post, messages, session]);
  const { source } = post.type === 'waiting' ? post : { source: null };
  // The row can say a card waits before the conversation held here has it: read once more, past the cache.
  const missing = !!messages && !!source && ((source.type === 'input' && !content.input) || (source.type === 'suggestion' && !content.suggestion) || (source.type === 'next' && !content.next) || (source.type === 'review' && !!source.cardId && !content.round));
  const asked = post.rev;
  useEffect(() => {
    if (missing) actions.loadDetail(session.id, true, true);
  }, [missing, session.id, asked]);
  return { content, reading: near && !messages && !failure, failure, read: !!messages };
}

/** The Factories' and request cards, each its own component: content and commands, without a second frame. */
function WholeCard({ post, told, suggestion, end }: { post: Post; told: Told; suggestion: Suggestion; end: { current: CardEnd | null } }) {
  const submission = useCardSubmission(suggestion.sessionId, 'suggestion', suggestion.id);
  const putAway = useApp((s) => s.putAway.has(suggestion.id));
  // It answers by its own handlers, which put the card away once the answer is taken and bring it back when it is not.
  // From the press to the refusal the post is on its way to its receipt; without one, its receipt is what stays.
  const pressed = useRef(false);
  pressed.current = submission !== undefined || putAway || (pressed.current && suggestion.state !== 'open');
  const sent = submission ? submission.sent === true : pressed.current;
  const chose = useRef(true);
  if (submission) chose.current = submission.optionId !== undefined;
  const keep = useRef(() => undefined as void);
  keep.current = () => {
    feedPlace.answered = post.key;
    addReceipt({ post, ...told, text: suggestion.line ?? (chose.current ? 'Answered' : 'Cancelled'), handledAt: Date.now(), ...(suggestion.line ? {} : { card: { sessionId: suggestion.sessionId, id: suggestion.id } }) });
  };
  const kept = useRef(false);
  useEffect(() => {
    if (!sent || kept.current) return;
    kept.current = true;
    keep.current();
  }, [sent]);
  // The news that it was answered can reach the row before the answer's own reply: the post goes then.
  useEffect(() => () => {
    if (pressed.current && !kept.current) keep.current();
  }, []);
  return <PageCards bare end={end}><KindCard sessionId={suggestion.sessionId} suggestion={suggestion} waiting={0} /></PageCards>;
}

/** The card Kestrel raised about the request a post is of, with its own commands (Fix, Not now), wherever it is held. */
function useRequestCard(post: Post): Suggestion | undefined {
  const about = post.type === 'waiting' && post.source.type === 'request' ? post.sessionId : null;
  const holder = useApp((s) => (about === null ? undefined : s.workspace?.sessions.find((x) => x.openCards?.suggestions?.some((c) => c.kind === 'pull-request' && (c.about ?? x.id) === about))));
  const messages = useSessionMessages(holder ?? { id: about ?? '' }, !!holder);
  return messages?.findLast((m) => m.suggestion?.kind === 'pull-request' && m.suggestion.state === 'open' && (m.suggestion.about ?? m.suggestion.sessionId) === about)?.suggestion;
}

/** A plan under a headline that is its own title: the title is not said twice. */
function PlanText({ text, headline, sessionId, open }: { text: string; headline: string; sessionId: string; open: boolean }) {
  const [first = '', ...rest] = text.trimStart().split('\n');
  const body = /^#{1,6}\s/.test(first) && markdownToText(first).trim() === headline ? rest.join('\n') : text;
  return <div className={`feed-plan prose${open ? '' : ' folded'}`} inert={!open}><Markdown text={body} sessionId={sessionId} /></div>;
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

/** The words, the pictures and the command: what a post says before anything is opened. */
function PostBody({ post, content, session, near, told, quiet = false, onReview, children }: { /** Its card says what it is about itself. */ quiet?: boolean; post: Post; content: PostContent; session: SessionView; near: boolean; told: Told; onReview?: () => void; children?: ReactNode }) {
  const design = useDesignCard(content) ?? (content.kind === 'design' ? content.suggestion : undefined);
  const pictures = useMemo(() => filePictures(session.id, content.pictures), [content.pictures, session.id]);
  const { input } = content;
  const command = input && !input.markdown && !isDelegationRequest(input) && !(input.questions?.length) ? input.detail : '';
  return <>
    {content.context && !quiet && <div className="feed-context prose"><Markdown text={content.context} sessionId={session.id} /></div>}
    {design ? <DesignPictures suggestion={design} {...(onReview ? { onOpen: onReview } : {})} /> : <PostPictures pictures={pictures} />}
    {command && command.trim() !== content.headline && command !== content.context && <CommandDetail text={command} more="link-button" />}
    {input?.sandboxOffer && <SandboxOfferNote />}
    {post.type === 'result' && <PostPieces post={post} told={told} reading={near} />}
    {children}
  </>;
}

/** The cancel of the card a post is of, for its menu, or null where the card has none. Each is that card's own. */
function useCardEnd(post: Post, told: Told, content: PostContent, drawn: RefObject<CardEnd | null>, answering: boolean): () => CardEnd | null {
  const design = useDesignCard(content);
  return () => {
    if (drawn.current) return drawn.current;
    if (post.type === 'result' || !answering) return null;
    const { source } = post;
    const { input, ending, round, at } = content;
    if (input) return offersCancel(input) && !isDelegationRequest(input) ? { ...CANCEL_REQUEST, run: () => void feedActions.cancel(post, told, input) } : null;
    if (source.type === 'next' && content.next) return { ...DISMISS_NEXT, run: () => void feedActions.dismissNext(post, told, source.messageId) };
    if (design) return { ...DESIGN_CANCEL, run: () => void feedActions.cancelDesign(post, told, design.sessionId, design.id) };
    if (source.type !== 'review') return null;
    if (round && at) return { ...FINDINGS_CANCEL, run: () => void feedActions.cancelFindings(post, told, at) };
    return ending ? { ...FINDINGS_CANCEL, run: () => void feedActions.cancelReview(post, told, ending.id, ending.end) } : null;
  };
}

function LivePost({ post, session, hidden }: { post: Post; session: SessionView; hidden: boolean }) {
  const { ref, near } = useNear(post.key);
  const { content, reading, failure, read } = usePostContent(post, session, near);
  const design = useDesignCard(content);
  const [reviewing, setReviewing] = useReviewOpen(post.key);
  usePostFocus(ref, post.key, reviewing);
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
  const cancellable = input && !delegation && offersCancel(input) ? input : null;
  const box = !!ways && (replying || wordsOnly);
  const answering = near && !reading;
  const next = post.type === 'waiting' && post.source.type === 'next' ? post.source.messageId : null;
  const drawnEnd = useRef<CardEnd | null>(null);
  const end = useCardEnd(post, told, content, drawnEnd, answering);
  const unread = usePostUnread(post);
  const menu = usePostMenu({
    headline: content.headline, unread, end,
    open: () => openPost(post, told, session.id, content.at, false),
    read: (on) => void (on ? feedActions.markRead(post, told) : feedActions.markUnread(post)),
    hide: { hidden, press: () => void (hidden ? showPost(post) : hidePost(post)) },
  });
  const lead = <span className="feed-lead">
    {hidden && <button type="button" className="link-button feed-link" onClick={() => void showPost(post)}>Show in feed</button>}
    {(content.details || (longPlan && expanded)) && <Expander open={expanded} more="More context" controls={behind} onClick={() => setExpanded(!expanded)} />}
    {ways && !box && answering && <ReplyLink onClick={reply} />}
    {next && content.next && answering && <button type="button" className="link-button feed-link" title={DISMISS_NEXT.effect} onClick={() => void feedActions.dismissNext(post, told, next)}>{DISMISS_NEXT.label}</button>}
    {cancellable && answering && <button type="button" className="link-button feed-link" title={CANCEL_REQUEST.effect} onClick={() => void feedActions.cancel(post, told, cancellable)}>{CANCEL_REQUEST.label}</button>}
  </span>;
  const answer = answering && !box && !whole && !delegation && (
    <PostAnswer post={post} told={told} content={content} session={session} picks={picks} planShown={planShown} onShowPlan={() => setExpanded(true)} onReview={() => setReviewing(true)} />
  );
  return (
    <article ref={ref} className="feed-post" data-post={post.key} onContextMenu={menu.onContextMenu}>
      {/* Before the card, so a review that closes gives the focus back while the card is still there to keep it. */}
      {reviewing && <PostReview post={post} told={told} content={content} design={design} close={() => setReviewing(false)} />}
      <InteractionCard title={content.headline} minimizable={false} busy={reading} className="feed-card"
        label={<PostSource post={post} told={told} session={session} at={content.at} />} headerAction={<><PostMeta at={post.at} kind={content.kind} unread={unread} />{menu.control}</>}
        footerLead={lead} footer={answer && <div className="interaction-card-actions">{answer}</div>}>
        <PostBody post={post} content={content} session={session} near={near} told={told} quiet={!!requestCard} onReview={() => setReviewing(true)}>
          {plan !== null && <PlanText text={plan} headline={content.headline} sessionId={session.id} open={planShown} />}
          {isQuestion(input) && !box && <Questions content={content} picks={picks} onPick={setPicks} />}
          <div id={behind} hidden={!expanded || !content.details}>{expanded && content.details && <div className="feed-details prose"><Markdown text={content.details} sessionId={session.id} /></div>}</div>
          {delegation && <PageCards bare end={drawnEnd}><DelegationRequest key={delegation.id} card={delegation} disabled={false} onAnswer={(a) => void feedActions.answer(post, told, delegation, a, a.cancelled ? 'Declined' : a.optionId === 'allow' ? 'Started' : delegation.options.find((o) => o.id === a.optionId)?.label ?? 'Answered')} /></PageCards>}
          {content.next && <NextAbout about={content.next.about} />}
          {whole && <WholeCard key={whole.id} post={post} told={told} suggestion={whole} end={drawnEnd} />}
          {reading && <p className="feed-quiet" role="status">Loading…</p>}
          {failure && <p className="qrow-error" role="alert">This session’s conversation could not be read. <button type="button" className="link-button" onClick={() => actions.loadDetail(session.id, true, true)}>Try again</button></p>}
          {error && <p className="qrow-error" role="alert">{error}</p>}
          {box && ways && <ReplyBox post={post} label={ways.label} sendLabel={ways.sendLabel} onSend={ways.send} opened={opened.current} onCancel={wordsOnly ? undefined : () => setReplying(false)} />}
        </PostBody>
      </InteractionCard>
    </article>
  );
}

/** What the post said, for reading: nothing in it can be pressed again. */
function HandledDetail({ post, session, told }: { post: Post; session: SessionView; told: Told }) {
  const { content, reading } = usePostContent(post, session, true);
  if (reading) return <p className="feed-quiet" role="status">Loading…</p>;
  return (
    <PostBody post={post} content={content} session={session} near told={told}>
      {content.input?.markdown && <PlanText text={content.input.detail} headline={content.headline} sessionId={session.id} open />}
      {content.details && <div className="feed-details prose"><Markdown text={content.details} sessionId={session.id} /></div>}
    </PostBody>
  );
}

function HandledPost({ receipt, session }: { receipt: Receipt; session: SessionView }) {
  const root = useRef<HTMLElement>(null);
  usePostFocus(root, receipt.post.key, false);
  const { post } = receipt;
  const told: Told = { kind: receipt.kind, headline: receipt.headline };
  // What the card says became of it, once that is here: its own line rather than the feed's word for it.
  const { card } = receipt;
  const answered = useSessionMessages({ id: card?.sessionId ?? '' }, !!card)?.findLast((m) => m.suggestion?.id === card?.id)?.suggestion;
  const line = answered && answered.state !== 'open' ? answered.line : undefined;
  useEffect(() => {
    if (!line) return;
    const { card: _read, ...rest } = receipt;
    addReceipt({ ...rest, text: line });
  }, [line, receipt]);
  const [open, setOpen] = useState(false);
  const unread = usePostUnread(post);
  const menu = usePostMenu({
    headline: receipt.headline, unread,
    open: () => openPost(post, told, session.id, undefined, false),
    read: (on) => void (on ? actions.markSessionsSeen(post.type === 'result' ? post.sessionIds : [post.sessionId], true) : feedActions.unread(receipt)),
  });
  return (
    <article ref={root} className="feed-post" data-post={post.key} onContextMenu={menu.onContextMenu}>
      <InteractionCard title={receipt.headline} minimizable={false} className="feed-card feed-handled"
        label={<PostSource post={post} told={told} session={session} />} headerAction={<><PostMeta at={post.at} kind={receipt.kind} handled />{menu.control}</>}
        footerLead={<span className="feed-lead">
          <Expander open={open} more="Show post" onClick={() => setOpen(!open)} />
          {(post.type === 'result' || receipt.text === READ) && <button type="button" className="link-button feed-link" onClick={() => void feedActions.unread(receipt)}>Mark as unread</button>}
        </span>}>
        <p className="feed-outcome"><CircleCheck aria-hidden />{receipt.text}</p>
        {open && <HandledDetail post={post} session={session} told={told} />}
      </InteractionCard>
    </article>
  );
}

/** A post, or its receipt. One whose session has left this workspace shows nothing. */
export const FeedPost = memo(function FeedPost({ post, receipt, hidden = false }: { post: Post; receipt?: Receipt; /** Shown among the hidden posts. */ hidden?: boolean }) {
  const session = useApp((s) => s.sessionsById.get(post.sessionId));
  if (!session) return null;
  return <TranscriptCards scope={`feed:${post.key}`}>{receipt ? <HandledPost receipt={receipt} session={session} /> : <LivePost key={post.key} post={post} session={session} hidden={hidden} />}</TranscriptCards>;
});
