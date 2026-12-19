// One request the user was asked to review, as a page: what it is, who opened it, which project it
// belongs to, and its description. It reads the one copy the server pushed (`reviewRequests`); a
// request no longer there has been reviewed, merged, closed or taken back. One the user dismissed
// is still shown, saying so, with Restore in place of Dismiss.
import { useEffect, useState, useRef } from 'react';
import { ExternalLink, Eye, FolderPlus, RotateCcw, X } from 'lucide-react';
import { hostTerms } from '@kestrel/agent-contract/shared/host-terms';
import { openedText, requestNumberLabel } from '@kestrel/agent-contract/shared/review-requests';
import { Markdown } from '../components/Markdown.tsx';
import { OthersSaidNote } from '../components/OthersSaid.tsx';
import { openCreateProject } from '../projectNav.ts';
import { StartReviewDialog } from '../components/StartReviewDialog.tsx';
import { openSession, openView, actionClick, opener } from '../route.ts';
import { actions, useApp } from '../store.ts';
import { useMinuteNow } from '../useNow.ts';
import { PageHeader } from './PageHeader.tsx';

export function ReviewRequestPage({ id }: { id: string }) {
  // One set aside as already approved is shown as a waiting one is: it can be started or dismissed from here.
  const waiting = useApp((s) => s.reviewRequests.requests.find((r) => r.key === id) ?? s.reviewRequests.approved.find((r) => r.key === id));
  const dismissed = useApp((s) => s.reviewRequests.dismissed.find((r) => r.key === id));
  const request = waiting ?? dismissed;
  const project = useApp((s) => (request?.projectId ? s.workspace?.projects.find((p) => p.id === request.projectId) : undefined));
  // The session already reviewing it, wherever it is drawn: a request has one review at a time.
  const reviewId = useApp((s) => s.workspace?.sessions.find((session) => session.review?.key === id)?.id);
  const now = useMinuteNow();
  const opened = request ? openedText(request, now) : '';
  const [startDialog, setStartDialog] = useState<{ key: string; newTab: boolean }>();
  // Opening a request is reading it.
  const unread = useApp((s) => s.reviewRequests.unread.includes(id));
  // Only on opening: a request marked unread by hand while its page is open stays unread.
  const unreadNow = useRef(unread);
  unreadNow.current = unread;
  useEffect(() => {
    if (unreadNow.current) void actions.markReviewsSeen([id], true);
  }, [id]);
  if (!request)
    return (
      <div className="page column collection">
        <div className="empty">
          <h2>This review is no longer waiting on you</h2>
          <p>It was reviewed, merged, closed, or the request was taken back.</p>
        </div>
      </div>
    );
  const terms = hostTerms(request.host);
  const where = `${request.repository} ${requestNumberLabel(request)}`;
  return (
    <div className="page column collection review-page">
      <div className="detail-intro">
        <PageHeader
          title={request.title}
          line={[`${terms.longTitle} ${where}`, request.author ? `opened by ${request.author}${opened ? ` ${opened}` : ''}` : opened && `opened ${opened}`, request.requestedBy && `review asked by ${request.requestedBy}`].filter(Boolean).join(' · ')}
        />
        <div className="detail-actions" role="group" aria-label="Review actions">
          {startDialog?.key === id && <StartReviewDialog request={request} newTab={startDialog.newTab} close={() => setStartDialog(undefined)} />}
          {(project || reviewId) && (
            <button type="button" className="primary-button small" {...actionClick((newTab) => reviewId ? openSession(reviewId, newTab) : setStartDialog({ key: id, newTab }))}>
              <Eye aria-hidden /> {reviewId ? 'Open review' : 'Start review'}
            </button>
          )}
          {request.url && (
            <a className="secondary-button small" href={request.url} target="_blank" rel="noreferrer">
              <ExternalLink aria-hidden /> Open on {terms.service}
            </a>
          )}
          <button type="button" className="secondary-button small" onClick={() => void actions.dismissReviews([id], !dismissed)}>
            {dismissed ? <RotateCcw aria-hidden /> : <X aria-hidden />} {dismissed ? 'Restore' : 'Dismiss'}
          </button>
        </div>
        <OthersSaidNote request={request} className="others-said review-page-said" />
        {project && !reviewId && <p className="detail-action-note">Starts a review session in {project.name}.</p>}
        {dismissed && <p className="review-dismissed-note">Automatic review skips dismissed requests. Use Restore to bring this request back to Waiting.</p>}
      </div>
      <section className="page-section">
        <h2>Project</h2>
        {project ? (
          <button type="button" className="review-project" {...opener((newTab) => openView({ kind: 'project', id: project.id }, newTab))}>
            {project.name}
          </button>
        ) : (
          <p className="review-no-project">
            {request.repository} is not a project in Kestrel, so it cannot be checked out here.
            <button type="button" className="secondary-button small" {...opener((newTab) => openCreateProject(newTab))}>
              <FolderPlus aria-hidden /> Add project
            </button>
          </p>
        )}
      </section>
      {request.startStatus && !reviewId && <p role="status">{request.startStatus}</p>}
      {request.notStarted && !request.startStatus && !reviewId && (
        <section className="page-section">
          <h2>Not started on its own</h2>
          <p className="review-not-started">{request.notStarted}</p>
        </section>
      )}
      <section className="page-section">
        <h2>Description</h2>
        {request.body ? (
          <div className="prose review-body">
            <Markdown text={request.body} />
          </div>
        ) : (
          <p className="quiet">No description.</p>
        )}
      </section>
    </div>
  );
}
