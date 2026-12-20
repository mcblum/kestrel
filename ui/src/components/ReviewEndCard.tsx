import { ResultRow } from './InlineCard.tsx';
import { CardAttentionContext, CardSourceContext, InteractionCard } from './InteractionCard.tsx';
import { useBehindRetry } from '../behindRetry.ts';
import { useBlockingCard } from '../blockingCards.tsx';
import { saveCardSetting, useCardMinimized, useCardSetting } from '../cardMinimized.ts';
import { memo, useEffect, useMemo, useState } from 'react';
import { Eye, Terminal as TerminalIcon } from 'lucide-react';
import { commandRunning } from '../reviewCommand.ts';
import type { ChatMessage, LivePatch } from '@kestrel/agent-contract/model';
import { latestReviewCards, openFindings, reviewEndLine, reviewEndMark, shownReviewEnd, type ReviewEnd, type RoundFindings } from '@kestrel/agent-contract/shared/round-findings';
import { openCardsOf } from '@kestrel/agent-contract/shared/open-cards';
import { subtreeIds } from '@kestrel/agent-contract/tree';
import { openSession, wantsNewTab } from '../route.ts';
import { useSessionMessages } from './MirroredCards.tsx';
import { closeOptionalFindings, optionalReviewMark, reviewEndActions, roundMinimizedKey } from '../reviewLinks.ts';
import { ReviewLightboxContext, useReviewLightbox } from '../reviewLightbox.ts';
import { act, actions, call, useApp } from '../store.ts';
import { FinalRound, OpenReviewButton } from './RoundFindingsCard.tsx';
import { findingsShown, findingsSubmitted } from '../workflowFindings.ts';

function Dock({ sessionId, cardId, round, decision, storageKey, optional, exit, workflowDock }: {
  /** The session whose message box this is drawn above, when its pull request workflow card is there too. */
  workflowDock?: string;
  sessionId: string; cardId?: string; round?: RoundFindings; decision: ReturnType<typeof shownReviewEnd>; storageKey: string; optional: boolean; exit: () => void;
}) {
  const viewer = useReviewLightbox();
  // Older versions saved the dock's choice under its review-end message.
  const [previous] = useCardMinimized(storageKey, optional);
  const [small, resize] = useCardMinimized(cardId ? roundMinimizedKey(sessionId, cardId) : storageKey, previous);
  // The findings are up: the workflow card beside them steps aside, once per findings card (workflowFindings.ts).
  const up = !!round && !small;
  useEffect(() => {
    if (workflowDock && cardId && up) findingsShown(workflowDock, cardId);
  }, [workflowDock, cardId, up]);
  const count = round?.findings.filter((f) => !f.dismissed).length ?? 0;
  const title = count ? `${count} review ${count === 1 ? 'finding' : 'findings'}` : 'Review findings';
  if (!round || !cardId) {
    return <InteractionCard title={title} compact onExit={exit} acknowledge={!decision} minimizeLabel="Minimize findings"
      {...(decision ? { cancel: { label: 'Cancel review', effect: 'Ends this review without sending responses or requesting fixes.' } } : { exitLabel: 'Exit findings' })}
      restoreLabel="Restore findings" minimized={small} onMinimize={resize}>
      {decision?.end.problem ?? 'The findings for this review are unavailable.'}
    </InteractionCard>;
  }
  return <FinalRound key={viewer?.active === cardId ? 'expanded' : 'docked'} sessionId={sessionId} cardId={cardId}
    round={round} minimized={small} onMinimize={resize} minimizedStatus={{ marker: <Eye />, title }} exit={exit} decision={decision}
    onSubmitted={workflowDock ? () => findingsSubmitted(workflowDock, cardId) : undefined} />;
}

type ActiveReview = NonNullable<LivePatch['activeReview']>;

function reviewLabel(review: ActiveReview) {
  const phase = review.phase === 'answering' ? 'Author responding' : review.verifyingHead ? `Verifying commit ${review.verifyingHead.slice(0, 8)}` : 'Reviewing';
  return `Round ${review.round} of ${review.rounds} · ${phase}`;
}

export function WorkflowReviewActivity({ sessionId, reviewerId, compact, measuring }: {
  sessionId: string; reviewerId: string; compact?: boolean; measuring?: boolean;
}) {
  useEffect(() => { if (!measuring) return actions.watch(sessionId); }, [sessionId, measuring]);
  const review = useApp(s => s.live.get(sessionId)?.activeReview);
  // The working step is known before an unwatched session's snapshot arrives.
  // Reserve space only in the dock's hidden measurements.
  if (measuring) return <div className="pr-wf-review-activity">
    <div className="review-running-status interaction-context"><span>{review?.reviewerId === reviewerId ? reviewLabel(review) : 'Reviewing'}</span></div>
    <div className="review-running-output review-running-inline" />
  </div>;
  if (review?.reviewerId !== reviewerId) return null;
  return <RunningReview key={reviewerId} sessionId={sessionId} review={review} inline compact={compact} />;
}

function RunningReview({ sessionId, review, inline, compact }: { sessionId: string; review: ActiveReview; inline?: boolean; compact?: boolean }) {
  const [minimized, setMinimized] = useCardMinimized(JSON.stringify(['running-review', sessionId, review.reviewerId]));
  const answering = review.phase === 'answering';
  const speaker = answering ? sessionId : review.reviewerId;
  useEffect(() => actions.watch(speaker), [speaker]);
  const output = useApp(s => {
    const message = s.live.get(speaker)?.messages?.findLast(m => m.author === 'agent' && !m.notice && (m.activity?.length || m.text.trim()));
    return message?.activity?.findLast(step => step.icon === 'terminal' && step.text.trim())?.text;
  });
  // Inline, on the workflow's step: the command running now, else whether none runs or nothing is known.
  const running = useApp(s => commandRunning(s.live.get(speaker)?.messages));
  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    setStopping(true);
    try {
      await act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/review/stop`, { method: 'POST', body: JSON.stringify({ reviewerId: review.reviewerId }) }));
    } finally { setStopping(false); }
  };
  const label = reviewLabel(review);
  const status = <div className="review-running-status interaction-context" role="status">
    {!inline && <span className="working-pulse" aria-hidden />}<span>{label}</span>
  </div>;
  const command = inline
    // Mounted the whole review at one size (design/workflow-hover/): only what it says changes.
    ? <div className="review-running-output review-running-inline" role="region" aria-label="Review command" tabIndex={0}>
      <TerminalIcon size={14} aria-hidden /><span className={typeof running === 'string' ? undefined : 'review-running-idle'}>{typeof running === 'string' ? running : running === null ? 'No command running' : 'No command to show'}</span>
    </div>
    : <div className="review-running-output" role="region" aria-label="Review command" tabIndex={output ? 0 : undefined}>{output}</div>;
  if (inline) return <div className="pr-wf-review-activity">
    {status}{command}
    {!compact && <div className="interaction-card-actions"><OpenReviewButton reviewerId={review.reviewerId} />
      <button type="button" className="secondary-button" disabled={stopping} onClick={stop}>{stopping ? 'Stopping review…' : 'Stop review'}</button>
    </div>}
  </div>;
  return <InteractionCard title={stopping ? 'Stopping review…' : 'Review in progress'} compact
    cancel={{ label: 'Cancel review', effect: 'Stops the active reviewer and cancels the remaining rounds.' }}
    minimized={minimized} onMinimize={setMinimized}
    busy={stopping} onExit={stop} minimizeLabel="Minimize review" restoreLabel="Restore review"
    minimizedStatus={{
      marker: <span className="working-pulse" />,
      title: 'Review in progress',
      preview: <>{label}{output && ` · ${output.trim()}`}</>,
    }}
    footer={<div className="interaction-card-actions"><OpenReviewButton reviewerId={review.reviewerId} standard /></div>}>
    {status}{command}
  </InteractionCard>;
}

/** The open review-end card of a session, above the message box; nothing when there is none. */
export const ReviewEndDock = memo(function ReviewEndDock({ sessionId, messages, workflowSessionId, workflowReviewerId, inWorkflow, besideWorkflow }: {
  /** The pull request workflow card is drawn above this message box too: it steps aside for the findings. */
  besideWorkflow?: boolean;
  sessionId: string; messages: readonly ChatMessage[] | undefined; workflowSessionId?: string; workflowReviewerId?: string;
  /** The reviewers of this session's workflows drawn in the workflow card: a review of theirs under way is shown there, on its step, and not as a card of its own (Matt, 2026-12-10). */
  inWorkflow?: ReadonlySet<string>;
}) {
  const links = useApp(s => s.workspace?.links);
  const byId = useApp(s => s.sessionsById);
  const putAway = useApp(s => s.putAway);
  const choiceKey = `review-picker.${JSON.stringify([sessionId, workflowSessionId, workflowReviewerId])}`;
  const choice = useCardSetting(choiceKey, '');
  const candidates = useMemo(() => subtreeIds(sessionId, links ?? []).flatMap(id => {
    const owner = byId.get(id);
    if (!owner) return [];
    const reviews = id === sessionId && messages ? openCardsOf(messages)?.reviews : owner.openCards?.reviews;
    return (reviews ?? []).filter(r => r.endMark ? !putAway.has(r.endMark) : !!r.cardId && !putAway.has(optionalReviewMark(id, r.cardId)))
      .map(r => ({ owner, ...r, key: JSON.stringify([id, r.reviewerId]) }));
  }), [sessionId, links, byId, putAway, messages]);
  const target = candidates.find(c => c.key === choice)
    ?? candidates.find(c => c.owner.id === workflowSessionId && c.reviewerId === workflowReviewerId)
    ?? candidates[0];
  const source = target?.owner;
  const workflowDock = besideWorkflow ? sessionId : undefined;
  const mirrored = source && source.id !== sessionId;
  const remoteMessages = useSessionMessages(source ?? { id: sessionId }, !!mirrored);
  // The owner's row and its cached conversation arrive separately. A reviewer can
  // have several endings. Never use the preceding round to fill a newer slot.
  const remoteReview = useMemo(() => remoteMessages && openCardsOf(remoteMessages)?.reviews
    ?.find(r => r.reviewerId === target?.reviewerId), [remoteMessages, target?.reviewerId]);
  const stale = mirrored && (!remoteReview || remoteReview.cardId !== target.cardId || remoteReview.endMark !== target.endMark ||
    (!!source.runsOn && !!target.cardId && !remoteMessages?.some(m => m.id === target.cardId && m.roundFindings)));
  useBehindRetry(source?.id ?? sessionId, !!stale && !!source?.runsOn);
  useEffect(() => {
    if (stale && source) actions.loadDetail(source.id, true, !!source.runsOn);
  }, [stale, source?.id, target?.cardId, target?.endMark]);
  const result = stale ? null : mirrored && source
    ? <ReviewLightboxContext.Provider value={null}>
        <CardSourceContext.Provider value={{ title: source.title, open: e => openSession(source.id, wantsNewTab(e)) }}>
          <ReviewResultDock sessionId={source.id} messages={remoteMessages} reviewerId={target.reviewerId} workflowDock={workflowDock} />
        </CardSourceContext.Provider>
      </ReviewLightboxContext.Provider>
    : <ReviewResultDock sessionId={sessionId} messages={messages} reviewerId={target?.reviewerId} inWorkflow={inWorkflow} workflowDock={workflowDock} />;
  return <>
    {target && candidates.length > 1 && <select className="form-control mirrored-cards-picker" aria-label="Choose review findings"
      value={target.key} onChange={event => saveCardSetting(choiceKey, event.target.value)}>
      {candidates.map((c, i) => <option key={c.key} value={c.key}>{i + 1} of {candidates.length} · {c.owner.title}</option>)}
    </select>}
    {result}
  </>;
});

function ReviewResultDock({ sessionId, messages, reviewerId, inWorkflow, workflowDock }: {
  workflowDock?: string;
  sessionId: string; messages: readonly ChatMessage[] | undefined; reviewerId?: string; inWorkflow?: ReadonlySet<string>;
}) {
  const putAway = useApp(s => s.putAway);
  const includes = useMemo(() => (id: string) => !reviewerId || id === reviewerId, [reviewerId]);
  const shown = useMemo(() => shownReviewEnd(messages, putAway, reviewerId ? includes : undefined), [messages, putAway, reviewerId, includes]);
  const latest = useMemo(() => messages && reviewerId ? latestReviewCards(messages).get(reviewerId) : undefined, [messages, reviewerId]);
  const active = useApp(s => s.live.get(sessionId)?.activeReview);
  const owner = useApp(s => s.sessionsById.get(sessionId));
  const hidden = !!active && (!reviewerId || active.reviewerId === reviewerId);
  // An open review-end card is the user's to decide: it is what its session waits on.
  const attention = useBlockingCard('review', owner, !!shown && !hidden);
  if (active && !reviewerId) return !includes(active.reviewerId) || inWorkflow?.has(active.reviewerId) ? null : <RunningReview key={active.reviewerId} sessionId={sessionId} review={active} />;
  if (active && active.reviewerId === reviewerId) return null;
  const cardId = shown ? shown.end.card : latest?.id;
  const round = shown ? messages?.find((m) => m.id === cardId)?.roundFindings : latest?.roundFindings;
  if (!shown && (!cardId || putAway.has(optionalReviewMark(sessionId, cardId)) || !round?.final || round.submitted || round.closed ||
    !round.findings.some((f) => !f.dismissed && !f.fixAsked))) return null;
  const mark = shown ? reviewEndMark(shown.id, shown.end) : cardId;
  const storageKey = 'kestrel.minimized-review.' + JSON.stringify([sessionId, mark]);
  const exit = () => {
    if (shown) void reviewEndActions.cancel(sessionId, shown.id, shown.end);
    else if (cardId) void closeOptionalFindings(sessionId, cardId);
  };
  return <CardAttentionContext.Provider value={attention}>
    <Dock exit={exit} key={storageKey} workflowDock={workflowDock} optional={!shown && !reviewerId} storageKey={storageKey} sessionId={sessionId} cardId={cardId} round={round} decision={shown} />
  </CardAttentionContext.Provider>;
}

/** What stays in the conversation where the review ended: one quiet line, the link to the review, and Show again once put away. */
export const ReviewEndLine = memo(function ReviewEndLine({ sessionId, cardId, end }: { sessionId: string; cardId: string; end: ReviewEnd }) {
  const open = useApp((s) => openFindings(s.details.get(sessionId)?.messages ?? [], end).findings.length);
  return (
    <ResultRow className="review-end-line">
      <Eye aria-hidden />
      <span className="card-row-summary">{reviewEndLine(end, open)}</span>
      <div className="review-end-actions card-row-actions">
        <OpenReviewButton cardId={open ? end.card : undefined} reviewerId={end.reviewerId} {...(end.at ? { at: end.at } : {})} />
        {end.state === 'closed' && (
          <button type="button" className="suggestion-undo" onClick={() => void reviewEndActions.reopen(sessionId, cardId, end)}>
            Restore findings
          </button>
        )}
      </div>
    </ResultRow>
  );
});
