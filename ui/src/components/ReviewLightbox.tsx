import { saveCardMinimized } from '../cardMinimized.ts';
import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { RoundFindings } from '@kestrel/agent-contract/reviews';
import { AsideContext, useAsideHost } from '../asides.ts';
import type { ReviewReply } from '@kestrel/agent-contract/reviews';
import { ReviewReplyCard } from './ReviewReplyCard.tsx';
import { FinalRound } from './RoundFindingsCard.tsx';
import { useModelsByAgent } from './controls/useModelChoice.ts';
import { reviewerName } from './reviewerCaption.ts';
import { opener } from '../route.ts';
import { bringBackCard, putAwayCard } from '../store.ts';
import { cancelRoundFindings, openReview, roundMinimizedKey } from '../reviewLinks.ts';
import { findingsSubmitted } from '../workflowFindings.ts';

export function ReviewLightbox({ round, reply, sessionId, cardId, close, canDock }: { canDock?: boolean; round?: RoundFindings; reply?: ReviewReply; sessionId: string; cardId: string; close: () => void }) {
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
      <AsideContext.Provider value={aside && { ...aside, show: (id) => { close(); aside.show(id); } }}>
        {reply && <ReviewReplyCard sessionId={sessionId} cardId={cardId} review={reply} expanded
          exit={() => { putAwayCard(dockKey + '.exited'); close(); }}
          minimize={() => { bringBackCard(dockKey + '.exited'); saveCardMinimized(dockKey, true); close(); }}
          resize={!canDock ? undefined : () => { bringBackCard(dockKey + '.exited'); saveCardMinimized(dockKey, false); close(); }} />}
        {round && <FinalRound round={round} sessionId={sessionId} cardId={cardId} readOnly={!round.final} expanded onSubmitted={() => { findingsSubmitted(sessionId, cardId); close(); }}
          exit={() => { void cancelRoundFindings(sessionId, cardId).then(done => { if (done) close(); }); }}
          putAway={() => { saveCardMinimized(roundMinimizedKey(sessionId, cardId), true); close(); }} />}
      </AsideContext.Provider>
    </dialog>, document.body,
  );
}
