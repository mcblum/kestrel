import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { RoundFindings } from '@kestrel/server/round-findings';
import { AsideContext, useAsideHost } from '../asides.ts';
import { FinalRound } from './RoundFindingsCard.tsx';
import { opener } from '../route.ts';
import { openReview } from '../reviewLinks.ts';

export function ReviewLightbox({ round, sessionId, cardId, close }: { round: RoundFindings; sessionId: string; cardId: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const aside = useAsideHost();
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return createPortal(
    <dialog ref={dialog} className="kestrel review-lightbox" aria-label="Review findings" onCancel={(event) => { event.preventDefault(); close(); }}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className="review-lightbox-bar">
        <strong>Review by {round.reviewer}</strong>
        <button className="link-button" type="button" {...opener(newTab => { close(); openReview(round.reviewerId, round.at, newTab); })}>Reviewer’s conversation</button>
        <button className="icon-button" type="button" aria-label="Close review" onClick={close}><X size={18} /></button>
      </div>
      <AsideContext.Provider value={aside && { ...aside, show: (id) => { close(); aside.show(id); } }}>
        <FinalRound round={round} sessionId={sessionId} cardId={cardId} readOnly={!round.final} expanded onSubmitted={close} />
      </AsideContext.Provider>
    </dialog>, document.body,
  );
}
