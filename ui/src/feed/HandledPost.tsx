// A post answered here, as Review handled posts shows it: what was answered, and the post itself to read again.
import { useEffect, useState } from 'react';
import type { SessionView } from '@kestrel/agent-contract/core';
import type { FeedPost as Post } from '@kestrel/navigation';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { TranscriptCards } from '../components/InlineCard.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { RunWords } from '../components/RunRef.tsx';
import { useSessionMessages } from '../components/MirroredCards.tsx';
import { useApp } from '../store.ts';
import { addReceipt, type Receipt } from './feedMemory.ts';
import { PlanText, PostBody, usePostContent } from './PostBody.tsx';
import { Expander, PostMeta, PostSource } from './PostParts.tsx';

/** What the post said, for reading: nothing in it can be pressed again. */
function HandledDetail({ post, session }: { post: Post; session: SessionView }) {
  const { content, reading } = usePostContent(post, session, true);
  if (reading) return <p className="feed-quiet" role="status">Loading…</p>;
  return (
    <PostBody post={post} content={content} session={session} near>
      {content.input?.markdown && <PlanText text={content.input.detail} headline={content.headline} sessionId={session.id} open />}
      {content.details && <div className="feed-details prose"><Markdown text={content.details} sessionId={session.id} runs /></div>}
    </PostBody>
  );
}

function Handled({ receipt, session }: { receipt: Receipt; session: SessionView }) {
  const { post, card } = receipt;
  // What the card says became of it, once that is here: its own line rather than the feed's word for it.
  const answered = useSessionMessages({ id: card?.sessionId ?? '' }, !!card)?.findLast((m) => m.suggestion?.id === card?.id)?.suggestion;
  const line = answered && answered.state !== 'open' ? answered.line : undefined;
  useEffect(() => {
    if (!line) return;
    const { card: _read, ...rest } = receipt;
    addReceipt({ ...rest, text: line });
  }, [line, receipt]);
  const [open, setOpen] = useState(false);
  return (
    <article className="feed-post">
      <InteractionCard title={receipt.headline} heading={<RunWords text={receipt.headline} />} minimizable={false} className="feed-card feed-handled"
        label={<PostSource post={post} session={session} />} headerAction={<PostMeta at={post.at} kind={receipt.kind} handled />}
        footerLead={<span className="feed-lead"><Expander open={open} more="Show post" onClick={() => setOpen(!open)} /></span>}>
        <p className="feed-outcome">{receipt.text}</p>
        {open && <HandledDetail post={post} session={session} />}
      </InteractionCard>
    </article>
  );
}

/** One whose session has left this workspace shows nothing. */
export function HandledPost({ receipt }: { receipt: Receipt }) {
  const session = useApp((s) => s.sessionsById.get(receipt.post.sessionId));
  if (!session) return null;
  return <TranscriptCards scope={`feed-handled:${receipt.post.key}`}><Handled receipt={receipt} session={session} /></TranscriptCards>;
}
