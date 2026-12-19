import { useCardMinimized } from '../cardMinimized.ts';
import { accountStorageKey } from '../account-storage.ts';
// A finished review of somebody else's pull request, handed over by the agent with `post_review`
// (server: shared/review-reply.ts, review-requests/reply.ts). Until it is posted the verdict and
// the summary and each finding can be changed here, and a finding dismissed (FindingCard.tsx, the one
// finding component both reviews use);
// Post review sends what is kept to the host as it stands; an approval may go up alone, and one over
// blocking findings is confirmed first (ApproveOverBlocking). Once posted it
// only says what went up. The card itself is server data and comes from the conversation; what is
// typed here before posting is a draft of this card's own.
import { memo, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Ellipsis, Eye, LogOut, Plane, TriangleAlert } from 'lucide-react';
import { blockingFindings, isCleanApproval, keptFindings, postable, postedSummary, VERDICT_LABEL, VERDICT_POSTED, verdictFor, type ReviewFinding, type ReviewReply, type ReviewVerdict } from '@kestrel/agent-contract/shared/review-reply';
import { ANSWER_MAX, priorityMark, numberedFindings, type Finding } from '@kestrel/agent-contract/shared/findings';
import { placeFinding, placementText } from '@kestrel/agent-contract/shared/diff-anchors';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import { useReviewLightbox } from '../reviewLightbox.ts';
import { TwoLineMenu } from './controls/TwoLineMenu.tsx';
import { FindingFooter, FindingPager } from './FindingPager.tsx';
import { act, bringBackCard, call, useApp, putAwayCard } from '../store.ts';
import { DialogShell } from './DialogShell.tsx';
import { InteractionCard } from './InteractionCard.tsx';
import { ResultRow } from './InlineCard.tsx';
import { Markdown } from './Markdown.tsx';
import { FindingActionRow, FindingCard } from './FindingCard.tsx';

interface Props {
  review: ReviewReply;
  sessionId: string;
  cardId: string;
}

const reviewActions = {
  approve_without_comment: 'Approve without comment',
  approve: 'Approve with comments',
  comment: 'Submit comments',
  request_changes: 'Request changes',
};
type ReviewAction = keyof typeof reviewActions;

function ReviewSubmitButton({ action, posting, disabled, onChoose, onSubmit }: {
  action: ReviewAction; posting: boolean; disabled: boolean;
  onChoose: (action: ReviewAction) => void; onSubmit: () => void;
}) {
  return <div className="review-submit-split" role="group" aria-label="Submit review">
    <TwoLineMenu label="Choose review action" triggerClassName="review-submit-choice" side="above"
      triggerIcon={<ChevronDown size={16} aria-hidden />} disabled={posting}
      choices={(Object.keys(reviewActions) as ReviewAction[]).map(value => ({
        key: value, name: reviewActions[value], checked: value === action, run: () => onChoose(value),
      }))} />
    <button type="button" className="primary-button" disabled={posting || disabled} onClick={onSubmit}>
      {posting ? 'Submitting…' : reviewActions[action]}
    </button>
  </div>;
}

/** Asked before an approval is posted while the review still holds findings marked blocking. */
function ApproveOverBlocking({ blocking, withoutComment, onClose, onApprove }: { blocking: readonly ReviewFinding[]; withoutComment: boolean; onClose: () => void; onApprove: () => void }) {
  const n = blocking.length;
  const actions = (
    <button type="button" className="pr-merge-confirm worktree-discard" onClick={onApprove}>
      <Check size={15} aria-hidden />
      Approve anyway
    </button>
  );
  return (
    <DialogShell icon={<TriangleAlert size={20} aria-hidden />} eyebrow="REVIEW" title={`Approve with ${n === 1 ? 'a blocking finding' : `${n} blocking findings`}?`} busy={false} danger onClose={onClose} actions={actions}>
      <p className="worktree-summary">The review found {n === 1 ? 'a problem' : `${n} problems`} it thinks must be fixed before this merges:</p>
      <ul className="worktree-commits review-approve-blocking">
        {blocking.map((f) => <li key={f.id}><span>{f.brief}</span></li>)}
      </ul>
      <p className="worktree-warning">{withoutComment ? 'Only the approval is posted. The author is not told about ' + (n === 1 ? 'it' : 'them') + '.' : 'The approval is posted with the summary and the findings as comments, still marked blocking.'}</p>
    </DialogShell>
  );
}

export function ReviewReplyLine({ review, sessionId, cardId }: Props) {
  const viewer = useReviewLightbox();
  if (!viewer) return <ReviewReplyCard review={review} sessionId={sessionId} cardId={cardId} />;
  return <ResultRow className="review-end-line"><Eye aria-hidden />
    <span className="card-row-summary">Review of {review.sha.slice(0, 7)} · {review.posted ? 'Posted as ' + VERDICT_POSTED[review.posted.verdict] : VERDICT_LABEL[review.verdict]}</span>
    <span className="card-row-actions"><button type="button" className="link-button" onClick={() => viewer.open(cardId)}>Open review</button></span>
  </ResultRow>;
}

export function ReviewReplyDock({ messages, sessionId }: { messages?: readonly ChatMessage[]; sessionId: string }) {
  const offer = useApp(s => s.sessionsById.get(sessionId)?.review?.offer);
  const latest = messages?.findLast(m => m.review);
  const cardId = latest?.id;
  const key = JSON.stringify(['review-reply', sessionId, cardId]);
  const [minimized, setMinimized] = useCardMinimized(key);
  const exited = useApp(s => s.putAway.has(key + '.exited'));
  const viewer = useReviewLightbox();
  if (offer && latest?.id === offer.cardId && latest.review?.posted?.verdict === 'request_changes') {
    return <ReviewAutopilotOffer key={offer.cardId} sessionId={sessionId} cardId={offer.cardId} />;
  }
  if (exited || !cardId || !latest?.review || latest.review.posted || latest.review.closed || viewer?.active === cardId) return null;
  return <ReviewReplyCard key={cardId} review={latest.review} cardId={cardId} sessionId={sessionId} minimized={minimized} restore={() => setMinimized(false)} minimize={() => setMinimized(true)} exit={() => void closeReviewReply(sessionId, cardId, key + '.exited')} resize={viewer ? () => viewer.open(cardId) : undefined} />;
}

/**
 * Cancel review: the card goes here at once and is closed at its owner (review-requests/reply.ts `close`, the route a
 * phone's card uses), so it is not raised again after a reload or on another device; a refusal brings it back.
 */
async function closeReviewReply(sessionId: string, cardId: string, mark: string): Promise<void> {
  putAwayCard(mark);
  const done = await act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/review-reply`, { method: 'POST', body: JSON.stringify({ cardId, close: true }) }).then(() => true));
  if (done !== true) bringBackCard(mark);
}

export function ReviewAutopilotOffer({ sessionId, cardId }: { sessionId: string; cardId: string }) {
  const accountDefault = useApp(s => s.workspace?.reviewAutoApprove === true);
  const [approve, setApprove] = useState(accountDefault);
  const [saving, setSaving] = useState(false);
  const chooseApproval = async (selected: boolean) => {
    setSaving(true);
    try {
      const saved = await act(() => call<{ selected: boolean }>('/api/review-auto-approve', { method: 'PUT', body: JSON.stringify({ selected }) }));
      if (saved) setApprove(saved.selected);
    } finally { setSaving(false); }
  };
  const [busy, setBusy] = useState(false);
  const answer = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    await act(() => call(`/api/sessions/${sessionId}/review-autopilot`, {
      method: 'POST', body: JSON.stringify({ cardId, on, autoApprove: on && approve }),
    }));
    setBusy(false);
  };
  return <InteractionCard compact="wrap" icon={<Plane />} title="Turn on Autopilot for this review?" label="Review submitted"
    className="review-autopilot-offer" busy={busy} cancel={{ label: 'Cancel Autopilot', effect: 'Leaves this pull request unwatched: new commits are not reviewed here.' }} onExit={() => void answer(false)}
    footer={<div className="interaction-card-actions">
      <button type="button" className="primary-button" disabled={busy || saving} onClick={() => void answer(true)}>
        {approve ? 'Watch and auto-approve' : 'Watch for changes'}
      </button>
    </div>}>
    <p>Watch this pull request and review each new commit in this session.</p>
    <label className="review-autopilot-choice">
      <input type="checkbox" checked={approve} disabled={busy || saving} onChange={e => chooseApproval(e.target.checked)} />
      <span>Allow Autopilot to approve this pull request
        <small>Approve the latest commit only when all requested fixes are in and the review finds no remaining blockers.</small>
      </span>
    </label>
  </InteractionCard>;
}

interface ReplyDraft {
  verdict: ReviewVerdict;
  summary: string;
  findings: readonly ReviewFinding[];
  bare: boolean | null;
  picked: boolean;
  page?: string;
  findingEditor?: 'edit' | 'comment' | null;
  editDraft?: Finding;
}

function findingChanged(finding: Finding, original?: Finding): boolean {
  return !original || finding.priority !== original.priority || finding.blocking !== original.blocking
    || !!finding.dismissed !== !!original.dismissed || finding.brief !== original.brief
    || (finding.detail ?? '') !== (original.detail ?? '') || (finding.fix ?? '') !== (original.fix ?? '')
    || (finding.userComment ?? '') !== (original.userComment ?? '');
}

export const ReviewReplyCard = memo(function ReviewReplyCard({ review, sessionId, cardId, minimized, restore, minimize, exit, resize, expanded }: Props & { minimized?: boolean; restore?: () => void; minimize?: () => void; exit?: () => void; resize?: () => void; expanded?: boolean }) {
  const draftKey = accountStorageKey('kestrel.reply-draft.' + JSON.stringify([sessionId, cardId]));
  const [draft, setDraft] = useState<ReplyDraft>(() => {
    const initial = { verdict: review.verdict, summary: review.summary, findings: review.findings ?? [], bare: null, picked: false };
    try {
      const saved = !review.posted && sessionStorage.getItem(draftKey);
      if (saved) return { ...initial, ...JSON.parse(saved) };
    } catch { /* Storage is optional. */ }
    return initial;
  });
  const { summary, findings, bare, picked } = draft;
  const verdict = picked ? draft.verdict : verdictFor(review.verdict, findings);
  const edit = (changes: Partial<ReplyDraft>) => {
    const next = { ...draft, ...changes };
    setDraft(next);
    if (!review.posted) {
      try { sessionStorage.setItem(draftKey, JSON.stringify(next)); } catch { /* Keep the draft in memory. */ }
    }
  };
  const author = useApp(s => {
    const mark = s.sessionsById.get(sessionId)?.review;
    if (!mark || mark.author) return mark?.author;
    return s.reviewRequests.requests.find(r => r.key === mark.key)?.author || s.reviewRequests.dismissed.find(r => r.key === mark.key)?.author;
  });
  const [closed, setClosed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [posting, setPosting] = useState(false);
  const { findingEditor } = draft;
  const setFindingEditor = (editor: ReplyDraft['findingEditor']) => edit({ findingEditor: editor, editDraft: undefined });
  const [previewing, setPreviewing] = useState(false);
  const [exitPrompt, setExitPrompt] = useState<'confirm' | 'storage-error' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const posted = review.posted;
  const box = useRef<HTMLTextAreaElement>(null);
  // The box takes the cursor and comes into view as it opens.
  useEffect(() => {
    if (!editing) return;
    box.current?.focus();
    box.current?.scrollIntoView({ block: 'nearest' });
  }, [editing]);
  // Reconsider a manual choice when the reviewer changes what they want to send.
  const changeFinding = (next: ReviewFinding, closeEditor = false) => {
    const after = findings.map((f) => (f.id === next.id ? next : f));
    const previous = findings.find(f => f.id === next.id);
    const intentChanged = previous?.blocking !== next.blocking || previous?.dismissed !== next.dismissed
      || previous?.userComment !== next.userComment;
    edit({ findings: after, ...(closeEditor ? { findingEditor: null, editDraft: undefined } : {}), ...(intentChanged ? { picked: false, bare: null } : {}) });
  };
  // What only Kestrel sets on a finding (the answer to its question) comes from the card as the server has it, not the draft.
  const own = new Map((review.findings ?? []).map((f) => [f.id, f]));
  const withMarks = (f: ReviewFinding): ReviewFinding => {
    const server = own.get(f.id);
    return server?.answer && !f.answer ? { ...f, answer: server.answer } : f;
  };
  // Keep page positions stable when a checkbox changes priority order or a finding is dismissed.
  const { shown, numberOf } = numberedFindings(posted ? keptFindings(review.findings ?? []) : review.findings ?? []);
  const editedById = new Map(findings.map(f => [f.id, f]));
  const ordered = posted ? shown : shown.map(f => withMarks(editedById.get(f.id) ?? f));
  const index = ordered.findIndex(f => f.id === draft.page);
  const current = ordered[index];
  const step = (direction: number) => {
    setEditing(false);
    setPreviewing(false);
    edit({ findingEditor: null, editDraft: undefined, page: ordered[Math.max(-1, Math.min(ordered.length - 1, index + direction))]?.id });
  };

  const kept = keptFindings(findings);
  const included = kept.length;
  const commentCount = kept.filter(f => f.userComment?.trim()).length;
  const withoutComment = verdict === 'approve' && (picked && bare !== null ? bare : isCleanApproval(verdict, findings) && summary === review.summary);
  const blocking = blockingFindings(findings);
  // Where each kept finding goes on the host (shared/diff-anchors.ts): said before posting, and after it where the host moved one.
  const whereItGoes = (f: Finding): string | undefined => {
    if (f.dismissed || withoutComment || posted?.withoutComment) return undefined;
    const moved = posted?.moved?.[f.id];
    if (moved) return `In the summary, because ${moved}.`;
    const text = placementText(placeFinding(f, review.anchors));
    return posted ? text.replace(/^On the code at (.*?)(, if the host takes it there)?\.$/, 'Posted on the code at $1.').replace(/^In the summary,/, 'Posted in the summary,') : text;
  };
  const outgoing = previewing ? postable({ summary, findings: [...findings], anchors: review.anchors }, withoutComment) : null;

  const post = async () => {
    setPosting(true);
    // The posted card comes back through the conversation; a refusal is shown by `act`.
    const result = await act(() => call<ReviewReply>(`/api/sessions/${sessionId}/review-reply`, { method: 'POST', body: JSON.stringify({ cardId, verdict, summary, findings, withoutComment }) }));
    if (result) { try { sessionStorage.removeItem(draftKey); } catch { /* Storage is optional. */ } }
    setPosting(false);
  };
  // Approving over findings the review marked blocking is the user's call, made knowingly.
  const submit = () => (verdict === 'approve' && blocking.length > 0 ? setConfirming(true) : void post());

  const submitButton = <ReviewSubmitButton action={withoutComment ? 'approve_without_comment' : verdict} posting={posting}
    disabled={!withoutComment && !summary.trim()} onChoose={choice => {
      edit({ picked: true, bare: choice === 'approve_without_comment', verdict: choice === 'approve_without_comment' ? 'approve' : choice });
    }} onSubmit={() => { setPreviewing(false); submit(); }} />;

  const proposed = verdict;
  const decision = { approve: 'Approval recommended', request_changes: 'Changes recommended', comment: 'Review comments' };
  const title = current?.brief ?? (posted ? 'Posted as ' + VERDICT_POSTED[posted.verdict] : decision[proposed]);
  const findingProps = current && { finding: current, number: numberOf.get(current.id), sessionId, cardId, kind: 'review' as const, titleInHeader: true, disabled: posting };
  const collapse = minimize ?? (() => setClosed(true));
  const leave = exit ?? (() => setDismissed(true));
  const [dismissed, setDismissed] = useState(false);
  const requestExit = () => {
    const originalVerdict = verdictFor(review.verdict, review.findings ?? []);
    const changed = summary !== review.summary || verdict !== originalVerdict
      || withoutComment !== isCleanApproval(originalVerdict, review.findings ?? [])
      || findings.some(f => findingChanged(f, own.get(f.id)))
      || (draft.editDraft && findingChanged(draft.editDraft, current));
    if (!posted && changed) setExitPrompt('confirm');
    else leave();
  };
  const saveAndExit = () => {
    try { sessionStorage.setItem(draftKey, JSON.stringify(draft)); }
    catch { setExitPrompt('storage-error'); return; }
    setExitPrompt(null);
    leave();
  };
  const exitDialog = exitPrompt && <DialogShell icon={<LogOut aria-hidden />} eyebrow="PULL REQUEST REVIEW" title="Cancel with an unposted draft?"
        busy={false} closeLabel="Keep reviewing" onClose={() => setExitPrompt(null)}
        actions={<button type="button" className="primary-button" onClick={saveAndExit}>Cancel review</button>}>
        <p>Nothing is posted. Your edits and comments stay in this tab: choose Open review in the conversation to pick up where you left off.</p>
        {exitPrompt === 'storage-error' && <p role="alert">Kestrel couldn’t save this draft in the tab. Keep reviewing or try exiting again.</p>}
      </DialogShell>;
  if (dismissed) return null;
  // One action row (design/review-finding/paged.html): the fix request at its left, the finding's commands at its right.
  // The finding's commands under its text in the body; the count and pager in the footer beside Cancel review (design/card-cancel/).
  const tools = <>
    {findingProps && <div className="finding-toolbar">
      {current && !posted && !current.dismissed && <label className="finding-fix-choice">
        <input type="checkbox" checked={current.blocking} disabled={posting} onChange={e => changeFinding({ ...current, blocking: e.target.checked })} />
        Request {author ? '@' + author.replace(/^@/, '') : 'the author'} fix this issue
      </label>}
      <FindingActionRow {...findingProps} actionsInFooter onChange={posted ? undefined : changeFinding} onEdit={() => setFindingEditor('edit')}
        commentAction={!posted && <button type="button" className="secondary-button finding-comment-action" aria-expanded={findingEditor === 'comment'} onClick={() => setFindingEditor(findingEditor === 'comment' ? null : 'comment')}>
          {findingEditor === 'comment' ? 'Close comment' : current?.userComment?.trim() ? 'Edit your comment' : 'Leave a comment'}
        </button>} />
      {/* After the row in reading and tab order, as it is drawn: the comment box opens under the buttons. */}
      {current && !current.dismissed && (!posted && findingEditor === 'comment' ? (
        <label className="finding-comment finding-answer-box">
          <textarea autoFocus className="form-control" rows={2} aria-label="Comment for the PR author" placeholder="Comment for the PR author…" maxLength={ANSWER_MAX} value={current.userComment ?? ''} disabled={posting}
            onChange={event => changeFinding({ ...current, userComment: event.target.value })} />
        </label>
      ) : current.userComment?.trim() && (
        <div className="prose finding-comment">
          <strong>Your comment</strong>
          <Markdown text={current.userComment} sessionId={sessionId} />
        </div>
      ))}
    </div>}
  </>;
  const controls = <>
    <FindingFooter index={index} count={ordered.length} disabled={posting} onStep={step}
      progress={<>
        <span>{posted ? 'Posted as ' + VERDICT_POSTED[posted.verdict] : current ? `${blocking.length} ${blocking.length === 1 ? 'fix' : 'fixes'} selected · ${commentCount} ${commentCount === 1 ? 'comment' : 'comments'}` : `${included} ${included === 1 ? 'finding' : 'findings'}`}</span>

      </>}
      finish={!posted && submitButton} />
  </>;
  return (
    <><FindingPager cardId={cardId} page={current?.id} summary={!current} tools={tools} controls={controls} onStep={posting ? undefined : step}
      shell={{
        className: "pr-review-reply", compact: 'wrap', title, heading: <Markdown text={title} sessionId={sessionId} />, label: <div className="finding-page-meta">
          <strong aria-live="polite">{current ? `Finding ${index + 1} of ${ordered.length}` : 'Review summary'}</strong>
          {current && <span className={`finding-priority ${priorityMark(current.priority).kind}`}>{priorityMark(current.priority).label}</span>}
          {current?.blocking && <span className="finding-page-status">Blocking</span>}
        </div>,
        acknowledge: !!posted && ordered.length === 0, busy: posting, onExit: requestExit,
        ...(posted ? { exitLabel: 'Exit findings' } : { cancel: { label: 'Cancel review', effect: 'Ends the review without posting a verdict or comments to the pull request.' } }),
        minimized: closed || !!minimized, minimizedStatus: { marker: <Eye />, title: 'Review findings' },
        minimizeLabel: 'Minimize findings', restoreLabel: 'Restore review findings',
        onMinimize: small => small ? collapse() : (restore ?? (() => setClosed(false)))(),
        expanded, resize: resize && { label: expanded ? 'Return to dock' : 'Expand findings', onClick: resize },
        headerAction: !posted && <TwoLineMenu label="Review options" triggerClassName="review-more-choice"
              triggerIcon={<Ellipsis size={18} aria-hidden />} disabled={posting} choices={[
                ...(current && !current.dismissed ? [
                  { key: 'edit', name: 'Edit finding', run: () => setFindingEditor('edit') },
                  { key: 'exclude', name: 'Exclude from review', run: () => changeFinding({ ...current, dismissed: true }, true) },
                ] : []),
                { key: 'preview', name: 'Preview submission', run: () => setPreviewing(true) },
              ]} />,
      }}>
      <div className="finding-round-caption interaction-context">Review of {review.sha.slice(0, 7)}{posted?.onItsOwn ? ' · Posted automatically' : ''}</div>
      {current && findingProps ? <ul className="review-reply-findings">
        <FindingCard key={current.id} {...findingProps} actionsInFooter editor={findingEditor} editDraft={draft.editDraft} updateEditDraft={editDraft => edit({ editDraft })} closeEditor={() => setFindingEditor(null)} place={whereItGoes(current)} {...(posted ? {} : { onChange: (next: Finding) => changeFinding(next, findingEditor === 'edit') })} />
      </ul> : <>
        {/* The summary and the way to edit it are one block: the button sits under the text it changes, and the box opens where it was (Matt, 2026-11-21: the button was at the card's foot, a screen or more below the box it opened). */}
        {posted && (posted.withoutComment || !review.summary) && <p className="review-reply-note">Approved without a comment. {keptFindings(review.findings ?? []).length > 0 ? 'The summary and the findings stayed in Kestrel.' : 'The summary stayed in Kestrel.'}</p>}
        {!posted && withoutComment && <p className="review-reply-note">{included > 0 ? 'The summary and the findings are for you and stay in Kestrel.' : 'This summary is for you and stays in Kestrel.'} Only the approval is posted.</p>}
        {editing && !posted ? (
          <div className="review-reply-editing">
            <textarea ref={box} aria-label="Summary" className="form-control review-reply-edit" rows={Math.min(18, Math.max(6, summary.split('\n').length + 1))} value={summary} disabled={posting} onChange={(e) => edit({ summary: e.target.value })} />
            <button type="button" className="secondary-button small" disabled={posting} onClick={() => setEditing(false)}>
              Done editing
            </button>
          </div>
        ) : (
          <div className="review-reply-summary-block">
            <div className="prose review-reply-summary">
              <Markdown text={posted ? review.summary : summary} sessionId={sessionId} />
            </div>
            {!posted && (
              <button type="button" className="link-button review-reply-edit-link" disabled={posting} onClick={() => setEditing(true)}>
                Edit summary
              </button>
            )}
          </div>
        )}
      </>}
      {posted?.note && <p className="review-reply-note">{posted.note}</p>}
      {!posted && outgoing && (
        <DialogShell icon={<Eye aria-hidden />} eyebrow="PULL REQUEST REVIEW" title="Submission preview" busy={posting} closeLabel="Back to review"
          onClose={() => setPreviewing(false)} actions={submitButton}>
          <p className="review-reply-note">{withoutComment ? 'Approval only. No summary or comments will be posted.' : `${VERDICT_LABEL[verdict]} · Summary and ${outgoing.comments.length} comment${outgoing.comments.length === 1 ? '' : 's'} on the code. A comment the host refuses after all goes under the summary instead.`}</p>
          <div className="prose"><Markdown text={postedSummary(outgoing)} sessionId={sessionId} /></div>
          {outgoing.comments.map((comment, i) => <div className="review-preview-comment" key={i}>
            <code>{comment.path}:{comment.start !== undefined ? `${comment.start}–` : ''}{comment.line}</code>
            <div className="prose"><Markdown text={comment.body} sessionId={sessionId} /></div>
          </div>)}
        </DialogShell>
      )}
      {confirming && <ApproveOverBlocking blocking={blocking} withoutComment={withoutComment} onClose={() => setConfirming(false)} onApprove={() => (setConfirming(false), void post())} />}
    </FindingPager>{exitDialog}</>
  );
});
