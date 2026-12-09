import { InteractionCard } from './InteractionCard.tsx';
import { useCardMinimized } from '../cardMinimized.ts';
import { memo, useEffect, useMemo, useState } from 'react';
import { Eye } from 'lucide-react';
import type { ChatMessage, LivePatch } from '@kestrel/server/model';
import { openFindings, reviewEndLine, reviewEndMark, shownReviewEnd, type ReviewEnd, type RoundFindings } from '@kestrel/server/round-findings';
import { workflowCardKey, workflowCardShown } from '@kestrel/server/pr-workflow';
import { optionalReviewMark, reviewEndActions, roundMinimizedKey } from '../reviewLinks.ts';
import { useReviewLightbox } from '../reviewLightbox.ts';
import { act, actions, call, putAwayCard, useApp } from '../store.ts';
import { FinalRound, OpenReviewButton } from './RoundFindingsCard.tsx';

function Dock({ sessionId, cardId, round, problem, storageKey, optional, exit }: {
  sessionId: string; cardId?: string; round?: RoundFindings; problem?: string; storageKey: string; optional: boolean; exit: () => void;
}) {
  const viewer = useReviewLightbox();
  // Older versions saved the dock's choice under its review-end message.
  const [previous] = useCardMinimized(storageKey, optional);
  const [small, resize] = useCardMinimized(cardId ? roundMinimizedKey(sessionId, cardId) : storageKey, previous);
  const count = round?.findings.filter((f) => !f.dismissed).length ?? 0;
  const title = count ? `${count} review ${count === 1 ? 'finding' : 'findings'}` : 'Review findings';
  if (!round || !cardId) {
    return <InteractionCard title={title} exitLabel="Exit findings" onExit={exit} acknowledge minimizeLabel="Minimize findings"
      restoreLabel="Restore findings" minimized={small} onMinimize={resize}>
      {problem ?? 'The findings for this review are unavailable.'}
    </InteractionCard>;
  }
  return <FinalRound key={viewer?.active === cardId ? 'expanded' : 'docked'} sessionId={sessionId} cardId={cardId}
    round={round} minimized={small} onMinimize={resize} minimizedContent={<><Eye aria-hidden /> {title}</>} exit={exit} problem={problem} />;
}

export function WorkflowReviewActivity({ sessionId, reviewerId, compact }: { sessionId: string; reviewerId: string; compact?: boolean }) {
  useEffect(() => actions.watch(sessionId), [sessionId]);
  const review = useApp(s => s.live.get(sessionId)?.activeReview);
  return review?.reviewerId === reviewerId
    ? <RunningReview key={reviewerId} sessionId={sessionId} review={review} inline compact={compact} />
    : null;
}

function RunningReview({ sessionId, review, inline, compact }: { sessionId: string; review: NonNullable<LivePatch['activeReview']>; inline?: boolean; compact?: boolean }) {
  const [minimized, setMinimized] = useCardMinimized(JSON.stringify(['running-review', sessionId, review.reviewerId]));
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
  const phase = answering ? 'Author responding' : review.verifyingHead ? `Verifying commit ${review.verifyingHead.slice(0, 8)}` : 'Reviewing';
  const status = <div className="review-running-status interaction-context" role="status">
    {!inline && <span className="working-pulse" aria-hidden />}<span>{context} · {phase}</span>
  </div>;
  const command = (output || !inline) && <div className="review-running-output" role="region" aria-label="Review command" tabIndex={output ? 0 : undefined}>{output}</div>;
  const stopButton = <button type="button" className="secondary-button" disabled={stopping} onClick={stop}>{stopping && inline ? 'Stopping review…' : 'Stop review'}</button>;
  if (inline) return <div className="pr-wf-review-activity">
    {status}{command}
    {!compact && <div className="interaction-card-actions"><OpenReviewButton reviewerId={review.reviewerId} />{stopButton}</div>}
  </div>;
  return <InteractionCard title={stopping ? 'Stopping review…' : 'Review in progress'} exitLabel="Stop review"
    minimized={minimized} onMinimize={setMinimized}
    busy={stopping} onExit={stop} minimizeLabel="Minimize review" restoreLabel="Restore review"
    minimizedStatus={{
      marker: <span className="working-pulse" />,
      title: 'Review in progress',
      preview: <>{context} · {phase}{output && ` · ${output.trim()}`}</>,
    }}
    footer={<div className="interaction-card-actions">{stopButton}</div>}>
    {status}{command}
    <OpenReviewButton reviewerId={review.reviewerId} />
  </InteractionCard>;
}

/** The open review-end card of a session, above the message box; nothing when there is none. */
export const ReviewEndDock = memo(function ReviewEndDock({ sessionId, messages, selectedReviewer }: { sessionId: string; selectedReviewer?: string; messages: readonly ChatMessage[] | undefined }) {
  const reviewerId = useApp(s => {
    const flow = s.sessionsById.get(sessionId)?.prWorkflow;
    return flow && !workflowCardShown(flow, s.putAway.has(workflowCardKey(sessionId, flow))) ? flow.reviewerId : selectedReviewer;
  });
  return <ReviewResultDock sessionId={sessionId} messages={messages} excludeReviewer={reviewerId} />;
});

export function WorkflowReviewResult({ sessionId, reviewerId }: { sessionId: string; reviewerId: string }) {
  useEffect(() => { actions.loadDetail(sessionId); }, [sessionId]);
  const messages = useApp(s => s.details.get(sessionId)?.messages);
  return <ReviewResultDock sessionId={sessionId} messages={messages} reviewerId={reviewerId} />;
}

function ReviewResultDock({ sessionId, messages, reviewerId, excludeReviewer }: {
  sessionId: string; messages: readonly ChatMessage[] | undefined; reviewerId?: string; excludeReviewer?: string;
}) {
  const putAway = useApp(s => s.putAway);
  const includes = useMemo(() => (id: string) => reviewerId ? id === reviewerId : id !== excludeReviewer, [reviewerId, excludeReviewer]);
  const shown = useMemo(() => shownReviewEnd(messages, putAway, reviewerId ? includes : undefined), [messages, putAway, reviewerId, includes]);
  const latest = useMemo(() => messages?.findLast(m => {
    const id = m.roundFindings?.reviewerId ?? m.reviewEnd?.reviewerId;
    return id !== undefined && (!reviewerId || includes(id));
  }), [messages, reviewerId, includes]);
  const active = useApp(s => s.live.get(sessionId)?.activeReview);
  if (active && !reviewerId) return !includes(active.reviewerId) ? null : <RunningReview key={active.reviewerId} sessionId={sessionId} review={active} />;
  if (active && active.reviewerId === reviewerId) return null;
  if (shown && !includes(shown.end.reviewerId)) return null;
  if (!shown && latest?.roundFindings && !includes(latest.roundFindings.reviewerId)) return null;
  const cardId = shown ? shown.end.card : latest?.id;
  const round = shown ? messages?.find((m) => m.id === cardId)?.roundFindings : latest?.roundFindings;
  if (!shown && (!cardId || putAway.has(optionalReviewMark(sessionId, cardId)) || !round?.final ||
    (!reviewerId && !round.findings.some((f) => !f.dismissed && !f.fixAsked)))) return null;
  const mark = shown ? reviewEndMark(shown.id, shown.end) : cardId;
  const storageKey = 'kestrel.minimized-review.' + JSON.stringify([sessionId, mark]);
  const exit = () => {
    if (shown) void reviewEndActions.cancel(sessionId, shown.id, shown.end);
    else if (cardId) putAwayCard(optionalReviewMark(sessionId, cardId));
  };
  return <Dock exit={exit} key={storageKey} optional={!shown && !reviewerId} storageKey={storageKey} sessionId={sessionId} cardId={cardId} round={round} problem={shown?.end.problem} />;
}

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
