// A design card in the conversation it was raised in (issue 145): the designer's card (DesignReviewCard.tsx) given what
// the suggestion says (designCard.ts), its screenshots fetched by reference, its answers sent as a suggestion's are. It
// stays where it is once answered, as the record; put away or withdrawn, it is the quiet line any card leaves. Talk to
// the designer opens the designer's session and answers nothing.
//
// A send-back whose comments are each about one screen goes as a decision per drawing (design-review.ts, `readDecisions`):
// the screens commented on are to revise, each with its comments, and the rest are approved and must not change. With a
// comment on the whole design, or on a card from before drawings were items, it goes as the one note.
import { memo, useMemo } from 'react';
import type { Suggestion } from '@kestrel/server/suggestions';
import { DESIGN_ANSWER } from '@kestrel/server/design-review';
import { decisionsText, designCardView } from '../designCard.ts';
import { openSession } from '../route.ts';
import { useApp, useCardSubmission } from '../store.ts';
import { suggestionActions } from '../suggestionsApi.ts';
import { DesignReviewCard, type DesignAnswer } from './DesignReviewCard.tsx';
import { SuggestionLine } from './SuggestionCard.tsx';
import { useBlobUrls, type PictureRef } from './useBlobUrl.ts';
import { useCompletionPrefs } from '../completionPrefs.ts';

const NO_PICTURES: PictureRef[] = [];

export const DesignReview = memo(function DesignReview({ sessionId, suggestion }: { sessionId: string; suggestion: Suggestion; docked?: boolean }) {
  const submission = useCardSubmission(sessionId, 'suggestion', suggestion.id);
  const view = useMemo(() => designCardView(suggestion), [suggestion]);
  const urls = useBlobUrls(view?.pictures ?? NO_PICTURES, suggestion.id);
  // The x puts it away at once, before the server answers (the store's `putAway`).
  const prefs = useCompletionPrefs();
  const closed = useApp((s) => s.putAway.has(suggestion.id));
  if (!view || (closed && suggestion.state === 'open')) return <SuggestionLine sessionId={sessionId} suggestion={suggestion} />;
  const screens = view.screens.map((s) => ({ name: s.name, variants: s.variants.map((v) => ({ label: v.label, url: urls[v.picture] ?? '' })) }));
  const answer = (a: DesignAnswer) => {
    if (a.kind === 'approved') void suggestionActions.answer(sessionId, suggestion.id, DESIGN_ANSWER.approve);
    else if (a.kind === 'returned') void suggestionActions.answer(sessionId, suggestion.id, DESIGN_ANSWER.sendBack, undefined, undefined, decisionsText(view, a.comments) ?? a.note);
  };
  return (
    <DesignReviewCard
      title={view.title}
      stateKey={`design-review.${suggestion.id}`}
      first={prefs.state === 'ready' ? prefs.value.designFirst : 'light'}
      designer={view.designer}
      model={view.model}
      tokens={view.tokens}
      spend={view.spend}
      screens={screens}
      {...(view.previewUrl ? { previewUrl: view.previewUrl } : {})}
      {...(view.unavailable ? { unavailable: view.unavailable } : {})}
      paused={view.paused}
      {...(view.passes ? { passes: view.passes } : {})}
      canApprove={view.canApprove}
      finalPass={view.finalPass}
      {...(view.answer ? { answer: view.answer } : {})}
      {...(submission ? { submissionStatus: submission.sent ? 'Sent' : 'Sending…' } : {})}
      onAnswer={answer}
      onClose={() => void suggestionActions.dismiss(sessionId, suggestion.id)}
      openDesigner={() => openSession(view.designerId)}
    />
  );
});
