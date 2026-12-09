import { InteractionCard } from './InteractionCard.tsx';
import { accountStorageKey } from '../account-storage.ts';
import { memo, useEffect, useMemo, useState } from 'react';
import { Eye } from 'lucide-react';
import type { ChatMessage, LivePatch } from '@kestrel/server/model';
import { openFindings, reviewEndLine, reviewEndMark, shownReviewEnd, type ReviewEnd, type RoundFindings } from '@kestrel/server/round-findings';
import { optionalReviewMark, reviewEndActions, roundMinimizedKey } from '../reviewLinks.ts';
import { useReviewLightbox } from '../reviewLightbox.ts';
import { act, actions, bringBackCard, call, putAwayCard, useApp } from '../store.ts';
import { FinalRound, OpenReviewButton } from './RoundFindingsCard.tsx';

function Dock({ sessionId, cardId, round, problem, storageKey, optional, exit }: {
  sessionId: string; cardId?: string; round?: RoundFindings; problem?: string; storageKey: string; optional: boolean; exit: () => void;
}) {
  const viewer = useReviewLightbox();
  const externalKey = cardId && roundMinimizedKey(sessionId, cardId);
  const externalMinimized = useApp(state => !!externalKey && state.putAway.has(externalKey));
  const [minimized, setMinimized] = useState(() => {
    if (optional) return true;
    try { return localStorage.getItem(storageKey) === '1'; } catch { return false; }
  });
  const resize = (small: boolean) => {
    setMinimized(small);
    if (!small && externalKey) bringBackCard(externalKey);
    if (optional) return;
    try {
      if (small) localStorage.setItem(storageKey, '1');
      else localStorage.removeItem(storageKey);
    } catch { /* The control still works in this window. */ }
  };
  const count = round?.findings.filter((f) => !f.dismissed).length ?? 0;
  const title = count ? `${count} review ${count === 1 ? 'finding' : 'findings'}` : 'Review findings';
  const small = minimized || externalMinimized;
  if (!round || !cardId) {
    return <InteractionCard title={title} exitLabel="Exit findings" onExit={exit} acknowledge minimizeLabel="Minimize findings"
      restoreLabel="Restore findings" minimized={small} onMinimize={resize}>
      {problem ?? 'The findings for this review are unavailable.'}
    </InteractionCard>;
  }
  return <FinalRound key={viewer?.active === cardId ? 'expanded' : 'docked'} sessionId={sessionId} cardId={cardId}
    round={round} minimized={small} onMinimize={resize} minimizedContent={<><Eye aria-hidden /> {title}</>} exit={exit} problem={problem} />;
}

function RunningReview({ sessionId, review }: { sessionId: string; review: NonNullable<LivePatch['activeReview']> }) {
  const answering = review.phase === 'answering';
  const speaker = answering ? sessionId : review.reviewerId;
  useEffect(() => actions.watch(speaker), [speaker]);
  const output = useApp(s => {
    const message = s.live.get(speaker)?.messages?.findLast(m => m.author === 'agent' && !m.notice && (m.activity?.length || m.text.trim()));
    return message?.activity?.findLast(step => step.icon === 'terminal' && step.text.trim())?.text;
  });
  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    setStopping(true);
    try {
      await act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/review/stop`, { method: 'POST', body: JSON.stringify({ reviewerId: review.reviewerId }) }));
    } finally { setStopping(false); }
  };
  const context = `Round ${review.round} of ${review.rounds}`;
  const phase = answering ? 'Author responding' : 'Reviewing';
  return <InteractionCard title={stopping ? 'Stopping review…' : 'Review in progress'} exitLabel="Stop review"
    busy={stopping} onExit={stop} minimizeLabel="Minimize review" restoreLabel="Restore review"
    minimizedStatus={{
      marker: <span className="working-pulse" />,
      title: 'Review in progress',
      preview: <>{context} · {phase}{output && ` · ${output.trim()}`}</>,
    }}
    footer={<div className="interaction-card-actions"><button type="button" className="secondary-button" disabled={stopping} onClick={stop}>Stop review</button></div>}>
    <div className="review-running-status interaction-context" role="status">
      <span className="working-pulse" aria-hidden /><span>{context} · {phase}</span>
    </div>
    <div className="review-running-output" role="region" aria-label="Review command" tabIndex={output ? 0 : undefined}>{output}</div>
    <OpenReviewButton reviewerId={review.reviewerId} />
  </InteractionCard>;
}

/** The open review-end card of a session, above the message box; nothing when there is none. */
export const ReviewEndDock = memo(function ReviewEndDock({ sessionId, messages }: { sessionId: string; messages: readonly ChatMessage[] | undefined }) {
  const putAway = useApp((s) => s.putAway);
  const shown = useMemo(() => shownReviewEnd(messages, putAway), [messages, putAway]);
  // A mark is this window's, for a click not answered yet; the request that made it takes it off again (reviewLinks.ts
  // `settleMark`), so a card shown again from anywhere shows. A later review's card is never hidden by one (`reviewEndMark`).
  // A clean verdict can still leave optional findings. Those rounds have no review-end message.
  const latest = useMemo(() => messages?.findLast((m) => m.roundFindings || m.reviewEnd), [messages]);
  const active = useApp(s => s.live.get(sessionId)?.activeReview);
  if (active) return <RunningReview key={active.reviewerId} sessionId={sessionId} review={active} />;
  const cardId = shown ? shown.end.card : latest?.id;
  const round = shown ? messages?.find((m) => m.id === cardId)?.roundFindings : latest?.roundFindings;
  if (!shown && (!cardId || putAway.has(optionalReviewMark(sessionId, cardId)) || !round?.final ||
    !round.findings.some((f) => !f.dismissed && !f.fixAsked))) return null;
  const mark = shown ? reviewEndMark(shown.id, shown.end) : cardId;
  const storageKey = accountStorageKey('kestrel.minimized-review.' + JSON.stringify([sessionId, mark]));
  const exit = () => {
    if (shown) void reviewEndActions.cancel(sessionId, shown.id, shown.end);
    else if (cardId) putAwayCard(optionalReviewMark(sessionId, cardId));
  };
  return <Dock exit={exit} key={storageKey} optional={!shown} storageKey={storageKey} sessionId={sessionId} cardId={cardId} round={round} problem={shown?.end.problem} />;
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
