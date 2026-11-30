// How the review of this session's own work ended with findings still open (server:
// shared/round-findings.ts `ReviewEnd`, review-end.ts; Matt, 2026-11-24: a warning line scrolls away).
// While open it is a card at the foot of the conversation, above the message box, in the same stack
// as an open suggestion: the open findings by priority, each with its own actions (choose it to be
// fixed, dismiss it, start a sidebar about it, show it in the thread, open it in the review), and the card's (ask for the
// chosen ones to be fixed, open the review, carry on). Where the review ended, one quiet line stays,
// with a link to the review and, once put away, a way to bring the card back. The findings are read
// from the last round's card, the one copy; nothing here blocks: findings warn, never block.
// A click shows at once (Matt, 2026-11-28): Carry on, the x and Ask to fix put the card away before the server
// answers. Asking for fixes closes it whether or not every finding was chosen (Matt, 2026-11-30, issue 138): the ones
// not chosen stay on the round's card, and a toast says so, with Undo. A refusal brings it back, with the reason in
// the error line. Whether it shows is one rule, `shownReviewEnd`, with this window's marks (`reviewEndMark`).
// Show in thread goes where the finding is shown in full, by one rule (`findingThread`; Matt, 2026-11-30, issue 138).
import { memo, useMemo, useState } from 'react';
import { Eye, X } from 'lucide-react';
import type { ChatMessage } from '@kestrel/server/model';
import { countLine, findingAsideKey, findingSubject, priorityMark } from '@kestrel/server/findings';
import { openFindings, reviewEndLine, reviewEndMark, shownReviewEnd, undecidedFindings, type PendingChoices, type ReviewEnd } from '@kestrel/server/round-findings';
import { actOnFinding } from '../asides.ts';
import { askToFixLabel, OPEN_REVIEW, openReview, reviewEndActions } from '../reviewLinks.ts';
import { findingThread, type FindingThread, type ReviewerSession } from '@kestrel/server/finding-thread';
import { openSession, wantsNewTab } from '../route.ts';
import { AsideStart } from './AsideStart.tsx';
import { useMachineName } from '../machines.ts';
import { findingSelector, jumpTo } from '../messageJumps.ts';
import { bringBackCard, markFindingArrival, messageFocus, useApp } from '../store.ts';
import { OpenReviewButton } from './RoundFindingsCard.tsx';

/** What this window knows of the reviewer's session: listed, archived, or neither (and where the reviewed session runs, when not here). */
function useReviewerSession(reviewerId: string, sessionId: string): ReviewerSession {
  const known = useApp((s) => (s.sessionsById.has(reviewerId) ? 'listed' : s.workspace?.archived.sessions.some((x) => x.id === reviewerId) ? 'archived' : 'missing'));
  const machine = useMachineName(useApp((s) => s.sessionsById.get(sessionId)?.runsOn));
  return useMemo<ReviewerSession>(() => (known === 'missing' ? { kind: 'missing', ...(machine ? { machine } : {}) } : { kind: known }), [known, machine]);
}

/**
 * A finding's way to where it is shown in full (finding-thread.ts, issue 138): this conversation's round card, scrolled
 * to with the finding marked for a moment; or the reviewer's conversation, in a new tab; or the reason neither can be.
 */
function ShowInThread({ sessionId, place }: { sessionId: string; place: FindingThread }) {
  if (place.kind === 'unavailable') return <span className="review-end-unavailable">{place.reason}</span>;
  const here = place.kind === 'here';
  const go = () => {
    if (place.kind === 'reviewer') return openReview(place.reviewerId, place.at, true);
    if (jumpTo(sessionId, place.at, findingSelector(place.at, place.finding))) return markFindingArrival(place.at, place.finding);
    // No page of this conversation is listening (it is not the one on screen): open it there, at the card.
    messageFocus.set(sessionId, place.at);
    openSession(sessionId);
  };
  return (
    <button type="button" className="link-button" title={here ? 'Scroll to this finding in this conversation' : 'Open the reviewer’s conversation in a new tab at this finding'} onClick={go}>
      Show in thread
    </button>
  );
}

function Dock({ sessionId, cardId, end, messages }: { sessionId: string; cardId: string; end: ReviewEnd; messages: readonly ChatMessage[] }) {
  // Choices clicked and not answered yet: drawn as made until the server's card says so (or refuses).
  const [pending, setPending] = useState<PendingChoices>({});
  const { findings: all, numberOf } = useMemo(() => openFindings(messages, end), [messages, end]);
  const findings = useMemo(() => all.filter((f) => !pending.dismissed?.includes(f.id)).map((f) => (pending.asked?.includes(f.id) ? { ...f, fixAsked: true } : f)), [all, pending]);
  // Chosen to be fixed: what blocks, to begin with; a finding already sent to be fixed cannot be chosen again.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(findings.filter((f) => f.blocking && !f.fixAsked).map((f) => f.id)));
  const [busy, setBusy] = useState(false);
  const reviewer = useReviewerSession(end.reviewerId, sessionId);
  const picked = findings.filter((f) => chosen.has(f.id) && !f.fixAsked).map((f) => f.id);
  const toggle = (id: string) => setChosen((was) => (was.has(id) ? new Set([...was].filter((x) => x !== id)) : new Set([...was, id])));
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work();
    setBusy(false);
  };
  /** A choice shown at once, and forgotten again once the server has answered (its card then says it) or refused. */
  const choose = async (made: PendingChoices, work: () => Promise<unknown>) => {
    setPending((was) => ({ asked: [...(was.asked ?? []), ...(made.asked ?? [])], dismissed: [...(was.dismissed ?? []), ...(made.dismissed ?? [])] }));
    await work();
    setPending({});
  };
  return (
    <div className="review-end-card" role="group" aria-label="Review findings still open">
      <div className="suggestion-head">
        <Eye className="suggestion-icon" aria-hidden />
        <span className="suggestion-title">
          {end.reviewer} still has findings
        </span>
        <button type="button" className="suggestion-x" aria-label="Carry on" title="Carry on: put this card away. The findings stay on the round cards." onClick={() => void reviewEndActions.close(sessionId, cardId, end)}>
          <X aria-hidden />
        </button>
      </div>
      <p className="suggestion-reason">
        {findings.length > 0 ? countLine(findings) : 'No finding is left open.'} · They warn and never block.{end.problem ? ` ${end.problem}` : ''}
      </p>
      {findings.length > 0 && (
        <ul className="review-end-findings">
          {findings.map((f) => {
            const priority = priorityMark(f.priority);
            const number = numberOf.get(f.id);
            return (
              <li key={f.id} className="review-end-finding">
                <input type="checkbox" aria-label={`Ask to fix finding ${number}`} checked={chosen.has(f.id) && !f.fixAsked} disabled={busy || f.fixAsked === true} onChange={() => toggle(f.id)} />
                <span className={`finding-priority ${priority.kind}`}>{priority.label}</span>
                <span className="review-end-brief" title={f.brief}>
                  {f.brief}
                </span>
                <span className="review-end-marks">
                  {f.blocking && <span className="finding-blocks">Blocks</span>}
                  <span className="finding-number">Finding {number}</span>
                  {f.fixAsked && <span className="finding-done-note">Fix asked for</span>}
                </span>
                <span className="review-end-actions">
                  <button type="button" className="link-button" disabled={busy} onClick={() => void choose({ dismissed: [f.id] }, () => actOnFinding(sessionId, end.card!, f.id, 'dismiss'))}>
                    Dismiss
                  </button>
                  <AsideStart sessionId={sessionId} at={end.card!} asideKey={findingAsideKey(end.card!, f.id)} subject={findingSubject(f, number)} />
                  <ShowInThread sessionId={sessionId} place={findingThread(messages, end, f.id, reviewer)} />
                  <button type="button" className="link-button" title="Open the reviewer's conversation where this finding was made" onClick={(e) => openReview(end.reviewerId, end.at, wantsNewTab(e))}>
                    In the review
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <div className="suggestion-buttons">
        {findings.length > 0 && (
          <button type="button" className="suggestion-primary" disabled={busy || picked.length === 0} onClick={() => void choose({ asked: picked }, () => run(() => reviewEndActions.fix(sessionId, cardId, end, picked, undecidedFindings(messages, end, { ...pending, asked: [...(pending.asked ?? []), ...picked] }).length)))}>
            {askToFixLabel(picked.length)}
          </button>
        )}
        <button type="button" className="suggestion-quiet" onClick={(e) => openReview(end.reviewerId, end.at, wantsNewTab(e))}>
          {OPEN_REVIEW}
        </button>
        <button type="button" className="suggestion-quiet" onClick={() => void reviewEndActions.close(sessionId, cardId, end)}>
          Carry on
        </button>
      </div>
    </div>
  );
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
      <OpenReviewButton reviewerId={end.reviewerId} {...(end.at ? { at: end.at } : {})} />
      {end.state === 'closed' && (
        <button type="button" className="suggestion-undo" onClick={() => void reviewEndActions.reopen(sessionId, cardId, end)}>
          Show the card again
        </button>
      )}
    </div>
  );
});
