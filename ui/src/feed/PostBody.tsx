// What a post says before anything is opened: its words, its pictures, its command and its plan, read from the session's
// own conversation. The same for a post that waits and for the receipt of one answered.
import { useEffect, useMemo, type ReactNode } from 'react';
import type { SessionView } from '@kestrel/agent-contract/core';
import { markdownToText } from '@kestrel/conversation';
import { postContent, type FeedPost as Post, type PostContent } from '@kestrel/navigation';
import { isDelegationRequest } from '../components/DelegationRequest.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { useSessionMessages } from '../components/MirroredCards.tsx';
import { SandboxOfferNote } from '../components/SandboxAllowSetting.tsx';
import { CommandDetail } from '../pages/ApprovalDecision.tsx';
import { actions, useApp } from '../store.ts';
import { filePictures, PostPictures, PostPieces } from './PostParts.tsx';
import { DesignPictures, useDesignCard } from './PostReview.tsx';

/** What the post says, and whether its session has been read yet. */
export function usePostContent(post: Post, session: SessionView, near: boolean) {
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

/** A plan under a headline that is its own title: the title is not said twice. */
export function PlanText({ text, headline, sessionId, open }: { text: string; headline: string; sessionId: string; open: boolean }) {
  const [first = '', ...rest] = text.trimStart().split('\n');
  const body = /^#{1,6}\s/.test(first) && markdownToText(first).trim() === headline ? rest.join('\n') : text;
  return <div className={`feed-plan prose${open ? '' : ' folded'}`} inert={!open}><Markdown text={body} sessionId={sessionId} /></div>;
}

/** The words, the pictures and the command: what a post says before anything is opened. */
export function PostBody({ post, content, session, near, quiet = false, onReview, children }: { /** Its card says what it is about itself. */ quiet?: boolean; post: Post; content: PostContent; session: SessionView; near: boolean; onReview?: () => void; children?: ReactNode }) {
  const design = useDesignCard(content) ?? (content.kind === 'design' ? content.suggestion : undefined);
  const pictures = useMemo(() => filePictures(session.id, content.pictures), [content.pictures, session.id]);
  const { input } = content;
  const command = input && !input.markdown && !isDelegationRequest(input) && !(input.questions?.length) ? input.detail : '';
  return <>
    {content.context && !quiet && <div className="feed-context prose"><Markdown text={content.context} sessionId={session.id} /></div>}
    {design ? <DesignPictures suggestion={design} {...(onReview ? { onOpen: onReview } : {})} /> : <PostPictures pictures={pictures} />}
    {command && command.trim() !== content.headline && command !== content.context && <CommandDetail text={command} more="link-button" />}
    {input?.sandboxOffer && <SandboxOfferNote />}
    {post.type === 'result' && <PostPieces post={post} reading={near} />}
    {children}
  </>;
}
