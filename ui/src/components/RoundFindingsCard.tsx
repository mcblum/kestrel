import { accountStorageKey } from '../account-storage.ts';
import { useReviewLightbox } from '../reviewLightbox.ts';
import { FindingFooter, FindingPager } from './FindingPager.tsx';
import type { MinimizedStatus } from './InteractionCard.tsx';
import { memo, useState } from 'react';
import { ExternalLink, Eye, GitPullRequest } from 'lucide-react';
import { ResultRow, SummaryCard } from './InlineCard.tsx';
import { ANSWER_MAX, priorityMark } from '@kestrel/agent-contract/shared/findings';
import { earlierText, roundNumbered, shownReviewEnd, type RoundFindings } from '@kestrel/agent-contract/shared/round-findings';
import { askToFixFindings } from '../asides.ts';
import { OPEN_REVIEW, closeOptionalFindings, openReview, reviewEndActions } from '../reviewLinks.ts';
import { useApp } from '../store.ts';
import { opener } from '../route.ts';
import { FindingActionRow, FindingCard } from './FindingCard.tsx';
import { Markdown } from './Markdown.tsx';
import '../styles/scrollbars.css';

interface Props {
  round: RoundFindings;
  sessionId: string;
  cardId: string;
}

export function OpenReviewButton({ reviewerId, at, cardId, standard }: { reviewerId: string; at?: string; cardId?: string; standard?: boolean }) {
  const viewer = useReviewLightbox();
  return (
    <button type="button" className={standard ? "secondary-button" : "link-button review-open"} {...opener(newTab => viewer && cardId && !newTab ? viewer.open(cardId) : openReview(reviewerId, at, newTab), () => openReview(reviewerId, at))}>
      {!standard && <ExternalLink aria-hidden />} {OPEN_REVIEW} {standard && <ExternalLink aria-hidden />}
    </button>
  );
}

/**
 * A round the reviewer and the author passed between them, before the findings were final: a summary
 * (design/card-style-guide/inline.md) naming the round and what was handed over, Open the review, and the findings
 * behind the chevron for the record. Nothing on it asks anything of the user.
 */
function PassedRound({ round, sessionId, cardId }: Props) {
  const kept = round.findings.filter((f) => !f.dismissed).length;
  return (
    <SummaryCard className="review-round-line" icon={<GitPullRequest aria-hidden />} type={round.reviewer} status={{ text: `Round ${round.round} of ${round.rounds}` }}
      subject={`${kept === 1 ? '1 finding' : `${kept} findings`} passed to the author`} foldKey={`round:${cardId}`} detailLabel="Show the findings of this round"
      action={<OpenReviewButton standard cardId={cardId} reviewerId={round.reviewerId} {...(round.at ? { at: round.at } : {})} />}
      detail={<FinalRound round={round} sessionId={sessionId} cardId={cardId} readOnly />} />
  );
}

export const RoundFindingsCard = memo(function RoundFindingsCard(props: Props) {
  const hasEnd = useApp((state) => state.details.get(props.sessionId)?.messages.some((message) => message.reviewEnd?.card === props.cardId));
  if (!props.round.final) return <PassedRound {...props} />;
  // The end message supplies the compact row, even when the dock has been minimized.
  if (hasEnd) return null;
  return <ResultRow className="review-end-line">
    <Eye aria-hidden />
    <span className="card-row-summary">Review by {props.round.reviewer}</span>
    <span className="card-row-actions"><OpenReviewButton cardId={props.cardId} reviewerId={props.round.reviewerId} {...(props.round.at ? { at: props.round.at } : {})} /></span>
  </ResultRow>;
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

export function FinalRound({ round, sessionId, cardId, readOnly = false, expanded = false, onSubmitted, putAway, exit, decision, minimized, onMinimize, minimizedStatus }: Props & { minimized?: boolean; onMinimize?: (small: boolean) => void; minimizedStatus?: MinimizedStatus; exit?: () => void; putAway?: () => void; decision?: ReturnType<typeof shownReviewEnd>; readOnly?: boolean; expanded?: boolean; onSubmitted?: () => void }) {
  const { shown, numberOf } = roundNumbered(round.findings);
  const key = accountStorageKey('kestrel.review-draft.' + JSON.stringify([sessionId, cardId, round.reviewerId, round.round, round.at ?? '', ...(round.repeated ?? [])]));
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
    return { index: SUMMARY_PAGE, selected: new Set(shown.filter((f) => f.blocking && !round.repeated?.includes(f.id)).map((f) => f.id)), answers: {}, comments: {} };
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
  // A mirrored dock can have the live ending before its stored detail catches up.
  const messages = useApp(state => decision === undefined ? state.details.get(sessionId)?.messages : undefined);
  const dock = decision === undefined ? shownReviewEnd(messages, undefined, id => id === round.reviewerId) : decision;
  const problem = dock?.end.card === cardId ? dock.end.problem : undefined;
  const noResponses = !picked.length && !answerCount && !commentCount;
  const send = async () => {
    setBusy(true);
    try {
      if (noResponses) {
        if (dock?.end.card === cardId && !await reviewEndActions.close(sessionId, dock.id, dock.end, 'Continuing without fixes.')) return;
      } else if (!await askToFixFindings(sessionId, cardId, picked, answers, comments)) {
        return;
      }

      setDraft({ index: SUMMARY_PAGE, selected: new Set(), answers: {}, comments: {} });
      drafts.delete(key);
      // Optional findings have no ending to close: the card itself is closed at its owner, so it does not come back.
      if (dock?.end.card !== cardId && !readOnly) await closeOptionalFindings(sessionId, cardId);
      onSubmitted?.();
      try { localStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
    } finally {
      setBusy(false);
    }
  };
  const [editingComment, setEditingComment] = useState<string | null>(null);
  const fateOf = new Map((round.earlier ?? []).map((e) => [e.id, e]));
  // What became of the round before's findings that are not on this card: fixed or withdrawn.
  const settled = (round.earlier ?? []).filter((e) => e.status === 'fixed' || e.status === 'withdrawn');
  const settledLabel = settled.every((entry) => entry.status === 'fixed') ? 'fix' : 'change';
  const verdict = round.verdict === 'clean' ? (round.earlier?.length ? 'Nothing left to change' : 'Nothing must change') : 'Changes recommended';
  const viewer = useReviewLightbox();
  const review = { onExpand: viewer && !expanded ? () => viewer.open(cardId) : undefined, reviewerId: round.reviewerId, ...(round.at ? { at: round.at } : {}) };
  // One action row (design/review-finding/paged.html): the fix request at its left, the finding's commands at its right;
  // in the body under the finding, the count and pager in the footer beside the card's Cancel (design/card-cancel/).
  const tools = <>
    {current && <>
      <div className="finding-toolbar">
        {!current.dismissed && !current.fixAsked && (
          <label className="finding-fix-choice">
            <input type="checkbox" checked={draft.selected.has(current.id)} disabled={busy} onChange={(event) => {
              const selected = new Set(draft.selected);
              if (event.target.checked) selected.add(current.id);
              else selected.delete(current.id);
              update({ selected });
            }} />
            {round.repeated?.includes(current.id) ? 'Request this fix again' : 'Request fix for this finding'}
          </label>
        )}
        {current.fixAsked && <span className="finding-done-note">Fix requested</span>}
        <button type="button" className="secondary-button finding-comment-action" aria-expanded={editingComment === current.id} onClick={() => setEditingComment(editingComment === current.id ? null : current.id)}>
          {editingComment === current.id ? 'Close comment' : draft.comments[current.id]?.trim() ? 'Edit your comment' : 'Leave a comment'}
        </button>
        {!expanded && current.dismissed && <OpenReviewButton cardId={cardId} {...review} />}
        <FindingActionRow key={current.id} kind="rounds" actionsInFooter finding={current} number={numberOf.get(current.id)} sessionId={sessionId} cardId={cardId} review={expanded ? undefined : review} disabled={busy} />
      </div>
    </>}
  </>;
  const controls = <>
    <FindingFooter index={index} count={shown.length} disabled={busy} onStep={direction => update({ index: index + direction })}
      secondary={!current && !expanded ? <OpenReviewButton {...review} standard /> : undefined}
      progress={<>
        {current && editingComment === current.id && <span>{storageAvailable ? 'Responses autosave on this device.' : 'Responses are kept in this window.'}</span>}
        {current ? <span>{picked.length} {picked.length === 1 ? 'fix' : 'fixes'} selected · {commentCount} {commentCount === 1 ? 'comment' : 'comments'}{answerCount > 0 && ` · ${answerCount} ${answerCount === 1 ? 'answer' : 'answers'}`}</span> : <span>{shown.length} {shown.length === 1 ? 'finding' : 'findings'}</span>}
      </>}
      finish={
        <button type="button" className="primary-button" disabled={busy} onClick={() => void send()}>
          {busy ? 'Submitting…' : noResponses ? (!shown.length && dock?.end.card !== cardId ? 'Done' : 'Continue without fixes') : 'Submit review'}
        </button>
      } />
  </>;
  return (
    <FindingPager cardId={cardId} page={current?.id} summary={!current && !readOnly} editorial={!readOnly}
      onStep={!busy && !readOnly ? (step) => update({ index: Math.max(SUMMARY_PAGE, Math.min(shown.length - 1, index + step)) }) : undefined}
      tools={!readOnly ? tools : null} controls={!readOnly ? controls : null}
      shell={{
        className: !readOnly && !current ? 'review-summary-card' : undefined,
        compact: readOnly ? undefined : 'wrap',
        context: !readOnly && !current ? `${reviewerCaption(round.reviewer)} · Round ${round.round} of ${round.rounds}` : undefined,
        title: readOnly ? `Review by ${round.reviewer}` : current?.brief ?? 'Review summary',
        heading: !readOnly && current ? <Markdown text={current.brief} sessionId={sessionId} /> : undefined,
        label: !readOnly && current && <div className="finding-page-meta">
          <strong aria-live="polite">{`Finding ${index + 1} of ${shown.length}`}</strong>
          <span className={`finding-priority ${priorityMark(current.priority).kind}`}>{priorityMark(current.priority).label}</span>
          <span className="finding-page-status">{[
            current.blocking && 'Blocking',
            current.since !== undefined ? `Open since round ${current.since}` : round.round > 1 && 'New this round',
          ].filter(Boolean).join(' · ')}</span>
        </div>,
        cancel: exit && { label: 'Cancel review', effect: 'Ends this review without sending your responses or requesting fixes. Existing findings stay in the conversation.' }, onExit: exit, busy,
        minimizeLabel: 'Minimize findings', restoreLabel: 'Restore findings',
        acknowledge: readOnly, minimized, minimizedStatus, onMinimize: onMinimize ?? (putAway && (() => putAway())),
        expanded, resize: review.onExpand && { label: 'Expand findings', onClick: review.onExpand },
      }}>
        {!readOnly && current && <div className="finding-round-caption interaction-context">{reviewerCaption(round.reviewer)} and Round {round.round} of {round.rounds}</div>}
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
                <textarea autoFocus className="form-control" rows={2} aria-label="Comment (optional)" placeholder="Comment (optional)…" maxLength={ANSWER_MAX} value={draft.comments[current.id] ?? ''} disabled={busy}
                  onChange={(event) => update({ comments: { ...draft.comments, [current.id]: event.target.value } })} />
              </label>
            )}
          </>
        )}
        {(readOnly || !current) && <section className="finding-round-context" aria-label="Review summary">
          <strong className="interaction-outcome">{verdict}</strong>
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
    </FindingPager>
  );
}
