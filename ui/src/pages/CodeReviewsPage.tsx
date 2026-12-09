import { SelectAll } from '../components/SelectAll.tsx';
import { selectionRange, updateSelection } from '../selection.ts';
import { accountStorageKey } from '../account-storage.ts';
import { localOpener, openSession, openView, opener } from '../route.ts';
import { destinationOf } from '../splitNavigation.ts';
// Reviews assigned to the user. Active review sessions are grouped above the queue. The toolbar
// (search, who asked, project, opened, approved) filters both groups, and bulk actions apply to checked, visible requests.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { asReviewSort, REVIEW_APPROVAL, REVIEW_APPROVAL_LABEL, type ReviewApproval, filterReviews, isFiltering, REVIEW_SORT_BY, REVIEW_SORT_LABEL, sortDirectionLabel, sortReviews, type ReviewSort, NO_REVIEW_FILTERS, placeChoices, REVIEW_WITHIN, REVIEW_WITHIN_LABEL, splitStarted, whoChoices, type ReviewFilters, type ReviewWithin } from '@kestrel/server/review-filter';
import { hostTerms } from '@kestrel/server/host-terms';
import { askedBy, openedText, repositoryName, requestNumberLabel, requestStatus, type ReviewRequest } from '@kestrel/server/review-requests';
import { OthersSaidNote } from '../components/OthersSaid.tsx';
import { InboxPick, InboxProjectFilter, InboxReference, InboxRowMenu, InboxSearch, InboxStartButton } from '../components/InboxList.tsx';
import { openFrom } from '../components/controls/anchor.ts';
import { statusText } from '../labels.ts';
import { useRowDot } from '../components/useRowDot.ts';
import { openRowMenu } from '../components/sidebarMenuTarget.ts';
import { startRequestedReview, startSelectedReviews } from '../review.ts';
import { useReviewSettings } from '../reviewSettings.ts';
import { StartReviewDialog } from '../components/StartReviewDialog.tsx';
import { actions, useApp } from '../store.ts';
import { useMinuteNow } from '../useNow.ts';
import { PageHeader, PageHeaderTab } from './PageHeader.tsx';
import { isTypedText } from '../typed-text.ts';

const ReviewRow = memo(function ReviewRow({ request, dismissed, onStart, checked, toggle }: { checked: boolean; toggle: (key: string, checked: boolean, range: boolean) => void; request: ReviewRequest; dismissed: boolean; onStart: (request: ReviewRequest, newTab: boolean) => void }) {
  const project = useApp((s) => (request.projectId ? s.workspace?.projects.find((p) => p.id === request.projectId) : undefined));
  // The session reviewing it, when it has one: the row opens that, and says where it stands.
  const session = useApp((s) => s.workspace?.sessions.find((x) => x.review?.key === request.key));
  const terms = hostTerms(request.host);
  const opened = openedText(request, useMinuteNow());
  // New until it is opened or marked read; a dismissed one is never new.
  const unread = useApp((s) => !dismissed && s.reviewRequests.unread.includes(request.key));
  const status = session ? `Review: ${statusText(session).toLowerCase()}` : request.startStatus ?? (request.notStarted ? 'Could not start' : '');
  const statusDetail = !session && !request.startStatus && request.notStarted ? requestStatus(request).label : status;
  // A review under way shows its session's own dot, as its sidebar row does: green when it has
  // finished a turn since the user last looked, yellow when it waits on an answer.
  const dot = useRowDot(dismissed ? undefined : session);
  const news = dot.className === 'green' || dot.className === 'amber';
  return (
    <li
      className={`inbox-row review-select-row${checked ? ' checked' : ''}${unread || news ? ' unread' : ''}`}
      onClick={event => {
        if (event.target instanceof Element && !event.target.closest('button, input, a, label, [role="button"]')) {
          toggle(request.key, !checked, event.shiftKey);
        }
      }}
      // Right-click: the request's own menu, the one its sidebar row has (menu.ts).
      onContextMenu={(event) => {
        if (isTypedText(event.target)) return;
        event.preventDefault();
        openRowMenu('review', request.key, { x: event.clientX, y: event.clientY, open: destinationOf(event) });
      }}
    >
      <input type="checkbox" aria-label={`Select ${requestNumberLabel(request)} ${request.title}`} checked={checked} onChange={(event) => toggle(request.key, event.target.checked, event.nativeEvent instanceof MouseEvent && event.nativeEvent.shiftKey)} />
      <span className="inbox-indicator">
        {dot.className !== 'none' ? (
          <span className={`status-dot ${dot.className}`} role="img" aria-label={dot.label} title={dot.label} />
        ) : unread ? (
          <span className="status-dot green" role="img" aria-label="New review" title="New review" />
        ) : null}
      </span>
      <div className="inbox-open">
        <button type="button" className="inbox-title review-title-link" onClickCapture={event => {
        if (event.shiftKey) {
          event.preventDefault();
          event.stopPropagation();
          toggle(request.key, true, true);
        }
      }} title={session ? `Open review session for ${request.title}` : request.title} {...opener((newTab) => {
          // Opening it is reading it, whichever it opens: its review session, or its own page.
          if (unread) void actions.markReviewsSeen([request.key], true);
          if (session) openSession(session.id, newTab);
          else openView({ kind: 'review-request', id: request.key }, newTab);
        })}>
          {request.title}
        </button>
        <span className="inbox-meta">
          <span>{project?.name || repositoryName(request.repository)}</span>
          <InboxReference service={terms.service}>{requestNumberLabel(request)}</InboxReference>
          {askedBy(request) && <span>{askedBy(request)}</span>}
          <OthersSaidNote request={request} />
        </span>
      </div>
      <span className="inbox-status">
        {opened && <span className="inbox-status-note" title={`Opened ${opened}`}>{opened}</span>}
        {status && <span className="inbox-status-note review-inbox-status" title={statusDetail}>{status}</span>}
        {!dismissed && !session && project && (
          <InboxStartButton label="Start review" reference={requestNumberLabel(request)} onStart={(newTab) => onStart(request, newTab)} />
        )}
      </span>
      <InboxRowMenu label={`Actions for ${requestNumberLabel(request)}`} onClick={(event) => {
        openRowMenu('review', request.key, { from: event.currentTarget, gap: 4, returnFocus: event.currentTarget });
      }} />
    </li>
  );
});

const APPROVAL_CHOICES = REVIEW_APPROVAL.filter((a) => a !== 'any').map((a) => ({ value: a, label: REVIEW_APPROVAL_LABEL[a] }));
const WITHIN_CHOICES = REVIEW_WITHIN.filter((w) => w !== 'any').map((w) => ({ value: w, label: REVIEW_WITHIN_LABEL[w] }));

function Empty({ dismissed, off }: { dismissed: boolean; off: boolean }) {
  if (off)
    return (
      <div className="empty">
        <h2>Review requests are switched off</h2>
        <p>
          GitHub and GitLab are not asked.{' '}
          <button type="button" className="link-button" {...opener((newTab) => openView({ kind: 'settings', section: 'code-reviews' }, newTab))}>
            Change it in Settings → Code reviews
          </button>
        </p>
      </div>
    );
  return (
    <div className="empty">
      <h2>{dismissed ? 'Nothing dismissed' : 'No review is waiting on you'}</h2>
      <p>{dismissed ? 'A request you dismiss is kept here while its host still lists it, so it can be restored.' : 'A pull or merge request shows here when somebody asks you, by name, to review it.'}</p>
    </div>
  );
}

/** The order the page was last left in: a convenience of this browser, not server data. */
const SORT_KEY = accountStorageKey('kestrel.code-reviews.sort');

function storedSort(): ReviewSort {
  try {
    return asReviewSort(JSON.parse(window.localStorage.getItem(SORT_KEY) ?? 'null'));
  } catch {
    return asReviewSort(null);
  }
}

function rememberSort(sort: ReviewSort): void {
  try {
    window.localStorage.setItem(SORT_KEY, JSON.stringify(sort));
  } catch {
    // Not remembered; the order still holds while the page is open.
  }
}

/** How many reviews under way are listed before "Show all": many can be at work when reviews start on their own. */
const REVIEWING_SHOWN = 10;
const SORT_OPTIONS = REVIEW_SORT_BY.flatMap((by) => [true, false].map((descending) => ({ by, descending })));

export function CodeReviewsPage({ dismissed }: { dismissed: boolean }) {
  const [dialog, setDialog] = useState<{ request?: ReviewRequest; newTab?: boolean }>();
  const [batchStarting, setBatchStarting] = useState(false);
  const showRequest = useCallback((request: ReviewRequest, newTab: boolean) => setDialog({ request, newTab }), []);
  const view = useApp((s) => s.reviewRequests);
  const off = useReviewSettings().mode === 'off';
  const projects = useApp((s) => s.workspace?.projects);
  const [filters, setFilters] = useState<ReviewFilters>(NO_REVIEW_FILTERS);
  const [sort, setSort] = useState(storedSort);
  const changeSort = (next: ReviewSort) => (setSort(next), rememberSort(next));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [reviewingOpen, setReviewingOpen] = useState(false);
  const [allReviewing, setAllReviewing] = useState(false);
  const now = useMinuteNow();
  const everything = dismissed ? view.dismissed : view.requests;
  const names = useMemo(() => {
    const byId = new Map((projects ?? []).map((p) => [p.id, p.name]));
    return (id: string) => byId.get(id);
  }, [projects]);
  const sessions = useApp((s) => s.workspace?.sessions);
  const startedKeys = useMemo(() => new Set(dismissed ? [] : (sessions ?? []).flatMap((s) => (s.review ? [s.review.key] : []))), [sessions, dismissed]);
  const groups = useMemo(() => splitStarted(sortReviews(everything, sort), startedKeys), [everything, sort, startedKeys]);
  const started = useMemo(() => filterReviews(groups.started, filters, names, now), [groups.started, filters, names, now]);
  const list = useMemo(() => filterReviews(groups.rest, filters, names, now), [groups.rest, filters, names, now]);
  const filtering = isFiltering(filters);
  const matchCount = started.length + list.length;
  const reviewing = useMemo(() => reviewingOpen ? (allReviewing ? started : started.slice(0, REVIEWING_SHOWN)) : [], [reviewingOpen, allReviewing, started]);
  const visible = useMemo(() => [...reviewing, ...list].map(request => request.key), [reviewing, list]);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const selected = visible.filter(key => picked.has(key));
  useEffect(() => {
    const shown = new Set(visible);
    setPicked(previous => [...previous].every(key => shown.has(key)) ? previous : new Set([...previous].filter(key => shown.has(key))));
  }, [visible]);
  const changePicked = useCallback((keys: readonly string[], checked: boolean) => setPicked(previous => updateSelection(previous, keys, checked)), []);
  const anchor = useRef<string | null>(null);
  const toggle = useCallback((key: string, checked: boolean, range: boolean) => {
    changePicked(range ? selectionRange(visible, anchor.current, key) : [key], range || checked);
    anchor.current = key;
  }, [visible, changePicked]);
  const startable = dismissed ? [] : list.filter(request => picked.has(request.key) && projects?.some(project => project.id === request.projectId));
  async function startBatch(requests: ReviewRequest[]) {
    if (requests.length === 1) return startRequestedReview({ key: requests[0]!.key }, false);
    setBatchStarting(true);
    try {
      const started = await startSelectedReviews(requests);
      changePicked(started, false);
    } finally {
      setBatchStarting(false);
    }
  }
  const unread = new Set(view.unread);
  const selectedUnread = selected.filter(key => unread.has(key));
  const startLabel = batchStarting ? 'Starting reviews…' : startable.length
    ? `Start ${startable.length} ${startable.length === 1 ? 'review' : 'reviews'}`
    : 'Start eligible reviews';
  const sortLabel = (option: ReviewSort) => option.by === 'activity'
    ? sortDirectionLabel(option)
    : `${REVIEW_SORT_LABEL[option.by]} · ${sortDirectionLabel(option).toLowerCase()}`;
  const chip = (label: string, count: number, on: boolean, filter?: 'dismissed') => (
    <PageHeaderTab label={label} selected={on} aria-pressed={on} {...localOpener(filter ? { kind: 'code-reviews', filter } : { kind: 'code-reviews' })}>
      <span className="chip-count">{count}</span>
    </PageHeaderTab>
  );
  return (
    <div className="page column inbox-page review-inbox-page">
      <PageHeader title="Code reviews" actions={
        <button type="button" className="primary-button small" onClick={() => setDialog({})}><Plus aria-hidden />New review</button>
      } views={
        <div className="local-tabs" role="group" aria-label="Review view">
          {chip('Waiting', view.requests.length, !dismissed)}
          {chip('Dismissed', view.dismissed.length, dismissed, 'dismissed')}
        </div>
      } />
      {dialog && <StartReviewDialog {...dialog} close={() => setDialog(undefined)} />}
      <div className="inbox-controls">
        {dismissed && <p className="inbox-view-note">Dismissed reviews are hidden from Waiting. Restore a review to bring it back.</p>}
        {everything.length > 0 && (
          <div className="inbox-toolbar" role="group" aria-label="Filter and sort reviews">
            <InboxSearch label="Search reviews" value={filters.text} onChange={(text) => setFilters({ ...filters, text })} />
            <button type="button" className="secondary-button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
              Filters <ChevronDown aria-hidden />
            </button>
            {everything.length > 1 && (
              <button type="button" className="secondary-button review-queue-sort" aria-label={`Sort reviews: ${sortLabel(sort)}`}
                aria-haspopup="menu" onClick={event => openFrom(event.currentTarget, SORT_OPTIONS.map((option, index) => ({
                  id: String(index), label: sortLabel(option), checked: option.by === sort.by && option.descending === sort.descending,
                })), item => changeSort(SORT_OPTIONS[Number(item.id)]!))}>
                {sortLabel(sort)} <ChevronDown aria-hidden />
              </button>
            )}
          </div>
        )}
        {filtersOpen && everything.length > 0 && (
          <div className="inbox-toolbar" role="group" aria-label="Review filters">
            <InboxPick label="Who asked" any="Anyone" value={filters.who} choices={whoChoices(everything)} onChange={(who) => setFilters({ ...filters, who })} />
            <InboxProjectFilter value={filters.place} choices={placeChoices(everything, names).map(value => ({ value, label: value }))} onChange={(place) => setFilters({ ...filters, place })} />
            <InboxPick label="Opened" any={REVIEW_WITHIN_LABEL.any} value={filters.within === 'any' ? '' : filters.within} choices={WITHIN_CHOICES} onChange={(within) => setFilters({ ...filters, within: (within || 'any') as ReviewWithin })} />
            <InboxPick label="Approved" any={REVIEW_APPROVAL_LABEL.any} value={filters.approval === 'any' ? '' : filters.approval} choices={APPROVAL_CHOICES} onChange={(approval) => setFilters({ ...filters, approval: (approval || 'any') as ReviewApproval })} />
          </div>
        )}
        {filtering && everything.length > 0 && (
          <div className="inbox-filter-summary">
            <span role="status">{matchCount} of {everything.length} reviews</span>
            <button type="button" className="link-button" onClick={() => setFilters(NO_REVIEW_FILTERS)}>Clear filters</button>
          </div>
        )}
      </div>
      {visible.length > 0 && (
        <div className="inbox-selection review-queue-selection">
          <SelectAll label="Select all shown" selection={{ keys: visible, state: !selected.length ? 'none' : selected.length === visible.length ? 'all' : 'some' }} onChange={(keys, checked) => { anchor.current = null; changePicked(keys, checked); }} />
          <span role="status">{selected.length} selected</span>
          {dismissed ? (
            <button type="button" className="primary-button" disabled={!selected.length}
              onClick={() => void actions.dismissReviews(selected, false)}>Restore</button>
          ) : (
            <div className="review-queue-split" role="group" aria-label="Selected review actions">
              <button type="button" className="primary-button" disabled={!startable.length || batchStarting}
                onClick={() => void startBatch(startable)}>{startLabel}</button>
              <button type="button" className="primary-button" aria-label="More actions for selected reviews"
                aria-haspopup="menu" disabled={!selected.length}
                onClick={event => openFrom(event.currentTarget, [
                  { id: 'read', label: 'Mark as read', disabled: !selectedUnread.length },
                  { id: 'dismiss', label: 'Dismiss' },
                ], item => {
                  if (item.id === 'read') void actions.markReviewsSeen(selectedUnread, true, true);
                  else void actions.dismissReviews(selected, true);
                })}><ChevronDown aria-hidden /></button>
            </div>
          )}
        </div>
      )}
      {view.problems.length > 0 && (
        <ul className="prs-unasked" aria-label="Hosts that could not be asked">
          {view.problems.map((p) => (
            <li key={p.hostName}>
              Could not ask {p.hostName}: {p.reason}. Its requests show what was last seen.
            </li>
          ))}
        </ul>
      )}
      {started.length > 0 && (
        <section className="page-section">
          <h2><button type="button" className="review-queue-fold" aria-expanded={reviewingOpen} onClick={() => setReviewingOpen(!reviewingOpen)}>
            In review <span>{started.length}</span> {reviewingOpen ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
          </button></h2>
          {reviewingOpen && <>
            <ul className="inbox-list">
              {reviewing.map((request) => <ReviewRow key={request.key} request={request} checked={picked.has(request.key)} toggle={toggle} onStart={showRequest} dismissed={false} />)}
            </ul>
            {started.length > REVIEWING_SHOWN && (
              <button type="button" className="link-button inbox-show-all" onClick={() => setAllReviewing(!allReviewing)}>
                {allReviewing ? `Show the first ${REVIEWING_SHOWN}` : `Show all ${started.length}`}
              </button>
            )}
          </>}
        </section>
      )}
      {everything.length === 0 ? (
        <Empty dismissed={dismissed} off={off} />
      ) : matchCount === 0 ? (
        <div className="empty">
          <h2>No review matches these filters</h2>
        </div>
      ) : list.length > 0 && (
        <section className="page-section">
          {!dismissed && <h2 className="review-queue-heading">Not started <span>{list.length}</span></h2>}
          <ul className="inbox-list">
            {list.map((request) => <ReviewRow key={request.key} request={request} checked={picked.has(request.key)} toggle={toggle} onStart={showRequest} dismissed={dismissed} />)}
          </ul>
        </section>
      )}
    </div>
  );
}
