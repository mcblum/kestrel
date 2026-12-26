import { saveCardMinimized } from '../cardMinimized.ts';
import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { RoundFindings } from '@kestrel/agent-contract/reviews';
import { AsideContext, useAsideHost } from '../asides.ts';
import type { ReviewReply } from '@kestrel/agent-contract/reviews';
import { ReviewReplyCard } from './ReviewReplyCard.tsx';
import { FinalRound, type ReviewSent } from './RoundFindingsCard.tsx';
import { WindowCards } from './InlineCard.tsx';
import { DialogRefusal } from './DialogRefusal.tsx';
import { useModelsByAgent } from './controls/useModelChoice.ts';
import { reviewerName } from './reviewerCaption.ts';
import { opener } from '../route.ts';
import { bringBackCard, putAwayCard } from '../store.ts';
import { cancelRoundFindings, openReview, roundMinimizedKey } from '../reviewLinks.ts';
import { findingsSubmitted } from '../workflowFindings.ts';

/** What a review of findings was answered with, in words. */
function submittedText({ fixes, comments, answers }: ReviewSent): string {
  const said = comments + answers;
  if (fixes === 0 && said === 0) return 'Continued without fixes';
  return ['Review submitted', fixes > 0 && `${fixes} ${fixes === 1 ? 'fix' : 'fixes'} requested`, said > 0 && `${said} ${said === 1 ? 'response' : 'responses'}`].filter(Boolean).join(' · ');
}

/** `onSettled`: the findings were answered or the review cancelled here, for a page that shows what became of it. */
export function ReviewLightbox({ round, reply, sessionId, cardId, close, canDock, onSettled }: { onSettled?: (text: string, cancelled?: boolean) => void; canDock?: boolean; round?: RoundFindings; reply?: ReviewReply; sessionId: string; cardId: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const models = useModelsByAgent();
  const aside = useAsideHost();
  const dockKey = JSON.stringify(['review-reply', sessionId, cardId]);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return createPortal(
    <dialog ref={dialog} className="kestrel review-lightbox" aria-label="Review findings" onCancel={(event) => { event.preventDefault(); close(); }}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      {round && <div className="review-lightbox-bar">
        <strong>Review by {reviewerName(round, models)}</strong>
        <button className="link-button" type="button" {...opener(newTab => { close(); openReview(round.reviewerId, round.at, newTab); })}>Reviewer’s conversation</button>
      </div>}
      <DialogRefusal />
      <WindowCards><AsideContext.Provider value={aside && { ...aside, show: (id) => { close(); aside.show(id); } }}>
        {reply && <ReviewReplyCard sessionId={sessionId} cardId={cardId} review={reply} expanded
          exit={() => { putAwayCard(dockKey + '.exited'); close(); }}
          minimize={() => { bringBackCard(dockKey + '.exited'); saveCardMinimized(dockKey, true); close(); }}
          resize={!canDock ? undefined : () => { bringBackCard(dockKey + '.exited'); saveCardMinimized(dockKey, false); close(); }} />}
        {round && <FinalRound round={round} sessionId={sessionId} cardId={cardId} readOnly={!round.final} expanded onSubmitted={(sent) => { findingsSubmitted(sessionId, cardId); onSettled?.(submittedText(sent)); close(); }}
          exit={() => { void cancelRoundFindings(sessionId, cardId).then(done => { if (done) { onSettled?.('Review cancelled', true); close(); } }); }}
          putAway={() => { saveCardMinimized(roundMinimizedKey(sessionId, cardId), true); close(); }} />}
      </AsideContext.Provider></WindowCards>
    </dialog>, document.body,
  );
}
