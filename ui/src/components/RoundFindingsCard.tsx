import { useReviewLightbox } from '../reviewLightbox.ts';
import { memo, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ExternalLink, MessageSquare, Minus } from 'lucide-react';
import { ANSWER_MAX, priorityMark } from '@kestrel/server/findings';
import { earlierText, roundNumbered, shownReviewEnd, type RoundFindings } from '@kestrel/server/round-findings';
import { askToFixFindings } from '../asides.ts';
import { OPEN_REVIEW, openReview, optionalReviewMark, reviewEndActions } from '../reviewLinks.ts';
import { putAwayCard, useApp } from '../store.ts';
import { wantsNewTab } from '../route.ts';
import { FindingActionRow, FindingCard } from './FindingCard.tsx';
import { Markdown } from './Markdown.tsx';
import '../styles/scrollbars.css';

interface Props {
  round: RoundFindings;
  sessionId: string;
  cardId: string;
}

export function OpenReviewButton({ reviewerId, at, cardId }: { reviewerId: string; at?: string; cardId?: string }) {
  const viewer = useReviewLightbox();
  return (
    <button type="button" className="link-button review-open" onClick={(e) => viewer && cardId && !wantsNewTab(e) ? viewer.open(cardId) : openReview(reviewerId, at, wantsNewTab(e))}>
      <ExternalLink aria-hidden /> {OPEN_REVIEW}
    </button>
  );
}

/**
 * A round the reviewer and the author passed between them, before the findings were final: one quiet
 * line that unfolds to what was handed over, for the record. Nothing on it asks anything of the user.
 */
function PassedRound({ round, sessionId, cardId }: Props) {
  const [open, setOpen] = useState(false);
  const kept = round.findings.filter((f) => !f.dismissed).length;
  return (
    <div className="review-round-line">
      <div className="suggestion-line">
        <button type="button" className="review-round-fold" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
          {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
          Round {round.round} of {round.rounds}: {round.reviewer} passed {kept === 1 ? '1 finding' : `${kept} findings`} to the author
        </button>
        <OpenReviewButton cardId={cardId} reviewerId={round.reviewerId} {...(round.at ? { at: round.at } : {})} />
      </div>
      {open && <FinalRound round={round} sessionId={sessionId} cardId={cardId} readOnly />}
    </div>
  );
}

export const RoundFindingsCard = memo(function RoundFindingsCard(props: Props) {
  const hasEnd = useApp((state) => state.details.get(props.sessionId)?.messages.some((message) => message.reviewEnd?.card === props.cardId));
  if (!props.round.final) return <PassedRound {...props} />;
  // The end message supplies the compact row, even when the dock has been minimized.
  if (hasEnd) return null;
  return <div className="suggestion-line review-end-line">
    <span>Review by {props.round.reviewer}</span>
    <OpenReviewButton cardId={props.cardId} reviewerId={props.round.reviewerId} {...(props.round.at ? { at: props.round.at } : {})} />
  </div>;
});

// Conversation rows are virtualized. Keep unsent choices when the card scrolls out of view.
// Finding indices stay zero-based so existing drafts resume at the same finding.
const SUMMARY_PAGE = -1;
interface ReviewDraft {
  index: number;
  selected: Set<string>;
  answers: Record<string, string>;
  comments: Record<string, string>;
}
const drafts = new Map<string, ReviewDraft>();

function reviewerCaption(reviewer: string): string {
  // Stored rounds include the preset name followed by "(agent · model · effort · Fast)".
  const preset = reviewer.match(/\(([^()·]+) · ([^()·]+?)(?: · [^()]*)?\)$/);
  if (!preset) return reviewer;
  const [, agent, model] = preset;
  const name = model!.replace(/^(opus|sonnet|haiku)\b/i, (family) => family[0]!.toUpperCase() + family.slice(1));
  return `${agent} ${name}`;
}

export function FinalRound({ round, sessionId, cardId, readOnly = false, expanded = false, onSubmitted, putAway, problem }: Props & { putAway?: () => void; problem?: string; readOnly?: boolean; expanded?: boolean; onSubmitted?: () => void }) {
  const { shown, numberOf } = roundNumbered(round.findings);
  const key = 'kestrel.review-draft.' + JSON.stringify([sessionId, cardId, round.reviewerId, round.round, round.at ?? '']);
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [draft, setDraft] = useState<ReviewDraft>(() => {
    const cached = drafts.get(key);
    if (cached) return cached;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const saved = JSON.parse(raw);
        if (Number.isInteger(saved.index) && saved.index >= SUMMARY_PAGE && Array.isArray(saved.selected) && saved.answers && saved.comments) {
          return { index: saved.index, selected: new Set<string>(saved.selected), answers: saved.answers, comments: saved.comments };
        }
      }
    } catch { /* The in-memory draft still works when storage is unavailable. */ }
    return { index: SUMMARY_PAGE, selected: new Set(shown.filter((f) => f.blocking).map((f) => f.id)), answers: {}, comments: {} };
  });
  const update = (changes: Partial<ReviewDraft>) => {
    const next = { ...draft, ...changes };
    drafts.set(key, next);
    setDraft(next);
    try {
      localStorage.setItem(key, JSON.stringify({ ...next, selected: [...next.selected] }));
      setStorageAvailable(true);
    } catch {
      setStorageAvailable(false);
    }
  };
  const [busy, setBusy] = useState(false);
  const index = Math.min(draft.index, shown.length - 1);
  const current = shown[index];
  const picked = shown.filter((f) => !f.dismissed && !f.fixAsked && draft.selected.has(f.id)).map((f) => f.id);
  const answers = Object.fromEntries(shown.filter((f) => !f.dismissed && f.question && !f.answer && draft.answers[f.id]?.trim()).map((f) => [f.id, draft.answers[f.id]!.trim()]));
  const comments = Object.fromEntries(shown.filter((f) => draft.comments[f.id]?.trim()).map((f) => [f.id, draft.comments[f.id]!.trim()]));
  const commentCount = Object.keys(comments).length;
  const answerCount = Object.keys(answers).length;
  const dock = shownReviewEnd(useApp((state) => state.details.get(sessionId)?.messages));
  const noResponses = !picked.length && !answerCount && !commentCount;
  const send = async () => {
    setBusy(true);
    try {
      const continued = noResponses && dock?.end.card === cardId;
      const submitted = continued
        ? await reviewEndActions.close(sessionId, dock.id, dock.end, 'Continuing without fixes.')
        : await askToFixFindings(sessionId, cardId, picked, answers, comments);
      if (submitted) {
        setDraft({ index: SUMMARY_PAGE, selected: new Set(), answers: {}, comments: {} });
        drafts.delete(key);
        if (dock?.end.card !== cardId) putAwayCard(optionalReviewMark(sessionId, cardId));
        onSubmitted?.();
        try { localStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
        if (!continued && dock?.end.card === cardId && shown.some((f) => !f.dismissed && !f.fixAsked && !picked.includes(f.id))) {
          await reviewEndActions.close(sessionId, dock.id, dock.end, picked.length ? 'Fixes requested.' : 'Review responses sent.');
        }
      }
    } finally {
      setBusy(false);
    }
  };
  const card = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const element = card.current;
    const pane = element?.closest('.conversation')?.querySelector('.conversation-body');
    if (!element || !pane) return;
    const dock = pane.parentElement?.querySelector('.composer-dock');
    const measure = () => {
      const bounds = pane.getBoundingClientRect();
      const bottom = Math.min(bounds.bottom, dock?.getBoundingClientRect().top ?? bounds.bottom);
      // The dock includes this card in its measured height so the transcript can scroll clear of it.
      const cardHeight = dock?.contains(element) ? element.getBoundingClientRect().height : 0;
      const room = bottom + cardHeight - bounds.top - 20;
      element.style.setProperty('--finding-room', Math.max(0, room) + 'px');
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(pane);
    if (dock) observer.observe(dock);
    return () => observer.disconnect();
  }, []);
  const [editingComment, setEditingComment] = useState<string | null>(null);
  const fateOf = new Map((round.earlier ?? []).map((e) => [e.id, e]));
  // What became of the round before's findings that are not on this card: fixed or withdrawn.
  const settled = (round.earlier ?? []).filter((e) => e.status === 'fixed' || e.status === 'withdrawn');
  const settledLabel = settled.every((entry) => entry.status === 'fixed') ? 'fix' : 'change';
  const verdict = round.verdict === 'clean' ? (round.earlier?.length ? 'Nothing left to change' : 'Nothing must change') : 'Changes recommended';
  const viewer = useReviewLightbox();
  const review = { onExpand: viewer && !expanded ? () => viewer.open(cardId) : undefined, reviewerId: round.reviewerId, ...(round.at ? { at: round.at } : {}) };
  return (
    <div ref={card} className={`review-reply finding-pager${!readOnly ? ' finding-editorial' : ''}`} role="group" aria-label="Review findings" data-card={cardId}>
      <div key={current?.id} className="finding-page-content" tabIndex={0} role="region" aria-label={current || readOnly ? 'Finding content' : 'Review summary'}
        onTouchStart={(event) => {
          const point = event.touches[0];
          swipe.current = point && event.touches.length === 1 && !(event.target as HTMLElement).closest('input, textarea, button, a, pre') ? { x: point.clientX, y: point.clientY } : null;
        }}
        onTouchCancel={() => { swipe.current = null; }}
        onTouchEnd={(event) => {
          const start = swipe.current;
          swipe.current = null;
          const end = event.changedTouches[0];
          if (!start || !end || readOnly || busy || event.touches.length) return;
          const dx = end.clientX - start.x;
          if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(end.clientY - start.y) * 2) return;
          update({ index: Math.max(SUMMARY_PAGE, Math.min(shown.length - 1, index + (dx < 0 ? 1 : -1))) });
        }}>
        <header className="finding-page-header">
          {!readOnly ? (
            <>
              <div className="finding-page-meta">
                <strong aria-live="polite">{current ? `Finding ${index + 1} of ${shown.length}` : 'Review summary'}</strong>
                {current && <>
                  <span className={`finding-priority ${priorityMark(current.priority).kind}`}>{priorityMark(current.priority).label}</span>
                  <span className="finding-page-status">{[
                    current.blocking && 'Blocking',
                    current.since !== undefined ? `Open since round ${current.since}` : round.round > 1 && 'New this round',
                  ].filter(Boolean).join(' · ')}</span>
                </>}
                {putAway && <button type="button" className="link-button finding-put-away" onClick={putAway} aria-label="Minimize findings"><Minus aria-hidden /> Minimize</button>}
              </div>
              <div className="finding-page-title prose" role="heading" aria-level={3}>
                <Markdown text={current?.brief ?? verdict} sessionId={sessionId} />
              </div>
              <div className="finding-round-caption">{reviewerCaption(round.reviewer)} and Round {round.round} of {round.rounds}</div>
            </>
          ) : <strong>Review by {round.reviewer}</strong>}
        </header>
        {problem && <p role="status">{problem}</p>}
        {(readOnly || current) && (
          <>
            <ul className="review-reply-findings">
              {(readOnly ? shown : shown.slice(index, index + 1)).map((f) => {
                const fate = fateOf.get(f.id);
                return <FindingCard key={f.id} finding={f} number={numberOf.get(f.id)} sessionId={sessionId} cardId={cardId} kind="rounds" actionsInFooter={!readOnly} titleInHeader={!readOnly} review={expanded ? undefined : review} readOnly={readOnly} {...(fate ? { note: earlierText(fate) } : {})} disabled={busy} draftAnswer={{ value: draft.answers[f.id] ?? '', change: (text) => update({ answers: { ...draft.answers, [f.id]: text } }) }} />;
              })}
            </ul>
            {!readOnly && current && editingComment === current.id && (
              <label className="finding-comment finding-answer-box">
                Comment (optional)
                <textarea autoFocus className="form-control" rows={2} maxLength={ANSWER_MAX} value={draft.comments[current.id] ?? ''} disabled={busy}
                  onChange={(event) => update({ comments: { ...draft.comments, [current.id]: event.target.value } })} />
              </label>
            )}
          </>
        )}
        {(readOnly || !current) && <section className="finding-round-context" aria-label="Review summary">
          {readOnly && <>
            <div className="finding-round-caption">Review summary</div>
            <div className="review-reply-decision"><strong>{verdict}</strong></div>
          </>}
          {round.summary && (
            <div className="prose review-reply-summary">
              <Markdown text={round.summary} sessionId={sessionId} />
            </div>
          )}
          {settled.length > 0 && (
            <details>
              <summary>{settled.length} {settled.length === 1 ? settledLabel : settledLabel === 'fix' ? 'fixes' : 'changes'} since round {round.round - 1}</summary>
              <ul className="review-earlier">
                {settled.map((e) => (
                  <li key={e.id}>
                    <span className={`review-earlier-mark ${e.status}`}>{e.status === 'fixed' ? 'Fixed' : 'Withdrawn'}</span>
                    <span className="review-earlier-text">
                      {earlierText(e)} <span className="review-earlier-brief">{e.brief}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {readOnly && !expanded && <OpenReviewButton cardId={cardId} {...review} />}
        </section>}
      </div>
      {!readOnly && shown.length > 0 && (
        <div className="finding-page-controls">
          {current && <>
            {!current.dismissed && !current.fixAsked && (
              <label className="finding-fix-choice">
                <input type="checkbox" checked={draft.selected.has(current.id)} disabled={busy} onChange={(event) => {
                  const selected = new Set(draft.selected);
                  if (event.target.checked) selected.add(current.id);
                  else selected.delete(current.id);
                  update({ selected });
                }} />
                Request fix for this finding
              </label>
            )}
            {current.fixAsked && <span className="finding-done-note">Fix requested</span>}
            <div className="finding-toolbar">
              <button type="button" className="link-button" aria-expanded={editingComment === current.id} onClick={() => setEditingComment(editingComment === current.id ? null : current.id)}>
                <MessageSquare aria-hidden />
                {editingComment === current.id ? 'Close comment' : draft.comments[current.id]?.trim() ? 'Edit your comment' : 'Leave a comment'}
              </button>
              {!expanded && current.dismissed && <OpenReviewButton cardId={cardId} {...review} />}
              <FindingActionRow key={current.id} kind="rounds" actionsInFooter finding={current} number={numberOf.get(current.id)} sessionId={sessionId} cardId={cardId} review={expanded ? undefined : review} disabled={busy} />
            </div>
          </>}
          <footer className="finding-navigation" aria-label="Finding navigation">
            <div className="finding-progress">
              {current && editingComment === current.id && <span>{storageAvailable ? 'Responses autosave on this device.' : 'Responses are kept in this window.'}</span>}
              {current ? <span>{picked.length} {picked.length === 1 ? 'fix' : 'fixes'} selected · {commentCount} {commentCount === 1 ? 'comment' : 'comments'}{answerCount > 0 && ` · ${answerCount} ${answerCount === 1 ? 'answer' : 'answers'}`}</span> : <span>{shown.length} {shown.length === 1 ? 'finding' : 'findings'}</span>}
            </div>
            <div className="finding-navigation-buttons">
              {current && (
                <button type="button" className="secondary-button" disabled={busy} onClick={() => update({ index: index - 1 })}>
                  <ChevronLeft aria-hidden /> {index === 0 ? 'Review summary' : 'Previous'}
                </button>
              )}
              {index < shown.length - 1 ? (
                <button type="button" className="primary-button" disabled={busy} onClick={() => update({ index: index + 1 })}>
                  {current ? 'Next finding' : 'View first finding'} <ChevronRight aria-hidden />
                </button>
              ) : (
                <button type="button" className="primary-button" disabled={busy || (noResponses && dock?.end.card !== cardId)} onClick={() => void send()}>
                  {busy ? 'Submitting…' : noResponses && dock?.end.card === cardId ? 'Continue without fixes' : 'Submit review'}
                </button>
              )}
            </div>
          </footer>
        </div>
      )}
    </div>
  );
}
