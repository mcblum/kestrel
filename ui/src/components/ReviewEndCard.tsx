import { memo, useMemo, useState } from 'react';
import { ChevronUp, Eye } from 'lucide-react';
import type { ChatMessage } from '@kestrel/server/model';
import { openFindings, reviewEndLine, reviewEndMark, shownReviewEnd, type ReviewEnd } from '@kestrel/server/round-findings';
import { reviewEndActions } from '../reviewLinks.ts';
import { useReviewLightbox } from '../reviewLightbox.ts';
import { useApp } from '../store.ts';
import { FinalRound, OpenReviewButton } from './RoundFindingsCard.tsx';

function Dock({ sessionId, cardId, end, messages }: { sessionId: string; cardId: string; end: ReviewEnd; messages: readonly ChatMessage[] }) {
  const viewer = useReviewLightbox();
  const round = messages.find((m) => m.id === end.card)?.roundFindings;
  const storageKey = 'kestrel.minimized-review.' + JSON.stringify([sessionId, reviewEndMark(cardId, end)]);
  const [minimized, setMinimized] = useState(() => {
    try { return localStorage.getItem(storageKey) === '1'; } catch { return false; }
  });
  const resize = (small: boolean) => {
    setMinimized(small);
    try {
      if (small) localStorage.setItem(storageKey, '1');
      else localStorage.removeItem(storageKey);
    } catch { /* The control still works in this window. */ }
  };
  if (minimized) {
    const count = round?.findings.filter((f) => !f.dismissed).length ?? 0;
    return <button type="button" className="review-minimized" aria-expanded={false} aria-label="Restore findings" onClick={() => resize(false)}>
      <Eye aria-hidden /> {count ? `${count} review ${count === 1 ? 'finding' : 'findings'}` : 'Review findings'} <ChevronUp aria-hidden />
    </button>;
  }
  const putAway = () => resize(true);
  if (!round || !end.card) {
    return <div className="suggestion-line"><span>{end.problem ?? 'The findings for this review are unavailable.'}</span><button type="button" className="link-button" onClick={putAway}>Minimize</button></div>;
  }
  return <FinalRound key={viewer?.active === end.card ? 'expanded' : 'docked'} sessionId={sessionId} cardId={end.card} round={round} putAway={putAway} problem={end.problem} />;
}

/** The open review-end card of a session, above the message box; nothing when there is none. */
export const ReviewEndDock = memo(function ReviewEndDock({ sessionId, messages }: { sessionId: string; messages: readonly ChatMessage[] | undefined }) {
  const putAway = useApp((s) => s.putAway);
  const shown = useMemo(() => shownReviewEnd(messages, putAway), [messages, putAway]);
  // A mark is this window's, for a click not answered yet; the request that made it takes it off again (reviewLinks.ts
  // `settleMark`), so a card shown again from anywhere shows. A later review's card is never hidden by one (`reviewEndMark`).
  if (!shown || !messages) return null;
  return <Dock key={reviewEndMark(shown.id, shown.end)} sessionId={sessionId} cardId={shown.id} end={shown.end} messages={messages} />;
});

/** What stays in the conversation where the review ended: one quiet line, the link to the review, and Show again once put away. */
export const ReviewEndLine = memo(function ReviewEndLine({ sessionId, cardId, end }: { sessionId: string; cardId: string; end: ReviewEnd }) {
  const open = useApp((s) => openFindings(s.details.get(sessionId)?.messages ?? [], end).findings.length);
  return (
    <div className="suggestion-line review-end-line" role="note">
      <Eye aria-hidden />
      <span>{reviewEndLine(end, open)}</span>
      <div className="review-end-actions">
        <OpenReviewButton cardId={open ? end.card : undefined} reviewerId={end.reviewerId} {...(end.at ? { at: end.at } : {})} />
        {end.state === 'closed' && (
          <button type="button" className="suggestion-undo" onClick={() => void reviewEndActions.reopen(sessionId, cardId, end)}>
            Restore findings
          </button>
        )}
      </div>
    </div>
  );
});
